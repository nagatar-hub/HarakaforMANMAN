import { createHash } from 'node:crypto';
import { evaluateTokyoDelivery, verifyTokyoDeliveryFiles, type TokyoDeliveryInput, type TokyoDeliveryResult } from '@haraka/shared';
import type { createSupabaseClient } from './supabase.js';

type Db = ReturnType<typeof createSupabaseClient>;
type Row = TokyoDeliveryInput['run'] & {store: string; started_at: string};
const day = (time: number) => new Date(time + 9 * 3600000).toISOString().slice(0, 10);

// Collapse concurrent screen polls for the exact same published files. Never
// reuse a missing file, network error or positive result for a changed version.
let verified: {key:string; until:number; present:Promise<boolean>} | undefined;
async function checkFiles(db: Db, pages: TokyoDeliveryInput['pages'], edition: NonNullable<TokyoDeliveryInput['edition']>) {
  const key = createHash('sha256').update(JSON.stringify([pages, edition])).digest('hex');
  if (verified?.key === key && verified.until > Date.now()) return verified.present;
  const current = {key, until:Date.now() + 30_000, present:verifyTokyoDeliveryFiles(db.storage.from('haraka-images'),pages,edition)};
  verified = current;
  let success = false;
  try { success = await current.present; return success; }
  finally { if (!success && verified === current) verified = undefined; }
}

// The database status is a lock and input to downstream jobs. Only the delivery
// result represents the entire order, including asynchronously published media.
export async function tokyoRunDelivery(db: Db, run: Row, now = Date.now()): Promise<TokyoDeliveryResult | undefined> {
  if (run.store !== 'manman-akihabara' || !run.order_list_import_id ||
      !Number.isFinite(Date.parse(run.started_at)) ||
      day(Date.parse(run.started_at)) !== day(now)) return;
  if (!run.generate_done_at) return run.status === 'completed' ? { status:'pending', reason:'generation' } : undefined;
  try {
    const [pages, edition, postal] = await Promise.all([
      db.from('generated_page').select('id,run_id,kind,status,image_key', {count:'exact'})
        .eq('run_id',run.id).in('kind',['store','postal']).order('id').throwOnError(),
      db.from('tokyo_store_pickup_edition')
        .select('id,run_id,manifest,reference_prices,tiktok,compilation_status,compilation_started_at')
        .eq('store',run.store).eq('business_date',day(now)).eq('run_id',run.id)
        .order('checked_at',{ascending:false}).order('published_at',{ascending:false}).order('id',{ascending:false})
        .limit(1).maybeSingle().throwOnError(),
      // This table predates the generated Database types.
      (db as any).from('tokyo_peleka_postal_refresh').select('status,page_count')
        .eq('run_id',run.id).maybeSingle().throwOnError(),
    ]);
    if (!pages.data || pages.data.length !== pages.count) return {status:'failed',reason:'page_count'};
    const result = evaluateTokyoDelivery({run, pages:pages.data, edition:edition.data, postalRefresh:postal.data, now});
    if (result.status === 'ready' && edition.data && !await checkFiles(db,pages.data,edition.data)) {
      return {status:'failed',reason:'storage'};
    }
    return result;
  } catch {
    // Keep the gallery reachable even if the completion lookup itself failed.
    return {status:'failed',reason:'verification'};
  }
}
