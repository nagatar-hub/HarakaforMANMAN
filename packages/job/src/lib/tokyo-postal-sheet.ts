import type { Database, GeneratedPageRow } from '@haraka/shared';
import type { SupabaseClient } from '@supabase/supabase-js';
import { getBuybackSheetAccessToken } from './auth.js';
import { isBuybackSheetPublishDisabled } from './buyback-sheet.js';
import { replaceSheetValues } from './google-sheets.js';
import { parseTokyoPelekaPostalSnapshot } from './peleka-postal.js';
import { STORE_NAME } from './store.js';

const STORE = 'manman-akihabara';
const HEADERS = ['商材', '商品名', '種別', 'リスト番号', '郵送買取価格（円）', '下限価格（円）', '更新日'];
type Page = Pick<GeneratedPageRow, 'status' | 'franchise' | 'card_ids' | 'peleka_snapshot'>;

export function postalSheetValues(pages: Page[], runId: string, snapshotId: string, date: string) {
  const rows: Array<Array<string | number | null>> = [HEADERS];
  const seen = new Set<string>();
  for (const page of pages) {
    const saved = page.peleka_snapshot;
    const snapshot = parseTokyoPelekaPostalSnapshot(saved, { runId, revision: Number(saved?.revision) });
    if (page.status !== 'generated' || snapshot.snapshotId !== snapshotId || snapshot.businessDate !== date
      || !snapshot.products.length || snapshot.products.length !== page.card_ids.length) {
      throw new Error('確定した郵送買取表と掲載商品が一致しません');
    }
    for (const product of snapshot.products) {
      if (seen.has(product.sourceId) || product.franchise !== page.franchise) throw new Error('郵送掲載商品の重複または商材不一致');
      seen.add(product.sourceId);
      rows.push([page.franchise, product.name, product.productType, product.modelNumber ?? '',
        product.priceHigh, snapshot.buyPriceDisplayMode === 'RANGE' ? product.priceLow : null, date.replaceAll('-', '/')]);
    }
  }
  return rows;
}

export async function publishTokyoPostalSheet(db: SupabaseClient<Database>, runId: string, confirmedEmpty = false) {
  const spreadsheetId = process.env.TOKYO_POSTAL_SPREADSHEET_ID?.trim();
  if (STORE_NAME !== STORE || !spreadsheetId || isBuybackSheetPublishDisabled()) return;
  if (spreadsheetId === process.env.BUYBACK_SPREADSHEET_ID?.trim()) throw new Error('郵送専用の出力先が必要です');

  async function latest() {
    const latestImport = await db.from('order_list_import').select('id').eq('store', STORE)
      .order('business_date', { ascending: false }).order('created_at', { ascending: false }).limit(1).single();
    if (latestImport.error) throw latestImport.error;
    const run = await db.from('run').select('id,tokyo_snapshot_id').eq('store', STORE)
      .eq('order_list_import_id', latestImport.data.id).eq('status', 'completed').not('generate_done_at', 'is', null)
      .order('started_at', { ascending: false }).limit(1).maybeSingle();
    if (run.error) throw run.error;
    return run.data;
  }
  const run = await latest();
  if (run?.id !== runId || !run.tokyo_snapshot_id) return;
  const snapshotId = run.tokyo_snapshot_id;
  const snapshot = await db.from('tokyo_buyback_snapshot').select('business_date').eq('id', snapshotId).eq('store', STORE).single();
  if (snapshot.error) throw snapshot.error;
  async function readPages() {
    const result = await db.from('generated_page').select('id,image_key,status,franchise,card_ids,peleka_snapshot', { count: 'exact' })
      .eq('run_id', runId).eq('kind', 'postal').order('franchise').order('page_index').order('id');
    if (result.error) throw result.error;
    if (result.count !== result.data.length || (!result.count && !confirmedEmpty)) throw new Error('郵送買取表の全ページを確認できません');
    return result.data;
  }
  const accessToken = await getBuybackSheetAccessToken();
  for (let attempt = 1; ; attempt++) {
    if ((await latest())?.id !== runId) return;
    const pages = await readPages();
    const values = postalSheetValues(pages, runId, snapshotId, snapshot.data.business_date);
    try {
      await replaceSheetValues({ accessToken, spreadsheetId, sheetId: '郵送買取', values, columnCount: HEADERS.length,
        writeGuard: {
          name: 'HarakaPostalPublication',
          checkSource: async () => {
            if ((await latest())?.id !== runId || JSON.stringify(await readPages()) !== JSON.stringify(pages)) {
              throw new Error('書き込み中に郵送買取表が更新されました');
            }
          },
        },
      });
      console.log(`[postal-sheet] run=${runId} rows=${values.length - 1}`);
      return;
    } catch (error) {
      if (attempt >= 3) throw error;
    }
  }
}
