import { FRANCHISES, type Franchise, type LayoutTemplateRow, type PreparedCardRow } from '@haraka/shared';
import { selectLayoutCombination } from './layout-selector.js';
import type { StoreQuote } from './store-pickup-quotes.js';

export type PickupOffer = {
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

export function pickupCategory(card: PreparedCardRow, published: string, expansion: string | null) {
  if (card.grade === 'BOX' || card.grade === '未開封BOX') return 'BOX';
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

export function planStorePickup(offers: PickupOffer[], layouts: LayoutTemplateRow[]) {
  const pages: PickupPlan[] = [];
  for (const franchise of FRANCHISES) {
    const sorted = offers.filter(o => o.franchise === franchise)
      .sort((a, b) => b.price - a.price || a.card.card_name.localeCompare(b.card.card_name, 'ja') || a.card.id.localeCompare(b.card.id));
    const groups = new Map<string, PickupOffer[]>();
    for (const offer of sorted) {
      // A page regenerated after the BOX display setting changed can legitimately differ from its neighbors.
      const key = JSON.stringify([offer.category, offer.category === 'BOX' && offer.boxPriceLowEnabled]);
      const group = groups.get(key);
      if (group) group.push(offer);
      else groups.set(key, [offer]);
    }
    for (const items of groups.values()) {
      const { category, boxPriceLowEnabled } = items[0];
      const candidates = layouts.filter(l => l.store === 'manman-akihabara' && l.kind === 'store' && l.franchise === franchise
        && l.is_active && l.slug.startsWith('box_') === (category === 'BOX'));
      const combination = selectLayoutCombination(items.length, candidates);
      if (!combination?.layouts.length) throw new Error('店頭テンプレート不足: ' + franchise + ' ' + category);
      let cursor = 0;
      for (const [index, layout] of combination.layouts.entries()) {
        const chunk = items.slice(cursor, cursor + layout.total_slots);
        const pageTitle = combination.layouts.length === 1 ? category : category + ' ' + (index + 1) + '/' + combination.layouts.length;
        pages.push({ franchise, category, grade: category === 'BOX' ? 'BOX' : 'PSA10', pageTitle, layout, items: chunk, boxPriceLowEnabled });
        cursor += chunk.length;
      }
    }
  }
  return pages;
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
