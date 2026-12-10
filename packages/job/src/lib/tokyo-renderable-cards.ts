import sharp from 'sharp';
import type { PreparedCardRow } from '@haraka/shared';
import { downloadImagesWithConcurrency } from './google-drive.js';

/** Plan Tokyo pages only after the actual images can be decoded; reuse those bytes when rendering. */
export async function prepareTokyoRenderableCards(cards: PreparedCardRow[]) {
  const downloaded = await downloadImagesWithConcurrency('', cards.map(card => card.image_url || card.alt_image_url || null), 8);
  const buffers = new Map<string, Buffer>();
  for (let i = 0; i < cards.length; i++) {
    const card = cards[i];
    let bytes = downloaded[i];
    const usable = async (value: Buffer | null) => {
      if (!value) return false;
      try { await sharp(value, { limitInputPixels: 25_000_000 }).stats(); return true; } catch { return false; }
    };
    if (!await usable(bytes)) {
      bytes = card.image_url && card.alt_image_url
        ? (await downloadImagesWithConcurrency('', [card.alt_image_url], 1))[0] : null;
      if (!await usable(bytes)) continue;
    }
    buffers.set(card.id, bytes!);
  }
  return { cards: cards.filter(card => buffers.has(card.id)), buffers };
}
