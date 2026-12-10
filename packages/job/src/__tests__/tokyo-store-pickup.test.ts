import sharp from 'sharp';
import type { AssetProfileRow, GeneratedPageRow, LayoutTemplateRow, PreparedCardRow } from '@haraka/shared';
import { matchPickupOrderRows, selectPickupOffers } from '../jobs/generate-store-pickup';
import { pickupCategory, planStorePickup, type PickupOffer } from '../lib/store-market-pickup';
import { renderPickupImage } from '../lib/store-pickup-renderer';
import type { StoreQuote } from '../lib/store-pickup-quotes';
import { recordTokyoStorePrices, readPublishedTokyoStorePrices } from '../lib/tokyo-store-rendered';

const displayDate = { year: '2026', month: '12', day: '10' };
const card = { id: 'card', franchise: 'Pokemon', card_name: 'ピカチュウ', source_shinsoku_id: 'PSA01',
  grade: 'PSA10', list_no: '001/002', tag: 'TOP', price_high: 10100, price_low: 10000 } as PreparedCardRow;
const product = { id: 'PSA01', franchise: 'Pokemon' as const, product_type: 'psa' as const, origins: [{ source: 'kecak', id: 'K1' }] };
const row = { id: 'row', franchise: 'Pokemon' as const, excel_product_id: 'K1', expansion: null, match_status: 'matched' as const };
const page = { id: 'page', status: 'generated', image_key: 'store/image.png', page_label: 'TOP-2',
  tokyo_store_rendered: recordTokyoStorePrices([card], displayDate, false, true, 1) } as GeneratedPageRow;
const quote = (price: number) => ({ price } as StoreQuote);

function offers(categories: string[]): PickupOffer[] {
  return categories.map((category, index) => ({
    card: { ...card, id: String(index), grade: category === 'BOX' ? 'BOX' : 'PSA10' },
    category, franchise: 'Pokemon', price: 20000 - index, reference: 10000, boxPriceLowEnabled: false,
  }));
}
function layouts(...slots: number[]): LayoutTemplateRow[] {
  return slots.map(n => ({
    id: 'store_' + n, store: 'manman-akihabara', franchise: 'Pokemon', kind: 'store',
    is_active: true, slug: 'store_' + n, total_slots: n, priority: 1,
  } as LayoutTemplateRow));
}

test.each([
  { groups: [4, 4, 1], counts: [4, 5], slots: [4, 6] },
  { groups: [4, 4, 2], counts: [4, 6], slots: [4, 6] },
  { groups: [9], counts: [4, 5], slots: [4, 6] },
  { groups: [2, 2], counts: [4], slots: [4] },
  { groups: [1], counts: [1], slots: [1] },
])('少数掲載をまとめ、$groups の商品を $slots 枠に $counts 件載せる', ({ groups, counts, slots }) => {
  const input = offers(groups.flatMap((count, i) => Array<string>(count).fill('分類' + i)));
  const plans = planStorePickup([...input].reverse(), layouts(1, 2, 4, 6, 9, 24));
  expect(plans.map(p => p.items.length)).toEqual(counts);
  expect(plans.map(p => p.layout.total_slots)).toEqual(slots);
  expect(plans.flatMap(p => p.items)).toEqual(input);
  if (groups.length === 1 && plans.length === 2) expect(plans.map(p => p.pageTitle)).toEqual(['分類0 1/2', '分類0 2/2']);
});

test('12月10日の掲載内訳では小カテゴリの4商品だけを混合し、4商品と3商品の単一カテゴリを保つ', () => {
  const input = offers(['ピカチュウ', 'ピカチュウ', 'サポート', 'その他', 'ピカチュウ', 'ピカチュウ',
    'その他', 'その他', 'イーブイ', 'AR/SAR', 'サポート']);
  const plans = planStorePickup(input, layouts(1, 2, 4, 6));
  expect(plans.map(p => [p.category, p.items.length, p.layout.total_slots])).toEqual([
    ['ピカチュウ', 4, 4], ['カテゴリ混合', 4, 4], ['その他', 3, 4],
  ]);
  expect(plans[1].items.map(o => o.category)).toEqual(['サポート', 'イーブイ', 'AR/SAR', 'サポート']);
  expect(plans.flatMap(p => p.items.map(o => o.card.id)).sort()).toEqual(input.map(o => o.card.id).sort());
});

test('別タイトル・PSA・BOX下段金額設定は少数でも別の表にする', () => {
  const input = offers(['その他', 'BOX', 'BOX', 'その他']);
  input[2].boxPriceLowEnabled = true;
  input[3] = { ...input[3], franchise: 'ONE PIECE', card: { ...input[3].card, franchise: 'ONE PIECE' } };
  const slot = layouts(4)[0];
  const plans = planStorePickup(input, [slot, { ...slot, slug: 'box_4' }, { ...slot, franchise: 'ONE PIECE' }]);
  expect(plans.map(p => [p.franchise, p.grade, p.boxPriceLowEnabled, p.items.length])).toEqual([
    ['Pokemon', 'PSA10', false, 1], ['Pokemon', 'BOX', false, 1], ['Pokemon', 'BOX', true, 1],
    ['ONE PIECE', 'PSA10', false, 1],
  ]);
});

test('6枠未設定時は4枠で再配分し、大枠しかない商材では既存の大枠を使う', () => {
  const nine = offers(Array<string>(9).fill('その他'));
  const fourOnly = planStorePickup(nine, layouts(4));
  expect(fourOnly.map(p => p.items.length)).toEqual([3, 3, 3]);
  const largeOnly = planStorePickup(nine, layouts(30));
  expect(largeOnly.map(p => [p.layout.total_slots, p.items.length])).toEqual([[30, 9]]);
});

test('描画した枠と表示設定を保存し、取得できない旧ページや重複する店頭価格を公開しない', () => {
  const cards = [card, { ...card, id: 'overflow' }];
  expect(recordTokyoStorePrices(cards, displayDate, true, true, 1).cards).toEqual({ card: { high: 10100, low: 10000 } });
  expect(recordTokyoStorePrices(cards, displayDate, true, false, 1).cards.card.low).toBeNull();
  expect(page.tokyo_store_rendered!.cards.card.low).toBeNull();
  expect(readPublishedTokyoStorePrices([page]).storePageVersions).toEqual({ page: page.image_key });
  expect(() => readPublishedTokyoStorePrices([{ ...page, tokyo_store_rendered: null }])).toThrow('再生成');
  expect(() => readPublishedTokyoStorePrices([{ ...page, status: 'pending' }])).toThrow();
  expect(() => readPublishedTokyoStorePrices([page, { ...page, id: 'duplicate' }])).toThrow('重複');
});

test('同じ注文リストの正確な商材・IDだけを使い、未描画の編集額、同額以下、比較不能を除く', () => {
  const edited = { ...card, price_high: 990000, price_low: 500000 };
  const publication = readPublishedTokyoStorePrices([page]);
  const matched = matchPickupOrderRows([edited], [product], [row]);
  expect(matched).toHaveLength(1);
  expect(matchPickupOrderRows([card], [product], [{ ...row, franchise: 'ONE PIECE' }])).toEqual([]);
  expect(matchPickupOrderRows([card], [product], [row, { ...row, id: 'different' }])).toEqual([]);
  expect(matchPickupOrderRows([card], [{ ...product, origins: [{ source: 'shinsoku', id: 'K1' }] }], [row])).toEqual([]);
  const selected = (prices: number[]) => selectPickupOffers(matched, publication, () => prices.map(quote), '2026-12-10T06:00:00Z').matched;
  expect(selected([10000, 9000])[0]).toMatchObject({ price: 10100, reference: 10000, card: { price_high: 10100, price_low: null } });
  expect(selected([10100, 9000])).toEqual([]);
  expect(selected([10101])).toEqual([]);
  expect(selected([])).toEqual([]);
});

test.each([800, 1240])('%ipxの東京店頭テンプレで上下の黒帯に金文字が端まで詰まって続く', async width => {
  expect(pickupCategory(card, 'TOP', null)).toBe('ピカチュウ');
  const layout = { id: 'tokyo', store: 'manman-akihabara', franchise: 'Pokemon', kind: 'store', is_active: true,
    grid_cols: 1, total_slots: 1, slug: 'one', priority: 1,
    layout_config: { dateX: 700, dateY: 50, cardWidth: 54, cardHeight: 65, startX: 10, colWidth: 54, priceStartX: 10,
      priceBoxWidth: 75, priceBoxHeight: 23, rows: [{ cardY: 25, priceHighY: 95, priceLowY: 121 }] } } as LayoutTemplateRow;
  const profile = { grid_cols: 1, font_family: 'sans-serif', price_format: '¥{price}' } as AssetProfileRow;
  const offer = { card, price: 10100, reference: 10000, franchise: 'Pokemon' as const, category: 'ピカチュウ', boxPriceLowEnabled: false };
  const plans = planStorePickup([offer], [layout, { ...layout, id: 'other', store: 'oripark', priority: 99 },
    { ...layout, id: 'postal', kind: 'postal', priority: 100 }]);
  expect(plans.map(plan => plan.layout.id)).toEqual(['tokyo']);
  const template = await sharp({ create: { width, height: 300, channels: 3, background: '#fff' } }).png().toBuffer();
  const face = await sharp({ create: { width: 54, height: 65, channels: 3, background: '#256a91' } }).png().toBuffer();
  const image = await renderPickupImage(plans[0], profile, template, face, new Map([[card.id, face]]), '2026-12-10');
  const height = Math.ceil(width * 0.052);
  expect(await sharp(image).metadata()).toMatchObject({ width, height: 300 + 2 * height, format: 'png' });
  const band = (top: number) => sharp(image).extract({ left: 0, top, width, height }).removeAlpha().raw().toBuffer();
  const upper = await band(0);
  expect(upper.equals(await band(height + 300))).toBe(true);
  expect([...upper.subarray(0, 3)]).toEqual([0, 0, 0]);
  expect(upper.includes(Buffer.from([231, 191, 85]))).toBe(true);
  // Inspect the rendered pixels, including both edges and the join after each '！'.
  let blankColumns = 0;
  let longestGap = 0;
  for (let x = 0; x < width; x++) {
    let hasInk = false;
    for (let y = 0; y < height && !hasInk; y++) {
      hasInk = upper[(y * width + x) * 3] > 32;
    }
    blankColumns = hasInk ? 0 : blankColumns + 1;
    longestGap = Math.max(longestGap, blankColumns);
  }
  expect(longestGap).toBeLessThanOrEqual(Math.ceil(height * 0.25));
});
