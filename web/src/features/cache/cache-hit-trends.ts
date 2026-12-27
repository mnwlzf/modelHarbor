import type { CacheHour } from '../../api/types.ts';
import { cachePart, sumCache, type CacheDimension, type CachePart } from './cache-analysis.ts';

// FR-UI-047: drill follows billing-hour rows; no exchange rate or browser clock enters the series.
export type CacheHitLevel = 'site' | 'account' | 'key';
export type CacheHitSelection = Partial<Record<CacheHitLevel, CachePart>>;
export type CacheHitMode = 'active' | 'continuous' | 'daily';
export type CacheHitAxis = { key: string; label: string };
const palette = ['chart-1', 'chart-2', 'chart-3', 'chart-4', 'chart-5', 'status-info', 'status-success', 'status-warning', 'text-secondary'];
export const cacheHitLevels: readonly CacheHitLevel[] = ['site', 'account', 'key'];

export const cacheHitLabel = (part: CachePart) =>
  part.label || (part.dim === 'model' || typeof part.value === 'string' ? '—' : `#${part.value}`);

/** Stable colors: the rank stays attached to an item when other series are paged out. */
export function cacheHitColor(index: number): string {
  const hue = palette[index % palette.length];
  return index < palette.length
    ? `var(--mh-${hue})`
    : `color-mix(in srgb, var(--mh-${hue}) ${[60, 73, 86, 96][Math.floor(index / palette.length) % 4]}%, var(--mh-${palette[0]}))`;
}

export function cacheHitPath(filters: CacheHitSelection): CachePart[] {
  return cacheHitLevels.flatMap((level) => (filters[level] ? [filters[level]] : []));
}

export function cacheHitAt(rows: CacheHour[], filters: CacheHitSelection): CacheHour[] {
  const active = cacheHitLevels.flatMap((level) => (filters[level] ? [filters[level]] : []));
  return rows.filter((row) => active.every((part) => cachePart(row, part.dim).value === part.value));
}

export function cacheHitSeries(rows: CacheHour[], dim: CacheDimension): CachePart[] {
  const unique: CachePart[] = [];
  for (const row of rows) {
    const part = cachePart(row, dim);
    if ((typeof part.value === 'number' && part.value <= 0) || part.value === '') continue;
    if (!unique.some((other) => other.value === part.value)) unique.push(part);
  }
  return unique.sort((a, b) => {
    if (typeof a.value === 'number' && typeof b.value === 'number') return a.value - b.value;
    if (typeof a.value === 'number') return -1;
    if (typeof b.value === 'number') return 1;
    return a.value < b.value ? -1 : a.value > b.value ? 1 : 0;
  });
}

export const cacheHitSlot = (row: CacheHour) => `${row.day}T${String(row.hour).padStart(2, '0')}`;
export function cacheHitAxis(days: string[], rows: CacheHour[], mode: CacheHitMode): CacheHitAxis[] {
  const occupied = new Set(rows.map(cacheHitSlot));
  const reported = [...new Set(rows.filter((row) => row.matched + row.unpriced > 0).map(cacheHitSlot))].sort();
  const first = reported[0];
  const last = reported.at(-1);
  if (mode === 'daily') return days.map((key) => ({ key, label: key.slice(5) }));
  if (mode === 'active' && !reported.length) return [];
  return days.flatMap((day) => Array.from({ length: 24 }, (_, hour) => {
    const key = `${day}T${String(hour).padStart(2, '0')}`;
    const wanted = occupied.has(key) || (mode !== 'active' && first !== undefined && last !== undefined && key >= first && key <= last);
    return wanted ? [{ key, label: `${day.slice(5)} ${String(hour).padStart(2, '0')}:00` }] : [];
  })).flat();
}

export function cacheHitRate(rows: CacheHour[]): number | null {
  const stats = sumCache(rows);
  return stats.prompt > 0 && stats.matched + stats.unpriced > 0
    ? Number(BigInt(stats.cacheRead) * 10000n / BigInt(stats.prompt)) / 100
    : null;
}
export function cacheHitRateText(rows: CacheHour[], locale: string): string {
  const value = cacheHitRate(rows);
  return value === null ? '—' : `${value.toLocaleString(locale, { maximumFractionDigits: 2 })}%`;
}

export type CacheHitModel = {
  dimension: CacheDimension;
  selection: CacheHitSelection;
  scoped: CacheHour[];
  axis: CacheHitAxis[];
  series: CachePart[];
  lines: { key: string; label: string; color: string; summary: string }[];
  points: { label: string; values: Record<string, number | null>; display: Record<string, string>; gapBefore: boolean }[];
};
export function cacheHitModel(rows: CacheHour[], filters: CacheHitSelection, days: string[], mode: CacheHitMode, locale: string): CacheHitModel {
  const selection = cacheHitRestore(rows, filters);
  const level: CacheHitLevel | undefined = cacheHitLevels.find((level) => !selection[level]);
  const dimension: CacheDimension = level ? level : 'model';
  const scoped = cacheHitAt(rows, selection);
  const models = dimension === 'model' ? cacheHitAt(rows, { site: selection.site, account: selection.account }) : scoped;
  const axis = cacheHitAxis(days, dimension === 'model' ? models : scoped, mode);
  const items = cacheHitSeries(models, dimension);
  const lines = items.map((part, i) => ({
    key: JSON.stringify(part.value), label: cacheHitLabel(part), color: cacheHitColor(i),
    summary: cacheHitRateText(scoped.filter((row) => cachePart(row, dimension).value === part.value), locale),
  }));
  const points = axis.map((bucket, i) => {
    const values: Record<string, number | null> = {};
    const display: Record<string, string> = {};
    const hourly = mode !== 'daily';
    const inBucket = scoped.filter((row) => (hourly ? cacheHitSlot(row) === bucket.key : row.day === bucket.key));
    for (const item of items) {
      const key = JSON.stringify(item.value);
      // Each line uses only its own rows; an absent model/key in this bucket is unknown.
      const value = cacheHitRate(inBucket.filter((row) => cachePart(row, dimension).value === item.value));
      values[key] = value;
      display[key] = value === null ? '—' : `${value.toLocaleString(locale, { maximumFractionDigits: 2 })}%`;
    }
    return {
      label: bucket.label, values, display,
      gapBefore: i > 0 && Date.parse(hourly ? bucket.key + ':00Z' : bucket.key) - Date.parse(hourly ? axis[i - 1].key + ':00Z' : axis[i - 1].key) > (hourly ? 3600000 : 86400000),
    };
  });
  return { dimension, selection, scoped, axis, series: items, lines, points };
}

/** Valid parents stay valid; an orphan account/key is ignored instead of silently widening the chart. */
export function cacheHitRestore<T extends CacheHitSelection>(rows: CacheHour[], requested: T): CacheHitSelection {
  const current: CacheHitSelection = {};
  const part = {
    site: requested.site ? { dim: 'site', value: requested.site.value, label: '—' } as CachePart : undefined,
    account: requested.account ? { dim: 'account', value: requested.account.value, label: '—' } as CachePart : undefined,
    key: requested.key ? { dim: 'key', value: requested.key.value, label: '—' } as CachePart : undefined,
  } as CacheHitSelection;
  for (const level of cacheHitLevels) {
    if (!part[level]) break;
    const matches = cacheHitAt(rows, cacheHitWith(current, level, requested[level]!));
    if (!matches.length) break;
    current[level] = cachePart(matches[0], level);
  }
  return current;
}

function cacheHitWith<T extends CacheHitSelection>(filters: T, level: CacheDimension, part: CachePart): T {
  return { ...filters, [level]: part };
}

/** Model is a temporary leaf scope, not a persisted site/account/key selection. */
export function cacheHitWithModel<T extends CacheHitSelection>(filters: T, model: CachePart): T & { model: CachePart } {
  return { ...filters, model };
}
