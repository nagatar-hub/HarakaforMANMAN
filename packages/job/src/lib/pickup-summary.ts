import sharp from 'sharp';
import type { LayoutTemplateRow } from '@haraka/shared';
import type { PickupPlan } from './store-market-pickup.js';

const slots = 20;
const cols = 5;
const left = 70, pitch = 230, width = 180, priceHeight = 38;

// Keep the order of the actual published sheets, merging categories but never
// printing a different title, grade or BOX low-price rule under the same header.
export function planPickupSummaries(plans: PickupPlan[], layouts: LayoutTemplateRow[]) {
  const groups = new Map<string, PickupPlan[]>();
  const seen = new Set<string>();
  for (const plan of plans) {
    const key = [plan.franchise, plan.grade, plan.grade === 'BOX' && plan.boxPriceLowEnabled].join('/');
    const group = groups.get(key) ?? [];
    group.push(plan);
    groups.set(key, group);
  }
  const result: PickupPlan[] = [];
  for (const group of groups.values()) {
    const first = group[0];
    const box = first.grade === 'BOX';
    const base = layouts.find(l => l.store === 'manman-akihabara' && l.is_active && l.kind === 'store'
      && l.franchise === first.franchise && l.slug === (box ? 'box_30' : 'store_20'));
    if (!base || base.total_slots !== (box ? 30 : 16)) throw Error('20点まとめ用の元台紙がありません: ' + first.franchise);
    const rows = [0,1,2,3].map(i => {
      const priceHighY = (box ? 522 : 567) + 320*i;
      return { cardY: priceHighY - (box ? 214 : 252), priceHighY, priceLowY: priceHighY + priceHeight };
    });
    const layout: LayoutTemplateRow = { ...base, grid_cols: cols, total_slots: slots,
      layout_config: { ...base.layout_config, rows, cardWidth: width, cardHeight: box ? 210 : 250,
        startX: left, priceStartX: left, colWidth: pitch, priceBoxWidth: width, priceBoxHeight: priceHeight,
        layoutAdjust: undefined, rowPriceAdjust: undefined, rowCardAdjust: undefined } };
    const all = group.flatMap(p => p.items);
    for (const item of all) {
      if (seen.has(item.card.id)) throw Error('ピックアップ商品が重複しています');
      seen.add(item.card.id);
    }
    for (let i = 0; i < all.length; i += slots) {
      result.push({ ...first, layout, items: all.slice(i, i + slots), category: '20点まとめ',
        pageTitle: first.grade + ' まとめ ' + (i / slots + 1) + '/' + Math.ceil(all.length / slots) });
    }
  }
  return result;
}

// The Tokyo "store_20" artwork actually has 16 baked-in labels. Replace only
// the old price strips, interpolating the background above/below each strip.
export async function pickupSummaryPaper(template: Buffer, plan: PickupPlan) {
  const box = plan.grade === 'BOX';
  const { data, info } = await sharp(template).removeAlpha().toColourspace('srgb').raw().toBuffer({ resolveWithObject: true });
  if (info.width !== 1240 || info.height !== 1760 || info.channels !== 3) throw Error('20点まとめの台紙サイズが異なります');
  const stride = info.width * info.channels;
  for (const y of box ? [478,744,1013,1278,1538] : [570,890,1211,1532]) {
    // Last BOX label ends at 1601, the printed footer starts at 1605.
    const start = y - 10, end = y + (box ? 64 : 48);
    for (let row = start+1; row < end; row++) {
      const ratio = (row-start)/(end-start);
      for (let x = 0; x < stride; x++) {
        data[row*stride+x] = Math.round(data[start*stride+x]*(1-ratio) + data[end*stride+x]*ratio);
      }
    }
  }
  const labels = plan.layout.layout_config.rows.flatMap(row => Array.from({ length: cols }, (_, i) => {
    const x = left + i*pitch - 2;
    return '<rect x="'+x+'" y="'+(row.priceHighY-2)+'" width="184" height="42" fill="#ff0"/>' +
      (box ? '<rect x="'+x+'" y="'+(row.priceLowY-2)+'" width="184" height="42" fill="#fff"/>' : '');
  }));
  const overlay = Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" width="1240" height="1760" stroke="black" stroke-width="4">'+labels.join('')+'</svg>');
  return sharp(data, { raw: info }).composite([{ input: overlay }]).png().toBuffer();
}
