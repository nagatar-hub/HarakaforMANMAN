import type { ReportIssue } from './run-issues.js';
import { isBuiltInOrderListExclusion, postalProductIdentity } from '@haraka/shared';
import { blueRocketModelNumber } from './blue-rocket.js';
import { fetchMetadataAccessToken } from './cloud-run.js';
import { fetchWithRetry } from './fetch-with-retry.js';
import { parseCsv } from './public-csv-sheet.js';

const SHEET_ID = '1you9cwtDUuNSu4QHuwMK-4vZP_4V-3mWW7uJvKFa31s';
// Without headers=1, gviz can infer numeric columns and discard their text headers.
export const EXTORECA_BOX_SHEET_URL =
  `https://docs.google.com/spreadsheets/d/${SHEET_ID}/gviz/tq?tqx=out:csv&gid=0&headers=1`;
export const EXTORECA_PSA_SHEET_URL =
  `https://docs.google.com/spreadsheets/d/${SHEET_ID}/gviz/tq?tqx=out:csv&gid=1475300317&headers=1`;

export type ExtorecaRow = {
  id: string;
  name: string;
  modelNumber: string | null;
  price: number;
  productType: 'BOX' | 'PSA10';
};

const requiredHeaders = ['商品名', 'レアリティ', '識別番号', '希望卸金額(エクス)'] as const;
// Optional: rows the buyer is not ordering (希望個数 0) legitimately carry no price.
const QUANTITY_HEADER = '希望個数';
const header = (value: string) => value.replace(/^\uFEFF/, '').normalize('NFKC').replace(/\s+/g, '').trim();

type SheetSchema = { row: number; columns: Record<(typeof requiredHeaders)[number], number>; quantity: number | null };

function schema(rows: string[][]): SheetSchema {
  const matches = rows.flatMap((values, row) => {
    const normalized = values.map(header);
    return requiredHeaders.every(name => normalized.includes(name)) ? [{ row, normalized }] : [];
  });
  if (matches.length !== 1) throw new Error(`エクストレカ買取表のヘッダーが${matches.length ? '曖昧です' : '見つかりません'}`);
  const columns = {} as Record<(typeof requiredHeaders)[number], number>;
  for (const name of requiredHeaders) {
    const indexes = matches[0].normalized.flatMap((value, index) => value === name ? [index] : []);
    if (indexes.length !== 1) throw new Error(`エクストレカ買取表の「${name}」列が曖昧です`);
    columns[name] = indexes[0];
  }
  const quantityIndexes = matches[0].normalized.flatMap((value, index) => value === QUANTITY_HEADER ? [index] : []);
  return { row: matches[0].row, columns, quantity: quantityIndexes.length === 1 ? quantityIndexes[0] : null };
}

const isBlank = (value: string | undefined) => (value ?? '').normalize('NFKC').trim() === '';
const isZeroQuantity = (value: string | undefined) => /^0+$/.test((value ?? '').normalize('NFKC').trim());

/**
 * The Extoreca PSA sheet writes identifiers with a leading set code ("SM12a 188/173", "XY-P 294/XY-P",
 * "SM-P 288"). Catalog model numbers carry only "number/set", so drop the set prefix and, for bare promo
 * numbers, append the promo code. Anything else must already be a catalog model number.
 */
export function extorecaPsaModelNumber(value: string): string | null {
  const text = value.normalize('NFKC').trim().replace(/\s+/g, ' ');
  const promo = /^([A-Za-z]+-P) (\d{1,3})$/.exec(text);
  if (promo) return blueRocketModelNumber(`${promo[2].padStart(3, '0')}/${promo[1]}`);
  // RGB-colour Mew promos ("M6a R/RGB") have no card number; the colour letter is the variant.
  const rgb = /^[^\s/]+ ([RGB]\/RGB)$/i.exec(text);
  if (rgb) return rgb[1].toUpperCase();
  const prefixed = /^[^\s/]+ (\d{2,3}\/[A-Za-z0-9-]+)$/.exec(text);
  return blueRocketModelNumber(prefixed ? prefixed[1] : text);
}

export function parseExtorecaSheet(csv: string, productType: 'BOX' | 'PSA10', report?: ReportIssue): ExtorecaRow[] {
  const rows = parseCsv(csv);
  const { row: headerRow, columns, quantity } = schema(rows);
  const unique = new Map<string, ExtorecaRow | null>();
  rows.slice(headerRow + 1).forEach((values, index) => {
    const name = (values[columns['商品名']] ?? '').normalize('NFKC').trim();
    const price = Number((values[columns['希望卸金額(エクス)']] ?? '').normalize('NFKC').replace(/[,¥￥円\s]/g, ''));
    const modelNumber = productType === 'PSA10'
      ? extorecaPsaModelNumber(values[columns['識別番号']] ?? '')
      : null;
    if (!name || /^例(?:\)|:|\/)/.test(name) || /^※|^注意[:：]?/.test(name) || isBuiltInOrderListExclusion(name)) return;
    // Not being ordered: no price is expected, so this is not a data error.
    if (quantity !== null && isBlank(values[columns['希望卸金額(エクス)']]) && isZeroQuantity(values[quantity])) return;
    if (!Number.isSafeInteger(price) || price <= 0 || price > 100_000_000
      || (productType === 'PSA10' && !modelNumber)) {
      report?.('データ修正', 'エクストレカ ' + (headerRow + index + 2) + '行目 ' + name, '希望卸金額・識別番号を確認してください');
      return;
    }
    const identity = postalProductIdentity({ franchise: 'Pokemon', name, modelNumber, productType });
    const current = unique.get(identity);
    const parsed = {
      id: `sheet:${productType.toLowerCase()}:${headerRow + index + 2}`,
      name, modelNumber, price, productType,
    };
    if (current === undefined) unique.set(identity, parsed);
    else if (current?.price !== price) {
      report?.('データ修正', 'エクストレカ ' + name, '重複行の価格が一致しません');
      unique.set(identity, null);
    }
  });
  return [...unique.values()].filter((row): row is ExtorecaRow => row !== null);
}

type LineupCard = { franchise: string; name: string; modelNumber: string | null; productType: 'PSA10' | 'BOX' };

const compactName = (value: string) => value.normalize('NFKC').toLowerCase().replace(/[\s　]+/g, '');
// Edition words mark a different product that can share the catalog model number (error, foreign-language prints).
const EDITION_MARKER = /版|edition/i;

/**
 * Extoreca decorates names ("マリオピカチュウ: プロモ[XY-P 294/XY-P]", "ブラッキーV SR: SA"), so an exact name+model
 * match is rare. Adopt the lineup card when the model matches and one name contains the other, as long as exactly
 * one lineup product qualifies and Extoreca does not name an edition the lineup card lacks.
 */
function lineupNameFor(row: ExtorecaRow, sameModel: LineupCard[]): string | null {
  const name = compactName(row.name);
  const matches = new Map<string, string>();
  for (const card of sameModel) {
    const lineupName = compactName(card.name);
    if (!lineupName || !(name.includes(lineupName) || lineupName.includes(name))) continue;
    if (EDITION_MARKER.test(row.name) && !EDITION_MARKER.test(card.name)) continue;
    matches.set(postalProductIdentity(card), card.name);
  }
  return matches.size === 1 ? [...matches.values()][0] : null;
}

export function extorecaPsaCandidates(rows: ExtorecaRow[], lineup: LineupCard[]) {
  const psa = lineup.filter(card => card.franchise === 'Pokemon' && card.productType === 'PSA10' && card.modelNumber);
  const identities = new Set(psa.map(card => postalProductIdentity(card)));
  const model = (value: string) => value.normalize('NFKC').toLowerCase().replace(/\s+/g, '');
  const byModel = new Map<string, LineupCard[]>();
  for (const card of psa) byModel.set(model(card.modelNumber!), [...(byModel.get(model(card.modelNumber!)) ?? []), card]);
  const used: ExtorecaRow[] = [];
  const skipped: Pick<ExtorecaRow, 'name' | 'modelNumber' | 'price'>[] = [];
  for (const row of rows) {
    const identity = postalProductIdentity({ franchise: 'Pokemon', name: row.name,
      modelNumber: row.modelNumber, productType: 'PSA10' });
    const sameModel = byModel.get(model(row.modelNumber!));
    if (identities.has(identity) || !sameModel) { used.push(row); continue; }
    const lineupName = lineupNameFor(row, sameModel);
    if (lineupName) used.push({ ...row, name: lineupName });
    else skipped.push({ name: row.name, modelNumber: row.modelNumber, price: row.price });
  }
  return { used, skipped };
}

async function fetchSheet(url: string, productType: 'BOX' | 'PSA10', isDefault = false, report?: ReportIssue): Promise<ExtorecaRow[]> {
  let response = await fetchWithRetry(url, { method: 'GET' }, { timeoutMs: 30_000 });
  if (isDefault && (response.status === 401 || response.status === 403)) {
    const token = await fetchMetadataAccessToken();
    response = await fetchWithRetry(url, {
      method: 'GET', headers: { Authorization: `Bearer ${token}` }, redirect: 'error',
    }, { timeoutMs: 30_000 });
  }
  if (!response.ok) throw new Error(`エクストレカ${productType}表の取得失敗: HTTP ${response.status}`);
  const rows = parseExtorecaSheet(await response.text(), productType, report);
  if (productType === 'BOX' && !rows.length) throw new Error('エクストレカBOX表に価格行がありません');
  return rows;
}

export const fetchExtorecaBoxSheet = (url = EXTORECA_BOX_SHEET_URL, report?: ReportIssue) =>
  fetchSheet(url, 'BOX', url === EXTORECA_BOX_SHEET_URL, report);
export const fetchExtorecaPsaSheet = (url = EXTORECA_PSA_SHEET_URL, report?: ReportIssue) =>
  fetchSheet(url, 'PSA10', url === EXTORECA_PSA_SHEET_URL, report);
