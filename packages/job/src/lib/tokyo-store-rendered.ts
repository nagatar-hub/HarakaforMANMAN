import type { GeneratedPageRow, PreparedCardRow } from '@haraka/shared';
import { parseBusinessDate, type GenerationDateParts } from './generation-date.js';

type StorePrices = NonNullable<GeneratedPageRow['tokyo_store_rendered']>;
type StorePage = Pick<GeneratedPageRow, 'id' | 'status' | 'image_key' | 'page_label' | 'tokyo_store_rendered'>;

export function recordTokyoStorePrices(cards: readonly PreparedCardRow[], date: GenerationDateParts,
  isBoxPage: boolean, boxPriceLowEnabled: boolean, visibleSlots: number): StorePrices {
  const prices: StorePrices['cards'] = {};
  for (const card of cards.slice(0, visibleSlots)) {
    // composePage prints only positive amounts. A zero upper has no published quote.
    if (card.price_high == null || card.price_high <= 0) continue;
    prices[card.id] = { high: card.price_high,
      low: isBoxPage && boxPriceLowEnabled && card.price_low != null && card.price_low > 0 ? card.price_low : null };
  }
  return { displayDate: [date.year, date.month, date.day].join('-'), boxPriceLowEnabled, cards: prices };
}

export function readPublishedTokyoStorePrices(pages: StorePage[]) {
  const prices = new Map<string, {high: number; low: number | null; boxPriceLowEnabled: boolean; category: string}>();
  const dates = new Set<string>();
  const storePageVersions: Record<string, string> = {};
  for (const page of pages) {
    const snapshot = page.tokyo_store_rendered;
    if (page.status !== 'generated' || !page.image_key || !snapshot || typeof snapshot.boxPriceLowEnabled !== 'boolean'
      || !snapshot.cards || typeof snapshot.cards !== 'object' || Array.isArray(snapshot.cards)) {
      throw new Error('店頭の描画済み価格が確認できません。店頭表を再生成してください: ' + page.id);
    }
    parseBusinessDate(snapshot.displayDate);
    dates.add(snapshot.displayDate);
    storePageVersions[page.id] = page.image_key;
    for (const [id, value] of Object.entries(snapshot.cards)) {
      if (!value || !Number.isSafeInteger(value.high) || value.high <= 0 ||
        (value.low !== null && (!Number.isSafeInteger(value.low) || value.low <= 0 || value.low > value.high))) {
        throw new Error('店頭描画価格が不正です: ' + id);
      }
      if (prices.has(id)) throw new Error('店頭ページの商品が重複しています: ' + id);
      prices.set(id, { ...value, boxPriceLowEnabled: snapshot.boxPriceLowEnabled, category: page.page_label?.replace(/-\d+$/u, '') ?? '' });
    }
  }
  if (dates.size !== 1) throw new Error('店頭表の表示日が一致しません');
  return { prices, sourceDate: [...dates][0], storePageVersions };
}
