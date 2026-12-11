import { planTokyoBoxPages, type LayoutTemplateRow, type PreparedCardRow } from '@haraka/shared';
import type { PagePlan } from './page-planner.js';

export function planTokyoBoxCardPages(cards: PreparedCardRow[], layouts: LayoutTemplateRow[]): PagePlan[] {
  const ordered = [...cards].sort((a, b) => (b.price_high ?? 0) - (a.price_high ?? 0));
  return planTokyoBoxPages(ordered, layouts).map(({layout, items}, index) => ({
    label: index ? `BOX-${index + 1}` : 'BOX', layoutTemplateId: layout.id, cardIds: items.map(card => card.id),
  }));
}
