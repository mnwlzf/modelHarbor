// FR-UI-031: pure derivations for the read-only backfill detail page.
// No React / antd / i18n imports so web/tests can import this module directly.
// The backend returns raw cursor + page-read state; every cause label and status here is
// derived from that state, never guessed from parameters the API did not return.
import type {
  BillingRepairAction,
  BillingBackfillDetail,
  BillingBackfillRead,
  BillingBackfillScope,
  BillingTaskRepairInput,
} from '../../api/types.ts';
import { dayTaskNotice, type DayTaskNotice } from './log-probe-model.ts';

export type BackfillStatus = 'replay' | 'overdue' | 'never' | 'waiting' | 'paused' | 'error' | 'paging' | DayTaskNotice;
export type BackfillCategory = 'all' | 'replay' | 'overdue' | 'never';
export type ReadVerdictKind = 'failed' | 'checkpoint' | 'advanced' | 'stuck' | 'back' | 'unknown';
export type ReadVerdictTone = 'danger' | 'warning' | 'success' | 'neutral';
export type CursorCell = 'head' | 'checkpoint' | 'tail';
export type CursorLetter = 'H' | 'C' | 'T';

export interface BackfillScopeView {
  key: string;
  scope: BillingBackfillScope;
  status: BackfillStatus;
  /** (page - 1) * pageSize >= total, only meaningful when total is known (>= 0). */
  emptyPage: boolean;
  overdue: boolean;
  /** Page reads for this scope, newest first (all outcomes). */
  reads: BillingBackfillRead[];
  latestRead: BillingBackfillRead | null;
  /** Newest committed read; failed reads never contribute cursor/records evidence. */
  latestCommitted: BillingBackfillRead | null;
  /** Newest read that hit the persisted checkpoint (entered lookback). */
  hitRead: BillingBackfillRead | null;
}

export interface CursorPoint {
  letter: CursorLetter;
  cls: CursorCell;
  time: string;
  id: number;
}

export interface CursorMarker {
  key: string;
  letters: CursorLetter[];
  cls: CursorCell;
  /** 6..94 percent along the lane, newest on the left and oldest on the right (mirrors the approved design). */
  position: number;
  time: string;
  id: number;
}

export interface CursorLane {
  points: CursorPoint[];
  markers: CursorMarker[];
}

export interface BackfillModel {
  views: BackfillScopeView[];
  readsByScope: Map<string, BillingBackfillRead[]>;
  now: number;
}

export interface ScopeCounts {
  all: number;
  replay: number;
  overdue: number;
  never: number;
  error: number;
  paused: number;
}

export interface ReadSummary {
  /** Full-window sample size reported by the scopes (sum of readsInWindow). */
  inWindow: number;
  /** Rows actually returned in this payload (hard-capped at 200). */
  sample: number;
  stuck: number;
  failed: number;
  capped: boolean;
}

export interface ReadVerdict {
  kind: ReadVerdictKind;
  tone: ReadVerdictTone;
}

export const READ_SAMPLE_LIMIT = 200;

const RANK: Record<BackfillStatus, number> = {
  replay: 0,
  error: 1,
  paused: 2,
  overdue: 3,
  never: 4,
  waiting: 5,
  deepScan: 5,
  paging: 5,
  roundReset: 6,
};

function isFiniteTime(value: string | null | undefined): boolean {
  return Boolean(value) && Number.isFinite(Date.parse(value as string));
}

function idOf(value: number | string | null | undefined): number | null {
  if (value === null || value === undefined) return null;
  const parsed = typeof value === 'number' ? value : Number(value);
  if (!Number.isFinite(parsed) || parsed === 0) return null;
  return parsed;
}

// FR-BILL-046: billing_tasks identity keeps the exact upstream model spelling. The display
// `model` is canonicalised, so two tasks such as DeepSeek-V4.1-Flash and deepseek-v4.1-flash
// on the same account/day must never share a UI key or a repair target.
export function taskIdentity(value: { model: string; taskModel?: string | null }): string {
  return value.taskModel || value.model;
}

export function scopeKey(scope: Pick<BillingBackfillScope, 'accountId' | 'model' | 'taskModel' | 'day'>): string {
  return `${scope.accountId}|${taskIdentity(scope)}|${scope.day}`;
}

export function readMatchesScope(
  read: Pick<BillingBackfillRead, 'accountId' | 'model' | 'taskModel' | 'day'>,
  scope: Pick<BillingBackfillScope, 'accountId' | 'model' | 'taskModel' | 'day'>,
): boolean {
  return (
    read.accountId === scope.accountId &&
    read.day === scope.day &&
    taskIdentity(read) === taskIdentity(scope) &&
    read.model === scope.model
  );
}

/** Recommended manual repair: clear a missing checkpoint, otherwise only restart the round. */
export function suggestedRepairAction(scope: Pick<BillingBackfillScope, 'lastError'>): BillingRepairAction {
  return scope.lastError === 'checkpoint_missing' ? 'clear_checkpoint' : 'restart_round';
}

/** Build the exact API input: the case-sensitive taskModel + the snapshot's cursorVersion. */
export function repairInputFor(
  scope: Pick<BillingBackfillScope, 'accountId' | 'taskModel' | 'day' | 'cursorVersion'>,
  action: BillingRepairAction,
): BillingTaskRepairInput {
  return {
    accountId: scope.accountId,
    model: scope.taskModel,
    day: scope.day,
    action,
    expectedCursorVersion: scope.cursorVersion,
  };
}

/** A failed read carries either outcome=failed or a stable errorCode. */
export function isFailedRead(read: Pick<BillingBackfillRead, 'outcome' | 'errorCode'>): boolean {
  return read.outcome === 'failed' || Boolean(read.errorCode);
}

export function isCommittedRead(read: Pick<BillingBackfillRead, 'outcome' | 'errorCode'>): boolean {
  return !isFailedRead(read);
}

export function scopeOverdue(scope: Pick<BillingBackfillScope, 'nextAt'>, nowMs: number): boolean {
  return isFiniteTime(scope.nextAt) && Date.parse(scope.nextAt as string) <= nowMs;
}

/** Empty page = the page's first offset is already past the known total. Unknown total => false. */
export function isScopeEmptyPage(scope: Pick<BillingBackfillScope, 'page' | 'pageSize' | 'total'>): boolean {
  if (!Number.isFinite(scope.total) || scope.total < 0) return false;
  return (Math.max(1, scope.page) - 1) * Math.max(1, scope.pageSize) >= scope.total;
}

// FR-UI-031: a day task can legitimately scan many pages. Only backend no-progress
// evidence can promote that work to replay. Legacy model scopes retain their rules.
export function classifyScope(scope: BillingBackfillScope, nowMs: number): BackfillStatus {
  if (scope.paused) return 'paused';
  const notice = dayTaskNotice(scope.lastError);
  if (notice) return scope.stalled ? 'replay' : notice;
  if (scope.lastError) return 'error';
  if (taskIdentity(scope) === '*') {
    if (scope.stalled) return 'replay';
    if (scope.page > 1) return 'paging';
  }
  if (scope.page > 1) return 'replay';
  if (!scope.lastAt) return 'never';
  if (scopeOverdue(scope, nowMs)) return 'overdue';
  return 'waiting';
}

function newestFirst(reads: readonly BillingBackfillRead[]): BillingBackfillRead[] {
  return [...reads].sort((a, b) => {
    const left = Date.parse(a.at);
    const right = Date.parse(b.at);
    if (Number.isFinite(left) && Number.isFinite(right) && left !== right) return right - left;
    return 0;
  });
}

export function buildReadsByScope(
  reads: readonly BillingBackfillRead[] | null | undefined,
): Map<string, BillingBackfillRead[]> {
  const grouped = new Map<string, BillingBackfillRead[]>();
  for (const read of newestFirst(reads ?? [])) {
    const key = scopeKey(read);
    const list = grouped.get(key);
    if (list) list.push(read);
    else grouped.set(key, [read]);
  }
  return grouped;
}

/**
 * Turn the raw payload into risk-ordered scope views. The API still returns all scopes;
 * ordering, status, empty-page and per-scope read slices are purely display derivations.
 */
export function buildBackfillModel(data: Pick<BillingBackfillDetail, 'generatedAt' | 'scopes' | 'reads'>): BackfillModel {
  const parsedNow = Date.parse(data.generatedAt);
  const now = Number.isFinite(parsedNow) ? parsedNow : Date.now();
  const readsByScope = buildReadsByScope(data.reads);
  const views = (data.scopes ?? []).map<BackfillScopeView>((scope) => {
    const key = scopeKey(scope);
    const reads = readsByScope.get(key) ?? [];
    return {
      key,
      scope,
      status: classifyScope(scope, now),
      emptyPage: isScopeEmptyPage(scope),
      overdue: scopeOverdue(scope, now),
      reads,
      latestRead: reads[0] ?? null,
      latestCommitted: reads.find((read) => isCommittedRead(read)) ?? null,
      hitRead: reads.find((read) => read.checkpointHit) ?? null,
    };
  });
  views.sort(
    (a, b) =>
      RANK[a.status] - RANK[b.status] ||
      (b.scope.readsInWindow ?? 0) - (a.scope.readsInWindow ?? 0) ||
      (a.scope.accountName || '').localeCompare(b.scope.accountName || '') ||
      (a.scope.model || '').localeCompare(b.scope.model || '') ||
      (a.scope.day || '').localeCompare(b.scope.day || ''),
  );
  return { views, readsByScope, now };
}

export function scopeSearchText(scope: Pick<BillingBackfillScope, 'accountName' | 'siteName' | 'model' | 'taskModel' | 'day'>): string {
  return `${scope.model} ${scope.taskModel ?? ''} ${scope.accountName ?? ''} ${scope.siteName ?? ''} ${scope.day} ${scope.accountName ?? ''} · ${scope.model}`.toLowerCase();
}

export function matchesScopeQuery(
  scope: Pick<BillingBackfillScope, 'accountName' | 'siteName' | 'model' | 'taskModel' | 'day'>,
  query: string,
): boolean {
  const normalized = query.trim().toLowerCase();
  return normalized === '' || scopeSearchText(scope).includes(normalized);
}

export function filterScopeViews(
  views: readonly BackfillScopeView[],
  category: BackfillCategory,
  query: string,
): BackfillScopeView[] {
  return views.filter(
    (view) => (category === 'all' || view.status === category) && matchesScopeQuery(view.scope, query),
  );
}

export function scopeCounts(views: readonly BackfillScopeView[]): ScopeCounts {
  const counts: ScopeCounts = { all: views.length, replay: 0, overdue: 0, never: 0, error: 0, paused: 0 };
  for (const view of views) {
    if (view.status === 'replay') counts.replay += 1;
    else if (view.status === 'overdue') counts.overdue += 1;
    else if (view.status === 'never') counts.never += 1;
    else if (view.status === 'error') counts.error += 1;
    else if (view.status === 'paused') counts.paused += 1;
  }
  return counts;
}

/** Most common stuck page among replay scopes; defaults to 2 so labels stay stable with no replay. */
export function replayPage(views: readonly BackfillScopeView[]): number {
  const pages = new Map<number, number>();
  for (const view of views) {
    if (view.status !== 'replay') continue;
    const page = view.scope.page;
    pages.set(page, (pages.get(page) ?? 0) + 1);
  }
  let best = 2;
  let bestCount = 0;
  for (const [page, count] of [...pages.entries()].sort((a, b) => a[0] - b[0])) {
    if (count > bestCount) {
      best = page;
      bestCount = count;
    }
  }
  return best;
}

/**
 * Verdict of one page-read row. A failed read must never be reported as "advanced" or
 * "stuck"; legacy rows without a recorded nextPage stay unknown rather than guessed.
 */
export function readVerdict(
  read: Pick<BillingBackfillRead, 'outcome' | 'errorCode' | 'checkpointHit' | 'nextPage' | 'page'>,
): ReadVerdict {
  if (isFailedRead(read)) return { kind: 'failed', tone: 'danger' };
  if (read.checkpointHit) return { kind: 'checkpoint', tone: 'warning' };
  if (read.nextPage === null || read.nextPage === undefined || read.nextPage <= 0) {
    return { kind: 'unknown', tone: 'neutral' };
  }
  if (read.nextPage > read.page) return { kind: 'advanced', tone: 'success' };
  if (read.nextPage < read.page) return { kind: 'back', tone: 'warning' };
  return { kind: 'stuck', tone: 'danger' };
}

export function summarizeReads(
  views: readonly BackfillScopeView[],
  reads: readonly BillingBackfillRead[] | null | undefined,
): ReadSummary {
  const sampleReads = reads ?? [];
  let inWindow = 0;
  for (const view of views) {
    const reported = view.scope.readsInWindow;
    inWindow += Number.isFinite(reported) ? reported : view.reads.length;
  }
  const stuck = sampleReads.filter((read) => {
    const kind = readVerdict(read).kind;
    return kind === 'stuck' || kind === 'back';
  }).length;
  return {
    inWindow,
    sample: sampleReads.length,
    stuck,
    failed: sampleReads.filter((read) => isFailedRead(read)).length,
    capped: sampleReads.length >= READ_SAMPLE_LIMIT,
  };
}

/**
 * H/C/T cursor lane: H = this round's head, C = the old checkpoint still being looked back
 * to, T = the oldest position this round has read. Markers with the same timestamp+id are
 * grouped; positions run newest (left) -> oldest (right), matching the approved layout.
 */
export function cursorLane(
  scope: Pick<
    BillingBackfillScope,
    'headTime' | 'headId' | 'tailTime' | 'tailId' | 'checkpointTime' | 'checkpointId'
  >,
): CursorLane {
  const points: CursorPoint[] = [];
  const add = (letter: CursorLetter, cls: CursorCell, time: string | null, rawId: number | string | null) => {
    const id = idOf(rawId);
    if (!isFiniteTime(time) || id === null) return;
    points.push({ letter, cls, time: time as string, id });
  };
  add('H', 'head', scope.headTime, scope.headId);
  add('C', 'checkpoint', scope.checkpointTime, scope.checkpointId);
  add('T', 'tail', scope.tailTime, scope.tailId);

  const grouped = new Map<string, CursorMarker>();
  for (const point of points) {
    const key = `${point.time}|${point.id}`;
    const existing = grouped.get(key);
    if (existing) {
      existing.letters.push(point.letter);
    } else {
      grouped.set(key, {
        key,
        letters: [point.letter],
        cls: point.cls,
        position: 50,
        time: point.time,
        id: point.id,
      });
    }
  }
  const stamps = [...grouped.values()]
    .map((marker) => Date.parse(marker.time))
    .filter((value) => Number.isFinite(value));
  if (stamps.length > 0) {
    const newest = Math.max(...stamps);
    const oldest = Math.min(...stamps);
    for (const marker of grouped.values()) {
      const at = Date.parse(marker.time);
      const raw = newest === oldest ? 50 : 6 + ((newest - at) / (newest - oldest)) * 88;
      marker.position = Math.round(raw * 100) / 100;
    }
  }
  return { points, markers: [...grouped.values()] };
}
