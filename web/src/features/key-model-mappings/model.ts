// FR-POOL-040 / FR-UI-004 / FR-UI-009: pure helpers for the per-key model mapping page.
// No React, antd or alias imports on purpose: node --test loads this file directly.
//
// The page is a KeyScope workspace: every rule belongs to one distribution key, the source
// is an exact request name (trim + lowercase, no wildcard), and the target is one real route.

export const KEY_RAIL_PAGE_SIZE = 6;
export const MODEL_ROWS_PAGE_SIZE = 10;
export const TARGET_OPTIONS_PAGE_SIZE = 8;
export const KEY_SEARCH_DEBOUNCE_MS = 300;
export const ROW_SEARCH_DEBOUNCE_MS = 300;
export const TARGET_SEARCH_DEBOUNCE_MS = 300;
export const MAX_MODEL_NAME_RUNES = 200;

// Every key rail page, model row page and target directory page lives under this root, so
// one invalidation after a mutation refreshes all three surfaces together.
export const KEY_MODEL_MAPPINGS_QUERY_KEY = ['key-model-mappings'] as const;

export function keyRailQueryKey(q: string, page: number) {
  return [
    ...KEY_MODEL_MAPPINGS_QUERY_KEY,
    'keys',
    { q, page, pageSize: KEY_RAIL_PAGE_SIZE },
  ] as const;
}

export function keyModelRowsQueryKey(keyId: number, q: string, page: number) {
  return [
    ...KEY_MODEL_MAPPINGS_QUERY_KEY,
    'rows',
    keyId,
    { q, page, pageSize: MODEL_ROWS_PAGE_SIZE },
  ] as const;
}

export function targetOptionsQueryKey(keyId: number, q: string, page: number) {
  return [
    ...KEY_MODEL_MAPPINGS_QUERY_KEY,
    'targets',
    keyId,
    { q, page, pageSize: TARGET_OPTIONS_PAGE_SIZE },
  ] as const;
}

// A mapping write changes the key rail counts, the selected key's rows and the target
// directory's preflight; the downstream key list is invalidated as well so any key-derived
// surface stays consistent.
export const KEY_MODEL_MAPPING_RELATED_QUERY_KEYS = [['keys']] as const;

export function keyModelMappingInvalidationKeys(): readonly (readonly string[])[] {
  return [KEY_MODEL_MAPPINGS_QUERY_KEY, ...KEY_MODEL_MAPPING_RELATED_QUERY_KEYS];
}

// ── formatting / pagination ───────────────────────────────────────────────────────────────

export function displayLocale(language: string | undefined): string {
  return language === 'en-US' ? 'en-US' : 'zh-CN';
}

/** Parse a 1-based page from a URL value; anything invalid falls back to the default. */
export function parsePageValue(raw: string | number | null | undefined, fallback = 1): number {
  if (raw === null || raw === undefined || raw === '') return fallback;
  const value = typeof raw === 'number' ? raw : Number(raw);
  if (!Number.isInteger(value) || value < 1) return fallback;
  return value;
}

/** Inclusive 1-based range shown on the current page. */
export function pageRange(
  total: number,
  page: number,
  pageSize: number,
): { start: number; end: number } {
  if (!Number.isFinite(total) || total <= 0) return { start: 0, end: 0 };
  const safePage = Math.max(1, page);
  const start = (safePage - 1) * pageSize + 1;
  return { start, end: Math.min(safePage * pageSize, total) };
}

/**
 * Page to request after deleting rows on the current page. Deleting the only row on the
 * last page steps back instead of leaving the operator on an empty page beyond totalPages.
 */
export function pageAfterDelete(page: number, pageSize: number, total: number, deleted = 1): number {
  const remaining = Math.max(0, total - deleted);
  const pages = Math.max(1, Math.ceil(remaining / Math.max(1, pageSize)));
  return Math.min(Math.max(1, page), pages);
}

function formatRateNumber(value: number | null | undefined, locale: string): string {
  if (value === null || value === undefined || !Number.isFinite(value)) return '';
  return new Intl.NumberFormat(locale, { maximumFractionDigits: 6 }).format(value);
}

/**
 * Rate window label: "0.05×–0.3×", "≤0.14×", "≥0.1×". An empty string means "no bound";
 * callers localize that as the "any rate" label.
 */
export function formatRateWindowRange(
  minRate: number | null | undefined,
  maxRate: number | null | undefined,
  locale: string,
): string {
  const min = formatRateNumber(minRate, locale);
  const max = formatRateNumber(maxRate, locale);
  if (min === '' && max === '') return '';
  if (min === '') return `≤${max}×`;
  if (max === '') return `≥${min}×`;
  return `${min}×–${max}×`;
}

// ── names / draft helpers ─────────────────────────────────────────────────────────────────

export function trimModelName(raw: string | null | undefined): string {
  return (raw ?? '').trim();
}

/** Mirrors the backend's NormalizeModelName: trim the ends and lowercase. */
export function normalizeModelName(raw: string | null | undefined): string {
  return trimModelName(raw).toLowerCase();
}

export type SourceNameIssue = 'blank' | 'tooLong' | 'wildcard' | 'control' | null;

/** Client-side mirror of the source-name shape rules; the server remains authoritative. */
export function sourceNameIssue(raw: string | null | undefined): SourceNameIssue {
  const normalized = normalizeModelName(raw);
  if (normalized === '') return 'blank';
  if ([...normalized].length > MAX_MODEL_NAME_RUNES) return 'tooLong';
  if (/[*?]/.test(normalized)) return 'wildcard';
  if (/[\u0000-\u001f\u007f]/.test(normalized)) return 'control';
  return null;
}

export function isSelfMapping(
  source: string | null | undefined,
  target: string | null | undefined,
): boolean {
  const left = normalizeModelName(source);
  const right = normalizeModelName(target);
  return left !== '' && right !== '' && left === right;
}

export interface ModelMappingPayload {
  sourceModel: string;
  targetModel: string;
}

/** The wire payload trims both ends; the backend normalizes to lowercase. */
export function modelMappingPayload(source: string, target: string): ModelMappingPayload {
  return { sourceModel: trimModelName(source), targetModel: trimModelName(target) };
}

export interface KeyStateLike {
  enabled: boolean;
  revoked?: boolean;
}

export type KeyState = 'enabled' | 'disabled' | 'revoked';

export function keyStateOf(key: KeyStateLike): KeyState {
  if (key.revoked) return 'revoked';
  return key.enabled ? 'enabled' : 'disabled';
}

export interface ScopeLike {
  mode: string;
  allow?: readonly string[];
  exclude?: readonly string[];
}

export interface ScopeCounts {
  mode: 'all' | 'allow';
  allow: number;
  exclude: number;
}

/** Scope summary counts for the selected-key context chips (the backend sends the rules). */
export function scopeCounts(scope: ScopeLike | null | undefined): ScopeCounts {
  return {
    mode: scope?.mode === 'allow' ? 'allow' : 'all',
    allow: scope?.allow?.length ?? 0,
    exclude: scope?.exclude?.length ?? 0,
  };
}

// ── traffic ───────────────────────────────────────────────────────────────────────────────

export interface TrafficCounts {
  total: number;
  succeeded: number;
  failed: number;
  outcomeUnknown: number;
  cancelled: number;
  running: number;
}

export type TrafficSegmentKey = 'succeeded' | 'failed' | 'outcomeUnknown' | 'cancelled' | 'running';

export const TRAFFIC_SEGMENT_ORDER: readonly TrafficSegmentKey[] = [
  'succeeded',
  'failed',
  'outcomeUnknown',
  'cancelled',
  'running',
];

export interface TrafficSegment {
  key: TrafficSegmentKey;
  count: number;
  percent: number;
}

export function hasTraffic(traffic: TrafficCounts): boolean {
  return traffic.total > 0;
}

/**
 * Stacked mini-bar segments for one key × request-name row. `outcomeUnknown` is its own
 * bucket and is never folded into `failed`; a row without history yields no segments (the
 * caller shows "no traffic" instead of a fake 0% success bar).
 */
export function trafficSegments(traffic: TrafficCounts): TrafficSegment[] {
  if (traffic.total <= 0) return [];
  const counts = TRAFFIC_SEGMENT_ORDER.map((key) => Math.max(0, traffic[key] ?? 0));
  const sum = counts.reduce((acc, count) => acc + count, 0);
  const basis = sum > 0 ? sum : traffic.total;
  return TRAFFIC_SEGMENT_ORDER.map((key, index) => ({
    key,
    count: counts[index],
    percent: counts[index] > 0 ? (counts[index] / basis) * 100 : 0,
  }));
}

/** Non-success buckets that have a non-zero count; used for the compact breakdown line. */
export function trafficBreakdownKeys(traffic: TrafficCounts): TrafficSegmentKey[] {
  return TRAFFIC_SEGMENT_ORDER.filter(
    (key) => key !== 'succeeded' && (traffic[key] ?? 0) > 0,
  );
}

// ── targets ───────────────────────────────────────────────────────────────────────────────

export interface TargetInfoLike {
  routeId: number | null;
  enabled: boolean;
  activeChannels: number;
  ratePassChannels: number;
  rateMin: number | null;
  rateMax: number | null;
  upstreamNames: string[];
  eligible: boolean;
  reasonCode: string;
  reasonMessage: string;
}

export interface TargetOptionLike extends TargetInfoLike {
  name: string;
  routeId: number;
}

/** The target currently chosen in the drawer, kept even when it is not on the visible page. */
export interface SelectedTarget extends TargetInfoLike {
  name: string;
}

export function selectedTargetFromOption(option: TargetOptionLike): SelectedTarget {
  return {
    name: option.name,
    routeId: option.routeId,
    enabled: option.enabled,
    activeChannels: option.activeChannels,
    ratePassChannels: option.ratePassChannels,
    rateMin: option.rateMin,
    rateMax: option.rateMax,
    upstreamNames: option.upstreamNames,
    eligible: option.eligible,
    reasonCode: option.reasonCode,
    reasonMessage: option.reasonMessage,
  };
}

/** Editing prefills the saved target from the row's own preflight, even if its route is gone. */
export function selectedTargetFromRow(row: {
  targetModel: string;
  target: TargetInfoLike;
}): SelectedTarget {
  return { name: row.targetModel, ...row.target };
}

/** Only statically eligible routes can be picked; ineligible options stay visible but disabled. */
export function targetSelectable(option: { eligible: boolean }): boolean {
  return option.eligible === true;
}

export function isTargetPicked(
  selected: SelectedTarget | null,
  option: { routeId: number },
): boolean {
  return selected !== null && selected.routeId !== null && selected.routeId === option.routeId;
}

/**
 * Save stays disabled until the source has non-whitespace text and a statically eligible
 * target is selected. Shape errors (wildcard, self mapping) are validated by the Form so
 * the operator gets an inline message; the server stays authoritative for scope/duplicates.
 */
export function canAttemptSave(
  sourceModel: string,
  target: SelectedTarget | null,
  saving = false,
): boolean {
  if (saving) return false;
  if (trimModelName(sourceModel) === '') return false;
  if (target === null) return false;
  return target.eligible === true;
}
