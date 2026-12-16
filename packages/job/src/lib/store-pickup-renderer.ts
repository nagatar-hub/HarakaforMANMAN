import { createHash } from 'node:crypto';
import sharp from 'sharp';
import { FRANCHISE_JA, FRANCHISE_STORAGE_SLUG, type AssetProfileRow, type Database } from '@haraka/shared';
import type { SupabaseClient } from '@supabase/supabase-js';
import { downloadTemplateAsset } from './asset-storage.js';
import { formatGenerationDate, parseBusinessDate } from './generation-date.js';
import { composePage } from './image-composer.js';
import { pickupCopyLine, type PickupPlan } from './store-market-pickup.js';
import { renderStorePickupVideo } from './store-pickup-video.js';
import { prepareTokyoRenderableCards } from './tokyo-renderable-cards.js';
import { pickupSummaryPaper } from './pickup-summary.js';

async function addPickupBanners(image: Buffer) {
  const { width } = await sharp(image).metadata();
  if (!width) throw new Error('店頭画像の幅が取得できません');
  const height = Math.ceil(width * 0.052);
  const fontSize = Math.max(1, Math.floor(height * 0.72));
  const phrase = '秋葉原最高価格で買取中！';
  const repeats = Math.ceil(width / (fontSize * phrase.length)) + 2;
  // Close the full-width exclamation mark's side bearings where the phrases meet.
  const kern = -fontSize / 4;
  const ticker = Array.from({ length: repeats }, (_, i) =>
    `<tspan dx="${i === 0 ? 0 : kern}">${phrase.slice(0, -1)}</tspan><tspan dx="${kern}">！</tspan>`).join('');
  const band = Buffer.from(`<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}">
    <rect width="100%" height="100%" fill="#000"/>
    <text x="${-fontSize * 0.6}" y="${height * 0.79}" transform="skewX(-8)" fill="#e7bf55"
      font-family="Noto Sans CJK JP, Noto Sans JP, Meiryo, Yu Gothic, sans-serif" font-size="${fontSize}" font-weight="900">${ticker}</text>
  </svg>`);
  return sharp(image).extend({ top: height, bottom: height, left: 0, right: 0, background: '#000' })
    .composite([{ input: band, gravity: 'north' }, { input: band, gravity: 'south' }]).png().toBuffer();
}

export async function renderPickupImage(plan: PickupPlan, profile: AssetProfileRow, template: Buffer, back: Buffer,
  images: Map<string, Buffer>, sourceDate: string, rarityIconBuffers = new Map<string, Buffer>()) {
  const { layout } = plan;
  const box = plan.grade === 'BOX';
  const image = await composePage({
    templateBuffer: template, cardBackBuffer: back, cards: plan.items.map(o => o.card), layout: layout.layout_config,
    assetProfile: profile, gridCols: layout.grid_cols, cardImageBuffers: images, requireCardImages: true,
    rarityIconBuffers, dateText: formatGenerationDate(parseBusinessDate(sourceDate)), skipPriceLow: !box,
    priceLowText: box && !plan.boxPriceLowEnabled ? '-' : undefined,
    layoutAdjust: layout.layout_config.layoutAdjust, rowPriceAdjust: layout.layout_config.rowPriceAdjust,
    rowCardAdjust: layout.layout_config.rowCardAdjust, totalSlots: layout.total_slots,
  });
  return addPickupBanners(image);
}

export async function createPickupRenderer(db: SupabaseClient<Database>, cachedImages?: ReadonlyMap<string, Buffer>,
  rarityIcons?: Map<string, Buffer>) {
  const [layouts, profiles] = await Promise.all([
    db.from('layout_template').select('*').eq('store', 'manman-akihabara').eq('kind', 'store').eq('is_active', true).throwOnError(),
    db.from('asset_profile').select('*').eq('store', 'manman-akihabara').throwOnError(),
  ]);
  const assets = new Map<string, Promise<Buffer>>();
  function asset(path: string | null, driveId: string | null) {
    const key = JSON.stringify([path, driveId]);
    const buffer = assets.get(key) ?? downloadTemplateAsset({ supabase: db, storagePath: path, driveId, accessToken: '' });
    assets.set(key, buffer);
    return buffer;
  }
  const faces = new Map<string, Buffer>(cachedImages);
  const papers = new Map<string, Buffer>();
  async function render(plan: PickupPlan, index: number, sourceDate: string, checkedAt: string, summary = false) {
    const profile = profiles.data.find(row => row.franchise === plan.franchise);
    if (!profile) throw new Error('東京店頭プロファイルがありません: ' + plan.franchise);
    const cards = plan.items.map(o => o.card);
    const missing = cards.filter(card => !faces.has(card.id));
    const images = missing.length ? (await prepareTokyoRenderableCards(missing)).buffers : new Map<string, Buffer>();
    for (const card of cards) {
      const cached = faces.get(card.id);
      if (cached) images.set(card.id, cached);
      if (!images.has(card.id)) throw new Error('店頭商品の画像を確認できません: ' + card.card_name);
      faces.set(card.id, images.get(card.id)!);
    }
    const [template, back] = await Promise.all([asset(plan.layout.template_storage_path, null), asset(plan.layout.card_back_storage_path, profile.card_back_image)]);
    const key = plan.franchise + '/' + plan.grade;
    if (summary && !papers.has(key)) papers.set(key, await pickupSummaryPaper(template, plan));
    const image = await renderPickupImage(plan, profile, summary ? papers.get(key)! : template, back, images, sourceDate, rarityIcons);
    const digest = createHash('sha256').update(image).digest('hex').slice(0, 16);
    const category = plan.category.replace(/[^\p{L}\p{N}ー・_-]/gu, '_');
    const file = [String(index + 1).padStart(2, '0'), FRANCHISE_STORAGE_SLUG[plan.franchise], category, digest].join('-') + '.png';
    const renderVideo = () => renderStorePickupVideo({
      sheet: image,
      cards: plan.items.map(({ card, price, reference, comparedStores }) => ({
        image: images.get(card.id)!, price, reference, comparedStores,
        name: card.card_name,
        details: [card.list_no && !/^'?-$/u.test(card.list_no) ? card.list_no : '', plan.grade].filter(Boolean).join(' '),
      })),
      cardBack: plan.franchise === 'Pokemon' ? undefined : back,
      checkedAt,
    });
    const compilationCards = plan.items.map(({ card, price, reference }) => ({
      id: card.id, image: images.get(card.id)!, price, reference,
      cardBack: plan.franchise === 'Pokemon' ? undefined : back,
    }));
    return { image, renderVideo, compilationCards, page: { franchise: plan.franchise, grade: plan.grade, category: plan.category, pageTitle: plan.pageTitle,
      checkedAt, heading: FRANCHISE_JA[plan.franchise] + '｜' + plan.category, file, ids: cards.map(c => c.id),
      lines: plan.items.map(pickupCopyLine) } };
  }
  return { layouts: layouts.data, render };
}
