import { execFile } from 'node:child_process';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { promisify } from 'node:util';
import { TOKYO_MIN_PICKUP_VIDEO_CARDS } from '@haraka/shared';
import { jstDay } from './generation-date.js';

const run = promisify(execFile);
export type CompilationCard = { id: string; image: Buffer; cardBack?: Buffer; price: number; reference: number };
const python = process.platform === 'win32' ? 'python' : 'python3';
const renderer = resolve(__dirname, '../../assets/store-pickup-video/render.py');
export const PICKUP_VIDEO_CREDIT = 'BGM：Energy Drink／Reo';
export const MIN_PICKUP_VIDEO_CARDS = TOKYO_MIN_PICKUP_VIDEO_CARDS;

type VideoInput = {
  sheet: Buffer;
  cardBack?: Buffer;
  cards: { image: Buffer; price: number; reference: number; name?: string; details?: string; comparedStores?: number }[];
  checkedAt: string;
};

/** Show only outlets with a matched, usable quote. The configured directory is not a per-card count. */
export function pickupOpening(cards: VideoInput['cards'], checkedAt: string) {
  if (!cards.length || cards.some(c => !c.name?.trim() || c.reference <= 0 || c.price <= c.reference)) return undefined;
  const counts = cards.map(c => c.comparedStores ?? 0);
  if (counts.some(n => !Number.isSafeInteger(n) || n < 1)) return undefined;
  const best = cards.reduce((a, b) => b.price - b.reference > a.price - a.reference ? b : a);
  return {
    date: jstDay(new Date(checkedAt)),
    minStores: Math.min(...counts), maxStores: Math.max(...counts),
    ...(best.price - best.reference >= 10_000 ? { highlight: {
      name: best.name, details: best.details, price: best.price, reference: best.reference, stores: best.comparedStores,
    } } : {}),
  };
}

/** Use the same sheet, card order and frozen amounts as the published pickup image. */
export async function renderStorePickupVideo({ sheet, cardBack, cards, checkedAt }: VideoInput): Promise<Buffer> {
  return (await renderMedia({sheet, cardBack, cards, checkedAt})).video;
}

export async function renderPickupCompilation(cards: CompilationCard[], checkedAt: string, sourceDate: string) {
  const ordered = [...cards].sort((a, b) => a.price - b.price);
  const { video, cover } = await renderMedia({ cards: ordered, sourceDate, checkedAt });
  return { video, cover: cover!, cardIds: ordered.map(card => card.id), highestCardId: ordered.at(-1)!.id,
    highestPrice: ordered.at(-1)!.price };
}

async function renderMedia({ sheet, cardBack, cards, checkedAt, sourceDate }: {
  sheet?: Buffer; cardBack?: Buffer; checkedAt: string; sourceDate?: string;
  cards: (VideoInput['cards'][number] & {cardBack?: Buffer})[];
}) {
  if (!cards.length || cards.some(card => !card.image.length ||
    ![card.price, card.reference].every(amount => Number.isSafeInteger(amount) && amount > 0))) {
    throw new Error('動画の掲載カード・買取価格・参考価格を確認してください');
  }
  const checkedTime = new Intl.DateTimeFormat('ja-JP', {
    timeZone: 'Asia/Tokyo', hour: '2-digit', minute: '2-digit', hourCycle: 'h23',
  }).format(new Date(checkedAt));
  const dir = await mkdtemp(join(tmpdir(), 'tokyo-pickup-video-'));
  try {
    if (sheet) await writeFile(join(dir, 'sheet.png'), sheet);
    if (cardBack) await writeFile(join(dir, 'back.img'), cardBack);
    for (const [index, card] of cards.entries()) {
      await writeFile(join(dir, index + '.img'), card.image);
      if (card.cardBack) await writeFile(join(dir, index + '.back.img'), card.cardBack);
    }
    await writeFile(join(dir, 'page.json'), JSON.stringify({
      ...(sourceDate ? { mode: 'compilation' } : { opening: pickupOpening(cards, checkedAt) }),
      checkedTime, credit: PICKUP_VIDEO_CREDIT, cards: cards.map(({ price, reference }) => ({ price, reference })),
    }));
    if (sourceDate) {
      await run(python, [resolve(renderer, '../cover.py'), join(dir, (cards.length - 1) + '.img'),
        sourceDate, join(dir, 'cover.png')], { windowsHide: true });
    }
    await run(python, [renderer, dir], { windowsHide: true });
    return { video: await readFile(join(dir, 'video.mp4')), cover: sourceDate ? await readFile(join(dir, 'cover.png')) : undefined };
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}
