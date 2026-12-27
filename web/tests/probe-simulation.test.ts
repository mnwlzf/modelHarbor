import test from 'node:test';
import assert from 'node:assert/strict';
import {
  PROBE_SETTING_DEFAULTS,
  mergeProbeDraft,
  normalizeProbeSettings,
  simulateProbeQueues,
  validatePriorityTargets,
} from '../src/features/settings/probe-simulation.ts';
import type {
  KeySources,
  ProbeBudgetAccount,
  ProbeFlowLedger,
  ProbeSettings,
} from '../src/api/types.ts';

// FR-UI-043 / FR-POOL-047: the settings-tab projection is pure, deterministic and
// grounded in one real ledger snapshot. These tests pin the worker rules it mirrors.

const MIN = 60_000;
const HOUR = 60 * MIN;
const AT = Date.parse('2026-12-26T02:00:00.000Z');
const iso = (ms: number) => new Date(ms).toISOString();

function token(id: number, name: string, enabled = true) {
  return { id, name, enabled, hasKey: true, modelCount: 1, windowRate: null, windowRateSource: '' };
}

function keySources(): KeySources {
  return {
    sites: [
      {
        id: 1,
        name: 'alpha',
        platform: 'sub2api',
        enabled: true,
        accounts: [
          { id: 10, name: 'alpha-a', enabled: true, tokens: [token(101, 'key-101')] },
          { id: 11, name: 'alpha-b', enabled: true, tokens: [token(102, 'key-102')] },
        ],
      },
      {
        id: 2,
        name: 'beta',
        platform: 'sub2api',
        enabled: true,
        accounts: [{ id: 20, name: 'beta-a', enabled: true, tokens: [token(201, 'key-201')] }],
      },
      {
        id: 3,
        name: 'gamma',
        platform: 'sub2api',
        enabled: false,
        accounts: [{ id: 30, name: 'gamma-a', enabled: true, tokens: [token(301, 'key-301')] }],
      },
      {
        id: 4,
        name: 'delta',
        platform: 'sub2api',
        enabled: true,
        accounts: [
          { id: 40, name: 'delta-a', enabled: true, tokens: [token(401, 'key-401')] },
          { id: 41, name: 'delta-b', enabled: true, tokens: [token(402, 'key-402')] },
        ],
      },
    ],
  };
}

function baseLedger(overrides: Partial<ProbeFlowLedger> = {}): ProbeFlowLedger {
  return {
    generatedAt: iso(AT),
    // Existing projections below pin the legacy shared-site fallback; v2 cases
    // opt in explicitly with an accountBudget draft and a probeBudget snapshot.
    settings: {
      ...PROBE_SETTING_DEFAULTS,
      accountBudget: { ...PROBE_SETTING_DEFAULTS.accountBudget, enabled: false },
    },
    probes: [],
    firstQueue: [],
    traffic: [],
    accountBackoffs: [],
    gates: [],
    siteUsage: [],
    siteProbeUsage: [],
    firstKeyUsage: [],
    tokenConfigs: [],
    recentEvents: [],
    decisions24h: [],
    ...overrides,
  };
}

interface FirstOpts {
  tokenId: number;
  model: string;
  status?: 'pending' | 'failed' | 'done' | 'expired';
  attempts?: number;
  nextAt?: string;
  expiresAt?: string;
}

function addFirst(ledger: ProbeFlowLedger, opts: FirstOpts) {
  const status = opts.status ?? 'pending';
  const queueStatus = status === 'done' ? 'done' : status === 'expired' ? 'expired' : status;
  ledger.probes.push({
    tokenId: opts.tokenId,
    model: opts.model,
    protocol: 'chat',
    status: queueStatus === 'done' ? 'passed' : 'pending',
    owner: 'first',
  });
  ledger.firstQueue.push({
    tokenId: opts.tokenId,
    model: opts.model,
    protocol: 'chat',
    status: queueStatus,
    attempts: opts.attempts ?? 0,
    nextAt: opts.nextAt ?? iso(AT - 1000),
    enqueuedAt: iso(AT - 5 * MIN),
    expiresAt: opts.expiresAt ?? iso(AT + HOUR),
    lastError: '',
    testedAt: null,
  });
}

interface ActiveOpts {
  tokenId: number;
  model: string;
  status?: 'passed' | 'failed' | 'retry' | 'pending';
  failureClass?: string;
  dueAt?: string;
  validUntil?: string;
  nextAt?: string;
  protocol?: string;
  autoRetryPaused?: boolean;
}

function addActive(ledger: ProbeFlowLedger, opts: ActiveOpts) {
  const status = opts.status ?? 'passed';
  ledger.probes.push({
    tokenId: opts.tokenId,
    model: opts.model,
    protocol: opts.protocol ?? 'chat',
    status,
    owner: 'active',
    failureClass: opts.failureClass ?? '',
    ...(opts.validUntil ? { validUntil: opts.validUntil } : {}),
    ...(opts.dueAt ? { dueAt: opts.dueAt } : {}),
    ...(opts.nextAt ? { nextAt: opts.nextAt } : {}),
    ...(opts.autoRetryPaused ? { autoRetryPaused: true } : {}),
  });
}

function firstFixture(): ProbeFlowLedger {
  const ledger = baseLedger({
    siteUsage: [
      { siteId: 1, minuteUsed: 4, hourUsed: 10 },
      { siteId: 2, minuteUsed: 0, hourUsed: 60 },
      { siteId: 4, minuteUsed: 0, hourUsed: 0 },
    ],
  });
  addFirst(ledger, { tokenId: 101, model: 'minute-blocked' });
  addFirst(ledger, { tokenId: 201, model: 'hour-blocked' });
  addFirst(ledger, { tokenId: 401, model: 'ready-a' });
  addFirst(ledger, { tokenId: 402, model: 'ready-b' });
  addFirst(ledger, { tokenId: 401, model: 'retry-wait', status: 'failed', attempts: 1, nextAt: iso(AT + 5 * MIN) });
  addFirst(ledger, { tokenId: 402, model: 'exhausted', status: 'failed', attempts: 3, nextAt: iso(AT - MIN) });
  addFirst(ledger, { tokenId: 101, model: 'expired', expiresAt: iso(AT - 1) });
  addFirst(ledger, { tokenId: 101, model: 'finished', status: 'done' });
  addFirst(ledger, { tokenId: 301, model: 'disabled-site' });
  return ledger;
}

test('first-queue projection classifies real rows with site rate, retry, expiry, attempts and disabled targets', () => {
  const ledger = firstFixture();
  const sim = simulateProbeQueues({ ledger, keySources: keySources() });
  assert.equal(sim.atMs, AT);
  const first = sim.first;
  assert.equal(first.enabled, true);
  assert.equal(first.live, 9);
  assert.equal(first.pending, 4);
  assert.equal(first.retryWaiting, 1);
  assert.equal(first.readyNow, 2);
  assert.equal(first.blockedByMinute, 1);
  assert.equal(first.blockedByHour, 1);
  assert.equal(first.blockedByRate, 2);
  assert.equal(first.blockedByDaily, 0);
  assert.equal(first.expired, 1);
  assert.equal(first.exhausted, 1);
  assert.equal(first.ended, 1);
  assert.equal(first.disabled, 1);
  assert.equal(first.paused, 0);
  // Only sites with due work are listed; usage is the current snapshot, limits are the draft.
  assert.deepEqual(
    first.sites.map((site) => [site.siteName, site.due, site.readyNow, site.blocked, site.minuteFull, site.hourFull]),
    [
      ['alpha', 1, 0, 1, true, false],
      ['beta', 1, 0, 1, false, true],
      ['delta', 2, 2, 0, false, false],
    ],
  );
  assert.deepEqual(first.throughput, {
    intervalSeconds: 2,
    concurrency: 2,
    timeoutSeconds: 45,
    readyKeys: 2,
    slots: 2,
    optimisticPerMinute: 60,
    conservativePerMinute: 120 / 47,
    optimisticDrainMinutes: 2 / 60,
    conservativeDrainMinutes: (2 * 47) / 120,
  });
});

test('first-queue draft changes really move the projection: concurrency, enabled, max attempts, daily limit', () => {
  const ledger = firstFixture();
  const sources = keySources();
  const slow = simulateProbeQueues({ ledger, keySources: sources, draft: { ...ledger.settings, firstConcurrency: 1 } });
  assert.equal(slow.first.readyNow, 2);
  assert.equal(slow.first.throughput.slots, 1);
  assert.equal(slow.first.throughput.optimisticPerMinute, 30);
  assert.equal(slow.first.throughput.conservativePerMinute, 60 / 47);
  assert.ok((slow.first.throughput.conservativeDrainMinutes ?? 0) > (slow.first.throughput.optimisticDrainMinutes ?? 0));

  const paused = simulateProbeQueues({ ledger, keySources: sources, draft: { ...ledger.settings, firstEnabled: false } });
  assert.equal(paused.first.enabled, false);
  assert.equal(paused.first.readyNow, 0);
  assert.equal(paused.first.blockedByRate, 0);
  assert.equal(paused.first.paused, 4);
  assert.equal(paused.first.throughput.slots, 0);
  assert.equal(paused.first.throughput.optimisticPerMinute, 0);
  assert.equal(paused.first.throughput.optimisticDrainMinutes, null);
  assert.equal(paused.first.live, 9);

  // Daily usage present: token 401 is already at 1 read with a limit of 1.
  const dailyLedger = { ...ledger, firstKeyUsage: [{ tokenId: 401, dayUsed: 1 }] };
  const daily = simulateProbeQueues({
    ledger: dailyLedger,
    keySources: sources,
    draft: { ...ledger.settings, firstKeyDailyLimit: 1 },
  });
  assert.equal(daily.first.dailyUsageKnown, true);
  assert.equal(daily.first.blockedByDaily, 1);
  assert.equal(daily.first.readyNow, 1);
  assert.equal(daily.first.blockedByRate, 2);
  assert.equal(daily.first.sites.find((site) => site.siteId === 4)?.readyNow, 1);

  // Unknown daily usage stays unknown: not blocked, counted for the warning.
  const unknownUsage = { ...ledger } as ProbeFlowLedger;
  delete unknownUsage.firstKeyUsage;
  const unknown = simulateProbeQueues({
    ledger: unknownUsage,
    keySources: sources,
    draft: { ...ledger.settings, firstKeyDailyLimit: 1 },
  });
  assert.equal(unknown.first.dailyUsageKnown, false);
  assert.equal(unknown.first.dailyCheckUnknown, 2);
  assert.equal(unknown.first.blockedByDaily, 0);
  assert.equal(unknown.first.readyNow, 2);

  // Raising maxAttempts from 2 to 3 makes a failed second attempt due again.
  const attemptsLedger = baseLedger();
  addFirst(attemptsLedger, { tokenId: 401, model: 'retryable', status: 'failed', attempts: 2, nextAt: iso(AT - MIN) });
  const atTwo = simulateProbeQueues({ ledger: attemptsLedger, keySources: sources, draft: { ...ledger.settings, firstMaxAttempts: 2 } });
  const atThree = simulateProbeQueues({ ledger: attemptsLedger, keySources: sources, draft: { ...ledger.settings, firstMaxAttempts: 3 } });
  assert.equal(atTwo.first.exhausted, 1);
  assert.equal(atTwo.first.readyNow, 0);
  assert.equal(atThree.first.exhausted, 0);
  assert.equal(atThree.first.readyNow, 1);
  assert.equal(atThree.first.live, 1);
});

function activeFixture(): ProbeFlowLedger {
  const ledger = baseLedger({
    siteProbeUsage: [
      { siteId: 1, minuteUsed: 0, hourUsed: 0 },
      { siteId: 2, minuteUsed: 0, hourUsed: 0 },
      { siteId: 4, minuteUsed: 0, hourUsed: 0 },
    ],
    gates: [{ origin: 'site:2', nextAt: iso(AT + 30_000) }],
    accountBackoffs: [{ accountId: 40, nextAt: iso(AT + 10 * MIN), reason: 'upstream_forbidden' }],
    traffic: [
      { tokenId: 101, model: 'p1', protocol: 'chat', lastSuccessAt: iso(AT - 5 * MIN) },
      { tokenId: 101, model: 'r1', protocol: 'chat', lastSuccessAt: iso(AT - 5 * MIN) },
    ],
  });
  addActive(ledger, { tokenId: 101, model: 'p1', dueAt: iso(AT - HOUR), validUntil: iso(AT + 6 * HOUR) });
  addActive(ledger, {
    tokenId: 101,
    model: 'r1',
    status: 'failed',
    failureClass: 'transport',
    nextAt: iso(AT - MIN),
  });
  addActive(ledger, { tokenId: 102, model: 'near-expiry', dueAt: iso(AT + 2 * HOUR), validUntil: iso(AT + 5 * HOUR) });
  addActive(ledger, { tokenId: 201, model: 'gated', dueAt: iso(AT - HOUR), validUntil: iso(AT + 6 * HOUR) });
  addActive(ledger, {
    tokenId: 401,
    model: 'account-backoff',
    status: 'retry',
    failureClass: 'transport',
    nextAt: iso(AT - MIN),
  });
  addActive(ledger, { tokenId: 402, model: 'ready', dueAt: iso(AT - HOUR), validUntil: iso(AT + 6 * HOUR) });
  addActive(ledger, { tokenId: 301, model: 'disabled-site', dueAt: iso(AT - HOUR), validUntil: iso(AT + 6 * HOUR) });
  return ledger;
}

test('active-queue projection mirrors due, P0 vs recovery traffic, account, gate and validity rules', () => {
  const ledger = activeFixture();
  const sim = simulateProbeQueues({ ledger, keySources: keySources() });
  const active = sim.active;
  assert.equal(active.enabled, true);
  assert.equal(active.evidence, 6);
  assert.equal(active.disabled, 1);
  assert.equal(active.reviewDue, 3);
  assert.equal(active.recoveryDue, 2);
  assert.equal(active.due, 5);
  assert.equal(active.notDue, 1);
  assert.equal(active.readyNow, 2);
  assert.equal(active.blockedByTraffic, 1, 'fresh traffic delays due recovery only');
  assert.equal(active.blockedByGate, 1);
  assert.equal(active.blockedByAccount, 1);
  assert.equal(active.blockedByRate, 0);
  assert.equal(active.paused, 0);
  // p1 is passed and due: fresh traffic does not postpone P0 health review.
  assert.equal(active.sites.find((site) => site.siteId === 1)?.readyNow, 1);
  assert.deepEqual(active.throughput, {
    intervalSeconds: 15,
    concurrency: 3,
    timeoutSeconds: 45,
    readyKeys: 2,
    slots: 2,
    optimisticPerMinute: 8,
    conservativePerMinute: 2,
    optimisticDrainMinutes: 0.25,
    conservativeDrainMinutes: 1,
  });
});

test('FR-POOL-053 / GAP-72: autoRetryPaused rows have their own bucket and are not due or merely not-due', () => {
  const ledger = baseLedger({
    siteProbeUsage: [
      { siteId: 1, minuteUsed: 0, hourUsed: 0 },
      { siteId: 2, minuteUsed: 0, hourUsed: 0 },
    ],
  });
  addActive(ledger, {
    tokenId: 101,
    model: 'paused-retry',
    status: 'failed',
    failureClass: 'transport',
    nextAt: iso(AT + HOUR),
    autoRetryPaused: true,
  });
  addActive(ledger, {
    tokenId: 101,
    model: 'ordinary-wait',
    status: 'retry',
    failureClass: 'transport',
    nextAt: iso(AT + HOUR),
  });
  const sim = simulateProbeQueues({ ledger, keySources: keySources() });
  assert.equal(sim.active.retryPaused, 1);
  assert.equal(sim.active.notDue, 1);
  assert.equal(sim.active.due, 0);
  assert.equal(sim.active.readyNow, 0);
  assert.equal(sim.active.blockedByAccount, 0);
  const site = sim.active.sites.find((row) => row.siteId === 1);
  assert.equal(site?.retryPaused, 1);
  assert.equal(site?.due, 0);
  assert.equal(site?.readyNow, 0);
});

test('FR-POOL-048/049: draft class policy blocks image coverage; textHot is display-only and never blocks a due review', () => {
  const ledger = baseLedger({
    probes: [],
    policyTargets: [
      {
        tokenId: 101, model: 'text-hot', protocol: 'chat', owner: 'active', class: 'text',
        autoProbeEnabled: true, textHot: true, textSuccess24h: 25, textSuccess7d: 120,
        lastSuccessAt: iso(AT - MIN), policyBlockReason: 'text_traffic_hot',
      },
      {
        tokenId: 101, model: 'gpt-image-2', protocol: 'chat', owner: 'active', class: 'image',
        autoProbeEnabled: true, textHot: false, textSuccess24h: 0, textSuccess7d: 0,
        imageCoverage: 'covered',
      },
      {
        tokenId: 102, model: 'gpt-image-2', protocol: 'chat', owner: 'active', class: 'image',
        autoProbeEnabled: true, textHot: false, textSuccess24h: 0, textSuccess7d: 0,
        imageCoverage: 'candidate', policyBlockReason: 'coverage_saturated',
      },
    ],
  });
  addActive(ledger, {
    tokenId: 101, model: 'text-hot', dueAt: iso(AT - MIN), validUntil: iso(AT + 5 * HOUR),
  });
  addActive(ledger, {
    tokenId: 101, model: 'gpt-image-2', dueAt: iso(AT - MIN), validUntil: iso(AT + 7 * 24 * HOUR),
  });
  addActive(ledger, {
    tokenId: 102, model: 'gpt-image-2', dueAt: iso(AT - MIN), validUntil: iso(AT + 6 * 24 * HOUR),
  });

  const base = { ...ledger.settings };
  const off = simulateProbeQueues({ ledger, keySources: keySources(), draft: base });
  assert.equal(off.active.blockedByPolicy, 1, 'image coverage candidate is blocked with textHot off');
  assert.equal(off.active.readyNow, 2);

  const hotOn = simulateProbeQueues({
    ledger,
    keySources: keySources(),
    draft: { ...base, textHot: { ...base.textHot, enabled: true } },
  });
  assert.equal(hotOn.active.blockedByPolicy, 1, 'enabling textHot no longer blocks the due hot text target');
  assert.equal(hotOn.active.readyNow, 2, 'the hot passed target still runs its due review');

  const imageOff = simulateProbeQueues({
    ledger,
    keySources: keySources(),
    draft: { ...base, imagePolicy: { ...base.imagePolicy, enabled: false } },
  });
  assert.equal(imageOff.active.blockedByPolicy, 2, 'disabling imagePolicy blocks image coverage targets');
});

test('active-queue draft changes move traffic, validity, pacing, concurrency and enabled', () => {
  const ledger = activeFixture();
  const sources = keySources();
  const base = { ...ledger.settings };

  const noDelay = simulateProbeQueues({ ledger, keySources: sources, draft: { ...base, trafficDelayMinutes: 0 } });
  assert.equal(noDelay.active.blockedByTraffic, 0);
  assert.equal(noDelay.active.readyNow, 3);
  assert.equal(noDelay.active.throughput.readyKeys, 2, 'token 101 still has one round slot');
  assert.equal(noDelay.active.throughput.slots, 2);
  assert.equal(noDelay.active.throughput.optimisticPerMinute, 8);

  // FR-POOL-052: with stagger on (v2 default), a longer validity does not pull a
  // row whose own dueAt is still ahead into review by the last-sixth rule.
  const longValidity = simulateProbeQueues({ ledger, keySources: sources, draft: { ...base, activeValidityHours: 36 } });
  assert.equal(base.scheduling.staggerEnabled, true);
  assert.equal(longValidity.active.reviewDue, 3);
  assert.equal(longValidity.active.due, 5);
  assert.equal(longValidity.active.notDue, 1);
  assert.equal(longValidity.active.readyNow, 2);
  assert.equal(longValidity.active.throughput.readyKeys, 2);
  assert.equal(longValidity.active.throughput.slots, 2);
  assert.equal(longValidity.active.throughput.optimisticPerMinute, 8);
  assert.equal(longValidity.active.throughput.conservativePerMinute, 2);

  // Explicit stagger off restores the legacy validity/6 trigger (near-expiry comes due).
  const legacyValidity = simulateProbeQueues({
    ledger,
    keySources: sources,
    draft: {
      ...base,
      activeValidityHours: 36,
      scheduling: { ...base.scheduling, staggerEnabled: false },
    },
  });
  assert.equal(legacyValidity.active.reviewDue, 4);
  assert.equal(legacyValidity.active.due, 6);
  assert.equal(legacyValidity.active.notDue, 0);
  assert.equal(legacyValidity.active.readyNow, 3);
  assert.equal(legacyValidity.active.throughput.readyKeys, 3);
  assert.equal(legacyValidity.active.throughput.slots, 3);
  assert.equal(legacyValidity.active.throughput.optimisticPerMinute, 12);
  assert.equal(legacyValidity.active.throughput.conservativePerMinute, 3);

  const narrow = simulateProbeQueues({
    ledger,
    keySources: sources,
    draft: { ...base, activeIntervalSeconds: 30, activeConcurrency: 1, activeTimeoutSeconds: 60 },
  });
  assert.equal(narrow.active.readyNow, 2);
  assert.equal(narrow.active.throughput.slots, 1);
  assert.equal(narrow.active.throughput.optimisticPerMinute, 2);
  assert.equal(narrow.active.throughput.conservativePerMinute, 60 / 90);

  const paused = simulateProbeQueues({ ledger, keySources: sources, draft: { ...base, activeEnabled: false } });
  assert.equal(paused.active.enabled, false);
  assert.equal(paused.active.readyNow, 0);
  assert.equal(paused.active.blockedByTraffic, 0);
  assert.equal(paused.active.paused, 5);
  assert.equal(paused.active.due, 5, 'due facts stay visible while paused');
  assert.equal(paused.active.throughput.slots, 0);
  assert.equal(paused.active.throughput.conservativeDrainMinutes, null);
});

test('FR-POOL-052: stagger on/off moves due rows and therefore the blockedByPolicy projection', () => {
  const ledger = baseLedger({
    probes: [
      {
        tokenId: 101,
        model: 'gpt-image-2',
        protocol: 'chat',
        status: 'passed',
        owner: 'active',
        validUntil: iso(AT + 5 * HOUR),
        dueAt: iso(AT + 2 * HOUR),
        nextAt: iso(AT + 2 * HOUR),
      },
    ],
    policyTargets: [
      {
        tokenId: 101, model: 'gpt-image-2', protocol: 'chat', owner: 'active', class: 'image',
        autoProbeEnabled: true, textHot: false, textSuccess24h: 0, textSuccess7d: 0,
        imageCoverage: 'candidate', policyBlockReason: 'coverage_saturated',
      },
    ],
  });
  // Disabling the image class makes the due row policy-blocked; remaining validity is
  // 5h < 168h/6, but stagger on must keep it not-due until its own dueAt (+2h).
  const base = {
    ...ledger.settings,
    imagePolicy: { ...ledger.settings.imagePolicy, enabled: false },
  };
  const sources = keySources();
  const on = simulateProbeQueues({ ledger, keySources: sources, draft: base });
  assert.equal(on.active.evidence, 1);
  assert.equal(on.active.due, 0, 'dueAt +2h is authoritative while stagger is on');
  assert.equal(on.active.notDue, 1);
  assert.equal(on.active.blockedByPolicy, 0, 'a not-due row is not counted as policy-blocked');
  assert.equal(on.active.readyNow, 0);

  const off = simulateProbeQueues({
    ledger,
    keySources: sources,
    draft: { ...base, scheduling: { ...base.scheduling, staggerEnabled: false } },
  });
  assert.equal(off.active.due, 1, 'stagger off restores the remaining < validity/6 trigger');
  assert.equal(off.active.blockedByPolicy, 1);
  assert.equal(off.active.readyNow, 0);
});

test('active-queue projection applies draft site minute/hour rates to current siteProbeUsage', () => {
  const baseLedgerActive = activeFixture();
  const sources = keySources();
  const minuteFull = simulateProbeQueues({
    ledger: {
      ...baseLedgerActive,
      siteProbeUsage: [
        { siteId: 1, minuteUsed: 2, hourUsed: 1 },
        { siteId: 4, minuteUsed: 0, hourUsed: 0 },
      ],
    },
    keySources: sources,
  });
  assert.equal(minuteFull.active.blockedByMinute, 1);
  assert.equal(minuteFull.active.blockedByRate, 1);
  assert.equal(minuteFull.active.readyNow, 1);
  assert.equal(minuteFull.active.sites.find((site) => site.siteId === 1)?.minuteFull, true);

  const minuteRaised = simulateProbeQueues({
    ledger: {
      ...baseLedgerActive,
      siteProbeUsage: [
        { siteId: 1, minuteUsed: 2, hourUsed: 1 },
        { siteId: 4, minuteUsed: 0, hourUsed: 0 },
      ],
    },
    keySources: sources,
    draft: { ...baseLedgerActive.settings, activeSiteRatePerMinute: 3 },
  });
  assert.equal(minuteRaised.active.blockedByMinute, 0);
  assert.equal(minuteRaised.active.readyNow, 2);

  const hourFull = simulateProbeQueues({
    ledger: {
      ...baseLedgerActive,
      siteProbeUsage: [
        { siteId: 1, minuteUsed: 0, hourUsed: 0 },
        { siteId: 4, minuteUsed: 0, hourUsed: 30 },
      ],
    },
    keySources: sources,
  });
  assert.equal(hourFull.active.blockedByHour, 1);
  assert.equal(hourFull.active.readyNow, 1);
  assert.equal(hourFull.active.sites.find((site) => site.siteId === 4)?.hourFull, true);
});

test('settings normalisation and draft merge preserve real zero/false, never invent them for missing fields', () => {
  const defaults = normalizeProbeSettings();
  assert.deepEqual(defaults, PROBE_SETTING_DEFAULTS);
  assert.equal(defaults.activeEnabled, true);
  assert.equal(defaults.activeIntervalSeconds, 15);
  assert.equal(defaults.activeSiteRatePerHour, 30);
  assert.deepEqual(defaults.accountBudget, {
    enabled: true,
    perMinute: 4,
    perHour: 60,
    siteCapPerMinute: 0,
    siteCapPerHour: 0,
    lendingEnabled: true,
    reserveWindowMinutes: 60,
    firstReservePercent: 10,
  });
  assert.deepEqual(defaults.scheduling, {
    staggerEnabled: true,
    revisitSafetyMinutes: 120,
    lookaheadHours: 6,
    adaptiveRetryEnabled: true,
    priorityRecentUseDays: 7,
    firstOnboardingBatch: 1,
    priorityTargets: '',
  });

  const zeroes = normalizeProbeSettings({
    trafficDelayMinutes: 0,
    firstKeyDailyLimit: 0,
    firstEnabled: false,
    activeEnabled: false,
    activeSiteRatePerHour: 0,
  });
  assert.equal(zeroes.trafficDelayMinutes, 0);
  assert.equal(zeroes.firstKeyDailyLimit, 0);
  assert.equal(zeroes.firstEnabled, false);
  assert.equal(zeroes.activeEnabled, false);
  assert.equal(zeroes.activeSiteRatePerHour, 0, 'real zero is preserved; callers validate ranges separately');
  assert.equal(zeroes.activeConcurrency, 3, 'missing fields fall back to defaults');

  const saved: ProbeSettings = { ...PROBE_SETTING_DEFAULTS, activeConcurrency: 5, firstEnabled: false, trafficDelayMinutes: 25 };
  const merged = mergeProbeDraft(saved, {
    activeConcurrency: 2,
    activeEnabled: false,
    firstEnabled: true,
    trafficDelayMinutes: 0,
    firstIntervalSeconds: undefined,
  });
  assert.equal(merged.activeConcurrency, 2);
  assert.equal(merged.activeEnabled, false);
  assert.equal(merged.firstEnabled, true);
  assert.equal(merged.trafficDelayMinutes, 0);
  assert.equal(merged.firstIntervalSeconds, saved.firstIntervalSeconds, 'cleared/undefined inputs keep the saved value');
  assert.equal(merged.activeTimeoutSeconds, saved.activeTimeoutSeconds);

  const nested = mergeProbeDraft(saved, {
    imagePolicy: { ...saved.imagePolicy, enabled: false, validityHours: 72, trafficDelayMinutes: 0 },
    textHot: { ...saved.textHot, enabled: true, freshHours: 12 },
  });
  assert.equal(nested.imagePolicy.enabled, false);
  assert.equal(nested.imagePolicy.validityHours, 72);
  assert.equal(nested.imagePolicy.trafficDelayMinutes, 0, 'zero in a nested policy draft is preserved');
  assert.equal(nested.imagePolicy.coverageK, saved.imagePolicy.coverageK, 'untouched nested fields keep saved values');
  assert.equal(nested.textHot.enabled, true);
  assert.equal(nested.textHot.freshHours, 12);
  assert.equal(nested.textHot.min24hSuccess, saved.textHot.min24hSuccess);

  const normalized = normalizeProbeSettings({
    imagePolicy: { ...PROBE_SETTING_DEFAULTS.imagePolicy, enabled: false, trafficDelayMinutes: 0 },
  });
  assert.equal(normalized.imagePolicy.enabled, false);
  assert.equal(normalized.imagePolicy.trafficDelayMinutes, 0);
  assert.equal(normalized.imagePolicy.coverageK, PROBE_SETTING_DEFAULTS.imagePolicy.coverageK);
  assert.equal(normalized.textHot.enabled, false, 'missing textHot uses the default off state');
});

test('old snapshots without accountBudget/scheduling normalise to defaults; real zero/false/string drafts are preserved', () => {
  const legacy = normalizeProbeSettings({ trafficDelayMinutes: 0, activeConcurrency: 5 });
  assert.deepEqual(legacy.accountBudget, PROBE_SETTING_DEFAULTS.accountBudget);
  assert.deepEqual(legacy.scheduling, PROBE_SETTING_DEFAULTS.scheduling);
  assert.equal(legacy.accountBudget.enabled, true);
  assert.equal(legacy.accountBudget.siteCapPerMinute, 0, 'a real configured zero is kept');
  assert.equal(legacy.scheduling.staggerEnabled, true);

  const nested = normalizeProbeSettings({
    accountBudget: {
      enabled: false,
      perMinute: 7,
      perHour: 0,
      siteCapPerMinute: 3,
      siteCapPerHour: 0,
      lendingEnabled: false,
      reserveWindowMinutes: 0,
      firstReservePercent: 0,
    },
    scheduling: {
      staggerEnabled: false,
      revisitSafetyMinutes: 0,
      lookaheadHours: 0,
      adaptiveRetryEnabled: false,
      priorityRecentUseDays: 0,
      firstOnboardingBatch: 0,
      priorityTargets: '12|gpt-4o|chat',
    },
  });
  assert.equal(nested.accountBudget.enabled, false, 'false is preserved');
  assert.equal(nested.accountBudget.perMinute, 7);
  assert.equal(nested.accountBudget.lendingEnabled, false);
  assert.equal(nested.accountBudget.siteCapPerHour, 0, 'zero is preserved');
  assert.equal(nested.scheduling.staggerEnabled, false);
  assert.equal(nested.scheduling.adaptiveRetryEnabled, false);
  assert.equal(nested.scheduling.lookaheadHours, 0);
  assert.equal(nested.scheduling.priorityRecentUseDays, 0);
  assert.equal(nested.scheduling.firstOnboardingBatch, 0);
  assert.equal(nested.scheduling.priorityTargets, '12|gpt-4o|chat');

  // Draft merge recurses into the new nested policies and accepts string edits.
  const saved: ProbeSettings = { ...PROBE_SETTING_DEFAULTS, activeConcurrency: 5 };
  const merged = mergeProbeDraft(saved, {
    accountBudget: { ...saved.accountBudget, enabled: false, siteCapPerMinute: 12 },
    scheduling: { ...saved.scheduling, staggerEnabled: false, priorityTargets: '34|m|responses' },
  });
  assert.equal(merged.accountBudget.enabled, false);
  assert.equal(merged.accountBudget.siteCapPerMinute, 12);
  assert.equal(merged.accountBudget.perHour, saved.accountBudget.perHour);
  assert.equal(merged.scheduling.staggerEnabled, false);
  assert.equal(merged.scheduling.priorityTargets, '34|m|responses');
  assert.equal(merged.scheduling.revisitSafetyMinutes, saved.scheduling.revisitSafetyMinutes);
});

function v2Settings(overrides: Partial<ProbeSettings['accountBudget']> = {}): ProbeSettings {
  return {
    ...PROBE_SETTING_DEFAULTS,
    accountBudget: { ...PROBE_SETTING_DEFAULTS.accountBudget, enabled: true, ...overrides },
  };
}

function budgetRow(overrides: Partial<ProbeBudgetAccount> = {}): ProbeBudgetAccount {
  return {
    siteId: 1,
    siteName: 'alpha',
    accountId: 10,
    accountName: 'alpha-a',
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

test('GAP-69: v2 active projection uses own quota, lending and protected reserves instead of legacy site rates', () => {
  const settings = v2Settings();
  const ledger = baseLedger({
    settings,
    siteProbeUsage: [{ siteId: 1, minuteUsed: 8, hourUsed: 120 }],
    probeBudget: {
      generatedAt: iso(AT),
      entries: [],
      accounts: [
        budgetRow({ usedOwnMinute: 4, usedOwnHour: 4, selfUsedMinute: 4, selfUsedHour: 4, lendableMinute: 0, lendableHour: 0 }),
        budgetRow({ accountId: 11, accountName: 'alpha-b' }),
      ],
    },
  });
  addActive(ledger, { tokenId: 101, model: 'renewal-borrows', dueAt: iso(AT - MIN), validUntil: iso(AT + 6 * HOUR) });
  addActive(ledger, {
    tokenId: 101,
    model: 'retry-no-borrow',
    status: 'failed',
    failureClass: 'transport',
    nextAt: iso(AT - MIN),
  });
  const sim = simulateProbeQueues({ ledger, keySources: keySources() });
  assert.equal(sim.active.budget.borrowedReady, 1, 'a due renewal borrows same-site lendable minute+hour budget');
  assert.equal(sim.active.budget.ownReady, 0);
  assert.equal(sim.active.budget.blockedAccount, 1, 'retry cannot borrow and own quota is exhausted');
  assert.equal(sim.active.budget.blockedReserved, 0);
  assert.equal(sim.active.budget.unknown, 0);
  assert.equal(sim.active.readyNow, 1);
  assert.equal(sim.active.blockedByAccount, 0, 'budget block is not confused with account backoff');
  assert.equal(sim.active.blockedByRate, 0, 'legacy site rate is off in v2');
  const site = sim.active.sites.find((row) => row.siteId === 1);
  assert.equal(site?.minuteLimit, 8, 'two enabled accounts × 4/min');
  assert.equal(site?.hourLimit, 120, 'two enabled accounts × 60/h');
  assert.equal(site?.readyNow, 1, 'site observation cap being reached does not pre-reject an account-budget candidate');
  assert.equal(site?.minuteFull, true, 'usage equal to the automatic observational site cap is shown, not used as a deny');

  const reserveLedger = baseLedger({
    settings,
    probeBudget: {
      generatedAt: iso(AT),
      entries: [],
      accounts: [budgetRow({ usedOwnMinute: 1, usedOwnHour: 1, selfUsedMinute: 1, selfUsedHour: 1 })],
    },
  });
  addActive(reserveLedger, { tokenId: 101, model: 'due-a', dueAt: iso(AT - MIN), validUntil: iso(AT + 6 * HOUR) });
  addActive(reserveLedger, { tokenId: 101, model: 'due-b', dueAt: iso(AT - MIN), validUntil: iso(AT + 6 * HOUR) });
  addActive(reserveLedger, { tokenId: 101, model: 'due-c', dueAt: iso(AT - MIN), validUntil: iso(AT + 6 * HOUR) });
  addActive(reserveLedger, {
    tokenId: 101,
    model: 'retry-keeps-due-reserve',
    status: 'failed',
    failureClass: 'transport',
    nextAt: iso(AT - MIN),
  });
  const reserveSim = simulateProbeQueues({ ledger: reserveLedger, keySources: keySources() });
  assert.equal(reserveSim.active.budget.ownReady, 3, 'three due renewals each fit their own quota');
  assert.equal(reserveSim.active.budget.blockedReserved, 1, 'retry must keep due-renewal reserve');
  assert.equal(reserveSim.active.budget.blockedAccount, 0);
  assert.equal(reserveSim.active.readyNow, 3);
});

test('GAP-69: v2 first projection shares account budget, respects first reserve and same-site lending', () => {
  const settings = v2Settings();
  const lendingLedger = baseLedger({
    settings,
    siteUsage: [{ siteId: 1, minuteUsed: 4, hourUsed: 60 }],
    probeBudget: {
      generatedAt: iso(AT),
      entries: [],
      accounts: [
        budgetRow({ usedOwnMinute: 4, usedOwnHour: 4, selfUsedMinute: 4, selfUsedHour: 4, lendableMinute: 0, lendableHour: 0 }),
        budgetRow({ accountId: 11, accountName: 'alpha-b' }),
      ],
    },
  });
  addFirst(lendingLedger, { tokenId: 101, model: 'first-borrows' });
  const lending = simulateProbeQueues({ ledger: lendingLedger, keySources: keySources() });
  assert.equal(lending.first.budget.borrowedReady, 1);
  assert.equal(lending.first.budget.blockedAccount, 0);
  assert.equal(lending.first.readyNow, 1);
  assert.equal(lending.first.blockedByRate, 0, 'legacy firstSiteRate is not used in v2');
  assert.equal(lending.first.sites[0]?.minuteLimit, 8);
  assert.equal(lending.first.sites[0]?.hourLimit, 120);

  const exhaustedLedger = baseLedger({
    settings,
    probeBudget: {
      generatedAt: iso(AT),
      entries: [],
      accounts: [budgetRow({ usedOwnMinute: 4, usedOwnHour: 4, selfUsedMinute: 4, selfUsedHour: 4, lendableMinute: 0, lendableHour: 0 })],
    },
  });
  addFirst(exhaustedLedger, { tokenId: 101, model: 'first-no-budget' });
  const exhausted = simulateProbeQueues({ ledger: exhaustedLedger, keySources: keySources() });
  assert.equal(exhausted.first.budget.blockedAccount, 1);
  assert.equal(exhausted.first.readyNow, 0);
  assert.equal(exhausted.first.pending, 1, 'budget-blocked first probe is still pending in the queue');
  assert.equal(exhausted.first.live, 2, 'legacy live formula counts the pending row plus its blocking outcome');

  // A due renewal guard reserves budget that a renewal may not spend on a first probe
  // of the same account when no peer can lend.
  const reservedLedger = baseLedger({
    settings,
    probeBudget: {
      generatedAt: iso(AT),
      entries: [],
      accounts: [budgetRow({ usedOwnMinute: 1, usedOwnHour: 1, selfUsedMinute: 1, selfUsedHour: 1 })],
    },
  });
  addActive(reservedLedger, { tokenId: 101, model: 'due-renewal-a', dueAt: iso(AT - MIN), validUntil: iso(AT + 6 * HOUR) });
  addActive(reservedLedger, { tokenId: 101, model: 'due-renewal-b', dueAt: iso(AT - MIN), validUntil: iso(AT + 6 * HOUR) });
  addActive(reservedLedger, { tokenId: 101, model: 'due-renewal-c', dueAt: iso(AT - MIN), validUntil: iso(AT + 6 * HOUR) });
  addFirst(reservedLedger, { tokenId: 101, model: 'first-keeps-due-reserve' });
  const reserved = simulateProbeQueues({ ledger: reservedLedger, keySources: keySources() });
  assert.equal(reserved.active.budget.ownReady, 3, 'renewal uses own quota while preserving only first-probe reserve');
  assert.equal(reserved.first.budget.blockedReserved, 1, 'first probe cannot consume due-renewal reserve');
  assert.equal(reserved.first.budget.blockedAccount, 0);
});

test('GAP-69: v2 explicit site cap and unknown budget observation are separated from account quota', () => {
  const explicitSettings = v2Settings({ siteCapPerMinute: 4, siteCapPerHour: 60 });
  const capped = baseLedger({
    settings: explicitSettings,
    siteProbeUsage: [{ siteId: 1, minuteUsed: 4, hourUsed: 4 }],
    probeBudget: {
      generatedAt: iso(AT),
      entries: [],
      accounts: [budgetRow(), budgetRow({ accountId: 11, accountName: 'alpha-b' })],
    },
  });
  addActive(capped, { tokenId: 101, model: 'site-cap-full', dueAt: iso(AT - MIN), validUntil: iso(AT + 6 * HOUR) });
  const cappedSim = simulateProbeQueues({ ledger: capped, keySources: keySources() });
  assert.equal(cappedSim.active.budget.blockedRate, 1);
  assert.equal(cappedSim.active.budget.ownReady, 0);
  assert.equal(cappedSim.active.readyNow, 0);
  assert.equal(cappedSim.active.blockedByRate, 0, 'v2 explicit cap uses budget.blockedRate, not legacy site-rate counters');

  const unknown = baseLedger({ settings: v2Settings() });
  addActive(unknown, { tokenId: 101, model: 'unknown-active', dueAt: iso(AT - MIN), validUntil: iso(AT + 6 * HOUR) });
  addFirst(unknown, { tokenId: 101, model: 'unknown-first' });
  const unknownSim = simulateProbeQueues({ ledger: unknown, keySources: keySources() });
  assert.equal(unknownSim.active.budget.unknown, 1);
  assert.equal(unknownSim.active.readyNow, 0);
  assert.equal(unknownSim.first.budget.unknown, 1);
  assert.equal(unknownSim.first.readyNow, 0);
  assert.equal(unknownSim.active.budget.blockedAccount + unknownSim.active.budget.blockedReserved + unknownSim.active.budget.blockedRate, 0);
  assert.equal(unknownSim.first.blockedByRate, 0);
});

test('GAP-69: low-peak early review candidates count only overloaded future hours past the earliest review point', () => {
  const settings = v2Settings({ perHour: 2 });
  const ledger = baseLedger({
    settings,
    probeBudget: {
      generatedAt: iso(AT),
      entries: [],
      accounts: [budgetRow({ usedOwnMinute: 0, usedOwnHour: 0, lendableMinute: 2, lendableHour: 2 })],
    },
  });
  for (const model of ['future-a', 'future-b', 'future-c']) {
    addActive(ledger, {
      tokenId: 101,
      model,
      testedAt: iso(AT - 20 * HOUR),
      dueAt: iso(AT + 2 * HOUR + MIN),
      validUntil: iso(AT + 4 * HOUR),
    });
  }
  const sim = simulateProbeQueues({ ledger, keySources: keySources() });
  assert.equal(sim.active.earlyReview.candidates, 3, '3 future rows exceed the account per-hour base of 2');
  assert.equal(sim.active.earlyReview.ownReady, 3);
  assert.equal(sim.active.earlyReview.blockedAccount + sim.active.earlyReview.blockedReserved + sim.active.earlyReview.blockedRate, 0);
  assert.equal(sim.active.readyNow, 0, 'early candidates are not due-now work');
  assert.equal(sim.active.due, 0);
  assert.equal(sim.active.notDue, 3);

  const noLookahead = simulateProbeQueues({
    ledger,
    keySources: keySources(),
    draft: { ...settings, scheduling: { ...settings.scheduling, lookaheadHours: 0 } },
  });
  assert.equal(noLookahead.active.earlyReview.candidates, 0);
  const staggerOff = simulateProbeQueues({
    ledger,
    keySources: keySources(),
    draft: { ...settings, scheduling: { ...settings.scheduling, staggerEnabled: false } },
  });
  assert.equal(staggerOff.active.earlyReview.candidates, 0);
});

test('priorityTargets accepts tokenId|model|protocol lines, ignores blanks, and reports the first invalid line', () => {
  assert.deepEqual(validatePriorityTargets(''), { ok: true, count: 0, issue: null });
  assert.deepEqual(validatePriorityTargets('\n  \n'), { ok: true, count: 0, issue: null });
  assert.deepEqual(validatePriorityTargets('12|gpt-4o|chat\n\n34|gpt-4o-mini|responses'), {
    ok: true,
    count: 2,
    issue: null,
  });
  assert.equal(validatePriorityTargets('12|gpt-4o|chat\n12|gpt-4o|chat').ok, true, 'duplicates are accepted; backend keeps first');
  assert.equal(validatePriorityTargets('+12|gpt-4o|chat').ok, true, 'backend ParseInt accepts a leading plus');
  assert.equal(validatePriorityTargets('012|gpt-4o|chat').ok, true, 'backend ParseInt accepts leading zeros');
  assert.equal(validatePriorityTargets('  12 | gpt-4o | chat  ').ok, true, 'parts are trimmed like the backend');
  assert.equal(validatePriorityTargets('9223372036854775808|gpt-4o|chat').issue?.code, 'badFormat', 'tokenId must fit int64');
  assert.equal(validatePriorityTargets('0|gpt-4o|chat').issue?.code, 'badFormat');
  assert.equal(validatePriorityTargets('abc|gpt-4o|chat').issue?.code, 'badFormat');
  assert.equal(validatePriorityTargets('12||chat').issue?.code, 'badFormat');
  assert.equal(validatePriorityTargets('12|gpt-4o|').issue?.code, 'badFormat');
  assert.equal(validatePriorityTargets('12|gpt-4o|chat|extra').issue?.code, 'badFormat');
  assert.equal(validatePriorityTargets('12|gpt-4o|chat\nbad').issue?.line, 2);
  assert.equal(validatePriorityTargets(`12|${'m'.repeat(510)}|chat`).issue?.code, 'lineTooLong');
  const tooMany = Array.from({ length: 101 }, (_, index) => `${index + 1}|m|chat`).join('\n');
  const tooManyResult = validatePriorityTargets(tooMany);
  assert.equal(tooManyResult.ok, false);
  assert.equal(tooManyResult.issue?.code, 'tooManyLines');
  assert.equal(tooManyResult.count, 101);
  // The backend dedups before counting the 100-entry cap.
  const hundredWithDuplicate = [...Array.from({ length: 100 }, (_, index) => `${index + 1}|m|chat`), '1|m|chat'].join('\n');
  const dedupedResult = validatePriorityTargets(hundredWithDuplicate);
  assert.equal(dedupedResult.ok, true);
  assert.equal(dedupedResult.count, 100);
});
