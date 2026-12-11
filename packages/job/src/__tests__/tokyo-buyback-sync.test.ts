import { normalizeStorePricingSettings } from '@haraka/shared';
import {
  compareTokyoSourceProducts, runTokyoBuybackSync, tokyoProductCandidates,
  type TokyoCandidate,
} from '../jobs/tokyo-buyback-sync';
import { blueRocketCardName, blueRocketModelNumber, blueRocketPsaCandidates } from '../lib/blue-rocket';
import { buildTokyoPreparedCards } from '../lib/tokyo-normal-cards';
import type { ShinsokuPostalProduct } from '@haraka/shared';

const SETTINGS = normalizeStorePricingSettings({});
const OBSERVED_AT = '2026-09-09T05:00:00.000Z';
const OFFICIAL: ShinsokuPostalProduct = { id: 'IAP1', franchise: 'Pokemon', name: 'カイ',
  modelNumber: '236/172', productType: 'PSA10', price: 100000, imageUrl: 'official.jpg' };
/** ブルーロケット公開APIの PSA10 行。 */
const blueRocket = (price: number, name = 'カイ', modelNumber = '236/172'): TokyoCandidate => ({
  source: 'blue_rocket', id: `api:laox:${price}`, franchise: 'Pokemon', name, modelNumber, productType: 'PSA10',
  sourcePrice: price, observedAt: OBSERVED_AT });
const kecak = (price: number) => tokyoProductCandidates([
  { id: 'k1', excel_product_id: 'k1', franchise: 'Pokemon', card_name: 'カイ', list_no: '236/172', grade: 'PSA10', match_status: 'matched', source_price: price },
], [], []);

test('lineup takes KECAK and Blue Rocket PSA and BOX from the checker; bank and Avirile are ignored', () => {
  const candidates = tokyoProductCandidates([
    { id: 'k1', excel_product_id: 'k1', franchise: 'Pokemon', card_name: 'カイ', list_no: '236/172', grade: 'PSA10', match_status: 'unmatched', source_price: 70000 },
    { id: 'k2', excel_product_id: 'k2', franchise: 'Pokemon', card_name: '素体', list_no: '1', grade: 'S', match_status: 'matched', source_price: 1 },
    { id: 'k3', excel_product_id: 'k3', franchise: 'WEISS SCHWARZ', card_name: '旧KECAKヴァイス', list_no: '1', grade: 'PSA10', match_status: 'matched', source_price: 80000 },
    { id: 'ky', excel_product_id: 'ky', franchise: 'YU-GI-OH!', card_name: 'KECAK遊戯除外', list_no: 'Y/001', grade: 'PSA10', match_status: 'matched', source_price: 9000 },
  ], [
    { source_product_id: 2, category: 'pokemon', name: 'バンクのみ', full_name: null, model_number: '2' },
    { source_product_id: 3, category: 'one_piece', name: 'ブルロケBOX', full_name: null, model_number: null },
  ], [
    { source_product_id: 2, shop_id: 3, condition_id: 1, edition_id: 0, buy_price: 9000 },
    { source_product_id: 3, shop_id: 13, condition_id: 2, edition_id: 0, buy_price: 8000 },
    { source_product_id: 2, shop_id: 11, condition_id: 1, edition_id: 0, buy_price: 9500 },
    { source_product_id: 3, shop_id: 11, condition_id: 2, edition_id: 0, buy_price: 8500 },
  ]);
  expect(candidates.map(row => [row.source, row.productType, row.sourcePrice])).toEqual([
    ['kecak', 'PSA10', 70000], ['kecak', 'PSA10', 80000], ['blue_rocket', 'PSA10', 9500], ['blue_rocket', 'BOX', 8500]]);
  expect(candidates.some(row => row.franchise === 'YU-GI-OH!')).toBe(false);
});

test('checker Blue Rocket BOX offers outside the Tokyo business date never enter the lineup', () => {
  const products = [{ source_product_id: 2, category: 'pokemon', name: 'BOX', full_name: null, model_number: null }];
  const candidates = tokyoProductCandidates([], products, [
    { source_product_id: 2, shop_id: 11, condition_id: 2, edition_id: 0, buy_price: 9000, source_updated_at: '2026-09-23T00:30:00+09:00' },
    { source_product_id: 2, shop_id: 11, condition_id: 2, edition_id: 1, buy_price: 9500, source_updated_at: '2026-09-22T23:30:00+09:00' },
    { source_product_id: 2, shop_id: 11, condition_id: 2, edition_id: 2, buy_price: 9800, source_updated_at: null },
  ], { businessDate: '2026-09-23' });
  expect(candidates.map(row => [row.source, row.sourcePrice])).toEqual([['blue_rocket', 9000]]);
});

test('branch quotes keep exact edition and condition and exclude stale or unsupported offers', () => {
  const product = { source_product_id: 2, category: 'pokemon', name: 'テスト', full_name: null, model_number: '1/1' };
  const offer = { source_product_id: 2, shop_id: 11, condition_id: 1, edition_id: 0,
    buy_price: 10000, source_updated_at: OBSERVED_AT };
  const rows = tokyoProductCandidates([], [product], [
    { ...offer, shop_id: 73, buy_price: 18000, source_updated_at: '2026-09-06T05:00:00Z' },
    { ...offer, shop_id: 73, edition_id: 2, buy_price: 24000 },
    { ...offer, shop_id: 73, condition_id: 2, buy_price: 30000 },
    { ...offer, shop_id: 51, buy_price: 16000 }, offer,
  ], { businessDate: '2026-09-09', maxPriceAgeDays: 1 });
  expect(rows.map(row => [row.id, row.shopQuotes])).toEqual([
    ['2:1:2', [{ shopId: 73, rawPrice: 24000 }]],
    ['2:2:0', [{ shopId: 73, rawPrice: 30000 }]],
    ['2:1:0', [{ shopId: 11, rawPrice: 10000 }]],
  ]);
});

test.each([false, true])('duplicate offers for a branch retain its maximum in either order (reversed=%s)', reversed => {
  const product = { source_product_id: 2, category: 'pokemon', name: 'テスト', full_name: null, model_number: '1/1' };
  const offer = { source_product_id: 2, shop_id: 11, condition_id: 1, edition_id: 0, buy_price: 125000 };
  const offers = [offer, { ...offer, buy_price: 115000 }, { ...offer, shop_id: 73, buy_price: 120000 }];
  const rows = tokyoProductCandidates([], [product], reversed ? offers.reverse() : offers);
  expect(rows).toHaveLength(1);
  expect(rows[0]).toMatchObject({ shopId: 11, sourcePrice: 125000,
    shopQuotes: [{ shopId: 11, rawPrice: 125000 }, { shopId: 73, rawPrice: 120000 }] });
});

test('a previous-day KECAK order list keeps its lineup row but never prices as today', () => {
  const rows = [{ id: 'k1', excel_product_id: 'k1', franchise: 'Pokemon', card_name: 'カイ', list_no: '236/172',
    grade: 'PSA10', match_status: 'matched', source_price: 130000 }];
  const current = tokyoProductCandidates(rows, [], [], { businessDate: '2026-09-23', kecakBusinessDate: '2026-09-23' });
  const stale = tokyoProductCandidates(rows, [], [], { businessDate: '2026-09-23', kecakBusinessDate: '2026-09-22' });
  expect(current.map(row => [row.source, row.sourcePrice])).toEqual([['kecak', 130000]]);
  // 商品はラインアップに残るが、前日の金額は比較へ出さない。
  expect(stale.map(row => [row.source, row.sourcePrice])).toEqual([['kecak', null]]);
  // 他ソースが当日価格を持てば、そちらだけで掲載が続く。
  expect(compareTokyoSourceProducts(stale, [OFFICIAL], SETTINGS, OBSERVED_AT).products
    .map(product => [product.selected_high_source, product.source_price])).toEqual([['shinsoku', 100000]]);
  const alone = compareTokyoSourceProducts(stale, [], SETTINGS, OBSERVED_AT);
  expect(alone.products).toEqual([]);
  // 「不正な価格」ではなく「当日でないので不参加」として報告する。
  expect(alone.unmatched.map(row => row.reason)).toEqual(['stale_price']);
});

test('KECAK, Shinsoku and Blue Rocket compete after applying their own rates', () => {
  const result = compareTokyoSourceProducts([...kecak(110000), blueRocket(100000)], [OFFICIAL], SETTINGS, OBSERVED_AT);
  expect(result.products).toHaveLength(1);
  expect(result.products[0]).toMatchObject({ id: 'IAP1', name: 'カイ', image_url: 'official.jpg',
    source_price: 110000, price_high: 104000, price_low: 104000,
    selected_high_source: 'kecak', selected_low_source: 'kecak' });
  expect(result.products[0].origins.map(origin => [origin.source, origin.rawPrice])).toEqual([
    ['kecak', 110000], ['blue_rocket', 100000], ['shinsoku', 100000]]);
  expect(result.priceSources).toEqual({ IAP1: { source: 'kecak', source_id: 'k1', price: 110000 } });
  expect(result.unmatched).toEqual([]);
});

test('the highest discounted price wins even when another source has a higher raw price', () => {
  const settings = normalizeStorePricingSettings({ tokyo_source_discount_rates: {
    blue_rocket: { high: 0.30, low: 0.30 }, shinsoku: { high: 0.00, low: 0.00 } } });
  const result = compareTokyoSourceProducts([blueRocket(120000)], [OFFICIAL], settings, OBSERVED_AT);
  // ブルロケ84,000円より、減額後100,000円のシンソクを採用する。
  expect(result.products[0]).toMatchObject({ source_price: 100000, price_high: 100000, price_low: 100000,
    selected_high_source: 'shinsoku', selected_low_source: 'shinsoku' });
});

test('high and low both come from the chosen source; equal raw prices go to the higher discounted price', () => {
  const settings = normalizeStorePricingSettings({ tokyo_source_discount_rates: {
    kecak: { high: 0.05, low: 0.20 }, shinsoku: { high: 0.10, low: 0.10 } } });
  const result = compareTokyoSourceProducts(kecak(100000), [OFFICIAL], settings, OBSERVED_AT);
  expect(result.products[0]).toMatchObject({ price_high: 95000, selected_high_source: 'kecak',
    price_low: 80000, selected_low_source: 'kecak' });
});

test('a Blue Rocket BOX publishes on its own and only Shinsoku supplies the catalog id', () => {
  const candidates = tokyoProductCandidates([], [
    { source_product_id: 9, category: 'one_piece', name: 'ブースターパック', full_name: null, model_number: null, image_url: 'checker.jpg' },
  ], [
    { source_product_id: 9, shop_id: 11, condition_id: 2, edition_id: 0, buy_price: 50000 },
  ]);
  const shinsokuOnly: ShinsokuPostalProduct = { id: 'IAY1', franchise: 'YU-GI-OH!', name: '青眼の白龍',
    modelNumber: 'LB01-JP000', productType: 'PSA10', price: 80000, imageUrl: 'y.jpg' };
  const result = compareTokyoSourceProducts(candidates, [shinsokuOnly], SETTINGS, OBSERVED_AT);
  const byName = Object.fromEntries(result.products.map(product => [product.name, product]));
  expect(byName['ブースターパック']).toMatchObject({ id: expect.stringMatching(/^TOKYO_[0-9a-f]{64}$/),
    source_price: 50000, selected_high_source: 'blue_rocket', image_url: 'checker.jpg', product_type: 'box' });
  expect(byName['青眼の白龍']).toMatchObject({ id: 'IAY1', price_high: 76000, price_low: 76000,
    selected_high_source: 'shinsoku' });
});

test('KECAK ONE PIECE PSA10 joins the Shinsoku variant only when its DB tag fixes the label', () => {
  const row = (id: string, card_name: string, list_no: string, tag: string | null) => ({ id, excel_product_id: id,
    franchise: 'ONE PIECE', card_name, list_no, grade: 'PSA10', match_status: 'matched', source_price: 120000,
    db_card: tag === null ? null : { tag } });
  const shinsoku = (id: string, name: string, modelNumber: string): ShinsokuPostalProduct => ({
    id, franchise: 'ONE PIECE', name, modelNumber, productType: 'PSA10', price: 98000, imageUrl: null });
  const official = [
    shinsoku('IAO-sabo', 'サボ(パラレル/漫画背景/漫画絵)', 'OP13-120'),
    shinsoku('IAO-sabo-red', 'サボ(レッドパラレル/漫画背景/漫画絵)', 'OP13-120'),
    shinsoku('IAO-ace-red', 'ポートガス・Ｄ・エース(レッドパラレル/漫画背景/漫画絵)', 'OP13-119'),
    shinsoku('IAO-zoro', 'ロロノア・ゾロ(コンパス背景)', 'OP06-118'),
  ];
  const result = compareTokyoSourceProducts(tokyoProductCandidates([
    row('k-sabo', 'サボ', 'OP13-120', 'コミパラ'),
    row('k-ace', 'ポートガス・D・エース', 'OP13-119', 'コミパラ/レッド'),
    row('k-zoro', 'ロロノア・ゾロ', 'OP06-118', '2周年'),
  ], [], []), official, SETTINGS, OBSERVED_AT);
  const sources = (id: string) => result.products.find(product => product.id === id)?.origins.map(origin => origin.source);
  expect(sources('IAO-sabo')).toEqual(['kecak', 'shinsoku']);
  expect(sources('IAO-sabo-red')).toEqual(['shinsoku']);
  expect(sources('IAO-ace-red')).toEqual(['kecak', 'shinsoku']);
  expect(sources('IAO-zoro')).toEqual(['shinsoku']);
  expect(result.products.find(product => product.id === 'IAO-sabo')?.name).toBe('サボ(パラレル/漫画背景/漫画絵)');
  expect(result.products.flatMap(product => product.origins).some(origin => 'matchName' in origin)).toBe(false);
  expect(result.products.filter(product => product.id.startsWith('TOKYO_')).map(product => product.name)).toEqual(['ロロノア・ゾロ']);

  // Shinsoku に同じ柄が無ければ、タグ付きでも従来の識別子＝商品IDのまま。
  const alone = (tag: string | null) => compareTokyoSourceProducts(
    tokyoProductCandidates([row('k-uta', 'ウタ', 'EB03-061', tag)], [], []), official, SETTINGS, OBSERVED_AT)
    .products.find(product => product.origins.some(origin => origin.source === 'kecak'))?.id;
  expect(alone('コミパラ')).toBe(alone(null));

  // 価格の無いシンソク商品や、同じ識別子のシンソク商品が2件ある時も寄せない（KECAK 単独の商品IDを変えず、曖昧で消さない）。
  const kecakId = (official: ShinsokuPostalProduct[]) => compareTokyoSourceProducts(
    tokyoProductCandidates([row('k-uta', 'ウタ', 'EB03-061', 'コミパラ')], [], []), official, SETTINGS, OBSERVED_AT)
    .products.find(product => product.origins.some(origin => origin.source === 'kecak'))?.id;
  const uta = shinsoku('IAO-uta', 'ウタ(パラレル/漫画背景/漫画絵)', 'EB03-061');
  expect(kecakId([uta])).toBe('IAO-uta');
  expect(kecakId([{ ...uta, price: null }])).toBe(alone(null));
  expect(kecakId([uta, { ...uta, id: 'IAO-uta-2', price: 97000 }])).toBe(alone(null));
});

test('reviewed KECAK DB cards join their image-confirmed Shinsoku product by id', () => {
  const kecak = tokyoProductCandidates([{ id: 'k-p055', excel_product_id: 'k-p055', franchise: 'ONE PIECE',
    card_name: 'Monkey.D.Luffy', list_no: 'P-055', grade: 'PSA10', match_status: 'matched', source_price: 45000,
    db_card_id: 'c5a2eb2a-d968-47e2-b28b-8489ebb9ccd7', db_card: { tag: 'プロモ' } }], [], []);
  const basket: ShinsokuPostalProduct = { id: 'IAO2600003872', franchise: 'ONE PIECE',
    name: 'モンキー・D・ルフィ(英語版/COLLEGE BASKETBALL US VOYAGE)', modelNumber: 'P-055', productType: 'PSA10', price: 34000, imageUrl: null };
  const merged = compareTokyoSourceProducts(kecak, [basket], SETTINGS, OBSERVED_AT).products;
  expect(merged).toEqual([expect.objectContaining({ id: 'IAO2600003872', name: basket.name,
    origins: [expect.objectContaining({ source: 'kecak' }), expect.objectContaining({ source: 'shinsoku' })] })]);
  const kecakOnly = compareTokyoSourceProducts([{ ...kecak[0], dbCardId: null }], [basket], SETTINGS, OBSERVED_AT)
    .products.find(product => product.origins[0].source === 'kecak')!.id;
  expect(kecakOnly).toMatch(/^TOKYO_/);
  expect(compareTokyoSourceProducts(kecak, [{ ...basket, price: null }], SETTINGS, OBSERVED_AT)
    .products.find(product => product.origins[0].source === 'kecak')!.id).toBe(kecakOnly);
});

test('DRAGON BALL PSA keeps the exact KECAK row image and rarity with its rounded price', () => {
  const sourceImage = 'https://fexadnveyuqduiujewrc.supabase.co/storage/v1/object/public/cards/e13bf30e-c07d-46f9-9b84-580a9ef17046.png';
  const wrongImage = 'https://fexadnveyuqduiujewrc.supabase.co/storage/v1/object/public/cards/1843d25e-14f3-48e0-a01c-2365db66c4ec.20260318_7cd34b.jpg';
  const candidates = tokyoProductCandidates([{
    id: 'order-row', excel_product_id: '1e25f3a6-ede6-4e46-be77-46332c6418e6', franchise: 'DRAGON BALL',
    card_name: 'ゴジータ：BR', list_no: 'FB09-121', grade: 'PSA10', match_status: 'matched', source_price: 249900,
    image_url: sourceImage, rarity: 'SCR☆☆', db_card_id: '194b1b23-db17-4754-9ef7-ccd5d5158429',
  }], [], []);
  expect(candidates[0]).toMatchObject({ imageUrl: sourceImage, rarity: 'SCR☆☆' });

  const result = compareTokyoSourceProducts(candidates, [], SETTINGS, OBSERVED_AT);
  expect(result.products[0]).toMatchObject({ source_price: 249900, price_high: 237000, price_low: 237000,
    origins: [expect.objectContaining({ imageUrl: sourceImage, rarity: 'SCR☆☆' })] });
  const mapping = {
    provider: 'tcgmp', provider_product_id: '123', source_shinsoku_id: result.products[0].id,
    franchise: 'DRAGON BALL', product_type: 'psa', name: 'ゴジータ：BR', model_number: 'FB09-121',
    tcgmp_product_id: '123', tcgmp_sku: 'sku', sha256: 'a'.repeat(64),
    image_url: `https://abyecthqjjssegwazhwm.supabase.co/storage/v1/object/public/haraka-images/card-images/manman-akihabara/tcgmp/${'a'.repeat(64)}.png`,
    verified_at: '2026-11-15T00:00:00Z',
    evidence: { no_sample: true, no_slab: true, variant_confirmed: true, note: 'reviewed' },
  } as any;
  const dbCard = { id: '194b1b23-db17-4754-9ef7-ccd5d5158429', store: 'manman-akihabara',
    franchise: 'DRAGON BALL', card_name: 'ゴジータ：BR', grade: 'PSA10', list_no: 'FB09-121',
    image_url: wrongImage, alt_image_url: null, image_status: 'alive', tag: 'TOP' } as any;
  const [prepared] = buildTokyoPreparedCards('run', {
    snapshot: { store: 'manman-akihabara', business_date: '2026-11-15', settings: SETTINGS },
    products: result.products,
  } as any, [mapping], [dbCard]);
  expect(prepared).toMatchObject({ image_url: sourceImage, alt_image_url: null, rarity: 'SCR☆☆',
    db_card_id: dbCard.id, tag: 'TOP', price_high: 237000, price_low: 237000 });
});

test('DRAGON BALL PSA source evidence fails closed when unsafe or conflicting, while legacy snapshots keep fallback', () => {
  const safeImage = 'https://fexadnveyuqduiujewrc.supabase.co/storage/v1/object/public/cards/source.png';
  const dbImage = 'https://fexadnveyuqduiujewrc.supabase.co/storage/v1/object/public/cards/db.png';
  const row = { id: 'db', store: 'manman-akihabara', franchise: 'DRAGON BALL', card_name: 'ゴジータ：BR',
    grade: 'PSA10', list_no: 'FB09-121', image_url: dbImage, alt_image_url: null, image_status: 'alive', tag: 'TOP' } as any;
  const product = { id: 'dragon', franchise: 'DRAGON BALL', product_type: 'psa', name: 'ゴジータ：BR',
    model_number: 'FB09-121', image_url: null, source_price: 249900, price_high: 230000, price_low: 230000 };
  const prepare = (origins: object[]) => buildTokyoPreparedCards('run', {
    snapshot: { store: 'manman-akihabara', business_date: '2026-11-15', settings: SETTINGS },
    products: [{ ...product, origins }],
  } as any, [], [row])[0];
  const [legacyCandidate] = tokyoProductCandidates([{ id: 'legacy', excel_product_id: 'legacy', franchise: 'DRAGON BALL',
    card_name: 'ゴジータ：BR', list_no: 'FB09-121', grade: 'PSA10', match_status: 'matched', source_price: 249900,
    db_card_id: 'db' }], [], []);
  expect(legacyCandidate).not.toHaveProperty('imageUrl');
  expect(legacyCandidate).not.toHaveProperty('rarity');
  expect(prepare([legacyCandidate])).toMatchObject({ image_url: dbImage, rarity: null });
  expect(prepare([{ source: 'kecak', id: 'unsafe', dbCardId: 'db', imageUrl: 'http://evil.test/card.png', rarity: 'SCR☆☆' }]))
    .toMatchObject({ image_url: null, alt_image_url: null, rarity: 'SCR☆☆', db_card_id: 'db' });

  const conflict = compareTokyoSourceProducts([
    { source: 'kecak', id: 'same', franchise: 'DRAGON BALL', name: 'ゴジータ：BR', modelNumber: 'FB09-121',
      productType: 'PSA10', sourcePrice: 249900, imageUrl: safeImage, rarity: 'SCR☆☆' },
    { source: 'kecak', id: 'same', franchise: 'DRAGON BALL', name: 'ゴジータ：BR', modelNumber: 'FB09-121',
      productType: 'PSA10', sourcePrice: 249900, imageUrl: dbImage, rarity: 'SCR★' },
  ], [], SETTINGS, OBSERVED_AT);
  expect(conflict.products).toEqual([]);
  expect(conflict.unmatched.map(entry => entry.reason)).toEqual(['ambiguous', 'ambiguous']);
});

test('KECAK source image and rarity remain absent from non-Dragon-PSA candidates and snapshots', () => {
  const image_url = 'https://fexadnveyuqduiujewrc.supabase.co/storage/v1/object/public/cards/source.png';
  const base = { grade: 'PSA10', match_status: 'matched', source_price: 10000, image_url, rarity: 'source-rarity' };
  const candidates = tokyoProductCandidates([
    { ...base, id: 'p', excel_product_id: 'p', franchise: 'Pokemon', card_name: 'カイ', list_no: '236/172' },
    { ...base, id: 'o', excel_product_id: 'o', franchise: 'ONE PIECE', card_name: 'ウタ', list_no: 'OP09-002' },
    { ...base, id: 'w', excel_product_id: 'w', franchise: 'WEISS SCHWARZ', card_name: 'ヴァイス', list_no: 'W/001' },
    { ...base, id: 'b', excel_product_id: 'b', franchise: 'DRAGON BALL', card_name: '[1BOX]BOX', list_no: null,
      grade: '未開封BOX' },
  ], [], []);
  for (const candidate of candidates) {
    expect(candidate).not.toHaveProperty('imageUrl');
    expect(candidate).not.toHaveProperty('rarity');
  }
  expect(compareTokyoSourceProducts(candidates, [], SETTINGS, OBSERVED_AT).products.map(product => product.image_url))
    .toEqual([null, null, null, null]);
});

test('the two reviewed Tokyo BOX aliases merge sources, keep canonical names and preserve ambiguity', () => {
  const box = (source: 'kecak' | 'blue_rocket', id: string, franchise: string, name: string, sourcePrice: number): TokyoCandidate => ({
    source, id, franchise, name, modelNumber: null, productType: 'BOX', sourcePrice,
  });
  const dragon = compareTokyoSourceProducts([
    box('kecak', 'kecak-db', 'DRAGON BALL', '[1BOX]BRIGHTNESS OF HOPE', 7956),
  ], [{ id: 'shinsoku-db', franchise: 'DRAGON BALL', name: 'FB11  BRIGHTNESS OF HOPE', modelNumber: null,
    productType: 'BOX', price: 6800, imageUrl: 'db.jpg' }], SETTINGS, OBSERVED_AT);
  expect(dragon.products).toEqual([expect.objectContaining({ id: 'shinsoku-db', name: 'BRIGHTNESS OF HOPE FB11',
    source_price: 7956, price_high: 7000, price_low: 7000,
    origins: [expect.objectContaining({ source: 'kecak', rawPrice: 7956 }), expect.objectContaining({ source: 'shinsoku', rawPrice: 6800 })] })]);

  const pokemonBase = box('kecak', 'base', 'Pokemon', '30th CELEBRATION プレミアムデッキセット エーフィ・ブラッキー', 17442);
  const baseId = 'TOKYO_89554178d9b12af706c94ebab6edd2ce2d71ed7a92d39cd009557d03f47ad4ff';
  expect(compareTokyoSourceProducts([pokemonBase], [], SETTINGS, OBSERVED_AT).products[0].id).toBe(baseId);
  const pokemon = compareTokyoSourceProducts([
    { ...pokemonBase, id: 'kecak-pokemon', name: '[1BOX]30th CELEBRATION プレミアムデッキセット エーフィ・ブラッキー' },
    box('blue_rocket', 'blue-pokemon', 'Pokemon', '30th CELEBRATION プレミアムデッキセット エーフィ・ブラッキー プレミアムデッキ', 19000),
    box('blue_rocket', 'blue-language', 'Pokemon', '30th CELEBRATION プレミアムデッキセット エーフィ・ブラッキー 英語版', 15000),
  ], [], SETTINGS, OBSERVED_AT);
  expect(pokemon.products).toHaveLength(2);
  expect(pokemon.products.find(product => product.id === baseId)).toMatchObject({
    name: '30th CELEBRATION プレミアムデッキセット エーフィ・ブラッキー', source_price: 19000,
    price_high: 17000, price_low: 17000,
    origins: [expect.objectContaining({ source: 'kecak', rawPrice: 17442 }), expect.objectContaining({ source: 'blue_rocket', rawPrice: 19000 })],
  });
  expect(pokemon.products.find(product => product.name.endsWith('英語版'))).toBeDefined();

  const image = (name: string) => `https://fexadnveyuqduiujewrc.supabase.co/storage/v1/object/public/goods/${name}.jpg`;
  const prepared = buildTokyoPreparedCards('run', {
    snapshot: { store: 'manman-akihabara', business_date: '2026-10-06', settings: SETTINGS },
    products: [dragon.products[0], pokemon.products.find(product => product.id === baseId)!],
  } as any, [], [
    { id: 'db-dragon', store: 'manman-akihabara', franchise: 'DRAGON BALL',
      card_name: '[1BOX]BRIGHTNESS OF HOPE', grade: '未開封BOX', list_no: null,
      image_url: image('dragon'), alt_image_url: null, image_status: 'alive', tag: 'BOX' },
    { id: 'db-pokemon', store: 'manman-akihabara', franchise: 'Pokemon',
      card_name: '[1BOX]30th CELEBRATION プレミアムデッキセット エーフィ・ブラッキー', grade: '未開封BOX', list_no: null,
      image_url: image('pokemon'), alt_image_url: null, image_status: 'alive', tag: 'BOX' },
  ] as any);
  expect(prepared.map(row => [row.card_name, row.image_url, row.tag])).toEqual([
    ['BRIGHTNESS OF HOPE FB11', image('dragon'), 'BOX'],
    ['30th CELEBRATION プレミアムデッキセット エーフィ・ブラッキー', image('pokemon'), 'BOX'],
  ]);

  const ambiguous = compareTokyoSourceProducts([
    box('kecak', 'kecak-a', 'DRAGON BALL', '[1BOX]BRIGHTNESS OF HOPE', 7956),
    box('kecak', 'kecak-b', 'DRAGON BALL', 'FB11  BRIGHTNESS OF HOPE', 6800),
  ], [], SETTINGS, OBSERVED_AT);
  expect(ambiguous.products).toEqual([]);
  expect(ambiguous.unmatched.map(row => row.reason)).toEqual(['ambiguous', 'ambiguous']);
});

test('the reviewed ONE PIECE Heroines BOX aliases stay separate and use their Shinsoku catalog ids', () => {
  const box = (id: string, name: string, sourcePrice: number): TokyoCandidate => ({
    source: 'blue_rocket', id, franchise: 'ONE PIECE', name, modelNumber: null, productType: 'BOX', sourcePrice,
  });
  const result = compareTokyoSourceProducts([
    box('27386:2:0', 'エクストラブースター ONE PIECE Heroines Edition【EB-03】', 11500),
    box('34005:2:0', 'エクストラブースター ONE PIECE Heroines Edition vol.2【EB-05】', 13000),
  ], [
    { id: 'IAO2500004120', franchise: 'ONE PIECE', name: 'EB03 Heroines edition ヒロインズエディション',
      modelNumber: null, productType: 'BOX', price: 11600, imageUrl: 'eb03.jpg' },
    { id: 'IAX2600019047', franchise: 'ONE PIECE', name: 'EB05 Heroines Edition Vol.2　ヒロインズエディション Vol.2',
      modelNumber: null, productType: 'BOX', price: 12000, imageUrl: 'eb05.jpg' },
  ], SETTINGS, OBSERVED_AT);

  expect(result.products).toEqual([
    expect.objectContaining({ id: 'IAO2500004120', name: 'EB03 Heroines edition ヒロインズエディション',
      source_price: 11600, price_high: 11000, selected_high_source: 'shinsoku',
      origins: [expect.objectContaining({ source: 'blue_rocket', rawPrice: 11500 }),
        expect.objectContaining({ source: 'shinsoku', rawPrice: 11600 })] }),
    expect.objectContaining({ id: 'IAX2600019047', name: 'EB05 Heroines Edition Vol.2　ヒロインズエディション Vol.2',
      source_price: 13000, price_high: 11000, selected_high_source: 'blue_rocket',
      origins: [expect.objectContaining({ source: 'blue_rocket', rawPrice: 13000 }),
        expect.objectContaining({ source: 'shinsoku', rawPrice: 12000 })] }),
  ]);
  expect(result.unmatched).toEqual([]);
});

test.each([null, 0, -1, 1.5, NaN, Infinity, 100000001])('an invalid price %s never reaches a published product', price => {
  const result = compareTokyoSourceProducts([], [{ ...OFFICIAL, price }], SETTINGS, OBSERVED_AT);
  expect(result.products).toEqual([]);
  expect(result.priceSources).toEqual({});
  expect(result.unmatched).toEqual([
    { candidate: expect.objectContaining({ source: 'shinsoku', id: 'IAP1' }), reason: 'invalid_price' },
  ]);
});

test('rows without a model number, with split source prices, or discounted to zero stay unpublished', () => {
  const noModel = compareTokyoSourceProducts([], [{ ...OFFICIAL, id: 'no-model', modelNumber: '  ' }], SETTINGS, OBSERVED_AT);
  expect(noModel.products).toEqual([]);
  expect(noModel.unmatched.map(row => row.reason)).toEqual(['missing_model']);

  const split = compareTokyoSourceProducts([], [{ ...OFFICIAL, id: 'a', price: 10000 },
    { ...OFFICIAL, id: 'b', price: 20000 }], SETTINGS, OBSERVED_AT);
  expect(split.products).toEqual([]);
  expect(split.unmatched.map(row => row.reason)).toEqual(['ambiguous', 'ambiguous']);

  const tiny = compareTokyoSourceProducts([], [{ ...OFFICIAL, id: 'tiny', price: 1 }], SETTINGS, OBSERVED_AT);
  expect(tiny.products).toEqual([]);
  expect(tiny.unmatched.map(row => row.reason)).toEqual(['zero_after_discount']);
});

test('a single absurd source price is excluded from the comparison instead of becoming the price', () => {
  const result = compareTokyoSourceProducts([...kecak(130000), blueRocket(99999999)],
    [{ ...OFFICIAL, price: 123000 }], SETTINGS, OBSERVED_AT);
  expect(result.products).toHaveLength(1);
  // 99,999,999 は他2社の中央値 126,500 の 790 倍。除外して KECAK 130,000 を採用する。
  expect(result.products[0]).toMatchObject({ source_price: 130000, price_high: 123000,
    selected_high_source: 'kecak', selected_low_source: 'kecak' });
  expect(result.products[0].origins.map(origin => [origin.source, origin.rawPrice, origin.excluded ?? false])).toEqual([
    ['kecak', 130000, false], ['blue_rocket', 99999999, true], ['shinsoku', 123000, false],
  ]);
});

test('the outlier guard is configurable and keeps legitimate price gaps', () => {
  const group = (blueRocketPrice: number, guard: { max_median_ratio: number; max_source_price: number }) =>
    compareTokyoSourceProducts([...kecak(50000), blueRocket(blueRocketPrice)], [{ ...OFFICIAL, price: 50000 }],
      normalizeStorePricingSettings({ tokyo_outlier_guard: guard }), OBSERVED_AT);
  const lenient = { max_median_ratio: 10, max_source_price: 10_000_000 };
  // 200,000 / 50,000 = 4倍。正常な価格差なので除外しない。
  expect(group(200000, lenient).products[0]).toMatchObject({ selected_high_source: 'blue_rocket', source_price: 200000 });
  // 同じ値でも倍率を 3 に絞れば除外される。
  expect(group(200000, { ...lenient, max_median_ratio: 3 }).products[0]).toMatchObject({ selected_high_source: 'kecak', source_price: 50000 });
  // 倍率では届かない単独の高値も、元価格上限で切れる。
  expect(group(200000, { ...lenient, max_source_price: 150000 }).products[0]).toMatchObject({ selected_high_source: 'kecak', source_price: 50000 });
});

test('a lone source is judged by the absolute ceiling only, and an over-ceiling product stays unpublished', () => {
  const guard = normalizeStorePricingSettings({ tokyo_outlier_guard: { max_median_ratio: 10, max_source_price: 1_000_000 } });
  const lone = (price: number) => compareTokyoSourceProducts([blueRocket(price, 'ルフィ', '100/100')], [], guard, OBSERVED_AT);
  // 比較相手が居なくても上限以下なら公開する。
  expect(lone(900000).products[0]).toMatchObject({ source_price: 900000, selected_high_source: 'blue_rocket' });
  const over = lone(9000000);
  expect(over.products).toEqual([]);
  expect(over.unmatched.map(row => row.reason)).toEqual(['outlier_price']);
});

test.each([
  [10098, 0.05, 9000],
  [100000, 0.07, 93000],
  [141780, 0.02, 138000],
  [1250000, 0.02, 1225000],
])('Tokyo floors the discounted %i yen quote to whole thousands at every price level', (raw, rate, expected) => {
  const settings = normalizeStorePricingSettings({
    tokyo_source_discount_rates: { blue_rocket: { high: rate, low: rate } },
  });
  for (const productType of ['PSA10', 'BOX'] as const) {
    const candidate = { ...blueRocket(raw), productType, shopQuotes: [{ shopId: 11, rawPrice: raw }] };
    const result = compareTokyoSourceProducts([candidate], [], settings, OBSERVED_AT);
    expect(result.products[0]).toMatchObject({
      price_high: expected, price_low: expected,
      origins: [{ highPrice: expected, lowPrice: expected, shopQuotes: [{ highPrice: expected, lowPrice: expected }] }],
    });
  }
});

test('Blue Rocket labels keep only the card name and a usable model number', () => {
  expect(blueRocketCardName('Nのゾロアークex SAR [M2a 242/193](ハイクラスパック「MEGAドリームex」)')).toBe('Nのゾロアークex');
  expect(blueRocketCardName('MレックウザEX: プロモ[S8a-P 024/025](プロモカードパック)')).toBe('MレックウザEX');
  expect(blueRocketCardName('R団のサンダー(25th): プロモ[025 008](プロモ)')).toBe('R団のサンダー(25th)');
  expect(blueRocketCardName('ピカチュウVMAX（バンザイピカチュウ）[S-P 123/S-P]')).toBe('ピカチュウVMAX');
  expect(blueRocketCardName('ミュウ ふしぎなしっぽ[CP5 030/028]')).toBe('ミュウ');
  // 言語違い・1ED・エラー版は名前に残す（日本語版・通常版として掲載しない）。
  expect(blueRocketCardName('ピカチュウ AR [151C 173/151]【中国語版】(スカーレット&バイオレット)')).toBe('ピカチュウ(中国語版)');
  expect(blueRocketCardName('ミュウツー R :1ED [CP6 049/087](コンセプトパック)')).toBe('ミュウツー(1ED)');
  expect(blueRocketCardName('ニンフィアEX RR :1ED [CP3 026/032](x) エラー版')).toBe('ニンフィアEX(1ED)(エラー版)');
  expect(blueRocketModelNumber('062/SV/P')).toBe('062/SV-P');
  expect(blueRocketModelNumber(' 242/193 ')).toBe('242/193');
  expect(blueRocketModelNumber('085')).toBeNull();
  expect(blueRocketModelNumber('0307/07')).toBeNull();
});

test('Blue Rocket rows whose model exists under another name are skipped instead of listed twice', () => {
  const lineup = [
    { franchise: 'Pokemon', name: 'カイ', modelNumber: '236/172', productType: 'PSA10' as const },
    { franchise: 'Pokemon', name: 'ピカチュウ【P】', modelNumber: '218/SV-P', productType: 'PSA10' as const },
  ];
  const rows = [
    { id: 'sheet:2', name: 'カイ', modelNumber: '236/172', price: 1, imageUrl: null },
    { id: 'sheet:3', name: 'ピカチュウ', modelNumber: '218/SV-P', price: 2, imageUrl: null },
    { id: 'sheet:4', name: 'ヒトカゲ', modelNumber: '051/049', price: 3, imageUrl: null },
  ];
  const { used, skipped } = blueRocketPsaCandidates(rows, lineup);
  expect(used.map(row => row.id)).toEqual(['sheet:2', 'sheet:4']);
  expect(skipped).toEqual([{ name: 'ピカチュウ', modelNumber: '218/SV-P', price: 2 }]);
});

test('non-Tokyo jobs reject before accessing any DB or external source', async () => {
  const store = process.env.STORE_NAME;
  try {
    for (const name of ['manman', 'oripark', 'manman-tokyo', '']) {
      process.env.STORE_NAME = name;
      await expect(runTokyoBuybackSync({ dryRun: true })).rejects.toThrow('東京満満専用');
    }
  } finally {
    if (store === undefined) delete process.env.STORE_NAME; else process.env.STORE_NAME = store;
  }
});
