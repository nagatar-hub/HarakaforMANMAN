import type { SupabaseClient } from '@supabase/supabase-js';
import type { fillMissingTokyoImages } from './tokyo-oripark-images.js';
import { harakaImageUrl } from './haraka-card-images.js';

type Snapshot = Parameters<typeof fillMissingTokyoImages>[1];
type Cards = Parameters<typeof fillMissingTokyoImages>[2];
const title = (s: string) => s.replace(/[()（）\s]/g, '');
const key = (s: string) => title(s).normalize('NFKC').toLowerCase();
const approved = /^https:\/\/abyecthqjjssegwazhwm\.supabase\.co\/storage\/v1\/object\/public\/haraka-images\/card-images\/manman-akihabara\/[a-z]+\/[a-f0-9]{64}\.(jpg|png|webp)$/;

// Never use a name or card number alone to pick artwork. Only the face
// actually published for the same source item is eligible for reuse.
export async function fillPriorTokyoImages(db: SupabaseClient, snapshot: Snapshot, cards: Cards) {
  if (snapshot.snapshot.store !== 'manman-akihabara') return 0;
  const products = new Map(snapshot.products.map(p => [p.id, p]));
  const missing = cards.filter(c => {
    const p = products.get(c.source_shinsoku_id ?? '');
    if (!p || !/^IAP\d+$/.test(p.id) || c.grade !== 'PSA10' || p.product_type !== 'psa'
      || c.franchise !== 'Pokemon' || p.franchise !== c.franchise || c.card_name !== p.name
      || !c.list_no?.trim() || c.list_no !== p.model_number || c.image_url || c.alt_image_url
      || !p.image_url?.startsWith('https://storage.googleapis.com/shinsoku-tcg-public/items/' + p.id + '/')
      || !p.origins?.some(o => o.source === 'shinsoku' && o.id === p.id)) return false;
    // KECAK can already cover the same printing without its trailing qualifier.
    return !cards.some(other => other !== c && other.franchise === c.franchise
      && other.grade === c.grade && key(other.list_no ?? '') === key(c.list_no!)
      && (key(c.card_name).startsWith(key(other.card_name)) || key(other.card_name).startsWith(key(c.card_name))));
  });
  if (!missing.length) return 0;
  const signal = AbortSignal.timeout(12000);
  let count = 0;
  try {
    const { data: runs } = await db.from('run').select('id,tokyo_snapshot_id')
      .eq('store', snapshot.snapshot.store).eq('status','completed').not('generate_done_at','is',null)
      .not('tokyo_snapshot_id','is',null).order('started_at',{ ascending:false }).limit(3).abortSignal(signal).throwOnError();
    const pending = new Map(missing.map(c => [c.source_shinsoku_id!, c]));
    for (const run of runs ?? []) {
      if (!pending.size || run.tokyo_snapshot_id === snapshot.snapshot.id) continue;
      const { data: pages } = await db.from('generated_page').select('card_ids').eq('run_id',run.id)
        .eq('kind','store').eq('status','generated').not('image_key','is',null).abortSignal(signal).throwOnError();
      const published = new Set(pages?.flatMap(p => p.card_ids));
      const ids = [...pending.keys()];
      for (let i = 0; i < ids.length; i += 50) {
        const batch = ids.slice(i, i + 50);
        const [{data: rows}, {data: items}] = await Promise.all([
          db.from('prepared_card').select('id,source_shinsoku_id,image_url,alt_image_url,card_name,list_no')
            .eq('run_id',run.id).eq('grade','PSA10').eq('franchise','Pokemon').in('source_shinsoku_id',batch)
            .abortSignal(signal).throwOnError(),
          db.from('tokyo_buyback_product').select('id,image_url,name,model_number').eq('snapshot_id',run.tokyo_snapshot_id)
            .eq('product_type','psa').eq('franchise','Pokemon').in('id',batch).abortSignal(signal).throwOnError(),
        ]);
        for (const old of items ?? []) {
          const card = pending.get(old.id), product = products.get(old.id);
          const matches = rows?.filter(r => r.source_shinsoku_id === old.id && published.has(r.id)) ?? [];
          if (!card || !product || !matches.length) continue;
          pending.delete(old.id);
          const row = matches[0], url = row.image_url;
          if (matches.length !== 1 || !url || row.alt_image_url || old.image_url !== product.image_url
            || old.model_number !== card.list_no || row.list_no !== card.list_no || row.card_name !== old.name
            || title(old.name) !== title(card.card_name) || cards.some(c => c.image_url === url)
            || !(approved.test(url) || harakaImageUrl(url) || url === product.image_url)) continue;
          card.image_url = url;
          count++;
        }
      }
    }
  } catch {
    console.warn('[tokyo-images] Optional prior artwork lookup failed');
  }
  return count;
}
