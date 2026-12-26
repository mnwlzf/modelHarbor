// Pure price-audit helpers (FR-BILL-024/025/026). The "only show ..." controls are a
// presentation filter: they never change the backend's totals or the report window.
// No UI or framework imports, so web/tests can import this module directly.

import { DASH, formatDecimal, formatUsd } from '../../lib/format.ts';

export type PriceFlag = 'raised' | 'lowered' | 'multi_level' | 'above_peers' | 'above_configured';

export const PRICE_FLAGS: readonly PriceFlag[] = [
  'raised',
  'lowered',
  'multi_level',
  'above_peers',
  'above_configured',
];

export function isPriceFlag(value: string | null | undefined): value is PriceFlag {
  return value !== null && value !== undefined && (PRICE_FLAGS as readonly string[]).includes(value);
}

export function normalizePriceFlag(value: string | null | undefined): PriceFlag | '' {
  return isPriceFlag(value) ? value : '';
}

export interface FlagLike {
  flags?: string[] | null;
}

export interface UpstreamIdentity extends FlagLike {
  model: string;
  siteId: number;
  accountId: number;
  tokenId: number;
}

export interface ChangeLike {
  model: string;
  siteId: number;
  accountId: number;
  tokenId: number;
  direction: string;
  ratio: string | null;
}

export function upstreamIdentity(upstream: Pick<UpstreamIdentity, 'model' | 'siteId' | 'accountId' | 'tokenId'>): string {
  return `${upstream.model}|${upstream.siteId}|${upstream.accountId}|${upstream.tokenId}`;
}

export function matchesPriceFlag(upstream: FlagLike, flag: PriceFlag | '' | undefined): boolean {
  if (!flag) return true;
  const flags = upstream.flags ?? [];
  switch (flag) {
    case 'raised':
      return flags.includes('raised');
    case 'lowered':
      return flags.includes('lowered');
    case 'multi_level':
      return flags.includes('tiered') || flags.includes('mixed');
    case 'above_peers':
      return flags.includes('above_peers');
    case 'above_configured':
      return flags.includes('above_configured');
    default:
      return true;
  }
}

export function filterPriceUpstreams<T extends FlagLike>(upstreams: T[], flag: PriceFlag | '' | undefined): T[] {
  if (!flag) return upstreams;
  return upstreams.filter((upstream) => matchesPriceFlag(upstream, flag));
}

// Exact decimal comparison so price ratios never go through a float. Unknown values sort last.
export function compareDecimalStrings(a: string | null | undefined, b: string | null | undefined): number {
  const left = parseDecimal(a);
  const right = parseDecimal(b);
  if (left === null && right === null) return 0;
  if (left === null) return 1;
  if (right === null) return -1;
  if (left.negative !== right.negative) return left.negative ? -1 : 1;
  const sign = left.negative ? -1 : 1;
  const integerCompare = compareDigits(left.integer, right.integer);
  if (integerCompare !== 0) return sign * integerCompare;
  // Fractional digits compare place by place: 0.05 < 0.5 even though "05" and "5" look alike
  // after stripping leading zeros.
  const fractionLength = Math.max(left.fraction.length, right.fraction.length);
  const leftFraction = left.fraction.padEnd(fractionLength, '0');
  const rightFraction = right.fraction.padEnd(fractionLength, '0');
  if (leftFraction === rightFraction) return 0;
  return sign * (leftFraction < rightFraction ? -1 : 1);
}

interface DecimalParts {
  negative: boolean;
  integer: string;
  fraction: string;
}

function parseDecimal(raw: string | null | undefined): DecimalParts | null {
  if (raw === null || raw === undefined) return null;
  const value = raw.trim();
  if (!/^-?\d+(?:\.\d+)?$/.test(value)) return null;
  const negative = value.startsWith('-');
  const unsigned = negative ? value.slice(1) : value;
  const [integerRaw, fractionRaw = ''] = unsigned.split('.');
  return {
    negative,
    integer: integerRaw.replace(/^0+(?=\d)/, '') || '0',
    fraction: fractionRaw.replace(/0+$/, ''),
  };
}

function compareDigits(a: string, b: string): number {
  const left = a.replace(/^0+/, '');
  const right = b.replace(/^0+/, '');
  if (left.length !== right.length) return left.length < right.length ? -1 : 1;
  if (left === right) return 0;
  return left < right ? -1 : 1;
}

// FR-BILL-024: raises first, then by ratio descending (exact decimal order). Unknown ratios last.
export function sortPriceChanges<T extends ChangeLike>(changes: T[]): T[] {
  return [...changes].sort((left, right) => {
    const leftUp = left.direction === 'up' ? 0 : 1;
    const rightUp = right.direction === 'up' ? 0 : 1;
    if (leftUp !== rightUp) return leftUp - rightUp;
    const ratioCompare = compareDecimalStrings(right.ratio, left.ratio);
    if (ratioCompare !== 0) return ratioCompare;
    const ratioSign = right.direction === 'up' ? 1 : -1;
    if (left.direction !== right.direction) return ratioSign;
    return (
      left.model.localeCompare(right.model) ||
      left.siteId - right.siteId ||
      left.accountId - right.accountId ||
      left.tokenId - right.tokenId
    );
  });
}

export function filterPriceChanges<T extends ChangeLike>(
  changes: T[],
  upstreams: UpstreamIdentity[],
  flag: PriceFlag | '' | undefined,
): T[] {
  if (!flag) return changes;
  if (flag === 'raised') return changes.filter((change) => change.direction === 'up');
  if (flag === 'lowered') return changes.filter((change) => change.direction === 'down');
  const allowed = new Set(filterPriceUpstreams(upstreams, flag).map((upstream) => upstreamIdentity(upstream)));
  return changes.filter((change) => allowed.has(upstreamIdentity(change)));
}

// ───────────────────────────── Option B · upstream price ledger ─────────────────────────────
// FR-BILL-043 / FR-UI-033. The ledger is a window-only read model: the backend report,
// standard-check and downstream-check are fetched for {start,end} only and every table
// filter (site / account / upstream key / model / signal / search) runs locally, so the
// summary bar stays the window total and never distorts under a filter.

export const PRICE_CLASSES = ['input', 'output', 'cacheRead', 'cacheCreation'] as const;
export type PriceClass = (typeof PRICE_CLASSES)[number];

export const ALERT_DIRECTIONS: readonly string[] = ['tiered', 'mixed', 'up', 'down'];

export interface LedgerClassLike {
  rows: number;
  tokens: number;
  weighted: string | null;
  min: string | null;
  max: string | null;
  baseline: string | null;
  current: string | null;
  currentEffective: string | null;
  levels: number;
  direction: string;
}

export interface LedgerUpstreamLike {
  model: string;
  siteId: number;
  accountId: number;
  tokenId: number;
  siteName?: string;
  accountName?: string;
  tokenName?: string;
  rows: number;
  priced: number;
  rate: { current: string | null; min?: string | null };
  input: LedgerClassLike;
  output: LedgerClassLike;
  cacheRead: LedgerClassLike;
  cacheCreation: LedgerClassLike;
  flags?: string[] | null;
}

export interface LedgerFilterState {
  siteId?: number;
  accountId?: number;
  tokenId?: number;
  model?: string;
  onlySignal?: boolean;
  search?: string;
}

export function laneKeyOf(upstream: { model: string; tokenId: number }): string {
  return `${upstream.model}|${upstream.tokenId}`;
}

export function classOf(upstream: LedgerUpstreamLike, cls: PriceClass): LedgerClassLike {
  return upstream[cls];
}

// The current window rate: latest observed value, falling back to the window minimum when
// the latest is unknown. Unknown stays null (never 0).
export function effectiveRateOf(upstream: Pick<LedgerUpstreamLike, 'rate'>): string | null {
  return upstream.rate.current ?? upstream.rate.min ?? null;
}

// "只看有信号": mirrors the mockup — a class whose price direction is an alert direction
// (parallel tiers / mixed prices / raise / lower). above_peers and rate_changed are badges,
// not per-class price signals, and stay visible through the status column.
export function flaggedClasses(upstream: LedgerUpstreamLike): PriceClass[] {
  return PRICE_CLASSES.filter((cls) => ALERT_DIRECTIONS.includes(upstream[cls].direction));
}

export function hasLedgerSignal(upstream: LedgerUpstreamLike): boolean {
  return flaggedClasses(upstream).length > 0;
}

export function ledgerSearchText(upstream: LedgerUpstreamLike, downstreamNames: readonly string[] = []): string {
  return [
    upstream.model,
    upstream.siteName ?? '',
    upstream.accountName ?? '',
    upstream.tokenName ?? '',
    String(upstream.tokenId),
    ...downstreamNames,
  ]
    .filter(Boolean)
    .join(' ')
    .toLowerCase();
}

// All query parts must match (AND), case-insensitive; empty query matches everything.
export function matchesLedgerSearch(upstream: LedgerUpstreamLike, search: string, downstreamNames: readonly string[] = []): boolean {
  const query = search.trim().toLowerCase();
  if (!query) return true;
  const haystack = ledgerSearchText(upstream, downstreamNames);
  return query
    .split(/\s+/)
    .filter(Boolean)
    .every((part) => haystack.includes(part));
}

export function filterLedgerUpstreams<T extends LedgerUpstreamLike>(
  upstreams: readonly T[],
  state: LedgerFilterState,
  downstreamNamesFor?: (upstream: T) => readonly string[],
): T[] {
  return upstreams.filter((upstream) => {
    if (state.siteId !== undefined && upstream.siteId !== state.siteId) return false;
    if (state.accountId !== undefined && upstream.accountId !== state.accountId) return false;
    if (state.tokenId !== undefined && upstream.tokenId !== state.tokenId) return false;
    if (state.model !== undefined && upstream.model !== state.model) return false;
    if (state.onlySignal && !hasLedgerSignal(upstream)) return false;
    if (!matchesLedgerSearch(upstream, state.search ?? '', downstreamNamesFor?.(upstream) ?? [])) return false;
    return true;
  });
}

// Model select options stay linked to the chosen site / account / upstream key.
export function ledgerModelOptions<T extends Pick<LedgerUpstreamLike, 'model' | 'siteId' | 'accountId' | 'tokenId'>>(
  upstreams: readonly T[],
  state: Pick<LedgerFilterState, 'siteId' | 'accountId' | 'tokenId'>,
): string[] {
  const models = new Set<string>();
  for (const upstream of upstreams) {
    if (state.siteId !== undefined && upstream.siteId !== state.siteId) continue;
    if (state.accountId !== undefined && upstream.accountId !== state.accountId) continue;
    if (state.tokenId !== undefined && upstream.tokenId !== state.tokenId) continue;
    if (upstream.model) models.add(upstream.model);
  }
  return [...models].sort((left, right) => left.localeCompare(right));
}

// ───────────────────────────── decimal display helpers (no float money) ─────────────────────────────

function roundFixedDecimal(raw: string | null | undefined, digits: number): string | null {
  if (raw === null || raw === undefined) return null;
  const value = raw.trim();
  if (!/^-?\d+(?:\.\d+)?$/.test(value)) return null;
  const negativeRaw = value.startsWith('-');
  const unsigned = negativeRaw ? value.slice(1) : value;
  const [integerRaw, fractionRaw = ''] = unsigned.split('.');
  let scaled = BigInt(integerRaw + (fractionRaw + '0'.repeat(digits)).slice(0, digits) || '0');
  const nextDigit = fractionRaw.length > digits ? fractionRaw.charCodeAt(digits) - 48 : 0;
  if (nextDigit >= 5) scaled += 1n;
  const scale = 10n ** BigInt(digits);
  const integer = scaled / scale;
  const fraction = (scaled % scale).toString().padStart(digits, '0');
  const zero = scaled === 0n;
  return `${negativeRaw && !zero ? '-' : ''}${integer.toString()}${digits > 0 ? `.${fraction}` : ''}`;
}

// Mockup `mult`: 2–4 fraction digits, rounded half-up on the decimal string.
export function formatMultiplier(raw: string | null | undefined, locale: string): string {
  const fixed = roundFixedDecimal(raw, 4);
  if (fixed === null) return DASH;
  let [integer, fraction = ''] = fixed.split('.');
  while (fraction.length > 2 && fraction.endsWith('0')) fraction = fraction.slice(0, -1);
  if (integer === '-0' && !/[1-9]/.test(fraction)) integer = '0';
  return formatDecimal(`${integer}${fraction ? `.${fraction}` : ''}`, locale, { minFractionDigits: 2 });
}

// Signed multiplier: "+0.02×", "0.00×", "-0.20×"; unknown → "—".
export function signedMultiplierX(raw: string | null | undefined, locale: string): string {
  const fixed = roundFixedDecimal(raw, 4);
  if (fixed === null) return DASH;
  const negative = fixed.startsWith('-');
  const unsigned = negative ? fixed.slice(1) : fixed;
  const isZero = !/[1-9]/.test(unsigned);
  let [integer, fraction = ''] = unsigned.split('.');
  while (fraction.length > 2 && fraction.endsWith('0')) fraction = fraction.slice(0, -1);
  const body = formatDecimal(`${integer}${fraction ? `.${fraction}` : ''}`, locale, { minFractionDigits: 2 });
  if (isZero) return `${body}×`;
  return `${negative ? '-' : '+'}${body}×`;
}

function usdMaxDigits(raw: string): number {
  const unsigned = raw.startsWith('-') ? raw.slice(1) : raw;
  const numeric = Number(unsigned);
  if (!Number.isFinite(numeric)) return 6;
  return Math.abs(numeric) >= 1 ? 2 : numeric >= 0.01 ? 4 : 6;
}

// Mockup `costMoney`: compact USD for window totals, exact string formatting only.
export function formatCostUsd(raw: string | null | undefined, locale: string): string {
  if (raw === null || raw === undefined || raw === '') return DASH;
  return formatUsd(raw, locale, { minFractionDigits: 2, maxFractionDigits: usdMaxDigits(raw) });
}

// Mockup `dSignedMoney`: "+$23.87", "-$1.20", "$0.00"; unknown → "—".
export function signedUsd(raw: string | null | undefined, locale: string): string {
  if (raw === null || raw === undefined || raw === '') return DASH;
  const value = raw.trim();
  if (!/^-?\d+(?:\.\d+)?$/.test(value)) return DASH;
  const negative = value.startsWith('-');
  const formatted = formatCostUsd(negative ? value.slice(1) : value, locale);
  if (formatted === DASH) return DASH;
  if (negative && /[1-9]/.test(value)) return `-${formatted}`;
  return `+${formatted}`;
}

// Per-million unit price (USD) with up to 6 fraction digits; unknown → "—".
export function formatPriceUsd(raw: string | null | undefined, locale: string): string {
  if (raw === null || raw === undefined || raw === '') return DASH;
  return formatUsd(raw, locale, { minFractionDigits: 2, maxFractionDigits: 6 });
}

// Margin percentage from a decimal string: "53.949…" → "53.9%"; unknown → "—".
export function formatPercentText(raw: string | null | undefined): string {
  const fixed = roundFixedDecimal(raw, 1);
  if (fixed === null) return DASH;
  return `${fixed}%`;
}

// Exact decimal product as a plain decimal string (display-only derived metrics such as
// 加权实付 = 加权标牌 × 倍率). Returns null when either side is unknown.
export function multiplyDecimalStrings(a: string | null | undefined, b: string | null | undefined): string | null {
  if (a === null || a === undefined || b === null || b === undefined) return null;
  const left = a.trim();
  const right = b.trim();
  if (!/^-?\d+(?:\.\d+)?$/.test(left) || !/^-?\d+(?:\.\d+)?$/.test(right)) return null;
  const parse = (value: string) => {
    const negative = value.startsWith('-');
    const unsigned = negative ? value.slice(1) : value;
    const [integer, fraction = ''] = unsigned.split('.');
    return { negative, digits: BigInt(integer + fraction), scale: fraction.length };
  };
  const l = parse(left);
  const r = parse(right);
  const product = l.digits * r.digits;
  const scale = l.scale + r.scale;
  const negative = (l.negative !== r.negative) && product !== 0n;
  const text = product.toString().padStart(scale + 1, '0');
  const integer = text.slice(0, text.length - scale);
  const fraction = scale > 0 ? text.slice(text.length - scale).replace(/0+$/, '') : '';
  return `${negative ? '-' : ''}${integer}${fraction ? `.${fraction}` : ''}`;
}

// Exact decimal subtraction (a − b) for display-only lane headroom: downstream billing
// rate minus the lane's worst upstream equivalent. Unknown on either side stays null.
export function subtractDecimalStrings(a: string | null | undefined, b: string | null | undefined): string | null {
  if (a === null || a === undefined || b === null || b === undefined) return null;
  const left = a.trim();
  const right = b.trim();
  if (!/^-?\d+(?:\.\d+)?$/.test(left) || !/^-?\d+(?:\.\d+)?$/.test(right)) return null;
  const parse = (value: string) => {
    const negative = value.startsWith('-');
    const unsigned = negative ? value.slice(1) : value;
    const [integer, fraction = ''] = unsigned.split('.');
    return { negative, digits: BigInt(integer + fraction), scale: fraction.length };
  };
  const l = parse(left);
  const r = parse(right);
  const scale = Math.max(l.scale, r.scale);
  const leftScaled = l.digits * 10n ** BigInt(scale - l.scale) * (l.negative ? -1n : 1n);
  const rightScaled = r.digits * 10n ** BigInt(scale - r.scale) * (r.negative ? -1n : 1n);
  const result = leftScaled - rightScaled;
  const negative = result < 0n;
  const text = (negative ? -result : result).toString().padStart(scale + 1, '0');
  const integer = text.slice(0, text.length - scale);
  const fraction = scale > 0 ? text.slice(text.length - scale).replace(/0+$/, '') : '';
  return `${negative ? '-' : ''}${integer}${fraction ? `.${fraction}` : ''}`;
}

export function classEffectivePrice(upstream: LedgerUpstreamLike, cls: PriceClass): string | null {
  const item = upstream[cls];
  if (item.current === null || item.current === undefined) return null;
  if (item.currentEffective !== null && item.currentEffective !== undefined) return item.currentEffective;
  return multiplyDecimalStrings(item.current, effectiveRateOf(upstream));
}

// Derived only: weighted pre-rate price × current rate. Never replaces reported cost.
export function classWeightedEffectivePrice(upstream: LedgerUpstreamLike, cls: PriceClass): string | null {
  return multiplyDecimalStrings(upstream[cls].weighted, effectiveRateOf(upstream));
}

// ───────────────────────────── standard-price anchor (models.dev) ─────────────────────────────

export interface BenchmarkClassLike {
  class: string;
  standardPrice: string | null;
  discountedCurrent: string | null;
  equivalentMultiplier: string | null;
  weightedEquivalentMultiplier: string | null;
  status: string;
  reason?: string;
  weightedStatus: string;
  weightedReason?: string;
}

export interface BenchmarkRowLike {
  model: string;
  siteId?: number;
  accountId?: number;
  tokenId: number;
  matchStatus?: string;
  classes: readonly BenchmarkClassLike[];
  comparable?: boolean;
  inverted?: boolean;
  weightedInverted?: boolean;
  maxEquivalentMultiplier: string | null;
  maxEquivalentClass?: string;
  maxWeightedEquivalentMultiplier?: string | null;
  maxWeightedEquivalentClass?: string;
}

// Standard-check rows are keyed by (model, upstream token) just like the ledger lane.
export function matchAuditRow<T extends BenchmarkRowLike>(
  rows: readonly T[],
  upstream: { model: string; tokenId: number; siteId?: number; accountId?: number },
): T | null {
  const candidates = rows.filter((row) => row.model === upstream.model && row.tokenId === upstream.tokenId);
  if (candidates.length === 0) return null;
  const exact = candidates.find(
    (row) =>
      (upstream.siteId === undefined || row.siteId === undefined || row.siteId === upstream.siteId) &&
      (upstream.accountId === undefined || row.accountId === undefined || row.accountId === upstream.accountId),
  );
  return exact ?? candidates[0];
}

export function auditClassOf<T extends BenchmarkClassLike>(
  row: { classes: readonly T[] } | null | undefined,
  cls: string,
): T | null {
  if (!row) return null;
  return (row.classes as readonly T[]).find((item) => item.class === cls) ?? null;
}

// The first unavailable reason wins; a row that never matched the synced catalogue is
// "standard_not_found" (mockup fallback), ambiguous matches stay explicit.
export function auditRowReason(row: BenchmarkRowLike | null | undefined): string {
  if (!row) return 'standard_not_found';
  const unavailable = row.classes.find((item) => item.status === 'unavailable' && item.reason);
  if (unavailable?.reason) return unavailable.reason;
  if (row.matchStatus === 'ambiguous') return 'standard_ambiguous';
  return 'standard_not_found';
}

// ───────────────────────────── downstream Key inversion ─────────────────────────────

export const DOWNSTREAM_FILTERS = ['all', 'inverted', 'released', 'clear', 'unverified'] as const;
export type DownstreamFilter = (typeof DOWNSTREAM_FILTERS)[number];
export type DownstreamCurrentStatus = 'inverted' | 'released' | 'clear' | 'unverified';

export interface DownstreamClassLike {
  model: string;
  class?: string;
  equivalentMultiplier?: string | null;
  weightedEquivalentMultiplier?: string | null;
  status?: string;
  weightedStatus?: string;
}

export interface DownstreamPairLike {
  id: string;
  upstreamTokenId: number;
  downstreamKeyId: number;
  upstream: {
    tokenId: number;
    tokenName: string;
    siteId?: number;
    siteName: string;
    accountId?: number;
    accountName: string;
    rate: string | null;
    rateSource?: string;
  };
  downstream: { keyId: number; name: string; prefix?: string; maxRate: string | null; billingRate?: string | null };
  eligibleModels: readonly string[];
  blockedModels?: readonly string[];
  releasedModels?: readonly string[];
  pricedModels?: readonly string[];
  unpricedModels?: readonly string[];
  evidence: string;
  status?: string;
  inverted: boolean;
  weightedInverted?: boolean;
  currentStatus?: string;
  currentInverted?: boolean;
  currentInvertedClasses?: number;
  currentWeightedInvertedClasses?: number;
  comparableClasses?: number;
  invertedClasses?: number;
  weightedInvertedClasses?: number;
  maxEquivalent?: string | null;
  maxEquivalentModel?: string | null;
  maxEquivalentClass?: string | null;
  maxWeightedEquivalent?: string | null;
  minHeadroom?: string | null;
  nominalHeadroom?: string | null;
  zeroHeadroom?: boolean;
  actualCostUsd?: string | null;
  downstreamRevenueUsd?: string | null;
  modeledMarginUsd?: string | null;
  modeledMarginPct?: string | null;
  classes?: readonly DownstreamClassLike[];
}

export function isPairVerified(pair: Pick<DownstreamPairLike, 'evidence'>): boolean {
  return pair.evidence === 'priced';
}

// FR-BILL-050：currentStatus 是当前展示口径；原始 inverted 只是窗口证据，不能直接驱动
// 红色倒挂标志或当前倒挂计数。缺少 currentStatus 的旧载荷才回退到原始口径。
export function normalizeCurrentStatus(status: string | null | undefined): DownstreamCurrentStatus | null {
  return status === 'inverted' || status === 'released' || status === 'clear' || status === 'unverified'
    ? status
    : null;
}

// A model is released/observing only when it has a non-blocking protection record and
// is not currently in blockedModels. blockedModels always wins.
export function isModelReleased(
  pair: Pick<DownstreamPairLike, 'releasedModels' | 'blockedModels'>,
  model: string,
): boolean {
  return (pair.releasedModels ?? []).includes(model) && !(pair.blockedModels ?? []).includes(model);
}

export function downstreamVerdict(
  pair: Pick<DownstreamPairLike, 'evidence' | 'inverted'> &
    Partial<Pick<DownstreamPairLike, 'currentStatus' | 'releasedModels' | 'blockedModels'>>,
): DownstreamCurrentStatus {
  const current = normalizeCurrentStatus(pair.currentStatus);
  if (current) return current;
  if (pair.inverted) {
    if ((pair.releasedModels ?? []).length > 0 && (pair.blockedModels ?? []).length === 0) return 'released';
    return 'inverted';
  }
  return pair.evidence === 'priced' ? 'clear' : 'unverified';
}

// Current-tier / weighted inverted class counts for display. The backend's current*
// fields exclude released models; fall back to the raw window counts only for old payloads.
export function currentInvertedClassCounts(
  pair: Pick<
    DownstreamPairLike,
    'currentInvertedClasses' | 'currentWeightedInvertedClasses' | 'invertedClasses' | 'weightedInvertedClasses'
  >,
): { current: number; weighted: number } {
  if (pair.currentInvertedClasses !== undefined || pair.currentWeightedInvertedClasses !== undefined) {
    return { current: pair.currentInvertedClasses ?? 0, weighted: pair.currentWeightedInvertedClasses ?? 0 };
  }
  return { current: pair.invertedClasses ?? 0, weighted: pair.weightedInvertedClasses ?? 0 };
}

// FR-UI-033：台账一行是「模型 × 上游 Key」，下游页一行是「上游 Key × 下游 Key」。
// 一个 pair 可覆盖多个模型，pair.inverted 是整组状态；行内状态必须只看本行模型自己的价类，
// 否则同组内全部 below 的模型也会被整组倒挂染红。
export function laneDownstreamVerdict(
  pair: Pick<DownstreamPairLike, 'classes' | 'releasedModels' | 'blockedModels'>,
  model: string,
): DownstreamCurrentStatus {
  const classes = (pair.classes ?? []).filter((item) => item.model === model);
  const rawInverted = classes.some((item) => item.status === 'inverted' || item.weightedStatus === 'inverted');
  // FR-BILL-050：本模型存在已释放观察记录且当前不在 blockedModels → 中性已释放，
  // 不再按原始价类状态染红；其它模型继续按各自价类正常判定。
  if (rawInverted && isModelReleased(pair, model)) return 'released';
  if (rawInverted) return 'inverted';
  return classes.some((item) => item.equivalentMultiplier !== null && item.equivalentMultiplier !== undefined)
    ? 'clear'
    : 'unverified';
}

// FR-UI-033：台账行内只显示固定高度的汇总，明细按「本行模型」汇总/筛选/分页。
// 计数与筛选必须复用 laneDownstreamVerdict，不能退回整组 pair.inverted。
export function laneDownstreamCounts<T extends Pick<DownstreamPairLike, 'classes'>>(
  pairs: readonly T[],
  model: string,
): Record<DownstreamFilter, number> {
  const counts: Record<DownstreamFilter, number> = { all: pairs.length, inverted: 0, released: 0, clear: 0, unverified: 0 };
  for (const pair of pairs) counts[laneDownstreamVerdict(pair, model)] += 1;
  return counts;
}

export type LaneDownstreamTone = 'danger' | 'warn' | 'ok' | 'neutral';

// FR-UI-033：行内上游聚合区的下游汇总与展开 strip 共用同一状态优先级（按本行模型判断）：
// 任一倒挂 → danger（红）；无倒挂但有未核验 → warn（橙）；全部已核验未倒挂 → ok（绿）。
// 颜色只是辅助，文案仍由 laneSummaryText 明确写出倒挂 / 未核验 / 未倒挂。
export function laneDownstreamTone(
  counts: Pick<Record<DownstreamFilter, number>, 'inverted' | 'unverified'> & { released?: number },
): LaneDownstreamTone {
  if (counts.inverted > 0) return 'danger';
  if (counts.unverified > 0) return 'warn';
  // FR-BILL-050：仅有已释放/观察中记录时用中性色，不复用倒挂危险色，也不冒充绿色已核验。
  if ((counts.released ?? 0) > 0) return 'neutral';
  return 'ok';
}

export function filterLaneDownstreamPairs<T extends Pick<DownstreamPairLike, 'classes' | 'downstream'>>(
  pairs: readonly T[],
  model: string,
  filter: DownstreamFilter,
  query: string,
): T[] {
  const needle = query.trim().toLowerCase();
  return pairs.filter((pair) => {
    if (filter !== 'all' && laneDownstreamVerdict(pair, model) !== filter) return false;
    return needle.length === 0 || pair.downstream.name.toLowerCase().includes(needle);
  });
}

// 抽屉每一项的安全垫只算本模型价类：取当前档与加权等效的较大值，再用下游计费倍率相减。
// 没有本模型的当前档可比价类时返回 null，不沿用整组 pair.minHeadroom 或名义值。
export function laneDownstreamEvidence(
  pair: Pick<DownstreamPairLike, 'classes' | 'downstream'>,
  model: string,
): { comparableClasses: number; headroom: string | null } {
  const classes = (pair.classes ?? []).filter((item) => item.model === model);
  let worst: string | null = null;
  for (const item of classes) {
    for (const multiplier of [item.equivalentMultiplier, item.weightedEquivalentMultiplier]) {
      if (multiplier !== null && multiplier !== undefined && (worst === null || compareDecimalStrings(multiplier, worst) > 0)) {
        worst = multiplier;
      }
    }
  }
  const comparableClasses = classes.filter(
    (item) => item.equivalentMultiplier !== null && item.equivalentMultiplier !== undefined,
  ).length;
  if (comparableClasses === 0 || worst === null) return { comparableClasses, headroom: null };
  return { comparableClasses, headroom: subtractDecimalStrings(downstreamBillingRateOf(pair), worst) };
}

export function downstreamFilterCounts(pairs: readonly DownstreamPairLike[]): Record<DownstreamFilter, number> {
  const counts: Record<DownstreamFilter, number> = { all: pairs.length, inverted: 0, released: 0, clear: 0, unverified: 0 };
  for (const pair of pairs) counts[downstreamVerdict(pair)] += 1;
  return counts;
}

export function downstreamPairSearchText(pair: DownstreamPairLike, statusWords: readonly string[] = []): string {
  return [
    pair.upstream.siteName,
    pair.upstream.accountName,
    pair.upstream.tokenName,
    String(pair.upstream.tokenId),
    pair.downstream.name,
    ...pair.eligibleModels,
    ...statusWords,
  ]
    .filter(Boolean)
    .join(' ')
    .toLowerCase();
}

export function filterDownstreamPairs<T extends DownstreamPairLike>(
  pairs: readonly T[],
  filter: DownstreamFilter,
  query: string,
  statusWordsFor?: (pair: T) => readonly string[],
): T[] {
  const parts = query.trim().toLowerCase().split(/\s+/).filter(Boolean);
  return pairs.filter((pair) => {
    if (filter !== 'all' && downstreamVerdict(pair) !== filter) return false;
    if (parts.length === 0) return true;
    const haystack = downstreamPairSearchText(pair, statusWordsFor?.(pair) ?? []);
    return parts.every((part) => haystack.includes(part));
  });
}

// Which downstream pairs a ledger lane belongs to: same upstream token and the lane model
// is in the pair's eligible model set. A token can be eligible for more than one key.
export function pairsForLane<T extends Pick<DownstreamPairLike, 'upstreamTokenId' | 'eligibleModels'>>(
  pairs: readonly T[],
  upstream: { model: string; tokenId: number },
): T[] {
  return pairs.filter((pair) => pair.upstreamTokenId === upstream.tokenId && pair.eligibleModels.includes(upstream.model));
}

export function pairForLane<T extends Pick<DownstreamPairLike, 'upstreamTokenId' | 'eligibleModels'>>(
  pairs: readonly T[],
  upstream: { model: string; tokenId: number },
): T | null {
  return pairsForLane(pairs, upstream)[0] ?? null;
}

export function laneDownstreamNames(
  pairs: readonly Pick<DownstreamPairLike, 'upstreamTokenId' | 'eligibleModels' | 'downstream'>[],
  upstream: { model: string; tokenId: number },
): string[] {
  return pairsForLane(pairs, upstream).map((pair) => pair.downstream.name);
}

// Unverified pairs whose nominal margin is zero: they are explained, never counted as passed.
export function zeroHeadroomUnverifiedPairs(pairs: readonly DownstreamPairLike[]): number {
  return pairs.filter((pair) => pair.zeroHeadroom === true && pair.evidence !== 'priced').length;
}

// Verified pairs use the measured minimum headroom; unverified pairs only have the nominal
// rate difference and must not be presented as a verified result.
export function pairHeadroomValue(pair: DownstreamPairLike): string | null {
  if (pair.evidence === 'priced' && pair.minHeadroom !== null && pair.minHeadroom !== undefined) {
    return pair.minHeadroom;
  }
  return pair.nominalHeadroom ?? null;
}

// The downstream billing rate used for comparisons: the configured cap, or ×1 when the key
// has no cap (backend `billingRate` already applies this rule; fall back to 1).
export function downstreamBillingRateOf(pair: Pick<DownstreamPairLike, 'downstream'>): string {
  return pair.downstream.billingRate ?? pair.downstream.maxRate ?? '1';
}

export function downstreamCapText(pair: Pick<DownstreamPairLike, 'downstream'>): string | null {
  return pair.downstream.maxRate ?? null;
}

export function downstreamKeyLookup(keys: readonly { id: number; name: string }[]): Record<number, string> {
  const lookup: Record<number, string> = {};
  for (const key of keys) lookup[key.id] = key.name;
  return lookup;
}

// Records carry `keyId`; the downstream-check `keys` array is the only key list the pricing
// page fetches. Unknown / missing ids display an em dash and are never guessed.
export function recordDownstreamKeyName(keyId: number | null | undefined, lookup: Record<number, string>): string {
  if (keyId === null || keyId === undefined || !Number.isFinite(keyId) || keyId <= 0) return DASH;
  return lookup[keyId] ?? DASH;
}

// Scope display lists: explicit allow/exclude, with the legacy `models` allow fallback.
export function scopeLists(scope: { mode?: string; allow?: readonly string[]; exclude?: readonly string[]; models?: readonly string[] } | null | undefined): {
  all: boolean;
  allow: string[];
  exclude: string[];
} {
  const allow = [...(scope?.allow ?? scope?.models ?? [])];
  const exclude = [...(scope?.exclude ?? [])];
  return { all: (scope?.mode ?? 'all') === 'all' && allow.length === 0 && exclude.length === 0, allow, exclude };
}

// FR-UI-033: downstream key cards and the mapping table can both grow without bound.
// Client-side pagination slices the already window-wide list; it never changes the report
// totals or triggers another request. An empty list still has one (empty) page.
export function paginateItems<T>(items: readonly T[], requestedPage: number, pageSize: number): {
  items: T[];
  page: number;
  pageCount: number;
  start: number;
  end: number;
} {
  const size = pageSize > 0 && Number.isFinite(pageSize) ? Math.max(1, Math.trunc(pageSize)) : 1;
  const pageCount = Math.max(1, Math.ceil(items.length / size));
  const raw = Number.isFinite(requestedPage) ? Math.trunc(requestedPage) : 1;
  const page = Math.min(Math.max(1, raw), pageCount);
  const offset = (page - 1) * size;
  return {
    items: items.slice(offset, offset + size),
    page,
    pageCount,
    start: items.length > 0 ? offset + 1 : 0,
    end: Math.min(offset + size, items.length),
  };
}
