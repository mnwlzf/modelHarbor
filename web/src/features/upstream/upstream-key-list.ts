// FR-UI-046: pure list model for the "Upstream keys" overview page (/upstream/keys).
//
// The page reads exactly one read-only snapshot, GET /api/v1/admin/key-sources.
// Every derivation the page needs (flatten, platform options, search / platform
// filter, rate-window ordering, enable-chain status and paging) lives here as a
// plain function so the page, URL state and `node --test` share the same facts.
// Type-only imports keep this module loadable by Node type stripping without a
// bundler. Unknown rates stay `null` (never coerced to 0) and an unknown AI
// provider platform stays an empty string. UI copy lives in the `upstreamKeys`
// locale namespace; this module only maps provider platform ids to their
// product names (brand labels, identical in every language).

import type { KeySources } from '../../api/types';

export const KEY_PAGE_SIZE = 10;

export const KEY_RATE_SORTS = ['asc', 'desc'] as const;
export type KeyRateSort = (typeof KEY_RATE_SORTS)[number];

export const KEY_RATE_SOURCES = ['log', 'manual', 'snapshot', 'effective', 'unknown'] as const;
export type KeyRateSource = (typeof KEY_RATE_SOURCES)[number];

export const KEY_DISABLED_LEVELS = ['site', 'account', 'key'] as const;
export type KeyDisabledLevel = (typeof KEY_DISABLED_LEVELS)[number];

/** One flattened upstream key. Only display fields are carried. */
export interface UpstreamKeyRow {
  keyId: number;
  keyName: string;
  keyEnabled: boolean;
  accountId: number;
  accountName: string;
  accountEnabled: boolean;
  siteId: number;
  siteName: string;
  siteEnabled: boolean;
  /** Site access platform (sites.platform, e.g. sub2api / new-api). */
  platform: string;
  /**
   * AI provider platform: the raw platform of the key's Sub2API group as stored
   * in the local management snapshot (e.g. openai, deepseek, kimi, gemini,
   * minimax). Empty string means unknown — never inferred from the model name
   * or from the site access platform.
   */
  providerPlatform: string;
  /** Model catalog count; null when the snapshot omits it (unknown, never 0). */
  modelCount: number | null;
  /** Rate-window value; null when unknown (null / non-finite in the payload). */
  rate: number | null;
  rateSource: KeyRateSource;
}

export interface KeyListFilters {
  q?: string | null;
  platform?: string | null;
  providerPlatform?: string | null;
}

export interface KeyAvailability {
  available: boolean;
  /** Every disabled level of the chain, in site -> account -> key order. */
  disabledLevels: KeyDisabledLevel[];
}

export interface KeyPageRange {
  page: number;
  pageCount: number;
  start: number;
  end: number;
  total: number;
}

/** Ant Design SortOrder subset used by the rate column. */
export type RateSortOrder = 'ascend' | 'descend' | null | undefined;

function normalizeText(value: unknown): string {
  return typeof value === 'string' ? value.trim() : '';
}

function normalizeRate(raw: unknown): number | null {
  return typeof raw === 'number' && Number.isFinite(raw) ? raw : null;
}

function normalizeModelCount(raw: unknown): number | null {
  return typeof raw === 'number' && Number.isFinite(raw) ? raw : null;
}

/**
 * Normalize the snapshot's `windowRateSource` to the five known labels.
 * An empty or unrecognised source is "unknown" (never silently read as 0).
 */
export function normalizeKeyRateSource(raw: unknown): KeyRateSource {
  if (typeof raw !== 'string') return 'unknown';
  const value = raw.trim().toLowerCase();
  return (KEY_RATE_SOURCES as readonly string[]).includes(value) ? (value as KeyRateSource) : 'unknown';
}

/**
 * Flatten the site -> account -> key tree into one row per upstream key.
 * Traversal order is preserved; callers sort explicitly. A missing tree,
 * missing children and non-finite rates are tolerated: an unknown rate is
 * `null` with source `unknown`, never 0 and never NaN/Infinity.
 */
export function flattenKeySources(source: KeySources | null | undefined): UpstreamKeyRow[] {
  const rows: UpstreamKeyRow[] = [];
  const sites = Array.isArray(source?.sites) ? source.sites : [];
  for (const site of sites) {
    if (!site) continue;
    const accounts = Array.isArray(site.accounts) ? site.accounts : [];
    for (const account of accounts) {
      if (!account) continue;
      const tokens = Array.isArray(account.tokens) ? account.tokens : [];
      for (const token of tokens) {
        if (!token) continue;
        const rate = normalizeRate(token.windowRate);
        rows.push({
          keyId: token.id,
          keyName: normalizeText(token.name),
          keyEnabled: token.enabled === true,
          accountId: account.id,
          accountName: normalizeText(account.name),
          accountEnabled: account.enabled === true,
          siteId: site.id,
          siteName: normalizeText(site.name),
          siteEnabled: site.enabled === true,
          platform: normalizeText(site.platform),
          providerPlatform: normalizeText(token.providerPlatform),
          modelCount: normalizeModelCount(token.modelCount),
          rate,
          rateSource: rate === null ? 'unknown' : normalizeKeyRateSource(token.windowRateSource),
        });
      }
    }
  }
  return rows;
}

/** Platform options: the distinct non-empty platforms in the current data, ascending. */
export function buildPlatformOptions(rows: readonly UpstreamKeyRow[]): string[] {
  const seen = new Set<string>();
  for (const row of rows) {
    const platform = row.platform.trim();
    if (platform) seen.add(platform);
  }
  return [...seen].sort((left, right) => {
    const a = left.toLowerCase();
    const b = right.toLowerCase();
    if (a < b) return -1;
    if (a > b) return 1;
    if (left < right) return -1;
    if (left > right) return 1;
    return 0;
  });
}

/**
 * Display labels for the AI provider platform ids published by Sub2API's group
 * catalogue (D:\code\sub2api backend/internal/domain/platforms.go + composite).
 * The id stays the filter value and URL state; labels are product names, not
 * translated UI copy. Unknown/future ids pass through raw so a new upstream
 * platform still appears without a client release. Order here is Sub2API's
 * display order and is used for the filter options.
 */
export const PROVIDER_PLATFORM_LABELS: Readonly<Record<string, string>> = {
  anthropic: 'Anthropic',
  openai: 'OpenAI',
  openai_bps: 'OpenAI BPS',
  gemini: 'Gemini',
  antigravity: 'Antigravity',
  grok: 'Grok',
  kimi: 'Kimi',
  zhipu: 'Zhipu GLM',
  deepseek: 'DeepSeek',
  minimax: 'MiniMax',
  opencode_go: 'OpenCode',
  typesafe: 'TypeSafe / Jev',
  command_code: 'Command Code',
  cline: 'Cline',
  composite: 'Composite',
};

const PROVIDER_PLATFORM_RANK: ReadonlyMap<string, number> = new Map(
  Object.keys(PROVIDER_PLATFORM_LABELS).map((id, index) => [id, index]),
);

/** Human-readable label for an AI provider platform id; unknown ids stay raw. */
export function providerPlatformLabel(raw: unknown): string {
  const id = normalizeText(raw);
  if (!id) return '';
  return PROVIDER_PLATFORM_LABELS[id] ?? PROVIDER_PLATFORM_LABELS[id.toLowerCase()] ?? id;
}

/**
 * AI provider platform options: distinct non-empty ids present in the current
 * rows. Known platforms follow Sub2API's display order; unknown ids come after
 * them in case-insensitive ascending order. A missing/blank platform is not an
 * option: those keys are shown only when no provider filter is active.
 */
export function buildProviderPlatformOptions(rows: readonly UpstreamKeyRow[]): string[] {
  const seen = new Set<string>();
  for (const row of rows) {
    const provider = normalizeText(row.providerPlatform);
    if (provider) seen.add(provider);
  }
  const rank = (id: string): number => PROVIDER_PLATFORM_RANK.get(id.toLowerCase()) ?? Number.MAX_SAFE_INTEGER;
  return [...seen].sort((left, right) => {
    const byRank = rank(left) - rank(right);
    if (byRank !== 0) return byRank;
    const a = left.toLowerCase();
    const b = right.toLowerCase();
    if (a < b) return -1;
    if (a > b) return 1;
    if (left < right) return -1;
    if (left > right) return 1;
    return 0;
  });
}

/** True when a search keyword or any platform filter is actually narrowing the list. */
export function hasActiveKeyFilters(filters: KeyListFilters): boolean {
  return (
    (filters.q ?? '').trim() !== '' ||
    (filters.platform ?? '').trim() !== '' ||
    (filters.providerPlatform ?? '').trim() !== ''
  );
}

/**
 * Filter rows by keyword, site access platform and AI provider platform. The
 * keyword is trimmed and matched case-insensitively against the Key / account /
 * site names, their numeric IDs, the site access platform, and the AI provider
 * platform's raw id and display label. `platform` is an exact match against a
 * site access platform option; `providerPlatform` is an exact match against a
 * provider platform id. All active conditions must hold. Rows whose provider is
 * unknown never match a named provider filter. Always returns a new array and
 * never mutates the input.
 */
export function filterKeyRows(
  rows: readonly UpstreamKeyRow[],
  filters: KeyListFilters = {},
): UpstreamKeyRow[] {
  const keyword = (filters.q ?? '').trim().toLowerCase();
  const platform = (filters.platform ?? '').trim();
  const providerPlatform = (filters.providerPlatform ?? '').trim();
  if (!keyword && !platform && !providerPlatform) return rows.slice();
  return rows.filter((row) => {
    if (platform && row.platform.trim() !== platform) return false;
    if (providerPlatform && row.providerPlatform.trim() !== providerPlatform) return false;
    if (!keyword) return true;
    return [
      row.keyName,
      String(row.keyId),
      row.accountName,
      String(row.accountId),
      row.siteName,
      String(row.siteId),
      row.platform,
      row.providerPlatform,
      providerPlatformLabel(row.providerPlatform),
    ].some((value) => value.toLowerCase().includes(keyword));
  });
}

function compareDefaultOrder(left: UpstreamKeyRow, right: UpstreamKeyRow): number {
  return left.siteId - right.siteId || left.accountId - right.accountId || left.keyId - right.keyId;
}

/**
 * Sort by rate-window value for the rate column. `null` is the default order.
 *
 * - `null` / `undefined`: site ID -> account ID -> Key ID ascending.
 * - `asc` / `desc`: finite rates ordered by value; unknown (null / non-finite)
 *   rates always come last in both directions and never participate as 0.
 * - Ties (including unknown rows) use the same site -> account -> key order,
 *   so the result is deterministic and independent of the input order.
 *
 * Returns a new array and never mutates the input.
 */
export function sortKeyRowsByRate(
  rows: readonly UpstreamKeyRow[],
  sort: KeyRateSort | null | undefined,
): UpstreamKeyRow[] {
  const copy = rows.slice();
  if (sort !== 'asc' && sort !== 'desc') {
    copy.sort(compareDefaultOrder);
    return copy;
  }
  const sign = sort === 'asc' ? 1 : -1;
  copy.sort((left, right) => {
    const leftKnown = left.rate !== null && Number.isFinite(left.rate);
    const rightKnown = right.rate !== null && Number.isFinite(right.rate);
    if (leftKnown && rightKnown) {
      const diff = (left.rate as number) - (right.rate as number);
      if (diff !== 0) return diff * sign;
      return compareDefaultOrder(left, right);
    }
    if (leftKnown !== rightKnown) return leftKnown ? -1 : 1;
    return compareDefaultOrder(left, right);
  });
  return copy;
}

/**
 * Enable-chain status: a key is "available" only when its site, account and key
 * are all enabled locally. This is not model availability, routing or health.
 */
export function keyAvailability(
  row: Pick<UpstreamKeyRow, 'siteEnabled' | 'accountEnabled' | 'keyEnabled'>,
): KeyAvailability {
  const disabledLevels: KeyDisabledLevel[] = [];
  if (!row.siteEnabled) disabledLevels.push('site');
  if (!row.accountEnabled) disabledLevels.push('account');
  if (!row.keyEnabled) disabledLevels.push('key');
  return { available: disabledLevels.length === 0, disabledLevels };
}

/** Convenience wrapper around the enable-chain rule. */
export function isKeyAvailable(
  row: Pick<UpstreamKeyRow, 'siteEnabled' | 'accountEnabled' | 'keyEnabled'>,
): boolean {
  return keyAvailability(row).available;
}

/**
 * Parse the `rateSort` URL value: only `asc` and `desc` are valid, everything
 * else (missing, empty, unknown, `default`) means the default order.
 */
export function parseRateSort(raw: string | null | undefined): KeyRateSort | null {
  if (typeof raw !== 'string') return null;
  const value = raw.trim().toLowerCase();
  return value === 'asc' || value === 'desc' ? value : null;
}

/** Map the URL state to the controlled Ant Design `sortOrder`. */
export function rateSortToOrder(sort: KeyRateSort | null | undefined): RateSortOrder {
  if (sort === 'asc') return 'ascend';
  if (sort === 'desc') return 'descend';
  return null;
}

/** Map an Ant Design sorter order back to the URL state (cancel -> default). */
export function orderToRateSort(order: RateSortOrder | string | null | undefined): KeyRateSort | null {
  if (order === 'ascend') return 'asc';
  if (order === 'descend') return 'desc';
  return null;
}

/**
 * The click cycle of the rate column: default -> ascending -> descending -> default.
 * Mirrors Ant Design's `nextSortDirection` with sortDirections ['ascend','descend',null].
 */
export function nextRateSort(current: KeyRateSort | null | undefined): KeyRateSort | null {
  if (current === 'asc') return 'desc';
  if (current === 'desc') return null;
  return 'asc';
}

/** Number of pages for the client-side key list; an empty list still has page 1. */
export function keyPageCount(total: number, pageSize: number = KEY_PAGE_SIZE): number {
  const safeSize = Number.isFinite(pageSize) && pageSize > 0 ? Math.trunc(pageSize) : KEY_PAGE_SIZE;
  const safeTotal = Number.isFinite(total) && total > 0 ? Math.trunc(total) : 0;
  return Math.max(1, Math.ceil(safeTotal / safeSize));
}

/** Clamp a requested local page into 1..pageCount (out-of-range input never escapes). */
export function clampKeyPage(
  page: number,
  total: number,
  pageSize: number = KEY_PAGE_SIZE,
): number {
  const safePage = Number.isFinite(page) ? Math.trunc(page) : 1;
  return Math.min(Math.max(1, safePage), keyPageCount(total, pageSize));
}

/**
 * Decide the local page after a filter/sort change or a data-size change.
 *
 * A filter or sort change is a new result set and must always return to page 1
 * — including when the new result still spans several pages. Clamping alone
 * would overwrite that reset from a late page (e.g. page 5 -> 12 rows/2 pages
 * would land on page 2, hiding the first ten results). A pure data-size change
 * (refresh) keeps the current page when possible and only clamps it into the
 * new page count.
 */
export function nextKeyPageAfterChange(input: {
  previousPage: number;
  filterChanged: boolean;
  total: number;
  pageSize?: number;
}): number {
  if (input.filterChanged) return 1;
  return clampKeyPage(input.previousPage, input.total, input.pageSize ?? KEY_PAGE_SIZE);
}

/** Range summary for the pager: 1-based inclusive start/end and the real total. */
export function keyPageRange(
  page: number,
  total: number,
  pageSize: number = KEY_PAGE_SIZE,
): KeyPageRange {
  const safeSize = Number.isFinite(pageSize) && pageSize > 0 ? Math.trunc(pageSize) : KEY_PAGE_SIZE;
  const safeTotal = Number.isFinite(total) && total > 0 ? Math.trunc(total) : 0;
  const pageCount = keyPageCount(safeTotal, safeSize);
  const safePage = clampKeyPage(page, safeTotal, safeSize);
  if (safeTotal === 0) {
    return { page: safePage, pageCount, start: 0, end: 0, total: 0 };
  }
  return {
    page: safePage,
    pageCount,
    start: (safePage - 1) * safeSize + 1,
    end: Math.min(safePage * safeSize, safeTotal),
    total: safeTotal,
  };
}
