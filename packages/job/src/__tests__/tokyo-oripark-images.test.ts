import { createClient } from '@supabase/supabase-js';
import { fillMissingTokyoImages } from '../lib/tokyo-oripark-images';
import { buildTokyoPreparedCards } from '../lib/tokyo-normal-cards';

type Snapshot = Parameters<typeof fillMissingTokyoImages>[1];
const url = 'https://fexadnveyuqduiujewrc.supabase.co/storage/v1/object/public/cards/a.jpg';
const postalUrl = 'https://storage.googleapis.com/shinsoku-tcg-public/items/IAP123/v1/card.webp';
const dbCard = { store: 'oripark', source_product_id: 'order-1', franchise: 'Pokemon',
  card_name: 'ゼニガメ(AR仕様)', grade: 'PSA10', list_no: '052/049', image_url: url, image_status: 'ok' };
const postal = { franchise: 'Pokemon', name: 'カイ', productType: 'PSA10', modelNumber: '236/172',
  imageUrl: postalUrl, basis: { rule: 'shinsoku95', officialPostal: { itemId: 'IAP123' } } };
function fixture() {
  const result = { snapshot: { store: 'manman-akihabara', business_date: '2026-12-13', report: {} },
    products: [
      { id: 'tokyo-1', name: dbCard.card_name, model_number: dbCard.list_no, origins: [{ source: 'kecak', id: 'order-1' }] },
      { id: 'IAP123', name: postal.name, model_number: postal.modelNumber, origins: [{ source: 'shinsoku', id: 'IAP123' }] },
    ].map(p => ({ ...p, franchise: 'Pokemon', product_type: 'psa', price_high: 8000, price_low: 7000 })) } as unknown as Snapshot;
  return { result, cards: buildTokyoPreparedCards('run', result) };
}

// Exercise the real PostgREST query builder; no network requests.
function client(options: { cards?: object[]; products?: object[]; failed?: string; unpublished?: boolean } = {}) {
  const requests: URL[] = [];
  const db = createClient('https://local.invalid', 'stub-key', {
    global: { fetch: async (input, init) => {
      const path = new URL(String(input));
      requests.push(path);
      const table = path.pathname.split('/').at(-1);
      if (init?.method !== 'GET' || !init.signal || table === options.failed || options.failed === 'all')
        return Response.json({ message: 'hidden' }, { status: 403 });
      if (table === 'db_card') return Response.json(options.cards ?? [dbCard]);
      if (table === 'run') return Response.json(options.unpublished ? [] : [{ id: 'published-run' }]);
      if (table === 'oripark_postal_edition') return Response.json([{ products: options.products ?? [postal] }]);
      throw Error('Unexpected query');
    } },
  });
  return { db, requests };
}

test('only fills the missing URL from a scoped card or a previously published postal edition', async () => {
  const { db, requests } = client();
  const { result, cards } = fixture();
  const before = structuredClone({ result, cards });
  expect(await fillMissingTokyoImages(db, result, cards)).toBe(2);
  expect(result).toEqual(before.result);
  expect(cards).toEqual([{ ...before.cards[0], image_url: url }, { ...before.cards[1], image_url: postalUrl }]);
  const params = (table: string) => Object.fromEntries(requests.find(r => r.pathname.endsWith('/' + table))!.searchParams);
  expect(params('db_card')).toMatchObject({ store: 'eq.oripark', source_product_id: 'in.(order-1)', grade: 'eq.PSA10' });
  expect(params('run')).toMatchObject({ store: 'eq.oripark', status: 'eq.completed', generate_done_at: 'not.is.null',
    'oripark_run_artifacts.artifact': 'eq.postal_sheet', 'oripark_run_artifacts.status': 'eq.succeeded',
    order: 'started_at.desc,id.asc', limit: '1' });
  expect(params('oripark_postal_edition')).toMatchObject({ select: 'products:edition->products', run_id: 'eq.published-run' });
  expect(await fillMissingTokyoImages(db, result, cards)).toBe(0);
  expect(requests).toHaveLength(3);
});

test('does not query when Tokyo already has its own primary or secondary image, or for another store', async () => {
  const { db, requests } = client();
  const { result, cards } = fixture();
  cards[0].image_url = 'existing';
  cards[1].alt_image_url = 'existing-alt';
  expect(await fillMissingTokyoImages(db, result, cards)).toBe(0);
  Object.assign(result.snapshot, { store: 'manman' });
  expect(await fillMissingTokyoImages(db, result, fixture().cards)).toBe(0);
  expect(requests).toHaveLength(0);
});

test('no matches or no eligible IDs leave all prepared rows intact', async () => {
  const { db, requests } = client({ cards: [], products: [] });
  const { result, cards } = fixture();
  const before = structuredClone(cards);
  expect(await fillMissingTokyoImages(db, result, cards)).toBe(0);
  expect(requests).toHaveLength(3);
  result.products[0].origins = [];
  cards[1].list_no = null;
  expect(await fillMissingTokyoImages(db, result, cards)).toBe(0);
  expect(requests).toHaveLength(3);
  expect(cards).toEqual([before[0], { ...before[1], list_no: null }]);
});

test('different valid images for the same Tokyo product leave it unfilled', async () => {
  const { result, cards } = fixture();
  result.products[0].origins.push(...result.products[1].origins);
  const { db } = client({ products: [{ ...postal, name: dbCard.card_name, modelNumber: dbCard.list_no }] });
  expect(await fillMissingTokyoImages(db, result, cards)).toBe(0);
  expect(cards.map(row => row.image_url)).toEqual([null, null]);
});

test.each([
  { store: 'manman' }, { source_product_id: 'wrong' }, { grade: 'BOX' }, { franchise: 'ONE PIECE' },
  { card_name: 'ゼニガメ' }, { list_no: '052/050' }, { image_status: 'dead' },
  { image_url: 'https://example.com/untrusted.jpg' }, { image_url: url + '?secret=test' },
])('requires exact identity and a usable public image %j', async patch => {
  const { db } = client({ cards: [{ ...dbCard, ...patch }], unpublished: true });
  const { result, cards } = fixture();
  expect(await fillMissingTokyoImages(db, result, cards)).toBe(0);
  expect(cards.map(c => c.image_url)).toEqual([null, null]);
});

test('rejects ambiguous images and postal variants with a different item path or annotation', async () => {
  const { db } = client({ cards: [dbCard, { ...dbCard, image_url: url.replace('a.jpg', 'b.png') }],
    products: [{ ...postal, name: 'カイ(別版)' }, { ...postal, imageUrl: postalUrl.replace('IAP123', 'IAP111') },
      { ...postal, basis: { ...postal.basis, rule: 'other' } }] });
  const { result, cards } = fixture();
  expect(await fillMissingTokyoImages(db, result, cards)).toBe(0);
});

test.each(['db_card', 'run', 'oripark_postal_edition', 'all'])('isolates %s lookup failures and omits raw errors', async failed => {
  const warn = jest.spyOn(console, 'warn').mockImplementation(() => {});
  try {
    const { db } = client({ failed });
    const { result, cards } = fixture();
    const expected = failed === 'all' ? [null, null] : failed === 'db_card' ? [null, postalUrl] : [url, null];
    expect(await fillMissingTokyoImages(db, result, cards)).toBe(expected.filter(Boolean).length);
    expect(cards.map(c => c.image_url)).toEqual(expected);
    expect(warn).toHaveBeenCalledTimes(1);
    expect(JSON.stringify(warn.mock.calls)).not.toContain('hidden');
  } finally { warn.mockRestore(); }
});
