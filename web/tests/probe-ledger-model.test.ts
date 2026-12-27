import test from 'node:test';
import assert from 'node:assert/strict';
import {
  activePassedDue,
  buildLedgerModel,
  buildLedgerRows,
  countIssues,
  eventsForTarget,
  filterLedgerRows,
  firstSiteRate,
  isTokenOperational,
  ledgerPageSizeForHeight,
  ledgerUrlSearch,
  parseLedgerUrlState,
  resolveSelection,
  simulationFor,
  stripStats,
  targetKey,
  trafficUpcoming,
  trafficWindowFor,
  whyOf,
} from '../src/features/probe-ledger/probe-ledger-model.ts';
import type {
  KeySources,
  ProbeBudgetAccount,
  ProbeFlowLedger,
  ProbeFlowLedgerEvent,
  ProbeFlowLedgerFirstQueueRow,
  ProbeFlowLedgerProbe,
  ProbeSettings,
} from '../src/api/types.ts';

// (import list continued below)

// FR-UI-030: the ledger derives every status from the snapshot. These tests pin the
// rules called out in the spec: ownership, traffic key (Key + model, never protocol),
// window upcoming, manual simulation, disabled layering and the first-probe rate gate.

const AT = Date.parse('2026-12-21T06:33:43.813693Z');
const MIN = 60_000;
const HOUR = 3_600_000;

const SETTINGS: ProbeSettings = {
  trafficDelayMinutes: 10,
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
    enabled: true,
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

function iso(ms: number): string {
  return new Date(ms).toISOString();
}

function keySources(flags: { site?: boolean; account?: boolean; token?: boolean } = {}): KeySources {
  const siteEnabled = flags.site ?? true;
  const accountEnabled = flags.account ?? true;
  const tokenEnabled = flags.token ?? true;
  const makeToken = (id: number, name: string, enabled: boolean, hasKey = true) => ({
    id,
    name,
    enabled,
    hasKey,
    modelCount: 4,
    windowRate: null,
    windowRateSource: '',
  });
  return {
    sites: [
      {
        id: 1,
        name: 'spec',
        platform: 'sub2api',
        enabled: siteEnabled,
        accounts: [
          {
            id: 10,
            name: 'agent2api',
            enabled: accountEnabled,
            tokens: [
              makeToken(100, 'key-one', tokenEnabled),
              makeToken(101, 'key-two', tokenEnabled),
            ],
          },
        ],
      },
      {
        id: 2,
        name: 'other-site',
        platform: 'sub2api',
        enabled: true,
        accounts: [
          {
            id: 20,
            name: 'other-account',
            enabled: true,
            tokens: [makeToken(200, 'key-other', true)],
          },
        ],
      },
    ],
  };
}

function probe(overrides: Partial<ProbeFlowLedgerProbe> & Pick<ProbeFlowLedgerProbe, 'model'>): ProbeFlowLedgerProbe {
  return {
    tokenId: 100,
    protocol: 'chat',
    status: 'passed',
    owner: 'active',
    ...overrides,
  };
}

function queue(
  overrides: Partial<ProbeFlowLedgerFirstQueueRow> & Pick<ProbeFlowLedgerFirstQueueRow, 'model'>,
): ProbeFlowLedgerFirstQueueRow {
  return {
    tokenId: 100,
    protocol: 'chat',
    status: 'pending',
    attempts: 0,
    nextAt: iso(AT + 2 * MIN),
    enqueuedAt: iso(AT - 10 * MIN),
    expiresAt: iso(AT + 20 * HOUR),
    lastError: '',
    testedAt: null,
    ...overrides,
  };
}

function ledger(overrides: Partial<ProbeFlowLedger> = {}): ProbeFlowLedger {
  return {
    generatedAt: iso(AT),
    settings: SETTINGS,
    probes: [],
    firstQueue: [],
    traffic: [],
    accountBackoffs: [],
    gates: [],
    siteUsage: [{ siteId: 1, minuteUsed: 0, hourUsed: 0 }],
    tokenConfigs: [
      {
        tokenId: 100,
        config: {
          enabled: true,
          autoProbe: true,
          probeValidityHours: 24,
          probeRatePerMinute: 2,
          discoveryDailyLimit: 12,
        },
      },
      {
        tokenId: 101,
        config: { enabled: true, autoProbe: true, probeValidityHours: 24 },
      },
      {
        tokenId: 200,
        config: { enabled: true, autoProbe: true, probeValidityHours: 24 },
      },
    ],
    recentEvents: [],
    decisions24h: [],
    ...overrides,
  };
}

function budgetAccount(overrides: Partial<ProbeBudgetAccount> = {}): ProbeBudgetAccount {
  return {
    siteId: 1,
    siteName: 'spec',
    accountId: 10,
    accountName: 'agent2api',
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

function modelOf(overrides: Partial<ProbeFlowLedger> = {}, sources = keySources()) {
  return buildLedgerModel(ledger(overrides), sources);
}

function event(overrides: Partial<ProbeFlowLedgerEvent>): ProbeFlowLedgerEvent {
  return {
    id: 1,
    tokenId: 100,
    model: 'm',
    protocol: 'chat',
    tier: 'manual',
    status: 'passed',
    httpStatus: 200,
    errorCode: '',
    failureClass: 'none',
    durationMs: 120,
    at: iso(AT - MIN),
    ...overrides,
  };
}

test('ownership: owner=first maps to the first queue, everything else is active', () => {
  const model = modelOf({
    probes: [
      probe({ model: 'first-pending', owner: 'first', status: 'pending' }),
      probe({ model: 'first-retry', owner: 'first', status: 'failed', failureClass: 'transport' }),
      probe({ model: 'first-done', owner: 'first', status: 'failed', failureClass: 'model' }),
      probe({ model: 'active-with-done-row', owner: 'active', status: 'retry', failureClass: 'transport', nextAt: iso(AT + 5 * MIN) }),
      probe({ model: 'active-no-owner', owner: undefined, status: 'passed', dueAt: iso(AT + 5 * HOUR), nextAt: iso(AT + 5 * HOUR), validUntil: iso(AT + 20 * HOUR) }),
    ],
    firstQueue: [
      queue({ model: 'first-pending', status: 'pending', attempts: 0 }),
      queue({ model: 'first-retry', status: 'failed', attempts: 1, nextAt: iso(AT + 4 * MIN) }),
      queue({ model: 'first-done', status: 'done', attempts: 2 }),
      // A stale queue row must not turn an active-owner probe back into a first probe.
      queue({ model: 'active-with-done-row', status: 'failed', attempts: 1, nextAt: iso(AT + 4 * MIN) }),
    ],
  });
  const rows = buildLedgerRows(model, AT);
  const byModel = new Map(rows.map((row) => [row.target.model, row]));

  assert.equal(byModel.get('first-pending')?.target.phase, 'first');
  assert.equal(byModel.get('first-pending')?.why.code, 'first-next');
  assert.equal(byModel.get('first-pending')?.stage.code, 'first-pending');

  assert.equal(byModel.get('first-retry')?.target.phase, 'first');
  assert.equal(byModel.get('first-retry')?.why.code, 'first-backoff');
  assert.equal(byModel.get('first-retry')?.why.until, iso(AT + 4 * MIN));
  assert.equal(byModel.get('first-retry')?.stage.code, 'first-retry');

  assert.equal(byModel.get('first-done')?.why.code, 'first-ended');
  assert.equal(byModel.get('first-done')?.stage.code, 'first-ended');

  assert.equal(byModel.get('active-with-done-row')?.target.phase, 'active');
  assert.equal(byModel.get('active-with-done-row')?.target.queue?.status, 'failed');
  assert.equal(byModel.get('active-with-done-row')?.why.code, 'backoff-row');
  assert.equal(byModel.get('active-with-done-row')?.stage.code, 'active-retry');

  assert.equal(byModel.get('active-no-owner')?.target.phase, 'active');
  assert.equal(byModel.get('active-no-owner')?.why.code, 'review-wait');
  assert.equal(byModel.get('active-no-owner')?.stage.code, 'active-passed');
});

test('first probes ignore traffic delay but share account backoff and the site gate in v2', () => {
  const base = {
    probes: [probe({ model: 'first-shared', owner: 'first', status: 'pending' })],
    firstQueue: [queue({ model: 'first-shared', status: 'pending', attempts: 0 })],
    traffic: [{ tokenId: 100, model: 'first-shared', protocol: 'chat', lastSuccessAt: iso(AT - MIN) }],
  };
  const trafficOnly = modelOf(base);
  let row = buildLedgerRows(trafficOnly, AT)[0];
  assert.equal(row.why.code, 'first-next');
  // FR-POOL-039 v2: traffic delay only ever applies to failed/retry rows, never
  // to a first probe (the pure window lookup still matches the same target key).
  assert.equal(row.traffic, null, 'first probes never get a traffic delay window');
  assert.equal(row.trafficHit, false);
  assert.ok(trafficWindowFor(trafficOnly, 100, 'first-shared', 'chat', AT));
  assert.equal(trafficUpcoming(trafficOnly, row.target, AT), null);

  // FR-POOL-054/056: v2 first probes share the account backoff...
  const backedOff = modelOf({
    ...base,
    accountBackoffs: [{ accountId: 10, nextAt: iso(AT + 5 * MIN), reason: 'upstream_forbidden' }],
  });
  row = buildLedgerRows(backedOff, AT)[0];
  assert.equal(row.why.code, 'backoff', 'v2 first probes share the account backoff');
  assert.equal(row.why.until, iso(AT + 5 * MIN));
  assert.equal(row.why.params.reason, 'upstream_forbidden');

  // ...and the site gate, while an expired row is history and no longer blocks.
  const gated = modelOf({
    ...base,
    accountBackoffs: [{ accountId: 11, nextAt: iso(AT + 5 * MIN), reason: 'other_account' }],
    gates: [{ origin: 'site:1', nextAt: iso(AT + 5 * MIN) }],
  });
  row = buildLedgerRows(gated, AT)[0];
  assert.equal(row.why.code, 'gate', 'v2 first probes share the site gate');
  assert.equal(row.why.until, iso(AT + 5 * MIN));
});

test('traffic matches the same (tokenId, model, protocol); other protocols and passed rows are unaffected', () => {
  const traffic = { tokenId: 100, model: 'DeepSeek-V4.1-Flash', protocol: 'chat', lastSuccessAt: iso(AT - 2 * MIN) };
  const rows = [
    probe({ model: 'DeepSeek-V4.1-Flash', protocol: 'chat', status: 'retry', failureClass: 'transport', nextAt: iso(AT + 5 * MIN) }),
    probe({ model: 'DeepSeek-V4.1-Flash', protocol: 'responses', status: 'retry', failureClass: 'transport', nextAt: iso(AT + 5 * MIN) }),
    probe({ model: 'Another-Model', protocol: 'chat', status: 'retry', failureClass: 'transport', nextAt: iso(AT + 5 * MIN) }),
    probe({ tokenId: 101, model: 'DeepSeek-V4.1-Flash', protocol: 'chat', status: 'retry', failureClass: 'transport', nextAt: iso(AT + 5 * MIN) }),
    probe({
      model: 'DeepSeek-V4.1-Flash',
      protocol: 'chat',
      status: 'passed',
      dueAt: iso(AT - MIN),
      nextAt: iso(AT - MIN),
      validUntil: iso(AT + 20 * HOUR),
    }),
  ];
  const model = modelOf({
    probes: rows,
    traffic: [traffic],
    tokenConfigs: [
      { tokenId: 100, config: { enabled: true, autoProbe: true, probeValidityHours: 24 } },
      { tokenId: 101, config: { enabled: true, autoProbe: true, probeValidityHours: 24 } },
    ],
  });
  const derived = buildLedgerRows(model, AT);
  const chat = derived.find((row) => row.target.protocol === 'chat' && row.target.tokenId === 100)!;
  const responses = derived.find((row) => row.target.protocol === 'responses' && row.target.tokenId === 100)!;
  const otherModel = derived.find((row) => row.target.model === 'Another-Model')!;
  const otherToken = derived.find((row) => row.target.tokenId === 101)!;
  const passed = derived.find((row) => row.target.status === 'passed')!;

  assert.equal(chat.why.code, 'traffic-upcoming');
  assert.equal(chat.trafficHit, true);
  // Same Key and model, different call protocol: no inherit, no delay.
  assert.equal(responses.traffic, null);
  assert.equal(responses.trafficHit, false);
  assert.equal(responses.why.code, 'backoff-row');
  assert.equal(otherModel.trafficHit, false);
  assert.equal(otherToken.trafficHit, false);
  assert.equal(whyOf(model, otherModel.target, AT).code, 'backoff-row');
  assert.equal(whyOf(model, otherToken.target, AT).code, 'backoff-row');
  // A passed row is due for renewal, never skipped by real traffic.
  assert.equal(passed.traffic, null);
  assert.equal(passed.trafficHit, false);
  assert.equal(passed.why.code, 'review-due');

  assert.ok(trafficWindowFor(model, 100, 'DeepSeek-V4.1-Flash', 'chat', AT));
  assert.equal(trafficWindowFor(model, 100, 'DeepSeek-V4.1-Flash', 'responses', AT), null, 'protocol is part of the key');
  assert.equal(trafficWindowFor(model, 100, 'deepseek-v4.1-flash', 'chat', AT), null, 'model match is exact');
  assert.equal(trafficWindowFor(model, 100, 'DeepSeek-V4.1-Flash', 'chat', AT + 8 * MIN + 1), null, 'expired window does not count');

  const disabledDelay = buildLedgerModel(
    ledger({ settings: { ...SETTINGS, trafficDelayMinutes: 0 }, probes: rows.slice(0, 2), traffic: [traffic] }),
    keySources(),
  );
  assert.equal(trafficWindowFor(disabledDelay, 100, 'DeepSeek-V4.1-Flash', 'chat', AT), null);
  assert.equal(buildLedgerRows(disabledDelay, AT)[0].why.code, 'backoff-row');
});

test('traffic upcoming: only a failed retry inside the same-protocol window is postponed; passed reviews are never delayed', () => {
  const lastSuccessAt = iso(AT);
  const upcoming = buildLedgerModel(
    ledger({
      probes: [probe({ model: 'soon', protocol: 'chat', status: 'retry', failureClass: 'transport', nextAt: iso(AT + 48_000) })],
      traffic: [{ tokenId: 100, model: 'soon', protocol: 'chat', lastSuccessAt }],
    }),
    keySources(),
  );
  const upcomingRow = buildLedgerRows(upcoming, AT)[0];
  assert.equal(upcomingRow.workDue, false);
  assert.equal(upcomingRow.why.code, 'traffic-upcoming');
  assert.equal(upcomingRow.why.until, iso(AT + 10 * MIN));
  assert.equal(upcomingRow.upcoming?.dueAt, iso(AT + 48_000));
  assert.equal(upcomingRow.upcoming?.delayMs, 10 * MIN - 48_000);
  assert.equal(upcomingRow.why.params.seconds, 552);
  assert.equal(upcomingRow.why.params.dueAt, iso(AT + 48_000));

  const due = buildLedgerModel(
    ledger({
      probes: [probe({ model: 'due', status: 'failed', failureClass: 'model', nextAt: iso(AT - MIN) })],
      traffic: [{ tokenId: 100, model: 'due', protocol: 'chat', lastSuccessAt }],
    }),
    keySources(),
  );
  const dueRow = buildLedgerRows(due, AT)[0];
  assert.equal(dueRow.workDue, true);
  assert.equal(dueRow.why.code, 'traffic');
  assert.equal(dueRow.why.until, iso(AT + 10 * MIN));
  assert.equal(dueRow.upcoming, null);

  // A failed retry whose protocol differs from the success does not match.
  const otherProtocol = buildLedgerModel(
    ledger({
      probes: [probe({ model: 'other-proto', protocol: 'responses', status: 'retry', failureClass: 'transport', nextAt: iso(AT + 48_000) })],
      traffic: [{ tokenId: 100, model: 'other-proto', protocol: 'chat', lastSuccessAt }],
    }),
    keySources(),
  );
  const otherProtocolRow = buildLedgerRows(otherProtocol, AT)[0];
  assert.equal(otherProtocolRow.traffic, null);
  assert.equal(otherProtocolRow.why.code, 'backoff-row');

  // Not due, nextAt after window end: the window hits the target but will not postpone it.
  const late = buildLedgerModel(
    ledger({
      probes: [probe({ model: 'late', status: 'failed', failureClass: 'model', nextAt: iso(AT + 20 * MIN) })],
      traffic: [{ tokenId: 100, model: 'late', protocol: 'chat', lastSuccessAt }],
    }),
    keySources(),
  );
  const lateRow = buildLedgerRows(late, AT)[0];
  assert.equal(lateRow.why.code, 'backoff-row');
  assert.equal(lateRow.trafficHit, true);
  assert.equal(lateRow.upcoming, null);

  // A passed row whose dueAt falls inside the window is never "upcoming" or delayed;
  // traffic only renews passed evidence, due reviews stay due.
  const passed = buildLedgerModel(
    ledger({
      probes: [
        probe({
          model: 'passed-soon',
          status: 'passed',
          dueAt: iso(AT + 5 * MIN),
          nextAt: iso(AT + 5 * MIN),
          validUntil: iso(AT + 20 * HOUR),
        }),
      ],
      traffic: [{ tokenId: 100, model: 'passed-soon', protocol: 'chat', lastSuccessAt }],
    }),
    keySources(),
  );
  const passedRow = buildLedgerRows(passed, AT)[0];
  assert.equal(passedRow.traffic, null);
  assert.equal(passedRow.upcoming, null);
  assert.equal(passedRow.why.code, 'review-wait');
});

test('manual simulation: active bypasses nextAt/traffic, first cannot switch, hard gates remain', () => {
  const rowsProbe = [
    probe({ model: 'traffic-upcoming', protocol: 'chat', status: 'retry', failureClass: 'transport', nextAt: iso(AT + 48_000) }),
    probe({ model: 'plain', status: 'failed', failureClass: 'model', nextAt: iso(AT + 5 * MIN) }),
    probe({ model: 'first', owner: 'first', status: 'pending' }),
    probe({ model: 'blocked', status: 'failed', failureClass: 'account', nextAt: iso(AT + 5 * MIN) }),
    probe({ model: 'gated', status: 'failed', failureClass: 'transport', nextAt: iso(AT + 5 * MIN) }),
  ];
  const traffic = [{ tokenId: 100, model: 'traffic-upcoming', protocol: 'chat', lastSuccessAt: iso(AT) }];
  const base = {
    probes: rowsProbe,
    firstQueue: [queue({ model: 'first', status: 'pending' })],
    traffic,
  };

  const open = buildLedgerModel(ledger(base), keySources());
  const upcomingTarget = open.targetByKey.get(targetKey(100, 'traffic-upcoming', 'chat'))!;
  assert.deepEqual(simulationFor(open, upcomingTarget, AT), {
    state: 'ok',
    variant: 'traffic-upcoming',
    status: 'retry',
  });
  const plainTarget = open.targetByKey.get(targetKey(100, 'plain', 'chat'))!;
  assert.deepEqual(simulationFor(open, plainTarget, AT), { state: 'ok', variant: 'none', status: 'failed' });
  const firstTarget = open.targetByKey.get(targetKey(100, 'first', 'chat'))!;
  assert.deepEqual(simulationFor(open, firstTarget, AT), {
    state: 'blocked',
    code: 'first',
    until: null,
    reason: null,
  });

  // Account backoff blocks manual even though the row's own nextAt is near.
  const backoffModel = buildLedgerModel(
    ledger({ ...base, traffic: [], accountBackoffs: [{ accountId: 10, nextAt: iso(AT + 6 * MIN), reason: 'upstream_forbidden' }] }),
    keySources(),
  );
  const blocked = backoffModel.targetByKey.get(targetKey(100, 'blocked', 'chat'))!;
  assert.deepEqual(simulationFor(backoffModel, blocked, AT), {
    state: 'blocked',
    code: 'backoff',
    until: iso(AT + 6 * MIN),
    reason: 'upstream_forbidden',
  });
  assert.equal(whyOf(backoffModel, blocked, AT).code, 'backoff');
  // An expired backoff row is history, not a gate.
  const expiredBackoff = buildLedgerModel(
    ledger({ ...base, traffic: [], accountBackoffs: [{ accountId: 10, nextAt: iso(AT - 1), reason: 'upstream_forbidden' }] }),
    keySources(),
  );
  const unblocked = expiredBackoff.targetByKey.get(targetKey(100, 'blocked', 'chat'))!;
  assert.equal(simulationFor(expiredBackoff, unblocked, AT).state, 'ok');
  assert.equal(whyOf(expiredBackoff, unblocked, AT).code, 'backoff-row');

  // Site gate blocks manual while unexpired, and expires by nextAt.
  const gateModel = buildLedgerModel(
    ledger({ ...base, traffic: [], gates: [{ origin: 'site:1', nextAt: iso(AT + 2 * MIN) }] }),
    keySources(),
  );
  const gated = gateModel.targetByKey.get(targetKey(100, 'gated', 'chat'))!;
  assert.deepEqual(simulationFor(gateModel, gated, AT), {
    state: 'blocked',
    code: 'gate',
    until: iso(AT + 2 * MIN),
    reason: null,
  });
  assert.equal(whyOf(gateModel, gated, AT).code, 'gate');
  assert.equal(simulationFor(gateModel, gated, AT + 2 * MIN + 1).state, 'ok');
  assert.equal(whyOf(gateModel, gated, AT + 2 * MIN + 1).code, 'backoff-row');

  // Disabled targets never enter the ledger list (FR-UI-030). The pure simulation
  // helper still treats a disabled token as the first hard gate if called directly.
  const disabledTarget = { ...plainTarget, token: { ...plainTarget.token!, enabled: false } };
  assert.deepEqual(simulationFor(open, disabledTarget, AT), {
    state: 'blocked',
    code: 'disabled',
    until: null,
    reason: null,
  });

  // Due traffic on an active row: manual bypasses the currently effective delay.
  const dueTrafficModel = buildLedgerModel(
    ledger({
      probes: [probe({ model: 'due-now', status: 'failed', failureClass: 'model', nextAt: iso(AT - MIN) })],
      traffic: [{ tokenId: 100, model: 'due-now', protocol: 'chat', lastSuccessAt: iso(AT) }],
    }),
    keySources(),
  );
  const dueNow = dueTrafficModel.targets[0];
  assert.equal(whyOf(dueTrafficModel, dueNow, AT).code, 'traffic');
  assert.deepEqual(simulationFor(dueTrafficModel, dueNow, AT), {
    state: 'ok',
    variant: 'traffic',
    status: 'failed',
  });
});

test('disabled site/account/Key and config-off targets are not listed or counted', () => {
  const probeRow = probe({
    model: 'passed-on-disabled',
    status: 'passed',
    dueAt: iso(AT + 5 * HOUR),
    nextAt: iso(AT + 5 * HOUR),
    validUntil: iso(AT + 20 * HOUR),
  });
  const cfgOff = (patch: { enabled?: boolean; autoProbe?: boolean }) =>
    buildLedgerModel(
      ledger({
        probes: [probeRow],
        tokenConfigs: [{ tokenId: 100, config: { enabled: patch.enabled ?? true, autoProbe: patch.autoProbe ?? true, probeValidityHours: 24 } }],
      }),
      keySources(),
    );

  const healthy = cfgOff({});
  assert.equal(isTokenOperational(healthy, healthy.targets[0]), true);
  assert.equal(buildLedgerRows(healthy, AT)[0].stage.code, 'active-passed');

  for (const [label, hidden] of [
    ['site disabled', buildLedgerModel(ledger({ probes: [probeRow] }), keySources({ site: false }))],
    ['account disabled', buildLedgerModel(ledger({ probes: [probeRow] }), keySources({ account: false }))],
    ['token disabled', buildLedgerModel(ledger({ probes: [probeRow] }), keySources({ token: false }))],
    ['config.enabled=false', cfgOff({ enabled: false })],
    ['config.autoProbe=false', cfgOff({ autoProbe: false })],
  ] as const) {
    assert.equal(hidden.targets.length, 0, label);
    assert.equal(hidden.targetByKey.size, 0, label);
    assert.equal(buildLedgerRows(hidden, AT).length, 0, label);
    assert.equal(stripStats(hidden, buildLedgerRows(hidden, AT)).total, 0, label);
  }

  // A token missing from key-sources cannot be verified as enabled → not listed.
  const unknownToken = buildLedgerModel(ledger({ probes: [probe({ tokenId: 999, model: 'ghost' })] }), keySources());
  assert.equal(unknownToken.targets.length, 0);
  assert.equal(unknownToken.targetByKey.size, 0);

  // A disabled first-pending target is not listed either, and cannot inflate the strip.
  const pendingDisabled = modelOf(
    {
      probes: [probe({ model: 'dp', owner: 'first', status: 'pending' })],
      firstQueue: [queue({ model: 'dp', status: 'pending' })],
    },
    keySources({ site: false }),
  );
  const rows = buildLedgerRows(pendingDisabled, AT);
  const stats = stripStats(pendingDisabled, rows);
  assert.equal(rows.length, 0);
  assert.equal(stats.total, 0);
  assert.equal(stats.firstPending, 0);
});

test('legacy first-probe site budget: firstSiteRate* + siteUsage only applies when accountBudget.enabled=false', () => {
  const legacySettings: ProbeSettings = {
    ...SETTINGS,
    accountBudget: { ...SETTINGS.accountBudget, enabled: false },
  };
  const base = {
    probes: [probe({ model: 'first', owner: 'first', status: 'pending' })],
    firstQueue: [queue({ model: 'first', status: 'pending', attempts: 0 })],
  };
  const hourFull = buildLedgerModel(
    ledger({ ...base, settings: legacySettings, siteUsage: [{ siteId: 1, minuteUsed: 0, hourUsed: 60 }] }),
    keySources(),
  );
  const hourRow = buildLedgerRows(hourFull, AT)[0];
  assert.equal(hourRow.why.code, 'first-rate');
  assert.equal(hourRow.why.params.window, 'hour');
  assert.equal(hourRow.why.params.used, 60);
  assert.equal(hourRow.why.params.limit, 60);
  assert.deepEqual(firstSiteRate(hourFull, hourRow.target), {
    siteId: 1,
    minuteUsed: 0,
    hourUsed: 60,
    minuteLimit: 4,
    hourLimit: 60,
    minuteFull: false,
    hourFull: true,
    anyFull: true,
  });

  const minuteFull = buildLedgerModel(
    ledger({ ...base, settings: legacySettings, siteUsage: [{ siteId: 1, minuteUsed: 4, hourUsed: 59 }] }),
    keySources(),
  );
  assert.equal(buildLedgerRows(minuteFull, AT)[0].why.code, 'first-rate');
  assert.equal(buildLedgerRows(minuteFull, AT)[0].why.params.window, 'minute');
  assert.equal(buildLedgerRows(minuteFull, AT)[0].why.params.used, 4);

  const below = buildLedgerModel(
    ledger({ ...base, settings: legacySettings, siteUsage: [{ siteId: 1, minuteUsed: 3, hourUsed: 59 }] }),
    keySources(),
  );
  const belowRow = buildLedgerRows(below, AT)[0];
  assert.equal(belowRow.why.code, 'first-next');
  assert.equal(belowRow.why.params.interval, 2);

  // Usage is per site: the same settings on an unused site are not rate limited.
  const otherSite = buildLedgerModel(
    ledger({
      probes: [probe({ tokenId: 200, model: 'first-other', owner: 'first', status: 'pending' })],
      firstQueue: [queue({ tokenId: 200, model: 'first-other', status: 'pending' })],
      settings: legacySettings,
      siteUsage: [{ siteId: 1, minuteUsed: 0, hourUsed: 100 }, { siteId: 2, minuteUsed: 0, hourUsed: 0 }],
    }),
    keySources(),
  );
  assert.equal(buildLedgerRows(otherSite, AT)[0].why.code, 'first-next');

  // A failed first row whose retry time has come still waits for the site budget.
  const retryRate = buildLedgerModel(
    ledger({
      probes: [probe({ model: 'first-retry', owner: 'first', status: 'failed' })],
      firstQueue: [queue({ model: 'first-retry', status: 'failed', attempts: 1, nextAt: iso(AT - MIN) })],
      settings: legacySettings,
      siteUsage: [{ siteId: 1, minuteUsed: 0, hourUsed: 60 }],
    }),
    keySources(),
  );
  assert.equal(buildLedgerRows(retryRate, AT)[0].why.code, 'first-rate');

  const retryReady = buildLedgerModel(
    ledger({
      probes: [probe({ model: 'first-retry', owner: 'first', status: 'failed' })],
      firstQueue: [queue({ model: 'first-retry', status: 'failed', attempts: 1, nextAt: iso(AT - MIN) })],
      settings: legacySettings,
      siteUsage: [{ siteId: 1, minuteUsed: 0, hourUsed: 0 }],
    }),
    keySources(),
  );
  assert.equal(buildLedgerRows(retryReady, AT)[0].why.code, 'first-retry-ready');

  // Attempts exhausted, TTL expired and a missing queue row are distinct first facts.
  const exhausted = buildLedgerModel(
    ledger({
      probes: [probe({ model: 'exhausted', owner: 'first', status: 'failed' })],
      firstQueue: [queue({ model: 'exhausted', status: 'failed', attempts: 3, nextAt: iso(AT + MIN) })],
    }),
    keySources(),
  );
  assert.equal(buildLedgerRows(exhausted, AT)[0].why.code, 'first-exhausted');

  const expired = buildLedgerModel(
    ledger({
      probes: [probe({ model: 'expired', owner: 'first', status: 'pending' })],
      firstQueue: [queue({ model: 'expired', status: 'pending', expiresAt: iso(AT - 1) })],
    }),
    keySources(),
  );
  assert.equal(buildLedgerRows(expired, AT)[0].why.code, 'first-expired');

  const queued = buildLedgerModel(
    ledger({ probes: [probe({ model: 'queued', owner: 'first', status: 'pending' })] }),
    keySources(),
  );
  assert.equal(buildLedgerRows(queued, AT)[0].why.code, 'first-queued');
});

test('v2 first probes do not use firstSiteRate*: account backoff/site gate win and old snapshots default to v2', () => {
  const base = {
    probes: [probe({ model: 'first', owner: 'first', status: 'pending' })],
    firstQueue: [queue({ model: 'first', status: 'pending', attempts: 0 })],
  };
  const fullUsage = [{ siteId: 1, minuteUsed: 4, hourUsed: 60 }];
  const legacySettings: ProbeSettings = {
    ...SETTINGS,
    accountBudget: { ...SETTINGS.accountBudget, enabled: false },
  };

  // Default SETTINGS: accountBudget.enabled=true, so full legacy siteUsage no longer blocks.
  const v2 = buildLedgerModel(ledger({ ...base, siteUsage: fullUsage }), keySources());
  assert.equal(buildLedgerRows(v2, AT)[0].why.code, 'first-next');

  // An older snapshot without accountBudget is normalised to the v2 default (enabled).
  const missingBudget = { ...SETTINGS } as Partial<ProbeSettings>;
  delete missingBudget.accountBudget;
  const oldShape = buildLedgerModel(
    ledger({ ...base, settings: missingBudget as ProbeSettings, siteUsage: fullUsage }),
    keySources(),
  );
  assert.equal(
    buildLedgerRows(oldShape, AT)[0].why.code,
    'first-next',
    'missing accountBudget must not fall back to firstSiteRate* blocking',
  );

  // Explicit legacy opt-out still shows the firstSiteRate* block.
  const legacy = buildLedgerModel(
    ledger({ ...base, settings: legacySettings, siteUsage: fullUsage }),
    keySources(),
  );
  assert.equal(buildLedgerRows(legacy, AT)[0].why.code, 'first-rate');

  // v2: an unexpired account backoff wins over the next first scan / legacy rate.
  const backedOff = buildLedgerModel(
    ledger({
      ...base,
      siteUsage: fullUsage,
      accountBackoffs: [{ accountId: 10, nextAt: iso(AT + 5 * MIN), reason: 'upstream_forbidden' }],
    }),
    keySources(),
  );
  const backoffRow = buildLedgerRows(backedOff, AT)[0];
  assert.equal(backoffRow.why.code, 'backoff');
  assert.equal(backoffRow.why.until, iso(AT + 5 * MIN));

  // v2: an unexpired site gate also blocks the first probe.
  const gated = buildLedgerModel(
    ledger({ ...base, siteUsage: fullUsage, gates: [{ origin: 'site:1', nextAt: iso(AT + 2 * MIN) }] }),
    keySources(),
  );
  assert.equal(buildLedgerRows(gated, AT)[0].why.code, 'gate');

  // Failed first retry due now: v2 is retry-ready (no legacy rate), legacy is rate-blocked,
  // and a shared account backoff still wins when the row is otherwise ready.
  const retry = {
    probes: [probe({ model: 'first-retry', owner: 'first', status: 'failed' })],
    firstQueue: [queue({ model: 'first-retry', status: 'failed', attempts: 1, nextAt: iso(AT - MIN) })],
    siteUsage: fullUsage,
  };
  assert.equal(
    buildLedgerRows(buildLedgerModel(ledger(retry), keySources()), AT)[0].why.code,
    'first-retry-ready',
  );
  assert.equal(
    buildLedgerRows(
      buildLedgerModel(ledger({ ...retry, settings: legacySettings }), keySources()),
      AT,
    )[0].why.code,
    'first-rate',
  );
  assert.equal(
    buildLedgerRows(
      buildLedgerModel(
        ledger({
          ...retry,
          accountBackoffs: [{ accountId: 10, nextAt: iso(AT + MIN), reason: 'upstream_forbidden' }],
        }),
        keySources(),
      ),
      AT,
    )[0].why.code,
    'backoff',
  );
});

test('overview strip, issue chips and decision aggregation derive from the same rows', () => {
  const probes = [
    probe({ model: 'fp-1', owner: 'first', status: 'pending' }),
    probe({ model: 'fp-2', tokenId: 101, owner: 'first', status: 'pending' }),
    probe({ model: 'fr-1', owner: 'first', status: 'failed' }),
    probe({ model: 'active-ok', status: 'passed', dueAt: iso(AT + 5 * HOUR), nextAt: iso(AT + 5 * HOUR), validUntil: iso(AT + 20 * HOUR) }),
    probe({ model: 'acct', status: 'failed', failureClass: 'account', failCount: 2, nextAt: iso(AT + 5 * MIN) }),
    probe({ model: 'mdl', status: 'failed', failureClass: 'model', failCount: 1, nextAt: iso(AT + 5 * MIN) }),
    probe({ tokenId: 200, model: 'trans', status: 'retry', failureClass: 'transport', failCount: 4, nextAt: iso(AT + 48_000) }),
    probe({ model: 'disabled-passed', tokenId: 101, status: 'passed', dueAt: iso(AT + 5 * HOUR), nextAt: iso(AT + 5 * HOUR), validUntil: iso(AT + 20 * HOUR) }),
  ];
  const model = modelOf(
    {
      probes,
      firstQueue: [
        queue({ model: 'fp-1', status: 'pending' }),
        queue({ tokenId: 101, model: 'fp-2', status: 'pending' }),
        queue({ model: 'fr-1', status: 'failed', attempts: 1, nextAt: iso(AT + 5 * MIN) }),
      ],
      traffic: [{ tokenId: 200, model: 'trans', protocol: 'chat', lastSuccessAt: iso(AT) }],
      accountBackoffs: [{ accountId: 10, nextAt: iso(AT + 6 * MIN), reason: 'upstream_forbidden' }],
      decisions24h: [
        { reason: 'first_rate_limited', count: 30 },
        { reason: 'queue_empty', count: 10 },
        { reason: 'first_rate_limited', count: 20 },
        { reason: 'backoff', count: 5 },
      ],
    },
    { ...keySources(), sites: keySources().sites.map((site) => (site.id === 1 ? { ...site, accounts: site.accounts.map((account) => ({ ...account, tokens: account.tokens.map((token) => (token.id === 101 ? { ...token, enabled: false } : token)) })) } : site)) },
  );
  const rows = buildLedgerRows(model, AT);
  const stats = stripStats(model, rows);

  // Token 101 is disabled: its pending first row and passed active row do not appear.
  assert.equal(rows.some((row) => row.target.tokenId === 101), false);
  assert.equal(stats.total, 6);
  assert.equal(stats.first, 2);
  assert.equal(stats.active, 4);
  assert.equal(stats.firstPending, 1);
  assert.equal(stats.firstRetry, 1);
  // activeBlocked counts operational failures/retries only: acct + mdl + trans.
  assert.equal(stats.activeBlocked, 3);
  assert.equal(stats.blockedAccount, 1);
  assert.equal(stats.blockedModel, 1);
  assert.equal(stats.blockedTransport, 1);
  assert.equal(stats.trafficRecords, 1);
  assert.equal(stats.trafficHits, 1, 'the active row for (200, trans) is hit by the window');
  assert.equal(stats.decisionsTotal, 65);
  assert.deepEqual(stats.topDecision, { reason: 'first_rate_limited', count: 50 });
  assert.ok(Math.abs(stats.topDecisionShare - 50 / 65) < 1e-9);

  const allIssues = countIssues(rows);
  assert.equal(allIssues.all, 6);
  assert.equal(allIssues['first-pending'], 1);
  assert.equal(allIssues['first-retry'], 1);
  assert.equal(allIssues['active-blocked'], 3);
  assert.equal(allIssues.traffic, 1);
  assert.equal(Object.hasOwn(allIssues, 'disabled'), false, 'the disabled chip is gone');
  assert.equal(
    allIssues.backoff,
    3,
    'v2: the backed-off account also holds its pending first probe (acct + mdl + fp-1)',
  );
  assert.equal(allIssues.attention, 5);

  // Default urgency order puts the traffic-upcoming row first, then account backoff.
  const sorted = filterLedgerRows(rows, { phase: 'all', issue: 'all', query: '', sort: 'urgency' });
  assert.equal(sorted[0].target.model, 'trans');
  assert.equal(sorted[0].why.code, 'traffic-upcoming');
  assert.equal(sorted[1].target.model, 'acct');
  assert.equal(sorted[1].why.code, 'backoff');

  // Phase + issue + search compose; a matching issue still requires the phase.
  const firstRate = filterLedgerRows(rows, { phase: 'first', issue: 'first-pending', query: 'fp-1', sort: 'urgency' });
  assert.deepEqual(firstRate.map((row) => row.target.model), ['fp-1']);
  const activeTraffic = filterLedgerRows(rows, { phase: 'active', issue: 'traffic', query: '', sort: 'urgency' });
  assert.equal(activeTraffic.length, 1);

  // Source sort groups by site/key; next sort orders by the next action time.
  const byNext = filterLedgerRows(rows, { phase: 'active', issue: 'all', query: '', sort: 'next' });
  assert.equal(byNext[0].target.model, 'acct');
  const byNextMs = byNext.map((row) => {
    const raw = row.why.until || row.target.queue?.nextAt || row.target.nextAt;
    const ms = raw ? Date.parse(raw) : Number.NaN;
    return Number.isFinite(ms) ? ms : Number.MAX_SAFE_INTEGER;
  });
  assert.deepEqual(byNextMs, [...byNextMs].sort((a, b) => a - b));
});

test('events keep only the latest 3 for each (Key, model, protocol)', () => {
  const model = modelOf({
    probes: [probe({ model: 'm' })],
    recentEvents: [
      event({ id: 1, at: iso(AT - 3 * MIN) }),
      event({ id: 4, at: iso(AT - 10_000) }),
      event({ id: 2, at: iso(AT - 2 * MIN) }),
      event({ id: 3, at: iso(AT - MIN) }),
      event({ id: 9, model: 'other', at: iso(AT) }),
    ],
  });
  const events = eventsForTarget(model, targetKey(100, 'm', 'chat'));
  assert.deepEqual(events.map((item) => item.id), [4, 3, 2]);
  assert.equal(eventsForTarget(model, targetKey(100, 'other', 'chat')).length, 1);
});

test('deep-link state round-trips, invalid values fall back, and page size follows innerHeight', () => {
  const parsed = parseLedgerUrlState(
    '?phase=first&issue=first-rate&q=luna&sort=next&page=3&target=100%7Cm%7Cchat&lang=zh-CN',
  );
  assert.deepEqual(parsed, {
    phase: 'first',
    issue: 'first-rate',
    sort: 'next',
    page: 3,
    query: 'luna',
    target: '100|m|chat',
  });
  assert.deepEqual(parseLedgerUrlState('?phase=bogus&issue=bogus&sort=bogus&page=-2'), {
    phase: 'all',
    issue: 'all',
    sort: 'urgency',
    page: 1,
    query: '',
    target: null,
  });
  assert.equal(parseLedgerUrlState('?issue=disabled').issue, 'all', 'removed disabled chip falls back to all');
  assert.equal(parseLedgerUrlState('?page=abc').page, 1);

  const serialized = ledgerUrlSearch({
    phase: 'first',
    issue: 'first-rate',
    sort: 'next',
    page: 3,
    query: ' luna ',
    target: '100|m|chat',
  });
  const roundTripped = parseLedgerUrlState(`?${serialized.toString()}`);
  assert.deepEqual(roundTripped, {
    phase: 'first',
    issue: 'first-rate',
    sort: 'next',
    page: 3,
    query: 'luna',
    target: '100|m|chat',
  });
  const defaults = ledgerUrlSearch({ phase: 'all', issue: 'all', sort: 'urgency', page: 1, query: '', target: '100|m|chat' });
  assert.equal(defaults.get('phase'), 'all');
  assert.equal(defaults.get('target'), '100|m|chat');
  assert.equal(defaults.has('issue'), false);
  assert.equal(defaults.has('sort'), false);
  assert.equal(defaults.has('page'), false);
  assert.equal(defaults.has('q'), false);

  assert.equal(ledgerPageSizeForHeight(1000), 10);
  assert.equal(ledgerPageSizeForHeight(768), 6);
  assert.equal(ledgerPageSizeForHeight(800), 6);
  assert.equal(ledgerPageSizeForHeight(900), 8);
});

test('selection resolution picks a valid target, follows it across pages and survives resizes', () => {
  const probes = Array.from({ length: 14 }, (_, index) => probe({ model: `m-${String(index).padStart(2, '0')}` }));
  const model = modelOf({ probes });
  const rows = filterLedgerRows(buildLedgerRows(model, AT), {
    phase: 'all',
    issue: 'all',
    query: '',
    sort: 'source',
  });
  const keys = rows.map((row) => row.target.key);

  assert.deepEqual(resolveSelection(rows, keys[8], 1, 6), { selectedKey: keys[8], page: 2 });
  assert.deepEqual(resolveSelection(rows, null, 1, 6), { selectedKey: keys[0], page: 1 });
  assert.deepEqual(resolveSelection(rows, 'missing', 3, 6), { selectedKey: keys[12], page: 3 });
  assert.deepEqual(resolveSelection(rows, null, 99, 6), { selectedKey: keys[12], page: 3 });
  assert.deepEqual(resolveSelection([], null, 4, 6), { selectedKey: null, page: 1 });
  // Resizing from 10 to 6 rows per page keeps the selected target visible.
  assert.deepEqual(resolveSelection(rows, keys[9], 1, 10), { selectedKey: keys[9], page: 1 });
  assert.deepEqual(resolveSelection(rows, keys[9], 1, 6), { selectedKey: keys[9], page: 2 });
});

test('FR-POOL-047 legacy (stagger off): global activeValidityHours drives the near-expiry recheck threshold; old snapshots fall back per Key', () => {
  const passed = {
    tokenId: 100,
    model: 'near-expiry',
    protocol: 'chat',
    status: 'passed',
    owner: 'active',
    dueAt: iso(AT + 2 * HOUR),
    validUntil: iso(AT + 5 * HOUR),
    nextAt: iso(AT + 2 * HOUR),
  };
  const withValidity = (validityHours: number | undefined, perKey: number) => {
    const settings = { ...SETTINGS } as Partial<ProbeSettings>;
    settings.scheduling = { ...SETTINGS.scheduling, staggerEnabled: false };
    if (validityHours === undefined) delete settings.activeValidityHours;
    else settings.activeValidityHours = validityHours;
    const model = buildLedgerModel(
      ledger({
        probes: [passed],
        settings: settings as ProbeSettings,
        tokenConfigs: [{ tokenId: 100, config: { enabled: true, autoProbe: true, probeValidityHours: perKey } }],
      }),
      keySources(),
    );
    const target = model.targets.find((item) => item.model === 'near-expiry');
    assert.ok(target);
    return activePassedDue(model, target, AT);
  };
  // 5h left: not within the last sixth of 24h (4h) or 12h (2h), but within 36h's 6h.
  assert.equal(withValidity(24, 36), false);
  assert.equal(withValidity(12, 36), false, 'global value wins even when the per-Key value is larger');
  assert.equal(withValidity(36, 12), true, 'global value wins even when the per-Key value is smaller');
  assert.equal(withValidity(undefined, 36), true, 'older snapshot without the global field keeps per-Key fallback');
  assert.equal(withValidity(undefined, 24), false);
});

test('FR-POOL-052: stagger on makes dueAt the only review trigger; validity threshold and offset base only apply when stagger is off', () => {
  const rows = [
    probe({
      model: 'future-due',
      status: 'passed',
      dueAt: iso(AT + 2 * HOUR),
      nextAt: iso(AT + 2 * HOUR),
      validUntil: iso(AT + 5 * HOUR),
    }),
    probe({
      model: 'due-now',
      status: 'passed',
      dueAt: iso(AT - MIN),
      nextAt: iso(AT - MIN),
      validUntil: iso(AT + 5 * HOUR),
    }),
    probe({
      model: 'due-missing',
      status: 'passed',
      dueAt: undefined,
      nextAt: undefined,
      validUntil: iso(AT + 5 * HOUR),
    }),
    probe({
      model: 'offset-base',
      status: 'passed',
      dueAt: iso(AT + 10 * HOUR),
      nextAt: iso(AT + 10 * HOUR),
      validUntil: iso(AT + 5 * HOUR),
      staggerOffsetSeconds: 60,
    }),
  ];
  const build = (staggerEnabled: boolean) => {
    const settings: ProbeSettings = {
      ...SETTINGS,
      activeValidityHours: 36,
      scheduling: { ...SETTINGS.scheduling, staggerEnabled },
    };
    return buildLedgerModel(
      ledger({
        probes: rows,
        settings,
        tokenConfigs: [{ tokenId: 100, config: { enabled: true, autoProbe: true, probeValidityHours: 24 } }],
      }),
      keySources(),
    );
  };
  const due = (model: ReturnType<typeof build>, name: string) => {
    const target = model.targets.find((item) => item.model === name);
    assert.ok(target, `missing target ${name}`);
    return activePassedDue(model, target, AT);
  };

  const on = build(true);
  // 36h validity → remaining 5h < 6h, but the row's own dueAt is still 2h ahead.
  assert.equal(due(on, 'future-due'), false, 'stagger on must not pull a row in by the last-sixth rule');
  assert.equal(due(on, 'due-now'), true, 'dueAt reached');
  assert.equal(due(on, 'due-missing'), true, 'missing dueAt is immediately due');
  assert.equal(due(on, 'offset-base'), false, 'offset is already inside dueAt; it must not create an extra trigger');
  assert.equal(on.targets.find((item) => item.model === 'offset-base')?.staggerOffsetSeconds, 60);

  const off = build(false);
  assert.equal(due(off, 'future-due'), true, 'stagger off restores remaining validity < validity/6');
  assert.equal(due(off, 'due-now'), true);
  assert.equal(due(off, 'due-missing'), true);
  assert.equal(
    due(off, 'offset-base'),
    true,
    'stagger off restores the legacy validUntil - validity/3 base for rows with offset > 0',
  );

  // Old snapshots without scheduling normalise to the v2 default (stagger on).
  const legacyShape = { ...SETTINGS } as Partial<ProbeSettings>;
  delete legacyShape.scheduling;
  legacyShape.activeValidityHours = 36;
  const missingScheduling = buildLedgerModel(
    ledger({
      probes: rows,
      settings: legacyShape as ProbeSettings,
      tokenConfigs: [{ tokenId: 100, config: { enabled: true, autoProbe: true, probeValidityHours: 24 } }],
    }),
    keySources(),
  );
  assert.equal(due(missingScheduling, 'future-due'), false);

  // The column default -1 means "not backfilled yet": treat it as unknown, not as a negative offset.
  const unbackfilled = buildLedgerModel(
    ledger({
      probes: [
        probe({
          model: 'unbackfilled',
          status: 'passed',
          dueAt: iso(AT + HOUR),
          validUntil: iso(AT + 5 * HOUR),
          staggerOffsetSeconds: -1,
        }),
      ],
      tokenConfigs: [{ tokenId: 100, config: { enabled: true, autoProbe: true, probeValidityHours: 24 } }],
    }),
    keySources(),
  );
  assert.equal(
    unbackfilled.targets.find((item) => item.model === 'unbackfilled')?.staggerOffsetSeconds,
    null,
    'the DB default -1 must not render as a negative stagger offset',
  );
});

test('FR-POOL-053: autoRetryPaused shows retry-paused instead of ordinary backoff and never inherits traffic delay', () => {
  const pausedProbe = probe({
    model: 'paused',
    status: 'retry',
    failureClass: 'transport',
    failCount: 5,
    nextAt: iso(AT + 30 * MIN),
    autoRetryPaused: true,
  });
  const shared = {
    traffic: [{ tokenId: 100, model: 'paused', protocol: 'chat', lastSuccessAt: iso(AT - MIN) }],
    accountBackoffs: [{ accountId: 10, nextAt: iso(AT + 10 * MIN), reason: 'upstream_forbidden' }],
    gates: [{ origin: 'site:1', nextAt: iso(AT + 10 * MIN) }],
  };
  const pausedModel = modelOf({ probes: [pausedProbe], ...shared });
  const row = buildLedgerRows(pausedModel, AT)[0];
  assert.equal(row.target.autoRetryPaused, true);
  assert.equal(row.why.code, 'retry-paused');
  assert.equal(row.why.until, null, 'auto retry does not promise a next time; it waits for wake-up');
  assert.equal(row.traffic, null, 'a paused retry is not delayed by the traffic window');
  assert.equal(row.upcoming, null);
  const issues = countIssues([row]);
  assert.equal(issues.attention, 1, 'paused rows still need attention');
  assert.equal(issues.backoff, 0, 'paused rows are no longer counted as ordinary account backoff');
  assert.equal(issues['active-blocked'], 1);

  // Once woken (auto_retry_paused=0), the ordinary precedence applies again.
  const awakeModel = modelOf({ probes: [{ ...pausedProbe, autoRetryPaused: false }], ...shared });
  const awake = buildLedgerRows(awakeModel, AT)[0];
  assert.equal(awake.why.code, 'backoff');
  assert.ok(awake.traffic, 'an unpaused retry can again be matched by the same-protocol traffic window');
});

test('FR-POOL-048/049 v2: textHot stays visible but never blocks; image coverage/disabled still drive policy reasons', () => {
  const passedDue = probe({
    model: 'text-hot', status: 'passed',
    testedAt: iso(AT - 20 * HOUR), dueAt: iso(AT - MIN), nextAt: iso(AT - MIN), validUntil: iso(AT + 4 * HOUR),
  });
  const imageCandidate = probe({
    model: 'gpt-image-2', status: 'passed',
    testedAt: iso(AT - HOUR), dueAt: iso(AT - MIN), nextAt: iso(AT - MIN), validUntil: iso(AT + 6 * 24 * HOUR),
  });
  const imageOff = probe({
    model: 'gpt-image-3', status: 'passed',
    testedAt: iso(AT - HOUR), dueAt: iso(AT + 2 * HOUR), nextAt: iso(AT + 2 * HOUR), validUntil: iso(AT + 6 * 24 * HOUR),
  });
  const model = modelOf({
    probes: [passedDue, imageCandidate, imageOff],
    policyTargets: [
      {
        tokenId: 100, model: 'text-hot', protocol: 'chat', owner: 'active', class: 'text',
        autoProbeEnabled: true, textHot: true, textSuccess24h: 25, textSuccess7d: 120,
        lastSuccessAt: iso(AT - MIN), policyBlockReason: 'text_traffic_hot',
      },
      {
        tokenId: 100, model: 'gpt-image-2', protocol: 'chat', owner: 'active', class: 'image',
        autoProbeEnabled: true, textHot: false, textSuccess24h: 0, textSuccess7d: 0,
        imageCoverage: 'candidate', policyBlockReason: 'coverage_saturated',
      },
      {
        tokenId: 100, model: 'gpt-image-3', protocol: 'chat', owner: 'active', class: 'image',
        autoProbeEnabled: false, textHot: false, textSuccess24h: 0, textSuccess7d: 0,
        imageCoverage: 'candidate', policyBlockReason: 'model_class_disabled',
      },
    ],
  });
  const rows = buildLedgerRows(model, AT);
  const byModel = new Map(rows.map((row) => [row.target.model, row]));
  assert.equal(byModel.get('text-hot')?.target.policy?.textHot, true);
  // Stale snapshots may still carry policyBlockReason=text_traffic_hot; v2 ignores it
  // as a blocker and the due passed row falls through to the normal review reason.
  assert.equal(byModel.get('text-hot')?.target.policy?.policyBlockReason, 'text_traffic_hot');
  assert.equal(byModel.get('text-hot')?.why.code, 'review-due');
  assert.equal(byModel.get('gpt-image-2')?.why.code, 'policy-coverage');
  assert.equal(byModel.get('gpt-image-3')?.why.code, 'policy-class-disabled');
  assert.equal(byModel.get('text-hot')?.target.policy?.textSuccess24h, 25);
  assert.equal(byModel.get('gpt-image-2')?.target.policy?.imageCoverage, 'candidate');
});

test('FR-POOL-050/051/056 / GAP-72: first-probe why explains v2 account, reserve, lending and explicit site-cap blocks', () => {
  const first = probe({ model: 'first-budget', owner: 'first', status: 'pending' });
  const pendingDue = queue({ model: 'first-budget', status: 'pending', nextAt: iso(AT - MIN) });
  const snapshot = (accounts: ReturnType<typeof budgetAccount>[], extra: Partial<ProbeFlowLedger> = {}) =>
    modelOf({
      probes: [first],
      firstQueue: [pendingDue],
      probeBudget: { generatedAt: iso(AT), accounts, entries: [] },
      ...extra,
    });

  const exhausted = snapshot([budgetAccount({ usedOwnMinute: 4, usedOwnHour: 60 })]);
  let row = buildLedgerRows(exhausted, AT)[0];
  assert.equal(row.why.code, 'budget-account');
  assert.equal(row.why.until, null);

  const reserved = snapshot([budgetAccount({ usedOwnMinute: 3, reservedMinute: 2, reservedHour: 2 })]);
  row = buildLedgerRows(reserved, AT)[0];
  assert.equal(row.why.code, 'budget-reserved');

  // Same-site lendable budget lets this first probe proceed; a lender on another site does not.
  const sameSiteLender = snapshot([
    budgetAccount({ usedOwnMinute: 4 }),
    budgetAccount({ accountId: 11, accountName: 'peer', lendableMinute: 1, lendableHour: 10 }),
  ]);
  assert.equal(buildLedgerRows(sameSiteLender, AT)[0].why.code, 'first-next');
  const otherSiteLender = snapshot([
    budgetAccount({ usedOwnMinute: 4 }),
    budgetAccount({ siteId: 2, siteName: 'other', accountId: 20, lendableMinute: 1, lendableHour: 10 }),
  ]);
  assert.equal(buildLedgerRows(otherSiteLender, AT)[0].why.code, 'budget-account');

  // Explicit site cap is evaluated before the account budget, using real siteProbeUsage.
  const cappedSettings: ProbeSettings = {
    ...SETTINGS,
    accountBudget: { ...SETTINGS.accountBudget, siteCapPerMinute: 4, siteCapPerHour: 60 },
  };
  const siteCapped = snapshot([budgetAccount()], {
    settings: cappedSettings,
    siteProbeUsage: [{ siteId: 1, minuteUsed: 4, hourUsed: 10 }],
  });
  assert.equal(buildLedgerRows(siteCapped, AT)[0].why.code, 'budget-rate');
  const capUsageUnknown = snapshot([budgetAccount()], { settings: cappedSettings });
  assert.equal(
    buildLedgerRows(capUsageUnknown, AT)[0].why.code,
    'first-next',
    'missing siteProbeUsage is unknown, not a proven site-cap block',
  );

  // Missing observation, a pending row not yet due, and legacy mode never invent a budget block.
  assert.equal(buildLedgerRows(modelOf({ probes: [first], firstQueue: [pendingDue] }), AT)[0].why.code, 'first-next');
  const notDue = queue({ model: 'first-budget', status: 'pending', nextAt: iso(AT + 2 * MIN) });
  const notDueModel = modelOf({
    probes: [first],
    firstQueue: [notDue],
    probeBudget: { generatedAt: iso(AT), accounts: [budgetAccount({ usedOwnMinute: 4 })], entries: [] },
  });
  assert.equal(
    buildLedgerRows(notDueModel, AT)[0].why.code,
    'first-next',
  );
  const legacySettings: ProbeSettings = {
    ...SETTINGS,
    accountBudget: { ...SETTINGS.accountBudget, enabled: false },
  };
  const legacy = snapshot([budgetAccount({ usedOwnMinute: 4 })], {
    settings: legacySettings,
    siteUsage: [{ siteId: 1, minuteUsed: 0, hourUsed: 0 }],
  });
  assert.equal(buildLedgerRows(legacy, AT)[0].why.code, 'first-next');

  // A due first retry reports the same budget reason instead of first-retry-ready.
  const retryFirst = probe({ model: 'first-retry', owner: 'first', status: 'failed' });
  const retryQueue = queue({ model: 'first-retry', status: 'failed', attempts: 1, nextAt: iso(AT - MIN) });
  const retryBlocked = modelOf({
    probes: [retryFirst],
    firstQueue: [retryQueue],
    probeBudget: { generatedAt: iso(AT), accounts: [budgetAccount({ usedOwnMinute: 4 })], entries: [] },
  });
  assert.equal(buildLedgerRows(retryBlocked, AT)[0].why.code, 'budget-account');
});
