import { createClient } from '@supabase/supabase-js';
import { createHash } from 'node:crypto';
import type { Database } from '@haraka/shared';
import sharp from 'sharp';
import { generateStorePickup } from '../jobs/generate-store-pickup.js';
import * as market from '../lib/store-pickup-quotes.js';
import * as videos from '../lib/store-pickup-video.js';
import * as cloud from '../lib/cloud-run.js';
import * as discord from '../lib/discord.js';

jest.mock('../lib/store.js', () => ({ STORE_NAME: 'manman-akihabara' }));
afterEach(() => jest.restoreAllMocks());

const store = 'manman-akihabara';
const name = 'ピカチュウ';
const layout = {
  store, franchise: 'Pokemon', slug: 'psa_4', kind: 'store', is_active: true, total_slots: 4, grid_cols: 4,
  template_storage_path: 'template.png', card_back_storage_path: 'back.png',
  layout_config: { startX: 10, priceStartX: 10, colWidth: 100, cardWidth: 90, cardHeight: 110,
    priceBoxWidth: 100, priceBoxHeight: 35, dateX: 350, dateY: 300, rows: [{ cardY: 10, priceHighY: 130, priceLowY: 170 }] },
};

test.each(['publish', 'one-card', 'two-cards', 'tie', 'video-render-failed', 'video-upload-failed', 'source-changed', 'lost-insert-response'] as const)(
  '掲載版の作成から読戻し・清掃まで %s', async scenario => {
    const launch = jest.spyOn(cloud,'runCloudRunJob').mockResolvedValue(undefined);
    const now = new Date().toISOString();
    const run = { id: 'run', store, started_at: now, order_list_import_id: 'list', tokyo_snapshot_id: 'snapshot' };
    const reference = scenario === 'tie' ? 50000 : 42000;
    const count = scenario === 'one-card' ? 1 : scenario === 'two-cards' ? 2 : 3;
    const products = Array.from({ length: count }, (_, i) => ({
      id: 'card' + i, name: name + (i + 1), number: '00' + (i + 1) + '/100',
      product: 'product' + i, excel: 'excel' + i,
    }));
    const ids = products.map(p => p.id);
    jest.spyOn(market, 'fetchStorePickupQuotes').mockResolvedValue({ checkedAt: now, counts: [count], quotes: products.map(p => ({
      franchise: 'Pokemon', grade: 'PSA10', name: p.name, number: p.number, outlet: 'checker/11',
      product: p.product, price: reference, updatedAt: now, source: 'https://example.test/offer',
    })) });
    const png = await sharp({ create: { width: 480, height: 360, channels: 3, background: '#efe9de' } }).png().toBuffer();
    const mp4 = Buffer.from('video fixture');
    const renderVideo = jest.spyOn(videos, 'renderStorePickupVideo').mockResolvedValue(mp4);
    if (scenario === 'video-render-failed') renderVideo.mockRejectedValue(new Error('renderer exited'));
    const notify = jest.spyOn(discord, 'sendDiscordNotification').mockResolvedValue(undefined);
    const uploaded: Buffer[] = [];
    const removed: { prefixes: string[] }[] = [];
    const inserted: { manifest: { pages: { ids: string[]; file: string; lines: string[]; videoFile?: string; videoCredit?: string }[] }; reference_prices: Record<string, {price: number}> }[] = [];
    const paper = await sharp({ create:{ width:1240,height:1760,channels:3,background:'white' } }).png().toBuffer();
    const summaries: Buffer[] = [];
    let pageReads = 0;
    const boundary: typeof fetch = async (input, init) => {
      const request = new Request(input, init);
      const url = new URL(request.url);
      const table = url.pathname.split('/').pop();
      if (url.pathname.startsWith('/storage/v1/')) {
        if (url.pathname.includes('/tokyo-pickup-compilation-inputs')) {
          if (request.method === 'POST') {
            const packet = await request.json() as {faces: {id:string}[]};
            expect(packet.faces.map((f: {id:string})=>f.id)).toEqual(ids);
          }
          return Response.json({});
        }
        if (request.method === 'GET') return new Response(new Uint8Array(table === '16.png' ? paper : png));
        if (table === 'summary-0.png' && request.method === 'POST') {
          summaries.push(Buffer.from(await request.arrayBuffer()));
          return Response.json({ Key: url.pathname });
        }
        if (request.method === 'DELETE') {
          removed.push(await request.json() as { prefixes: string[] });
          return Response.json([]);
        }
        expect(url.pathname).toMatch(/\/stores\/manman-akihabara\/store-pickups\/[\da-f-]+\/0\.(png|mp4)$/u);
        expect(request.headers.get('content-type')).toBe(url.pathname.endsWith('.mp4') ? 'video/mp4' : 'image/png');
        uploaded.push(Buffer.from(await request.arrayBuffer()));
        if (url.pathname.endsWith('.mp4') && scenario === 'video-upload-failed') {
          return Response.json({ message: 'upload failed' }, { status: 400 });
        }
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
            tokyo_store_rendered: { displayDate: '2026-12-09', boxPriceLowEnabled: false,
              cards: Object.fromEntries(ids.map(id => [id, { high: 50000, low: null }])) } }]);
        }
        case 'prepared_card': return Response.json(products.map(p => ({ id: p.id, franchise: 'Pokemon', grade: 'PSA10',
          list_no: p.number, card_name: p.name, price_high: 99000, source_shinsoku_id: p.product })));
        case 'tokyo_buyback_product': return Response.json(products.map(p => ({ id: p.product, franchise: 'Pokemon',
          product_type: 'psa', origins: [{ source: 'kecak', id: p.excel }] })));
        case 'order_list_item':
          expect(url.searchParams.get('import_id')).toBe('eq.list');
          return Response.json(products.map(p => ({ id: 'item-' + p.id, franchise: 'Pokemon', excel_product_id: p.excel, match_status: 'matched' })));
        case 'layout_template': return Response.json([layout, {...layout,slug:'store_20',total_slots:16,template_storage_path:'16.png',
          layout_config:{...layout.layout_config,dateX:900,dateY:1650}}]);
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
    const cardImages = new Map([...ids, 'unselected'].map(id => [id, png]));
    const job = generateStorePickup(run.id, { db, cardImages });
    if (scenario === 'source-changed' || scenario === 'lost-insert-response') {
      await expect(job).rejects.toBeDefined();
    } else {
      await job;
    }
    if (scenario === 'source-changed') {
      expect(inserted).toHaveLength(0);
      expect(removed.flatMap(body => body.prefixes.map(p => p.split('/').pop()))).toEqual(['0.png','0.mp4','summary-0.png']);
    } else {
      expect(inserted).toHaveLength(1);
      const failedVideo = scenario === 'video-render-failed' || scenario === 'video-upload-failed';
      expect(removed.flatMap(body => body.prefixes.map(p => p.split('/').pop())))
        .toEqual(scenario === 'video-upload-failed' ? ['0.mp4'] : []);
      const pages = inserted[0].manifest.pages;
      if (scenario === 'tie') {
        expect(pages).toEqual([]);
        expect(inserted[0].manifest).not.toHaveProperty('summaryPages');
      } else {
        expect(inserted[0].manifest).toMatchObject({summaryPages:[{ids, grade:'PSA10', file:expect.stringMatching(/^summary-.*\.png$/)}]});
        expect(await sharp(summaries[0]).metadata()).toMatchObject({width:1240,height:1890});
        expect(pages).toHaveLength(1);
        expect(pages[0].ids).toEqual(ids);
        expect(pages[0].lines[0]).toContain('￥50,000');
        expect(inserted[0].reference_prices[ids[0]].price).toBe(50000);
        if (failedVideo || count < 3) {
          expect(pages[0]).not.toHaveProperty('videoFile');
          expect(pages[0]).not.toHaveProperty('videoCredit');
          if (failedVideo) expect(notify).toHaveBeenCalledWith(expect.objectContaining({ description: expect.stringContaining('動画生成・保存失敗') }));
          else expect(notify).not.toHaveBeenCalled();
        } else {
          const hash = createHash('sha256').update(mp4).digest('hex').slice(0, 16);
          expect(pages[0].videoFile).toBe(pages[0].file.replace(/-[a-f0-9]{16}\.png$/, '-' + hash + '.mp4'));
          expect(pages[0].videoCredit).toBe('BGM：Energy Drink／Reo');
        }
      }
    }
    expect(launch).toHaveBeenCalledTimes(['source-changed','lost-insert-response','tie'].includes(scenario) ? 0 : 1);
    expect(uploaded).toHaveLength(scenario === 'tie' ? 0 : scenario === 'video-render-failed' || count < 3 ? 1 : 2);
    if (uploaded.length) {
      expect(await sharp(uploaded[0]).metadata()).toMatchObject({ format: 'png', width: 480, height: 410 });
    }
    if (uploaded.length && count >= 3) {
      expect(renderVideo).toHaveBeenCalledWith({ sheet: uploaded[0], checkedAt: now, cardBack: undefined,
        cards: products.map(p => ({ image: png, price: 50000, reference,
          name: p.name, details: p.number + ' PSA10', comparedStores: 1 })) });
      if (uploaded.length === 2) expect(uploaded[1]).toEqual(mp4);
    } else {
      expect(renderVideo).not.toHaveBeenCalled();
    }
    expect([...cardImages.keys()]).toEqual(scenario === 'tie' ? [] : ids);
  });
