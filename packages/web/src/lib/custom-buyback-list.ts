import type { CustomBuybackItemRow } from '@haraka/shared';
import { formatGalleryCardList } from './gallery-card-list';
import type { CustomGalleryEntry } from '../app/gallery/custom/custom-gallery-state';

type ListItem = Pick<CustomBuybackItemRow, 'card_name' | 'list_no' | 'final_price_high'>;
type PublishedList = {
  sheet_id: string;
  pages: Array<{ id: string; image_url: string }>;
  items: ListItem[];
};

export function formatCustomBuybackList(items: ListItem[]): string {
  return formatGalleryCardList(items.map(({ card_name, list_no, final_price_high }) => ({
    card_name, list_no, price_high: final_price_high,
  })));
}

async function publishedListFor(entry: CustomGalleryEntry): Promise<ListItem[]> {
  const response = await fetch(`/api/custom-buyback/sheets/${encodeURIComponent(entry.sheet.id)}/published-list`, { cache: 'no-store' });
  if (!response.ok) {
    const error = await response.json().catch(() => ({}));
    throw new Error(error.error || '画像の掲載内容を取得できませんでした');
  }
  const list: PublishedList = await response.json();
  if (list.sheet_id !== entry.sheet.id || list.pages.length !== entry.pages.length || !list.items.length
    || entry.pages.some((page, index) => page.id !== list.pages[index].id || page.image_url !== list.pages[index].image_url)) {
    throw new Error('ギャラリーを再読み込みしてから、もう一度お試しください');
  }
  return list.items;
}

export async function copyCustomGalleryList(entry: CustomGalleryEntry): Promise<number> {
  if (!navigator.clipboard) throw new Error('クリップボードにアクセスできません');
  const items = publishedListFor(entry);
  if (typeof ClipboardItem !== 'undefined' && typeof navigator.clipboard.write === 'function') {
    // Start writing during the click, including on browsers that expire the gesture during fetch.
    const blob = items.then(rows => new Blob([formatCustomBuybackList(rows)], { type: 'text/plain' }));
    await Promise.all([blob, navigator.clipboard.write([new ClipboardItem({ 'text/plain': blob })])]);
  } else {
    await navigator.clipboard.writeText(formatCustomBuybackList(await items));
  }
  return (await items).length;
}
