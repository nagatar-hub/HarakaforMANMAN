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
  let query = db.from('tokyo_store_pickup_edition').select('run_id,manifest').eq('business_date', date);
  if (runId) query = query.eq('run_id', runId);
  const { data: edition, error } = await query.order('checked_at', { ascending: false })
    .order('published_at', { ascending: false }).order('id', { ascending: false }).limit(1).maybeSingle();
  if (error) return c.json({ error: '店頭ピックアップを取得できませんでした' }, 503);
  if (!edition) return c.json(null);
  const { storePageVersions, ...manifest } = edition.manifest;
  if (!isRecord(storePageVersions)) return c.json(null);
  // A single-page edit or a new render can change prices while its pickup is still being generated.
  const { data: pages, error: pageError } = await db.from('generated_page').select('id,status,image_key')
    .eq('run_id', edition.run_id).eq('kind', 'store');
  if (pageError) return c.json({ error: '元の店頭表を確認できませんでした' }, 503);
  if (!pages?.length || pages.length !== Object.keys(storePageVersions).length ||
      pages.some(page => page.status !== 'generated' || !page.image_key || storePageVersions[page.id] !== page.image_key)) return c.json(null);
  return c.json(manifest);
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
    .select('business_date,manifest').eq('id', id).maybeSingle();
  if (error) return c.json({ error: '店頭ピックアップを取得できませんでした' }, 503);
  if (!edition) return c.notFound();
  const pages = edition.manifest.pages;
  if (!Array.isArray(pages) || !pages.every((page): page is { file: string; videoFile?: string } =>
    typeof page?.file === 'string' && /^[^/\\]+\.png$/u.test(page.file) &&
    (page.videoFile === undefined || (typeof page.videoFile === 'string' && /^[^/\\]+\.mp4$/u.test(page.videoFile)))
  )) return c.notFound();
  const bucket = db.storage.from('haraka-images');
  const assets = pages.flatMap((page, index) => {
    const prefix = `stores/${tokyo}/store-pickups/${id}/${index}`;
    const image = { filename: page.file, path: prefix + '.png' };
    return page.videoFile ? [image, { filename: page.videoFile, path: prefix + '.mp4' }] : [image];
  });
  if (file !== 'pickup.zip') {
    const asset = assets.find(asset => asset.filename === file);
    if (!asset) return c.notFound();
    const options = c.req.query('download') === '1' ? { download: file } : undefined;
    return c.redirect(bucket.getPublicUrl(asset.path, options).data.publicUrl);
  }
  const zip = new JSZip();
  for (const asset of assets) {
    // Open each asset only when the ZIP stream reaches its entry.
    const bytes = async function* () {
      const response = await fetch(bucket.getPublicUrl(asset.path).data.publicUrl, { signal: c.req.raw.signal });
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
    'Content-Disposition': `attachment; filename="tokyo-store-pickup-${edition.business_date}.zip"`,
    'Cache-Control': 'public, max-age=86400, immutable',
  } });
});
