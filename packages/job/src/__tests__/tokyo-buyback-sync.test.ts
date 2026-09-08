import { normalizeStorePricingSettings } from '@haraka/shared';
import { matchCheckerPostalOffers, mergeTokyoPostalMatches, runTokyoBuybackSync, tokyoDisplayPrice, tokyoProductCandidates } from '../jobs/tokyo-buyback-sync';

test('union includes KECAK-only, bank-only and avirile-only products without using their prices', () => {
  const candidates = tokyoProductCandidates([
    { id: 'k1', excel_product_id: 'k1', franchise: 'Pokemon', card_name: 'カイ', list_no: '236/172', grade: 'PSA10', match_status: 'unmatched' },
    { id: 'k2', excel_product_id: 'k2', franchise: 'Pokemon', card_name: '素体', list_no: '1', grade: 'S', match_status: 'matched' },
  ], [
    { source_product_id: 2, category: 'pokemon', name: 'バンクのみ', full_name: null, model_number: '2' },
    { source_product_id: 3, category: 'one_piece', name: 'アヴィリールのみ', full_name: null, model_number: null },
  ], [
    { source_product_id: 2, shop_id: 3, condition_id: 1, edition_id: 0, buy_price: 90000 },
    { source_product_id: 3, shop_id: 13, condition_id: 2, edition_id: 0, buy_price: 80000 },
    { source_product_id: 2, shop_id: 22, condition_id: 1, edition_id: 0, buy_price: 70000 },
    { source_product_id: 2, shop_id: 3, condition_id: 1, edition_id: 0, buy_price: 90000 },
  ]);
  expect(candidates.map(row => row.source)).toEqual(['kecak', 'toreca_bank', 'avirile']);
  expect(candidates.map(row => row.productType)).toEqual(['PSA10', 'PSA10', 'BOX']);
});

test('checker products use the same product and condition Shinsoku offer without text matching', () => {
  const products = [
    { source_product_id: 2, category: 'one_piece', name: 'ウタ', full_name: null, model_number: 'P-031', image_url: 'https://example.com/uta.jpg' },
    { source_product_id: 3, category: 'one_piece', name: 'ウタ', full_name: null, model_number: 'P-011', image_url: null },
  ];
  const offers = [
    { source_product_id: 2, shop_id: 3, condition_id: 1, edition_id: 4, edition_name: '別表記', buy_price: 99999 },
    { source_product_id: 2, shop_id: 13, condition_id: 1, edition_id: 5, edition_name: '別表記2', buy_price: 88888 },
    { source_product_id: 2, shop_id: 22, condition_id: 1, edition_id: 0, buy_price: 70000 },
    { source_product_id: 2, shop_id: 22, condition_id: 2, edition_id: 0, buy_price: 90000 },
    { source_product_id: 3, shop_id: 13, condition_id: 1, edition_id: 0, buy_price: 80000 },
  ];
  const candidates = tokyoProductCandidates([], products, offers);
  const result = matchCheckerPostalOffers(candidates, products, offers);

  expect(result.matched).toEqual([{
    product: { id: 'checker:2:1', franchise: 'ONE PIECE', name: 'ウタ', modelNumber: 'P-031',
      productType: 'PSA10', price: 70000, imageUrl: 'https://example.com/uta.jpg' },
    sources: [
      { source: 'toreca_bank', id: '2:1:4', franchise: 'ONE PIECE', name: 'ウタ [別表記]',
        modelNumber: 'P-031', productType: 'PSA10' },
      { source: 'avirile', id: '2:1:5', franchise: 'ONE PIECE', name: 'ウタ [別表記2]',
        modelNumber: 'P-031', productType: 'PSA10' },
    ],
  }]);
  expect(result.unmatched).toEqual([{
    candidate: { source: 'avirile', id: '3:1:0', franchise: 'ONE PIECE', name: 'ウタ',
      modelNumber: 'P-011', productType: 'PSA10' },
    reason: 'not_found',
  }]);
});

test('public IDs stay stable and checker matches add sources without duplicate products', () => {
  const shared = { franchise: 'ONE PIECE', name: 'ウタ', modelNumber: 'P-031', productType: 'PSA10' as const };
  const result = mergeTokyoPostalMatches({
    matched: [{ product: { id: 'IAO2300025497', ...shared, price: 12345, imageUrl: null },
      sources: [{ source: 'toreca_bank', id: '2:1:4', ...shared }] }],
    unmatched: [{ candidate: { source: 'kecak', id: 'k1', ...shared }, reason: 'not_found' as const }],
  }, {
    matched: [{ product: { id: 'checker:2:1', ...shared, price: 70000, imageUrl: null }, sources: [
      { source: 'toreca_bank', id: '2:1:4', ...shared }, { source: 'avirile', id: '2:1:5', ...shared },
    ] }],
    unmatched: [],
  });

  expect(result.matched).toEqual([{ product: { id: 'IAO2300025497', ...shared, price: 70000, imageUrl: null }, sources: [
    { source: 'toreca_bank', id: '2:1:4', ...shared }, { source: 'avirile', id: '2:1:5', ...shared },
  ] }]);
  expect(result.unmatched).toEqual([{ candidate: { source: 'kecak', id: 'k1', ...shared }, reason: 'not_found' }]);
});

test('different checker products never overwrite each other through one public ID', () => {
  const shared = { franchise: 'ONE PIECE', name: 'ウタ', modelNumber: 'P-031', productType: 'PSA10' as const };
  const result = mergeTokyoPostalMatches({
    matched: [{ product: { id: 'IAO2300025497', ...shared, price: 1, imageUrl: null }, sources: [
      { source: 'toreca_bank', id: '2:1:0', ...shared }, { source: 'avirile', id: '3:1:0', ...shared },
    ] }], unmatched: [],
  }, { matched: [
    { product: { id: 'checker:2:1', ...shared, price: 2, imageUrl: null }, sources: [{ source: 'toreca_bank', id: '2:1:0', ...shared }] },
    { product: { id: 'checker:3:1', ...shared, price: 3, imageUrl: null }, sources: [{ source: 'avirile', id: '3:1:0', ...shared }] },
  ], unmatched: [] });

  expect(result.matched.map(item => [item.product.id, item.product.price])).toEqual([
    ['IAO2300025497', 2], ['checker:3:1', 3],
  ]);
});

test('Tokyo settings apply exactly once to the raw postal price', () => {
  const settings = normalizeStorePricingSettings({ psa10_discount_rates: { Pokemon: 0.07 }, box_discount_rates: { Pokemon: { shrink: 0.07 } } });
  expect(tokyoDisplayPrice(100000, 'Pokemon', 'PSA10', settings)).toBe(93000);
  expect(tokyoDisplayPrice(100000, 'Pokemon', 'BOX', settings)).toBe(93000);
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
