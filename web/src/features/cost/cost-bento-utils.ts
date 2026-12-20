// Cost Bento helpers: display stays on decimal strings; Number is only used for
// bounded chart geometry and widths (FR-BILL-013 / FR-PAL-008).
import type { ConsumptionDay, ConsumptionGroup, ConsumptionReport, ConsumptionTotals } from '../../api/types.ts';
import {
  DASH,
  decimalSharePercent,
  decimalSharePercentValue,
  formatNumber,
  formatSpendShare,
  formatUsd,
} from '../../lib/format.ts';

export type SeriesKey = 'combined' | 'business';
export type SegmentKey = 'input' | 'cacheRead' | 'output' | 'cacheCreation';
export type DetailTab = 'days' | 'sites' | 'models' | 'accounts' | 'segments' | 'keys' | 'tokens' | 'matrix';
export type DetailView = 'explorer' | 'day' | 'model' | 'site' | 'segment';

export interface DetailState {
  open: boolean;
  view: DetailView;
  tab: DetailTab;
  parentTab: DetailTab;
  day?: string;
  model?: string;
  siteId?: number;
  segment?: SegmentKey;
}

export const DETAIL_TABS: readonly DetailTab[] = ['days', 'sites', 'models', 'accounts', 'segments', 'keys', 'tokens', 'matrix'];

export interface SegmentMeta {
  key: SegmentKey;
  labelKey: string;
  descKey: string;
  amountField: 'inputCostUsd' | 'cacheReadCostUsd' | 'outputCostUsd' | 'cacheCreationCostUsd';
  tokenField: 'input' | 'cacheRead' | 'output' | 'cacheCreation';
  color: string;
  textColor: string;
}

/** Semantic theme variables only; no source palette values. */
export const SEGMENT_META: readonly SegmentMeta[] = [
  { key: 'input', labelKey: 'bento.segments.input', descKey: 'bento.segments.inputDesc', amountField: 'inputCostUsd', tokenField: 'input', color: 'var(--mh-brand)', textColor: 'var(--mh-brand-contrast)' },
  { key: 'cacheRead', labelKey: 'bento.segments.cacheRead', descKey: 'bento.segments.cacheReadDesc', amountField: 'cacheReadCostUsd', tokenField: 'cacheRead', color: 'var(--mh-chart-2)', textColor: 'var(--mh-brand-contrast)' },
  { key: 'output', labelKey: 'bento.segments.output', descKey: 'bento.segments.outputDesc', amountField: 'outputCostUsd', tokenField: 'output', color: 'var(--mh-status-warning)', textColor: 'var(--mh-brand-contrast)' },
  { key: 'cacheCreation', labelKey: 'bento.segments.cacheCreation', descKey: 'bento.segments.cacheCreationDesc', amountField: 'cacheCreationCostUsd', tokenField: 'cacheCreation', color: 'var(--mh-status-error)', textColor: 'var(--mh-brand-contrast)' },
];

export function segmentMeta(key: SegmentKey): SegmentMeta {
  return SEGMENT_META.find((item) => item.key === key) ?? SEGMENT_META[0];
}

// FR-UI-016: upstream colours are semantic tokens (the existing chart ramp + status colours).
const SITE_COLOR_VARS: Record<number, string> = {
  3: 'var(--mh-chart-1)',
  5: 'var(--mh-chart-2)',
  6: 'var(--mh-chart-3)',
  1: 'var(--mh-status-warning)',
  2: 'var(--mh-chart-4)',
  4: 'var(--mh-chart-5)',
};

export function siteColor(id: number): string {
  return SITE_COLOR_VARS[id] ?? 'var(--mh-border-strong)';
}

export function money(raw: string | null | undefined, locale: string): string {
  return formatUsd(raw, locale, { maxFractionDigits: 4 });
}

export function number(value: number | null | undefined, locale: string): string {
  return formatNumber(value, locale);
}

export function share(part: string | null | undefined, total: string | null | undefined, locale: string): string {
  return formatSpendShare(part, total, locale);
}

export function rate(part: string | null | undefined, total: string | null | undefined, locale: string, digits = 2): string {
  return decimalSharePercent(part, total, locale, digits);
}

export function shareWidth(part: string | null | undefined, total: string | null | undefined): number | null {
  return decimalSharePercentValue(part, total, 2);
}

const SCALE = 10n ** 18n;

function parseScaled(raw: string | null | undefined): bigint | null {
  if (raw === null || raw === undefined || raw === '') return null;
  const match = /^(-?)(\d+)(?:\.(\d+))?$/.exec(raw.trim());
  if (!match) return null;
  const fraction = (match[3] ?? '').padEnd(18, '0').slice(0, 18);
  const value = BigInt(match[2]) * SCALE + BigInt(fraction || '0');
  return match[1] === '-' ? -value : value;
}

function scaledToDecimal(value: bigint): string {
  const negative = value < 0n;
  const absolute = negative ? -value : value;
  const whole = absolute / SCALE;
  const fraction = (absolute % SCALE).toString().padStart(18, '0').replace(/0+$/, '');
  return `${negative ? '-' : ''}${whole}${fraction ? `.${fraction}` : ''}`;
}

export function subtractMoney(first: string | null | undefined, second: string | null | undefined): string | null {
  const a = parseScaled(first);
  const b = parseScaled(second);
  if (a === null || b === null) return null;
  return scaledToDecimal(a - b);
}

export function sumMoney(values: ReadonlyArray<string | null | undefined>): string | null {
  let total = 0n;
  let any = false;
  for (const value of values) {
    const parsed = parseScaled(value);
    if (parsed === null) continue;
    any = true;
    total += parsed;
  }
  return any ? scaledToDecimal(total) : null;
}

export function averageMoney(raw: string | null | undefined, count: number): string | null {
  const parsed = parseScaled(raw);
  if (parsed === null || count <= 0) return null;
  return scaledToDecimal(parsed / BigInt(count));
}

/** Exact average USD per 1M tokens, built from decimal strings and integer tokens. */
export function unitPrice(amountRaw: string | null | undefined, tokens: number | null | undefined, locale: string): string {
  const amount = parseScaled(amountRaw);
  if (amount === null || !tokens || tokens <= 0) return DASH;
  const perMillion = amount * 1_000_000n / BigInt(tokens);
  return formatUsd(scaledToDecimal(perMillion), locale, { minFractionDigits: 2, maxFractionDigits: 3 });
}

export function activeDays(days: readonly ConsumptionDay[]): ConsumptionDay[] {
  return days.filter((day) => day.state !== 'empty');
}

export function shortDay(day: string): string {
  const match = /^\d{4}-(\d{2})-(\d{2})$/.exec(day);
  return match ? `${match[1]}.${match[2]}` : day;
}

export function weekday(day: string, locale: string): string {
  const date = new Date(`${day}T00:00:00Z`);
  if (Number.isNaN(date.getTime())) return '';
  return new Intl.DateTimeFormat(locale, { weekday: 'short', timeZone: 'UTC' }).format(date);
}

export function savedOf(totals: ConsumptionTotals | undefined): string | null {
  if (!totals) return null;
  return subtractMoney(totals.listedUsd, totals.actualUsd);
}

export function effectiveRateOf(totals: ConsumptionTotals | undefined, locale: string): string {
  return rate(totals?.actualUsd, totals?.listedUsd, locale, 2);
}

export function discountRateOf(totals: ConsumptionTotals | undefined, locale: string): string {
  return rate(savedOf(totals), totals?.listedUsd, locale, 2);
}

export function coverageWidthOf(totals: ConsumptionTotals | undefined): number | null {
  if (!totals) return null;
  const denominator = totals.matched + totals.pending + totals.unknown;
  if (denominator <= 0) return null;
  return Math.max(0, Math.min(100, (totals.matched / denominator) * 100));
}

export function groupValue(group: ConsumptionGroup, field: 'combinedActualUsd' | 'actualUsd' | 'listedUsd'): string | null {
  return group[field];
}

export function reportTotals(report?: ConsumptionReport): ConsumptionTotals | undefined {
  return report?.totals;
}

/** Day state label key is the existing cost.trend.dayState.* dictionary. */
export function dayStateKey(state: string): string {
  return `trend.dayState.${state}`;
}
