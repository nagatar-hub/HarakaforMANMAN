const mockCompose: jest.Mock = jest.fn(async () => Buffer.from('rendered'));
const mockLoadPrices: jest.Mock = jest.fn(async () => new Map());
const mockApplyPrices: jest.Mock = jest.fn((cards) => cards);
const mockLoadSettings: jest.Mock = jest.fn(async () => ({ box_price_low_enabled: mockBoxPriceLowEnabled }));
const mockPublish: jest.Mock = jest.fn(async () => ({ status: 'completed', rowCount: 1 }));
const mockDownload: jest.Mock = jest.fn(async () => Buffer.from('asset'));
const mockCatalogPublish: jest.Mock = jest.fn(async () => ({ revision: 1, count: 1, productsSha256: 'local' }));
const mockPostalFetch: jest.Mock = jest.fn();
let mockDb: unknown;
let mockDisabled = false;
jest.mock('../jobs/generate-store-pickup', () => ({ generateStorePickup: jest.fn() }));
const mockLaunchJob: jest.Mock = jest.fn();
jest.mock('../lib/cloud-run', () => ({ runCloudRunJob: (...args: unknown[]) => mockLaunchJob(...args), fetchMetadataAccessToken: jest.fn() }));
let mockBoxPriceLowEnabled = false;
jest.mock('../lib/supabase', () => ({ createSupabaseClientFromSecrets: async () => mockDb }));
jest.mock('../lib/auth', () => ({ getAccessToken: async () => 'test', getBuybackSheetAccessToken: async () => 'test' }));
jest.mock('../lib/buyback-sheet', () => ({ isBuybackSheetPublishDisabled: () => mockDisabled, publishManmanBuybackSheet: (...args: unknown[]) => mockPublish(...args) }));
const mockNotify = jest.fn();
jest.mock('../lib/discord', () => ({ sendDiscordNotification: (...args: unknown[]) => mockNotify(...args), COLOR: { WARNING: 0xffaa00 } }));
jest.mock('../lib/image-composer', () => ({ composePage: (...args: unknown[]) => mockCompose(...args) }));
jest.mock('../lib/asset-storage', () => ({ downloadTemplateAsset: (...args: unknown[]) => mockDownload(...args) }));
jest.mock('../lib/google-drive', () => ({ downloadDriveFile: async () => Buffer.from('drive'), downloadImagesWithConcurrency: async () => [null] }));
jest.mock('../lib/pricing-settings', () => ({ loadStorePricingSettings: (...args: unknown[]) => mockLoadSettings(...args) }));
jest.mock('../lib/shinsoku-box-price-source', () => ({
  loadShinsokuBoxPriceMap: (...args: unknown[]) => mockLoadPrices(...args),
  applyCurrentShinsokuBoxPrices: (...args: unknown[]) => mockApplyPrices(...args),
}));
jest.mock('../lib/env', () => ({ getRequiredEnvOrSecret: async (name: string) => name === 'PELEKA_TOKYO_CATALOG_URL' ? 'https://peleka.invalid/catalog' : 'local-token' }));
jest.mock('../lib/peleka-catalog', () => ({ publishCurrentTokyoPelekaCatalog: (...args: unknown[]) => mockCatalogPublish(...args) }));
jest.mock('../lib/peleka-postal', () => {
  const actual = jest.requireActual('../lib/peleka-postal');
  return { ...actual, fetchTokyoPelekaPostalSnapshot: (...args: unknown[]) => mockPostalFetch(...args) };
});
jest.mock('../lib/tokyo-peleka-postal-render', () => ({ stampPostalIdentifier: async (image: Buffer) => image }));

test.each([
  [false, false, false, false], [true, false, false, false], [false, true, false, false],
  [false, false, true, false], [false, false, false, true],
] as const)('Tokyo regeneration preserves prices (sheet failure=%s, save failure=%s, disabled=%s, BOX lower=%s)', async (sheetFailure, saveFailure, disabled, boxPriceLowEnabled) => {
  const originalStore = process.env.STORE_NAME;
  const originalPage = process.env.PAGE_ID;
  try {
    for (const [store, snapshot, legacy] of [
      ['manman-akihabara', 'snapshot', false], ['manman-akihabara', null, true], ['manman', 'snapshot', true],
    ] as const) {
      jest.resetModules(); jest.clearAllMocks();
      mockDisabled = disabled;
      mockBoxPriceLowEnabled = boxPriceLowEnabled;
      mockPublish.mockImplementation(async () => {
        if (sheetFailure) throw new Error('sheet boundary failed');
        return { status: 'completed', rowCount: 1 };
      });
      process.env.STORE_NAME = store; process.env.PAGE_ID = 'page';
      const layout = { rows: [], priceBoxWidth: 100, priceBoxHeight: 20, cardFit: 'contain' };
      const card = { id: 'card', run_id: 'run', card_name: '[BOX]テスト', grade: 'BOX', tag: 'BOX', price_high: 9300, price_low: 1111 };
      const boosted = !legacy && boxPriceLowEnabled;
      const templateSlug = boosted ? 'extoreca_boost_box_30' : 'box_30';
      const page = { id: 'page', run_id: 'run', kind: 'store', franchise: 'Pokemon', layout_template_id: 'box-layout', card_ids: ['card'], page_label: boosted ? '強化BOX買取表-2' : 'BOX', page_index: 0 };
      mockDb = {
        from: (table: string) => {
          let single = false, updating = false;
          const query: Record<string, unknown> = {};
          const result = () => ({ data: table === 'run' ? single ? { id: 'run', started_at: new Date().toISOString(), order_list_import_id: 'import', tokyo_snapshot_id: snapshot } : [{ id: 'run' }]
            : table === 'generated_page' ? page : table === 'prepared_card' ? [card]
              : table === 'order_list_import' ? { business_date: '2026-09-07' }
                : table === 'asset_profile' ? [{ layout_config: layout, total_slots: 30, template_box_storage_path: 'wrong-legacy-template' }]
                  : table === 'layout_template' ? { id: 'box-layout', franchise: 'Pokemon', slug: templateSlug, grid_cols: 6, total_slots: 30,
                    template_storage_path: 'tokyo/' + templateSlug + '.png', card_back_storage_path: 'tokyo/box-back.png', layout_config: layout } : null,
            error: saveFailure && updating && table === 'generated_page' ? { message: 'save boundary failed' } : null });
          for (const method of ['select', 'eq', 'in', 'limit', 'returns', 'update']) query[method] = () => query;
          query.update = () => { updating = true; return query; };
          for (const method of ['single', 'maybeSingle']) query[method] = () => { single = true; return Promise.resolve(result()); };
          query.then = (resolve: (value: unknown) => unknown) => Promise.resolve(result()).then(resolve);
          return query;
        },
        storage: { from: () => ({ upload: async () => ({ error: null }), getPublicUrl: () => ({ data: { publicUrl: 'https://test.invalid/image.png' } }) }) },
      };
      const { runRegeneratePage } = await import('../jobs/regenerate-page.js');
      if (saveFailure && !legacy) {
        await expect(runRegeneratePage()).rejects.toThrow('再生成ページの保存に失敗');
        expect(mockPublish).not.toHaveBeenCalled();
        continue;
      }
      await runRegeneratePage();
      expect(require('../jobs/generate-store-pickup').generateStorePickup).toHaveBeenCalledTimes(legacy ? 0 : 1);
      expect(mockLaunchJob).not.toHaveBeenCalled();
      expect(mockLoadPrices).toHaveBeenCalledTimes(legacy ? 1 : 0);
      expect(mockApplyPrices).toHaveBeenCalledTimes(legacy ? 1 : 0);
      expect(mockLoadSettings).toHaveBeenCalledTimes(1);
      expect(mockPublish).toHaveBeenCalledTimes(!legacy && disabled ? 0 : 1);
      expect(mockNotify).toHaveBeenCalledTimes(!legacy && sheetFailure ? 1 : 0);
      const rendered = (mockCompose.mock.calls as unknown[][])[0][0] as Record<string, any>;
      expect(rendered.cards[0].price_high).toBe(9300);
      expect(rendered.skipPriceLow).toBe(false);
      expect(rendered.priceLowText).toBe(store === 'manman-akihabara' && !boxPriceLowEnabled ? '-' : undefined);
      expect(rendered.cards[0].price_low).toBe(1111);
      expect(rendered.requireCardImages).toBe(!legacy);
      expect(rendered.layout).toBe(layout);
      expect(mockDownload).toHaveBeenCalledWith(expect.objectContaining({ storagePath: 'tokyo/' + templateSlug + '.png' }));
      expect(mockDownload).toHaveBeenCalledWith(expect.objectContaining({ storagePath: 'tokyo/box-back.png' }));
      expect(mockCatalogPublish).toHaveBeenCalledTimes(legacy ? 0 : 1);
    }
  } finally {
    mockDisabled = false;
    mockBoxPriceLowEnabled = false;
    if (originalStore === undefined) delete process.env.STORE_NAME; else process.env.STORE_NAME = originalStore;
    if (originalPage === undefined) delete process.env.PAGE_ID; else process.env.PAGE_ID = originalPage;
  }
});

test('Tokyo regeneration stays pending until catalog sync, then failed sync can be retried', async () => {
  const originalStore = process.env.STORE_NAME;
  const originalPage = process.env.PAGE_ID;
  const statuses: string[] = [];
  const originalService = process.env.K_SERVICE;
  let startedAt = new Date().toISOString();
  try {
    jest.resetModules(); jest.clearAllMocks();
    process.env.STORE_NAME = 'manman-akihabara'; process.env.PAGE_ID = 'page';
    process.env.K_SERVICE = 'haraka-manman-akihabara-api';
    // 実シート出力は未完了ページを拒否するため、出力時点のページ状態を記録する。
    const statusesAtSheetPublish: string[] = [];
    mockPublish.mockImplementation(async () => {
      statusesAtSheetPublish.push(statuses[statuses.length - 1]);
      return { status: 'completed', rowCount: 1 };
    });
    mockCatalogPublish.mockRejectedValueOnce(new Error('catalog boundary failed'))
      .mockResolvedValue({ revision: 2, count: 1, productsSha256: 'local' });
    const layout = { rows: [], priceBoxWidth: 100, priceBoxHeight: 20, cardFit: 'contain' };
    const card = { id: 'card', run_id: 'run', card_name: '[BOX]テスト', grade: 'BOX', tag: 'BOX', price_high: 9300, price_low: 1111 };
    const page = { id: 'page', run_id: 'run', kind: 'store', franchise: 'Pokemon', layout_template_id: 'box-layout', card_ids: ['card'], page_label: 'BOX', page_index: 0 };
    mockDb = {
      from: (table: string) => {
        let single = false;
        const query: Record<string, unknown> = {};
        const result = () => ({ data: table === 'run' ? single
          ? { id: 'run', started_at: startedAt, order_list_import_id: 'import', tokyo_snapshot_id: 'snapshot' } : [{ id: 'run' }]
          : table === 'generated_page' ? page : table === 'prepared_card' ? [card]
            : table === 'order_list_import' ? { business_date: '2026-09-07' }
              : table === 'asset_profile' ? [{ layout_config: layout, total_slots: 30 }]
              : table === 'layout_template' ? { id: 'box-layout', franchise: 'Pokemon', slug: 'box_30', grid_cols: 6, total_slots: 30,
                template_storage_path: 'tokyo/box_30.png', card_back_storage_path: 'tokyo/box-back.png', layout_config: layout } : null,
          error: null });
        for (const method of ['select', 'eq', 'in', 'limit', 'returns']) query[method] = () => query;
        query.update = (value: { status?: string }) => { if (table === 'generated_page' && value.status) statuses.push(value.status); return query; };
        for (const method of ['single', 'maybeSingle']) query[method] = () => { single = true; return Promise.resolve(result()); };
        query.then = (resolve: (value: unknown) => unknown) => Promise.resolve(result()).then(resolve);
        return query;
      },
      storage: { from: () => ({ upload: async () => ({ error: null }), getPublicUrl: () => ({ data: { publicUrl: 'https://test.invalid/image.png' } }) }) },
    };
    const { runRegeneratePage } = await import('../jobs/regenerate-page.js');
    await expect(runRegeneratePage()).rejects.toThrow('catalog boundary failed');
    expect(statuses).toEqual(['pending', 'failed']);
    expect(statusesAtSheetPublish).toEqual([]);
    expect(mockLaunchJob).not.toHaveBeenCalled();
    expect(mockCatalogPublish).toHaveBeenLastCalledWith(
      mockDb, 'run', 'https://peleka.invalid/catalog', 'local-token', 'page',
    );

    statuses.length = 0;
    await runRegeneratePage();
    expect(statuses).toEqual(['pending', 'generated']);
    expect(statusesAtSheetPublish).toEqual(['generated']);
    expect(mockLaunchJob).toHaveBeenCalledTimes(1);
    expect(mockLaunchJob).toHaveBeenCalledWith(expect.objectContaining({
      jobName: 'haraka-manman-akihabara-generate', taskCount: 1, containerOverrides: [{ env: [
        { name: 'JOB_NAME', value: 'generate-store-pickup' }, { name: 'STORE_NAME', value: 'manman-akihabara' },
        { name: 'RUN_ID', value: 'run' }, { name: 'TRIGGER', value: 'regenerate-page' },
      ] }],
    }));
    expect(require('../jobs/generate-store-pickup').generateStorePickup).not.toHaveBeenCalled();
    expect(mockCatalogPublish).toHaveBeenLastCalledWith(
      mockDb, 'run', 'https://peleka.invalid/catalog', 'local-token', 'page',
    );
    statuses.length = 0;
    mockLaunchJob.mockRejectedValueOnce(new Error('launch response lost'));
    await runRegeneratePage();
    expect(statuses).toEqual(['pending', 'generated']);
    expect(mockLaunchJob).toHaveBeenCalledTimes(2);
    expect(mockNotify).toHaveBeenCalledWith(expect.objectContaining({ description: expect.stringContaining('launch response lost') }));
    expect(require('../jobs/generate-store-pickup').generateStorePickup).not.toHaveBeenCalled();

    startedAt = '2020-01-01T00:00:00.000Z';
    await runRegeneratePage();
    expect(mockLaunchJob).toHaveBeenCalledTimes(2);
  } finally {
    mockDisabled = false;
    if (originalService === undefined) delete process.env.K_SERVICE; else process.env.K_SERVICE = originalService;
    if (originalStore === undefined) delete process.env.STORE_NAME; else process.env.STORE_NAME = originalStore;
    if (originalPage === undefined) delete process.env.PAGE_ID; else process.env.PAGE_ID = originalPage;
  }
});

test('postal regeneration uses the saved matching Peleka revision and never republishes store data', async () => {
  const originalStore = process.env.STORE_NAME;
  const originalPage = process.env.PAGE_ID;
  const runId = '10000000-0000-4000-8000-000000000001';
  const snapshot = {
    schemaVersion: 1, store: 'manman-akihabara', runId, snapshotId: '20000000-0000-4000-8000-000000000001',
    revision: 4, businessDate: '2026-10-06', generatedAt: '2026-10-06T01:00:00.000Z',
    buyPriceDisplayMode: 'UPPER_ONLY', boxBuybackEnabled: false, fingerprint: 'b'.repeat(32),
    products: [{ sourceId: 'source-1', franchise: 'Pokemon', productType: 'PSA10', name: 'ピカチュウ',
      modelNumber: '001', imageUrl: 'https://postal.invalid/card.png', priceHigh: 15000, priceLow: 12000 }],
  };
  const savedSnapshot = { ...snapshot, fingerprint: 'a'.repeat(32), buyPriceDisplayMode: 'RANGE',
    products: [{ ...snapshot.products[0], priceHigh: 11000, priceLow: 9000 }] };
  const pageUpdates: Record<string, unknown>[] = [];
  try {
    jest.resetModules(); jest.clearAllMocks(); mockPostalFetch.mockResolvedValue(snapshot);
    process.env.STORE_NAME = 'manman-akihabara'; process.env.PAGE_ID = 'postal-page';
    const layout = { rows: [], priceBoxWidth: 100, priceBoxHeight: 20, cardFit: 'contain' };
    const card = { id: 'card-1', run_id: runId, source_shinsoku_id: 'source-1', franchise: 'Pokemon',
      card_name: 'ピカチュウ', grade: 'PSA10', list_no: '001', tag: 'PSA10', image_url: 'https://store.invalid/card.png',
      alt_image_url: null, price_high: 10000, price_low: 8000 };
    const page = { id: 'postal-page', run_id: runId, franchise: 'Pokemon', kind: 'postal', layout_template_id: 'layout',
      card_ids: ['card-1'], page_label: 'PSA10', page_index: 0, peleka_snapshot: savedSnapshot };
    mockDb = {
      from: (table: string) => {
        let single = false;
        const query: Record<string, unknown> = {};
        const result = () => ({ data: table === 'run' ? single
          ? { id: runId, order_list_import_id: 'import', tokyo_snapshot_id: 'tokyo-snapshot' } : [{ id: runId }]
          : table === 'generated_page' ? single ? page : [page] : table === 'prepared_card' ? [card]
            : table === 'order_list_import' ? { business_date: '2026-10-05' }
              : table === 'asset_profile' ? [{ layout_config: layout, total_slots: 30 }]
                : table === 'layout_template' ? { id: 'layout', franchise: 'Pokemon', slug: 'psa_24', grid_cols: 6,
                  total_slots: 24, template_storage_path: 'template', card_back_storage_path: 'back', layout_config: layout } : null,
        error: null });
        for (const method of ['select', 'eq', 'in', 'limit', 'returns']) query[method] = () => query;
        query.update = (value: Record<string, unknown>) => { if (table === 'generated_page') pageUpdates.push(value); return query; };
        for (const method of ['single', 'maybeSingle']) query[method] = () => { single = true; return Promise.resolve(result()); };
        query.then = (resolve: (value: unknown) => unknown) => Promise.resolve(result()).then(resolve);
        return query;
      },
      storage: { from: () => ({ upload: async () => ({ error: null }), remove: async () => ({ error: null }),
        getPublicUrl: () => ({ data: { publicUrl: 'https://test.invalid/postal.png' } }) }) },
    };
    const { runRegeneratePage } = await import('../jobs/regenerate-page.js');
    await runRegeneratePage();
    expect(mockPostalFetch).toHaveBeenCalledTimes(2);
    expect(mockCatalogPublish).not.toHaveBeenCalled();
    expect(mockPublish).not.toHaveBeenCalled();
    const rendered = mockCompose.mock.calls[0][0];
    expect(rendered.cards[0]).toMatchObject({ image_url: 'https://postal.invalid/card.png', price_high: 15000, price_low: 12000 });
    expect(rendered.skipPriceLow).toBe(true);
    expect(pageUpdates.at(-1)?.peleka_snapshot).toMatchObject({ fingerprint: 'b'.repeat(32), buyPriceDisplayMode: 'UPPER_ONLY' });
  } finally {
    if (originalStore === undefined) delete process.env.STORE_NAME; else process.env.STORE_NAME = originalStore;
    if (originalPage === undefined) delete process.env.PAGE_ID; else process.env.PAGE_ID = originalPage;
  }
});
