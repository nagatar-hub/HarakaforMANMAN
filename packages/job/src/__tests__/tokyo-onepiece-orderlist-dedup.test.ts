import { normalizeStorePricingSettings, type ShinsokuPostalProduct } from '@haraka/shared';
import { compareTokyoSourceProducts, tokyoProductCandidates } from '../jobs/tokyo-buyback-sync';

// Public card images visually compared on 2026-12-02. Prices below are synthetic.
const PAIRS = [
  {
    "dbId": "25e45d24-c589-4513-be03-99afd5c40ad6",
    "name": "ウタ",
    "model": "OP06-001",
    "tag": "リーパラ",
    "targetId": "IAO2400000544",
    "targetName": "ウタ(パラレル/illust:Sunohara)",
    "targetModel": "OP06-001"
  },
  {
    "dbId": "b4b5ffd5-1df7-4eea-9df5-c9fea45a3f1f",
    "name": "コアラ",
    "model": "EB03-042",
    "tag": "ヒロイン",
    "targetId": "IAO2600003825",
    "targetName": "コアラ(パラレル/SP/タロット柄)",
    "targetModel": "EB03-042"
  },
  {
    "dbId": "9989371f-2e56-44a8-a662-692669413c2c",
    "name": "サボ",
    "model": "OP04-083-M",
    "tag": "コミパラ",
    "targetId": "IAO2300025502",
    "targetName": "サボ(パラレル/漫画背景/漫画絵)",
    "targetModel": "OP04-083"
  },
  {
    "dbId": "914895b7-969d-460b-9d26-dcddf28f4100",
    "name": "シャーロット・プリン",
    "model": "OP03-112-P",
    "tag": "パラレル/和柄",
    "targetId": "IAO2500005319",
    "targetName": "シャーロット・プリン(パラレル/SP/和柄/illust:nuisuke)",
    "targetModel": "OP03-112"
  },
  {
    "dbId": "c643a2b8-1711-4356-b7cd-95ce34253654",
    "name": "ジュエリー・ボニー",
    "model": "ST02-007-P",
    "tag": "パラレル/和柄",
    "targetId": "IAO2400001877",
    "targetName": "ジュエリー・ボニー(パラレル/SP/和柄/illust:otton)",
    "targetModel": "ST02-007[OP08]"
  },
  {
    "dbId": "19fa2d06-3270-45a6-ab39-06adf932c0e5",
    "name": "トラファルガー・ロー",
    "model": "OP01-002-P",
    "tag": "リーパラ",
    "targetId": "IAO2400000608",
    "targetName": "トラファルガー・ロー(パラレル/漫画絵)",
    "targetModel": "OP01-002"
  },
  {
    "dbId": "5818c3bd-7f64-471f-a418-6698048ef9d5",
    "name": "モンキー・D・ルフィ",
    "model": "OP09-061",
    "tag": "2周年",
    "targetId": "IAO2600003110",
    "targetName": "モンキー・D・ルフィ(illust:otton)",
    "targetModel": "OP09-061"
  }
];
const settings = normalizeStorePricingSettings({});
const observedAt = '2026-12-02T02:30:24.334Z';
const order = (pair: typeof PAIRS[number], price = 120000) => tokyoProductCandidates([{
  id: pair.dbId, excel_product_id: pair.dbId, franchise: 'ONE PIECE', card_name: pair.name,
  list_no: pair.model, grade: 'PSA10', match_status: 'matched', source_price: price,
  db_card_id: pair.dbId, db_card: { tag: pair.tag },
}], [], []);
const official = (pair: typeof PAIRS[number], price: number | null = 100000): ShinsokuPostalProduct => ({
  id: pair.targetId, franchise: 'ONE PIECE', name: pair.targetName, modelNumber: pair.targetModel,
  productType: 'PSA10', price, imageUrl: 'reviewed-card.png',
});

test.each(PAIRS)('$name $model combines the reviewed design and preserves both price origins', pair => {
  for (const price of [80000, 120000]) {
    const result = compareTokyoSourceProducts(order(pair, price), [official(pair)], settings, observedAt);
    expect(result.unmatched).toEqual([]);
    expect(result.products).toHaveLength(1);
    expect(result.products[0]).toMatchObject({
      id: pair.targetId, name: pair.targetName, model_number: pair.targetModel,
      selected_high_source: price > 100000 ? 'kecak' : 'shinsoku',
      source_price: Math.max(price, 100000),
      origins: [
        expect.objectContaining({ source: 'kecak', id: pair.dbId, rawPrice: price }),
        expect.objectContaining({ source: 'shinsoku', id: pair.targetId, rawPrice: 100000 }),
      ],
    });
    const winnerAlone = compareTokyoSourceProducts(price > 100000 ? order(pair, price) : [],
      price > 100000 ? [] : [official(pair)], settings, observedAt).products[0];
    expect(result.products[0].price_high).toBe(winnerAlone.price_high);
    expect(result.products[0].price_low).toBe(winnerAlone.price_low);
  }
});

test.each(PAIRS)('$name keeps its order-list entry when the target is absent, unpriced or ambiguous', pair => {
  const alone = compareTokyoSourceProducts(order(pair), [], settings, observedAt).products[0];
  for (const targets of [[], [official(pair, null)], [official(pair, 0)],
    [official(pair), { ...official(pair), id: 'duplicate-id' }]]) {
    const result = compareTokyoSourceProducts(order(pair), targets, settings, observedAt);
    expect(result.products.find(p => p.origins.some(o => o.source === 'kecak'))).toEqual(alone);
  }
});

test('same-model designs stay separate and input order cannot change the selected design', () => {
  const sabo = PAIRS[2], pudding = PAIRS[3], luffy = PAIRS[6];
  const variants: ShinsokuPostalProduct[] = [
    { ...official(sabo), id: 'IAO2500001042', name: 'サボ(コンパス背景/漫画絵)' },
    { ...official(luffy), id: 'IAO2400003336', name: 'モンキー・D・ルフィ(パラレル/漫画絵)' },
  ];
  const cs = { ...order(pudding)[0], id: 'cs-order', dbCardId: '49a15af8-6be1-46a9-8adc-1e57b0fb3237', modelNumber: 'OP03-112' };
  const candidates = [...PAIRS.flatMap(p => order(p)), cs];
  const targets = [...PAIRS.map(p => official(p)), ...variants];
  const result = compareTokyoSourceProducts(candidates, targets, settings, observedAt);
  expect(result.unmatched).toEqual([]);
  expect(result.products).toHaveLength(PAIRS.length + variants.length + 1);
  for (const variant of variants) expect(result.products.find(p => p.id === variant.id)?.origins.map(o => o.source)).toEqual(['shinsoku']);
  expect(result.products.find(p => p.origins.some(o => o.id === 'cs-order'))?.origins).toHaveLength(1);
  const sorted = (products: typeof result.products) => products.sort((a, b) => a.id.localeCompare(b.id));
  expect(sorted(compareTokyoSourceProducts([...candidates].reverse(), [...targets].reverse(), settings, observedAt).products))
    .toEqual(sorted(result.products));
});

