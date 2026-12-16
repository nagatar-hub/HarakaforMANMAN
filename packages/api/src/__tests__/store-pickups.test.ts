import assert from 'node:assert/strict';
import { test } from 'node:test';
import JSZip from 'jszip';

process.env.STORE_NAME = 'manman-akihabara';
process.env.SUPABASE_URL = 'https://haraka-test.invalid';
process.env.SUPABASE_SERVICE_ROLE_KEY = 'test-key';

const editionId = '00000000-0000-4000-8000-000000000001';
const runId = '00000000-0000-4000-8000-000000000002';
const cardId = '00000000-0000-4000-8000-000000000003';
const publicManifest = {
  editionId, runId, date: '2026-12-10', sourceDate: '2026-12-09',
  pages: [{ file: '01-ピカチュウ.png', ids: [cardId] }],
};
const edition = {
  run_id: runId, business_date: publicManifest.date, manifest: { ...publicManifest, storePageVersions: { source: 'store/page.png' },
    delivery: {storePages:1,postalPages:1,sheetsFailed:false} },
  reference_prices: { [cardId]: { name: 'ピカチュウ', number: '1/10', grade: 'PSA10', price: 10000, reference: 9000, offers: [{ outlet: 'shop' }] } },
};

test('当日の実行一覧と詳細はピックアップ・動画の公開ファイルが揃った場合だけ完了を返す', async t => {
  const { runRoutes } = await import('../routes/runs.js');
  const now = new Date().toISOString();
  const row = {id:runId, store:'manman-akihabara', status:'completed', order_list_import_id:'order', started_at:now,
    generate_done_at:now as string|null, progress_message:null as string|null, generate_claim_token:'private'};
  const pages = [{id:'source',run_id:runId,kind:'store',status:'generated',image_key:'store/page.png'},
    {id:'mail',run_id:runId,kind:'postal',status:'generated',image_key:'mail/postal.png'}];
  const video = {videoFile:'all.mp4',coverFile:'all.png',highestCardId:cardId,highestPrice:10000,cardIds:[cardId]};
  const media = {...edition,id:editionId,manifest:{...structuredClone(edition.manifest),orderListImportId:'order'},
    compilation_status:'running',compilation_started_at:now,tiktok:video};
  let published = false, present = false, keys = 0;
  t.mock.method(globalThis,'fetch', async (input:Parameters<typeof fetch>[0], init?:RequestInit) => {
    const req = new Request(input,init), url = new URL(req.url);
    if (url.pathname.endsWith('/run')) return Response.json([row]);
    if (url.pathname.endsWith('/generated_page')) {
      assert.equal(url.searchParams.get('run_id'),'eq.'+runId);
      return new Response(req.method==='HEAD'?null:JSON.stringify(pages),{headers:{'content-range':'0-1/2','content-type':'application/json'}});
    }
    if (url.pathname.endsWith('/tokyo_peleka_postal_refresh')) return Response.json([]);
    if (url.pathname.endsWith('/tokyo_store_pickup_edition')) {
      assert.equal(url.searchParams.get('run_id'),'eq.'+runId);
      assert.equal(url.searchParams.get('store'),'eq.manman-akihabara');
      return Response.json(published?[media]:[]);
    }
    assert(url.pathname.endsWith('/object/list/haraka-images'));
    keys++;
    return Response.json(['page.png','postal.png','0.png','all.png',...(present?['all.mp4']:[])].map(name=>({name,metadata:{size:123}})));
  });
  async function check(status:string,reason:string, detail=false) {
    const response=await runRoutes.request('/runs'+(detail?'/'+runId:''));
    assert.equal(response.status,200);
    const data=await response.json() as any;
    const current=detail?data:data[0];
    assert.equal(current.generate_claim_token,undefined);
    assert.deepEqual(current.delivery,{status,reason});
    assert.equal(current.status,'completed');
    if (detail) assert.equal(current.generated_page_count,2);
  }
  row.generate_done_at=null;
  await check('pending','generation');
  row.generate_done_at=now;
  await check('pending','pickup');
  row.progress_message='店頭ピックアップの生成失敗';
  await check('failed','pickup');
  published=true;
  await check('pending','compilation',true);
  assert.equal(keys,0);
  media.compilation_status='ready';
  await check('failed','storage');
  present=true;
  await check('ready','complete',true);
  const before=keys;
  await check('ready','complete');
  assert.equal(keys,before);
  media.manifest.storePageVersions.source='store/edited.png';
  await check('failed','store_version');
});

test('日付とRunが一致し、掲載中のすべての店頭画像が同じ版のときだけ公開する', async t => {
  const { storePickupRoutes } = await import('../routes/store-pickups.js');
  const route = '/gallery/store-pickups?date=2026-12-10&runId=' + runId;
  let source = { id: 'source', status: 'generated', image_key: 'store/page.png' };
  let extra = false;
  t.mock.method(globalThis, 'fetch', async (input: Parameters<typeof fetch>[0]) => {
    const url = new URL(new Request(input).url);
    if (url.pathname.endsWith('/tokyo_store_pickup_edition')) {
      assert.equal(url.searchParams.get('run_id'), 'eq.' + runId);
      assert.equal(url.searchParams.get('business_date'), 'eq.2026-12-10');
      return Response.json([edition]);
    }
    assert(url.pathname.endsWith('/generated_page'));
    assert.equal(url.searchParams.get('run_id'), 'eq.' + runId);
    assert.equal(url.searchParams.get('kind'), 'eq.store');
    return Response.json(extra ? [source, { ...source, id: 'other' }] : [source]);
  });
  const response = await storePickupRoutes.request(route);
  assert.equal(response.status, 200);
  assert.equal(response.headers.get('cache-control'), 'no-store');
  assert.deepEqual(await response.json(), publicManifest);
  source.status = 'pending';
  assert.equal(await (await storePickupRoutes.request(route)).json(), null);
  source = { ...source, image_key: 'store/updated.png', status: 'generated' };
  assert.equal(await (await storePickupRoutes.request(route)).json(), null);
  source.image_key = 'store/page.png';
  extra = true;
  assert.equal(await (await storePickupRoutes.request(route)).json(), null);
});

test('詳細とPNG・ZIPには公開版の掲載商品・価格・画像だけを返す', async t => {
  const { storePickupRoutes } = await import('../routes/store-pickups.js');
  const root = '/gallery/store-pickups/' + editionId + '/';
  const imagePath = '/storage/v1/object/public/haraka-images/stores/manman-akihabara/store-pickups/' + editionId + '/0.png';
  const png = Buffer.from([137, 80, 78, 71]);
  t.mock.method(globalThis, 'fetch', async (input: Parameters<typeof fetch>[0]) => {
    const url = new URL(new Request(input).url);
    if (url.pathname.endsWith('/tokyo_store_pickup_edition')) {
      assert.equal(url.searchParams.get('id'), 'eq.' + editionId);
      return Response.json([edition]);
    }
    if (url.pathname.endsWith('/prepared_card')) {
      assert.equal(url.searchParams.get('run_id'), 'eq.' + runId);
      assert.equal(url.searchParams.get('id'), 'in.(' + cardId + ')');
      return Response.json([{ id: cardId, image_url: null, alt_image_url: 'https://example.org/card.png', tag: 'ピカチュウ' }]);
    }
    assert.equal(url.pathname, imagePath);
    return new Response(png);
  });
  assert.deepEqual(await (await storePickupRoutes.request(root + 'pages/0/cards')).json(), { cards: [
    { cardId, name: 'ピカチュウ', number: '1/10', grade: 'PSA10', price: 10000, reference: 9000, imageUrl: 'https://example.org/card.png', tag: 'ピカチュウ' },
  ] });
  assert.equal((await storePickupRoutes.request(root + 'pages/1/cards')).status, 404);
  assert.equal((await storePickupRoutes.request(root + 'unlisted.mp4')).status, 404);
  const filename = publicManifest.pages[0].file;
  const direct = await storePickupRoutes.request(root + encodeURIComponent(filename) + '?download=1');
  const redirect = new URL(direct.headers.get('location')!);
  assert.equal(redirect.pathname, imagePath);
  assert.equal(redirect.searchParams.get('download'), filename);
  const response = await storePickupRoutes.request(root + 'pickup.zip');
  assert.equal(response.headers.get('content-type'), 'application/zip');
  const archive = await JSZip.loadAsync(await response.arrayBuffer());
  assert.deepEqual(Object.keys(archive.files), [filename]);
  assert.deepEqual(await archive.file(filename)!.async('nodebuffer'), png);
});

test('動画の再生・保存・一括ZIPは公開版に記録したファイルだけを同じページから返す', async t => {
  const { storePickupRoutes } = await import('../routes/store-pickups.js');
  const root = '/gallery/store-pickups/' + editionId + '/';
  const path = '/storage/v1/object/public/haraka-images/stores/manman-akihabara/store-pickups/' + editionId + '/';
  const pages = [
    { file: '01-ピカチュウ.png', videoFile: '01-ピカチュウ #1.mp4' },
    { file: '02-サポート.png' },
  ];
  const summaryPages = [{file:'summary-01-pokemon-20点まとめ-1234567812345678.png'}];
  t.mock.method(globalThis, 'fetch', async (input: Parameters<typeof fetch>[0]) => {
    const url = new URL(new Request(input).url);
    if (url.pathname.endsWith('/tokyo_store_pickup_edition')) {
      assert.equal(url.searchParams.get('id'), 'eq.' + editionId);
      return Response.json([{ ...edition, manifest: { ...edition.manifest, pages, summaryPages } }]);
    }
    assert(url.pathname.startsWith(path));
    return new Response(url.pathname.slice(path.length));
  });
  for (const suffix of ['', '?download=1']) {
    const response = await storePickupRoutes.request(root + encodeURIComponent(pages[0].videoFile!) + suffix);
    assert.equal(response.status, 302);
    const redirect = new URL(response.headers.get('location')!);
    assert.equal(redirect.pathname, path + '0.mp4');
    assert.equal(redirect.searchParams.get('download'), suffix ? pages[0].videoFile : null);
  }
  assert.equal((await storePickupRoutes.request(root + encodeURIComponent('02-サポート.mp4'))).status, 404);
  for (const suffix of ['', '?media=all']) {
    const response = await storePickupRoutes.request(root + 'pickup.zip' + suffix);
    const archive = await JSZip.loadAsync(await response.arrayBuffer(), { checkCRC32: true });
    assert.deepEqual(Object.keys(archive.files), [pages[0].file, pages[0].videoFile, pages[1].file]);
    assert.equal(await archive.file(pages[0].videoFile!)!.async('string'), '0.mp4');
    assert.equal(await archive.file(pages[1].file)!.async('string'), '1.png');
  }
  const summary = await storePickupRoutes.request(root + encodeURIComponent(summaryPages[0].file) + '?download=1');
  assert.equal(new URL(summary.headers.get('location')!).pathname, path + 'summary-0.png');
  const batch = await JSZip.loadAsync(await (await storePickupRoutes.request(root+'summary.zip')).arrayBuffer(),{ checkCRC32:true });
  assert.deepEqual(Object.keys(batch.files),[summaryPages[0].file]);
  assert.equal(await batch.file(summaryPages[0].file)!.async('string'),'summary-0.png');
  assert.equal((await storePickupRoutes.request(root+'summary-99.png')).status,404);
  pages[0].videoFile = '../escaped.mp4';
  assert.equal((await storePickupRoutes.request(root + 'pickup.zip')).status, 404);
});

test('分割保存したMP4は元のバイト列のまま全体・シーク・ダウンロード・ZIPで配信する', async t => {
  const { storePickupRoutes } = await import('../routes/store-pickups.js');
  const root = '/gallery/store-pickups/' + editionId + '/';
  const original = Buffer.from('0123456789abcdef');
  const tiktok = {videoFile:'tiktok-0123456789abcdef.mp4',coverFile:'tiktok-1123456789abcdef.png',videoStorage:{bytes:original.length,partSize:5}};
  const parts: number[] = [];
  t.mock.method(globalThis,'fetch',async (input: Parameters<typeof fetch>[0])=>{
    const u=new URL(new Request(input).url);
    if (u.pathname.endsWith('tokyo_store_pickup_edition')) return Response.json([{...edition,tiktok}]);
    if (!u.pathname.includes('.parts/')) return new Response('image');
    const index=Number(u.pathname.split('/').at(-1));
    parts.push(index);
    return new Response(new Uint8Array(original.subarray(index*5,index*5+5)));
  });
  const direct=await storePickupRoutes.request(root+tiktok.videoFile+'?download=1');
  assert.equal(direct.status,200);
  assert.match(direct.headers.get('content-disposition')!,/attachment/);
  assert.deepEqual(Buffer.from(await direct.arrayBuffer()),original);
  for (const [range,expected,indices] of [
    ['bytes=4-7','4567',[0,1]],['bytes=-3','def',[2,3]],['bytes=15-','f',[3]],['bytes=0-0','0',[0]],
  ] as const) {
    parts.length=0;
    const partial=await storePickupRoutes.request(root+tiktok.videoFile,{headers:{Range:range}});
    assert.equal(partial.status,206);
    assert.equal(await partial.text(),expected);
    assert.deepEqual(parts,indices);
  }
  for (const range of ['bytes=32-','bytes=9-4','bytes=-0']) {
    const invalid=await storePickupRoutes.request(root+tiktok.videoFile,{headers:{Range:range}});
    assert.equal(invalid.status,416);assert.equal(invalid.headers.get('content-range'),'bytes */16');
  }
  const zip=await JSZip.loadAsync(await (await storePickupRoutes.request(root+'pickup.zip?media=all')).arrayBuffer(),{checkCRC32:true});
  assert.deepEqual(await zip.file(tiktok.videoFile)!.async('nodebuffer'),original);
});

test('まとめの動画と表紙は版に登録したファイルだけを単体保存・ZIPに含める', async t => {
  const { storePickupRoutes } = await import('../routes/store-pickups.js');
  const root = '/gallery/store-pickups/' + editionId + '/';
  const tiktok = { videoFile: 'tiktok-1122334455667788.mp4', coverFile: 'tiktok-0123456789abcdef.png' };
  t.mock.method(globalThis,'fetch', async (input: Parameters<typeof fetch>[0])=>{
    const url = new URL(new Request(input).url);
    if (url.pathname.endsWith('tokyo_store_pickup_edition')) return Response.json([{...edition,tiktok}]);
    return new Response(url.pathname.split('/').at(-1));
  });
  for (const name of Object.values(tiktok)) {
    const response = await storePickupRoutes.request(root+name+'?download=1');
    const destination = new URL(response.headers.get('location')!);
    assert(destination.pathname.endsWith('/'+editionId+'/'+name));
    assert.equal(destination.searchParams.get('download'),name);
  }
  const zip = await JSZip.loadAsync(await (await storePickupRoutes.request(root+'pickup.zip')).arrayBuffer(),{checkCRC32:true});
  assert.deepEqual(Object.keys(zip.files),[publicManifest.pages[0].file,tiktok.coverFile,tiktok.videoFile]);
  tiktok.videoFile = '../not-published.mp4';
  assert.equal((await storePickupRoutes.request(root+'pickup.zip')).status,404);
});
