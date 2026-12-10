import { createHash } from 'node:crypto';
import type { PreparedCardRow } from '@haraka/shared';
import { fetchWithRetry } from './fetch-with-retry.js';
import { TOKYO_BLUE_ROCKET_STORES } from './blue-rocket-quantity.js';

export type PelekaCatalogProduct = {
  sourceId: string;
  franchise: string;
  productType: 'PSA10' | 'BOX';
  name: string;
  modelNumber: string | null;
  imageUrl: string;
  priceHigh: number;
  priceLow: number;
  /** 旧Peleka receiver用。新receiverはpricingSourcesを優先する。 */
  shinsokuPrice?: number;
  pricingSources: TokyoPelekaPricingSource[];
};

const TOKYO_PRICE_SOURCES = ['kecak', 'blue_rocket', 'extoreca', 'toreca_bank', 'avirile', 'shinsoku'] as const;
type TokyoPriceSource = typeof TOKYO_PRICE_SOURCES[number];
type TokyoPelekaQuote = {
  rawPrice: number;
  baselineHighRate: number;
  baselineHighPrice: number;
  baselineLowRate: number;
  baselineLowPrice: number;
};
export type TokyoPelekaPricingSource = TokyoPelekaQuote & {
  source: TokyoPriceSource;
  shopQuotes?: ({ shopId: number } & TokyoPelekaQuote)[];
};

export function buildTokyoPelekaCatalog(params: {
  runId: string;
  snapshotId: string;
  businessDate: string;
  generatedAt: string;
  revision?: number;
  cards: PreparedCardRow[];
  /** スナップショット商品ID -> 比較済みの有効な価格ソース。 */
  pricingSources: ReadonlyMap<string, TokyoPelekaPricingSource[]>;
}) {
  const products: PelekaCatalogProduct[] = params.cards.map(card => {
    const sourceId = card.source_shinsoku_id?.trim();
    const pricingSources = sourceId ? params.pricingSources.get(sourceId) : undefined;
    const imageUrl = (card.image_url || card.alt_image_url)?.trim();
    if (!sourceId || !imageUrl || !card.card_name.trim() || !card.price_high
      || card.price_low === null || card.price_low === undefined || card.price_low < 0 || card.price_low > card.price_high
      || !pricingSources?.length) {
      throw new Error(`Peleka掲載商品データが不完全です: prepared_card=${card.id}`);
    }
    const shinsokuPrice = pricingSources.find(source => source.source === 'shinsoku')?.rawPrice;
    return {
      sourceId,
      franchise: card.franchise,
      productType: card.tag === 'BOX' || card.grade === 'BOX' || card.grade === '未開封BOX' ? 'BOX' as const : 'PSA10' as const,
      name: card.card_name,
      modelNumber: card.list_no,
      imageUrl,
      priceHigh: card.price_high,
      priceLow: card.price_low,
      ...(shinsokuPrice === undefined ? {} : { shinsokuPrice }),
      pricingSources,
    };
  }).sort((a, b) => a.sourceId.localeCompare(b.sourceId));
  if (new Set(products.map(product => product.sourceId)).size !== products.length) {
    throw new Error('Peleka掲載商品にsourceId重複があります');
  }
  return {
    store: 'manman-akihabara' as const,
    runId: params.runId,
    snapshotId: params.snapshotId,
    businessDate: params.businessDate,
    generatedAt: params.generatedAt,
    revision: params.revision ?? 0,
    count: products.length,
    productsSha256: createHash('sha256').update(JSON.stringify(products)).digest('hex'),
    products,
  };
}

const validSourcePrice = (value: unknown): value is number => typeof value === 'number'
  && Number.isSafeInteger(value) && value > 0 && value <= 100_000_000;
const validBaselinePrice = (value: unknown): value is number => typeof value === 'number'
  && Number.isSafeInteger(value) && value >= 0 && value <= 100_000_000;
const validRate = (value: unknown): value is number => typeof value === 'number'
  && Number.isFinite(value) && value >= 0 && value <= 1;

function pricingQuote(value: Record<string, unknown>, productId: string): TokyoPelekaQuote {
  if (!validSourcePrice(value.rawPrice) || !validRate(value.highRate) || !validRate(value.lowRate)
    || !validBaselinePrice(value.highPrice) || !validBaselinePrice(value.lowPrice) || value.lowPrice > value.highPrice) {
    throw new Error(`価格ソースデータが不正です: product=${productId}`);
  }
  return { rawPrice: value.rawPrice, baselineHighRate: value.highRate, baselineHighPrice: value.highPrice,
    baselineLowRate: value.lowRate, baselineLowPrice: value.lowPrice };
}

function blueRocketShopQuotes(origin: Record<string, unknown>, productId: string, parent: TokyoPelekaQuote) {
  const invalid = () => new Error(`ブルーロケット店舗別価格が不正です: product=${productId}`);
  if (origin.source !== 'blue_rocket' || !Array.isArray(origin.shopQuotes) || !origin.shopQuotes.length
    || origin.shopQuotes.length > TOKYO_BLUE_ROCKET_STORES.length) throw invalid();
  const shops = new Set<number>();
  const quotes = origin.shopQuotes.map((entry: unknown) => {
    if (!entry || typeof entry !== 'object') throw invalid();
    const row = entry as Record<string, unknown>;
    const shopId = row.shopId;
    if (typeof shopId !== 'number' || !TOKYO_BLUE_ROCKET_STORES.some(store => store.shopId === shopId)
      || shops.has(shopId)) throw invalid();
    shops.add(shopId);
    const quote = pricingQuote(row, productId);
    if (quote.baselineHighRate !== parent.baselineHighRate || quote.baselineLowRate !== parent.baselineLowRate
      || quote.rawPrice > parent.rawPrice || quote.baselineHighPrice > parent.baselineHighPrice
      || quote.baselineLowPrice > parent.baselineLowPrice) throw invalid();
    if (quote.rawPrice === parent.rawPrice && (quote.baselineHighPrice !== parent.baselineHighPrice
      || quote.baselineLowPrice !== parent.baselineLowPrice)) throw invalid();
    return { shopId, ...quote };
  });
  quotes.sort((a, b) => a.shopId - b.shopId);
  const winner = quotes.find(quote => quote.rawPrice === parent.rawPrice);
  if (!winner || winner.shopId !== origin.shopId) throw invalid();
  return quotes;
}

export async function loadTokyoPricingSources(
  supabase: { from: unknown },
  snapshotId: string,
  sourceIds: string[],
): Promise<Map<string, TokyoPelekaPricingSource[]>> {
  const pricing = new Map<string, TokyoPelekaPricingSource[]>();
  const ids = [...new Set(sourceIds)];
  for (let offset = 0; offset < ids.length; offset += 100) {
    const { data, error } = await (supabase.from as (table: string) => {
      select: (columns: string) => { eq: (column: string, value: string) => {
        in: (column: string, values: string[]) => PromiseLike<{ data: unknown[] | null; error: { message: string } | null }> } };
    })('tokyo_buyback_product').select('id,origins').eq('snapshot_id', snapshotId).in('id', ids.slice(offset, offset + 100));
    if (error) throw new Error(`価格ソースの取得失敗: ${error.message}`);
    for (const row of (data ?? []) as { id: string; origins: unknown }[]) {
      if (!Array.isArray(row.origins)) continue;
      const sources: TokyoPelekaPricingSource[] = [];
      for (const origin of row.origins) {
        if (!origin || typeof origin !== 'object') throw new Error(`価格ソースデータが不正です: product=${row.id}`);
        const value = origin as Record<string, unknown>;
        if (value.excluded === true) continue;
        if (!TOKYO_PRICE_SOURCES.includes(value.source as TokyoPriceSource)) {
          throw new Error(`価格ソースデータが不正です: product=${row.id}`);
        }
        const quote = pricingQuote(value, row.id);
        sources.push({ source: value.source as TokyoPriceSource, ...quote,
          ...(value.shopQuotes === undefined ? {} : { shopQuotes: blueRocketShopQuotes(value, row.id, quote) }) });
      }
      sources.sort((a, b) => TOKYO_PRICE_SOURCES.indexOf(a.source) - TOKYO_PRICE_SOURCES.indexOf(b.source));
      if (sources.length && new Set(sources.map(source => source.source)).size === sources.length) pricing.set(row.id, sources);
    }
  }
  return pricing;
}

/** 比較で外れ値として除外されたシンソク価格は使わない（価格無しと同じ扱い）。 */
export async function loadTokyoShinsokuPrices(
  supabase: { from: unknown },
  snapshotId: string,
  sourceIds: string[],
): Promise<Map<string, number>> {
  const prices = new Map<string, number>();
  const ids = [...new Set(sourceIds)];
  for (let offset = 0; offset < ids.length; offset += 100) {
    const { data, error } = await (supabase.from as (table: string) => {
      select: (columns: string) => { eq: (column: string, value: string) => {
        in: (column: string, values: string[]) => PromiseLike<{ data: unknown[] | null; error: { message: string } | null }> } };
    })('tokyo_buyback_product').select('id,origins').eq('snapshot_id', snapshotId).in('id', ids.slice(offset, offset + 100));
    if (error) throw new Error(`シンソク元価格の取得失敗: ${error.message}`);
    for (const row of (data ?? []) as { id: string; origins: unknown }[]) {
      const origin = Array.isArray(row.origins)
        ? (row.origins as Record<string, unknown>[]).find(item => item?.source === 'shinsoku') : undefined;
      if (origin && origin.excluded !== true && validSourcePrice(origin.rawPrice)) prices.set(row.id, origin.rawPrice);
    }
  }
  return prices;
}

type TokyoPelekaCatalogSnapshot = {
  runId: string;
  snapshotId: string;
  businessDate: string;
  generatedAt: string;
  revision: number;
  cards: PreparedCardRow[];
};

export async function buildCurrentTokyoPelekaCatalog(
  supabase: { rpc: unknown; from: unknown },
  runId: string,
  regeneratingPageId?: string,
) {
  const params: Record<string, unknown> = { p_run_id: runId };
  if (regeneratingPageId) params.p_regenerating_page_id = regeneratingPageId;
  const { data, error } = await (supabase.rpc as (
    name: string,
    params: Record<string, unknown>,
  ) => PromiseLike<{ data: unknown; error: { message: string } | null }>)(
    'allocate_tokyo_peleka_catalog_revision', params,
  );
  if (error || !data) throw new Error(`Pelekaカタログスナップショット取得失敗: ${error?.message ?? '該当なし'}`);
  const snapshot = data as TokyoPelekaCatalogSnapshot;
  const pricingSources = await loadTokyoPricingSources(supabase, snapshot.snapshotId,
    snapshot.cards.flatMap(card => card.source_shinsoku_id?.trim() ? [card.source_shinsoku_id.trim()] : []));
  return buildTokyoPelekaCatalog({ ...snapshot, pricingSources });
}

export async function publishTokyoPelekaCatalog(
  endpoint: string,
  token: string,
  payload: ReturnType<typeof buildTokyoPelekaCatalog>,
) {
  const response = await fetchWithRetry(endpoint, {
    method: 'POST',
    headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
    body: JSON.stringify(payload),
  });
  if (!response.ok) {
    const detail = (await response.text()).slice(0, 500);
    throw new Error(`Pelekaカタログ反映失敗: HTTP ${response.status}${detail ? ` ${detail}` : ''}`);
  }
}

export async function publishCurrentTokyoPelekaCatalog(
  supabase: Parameters<typeof buildCurrentTokyoPelekaCatalog>[0],
  runId: string,
  endpoint: string,
  token: string,
  regeneratingPageId?: string,
) {
  const payload = await buildCurrentTokyoPelekaCatalog(supabase, runId, regeneratingPageId);
  await publishTokyoPelekaCatalog(endpoint, token, payload);
  return payload;
}
