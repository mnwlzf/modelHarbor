import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { DASH } from '../src/lib/format.ts';
import {
  currentInvertedClassCounts,
  downstreamFilterCounts,
  downstreamVerdict,
  filterDownstreamPairs,
  filterLaneDownstreamPairs,
  formatCostUsd,
  formatMultiplier,
  formatPercentText,
  formatPriceUsd,
  isModelReleased,
  laneDownstreamCounts,
  laneDownstreamTone,
  laneDownstreamVerdict,
  signedMultiplierX,
  signedUsd,
} from '../src/features/pricing/pricing-utils.ts';

// FR-BILL-050: current display basis (released/observing is neutral and excluded from
// current inversion counts) + read-only inversion archive UI/API/i18n contract.

const read = (relative: string): string => readFileSync(new URL(relative, import.meta.url), 'utf8');
const dictionary = (language: string, namespace: string): Record<string, any> =>
  JSON.parse(read(`../src/locales/${language}/${namespace}.json`));

const cls = (model: string, status: string, weightedStatus = status) => ({
  model,
  class: 'input',
  equivalentMultiplier: status === 'unavailable' ? null : '0.2',
  weightedEquivalentMultiplier: weightedStatus === 'unavailable' ? null : '0.2',
  status,
  weightedStatus,
});

function pair(overrides: Record<string, any> = {}) {
  return {
    id: '10|2',
    upstreamTokenId: 10,
    downstreamKeyId: 2,
    upstream: {
      tokenId: 10,
      tokenName: 'upstream-key',
      siteId: 3,
      siteName: 'star',
      accountId: 3,
      accountName: 'account-a',
      rate: '0.06',
      rateSource: 'snapshot',
    },
    downstream: { keyId: 2, name: 'open-0.14', prefix: 'sk-open', maxRate: '0.14', billingRate: '0.14' },
    eligibleModels: ['gpt-a'],
    pricedModels: ['gpt-a'],
    unpricedModels: [],
    evidence: 'priced',
    status: 'inverted',
    inverted: true,
    weightedInverted: false,
    currentStatus: 'inverted',
    currentInverted: true,
    currentInvertedClasses: 2,
    currentWeightedInvertedClasses: 1,
    comparableClasses: 1,
    weightedComparableClasses: 1,
    invertedClasses: 2,
    weightedInvertedClasses: 1,
    classes: [cls('gpt-a', 'inverted')],
    zeroHeadroom: false,
    actualCostUsd: '1.00',
    downstreamRevenueUsd: '2.00',
    modeledMarginUsd: '1.00',
    modeledMarginPct: '50',
    ...overrides,
  };
}

test('released pairs are neutral and excluded from current inversion counts and inverted filter', () => {
  const released = pair({
    id: '10|3',
    currentStatus: 'released',
    currentInverted: false,
    currentInvertedClasses: 0,
    currentWeightedInvertedClasses: 0,
    releasedModels: ['gpt-a'],
  });
  const inverted = pair({ id: '10|4' });
  const clear = pair({
    id: '10|5',
    status: 'clear',
    inverted: false,
    weightedInverted: false,
    currentStatus: 'clear',
    currentInverted: false,
    currentInvertedClasses: 0,
    currentWeightedInvertedClasses: 0,
    classes: [cls('gpt-a', 'below')],
  });

  assert.equal(downstreamVerdict(released), 'released');
  assert.equal(released.currentInverted, false);
  assert.equal(released.inverted, true, 'raw window evidence stays intact for history/details');
  assert.equal(downstreamVerdict(inverted), 'inverted');
  assert.equal(downstreamVerdict(clear), 'clear');

  assert.deepEqual(downstreamFilterCounts([released, inverted, clear]), {
    all: 3,
    inverted: 1,
    released: 1,
    clear: 1,
    unverified: 0,
  });
  assert.deepEqual(filterDownstreamPairs([released, inverted, clear], 'inverted', '').map((item) => item.id), ['10|4']);
  assert.deepEqual(filterDownstreamPairs([released, inverted, clear], 'released', '').map((item) => item.id), ['10|3']);
  assert.deepEqual(filterDownstreamPairs([released, inverted, clear], 'clear', '').map((item) => item.id), ['10|5']);

  assert.deepEqual(
    currentInvertedClassCounts(pair({ currentInvertedClasses: 0, currentWeightedInvertedClasses: 0, invertedClasses: 3, weightedInvertedClasses: 2 })),
    { current: 0, weighted: 0 },
    'the UI counts current* classes, not raw window invertedClasses',
  );
});

test('released lane models stay neutral per model while blocked models and other models stay normal', () => {
  const mixed = pair({
    id: '10|6',
    releasedModels: ['gpt-a'],
    blockedModels: ['gpt-b'],
    classes: [cls('gpt-a', 'inverted'), cls('gpt-b', 'inverted'), cls('gpt-c', 'below')],
  });

  assert.equal(isModelReleased(mixed, 'gpt-a'), true);
  assert.equal(isModelReleased(mixed, 'gpt-b'), false, 'blockedModels always wins over releasedModels');
  assert.equal(isModelReleased(mixed, 'gpt-c'), false);

  assert.equal(laneDownstreamVerdict(mixed, 'gpt-a'), 'released');
  assert.equal(laneDownstreamVerdict(mixed, 'gpt-b'), 'inverted');
  assert.equal(laneDownstreamVerdict(mixed, 'gpt-c'), 'clear');
  assert.deepEqual(laneDownstreamCounts([mixed], 'gpt-a'), { all: 1, inverted: 0, released: 1, clear: 0, unverified: 0 });
  assert.deepEqual(laneDownstreamCounts([mixed], 'gpt-b'), { all: 1, inverted: 1, released: 0, clear: 0, unverified: 0 });
  assert.deepEqual(filterLaneDownstreamPairs([mixed], 'gpt-a', 'released', '').map((item) => item.id), ['10|6']);
  assert.deepEqual(filterLaneDownstreamPairs([mixed], 'gpt-a', 'inverted', ''), []);

  assert.equal(laneDownstreamTone({ inverted: 0, unverified: 0, released: 2 }), 'neutral');
  assert.equal(laneDownstreamTone({ inverted: 1, unverified: 0, released: 2 }), 'danger');
  assert.equal(laneDownstreamTone({ inverted: 0, unverified: 1, released: 2 }), 'warn');
  assert.equal(laneDownstreamTone({ inverted: 0, unverified: 0, released: 0 }), 'ok');

  const ledger = read('../src/features/pricing/PricingLedger.tsx');
  const css = read('../src/features/pricing/PricingPage.css');
  assert.match(ledger, /laneDownstream\.summary\.released/);
  assert.match(css, /\.mh-px-downsummary\.is-neutral\s*\{[^}]*border-color:\s*var\(--px-border-soft\)/);
  assert.match(css, /\.mh-px-downsummary\.is-neutral\s*\{[^}]*background:\s*var\(--px-surface-2\)/);
  assert.match(css, /\.mh-px-downstrip\.is-neutral\s*\{[^}]*border-color:\s*var\(--px-border-soft\)/);
  assert.match(css, /\.mh-px-downsummary\.is-neutral[\s\S]*?background:\s*var\(--px-surface-2\)/);
  assert.doesNotMatch(
    css.slice(css.indexOf('.mh-px-downsummary.is-neutral'), css.indexOf('.mh-px-downstrip.is-neutral')),
    /--px-danger|--px-warn|--px-ok/,
    'neutral released summary must not reuse danger, warn or ok tokens',
  );
});

test('downstream UI uses current* fields and neutral released rendering, never the raw window inversion as current', () => {
  const downstream = read('../src/features/pricing/PricingDownstream.tsx');
  const page = read('../src/features/pricing/PricingPage.tsx');
  const ledger = read('../src/features/pricing/PricingLedger.tsx');
  const drawer = read('../src/features/pricing/PricingLaneDownstreamDrawer.tsx');

  assert.match(downstream, /summary\.currentInvertedPairs/);
  assert.match(downstream, /summary\.currentInvertedClasses/);
  assert.match(downstream, /summary\.currentWeightedInvertedClasses/);
  assert.doesNotMatch(downstream, /summary\.invertedPairs/);
  assert.doesNotMatch(downstream, /summary\.invertedClasses/);
  assert.doesNotMatch(downstream, /summary\.weightedInvertedClasses/);
  assert.doesNotMatch(downstream, /pair\.inverted/);
  assert.doesNotMatch(downstream, /key\.invertedPairs/);
  assert.match(downstream, /Tag className="mh-px-tag">\{t\('downstream\.verdictTag\.released'\)\}/);
  assert.match(downstream, /const status = downstreamVerdict\(pair\);/);
  assert.match(downstream, /pair\.releasedModels \?\? \[\]\)\.includes\(item\.model\)/);
  assert.match(downstream, /!\(pair\.blockedModels \?\? \[\]\)\.includes\(item\.model\)/);
  assert.match(downstream, /const curInverted = item\.status === 'inverted' && !modelReleased;/);
  assert.match(downstream, /const wInverted = item\.weightedStatus === 'inverted' && !modelReleased;/);

  assert.match(page, /ds\.currentInvertedPairs/);
  assert.match(page, /ds\.currentReleasedPairs/);
  assert.match(page, /tabs\.downReleased/);
  assert.doesNotMatch(page, /ds\??\.invertedPairs/);
  assert.match(ledger, /ds\.currentInvertedPairs/);
  assert.doesNotMatch(ledger, /ds\??\.invertedPairs/);
  assert.match(drawer, /released: 'default'/);
  assert.match(drawer, /danger = verdict === 'inverted'/);
  assert.match(drawer, /negativeHeadroom && danger/);
});

test('archive tab type/API contract and lazy loading are wired', () => {
  const types = read('../src/api/types.ts');
  assert.match(types, /export interface PricingDownstreamSummary \{[\s\S]*?currentInvertedPairs: number;[\s\S]*?currentReleasedPairs: number;[\s\S]*?currentInvertedClasses: number;[\s\S]*?currentWeightedInvertedClasses: number;/);
  assert.match(types, /export interface PricingDownstreamKey \{[\s\S]*?currentInvertedPairs: number;[\s\S]*?currentReleasedPairs: number;/);
  assert.match(types, /releasedModels\?: string\[\];/);
  assert.match(types, /currentStatus: PricingDownstreamCurrentStatus;/);
  assert.match(types, /currentInverted: boolean;/);
  assert.match(types, /export interface PricingInversionIncident \{/);
  assert.match(types, /export interface PricingInversionArchiveEvent \{/);
  assert.match(types, /export interface PricingInversionArchiveSnapshot \{[\s\S]*?window\?: ReportWindow;[\s\S]*?pair\?: PricingDownstreamPair;[\s\S]*?classes\?: PricingDownstreamClass\[\];[\s\S]*?verdict\?: PricingInversionArchiveVerdict;/);
  assert.match(types, /snapshot\?: PricingInversionArchiveSnapshot;/);
  assert.match(types, /events\?: PricingInversionArchiveEvent\[\];/);
  assert.match(types, /export interface PricingInversionArchiveList \{[\s\S]*?total: number;[\s\S]*?items: PricingInversionIncident\[\];/);
  assert.match(types, /export interface PricingInversionArchiveQuery \{[\s\S]*?source\?: PricingInversionArchiveSource;[\s\S]*?state\?: PricingInversionArchiveState;[\s\S]*?from\?: string;/);
  assert.match(types, /export type PricingInversionArchiveReleaseReason = 'expired' \| 'manual_release' \| 'superseded' \| 'key_deleted';/);

  const endpoints = read('../src/api/endpoints.ts');
  assert.match(endpoints, /pricingInversionArchive: \(query: PricingInversionArchiveQuery = \{\}\)/);
  assert.match(endpoints, /withQuery\(`\$\{ADMIN\}\/pricing\/inversion-archive`, query\)/);
  assert.match(endpoints, /pricingInversionArchiveDetail: \(id: number\)/);
  assert.match(endpoints, /\$\{ADMIN\}\/pricing\/inversion-archive\/\$\{encodeURIComponent\(String\(id\)\)\}/);

  const page = read('../src/features/pricing/PricingPage.tsx');
  assert.match(page, /import InversionArchive from '\.\/InversionArchive'/);
  assert.match(page, /const PRICE_TABS = \['upstreams', 'downstream', 'mappings', 'models', 'records', 'archive'\] as const;/);
  assert.match(page, /archive: 'tabs\.archive'/);
  assert.match(page, /\{tab === 'archive' \? <InversionArchive locale=\{locale\} timeZone=\{timeZone\} \/> : null\}/);
  assert.match(page, /queryClient\.invalidateQueries\(\{ queryKey: \['pricing', 'inversion-archive'\] \}\)/);

  const archive = read('../src/features/pricing/InversionArchive.tsx');
  assert.match(archive, /const PAGE_SIZE = 20;/);
  assert.match(archive, /api\.pricingInversionArchive\(filters\)/);
  assert.match(archive, /enabled: openId !== null/);
  assert.match(archive, /api\.pricingInversionArchiveDetail\(openId as number\)/);
  assert.match(archive, /<Drawer/);
  assert.match(archive, /<Table<PricingInversionIncident>/);
  assert.match(archive, /archive\.pager\.total/);
  assert.match(archive, /<Pagination/);
});

test('archive detail renders frozen automatic snapshots, manual notice and localized lifecycle data', () => {
  const archive = read('../src/features/pricing/InversionArchive.tsx');
  assert.match(archive, /archive\.frozenNotice/);
  assert.match(archive, /archive\.manualNoSnapshot/);
  assert.match(archive, /archive\.drawer\.timelineTitle/);
  assert.match(archive, /archive\.drawer\.field\.detectedAt/);
  assert.match(archive, /archive\.drawer\.field\.blockedUntil/);
  assert.match(archive, /archive\.drawer\.field\.releasedAt/);
  assert.match(archive, /archive\.drawer\.field\.releaseReason/);
  assert.match(archive, /archive\.drawer\.snapshotTitle/);
  assert.match(archive, /archive\.billing\.title/);
  assert.match(archive, /archive\.billing\.windowValue/);
  assert.match(archive, /archive\.verdict\.title/);
  assert.match(archive, /archive\.verdict\.statusNote/);
  assert.match(archive, /archive\.drawer\.classesTitle/);
  assert.match(archive, /archive\.drawer\.pairTitle/);
  assert.match(archive, /archive\.class\.col\.standard/);
  assert.match(archive, /archive\.class\.col\.upstream/);
  assert.match(archive, /archive\.class\.col\.billing/);
  assert.match(archive, /archive\.class\.col\.margin/);
  assert.match(archive, /archive\.class\.col\.reason/);
  assert.match(archive, /snapshot\?\.window/);
  assert.match(archive, /snapshot\?\.pair/);
  assert.match(archive, /snapshot\?\.classes/);
  assert.match(archive, /snapshot\?\.verdict/);
  assert.match(archive, /const manual = !hasAutoSnapshot && \(detail\.source === 'manual'/);
  assert.match(archive, /detail\.events \?\? \[\]/);
  assert.match(archive, /event\.kind === 'blocked' \? 'warning' : 'default'/);
  assert.match(archive, /detail\.releaseReason \? releaseReasonLabel\(t, detail\.releaseReason\) : DASH/);
  assert.match(archive, /system: 'archive\.source\.system'/);
  assert.match(archive, /key_deleted: 'archive\.releaseReason\.key_deleted'/);
  assert.match(archive, /function sourceLabel\([\s\S]*?if \(!code\) return t\('archive\.source\.unknown'\);[\s\S]*?return SOURCE_KEYS\[code\] \? t\(SOURCE_KEYS\[code\]\) : code;/);
  assert.match(archive, /function releaseReasonLabel\([\s\S]*?RELEASE_REASON_KEYS\[code \?\? ''\] \?\? 'archive\.releaseReason\.unknown'/);
});

test('archive and current/released copy exists in both languages, including the new 404 code', () => {
  for (const language of ['zh-CN', 'en-US']) {
    const pricing = dictionary(language, 'pricing');
    assert.equal(pricing.tabs.archive, language === 'zh-CN' ? '倒挂归档' : 'Inversion archive');
    assert.ok(pricing.tabs.downReleased.length > 0);
    assert.ok(pricing.archive.title && pricing.archive.subtitle);
    assert.ok(pricing.archive.frozenNotice && pricing.archive.manualNoSnapshot);
    assert.ok(pricing.archive.error && pricing.archive.detailError);
    assert.ok(pricing.archive.filter.keywordPlaceholder && pricing.archive.filter.clear);
    assert.ok(pricing.archive.source.auto && pricing.archive.source.manual);
    assert.equal(pricing.archive.source.system, language === 'zh-CN' ? '系统' : 'System');
    assert.ok(pricing.archive.state.blocked && pricing.archive.state.released);
    assert.ok(pricing.archive.releaseReason.expired && pricing.archive.releaseReason.manual_release && pricing.archive.releaseReason.superseded);
    assert.equal(pricing.archive.releaseReason.key_deleted, language === 'zh-CN' ? '下游 Key 已删除' : 'Downstream key deleted');
    assert.ok(pricing.archive.trigger.initial_detection && pricing.archive.trigger.fresh_evidence && pricing.archive.trigger.manual_disable);
    assert.ok(pricing.archive.table.col.id && pricing.archive.table.col.downstream && pricing.archive.table.col.upstream && pricing.archive.table.col.model && pricing.archive.table.col.source && pricing.archive.table.col.state && pricing.archive.table.col.detectedAt && pricing.archive.table.col.released);
    assert.ok(pricing.archive.drawer.title && pricing.archive.drawer.identityTitle && pricing.archive.drawer.timelineTitle && pricing.archive.drawer.classesTitle && pricing.archive.drawer.pairTitle);
    assert.ok(pricing.archive.verdict.title && pricing.archive.verdict.statusNote);
    assert.ok(pricing.archive.class.col.standard && pricing.archive.class.col.upstream && pricing.archive.class.col.billing && pricing.archive.class.col.margin && pricing.archive.class.col.reason);
    assert.ok(pricing.downstream.verdictTag.released);
    assert.ok(pricing.downstream.verdictSub.released);
    assert.ok(pricing.downstream.filter.released);
    assert.ok(pricing.downstream.headline.released);
    assert.ok(pricing.downstream.verdict.releasedOnly && pricing.downstream.verdict.releasedExtra);
    assert.ok(pricing.downstream.kpi.inverted && pricing.downstream.kpi.releasedNote);
    assert.ok(pricing.downstream.key.releasedCount && pricing.downstream.key.invertedCount);
    assert.ok(pricing.laneDownstream.summary.released);
    assert.match(pricing.laneDownstream.summary.aria, /\{\{released\}\}/);
    assert.ok(dictionary(language, 'errors').inversion_incident_not_found.length > 0);
  }
});

test('unknown archive amounts and multipliers display an em dash instead of zero', () => {
  assert.equal(formatPriceUsd(null, 'en-US'), DASH);
  assert.equal(formatPriceUsd(undefined, 'en-US'), DASH);
  assert.equal(formatMultiplier(null, 'en-US'), DASH);
  assert.equal(formatMultiplier(undefined, 'en-US'), DASH);
  assert.equal(signedUsd(null, 'en-US'), DASH);
  assert.equal(signedMultiplierX(null, 'en-US'), DASH);
  assert.equal(formatCostUsd(null, 'en-US'), DASH);
  assert.equal(formatPercentText(null), DASH);

  const archive = read('../src/features/pricing/InversionArchive.tsx');
  assert.match(archive, /formatPriceUsd\(item\.standardPrice, locale\)/);
  assert.match(archive, /formatPriceUsd\(item\.discountedCurrent, locale\)/);
  assert.match(archive, /formatPriceUsd\(item\.downstreamRevenuePerMillion, locale\)/);
  assert.match(archive, /signedUsd\(item\.marginPerMillion, locale\)/);
  assert.match(archive, /formatMultiplier\(item\.weightedEquivalentMultiplier, locale\)/);
  assert.match(archive, /signedMultiplierX\(item\.marginMultiplier, locale\)/);
  assert.match(archive, /formatCostUsd\(pair\.actualCostUsd, locale\)/);
  assert.match(archive, /formatCostUsd\(pair\.downstreamRevenueUsd, locale\)/);
  assert.match(archive, /signedUsd\(pair\.modeledMarginUsd, locale\)/);
  assert.match(archive, /formatPercentText\(pair\.modeledMarginPct\)/);
  assert.match(archive, /function multiplierX\([\s\S]*?return formatted === DASH \? DASH : `\$\{formatted\}×`;/);
  assert.match(archive, /function rateX\([\s\S]*?return formatted === DASH \? DASH : `×\$\{formatted\}`;/);
  assert.match(archive, /function perMillion\(formatted: string\): string \{\s*return formatted === DASH \? DASH : `\$\{formatted\}\/M`;/);
  assert.doesNotMatch(archive, /\b(?:parseFloat|Number)\s*\(/, 'archive formatting must not coerce decimal strings to float');
  assert.doesNotMatch(archive, /\?\?\s*['"]0(?:\.0+)?['"]/, 'missing archive values must never fall back to zero');
  assert.match(archive, /function reasonLabel\([\s\S]*?if \(!code\) return DASH;/);
  assert.match(archive, /function yesNo\([\s\S]*?if \(value === null \|\| value === undefined\) return DASH;/);
});
