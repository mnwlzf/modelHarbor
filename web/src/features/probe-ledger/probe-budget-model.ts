// FR-POOL-050/051: pure read-only view helpers for the ledger's `probeBudget`
// observation. The snapshot field is optional (old servers omit it), and every
// numeric cell stays `null` when the backend did not send a real value — the UI
// renders those as a dash instead of inventing 0.

import type {
  ProbeBudgetAccount,
  ProbeBudgetBorrower,
  ProbeBudgetEntry,
} from '../../api/types.ts';

export interface ProbeBudgetView {
  /** `probeBudget` itself exists on the snapshot. */
  known: boolean;
  /** ISO instant the budget projection was generated, when provided. */
  generatedAt: string | null;
  /** `accounts` was really an array (an empty array is a known empty list). */
  accountsKnown: boolean;
  /** `entries` was really an array (an empty array is a known empty list). */
  entriesKnown: boolean;
  accounts: ProbeBudgetAccount[];
  entries: ProbeBudgetEntry[];
}

const EMPTY_VIEW: ProbeBudgetView = {
  known: false,
  generatedAt: null,
  accountsKnown: false,
  entriesKnown: false,
  accounts: [],
  entries: [],
};

/** Normalise the optional `probeBudget` snapshot without turning absence into zero. */
export function probeBudgetView(raw: unknown): ProbeBudgetView {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return { ...EMPTY_VIEW };
  const source = raw as { accounts?: unknown; entries?: unknown; generatedAt?: unknown };
  const accountsKnown = Array.isArray(source.accounts);
  const entriesKnown = Array.isArray(source.entries);
  return {
    known: true,
    generatedAt: typeof source.generatedAt === 'string' && source.generatedAt !== '' ? source.generatedAt : null,
    accountsKnown,
    entriesKnown,
    accounts: accountsKnown
      ? (source.accounts as unknown[]).filter(
          (item): item is ProbeBudgetAccount => Boolean(item) && typeof item === 'object',
        )
      : [],
    entries: entriesKnown
      ? (source.entries as unknown[]).filter(
          (item): item is ProbeBudgetEntry => Boolean(item) && typeof item === 'object',
        )
      : [],
  };
}

/** A real finite non-negative count, or `null` when the field is absent/invalid. */
export function budgetCount(value: unknown): number | null {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0 ? value : null;
}

/** Only well-formed borrower rows are rendered; a missing list stays empty. */
export function budgetBorrowers(value: unknown): ProbeBudgetBorrower[] {
  if (!Array.isArray(value)) return [];
  return value.filter(
    (item): item is ProbeBudgetBorrower =>
      Boolean(item) && typeof item === 'object' && typeof (item as { accountId?: unknown }).accountId === 'number',
  );
}
