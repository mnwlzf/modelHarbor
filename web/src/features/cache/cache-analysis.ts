import type { CacheStats, CacheHour } from '../../api/types';

export type CacheDimension = 'model' | 'site' | 'account' | 'token' | 'key';
export type CachePart = { dim: CacheDimension; value: string | number; label: string };
const counts = [
  'matched',
  'unpriced',
  'pending',
  'unknown',
  'notApplicable',
  'unreported',
  'input',
  'output',
  'cacheRead',
  'cacheCreation',
  'prompt',
  'savingsRows',
] as const;
const money = [
  'netSavedUsd',
  'cacheCostUsd',
  'cacheReadCostUsd',
  'cacheCreationCostUsd',
  'inputCostUsd',
  'outputCostUsd',
  'grossSavedUsd',
  'writePremiumUsd',
  'listedCostUsd',
] as const;
export const cacheMetrics = [
  'rate',
  'netSavedUsd',
  'cacheCostUsd',
  'prompt',
  'cacheRead',
  'input',
  'cacheCreation',
  'output',
  'settled',
  'pending',
  'unknown',
  'savingsRows',
  'coverage',
  'cacheReadCostUsd',
  'cacheCreationCostUsd',
  'inputCostUsd',
  'outputCostUsd',
  'grossSavedUsd',
  'writePremiumUsd',
] as const;
export type CacheMetric = (typeof cacheMetrics)[number];

// FR-BILL-031: align decimal strings at their maximum scale; preserve null and negative savings.
export function addCosts(values: (string | null)[]) {
  let sum = 0n,
    scale = -1;
  for (const value of values) {
    if (value == null) continue;
    const [whole, fraction = ''] = value.split('.');
    if (fraction.length > scale) {
      if (scale >= 0) sum *= 10n ** BigInt(fraction.length - scale);
      scale = fraction.length;
    }
    sum += BigInt(whole + fraction.padEnd(scale, '0'));
  }
  if (scale < 0) return null;
  if (!scale) return sum.toString();
  const digits = (sum < 0n ? -sum : sum).toString().padStart(scale + 1, '0');
  return (sum < 0n ? '-' : '') + digits.slice(0, -scale) + '.' + digits.slice(-scale);
}
export function sumCache(rows: CacheStats[]): CacheStats {
  const out = {} as CacheStats;
  for (const k of counts) out[k] = rows.reduce((n, r) => n + r[k], 0);
  for (const k of money) out[k] = addCosts(rows.map((r) => r[k]));
  return out;
}
export function cachePart(row: CacheHour, dim: CacheDimension): CachePart {
  if (dim === 'model') return { dim, value: row.model, label: row.model };
  const value = row[`${dim}Id`];
  return { dim, value, label: row[`${dim}Name`] || (value ? `#${value}` : '—') };
}
export function groupCacheRows(rows: CacheHour[], dims: CacheDimension[], path: CachePart[] = []) {
  const groups = new Map<string, { id: string; parts: CachePart[]; rows: CacheHour[] }>();
  for (const row of rows) {
    if (!path.every((p) => cachePart(row, p.dim).value === p.value)) continue;
    const parts = dims.map((dim) => cachePart(row, dim));
    const id = JSON.stringify(parts.map((p) => [p.dim, p.value]));
    const group = groups.get(id) ?? { id, parts, rows: [] as CacheHour[] };
    group.rows.push(row);
    groups.set(id, group);
  }
  return Array.from(groups.values(), (g) => ({ ...g, stats: sumCache(g.rows) }));
}
export const cacheHourKey = (r: CacheHour) => `${r.day}T${String(r.hour).padStart(2, '0')}`;
export function cacheTimeline(rows: CacheHour[], axis: string[]) {
  const groups = new Map<string, CacheHour[]>();
  for (const row of rows) {
    const k = axis[0]?.includes('T') ? cacheHourKey(row) : row.day;
    const list = groups.get(k) ?? [];
    list.push(row);
    groups.set(k, list);
  }
  return axis.map((k) => (groups.has(k) ? sumCache(groups.get(k)!) : null));
}
const percent = (a: number, b: number) => (b > 0 ? Number((BigInt(a) * 10000n) / BigInt(b)) / 100 : null);
// Only SVG geometry receives approximate coordinates. Labels/exports always use original decimals.
export function cacheValue(s: CacheStats, k: CacheMetric): number | null {
  const n = s.matched + s.unpriced;
  if (k === 'rate') return percent(s.cacheRead, s.prompt);
  if (k === 'coverage') return percent(s.matched, n + s.pending + s.unknown);
  if (k === 'settled') return n;
  const value = s[k];
  if (
    ['input', 'cacheRead', 'cacheCreation', 'prompt', 'output'].includes(k) &&
    (!n || (!value && s.unreported && k !== 'output'))
  )
    return null;
  return typeof value === 'string' ? Number(value) : value;
}
export function cacheFormat(s: CacheStats, k: CacheMetric, locale: string) {
  if (k === 'settled' || k === 'coverage' || k === 'rate') {
    const n = cacheValue(s, k);
    return n == null
      ? '—'
      : k === 'settled'
        ? n.toLocaleString(locale)
        : `${n.toLocaleString(locale, { maximumFractionDigits: 2 })}%`;
  }
  const raw = s[k];
  if (typeof raw === 'string') {
    const [whole, frac = ''] = raw.replace(/^-/, '').split('.');
    const precision = whole === '0' && !/[1-9]/.test(frac.slice(0, 2)) && /[1-9]/.test(frac) ? 6 : 2;
    const cents = BigInt(whole + frac.padEnd(precision + 1, '0').slice(0, precision + 1));
    const digits = ((cents + 5n) / 10n).toString().padStart(precision + 1, '0');
    const sign = raw.startsWith('-') ? '−' : '';
    if (precision === 6 && !/[1-9]/.test(digits)) return sign + '<$0.000001';
    return `${sign}$${BigInt(digits.slice(0, -precision)).toLocaleString(locale)}.${digits.slice(-precision)}`;
  }
  return cacheValue(s, k)?.toLocaleString(locale) ?? '—';
}
