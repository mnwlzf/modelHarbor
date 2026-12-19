import assert from 'node:assert/strict';
import test from 'node:test';
import { costScopeParams, costSourceRows, resolveCostScope } from '../src/features/cost/cost-scope.ts';
import type { ConsumptionReport, KeySourcesSite } from '../src/api/types.ts';
import { resolveReportRange } from '../src/features/cost/report-range.ts';

test('cost defaults to one business day without changing other report defaults or explicit windows', () => {
  const today = '2026-12-19';
  assert.deepEqual(resolveReportRange(null, null, null, today, 'today'), {
    start: today, end: today, days: 1, preset: 'today', violations: [],
  });
  assert.equal(resolveReportRange('30d', null, null, today, 'today').days, 30);
  assert.equal(resolveReportRange(null, null, null, today).days, 7);
});

test('same-name sources resolve by ID, and returning to site clears child filters', () => {
  const sites = [1, 2].map((id) => ({ id, name: 'Site', enabled: true, platform: 'sub2api', accounts: [{
    id: id * 10, name: 'Main', enabled: true, tokens: [{ id: id * 100, name: 'Default', enabled: true,
      hasKey: true, modelCount: 1, windowRate: null, windowRateSource: '' }],
  }] }));
  assert.deepEqual(resolveCostScope({ tokenId: 200 }, sites), { siteId: 2, accountId: 20, tokenId: 200 });
  assert.deepEqual(costScopeParams({ siteId: 2 }), { SiteId: '2', AccountId: undefined, TokenId: undefined, Tab: undefined });
});

test('full source list keeps ranked historical rows and unbilled catalog rows navigable', () => {
  const sites: KeySourcesSite[] = [1, 2].map((id) => ({ id, name: 'Site', enabled: true, platform: 'sub2api', accounts: [] }));
  const historical = { id: 3, siteId: 3, name: 'Historical', combinedActualUsd: '1.234567' };
  const report = { sites: [historical] } as ConsumptionReport;
  const { level, rows } = costSourceRows({}, sites, report);
  assert.equal(level, 'sites');
  assert.deepEqual(rows.map(({ scope, totals }) => [scope, totals?.combinedActualUsd]), [
    [{ siteId: 3 }, '1.234567'], [{ siteId: 1 }, undefined], [{ siteId: 2 }, undefined],
  ]);
  assert.deepEqual(costScopeParams({ siteId: 2, accountId: 20, tokenId: 200 }, 'records'), {
    SiteId: '2', AccountId: '20', TokenId: '200', Tab: 'records',
  });
});
