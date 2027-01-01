import type { CacheDay, CacheHour, CacheReport, CacheStats } from '@/api/types';
import { cacheValue, groupCacheRows, sumCache, type CacheDimension, type CachePart } from './cache-analysis.ts';

export type StudioTab = 'overview' | 'site' | 'account' | 'key' | 'model';
export type KeyLens = 'upstream' | 'downstream';

export interface StudioGroup {
  id: number | string;
  name: string;
  rows: CacheHour[];
  stats: CacheStats;
}

export interface StudioPathRequest {
  siteId?: number;
  accountId?: number;
  keyId?: number;
}

export interface StudioLevels {
  siteGroups: StudioGroup[];
  accountGroups: StudioGroup[];
  keyGroups: StudioGroup[];
  modelGroups: StudioGroup[];
  siteId?: number;
  accountId?: number;
  keyId?: number;
}

export const STUDIO_TABS: readonly StudioTab[] = ['overview', 'site', 'account', 'key', 'model'];

function sortGroups(groups: StudioGroup[]): StudioGroup[] {
  return groups.slice().sort((a, b) => b.stats.prompt - a.stats.prompt || a.name.localeCompare(b.name));
}

function toGroups(rows: CacheHour[], dimension: CacheDimension, path: CachePart[] = []): StudioGroup[] {
  return sortGroups(groupCacheRows(rows, [dimension], path).map((group) => {
    const part = group.parts[0];
    return { id: part.value, name: part.label, rows: group.rows, stats: group.stats };
  }));
}

function requested<T extends { id: number | string }>(groups: T[], id: number | undefined): T | undefined {
  return id === undefined ? undefined : groups.find((group) => Number(group.id) === id);
}

// Resolve the requested site -> account -> Key path against the rows actually present.
// Invalid/deleted parents fall back to the highest-prompt child instead of widening the scope.
export function resolveStudioLevels(
  rows: CacheHour[],
  keyMode: KeyLens,
  request: StudioPathRequest = {},
): StudioLevels {
  const siteGroups = toGroups(rows, 'site');
  const site = requested(siteGroups, request.siteId) ?? siteGroups[0];
  if (!site) return { siteGroups, accountGroups: [], keyGroups: [], modelGroups: [] };
  const sitePart: CachePart = { dim: 'site', value: site.id, label: site.name };
  const accountGroups = toGroups(rows, 'account', [sitePart]);
  const account = requested(accountGroups, request.accountId) ?? accountGroups[0];
  if (!account) {
    return { siteGroups, accountGroups, keyGroups: [], modelGroups: [], siteId: Number(site.id) };
  }
  const accountPart: CachePart = { dim: 'account', value: account.id, label: account.name };
  const keyDimension: CacheDimension = keyMode === 'downstream' ? 'key' : 'token';
  const keyGroups = toGroups(rows, keyDimension, [sitePart, accountPart]);
  const key = requested(keyGroups, request.keyId) ?? keyGroups[0];
  if (!key) {
    return {
      siteGroups, accountGroups, keyGroups, modelGroups: [],
      siteId: Number(site.id), accountId: Number(account.id),
    };
  }
  const keyPart: CachePart = { dim: keyDimension, value: key.id, label: key.name };
  return {
    siteGroups, accountGroups, keyGroups,
    modelGroups: toGroups(rows, 'model', [sitePart, accountPart, keyPart]),
    siteId: Number(site.id), accountId: Number(account.id), keyId: Number(key.id),
  };
}

// Only days with at least one ledger row are plotted. A 30-day request can contain
// empty business days; they must not become a 0% line or a fake zero.
export function reportDataDays(report: CacheReport): CacheDay[] {
  return report.days.filter((day) => day.state !== 'empty');
}

export function dailyRates(rows: CacheHour[], days: CacheDay[]): (number | null)[] {
  return days.map((day) => cacheValue(sumCache(rows.filter((row) => row.day === day.day)), 'rate'));
}

export function compactNumber(value: number, locale: string): string {
  return new Intl.NumberFormat(locale, { notation: 'compact', maximumFractionDigits: 1 }).format(value);
}
