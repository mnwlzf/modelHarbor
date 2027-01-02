// FR-BILL-037 / FR-UI-029：日志探针作用域判定只依据游标的真实推进证据。
// page==2 既可能是正常的检查点回看，也可能是旧版本的卡死形态，不能作为独立判据。
import type { BillingScope } from '../../api/types.ts';

// FR-UI-029 / FR-UI-031: these lastError values describe scheduling, not failed reads.
export type DayTaskNotice = 'roundReset' | 'deepScan';

export function dayTaskNotice(code: string): DayTaskNotice | null {
  if (code === 'stale_in_progress_reset') return 'roundReset';
  if (code === 'head_window_exhausted') return 'deepScan';
  return null;
}

export function hasScopeError(scope: Pick<BillingScope, 'lastError'>): boolean {
  return Boolean(scope.lastError) && !dayTaskNotice(scope.lastError);
}

export type ScopeStatus = 'stalled' | 'checkpoint' | 'never' | 'lookback' | 'scanning' | 'queued' | DayTaskNotice;

export interface ScopeStatusInput {
  page: number;
  lastAt: string | null;
  lastError: string;
  lookback: boolean;
  stalled: boolean;
}

export interface ScopeStatusClassification {
  status: ScopeStatus;
  tone: 'red' | 'orange' | 'blue' | 'geekblue' | 'cyan' | 'default';
  rank: number;
}

// stalled 由后端按连续无进展读取次数（默认 ≥3 次）给出：整页重叠时后端会向更旧页推进追赶，
// 但只有越过旧 tail / 检查点或完成一轮才算进展；正常 lookback 不计入。
export function classifyScope(scope: ScopeStatusInput): ScopeStatusClassification {
  if (scope.stalled) return { status: 'stalled', tone: 'red', rank: 0 };
  if (scope.lastError === 'checkpoint_missing' || scope.lastError === 'checkpoint_abandoned') return { status: 'checkpoint', tone: 'orange', rank: 1 };
  const notice = dayTaskNotice(scope.lastError);
  if (notice === 'deepScan') return { status: notice, tone: 'blue', rank: 4 };
  if (notice === 'roundReset') return { status: notice, tone: 'default', rank: 6 };
  if (!scope.lastAt) return { status: 'never', tone: 'blue', rank: 2 };
  if (scope.lookback) return { status: 'lookback', tone: 'geekblue', rank: 3 };
  if (scope.page > 1) return { status: 'scanning', tone: 'cyan', rank: 4 };
  return { status: 'queued', tone: 'default', rank: 5 };
}

export type ScopeSignals = Pick<BillingScope, 'page' | 'lastAt' | 'lastError' | 'lookback' | 'stalled'>;

export interface PendingFreshnessSignals {
  pendingRows: number;
  targetDelaySeconds: number;
  paused: boolean;
  // 旧后端可能尚未返回拆分字段；此时保守回退到全量 pendingRows / oldestPendingMinutes。
  oldestPendingMinutes?: number | null;
  normalPendingRows?: number;
  oldestNormalPendingMinutes?: number | null;
  upstreamFailedPendingRows?: number;
  oldestUpstreamFailedPendingMinutes?: number | null;
}

export interface PendingSplit {
  normalRows: number;
  failedRows: number;
  oldestNormalMinutes: number | null;
  oldestFailedMinutes: number | null;
}

export const UPSTREAM_FAILED_DISMISSED_STORAGE_KEY = 'mh.logProbe.upstreamFailed.dismissedRows';

// FR-BILL-018 / FR-UI-029：待回写总量仍含上游失败待确认行；正常积压只看 normal 桶。
// 失败桶的金额仍是未知，不能补 0，也不能让长期无 usage 的失败调用触发回写停滞 P0。
export function splitPendingFreshness(freshness: PendingFreshnessSignals): PendingSplit {
  const failedRows = Math.max(0, freshness.upstreamFailedPendingRows ?? 0);
  const normalRows = freshness.normalPendingRows !== undefined
    ? Math.max(0, freshness.normalPendingRows)
    : Math.max(0, freshness.pendingRows - failedRows);
  const hasNormalBucket = freshness.normalPendingRows !== undefined;
  return {
    normalRows,
    failedRows,
    oldestNormalMinutes: hasNormalBucket ? (freshness.oldestNormalPendingMinutes ?? null) : (freshness.oldestPendingMinutes ?? null),
    oldestFailedMinutes: freshness.oldestUpstreamFailedPendingMinutes ?? null,
  };
}

function nonNegativeCount(value: number): number {
  return Number.isFinite(value) ? Math.max(0, Math.trunc(value)) : 0;
}

// FR-UI-029：上游失败待确认提示只按“已确认的待确认行数”本地收起，不改变任何告警口径。
export function parseUpstreamFailedDismissedRows(raw: string | null): number {
  if (raw === null) return 0;
  const rows = Number(raw);
  return Number.isSafeInteger(rows) && rows > 0 ? rows : 0;
}

export function shouldShowUpstreamFailedNotice(failedRows: number, dismissedRows: number): boolean {
  const failed = nonNegativeCount(failedRows);
  return failed > 0 && failed > nonNegativeCount(dismissedRows);
}

export function reconcileUpstreamFailedDismissedRows(failedRows: number, dismissedRows: number): number {
  const failed = nonNegativeCount(failedRows);
  const dismissed = nonNegativeCount(dismissedRows);
  return failed < dismissed ? failed : dismissed;
}

export function isNormalWritebackStalled(freshness: PendingFreshnessSignals, silentMs: number | null): boolean {
  const { normalRows, oldestNormalMinutes } = splitPendingFreshness(freshness);
  if (freshness.paused || normalRows <= 0) return false;
  return silentMs === null
    || silentMs > freshness.targetDelaySeconds * 1000
    || (oldestNormalMinutes ?? 0) * 60 > freshness.targetDelaySeconds;
}
