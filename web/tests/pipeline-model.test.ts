import test from 'node:test';
import assert from 'node:assert/strict';
import {
  PIPELINE_VISIBLE_CAP,
  PIPELINE_STATION_IDS,
  buildPipelineAccounts,
  chipPosition,
  isHealthyParked,
} from '../src/features/probe-canvas/pipeline-model.ts';
import type {
  CanvasExecutionEvent,
  CanvasFlow,
  CanvasModelFlow,
  CanvasNodeId,
  CanvasState,
  CanvasTone,
} from '../src/features/probe-canvas/canvas-contract.ts';

// FR-UI-044: the shared pipeline puts each model chip at the station of its
// most actionable real evidence state. These tests pin that mapping and the
// pure account aggregation; motion itself is only a CSS transition on a real
// station change (asserted by canvas-page.test.ts).

const STATIONS: readonly CanvasNodeId[] = PIPELINE_STATION_IDS;
const STATE_TONES: Record<string, CanvasTone> = {
  ready: 'good',
  disabled: 'muted',
  p0: 'danger',
  p1: 'warning',
  p2: 'info',
  budget: 'danger',
  pass: 'good',
  account: 'danger',
  site_gate: 'warning',
  waiting: 'muted',
  idle: 'good',
  off: 'muted',
  traffic_fresh: 'info',
  healthy: 'good',
  other: 'muted',
};

function state(id: string, count: number): CanvasState {
  return { id, label: id, tone: STATE_TONES[id] ?? 'muted', count, description: id };
}

function modelFlow(
  model: string,
  counts: Partial<Record<CanvasNodeId, Record<string, number>>>,
  overrides: Partial<CanvasModelFlow> = {},
): CanvasModelFlow {
  const total =
    overrides.total ??
    Object.values(counts.entry ?? {}).reduce((sum, value) => sum + value, 0);
  const nodes = STATIONS.map((id) => ({
    id,
    num: '00',
    name: id,
    eyebrow: '',
    tone: 'accent' as CanvasTone,
    metric: '0',
    metricUnit: '',
    headline: '',
    caption: '',
    states: Object.entries(counts[id] ?? {}).map(([stateId, count]) => state(stateId, count)),
    rowKind: id === 'execute' ? ('event' as const) : ('evidence' as const),
    defaultState: 'other',
  }));
  return {
    id: `10:20:model:${encodeURIComponent(model)}`,
    siteId: 10,
    accountId: 20,
    siteName: 'site-a',
    accountName: 'acct-a',
    model,
    protocols: ['chat'],
    tokenCount: 1,
    recentExecutions: 0,
    total,
    nodes,
    itemsFor: {},
    ...overrides,
  };
}

function execution(overrides: Partial<CanvasExecutionEvent> & Pick<CanvasExecutionEvent, 'id'>): CanvasExecutionEvent {
  return {
    tokenId: 100,
    model: 'alpha',
    protocol: 'chat',
    status: 'passed',
    at: '2026-12-26T03:00:00.000Z',
    atMs: Date.parse('2026-12-26T03:00:00.000Z'),
    ...overrides,
  };
}

function accountFlow(overrides: Partial<CanvasFlow> = {}): CanvasFlow {
  return {
    id: '10:20',
    siteId: 10,
    accountId: 20,
    siteName: 'site-a',
    accountName: 'acct-a',
    total: 3,
    nodes: [],
    itemsFor: {},
    ...overrides,
  };
}

test('chip position follows the most actionable real condition, not the model name', () => {
  const budget = chipPosition(
    modelFlow('due-behind-healthy', {
      entry: { ready: 3 },
      queue: { p0: 1, idle: 2 },
      gates: { budget: 1, idle: 2 },
      next: { healthy: 2, expired: 1 },
    }),
  );
  assert.deepEqual(budget, { station: 'gates', state: 'budget', tone: 'danger' });

  const siteGate = chipPosition(
    modelFlow('site-blocked', {
      entry: { ready: 2 },
      queue: { waiting: 1, idle: 1 },
      gates: { site_gate: 2 },
      next: { site_gate: 2 },
    }),
  );
  assert.deepEqual(siteGate, { station: 'gates', state: 'site_gate', tone: 'warning' });

  const accountBackoff = chipPosition(
    modelFlow('account-blocked', {
      entry: { account_backoff: 1 },
      queue: { waiting: 1 },
      gates: { account: 1 },
      next: { account_backoff: 1 },
    }),
  );
  assert.deepEqual(accountBackoff, { station: 'gates', state: 'account', tone: 'danger' });

  const p0 = chipPosition(
    modelFlow('p0-first', {
      entry: { ready: 3 },
      queue: { p0: 1, p1: 1, p2: 1 },
      gates: { pass: 3 },
      next: { review_due: 1, recovery_due: 2 },
    }),
  );
  assert.deepEqual(p0, { station: 'queue', state: 'p0', tone: 'danger' });

  const p1 = chipPosition(
    modelFlow('p1-next', {
      entry: { ready: 2 },
      queue: { p1: 1, p2: 1 },
      gates: { pass: 2 },
      next: { recovery_due: 2 },
    }),
  );
  assert.deepEqual(p1, { station: 'queue', state: 'p1', tone: 'warning' });

  const p2 = chipPosition(
    modelFlow('p2-last', {
      entry: { ready: 1 },
      queue: { p2: 1 },
      gates: { pass: 1 },
      next: { recovery_due: 1 },
    }),
  );
  assert.deepEqual(p2, { station: 'queue', state: 'p2', tone: 'info' });

  const traffic = chipPosition(
    modelFlow('traffic-renewed', {
      entry: { ready: 1 },
      queue: { waiting: 1 },
      gates: { waiting: 1 },
      next: { traffic_fresh: 1 },
    }),
  );
  assert.deepEqual(traffic, { station: 'next', state: 'traffic_fresh', tone: 'info' });

  const healthy = chipPosition(
    modelFlow('still-healthy', {
      entry: { ready: 1 },
      queue: { idle: 1 },
      gates: { idle: 1 },
      next: { healthy: 1 },
    }),
  );
  assert.deepEqual(healthy, { station: 'next', state: 'healthy', tone: 'good' });

  const disabled = chipPosition(
    modelFlow('all-disabled', {
      entry: { disabled: 2 },
      queue: { off: 2 },
      gates: { off: 2 },
      next: { disabled: 2 },
    }),
  );
  assert.deepEqual(disabled, { station: 'entry', state: 'disabled', tone: 'muted' });

  const mixedDisabled = chipPosition(
    modelFlow('partly-disabled', {
      entry: { ready: 1, disabled: 1 },
      queue: { idle: 1, off: 1 },
      gates: { idle: 1, off: 1 },
      next: { healthy: 1, disabled: 1 },
    }),
  );
  assert.deepEqual(mixedDisabled, { station: 'next', state: 'healthy', tone: 'good' });

  const noEvidence = chipPosition(
    modelFlow('event-only', {
      entry: { ready: 0 },
      queue: { idle: 0 },
      gates: { idle: 0 },
      next: { healthy: 0 },
    }, { total: 0, recentExecutions: 2 }),
  );
  assert.deepEqual(noEvidence, { station: 'next', state: 'other', tone: 'muted' }, 'event-only models never become chips; the neutral fallback is muted');
});

test('pipeline accounts keep real account totals, only evidence models as chips, and sorted real executions', () => {
  const healthy = modelFlow('z-healthy', {
    entry: { ready: 1 },
    queue: { idle: 1 },
    gates: { idle: 1 },
    next: { healthy: 1 },
  }, { protocols: ['chat', 'messages'], tokenCount: 2, total: 1, recentExecutions: 0 });
  const blocked = modelFlow('a-budget', {
    entry: { ready: 2 },
    queue: { p0: 2 },
    gates: { budget: 2 },
    next: { expired: 2 },
  }, { protocols: ['responses'], tokenCount: 1, total: 2, recentExecutions: 2 });
  const eventOnly = modelFlow('m-event-only', {
    entry: { ready: 0 },
    queue: { idle: 0 },
    gates: { idle: 0 },
    next: { healthy: 0 },
  }, { total: 0, recentExecutions: 1 });
  const executions = [
    execution({ id: 9, model: 'm-event-only', atMs: 3000, at: '2026-12-26T03:00:03.000Z', status: 'retry' }),
    execution({ id: 3, model: 'a-budget', atMs: 1000, at: '2026-12-26T03:00:01.000Z', status: 'failed' }),
    execution({ id: 5, model: 'a-budget', atMs: 2000, at: '2026-12-26T03:00:02.000Z', status: 'passed' }),
    execution({ id: 7, model: 'a-budget', atMs: 2500, at: '2026-12-26T03:00:02.500Z', status: 'odd-status' }),
  ];
  const [pipeline] = buildPipelineAccounts([
    accountFlow({
      total: 3,
      modelFlows: [healthy, eventOnly, blocked],
      executions,
    }),
  ]);
  assert.ok(pipeline);
  assert.equal(pipeline.total, 3, 'account evidence total is not rewritten by the pipeline view');
  assert.equal(pipeline.modelCount, 3, 'event-only model still counts as a model of the account');
  assert.deepEqual(pipeline.chips.map((chip) => chip.model), ['a-budget', 'z-healthy'], 'chips are station-ordered then name-ordered; event-only has no evidence chip');
  assert.deepEqual(pipeline.chips.map((chip) => chip.station), ['gates', 'next']);
  assert.deepEqual(pipeline.chips.map((chip) => chip.state), ['budget', 'healthy']);
  assert.deepEqual(pipeline.chips[0]?.protocols, ['responses']);
  assert.equal(pipeline.chips[0]?.tokenCount, 1);
  assert.equal(pipeline.chips[0]?.total, 2);
  assert.equal(pipeline.chips[0]?.recentExecutions, 2);
  assert.equal(pipeline.chips[1]?.tokenCount, 2);
  assert.deepEqual(pipeline.events.map((event) => event.id), [3, 5, 7, 9], 'events are sorted by real timestamp then id');
  assert.deepEqual(pipeline.eventCounts, { passed: 1, failed: 1, retry: 1, other: 1 });
  assert.equal(pipeline.flow.id, '10:20');
});

test('pipeline accounts tolerate missing optional model flows and executions', () => {
  const [pipeline] = buildPipelineAccounts([accountFlow()]);
  assert.ok(pipeline);
  assert.deepEqual(pipeline.chips, []);
  assert.deepEqual(pipeline.events, []);
  assert.deepEqual(pipeline.eventCounts, { passed: 0, failed: 0, retry: 0, other: 0 });
  assert.equal(pipeline.modelCount, 0);
});

test('healthy pool helper only parks healthy next-round models and keeps four capsules per station', () => {
  assert.equal(PIPELINE_VISIBLE_CAP, 4);
  assert.equal(isHealthyParked({ station: 'next', state: 'healthy' }), true);
  assert.equal(isHealthyParked({ station: 'next', state: 'traffic_fresh' }), false, 'traffic-renewed models stay on the main line');
  assert.equal(isHealthyParked({ station: 'queue', state: 'healthy' }), false, 'only the next-round station is a healthy pool');
  assert.equal(isHealthyParked({ station: 'gates', state: 'budget' }), false, 'blocked models are never parked as healthy');
  assert.equal(isHealthyParked({ station: 'queue', state: 'p0' }), false, 'a due/review model is in transit, not parked');
});
