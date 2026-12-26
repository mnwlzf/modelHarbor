import test from 'node:test';
import assert from 'node:assert/strict';
import { DASH } from '../src/lib/format.ts';
import {
  auditClassOf,
  auditRowReason,
  classEffectivePrice,
  classWeightedEffectivePrice,
  downstreamFilterCounts,
  downstreamKeyLookup,
  downstreamVerdict,
  effectiveRateOf,
  filterDownstreamPairs,
  filterLaneDownstreamPairs,
  filterLedgerUpstreams,
  flaggedClasses,
  formatCostUsd,
  formatMultiplier,
  formatPercentText,
  formatPriceUsd,
  hasLedgerSignal,
  laneDownstreamVerdict,
  laneDownstreamCounts,
  laneDownstreamEvidence,
  laneDownstreamNames,
  laneDownstreamTone,
  laneKeyOf,
  ledgerModelOptions,
  matchAuditRow,
  multiplyDecimalStrings,
  paginateItems,
  pairForLane,
  pairHeadroomValue,
  pairsForLane,
  recordDownstreamKeyName,
  scopeLists,
  signedMultiplierX,
  signedUsd,
  subtractDecimalStrings,
  zeroHeadroomUnverifiedPairs,
} from '../src/features/pricing/pricing-utils.ts';

// FR-BILL-043 / FR-UI-033: pure helpers of the option-B ledger, standard-price anchor and
// downstream-key inversion tab. No React / alias imports, run directly by node:test.

const cls = (overrides: Record<string, unknown> = {}) => ({
  rows: 10,
  tokens: 1000,
  weighted: '8',
  min: '8',
  max: '8',
  baseline: '8',
  current: '8',
  currentEffective: '0.48',
  levels: 1,
  direction: 'flat',
  ...overrides,
});

const lane = (overrides: Record<string, unknown> = {}) => ({
  model: 'gpt-6.3-astra',
  siteId: 3,
  siteName: 'star',
  accountId: 3,
  accountName: 'lc',
  tokenId: 10,
  tokenName: '福利组',
  rows: 1444,
  priced: 1444,
  rate: { min: '0.06', max: '0.06', current: '0.06', changed: false },
  input: cls(),
  output: cls(),
  cacheRead: cls(),
  cacheCreation: cls(),
  flags: [] as string[],
  ...overrides,
});

const pair = (overrides: Record<string, unknown> = {}) => ({
  id: '10|2',
  upstreamTokenId: 10,
  downstreamKeyId: 2,
  upstream: {
    tokenId: 10,
    tokenName: '福利组',
    siteId: 3,
    siteName: 'star',
    accountId: 3,
    accountName: 'lc',
    rate: '0.06',
    rateSource: 'snapshot',
  },
  downstream: { keyId: 2, name: 'open-0.14', prefix: 'sk--l1cwBw', maxRate: '0.14', billingRate: '0.14' },
  eligibleModels: ['gpt-6.3-astra', 'gpt-6.2-sol'],
  pricedModels: ['gpt-6.3-astra'],
  unpricedModels: ['gpt-6.2-sol'],
  evidence: 'priced',
  status: 'clear',
  inverted: false,
  weightedInverted: false,
  comparableClasses: 12,
  invertedClasses: 0,
  weightedInvertedClasses: 0,
  maxEquivalent: '0.12',
  maxEquivalentModel: 'gpt-6.2-sol',
  maxEquivalentClass: 'input',
  maxWeightedEquivalent: '0.11999',
  minHeadroom: '0.02',
  nominalHeadroom: '0.08',
  zeroHeadroom: false,
  actualCostUsd: '14.35',
  downstreamRevenueUsd: '29.79',
  modeledMarginUsd: '15.44',
  modeledMarginPct: '51.83',
  ...overrides,
});

test('ledger lanes are keyed by model × upstream token and keep unknown rates as null', () => {
  assert.equal(laneKeyOf({ model: 'gpt-6.2-sol', tokenId: 10 }), 'gpt-6.2-sol|10');
  assert.equal(effectiveRateOf({ rate: { current: '0.06', min: '0.05' } }), '0.06');
  assert.equal(effectiveRateOf({ rate: { current: null, min: '0.05' } }), '0.05');
  assert.equal(effectiveRateOf({ rate: { current: null, min: null } }), null);
});

test('only-signal follows alert price directions, not informational badges', () => {
  const flat = lane();
  assert.deepEqual(flaggedClasses(flat), []);
  assert.equal(hasLedgerSignal(flat), false);
  const peers = lane({ flags: ['above_peers', 'rate_changed'] });
  assert.equal(hasLedgerSignal(peers), false, 'above_peers is a badge, not a per-class price signal');
  const mixed = lane({ input: cls({ direction: 'mixed', levels: 2 }) });
  assert.deepEqual(flaggedClasses(mixed), ['input']);
  assert.equal(hasLedgerSignal(mixed), true);
  const raised = lane({ output: cls({ direction: 'up' }) });
  assert.equal(hasLedgerSignal(raised), true);
  const tiered = lane({ cacheRead: cls({ direction: 'tiered', levels: 2 }) });
  assert.deepEqual(flaggedClasses(tiered), ['cacheRead']);
});

test('ledger filters run in memory and combine site/account/token/model/signal/search', () => {
  const rows = [
    lane(),
    lane({ model: 'gpt-6.1-sol', rows: 354 }),
    lane({ model: 'gpt-6.3-astra', siteId: 5, siteName: 'magic', accountId: 5, accountName: '账号 #586', tokenId: 18, tokenName: '限时特价', flags: ['tiered', 'mixed'], input: cls({ direction: 'mixed' }) }),
    lane({ siteId: 9, siteName: 'sail', accountId: 34, accountName: '账号 #15200', tokenId: 34, tokenName: '不降智焚决', model: 'gpt-6.1-terra' }),
  ];
  const names = (row: { tokenId: number; model: string }) =>
    row.tokenId === 10 && row.model === 'gpt-6.3-astra' ? ['open-0.14'] : row.tokenId === 18 ? ['open-0.14'] : [];
  assert.deepEqual(filterLedgerUpstreams(rows, {}, names).map((row) => row.tokenId), [10, 10, 18, 34]);
  assert.deepEqual(filterLedgerUpstreams(rows, { siteId: 3 }, names).map((row) => row.model), ['gpt-6.3-astra', 'gpt-6.1-sol']);
  assert.deepEqual(filterLedgerUpstreams(rows, { siteId: 3, accountId: 3 }, names).length, 2);
  assert.deepEqual(filterLedgerUpstreams(rows, { siteId: 3, accountId: 34 }, names).length, 0, 'account is not independent from site');
  assert.deepEqual(filterLedgerUpstreams(rows, { tokenId: 18 }, names).map((row) => row.tokenId), [18]);
  assert.deepEqual(filterLedgerUpstreams(rows, { model: 'gpt-6.3-astra' }, names).map((row) => row.tokenId), [10, 18]);
  assert.deepEqual(filterLedgerUpstreams(rows, { onlySignal: true }, names).map((row) => row.tokenId), [18]);
  assert.deepEqual(filterLedgerUpstreams(rows, { search: 'magic' }, names).map((row) => row.siteName), ['magic']);
  assert.deepEqual(filterLedgerUpstreams(rows, { search: 'open-0.14' }, names).map((row) => row.tokenId), [10, 18], 'search matches the eligible downstream key name');
  assert.deepEqual(filterLedgerUpstreams(rows, { search: 'astra 18' }, names).map((row) => row.tokenId), [18], 'multi-part search is AND');
  assert.deepEqual(filterLedgerUpstreams(rows, { search: 'no-such-key' }, names).length, 0);
  assert.deepEqual(filterLedgerUpstreams(rows, { search: '  ' }, names).length, 4);
  assert.deepEqual(filterLedgerUpstreams(rows, { siteId: 3, search: 'astra' }, names).map((row) => row.tokenId), [10]);
});

test('model options stay linked to the selected site and account', () => {
  const rows = [
    lane(),
    lane({ model: 'gpt-6.2-sol' }),
    lane({ model: 'gpt-6.1-sol' }),
    lane({ model: 'deepseek-v4.1-flash', siteId: 1, accountId: 1, tokenId: 1 }),
  ];
  assert.deepEqual(ledgerModelOptions(rows, {}), ['deepseek-v4.1-flash', 'gpt-6.1-sol', 'gpt-6.2-sol', 'gpt-6.3-astra']);
  assert.deepEqual(ledgerModelOptions(rows, { siteId: 3 }), ['gpt-6.1-sol', 'gpt-6.2-sol', 'gpt-6.3-astra']);
  assert.deepEqual(ledgerModelOptions(rows, { siteId: 3, accountId: 3 }), ['gpt-6.1-sol', 'gpt-6.2-sol', 'gpt-6.3-astra']);
  assert.deepEqual(ledgerModelOptions(rows, { siteId: 1 }), ['deepseek-v4.1-flash']);
  assert.deepEqual(ledgerModelOptions(rows, { accountId: 1 }), ['deepseek-v4.1-flash']);
});

test('effective and weighted-effective prices use exact decimal strings, never float', () => {
  assert.equal(multiplyDecimalStrings('9.512178162476002684', '0.05'), '0.4756089081238001342');
  assert.equal(multiplyDecimalStrings('0.1', '0.2'), '0.02');
  assert.equal(multiplyDecimalStrings('-2', '0.5'), '-1');
  assert.equal(multiplyDecimalStrings('0', '0.05'), '0');
  assert.equal(multiplyDecimalStrings(null, '0.05'), null, 'unknown stays unknown');
  assert.equal(multiplyDecimalStrings('abc', '0.05'), null);
  assert.equal(subtractDecimalStrings('0.14', '0.12'), '0.02');
  assert.equal(subtractDecimalStrings('0.14', '0.14'), '0');
  assert.equal(subtractDecimalStrings('0.14', '0.1400001'), '-0.0000001');
  assert.equal(subtractDecimalStrings('1', '0.08'), '0.92');
  assert.equal(subtractDecimalStrings(null, '0.12'), null);

  assert.equal(classEffectivePrice(lane(), 'input'), '0.48', 'backend currentEffective wins');
  const noEffective = lane({ input: cls({ current: '8', currentEffective: null }) });
  assert.equal(classEffectivePrice(noEffective, 'input'), '0.48', 'derived only when current and rate are both known');
  assert.equal(classEffectivePrice(lane({ input: cls({ current: null }) }), 'input'), null);
  assert.equal(
    classEffectivePrice(lane({ input: cls({ current: '8', currentEffective: null }), rate: { current: null, min: null } }), 'input'),
    null,
  );

  assert.equal(classWeightedEffectivePrice(lane(), 'input'), '0.48');
  assert.equal(classWeightedEffectivePrice(lane({ input: cls({ weighted: '9.512178162476002684' }) }), 'input'), '0.57073068974856016104');
  assert.equal(classWeightedEffectivePrice(lane({ input: cls({ weighted: null }) }), 'input'), null);
});

test('display decimals round on strings and keep unknown as a dash', () => {
  assert.equal(formatMultiplier('0.12', 'en-US'), '0.12');
  assert.equal(formatMultiplier('0.5', 'en-US'), '0.50');
  assert.equal(formatMultiplier('1', 'en-US'), '1.00');
  assert.equal(formatMultiplier('0.119995963359854912', 'en-US'), '0.12');
  assert.equal(formatMultiplier('0.12345', 'en-US'), '0.1235');
  assert.equal(formatMultiplier('0.99999', 'en-US'), '1.00');
  assert.equal(formatMultiplier('1234.5', 'en-US'), '1,234.50');
  assert.equal(formatMultiplier(null, 'en-US'), DASH);
  assert.equal(formatMultiplier('', 'en-US'), DASH);

  assert.equal(signedMultiplierX('0.02', 'en-US'), '+0.02×');
  assert.equal(signedMultiplierX('0', 'en-US'), '0.00×');
  assert.equal(signedMultiplierX('-0.2', 'en-US'), '-0.20×');
  assert.equal(signedMultiplierX('-0.00001', 'en-US'), '0.00×');
  assert.equal(signedMultiplierX(null, 'en-US'), DASH);

  assert.equal(signedUsd('23.8709118639', 'en-US'), '+$23.87');
  assert.equal(signedUsd('0.04', 'en-US'), '+$0.04');
  assert.equal(signedUsd('-1.2', 'en-US'), '-$1.20');
  assert.equal(signedUsd('0', 'en-US'), '+$0.00');
  assert.equal(signedUsd(null, 'en-US'), DASH);
  // formatUsd truncates toward zero (never invents fractions); display stays consistent with the rest of the app.
  assert.equal(formatCostUsd('20.3759592048', 'en-US'), '$20.37');
  assert.equal(formatCostUsd('0.0000980877', 'en-US'), '$0.000098');
  assert.equal(formatCostUsd(null, 'en-US'), DASH);
  assert.equal(formatCostUsd('0', 'en-US'), '$0.00');
  assert.equal(formatPriceUsd('2', 'en-US'), '$2.00');
  assert.equal(formatPriceUsd('0.24', 'en-US'), '$0.24');
  assert.equal(formatPriceUsd(null, 'en-US'), DASH);
  assert.equal(formatPercentText('53.949378311602592418'), '53.9%');
  assert.equal(formatPercentText('-2.35'), '-2.4%');
  assert.equal(formatPercentText(null), DASH);
});

test('standard-price anchors match by model and upstream token and expose reasons only when unavailable', () => {
  const audit = [
    {
      model: 'gpt-6.3-astra',
      siteId: 3,
      accountId: 3,
      tokenId: 10,
      matchStatus: 'matched',
      classes: [
        { class: 'input', standardPrice: '8', discountedCurrent: '0.48', equivalentMultiplier: '0.06', weightedEquivalentMultiplier: '0.066', status: 'below', weightedStatus: 'below', reason: '' },
        { class: 'output', standardPrice: '40', discountedCurrent: '2.4', equivalentMultiplier: '0.06', weightedEquivalentMultiplier: null, status: 'below', weightedStatus: 'unavailable', weightedReason: 'upstream_weighted_missing' },
      ],
      inverted: false,
      weightedInverted: false,
      maxEquivalentMultiplier: '0.06',
      maxEquivalentClass: 'input',
    },
    {
      model: 'gpt-6.3-astra',
      siteId: 5,
      accountId: 5,
      tokenId: 18,
      matchStatus: 'matched',
      classes: [
        { class: 'input', standardPrice: '8', discountedCurrent: '0.8', equivalentMultiplier: '0.1', weightedEquivalentMultiplier: '0.12', status: 'below', weightedStatus: 'below' },
        { class: 'output', standardPrice: null, discountedCurrent: null, equivalentMultiplier: null, weightedEquivalentMultiplier: null, status: 'unavailable', reason: 'standard_price_missing', weightedStatus: 'unavailable', weightedReason: 'standard_price_missing' },
      ],
      inverted: false,
      weightedInverted: false,
      maxEquivalentMultiplier: '0.1',
      maxEquivalentClass: 'input',
    },
    {
      model: 'gpt-6.2-sol',
      tokenId: 10,
      matchStatus: 'not_found',
      classes: [
        { class: 'input', standardPrice: null, discountedCurrent: null, equivalentMultiplier: null, weightedEquivalentMultiplier: null, status: 'unavailable', reason: 'standard_not_found', weightedStatus: 'unavailable', weightedReason: 'standard_not_found' },
      ],
      inverted: false,
      weightedInverted: false,
      maxEquivalentMultiplier: null,
      maxEquivalentClass: '',
    },
  ];

  const row = matchAuditRow(audit, lane());
  assert.equal(row?.tokenId, 10);
  assert.equal(matchAuditRow(audit, lane({ siteId: 5, accountId: 5, tokenId: 18 }))?.tokenId, 18);
  assert.equal(matchAuditRow(audit, lane({ tokenId: 999 })), null, 'a lane without standard-check row is not given a fake anchor');
  assert.equal(matchAuditRow(audit, lane({ model: 'gpt-6.2-sol' }))?.tokenId, 10);
  assert.equal(auditClassOf(row, 'input')?.equivalentMultiplier, '0.06');
  assert.equal(auditClassOf(row, 'cacheRead'), null, 'missing class stays unknown');
  assert.equal(auditClassOf(null, 'input'), null);

  assert.equal(auditRowReason(matchAuditRow(audit, lane({ model: 'gpt-6.2-sol' }))), 'standard_not_found');
  assert.equal(auditRowReason(matchAuditRow(audit, lane({ tokenId: 18 }))), 'standard_price_missing');
  assert.equal(auditRowReason(null), 'standard_not_found');
  assert.equal(auditRowReason({ ...audit[0], matchStatus: 'ambiguous', classes: [] }), 'standard_ambiguous');
  assert.equal(auditRowReason({ ...audit[0], classes: [] }), 'standard_not_found');
});

test('downstream pairs join to ledger lanes by upstream token + eligible model', () => {
  const pairs = [
    pair(),
    pair({ id: '22|2', upstreamTokenId: 22, upstream: { ...pair().upstream, tokenId: 22, tokenName: '零安全垫' }, eligibleModels: ['gpt-5.6-sol'], evidence: 'none', status: 'unverified', inverted: false, zeroHeadroom: true, minHeadroom: null, nominalHeadroom: '0' }),
    pair({ id: '10|1', upstreamTokenId: 10, downstreamKeyId: 1, downstream: { keyId: 1, name: 'ds-0.1', prefix: 'sk-_aO3mfE', maxRate: '0.1', billingRate: '0.1' }, eligibleModels: ['deepseek-v4.1-flash'], evidence: 'none', inverted: false }),
  ];
  assert.deepEqual(pairsForLane(pairs, { model: 'gpt-6.3-astra', tokenId: 10 }).map((item) => item.id), ['10|2']);
  assert.deepEqual(pairsForLane(pairs, { model: 'gpt-6.2-sol', tokenId: 10 }).map((item) => item.id), ['10|2'], 'eligible models, not just the token, gate the join');
  assert.equal(pairForLane(pairs, { model: 'gpt-6.3-astra', tokenId: 22 }), null);
  assert.deepEqual(laneDownstreamNames(pairs, { model: 'gpt-6.3-astra', tokenId: 10 }), ['open-0.14']);
  assert.deepEqual(laneDownstreamNames(pairs, { model: 'deepseek-v4.1-flash', tokenId: 10 }), ['ds-0.1']);
  assert.deepEqual(laneDownstreamNames(pairs, { model: 'deepseek-v4.1-flash', tokenId: 22 }), []);
  // A token that is eligible for two keys lists both names.
  const both = [...pairs, pair({ id: '10|1', upstreamTokenId: 10, downstreamKeyId: 1, downstream: { keyId: 1, name: 'ds-0.1', maxRate: '0.1', billingRate: '0.1' } })];
  assert.deepEqual(laneDownstreamNames(both, { model: 'gpt-6.3-astra', tokenId: 10 }), ['open-0.14', 'ds-0.1']);
});

test('ledger lane status uses the lane model classes, not the pair-wide inverted flag', () => {
  const invertedPair = pair({
    inverted: true,
    status: 'inverted',
    invertedClasses: 3,
    weightedInvertedClasses: 3,
    classes: [
      { model: 'gpt-6.2-sol', class: 'input', equivalentMultiplier: '0.2', weightedEquivalentMultiplier: '0.2', status: 'inverted', weightedStatus: 'inverted' },
      { model: 'gpt-6.2-sol', class: 'output', equivalentMultiplier: '0.15', weightedEquivalentMultiplier: '0.15', status: 'inverted', weightedStatus: 'inverted' },
      { model: 'gpt-6.2-sol', class: 'cacheRead', equivalentMultiplier: '0.2', weightedEquivalentMultiplier: '0.2', status: 'inverted', weightedStatus: 'inverted' },
      { model: 'gpt-6.1-sol', class: 'input', equivalentMultiplier: '0.1', weightedEquivalentMultiplier: '0.1', status: 'below', weightedStatus: 'below' },
      { model: 'gpt-6.1-terra', class: 'input', equivalentMultiplier: '0.1', weightedEquivalentMultiplier: '0.1', status: 'below', weightedStatus: 'below' },
    ],
  });
  assert.equal(laneDownstreamVerdict(invertedPair, 'gpt-6.2-sol'), 'inverted');
  assert.equal(laneDownstreamVerdict(invertedPair, 'gpt-6.1-sol'), 'clear', 'same pair, but this model is below ×0.14');
  assert.equal(laneDownstreamVerdict(invertedPair, 'gpt-6.1-terra'), 'clear', 'same pair, but this model is below ×0.14');
  assert.equal(laneDownstreamVerdict(invertedPair, 'gpt-unpriced'), 'unverified', 'no classes for this model → unknown, never a pass');

  const weightedOnly = pair({
    classes: [
      { model: 'gpt-6.2-sol', class: 'input', equivalentMultiplier: '0.1', weightedEquivalentMultiplier: '0.2', status: 'below', weightedStatus: 'inverted' },
    ],
  });
  assert.equal(laneDownstreamVerdict(weightedOnly, 'gpt-6.2-sol'), 'inverted', 'weighted-only inversion still belongs to this lane');
  assert.equal(laneDownstreamVerdict(pair(), 'gpt-6.2-sol'), 'unverified', 'missing classes stay unknown');
});

test('ledger downstream summary counts, filters and evidence stay scoped to the lane model', () => {
  const inverted = pair({
    id: '10|3',
    downstreamKeyId: 3,
    downstream: { keyId: 3, name: 'invert-0.10', prefix: 'sk-inv', maxRate: '0.10', billingRate: '0.10' },
    classes: [
      { model: 'gpt-6.3-astra', class: 'input', equivalentMultiplier: '0.12', weightedEquivalentMultiplier: '0.12', status: 'inverted', weightedStatus: 'inverted' },
      { model: 'gpt-6.2-sol', class: 'input', equivalentMultiplier: '0.08', weightedEquivalentMultiplier: '0.08', status: 'below', weightedStatus: 'below' },
    ],
  });
  const clear = pair({
    id: '10|2',
    downstreamKeyId: 2,
    downstream: { keyId: 2, name: 'open-0.14', prefix: 'sk-open', maxRate: '0.14', billingRate: '0.14' },
    // The same pair is inverted for another model; this lane's verdict and headroom must
    // still come from gpt-6.3-astra classes only.
    inverted: true,
    classes: [
      { model: 'gpt-6.3-astra', class: 'input', equivalentMultiplier: '0.10', weightedEquivalentMultiplier: '0.12', status: 'below', weightedStatus: 'below' },
      { model: 'gpt-6.2-sol', class: 'input', equivalentMultiplier: '0.20', weightedEquivalentMultiplier: '0.20', status: 'inverted', weightedStatus: 'inverted' },
    ],
  });
  const unverified = pair({
    id: '10|4',
    downstreamKeyId: 4,
    downstream: { keyId: 4, name: 'new-0.20', prefix: 'sk-new', maxRate: '0.20', billingRate: '0.20' },
    classes: [
      { model: 'gpt-6.2-sol', class: 'input', equivalentMultiplier: '0.05', weightedEquivalentMultiplier: '0.05', status: 'below', weightedStatus: 'below' },
    ],
  });
  const lanePairs = [inverted, clear, unverified];

  assert.deepEqual(laneDownstreamCounts(lanePairs, 'gpt-6.3-astra'), { all: 3, inverted: 1, released: 0, clear: 1, unverified: 1 });
  assert.deepEqual(laneDownstreamCounts(lanePairs, 'gpt-6.2-sol'), { all: 3, inverted: 1, released: 0, clear: 2, unverified: 0 });
  assert.deepEqual(laneDownstreamCounts([], 'gpt-6.3-astra'), { all: 0, inverted: 0, released: 0, clear: 0, unverified: 0 });

  assert.deepEqual(filterLaneDownstreamPairs(lanePairs, 'gpt-6.3-astra', 'all', '').map((item) => item.id), ['10|3', '10|2', '10|4']);
  assert.deepEqual(filterLaneDownstreamPairs(lanePairs, 'gpt-6.3-astra', 'inverted', '').map((item) => item.id), ['10|3']);
  assert.deepEqual(filterLaneDownstreamPairs(lanePairs, 'gpt-6.3-astra', 'clear', '').map((item) => item.id), ['10|2']);
  assert.deepEqual(filterLaneDownstreamPairs(lanePairs, 'gpt-6.3-astra', 'unverified', '').map((item) => item.id), ['10|4']);
  assert.deepEqual(filterLaneDownstreamPairs(lanePairs, 'gpt-6.3-astra', 'all', '  OPEN  ').map((item) => item.id), ['10|2']);
  assert.deepEqual(filterLaneDownstreamPairs(lanePairs, 'gpt-6.3-astra', 'all', 'not-a-key').map((item) => item.id), []);

  assert.deepEqual(laneDownstreamEvidence(clear, 'gpt-6.3-astra'), { comparableClasses: 1, headroom: '0.02' });
  assert.deepEqual(laneDownstreamEvidence(inverted, 'gpt-6.3-astra'), { comparableClasses: 1, headroom: '-0.02' });
  assert.deepEqual(
    laneDownstreamEvidence(unverified, 'gpt-6.3-astra'),
    { comparableClasses: 0, headroom: null },
    'no comparable classes for this model → unknown, never pair.minHeadroom or 0',
  );
});

test('ledger downstream summary tone prioritizes inverted over unverified over clear', () => {
  assert.equal(laneDownstreamTone({ inverted: 2, unverified: 3 }), 'danger', 'any inverted pair wins');
  assert.equal(laneDownstreamTone({ inverted: 1, unverified: 0 }), 'danger');
  assert.equal(laneDownstreamTone({ inverted: 0, unverified: 2 }), 'warn', 'unverified is not a pass');
  assert.equal(laneDownstreamTone({ inverted: 0, unverified: 0 }), 'ok', 'fully verified and below caps');
});

test('downstream verdicts: unverified is neither pass nor inverted; zero headroom is called out', () => {
  const verified = pair();
  const zeroVerified = pair({ id: 'a', zeroHeadroom: true, minHeadroom: '0' });
  const inverted = pair({ id: 'b', inverted: true, status: 'inverted', invertedClasses: 2, weightedInvertedClasses: 1 });
  const unverified = pair({ id: 'c', evidence: 'none', status: 'unverified', inverted: false, minHeadroom: null, nominalHeadroom: '0', zeroHeadroom: true, actualCostUsd: null, downstreamRevenueUsd: null, modeledMarginUsd: null, modeledMarginPct: null, pricedModels: [], unpricedModels: ['gpt-6.3-astra', 'gpt-6.2-sol'] });
  const unverifiedPos = pair({ id: 'd', evidence: 'none', status: 'unverified', inverted: false, minHeadroom: null, nominalHeadroom: '0.08', zeroHeadroom: false });
  const pairs = [verified, zeroVerified, inverted, unverified, unverifiedPos];

  assert.equal(downstreamVerdict(verified), 'clear');
  assert.equal(downstreamVerdict(inverted), 'inverted');
  assert.equal(downstreamVerdict(unverified), 'unverified');
  assert.deepEqual(downstreamFilterCounts(pairs), { all: 5, inverted: 1, released: 0, clear: 2, unverified: 2 });

  assert.equal(pairHeadroomValue(verified), '0.02', 'verified pairs show measured minimum headroom');
  assert.equal(pairHeadroomValue(unverified), '0', 'unverified pairs only have a nominal headroom');
  assert.equal(pairHeadroomValue(unverifiedPos), '0.08');
  assert.equal(zeroHeadroomUnverifiedPairs(pairs), 1, 'only zero-headroom unverified pairs are counted');

  assert.deepEqual(filterDownstreamPairs(pairs, 'inverted', '').map((item) => item.id), ['b']);
  assert.deepEqual(filterDownstreamPairs(pairs, 'clear', '').map((item) => item.id), ['10|2', 'a']);
  assert.deepEqual(filterDownstreamPairs(pairs, 'unverified', '').map((item) => item.id), ['c', 'd']);
  assert.deepEqual(filterDownstreamPairs(pairs, 'all', 'open-0.14').map((item) => item.id), ['10|2', 'a', 'b', 'c', 'd']);
  assert.deepEqual(filterDownstreamPairs(pairs, 'all', 'gpt-6.2-sol').map((item) => item.id), ['10|2', 'a', 'b', 'c', 'd']);
  assert.deepEqual(filterDownstreamPairs(pairs, 'all', 'gpt-5.6-sol').map((item) => item.id), []);
  assert.deepEqual(filterDownstreamPairs(pairs, 'all', 'star 福利组 10').map((item) => item.id), ['10|2', 'a', 'b', 'c', 'd']);
  assert.deepEqual(filterDownstreamPairs(pairs, 'all', 'inverted', (item) => (item.inverted ? ['倒挂', 'inverted'] : [])).map((item) => item.id), ['b']);
  assert.deepEqual(filterDownstreamPairs(pairs, 'all', '倒挂', (item) => (item.inverted ? ['倒挂'] : [])).map((item) => item.id), ['b']);
});

test('records map downstream key ids without guessing, and scope lists keep exclude priority readable', () => {
  const lookup = downstreamKeyLookup([
    { id: 1, name: 'ds-0.1' },
    { id: 2, name: 'open-0.14' },
  ]);
  assert.equal(recordDownstreamKeyName(1, lookup), 'ds-0.1');
  assert.equal(recordDownstreamKeyName(2, lookup), 'open-0.14');
  assert.equal(recordDownstreamKeyName(99, lookup), DASH, 'unknown key id displays a dash, never a fabricated name');
  assert.equal(recordDownstreamKeyName(0, lookup), DASH);
  assert.equal(recordDownstreamKeyName(null, lookup), DASH);
  assert.equal(recordDownstreamKeyName(undefined, lookup), DASH);

  assert.deepEqual(scopeLists({ mode: 'allow', allow: ['gpt-*'], exclude: ['gpt-image-*'] }), { all: false, allow: ['gpt-*'], exclude: ['gpt-image-*'] });
  assert.deepEqual(scopeLists({ mode: 'all' }), { all: true, allow: [], exclude: [] });
  assert.deepEqual(scopeLists({ mode: 'allow', models: ['gpt-*'] }), { all: false, allow: ['gpt-*'], exclude: [] }, 'legacy models list is an allow list');
  assert.deepEqual(scopeLists({ mode: 'all', exclude: ['x'] }), { all: false, allow: [], exclude: ['x'] });
  assert.deepEqual(scopeLists(null), { all: true, allow: [], exclude: [] });
});

test('client-side pagination clamps pages and keeps the full-window totals intact', () => {
  const items = Array.from({ length: 24 }, (_, index) => index + 1);
  const second = paginateItems(items, 2, 6);
  assert.deepEqual(second.items, [7, 8, 9, 10, 11, 12]);
  assert.equal(second.page, 2);
  assert.equal(second.pageCount, 4);
  assert.equal(second.start, 7);
  assert.equal(second.end, 12);

  const last = paginateItems(items, 99, 6);
  assert.deepEqual(last.items, [19, 20, 21, 22, 23, 24], 'an out-of-range page clamps to the last page');
  assert.equal(last.page, 4);
  assert.equal(last.start, 19);
  assert.equal(last.end, 24);

  assert.deepEqual(paginateItems([], 1, 6), { items: [], page: 1, pageCount: 1, start: 0, end: 0 });
  assert.equal(paginateItems(items, Number.NaN, 6).page, 1);
  assert.equal(paginateItems(items, 1, 20).pageCount, 2);
  assert.equal(items.length, 24, 'pagination slices the client list without mutating the source');
});
