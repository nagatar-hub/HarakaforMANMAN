import type { SupabaseClient } from '@supabase/supabase-js';
import {
  evaluateTokyoDelivery, tokyoBusinessDate, TOKYO_PICKUP_FAILED_MESSAGE, verifyTokyoDeliveryFiles,
  type Database, type TokyoDeliveryResult,
} from '@haraka/shared';
import { HARAKA_IMAGES_BUCKET } from './asset-storage.js';

type Db = SupabaseClient<Database>;
const store = 'manman-akihabara';

function logResult(runId: string, result: TokyoDeliveryResult) {
  const line = `[tokyo-delivery] ${runId} ${result.status} ${result.reason}`;
  if (result.status === 'failed') console.error(line);
  else console.log(line);
  return result;
}

async function currentRun(db: Db, runId: string) {
  const date = tokyoBusinessDate();
  const { data: order } = await db.from('order_list_import').select('id').eq('store', store)
    .eq('business_date', date).order('created_at', { ascending: false }).limit(1).maybeSingle().throwOnError();
  if (!order) return;
  const { data: run } = await db.from('run')
    .select('id,status,order_list_import_id,started_at,generate_done_at,progress_message')
    .eq('store', store).eq('order_list_import_id', order.id)
    .order('started_at', { ascending: false }).limit(1).maybeSingle().throwOnError();
  if (run?.id === runId && run.status === 'completed' && run.generate_done_at && tokyoBusinessDate(new Date(run.started_at)) === date) {
    return run;
  }
}

async function currentEdition(db: Db, runId: string) {
  const { data } = await db.from('tokyo_store_pickup_edition')
    .select('id,run_id,manifest,reference_prices,compilation_id,compilation_status,compilation_started_at,tiktok')
    .eq('store', store).eq('run_id', runId).eq('business_date', tokyoBusinessDate())
    .order('checked_at', {ascending:false}).order('published_at', {ascending:false}).order('id', {ascending:false})
    .limit(1).maybeSingle().throwOnError();
  return data;
}

/** Never modify the generation claim or roll back a successfully published table or video on verification failure. */
export async function verifyTokyoDelivery(db: Db, runId: string, editionId?: string, requestId?: string):
Promise<TokyoDeliveryResult | undefined> {
  try {
    const run = await currentRun(db, runId);
    if (!run) return;
    const edition = await currentEdition(db, runId);
    if (!edition) {
      logResult(runId, {status:'failed', reason:'pickup'});
      await db.from('run').update({progress_message:TOKYO_PICKUP_FAILED_MESSAGE})
        .eq('id',runId).eq('store', store).eq('order_list_import_id',run.order_list_import_id!)
        .eq('status','completed').eq('generate_done_at',run.generate_done_at!).is('progress_message',null).throwOnError();
      return {status:'failed', reason:'pickup'};
    }
    // A manual or newer edition owns its own lifecycle. Never announce the old one as today's result.
    if (edition.id !== editionId || (requestId && edition.compilation_id !== requestId)) return;
    const {data:pages, count} = await db.from('generated_page').select('id,run_id,kind,status,image_key', {count:'exact'})
      .eq('run_id',runId).order('id').throwOnError();
    if (count !== pages.length) return logResult(runId, {status:'failed',reason:'page_count'});
    const {data:postalRefresh} = await (db as any).from('tokyo_peleka_postal_refresh')
      .select('status,page_count').eq('run_id',runId).maybeSingle().throwOnError();
    const result = evaluateTokyoDelivery({run, pages, edition, postalRefresh});
    if (result.status !== 'ready') return logResult(runId, result);
    const present = await verifyTokyoDeliveryFiles(db.storage.from(HARAKA_IMAGES_BUCKET), pages, edition);
    const [latest, latestEdition, latestPages] = await Promise.all([
      currentRun(db,runId), currentEdition(db,runId),
      db.from('generated_page').select('id,run_id,kind,status,image_key').eq('run_id',runId).order('id').throwOnError(),
    ]);
    if (!latest || latestEdition?.id !== edition.id || latestEdition.compilation_id !== edition.compilation_id ||
        latestEdition.compilation_status !== edition.compilation_status || JSON.stringify(latestPages.data) !== JSON.stringify(pages)) return;
    return logResult(runId, present ? result : {status:'failed',reason:'storage'});
  } catch {
    return logResult(runId, {status:'failed',reason:'verification'});
  }
}
