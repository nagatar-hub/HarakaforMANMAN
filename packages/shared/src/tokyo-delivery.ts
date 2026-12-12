import { COMPILATION_LEASE_MS, compilationPartPath, type PickupCompilation } from './lib/pickup-compilation.js';

export const TOKYO_PICKUP_FAILED_MESSAGE = '店頭ピックアップの生成失敗';
export const TOKYO_MIN_PICKUP_VIDEO_CARDS = 3;

/** Saved only by the automatic generation. A confirmed empty postal catalogue is distinct from a failed one. */
export type TokyoDeliveryReceipt = {
  storePages: number;
  postalPages: number | null;
  postalPartial?: boolean;
  sheetsFailed: boolean;
};

export type TokyoDeliveryInput = {
  run: { id: string; status: string; order_list_import_id: string | null; generate_done_at: string | null; progress_message?: string | null };
  pages: readonly { id: string; run_id: string; kind: string; status: string; image_key: string | null }[];
  edition: {
    id: string; run_id: string; manifest: Record<string, unknown>; reference_prices: Record<string, unknown>;
    compilation_status: string | null; compilation_started_at: string | null; tiktok: PickupCompilation | null;
  } | null;
  postalRefresh?: { status: string; page_count: number | null } | null;
  now?: number;
};

export type TokyoDeliveryResult = { status: 'pending' | 'failed' | 'ready'; reason: string };
const failed = (reason: string): TokyoDeliveryResult => ({ status: 'failed', reason });
const pending = (reason: string): TokyoDeliveryResult => ({ status: 'pending', reason });
const ready: TokyoDeliveryResult = { status: 'ready', reason: 'complete' };
const record = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);
const file = (v: unknown, suffix: string) => typeof v === 'string' && v.endsWith(suffix) && v.length > suffix.length;

/** The ordinary run completes before pickup publication. Callers select the current run and edition. */
export function evaluateTokyoDelivery({run, pages, edition, postalRefresh, now = Date.now()}: TokyoDeliveryInput): TokyoDeliveryResult {
  if (run.status === 'failed') return failed('generation');
  if (run.status !== 'completed' || !run.generate_done_at) return pending('generation');
  const store = pages.filter(page => page.kind === 'store');
  const postal = pages.filter(page => page.kind === 'postal');
  if (pages.some(page => page.run_id !== run.id)) return failed('page_run');
  const missing = (page: typeof store[number]) => page.status !== 'generated' || !page.image_key;
  if (!store.length || store.some(missing)) return failed('store');
  if (!edition) {
    if (run.progress_message === TOKYO_PICKUP_FAILED_MESSAGE) return failed('pickup');
    return now - Date.parse(run.generate_done_at) < 60 * 60_000 ? pending('pickup') : failed('pickup');
  }
  const m = edition.manifest;
  if (!run.order_list_import_id || edition.run_id !== run.id || m.runId !== run.id ||
      m.editionId !== edition.id || m.orderListImportId !== run.order_list_import_id) return failed('edition');
  const versions = m.storePageVersions;
  if (!record(versions) || Object.keys(versions).length !== store.length ||
      store.some(p => versions[p.id] !== p.image_key)) return failed('store_version');
  const receipt = m.delivery;
  if (receipt !== undefined && (!record(receipt) || receipt.storePages !== store.length)) return failed('store_count');
  if (postalRefresh?.status === 'running') return pending('postal');
  const refreshed = postalRefresh?.status === 'succeeded';
  const expected = refreshed ? postalRefresh.page_count : receipt?.postalPages;
  // Historical or manually prepared editions have no receipt. Do not infer an empty catalogue from missing rows.
  // The standalone postal repair can atomically insert a complete set only when no postal rows existed.
  if ((!refreshed && receipt?.postalPartial) || postal.some(missing) ||
      (expected == null ? !postal.length : expected !== postal.length)) return failed('postal');
  if (!Array.isArray(m.pages)) return failed('pickup');
  if (!m.pages.length) return ready;
  const prices = new Map<string, number>();
  for (const p of m.pages) {
    if (!record(p) || !file(p.file, '.png') || !Array.isArray(p.ids) || !p.ids.length) return failed('pickup_image');
    if (p.ids.length >= TOKYO_MIN_PICKUP_VIDEO_CARDS && !file(p.videoFile, '.mp4')) return failed('pickup_video');
    for (const id of p.ids) {
      if (typeof id !== 'string' || !id || prices.has(id)) return failed('pickup_items');
      const quote = edition.reference_prices?.[id];
      if (!record(quote) || typeof quote.price !== 'number' || !Number.isSafeInteger(quote.price) || quote.price <= 0) {
        return failed('pickup_price');
      }
      prices.set(id, quote.price);
    }
  }
  if (edition.compilation_status === 'queued' || edition.compilation_status === 'running') {
    return edition.compilation_started_at && now - Date.parse(edition.compilation_started_at) < COMPILATION_LEASE_MS
      ? pending('compilation') : failed('compilation_timeout');
  }
  const video = edition.tiktok;
  if (edition.compilation_status !== 'ready' || !video || !file(video.videoFile, '.mp4') ||
      !file(video.coverFile, '.png') || !Array.isArray(video.cardIds)) return failed('compilation');
  const ids = video.cardIds;
  if (ids.length !== prices.size || new Set(ids).size !== prices.size ||
      ids.some((id,i) => !prices.has(id) || (i > 0 && prices.get(ids[i-1])! > prices.get(id)!)) ||
      video.highestCardId !== ids.at(-1) || video.highestPrice !== prices.get(video.highestCardId)) {
    return failed('compilation_items');
  }
  return ready;
}

type DeliveryBucket = {
  list(prefix: string, options: { limit:number; offset:number; sortBy:{column:string;order:'asc'} }): Promise<{
    data: {name:string; metadata?: {size?:unknown}|null}[] | null;
    error: unknown;
  }>;
};

/** Read back the actual objects without downloading a full day's media into memory again. */
export async function verifyTokyoDeliveryFiles(bucket: DeliveryBucket, pages: TokyoDeliveryInput['pages'], edition: NonNullable<TokyoDeliveryInput['edition']>) {
  const groups = new Map<string, Map<string, number | undefined>>();
  const add = (key: string, size?: number) => {
    const index = key.lastIndexOf('/');
    const prefix = key.slice(0, index);
    if (!groups.has(prefix)) groups.set(prefix, new Map());
    groups.get(prefix)!.set(key.slice(index + 1), size);
  };
  for (const page of pages) add(page.image_key!);
  const folder = `stores/manman-akihabara/store-pickups/${edition.id}/`;
  const pickups = edition.manifest.pages as {videoFile?: string}[];
  for (const [i, page] of pickups.entries()) {
    add(folder + i + '.png');
    if (page.videoFile) add(folder + i + '.mp4');
  }
  const video = edition.tiktok;
  if (video && pickups.length) {
    add(folder + video.coverFile);
    const split = video.videoStorage;
    if (!split) add(folder + video.videoFile);
    else {
      if (!Number.isSafeInteger(split.bytes) || !Number.isSafeInteger(split.partSize) ||
          split.bytes <= 0 || split.partSize <= 0 || split.bytes / split.partSize > 1000) return false;
      for (let i = 0; i * split.partSize < split.bytes; i++) {
        add(compilationPartPath(folder + video.videoFile, i), Math.min(split.partSize, split.bytes - i * split.partSize));
      }
    }
  }
  for (const [prefix, remaining] of groups) {
    for (let offset = 0; remaining.size; offset += 500) {
      const {data, error} = await bucket.list(prefix, {limit:500, offset, sortBy:{column:'name',order:'asc'}});
      if (error || !data) throw error ?? new Error('Storageの応答がありません');
      for (const item of data) {
        const size = Number(item.metadata?.size);
        if (size > 0 && (remaining.get(item.name) ?? size) === size) remaining.delete(item.name);
      }
      if (data.length < 500 && remaining.size) return false;
    }
  }
  return true;
}
