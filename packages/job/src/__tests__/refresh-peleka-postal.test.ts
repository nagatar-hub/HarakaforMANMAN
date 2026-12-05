import { runRefreshPelekaPostal } from '../jobs/refresh-peleka-postal';

let db: any;
let rows: Record<string, any[]>;
let postalSnapshot: any;
let renderFailure: Error | null;
let readErrors: Record<string, Error>;
let renderedSnapshots: any[];
let renderedCards: any[][];
let generationVersions: string[];
let rpcErrors: Record<string, Error>;

jest.mock('../lib/supabase', () => ({ createSupabaseClientFromSecrets: async () => db }));
jest.mock('../lib/env', () => ({ getRequiredEnvOrSecret: async (name: string) => name.includes('URL')
  ? 'https://peleka.invalid/catalog' : 'token' }));
jest.mock('../lib/peleka-postal', () => {
  const actual = jest.requireActual('../lib/peleka-postal');
  return { ...actual, fetchTokyoPelekaPostalSnapshot: jest.fn() };
});
jest.mock('../lib/tokyo-postal-sheet', () => ({ publishTokyoPostalSheet: jest.fn() }));
jest.mock('../lib/tokyo-peleka-postal-render', () => ({
  renderTokyoPelekaPostalPages: jest.fn(async ({ snapshot, preparedCards, generationVersion, publishTogether }) => {
    renderedSnapshots.push(snapshot);
    renderedCards.push(structuredClone(preparedCards));
    generationVersions.push(generationVersion);
    if (renderFailure) throw renderFailure;
    const pages = snapshot.products.length ? [{
      id: '90000000-0000-4000-8000-000000000001',
      run_id: snapshot.runId,
      franchise: 'Pokemon', page_index: 0, page_label: 'PSA10', card_ids: ['card-1'],
      kind: 'postal', status: 'generated', display_name: '郵送買取 Pokemon PSA10 (1).png',
      image_key: 'generated/new.png', image_url: 'https://images.invalid/new.png',
      peleka_snapshot: snapshot,
    }] : [];
    await publishTogether(pages);
    return pages.length;
  }),
}));

const runId = '10000000-0000-4000-8000-000000000001';
const requestId = '20000000-0000-4000-8000-000000000001';
const snapshotId = '30000000-0000-4000-8000-000000000001';

function makeSnapshot(overrides: Record<string, unknown> = {}) {
  return {
    schemaVersion: 1, store: 'manman-akihabara', runId, snapshotId, revision: 2,
    businessDate: '2026-10-06', generatedAt: '2026-10-06T01:00:00Z',
    buyPriceDisplayMode: 'RANGE', boxBuybackEnabled: false, fingerprint: 'a'.repeat(32),
    products: [{ sourceId: 'source-1', franchise: 'Pokemon', productType: 'PSA10', name: 'ピカチュウ',
      modelNumber: '001', imageUrl: 'https://images.invalid/card.png', priceHigh: 1500, priceLow: 1200 }],
    ...overrides,
  };
}

function database() {
  const tables: Record<string, any[]> = {
    tokyo_peleka_postal_refresh: [{ run_id: runId, request_id: requestId, status: 'running', page_count: null }],
    run: [{ id: runId, store: 'manman-akihabara', status: 'completed', generate_done_at: '2026-10-06T02:00:00Z',
      tokyo_snapshot_id: snapshotId }],
    tokyo_buyback_snapshot: [{ id: snapshotId, store: 'manman-akihabara', business_date: '2026-10-06' }],
    generated_page: [
      { id: 'store-1', run_id: runId, kind: 'store', status: 'generated', card_ids: ['card-1'] },
      { id: 'postal-old', run_id: runId, kind: 'postal', status: 'generated', card_ids: ['card-1'] },
    ],
    tokyo_peleka_catalog_revisions: [{ run_id: runId, last_revision: 2 }],
    prepared_card: [{ id: 'card-1', run_id: runId, source_shinsoku_id: 'source-1', franchise: 'Pokemon',
      card_name: 'ピカチュウ', grade: 'PSA10', list_no: '001', image_url: 'https://store.invalid/card.png',
      alt_image_url: null, tag: 'PSA10', price_high: 1000, price_low: 800 }],
  };
  const rpc = jest.fn(async (name: string, args: any) => {
    if (rpcErrors[name]) return { error: rpcErrors[name] };
    const refresh = tables.tokyo_peleka_postal_refresh[0];
    if (name === 'fail_tokyo_peleka_postal_refresh' && refresh.request_id === args.p_request_id
      && refresh.status === 'running') Object.assign(refresh, { status: 'failed', error_message: args.p_error_message });
    if (name === 'replace_tokyo_peleka_postal_pages') {
      Object.assign(refresh, { status: 'succeeded', revision: args.p_expected_revision,
        fingerprint: args.p_expected_fingerprint, page_count: args.p_pages.length });
    }
    return { error: null };
  });
  const client = { rpc, from(table: string) {
    const filters: Array<(row: any) => boolean> = [];
    const query: any = {
      select: () => query,
      eq: (key: string, value: unknown) => { filters.push(row => row[key] === value); return query; },
      in: (key: string, values: unknown[]) => { filters.push(row => values.includes(row[key])); return query; },
      maybeSingle: async () => ({ data: (tables[table] ?? []).filter(row => filters.every(filter => filter(row)))[0] ?? null,
        error: readErrors[table] ?? null }),
      then: (resolve: any, reject: any) => Promise.resolve({
        data: (tables[table] ?? []).filter(row => filters.every(filter => filter(row))), error: readErrors[table] ?? null,
      }).then(resolve, reject),
    };
    return query;
  } };
  return { client, rpc, tables };
}

beforeEach(() => {
  process.env.STORE_NAME = 'manman-akihabara';
  process.env.RUN_ID = runId;
  process.env.POSTAL_REFRESH_REQUEST_ID = requestId;
  postalSnapshot = makeSnapshot();
  renderFailure = null;
  readErrors = {};
  renderedSnapshots = [];
  renderedCards = [];
  generationVersions = [];
  rpcErrors = {};
  const boundary = database();
  db = boundary.client;
  rows = boundary.tables;
  const fetchSnapshot = require('../lib/peleka-postal').fetchTokyoPelekaPostalSnapshot;
  fetchSnapshot.mockReset().mockImplementation(async () => postalSnapshot);
  require('../lib/tokyo-postal-sheet').publishTokyoPostalSheet.mockReset();
});

test('refresh uses latest allocated revision, Peleka prices, and atomically publishes without changing store rows', async () => {
  const before = JSON.stringify(rows.generated_page);
  await runRefreshPelekaPostal();
  const fetchSnapshot = require('../lib/peleka-postal').fetchTokyoPelekaPostalSnapshot;
  expect(fetchSnapshot).toHaveBeenCalledTimes(2);
  expect(fetchSnapshot).toHaveBeenCalledWith('https://peleka.invalid/catalog', 'token', { runId, revision: 2 });
  const publish = db.rpc.mock.calls.find(([name]: [string]) => name === 'replace_tokyo_peleka_postal_pages');
  expect(publish).toBeDefined();
  expect(publish[1]).toMatchObject({ p_run_id: runId, p_request_id: requestId, p_expected_revision: 2,
    p_expected_fingerprint: 'a'.repeat(32) });
  expect(publish[1].p_pages[0].peleka_snapshot.products[0]).toMatchObject({ priceHigh: 1500, priceLow: 1200 });
  expect(JSON.stringify(rows.generated_page)).toBe(before);
});

test('mid-render fingerprint change rerenders and publishes only the latest catalog', async () => {
  const fetchSnapshot = require('../lib/peleka-postal').fetchTokyoPelekaPostalSnapshot;
  const latest = makeSnapshot({ fingerprint: 'b'.repeat(32), products: [
    { ...makeSnapshot().products[0], priceHigh: 1700, priceLow: 1400 },
  ] });
  fetchSnapshot.mockResolvedValueOnce(makeSnapshot()).mockResolvedValueOnce(latest)
    .mockResolvedValueOnce(latest).mockResolvedValueOnce(latest);
  await runRefreshPelekaPostal();
  expect(renderedSnapshots).toHaveLength(2);
  expect(renderedSnapshots[1].fingerprint).toBe('b'.repeat(32));
  const publish = db.rpc.mock.calls.find(([name]: [string]) => name === 'replace_tokyo_peleka_postal_pages');
  expect(publish[1]).toMatchObject({ p_expected_fingerprint: 'b'.repeat(32) });
  expect(publish[1].p_pages[0].peleka_snapshot.products[0]).toMatchObject({ priceHigh: 1700, priceLow: 1400 });
  expect(db.rpc.mock.calls.filter(([name]: [string]) => name === 'fail_tokyo_peleka_postal_refresh')).toHaveLength(0);
});

test('mid-render revision change rereads cards and publishes the latest revision', async () => {
  const fetchSnapshot = require('../lib/peleka-postal').fetchTokyoPelekaPostalSnapshot;
  const latest = makeSnapshot({ revision: 3, fingerprint: 'c'.repeat(32) });
  fetchSnapshot.mockResolvedValueOnce(makeSnapshot()).mockImplementationOnce(async () => {
    rows.tokyo_peleka_catalog_revisions[0].last_revision = 3;
    rows.prepared_card[0].price_high = 1100;
    throw new Error('Peleka郵送カタログ取得失敗: HTTP 409 stale');
  }).mockResolvedValueOnce(latest).mockResolvedValueOnce(latest);
  await runRefreshPelekaPostal();
  expect(fetchSnapshot).toHaveBeenLastCalledWith('https://peleka.invalid/catalog', 'token', { runId, revision: 3 });
  expect(renderedSnapshots).toHaveLength(2);
  expect(renderedSnapshots[1].revision).toBe(3);
  expect(renderedCards.map(cards => cards[0].price_high)).toEqual([1000, 1100]);
  expect(generationVersions).toEqual([`${requestId}-1`, `${requestId}-2`]);
  expect(db.rpc.mock.calls.find(([name]: [string]) => name === 'replace_tokyo_peleka_postal_pages')[1])
    .toMatchObject({ p_expected_revision: 3, p_expected_fingerprint: 'c'.repeat(32) });
});

test('three catalog changes preserve old pages and record one failure', async () => {
  const fetchSnapshot = require('../lib/peleka-postal').fetchTokyoPelekaPostalSnapshot;
  fetchSnapshot.mockResolvedValueOnce(makeSnapshot({ fingerprint: '1'.repeat(32) }))
    .mockResolvedValueOnce(makeSnapshot({ fingerprint: '2'.repeat(32) }))
    .mockResolvedValueOnce(makeSnapshot({ fingerprint: '3'.repeat(32) }))
    .mockResolvedValueOnce(makeSnapshot({ fingerprint: '4'.repeat(32) }))
    .mockResolvedValueOnce(makeSnapshot({ fingerprint: '5'.repeat(32) }))
    .mockResolvedValueOnce(makeSnapshot({ fingerprint: '6'.repeat(32) }));
  const before = JSON.stringify(rows.generated_page);
  await expect(runRefreshPelekaPostal()).rejects.toThrow('画像生成中に変更');
  expect(renderedSnapshots).toHaveLength(3);
  expect(JSON.stringify(rows.generated_page)).toBe(before);
  expect(db.rpc.mock.calls.filter(([name]: [string]) => name === 'replace_tokyo_peleka_postal_pages')).toHaveLength(0);
  expect(db.rpc.mock.calls.filter(([name]: [string]) => name === 'fail_tokyo_peleka_postal_refresh')).toHaveLength(1);
  expect(rows.tokyo_peleka_postal_refresh[0].status).toBe('failed');
  await runRefreshPelekaPostal();
  expect(renderedSnapshots).toHaveLength(3);
  expect(db.rpc.mock.calls.filter(([name]: [string]) => name === 'fail_tokyo_peleka_postal_refresh')).toHaveLength(1);
});

test('render failure keeps publication untouched and records failure', async () => {
  renderFailure = new Error('image download failed');
  await expect(runRefreshPelekaPostal()).rejects.toThrow('image download failed');
  expect(db.rpc.mock.calls.some(([name]: [string]) => name === 'replace_tokyo_peleka_postal_pages')).toBe(false);
  expect(db.rpc.mock.calls.at(-1)[1].p_error_message).toBe('image download failed');
});

test('publication failure is not retried or suppressed', async () => {
  rpcErrors.replace_tokyo_peleka_postal_pages = new Error('connection lost');
  await expect(runRefreshPelekaPostal()).rejects.toThrow('Postal refresh publication failed: connection lost');
  expect(renderedSnapshots).toHaveLength(1);
  expect(db.rpc.mock.calls.filter(([name]: [string]) => name === 'replace_tokyo_peleka_postal_pages')).toHaveLength(1);
  expect(db.rpc.mock.calls.filter(([name]: [string]) => name === 'fail_tokyo_peleka_postal_refresh')).toHaveLength(1);
});

test('zero eligible products deliberately publishes an empty replacement', async () => {
  postalSnapshot = makeSnapshot({ products: [] });
  rows.generated_page.find(page => page.kind === 'store').card_ids = [];
  rows.prepared_card = [];
  await runRefreshPelekaPostal();
  const publish = db.rpc.mock.calls.find(([name]: [string]) => name === 'replace_tokyo_peleka_postal_pages');
  expect(publish[1].p_pages).toEqual([]);
});

test('another active Peleka run fails closed with an actionable retry message', async () => {
  require('../lib/peleka-postal').fetchTokyoPelekaPostalSnapshot.mockRejectedValue(
    new Error('Peleka郵送カタログ取得失敗: HTTP 409 stale'),
  );
  await expect(runRefreshPelekaPostal()).rejects.toThrow('Peleka同期完了後に再試行');
  expect(db.rpc.mock.calls.at(-1)[0]).toBe('fail_tokyo_peleka_postal_refresh');
});

test.each(['failed', 'superseded'] as const)('%s request redelivery exits without mutation', async state => {
  if (state === 'failed') rows.tokyo_peleka_postal_refresh[0].status = 'failed';
  else rows.tokyo_peleka_postal_refresh[0].request_id = '20000000-0000-4000-8000-000000000002';
  await runRefreshPelekaPostal();
  expect(require('../lib/peleka-postal').fetchTokyoPelekaPostalSnapshot).not.toHaveBeenCalled();
  expect(renderedSnapshots).toHaveLength(0);
  expect(db.rpc).not.toHaveBeenCalled();
  expect(require('../lib/tokyo-postal-sheet').publishTokyoPostalSheet).not.toHaveBeenCalled();
});

test('succeeded request redelivery resumes empty sheet publication', async () => {
  Object.assign(rows.tokyo_peleka_postal_refresh[0], { status: 'succeeded', page_count: 0 });
  await runRefreshPelekaPostal();
  expect(require('../lib/tokyo-postal-sheet').publishTokyoPostalSheet).toHaveBeenCalledWith(db, runId, true);
  expect(require('../lib/peleka-postal').fetchTokyoPelekaPostalSnapshot).not.toHaveBeenCalled();
  expect(db.rpc).not.toHaveBeenCalled();
});

test('refresh status database read errors remain failures', async () => {
  readErrors.tokyo_peleka_postal_refresh = new Error('database unavailable');
  await expect(runRefreshPelekaPostal()).rejects.toThrow('database unavailable');
  expect(require('../lib/tokyo-postal-sheet').publishTokyoPostalSheet).not.toHaveBeenCalled();
});
