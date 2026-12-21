// FR-BILL-037 / FR-UI-029：日志探针作用域判定只依据游标的真实推进证据。
// page==2 既可能是正常的检查点回看，也可能是旧版本的卡死形态，不能作为独立判据。
import type { BillingScope } from '../../api/types.ts';

export type ScopeStatus = 'stalled' | 'checkpoint' | 'never' | 'lookback' | 'scanning' | 'queued';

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

// stalled 由后端按连续无进展重试次数（默认 ≥3 次）给出；正常 lookback 不计入。
export function classifyScope(scope: ScopeStatusInput): ScopeStatusClassification {
  if (scope.stalled) return { status: 'stalled', tone: 'red', rank: 0 };
  if (scope.lastError === 'checkpoint_missing') return { status: 'checkpoint', tone: 'orange', rank: 1 };
  if (!scope.lastAt) return { status: 'never', tone: 'blue', rank: 2 };
  if (scope.lookback) return { status: 'lookback', tone: 'geekblue', rank: 3 };
  if (scope.page > 1) return { status: 'scanning', tone: 'cyan', rank: 4 };
  return { status: 'queued', tone: 'default', rank: 5 };
}

export type ScopeSignals = Pick<BillingScope, 'page' | 'lastAt' | 'lastError' | 'lookback' | 'stalled'>;
