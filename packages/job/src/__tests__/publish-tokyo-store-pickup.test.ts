import { createClient } from '@supabase/supabase-js';
import type { Database } from '@haraka/shared';
import sharp from 'sharp';
import { generateStorePickup } from '../jobs/generate-store-pickup.js';
import * as market from '../lib/store-pickup-quotes.js';

jest.mock('../lib/store.js', () => ({ STORE_NAME: 'manman-akihabara' }));
afterEach(() => jest.restoreAllMocks());

const store = 'manman-akihabara';
const name = 'ピカチュウ';
const layout = {
  store, franchise: 'Pokemon', slug: 'psa_1', kind: 'store', is_active: true, total_slots: 1, grid_cols: 1,
  template_storage_path: 'template.png', card_back_storage_path: 'back.png',
  layout_config: { startX: 10, priceStartX: 10, colWidth: 100, cardWidth: 90, cardHeight: 110,
    priceBoxWidth: 100, priceBoxHeight: 35, dateX: 350, dateY: 300, rows: [{ cardY: 10, priceHighY: 130, priceLowY: 170 }] },
};

test.each(['publish', 'tie', 'source-changed', 'lost-insert-response'] as const)(
  '掲載版の作成から読戻し・清掃まで %s', async scenario => {
    const now = new Date().toISOString();
    const run = { id: 'run', store, started_at: now, order_list_import_id: 'list', tokyo_snapshot_id: 'snapshot' };
    const reference = scenario === 'tie' ? 50000 : 42000;
    jest.spyOn(market, 'fetchStorePickupQuotes').mockResolvedValue({ checkedAt: now, counts: [1], quotes: [
      { franchise: 'Pokemon', grade: 'PSA10', name, number: '001/100', outlet: 'checker/11',
        product: '77', price: reference, updatedAt: now, source: 'https://example.test/offer' },
    ] });
    const png = await sharp({ create: { width: 480, height: 360, channels: 3, background: '#efe9de' } }).png().toBuffer();
    const uploaded: Buffer[] = [];
    const removed: unknown[] = [];
    const inserted: { manifest: { pages: { ids: string[]; file: string; lines: string[] }[] }; reference_prices: Record<string, {price: number}> }[] = [];
    let pageReads = 0;
    const boundary: typeof fetch = async (input, init) => {
      const request = new Request(input, init);
      const url = new URL(request.url);
      const table = url.pathname.split('/').pop();
      if (url.pathname.startsWith('/storage/v1/')) {
        if (request.method === 'GET') return new Response(new Uint8Array(png));
        if (request.method === 'DELETE') {
          removed.push(await request.json());
          return Response.json([]);
        }
        expect(url.pathname).toMatch(/\/stores\/manman-akihabara\/store-pickups\/[\da-f-]+\/0\.png$/u);
        uploaded.push(Buffer.from(await request.arrayBuffer()));
        return Response.json({ Key: url.pathname });
      }
      switch (table) {
        case 'run':
          expect(url.searchParams.get('store')).toBe('eq.' + store);
          expect(url.searchParams.get('status')).toBe('eq.completed');
          return Response.json(run);
        case 'tokyo_buyback_snapshot':
          expect(url.searchParams.get('order_list_import_id')).toBe('eq.list');
          return Response.json({ id: 'snapshot', order_list_import_id: 'list' });
        case 'order_list_import':
          return Response.json({ id: 'list' });
        case 'generated_page': {
          expect(url.searchParams.get('kind')).toBe('eq.store');
          const changed = ++pageReads === 2 && scenario === 'source-changed';
          return Response.json([{ id: 'source', status: 'generated', page_label: name, image_key: changed ? 'changed.png' : 'page.png',
            tokyo_store_rendered: { displayDate: '2026-12-09', boxPriceLowEnabled: false, cards: { card: { high: 50000, low: null } } } }]);
        }
        case 'prepared_card': return Response.json([{ id: 'card', franchise: 'Pokemon', grade: 'PSA10', list_no: '001/100',
          card_name: name, price_high: 99000, source_shinsoku_id: 'product' }]);
        case 'tokyo_buyback_product': return Response.json([{ id: 'product', franchise: 'Pokemon', product_type: 'psa', origins: [{ source: 'kecak', id: 'excel' }] }]);
        case 'order_list_item':
          expect(url.searchParams.get('import_id')).toBe('eq.list');
          return Response.json([{ id: 'item', franchise: 'Pokemon', excel_product_id: 'excel', match_status: 'matched' }]);
        case 'layout_template': return Response.json([layout]);
        case 'asset_profile': return Response.json([{ franchise: 'Pokemon', price_format: '￥{price}', font_family: 'Arial' }]);
        case 'tokyo_store_pickup_edition':
          if (request.method === 'GET') return Response.json(inserted.length ? [{ id: 'published' }] : []);
          inserted.push(await request.json() as (typeof inserted)[number]);
          return scenario === 'lost-insert-response'
            ? Response.json({ message: 'commit acknowledged by storage only' }, { status: 400 })
            : new Response(null, { status: 201 });
        default: throw Error('Unexpected request ' + url.pathname);
      }
    };
    const db = createClient<Database>('https://example.test', 'test-key', { global: { fetch: boundary } });
    const job = generateStorePickup(run.id, { db, cardImages: new Map([['card', png]]) });
    if (scenario === 'source-changed' || scenario === 'lost-insert-response') {
      await expect(job).rejects.toBeDefined();
    } else {
      await job;
    }
    if (scenario === 'source-changed') {
      expect(inserted).toHaveLength(0);
      expect(removed).toHaveLength(1);
    } else {
      expect(inserted).toHaveLength(1);
      expect(removed).toHaveLength(0);
      const pages = inserted[0].manifest.pages;
      if (scenario === 'tie') {
        expect(pages).toEqual([]);
      } else {
        expect(pages).toHaveLength(1);
        expect(pages[0].ids).toEqual(['card']);
        expect(pages[0].lines[0]).toContain('￥50,000');
        expect(inserted[0].reference_prices.card.price).toBe(50000);
      }
    }
    expect(uploaded).toHaveLength(scenario === 'tie' ? 0 : 1);
    if (uploaded.length) {
      expect(await sharp(uploaded[0]).metadata()).toMatchObject({ format: 'png', width: 480, height: 410 });
    }
  });
