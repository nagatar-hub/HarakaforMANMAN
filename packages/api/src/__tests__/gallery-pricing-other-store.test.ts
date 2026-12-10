import assert from 'node:assert/strict';
import { test } from 'node:test';

process.env.STORE_NAME = 'manman';
process.env.ORDER_LIST_IMPORT_API_TOKEN = 't'.repeat(32);
process.env.SUPABASE_URL = 'https://gallery-test.invalid';
process.env.SUPABASE_SERVICE_ROLE_KEY = 'test-key';
test('non-Tokyo gallery has identical response and no pricing queries even when authorized', async () => {
  const { galleryRoutes } = await import('../routes/gallery.js');
  const saved = globalThis.fetch;
  globalThis.fetch = async input => {
    const url = new URL(String(input));
    const table = url.pathname.split('/').at(-1);
    assert.ok(['run', 'prepared_card', 'generated_page'].includes(table!));
    if (table === 'run') assert.equal(url.searchParams.get('store'), 'eq.manman');
    const data = table === 'generated_page' ? { id: 'page', run_id: 'run', card_ids: ['card'], tokyo_store_rendered: null }
      : table === 'run' ? (url.searchParams.get('id')?.startsWith('eq.') ? { id: 'run' } : [{ id: 'run' }])
        : [{ id: 'card', run_id: 'run', price_high: 100 }];
    return new Response(JSON.stringify(data), { headers: { 'Content-Type': 'application/json' } });
  };
  try {
    const response = await galleryRoutes.request('/gallery/pages/page', { headers: { Authorization: `Bearer ${'t'.repeat(32)}` } });
    assert.equal(response.status, 200);
    const payload = await response.json() as { page: Record<string, unknown>; cards: unknown[] };
    assert.deepEqual(payload.cards, [{ id: 'card', run_id: 'run', price_high: 100 }]);
    assert.equal('tokyo_store_rendered' in payload.page, false);
  } finally { globalThis.fetch = saved; }
});

test('price history is Tokyo-only', async () => {
  const { galleryRoutes } = await import('../routes/gallery.js');
  const response = await galleryRoutes.request('/gallery/price-history?q=x', { headers: { Authorization: `Bearer ${'t'.repeat(32)}` } });
  assert.equal(response.status, 404);
});

test('他店舗のギャラリーから東京のピックアップ版と画像を取得できない', async t => {
  const { storePickupRoutes } = await import('../routes/store-pickups.js');
  const db = t.mock.method(globalThis, 'fetch', () => { throw new Error('unexpected database request'); });
  const root = '/gallery/store-pickups';
  const edition = '/00000000-0000-4000-8000-000000000001';
  for (const suffix of ['?date=2026-12-10', edition + '/pickup.zip', edition + '/pages/0/cards']) {
    assert.equal((await storePickupRoutes.request(root + suffix)).status, 404);
  }
  assert.equal(db.mock.callCount(), 0);
});
