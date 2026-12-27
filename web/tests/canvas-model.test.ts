import test from 'node:test';
import assert from 'node:assert/strict';
import {
  CANVAS_NODE_IDS,
  CANVAS_SITE_PROBE_BUDGET_PER_HOUR,
  CANVAS_STATE_IDS,
  buildCanvasModel,
  canvasSiteProbeBudget,
} from '../src/features/probe-canvas/canvas-model.ts';
import type { CanvasModel } from '../src/features/probe-canvas/canvas-contract.ts';
import type {
  KeySources,
  ProbeBudgetAccount,
  ProbeFlowLedger,
  ProbeFlowLedgerEvent,
  ProbeFlowLedgerProbe,
  ProbeFlowLedgerTokenConfig,
  ProbeSettings,
} from '../src/api/types.ts';

// FR-UI-042: the process canvas is derived from one real ledger snapshot. These
// tests pin the state membership, the real counts, the honest budget fallback and
// the snapshot-instant semantics so the canvas can never turn an unknown into 0.

const NOW = '2026-12-25T06:00:00.000Z';
const AT = Date.parse(NOW);
const MIN = 60_000;
const HOUR = 3_600_000;

type SiteProbeUsage = { siteId: number; minuteUsed: number; hourUsed: number };
type TestLedger = Omit<ProbeFlowLedger, 'probes'> & {
  probes: ProbeFlowLedgerProbe[];
  siteProbeUsage?: SiteProbeUsage[];
};

const SETTINGS: ProbeSettings = {
  trafficDelayMinutes: 10,
  activeEnabled: true,
  activeIntervalSeconds: 15,
  activeConcurrency: 3,
  activeTimeoutSeconds: 45,
  activeSiteRatePerMinute: 2,
  activeSiteRatePerHour: 30,
  activeValidityHours: 24,
  firstEnabled: true,
  firstIntervalSeconds: 2,
  firstConcurrency: 2,
  firstTimeoutSeconds: 45,
  firstSiteRatePerMinute: 4,
  firstSiteRatePerHour: 60,
  firstKeyDailyLimit: 0,
  firstQueueTtlHours: 24,
  firstMaxAttempts: 3,
  firstRetryDelayMinutes: 10,
  firstMaxOutputTokens: 32,
  firstValidityHours: 24,
  accountBudget: {
    // Most legacy canvas fixtures below pin the shared-site fallback; the v2
    // account-budget cases opt back in explicitly with a probeBudget snapshot.
    enabled: false,
    perMinute: 4,
    perHour: 60,
    siteCapPerMinute: 0,
    siteCapPerHour: 0,
    lendingEnabled: true,
    reserveWindowMinutes: 60,
    firstReservePercent: 10,
  },
  scheduling: {
    staggerEnabled: true,
    revisitSafetyMinutes: 120,
    lookaheadHours: 6,
    adaptiveRetryEnabled: true,
    priorityRecentUseDays: 7,
    firstOnboardingBatch: 1,
    priorityTargets: '',
  },
};

const V2_SETTINGS: ProbeSettings = {
  ...SETTINGS,
  accountBudget: { ...SETTINGS.accountBudget, enabled: true },
};

function budgetAccount(overrides: Partial<ProbeBudgetAccount> = {}): ProbeBudgetAccount {
  return {
    siteId: 1,
    siteName: 'spec',
    accountId: 10,
    accountName: 'acct-one',
    baseMinute: 4,
    baseHour: 60,
    siteCapMinute: 8,
    siteCapHour: 120,
    usedOwnMinute: 0,
    usedOwnHour: 0,
    selfUsedMinute: 0,
    selfUsedHour: 0,
    borrowedMinute: 0,
    borrowedHour: 0,
    lentMinute: 0,
    lentHour: 0,
    reservedMinute: 0,
    reservedHour: 0,
    firstReservedMinute: 0,
    firstReservedHour: 0,
    lendableMinute: 4,
    lendableHour: 60,
    firstPending: 0,
    borrowers: [],
    ...overrides,
  };
}

function iso(offsetMs: number): string {
  return new Date(AT + offsetMs).toISOString();
}

function token(id: number, name: string, enabled = true) {
  return { id, name, enabled, hasKey: true, modelCount: 4, windowRate: null, windowRateSource: '' };
}

function makeKeySources(): KeySources {
  return {
    sites: [
      {
        id: 1,
        name: 'spec',
        platform: 'sub2api',
        enabled: true,
        accounts: [
          {
            id: 10,
            name: 'acct-one',
            enabled: true,
            tokens: [token(100, 'key-alpha'), token(101, 'key-beta')],
          },
          { id: 11, name: 'acct-two', enabled: true, tokens: [token(110, 'key-backoff')] },
        ],
      },
      {
        id: 2,
        name: 'magic',
        platform: 'sub2api',
        enabled: true,
        accounts: [{ id: 20, name: 'acct-magic', enabled: true, tokens: [token(200, 'key-gamma')] }],
      },
      {
        id: 3,
        name: 'star',
        platform: 'sub2api',
        enabled: true,
        accounts: [{ id: 30, name: 'acct-star', enabled: false, tokens: [token(300, 'key-star')] }],
      },
      {
        id: 4,
        name: 'sail',
        platform: 'sub2api',
        enabled: true,
        accounts: [
          {
            id: 40,
            name: 'acct-sail',
            enabled: true,
            tokens: [
              token(400, 'key-sail'),
              token(401, 'key-off'),
              token(402, 'key-noprobe'),
              token(403, 'key-no-config'),
            ],
          },
        ],
      },
      {
        id: 5,
        name: 'quiet',
        platform: 'sub2api',
        enabled: false,
        accounts: [{ id: 50, name: 'acct-quiet', enabled: true, tokens: [token(500, 'key-quiet')] }],
      },
      {
        id: 6,
        name: 'disc',
        platform: 'sub2api',
        enabled: true,
        accounts: [{ id: 60, name: 'acct-disc', enabled: true, tokens: [token(600, 'key-disc')] }],
      },
      {
        id: 7,
        name: 'gated',
        platform: 'sub2api',
        enabled: true,
        accounts: [{ id: 70, name: 'acct-gated', enabled: true, tokens: [token(700, 'key-gated')] }],
      },
    ],
  };
}

function config(tokenId: number, enabled = true, autoProbe = true): ProbeFlowLedgerTokenConfig {
  return { tokenId, config: { enabled, autoProbe } };
}

const TOKEN_CONFIGS: ProbeFlowLedgerTokenConfig[] = [
  config(100),
  config(101),
  config(110),
  config(200),
  config(300),
  config(400),
  config(401, false, true),
  config(402, true, false),
  // 403 intentionally has no config row: buildLedgerModel treats a missing config
  // as the default-on pool config, so the canvas must keep it enabled too.
  config(500),
  config(600),
  config(700),
];

function probe(overrides: Partial<ProbeFlowLedgerProbe> & Pick<ProbeFlowLedgerProbe, 'tokenId' | 'model'>): ProbeFlowLedgerProbe {
  return {
    protocol: 'chat',
    status: 'passed',
    owner: 'active',
    testedAt: iso(-HOUR),
    validUntil: iso(12 * HOUR),
    dueAt: iso(8 * HOUR),
    nextAt: iso(8 * HOUR),
    failureClass: 'none',
    httpStatus: 200,
    siteId: 1,
    siteName: 'spec',
    accountId: 10,
    accountName: 'acct-one',
    tokenName: 'key-alpha',
    ...overrides,
  };
}

function event(overrides: Partial<ProbeFlowLedgerEvent> & Pick<ProbeFlowLedgerEvent, 'id'>): ProbeFlowLedgerEvent {
  return {
    tokenId: 100,
    model: 'alpha',
    protocol: 'chat',
    tier: 'manual',
    status: 'passed',
    httpStatus: 200,
    errorCode: '',
    failureClass: 'none',
    durationMs: 120,
    at: iso(-MIN),
    ...overrides,
  };
}

function makeLedger(overrides: Partial<TestLedger> = {}): TestLedger {
  return {
    generatedAt: NOW,
    settings: SETTINGS,
    probes: [],
    firstQueue: [],
    traffic: [],
    accountBackoffs: [],
    gates: [],
    siteUsage: [],
    tokenConfigs: TOKEN_CONFIGS,
    recentEvents: [],
    decisions24h: [],
    ...overrides,
  };
}

function passing(overrides: Partial<ProbeFlowLedgerProbe> & Pick<ProbeFlowLedgerProbe, 'tokenId' | 'model'>): ProbeFlowLedgerProbe {
  return probe(overrides);
}

function failing(
  overrides: Partial<ProbeFlowLedgerProbe> & Pick<ProbeFlowLedgerProbe, 'tokenId' | 'model'>,
): ProbeFlowLedgerProbe {
  return probe({
    status: 'failed',
    failureClass: 'transport',
    errorCode: 'upstream_server_error',
    httpStatus: 502,
    testedAt: iso(-15 * MIN),
    validUntil: undefined,
    dueAt: undefined,
    nextAt: iso(-MIN),
    failCount: 1,
    ...overrides,
  });
}

/**
 * One realistic active snapshot: 18 active evidence rows spanning every required
 * next state, with one disabled row per disable reason, two real gates, a traffic
 * window, one account backoff, and a 30/h site budget full on site 1 only.
 */
function normalLedger(): TestLedger {
  return makeLedger({
    probes: [
      // healthy: passed, valid, review window still ahead
      passing({ tokenId: 100, model: 'alpha', protocol: 'chat' }),
      // review_due: passed, still valid, due_at reached
      passing({
        tokenId: 100,
        model: 'alpha',
        protocol: 'messages',
        validUntil: iso(4 * HOUR),
        dueAt: iso(-MIN),
        nextAt: iso(-MIN),
      }),
      // expired: passed but valid_until has passed
      passing({
        tokenId: 100,
        model: 'alpha',
        protocol: 'responses',
        validUntil: iso(-HOUR),
        dueAt: iso(-2 * HOUR),
        nextAt: iso(-2 * HOUR),
      }),
      // recovery_due P1 (transport failure, due)
      failing({ tokenId: 101, model: 'beta', tokenName: 'key-beta' }),
      // recovery_due P2 (model/capability failure, due)
      failing({
        tokenId: 101,
        model: 'beta2',
        tokenName: 'key-beta',
        status: 'failed',
        failureClass: 'model',
        errorCode: 'upstream_model_not_found',
        httpStatus: 404,
        nextAt: iso(-2 * MIN),
      }),
      // recovery_waiting P1 (transient failure, next_at still in the future)
      failing({ tokenId: 101, model: 'beta3', tokenName: 'key-beta', status: 'retry', nextAt: iso(5 * MIN) }),
      // traffic_fresh: failed row due, but real traffic on the same (Key, model,
      // protocol) succeeded 2 minutes ago.
      failing({ tokenId: 200, model: 'gamma', siteId: 2, siteName: 'magic', accountId: 20, accountName: 'acct-magic', tokenName: 'key-gamma' }),
      // recovery_waiting P2 (model failure, future next_at)
      failing({
        tokenId: 200,
        model: 'gamma2',
        siteId: 2,
        siteName: 'magic',
        accountId: 20,
        accountName: 'acct-magic',
        tokenName: 'key-gamma',
        failureClass: 'model',
        nextAt: iso(5 * MIN),
      }),
      // recovery_due P1 on site 2 (site 2 usage 12/30 -> gates pass)
      failing({ tokenId: 200, model: 'gamma3', siteId: 2, siteName: 'magic', accountId: 20, accountName: 'acct-magic', tokenName: 'key-gamma' }),
      // account_backoff: account 11 has an unexpired backoff
      failing({
        tokenId: 110,
        model: 'backoff-model',
        tokenName: 'key-backoff',
        accountId: 11,
        accountName: 'acct-two',
      }),
      // site_gate: site 7 has an unexpired short backoff; it overrides both a
      // failed row and a passed healthy row
      failing({ tokenId: 700, model: 'gated-model', siteId: 7, siteName: 'gated', accountId: 70, accountName: 'acct-gated', tokenName: 'key-gated' }),
      passing({ tokenId: 700, model: 'gated-healthy', siteId: 7, siteName: 'gated', accountId: 70, accountName: 'acct-gated', tokenName: 'key-gated' }),
      // disabled: account disabled / config off / autoProbe off / site disabled / unknown Key
      passing({ tokenId: 300, model: 'star-model', siteId: 3, siteName: 'star', accountId: 30, accountName: 'acct-star', tokenName: 'key-star' }),
      passing({ tokenId: 401, model: 'off-model', siteId: 4, siteName: 'sail', accountId: 40, accountName: 'acct-sail', tokenName: 'key-off' }),
      passing({ tokenId: 402, model: 'noprobe-model', siteId: 4, siteName: 'sail', accountId: 40, accountName: 'acct-sail', tokenName: 'key-noprobe' }),
      // missing config row is still enabled in the shared ledger model
      passing({ tokenId: 403, model: 'no-config-model', siteId: 4, siteName: 'sail', accountId: 40, accountName: 'acct-sail', tokenName: 'key-no-config' }),
      passing({ tokenId: 500, model: 'quiet-model', siteId: 5, siteName: 'quiet', accountId: 50, accountName: 'acct-quiet', tokenName: 'key-quiet' }),
      passing({ tokenId: 999, model: 'orphan-model', tokenName: 'gone-key' }),
      // first-probe rows belong to the separate first queue and are never canvas evidence
      probe({ tokenId: 100, model: 'first-only', owner: 'first', status: 'pending', validUntil: undefined, dueAt: undefined, nextAt: undefined }),
    ],
    traffic: [
      // FR-POOL-039 v2: the traffic match keys on the same Key, model AND call
      // protocol as the failed row (gamma is a chat retry).
      { tokenId: 200, model: 'gamma', protocol: 'chat', lastSuccessAt: iso(-2 * MIN) },
    ],
    accountBackoffs: [{ accountId: 11, nextAt: iso(5 * MIN), reason: 'upstream_forbidden' }],
    gates: [
      { origin: 'site:7', nextAt: iso(45_000) },
      // expired gate rows are history and must not block anything
      { origin: 'site:1', nextAt: iso(-MIN) },
    ],
    // first-probe usage is unrelated to the active-probe site hour budget; a huge
    // value here must never turn into a budget block.
    siteUsage: [{ siteId: 1, minuteUsed: 9, hourUsed: 999 }],
    siteProbeUsage: [
      { siteId: 1, minuteUsed: 0, hourUsed: CANVAS_SITE_PROBE_BUDGET_PER_HOUR },
      { siteId: 2, minuteUsed: 0, hourUsed: 12 },
      { siteId: 7, minuteUsed: 0, hourUsed: 3 },
    ],
    recentEvents: [
      event({ id: 701, tokenId: 100, model: 'alpha', tier: 'revalidation', status: 'passed', at: iso(-10 * MIN) }),
      event({
        id: 702,
        tokenId: 101,
        model: 'beta',
        tier: 'recovery',
        status: 'failed',
        failureClass: 'model',
        errorCode: 'upstream_model_not_found',
        httpStatus: 404,
        at: iso(-20 * MIN),
      }),
      event({ id: 703, tokenId: 200, model: 'gamma', tier: 'discovery', status: 'retry', failureClass: 'transport', httpStatus: 502, at: iso(-30 * MIN) }),
      // first tier, older than 1h, and in the future are all excluded
      event({ id: 704, tier: 'first', status: 'passed', at: iso(-5 * MIN) }),
      event({ id: 705, tier: 'manual', status: 'passed', at: iso(-2 * HOUR) }),
      event({ id: 706, tier: 'manual', status: 'passed', at: iso(5 * MIN) }),
      // exactly one hour old is still inside the inclusive last-hour window
      event({ id: 707, tokenId: 101, model: 'beta', tier: 'manual', status: 'passed', at: iso(-HOUR) }),
    ],
  });
}

function normalModel(options: { timeZone?: string; locale?: string } = {}): CanvasModel {
  return buildCanvasModel(normalLedger(), makeKeySources(), {
    timeZone: options.timeZone ?? 'Asia/Shanghai',
    locale: options.locale ?? 'en-US',
  });
}

function nodeOf(model: CanvasModel, id: string) {
  const node = model.nodes.find((item) => item.id === id);
  assert.ok(node, `node ${id} exists`);
  return node;
}

function stateOf(model: CanvasModel, nodeId: string, stateId: string) {
  const state = nodeOf(model, nodeId).states.find((item) => item.id === stateId);
  assert.ok(state, `state ${nodeId}.${stateId} exists`);
  return state;
}

function idsFor(model: CanvasModel, nodeId: string, stateId: string): string[] {
  return (model.itemsFor[nodeId]?.[stateId] ?? []).map((item) => item.id);
}

function titlesFor(model: CanvasModel, nodeId: string, stateId: string): string[] {
  return (model.itemsFor[nodeId]?.[stateId] ?? []).map((item) => item.title).sort();
}

function countsOf(model: CanvasModel, nodeId: string): Record<string, number> {
  const out: Record<string, number> = {};
  for (const state of nodeOf(model, nodeId).states) out[state.id] = state.count;
  return out;
}

// ---------------------------------------------------------------------------
// shape + membership + metrics
// ---------------------------------------------------------------------------

test('normal snapshot: five nodes in process order with counts, state membership and item arrays in lockstep', () => {
  const model = normalModel();

  assert.equal(model.generatedAt, NOW);
  assert.equal(model.total, 18);
  assert.deepEqual(
    model.nodes.map((node) => node.id),
    [...CANVAS_NODE_IDS],
  );
  assert.deepEqual(
    model.nodes.map((node) => node.num),
    ['01', '02', '03', '04', '05'],
  );
  assert.deepEqual(
    model.nodes.map((node) => node.rowKind),
    ['evidence', 'evidence', 'evidence', 'event', 'evidence'],
  );

  assert.deepEqual(
    nodeOf(model, 'entry').states.map((state) => state.id),
    [...CANVAS_STATE_IDS.entry],
  );
  assert.deepEqual(
    nodeOf(model, 'queue').states.map((state) => state.id),
    [...CANVAS_STATE_IDS.queue],
  );
  assert.deepEqual(
    nodeOf(model, 'gates').states.map((state) => state.id),
    [...CANVAS_STATE_IDS.gates],
  );
  assert.deepEqual(
    nodeOf(model, 'execute').states.map((state) => state.id),
    [...CANVAS_STATE_IDS.execute],
  );
  assert.deepEqual(
    nodeOf(model, 'next').states.map((state) => state.id),
    [...CANVAS_STATE_IDS.next],
  );

  // No unmatched evidence exists in this snapshot, so no trailing "other".
  for (const node of model.nodes) assert.equal(node.states.some((state) => state.id === 'other'), false, node.id);

  // Every state has exactly as many items as it claims, and every node covers all rows.
  for (const node of model.nodes) {
    assert.ok(model.itemsFor[node.id], `${node.id} has itemsFor`);
    for (const state of node.states) {
      assert.equal((model.itemsFor[node.id][state.id] ?? []).length, state.count, `${node.id}.${state.id}`);
    }
    if (node.id !== 'execute') {
      const sum = node.states.reduce((total, state) => total + state.count, 0);
      assert.equal(sum, model.total, `${node.id} states sum to total`);
    }
  }

  assert.deepEqual(countsOf(model, 'entry'), { ready: 12, disabled: 5, account_backoff: 1 });
  assert.deepEqual(countsOf(model, 'queue'), { p0: 2, p1: 3, p2: 2, waiting: 4, idle: 2, off: 5 });
  assert.deepEqual(countsOf(model, 'gates'), { budget: 4, pass: 1, account: 1, site_gate: 2, waiting: 3, idle: 2, off: 5 });
  assert.deepEqual(countsOf(model, 'execute'), { passed: 2, failed: 1, retry: 1 });
  assert.deepEqual(countsOf(model, 'next'), {
    healthy: 2,
    review_due: 1,
    expired: 1,
    recovery_due: 3,
    recovery_waiting: 2,
    paused: 0,
    traffic_fresh: 1,
    account_backoff: 1,
    site_gate: 2,
    disabled: 5,
    policy_blocked: 0,
  });

  assert.equal(nodeOf(model, 'entry').metric, '12');
  assert.equal(nodeOf(model, 'entry').metricUnit, 'ready');
  assert.match(nodeOf(model, 'entry').headline, /^12 ready . 5 disabled . 1 account backoff$/);
  assert.equal(nodeOf(model, 'queue').metric, '7');
  assert.equal(nodeOf(model, 'queue').metricUnit, 'queued');
  assert.match(nodeOf(model, 'queue').headline, /^P0 2 . P1 3 . P2 2$/);
  assert.equal(nodeOf(model, 'gates').metric, '4');
  assert.equal(nodeOf(model, 'gates').metricUnit, 'blocked by budget');
  assert.match(nodeOf(model, 'gates').headline, /^budget blocks 4 . 1 sites at cap$/);
  assert.equal(nodeOf(model, 'gates').tone, 'danger');
  assert.equal(nodeOf(model, 'execute').metric, '4');
  assert.equal(nodeOf(model, 'execute').metricUnit, 'executions');
  assert.match(nodeOf(model, 'execute').headline, /^2 passed . 1 failed . 1 retry$/);
  assert.equal(nodeOf(model, 'next').metric, '3');
  assert.equal(nodeOf(model, 'next').metricUnit, 'still valid');
  assert.match(nodeOf(model, 'next').headline, /^healthy 2 . due 5 . waiting 3$/);

  // Defaults open a non-empty state when the node has any rows.
  assert.equal(nodeOf(model, 'entry').defaultState, 'ready');
  assert.equal(nodeOf(model, 'queue').defaultState, 'p0');
  assert.equal(nodeOf(model, 'gates').defaultState, 'budget');
  assert.equal(nodeOf(model, 'execute').defaultState, 'passed');
  assert.equal(nodeOf(model, 'next').defaultState, 'expired');
});

test('state membership follows the validated prototype precedence and queue mapping', () => {
  const model = normalModel();

  // Entry: every operational row that is not in account backoff is "ready",
  // including rows held later by the site gate.
  assert.equal(stateOf(model, 'entry', 'ready').count, 12);
  assert.deepEqual(titlesFor(model, 'entry', 'account_backoff'), ['backoff-model']);
  assert.ok(titlesFor(model, 'entry', 'ready').includes('gated-model'));
  assert.ok(titlesFor(model, 'entry', 'ready').includes('gated-healthy'));

  // Queue: P0 = review_due + expired; P1/P2 also include recovery_waiting rows;
  // waiting = account/site gates + traffic_fresh; idle = healthy; off = disabled.
  assert.deepEqual(titlesFor(model, 'queue', 'p0'), ['alpha', 'alpha']);
  assert.deepEqual(titlesFor(model, 'queue', 'p1'), ['beta', 'beta3', 'gamma3']);
  assert.deepEqual(titlesFor(model, 'queue', 'p2'), ['beta2', 'gamma2']);
  assert.deepEqual(titlesFor(model, 'queue', 'waiting'), ['backoff-model', 'gamma', 'gated-healthy', 'gated-model']);
  assert.deepEqual(titlesFor(model, 'queue', 'idle'), ['alpha', 'no-config-model']);
  assert.deepEqual(titlesFor(model, 'queue', 'off'), [
    'noprobe-model',
    'off-model',
    'orphan-model',
    'quiet-model',
    'star-model',
  ]);

  // Gates: only due rows can be budget-blocked. Site 1 (30/30) blocks four due
  // rows; site 2 (12/30) leaves one pass; recovery_waiting + traffic_fresh wait;
  // account/site backoff are their own shared gates.
  assert.deepEqual(titlesFor(model, 'gates', 'budget'), ['alpha', 'alpha', 'beta', 'beta2']);
  assert.deepEqual(titlesFor(model, 'gates', 'pass'), ['gamma3']);
  assert.deepEqual(titlesFor(model, 'gates', 'account'), ['backoff-model']);
  assert.deepEqual(titlesFor(model, 'gates', 'site_gate'), ['gated-healthy', 'gated-model']);
  assert.deepEqual(titlesFor(model, 'gates', 'waiting'), ['beta3', 'gamma', 'gamma2']);
  assert.deepEqual(titlesFor(model, 'gates', 'idle'), ['alpha', 'no-config-model']);
  assert.equal(stateOf(model, 'gates', 'off').count, 5);

  // Next: the stage inventory. Site gate wins over a healthy passed row.
  assert.deepEqual(titlesFor(model, 'next', 'healthy'), ['alpha', 'no-config-model']);
  assert.deepEqual(titlesFor(model, 'next', 'review_due'), ['alpha']);
  assert.deepEqual(titlesFor(model, 'next', 'expired'), ['alpha']);
  assert.deepEqual(titlesFor(model, 'next', 'recovery_due'), ['beta', 'beta2', 'gamma3']);
  assert.deepEqual(titlesFor(model, 'next', 'recovery_waiting'), ['beta3', 'gamma2']);
  assert.deepEqual(titlesFor(model, 'next', 'traffic_fresh'), ['gamma']);
  assert.deepEqual(titlesFor(model, 'next', 'account_backoff'), ['backoff-model']);
  assert.deepEqual(titlesFor(model, 'next', 'site_gate'), ['gated-healthy', 'gated-model']);
  assert.deepEqual(titlesFor(model, 'next', 'disabled'), [
    'noprobe-model',
    'off-model',
    'orphan-model',
    'quiet-model',
    'star-model',
  ]);

  // A failed row in model failure class is P2, everything else P1.
  assert.ok(idsFor(model, 'queue', 'p2').some((id) => id.endsWith('|beta2|chat')));
  assert.ok(idsFor(model, 'queue', 'p1').some((id) => id.endsWith('|beta|chat')));
});

// ---------------------------------------------------------------------------
// item fields + when
// ---------------------------------------------------------------------------

test('items carry model, protocol, site + token, the next action / blocker token and snapshot time', () => {
  const model = normalModel();

  const reviewDue = model.itemsFor.next.review_due[0];
  assert.ok(reviewDue);
  assert.equal(reviewDue.title, 'alpha');
  assert.equal(reviewDue.protocol, 'messages');
  assert.equal(reviewDue.subtitle, 'spec \u00b7 key-alpha');
  assert.equal(reviewDue.meta, 'budget'); // due on the full site -> blocker wins
  assert.equal(reviewDue.when, 'now');
  assert.equal(reviewDue.tone, 'info');
  assert.equal(reviewDue.id, 'evidence:100|alpha|messages');

  const healthy = model.itemsFor.next.healthy.find((item) => item.title === 'alpha');
  assert.ok(healthy);
  assert.equal(healthy.meta, 'healthy');
  assert.equal(healthy.when, 'today 22:00'); // dueAt +8h, Asia/Shanghai
  assert.equal(healthy.tone, 'good');

  const recoveryDueOnOpenSite = model.itemsFor.next.recovery_due.find((item) => item.title === 'gamma3');
  assert.ok(recoveryDueOnOpenSite);
  assert.equal(recoveryDueOnOpenSite.meta, 'recovery_due'); // site 2 is 12/30
  assert.equal(recoveryDueOnOpenSite.when, 'now');

  const backoff = model.itemsFor.entry.account_backoff[0];
  assert.ok(backoff);
  assert.equal(backoff.meta, 'account_backoff');
  assert.equal(backoff.when, 'today 14:05'); // account backoff until +5m
  assert.equal(backoff.subtitle, 'spec \u00b7 key-backoff');
  assert.equal(backoff.tone, 'danger');

  const gate = model.itemsFor.gates.site_gate.find((item) => item.title === 'gated-model');
  assert.ok(gate);
  assert.equal(gate.meta, 'site_gate');
  assert.equal(gate.when, 'today 14:00'); // site gate until +45s, minute precision
  assert.equal(gate.subtitle, 'gated \u00b7 key-gated');

  const traffic = model.itemsFor.next.traffic_fresh[0];
  assert.ok(traffic);
  assert.equal(traffic.title, 'gamma');
  assert.equal(traffic.meta, 'traffic_fresh');
  assert.equal(traffic.when, 'today 14:08'); // last success 13:58 + 10 minute delay
  assert.equal(traffic.tone, 'info');

  const waiting = model.itemsFor.next.recovery_waiting.find((item) => item.title === 'beta3');
  assert.ok(waiting);
  assert.equal(waiting.when, 'today 14:05'); // nextAt +5m

  const disabled = model.itemsFor.entry.disabled.find((item) => item.title === 'orphan-model');
  assert.ok(disabled);
  assert.equal(disabled.meta, 'disabled');
  assert.equal(disabled.when, '\u2014');
  assert.equal(disabled.tone, 'muted');
  assert.equal(disabled.subtitle, 'spec \u00b7 gone-key'); // raw probe fallback, no Key in keySources

  // Every item has the complete contract shape. Within one node every row lives
  // in exactly one state, so ids are unique per node (the same evidence row is of
  // course repeated on the other evidence nodes).
  for (const node of model.nodes) {
    const ids = new Set<string>();
    for (const state of node.states) {
      for (const item of model.itemsFor[node.id][state.id]) {
        assert.equal(typeof item.id, 'string');
        assert.equal(typeof item.title, 'string');
        assert.equal(typeof item.protocol, 'string');
        assert.equal(typeof item.subtitle, 'string');
        assert.equal(typeof item.meta, 'string');
        assert.equal(typeof item.when, 'string');
        assert.ok(['good', 'danger', 'warning', 'info', 'accent', 'muted'].includes(item.tone));
        assert.ok(!ids.has(item.id), `duplicate item id ${item.id} on ${node.id}`);
        ids.add(item.id);
      }
    }
    assert.equal(ids.size, node.id === 'execute' ? 4 : 18, `${node.id} covers each row once`);
  }

  // Sorting is deterministic: due first (same when), then model/site/token/protocol.
  assert.deepEqual(
    model.itemsFor.gates.budget.map((item) => `${item.title}/${item.protocol}`),
    ['alpha/messages', 'alpha/responses', 'beta/chat', 'beta2/chat'],
  );
});

test('execution events: active last-hour only, newest first, raw tier/status metadata', () => {
  const model = normalModel();
  const execute = nodeOf(model, 'execute');

  assert.equal(execute.metric, '4');
  assert.deepEqual(execute.states.map((state) => [state.id, state.count]), [
    ['passed', 2],
    ['failed', 1],
    ['retry', 1],
  ]);
  assert.deepEqual(
    model.itemsFor.execute.passed.map((item) => item.id),
    ['event:701', 'event:707'],
  );
  assert.deepEqual(
    model.itemsFor.execute.failed.map((item) => item.id),
    ['event:702'],
  );
  assert.deepEqual(
    model.itemsFor.execute.retry.map((item) => item.id),
    ['event:703'],
  );

  const passed = model.itemsFor.execute.passed[0];
  assert.ok(passed);
  assert.equal(passed.title, 'alpha');
  assert.equal(passed.protocol, 'chat');
  assert.equal(passed.subtitle, 'spec \u00b7 key-alpha');
  assert.equal(passed.meta, 'revalidation \u00b7 passed');
  assert.equal(passed.when, 'today 13:50:00'); // same-day events keep seconds
  assert.equal(passed.tone, 'good');

  const failed = model.itemsFor.execute.failed[0];
  assert.ok(failed);
  assert.equal(failed.meta, 'recovery \u00b7 failed');
  assert.equal(failed.tone, 'danger');

  const retry = model.itemsFor.execute.retry[0];
  assert.ok(retry);
  assert.equal(retry.meta, 'discovery \u00b7 retry');
  assert.equal(retry.tone, 'warning');

  // First-tier, older-than-1h and future events never reach the execution node.
  const allEventIds = execute.states.flatMap((state) => idsFor(model, 'execute', state.id));
  for (const excluded of ['event:704', 'event:705', 'event:706']) assert.ok(!allEventIds.includes(excluded));
});

// ---------------------------------------------------------------------------
// budget: real siteProbeUsage, honest unknown, never first-probe siteUsage
// ---------------------------------------------------------------------------

test('gates budget uses active-probe siteProbeUsage and never the first-probe siteUsage', () => {
  const ledger = normalLedger();
  // first-probe usage says 999 reads/hour for site 1; the active-probe row says 30.
  assert.equal(ledger.siteUsage[0]?.hourUsed, 999);
  const model = buildCanvasModel(ledger, makeKeySources(), { timeZone: 'Asia/Shanghai', locale: 'en-US' });

  assert.equal(stateOf(model, 'gates', 'budget').count, 4);
  assert.equal(stateOf(model, 'gates', 'pass').count, 1);
  assert.equal(nodeOf(model, 'gates').metric, '4');
  assert.equal(nodeOf(model, 'gates').tone, 'danger');

  // With active-probe usage absent, the same first-probe usage must not be used.
  const withoutActive = normalLedger();
  delete withoutActive.siteProbeUsage;
  const unknown = buildCanvasModel(withoutActive, makeKeySources(), { timeZone: 'Asia/Shanghai', locale: 'en-US' });

  assert.equal(stateOf(unknown, 'gates', 'budget').count, 0);
  assert.equal(stateOf(unknown, 'gates', 'pass').count, 5); // all due rows fall back to pass
  assert.deepEqual(unknown.itemsFor.gates.budget, []);
  assert.equal(nodeOf(unknown, 'gates').metric, '\u2014');
  assert.equal(nodeOf(unknown, 'gates').metricUnit, 'budget usage unknown');
  assert.equal(nodeOf(unknown, 'gates').tone, 'muted');
  assert.match(nodeOf(unknown, 'gates').headline, /unknown/);
  assert.match(nodeOf(unknown, 'gates').caption, /not 0/);
  assert.equal(nodeOf(unknown, 'gates').defaultState, 'pass');
  assert.equal(stateOf(unknown, 'gates', 'budget').description.includes('unknown, not 0'), true);
  // A due row's meta must not claim "budget" when the budget is unknown.
  assert.equal(unknown.itemsFor.next.review_due[0]?.meta, 'review_due');
  assert.equal(unknown.itemsFor.next.recovery_due.find((item) => item.title === 'beta')?.meta, 'recovery_due');
  // Unknown is not zero, but the item states themselves did not change.
  assert.deepEqual(countsOf(unknown, 'next'), countsOf(model, 'next'));
});

test('gates budget: a known zero is a real 0, an incomplete usage snapshot is unknown', () => {
  const belowCap = normalLedger();
  belowCap.siteProbeUsage = [
    { siteId: 1, minuteUsed: 0, hourUsed: CANVAS_SITE_PROBE_BUDGET_PER_HOUR - 1 },
    { siteId: 2, minuteUsed: 0, hourUsed: 12 },
    { siteId: 7, minuteUsed: 0, hourUsed: 3 },
  ];
  const zero = buildCanvasModel(belowCap, makeKeySources(), { timeZone: 'Asia/Shanghai', locale: 'en-US' });
  assert.equal(stateOf(zero, 'gates', 'budget').count, 0);
  assert.equal(stateOf(zero, 'gates', 'pass').count, 5);
  assert.equal(nodeOf(zero, 'gates').metric, '0');
  assert.equal(nodeOf(zero, 'gates').metricUnit, 'blocked by budget');
  assert.equal(nodeOf(zero, 'gates').tone, 'good');
  assert.match(nodeOf(zero, 'gates').headline, /^budget blocks 0$/);
  assert.equal(nodeOf(zero, 'gates').defaultState, 'pass');
  assert.equal(zero.itemsFor.next.review_due[0]?.meta, 'review_due');

  // Missing usage for a due row's site makes the whole budget unknown again:
  // the half-known snapshot must not be mixed with guessed zeros.
  const partial = normalLedger();
  partial.siteProbeUsage = [{ siteId: 1, minuteUsed: 0, hourUsed: 30 }];
  const unknown = buildCanvasModel(partial, makeKeySources(), { timeZone: 'Asia/Shanghai', locale: 'en-US' });
  assert.equal(stateOf(unknown, 'gates', 'budget').count, 0);
  assert.equal(stateOf(unknown, 'gates', 'pass').count, 5);
  assert.equal(nodeOf(unknown, 'gates').metric, '\u2014');
  assert.equal(nodeOf(unknown, 'gates').tone, 'muted');
  assert.equal(unknown.itemsFor.next.recovery_due.find((item) => item.title === 'beta')?.meta, 'recovery_due');

  // A present-but-empty usage array with due rows is also incomplete, not 0.
  const empty = normalLedger();
  empty.siteProbeUsage = [];
  const emptyModel = buildCanvasModel(empty, makeKeySources(), { timeZone: 'Asia/Shanghai', locale: 'en-US' });
  assert.equal(stateOf(emptyModel, 'gates', 'budget').count, 0);
  assert.equal(nodeOf(emptyModel, 'gates').metric, '\u2014');
});

test('budget threshold is the real 30/hour site budget and only due rows are budget-blocked', () => {
  assert.equal(CANVAS_SITE_PROBE_BUDGET_PER_HOUR, 30);
  const over = normalLedger();
  over.siteProbeUsage = [
    { siteId: 1, minuteUsed: 0, hourUsed: 31 },
    { siteId: 2, minuteUsed: 0, hourUsed: 12 },
    { siteId: 7, minuteUsed: 0, hourUsed: 3 },
  ];
  const model = buildCanvasModel(over, makeKeySources(), { timeZone: 'Asia/Shanghai', locale: 'en-US' });
  assert.equal(stateOf(model, 'gates', 'budget').count, 4);
  // Healthy / waiting rows on a full site are not "budget blocked": they are not due.
  assert.equal(stateOf(model, 'gates', 'idle').count, 2);
  assert.equal(stateOf(model, 'gates', 'waiting').count, 3);
  assert.equal(stateOf(model, 'gates', 'site_gate').count, 2);
});

// ---------------------------------------------------------------------------
// disabled / key sources
// ---------------------------------------------------------------------------

test('disabled rows stay visible on every evidence node and are never ready', () => {
  const model = normalModel();
  const expected = ['noprobe-model', 'off-model', 'orphan-model', 'quiet-model', 'star-model'];

  assert.deepEqual(titlesFor(model, 'entry', 'disabled'), expected);
  assert.deepEqual(titlesFor(model, 'queue', 'off'), expected);
  assert.deepEqual(titlesFor(model, 'gates', 'off'), expected);
  assert.deepEqual(titlesFor(model, 'next', 'disabled'), expected);

  const ids = new Set(idsFor(model, 'entry', 'disabled'));
  assert.equal(ids.has('evidence:300|star-model|chat'), true); // account disabled
  assert.equal(ids.has('evidence:401|off-model|chat'), true); // config.enabled = false
  assert.equal(ids.has('evidence:402|noprobe-model|chat'), true); // config.autoProbe = false
  assert.equal(ids.has('evidence:500|quiet-model|chat'), true); // site disabled
  assert.equal(ids.has('evidence:999|orphan-model|chat'), true); // Key missing from keySources
  // Missing config is not a disable reason in the shared ledger model.
  assert.equal(stateOf(model, 'entry', 'ready').count, 12);
  assert.ok(!ids.has('evidence:403|no-config-model|chat'));

  for (const item of model.itemsFor.entry.disabled) {
    assert.equal(item.meta, 'disabled');
    assert.equal(item.when, '\u2014');
    assert.equal(item.tone, 'muted');
  }
});

test('without keySources nothing can be verified as enabled: every active row is disabled, first rows stay out', () => {
  const model = buildCanvasModel(normalLedger(), null, { timeZone: 'Asia/Shanghai', locale: 'en-US' });
  assert.equal(model.total, 18);
  assert.equal(stateOf(model, 'entry', 'ready').count, 0);
  assert.equal(stateOf(model, 'entry', 'disabled').count, 18);
  assert.equal(stateOf(model, 'entry', 'account_backoff').count, 0);
  assert.equal(stateOf(model, 'queue', 'off').count, 18);
  assert.equal(stateOf(model, 'gates', 'off').count, 18);
  assert.equal(stateOf(model, 'next', 'disabled').count, 18);
  assert.equal(nodeOf(model, 'entry').defaultState, 'disabled');
  assert.ok(!model.itemsFor.entry.disabled.some((item) => item.title === 'first-only'));
});

// ---------------------------------------------------------------------------
// snapshot instant / time zone / locale
// ---------------------------------------------------------------------------

test('all time judgments use the snapshot instant: time zone and locale only change labels', () => {
  const shanghai = normalModel({ timeZone: 'Asia/Shanghai', locale: 'en-US' });
  const utc = buildCanvasModel(normalLedger(), makeKeySources(), { timeZone: 'UTC', locale: 'en-US' });
  const zh = buildCanvasModel(normalLedger(), makeKeySources(), { timeZone: 'Asia/Shanghai', locale: 'zh-CN' });

  // Same real facts in every rendering.
  assert.deepEqual(countsOf(utc, 'next'), countsOf(shanghai, 'next'));
  assert.deepEqual(countsOf(zh, 'next'), countsOf(shanghai, 'next'));
  assert.equal(shanghai.itemsFor.gates.budget.length, 4);

  const healthyShanghai = shanghai.itemsFor.next.healthy.find((item) => item.title === 'alpha');
  const healthyUtc = utc.itemsFor.next.healthy.find((item) => item.title === 'alpha');
  assert.ok(healthyShanghai);
  assert.ok(healthyUtc);
  assert.equal(healthyShanghai.when, 'today 22:00'); // 06:00Z + 8h -> 14:00Z -> 22:00 +08
  assert.equal(healthyUtc.when, 'today 14:00');

  const eventShanghai = shanghai.itemsFor.execute.passed[0];
  const eventUtc = utc.itemsFor.execute.passed[0];
  assert.ok(eventShanghai);
  assert.ok(eventUtc);
  assert.equal(eventShanghai.when, 'today 13:50:00');
  assert.equal(eventUtc.when, 'today 05:50:00');

  // zh-CN "today" comes from Intl (never a CJK literal in this file's source).
  const todayZh = new Intl.RelativeTimeFormat('zh-CN', { numeric: 'auto' }).format(0, 'day');
  const nowZh = new Intl.RelativeTimeFormat('zh-CN', { numeric: 'auto' }).format(0, 'second');
  assert.equal(healthyShanghai.when, 'today 22:00');
  assert.equal(zh.itemsFor.next.healthy.find((item) => item.title === 'alpha')?.when, `${todayZh} 22:00`);
  assert.equal(zh.itemsFor.next.review_due[0]?.when, nowZh);
  // Stable ids/tokens do not change with language.
  assert.equal(zh.itemsFor.next.review_due[0]?.meta, 'budget');
});

test('an explicit `at` re-evaluates due judgments from the same snapshot (no browser clock)', () => {
  const before = normalModel();
  assert.equal(stateOf(before, 'entry', 'account_backoff').count, 1);
  assert.equal(stateOf(before, 'gates', 'budget').count, 4);
  assert.ok(titlesFor(before, 'next', 'recovery_due').includes('backoff-model') === false);

  // 20 minutes after the snapshot the 5-minute account backoff has expired; the
  // same rows are re-judged at the new instant and the 30/hour usage still holds.
  const later = buildCanvasModel(normalLedger(), makeKeySources(), {
    at: AT + 20 * MIN,
    timeZone: 'Asia/Shanghai',
    locale: 'en-US',
  });
  assert.equal(stateOf(later, 'entry', 'account_backoff').count, 0);
  assert.equal(stateOf(later, 'entry', 'ready').count, 13);
  assert.equal(stateOf(later, 'gates', 'budget').count, 6); // J and beta3 become due on the full site 1
  assert.ok(titlesFor(later, 'next', 'recovery_due').includes('backoff-model'));
  assert.ok(!titlesFor(later, 'next', 'account_backoff').includes('backoff-model'));

  // Without an explicit `at` the generatedAt snapshot instant is used, so the
  // same call stays deterministic.
  assert.deepEqual(normalModel(), before);
});

test('backoff and gate boundaries: nextAt equal to the snapshot instant is already expired', () => {
  const ledger = makeLedger({
    probes: [
      failing({ tokenId: 110, model: 'acct-edge', tokenName: 'key-backoff', accountId: 11, accountName: 'acct-two' }),
      failing({ tokenId: 700, model: 'gate-edge', siteId: 7, siteName: 'gated', accountId: 70, accountName: 'acct-gated', tokenName: 'key-gated' }),
    ],
    accountBackoffs: [{ accountId: 11, nextAt: iso(0), reason: 'upstream_forbidden' }],
    gates: [{ origin: 'site:7', nextAt: iso(0) }],
    siteProbeUsage: [{ siteId: 1, minuteUsed: 0, hourUsed: 0 }, { siteId: 7, minuteUsed: 0, hourUsed: 0 }],
  });
  const model = buildCanvasModel(ledger, makeKeySources(), { timeZone: 'Asia/Shanghai', locale: 'en-US' });

  // nextAt == snapshot instant is already expired for both gates, so neither holds.
  assert.deepEqual(titlesFor(model, 'next', 'account_backoff'), []);
  assert.deepEqual(titlesFor(model, 'next', 'site_gate'), []);
  assert.deepEqual(titlesFor(model, 'next', 'recovery_due'), ['acct-edge', 'gate-edge']);

  // One millisecond later they are live gates again, and live gates beat status.
  const live = makeLedger({
    probes: [
      failing({ tokenId: 110, model: 'acct-edge', tokenName: 'key-backoff', accountId: 11, accountName: 'acct-two' }),
      failing({ tokenId: 700, model: 'gate-edge', siteId: 7, siteName: 'gated', accountId: 70, accountName: 'acct-gated', tokenName: 'key-gated' }),
    ],
    accountBackoffs: [{ accountId: 11, nextAt: iso(1), reason: 'upstream_forbidden' }],
    gates: [{ origin: 'site:7', nextAt: iso(1) }],
  });
  const liveModel = buildCanvasModel(live, makeKeySources(), { timeZone: 'Asia/Shanghai', locale: 'en-US' });
  assert.deepEqual(titlesFor(liveModel, 'next', 'account_backoff'), ['acct-edge']);
  assert.deepEqual(titlesFor(liveModel, 'next', 'site_gate'), ['gate-edge']);
});

test('FR-POOL-052: with stagger on, only the row\'s own dueAt triggers a review; last-sixth validity does not pull it earlier', () => {
  const ledger = makeLedger({
    probes: [
      // dueAt is still 30 minutes ahead even though remaining validity is < validity/6.
      passing({ tokenId: 100, model: 'stagger-due-later', validUntil: iso(1 * HOUR), dueAt: iso(30 * MIN), nextAt: iso(30 * MIN) }),
      passing({ tokenId: 100, model: 'stagger-due-now', validUntil: iso(6 * HOUR), dueAt: iso(-MIN), nextAt: iso(-MIN) }),
      passing({ tokenId: 100, model: 'safe-model', validUntil: iso(5 * HOUR), dueAt: iso(12 * HOUR), nextAt: iso(12 * HOUR) }),
    ],
    tokenConfigs: [config(100)],
  });
  assert.equal(SETTINGS.scheduling.staggerEnabled, true, 'v2 default must be stagger on');
  const model = buildCanvasModel(ledger, makeKeySources(), { timeZone: 'Asia/Shanghai', locale: 'en-US' });
  assert.deepEqual(titlesFor(model, 'next', 'review_due'), ['stagger-due-now']);
  assert.deepEqual(
    titlesFor(model, 'next', 'healthy'),
    ['safe-model', 'stagger-due-later'],
    'a row inside its last sixth of validity stays healthy while its staggered dueAt is ahead',
  );
  assert.equal(titlesFor(model, 'next', 'review_due').includes('stagger-due-later'), false);
  assert.equal(model.itemsFor.next.review_due[0]?.meta, 'review_due');
});

test('stagger off restores the legacy due_at OR remaining validity < validity/6 trigger and the offset base', () => {
  const ledger = makeLedger({
    probes: [
      passing({ tokenId: 100, model: 'sixth-model', validUntil: iso(1 * HOUR), dueAt: iso(12 * HOUR), nextAt: iso(12 * HOUR) }),
      passing({ tokenId: 100, model: 'safe-model', validUntil: iso(5 * HOUR), dueAt: iso(12 * HOUR), nextAt: iso(12 * HOUR) }),
      // offset > 0: legacy base = validUntil - validity/3 = -3h, already reached.
      passing({
        tokenId: 100,
        model: 'offset-base',
        validUntil: iso(5 * HOUR),
        dueAt: iso(20 * HOUR),
        nextAt: iso(20 * HOUR),
        staggerOffsetSeconds: 60,
      }),
      // offset > 0 but legacy base still ahead (+12h - 8h = +4h).
      passing({
        tokenId: 100,
        model: 'offset-later',
        validUntil: iso(12 * HOUR),
        dueAt: iso(20 * HOUR),
        nextAt: iso(20 * HOUR),
        staggerOffsetSeconds: 60,
      }),
    ],
    tokenConfigs: [config(100)],
    settings: { ...SETTINGS, scheduling: { ...SETTINGS.scheduling, staggerEnabled: false } },
  });
  const model = buildCanvasModel(ledger, makeKeySources(), { timeZone: 'Asia/Shanghai', locale: 'en-US' });
  assert.deepEqual(titlesFor(model, 'next', 'review_due'), ['offset-base', 'sixth-model']);
  assert.deepEqual(titlesFor(model, 'next', 'healthy'), ['offset-later', 'safe-model']);
});

test('traffic delay only postpones the same (Key, model, protocol) failed retry and can be switched off', () => {
  const trafficRow = (lastSuccessAt: string, protocol = 'chat') => ({
    tokenId: 100,
    model: 'traffic-model',
    protocol,
    lastSuccessAt,
  });
  const ledger = makeLedger({
    probes: [
      failing({ tokenId: 100, model: 'traffic-model', protocol: 'chat' }),
      failing({ tokenId: 100, model: 'traffic-model', protocol: 'messages' }),
      failing({ tokenId: 100, model: 'stale-traffic', protocol: 'chat' }),
      passing({
        tokenId: 100,
        model: 'passed-traffic',
        protocol: 'chat',
        dueAt: iso(-MIN),
        nextAt: iso(-MIN),
        validUntil: iso(4 * HOUR),
      }),
    ],
    traffic: [
      // Same Key, model and protocol as the chat retry: it is postponed.
      trafficRow(iso(-2 * MIN)),
      { tokenId: 100, model: 'stale-traffic', protocol: 'chat', lastSuccessAt: iso(-11 * MIN) },
      // Fresh real traffic on a passed target never skips its due renewal.
      { tokenId: 100, model: 'passed-traffic', protocol: 'chat', lastSuccessAt: iso(-MIN) },
    ],
    settings: { ...SETTINGS, trafficDelayMinutes: 10 },
  });
  const model = buildCanvasModel(ledger, makeKeySources(), { timeZone: 'Asia/Shanghai', locale: 'en-US' });
  assert.deepEqual(titlesFor(model, 'next', 'traffic_fresh'), ['traffic-model']);
  assert.deepEqual(titlesFor(model, 'next', 'recovery_due'), ['stale-traffic', 'traffic-model']);
  assert.deepEqual(titlesFor(model, 'next', 'review_due'), ['passed-traffic']);
  assert.equal(
    model.itemsFor.next.traffic_fresh[0]?.id,
    'evidence:100|traffic-model|chat',
    'only the chat retry is postponed; the messages retry stays due',
  );
  assert.equal(model.itemsFor.next.traffic_fresh[0]?.when, 'today 14:08');

  const noDelay = makeLedger({
    probes: [failing({ tokenId: 100, model: 'traffic-model', protocol: 'chat' })],
    traffic: [trafficRow(iso(-1 * MIN))],
    settings: { ...SETTINGS, trafficDelayMinutes: 0 },
  });
  const disabledDelay = buildCanvasModel(noDelay, makeKeySources(), { timeZone: 'Asia/Shanghai', locale: 'en-US' });
  assert.deepEqual(titlesFor(disabledDelay, 'next', 'traffic_fresh'), []);
  assert.deepEqual(titlesFor(disabledDelay, 'next', 'recovery_due'), ['traffic-model']);
});

// ---------------------------------------------------------------------------
// unknown status / empty snapshot / purity
// ---------------------------------------------------------------------------

test('an unexpected active status is not dropped: it is counted and shows up as "other" on its nodes', () => {
  const ledger = makeLedger({
    probes: [
      probe({
        tokenId: 600,
        model: 'pending-model',
        status: 'pending',
        siteId: 6,
        siteName: 'disc',
        accountId: 60,
        accountName: 'acct-disc',
        tokenName: 'key-disc',
        validUntil: undefined,
        dueAt: undefined,
        nextAt: undefined,
        testedAt: undefined,
      }),
    ],
    tokenConfigs: [config(600)],
  });
  const model = buildCanvasModel(ledger, makeKeySources(), { timeZone: 'Asia/Shanghai', locale: 'en-US' });

  assert.equal(model.total, 1);
  assert.deepEqual(
    nodeOf(model, 'queue').states.map((state) => state.id),
    [...CANVAS_STATE_IDS.queue, 'other'],
  );
  assert.deepEqual(
    nodeOf(model, 'gates').states.map((state) => state.id),
    [...CANVAS_STATE_IDS.gates, 'other'],
  );
  assert.deepEqual(
    nodeOf(model, 'next').states.map((state) => state.id),
    [...CANVAS_STATE_IDS.next, 'other'],
  );
  assert.equal(stateOf(model, 'queue', 'other').count, 1);
  assert.equal(stateOf(model, 'gates', 'other').count, 1);
  assert.equal(stateOf(model, 'next', 'other').count, 1);
  assert.equal(stateOf(model, 'entry', 'ready').count, 1);
  assert.equal(nodeOf(model, 'queue').defaultState, 'other');
  assert.equal(nodeOf(model, 'next').defaultState, 'other');

  const item = model.itemsFor.next.other[0];
  assert.ok(item);
  assert.equal(item.meta, 'other');
  assert.equal(item.when, '\u2014');
  assert.equal(item.tone, 'muted');

  for (const node of model.nodes) {
    if (node.id === 'execute') continue;
    assert.equal(
      node.states.reduce((total, state) => total + state.count, 0),
      model.total,
      `${node.id} still accounts for every row`,
    );
  }
  assert.equal(nodeOf(model, 'gates').metric, '\u2014'); // no usage in this fixture
});

test('empty ledger: five nodes with zero counts, every state/itemsFor array present, total 0', () => {
  const model = buildCanvasModel(makeLedger(), makeKeySources(), { timeZone: 'Asia/Shanghai', locale: 'en-US' });

  assert.equal(model.total, 0);
  assert.equal(model.generatedAt, NOW);
  assert.deepEqual(
    model.nodes.map((node) => node.id),
    [...CANVAS_NODE_IDS],
  );
  for (const node of model.nodes) {
    assert.deepEqual(
      node.states.map((state) => state.id),
      [...CANVAS_STATE_IDS[node.id]],
      `${node.id} has only the required states`,
    );
    assert.deepEqual(
      Object.keys(model.itemsFor[node.id]),
      [...CANVAS_STATE_IDS[node.id]],
    );
    for (const state of node.states) {
      assert.equal(state.count, 0);
      assert.deepEqual(model.itemsFor[node.id][state.id], []);
      assert.equal(state.label.length > 0, true);
      assert.equal(state.description.length > 0, true);
      assert.ok(['good', 'danger', 'warning', 'info', 'accent', 'muted'].includes(state.tone));
    }
    assert.equal(node.metric !== undefined, true);
    assert.equal(node.name.length > 0, true);
    assert.equal(node.eyebrow.length > 0, true);
    assert.equal(node.caption.length > 0, true);
    assert.ok(node.states.some((state) => state.id === node.defaultState), `${node.id} default exists`);
  }

  assert.equal(nodeOf(model, 'entry').metric, '0');
  assert.equal(nodeOf(model, 'queue').metric, '0');
  assert.equal(nodeOf(model, 'gates').metric, '\u2014'); // usage absent -> unknown, not 0
  assert.equal(nodeOf(model, 'execute').metric, '0');
  assert.equal(nodeOf(model, 'next').metric, '0');
  assert.equal(nodeOf(model, 'entry').defaultState, 'ready');
  assert.equal(nodeOf(model, 'queue').defaultState, 'p0');
  assert.equal(nodeOf(model, 'gates').defaultState, 'pass');
  assert.equal(nodeOf(model, 'execute').defaultState, 'passed');
  assert.equal(nodeOf(model, 'next').defaultState, 'expired');

  // An empty page must not show a fake budget number even when the usage field is absent.
  assert.equal(nodeOf(model, 'gates').metricUnit, 'budget usage unknown');

  // Empty snapshot + present (empty) active-probe usage is a known zero.
  const emptyWithUsage = buildCanvasModel(
    makeLedger({ siteProbeUsage: [] }),
    makeKeySources(),
    { timeZone: 'Asia/Shanghai', locale: 'en-US' },
  );
  assert.equal(nodeOf(emptyWithUsage, 'gates').metric, '0');
  assert.equal(nodeOf(emptyWithUsage, 'gates').metricUnit, 'blocked by budget');
  assert.equal(nodeOf(emptyWithUsage, 'gates').tone, 'good');
});

test('pure: building the model never mutates the snapshot or key sources', () => {
  const ledger = normalLedger();
  const keySources = makeKeySources();
  const ledgerBefore = JSON.stringify(ledger);
  const keysBefore = JSON.stringify(keySources);

  const first = buildCanvasModel(ledger, keySources, { timeZone: 'Asia/Shanghai', locale: 'en-US' });
  const second = buildCanvasModel(ledger, keySources, { timeZone: 'Asia/Shanghai', locale: 'en-US' });

  assert.equal(JSON.stringify(ledger), ledgerBefore);
  assert.equal(JSON.stringify(keySources), keysBefore);
  assert.deepEqual(first, second);
  // The returned arrays are fresh objects, not references into the snapshot.
  first.itemsFor.next.healthy.pop();
  assert.equal(second.itemsFor.next.healthy.length, 2);
});

test('missing optional snapshot arrays degrade to an empty, honest model', () => {
  const sparse = {
    generatedAt: NOW,
    settings: SETTINGS,
  } as unknown as ProbeFlowLedger;
  const model = buildCanvasModel(sparse, makeKeySources(), { timeZone: 'Asia/Shanghai', locale: 'en-US' });
  assert.equal(model.total, 0);
  assert.equal(model.nodes.length, 5);
  assert.equal(nodeOf(model, 'gates').metric, '\u2014');
  for (const node of model.nodes) {
    for (const state of node.states) assert.equal(state.count, 0);
  }
});

test('multi-flow: one flow per real site/account pair and every scoped node stays in lockstep', () => {
  const model = normalModel();
  const flows = model.flows ?? [];
  assert.ok(flows.length > 0, 'the normal fixture must produce site/account flows');
  assert.equal(new Set(flows.map((flow) => flow.id)).size, flows.length, 'flow ids must be unique');
  assert.equal(
    flows.reduce((sum, flow) => sum + flow.total, 0),
    model.total,
    'account flows must add up to the global active-evidence total',
  );
  for (const flow of flows) {
    assert.match(flow.id, /^\d+:\d+$/);
    assert.ok(flow.siteName.length > 0);
    assert.ok(flow.accountName.length > 0);
    assert.equal(flow.nodes.length, 5);
    let evidenceTotal = 0;
    for (const node of flow.nodes) {
      for (const state of node.states) {
        assert.equal(
          state.count,
          (flow.itemsFor[node.id]?.[state.id] ?? []).length,
          `${flow.id}/${node.id}/${state.id}`,
        );
      }
      if (node.rowKind === 'evidence') {
        evidenceTotal = node.states.reduce((sum, state) => sum + state.count, 0);
      }
    }
    assert.equal(evidenceTotal, flow.total, `${flow.id} evidence counts must cover its scoped probes`);
  }
});

test('site budgets expose per-site real usage; absent usage is unknown and never zero', () => {
  const withoutUsage = buildCanvasModel(
    { ...normalLedger(), siteProbeUsage: undefined },
    makeKeySources(),
  );
  assert.ok((withoutUsage.siteBudgets ?? []).length > 0, 'site budget rows must be present for visible flows');
  for (const budget of withoutUsage.siteBudgets ?? []) {
    assert.equal(budget.hourBudget, CANVAS_SITE_PROBE_BUDGET_PER_HOUR);
    assert.equal(budget.hourUsed, null);
    assert.equal(budget.full, null);
  }

  const withUsage = buildCanvasModel(
    {
      ...normalLedger(),
      siteProbeUsage: [
        { siteId: 1, minuteUsed: 0, hourUsed: CANVAS_SITE_PROBE_BUDGET_PER_HOUR },
        { siteId: 2, minuteUsed: 0, hourUsed: 1 },
      ],
    } as TestLedger,
    makeKeySources(),
  );
  const one = (withUsage.siteBudgets ?? []).find((budget) => budget.siteId === 1);
  const two = (withUsage.siteBudgets ?? []).find((budget) => budget.siteId === 2);
  assert.ok(one && two);
  assert.equal(one.hourUsed, 30);
  assert.equal(one.full, true);
  assert.equal(two.hourUsed, 1);
  assert.equal(two.full, false);
  assert.equal(
    withUsage.flows?.find((flow) => flow.siteId === 1)?.nodes.find((node) => node.id === 'gates')
      ?.states.find((state) => state.id === 'budget')?.count,
    withUsage.flows?.find((flow) => flow.siteId === 1)?.itemsFor.gates.budget?.length,
    'scoped gate budget count must match scoped items',
  );
});

test('FR-POOL-047: canvas site budget follows settings.activeSiteRatePerHour with a 30/h legacy fallback', () => {
  const usage = [
    { siteId: 1, minuteUsed: 0, hourUsed: 45 },
    { siteId: 2, minuteUsed: 0, hourUsed: 44 },
  ];
  const generous = buildCanvasModel(
    { ...normalLedger(), settings: { ...SETTINGS, activeSiteRatePerHour: 45 }, siteProbeUsage: usage } as TestLedger,
    makeKeySources(),
  );
  assert.ok((generous.siteBudgets ?? []).every((budget) => budget.hourBudget === 45));
  const site1 = generous.siteBudgets?.find((budget) => budget.siteId === 1);
  const site2 = generous.siteBudgets?.find((budget) => budget.siteId === 2);
  assert.equal(site1?.hourUsed, 45);
  assert.equal(site1?.full, true, '45/45 is full under the draft cap');
  assert.equal(site2?.hourUsed, 44);
  assert.equal(site2?.full, false, '44/45 stays open although it was above the old 30 cap');
  // The gate state uses the same threshold: site 2's due rows are not budget-blocked at 44/45.
  const budgetBlocked = (model: CanvasModel, siteId: number): number =>
    (model.flows ?? [])
      .filter((flow) => flow.siteId === siteId)
      .reduce(
        (sum, flow) =>
          sum + (flow.nodes.find((node) => node.id === 'gates')?.states.find((state) => state.id === 'budget')?.count ?? 0),
        0,
      );
  assert.equal(budgetBlocked(generous, 2), 0);

  const tight = buildCanvasModel(
    {
      ...normalLedger(),
      settings: { ...SETTINGS, activeSiteRatePerHour: 10 },
      siteProbeUsage: [{ siteId: 2, minuteUsed: 0, hourUsed: 10 }],
    } as TestLedger,
    makeKeySources(),
  );
  const tightRow = tight.siteBudgets?.find((budget) => budget.siteId === 2);
  assert.equal(tightRow?.hourBudget, 10);
  assert.equal(tightRow?.hourUsed, 10);
  assert.equal(tightRow?.full, true);
  assert.ok(budgetBlocked(tight, 2) > 0, 'the tighter draft cap turns site 2 due rows into budget blocks');

  // Legacy snapshots predate activeSiteRatePerHour; invalid/zero values are not settings.
  assert.equal(canvasSiteProbeBudget({ settings: SETTINGS }), 30);
  const legacy = { ...SETTINGS } as Partial<ProbeSettings>;
  delete legacy.activeSiteRatePerHour;
  assert.equal(canvasSiteProbeBudget({ settings: legacy as ProbeSettings }), 30);
  assert.equal(canvasSiteProbeBudget({ settings: { ...SETTINGS, activeSiteRatePerHour: 0 } }), 30);
  assert.equal(canvasSiteProbeBudget({ settings: { ...SETTINGS, activeSiteRatePerHour: 120 } }), 120);
});

// ---------------------------------------------------------------------------
// FR-UI-044: model-level flows under each account
// ---------------------------------------------------------------------------

test('model flows: one lane per routing model under an account with real per-model stages', () => {
  const model = normalModel();
  const account = (model.flows ?? []).find((flow) => flow.id === '1:10');
  assert.ok(account, 'the normal fixture must contain account 1:10');
  const models = account.modelFlows ?? [];
  assert.deepEqual(
    models.map((flow) => flow.model).sort(),
    ['alpha', 'beta', 'beta2', 'beta3', 'orphan-model'],
    'every active evidence model of the account gets exactly one lane',
  );
  assert.equal(
    models.reduce((sum, flow) => sum + flow.total, 0),
    account.total,
    'the account evidence total is the sum of its model flows',
  );

  const alpha = models.find((flow) => flow.model === 'alpha');
  assert.ok(alpha, 'alpha is the three-protocol healthy/review/expired model');
  assert.equal(alpha.siteId, 1);
  assert.equal(alpha.accountId, 10);
  assert.equal(alpha.accountName, 'acct-one');
  assert.deepEqual(alpha.protocols, ['chat', 'messages', 'responses']);
  assert.equal(alpha.tokenCount, 1, 'three protocol rows on one Key count as one Key');
  assert.equal(alpha.total, 3);
  assert.equal(alpha.recentExecutions, 1, 'only the active last-hour alpha event counts; the first-tier one stays out');
  assert.equal(alpha.nodes.find((node) => node.id === 'entry')?.metric, '3');
  assert.equal(alpha.nodes.find((node) => node.id === 'execute')?.states.find((state) => state.id === 'passed')?.count, 1);
  assert.equal(alpha.nodes.find((node) => node.id === 'next')?.states.find((state) => state.id === 'healthy')?.count, 1);
  assert.equal(alpha.nodes.find((node) => node.id === 'next')?.states.find((state) => state.id === 'review_due')?.count, 1);
  assert.equal(alpha.nodes.find((node) => node.id === 'next')?.states.find((state) => state.id === 'expired')?.count, 1);
  for (const item of alpha.itemsFor.next.healthy ?? []) {
    assert.equal(item.title, 'alpha', 'alpha items must never leak another model');
  }

  const beta = models.find((flow) => flow.model === 'beta');
  assert.ok(beta);
  assert.equal(beta.recentExecutions, 2, 'both the failed and the one-hour-boundary passed execution belong to beta');
  const betaExecute = beta.nodes.find((node) => node.id === 'execute');
  assert.equal(betaExecute?.states.find((state) => state.id === 'passed')?.count, 1);
  assert.equal(betaExecute?.states.find((state) => state.id === 'failed')?.count, 1);
  assert.equal(betaExecute?.states.find((state) => state.id === 'retry')?.count, 0, 'alpha/gamma events never leak into beta');
  assert.ok((beta.itemsFor.next.recovery_due ?? []).every((item) => item.title === 'beta'));

  const orphan = models.find((flow) => flow.model === 'orphan-model');
  assert.ok(orphan, 'a disabled evidence row still stays visible on its model lane');
  assert.equal(orphan.total, 1);
  assert.equal(orphan.nodes.find((node) => node.id === 'entry')?.states.find((state) => state.id === 'disabled')?.count, 1);
});

test('model flows stay in lockstep with the account lane on every node and state', () => {
  const model = normalModel();
  const flows = model.flows ?? [];
  assert.ok(flows.length > 0);
  const seenIds = new Set<string>();
  for (const account of flows) {
    const models = account.modelFlows ?? [];
    assert.ok(models.length > 0, `${account.id} must expose its model flows`);
    for (const flow of models) {
      assert.match(flow.id, /^\d+:\d+:model:/);
      assert.equal(seenIds.has(flow.id), false, `duplicate model flow id ${flow.id}`);
      seenIds.add(flow.id);
      for (const node of flow.nodes) {
        if (node.rowKind !== 'evidence') continue;
        assert.equal(
          node.states.reduce((sum, state) => sum + state.count, 0),
          flow.total,
          `${flow.id}/${node.id} must account for every model evidence row`,
        );
      }
      assert.ok(flow.tokenCount >= 1);
      assert.ok(flow.protocols.length >= 1);
      assert.equal(flow.recentExecutions, flow.nodes.find((node) => node.id === 'execute')?.states.reduce((sum, state) => sum + state.count, 0));
    }
    for (const node of account.nodes) {
      for (const state of node.states) {
        const modelSum = models.reduce((sum, flow) => {
          const modelState = flow.nodes.find((candidate) => candidate.id === node.id)?.states.find((candidate) => candidate.id === state.id);
          return sum + (modelState?.count ?? 0);
        }, 0);
        assert.equal(
          modelSum,
          state.count,
          `${account.id}/${node.id}/${state.id}: model flows must add up to the account count`,
        );
      }
    }
  }
  const allModels = flows.flatMap((flow) => flow.modelFlows ?? []);
  assert.equal(allModels.some((flow) => flow.model === 'first-only'), false, 'first-probe-only models never appear');
});

test('model flows aggregate several Keys/protocols, include real event-only models, and stay honest without usage', () => {
  const ledger = makeLedger({
    probes: [
      passing({ tokenId: 100, model: 'shared', protocol: 'chat' }),
      passing({ tokenId: 101, model: 'shared', protocol: 'messages', tokenName: 'key-beta' }),
      probe({ tokenId: 100, model: 'first-only', owner: 'first', status: 'pending', validUntil: undefined, dueAt: undefined, nextAt: undefined }),
    ],
    recentEvents: [
      event({ id: 901, tokenId: 100, model: 'event-only', status: 'passed', at: iso(-5 * MIN) }),
      event({ id: 902, tokenId: 101, model: 'shared', status: 'retry', httpStatus: 502, at: iso(-3 * MIN) }),
      event({ id: 903, tokenId: 100, model: 'ghost-old', status: 'passed', at: iso(-2 * HOUR) }),
      event({ id: 904, tokenId: 100, model: 'ghost-first', tier: 'first', status: 'passed', at: iso(-5 * MIN) }),
    ],
  });
  const model = buildCanvasModel(ledger, makeKeySources(), { timeZone: 'Asia/Shanghai', locale: 'en-US' });
  const account = (model.flows ?? []).find((flow) => flow.id === '1:10');
  assert.ok(account);
  const models = account.modelFlows ?? [];
  assert.deepEqual(models.map((flow) => flow.model).sort(), ['event-only', 'shared']);

  const shared = models.find((flow) => flow.model === 'shared');
  assert.ok(shared);
  assert.equal(shared.total, 2);
  assert.deepEqual(shared.protocols, ['chat', 'messages']);
  assert.equal(shared.tokenCount, 2, 'same model on two Keys under the account is one lane and two Keys');
  assert.equal(shared.recentExecutions, 1);
  assert.equal(shared.nodes.find((node) => node.id === 'execute')?.states.find((state) => state.id === 'retry')?.count, 1);

  const eventOnly = models.find((flow) => flow.model === 'event-only');
  assert.ok(eventOnly, 'a model with a real last-hour execution still gets a lane');
  assert.equal(eventOnly.total, 0, 'execution-only does not invent evidence rows');
  assert.equal(eventOnly.tokenCount, 1);
  assert.equal(eventOnly.recentExecutions, 1);
  assert.equal(eventOnly.nodes.find((node) => node.id === 'execute')?.states.find((state) => state.id === 'passed')?.count, 1);
  assert.equal(eventOnly.nodes.find((node) => node.id === 'entry')?.states.every((state) => state.count === 0), true);

  const withoutUsage = buildCanvasModel(
    { ...ledger, siteProbeUsage: undefined },
    makeKeySources(),
    { timeZone: 'Asia/Shanghai', locale: 'en-US' },
  );
  const unknownModel = (withoutUsage.flows ?? [])
    .find((flow) => flow.id === '1:10')
    ?.modelFlows?.find((flow) => flow.model === 'shared');
  assert.ok(unknownModel);
  assert.equal(unknownModel.nodes.find((node) => node.id === 'gates')?.metric, '\u2014', 'unknown budget stays unknown on a model lane');
});

test('account flows carry their real active last-hour execution records in time order for the live pipeline', () => {
  const model = normalModel();
  const account = (model.flows ?? []).find((flow) => flow.id === '1:10');
  assert.ok(account);
  assert.deepEqual(account.executions?.map((event) => event.id), [707, 702, 701]);
  assert.deepEqual(account.executions?.map((event) => event.model), ['beta', 'beta', 'alpha']);
  assert.deepEqual(account.executions?.map((event) => event.atMs), [AT - HOUR, AT - 20 * MIN, AT - 10 * MIN]);
  assert.equal(account.executions?.some((event) => event.id === 704), false, 'first-tier execution never enters the live line');
  assert.equal(account.executions?.some((event) => event.id === 705 || event.id === 706), false, 'old and future events stay out');
});

test('FR-POOL-048/049 v2: textHot is display-only and never blocks a due review; image coverage still does', () => {
  const ledger = makeLedger({
    probes: [
      passing({
        tokenId: 100,
        model: 'policy-text',
        dueAt: iso(-MIN),
        nextAt: iso(-MIN),
        validUntil: iso(4 * HOUR),
      }),
      passing({
        tokenId: 100,
        model: 'gpt-image-2',
        dueAt: iso(-MIN),
        nextAt: iso(-MIN),
        validUntil: iso(6 * 24 * HOUR),
      }),
    ],
    policyTargets: [
      {
        tokenId: 100, model: 'policy-text', protocol: 'chat', owner: 'active', class: 'text',
        autoProbeEnabled: true, textHot: true, textSuccess24h: 25, textSuccess7d: 120,
        lastSuccessAt: iso(-MIN), policyBlockReason: 'text_traffic_hot',
      },
      {
        tokenId: 100, model: 'gpt-image-2', protocol: 'chat', owner: 'active', class: 'image',
        autoProbeEnabled: true, textHot: false, textSuccess24h: 0, textSuccess7d: 0,
        imageCoverage: 'candidate', policyBlockReason: 'coverage_saturated',
      },
    ],
  });
  const model = buildCanvasModel(ledger, makeKeySources(), { timeZone: 'Asia/Shanghai', locale: 'en-US' });
  assert.deepEqual(titlesFor(model, 'next', 'review_due'), ['policy-text']);
  assert.deepEqual(titlesFor(model, 'next', 'policy_blocked'), ['gpt-image-2']);
  assert.equal(titlesFor(model, 'next', 'policy_blocked').includes('policy-text'), false);
  assert.equal(stateOf(model, 'next', 'policy_blocked').count, 1);
});

test('FR-POOL-053 / GAP-72: autoRetryPaused is its own next-round stage and is not queued as ordinary recovery', () => {
  const ledger = makeLedger({
    probes: [
      failing({
        tokenId: 100,
        model: 'paused-retry',
        nextAt: iso(HOUR),
        autoRetryPaused: true,
      }),
    ],
  });
  const model = buildCanvasModel(ledger, makeKeySources(), { timeZone: 'Asia/Shanghai', locale: 'en-US' });
  assert.deepEqual(titlesFor(model, 'next', 'paused'), ['paused-retry']);
  assert.equal(stateOf(model, 'next', 'paused').count, 1);
  assert.equal(model.itemsFor.next.paused[0]?.meta, 'paused');
  assert.deepEqual(titlesFor(model, 'queue', 'waiting'), ['paused-retry']);
  assert.deepEqual(titlesFor(model, 'gates', 'waiting'), ['paused-retry']);
  assert.equal(titlesFor(model, 'queue', 'p1').length, 0);
  assert.equal(titlesFor(model, 'next', 'recovery_waiting').length, 0);
});

test('GAP-69: canvas v2 site hour budget is effective per site, not the legacy activeSiteRatePerHour', () => {
  const ledger = makeLedger({
    settings: V2_SETTINGS,
    probes: [
      passing({ tokenId: 100, model: 'site-one-active' }),
      passing({
        tokenId: 200,
        model: 'site-two-active',
        siteId: 2,
        siteName: 'magic',
        accountId: 20,
        accountName: 'acct-magic',
        tokenName: 'key-gamma',
      }),
    ],
    siteProbeUsage: [
      { siteId: 1, minuteUsed: 0, hourUsed: 60 },
      { siteId: 2, minuteUsed: 0, hourUsed: 60 },
    ],
  });
  const model = buildCanvasModel(ledger, makeKeySources(), { timeZone: 'Asia/Shanghai', locale: 'en-US' });
  const site1 = model.siteBudgets?.find((row) => row.siteId === 1);
  const site2 = model.siteBudgets?.find((row) => row.siteId === 2);
  assert.equal(site1?.hourBudget, 120, 'site 1 has two enabled accounts × 60/h');
  assert.equal(site1?.full, false);
  assert.equal(site2?.hourBudget, 60, 'site 2 has one enabled account × 60/h');
  assert.equal(site2?.full, true);
  assert.equal(canvasSiteProbeBudget({ settings: V2_SETTINGS }, 2), 120);
  assert.equal(canvasSiteProbeBudget({ settings: V2_SETTINGS }), null, 'without account observation the v2 cap is unknown');

  const explicitSettings: ProbeSettings = {
    ...V2_SETTINGS,
    accountBudget: { ...V2_SETTINGS.accountBudget, siteCapPerHour: 45, siteCapPerMinute: 3 },
  };
  const explicit = buildCanvasModel(
    { ...ledger, settings: explicitSettings },
    makeKeySources(),
    { timeZone: 'Asia/Shanghai', locale: 'en-US' },
  );
  assert.ok((explicit.siteBudgets ?? []).every((row) => row.hourBudget === 45));

  const storedCap = makeLedger({
    settings: V2_SETTINGS,
    probes: [passing({ tokenId: 100, model: 'site-one-active' })],
    siteProbeUsage: [{ siteId: 1, minuteUsed: 0, hourUsed: 88 }],
    probeBudget: {
      generatedAt: NOW,
      accounts: [budgetAccount({ siteCapHour: 88 })],
      entries: [],
    },
  });
  const storedModel = buildCanvasModel(storedCap, makeKeySources(), {
    timeZone: 'Asia/Shanghai',
    locale: 'en-US',
  });
  assert.equal(storedModel.siteBudgets?.find((row) => row.siteId === 1)?.hourBudget, 88);
  assert.equal(storedModel.siteBudgets?.find((row) => row.siteId === 1)?.full, true);

  const noSources = buildCanvasModel(ledger, null, { timeZone: 'Asia/Shanghai', locale: 'en-US' });
  assert.ok((noSources.siteBudgets ?? []).every((row) => row.hourBudget === null && row.full === null));
});

test('GAP-69: canvas v2 gates use account quota, reserves and lending; auto site cap is observational only', () => {
  const probes = [
    passing({
      tokenId: 100,
      model: 'renewal-borrows',
      dueAt: iso(-MIN),
      nextAt: iso(-MIN),
      validUntil: iso(6 * HOUR),
    }),
    failing({
      tokenId: 100,
      model: 'retry-cannot-borrow',
      nextAt: iso(-MIN),
    }),
  ];
  const accounts = [
    budgetAccount({
      usedOwnMinute: 4,
      usedOwnHour: 4,
      selfUsedMinute: 4,
      selfUsedHour: 4,
      lendableMinute: 0,
      lendableHour: 0,
    }),
    budgetAccount({
      accountId: 11,
      accountName: 'acct-two',
      lendableMinute: 4,
      lendableHour: 60,
    }),
  ];
  const ledger = makeLedger({
    settings: V2_SETTINGS,
    probes,
    probeBudget: { generatedAt: NOW, accounts, entries: [] },
    siteProbeUsage: [{ siteId: 1, minuteUsed: 8, hourUsed: 120 }],
  });
  const model = buildCanvasModel(ledger, makeKeySources(), { timeZone: 'Asia/Shanghai', locale: 'en-US' });
  assert.equal(stateOf(model, 'gates', 'budget').count, 1);
  assert.deepEqual(titlesFor(model, 'gates', 'budget'), ['retry-cannot-borrow']);
  assert.ok(titlesFor(model, 'gates', 'pass').includes('renewal-borrows'));
  assert.equal(model.itemsFor.gates.budget[0]?.meta, 'budget');
  assert.equal(
    model.itemsFor.gates.pass.find((item) => item.title === 'renewal-borrows')?.meta,
    'review_due',
  );

  const missing = makeLedger({ settings: V2_SETTINGS, probes, siteProbeUsage: ledger.siteProbeUsage });
  const unknown = buildCanvasModel(missing, makeKeySources(), { timeZone: 'Asia/Shanghai', locale: 'en-US' });
  assert.equal(stateOf(unknown, 'gates', 'budget').count, 0);
  assert.equal(nodeOf(unknown, 'gates').metric, '\u2014', 'missing probeBudget is unknown, not zero blocks');

  const explicitSettings: ProbeSettings = {
    ...V2_SETTINGS,
    accountBudget: {
      ...V2_SETTINGS.accountBudget,
      siteCapPerMinute: 8,
      siteCapPerHour: 120,
    },
  };
  const capped = buildCanvasModel(
    { ...ledger, settings: explicitSettings },
    makeKeySources(),
    { timeZone: 'Asia/Shanghai', locale: 'en-US' },
  );
  assert.equal(stateOf(capped, 'gates', 'budget').count, 2, 'explicit site cap blocks before lending');
});
