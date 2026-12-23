import type { ProfitLedgerKey, ProfitMarginReport, ProfitRules } from '@/api/types';
import {
  ZERO, decAdd, decCmp, decSub, parseDec, percentage, type Dec,
} from './profit-decimal.ts';

// FR-BILL-044: 草稿口径的实时重算。所有金额叠加用 BigInt 十进制，
// 未知（null）永远保持未知；排除规则只重算收入，不减少已确认成本。

export interface EvidenceCounts {
  confirmed: number;
  pending: number;
  unmatchable: number;
  otherUnknown: number;
  unseeded: number;
  notApplicable: number;
  total: number;
  unknown: number;
}

interface Accumulator {
  value: Dec;
  unknown: boolean;
}

function acc(unknown = false): Accumulator {
  return { value: ZERO, unknown };
}

function add(accValue: Accumulator, raw: string | null | undefined): void {
  if (raw === null || raw === undefined) {
    accValue.unknown = true;
    return;
  }
  const value = parseDec(raw);
  if (value === null) {
    accValue.unknown = true;
    return;
  }
  accValue.value = decAdd(accValue.value, value);
}

function known(accValue: Accumulator): Dec | null {
  return accValue.unknown ? null : accValue.value;
}

export function userPairKey(groupId: string, userId: string): string {
  return `${groupId}:${userId}`;
}

export interface PageSlice<T> {
  items: T[];
  page: number;
  pages: number;
  pageSize: number;
  total: number;
  /** 1-based inclusive range; both 0 when there are no rows. */
  from: number;
  to: number;
}

// FR-UI-035: Key 台账与贡献明细的前端分页。页码越界自动钳制到有效范围，
// 不丢行、不重复行；空集合仍返回第 1 页与 total=0。
export function paginate<T>(rows: readonly T[], requestedPage: number, pageSize: number): PageSlice<T> {
  if (!Number.isInteger(pageSize) || pageSize < 1) throw new Error('invalid page size');
  const total = rows.length;
  const pages = Math.max(1, Math.ceil(total / pageSize));
  const numeric = Number.isFinite(requestedPage) ? Math.trunc(requestedPage) : 1;
  const page = Math.min(pages, Math.max(1, numeric));
  const start = (page - 1) * pageSize;
  const items = rows.slice(start, start + pageSize);
  return { items, page, pages, pageSize, total, from: items.length ? start + 1 : 0, to: items.length ? start + items.length : 0 };
}

function hasUserRule(rules: ProfitRules, groupId: string, userId: string): boolean {
  return rules.excludedUsers.some((row) => row.groupId === groupId && row.userId === userId);
}

function groupIncluded(rules: ProfitRules, groupId: string): boolean {
  return rules.groupIds.includes(groupId) && !rules.excludedGroupIds.includes(groupId);
}

export interface RevenueRowScope {
  inGroup: boolean;
  userOut: boolean;
  included: boolean;
  frozen: boolean;
}

// FR-BILL-048: 已封存业务日的收入行带有归档当时固化的 scopeState，优先于当前规则与
// 前端草稿；实时行没有 scopeState，仍按当前生效规则即时判定。
export function revenueRowScope(
  row: Pick<ProfitMarginReport['revenueRows'][number], 'groupId' | 'userId' | 'scopeState'>,
  rules: ProfitRules,
): RevenueRowScope {
  if (row.scopeState === 'excluded_group') return { inGroup: false, userOut: false, included: false, frozen: true };
  if (row.scopeState === 'excluded_user') return { inGroup: true, userOut: true, included: false, frozen: true };
  if (row.scopeState === 'included') return { inGroup: true, userOut: false, included: true, frozen: true };
  const inGroup = groupIncluded(rules, row.groupId);
  const userOut = inGroup && hasUserRule(rules, row.groupId, row.userId);
  return { inGroup, userOut, included: inGroup && !userOut, frozen: false };
}

export function modelKey(model: string): string {
  return model.trim().toLowerCase();
}

export interface KeyMetrics {
  key: ProfitLedgerKey;
  mapped: boolean;
  revenue: Dec | null;
  rawRevenue: Dec | null;
  excluded: Dec | null;
  excludedByGroup: Dec | null;
  excludedByUser: Dec | null;
  requests: number;
  users: number;
  groups: number;
  cost: Dec;
  margin: Dec | null;
  rate: number | null;
  evidence: EvidenceCounts;
}

export interface ModelMetrics {
  id: string;
  model: string;
  revenue: Dec | null;
  requests: number;
  cost: Dec | null;
  margin: Dec | null;
  rate: number | null;
  evidence: EvidenceCounts;
}

export type UserState = 'in' | 'user-out' | 'group-out';

export interface UserMetrics {
  groupId: string;
  userId: string;
  groupName: string;
  requests: number;
  models: number;
  amount: Dec | null;
  state: UserState;
  keyIds: string[];
  /** FR-BILL-048: 该用户在当前窗口中只有已封存的收入行；排除状态已固化，不参与 What-if 草稿。 */
  frozenOnly: boolean;
}

export interface SiteMetrics {
  siteId: string;
  siteName: string;
  cost: Dec;
  count: number;
}

export interface MarginMetrics {
  revenue: Dec | null;
  excluded: Dec | null;
  excludedByGroup: Dec | null;
  excludedByUser: Dec | null;
  requestCost: Dec;
  probeCost: Dec;
  cost: Dec;
  margin: Dec | null;
  requests: number;
  headerMargin: Dec | null;
  keys: KeyMetrics[];
  modelsAll: ModelMetrics[];
  modelsByKey: Record<string, ModelMetrics[]>;
  usersAll: UserMetrics[];
  usersByKey: Record<string, UserMetrics[]>;
  sites: SiteMetrics[];
  evidence: {
    request: EvidenceCounts;
    probeConfirmed: number;
    probeUnpriced: number;
    confirmed: number;
    unknown: number;
    explicitZero: number;
    billable: number;
    covered: number;
    coverage: number | null;
  };
  unmappedKey: boolean;
}

function emptyEvidence(): EvidenceCounts {
  return { confirmed: 0, pending: 0, unmatchable: 0, otherUnknown: 0, unseeded: 0, notApplicable: 0, total: 0, unknown: 0 };
}

function addEvidence(counts: EvidenceCounts, row: ProfitMarginReport['costs'][number]): void {
  const n = Number(row.count) || 0;
  counts.total += n;
  switch (row.status) {
    case 'confirmed': counts.confirmed += n; break;
    case 'pending': counts.pending += n; break;
    case 'unmatchable': counts.unmatchable += n; break;
    case 'other_unknown': counts.otherUnknown += n; break;
    case 'unseeded': counts.unseeded += n; break;
    case 'not_applicable': counts.notApplicable += n; break;
    default: counts.otherUnknown += n;
  }
  counts.unknown = counts.pending + counts.unmatchable + counts.otherUnknown + counts.unseeded;
}

function addCost(amount: Accumulator, row: ProfitMarginReport['costs'][number]): void {
  if (row.status !== 'confirmed') return;
  const value = parseDec(row.confirmedUsd);
  if (value === null) return;
  amount.value = decAdd(amount.value, value);
}

interface ModelBucket {
  model: string;
  revenue: Accumulator;
  requests: number;
  cost: Accumulator;
  evidence: EvidenceCounts;
}

function modelList(buckets: Map<string, ModelBucket>, revenueKnown: boolean): ModelMetrics[] {
  return [...buckets.entries()].map(([id, bucket]) => {
    const revenue = revenueKnown ? known(bucket.revenue) : null;
    const cost = bucket.evidence.total > 0 ? bucket.cost.value : (revenueKnown && bucket.revenue.value.raw === 0n ? ZERO : null);
    let margin: Dec | null = null;
    let rate: number | null = null;
    if (revenue !== null && cost !== null) {
      margin = decSub(revenue, cost);
      rate = percentage(margin, revenue);
    }
    return { id, model: bucket.model || id, revenue: revenueKnown ? revenue : null, requests: bucket.requests, cost, margin, rate, evidence: { ...bucket.evidence } };
  });
}

function bucketOf(map: Map<string, ModelBucket>, rawModel: string): ModelBucket {
  const id = modelKey(rawModel);
  let bucket = map.get(id);
  if (!bucket) {
    bucket = { model: rawModel.trim() || id, revenue: acc(), requests: 0, cost: acc(), evidence: emptyEvidence() };
    map.set(id, bucket);
  }
  return bucket;
}

function aggregateUsers(rows: ProfitMarginReport['revenueRows'], rules: ProfitRules): UserMetrics[] {
  const map = new Map<string, {
    groupId: string; userId: string; groupName: string; models: Set<string>; requests: number; amount: Accumulator; keyIds: Set<string>;
    hasLive: boolean; liveInGroup: boolean; liveUserOut: boolean; anyIncluded: boolean; anyUserOut: boolean;
  }>();
  for (const row of rows) {
    const id = userPairKey(row.groupId, row.userId);
    let entry = map.get(id);
    if (!entry) {
      entry = {
        groupId: row.groupId, userId: row.userId, groupName: row.groupName, models: new Set(), requests: 0, amount: acc(), keyIds: new Set(),
        hasLive: false, liveInGroup: false, liveUserOut: false, anyIncluded: false, anyUserOut: false,
      };
      map.set(id, entry);
    }
    const scope = revenueRowScope(row, rules);
    if (!scope.frozen) {
      entry.hasLive = true;
      entry.liveInGroup = scope.inGroup;
      entry.liveUserOut = scope.userOut;
    }
    if (scope.included) entry.anyIncluded = true;
    if (scope.userOut) entry.anyUserOut = true;
    entry.models.add(modelKey(row.model));
    entry.requests += Number(row.requests) || 0;
    add(entry.amount, row.amountUsd);
    if (row.keyId) entry.keyIds.add(row.keyId);
    if (!entry.groupName && row.groupName) entry.groupName = row.groupName;
  }
  return [...map.values()].map((entry) => {
    // 有实时行时状态取当前口径（What-if 只影响实时行）；纯存档行沿用归档时固化状态。
    const state: UserState = entry.hasLive
      ? (!entry.liveInGroup ? 'group-out' : entry.liveUserOut ? 'user-out' : 'in')
      : (entry.anyIncluded ? 'in' : entry.anyUserOut ? 'user-out' : 'group-out');
    return {
      groupId: entry.groupId, userId: entry.userId, groupName: entry.groupName, requests: entry.requests,
      models: entry.models.size, amount: known(entry.amount), state, keyIds: [...entry.keyIds],
      frozenOnly: !entry.hasLive,
    };
  });
}

export function computeMarginMetrics(report: ProfitMarginReport, rules: ProfitRules): MarginMetrics {
  const totalRevenue = acc();
  const excluded = acc();
  const excludedByGroup = acc();
  const excludedByUser = acc();
  let includedRequests = 0;

  const requestCost = acc();
  const probeCost = acc();
  add(probeCost, report.probes.confirmedUsd);
  const requestEvidence = emptyEvidence();
  for (const row of report.costs) {
    addCost(requestCost, row);
    addEvidence(requestEvidence, row);
  }

  const keyStats = new Map<string, {
    revenue: Accumulator; rawRevenue: Accumulator; excluded: Accumulator; excludedByGroup: Accumulator; excludedByUser: Accumulator;
    requests: number; users: Set<string>; groups: Set<string>; cost: Accumulator; evidence: EvidenceCounts;
  }>();
  for (const key of report.keys) {
    const mapped = key.accounts.length > 0;
    keyStats.set(key.keyId, {
      revenue: acc(!mapped), rawRevenue: acc(!mapped), excluded: acc(!mapped), excludedByGroup: acc(!mapped), excludedByUser: acc(!mapped),
      requests: 0, users: new Set(), groups: new Set(), cost: acc(), evidence: emptyEvidence(),
    });
  }
  for (const row of report.costs) {
    if (row.status === 'confirmed') {
      const value = parseDec(row.confirmedUsd);
      const stat = keyStats.get(row.keyId);
      if (stat && value !== null) {
        stat.cost.value = decAdd(stat.cost.value, value);
      }
    }
    const stat = keyStats.get(row.keyId);
    if (stat) addEvidence(stat.evidence, row);
  }

  for (const row of report.revenueRows) {
    const scope = revenueRowScope(row, rules);
    const inGroup = scope.inGroup;
    const userOut = scope.userOut;
    const stat = keyStats.get(row.keyId);
    if (stat) add(stat.rawRevenue, row.amountUsd);
    if (!inGroup) {
      add(excludedByGroup, row.amountUsd);
      add(excluded, row.amountUsd);
      if (stat) { add(stat.excludedByGroup, row.amountUsd); add(stat.excluded, row.amountUsd); }
      continue;
    }
    if (userOut) {
      add(excludedByUser, row.amountUsd);
      add(excluded, row.amountUsd);
      if (stat) { add(stat.excludedByUser, row.amountUsd); add(stat.excluded, row.amountUsd); }
      continue;
    }
    add(totalRevenue, row.amountUsd);
    const n = Number(row.requests) || 0;
    includedRequests += n;
    if (stat) {
      add(stat.revenue, row.amountUsd);
      stat.requests += n;
      stat.users.add(row.userId);
      stat.groups.add(row.groupId);
    }
  }

  const revenue = known(totalRevenue);
  const requestCostValue = requestCost.value;
  const probeCostValue = probeCost.value;
  const cost = decAdd(requestCostValue, probeCostValue);
  const margin = revenue === null ? null : decSub(revenue, cost);

  const keys: KeyMetrics[] = report.keys.map((key) => {
    const stat = keyStats.get(key.keyId)!;
    const keyRevenue = known(stat.revenue);
    const keyMargin = keyRevenue === null ? null : decSub(keyRevenue, stat.cost.value);
    return {
      key, mapped: key.accounts.length > 0, revenue: keyRevenue, rawRevenue: known(stat.rawRevenue),
      excluded: known(stat.excluded), excludedByGroup: known(stat.excludedByGroup), excludedByUser: known(stat.excludedByUser),
      requests: stat.requests, users: stat.users.size, groups: stat.groups.size, cost: stat.cost.value, margin: keyMargin,
      rate: percentage(keyMargin, keyRevenue), evidence: { ...stat.evidence },
    };
  });

  // 模型矩阵：全部 Key 视角包含所有本地上游成本行（含未映射 Key 的直接实扣）；
  // 指定 Key 视角只看该 Key 的实收与直接实扣。探测实计不摊派给任何模型。
  const allBuckets = new Map<string, ModelBucket>();
  for (const row of report.revenueRows) {
    if (!revenueRowScope(row, rules).included) continue;
    const bucket = bucketOf(allBuckets, row.model);
    add(bucket.revenue, row.amountUsd);
    bucket.requests += Number(row.requests) || 0;
  }
  for (const row of report.costs) {
    const bucket = bucketOf(allBuckets, row.model || row.keyId);
    addCost(bucket.cost, row);
    addEvidence(bucket.evidence, row);
  }
  const modelsByKey: Record<string, ModelMetrics[]> = {};
  for (const key of report.keys) {
    const buckets = new Map<string, ModelBucket>();
    const mapped = key.accounts.length > 0;
    for (const row of report.revenueRows) {
      if (row.keyId !== key.keyId) continue;
      if (!revenueRowScope(row, rules).included) continue;
      const bucket = bucketOf(buckets, row.model);
      add(bucket.revenue, row.amountUsd);
      bucket.requests += Number(row.requests) || 0;
    }
    for (const row of report.costs) {
      if (row.keyId !== key.keyId) continue;
      const bucket = bucketOf(buckets, row.model || row.keyId);
      addCost(bucket.cost, row);
      addEvidence(bucket.evidence, row);
    }
    for (const bucket of buckets.values()) {
      if (!mapped) bucket.revenue.unknown = true;
    }
    modelsByKey[key.keyId] = modelList(buckets, mapped);
  }
  const modelsAll = modelList(allBuckets, true);

  const usersAll = aggregateUsers(report.revenueRows, rules);
  const usersByKey: Record<string, UserMetrics[]> = {};
  for (const key of report.keys) {
    usersByKey[key.keyId] = aggregateUsers(report.revenueRows.filter((row) => row.keyId === key.keyId), rules);
  }

  const siteMap = new Map<string, SiteMetrics>();
  const addSite = (siteId: string, siteName: string, text: string | null | undefined, count: number) => {
    const id = siteId || 'unknown';
    let site = siteMap.get(id);
    if (!site) {
      site = { siteId: id, siteName: siteName || '', cost: ZERO, count: 0 };
      siteMap.set(id, site);
    }
    if (siteName) site.siteName = siteName;
    const value = parseDec(text);
    if (value !== null) site.cost = decAdd(site.cost, value);
    site.count += Number(count) || 0;
  };
  for (const row of report.costs) {
    if (row.status === 'confirmed') addSite(row.siteId, row.siteName, row.confirmedUsd, row.count);
  }
  for (const site of report.probes.sites) addSite(site.siteId, site.siteName, site.confirmedUsd, site.count);
  const sites = [...siteMap.values()].sort((a, b) => {
    const diff = decCmp(b.cost, a.cost);
    return diff !== 0 ? diff : a.siteName.localeCompare(b.siteName);
  });

  const confirmed = requestEvidence.confirmed + report.probes.confirmedCount;
  const explicitZero = requestEvidence.notApplicable;
  const unknown = requestEvidence.unknown + report.probes.unpricedCount;
  const billable = confirmed + unknown;
  return {
    revenue, excluded: known(excluded), excludedByGroup: known(excludedByGroup), excludedByUser: known(excludedByUser),
    requestCost: requestCostValue, probeCost: probeCostValue, cost, margin, requests: includedRequests,
    headerMargin: parseDec(report.totals.confirmedMarginUsd),
    keys, modelsAll, modelsByKey, usersAll, usersByKey, sites,
    evidence: {
      request: requestEvidence, probeConfirmed: report.probes.confirmedCount, probeUnpriced: report.probes.unpricedCount,
      confirmed, unknown, explicitZero, billable, covered: confirmed, coverage: billable > 0 ? (confirmed / billable) * 100 : null,
    },
    unmappedKey: report.keys.some((key) => key.accounts.length === 0),
  };
}
