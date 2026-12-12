import { normalizeStorePricingSettings, type PreparedCardRow } from '@haraka/shared';
import {
  calculateTokyoExtorecaBoxPrice, compareTokyoSourceProducts, type buildTokyoBuybackSnapshot,
  type TokyoCandidate,
} from '../jobs/tokyo-buyback-sync';
import { fetchMetadataAccessToken } from '../lib/cloud-run';
import { extorecaPsaCandidates, fetchExtorecaBoxSheet, fetchExtorecaPsaSheet, parseExtorecaSheet } from '../lib/extoreca-sheet';
import { buildTokyoPreparedCards } from '../lib/tokyo-normal-cards';
import { buildTokyoBuybackSheetValues } from '../lib/buyback-sheet';
import { buildTokyoPelekaCatalog } from '../lib/peleka-catalog';

jest.mock('../lib/cloud-run', () => ({ fetchMetadataAccessToken: jest.fn() }));

const boxCsv = `案内,この行は説明です
,商品名,レアリティ,識別番号,希望卸金額（エクス）,納品済,希望個数,残注数,希望納期,卸金額,在庫数,備考
,テラスタルフェスex,BOX,,54000,0,1,1,2026/10/31,99999,1,
,例）入力例,BOX,,60000,0,1,1,,1,1,
,空価格,BOX,,,0,1,1,,70000,1,
,ゼロ価格,BOX,,0,0,1,1,,70000,1,`;

const psaCsv = `\uFEFF商品名,レアリティ,識別番号,希望卸金額(エクス),納品済,希望個数,残注数,希望納期,卸金額,在庫数,備考
例）ピカチュウ,SAR,001/SV-P,100000,0,1,1,,200000,1,
ピカチュウ(中国語版),SAR,001/SV-P,80000,0,1,1,,90000,1,
ピカチュウ(エラー版),SAR,001/SV-P,85000,0,1,1,,95000,1,
型番なし,SAR,,70000,0,1,1,,80000,1,`;

const boxCandidate = (source: TokyoCandidate['source'], sourcePrice: number | null,
  franchise = 'Pokemon', productType: TokyoCandidate['productType'] = 'BOX', id = source): TokyoCandidate => ({
  source, id, franchise, name: '境界テスト', modelNumber: productType === 'PSA10' ? '001/001' : null,
  productType, sourcePrice,
});

describe('Extoreca CSV fetch', () => {
  beforeEach(() => jest.mocked(fetchMetadataAccessToken).mockReset());
  afterEach(() => jest.restoreAllMocks());

  test.each([
    ['BOX', '0', fetchExtorecaBoxSheet],
    ['PSA10', '1475300317', fetchExtorecaPsaSheet],
  ] as const)('fetches %s with an explicit header row to preserve numeric-column labels', async (productType, gid, fetchSheet) => {
    const csv = '10/27,商品名,レアリティ,識別番号,希望卸金額(エクス),希望個数,残注数\n'
      + ',対象商品,SAR,001/SV-P,12000,50,2';
    const fetchMock = jest.spyOn(globalThis, 'fetch').mockResolvedValue(new Response(csv));
    const rows = await fetchSheet();
    const url = new URL(String(fetchMock.mock.calls[0][0]));
    expect(url.searchParams.get('headers')).toBe('1');
    expect(url.searchParams.get('gid')).toBe(gid);
    expect(rows).toEqual([expect.objectContaining({
      id: `sheet:${productType.toLowerCase()}:2`, name: '対象商品', price: 12000, productType,
    })]);

    fetchMock.mockResolvedValue(new Response(csv.replace('希望卸金額(エクス)', '')));
    await expect(fetchSheet()).rejects.toThrow('ヘッダーが見つかりません');
  });

  test.each([
    ['BOX', 401, fetchExtorecaBoxSheet,
      '商品名,レアリティ,識別番号,希望卸金額(エクス)\n対象BOX,BOX,,12000', 1],
    ['PSA10', 403, fetchExtorecaPsaSheet,
      '商品名,レアリティ,識別番号,希望卸金額(エクス)', 0],
  ] as const)('retries the fixed %s gviz URL with the attached service account after an anonymous auth failure',
  async (_productType, status, fetchSheet, csv, expectedRows) => {
    jest.mocked(fetchMetadataAccessToken).mockResolvedValue('metadata-token');
    const fetchMock = jest.spyOn(globalThis, 'fetch')
      .mockResolvedValueOnce(new Response(null, { status }))
      .mockResolvedValueOnce(new Response(csv));

    await expect(fetchSheet()).resolves.toHaveLength(expectedRows);
    expect(fetchMetadataAccessToken).toHaveBeenCalledTimes(1);
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(fetchMock.mock.calls[0][1]).not.toHaveProperty('headers.Authorization');
    expect(fetchMock.mock.calls[1][0]).toBe(fetchMock.mock.calls[0][0]);
    expect(fetchMock.mock.calls[1][1]).toMatchObject({
      method: 'GET', redirect: 'error', headers: { Authorization: 'Bearer metadata-token' },
    });
  });

  test('keeps custom URLs anonymous and never falls back with a bearer token', async () => {
    const fetchMock = jest.spyOn(globalThis, 'fetch').mockResolvedValue(new Response(null, { status: 403 }));
    await expect(fetchExtorecaBoxSheet('https://example.com/custom.csv'))
      .rejects.toThrow('エクストレカBOX表の取得失敗: HTTP 403');
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(fetchMetadataAccessToken).not.toHaveBeenCalled();
    expect(fetchMock.mock.calls[0][0]).toBe('https://example.com/custom.csv');
    expect(fetchMock.mock.calls[0][1]).not.toHaveProperty('headers.Authorization');
  });
});

test('BOX uses only 希望卸金額(エクス), excludes examples and applies the existing 10% rounding', () => {
  const rows = parseExtorecaSheet(boxCsv, 'BOX');
  expect(rows).toEqual([expect.objectContaining({ name: 'テラスタルフェスex', price: 54000, productType: 'BOX' })]);
  const candidate: TokyoCandidate = { source: 'extoreca', id: rows[0].id, franchise: 'Pokemon',
    name: rows[0].name, modelNumber: null, productType: 'BOX', sourcePrice: rows[0].price };
  expect(compareTokyoSourceProducts([candidate], [], normalizeStorePricingSettings({}), '2026-10-19T00:00:00Z')
    .products[0]).toMatchObject({ source_price: 54000, price_high: 48000, price_low: 48000,
      selected_high_source: 'extoreca', selected_low_source: 'extoreca' });
});

test('a matched Pokemon BOX uses the Extoreca margin price and keeps both raw sources', () => {
  const extoreca: TokyoCandidate = { source: 'extoreca', id: 'sheet:box:2', franchise: 'Pokemon',
    name: 'テストBOX', modelNumber: null, productType: 'BOX', sourcePrice: 100000 };
  const competitor: TokyoCandidate = { ...extoreca, source: 'blue_rocket', id: 'competitor', sourcePrice: 150000 };
  const result = compareTokyoSourceProducts([extoreca, competitor], [{ id: 'shinsoku-box', franchise: 'Pokemon',
    name: 'テストBOX', modelNumber: null, productType: 'BOX', price: 99000, imageUrl: null }],
  normalizeStorePricingSettings({ tokyo_source_discount_rates: { extoreca: { high: 0.99, low: 0.99 } } }),
  '2026-10-19T00:00:00Z');
  expect(result.products[0]).toMatchObject({ source_price: 100000, price_high: 96000, price_low: 96000,
    selected_high_source: 'extoreca', selected_low_source: 'extoreca' });
  expect(result.products[0].origins.map(origin => [origin.source, origin.rawPrice])).toEqual([
    ['blue_rocket', 150000], ['extoreca', 100000], ['shinsoku', 99000],
  ]);
  expect(result.products[0].origins.find(origin => origin.source === 'blue_rocket')).toMatchObject({
    highPrice: 135000,
  });
  const extorecaOrigin = result.products[0].origins.find(origin => origin.source === 'extoreca')!;
  expect(extorecaOrigin).toMatchObject({ highPrice: 96000, lowPrice: 96000 });
  expect(extorecaOrigin.highRate).toBeCloseTo(0.04);
  expect(extorecaOrigin.lowRate).toBeCloseTo(0.04);
  expect(result.priceSources['shinsoku-box']).toEqual({
    source: 'extoreca', source_id: 'sheet:box:2', price: 100000,
  });
});

test.each([
  [10000, 11499, 11000],
  [10000, 11500, 10000],
  [10000, 11501, 10000],
  [23500, 30000, 27000],
])('uses the Oripark margin boundary shinsoku=%i requested=%i', (shinsoku, requested, expected) => {
  const result = compareTokyoSourceProducts([boxCandidate('extoreca', requested)], [{
    id: 'shinsoku-boundary', franchise: 'Pokemon', name: '境界テスト', modelNumber: null,
    productType: 'BOX', price: shinsoku, imageUrl: null,
  }], normalizeStorePricingSettings({}), '2026-10-19T00:00:00Z');
  expect(result.products[0]).toMatchObject({ price_high: expected, price_low: expected,
    selected_high_source: 'extoreca', selected_low_source: 'extoreca' });
  expect(expected % 1000).toBe(0);
});

test.each([[0, 1000], [1000, 0], [99999901, 1000], [1000, 100000001]])(
  'rejects an out-of-range margin input shinsoku=%i requested=%i', (shinsoku, requested) => {
    expect(calculateTokyoExtorecaBoxPrice(shinsoku, requested)).toBeNull();
  });

test('omits a matched BOX when its margin price is below 1,000 yen even if another quote is positive', () => {
  const result = compareTokyoSourceProducts([boxCandidate('extoreca', 1000)], [{
    id: 'shinsoku-box', franchise: 'Pokemon', name: '境界テスト', modelNumber: null,
    productType: 'BOX', price: 1400, imageUrl: null,
  }], normalizeStorePricingSettings({}), '2026-10-19T00:00:00Z');
  expect(result.products).toEqual([]);
  expect(result.unmatched.map(row => row.reason)).toContain('zero_after_discount');
});

test('the margin formula is limited to Pokemon BOX with one usable Extoreca and Shinsoku reference', () => {
  const settings = normalizeStorePricingSettings({ tokyo_outlier_guard: { max_median_ratio: 10, max_source_price: 15000 } });
  const missing = compareTokyoSourceProducts([boxCandidate('extoreca', 11500)], [], settings, '2026-10-19T00:00:00Z');
  expect(missing.products[0]).toMatchObject({ selected_high_source: 'extoreca', price_high: 10000 });

  const invalid = compareTokyoSourceProducts([boxCandidate('extoreca', 11500)], [{
    id: 'invalid', franchise: 'Pokemon', name: '境界テスト', modelNumber: null,
    productType: 'BOX', price: 0, imageUrl: null,
  }], settings, '2026-10-19T00:00:00Z');
  expect(invalid.products[0]).toMatchObject({ selected_high_source: 'extoreca', price_high: 10000 });
  expect(invalid.unmatched.map(row => row.reason)).toContain('invalid_price');

  const ambiguous = compareTokyoSourceProducts([boxCandidate('extoreca', 11500)], [
    { id: 'a', franchise: 'Pokemon', name: '境界テスト', modelNumber: null, productType: 'BOX', price: 10000, imageUrl: null },
    { id: 'b', franchise: 'Pokemon', name: '境界テスト', modelNumber: null, productType: 'BOX', price: 10100, imageUrl: null },
  ], settings, '2026-10-19T00:00:00Z');
  expect(ambiguous.products).toEqual([]);
  expect(ambiguous.unmatched.every(row => row.reason === 'ambiguous')).toBe(true);

  const outlier = compareTokyoSourceProducts([boxCandidate('extoreca', 11500)], [{
    id: 'outlier', franchise: 'Pokemon', name: '境界テスト', modelNumber: null,
    productType: 'BOX', price: 20000, imageUrl: null,
  }], settings, '2026-10-19T00:00:00Z');
  expect(outlier.products[0]).toMatchObject({ selected_high_source: 'extoreca', price_high: 10000 });
  expect(outlier.products[0].origins.find(origin => origin.source === 'shinsoku')).toMatchObject({ excluded: true });

  for (const [franchise, productType] of [['ONE PIECE', 'BOX'], ['Pokemon', 'PSA10']] as const) {
    const result = compareTokyoSourceProducts([boxCandidate('extoreca', 11500, franchise, productType)], [{
      id: `${franchise}:${productType}`, franchise, name: '境界テスト',
      modelNumber: productType === 'PSA10' ? '001/001' : null, productType, price: 10000, imageUrl: null,
    }], normalizeStorePricingSettings({}), '2026-10-19T00:00:00Z');
    expect(result.products[0]).toMatchObject({ selected_high_source: 'extoreca', price_high: 10000 });
  }
});

test('the margin price survives comparison, prepared cards and Tokyo sheet export', () => {
  const compared = compareTokyoSourceProducts([boxCandidate('extoreca', 11500)], [{
    id: 'shinsoku-box', franchise: 'Pokemon', name: '境界テスト', modelNumber: null,
    productType: 'BOX', price: 10000, imageUrl: 'https://example.com/box.png',
  }], normalizeStorePricingSettings({}), '2026-10-19T00:00:00Z');
  const snapshotId = '00000000-0000-4000-8000-000000000001';
  const runId = '00000000-0000-4000-8000-000000000002';
  const result = { snapshot: { id: snapshotId, store: 'manman-akihabara', business_date: '2026-10-19' },
    products: compared.products } as unknown as Awaited<ReturnType<typeof buildTokyoBuybackSnapshot>>;
  const prepared = buildTokyoPreparedCards(runId, result);
  expect(prepared[0]).toMatchObject({ price_high: 10000, price_low: 10000 });
  const card = { ...prepared[0], id: 'prepared-box' } as any;
  const values = buildTokyoBuybackSheetValues({
    runId, snapshotId, businessDate: '2026-10-19', importId: 'import-1', orderedCardIds: [card.id],
    cards: [card], products: [{ ...compared.products[0], snapshot_id: snapshotId }], orderListItems: [],
  });
  expect(values[1][7]).toBe(10000);
  const peleka = buildTokyoPelekaCatalog({
    runId, snapshotId, businessDate: '2026-10-19', generatedAt: '2026-10-19T00:00:00Z',
    cards: [card as PreparedCardRow], pricingSources: new Map([['shinsoku-box', compared.products[0].origins.map(origin => ({
      source: origin.source, rawPrice: origin.rawPrice, baselineHighRate: origin.highRate,
      baselineHighPrice: origin.highPrice, baselineLowRate: origin.lowRate, baselineLowPrice: origin.lowPrice,
    }))]]),
  });
  expect(peleka.products[0]).toMatchObject({
    sourceId: 'shinsoku-box', priceHigh: 10000, priceLow: 10000, shinsokuPrice: 10000,
  });
  expect(compared.products[0].origins.find(origin => origin.source === 'shinsoku')).toMatchObject({ rawPrice: 10000 });
});

test('PSA may be empty after example rows, while future real variants keep exact names and require model numbers', () => {
  expect(parseExtorecaSheet(psaCsv.split('\n').slice(0, 2).join('\n'), 'PSA10')).toEqual([]);
  expect(parseExtorecaSheet(psaCsv, 'PSA10').map(row => [row.name, row.modelNumber, row.price])).toEqual([
    ['ピカチュウ(中国語版)', '001/SV-P', 80000],
    ['ピカチュウ(エラー版)', '001/SV-P', 85000],
  ]);
});

test('PSA identifiers written with a leading set code resolve to the catalog model number', () => {
  const header = '日付,商品名,レアリティ,識別番号,希望卸金額(エクス),納品済,希望個数';
  const rows = parseExtorecaSheet([
    header,
    '11/12,マリオピカチュウ: プロモ[XY-P 294/XY-P],プロモ,XY-P 294/XY-P,"¥4,700,000",,2',
    '11/12,イーブイGX ,SR,SM12a 188/173,"¥130,000",,2',
    '11/12,アセロラ,SR,SM2+ 056/049,"¥1,450,000",,2',
    '11/12,ピカチュウ ムンク展: プロモ,プロモ,SM-P 288,"¥2,150,000",,2',
    '11/12,スカル団ごっこピカチュウ: プロモ,プロモ,SM-P 013,"¥2,100,000",,2',
    '11/12,ピカチュウex(30th/132/FUR仕様) ,FUR,132/M-P,"¥90,000",,2',
    '11/12,ミュウ(レッド),RGB,M6a R/RGB,"¥1,950,000",,2',
  ].join('\n'), 'PSA10');
  expect(rows.map(row => [row.name, row.modelNumber, row.price])).toEqual([
    ['マリオピカチュウ: プロモ[XY-P 294/XY-P]', '294/XY-P', 4_700_000],
    ['イーブイGX', '188/173', 130_000],
    ['アセロラ', '056/049', 1_450_000],
    ['ピカチュウ ムンク展: プロモ', '288/SM-P', 2_150_000],
    ['スカル団ごっこピカチュウ: プロモ', '013/SM-P', 2_100_000],
    ['ピカチュウex(30th/132/FUR仕様)', '132/M-P', 90_000],
    ['ミュウ(レッド)', 'R/RGB', 1_950_000],
  ]);
});

test('BOX rows that are not being ordered are skipped quietly, but ordered rows without a price are reported', () => {
  const report = jest.fn();
  const rows = parseExtorecaSheet([
    '12/12,商品名,レアリティ,識別番号,希望卸金額(エクス),納品済,希望個数,残注数',
    ',ハドウシーカー,,,,,0,0',
    ',ムニキスゼロ,,,"¥7,800",11,100,89',
    ',ホワイトフレアDX,,,,,30,30',
  ].join('\n'), 'BOX', report);
  expect(rows.map(row => [row.name, row.price])).toEqual([['ムニキスゼロ', 7_800]]);
  expect(report).toHaveBeenCalledTimes(1);
  expect(report).toHaveBeenCalledWith('データ修正', 'エクストレカ 4行目 ホワイトフレアDX', '希望卸金額・識別番号を確認してください');
});

test('PSA duplicate identities with conflicting prices and model collisions fail closed', () => {
  const rows = parseExtorecaSheet(`${psaCsv}\nピカチュウ(中国語版),SAR,001/SV-P,82000,0,1,1,,1,1,`, 'PSA10');
  expect(rows.some(row => row.name.includes('中国語版'))).toBe(false);
  expect(extorecaPsaCandidates(rows, [{ franchise: 'Pokemon', name: '別名', modelNumber: '001/SV-P', productType: 'PSA10' }]))
    .toEqual({ used: [], skipped: rows.map(({ name, modelNumber, price }) => ({ name, modelNumber, price })) });
});

test('decorated Extoreca PSA names adopt the single lineup card with the same model, but editions and ambiguity fail closed', () => {
  const row = (name: string, modelNumber: string) => ({ id: name, name, modelNumber, price: 100_000, productType: 'PSA10' as const });
  const card = (name: string, modelNumber: string) => ({ franchise: 'Pokemon', name, modelNumber, productType: 'PSA10' as const });
  const result = extorecaPsaCandidates([
    row('マリオピカチュウ: プロモ[XY-P 294/XY-P]', '294/XY-P'),
    row('ポケモンセンターのお姉さん', '086/080'),
    row('ピカチュウ(エラー版)', '001/SV-P'),
    row('ブラッキーV SR: SA', '085/069'),
    row('リザードン R :1ED(20th)', '011/087'),
  ], [
    card('マリオピカチュウ', '294/XY-P'),
    card('ポケモンセンターのお姉さん(SR仕様)', '086/080'),
    card('ピカチュウ', '001/SV-P'),
    card('ブラッキーV', '085/069'), card('ブラッキーV SR', '085/069'),
    card('リザードン(20th)', '011/087'),
  ]);
  expect(result.used.map(r => [r.name, r.modelNumber])).toEqual([
    ['マリオピカチュウ', '294/XY-P'],
    ['ポケモンセンターのお姉さん', '086/080'],
  ]);
  expect(result.skipped.map(r => r.name)).toEqual(['ピカチュウ(エラー版)', 'ブラッキーV SR: SA', 'リザードン R :1ED(20th)']);
});

test('missing or ambiguous required headers fail closed', () => {
  expect(() => parseExtorecaSheet('商品名,識別番号\nカード,001/SV-P', 'PSA10')).toThrow('ヘッダーが見つかりません');
  expect(() => parseExtorecaSheet(
    '商品名,レアリティ,識別番号,希望卸金額(エクス),希望卸金額（エクス）\nカード,SAR,001/SV-P,1,2', 'PSA10'))
    .toThrow('「希望卸金額(エクス)」列が曖昧です');
});
