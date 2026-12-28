import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, existsSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  billingAge,
  clampPercent,
  hourlyAxisLabels,
  hourlySeries,
  pendingSplitPercent,
  probeSlices,
  rangeStart,
  ratioPercent,
  siteProbeEvents,
  siteRouteLoads,
  siteTone,
  summarizeRequests,
} from '../src/features/overview/overview-model.ts';

const here = dirname(fileURLToPath(import.meta.url));
const webRoot = resolve(here, '..');
const srcRoot = join(webRoot, 'src');

test('request summary keeps unknown separate from real zero', () => {
  assert.deepEqual(summarizeRequests(undefined), {
    total: null, succeeded: null, failed: null, outcomeUnknown: null,
    cancelled: null, running: null, other: null, nonSuccess: null, successRatePct: null,
  });
  const empty = summarizeRequests({
    total: 0, byStatus: {}, page: 1, pageSize: 20, switched: 0, reasons: {},
    models: {}, inputTokens: 0, outputTokens: 0, usageKnown: 0, durationMs: 0,
  });
  assert.equal(empty.total, 0);
  assert.equal(empty.succeeded, 0);
  assert.equal(empty.nonSuccess, 0);
  assert.equal(empty.successRatePct, null);
  const mixed = summarizeRequests({
    total: 10, byStatus: { succeeded: 7, failed: 1, outcome_unknown: 1, running: 1 },
    page: 1, pageSize: 20, switched: 0, reasons: {}, models: {},
    inputTokens: 0, outputTokens: 0, usageKnown: 0, durationMs: 0,
  });
  assert.equal(mixed.succeeded, 7);
  assert.equal(mixed.nonSuccess, 3);
  assert.equal(mixed.failed, 1);
  assert.equal(mixed.outcomeUnknown, 1);
  assert.equal(mixed.cancelled, 0);
  assert.equal(mixed.running, 1);
  assert.equal(mixed.other, 0);
  assert.equal(mixed.successRatePct, 70);
  const other = summarizeRequests({
    total: 5, byStatus: { succeeded: 2, failed: 1, custom_state: 2 },
    page: 1, pageSize: 20, switched: 0, reasons: {}, models: {},
    inputTokens: 0, outputTokens: 0, usageKnown: 0, durationMs: 0,
  } as any);
  assert.equal(other.other, 2);
  assert.equal(other.nonSuccess, 3);
});

test('range window is inclusive of today and spans seven business days', () => {
  assert.equal(rangeStart('2026-12-28', 'today'), '2026-12-28');
  assert.equal(rangeStart('2026-12-28', 'week'), '2026-12-22');
  assert.equal(rangeStart('2026-01-03', 'week'), '2025-12-28');
  assert.equal(rangeStart('2028-03-02', 'week'), '2028-02-25');
});

test('hourly series filters by business-day prefix and never invents a rate for zero traffic', () => {
  const rows = [
    { hour: '12-27 23:00', succeeded: 8, cancelled: 0, outcome_unknown: 1, failed: 1, running: 0, total: 10 },
    { hour: '12-28 00:00', succeeded: 9, cancelled: 0, outcome_unknown: 0, failed: 1, running: 0, total: 10 },
    { hour: '12-28 01:00', succeeded: 0, cancelled: 0, outcome_unknown: 0, failed: 0, running: 0, total: 0 },
  ];
  const today = hourlySeries(rows, 'today', '2026-12-28');
  assert.equal(today.rows.length, 2);
  assert.equal(today.total, 10);
  assert.equal(today.succeeded, 9);
  assert.equal(today.nonSuccess, 1);
  assert.equal(today.successRatePct, 90);
  const week = hourlySeries(rows, 'week', '2026-12-28');
  assert.equal(week.total, 20);
  assert.equal(week.succeeded, 17);
  assert.equal(week.successRatePct, 85);
  const none = hourlySeries([], 'today', '2026-12-28');
  assert.equal(none.total, 0);
  assert.equal(none.successRatePct, null);
});

test('hourly axis labels stay sparse and are centred per day in the week view', () => {
  const rows = [
    { hour: '12-27 23:00', total: 1 }, { hour: '12-28 00:00', total: 1 },
    { hour: '12-28 01:00', total: 1 }, { hour: '12-28 02:00', total: 1 },
    { hour: '12-28 03:00', total: 1 },
  ] as any[];
  assert.deepEqual(hourlyAxisLabels(rows.slice(1), 'today'), [
    { index: 0, text: '00:00' }, { index: 2, text: '02:00' }, { index: 3, text: '03:00' },
  ]);
  assert.deepEqual(hourlyAxisLabels(rows, 'week'), [
    { index: 0, text: '12/27' }, { index: 2, text: '12/28' },
  ]);
  assert.deepEqual(hourlyAxisLabels([], 'week'), []);
});

test('bounded geometry helpers clamp and return null for unknown ratios', () => {
  assert.equal(ratioPercent(null, 10), null);
  assert.equal(ratioPercent(3, null), null);
  assert.equal(ratioPercent(3, 0), null);
  assert.equal(ratioPercent(3, 4), 75);
  assert.equal(ratioPercent(9, 4), 100);
  assert.equal(clampPercent(null), 0);
  assert.equal(clampPercent(-4), 0);
  assert.equal(clampPercent(120), 100);
});

test('probe slices are disjoint API buckets with a null share when there are no probes', () => {
  const overview = {
    probes: 10, probesPassed: 5, probesPending: 1, probesRetry: 2, probesFailed: 2,
  } as any;
  assert.deepEqual(probeSlices(overview), [
    { key: 'passed', count: 5, sharePct: 50 },
    { key: 'pending', count: 1, sharePct: 10 },
    { key: 'retry', count: 2, sharePct: 20 },
    { key: 'failed', count: 2, sharePct: 20 },
  ]);
  assert.deepEqual(probeSlices(undefined), []);
  const zero = probeSlices({ probes: 0, probesPassed: 0, probesPending: 0, probesRetry: 0, probesFailed: 0 } as any);
  assert.equal(zero.every((slice) => slice.sharePct === null), true);
});

test('site tone distinguishes healthy evidence, unverified supply and disabled/empty sites', () => {
  const base = { enabled: true, accounts: 1, passed: 1 } as any;
  assert.equal(siteTone(base), 'ok');
  assert.equal(siteTone({ ...base, passed: 0 }), 'warn');
  assert.equal(siteTone({ ...base, accounts: 0 }), 'off');
  assert.equal(siteTone({ ...base, enabled: false }), 'off');
});

test('site drilldown aggregates only that site lanes and keeps zero-attempt routes out of rates', () => {
  const snapshot = {
    routes: [
      {
        id: 1, name: 'route-a',
        lanes: [
          { site: 'sail', actual: { attempts: 4, succeeded: 3 } },
          { site: 'magic', actual: { attempts: 9, succeeded: 9 } },
        ],
      },
      { id: 2, name: 'route-b', lanes: [{ site: 'sail', actual: { attempts: 0, succeeded: 0 } }] },
      { id: 3, name: 'route-c', lanes: [{ site: 'sail', actual: { attempts: 6, succeeded: 5 } }] },
      { id: 4, name: 'route-d', lanes: [{ site: 'star', actual: { attempts: 1, succeeded: 1 } }] },
    ],
    recentProbeEvents: [
      { site: 'magic', at: '1' }, { site: 'sail', at: '2' }, { site: 'sail', at: '3' },
    ],
  } as any;
  const loads = siteRouteLoads(snapshot, 'sail');
  assert.deepEqual(loads.map((row) => row.route.name), ['route-c', 'route-a', 'route-b']);
  assert.equal(loads[0].attempts, 6);
  assert.ok(Math.abs((loads[0].successRatePct ?? 0) - (5 / 6) * 100) < 1e-9);
  assert.equal(loads[1].attempts, 4);
  assert.equal(loads[1].succeeded, 3);
  assert.equal(loads[2].attempts, 0);
  assert.equal(loads[2].successRatePct, null);
  assert.deepEqual(siteProbeEvents(snapshot, 'sail').map((event) => event.at), ['2', '3']);
  assert.equal(siteProbeEvents(snapshot, 'sail', 1).length, 1);
  assert.deepEqual(siteRouteLoads(undefined, 'sail'), []);
});

test('billing age buckets and pending split preserve unknown', () => {
  assert.equal(billingAge(null), null);
  assert.equal(billingAge(-1), null);
  assert.deepEqual(billingAge(9), { amount: 9, unit: 'minutes' });
  assert.deepEqual(billingAge(90), { amount: 1.5, unit: 'hours' });
  assert.deepEqual(billingAge(9663), { amount: 6.7, unit: 'days' });
  assert.equal(pendingSplitPercent(undefined), null);
  assert.equal(pendingSplitPercent({ normalPendingRows: 0, upstreamFailedPendingRows: 0 } as any), null);
  const split = pendingSplitPercent({ normalPendingRows: 54, upstreamFailedPendingRows: 39 } as any);
  assert.ok(split);
  assert.ok(Math.abs(split!.normalPct - 54 / 93 * 100) < 1e-9);
  assert.ok(Math.abs(split!.normalPct + split!.failedPct - 100) < 1e-9);
});

test('Harbor Brief contract: one HeroUI page, read-only admin APIs, theme tokens and bilingual copy', () => {
  const page = readFileSync(join(srcRoot, 'features/overview/OverviewPage.tsx'), 'utf8');
  const css = readFileSync(join(srcRoot, 'features/overview/OverviewPage.css'), 'utf8');
  assert.match(page, /from '@heroui\/react'/);
  assert.equal(/\bfrom\s+['"]antd['"]/.test(page), false);
  for (const call of ['api.modelPoolRoutingSnapshot', 'api.billingOverview', 'api.scheduler', 'api.requestSummary', 'api.consumption', 'api.profitMargin']) {
    assert.ok(page.includes(call), `missing real API call ${call}`);
  }
  assert.equal(page.includes('api.keySources'), false, 'overview must not fan out to /key-sources');
  assert.equal(/fetch\s*\(/.test(page), false);
  assert.equal(/mh\.overview\.checklist\.dismissed/.test(page), true);
  assert.match(page, /createPortal/);
  assert.match(page, /aria-modal="true"/);
  assert.match(css, /container-type: inline-size/);
  assert.match(css, /\[data-theme="dark"\] \.mh-hb/);
  assert.equal(existsSync(join(srcRoot, 'features/overview/overview-parts.tsx')), false);
  const zh = JSON.parse(readFileSync(join(srcRoot, 'locales/zh-CN/overview.json'), 'utf8'));
  const en = JSON.parse(readFileSync(join(srcRoot, 'locales/en-US/overview.json'), 'utf8'));
  const lookup = (dictionary: any, key: string) => key.split('.').reduce((value, part) => value?.[part], dictionary);
  for (const key of ['header.snapshotAt', 'kpi.anomalies.notSuccess', 'billing.ledger', 'provenance.boundMargin', 'drawer.waterMulti', 'runtime.staticNote', 'checklist.steps.call.title']) {
    assert.equal(typeof lookup(zh, key), 'string', `zh missing ${key}`);
    assert.equal(typeof lookup(en, key), 'string', `en missing ${key}`);
  }
});

test('Harbor Brief compact copy: only the snapshot time remains in the header, no greeting or filler notes', () => {
  const page = readFileSync(join(srcRoot, 'features/overview/OverviewPage.tsx'), 'utf8');
  const css = readFileSync(join(srcRoot, 'features/overview/OverviewPage.css'), 'utf8');
  const zh = JSON.parse(readFileSync(join(srcRoot, 'locales/zh-CN/overview.json'), 'utf8'));
  const en = JSON.parse(readFileSync(join(srcRoot, 'locales/en-US/overview.json'), 'utf8'));
  assert.match(page, /className="mh-hb-topbar"/);
  assert.match(page, /t\('header\.snapshotAt', \{ time: snapshotTime \}\)/);
  assert.match(page, /formatDateTime\(snapshotIso, locale, timeZone\)/);
  assert.equal(page.includes('mh-hb-hero-copy'), false);
  assert.equal(page.includes('heroTitle'), false);
  assert.equal(page.includes('heroSubtitle'), false);
  assert.equal(page.includes('chart.hint'), false);
  assert.equal(page.includes('sites.footer'), false);
  assert.equal(page.includes('probe.note'), false);
  assert.equal(page.includes('billing.callout'), false);
  assert.equal(page.includes('mh-hb-kicker'), false);
  assert.equal(page.includes('onboardPanel(true)'), false, 'completed onboarding must not linger as extra copy');
  assert.equal(zh.hero, undefined);
  assert.equal(en.hero, undefined);
  assert.equal(zh.footer, undefined);
  assert.equal(en.footer, undefined);
  assert.equal(zh.header.snapshotAt, '快照时间 · {{time}}');
  assert.equal(en.header.snapshotAt, 'Snapshot · {{time}}');
  assert.match(css, /\.mh-hb-topbar\s*\{/);
  assert.match(css, /\.mh-hb-snapshot\s*\{/);
});

test('Harbor Brief performance contract: single active window, staged heavy queries, bounded retry and cache', () => {
  const page = readFileSync(join(srcRoot, 'features/overview/OverviewPage.tsx'), 'utf8');
  assert.equal((page.match(/queryFn: \(\) => api\.requestSummary/g) ?? []).length, 1);
  assert.equal((page.match(/queryFn: \(\) => api\.consumption/g) ?? []).length, 1);
  assert.equal((page.match(/queryFn: \(\) => api\.profitMargin/g) ?? []).length, 1);
  assert.match(page, /const activeFrom = range === 'today' \? fromToday : fromWeek/);
  assert.match(page, /const activeStart = range === 'today' \? today : weekStart/);
  assert.match(page, /enabled: secondaryEnabled/);
  assert.match(page, /window\.setTimeout\(\(\) => setSecondaryEnabled\(true\), 5_000\)/);
  assert.equal((page.match(/refetchOnWindowFocus: false/g) ?? []).length >= 6, true);
  assert.equal((page.match(/retry: 1/g) ?? []).length >= 4, true);
  assert.equal((page.match(/retry: false/g) ?? []).length >= 2, true);
  assert.match(page, /staleTime: 30_000/);
  assert.match(page, /staleTime: 60_000/);
  assert.equal(page.includes('summaryWeekQuery'), false);
  assert.equal(page.includes('consWeekQuery'), false);
  assert.equal(page.includes('profitWeekQuery'), false);
});
