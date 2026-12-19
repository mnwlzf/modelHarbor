import type { ConsumptionGroup, ConsumptionReport, KeySourcesSite } from '../../api/types.ts';
import type { ReportFilters } from './report-range.ts';

export type CostScope = Pick<ReportFilters, 'siteId' | 'accountId' | 'tokenId'>;

// FR-UI-016: legacy links may contain only a child ID. Resolve its parents by ID,
// using historical report groups when a source is no longer configured.
export function resolveCostScope(filters: CostScope, sites: KeySourcesSite[], report?: ConsumptionReport): CostScope {
  const { siteId, accountId, tokenId } = filters;
  if (tokenId !== undefined) {
    for (const site of sites) {
      const account = site.accounts.find((item) => item.tokens.some((token) => token.id === tokenId));
      if (account) return { siteId: siteId ?? site.id, accountId: accountId ?? account.id, tokenId };
    }
    const group = report?.tokens.find((item) => item.tokenId === tokenId);
    return { siteId: siteId ?? (group?.siteId || undefined), accountId: accountId ?? (group?.accountId || undefined), tokenId };
  }
  if (accountId !== undefined) {
    const parent = sites.find((site) => site.accounts.some((item) => item.id === accountId));
    const group = report?.accounts.find((item) => item.accountId === accountId);
    return { siteId: siteId ?? parent?.id ?? (group?.siteId || undefined), accountId };
  }
  return { siteId };
}

export function costScopeParams(scope: CostScope, tab?: 'records') {
  return {
    SiteId: scope.siteId?.toString(), AccountId: scope.accountId?.toString(), TokenId: scope.tokenId?.toString(),
    Tab: tab,
  };
}

// FR-UI-016: keep the report's order and historical sources; append catalog-only
// entities so a missing bill never hides a drill-down target or implies zero spend.
export function costSourceRows(scope: CostScope, sites: KeySourcesSite[], report?: ConsumptionReport) {
  const { siteId, accountId } = scope;
  const level: 'sites' | 'accounts' | 'tokens' = scope.tokenId !== undefined || accountId !== undefined
    ? 'tokens' : siteId !== undefined ? 'accounts' : 'sites';
  const site = sites.find((item) => item.id === siteId);
  const account = site?.accounts.find((item) => item.id === accountId);
  const catalog = level === 'tokens' ? account?.tokens : level === 'accounts' ? site?.accounts : sites;
  const target = (id: number): CostScope => level === 'tokens' ? { siteId, accountId, tokenId: id }
    : level === 'accounts' ? { siteId, accountId: id } : { siteId: id };
  const rows = new Map<number, { id: number; name: string; scope: CostScope; totals?: ConsumptionGroup }>();
  for (const group of report?.[level] ?? []) {
    if (group.id <= 0) continue;
    const next = target(group.id);
    const rowScope = level === 'sites' ? next : {
      ...next, siteId: group.siteId || siteId,
      ...(level === 'tokens' ? { accountId: group.accountId || accountId } : {}),
    };
    rows.set(group.id, { id: group.id, name: group.name, scope: rowScope, totals: group });
  }
  for (const { id, name } of catalog ?? []) {
    if (!rows.has(id)) rows.set(id, { id, name, scope: target(id) });
  }
  return { level, rows: [...rows.values()] };
}
