import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import {
  classifyScope,
  isNormalWritebackStalled,
  parseUpstreamFailedDismissedRows,
  reconcileUpstreamFailedDismissedRows,
  shouldShowUpstreamFailedNotice,
  splitPendingFreshness,
  UPSTREAM_FAILED_DISMISSED_STORAGE_KEY,
  type PendingFreshnessSignals,
  type ScopeStatusInput,
} from '../src/features/log-probe/log-probe-model.ts';

const healthyPage2: ScopeStatusInput = {
  page: 2,
  lastAt: '2026-12-21T11:05:52.799477689Z',
  lastError: '',
  lookback: true,
  stalled: false,
};

test('a healthy page-2 lookback is normal activity, not a stalled cursor', () => {
  const result = classifyScope(healthyPage2);
  assert.deepEqual(result, { status: 'lookback', tone: 'geekblue', rank: 3 });
  assert.notEqual(result.status, 'stalled');
  assert.notEqual(result.tone, 'red');
});

test('lookback on later pages and ordinary inner pages are also non-error states', () => {
  assert.deepEqual(classifyScope({ ...healthyPage2, page: 3 }), { status: 'lookback', tone: 'geekblue', rank: 3 });
  assert.deepEqual(classifyScope({ ...healthyPage2, page: 2, lookback: false }), { status: 'scanning', tone: 'cyan', rank: 4 });
  assert.deepEqual(classifyScope({ ...healthyPage2, page: 1, lookback: false }), { status: 'queued', tone: 'default', rank: 5 });
});

test('only backend-proven stalled rereads receive the red cursor warning', () => {
  const result = classifyScope({ ...healthyPage2, stalled: true });
  assert.deepEqual(result, { status: 'stalled', tone: 'red', rank: 0 });
});

test('checkpoint, never-read and default states keep their distinct statuses', () => {
  assert.deepEqual(classifyScope({ ...healthyPage2, page: 1, lookback: false, lastError: 'checkpoint_missing' }), { status: 'checkpoint', tone: 'orange', rank: 1 });
  assert.deepEqual(classifyScope({ ...healthyPage2, page: 1, lookback: false, lastError: 'checkpoint_abandoned' }), { status: 'checkpoint', tone: 'orange', rank: 1 });
  assert.deepEqual(classifyScope({ page: 1, lastAt: null, lastError: '', lookback: false, stalled: false }), { status: 'never', tone: 'blue', rank: 2 });
  assert.deepEqual(classifyScope({ ...healthyPage2, page: 1, lookback: false, lastAt: null }), { status: 'never', tone: 'blue', rank: 2 });
});

test('log probe copy no longer treats page 2 as a stalled cursor', () => {
  for (const language of ['zh-CN', 'en-US']) {
    const raw = JSON.parse(requireText(`../src/locales/${language}/logProbe.json`)) as {
      status: Record<string, string>;
      diag: { cursor: { title: string; body: string } };
      drawer: Record<string, string>;
    };
    assert.equal(raw.status.p2, undefined);
    assert.ok(raw.status.lookback);
    assert.ok(raw.status.stalled);
    assert.equal(raw.status.lookback, language === 'zh-CN' ? '回看中' : 'Lookback');
    assert.doesNotMatch(raw.diag.cursor.title, /停在第 2 页|page 2/i);
    for (const key of ['noteP2', 'noteP2Approx', 'meaningP2']) assert.equal(raw.drawer[key], undefined);
  }
});

const failedOnly: PendingFreshnessSignals = {
  pendingRows: 3,
  normalPendingRows: 0,
  oldestPendingMinutes: 265,
  upstreamFailedPendingRows: 3,
  oldestUpstreamFailedPendingMinutes: 265,
  oldestNormalPendingMinutes: null,
  targetDelaySeconds: 300,
  paused: false,
};

test('upstream-failed pending rows stay in the total but never trigger the writeback-stall P0', () => {
  assert.deepEqual(splitPendingFreshness(failedOnly), {
    normalRows: 0,
    failedRows: 3,
    oldestNormalMinutes: null,
    oldestFailedMinutes: 265,
  });
  // 19 minutes without a match and 4h25m old failed rows would both have tripped the old alert.
  assert.equal(isNormalWritebackStalled(failedOnly, 19 * 60_000), false);
  assert.equal(isNormalWritebackStalled(failedOnly, null), false);
});

test('normal pending backlog drives the stall alert with its own oldest age', () => {
  const mixed: PendingFreshnessSignals = {
    ...failedOnly,
    pendingRows: 4,
    normalPendingRows: 1,
    oldestNormalPendingMinutes: 4,
    oldestPendingMinutes: 265,
  };
  assert.deepEqual(splitPendingFreshness(mixed), {
    normalRows: 1,
    failedRows: 3,
    oldestNormalMinutes: 4,
    oldestFailedMinutes: 265,
  });
  assert.equal(isNormalWritebackStalled(mixed, 60_000), false);
  assert.equal(isNormalWritebackStalled({ ...mixed, oldestNormalPendingMinutes: 6 }, 60_000), true);
  assert.equal(isNormalWritebackStalled(mixed, 6 * 60_000), true);
  assert.equal(isNormalWritebackStalled({ ...mixed, paused: true }, 6 * 60_000), false);
});

test('freshness without split fields falls back conservatively to the full pending queue', () => {
  const legacy = {
    pendingRows: 2,
    oldestPendingMinutes: 7,
    targetDelaySeconds: 300,
    paused: false,
  } satisfies PendingFreshnessSignals;
  assert.deepEqual(splitPendingFreshness(legacy), {
    normalRows: 2,
    failedRows: 0,
    oldestNormalMinutes: 7,
    oldestFailedMinutes: null,
  });
  assert.equal(isNormalWritebackStalled(legacy, 60_000), true);
});

test('upstream-failed notice dismissal only hides the acknowledged row count and returns for a larger backlog', () => {
  assert.equal(UPSTREAM_FAILED_DISMISSED_STORAGE_KEY, 'mh.logProbe.upstreamFailed.dismissedRows');
  assert.equal(shouldShowUpstreamFailedNotice(4, 0), true);
  assert.equal(shouldShowUpstreamFailedNotice(4, 4), false);
  assert.equal(shouldShowUpstreamFailedNotice(5, 4), true);
  assert.equal(shouldShowUpstreamFailedNotice(0, 0), false);

  const lowered = reconcileUpstreamFailedDismissedRows(3, 4);
  assert.equal(lowered, 3);
  assert.equal(shouldShowUpstreamFailedNotice(4, lowered), true, 'a backlog that shrinks and regrows is new');

  const cleared = reconcileUpstreamFailedDismissedRows(0, 4);
  assert.equal(cleared, 0);
  assert.equal(shouldShowUpstreamFailedNotice(1, cleared), true, 'a later first failure shows again after the queue clears');
});

test('missing or malformed dismissal storage falls back to showing the notice', () => {
  assert.equal(parseUpstreamFailedDismissedRows(null), 0);
  assert.equal(parseUpstreamFailedDismissedRows('4'), 4);
  assert.equal(parseUpstreamFailedDismissedRows('0'), 0);
  assert.equal(parseUpstreamFailedDismissedRows('-2'), 0);
  assert.equal(parseUpstreamFailedDismissedRows('4.5'), 0);
  assert.equal(parseUpstreamFailedDismissedRows('not-a-number'), 0);
});

test('log probe wires the upstream-failed alert to an accessible local close action', () => {
  const source = requireText('../src/features/log-probe/LogProbePage.tsx');
  const wired = source.match(
    /<Alert[\s\S]*?className="mh-lp-upstream-failed"[\s\S]*?closable=\{\{\s*'aria-label':\s*t\('upstreamFailed\.dismiss'\)\s*\}\}[\s\S]*?onClose=\{dismissUpstreamFailed\}/,
  );
  assert.ok(wired, 'the warning alert should be closable with a localized name and local dismiss handler');
  assert.match(source, /useState\(readDismissedUpstreamFailedRows\)/);
  assert.match(source, /showUpstreamFailed \?/);
  assert.match(source, /localStorage\.setItem\(UPSTREAM_FAILED_DISMISSED_STORAGE_KEY/);
  const css = requireText('../src/features/log-probe/LogProbePage.css');
  assert.match(css, /\.mh-lp-upstream-failed \.ant-alert-close-icon:focus-visible\s*\{[^}]*outline\s*:\s*2px solid var\(--lp-brand\)/);

  for (const language of ['zh-CN', 'en-US']) {
    const raw = JSON.parse(requireText(`../src/locales/${language}/logProbe.json`)) as {
      upstreamFailed: { dismiss?: string };
    };
    assert.ok(raw.upstreamFailed.dismiss?.trim());
  }
});

test('the log probe page scrolls itself when the flush shell is shorter than its content', () => {
  const css = requireText('../src/features/log-probe/LogProbePage.css');
  const pageRules = [...css.matchAll(/\.mh-lp-page\s*\{([^{}]*)\}/g)].map((match) => match[1]).join(';');
  assert.match(pageRules, /display\s*:\s*flex/);
  assert.match(pageRules, /flex\s*:\s*1 1 auto/);
  assert.match(pageRules, /min-height\s*:\s*0/);
  assert.match(pageRules, /overflow-y\s*:\s*auto/);
  assert.match(css, /\.mh-lp-page\s*>\s*\*\s*\{\s*flex\s*:\s*none\s*\}/);
});

function requireText(relative: string): string {
  // Small local wrapper keeps the test free of runtime path aliases.
  return readFileSync(new URL(relative, import.meta.url), 'utf8');
}
