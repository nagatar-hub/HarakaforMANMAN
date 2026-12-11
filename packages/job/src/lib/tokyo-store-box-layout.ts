import { planTokyoBoxPages, TOKYO_BOOST_BOX_LABEL, type LayoutTemplateRow, type PreparedCardRow } from '@haraka/shared';
import type { PagePlan } from './page-planner.js';

export type TokyoSheetCard = PreparedCardRow & { tokyoExtorecaBox?: true };
export const TOKYO_SHEET_TYPES = ['PSA10', 'BOX', TOKYO_BOOST_BOX_LABEL] as const;

export function tokyoCardSheetType(card: TokyoSheetCard) {
  if (card.tag !== 'BOX' && card.grade !== 'BOX' && card.grade !== '未開封BOX') return 'PSA10';
  return card.tokyoExtorecaBox ? TOKYO_BOOST_BOX_LABEL : 'BOX';
}

export function isBoxPageLabel(label: string | null) {
  return label === 'BOX' || label?.startsWith('BOX-') === true
    || label === TOKYO_BOOST_BOX_LABEL || label?.startsWith(TOKYO_BOOST_BOX_LABEL + '-') === true;
}

/** prepared_card.source_shinsoku_id is the immutable Tokyo product ID even if another shop supplied its price. */
export async function loadTokyoExtorecaBoxIds(db: { from: (table: 'tokyo_buyback_product') => any }, snapshotId: string) {
  const ids = new Set<string>();
  const pageSize = 500;
  for (let start = 0; ; start += pageSize) {
    const { data, error } = await db.from('tokyo_buyback_product').select('id')
      .eq('snapshot_id', snapshotId).eq('product_type', 'box').eq('selected_high_source', 'extoreca')
      .order('id').range(start, start + pageSize - 1);
    if (error || !data) throw new Error('東京の強化BOX対象商品を取得できません: ' + (error?.message ?? snapshotId));
    for (const row of data) ids.add(row.id);
    if (data.length < pageSize) return ids;
  }
}

export function markTokyoExtorecaBoxes<T extends PreparedCardRow>(cards: T[], sourceIds: ReadonlySet<string>): (T & TokyoSheetCard)[] {
  return cards.map(card => card.source_shinsoku_id && sourceIds.has(card.source_shinsoku_id)
    ? { ...card, tokyoExtorecaBox: true } : card);
}

export function planTokyoBoxCardPages(cards: PreparedCardRow[], layouts: LayoutTemplateRow[], title: 'BOX' | typeof TOKYO_BOOST_BOX_LABEL = 'BOX'): PagePlan[] {
  const ordered = [...cards].sort((a, b) => (b.price_high ?? 0) - (a.price_high ?? 0));
  return planTokyoBoxPages(ordered, layouts).map(({layout, items}, index) => ({
    label: index ? `${title}-${index + 1}` : title, layoutTemplateId: layout.id, cardIds: items.map(card => card.id),
  }));
}
