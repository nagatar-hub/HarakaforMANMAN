import { createHash, randomUUID } from 'node:crypto';
import { mkdir, rename, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import type { SupabaseClient } from '@supabase/supabase-js';
import { FRANCHISES, formatPickupCopy, type Database, type OrderListItemRow, type PreparedCardRow, type TokyoBuybackProductRow } from '@haraka/shared';
import { HARAKA_IMAGES_BUCKET } from '../lib/asset-storage.js';
import { jstDay } from '../lib/generation-date.js';
import { highestReference, pickupCategory, planStorePickup, referenceNote, type PickupOffer } from '../lib/store-market-pickup.js';
import { fetchStorePickupQuotes, indexStoreQuotes } from '../lib/store-pickup-quotes.js';
import { createPickupRenderer } from '../lib/store-pickup-renderer.js';
import { planPickupSummaries } from '../lib/pickup-summary.js';
import { MIN_PICKUP_VIDEO_CARDS, PICKUP_VIDEO_CREDIT } from '../lib/store-pickup-video.js';
import { compilationFiles, encodePickupInputs, INPUT_BUCKET } from './render-pickup-compilation.js';
import { fetchMetadataAccessToken, runCloudRunJob } from '../lib/cloud-run.js';
import type { CompilationCard } from '../lib/store-pickup-video.js';
import type { PickupCompilation, TokyoDeliveryReceipt } from '@haraka/shared';
import { RunIssues } from '../lib/run-issues.js';
import { createSupabaseClientFromSecrets } from '../lib/supabase.js';
import { readPublishedTokyoStorePrices } from '../lib/tokyo-store-rendered.js';
import { STORE_NAME } from '../lib/store.js';

const STORE = 'manman-akihabara';
type Db = SupabaseClient<Database>;
type OrderItem = Pick<OrderListItemRow, 'id' | 'franchise' | 'excel_product_id' | 'expansion' | 'match_status'>;
type Product = Pick<TokyoBuybackProductRow, 'id' | 'franchise' | 'product_type' | 'origins'>;
type Publication = ReturnType<typeof readPublishedTokyoStorePrices>;

function kecakIds(product: Product): string[] {
  if (!Array.isArray(product.origins)) return [];
  return [...new Set<string>(product.origins.flatMap(origin => origin?.source === 'kecak' && typeof origin.id === 'string' ? [origin.id] : []))];
}

async function readCandidates(db: Db, runId: string, snapshotId: string, importId: string, publication: Publication) {
  const cards: PreparedCardRow[] = [];
  const ids = [...publication.prices.keys()];
  for (let offset = 0; offset < ids.length; offset += 75) {
    const result = await db.from('prepared_card').select('*').eq('run_id', runId).in('id', ids.slice(offset, offset + 75)).throwOnError();
    cards.push(...result.data);
  }
  const productIds = [...new Set(cards.flatMap(c => c.source_shinsoku_id ? [c.source_shinsoku_id] : []))];
  const products: Product[] = [];
  for (let offset = 0; offset < productIds.length; offset += 75) {
    const result = await db.from('tokyo_buyback_product').select('id,franchise,product_type,origins')
      .eq('snapshot_id', snapshotId).in('id', productIds.slice(offset, offset + 75)).throwOnError();
    products.push(...result.data);
  }
  const orderIds = [...new Set(products.flatMap(kecakIds))];
  const rows: OrderItem[] = [];
  for (let offset = 0; offset < orderIds.length; offset += 75) {
    const result = await db.from('order_list_item').select('id,franchise,excel_product_id,expansion,match_status')
      .eq('import_id', importId).in('excel_product_id', orderIds.slice(offset, offset + 75)).throwOnError();
    rows.push(...result.data);
  }
  return matchPickupOrderRows(cards, products, rows);
}

export function matchPickupOrderRows(cards: PreparedCardRow[], products: Product[], rows: OrderItem[]) {
  const bySourceId = new Map(products.map(p => [p.id, p]));
  const orderRows = new Map<string, OrderItem[]>();
  for (const row of rows) {
    if (row.match_status === 'invalid' || row.match_status === 'excluded') continue;
    const key = JSON.stringify([row.franchise, row.excel_product_id]);
    orderRows.set(key, [...(orderRows.get(key) ?? []), row]);
  }
  return cards.flatMap(card => {
    const product = card.source_shinsoku_id ? bySourceId.get(card.source_shinsoku_id) : undefined;
    if (!product || product.franchise !== card.franchise || !FRANCHISES.includes(product.franchise) ||
      (product.product_type === 'psa' ? card.grade !== 'PSA10' : card.grade !== 'BOX' && card.grade !== '未開封BOX')) return [];
    const keys = kecakIds(product);
    if (keys.length !== 1) return [];
    const matches = orderRows.get(JSON.stringify([product.franchise, keys[0]]));
    if (matches?.length !== 1 || (card.order_list_item_id && card.order_list_item_id !== matches[0].id)) return [];
    return [{ card, product, row: matches[0] }];
  });
}

export function selectPickupOffers(listed: ReturnType<typeof matchPickupOrderRows>, publication: Publication,
  lookup: ReturnType<typeof indexStoreQuotes>, checkedAt: string) {
  const matched: PickupOffer[] = [];
  const referencePrices: Record<string, unknown> = {};
  for (const { card, product, row } of listed) {
    const saved = publication.prices.get(card.id)!;
    const candidate = { ...card, excel_product_id: row.excel_product_id, origins: product.origins };
    const offers = lookup(candidate);
    const reference = highestReference(offers);
    const category = pickupCategory(card, saved.category, row.expansion);
    referencePrices[card.id] = { franchise: product.franchise, category, checkedAt, orderListItemId: row.id,
      name: card.card_name, number: card.list_no, grade: card.grade, price: saved.high, reference, offers };
    if (reference == null || reference <= 0 || saved.high <= reference) continue;
    matched.push({ card: { ...card, price_high: saved.high, price_low: saved.low }, franchise: product.franchise,
      price: saved.high, reference, category, boxPriceLowEnabled: saved.boxPriceLowEnabled,
      comparedStores: new Set(offers.map(q => q.outlet)).size });
  }
  return { matched, referencePrices };
}

async function discardUnpublishedMedia(db: Db, editionId: string, paths: string[]) {
  if (!paths.length) return;
  try {
    const { data } = await db.from('tokyo_store_pickup_edition').select('id').eq('id', editionId).maybeSingle().throwOnError();
    if (!data) {
      const { error } = await db.storage.from(HARAKA_IMAGES_BUCKET).remove(paths);
      if (error) throw error;
    }
  } catch (error) {
    console.warn('[store-pickup] 未公開素材の削除を保留:', editionId, error);
  }
}

export async function generateStorePickup(runId: string | undefined, options: {
  db?: Db; localOutput?: string; rarityIcons?: Map<string, Buffer>;
  delivery?: TokyoDeliveryReceipt;
  /** The caller has finished rendering the regular sheets. Unselected image buffers can now be released. */
  cardImages?: Map<string, Buffer>;
} = {}) {
  if (STORE_NAME !== STORE || !runId) throw new Error('東京満満のRunを指定してください');
  const db = options.db ?? await createSupabaseClientFromSecrets();
  const { data: run } = await db.from('run').select('id,started_at,tokyo_snapshot_id,order_list_import_id')
    .eq('id', runId).eq('store', STORE).eq('status', 'completed').not('generate_done_at', 'is', null).single().throwOnError();
  if (!run?.tokyo_snapshot_id || !run.order_list_import_id) throw new Error('完了Runの東京価格・注文情報がありません');
  const date = jstDay(new Date(run.started_at));
  if (!options.localOutput && date !== jstDay(new Date())) return;
  const { data: snapshot } = await db.from('tokyo_buyback_snapshot').select('id,order_list_import_id')
    .eq('id', run.tokyo_snapshot_id).eq('store', STORE).eq('order_list_import_id', run.order_list_import_id).single().throwOnError();
  if (!snapshot) throw new Error('東京価格と注文リストの対応が確認できません');
  await db.from('order_list_import').select('id').eq('id', run.order_list_import_id).eq('store', STORE).single().throwOnError();
  const readPages = async () => (await db.from('generated_page').select('id,status,page_label,image_key,tokyo_store_rendered')
    .eq('run_id', runId).eq('kind', 'store').order('id').throwOnError()).data;
  const before = await readPages();
  const publication = readPublishedTokyoStorePrices(before);
  const listed = await readCandidates(db, runId, snapshot.id, run.order_list_import_id, publication);
  const { quotes, checkedAt } = listed.length ? await fetchStorePickupQuotes() : { quotes: [], checkedAt: new Date().toISOString() };
  if (!options.localOutput && jstDay(new Date(checkedAt)) !== date) throw new Error('価格取得中に日付が変わりました');
  const { matched, referencePrices } = selectPickupOffers(listed, publication, indexStoreQuotes(quotes, checkedAt), checkedAt);
  if (options.cardImages) {
    const selectedIds = new Set(matched.map(item => item.card.id));
    for (const id of options.cardImages.keys()) {
      if (!selectedIds.has(id)) options.cardImages.delete(id);
    }
  }
  const editionId = randomUUID();
  const staged: string[] = [];
  const inputs: string[] = [];
  let inputsComplete = true;
  const localCards: CompilationCard[] = [];
  const note = referenceNote(checkedAt, publication.sourceDate);
  const destination = options.localOutput ? join(options.localOutput, date) : undefined;
  if (destination) await mkdir(destination, { recursive: true });
  const issues = new RunIssues([STORE, '店頭ピックアップ動画', runId].join(' '));
  async function saveMedia(index: number | `summary-${number}`, file: string, content: Buffer, type: 'image/png' | 'video/mp4') {
    if (destination) {
      const temporary = join(destination, editionId + '.part');
      try {
        await writeFile(temporary, content);
        await rename(temporary, join(destination, file));
      } finally {
        await rm(temporary, { force: true });
      }
      return;
    }
    const path = `stores/${STORE}/store-pickups/${editionId}/${index}.${type === 'image/png' ? 'png' : 'mp4'}`;
    staged.push(path);
    const { error } = await db.storage.from(HARAKA_IMAGES_BUCKET).upload(path, content, { contentType: type });
    if (error) throw error;
  }
  try {
    const pages = [];
    const summaryPages: {file:string; franchise:string; grade:string; ids:string[]}[] = [];
    if (matched.length) {
      const renderer = await createPickupRenderer(db, options.cardImages, options.rarityIcons);
      const plans = planStorePickup(matched, renderer.layouts);
      for (const [index, plan] of plans.entries()) {
        const { image, page, renderVideo, compilationCards } = await renderer.render(plan, index, publication.sourceDate, checkedAt);
        await saveMedia(index, page.file, image, 'image/png');
        let video: { videoFile: string; videoCredit: string } | undefined;
        if (page.ids.length >= MIN_PICKUP_VIDEO_CARDS) {
          const stagedBeforeVideo = staged.length;
          try {
            const mp4 = await renderVideo();
            const digest = createHash('sha256').update(mp4).digest('hex').slice(0, 16);
            const videoFile = page.file.replace(/-[\da-f]{16}\.png$/, '-' + digest + '.mp4');
            await saveMedia(index, videoFile, mp4, 'video/mp4');
            video = { videoFile, videoCredit: PICKUP_VIDEO_CREDIT };
          } catch (error) {
            // An interrupted upload can leave a blob even when Storage returned an error.
            await discardUnpublishedMedia(db, editionId, staged.slice(stagedBeforeVideo));
            issues.report('エンジニア対応', page.franchise + ' ' + page.pageTitle, '動画生成・保存失敗: ' + String(error));
          }
        }
        if (destination) localCards.push(...compilationCards);
        else try {
          const key = editionId + '/' + index + '.json';
          inputs.push(key);
          const { error } = await db.storage.from(INPUT_BUCKET).upload(key, encodePickupInputs(compilationCards), {contentType:'application/json'});
          if (error) throw error;
        } catch (error) {
          inputsComplete = false;
          issues.report('エンジニア対応', 'まとめ動画の素材保存', String(error));
        }
        pages.push({ ...page, ...video });
      }
      // Keep this derivative out of the source pages, video inputs and delivery count.
      const start = staged.length;
      try {
        for (const [index, plan] of planPickupSummaries(plans, renderer.layouts).entries()) {
          const { image, page } = await renderer.render(plan, index, publication.sourceDate, checkedAt, true);
          const file = 'summary-' + page.file;
          await saveMedia(`summary-${index}`, file, image, 'image/png');
          summaryPages.push({file, franchise: page.franchise, grade: page.grade, ids: page.ids});
        }
      } catch (error) {
        if (destination) throw error;
        summaryPages.length = 0;
        await discardUnpublishedMedia(db, editionId, staged.slice(start));
        issues.report('エンジニア対応', 'ピックアップ20点まとめ', String(error));
      }
    }
    if (JSON.stringify(await readPages()) !== JSON.stringify(before)) throw new Error('照合中に店頭表が更新されました');
    const requestId = randomUUID();
    let tiktok: PickupCompilation | undefined;
    if (destination && localCards.length) {
      try {
        const files = await compilationFiles(localCards, checkedAt, publication.sourceDate);
        await writeFile(join(destination,files.result.coverFile),files.cover);
        await writeFile(join(destination,files.result.videoFile),files.video);
        tiktok = files.result;
      } catch (error) { issues.report('エンジニア対応','まとめ動画',String(error)); }
    }
    const manifest = { ...(tiktok ? { tiktok } : {}), ...(!destination && pages.length && inputsComplete ? {compilationInputs:true} : {}), editionId, runId, orderListImportId: run.order_list_import_id, startedAt: run.started_at,
      date, sourceDate: publication.sourceDate, checkedAt, note, storePageVersions: publication.storePageVersions, pages,
      ...(summaryPages.length ? { summaryPages } : {}),
      ...(options.delivery ? {delivery: options.delivery} : {}) };
    if (destination) {
      await writeFile(join(destination, '一覧コピー.txt'), formatPickupCopy(pages.map(page => ({ ...page, note }))));
      const temporary = join(destination, editionId + '.json');
      await writeFile(temporary, JSON.stringify(manifest, null, 2));
      await rename(temporary, join(destination, 'manifest.json'));
    } else {
      if (date !== jstDay(new Date())) throw new Error('画像生成中に日付が変わりました');
      await db.from('tokyo_store_pickup_edition').insert({ id: editionId, run_id: runId,
        business_date: date, checked_at: checkedAt, manifest, reference_prices: referencePrices,
        ...(pages.length ? { compilation_id: requestId, compilation_started_at: new Date().toISOString(),
          compilation_status: inputsComplete ? 'queued' : 'failed' } : {}) }).throwOnError();
      if (pages.length && inputsComplete) {
        try {
          await runCloudRunJob({
            jobName: process.env.GENERATE_JOB_NAME?.trim() || 'haraka-manman-akihabara-generate',
            projectId: process.env.GCP_PROJECT_ID || 'spectre-tomstocks-20260227',
            region: process.env.GCP_LOCATION || process.env.GCP_REGION || 'asia-northeast1', taskCount: 1,
            tokenFetcher: fetchMetadataAccessToken,
            containerOverrides: [{env: [
              {name:'JOB_NAME',value:'render-pickup-compilation'}, {name:'PICKUP_EDITION_ID',value:editionId},
              {name:'COMPILATION_REQUEST_ID',value:requestId},
              ...(options.delivery ? [{name:'TOKYO_DELIVERY_RUN_ID',value:runId}] : []),
            ]}],
          });
        } catch (error) {
          await db.from('tokyo_store_pickup_edition').update({compilation_status:'failed'}).eq('id',editionId)
            .eq('compilation_id',requestId).eq('compilation_status','queued');
          issues.report('エンジニア対応','まとめ動画の起動',String(error));
        }
      }
    }
    const videoCount = pages.filter(page => page.videoFile).length;
    console.log(`[store-pickup] 注文リスト掲載 ${listed.length}件 / ピックアップ ${matched.length}件・画像${pages.length}枚・動画${videoCount}本`);
    return manifest;
  } catch (error) {
    await discardUnpublishedMedia(db, editionId, staged);
    if (inputs.length) try {
      const {data} = await db.from('tokyo_store_pickup_edition').select('id').eq('id',editionId).maybeSingle().throwOnError();
      if (!data) await db.storage.from(INPUT_BUCKET).remove(inputs);
    } catch (cleanupError) { console.warn('[store-pickup] まとめ素材の削除を保留',editionId,cleanupError); }
    throw error;
  } finally {
    if (!destination) await issues.notify();
  }
}
