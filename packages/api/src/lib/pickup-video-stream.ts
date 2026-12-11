import { Readable } from 'node:stream';
import { compilationPartPath, type PickupCompilation } from '@haraka/shared';

export type VideoStorage = NonNullable<PickupCompilation['videoStorage']>;

export function validVideoStorage(storage: VideoStorage) {
  return !!storage && Number.isSafeInteger(storage.bytes) && storage.bytes > 0 &&
    Number.isSafeInteger(storage.partSize) && storage.partSize > 0 && storage.partSize <= 8 * 1024 * 1024;
}

function byteRange(header: string | undefined, size: number) {
  if (!header) return { start: 0, end: size - 1 };
  const match = /^bytes=(\d*)-(\d*)$/.exec(header);
  if (!match || (!match[1] && !match[2])) return null;
  if (!match[1]) {
    const suffix = Number(match[2]);
    return Number.isSafeInteger(suffix) && suffix > 0 ? { start: Math.max(size - suffix, 0), end: size - 1 } : null;
  }
  const start = Number(match[1]);
  const end = match[2] ? Number(match[2]) : size - 1;
  if (!Number.isSafeInteger(start) || !Number.isSafeInteger(end) || start >= size || end < start) return null;
  return { start, end: Math.min(end, size - 1) };
}

export async function* pickupVideoBytes(path: string, storage: VideoStorage, urlFor: (path: string) => string,
  signal: AbortSignal, start = 0, end = storage.bytes - 1) {
  for (let i = Math.floor(start / storage.partSize); i <= Math.floor(end / storage.partSize); i++) {
    const offset = i * storage.partSize;
    const response = await fetch(urlFor(compilationPartPath(path, i)), { signal });
    if (!response.ok) throw Error('まとめ動画の保存ファイルを読み込めませんでした');
    const part = Buffer.from(await response.arrayBuffer());
    if (part.length !== Math.min(storage.partSize, storage.bytes - offset)) throw Error('まとめ動画の保存サイズが一致しません');
    yield part.subarray(Math.max(0, start - offset), Math.min(part.length, end + 1 - offset));
  }
}

export function servePickupVideo(request: Request, file: string, path: string, storage: VideoStorage,
  urlFor: (path: string) => string, download: boolean) {
  const requested = request.headers.get('Range') || undefined;
  const range = byteRange(requested, storage.bytes);
  if (!range) return new Response(null, { status: 416, headers: { 'Content-Range': 'bytes */' + storage.bytes } });
  const {start,end} = range;
  const headers = new Headers({ 'Content-Type': 'video/mp4', 'Accept-Ranges': 'bytes',
    'Cache-Control':'public, max-age=86400, immutable' });
  if (download) headers.set('Content-Disposition', 'attachment; filename="' + file + '"');
  if (requested) headers.set('Content-Range', 'bytes ' + start + '-' + end + '/' + storage.bytes);
  // Large bodies must remain streamed on HTTP/1 Cloud Run. Small seeks and HEAD can advertise their length.
  if (request.method === 'HEAD' || end - start < 16 * 1024 * 1024) headers.set('Content-Length', String(end - start + 1));
  const stream = request.method === 'HEAD' ? null : Readable.toWeb(Readable.from(
    pickupVideoBytes(path, storage, urlFor, request.signal, start, end))) as ReadableStream;
  return new Response(stream, { status: requested ? 206 : 200, headers });
}
