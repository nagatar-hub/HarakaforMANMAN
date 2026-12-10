import sharp from 'sharp';
import type { AssetProfileRow, GeneratedPageRow, LayoutTemplateRow, PreparedCardRow } from '@haraka/shared';
import { matchPickupOrderRows, selectPickupOffers } from '../jobs/generate-store-pickup';
import { pickupCategory, planStorePickup } from '../lib/store-market-pickup';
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
