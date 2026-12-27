// FR-POOL-050/051/052/056: pure, read-only mirror of the account-budget gate
// decisions used by the follow-up and first-probe workers.
//
// It intentionally does not write a reservation: the canvas and settings
// simulation only classify the current snapshot against the draft/saved policy.
// Missing observation is returned as `unknown`, never as permission or denial.

import type {
  ProbeAccountBudgetPolicy,
  ProbeBudgetAccount,
  ProbeFlowLedgerSiteUsage,
} from '../../api/types';

export type ProbeBudgetWorkKind = 'renewal' | 'retry' | 'conversion' | 'first' | 'manual';
export type ProbeBudgetGateCode =
  | 'ok'
  | 'budget_account'
  | 'budget_reserved'
  | 'budget_rate'
  | 'unknown'
  | 'legacy';

export interface ProbeBudgetGateDecision {
  allowed: boolean;
  known: boolean;
  code: ProbeBudgetGateCode;
  /** True only when the account's own quota cannot fit and a same-site lender is used. */
  borrowed: boolean;
}

export interface ProbeBudgetGateInput {
  policy: ProbeAccountBudgetPolicy | null | undefined;
  accounts: readonly ProbeBudgetAccount[] | null | undefined;
  /** Active-probe site usage array (ledger.siteProbeUsage), never first-probe siteUsage. */
  probeUsage: readonly ProbeFlowLedgerSiteUsage[] | null | undefined;
  siteId: number | null;
  accountId: number | null;
  kind: ProbeBudgetWorkKind;
}

function countOr(value: unknown): number {
  return typeof value === 'number' && Number.isFinite(value) ? Math.max(0, value) : 0;
}

function siteCapExceeded(
  capMinute: number,
  capHour: number,
  usage: ProbeFlowLedgerSiteUsage | undefined,
): boolean | null {
  if (!(capMinute > 0) && !(capHour > 0)) return false;
  if (!usage) return null;
  const minute = countOr(usage.minuteUsed);
  const hour = countOr(usage.hourUsed);
  return (capMinute > 0 && minute + 1 > capMinute) || (capHour > 0 && hour + 1 > capHour);
}

/**
 * Decide whether one automatic/manual probe could reserve budget right now.
 *
 * Mirrors persistence.ReserveProbeBudget:
 *   - explicit site caps are checked first (`budget_rate`);
 *   - manual is exempt but still not budget-blocked;
 *   - renewal uses own quota while protecting only the first-probe reserve;
 *   - first uses own quota while protecting due-renewal reserve;
 *   - retry/conversion protect both reserves and cannot borrow;
 *   - renewal/first may borrow only from a same-site account that has BOTH
 *     lendable minute and hour budget;
 *   - an exhausted own quota is `budget_account`, otherwise `budget_reserved`.
 */
export function evaluateProbeBudgetGate(input: ProbeBudgetGateInput): ProbeBudgetGateDecision {
  const policy = input.policy;
  if (!policy || policy.enabled === false) {
    return { allowed: true, known: true, code: 'legacy', borrowed: false };
  }
  if (!Array.isArray(input.accounts) || input.siteId === null || input.accountId === null) {
    return { allowed: false, known: false, code: 'unknown', borrowed: false };
  }
  const account = input.accounts.find((row) => row.accountId === input.accountId);
  if (!account) {
    return { allowed: false, known: false, code: 'unknown', borrowed: false };
  }
  if (input.kind === 'manual') {
    return { allowed: true, known: true, code: 'ok', borrowed: false };
  }

  const usage = input.probeUsage?.find((row) => row.siteId === input.siteId);
  const capBlocked = siteCapExceeded(
    countOr(policy.siteCapPerMinute),
    countOr(policy.siteCapPerHour),
    usage,
  );
  if (capBlocked === null) {
    return { allowed: false, known: false, code: 'unknown', borrowed: false };
  }
  if (capBlocked) {
    return { allowed: false, known: true, code: 'budget_rate', borrowed: false };
  }

  const baseMinute = countOr(account.baseMinute);
  const baseHour = countOr(account.baseHour);
  if (!(baseMinute > 0) || !(baseHour > 0)) {
    return { allowed: false, known: false, code: 'unknown', borrowed: false };
  }
  const usedOwnMinute = countOr(account.usedOwnMinute);
  const usedOwnHour = countOr(account.usedOwnHour);
  const dueMinute = countOr(account.reservedMinute);
  const dueHour = countOr(account.reservedHour);
  const firstMinute = countOr(account.firstReservedMinute);
  const firstHour = countOr(account.firstReservedHour);

  const holdMinute =
    input.kind === 'renewal' ? firstMinute : input.kind === 'first' ? dueMinute : dueMinute + firstMinute;
  const holdHour =
    input.kind === 'renewal' ? firstHour : input.kind === 'first' ? dueHour : dueHour + firstHour;
  const ownFits =
    usedOwnMinute + holdMinute < baseMinute && usedOwnHour + holdHour < baseHour;
  if (ownFits) {
    return { allowed: true, known: true, code: 'ok', borrowed: false };
  }

  const mayBorrow = input.kind === 'renewal' || input.kind === 'first';
  if (mayBorrow && policy.lendingEnabled !== false) {
    const lenderAvailable = input.accounts.some(
      (row) =>
        row.accountId !== input.accountId &&
        row.siteId === input.siteId &&
        countOr(row.lendableMinute) > 0 &&
        countOr(row.lendableHour) > 0,
    );
    if (lenderAvailable) {
      return { allowed: true, known: true, code: 'ok', borrowed: true };
    }
  }
  const exhausted = usedOwnMinute >= baseMinute || usedOwnHour >= baseHour;
  return exhausted
    ? { allowed: false, known: true, code: 'budget_account', borrowed: false }
    : { allowed: false, known: true, code: 'budget_reserved', borrowed: false };
}
