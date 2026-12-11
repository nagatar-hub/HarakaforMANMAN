type BoxLayout = { total_slots: number; priority: number; is_active: boolean };

export const TOKYO_BOOST_BOX_LABEL = '強化BOX買取表';

export function tokyoLayoutType(slug: string) {
  if (slug.startsWith('extoreca_boost_box_')) return TOKYO_BOOST_BOX_LABEL;
  return slug.startsWith('box_') ? 'BOX' : 'PSA10';
}

/** Preserve input order; fill 30-slot pages first and give a final pair one page each. */
export function planTokyoBoxPages<T, L extends BoxLayout>(ordered: T[], candidates: L[]) {
  const layouts = candidates.filter(layout => layout.is_active && layout.total_slots > 0)
    .sort((a, b) => a.total_slots - b.total_slots || b.priority - a.priority);
  const pages: { layout: L; items: T[] }[] = [];
  if (!ordered.length) return pages;
  const largest = layouts.at(-1);
  if (!largest) throw new Error('東京BOXのレイアウトがありません');
  for (let start = 0; start < ordered.length;) {
    const remaining = ordered.length - start;
    const target = remaining === 2 ? 1 : remaining;
    const layout = layouts.find(candidate => candidate.total_slots >= target) ?? largest;
    const items = ordered.slice(start, start + layout.total_slots);
    pages.push({ layout, items });
    start += items.length;
  }
  return pages;
}
