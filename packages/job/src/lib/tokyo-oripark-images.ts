import type { SupabaseClient } from '@supabase/supabase-js';
import type { buildTokyoBuybackSnapshot } from '../jobs/tokyo-buyback-sync.js';
import type { buildTokyoPreparedCards } from './tokyo-normal-cards.js';

type Snapshot = Awaited<ReturnType<typeof buildTokyoBuybackSnapshot>>;
type Cards = ReturnType<typeof buildTokyoPreparedCards>;
type Artwork = { franchise: string; name: string; number: string; url: string };
type Index = Map<string, Artwork | null>;
const cardsPrefix = 'https://fexadnveyuqduiujewrc.supabase.co/storage/v1/object/public/cards/';
const postalPrefix = 'https://storage.googleapis.com/shinsoku-tcg-public/items/';

function indexImage(index: Index, id: string, image: Artwork, prefix: string) {
  if (!image.name || !image.franchise || !image.number || typeof image.url !== 'string'
    || !image.url.startsWith(prefix) || !/^[a-zA-Z0-9_./-]+$/.test(image.url.slice(prefix.length))
    || image.url.includes('..') || !/\.(png|jpe?g|webp)$/i.test(image.url)) return;
  const previous = index.get(id);
  if (previous === undefined) index.set(id, image);
  else if (previous && (previous.url !== image.url || previous.name !== image.name
    || previous.franchise !== image.franchise || previous.number !== image.number)) index.set(id, null);
}

async function cardImages(db: SupabaseClient, ids: Set<string>, signal: AbortSignal): Promise<Index> {
  const images: Index = new Map();
  const keys = [...ids];
  for (let start = 0; start < keys.length; start += 50) {
    const { data, error } = await db.from('db_card')
      .select('store,source_product_id,franchise,card_name,list_no,grade,image_url,image_status')
      .eq('store', 'oripark').eq('grade', 'PSA10').in('source_product_id', keys.slice(start, start + 50))
      .abortSignal(signal);
    if (error || !data) throw new Error('card images unavailable');
    for (const row of data) {
      if (row.store !== 'oripark' || row.grade !== 'PSA10' || row.image_status === 'dead') continue;
      indexImage(images, row.source_product_id, { name: row.card_name, number: row.list_no,
        franchise: row.franchise, url: row.image_url }, cardsPrefix);
    }
  }
  return images;
}

const record = (value: unknown): value is Record<string, unknown> =>
  !!value && typeof value === 'object' && !Array.isArray(value);

async function postalImages(db: SupabaseClient, ids: Set<string>, signal: AbortSignal): Promise<Index> {
  const images: Index = new Map();
  if (!ids.size) return images;
  // An edition is saved before publication. Only a successfully published postal sheet is eligible.
  const { data: run, error: runError } = await db.from('run').select('id,oripark_run_artifacts!inner(artifact,status)')
    .eq('store', 'oripark').eq('status', 'completed').not('generate_done_at', 'is', null)
    .eq('oripark_run_artifacts.artifact', 'postal_sheet').eq('oripark_run_artifacts.status', 'succeeded')
    .order('started_at', { ascending: false }).order('id').limit(1).abortSignal(signal).maybeSingle();
  if (runError) throw new Error('published edition unavailable');
  if (!run?.id) return images;
  const { data, error } = await db.from('oripark_postal_edition').select('products:edition->products')
    .eq('run_id', run.id).abortSignal(signal).maybeSingle();
  if (error || !Array.isArray(data?.products)) throw new Error('postal images unavailable');
  for (const item of data.products) {
    if (!record(item) || item.productType !== 'PSA10' || !record(item.basis) || item.basis.rule !== 'shinsoku95'
      || !record(item.basis.officialPostal) || typeof item.name !== 'string' || typeof item.modelNumber !== 'string'
      || typeof item.franchise !== 'string' || typeof item.imageUrl !== 'string') continue;
    const id = item.basis.officialPostal.itemId;
    if (typeof id !== 'string' || !ids.has(id)) continue;
    indexImage(images, id, { name: item.name, number: item.modelNumber, franchise: item.franchise,
      url: item.imageUrl }, postalPrefix + id + '/');
  }
  return images;
}

/** Tokyo has already selected and priced every row. Only fill empty primary images. */
export async function fillMissingTokyoImages(db: SupabaseClient, result: Snapshot, prepared: Cards): Promise<number> {
  if (result.snapshot.store !== 'manman-akihabara') return 0;
  const products = new Map(result.products.map(product => [product.id, product]));
  const ids = { kecak: new Set<string>(), shinsoku: new Set<string>() };
  const missing = prepared.flatMap(card => {
    const product = products.get(card.source_shinsoku_id ?? '');
    if (card.image_url || card.alt_image_url || card.grade !== 'PSA10' || !card.list_no?.trim()
      || product?.product_type !== 'psa' || card.card_name !== product.name
      || card.franchise !== product.franchise || card.list_no !== product.model_number) return [];
    const keys = (product.origins ?? []).flatMap(({ source, id }) => {
      if ((source !== 'kecak' && source !== 'shinsoku') || typeof id !== 'string' || !/^[a-zA-Z0-9_-]{1,128}$/.test(id)) return [];
      ids[source].add(id);
      return [{ source, id }];
    });
    return keys.length ? [{ card, keys }] : [];
  });
  if (!missing.length) return 0;
  const signal = AbortSignal.timeout(8000);
  const [kecak, shinsoku] = await Promise.allSettled([
    cardImages(db, ids.kecak, signal), postalImages(db, ids.shinsoku, signal),
  ]);
  if (kecak.status === 'rejected' || shinsoku.status === 'rejected') {
    console.warn(`[tokyo-images] Optional lookup: cards=${kecak.status} postal=${shinsoku.status}`);
  }
  let count = 0;
  for (const { card, keys } of missing) {
    const matches = keys.map(({ source, id }) => {
      const lookup = source === 'kecak' ? kecak : shinsoku;
      return lookup.status === 'fulfilled' ? lookup.value.get(id) : undefined;
    });
    if (matches.includes(null)) continue; // Conflicting images for one source ID.
    const urls = new Set(matches.flatMap(image => image && image.name === card.card_name
      && image.franchise === card.franchise && image.number === card.list_no ? [image.url] : []));
    if (urls.size === 1) {
      card.image_url = [...urls][0];
      count++;
    }
  }
  return count;
}
