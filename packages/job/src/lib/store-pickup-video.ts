import { execFile } from 'node:child_process';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { promisify } from 'node:util';

const run = promisify(execFile);
const renderer = resolve(__dirname, '../../assets/store-pickup-video/render.py');
export const PICKUP_VIDEO_CREDIT = 'BGM：Energy Drink／Reo';
export const MIN_PICKUP_VIDEO_CARDS = 3;

type VideoInput = {
  sheet: Buffer;
  cardBack?: Buffer;
  cards: { image: Buffer; price: number; reference: number }[];
  checkedAt: string;
};

/** Use the same sheet, card order and frozen amounts as the published pickup image. */
export async function renderStorePickupVideo({ sheet, cardBack, cards, checkedAt }: VideoInput): Promise<Buffer> {
  if (!cards.length || cards.some(card => !card.image.length ||
    ![card.price, card.reference].every(amount => Number.isSafeInteger(amount) && amount > 0))) {
    throw new Error('動画の掲載カード・買取価格・参考価格を確認してください');
  }
  const checkedTime = new Intl.DateTimeFormat('ja-JP', {
    timeZone: 'Asia/Tokyo', hour: '2-digit', minute: '2-digit', hourCycle: 'h23',
  }).format(new Date(checkedAt));
  const dir = await mkdtemp(join(tmpdir(), 'tokyo-pickup-video-'));
  try {
    await writeFile(join(dir, 'sheet.png'), sheet);
    if (cardBack) await writeFile(join(dir, 'back.img'), cardBack);
    for (const [index, card] of cards.entries()) {
      await writeFile(join(dir, index + '.img'), card.image);
    }
    await writeFile(join(dir, 'page.json'), JSON.stringify({
      checkedTime, credit: PICKUP_VIDEO_CREDIT, cards: cards.map(({ price, reference }) => ({ price, reference })),
    }));
    await run(process.platform === 'win32' ? 'python' : 'python3', [renderer, dir], { windowsHide: true });
    return await readFile(join(dir, 'video.mp4'));
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}
