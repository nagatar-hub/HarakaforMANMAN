// Independent verification: real snapshot mapping, planner, composer and PNG encoding;
// only external persistence/download/notification boundaries are in-memory substitutes.
import sharp from 'sharp';
import { FRANCHISES, normalizeStorePricingSettings, calculateBoxPriceHigh } from '@haraka/shared';
import { buildTokyoPreparedCards } from '../lib/tokyo-normal-cards';

let mockDb: any;
let mockImage: Buffer;
let mockBackground: Buffer;
let mockSheetDisabled = false;
let mockBoxPriceLowEnabled = false;
let mockPostalSnapshot: any;
jest.mock('../jobs/generate-store-pickup', () => ({ generateStorePickup: jest.fn() }));
jest.mock('../lib/supabase', () => ({ createSupabaseClientFromSecrets: async () => mockDb }));
jest.mock('../lib/auth', () => ({ getAccessToken: jest.fn(async () => 'local-only'), getBuybackSheetAccessToken: jest.fn() }));
jest.mock('../lib/pricing-settings', () => ({ loadStorePricingSettings: jest.fn(async () => normalizeStorePricingSettings({
  box_price_low_enabled: mockBoxPriceLowEnabled,
})) }));
jest.mock('../lib/shinsoku-box-price-source', () => ({
  loadShinsokuBoxPriceMap: jest.fn(async () => new Map()),
  applyCurrentShinsokuBoxPrices: jest.fn((cards: unknown[]) => cards),
}));
jest.mock('../lib/asset-storage', () => ({ downloadTemplateAsset: jest.fn(async ({ storagePath }) => storagePath.endsWith('template') ? mockBackground : mockImage) }));
jest.mock('../lib/google-drive', () => ({ downloadDriveFile: jest.fn(), downloadImagesWithConcurrency: jest.fn(async (_: unknown, urls: unknown[]) => urls.map(() => mockImage)) }));
jest.mock('../lib/google-sheets', () => ({ fetchSheetValues: jest.fn() }));
jest.mock('../lib/env', () => ({
  getOptionalEnvOrSecret: jest.fn(async () => null),
  getRequiredEnvOrSecret: jest.fn(async (name: string) => name === 'PELEKA_TOKYO_CATALOG_URL'
    ? 'https://peleka.invalid/catalog' : 'local-token'),
}));
jest.mock('../lib/peleka-catalog', () => ({
  publishCurrentTokyoPelekaCatalog: jest.fn(async () => ({ count: 10, revision: 1, productsSha256: 'local' })),
}));
jest.mock('../lib/peleka-postal', () => {
  const actual = jest.requireActual('../lib/peleka-postal');
  return { ...actual, fetchTokyoPelekaPostalSnapshot: jest.fn(async () => mockPostalSnapshot) };
});
jest.mock('../lib/progress', () => ({ updateProgress: jest.fn(), clearProgress: jest.fn() }));
jest.mock('../lib/buyback-sheet', () => ({ isBuybackSheetPublishDisabled: () => mockSheetDisabled, publishManmanBuybackSheet: jest.fn(async () => ({ status: 'completed', rowCount: 10 })) }));
jest.mock('../lib/discord', () => ({ sendDiscordNotification: jest.fn(), COLOR: {} }));
jest.mock('../lib/image-composer', () => {
  const actual = jest.requireActual('../lib/image-composer');
  return { ...actual, composePage: jest.fn(actual.composePage) };
});

const runId = '10000000-0000-4000-8000-000000000001';
const token = '10000000-0000-4000-8000-000000000002';

test('independent BOX lower price is taken from the snapshot and never exceeds the upper price', () => {
  const sourcePrice = 8500;
  const settings = normalizeStorePricingSettings({ box_discount_rates: { 'DRAGON BALL': { shrink: 0.07, no_shrink: 0.13 } } });
  const high = calculateBoxPriceHigh(sourcePrice, settings.box_discount_rates['DRAGON BALL'].shrink);
  const prepare = (price_low: number) => buildTokyoPreparedCards(runId, { snapshot: { store: 'manman-akihabara', business_date: '2026-09-07', settings }, products: [{
    id: 'independent-cap', franchise: 'DRAGON BALL', product_type: 'box', name: 'fixture BOX', model_number: null,
    image_url: null, source_price: sourcePrice, price_high: high, price_low,
  }] } as any);
  expect(high).toBe(7000);
  expect(prepare(7000)[0].price_low).toBe(7000);
  expect(prepare(6000)[0].price_low).toBe(6000);
  expect(() => prepare(7001)).toThrow('Invalid Tokyo prepared');
});

function database(tables: Record<string, any[]>) {
  let nextId = 0;
  const uploads: { path: string; image: Buffer }[] = [];
  const bucket = {
    upload: jest.fn(async (path: string, image: Buffer) => { uploads.push({ path, image }); return { error: null }; }),
    getPublicUrl: (path: string) => ({ data: { publicUrl: `https://local.invalid/${path}` } }),
    list: jest.fn(async () => ({ data: [] })), remove: jest.fn(),
  };
  const db = { storage: { from: () => bucket }, from(table: string) {
    let action = 'select'; let payload: any; let orderKey: string | null = null; let range: [number, number] | null = null;
    const filters: ((row: any) => boolean)[] = [];
    const execute = () => {
      const rows = tables[table] ?? (tables[table] = []);
      let selected = rows.filter(row => filters.every(filter => filter(row)));
      if (orderKey) selected.sort((a, b) => String(a[orderKey!]).localeCompare(String(b[orderKey!])));
      if (range) selected = selected.slice(range[0], range[1] + 1);
      if (action === 'insert') {
        selected = (Array.isArray(payload) ? payload : [payload]).map((row: any) => ({ id: `row-${nextId++}`, ...row }));
        rows.push(...selected);
      } else if (action === 'update') selected.forEach(row => Object.assign(row, payload));
      else if (action === 'delete') tables[table] = rows.filter(row => !selected.includes(row));
      return { data: selected, count: selected.length, error: null };
    };
    const query: any = {
      select: () => query, order: (key: string) => { orderKey = key; return query; }, limit: () => query,
      range: (from: number, to: number) => { range = [from, to]; return query; },
      eq: (key: string, value: unknown) => { filters.push(row => row[key] === value); return query; },
      is: (key: string, value: unknown) => { filters.push(row => (row[key] ?? null) === value); return query; },
      not: (key: string) => { filters.push(row => row[key] != null); return query; },
      in: (key: string, values: unknown[]) => { filters.push(row => values.includes(row[key])); return query; },
      insert: (value: unknown) => { action = 'insert'; payload = value; return query; },
      update: (value: unknown) => { action = 'update'; payload = value; return query; },
      delete: () => { action = 'delete'; return query; },
      returns: () => query,
      maybeSingle: async () => { const result = execute(); return { ...result, data: result.data[0] ?? null }; },
      single: async () => { const result = execute(); return { ...result, data: result.data[0] ?? null }; },
      then: (resolve: any, reject: any) => Promise.resolve(execute()).then(resolve, reject),
    };
    return query;
  } };
  return { db, uploads, bucket };
}

test.each([false, true])('coverage guard preserves published pages when report/image is missing (report=%s)', async withReport => {
  jest.resetModules();
  const keys = ['STORE_NAME', 'RUN_ID', 'GENERATE_CLAIM_TOKEN', 'TOKYO_ORIPARK_COVERAGE_ENABLED'];
  const previous = Object.fromEntries(keys.map(key => [key, process.env[key]]));
  Object.assign(process.env, { STORE_NAME: 'manman-akihabara', RUN_ID: runId,
    GENERATE_CLAIM_TOKEN: token, TOKYO_ORIPARK_COVERAGE_ENABLED: 'true' });
  const report = withReport ? { oripark_coverage: { version: 1, runId: 'oripark', fingerprint: 'fp', items: [
    { oriparkCardId: 'ori-card', productId: 'source', imageUrl: 'https://local.invalid/broken.png' },
  ] } } : {};
  const oldPages = [{ id: 'old-page', run_id: runId, kind: 'store', status: 'generated', card_ids: ['card'] }];
  const tables: Record<string, any[]> = {
    run: [{ id: runId, store: 'manman-akihabara', status: 'running', generate_claim_token: token,
      plan_done_at: 'ready', generate_done_at: null, tokyo_snapshot_id: 'snapshot' }],
    tokyo_buyback_snapshot: [{ id: 'snapshot', store: 'manman-akihabara', business_date: '2026-11-16', report }],
    prepared_card: [{ id: 'card', run_id: runId, franchise: 'Pokemon', source_shinsoku_id: 'source',
      price_source: 'shinsoku', image_url: null, alt_image_url: null }],
    generated_page: [...oldPages],
  };
  const boundary = database(tables); mockDb = boundary.db;
  const quiet = jest.spyOn(console, 'log').mockImplementation(() => {});
  try {
    const { runGenerate } = require('../jobs/generate');
    await expect(runGenerate()).rejects.toThrow(withReport ? '欠落' : '網羅情報がありません');
    expect(tables.generated_page).toEqual(oldPages);
    expect(boundary.uploads).toHaveLength(0);
    expect(require('../lib/peleka-catalog').publishCurrentTokyoPelekaCatalog).not.toHaveBeenCalled();
    expect(tables.run[0].status).toBe('failed');
    if (withReport) expect(tables.run[0].total_image_ng).toBe(1);
  } finally {
    quiet.mockRestore();
    for (const [key, value] of Object.entries(previous)) {
      if (value === undefined) delete process.env[key]; else process.env[key] = value;
    }
  }
});

test.each([1000, 1001, 1045])('Tokyo prepared_card pagination loads all %i rows in stable id order', async count => {
  jest.resetModules();
  const rows = Array.from({ length: count }, (_, index) => ({
    id: `card-${String(count - index).padStart(4, '0')}`,
    run_id: runId,
    franchise: 'Pokemon',
    tag: 'PSA10',
    price_high: index + 1,
  }));
  const calls: [number, number][] = [];
  const supabase: any = { from: () => {
    let from = 0; let to = 999;
    const query: any = {
      select: () => query, eq: () => query, order: () => query,
      range: (start: number, end: number) => { from = start; to = end; calls.push([start, end]); return query; },
      returns: () => query,
      then: (resolve: any, reject: any) => Promise.resolve({
        data: [...rows].sort((a, b) => a.id.localeCompare(b.id)).slice(from, to + 1), error: null,
      }).then(resolve, reject),
    };
    return query;
  } };
  const { loadAllTokyoPreparedCards } = require('../jobs/generate');
  const actual = await loadAllTokyoPreparedCards(supabase, runId, 'Pokemon');
  expect(actual).toEqual([...rows].sort((a, b) => a.id.localeCompare(b.id)));
  expect(actual.map((card: any) => [card.tag, card.price_high])).toEqual(
    [...rows].sort((a, b) => a.id.localeCompare(b.id)).map(card => [card.tag, card.price_high]),
  );
  expect(calls).toEqual([[0, 999], [1000, 1999]]);
});

test.each([
  ['manman-akihabara', false, false, false], ['manman', false, false, false],
  ['manman-akihabara', true, false, false], ['manman-akihabara', false, true, false],
  ['manman-akihabara', false, false, true],
] as const)('%s: real generation preserves prices (sheet failure=%s, disabled=%s, BOX lower=%s)', async (store, sheetFailure, sheetDisabled, boxPriceLowEnabled) => {
  jest.resetModules();
  const tokyo = store === 'manman-akihabara';
  const previousEnv = { STORE_NAME: process.env.STORE_NAME, RUN_ID: process.env.RUN_ID, GENERATE_CLAIM_TOKEN: process.env.GENERATE_CLAIM_TOKEN };
  process.env.STORE_NAME = store; process.env.RUN_ID = runId; process.env.GENERATE_CLAIM_TOKEN = token;
  mockBoxPriceLowEnabled = boxPriceLowEnabled;
  const { runGenerate } = require('../jobs/generate');
  mockSheetDisabled = sheetDisabled;
  const sheetPublisher = require('../lib/buyback-sheet').publishManmanBuybackSheet;
  if (sheetFailure) sheetPublisher.mockRejectedValue(new Error('sheet test failure'));
  const { composePage } = require('../lib/image-composer');
  const prices = require('../lib/shinsoku-box-price-source');
  const quiet = jest.spyOn(console, 'log').mockImplementation(() => {});
  mockImage = await sharp({ create: { width: 80, height: 100, channels: 4, background: '#3488bb' } }).png().toBuffer();
  mockBackground = await sharp({ create: { width: 600, height: 800, channels: 4, background: '#ffffff' } }).png().toBuffer();
  const products = FRANCHISES.flatMap((franchise, n) => ['psa', 'box'].map((product_type, m) => ({
    id: `source-${n}-${m}`, franchise, product_type, name: `${franchise}-${product_type}`, model_number: m ? null : `000/${n}`,
    image_url: 'https://local.invalid/card.png', source_price: 80000, price_high: m ? calculateBoxPriceHigh(80000, 0.07) : 12300 + n * 100,
    // The snapshot now carries the selected lower price; generation must reproduce it untouched.
    price_low: m ? (['DRAGON BALL', 'WEISS SCHWARZ'].includes(franchise) ? 69000 : 68000) : 12300 + n * 100,
  })));
  const prepared = buildTokyoPreparedCards(runId, { snapshot: { store: 'manman-akihabara', business_date: '2026-09-07', settings: normalizeStorePricingSettings({}) }, products } as any)
    .map((row, n) => ({ id: `card-${n}`, ...row }));
  mockPostalSnapshot = {
    schemaVersion: 1, store: 'manman-akihabara', runId, snapshotId: '20000000-0000-4000-8000-000000000001',
    revision: 1, businessDate: '2026-09-07', generatedAt: '2026-09-07T01:23:45.000Z',
    buyPriceDisplayMode: 'UPPER_ONLY', boxBuybackEnabled: false, fingerprint: 'a'.repeat(32),
    products: prepared.filter(card => card.grade === 'PSA10').map(card => ({
      sourceId: card.source_shinsoku_id, franchise: card.franchise, productType: 'PSA10', name: card.card_name,
      modelNumber: card.list_no, imageUrl: 'https://local.invalid/postal.png', priceHigh: (card.price_high ?? 0) + 700,
      priceLow: Math.max(0, (card.price_low ?? 0) - 500),
    })),
  };
  if (tokyo) for (const card of prepared) if (card.grade === 'PSA10') card.tag = 'AR/SAR/selected';
  const rules = tokyo ? FRANCHISES.map(franchise => ({ id: `rule-${franchise}`, store, franchise,
    tag_pattern: 'AR/SAR', match_type: 'contains', behavior: 'group', priority: 100, group_key: '保存したタググループ' })) : [];
  const geometry = { startX: 10, priceStartX: 10, colWidth: 90, cardWidth: 50, cardHeight: 70,
    priceBoxWidth: 80, priceBoxHeight: 30, dateX: 250, dateY: 700, rows: [{ cardY: 5, priceHighY: 100, priceLowY: 130 }] };
  const layouts = FRANCHISES.flatMap(franchise => ['psa', 'box'].map(type => ({ id: `${franchise}-${type}`, franchise,
    store, kind: 'store', slug: type === 'box' ? 'box_30' : 'psa_24', is_active: true,
    total_slots: type === 'box' ? 30 : 24, grid_cols: 6, skip_price_low: true, priority: 1,
    template_storage_path: `${type}-template`, card_back_storage_path: `${type}-back`,
    layout_config: { ...geometry, rows: Array.from({ length: type === 'box' ? 5 : 4 }, (_, n) => ({ cardY: (type === 'box' ? 17 : 5) + n * 140, priceHighY: 100 + n * 140, priceLowY: 130 + n * 140 })) },
  })));
  const tables: Record<string, any[]> = { run: [{ id: runId, store, status: 'running', generate_claim_token: token,
    started_at: '2026-09-07T01:23:45.000Z',
    plan_done_at: '2026-09-07T00:00:00Z', generate_done_at: null, tokyo_snapshot_id: tokyo ? mockPostalSnapshot.snapshotId : null, order_list_import_id: 'import' }],
    order_list_import: [{ id: 'import', store, business_date: tokyo ? '2026-09-06' : '2026-09-07' }],
    tokyo_buyback_snapshot: tokyo ? [{ id: mockPostalSnapshot.snapshotId, store, business_date: '2026-09-07' }] : [],
    prepared_card: prepared, generated_page: [], layout_template: layouts, rule: rules,
    asset_profile: FRANCHISES.map(franchise => ({ franchise, store, total_slots: 30, grid_cols: 6,
      template_box_storage_path: 'legacy-template', card_back_box_storage_path: 'legacy-back',
      price_format: '¥{price}', font_family: 'Arial', layout_config: { ...geometry,
        rowsBOX: Array.from({ length: 5 }, (_, n) => ({ cardY: 5 + n * 140, priceHighY: 100 + n * 140, priceLowY: 130 + n * 140 })) } })),
  };
  // The same selected source controls store and postal membership even with different printed prices.
  // Other-box, PSA, and prior-snapshot quotes must not select the dedicated template.
  const boostCase = tokyo && boxPriceLowEnabled;
  if (boostCase) {
    const pokemon = prepared.find(card => card.franchise === 'Pokemon' && card.tag === 'BOX')!;
    const base = layouts.find(layout => layout.id === 'Pokemon-box')!;
    for (const kind of ['store', 'postal']) tables.layout_template.push({
      ...base, id: kind + '-boost', kind, slug: 'extoreca_boost_box_30', template_storage_path: 'extoreca-template',
    });
    tables.tokyo_buyback_product = products.map(product => ({
      ...product, snapshot_id: mockPostalSnapshot.snapshotId, origins: [{source:'extoreca'}],
      selected_high_source: product.id === pokemon.source_shinsoku_id || product.product_type === 'psa' ? 'extoreca' : 'shinsoku',
    }));
    tables.tokyo_buyback_product.push(...products.filter(product => product.franchise !== 'Pokemon')
      .map(product => ({ ...product, snapshot_id: 'previous', selected_high_source: 'extoreca' })));
    mockPostalSnapshot.boxBuybackEnabled = true;
    mockPostalSnapshot.products.push({
      sourceId: pokemon.source_shinsoku_id, franchise: pokemon.franchise, productType: 'BOX', name: pokemon.card_name,
      modelNumber: pokemon.list_no, imageUrl: 'https://local.invalid/postal.png',
      priceHigh: pokemon.price_high! + 700, priceLow: pokemon.price_low! - 500,
    });
  }
  const boundary = database(tables); mockDb = boundary.db;
  const downloadImages = require('../lib/google-drive').downloadImagesWithConcurrency;
  // Reproduce the incident: store images are usable, but the postal URL is unavailable.
  downloadImages.mockImplementation(async (_: unknown, urls: unknown[]) =>
    urls.map(url => url === 'https://local.invalid/postal.png' ? null : mockImage));
  try {
    await runGenerate();
    expect(downloadImages.mock.calls.flatMap((call: unknown[]) => call[1]))
      .not.toContain('https://local.invalid/postal.png');
    // The standalone postal refresh below has no store cache and retains its existing download path.
    downloadImages.mockImplementation(async (_: unknown, urls: unknown[]) => urls.map(() => mockImage));
    expect(tables.run[0].status).toBe('completed');
    expect(tables.run[0].generate_done_at).toBeTruthy();
    const storePages = tables.generated_page.filter(page => page.kind === 'store');
    const postalPages = tables.generated_page.filter(page => page.kind === 'postal');
    expect(storePages).toHaveLength(products.length);
    expect(storePages.every(page => page.status === 'generated' && page.run_id === runId)).toBe(true);
    expect(storePages.flatMap(page => page.card_ids).sort()).toEqual(prepared.map(card => card.id).sort());
    if (tokyo) {
      expect(require('../jobs/generate-store-pickup').generateStorePickup).toHaveBeenCalledWith(runId,
        expect.objectContaining({ cardImages: expect.any(Map), rarityIcons: expect.any(Map) }));
      for (const page of storePages) {
        expect(page.tokyo_store_rendered.displayDate).toBe('2026-09-07');
        for (const id of page.card_ids) {
          const item = prepared.find(card => card.id === id)!;
          const low = item.grade === '未開封BOX' && boxPriceLowEnabled ? item.price_low : null;
          expect(page.tokyo_store_rendered.cards[id]).toEqual({ high: item.price_high, low });
        }
      }
      expect(postalPages).toHaveLength(FRANCHISES.length + Number(boostCase));
      expect(postalPages.every(page => page.status === 'generated' && page.peleka_snapshot?.fingerprint === 'a'.repeat(32))).toBe(true);
      expect(postalPages.flatMap(page => page.card_ids).sort()).toEqual(prepared.filter(card => card.grade === 'PSA10'
        || boostCase && card.franchise === 'Pokemon').map(card => card.id).sort());
      if (boostCase) {
        const pokemon = prepared.find(card => card.tag === 'BOX' && card.franchise === 'Pokemon')!;
        for (const kind of ['store', 'postal']) {
          expect(tables.generated_page.filter(page => page.kind === kind && page.page_label === '強化BOX買取表'))
            .toEqual([expect.objectContaining({layout_template_id: kind + '-boost', card_ids: [pokemon.id]})]);
        }
      } else {
        expect(postalPages.flatMap(page => page.peleka_snapshot.products).every((product: any) => product.productType === 'PSA10')).toBe(true);
      }
      expect(storePages.filter(page => page.page_label === '保存したタググループ')).toHaveLength(FRANCHISES.length);
      for (const card of prepared.filter(card => card.grade === 'PSA10')) {
        expect(storePages.find(page => page.card_ids.includes(card.id)).page_label).toBe('保存したタググループ');
      }
      expect(tables.rule.every(rule => rule.tag_pattern === 'AR/SAR' && rule.match_type === 'contains')).toBe(true);
    }
    expect(prices.loadShinsokuBoxPriceMap.mock.calls.length).toBe(tokyo ? 0 : 1);
    expect(prices.applyCurrentShinsokuBoxPrices.mock.calls.length).toBe(tokyo ? 0 : FRANCHISES.length);
    expect(require('../lib/auth').getAccessToken.mock.calls.length).toBe(tokyo ? 0 : 1);
    expect(require('../lib/pricing-settings').loadStorePricingSettings).toHaveBeenCalledTimes(1);
    expect(require('../lib/peleka-catalog').publishCurrentTokyoPelekaCatalog.mock.calls.length).toBe(tokyo ? 1 : 0);
    expect(require('../lib/peleka-postal').fetchTokyoPelekaPostalSnapshot.mock.calls.length).toBe(tokyo ? 2 : 0);
    expect(sheetPublisher).toHaveBeenCalledTimes(sheetDisabled ? 0 : 1);
    if (!sheetDisabled) expect(sheetPublisher).toHaveBeenCalledWith(expect.objectContaining({ runId, supabase: mockDb }));
    expect(require('../lib/auth').getBuybackSheetAccessToken).toHaveBeenCalledTimes(sheetDisabled ? 0 : 1);
    if (sheetFailure) expect(require('../lib/discord').sendDiscordNotification).toHaveBeenCalledWith(
      expect.objectContaining({ title: expect.stringContaining('一部失敗あり'), fields: expect.arrayContaining([
        { name: 'Google Sheet', value: 'sheet test failure', inline: false },
      ]) }),
    );
    if (tokyo) expect(require('../lib/peleka-catalog').publishCurrentTokyoPelekaCatalog)
      .toHaveBeenCalledWith(mockDb, runId, 'https://peleka.invalid/catalog', 'local-token');
    expect(boundary.bucket.remove).not.toHaveBeenCalled();
    for (const [index, [params]] of composePage.mock.calls.entries()) {
      const card = params.cards[0];
      const postal = Boolean(card.pelekaProduct);
      expect(params.dateText).toBe('09/07');
      expect(params.skipPriceLow).toBe(postal || card.tag !== 'BOX');
      expect(params.priceLowText).toBe(!postal && tokyo && card.tag === 'BOX' && !boxPriceLowEnabled ? '-' : undefined);
      const storePrice = products.find(product => product.id === card.source_shinsoku_id)!.price_high;
      expect(card.price_high).toBe(postal ? storePrice + 700 : storePrice);
      if (card.tag === 'BOX') {
        expect(params.layout.rows[0].cardY).toBe(tokyo ? 17 : 24);
        expect(params.layout.rows[0].priceLowY - params.layout.rows[0].priceHighY).toBe(30);
        expect(card.price_low).toBe((['DRAGON BALL', 'WEISS SCHWARZ'].includes(card.franchise) ? 69000 : 68000) - (postal ? 500 : 0));
        const png = await composePage.mock.results[index].value;
        const pixels = await sharp(png).extract({ left: 0, top: tokyo ? 130 : 114, width: 100, height: 30 }).removeAlpha().raw().toBuffer();
        let bluePixels = 0;
        for (let offset = 0; offset < pixels.length; offset += 3) {
          if (pixels[offset + 2] > pixels[offset] + 40 && pixels[offset + 2] > pixels[offset + 1] + 20) bluePixels++;
        }
        if (!postal) expect(bluePixels).toBeGreaterThan(5);
      }
      expect(params.totalSlots).toBe(card.tag === 'BOX' ? 30 : 24);
    }
    expect(boundary.uploads).toHaveLength(products.length + (tokyo ? FRANCHISES.length : 0) + Number(boostCase));
    for (const upload of boundary.uploads) {
      expect(upload.path).toContain(`generated/${store}/`);
      expect((await sharp(upload.image).metadata()).format).toBe('png');
    }
    if (tokyo && !sheetFailure && !sheetDisabled) {
      const { runGeneratePelekaPostal } = require('../jobs/generate-peleka-postal');
      process.env.PELEKA_CATALOG_REVISION = '1'; process.env.EXPECTED_BUSINESS_DATE = '2026-09-07';
      tables.run[0].tokyo_snapshot_id = mockPostalSnapshot.snapshotId;
      const publishCalls = require('../lib/peleka-catalog').publishCurrentTokyoPelekaCatalog.mock.calls.length;
      const sheetCalls = sheetPublisher.mock.calls.length;
      await expect(runGeneratePelekaPostal()).rejects.toThrow('postal pages must not exist');
      tables.generated_page = tables.generated_page.filter(page => page.kind === 'store');
      const before = JSON.stringify({ run: tables.run, cards: tables.prepared_card, pages: tables.generated_page });
      const eligibleProducts = mockPostalSnapshot.products;
      mockPostalSnapshot.products = [];
      await expect(runGeneratePelekaPostal()).rejects.toThrow('No eligible postal products');
      mockPostalSnapshot.products = eligibleProducts;
      process.env.EXPECTED_BUSINESS_DATE = '2026-09-08';
      await expect(runGeneratePelekaPostal()).rejects.toThrow('business date does not match');
      process.env.EXPECTED_BUSINESS_DATE = '2026-09-07';
      mockDb.rpc = jest.fn(async (_name: string, args: any) => {
        expect(tables.generated_page.every(page => page.kind === 'store')).toBe(true);
        tables.generated_page.push(...args.p_pages);
        return { error: null };
      });
      const fetchPostal = require('../lib/peleka-postal').fetchTokyoPelekaPostalSnapshot;
      fetchPostal.mockResolvedValueOnce(mockPostalSnapshot)
        .mockResolvedValueOnce({ ...mockPostalSnapshot, fingerprint: 'b'.repeat(32) });
      await expect(runGeneratePelekaPostal()).rejects.toThrow('画像生成中に変更');
      expect(mockDb.rpc).not.toHaveBeenCalled();
      expect(JSON.stringify({ run: tables.run, cards: tables.prepared_card, pages: tables.generated_page })).toBe(before);
      await runGeneratePelekaPostal();
      expect(mockDb.rpc).toHaveBeenCalledTimes(1);
      const refreshedPostal = tables.generated_page.filter(page => page.kind === 'postal');
      expect(refreshedPostal).toHaveLength(FRANCHISES.length + Number(boostCase));
      if (boostCase) {
        expect(refreshedPostal.find(page => page.page_label === '強化BOX買取表')).toMatchObject({
          layout_template_id: 'postal-boost',
          card_ids: [prepared.find(card => card.grade === '未開封BOX' && card.franchise === 'Pokemon')!.id],
        });
      }
      expect(JSON.stringify({ run: tables.run, cards: tables.prepared_card,
        pages: tables.generated_page.filter(page => page.kind === 'store') })).toBe(before);
      expect(require('../lib/peleka-catalog').publishCurrentTokyoPelekaCatalog.mock.calls.length).toBe(publishCalls);
      expect(sheetPublisher.mock.calls.length).toBe(sheetCalls);
      delete process.env.PELEKA_CATALOG_REVISION; delete process.env.EXPECTED_BUSINESS_DATE;
    }
  } finally {
    mockSheetDisabled = false;
    mockBoxPriceLowEnabled = false;
    quiet.mockRestore();
    for (const [key, value] of Object.entries(previousEnv)) {
      if (value === undefined) delete process.env[key]; else process.env[key] = value;
    }
  }
});
