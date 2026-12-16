import { randomUUID } from 'node:crypto';
import { COMPILATION_LEASE_MS, compilationInProgress } from '@haraka/shared';
import { pickupVideoBytes, servePickupVideo, validVideoStorage, type VideoStorage } from '../lib/pickup-video-stream.js';
import { executeCloudRunJob } from '../lib/cloud-run-jobs.js';
import { isDefinitiveCloudRunJobRejection } from '../lib/cloud-run-errors.js';
import { Hono } from 'hono';
import { PassThrough, Readable } from 'node:stream';
import JSZip from 'jszip';
import { STORE_NAME } from '../lib/store-scope.js';
import { createSupabaseClient } from '../lib/supabase.js';

const tokyo = 'manman-akihabara';
const uuid = /^[\da-f]{8}(?:-[\da-f]{4}){3}-[\da-f]{12}$/i;
export const storePickupRoutes = new Hono();

storePickupRoutes.use('/gallery/store-pickups/*', async (c, next) => STORE_NAME === tokyo ? next() : c.notFound());

storePickupRoutes.get('/gallery/store-pickups', async c => {
  const date = c.req.query('date') ?? '';
  const runId = c.req.query('runId');
  if (STORE_NAME !== tokyo || !/^\d{4}-\d{2}-\d{2}$/.test(date) || (runId !== undefined && !uuid.test(runId))) return c.notFound();
  c.header('Cache-Control', 'no-store');
  const db = createSupabaseClient();
  let query = db.from('tokyo_store_pickup_edition').select('run_id,manifest,tiktok,compilation_status,compilation_started_at').eq('business_date', date);
  if (runId) query = query.eq('run_id', runId);
  const { data: edition, error } = await query.order('checked_at', { ascending: false })
    .order('published_at', { ascending: false }).order('id', { ascending: false }).limit(1).maybeSingle();
  if (error) return c.json({ error: '店頭ピックアップを取得できませんでした' }, 503);
  if (!edition) return c.json(null);
  const { storePageVersions, compilationInputs, delivery, ...manifest } = edition.manifest;
  if (!isRecord(storePageVersions)) return c.json(null);
  // A single-page edit or a new render can change prices while its pickup is still being generated.
  const { data: pages, error: pageError } = await db.from('generated_page').select('id,status,image_key')
    .eq('run_id', edition.run_id).eq('kind', 'store');
  if (pageError) return c.json({ error: '元の店頭表を確認できませんでした' }, 503);
  if (!pages?.length || pages.length !== Object.keys(storePageVersions).length ||
      pages.some(page => page.status !== 'generated' || !page.image_key || storePageVersions[page.id] !== page.image_key)) return c.json(null);
  return c.json({ ...manifest, ...(edition.tiktok ? { tiktok:edition.tiktok } : {}),
    ...(edition.compilation_status ? { compilationStatus: displayStatus(edition) } : {}) });
});

function displayStatus(edition: {compilation_status: string | null; compilation_started_at: string | null}) {
  if (['queued','running'].includes(edition.compilation_status ?? '') &&
      !compilationInProgress(edition.compilation_status,edition.compilation_started_at)) return 'failed';
  return edition.compilation_status;
}

storePickupRoutes.post('/gallery/store-pickups/:id/compilation', async c => {
  const {id} = c.req.param();
  if (!uuid.test(id)) return c.notFound();
  const db = createSupabaseClient();
  const table = 'tokyo_store_pickup_edition';
  const {data: edition} = await db.from(table).select('run_id,business_date,manifest').eq('store',tokyo).eq('id',id).maybeSingle().throwOnError();
  if (!edition || !Array.isArray(edition.manifest.pages) || !edition.manifest.pages.length) return c.notFound();
  const {data:latest} = await db.from(table).select('id').eq('run_id',edition.run_id)
    .order('checked_at',{ascending:false}).order('published_at',{ascending:false}).order('id',{ascending:false}).limit(1).maybeSingle().throwOnError();
  const {data:pages} = await db.from('generated_page').select('id,status,image_key').eq('run_id',edition.run_id).eq('kind','store').throwOnError();
  const versions = edition.manifest.storePageVersions;
  if (latest?.id !== id || !isRecord(versions) || !pages.length || pages.length !== Object.keys(versions).length ||
      pages.some(p=>p.status !== 'generated' || !p.image_key || versions[p.id] !== p.image_key))
    return c.json({error:'店頭表が更新されました。最新のピックアップ表を読み込み直してください。'},409);
  const requestId = randomUUID();
  const cutoff = new Date(Date.now()-COMPILATION_LEASE_MS).toISOString();
  const {data:claimed} = await db.from(table).update({compilation_id:requestId,compilation_started_at:new Date().toISOString(),compilation_status:'queued'})
    .eq('id',id).or('compilation_status.is.null,compilation_status.in.(ready,failed),compilation_started_at.lt.'+cutoff).select('id').maybeSingle().throwOnError();
  if (claimed) {
    try {
      await executeCloudRunJob(process.env.GENERATE_JOB_NAME?.trim() || 'haraka-manman-akihabara-generate',
        {taskCount:1,env:{ JOB_NAME:'render-pickup-compilation', PICKUP_EDITION_ID:id, COMPILATION_REQUEST_ID:requestId }});
    } catch (e) {
      if (isDefinitiveCloudRunJobRejection(e)) {
        await db.from(table).update({compilation_status:'failed'}).eq('id',id).eq('compilation_id',requestId).eq('compilation_status','queued').throwOnError();
        return c.json({error:'まとめ動画の生成を開始できませんでした。'},503);
      }
      console.warn('[pickup-compilation] 起動結果の確認待ち',requestId);
    }
  }
  return c.json({editionId:id},202);
});

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function cardImageUrl(value: string | null | undefined) {
  if (!value) return null;
  if (/^https?:\/\//i.test(value)) return value;
  return /^[a-zA-Z0-9_-]{10,}$/.test(value) ? `https://drive.google.com/thumbnail?id=${value}&sz=w400` : null;
}

storePickupRoutes.get('/gallery/store-pickups/:id/pages/:index/cards', async c => {
  const { id, index } = c.req.param();
  if (!uuid.test(id) || !/^(0|[1-9]\d*)$/.test(index) || !Number.isSafeInteger(Number(index))) return c.notFound();
  const db = createSupabaseClient();
  const { data: edition, error } = await db.from('tokyo_store_pickup_edition')
    .select('run_id,manifest,reference_prices').eq('id', id).maybeSingle();
  if (error) return c.json({ error: '店頭ピックアップを取得できませんでした' }, 503);
  const page = Array.isArray(edition?.manifest.pages) ? edition.manifest.pages[Number(index)] : undefined;
  const ids: unknown = page?.ids;
  if (!edition || !Array.isArray(ids) || !ids.every((cardId): cardId is string => typeof cardId === 'string' && uuid.test(cardId))) return c.notFound();
  if (!ids.length) return c.json({ cards: [] });
  const { data: images, error: imageError } = await db.from('prepared_card')
    .select('id,image_url,alt_image_url,image_status,tag').eq('run_id', edition.run_id).in('id', ids);
  if (imageError) return c.json({ error: '商品画像を取得できませんでした' }, 503);
  const imagesById = new Map(images.map(card => [card.id, card]));
  const cards = [];
  for (const cardId of ids) {
    const entry = edition.reference_prices[cardId];
    if (!isRecord(entry) || typeof entry.name !== 'string' || typeof entry.grade !== 'string' ||
        (entry.number != null && typeof entry.number !== 'string') || !Number.isSafeInteger(entry.price) ||
        !Number.isSafeInteger(entry.reference)) return c.notFound();
    const image = imagesById.get(cardId);
    const primary = cardImageUrl(image?.image_url);
    const alternate = cardImageUrl(image?.alt_image_url);
    cards.push({ cardId, name: entry.name, number: entry.number ?? '', grade: entry.grade, price: entry.price, reference: entry.reference,
      imageUrl: image?.image_status === 'fallback' ? alternate ?? primary : primary ?? alternate, tag: image?.tag ?? null });
  }
  return c.json({ cards });
});

storePickupRoutes.get('/gallery/store-pickups/:id/:file', async c => {
  const { id, file } = c.req.param();
  if (!uuid.test(id)) return c.notFound();
  const db = createSupabaseClient();
  const { data: edition, error } = await db.from('tokyo_store_pickup_edition')
    .select('business_date,manifest,tiktok').eq('id', id).maybeSingle();
  if (error) return c.json({ error: '店頭ピックアップを取得できませんでした' }, 503);
  if (!edition) return c.notFound();
  const pages = edition.manifest.pages;
  if (!Array.isArray(pages) || !pages.every((page): page is { file: string; videoFile?: string } =>
    typeof page?.file === 'string' && /^[^/\\]+\.png$/u.test(page.file) &&
    (page.videoFile === undefined || (typeof page.videoFile === 'string' && /^[^/\\]+\.mp4$/u.test(page.videoFile)))
  )) return c.notFound();
  const bucket = db.storage.from('haraka-images');
  const urlFor = (path: string) => bucket.getPublicUrl(path).data.publicUrl;
  const assets: { filename: string; path: string; storage?: VideoStorage }[] = pages.flatMap((page, index) => {
    const prefix = `stores/${tokyo}/store-pickups/${id}/${index}`;
    const image = { filename: page.file, path: prefix + '.png' };
    return page.videoFile ? [image, { filename: page.videoFile, path: prefix + '.mp4' }] : [image];
  });
  if (edition.tiktok) {
    for (const [name, pattern] of [[edition.tiktok.coverFile,/^tiktok-[a-f0-9]{16}\.png$/],[edition.tiktok.videoFile,/^tiktok-[a-f0-9]{16}\.mp4$/]] as const) {
      if (!pattern.test(name)) return c.notFound();
      const storage = name === edition.tiktok.videoFile ? edition.tiktok.videoStorage : undefined;
      if (storage !== undefined && !validVideoStorage(storage)) return c.notFound();
      assets.push({filename:name,path:'stores/'+tokyo+'/store-pickups/'+id+'/'+name,storage});
    }
  }
  // Separate archive so existing bulk downloads and video counts stay unchanged.
  if (file.startsWith('summary-') || file === 'summary.zip') {
    const summaries = edition.manifest.summaryPages;
    if (!Array.isArray(summaries) || !summaries.length || !summaries.every(page =>
      typeof page?.file === 'string' && /^summary-[\p{L}\p{N}ー・_-]+\.png$/u.test(page.file))) return c.notFound();
    assets.length = 0;
    summaries.forEach((page, index) => assets.push({
      filename:page.file, path:`stores/${tokyo}/store-pickups/${id}/summary-${index}.png`,
    }));
  }
  if (file !== 'pickup.zip' && file !== 'summary.zip') {
    const asset = assets.find(asset => asset.filename === file);
    if (!asset) return c.notFound();
    if (asset.storage) return servePickupVideo(c.req.raw, file, asset.path, asset.storage, urlFor, c.req.query('download') === '1');
    const options = c.req.query('download') === '1' ? { download: file } : undefined;
    return c.redirect(bucket.getPublicUrl(asset.path, options).data.publicUrl);
  }
  const zip = new JSZip();
  for (const asset of assets) {
    // Open each asset only when the ZIP stream reaches its entry.
    const bytes = async function* () {
      if (asset.storage) {
        yield* pickupVideoBytes(asset.path, asset.storage, urlFor, c.req.raw.signal);
        return;
      }
      const response = await fetch(urlFor(asset.path), { signal: c.req.raw.signal });
      if (!response.ok || !response.body) throw Error(`買取表ファイルを取得できませんでした: ${asset.filename}`);
      yield* Readable.fromWeb(response.body as Parameters<typeof Readable.fromWeb>[0]);
    };
    zip.file(asset.filename, Readable.from(bytes()));
  }
  const stream = zip.generateNodeStream({ streamFiles: true, compression: 'STORE' });
  const output = new PassThrough();
  stream.on('error', error => output.destroy(error as Error));
  stream.pipe(output);
  return new Response(Readable.toWeb(output) as ReadableStream, { headers: {
    'Content-Type': 'application/zip',
    'Content-Disposition': `attachment; filename="tokyo-store-pickup-${file === 'summary.zip' ? '20-' : ''}${edition.business_date}.zip"`,
    'Cache-Control': 'no-store',
  } });
});
