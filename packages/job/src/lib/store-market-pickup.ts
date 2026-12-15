import { FRANCHISES, planTokyoBoxPages, tokyoLayoutType, type Franchise, type LayoutTemplateRow, type PreparedCardRow } from '@haraka/shared';
import type { StoreQuote } from './store-pickup-quotes.js';

export type PickupOffer = {
  comparedStores?: number;
  card: PreparedCardRow; franchise: Franchise; category: string; price: number; reference: number; boxPriceLowEnabled: boolean;
};
export type PickupPlan = { franchise: Franchise; category: string; grade: string; pageTitle: string;
  layout: LayoutTemplateRow; items: PickupOffer[]; boxPriceLowEnabled: boolean };

const pokemonFamilies = [
  { category: 'ピカチュウ', names: /ピカチュウ/ },
  { category: 'リザードン', names: /リザードン/ },
  { category: 'イーブイ', names: /イーブイ|シャワーズ|サンダース|ブースター|エーフィ|ブラッキー|リーフィア|グレイシア|ニンフィア/ },
];
const supporters = new Set(['アイリス','アセロラ','アローラの仲間たち','オカルトマニア','こわいおねえさん','サナ','リーリエ','がんばリーリエ','エクバリーリエ','ルザミーネ']);

function isBox(card: PreparedCardRow) {
  return card.grade === 'BOX' || card.grade === '未開封BOX';
}

export function pickupCategory(card: PreparedCardRow, published: string, expansion: string | null) {
  if (isBox(card)) return 'BOX';
  const tag = card.tag?.split('/')[0]?.trim();
  if (card.franchise === 'Pokemon') {
    const name = card.card_name.normalize('NFKC').replace(/\([^)]*\)/gu, '').trim();
    if (tag === 'サポート' || published === 'サポート' || supporters.has(name)) return 'サポート';
    const family = pokemonFamilies.find(f => f.category === tag || f.category === published) ?? pokemonFamilies.find(f => f.names.test(name));
    if (family) return family.category;
  }
  if (published === 'TOP' && card.franchise !== 'Pokemon' && expansion?.trim()) return expansion.trim();
  return (published || tag || 'その他').replaceAll('_', '・');
}

function compareOffers(a: PickupOffer, b: PickupOffer) {
  return b.price - a.price || a.card.card_name.localeCompare(b.card.card_name, 'ja') || a.card.id.localeCompare(b.card.id);
}

function groupBy<T>(items: T[], keyOf: (item: T) => string): T[][] {
  const groups = new Map<string, T[]>();
  for (const item of items) {
    const key = keyOf(item);
    const group = groups.get(key);
    if (group) group.push(item);
    else groups.set(key, [item]);
  }
  return [...groups.values()];
}

/** Normally use four items, allowing the last page to take five or six. */
function splitPickupItems(items: PickupOffer[], target: number, capacity: number) {
  const pages: PickupOffer[][] = [];
  for (let from = 0; from < items.length;) {
    const remaining = items.length - from;
    let count = remaining;
    if (remaining > capacity) {
      // With only four slots available, nine items need 3+3+3 to avoid a singleton.
      const minFill = Math.min(3, Math.floor(remaining / Math.ceil(remaining / capacity)));
      const followingPages = Math.ceil((remaining - target) / capacity);
      count = Math.min(target, remaining - followingPages * minFill);
    }
    pages.push(items.slice(from, from + count));
    from += count;
  }
  return pages;
}

function packPickupCategories(offers: PickupOffer[], target: number, capacity: number) {
  const pages: PickupOffer[][] = [];
  let loose: PickupOffer[] = [];
  for (const group of groupBy(offers, offer => offer.category)) {
    for (const chunk of splitPickupItems(group, target, capacity)) {
      if (chunk.length <= 2) loose.push(...chunk);
      else pages.push(chunk);
    }
  }
  if (loose.length > 0 && loose.length <= 2) {
    // Fill a short page first. For equal sizes keep the earlier category pages intact.
    const receiver = pages.slice().reverse().filter(p => p.length + loose.length <= capacity)
      .sort((a, b) => a.length - b.length)[0];
    if (receiver) {
      receiver.push(...loose);
      loose = [];
    }
  }
  // If a small pool cannot fill its own pages, redistribute the last compatible page with it.
  while (pages.length && loose.length < Math.min(3, capacity) * Math.ceil(loose.length / capacity)) {
    loose.push(...pages.pop()!);
  }
  pages.push(...splitPickupItems(loose.sort(compareOffers), target, capacity));
  return pages.map(items => items.sort(compareOffers));
}

export function planStorePickup(offers: PickupOffer[], layouts: LayoutTemplateRow[]): PickupPlan[] {
  const plans: PickupPlan[] = [];
  for (const franchise of FRANCHISES) {
    const sorted = offers.filter(o => o.franchise === franchise).sort(compareOffers);
    // Different BOX low-price settings require separate printed sheets.
    const groups = groupBy(sorted, offer => isBox(offer.card) ? 'BOX-' + offer.boxPriceLowEnabled : 'PSA10');
    const sheets: PickupPlan[] = [];
    for (const group of groups) {
      const box = isBox(group[0].card);
      const candidates = layouts.filter(l => l.store === 'manman-akihabara' && l.kind === 'store' && l.franchise === franchise
        && l.is_active && l.total_slots > 0 && tokyoLayoutType(l.slug) === (box ? 'BOX' : 'PSA10'))
        .sort((a, b) => a.total_slots - b.total_slots || (b.priority ?? 0) - (a.priority ?? 0));
      if (!candidates.length) throw new Error('店頭テンプレート不足: ' + franchise + ' ' + group[0].category);
      if (box) {
        for (const {layout, items} of planTokyoBoxPages(group, candidates)) {
          sheets.push({franchise, category: 'BOX', grade: 'BOX', pageTitle: 'BOX', layout, items,
            boxPriceLowEnabled: items[0].boxPriceLowEnabled});
        }
        continue;
      }
      const largest = candidates[candidates.length - 1].total_slots;
      const smallestUsable = candidates.find(l => l.total_slots >= 4)?.total_slots ?? largest;
      const target = smallestUsable > 6 ? smallestUsable : Math.min(4, largest);
      const capacity = Math.min(largest, target + 2);
      for (const items of packPickupCategories(group, target, capacity)) {
        const category = items.every(item => item.category === items[0].category) ? items[0].category : 'カテゴリ混合';
        const layout = candidates.find(l => l.total_slots >= items.length)!;
        sheets.push({ franchise, category, grade: box ? 'BOX' : 'PSA10', pageTitle: category, layout, items,
          boxPriceLowEnabled: items[0].boxPriceLowEnabled });
      }
    }
    sheets.sort((a, b) => compareOffers(a.items[0], b.items[0]));
    for (const group of groupBy(sheets, sheet => sheet.category)) {
      if (group.length > 1) group.forEach((sheet, index) => { sheet.pageTitle += ' ' + (index + 1) + '/' + group.length; });
    }
    plans.push(...sheets);
  }
  return plans;
}

export function highestReference(offers: StoreQuote[]) {
  return offers.reduce<number | null>((highest, offer) => highest === null || offer.price > highest ? offer.price : highest, null);
}

export function pickupCopyLine({card, price, reference}: PickupOffer) {
  const number = card.list_no && !/^'?-$/u.test(card.list_no) ? ' (' + card.list_no + ')' : '';
  return card.card_name + number + ' ￥' + price.toLocaleString('ja-JP') + '（参考価格￥' + reference.toLocaleString('ja-JP') + '）';
}

export function referenceNote(checkedAt: string, sourceDate: string) {
  const stamp = new Date(Date.parse(checkedAt) + 9 * 3600_000).toISOString();
  return '（東京満満店頭価格は' + Number(sourceDate.slice(5, 7)) + '月' + Number(sourceDate.slice(8, 10)) +
    '日掲載分。参考価格は' + Number(stamp.slice(5, 7)) + '月' + Number(stamp.slice(8, 10)) + '日 ' + stamp.slice(11, 16) +
    '時点の買取チェッカー調べ。一部は店舗公式買取表を参照）';
}
