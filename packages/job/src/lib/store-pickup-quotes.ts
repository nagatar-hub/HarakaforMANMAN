import { postalProductIdentity, tokyoBoxAliasName, type Franchise, type PreparedCardRow } from '@haraka/shared';
import { checkerShopTimestamp, fetchCheckerShopPayload } from './kaitori-checker-shops.js';
import { getSecret } from './secret-manager.js';
import { verifiedPsaArtwork } from './kecak-checker-psa-artwork.js';

// Checker shop directory: 47 = トレカ満満 秋葉原, 43 = トレカ満満【郵送買取】,
// 38 = オリパーク秋葉原店. The fixed list contains only competing shop boards.
const tokyoStoreId = 47;
const checkerShops = [22, 8, 14, 3, 13, 2, 21, 39, 4, 11, 51, 73, 16, 25, 46, 38];
const franchises: Record<string, Franchise> = { '1': 'Pokemon', '2': 'ONE PIECE', '3': 'YU-GI-OH!', '4': 'WEISS SCHWARZ', '5': 'DRAGON BALL' };
const gameNames: Record<string, Franchise> = { pokemon: 'Pokemon', onepiece: 'ONE PIECE', yugioh: 'YU-GI-OH!', weiss: 'WEISS SCHWARZ', dragonball: 'DRAGON BALL' };
const blueStores = { akihabara: 11, laox: 51, suehirocho: 73 } as const;
type Row = Record<string, unknown>;
export type StoreQuote = {
  franchise: Franchise; grade: string; name: string; number: string; variant?: string;
  outlet: string; product: string; price: number; updatedAt: string; source: string; official?: boolean; boardDateOnly?: boolean;
  editionId?: number;
};
function record(v: unknown): Row {
  if (!v || typeof v !== 'object' || Array.isArray(v)) throw Error('店舗価格APIの形式が変わりました');
  return v as Row;
}
function rows(v: unknown): Row[] {
  if (!Array.isArray(v)) throw Error('店舗価格APIの商品配列がありません');
  return v.map(record);
}
const clean = (s: unknown) => String(s ?? '').normalize('NFKC').toLowerCase().replace(/\s+/g, '').replace(/[‐−]/g, '-');
const tokyoDay = (ms: number) => new Date(ms + 9 * 3600_000).toISOString().slice(0, 10);
function amount(v: unknown) {
  if (typeof v !== 'number' && typeof v !== 'string') return 0;
  const n = Number(v);
  return Number.isSafeInteger(n) && n > 0 ? n : 0;
}
function quoteTimestamp(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const timestamp = value.trim();
  const match = /^(\d{4}-\d{2}-\d{2})[ T](?:[01]\d|2[0-3]):[0-5]\d:[0-5]\d(?:\.\d+)?(?:Z|[+-]\d{2}:?\d{2})?$/i.exec(timestamp);
  if (!match) return null;
  const day = Date.parse(match[1] + 'T00:00:00Z');
  if (!Number.isFinite(day) || new Date(day).toISOString().slice(0, 10) !== match[1]) return null;
  return checkerShopTimestamp(timestamp);
}
export function isRecentQuote(iso: string, checkedAt: string) {
  const timestamp = quoteTimestamp(iso);
  if (!timestamp) return false;
  const now = Date.parse(checkedAt), updated = Date.parse(timestamp);
  return Number.isFinite(now) && Number.isFinite(updated) && updated <= now && tokyoDay(updated) >= tokyoDay(now - 86400_000);
}
function printedNumber(franchise: string, value: string) {
  const number = clean(value);
  // KECAK appends its artwork class to some ONE PIECE numbers. This broader
  // index is only used to locate candidates. Unverified suffixes must still agree.
  if (franchise === 'ONE PIECE') return number.replace(/^((?:op|eb|prb|st)\d{2}-\d{3})-[mp]$/, '$1');
  if (franchise === 'YU-GI-OH!') return number.replace(/^([a-z]+)-(\d{2,3})$/, '$1$2');
  return number;
}
function identity(franchise: string, grade: string, name: string, number: string) {
  if (grade === 'BOX' || grade === '未開封BOX') {
    const box = { franchise, productType: 'BOX' as const, name };
    return name.trim() ? postalProductIdentity({ ...box, name: tokyoBoxAliasName(box), modelNumber: null }) : '';
  }
  if (grade !== 'PSA10' || !/\d/.test(number)) return '';
  return JSON.stringify([franchise, grade, printedNumber(franchise, number)]);
}
type Candidate = Pick<PreparedCardRow, 'franchise' | 'grade' | 'card_name' | 'list_no'>
  & Partial<Pick<PreparedCardRow, 'excel_product_id' | 'rarity'>> & { origins?: unknown };

// Tokyo snapshot IDs record product, condition and edition. A conflicting
// reviewed KECAK mapping or malformed snapshot must never fall back to a name.
function checkerIdentity(card: Candidate): { product: number; edition: number } | undefined | null {
  const origins = Array.isArray(card.origins) ? card.origins : [];
  const ids = new Map<string, { product: number; edition: number }>();
  const condition = card.grade === 'PSA10' ? 1 : 2;
  const kecakKeys = condition === 1 && card.excel_product_id ? [card.excel_product_id] : [];
  for (const origin of origins) {
    if (!origin || typeof origin !== 'object') continue;
    if (condition === 1 && origin.source === 'kecak' && typeof origin.id === 'string') kecakKeys.push(origin.id);
    if (origin.source !== 'blue_rocket') continue;
    const id = /^(\d+):([12]):(\d+)$/.exec(String(origin.id));
    if (!id || Number(id[2]) !== condition || origin.conditionId !== condition ||
        Number(id[1]) !== origin.sourceProductId || !Number.isSafeInteger(origin.sourceProductId) ||
        origin.sourceProductId < 1 || !Number.isSafeInteger(Number(id[3]))) return null;
    ids.set(id[1] + ':' + id[3], { product: origin.sourceProductId, edition: Number(id[3]) });
  }
  for (const key of kecakKeys) {
    const product = verifiedPsaArtwork.get(key);
    if (product !== undefined) ids.set(product + ':0', { product, edition: 0 });
  }
  return ids.size > 1 ? null : ids.values().next().value;
}

function editionTags(value: string) {
  const tags = value.normalize('NFKC').toLowerCase().trim().split(/[\s/]+/);
  return tags.every(tag => ['30th','25th','sar仕様','復刻版','グレート'].includes(tag))
    ? tags.sort().join('/') : undefined;
}
function matchesPsa(card: Candidate, quote: StoreQuote, verifiedId: number | undefined) {
  if (/未開封/.test(quote.name + (quote.variant ?? '')) && !card.card_name.includes('未開封')) return false;
  if (verifiedId !== undefined && !quote.official && /^checker\/\d+$/.test(quote.outlet)) {
    return quote.product === String(verifiedId);
  }
  if (card.franchise === 'ONE PIECE' && clean(card.list_no) !== clean(quote.number)) return false;
  const own = clean(card.card_name), name = clean(quote.name), variant = clean(quote.variant);
  if (card.franchise === 'ONE PIECE' && /\((manga|parallel)\)/i.test(card.rarity ?? '') && !variant) return false;
  // These KECAK rarities identify an artwork, even when omitted from the name.
  const rarity = clean(card.rarity);
  if (own === name && ['マスターボールミラー','sa'].includes(rarity)) return variant === rarity;
  if (own === (variant ? name + '(' + variant + ')' : name) ||
      (own === name && variant && name.includes(variant))) return true;
  const qualified = /^(.+)\(([^()]+)\)$/.exec(card.card_name.normalize('NFKC'));
  if (!qualified || clean(qualified[1]) !== name) return false;
  const ownTags = editionTags(qualified[2]);
  return ownTags !== undefined && ownTags === editionTags(quote.variant ?? '');
}
export function indexStoreQuotes(quotes: StoreQuote[], checkedAt: string) {
  const index = new Map<string, StoreQuote[]>();
  const boxesByProduct = new Map<string, StoreQuote[]>();
  for (const q of quotes) {
    const key = identity(q.franchise, q.grade, q.name, q.number);
    if (!key || q.outlet === 'checker/' + tokyoStoreId || !isRecentQuote(q.updatedAt, checkedAt)) continue;
    const list = index.get(key) ?? [];
    list.push(q);
    index.set(key, list);
    if (q.grade === 'BOX' && !q.official) {
      const productKey = JSON.stringify([q.franchise, q.product, q.editionId ?? 0]);
      const sameBox = boxesByProduct.get(productKey) ?? [];
      sameBox.push(q);
      boxesByProduct.set(productKey, sameBox);
    }
  }
  return (card: Candidate): StoreQuote[] => {
    const key = identity(card.franchise, card.grade ?? '', card.card_name, card.list_no ?? '');
    const perOutlet = new Map<string, StoreQuote[]>();
    const ownName = clean(card.card_name);
    const verified = checkerIdentity(card);
    if (verified === null) return [];
    const verifiedId = verified?.product;
    const candidates = new Set(index.get(key));
    if (verified && (card.grade === 'BOX' || card.grade === '未開封BOX')) {
      const productKey = JSON.stringify([card.franchise, String(verified.product), verified.edition]);
      for (const q of boxesByProduct.get(productKey) ?? []) candidates.add(q);
    }
    for (const q of candidates) {
      if ((q.editionId ?? 0) !== (verified?.edition ?? 0)) continue;
      if (verified && !q.official && q.product !== String(verified.product)) continue;
      const variant = clean(q.variant);
      if (q.grade === 'BOX' && !verified && variant && !ownName.includes(variant)) continue;
      if (q.grade !== 'BOX' && !matchesPsa(card, q, verifiedId)) continue;
      const list = perOutlet.get(q.outlet) ?? [];
      list.push(q);
      perOutlet.set(q.outlet, list);
    }
    // A plain label shared by different Checker products is ambiguous even
    // when the conflicting IDs appear at different branches.
    if (!verified && new Set([...perOutlet.values()].flat().filter(q => !q.official).map(q => q.product)).size > 1) return [];
    const offers: StoreQuote[] = [];
    for (const list of perOutlet.values()) {
      const official = list.filter(q => q.official);
      const active = official.length ? official : list;
      if (new Set(active.map(q => q.product)).size > 1) continue;
      const newest = active.reduce((a,b) => Date.parse(a.updatedAt) >= Date.parse(b.updatedAt) ? a : b);
      const prices = new Set(active.filter(q => Date.parse(q.updatedAt) === Date.parse(newest.updatedAt)).map(q => q.price));
      if (prices.size !== 1 || newest.price <= 0) continue;
      const genericOfficial = verifiedId !== undefined && newest.official && !newest.variant &&
        clean(newest.name) === ownName && !/[（(【\[]/.test(newest.name);
      if (newest.boardDateOnly || genericOfficial) {
        // Corroborate board dates and abbreviated official names with a recent
        // record for the same branch, artwork and price.
        const checker = list.filter(q => !q.official).sort((a,b) => Date.parse(b.updatedAt) - Date.parse(a.updatedAt));
        if (!checker.length || new Set(checker.map(q=>q.product)).size !== 1 ||
            checker.some(q => Date.parse(q.updatedAt) === Date.parse(checker[0].updatedAt) && q.price !== newest.price)) continue;
        offers.push({...newest, updatedAt:checker[0].updatedAt});
      } else offers.push(newest);
    }
    return offers.sort((a,b) => b.price - a.price);
  };
}
export function checkerQuotes(shopId: number, payload: unknown): StoreQuote[] {
  const shop = record(payload);
  if (Number(shop.id) !== shopId || Number(shop.store_buy) !== 1) throw Error('比較先の店頭区分が一致しません: ' + shopId);
  const shopName = clean(shop.name);
  if (!shopName) throw Error('比較先の店名を確認できません: ' + shopId);
  if (shopId === tokyoStoreId || /(?:満[満々]|manman).*(?:東京|秋葉原|tokyo|akihabara)|(?:東京|秋葉原|tokyo|akihabara).*(?:満[満々]|manman)/.test(shopName)) return [];
  return rows(shop.products).flatMap(r => {
    const franchise = franchises[String(r.category_id)];
    const grade = { '1': 'PSA10', '2': 'BOX' }[String(r.condition_id)];
    const updatedAt = quoteTimestamp(r.price_updated_at);
    const editionId = Number(r.edition_id ?? 0);
    if (!franchise || !grade || !Number.isSafeInteger(editionId) || editionId < 0 || !updatedAt || !r.name || !amount(r.product_id)) return [];
    const variant = [r.holo_type,r.aspect].filter(Boolean).join(' ') ||
      (grade === 'PSA10' && franchise === 'ONE PIECE' && /\/P(?:\/|$)/i.test(String(r.rarity)) ? 'レアリティ:' + r.rarity : '');
    return [{franchise, grade, name: String(r.name), number: String(r.model_number ?? ''), variant, editionId,
      outlet: 'checker/' + shopId, product: String(r.product_id), price: [false,0,'0'].includes(r.ask_flag as never) ? amount(r.buy_price) : 0,
      updatedAt, source: 'https://kaitori-checker.com/shops/' + shopId }];
  });
}
async function getResponse(url: string) {
  const response = await fetch(url, { signal: AbortSignal.timeout(15000), headers: {'Cache-Control':'no-cache'} });
  if (!response.ok) throw Error(new URL(url).hostname + ' HTTP ' + response.status);
  return response;
}
async function officialBlue(store: keyof typeof blueStores): Promise<StoreQuote[]> {
  const source = 'https://bluerocket-kaitori.xvps.jp/lottery/api/prices?store=' + store;
  const board = record(await (await getResponse(source)).json());
  if (board.storeId !== store || !/^\d{4}-\d{2}-\d{2}$/.test(String(board.businessDate))) throw Error('Blue Rocket 店頭表の識別に失敗');
  const updatedAt = new Date(board.businessDate + 'T00:00:00+09:00').toISOString();
  return rows(board.items).flatMap(r => {
    const franchise = gameNames[String(r.genre)];
    const grade = String(r.gradeLabel) === 'PSA10' || /^PSA10\s/.test(String(r.name)) ? 'PSA10' : r.kind === 'sealed' && /BOX/i.test(String(r.name)) ? 'BOX' : '';
    if (!grade || !franchise || !r.productId) return [];
    const name = String(r.name).replace(/^PSA10\s+/, '').split('[')[0].trim();
    return [{franchise, grade, name, number: String(r.cardNumber ?? ''), outlet: 'checker/' + blueStores[store], product: String(r.productId),
      price: r.status === 'available' && r.remainingQty !== 0 ? amount(r.price) : 0, source, updatedAt, official: true, boardDateOnly:true}];
  });
}
async function officialBirth(): Promise<StoreQuote[]> {
  const root = 'https://toreca-birth.com/api/';
  const [data,titles] = await Promise.all(['products','titles'].map(async p => (await getResponse(root + p)).json()));
  const games = new Set(rows(titles).filter(r => r.conditionGroup === 'psa10' && r.storeEnabled === true).map(r => r.game));
  return rows(record(data).products).flatMap(r => {
    const franchise = gameNames[String(r.game)];
    const updatedAt = quoteTimestamp(r.priceUpdatedAt);
    if (!franchise || !r.id || !updatedAt || r.condition !== 'PSA10' || !games.has(r.game)) return [];
    const name = String(r.name).replace(String(r.code ?? ''), '').replace(/\[\s*\]/g,'').replace(/\s+'-\s*$/, '').trim();
    return [{franchise, grade: 'PSA10', name, number: String(r.code ?? ''), outlet: 'checker/4', product: String(r.id), official: true,
      price: r.active === true && r.recruitLimit !== 0 ? amount(r.storePrice) : 0, updatedAt, source: root + 'products'}];
  });
}
async function officialUsagi(): Promise<StoreQuote[]> {
  // Usagi issues new links from its public account. Only the shop's own dated
  // portal response supplies prices; a social post is never a price record.
  const html = await (await getResponse('https://www.teapawt.org/usagicardsalon')).text();
  if (!html.includes('timeline-item')) throw Error('ウサギカードサロンの公式投稿を確認できません');
  const ids = new Set([...html.matchAll(/https:\/\/buyback-portal\.com\/p\/([A-Za-z0-9_-]{32})/g)].map(m => m[1]));
  const offers: StoreQuote[] = [];
  for (const id of ids) {
    const source = 'https://buyback-portal.com/public/api/changes/' + id;
    const response = await fetch(source, {signal: AbortSignal.timeout(15000), headers: {'Cache-Control':'no-cache'}});
    if (response.status === 404 || response.status === 410) continue;
    if (!response.ok) throw Error('ウサギカードサロン HTTP ' + response.status);
    const board = record(await response.json());
    if (board.store_name !== 'Usagi Card Salon' || board.state !== 'ok' || board.unconfirmed !== false) continue;
    const updatedAt = quoteTimestamp(board.generated_at);
    if (!updatedAt || tokyoDay(Date.parse(updatedAt)) !== board.date) continue;
    for (const group of ['added','changed','closed','to_ask']) {
      for (const r of rows(board[group])) {
        const folder = /\/images\/([a-z]+)\//.exec(String(r.image_url))?.[1];
        const franchise = folder && gameNames[folder];
        if (!franchise || !r.name || r.grade !== 'PSA10') continue;
        offers.push({franchise, grade:'PSA10', name:String(r.name), number:String(r.product_code ?? ''), product:String(r.image_url),
          outlet:'usagi', price: group === 'closed' || group === 'to_ask' ? 0 : amount(r.unit), updatedAt, source, official:true});
      }
    }
  }
  return offers;
}
export async function fetchStorePickupQuotes() {
  const secret = process.env.KAITORI_CHECKER_APP_SECRET?.trim() || (await getSecret('kaitori-checker-app-secret')).trim();
  if (!secret) throw Error('買取チェッカーの認証設定がありません');
  const fromChecker = async () => {
    const offers: StoreQuote[] = [];
    for (const id of checkerShops) offers.push(...checkerQuotes(id, await fetchCheckerShopPayload(id, secret)));
    return offers;
  };
  // The public timeline only discovers supplemental boards. If discovery or
  // a board fails, discard that outlet's entire batch, including partial data.
  const usagi = officialUsagi().catch((error: unknown): StoreQuote[] => {
    console.warn('[store-pickup] ウサギカードサロンの参考価格を取得できないため、他の照合先で続行します', String(error));
    return [];
  });
  const groups = await Promise.all([fromChecker(), usagi, officialBirth(), ...Object.keys(blueStores).map(store => officialBlue(store as keyof typeof blueStores))]);
  return { checkedAt: new Date().toISOString(), quotes: groups.flat(), counts: groups.map(g => g.length) };
}
