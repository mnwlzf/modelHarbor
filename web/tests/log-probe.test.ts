import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import {
  classifyScope,
  isNormalWritebackStalled,
  splitPendingFreshness,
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
