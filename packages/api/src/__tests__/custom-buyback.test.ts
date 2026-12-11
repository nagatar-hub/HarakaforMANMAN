import assert from 'node:assert/strict';
import { afterEach, test } from 'node:test';
import {
  applyCustomBuybackBulkPrice,
  buildCustomBuybackCatalogOrFilter,
  buildKaitoriCheckerCatalogOrFilter,
  customBuybackRoutes,
  isCustomBuybackFranchise,
  mapKaitoriCheckerCatalogCard,
  mapTokyoCatalogCard,
  matchCustomBuybackRefreshCards,
  parseCustomBuybackCatalogIds,
  parseCustomBuybackCatalogQuery,
  parseCustomBuybackCreate,
  parseCustomBuybackPricePatch,
  parseCustomBuybackSheetPatch,
  publishedCustomBuybackList,
  usesKaitoriChecker,
} from '../routes/custom-buyback.js';

const originalToken = process.env.ORDER_LIST_IMPORT_API_TOKEN;

test('gallery copy follows the generated page slots and original prices', () => {
  const pages = [
    { id: 'p1', page_index: 0, image_url: 'first.png', status: 'generated' as const, rendered_revision: 4, item_ids: ['b', 'a'] },
    { id: 'p3', page_index: 2, image_url: 'third.png', status: 'generated' as const, rendered_revision: 4, item_ids: ['c'] },
  ];
  const log = ['a', 'b', 'c'].map((id, index) => ({ item_id: id, card_name: id, list_no: null, final_price_high: 1000 + index }));
  assert.deepEqual(publishedCustomBuybackList(4, pages, log), {
    pages: [{ id: 'p1', image_url: 'first.png' }, { id: 'p3', image_url: 'third.png' }],
    items: [
      { card_name: 'b', list_no: null, final_price_high: 1001 },
      { card_name: 'a', list_no: null, final_price_high: 1000 },
      { card_name: 'c', list_no: null, final_price_high: 1002 },
    ],
  });
  assert.equal(publishedCustomBuybackList(5, pages, log), null);
  assert.equal(publishedCustomBuybackList(4, pages, []), null);
  assert.equal(publishedCustomBuybackList(4, [pages[0]], log), null);
  assert.equal(publishedCustomBuybackList(4, [pages[0], { ...pages[1], item_ids: ['b'] }], log), null);
  assert.equal(publishedCustomBuybackList(4, [pages[0], { ...pages[1], status: 'failed' }], log), null);
});

test('Tokyo catalog carries only the already discounted Shinsoku price and stable item ID', () => {
  const psa = mapTokyoCatalogCard({ snapshot_id: 'snapshot', id: 'shinsoku-123', franchise: 'Pokemon',
    product_type: 'psa', name: 'カイ', model_number: '236/172', image_url: null,
    source_price: 10000, price_high: 9700, price_low: 9000, selected_high_source: 'kecak',
    selected_low_source: 'shinsoku', origins: ['kecak','bank'] }, '2026-09-07');
  assert.equal(psa.price_high, 9700);
  assert.equal(psa.shop_name, 'KECAK');
  assert.equal(psa.price_low, null);
  assert.equal(psa.price_source, 'shinsoku');
  assert.equal(psa.source, 'shinsoku');
  assert.equal(psa.id, 'shinsoku-123');
  assert.equal(psa.source_product_id, null);
  assert.equal(psa.list_no, '236/172');
  assert.equal(psa.grade, 'PSA10');
  assert.equal(psa.price_source_date, '2026-09-07');
  const box = mapTokyoCatalogCard({ snapshot_id: 'snapshot', id: 'box-123', franchise: 'Pokemon',
    product_type: 'box', name: 'BOX', model_number: null, image_url: null,
    source_price: 10000, price_high: 9600, price_low: 9600, selected_high_source: 'avirile',
    selected_low_source: 'avirile', origins: ['aviril'] }, '2026-09-07');
  assert.equal(box.tag, 'BOX');
  assert.equal(box.price_high, 9600);
  assert.equal(box.shop_name, 'アヴィリール');
  assert.equal(mapTokyoCatalogCard({ snapshot_id: 'snapshot', id: 'extoreca-box', franchise: 'Pokemon',
    product_type: 'box', name: 'BOX', model_number: null, image_url: null,
    source_price: 10000, price_high: 9000, price_low: 9000, selected_high_source: 'extoreca',
    selected_low_source: 'extoreca', origins: ['extoreca'] }, '2026-09-07').shop_name, 'エクストレカ');
  // Pre-comparison snapshots carry no selected source and keep the original label.
  assert.equal(mapTokyoCatalogCard({ snapshot_id: 'snapshot', id: 'legacy', franchise: 'Pokemon',
    product_type: 'box', name: 'BOX', model_number: null, image_url: null, source_price: 10000,
    price_high: 9600, price_low: null, selected_high_source: null, selected_low_source: null,
    origins: [] }, '2026-09-07').shop_name, 'シンソク郵送買取');
  assert.equal(parseCustomBuybackCatalogIds({ prepared_card_ids: ['box-123'] }, 'shinsoku').ok, false);
  assert.equal(parseCustomBuybackCatalogIds({ catalog_ids: ['box-123', 'box-123'] }, 'shinsoku').ok, false);
  assert.deepEqual(parseCustomBuybackCatalogIds({ catalog_ids: ['box-123'] }, 'shinsoku'), { ok: true, value: ['box-123'] });
});

test('Tokyo catalog uses the adopted Blue Rocket origin branch and preserves other source labels', () => {
  const row = { snapshot_id: 'snapshot', id: 'psa-1', franchise: 'Pokemon' as const,
    product_type: 'psa' as const, name: 'カイ', model_number: '236/172', image_url: null,
    source_price: 10000, price_high: 9500, price_low: 9000,
    selected_high_source: 'blue_rocket' as const, selected_low_source: 'blue_rocket' as const };
  for (const [origin, expected] of [
    [{ source: 'blue_rocket', shopId: 44 }, 'Blue Rocket（ブルロケ）郵送買取'],
    [{ source: 'blue_rocket', shopId: 54, shopName: '記録時の大阪店名' }, '記録時の大阪店名'],
    [{ source: 'blue_rocket', id: 'api:laox:123' }, 'Blue Rocket（ブルロケ）秋葉原LAOX店'],
    [{ source: 'blue_rocket', id: 'api:akihabara:123' }, 'Blue Rocket（ブルロケ）秋葉原店'],
    [{ source: 'blue_rocket', id: '123:1:0', shopId: 73, shopName: 'Blue Rocket（ブルロケ）秋葉原末広町店' },
      'Blue Rocket（ブルロケ）秋葉原末広町店'],
    [{ source: 'blue_rocket' }, 'Blue Rocket'],
  ] as const) {
    const card = mapTokyoCatalogCard({ ...row, origins: [{ source: 'shinsoku' }, origin] }, '2026-11-18');
    assert.equal(card.shop_name, expected);
    assert.equal(card.price_high, 9500);
    assert.equal(card.id, 'psa-1');
  }
  assert.equal(mapTokyoCatalogCard({ ...row, selected_high_source: 'kecak', origins: [
    { source: 'blue_rocket', shopId: 44 }, { source: 'kecak', shopName: 'must not override KECAK' },
  ] }, '2026-11-18').shop_name, 'KECAK');
});

afterEach(() => {
  if (originalToken === undefined) delete process.env.ORDER_LIST_IMPORT_API_TOKEN;
  else process.env.ORDER_LIST_IMPORT_API_TOKEN = originalToken;
});

test('custom buyback API fails closed without the internal token', async () => {
  delete process.env.ORDER_LIST_IMPORT_API_TOKEN;
  const response = await customBuybackRoutes.request('/custom-buyback/sheets');
  assert.equal(response.status, 503);
});

test('custom buyback API rejects an invalid bearer token', async () => {
  process.env.ORDER_LIST_IMPORT_API_TOKEN = 'a'.repeat(32);
  const response = await customBuybackRoutes.request('/custom-buyback/sheets', {
    headers: { Authorization: 'Bearer wrong' },
  });
  assert.equal(response.status, 401);
});

test('sheet create input is normalized and constrained', () => {
  assert.deepEqual(parseCustomBuybackCreate({
    name: ' 8月3日 PSA ', franchise: 'Pokemon', product_type: 'psa', kind: 'store', display_date: '2026-08-05',
  }), {
    ok: true,
    value: { name: '8月3日 PSA', franchise: 'Pokemon', productType: 'psa', kind: 'store', displayDate: '2026-08-05' },
  });
  assert.equal(parseCustomBuybackCreate({
    name: 'bad', franchise: 'Pokemon', product_type: 'sealed', kind: 'store',
  }).ok, false);
  assert.equal(parseCustomBuybackCreate({
    name: '東京ヴァイス', franchise: 'WEISS SCHWARZ', product_type: 'psa', kind: 'store',
  }, 'manman-akihabara').ok, true);
  assert.equal(parseCustomBuybackCreate({
    name: '大阪ヴァイス', franchise: 'WEISS SCHWARZ', product_type: 'psa', kind: 'store',
  }, 'manman').ok, false);
  assert.equal(parseCustomBuybackCreate({
    name: '東京ドラゴン郵送', franchise: 'DRAGON BALL', product_type: 'psa', kind: 'postal',
  }, 'manman-akihabara').ok, false);
});

test('Weiss and Dragon use the store order-list snapshot', () => {
  assert.equal(isCustomBuybackFranchise('WEISS SCHWARZ', 'manman-akihabara'), true);
  assert.equal(isCustomBuybackFranchise('DRAGON BALL', 'manman-akihabara'), true);
  assert.equal(isCustomBuybackFranchise('WEISS SCHWARZ', 'manman'), false);
  assert.equal(usesKaitoriChecker('WEISS SCHWARZ'), false);
  assert.equal(usesKaitoriChecker('DRAGON BALL'), false);
});

test('Tokyo accepts postal custom BOX sheets for Weiss Schwarz and Dragon Ball', () => {
  for (const franchise of ['WEISS SCHWARZ', 'DRAGON BALL']) {
    const sheet = { name: '郵送BOX', franchise, product_type: 'box', kind: 'postal' };
    assert.equal(parseCustomBuybackCreate(sheet, 'manman-akihabara').ok, true);
    assert.equal(parseCustomBuybackCreate({ ...sheet, product_type: 'psa' }, 'manman-akihabara').ok, false);
  }
});

test('sheet date patch accepts real calendar dates and rejects impossible dates', () => {
  assert.deepEqual(parseCustomBuybackSheetPatch({ display_date: '2026-08-31' }), {
    ok: true,
    value: { displayDate: '2026-08-31' },
  });
  assert.equal(parseCustomBuybackSheetPatch({ display_date: '2026-02-31' }).ok, false);
  assert.equal(parseCustomBuybackSheetPatch({}).ok, false);
});

test('price and demand patch accepts either field and constrains demand', () => {
  assert.deepEqual(parseCustomBuybackPricePatch({ final_price_high: 12000, demand: 25 }, 'box'), {
    ok: true,
    value: { finalPriceHigh: 12000, overrideReason: null, demand: 25, reset: false },
  });
  assert.deepEqual(parseCustomBuybackPricePatch({ demand: 1 }, 'psa'), {
    ok: true, value: { demand: 1, reset: false },
  });
  assert.deepEqual(parseCustomBuybackPricePatch({ reset: true, demand: 99 }, 'psa'), {
    ok: true, value: { reset: true },
  });
  assert.equal(parseCustomBuybackPricePatch({ demand: 0 }, 'psa').ok, false);
  assert.equal(parseCustomBuybackPricePatch({ demand: 1000 }, 'box').ok, false);
});

test('catalog IDs preserve legacy input and constrain kaitori product IDs', () => {
  assert.deepEqual(parseCustomBuybackCatalogIds({ prepared_card_ids: ['a'] }, 'prepared_card'), {
    ok: true, value: ['a'],
  });
  assert.deepEqual(parseCustomBuybackCatalogIds({ catalog_ids: ['123'] }, 'kaitori_checker'), {
    ok: true, value: ['123'],
  });
  assert.equal(parseCustomBuybackCatalogIds({ catalog_ids: ['x'] }, 'kaitori_checker').ok, false);
  assert.equal(parseCustomBuybackCatalogIds({ catalog_ids: ['1', '1'] }, 'kaitori_checker').ok, false);
});

test('catalog query accepts bounded integer prices and allowlisted sorting', () => {
  assert.deepEqual(parseCustomBuybackCatalogQuery({}), {
    ok: true, value: { minPrice: undefined, maxPrice: undefined, sort: 'price_desc' },
  });
  assert.deepEqual(parseCustomBuybackCatalogQuery({ minPrice: '0', maxPrice: '100000000', sort: 'name_asc' }), {
    ok: true, value: { minPrice: 0, maxPrice: 100_000_000, sort: 'name_asc' },
  });
  assert.equal(parseCustomBuybackCatalogQuery({ minPrice: '-1' }).ok, false);
  assert.equal(parseCustomBuybackCatalogQuery({ maxPrice: '1.5' }).ok, false);
  assert.equal(parseCustomBuybackCatalogQuery({ maxPrice: '100000001' }).ok, false);
  assert.equal(parseCustomBuybackCatalogQuery({ minPrice: '200', maxPrice: '100' }).ok, false);
  assert.equal(parseCustomBuybackCatalogQuery({ sort: 'newest' }).ok, false);
});

test('bulk price helpers support add, percent, round, and reset without negatives', () => {
  const item = {
    source_price_high: 10000,
    source_price_low: 8000,
    final_price_high: null,
    final_price_low: null,
  };
  assert.deepEqual(applyCustomBuybackBulkPrice(item, 'add', -500, 'psa'), { high: 9500, low: 7500 });
  assert.deepEqual(applyCustomBuybackBulkPrice(item, 'percent', 10, 'psa'), { high: 11000, low: 8800 });
  assert.deepEqual(applyCustomBuybackBulkPrice({ ...item, final_price_high: 10240 }, 'round', 500, 'box'), { high: 10000, low: null });
  assert.deepEqual(applyCustomBuybackBulkPrice(item, 'reset', 0, 'psa'), { high: 10000, low: 8000 });
});

test('price refresh matches stable Excel IDs and rejects duplicate target cards', () => {
  const candidate = {
    id: 'new-1', db_card_id: 'db-1', excel_product_id: 'excel-1', franchise: 'Pokemon',
    source: 'prepared_card', source_product_id: null,
    card_name: 'ピカチュウ', grade: 'PSA10', list_no: '001', rarity: 'SAR', rarity_icon_url: null,
    tag: null, image_url: null, alt_image_url: null, image_status: 'ok',
    price_high: 12000, price_low: 10000, price_source: 'order_list', price_source_date: '2026-08-03',
    condition_name: 'PSA10', shop_name: null,
  } as const;
  assert.deepEqual(matchCustomBuybackRefreshCards([
    { id: 'item-1', source_db_card_id: 'db-1', excel_product_id: 'excel-1', card_name: '旧名でも可', grade: 'PSA10', list_no: '001' },
  ], [candidate]), { ok: true, itemIds: ['item-1'], preparedCardIds: ['new-1'] });
  assert.deepEqual(matchCustomBuybackRefreshCards([
    { id: 'item-1', source_db_card_id: 'db-1', excel_product_id: 'excel-1', card_name: 'A', grade: 'PSA10', list_no: '001' },
    { id: 'item-2', source_db_card_id: 'db-1', excel_product_id: 'excel-1', card_name: 'B', grade: 'PSA10', list_no: '002' },
  ], [candidate]), { ok: false, unmatched: ['B'] });
});

test('catalog search quotes PostgREST OR values before composing fields', () => {
  const filter = buildCustomBuybackCatalogOrFilter(' ピカチュウ",SAR\\ ');
  assert.match(filter, /^card_name\.ilike\."%ピカチュウ\\",SAR\\\\%"/);
  assert.equal(filter.match(/\.ilike\./g)?.length, 6);
});

test('kaitori catalog rows map to source-neutral PSA cards with the highest offer', () => {
  const card = mapKaitoriCheckerCatalogCard({
    run_id: 'run', store: 'oripark', source_product_id: 123, category: 'pokemon', condition_id: 1,
    condition_name: 'PSA10', shop_id: 9, shop_name: '最高店', edition_id: 0, edition_name: null,
    buy_price: 45600, name: 'ピカチュウ', full_name: null, model_number: 'SV1-001', rarity: 'SAR', image_url: 'https://img.test/1.jpg',
  }, 'Pokemon', 'psa', '2026-09-04');
  assert.deepEqual({ id: card.id, source: card.source, high: card.price_high, low: card.price_low, shop: card.shop_name }, {
    id: '123', source: 'kaitori_checker', high: 45600, low: null, shop: '最高店',
  });
  assert.match(buildKaitoriCheckerCatalogOrFilter(' ピカチュウ"\\ '), /^name\.ilike\."%ピカチュウ\\"\\\\%"/);
});
