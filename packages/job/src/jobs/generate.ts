import { attachAsk, matchesAsk } from '../lib/high-ask.js';
import { loadKecakDuplicates } from '../lib/kecak-duplicates.js';
import { RunIssues } from '../lib/run-issues.js';
/**
 * Generate ジョブ — 画像生成パイプライン
 *
 * 処理フロー:
 * 1. 最新の completed run を取得
 * 2. Storage クリーンアップ（同日画像削除）
 * 3. OAuth access token 取得
 * 4. 各 franchise: ページプラン再生成 → テンプレDL → レアリティアイコンDL → 画像合成 → Storage upload
 * 5. Run 完了更新
 *
 * ページプランは毎回 prepared_card から再生成し、最新の価格フィルターを適用する。
 */

import sharp from 'sharp';
import { assertOriparkCoverage, readCoverageReport } from '../lib/oripark-coverage.js';
import { captureTokyoRepairFixture } from '../lib/tokyo-repair-fixture.js';
import { createSupabaseClientFromSecrets } from '../lib/supabase.js';
import { fetchSheetValues } from '../lib/google-sheets.js';
import {
  isBuybackSheetPublishDisabled,
  publishManmanBuybackSheet,
} from '../lib/buyback-sheet.js';
import { getAccessToken, getBuybackSheetAccessToken } from '../lib/auth.js';
import { composePage } from '../lib/image-composer.js';
import { downloadDriveFile, downloadImagesWithConcurrency } from '../lib/google-drive.js';
import { downloadTemplateAsset } from '../lib/asset-storage.js';
import { makeBoxLayout } from '../lib/box-layout.js';
import { updateProgress, clearProgress } from '../lib/progress.js';
import { planPages, type PagePlan } from '../lib/page-planner.js';
import { batchInsert } from '../lib/batch.js';
import { sendDiscordNotification, COLOR } from '../lib/discord.js';
import { getOptionalEnvOrSecret, getRequiredEnvOrSecret } from '../lib/env.js';
import { publishCurrentTokyoPelekaCatalog } from '../lib/peleka-catalog.js';
import { assertTokyoPelekaPostalUnchanged, fetchTokyoPelekaPostalSnapshot } from '../lib/peleka-postal.js';
import { renderTokyoPelekaPostalPages } from '../lib/tokyo-peleka-postal-render.js';
import { publishTokyoPostalSheet } from '../lib/tokyo-postal-sheet.js';
import { recordTokyoStorePrices } from '../lib/tokyo-store-rendered.js';
import { prepareTokyoRenderableCards } from '../lib/tokyo-renderable-cards.js';
import { generateStorePickup } from './generate-store-pickup.js';
import { verifyTokyoDelivery } from '../lib/tokyo-delivery.js';
import { MIN_PICKUP_VIDEO_CARDS } from '../lib/store-pickup-video.js';
export { prepareTokyoRenderableCards } from '../lib/tokyo-renderable-cards.js';
import { loadStorePricingSettings } from '../lib/pricing-settings.js';
import { applyCurrentShinsokuBoxPrices, loadShinsokuBoxPriceMap } from '../lib/shinsoku-box-price-source.js';
import {
  isBoxPageLabel, loadTokyoExtorecaBoxIds, markTokyoExtorecaBoxes, planTokyoBoxCardPages,
  TOKYO_SHEET_TYPES, tokyoCardSheetType, type TokyoSheetCard,
} from '../lib/tokyo-store-box-layout.js';
import { isBoxRow } from '../lib/box-row.js';
import {
  formatGenerationDate,
  getJstDateParts,
  parseBusinessDate,
  resolveGenerationDisplayDate,
} from '../lib/generation-date.js';
import type {
  Database,
  PreparedCardRow,
  AssetProfileRow,
  LayoutConfig,
  GeneratedPageRow,
  RuleRow,
  LayoutTemplateRow,
  Franchise,
} from '@haraka/shared';
import { FRANCHISES, FRANCHISE_STORAGE_SLUG, TOKYO_BOOST_BOX_LABEL, tokyoLayoutType } from '@haraka/shared';

type RunRow = Database['public']['Tables']['run']['Row'];
type GeneratedPageInsert = Database['public']['Tables']['generated_page']['Insert'];
type SupabaseClient = Awaited<ReturnType<typeof createSupabaseClientFromSecrets>>;

// ---------------------------------------------------------------------------
// ヘルパー関数
// ---------------------------------------------------------------------------

const LABEL_MAP: Record<string, string> = {
  [TOKYO_BOOST_BOX_LABEL]: 'extoreca-box',
  'ピカチュウ': 'pikachu',
  'イーブイ': 'eevee',
  'リザードン': 'charizard',
  'サポート': 'support',
  'ゲンガー': 'gengar',
  '青眼': 'blue-eyes',
  'ブラックマジシャン': 'dark-magician',
};

function romanizeLabel(label: string): string {
  for (const [jp, en] of Object.entries(LABEL_MAP)) {
    label = label.replace(jp, en);
  }
  return label.replace(/[^a-zA-Z0-9._-]/g, '') || 'page';
}

// ---------------------------------------------------------------------------
// メイン処理
// ---------------------------------------------------------------------------

const STORE_NAME = process.env.STORE_NAME?.trim() || 'manman';
const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/iu;

const BOX_TEMPLATE_DRIVE_ID: Partial<Record<Franchise, string>> = {
  Pokemon: '1ZiS1Xci3Dlc5i9SJrYoEEUUwiRuCzjZk',
  'ONE PIECE': '1RiAdjVUyDhpJyb8YxmZsZdSh6PxxEeHy',
  'YU-GI-OH!': '1uhJt5rFJyZgOX9wMvl4vLAckotKpmC_n',
};

function isBoxCard(card: PreparedCardRow): boolean {
  return card.tag === 'BOX' || isBoxRow(card);
}

function makeFixedBoxPlans(cards: PreparedCardRow[], totalSlots: number): PagePlan[] {
  if (cards.length === 0) return [];
  const sorted = [...cards].sort((a, b) => (b.price_high ?? 0) - (a.price_high ?? 0));
  const plans: PagePlan[] = [];
  for (let i = 0; i < sorted.length; i += totalSlots) {
    const idx = Math.floor(i / totalSlots);
    const chunk = sorted.slice(i, i + totalSlots);
    plans.push({
      label: idx === 0 ? 'BOX' : `BOX-${idx + 1}`,
      cardIds: chunk.map(c => c.id),
      layoutTemplateId: '',
    });
  }
  return plans;
}

export function planTokyoGalleryPages(cards: TokyoSheetCard[], layouts: LayoutTemplateRow[], rules: RuleRow[] = [], report?: RunIssues['report']): PagePlan[] {
  return TOKYO_SHEET_TYPES.flatMap(type => {
    const group = cards.filter(card => tokyoCardSheetType(card) === type);
    const candidates = layouts.filter(layout => layout.is_active && tokyoLayoutType(layout.slug) === type);
    if (group.length && !candidates.length) {
      const reason = '東京 ' + type + ' レイアウトがありません';
      if (!report || type === TOKYO_BOOST_BOX_LABEL) throw new Error(reason);
      for (const card of group) report('エンジニア対応', card.card_name, reason);
      return [];
    }
    if (type !== 'PSA10') return planTokyoBoxCardPages(group, candidates, type);
    const scopedRules = rules.filter(rule => rule.store === 'manman-akihabara' && group.some(card => card.franchise === rule.franchise))
      .sort((a, b) => b.priority - a.priority || a.id.localeCompare(b.id));
    return planPages(group, scopedRules, candidates, true);
  });
}

export async function loadAllTokyoPreparedCards(
  supabase: SupabaseClient,
  runId: string,
  franchise: Franchise,
): Promise<PreparedCardRow[]> {
  const cards: PreparedCardRow[] = [];
  const pageSize = 1000;
  for (let from = 0; ; from += pageSize) {
    const { data, error } = await supabase.from('prepared_card').select('*')
      .eq('run_id', runId).eq('franchise', franchise)
      .order('id', { ascending: true }).range(from, from + pageSize - 1)
      .returns<PreparedCardRow[]>();
    if (error) throw new Error(`prepared_card 取得失敗: ${error.message}`);
    const page = data ?? [];
    cards.push(...page);
    if (page.length < pageSize) return cards;
  }
}

export async function runGenerate() {
  const supabase = await createSupabaseClientFromSecrets();
  const t0 = Date.now();
  const requestedRunId = process.env.RUN_ID?.trim();
  const expectedClaimToken = process.env.GENERATE_CLAIM_TOKEN?.trim();
  if (!requestedRunId) throw new Error('RUN_ID is required');
  if (!expectedClaimToken || !UUID_PATTERN.test(expectedClaimToken)) {
    throw new Error(`RUN_ID=${requestedRunId} には有効な GENERATE_CLAIM_TOKEN が必須です`);
  }

  // ---- 1. API/watchdogが事前claimしたMANMAN Runへtoken一致で参加 ----
  const leaseStartedAt = new Date().toISOString();
  const { data: run, error: runFindError } = await supabase
    .from('run')
    .update({ generate_claimed_at: leaseStartedAt })
    .eq('id', requestedRunId)
    .eq('store', STORE_NAME)
    .eq('status', 'running')
    .eq('generate_claim_token', expectedClaimToken)
    .not('plan_done_at', 'is', null)
    .is('generate_done_at', null)
    .select('*')
    .maybeSingle<RunRow>();
  if (runFindError || !run) {
    throw new Error(
      `RUN_ID=${requestedRunId} の画像生成claimを確認できません: ${runFindError?.message ?? 'claim mismatch or run is not eligible'}`,
    );
  }
  console.log(`[generate] Run claim参加: ${run.id}`);
  const issues = new RunIssues([STORE_NAME, '画像生成', run.id].join(' '));
  const tokyoSnapshot = STORE_NAME === 'manman-akihabara' && !!run.tokyo_snapshot_id;
  const generationStartedAt = new Date();
  // Storage は従来どおり生成日のJSTパスを維持し、画像表示日だけExcel業務日を使う。
  const storageDate = getJstDateParts(generationStartedAt);
  const datePath = `${storageDate.year}/${storageDate.month}/${storageDate.day}`;
  const generationVersion = Date.now();

  try {
    const coverageSnapshot = tokyoSnapshot ? await supabase.from('tokyo_buyback_snapshot').select('report')
      .eq('id', run.tokyo_snapshot_id!).eq('store', STORE_NAME).single() : null;
    if (coverageSnapshot?.error) throw new Error(`掲載網羅情報の取得失敗: ${coverageSnapshot.error.message}`);
    const boostedSourceIds = tokyoSnapshot ? await loadTokyoExtorecaBoxIds(supabase, run.tokyo_snapshot_id!) : null;
    const coverage = readCoverageReport(coverageSnapshot?.data?.report);
    if (tokyoSnapshot && process.env.TOKYO_ORIPARK_COVERAGE_ENABLED === 'true' && !coverage) {
      throw new Error('Oripark網羅情報がありません。東京の商品同期を先に実行してください');
    }
    let excludedImageCount = 0;
    const displayDate = tokyoSnapshot
      ? await (async () => {
        const { data, error } = await supabase.from('tokyo_buyback_snapshot').select('business_date')
          .eq('id', run.tokyo_snapshot_id!).eq('store', STORE_NAME).maybeSingle<{ business_date: string }>();
        if (error || !data) throw new Error(`東京価格日取得失敗: ${error?.message ?? run.tokyo_snapshot_id}`);
        return parseBusinessDate(data.business_date);
      })()
      : await resolveGenerationDisplayDate({
        orderListImportId: run.order_list_import_id,
        now: generationStartedAt,
        loadBusinessDate: async (importId) => {
          const { data, error } = await supabase
            .from('order_list_import')
            .select('business_date')
            .eq('id', importId)
            .eq('store', STORE_NAME)
            .maybeSingle<{ business_date: string }>();
          if (error) {
            throw new Error(`オーダーリスト業務日取得失敗: ${error.message}`);
          }
          return data?.business_date ?? null;
        },
      });


    // 価格取得・照合が失敗した場合は、既存画像やページを変更しない。
    const accessToken = tokyoSnapshot ? '' : await getAccessToken();
    const pricingSettings = tokyoSnapshot ? undefined : await loadStorePricingSettings(supabase, STORE_NAME);
    const boxPriceLowEnabled = STORE_NAME === 'manman-akihabara'
      ? (pricingSettings ?? await loadStorePricingSettings(supabase, STORE_NAME)).box_price_low_enabled === true
      : true;
    const boxPrices = tokyoSnapshot ? new Map() : await loadShinsokuBoxPriceMap(accessToken);
    const pricedCardsByFranchise = new Map<Franchise, PreparedCardRow[]>();
    const tokyoImageBuffers = new Map<string, Buffer>();
    for (const franchise of FRANCHISES) {
      let cards: PreparedCardRow[];
      if (tokyoSnapshot) {
        cards = await loadAllTokyoPreparedCards(supabase, run.id, franchise);
      } else {
        const result = await supabase.from('prepared_card').select('*')
          .eq('run_id', run.id).eq('franchise', franchise).returns<PreparedCardRow[]>();
        if (result.error) throw new Error(`prepared_card 取得失敗: ${result.error.message}`);
        cards = result.data ?? [];
      }
      if (tokyoSnapshot) {
        cards = cards.filter(card => {
          if (card.price_source === 'shinsoku' && card.source_shinsoku_id) return true;
          issues.report('エンジニア対応', card.card_name, '東京価格の参照ID・出所を確認できません');
          return false;
        });
      }
      if (tokyoSnapshot) {
        const visible = await prepareTokyoRenderableCards(cards);
        for (const card of cards) if (!visible.buffers.has(card.id)) {
          issues.report(card.image_url || card.alt_image_url ? 'エンジニア対応' : 'データ修正', card.card_name, '商品画像を取得・検証できません');
        }
        excludedImageCount += cards.length - visible.cards.length;
        pricedCardsByFranchise.set(franchise, markTokyoExtorecaBoxes(visible.cards, boostedSourceIds!));
        for (const [id, bytes] of visible.buffers) tokyoImageBuffers.set(id, bytes);
        console.log(`[generate] ${franchise}: 画像あり ${visible.cards.length}件、画像なし・取得失敗 ${cards.length - visible.cards.length}件を掲載除外`);
      } else {
        pricedCardsByFranchise.set(franchise, applyCurrentShinsokuBoxPrices(
          cards, boxPrices, pricingSettings!, STORE_NAME === 'manman-akihabara',
        ));
      }
    }

    if (tokyoSnapshot) {
      const { error } = await supabase.from('run').update({ total_image_ng: excludedImageCount })
        .eq('id', run.id).eq('store', STORE_NAME).eq('generate_claim_token', expectedClaimToken);
      if (error) throw new Error(`画像除外件数の保存失敗: ${error.message}`);
      const renderable = [...pricedCardsByFranchise.values()].flat();
      if (!renderable.length) throw new Error('掲載可能な商品がすべて欠落しています');
      if (coverage) assertOriparkCoverage(coverage, renderable, issues.report);
    }

    // ---- 2. Storage クリーンアップ ----
    await updateProgress(supabase, run.id, 0, 100, 'クリーンアップ中...');
    console.log('[generate] Storage クリーンアップ中...');
    // Tokyo keeps previous normal-gallery images recoverable; new files are versioned.
    for (const folder of (tokyoSnapshot ? [] : FRANCHISES).map((franchise) => franchise.replace(/[^a-zA-Z0-9._-]/g, ''))) {
      const prefix = `generated/${STORE_NAME}/${datePath}/${folder}`;
      const { data: files } = await supabase.storage.from('haraka-images').list(prefix);
      if (files && files.length > 0) {
        const paths = files.map(f => `${prefix}/${f.name}`);
        await supabase.storage.from('haraka-images').remove(paths);
        console.log(`[generate]   ${folder}: ${paths.length}件削除`);
      }
    }

    // ---- 2.5. ページプランを再生成（最新の prepared_card + 価格フィルター適用） ----
    await updateProgress(supabase, run.id, 5, 100, 'ページプラン再生成中...');
    console.log('[generate] ページプラン再生成...');
    const psa10DiscountRates: Partial<Record<Franchise, number>> = pricingSettings?.psa10_discount_rates ?? {};
    const psaRateSummary = FRANCHISES
      .filter(franchise => typeof psa10DiscountRates[franchise] === 'number')
      .map(franchise => `${franchise}=${((psa10DiscountRates[franchise] ?? 0) * 100).toFixed(0)}%`)
      .join(', ');
    console.log(`[generate] 商材別減額率: ${psaRateSummary || '未設定（prepared_card の価格を使用）'}`);

    let totalPages = 0;
    let postalPageCount: number | undefined;
    let emptyPostalCatalog = false;
    let postalIncomplete = false;
    const ask = tokyoSnapshot
      ? await attachAsk(supabase,STORE_NAME,run.id,[displayDate.year,displayDate.month,displayDate.day].join('-'),async()=>[
        await getRequiredEnvOrSecret('PELEKA_TOKYO_CATALOG_URL'),await getRequiredEnvOrSecret('PELEKA_TOKYO_CATALOG_TOKEN')
      ]).catch(e=>{issues.report('エンジニア対応','高額ASK',String(e));return []}) : [];
    const duplicates = tokyoSnapshot ? await loadKecakDuplicates(supabase,
      [displayDate.year,displayDate.month,displayDate.day].join('-'),run.id,run.tokyo_snapshot_id!,
      (pricedCardsByFranchise.get('Pokemon') ?? []).filter(c=>c.tag && c.price_high && c.price_low)) : new Set<string>();
    await supabase.from('generated_page').delete().eq('run_id', run.id);
    const plannedCardIds = new Set<string>();
    for (const franchise of FRANCHISES) {
      const currentPriceCards = pricedCardsByFranchise.get(franchise) ?? [];
      if (currentPriceCards.length === 0) continue;

      // 価格フィルター（sync と同じロジック）
      const validCards = currentPriceCards.filter(card=>!matchesAsk(ask,card)
        && !(card.franchise==='Pokemon' && card.source_shinsoku_id && duplicates.has(card.source_shinsoku_id))).filter(
        c => c.tag && c.price_high != null && c.price_high > 0 && c.price_low != null && c.price_low > 0,
      );
      const priceMissing = currentPriceCards.filter(c => c.tag && (!c.price_high || !c.price_low));
      if (priceMissing.length > 0) {
        console.log(`[generate]   ${franchise}: 価格なし ${priceMissing.length}件（除外）`);
      }
      if (validCards.length === 0) continue;

      // asset_profile + rule 取得（store フィルタ）
      const { data: profileArr, error: planningProfileError } = await supabase
        .from('asset_profile')
        .select('*')
        .eq('store', STORE_NAME)
        .eq('franchise', franchise)
        .limit(1)
        .returns<AssetProfileRow[]>();
      if (planningProfileError) throw new Error('asset_profile 取得失敗: ' + planningProfileError.message);
      const profile = profileArr?.[0] ?? null;
      if (!profile?.layout_config) { issues.report('エンジニア対応', franchise, 'asset_profile が未登録です'); continue; }

      const { data: rules, error: rulesError } = await supabase
        .from('rule')
        .select('*')
        .eq('store', STORE_NAME)
        .eq('franchise', franchise)
        .returns<RuleRow[]>();
      if (rulesError) throw new Error('rule 取得失敗: ' + rulesError.message);

      const { data: layouts, error: planningLayoutError } = await supabase
        .from('layout_template')
        .select('*')
        .eq('store', STORE_NAME)
        .eq('franchise', franchise)
        .eq('kind', 'store')
        .returns<LayoutTemplateRow[]>();
      if (planningLayoutError) throw new Error('layout_template 取得失敗: ' + planningLayoutError.message);
      if (!layouts || layouts.length === 0) {
        issues.report('エンジニア対応', franchise, 'レイアウトが未登録です');
        continue;
      }

      // BOX/PSA を分離してそれぞれページプランを生成
      const psaCards = validCards.filter(c => !isBoxCard(c));
      const boxCards = validCards.filter(isBoxCard);

      const psaPlans = tokyoSnapshot ? [] : planPages(psaCards, rules ?? [],
        layouts.filter(layout => tokyoLayoutType(layout.slug) !== TOKYO_BOOST_BOX_LABEL));
      const boxPlans = tokyoSnapshot ? [] : makeFixedBoxPlans(boxCards, profile.total_slots);
      let pagePlans: PagePlan[];
      try {
        pagePlans = tokyoSnapshot ? planTokyoGalleryPages(validCards, layouts, rules ?? [], issues.report) : [...psaPlans, ...boxPlans];
      } catch (error) {
        if (tokyoSnapshot && run.order_list_import_id) await captureTokyoRepairFixture({ runId: run.id,
          importId: run.order_list_import_id, snapshotId: run.tokyo_snapshot_id ?? null, stage: 'generate_plan', error,
          input: { cards: validCards, layouts, rules: rules ?? [] } });
        throw error;
      }
      console.log(`[generate]   ${franchise}: PSA ${psaCards.length}枚, BOX ${boxCards.length}枚 / ${pagePlans.length}ページ`);

      if (tokyoSnapshot) {
        for (const plan of pagePlans) for (const id of plan.cardIds) {
          if (plannedCardIds.has(id)) throw new Error('商品が複数のページに重複しています: ' + id);
          plannedCardIds.add(id);
        }
        for (const card of validCards) if (!plannedCardIds.has(card.id)) issues.report('エンジニア対応', card.card_name, 'ページ割付から除外されました');
      }
      if (pagePlans.length === 0) continue;

      const pageInserts: GeneratedPageInsert[] = pagePlans.map((plan, index) => ({
        run_id: run.id,
        franchise,
        page_index: index,
        page_label: plan.label,
        card_ids: plan.cardIds,
        layout_template_id: plan.layoutTemplateId || null,
        kind: 'store',
        status: 'pending' as const,
        display_name: `${franchise} ${plan.label || 'page'} (${index + 1}).png`,
      }));
      await batchInsert(supabase, 'generated_page', pageInserts as unknown as Record<string, unknown>[]);
      totalPages += pagePlans.length;
    }
    console.log(`[generate] ページプラン再生成完了: ${totalPages}ページ (${Date.now() - t0}ms)`);

    // ---- 3. OAuth access token 取得 ----
    console.log('[generate] Access token 取得完了');

    const harakaDbSpreadsheetId = tokyoSnapshot ? null : await getOptionalEnvOrSecret('HARAKA_DB_SPREADSHEET_ID');
    if (!harakaDbSpreadsheetId) {
      console.log('[generate] HARAKA_DB_SPREADSHEET_ID 未設定: レアリティアイコン取得をスキップ');
    }

    // ---- 4. franchise ごとに画像生成 ----
    let pagesGenerated = 0;

    const dateText = formatGenerationDate(displayDate);
    let rarityIconMap: Map<string, string> | null = null;
    const rarityIconCache = new Map<string, Buffer>();

    for (const franchise of FRANCHISES) {
      const tFranchise = Date.now();
      console.log(`[generate] === ${franchise} ===`);

      // generated_page を取得（↑で再生成済み）
      const { data: generatedPages, error: pagesError } = await supabase
        .from('generated_page')
        .select('*')
        .eq('run_id', run.id)
        .eq('franchise', franchise)
        .order('page_index', { ascending: true })
        .returns<GeneratedPageRow[]>();

      if (pagesError) throw new Error('生成ページ取得失敗: ' + pagesError.message);
      if (!generatedPages || generatedPages.length === 0) {
        console.log(`[generate]   → ページ 0件（スキップ）`);
        continue;
      }
      console.log(`[generate]   ページ数: ${generatedPages.length}`);

      // このfranchiseのprepared_cardを取得（cardById マップ構築用）
      const currentPriceCards = pricedCardsByFranchise.get(franchise) ?? [];

      const cardById = new Map(currentPriceCards.map(c => [c.id, c]));

      // asset_profile 取得（store フィルタ）
      const { data: profileArr2, error: profileError } = await supabase
        .from('asset_profile')
        .select('*')
        .eq('store', STORE_NAME)
        .eq('franchise', franchise)
        .limit(1)
        .returns<AssetProfileRow[]>();
      const profile = profileArr2?.[0] ?? null;
      if (profileError || !profile) throw new Error(`asset_profile 取得失敗 (${franchise}): ${profileError?.message}`);
      if (!profile.layout_config) throw new Error(`layout_config が未設定 (${franchise})`);
      const safeFranchise = franchise.replace(/[^a-zA-Z0-9._-]/g, '') || 'franchise';

      const neededLayoutIds = Array.from(
        new Set(generatedPages.map(p => p.layout_template_id).filter((v): v is string => !!v)),
      );
      const { data: layoutRows, error: layoutErr } = await supabase
        .from('layout_template')
        .select('*')
        .in('id', neededLayoutIds.length > 0 ? neededLayoutIds : ['00000000-0000-0000-0000-000000000000'])
        .returns<LayoutTemplateRow[]>();
      if (layoutErr) throw new Error(`layout_template 取得失敗 (${franchise}): ${layoutErr.message}`);
      const layoutById = new Map<string, LayoutTemplateRow>((layoutRows ?? []).map(l => [l.id, l]));

      const tTemplate = Date.now();
      console.log(`[generate]   Storageテンプレート/カード裏面ダウンロード中...`);
      const templateCache = new Map<string, Buffer>();
      const cardBackCache = new Map<string, Buffer>();
      await Promise.all([...layoutById.values()].map(async (layoutTemplate) => {
        const assets = await Promise.all([
          downloadTemplateAsset({
            supabase,
            storagePath: layoutTemplate.template_storage_path,
            driveId: null,
            accessToken,
            label: `${franchise}/${layoutTemplate.slug} テンプレ`,
          }),
          downloadTemplateAsset({
            supabase,
            storagePath: layoutTemplate.card_back_storage_path,
            driveId: profile.card_back_image,
            accessToken,
            label: `${franchise}/${layoutTemplate.slug} カード裏`,
          }),
        ]).catch(error => { issues.report('エンジニア対応', layoutTemplate.slug, String(error)); return null; });
        if (!assets) return;
        const [template, cardBack] = assets;
        templateCache.set(layoutTemplate.id, template);
        cardBackCache.set(layoutTemplate.id, cardBack);
      }));

      const needsBoxAssets = !tokyoSnapshot && generatedPages.some(p => isBoxPageLabel(p.page_label));
      let boxTemplateBuffer: Buffer | null = null;
      let boxCardBackBuffer: Buffer | null = null;
      if (needsBoxAssets) {
        const baseLayout = profile.layout_config as LayoutConfig;
        const franchiseSlug = FRANCHISE_STORAGE_SLUG[franchise];
        [boxTemplateBuffer, boxCardBackBuffer] = await Promise.all([
          downloadTemplateAsset({
            supabase,
            storagePath: profile.template_box_storage_path,
            driveId: BOX_TEMPLATE_DRIVE_ID[franchise] ?? baseLayout.templateFileId_BOX,
            accessToken,
            label: `${franchise}/BOX テンプレ`,
          }),
          downloadTemplateAsset({
            supabase,
            storagePath: profile.card_back_box_storage_path ?? baseLayout.cardBackId_BOX ?? `card-backs/${STORE_NAME}/${franchiseSlug}_box.png`,
            driveId: profile.card_back_image,
            accessToken,
            label: `${franchise}/BOX カード裏`,
          }),
        ]);
      }
      console.log(`[generate]   テンプレートDL: ${Date.now() - tTemplate}ms`);

      // レアリティアイコンダウンロード
      const rarityIconBuffers = new Map<string, Buffer>();
      if (!rarityIconMap) {
        if (!harakaDbSpreadsheetId) {
          rarityIconMap = new Map();
        } else {
          try {
          const iconRows = await fetchSheetValues({
            accessToken,
            spreadsheetId: harakaDbSpreadsheetId,
            range: 'RarityIcons!A2:B100',
          });
          rarityIconMap = new Map<string, string>();
          for (const row of iconRows) {
            const name = row[0]?.trim();
            const driveId = row[1]?.trim();
            if (name && driveId) rarityIconMap.set(name, driveId);
          }
          console.log(`[generate] RarityIcons シート読込: ${rarityIconMap.size}件`);
          } catch (e) {
          console.log(`[generate] RarityIcons シート読込失敗:`, e);
          rarityIconMap = new Map();
          }
        }
      }

      const neededRarities = new Set(currentPriceCards.map(c => c.rarity_icon_url).filter(Boolean) as string[]);
      for (const rarityName of neededRarities) {
        if (rarityIconBuffers.has(rarityName)) continue;
        if (rarityIconCache.has(rarityName)) {
          rarityIconBuffers.set(rarityName, rarityIconCache.get(rarityName)!);
          continue;
        }
        const driveId = rarityIconMap.get(rarityName);
        if (!driveId) {
          console.log(`[generate]     レアリティアイコン未登録: ${rarityName}`);
          continue;
        }
        try {
          const buf = await downloadDriveFile(accessToken, driveId);
          rarityIconBuffers.set(rarityName, buf);
          rarityIconCache.set(rarityName, buf);
        } catch {
          console.log(`[generate]     アイコンダウンロード失敗: ${rarityName} (${driveId})`);
        }
      }
      if (neededRarities.size > 0) {
        console.log(`[generate]   レアリティアイコン: ${rarityIconBuffers.size}/${neededRarities.size}種ダウンロード`);
      }

      // 各ページの画像を並列生成（同時5ページ）
      const PAGE_CONCURRENCY = 5;

      const pages = generatedPages; // narrowed non-null reference
      const assetProfile = profile; // narrowed non-null reference

      async function generateOnePage(pageIdx: number) {
        const tPage = Date.now();
        const generatedPage = pages[pageIdx];
        const pageCards = generatedPage.card_ids
          .map(id => cardById.get(id))
          .filter((c): c is PreparedCardRow => {
            if (!c) return false;
            if (!c.price_high || c.price_high <= 0 || !c.price_low || c.price_low <= 0) {
              console.warn(`[generate]     価格なしカード除外: ${c.card_name} (price_high=${c.price_high})`);
              return false;
            }
            return true;
          });

        const label = generatedPage.page_label ?? '';
        const layoutTemplate = generatedPage.layout_template_id
          ? layoutById.get(generatedPage.layout_template_id)
          : null;
        const isBoxPage = isBoxPageLabel(label);
        const usesLegacyBoxAssets = isBoxPage && !tokyoSnapshot;
        if (!layoutTemplate && !usesLegacyBoxAssets) {
          const errMsg = `layout_template が未設定: page_id=${generatedPage.id}`;
          issues.report('エンジニア対応', franchise + ' ' + label, errMsg);
          console.error(`[generate]     ${errMsg}`);
          await supabase.from('generated_page').update({
            status: 'failed',
            error_message: errMsg,
          }).eq('id', generatedPage.id);
          return;
        }

        const layout = usesLegacyBoxAssets
          ? makeBoxLayout(assetProfile.layout_config as LayoutConfig)
          : layoutTemplate!.layout_config;
        const currentTemplate = usesLegacyBoxAssets ? boxTemplateBuffer : templateCache.get(layoutTemplate!.id);
        const currentCardBack = usesLegacyBoxAssets ? boxCardBackBuffer : cardBackCache.get(layoutTemplate!.id);
        if (!currentTemplate || !currentCardBack) {
          const errMsg = `テンプレートキャッシュが未設定: ${isBoxPage ? 'BOX' : layoutTemplate!.slug}`;
          issues.report('エンジニア対応', franchise + ' ' + label, errMsg);
          console.error(`[generate]     ${errMsg}`);
          await supabase.from('generated_page').update({
            status: 'failed',
            error_message: errMsg,
          }).eq('id', generatedPage.id);
          return;
        }

        // カード画像のダウンロード（image_url → alt_image_url バリデーション付きフォールバック）
        const tDl = Date.now();
        const primaryUrls = pageCards.map(c => c.image_url || c.alt_image_url || null);
        const primaryBuffers = tokyoSnapshot ? pageCards.map(card => tokyoImageBuffers.get(card.id) ?? null)
          : await downloadImagesWithConcurrency(accessToken, primaryUrls, 8);

        // DL成功でも sharp で読めなければ alt_image_url でリトライ
        const altRetryIndices: number[] = [];
        for (let ci = 0; ci < pageCards.length; ci++) {
          const buf = primaryBuffers[ci];
          if (!buf && pageCards[ci].alt_image_url && pageCards[ci].image_url) {
            altRetryIndices.push(ci);
          } else if (buf) {
            try {
              await sharp(buf).metadata();
            } catch {
              primaryBuffers[ci] = null;
              if (pageCards[ci].alt_image_url) {
                altRetryIndices.push(ci);
              }
            }
          }
        }

        if (altRetryIndices.length > 0) {
          const altUrls = altRetryIndices.map(ci => pageCards[ci].alt_image_url!);
          const altBuffers = await downloadImagesWithConcurrency(accessToken, altUrls, 8);
          altRetryIndices.forEach((ci, ai) => {
            if (altBuffers[ai]) {
              primaryBuffers[ci] = altBuffers[ai];
              console.log(`[generate]     alt_image_url で復旧: ${pageCards[ci].card_name}`);
            }
          });
        }

        const dlMs = Date.now() - tDl;

        let dlOk = 0;
        let dlFail = 0;
        const cardImageBuffers = new Map<string, Buffer>();
        pageCards.forEach((card, i) => {
          const buf = primaryBuffers[i];
          if (buf) {
            cardImageBuffers.set(card.id, buf);
            dlOk++;
          } else {
            dlFail++;
            const url = card.image_url || card.alt_image_url || '(なし)';
            console.warn(`[generate]     画像DL失敗: ${card.card_name} url=${url}`);
          }
        });
        if (dlFail > 0) {
          console.warn(`[generate]     画像DL: ${dlOk}成功 / ${dlFail}失敗 (${dlMs}ms)`);
        }

        // 画像合成
        try {
          const tCompose = Date.now();
          const imageBuffer = await composePage({
            requireCardImages: tokyoSnapshot,
            templateBuffer: currentTemplate,
            cardBackBuffer: currentCardBack,
            cards: pageCards,
            layout,
            assetProfile: assetProfile,
            gridCols: usesLegacyBoxAssets ? assetProfile.grid_cols : layoutTemplate!.grid_cols,
            rarityIconBuffers,
            cardImageBuffers,
            dateText,
            skipPriceLow: tokyoSnapshot ? !isBoxPage : isBoxPage ? false : layoutTemplate!.skip_price_low,
            priceLowText: STORE_NAME === 'manman-akihabara' && isBoxPage && !boxPriceLowEnabled ? '-' : undefined,
            layoutAdjust: layout.layoutAdjust,
            rowPriceAdjust: layout.rowPriceAdjust,
            rowCardAdjust: layout.rowCardAdjust,
            totalSlots: usesLegacyBoxAssets ? assetProfile.total_slots : layoutTemplate!.total_slots,
          });
          const composeMs = Date.now() - tCompose;

          const safeLabel = romanizeLabel(label);
          const storageKey = `generated/${STORE_NAME}/${datePath}/${safeFranchise}/page_${pageIdx}_${safeLabel}_${generationVersion}.png`;

          const { error: uploadError } = await supabase.storage
            .from('haraka-images')
            .upload(storageKey, imageBuffer, {
              contentType: 'image/png',
              upsert: true,
            });

          if (uploadError) {
            const errMsg = `Storage アップロード失敗: ${uploadError.message}`;
            console.log(`[generate]     ${errMsg}`);
            await supabase.from('generated_page').update({
              status: 'failed',
              error_message: errMsg,
            }).eq('id', generatedPage.id);
            return;
          }

          const { data: publicUrl } = supabase.storage
            .from('haraka-images')
            .getPublicUrl(storageKey);

          const { error: saveError } = await supabase.from('generated_page').update({
            status: 'generated',
            image_key: storageKey,
            image_url: publicUrl.publicUrl,
            ...(tokyoSnapshot ? { tokyo_store_rendered: recordTokyoStorePrices(pageCards, displayDate, isBoxPage, boxPriceLowEnabled,
              layout.rows.length * layoutTemplate!.grid_cols) } : {}),
            error_message: null,
          }).eq('id', generatedPage.id);
          if (tokyoSnapshot && saveError) throw new Error('店頭画像の保存失敗: ' + saveError.message);

          console.log(`[generate]     → 生成完了: ${storageKey} (DL=${dlMs}ms, 合成=${composeMs}ms, 計=${Date.now() - tPage}ms)`);
        } catch (composeErr) {
          const errMsg = composeErr instanceof Error ? composeErr.message : String(composeErr);
          issues.report('エンジニア対応', franchise + ' ' + label, errMsg);
          console.error(`[generate]     → 合成失敗: ${errMsg}`);
          await supabase.from('generated_page').update({
            status: 'failed',
            error_message: `合成失敗: ${errMsg}`,
          }).eq('id', generatedPage.id);
        }
      }

      // 並列ワーカーで処理
      let pageQueue = 0;
      async function pageWorker() {
        while (pageQueue < pages.length) {
          const idx = pageQueue++;
          console.log(`[generate]   ページ ${idx + 1}/${pages.length} (${pages[idx].page_label})`);
          await generateOnePage(idx);
          pagesGenerated++;
          await updateProgress(supabase, run!.id, pagesGenerated, totalPages, `${franchise}: ページ ${pagesGenerated}/${totalPages}`);
        }
      }

      const workers = Array.from(
        { length: Math.min(PAGE_CONCURRENCY, pages.length) },
        () => pageWorker(),
      );
      await Promise.all(workers);
      console.log(`[generate]   ${franchise} 完了: ${Date.now() - tFranchise}ms`);
    }

    if (tokyoSnapshot) {
      const { data: finalPages, error } = await supabase.from('generated_page').select('status,card_ids')
        .eq('run_id', run.id).eq('kind', 'store');
      const expectedIds = [...plannedCardIds];
      const actualIds = (finalPages ?? []).flatMap(page => page.card_ids);
      if (error || !finalPages?.length || !finalPages.some(page => page.status === 'generated')
        || finalPages.some(page => page.status !== 'generated' && page.status !== 'failed')
        || actualIds.length !== expectedIds.length || new Set(actualIds).size !== expectedIds.length
        || expectedIds.some(id => !actualIds.includes(id))) {
        throw new Error('東京通常ギャラリーの全商品・画像生成を確認できません');
      }
      try {
        const endpoint = await getRequiredEnvOrSecret('PELEKA_TOKYO_CATALOG_URL');
        const token = await getRequiredEnvOrSecret('PELEKA_TOKYO_CATALOG_TOKEN');
        const payload = await publishCurrentTokyoPelekaCatalog(supabase, run.id, endpoint, token);
        const expected = { runId: run.id, revision: payload.revision };
        const reportPostal: typeof issues.report = (...args) => {
          postalIncomplete = true;
          issues.report(...args);
        };
        const postalSnapshot = await fetchTokyoPelekaPostalSnapshot(endpoint, token, expected, reportPostal);
        if (postalSnapshot.snapshotId !== run.tokyo_snapshot_id) throw new Error('東京郵送の価格スナップショットが一致しません');
        const postalPages = await renderTokyoPelekaPostalPages({
          supabase, runId: run.id, snapshot: {...postalSnapshot,
            products: postalSnapshot.products.filter(product=>!matchesAsk(ask,product))}, boostedSourceIds: boostedSourceIds!,
          preparedCards: [...pricedCardsByFranchise.values()].flat(), cardImageBuffers: tokyoImageBuffers,
          datePath, generationVersion, report: reportPostal,
          publishTogether: async pages => {
            const confirmed = await fetchTokyoPelekaPostalSnapshot(endpoint, token, expected, reportPostal);
            assertTokyoPelekaPostalUnchanged(postalSnapshot, confirmed);
            if (pages.length) {
              const { error } = await supabase.from('generated_page').insert(pages);
              if (error) throw new Error('東京郵送ページの保存失敗: ' + error.message);
            }
          },
        });
        totalPages += postalPages;
        postalPageCount = postalPages;
        emptyPostalCatalog = postalSnapshot.products.length === 0;
        if (!postalPages && !emptyPostalCatalog) postalIncomplete = true;
        console.log('[generate] Peleka東京郵送画像生成完了: ' + postalPages + 'ページ');
      } catch (error) {
        postalIncomplete = true;
        issues.report('エンジニア対応', 'Peleka連携・郵送画像（店頭画像は生成済み）', String(error));
      }
    }
    // ---- 5. Run 完了更新（claim token一致時だけ） ----
    const completedAt = new Date().toISOString();
    const { data: completedRun, error: completionError } = await supabase
      .from('run')
      .update({
        total_pages: totalPages,
        generate_done_at: completedAt,
        generate_claimed_at: null,
        generate_claim_token: null,
        status: 'completed',
        completed_at: completedAt,
        error_message: null,
      })
      .eq('id', run.id)
      .eq('store', STORE_NAME)
      .eq('status', 'running')
      .eq('generate_claim_token', expectedClaimToken)
      .is('generate_done_at', null)
      .select('id')
      .maybeSingle();
    if (completionError || !completedRun) {
      throw new Error(`Run画像生成完了更新を拒否しました（claim不一致）: ${completionError?.message ?? run.id}`);
    }

    await clearProgress(supabase, run.id);

    const elapsed = ((Date.now() - t0) / 1000).toFixed(1);
    console.log(`[generate] ${tokyoSnapshot ? '通常画像処理完了' : '完了'}: total_pages=${totalPages}, 総時間=${Date.now() - t0}ms`);

    // 失敗ページ数を集計
    const { count: failedPageCount } = await supabase
      .from('generated_page')
      .select('*', { count: 'exact', head: true })
      .eq('run_id', run.id)
      .eq('status', 'failed');

    const failedPages = failedPageCount ?? 0;

    let sheetPublishMessage = '未実行';
    let sheetPublishFailed = false;
    if (isBuybackSheetPublishDisabled()) {
      sheetPublishMessage = '明示的にスキップ';
      console.log('[generate] Google Sheet更新を明示的にスキップ');
    } else try {
      const buybackSheetAccessToken = await getBuybackSheetAccessToken();
      const publishResult = await publishManmanBuybackSheet({
        supabase,
        runId: run.id,
        accessToken: buybackSheetAccessToken,
        boxPrices,
        pricingSettings,
      });
      sheetPublishMessage = publishResult.status === 'completed'
        ? `${publishResult.rowCount}商品を更新`
        : '対象外のためスキップ';
    } catch (sheetError) {
      sheetPublishFailed = true;
      sheetPublishMessage = sheetError instanceof Error ? sheetError.message : String(sheetError);
      console.error(`[generate] Google Sheet更新失敗（生成画像は完了状態を維持）: ${sheetPublishMessage}`);
    }

    if (postalPageCount !== undefined) {
      try {
        await publishTokyoPostalSheet(supabase, run.id, postalPageCount === 0 && emptyPostalCatalog);
      } catch (error) {
        sheetPublishFailed = true;
        sheetPublishMessage += ' / 郵送シート更新失敗: ' + String(error);
        console.error('[postal-sheet]', error);
      }
    }
    let pickupFailed = false;
    let missingPickupVideos = 0;
    let delivery: Awaited<ReturnType<typeof verifyTokyoDelivery>>;
    if (tokyoSnapshot) {
      let editionId: string | undefined;
      try {
        const edition = await generateStorePickup(run.id, {
          db: supabase, cardImages: tokyoImageBuffers, rarityIcons: rarityIconCache,
          delivery: { storePages: totalPages - (postalPageCount ?? 0),
            ...(postalIncomplete && postalPageCount ? {postalPartial:true} : {}),
            postalPages: postalIncomplete ? null : postalPageCount ?? null, sheetsFailed: sheetPublishFailed },
        });
        editionId = edition?.editionId;
        missingPickupVideos = edition?.pages.filter(page => page.ids.length >= MIN_PICKUP_VIDEO_CARDS && !page.videoFile).length ?? 0;
      } catch (error) {
        pickupFailed = true;
        issues.report('エンジニア対応', '店頭ピックアップ', String(error));
      }
      delivery = await verifyTokyoDelivery(supabase, run.id, editionId);
    }
    const hasFailures = failedPages > 0 || sheetPublishFailed || pickupFailed || missingPickupVideos > 0 ||
      postalIncomplete || delivery?.status === 'failed';

    if (failedPages > 0) {
      console.warn(`[generate] ⚠️ 失敗ページ: ${failedPages}`);
    }

    const completionWarnings = [
      ...(failedPages > 0 ? [`${failedPages}ページが失敗`] : []),
      ...(sheetPublishFailed ? ['Google Sheet更新に失敗'] : []),
      ...(postalIncomplete ? ['Peleka連携・郵送表が未完了'] : []),
      ...(delivery?.status === 'failed' ? ['成果物確認に失敗（' + delivery.reason + '）'] : []),
      ...(pickupFailed ? ['店頭ピックアップ生成に失敗'] : []),
      ...(missingPickupVideos > 0 ? [`店頭ピックアップ${missingPickupVideos}ページは画像のみ公開`] : []),
    ];

    // A queued video is a separate job. Only its verifier can announce the final success.
    if (tokyoSnapshot && !hasFailures && delivery?.status !== 'ready') return;
    await sendDiscordNotification({
      title: hasFailures ? '🟡 Generate ジョブ完了（一部失敗あり）' : '🟢 Generate ジョブ完了',
      description: hasFailures
        ? `画像生成完了。${completionWarnings.join(' / ')}。`
        : '画像生成が正常に完了しました。',
      color: hasFailures ? COLOR.WARNING : COLOR.SUCCESS,
      fields: [
        { name: '生成ページ数', value: `${totalPages}`, inline: true },
        ...(failedPages > 0 ? [{ name: '失敗ページ数', value: `${failedPages}`, inline: true }] : []),
        { name: 'Google Sheet', value: sheetPublishMessage.slice(0, 1024), inline: false },
        { name: '所要時間', value: `${elapsed}s`, inline: true },
      ],
    });

  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    const failedAt = new Date().toISOString();
    const { data: failedRun, error: failureStateError } = await supabase
      .from('run')
      .update({
        status: 'failed',
        error_message: message,
        completed_at: failedAt,
        generate_claimed_at: null,
        generate_claim_token: null,
      })
      .eq('id', run.id)
      .eq('store', STORE_NAME)
      .eq('status', 'running')
      .eq('generate_claim_token', expectedClaimToken)
      .is('generate_done_at', null)
      .select('id')
      .maybeSingle();
    if (failureStateError) {
      console.error(`[generate] Run失敗状態更新失敗: ${failureStateError.message}`);
    } else if (!failedRun) {
      console.warn(`[generate] 古いclaimからのRun失敗更新を拒否: ${run.id}`);
    } else {
      await clearProgress(supabase, run.id);
    }

    // Discord 通知: 失敗
    await sendDiscordNotification({
      title: '🔴 Generate ジョブ失敗',
      description: message,
      color: COLOR.ERROR,
      fields: [
        { name: 'ジョブ', value: 'generate', inline: true },
        { name: 'エラー', value: message.substring(0, 1000) },
      ],
    });

    throw err;
  } finally {
    await issues.notify();
  }
}
