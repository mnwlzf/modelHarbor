// API contracts mirrored from internal/httpapi and internal/domain.
// Every field here is consumed by a page; keep this file free of UI concerns.

export interface SiteOptions {
  customHeaders?: Record<string, string>;
  paramOverride?: Record<string, unknown>;
  globalWeight?: number;
}

export interface Site {
  id: number;
  name: string;
  platform: string;
  baseUrl: string;
  enabled: boolean;
  options?: SiteOptions;
  createdAt: string;
  accounts?: number;
  // FR-UI-012: site-level upstream amounts aggregated by GET /sites from the account
  // management snapshots. Decimal strings (never floats); null/absent = unknown.
  balance?: string | null;
  todayCost?: string | null;
  snapshotSyncedAt?: string | null;
}

export interface Account {
  id: number;
  siteId: number;
  name: string;
  enabled: boolean;
  createdAt: string;
  siteName?: string;
  // M4 management surface (docs/plan-m4.md §3/§7): read-only epoch and credential flag.
  managementEpoch?: number;
  hasManagementCredential?: boolean;
  // Account-level upstream amounts from GET /sites/{id}/accounts (decimal strings,
  // never floats). Absent or null means unknown and must be shown as a dash.
  balance?: string | null;
  todayCost?: string | null;
  costSyncedAt?: string | null;
}

export interface UpstreamToken {
  id: number;
  accountId: number;
  name: string;
  enabled: boolean;
  isDefault: boolean;
  createdAt: string;
  accountName?: string;
  siteId?: number;
  siteName?: string;
  platform?: string;
  // M4: upstream key binding and snapshot-derived read-only fields (never fetched online).
  upstreamId?: number;
  upstreamStatus?: string;
  upstreamExpiresAt?: string;
  quota?: number | null;
  quotaUsed?: number | null;
  groupId?: number | null;
  groupName?: string;
  // FR-UP-043: groupId still points at a group the snapshot no longer lists.
  groupDeleted?: boolean;
  groupRate?: number | null;
  upstreamSyncedAt?: string;
}

export interface TokenModel {
  tokenId: number;
  name: string;
  enabled: boolean;
  available: boolean;
  updatedAt: string;
}

export interface TokenGatewaySettings {
  billingMode: string;
  billingValidUntil?: string;
  concurrency: number;
  rpmLimit: number;
  manualRate?: number;
  // M4 management fields (docs/plan-m4.md §3): billingSource/groupId/groupRate/effectiveRate/
  // snapshotRate persist; logRate* are transient fill-ins; windowRate/windowRateSource are
  // read-only computed values on GET (plan §7).
  billingSource?: string;
  groupId?: string;
  groupRate?: number | null;
  effectiveRate?: number | null;
  snapshotRate?: number | null;
  logRate?: number | null;
  logRateAt?: string;
  logRateMatchedAt?: string;
  maxAccountInflight?: number;
  windowRate?: number | null;
  windowRateSource?: string;
}

export interface ProbeTarget {
  model: string;
  protocols: string[];
}

export interface ProbeTargetsResponse {
  protocols: string[];
  targets: ProbeTarget[];
  total: number;
}

export interface SyncJob {
  tokenId: number;
  version: number;
  nextRefresh: string | null;
  lastRefresh: string | null;
  lastError?: string;
}

export interface SyncResult {
  tokenId: number;
  tokenName: string;
  accountId: number;
  accountName: string;
  siteId: number;
  siteName: string;
  models: number;
  error?: string;
}

// M4: management snapshot sync result per account (docs/plan-m4.md §6.2/§7).
export interface ManagementSyncResult {
  accountId: number;
  name: string;
  ok: boolean;
  error?: string;
  billingConfirmed: number;
  billingFailed: number;
  importedTokens: number;
  snapshotSyncedAt?: string;
}

export interface SyncResponse {
  results: SyncResult[];
  total: number;
  failed: number;
  // M4: account-level management sync summary. `failed` above keeps counting failed catalog
  // refreshes; account failures are derived from `management` (or accounts - synced).
  accounts?: number;
  synced?: number;
  management?: ManagementSyncResult[];
  warning?: string;
  billingConfirmed?: number;
  billingFailed?: number;
  importedTokens?: number;
  snapshotSyncedAt?: string;
}

// M4: management snapshot job row returned by GET /sync-jobs (plan §7).
export interface ManagementSyncJob {
  accountId: number;
  name: string;
  lastAttemptAt?: string | null;
  nextAttemptAt?: string | null;
  expiresAt?: string | null;
  lastError?: string;
  intervalMinutes: number;
  syncedAt?: string | null;
}

export interface SyncJobsResponse {
  jobs: SyncJob[];
  total: number;
  management?: ManagementSyncJob[];
  managementTotal?: number;
}

// ---------------------------------------------------------------------------
// M4 management surface (docs/plan-m4.md §3/§7, internal/domain/management.go).
// Upstream values are float64 + null (unknown is never 0); credentials never
// appear in any response type here.
// ---------------------------------------------------------------------------

export interface ManagementSettings {
  intervalMinutes: number;
  notes?: string;
}

export interface ManagementProfile {
  id: number;
  username: string;
  balance: number | null;
  frozenBalance: number | null;
  concurrency: number | null;
  rpmLimit: number | null;
  status: string;
  allowedGroups?: number[];
}

export interface ManagementGroup {
  id: number;
  name: string;
  platform: string;
  status: string;
  subscriptionType: string;
  rate: number | null;
  userRate: number | null;
  peakEnabled: boolean;
  peakStart: string;
  peakEnd: string;
  peakRate: number | null;
  rpmLimit: number | null;
}

export interface ManagementUsage {
  timezone: string;
  todayActualCost: number | null;
  totalActualCost: number | null;
  todayOriginalCost: number | null;
  totalOriginalCost: number | null;
  todayRequests: number | null;
  totalRequests: number | null;
  todayTokens: number | null;
  totalTokens: number | null;
}

export interface ManagementKey {
  id: number;
  name: string;
  groupId: number | null;
  status: string;
  quota: number | null;
  quotaUsed: number | null;
  expiresAt: string;
  ipWhitelist?: string[];
  ipBlacklist?: string[];
  rateLimit5h?: number | null;
  rateLimit1d?: number | null;
  rateLimit7d?: number | null;
  localTokenId: number;
}

export interface ManagementSnapshot {
  profile: ManagementProfile;
  groups: ManagementGroup[];
  keys: ManagementKey[];
  usage: ManagementUsage;
  syncedAt: string;
  source: string;
}

export interface ManagementState {
  settings: ManagementSettings;
  snapshot: ManagementSnapshot | null;
  lastAttemptAt: string;
  lastError: string;
  // Computed by GET/PUT /accounts/{id}/management when derivable (plan §7).
  snapshotExpiresAt?: string | null;
  nextAttemptAt?: string | null;
}

export interface SessionLifecycle {
  refreshRecoveryRequired: boolean;
  lastRefreshAt?: string;
  lastRefreshAttemptAt?: string;
  lastRefreshError?: string;
  refreshRetryAt?: number | null;
  refreshFailCount: number;
  accessState: string;
}

// GET/PUT /accounts/{id}/session and POST .../session/refresh (no refresh token echoed).
export interface AccountSession extends SessionLifecycle {
  hasRefreshToken: boolean;
  tokenExpiresAt?: number | null;
  upstreamUserId?: number | null;
  managementEpoch: number;
  status: string;
  statusMessage: string;
}

export interface SessionVerifyResult {
  id: number;
  username: string;
  balance: number | null;
  status: string;
}

export interface ConnectAccountInput {
  name?: string;
  accessToken: string;
  refreshToken?: string;
  tokenExpiresAt?: number;
  skipModelFetch?: boolean;
}

export interface ConnectAccountResult {
  id: number;
  initialized: boolean;
  sessionStatus?: string;
  sessionMessage?: string;
  message?: string;
  modelInitialization?: string;
  warning?: string;
}

export interface UpdateSessionInput {
  refreshToken?: string;
  tokenExpiresAt?: number;
  clearRefreshToken?: boolean;
}

export interface CredentialUpdateInput {
  accessToken: string;
  refreshToken?: string;
  tokenExpiresAt?: number;
  name?: string;
}

export type RefreshTokenOutcome = 'stored' | 'cleared' | 'unchanged';

export interface CredentialUpdateResult {
  ok: boolean;
  refreshToken?: RefreshTokenOutcome;
}

export interface KeyGroupInfo {
  groupId: number;
  name: string;
  platform: string;
  status: string;
  rate: number | null;
  subscriptionType: string;
  keyCount: number;
}

export interface KeyGroupsResponse {
  groups: KeyGroupInfo[];
  requiresSync: boolean;
  syncedAt?: string;
}

export interface BulkCreateKeysInput {
  groupIds?: number[];
  createMissing?: boolean;
  namePrefix?: string;
}

export interface BulkCreateKeysResult {
  created: Array<{ groupId: number; groupName: string; upstreamId: number }>;
  failed: Array<{ groupName: string; reason: string }>;
  skipped: string[];
  enabledLocal: number;
  syncWarning?: string;
}

export interface TokenUpdateInput {
  name?: string;
  credential?: string;
  enabled?: boolean;
  quota?: number;
  // Empty string clears the upstream expiry (plan §4 UpdateSub2APIKey).
  expiresAt?: string;
}

export interface TokenUpdateResult {
  token: UpstreamToken;
  upstreamSynced?: boolean;
  // True when the request only changed local fields (key enabled/disabled, or
  // changes to an unbound key); no upstream write was attempted.
  localOnly?: boolean;
  message?: string;
}

export interface ModelScope {
  mode: 'all' | 'allow' | string;
  allow?: string[];
  exclude?: string[];
}

export interface SourceRules {
  site?: string[];
  account?: string[];
  token?: string[];
}

// FR-DK-038 / FR-BILL-049：倒挂保护记录，随 Key 策略返回，由服务端自动巡检测维护。
export interface InversionBlock {
  tokenId: number;
  model: string;
  state?: 'blocked' | 'released' | string;
  source?: 'auto' | 'manual' | string;
  until: string;
  // 恢复放行后的新证据水位（observing/released 内部状态，前端不展示）。
  observeAfter?: string;
  updatedAt?: string;
}

export interface KeyPolicy {
  id?: number;
  name: string;
  prefix?: string;
  enabled: boolean;
  revoked?: boolean;
  expiresAt?: string;
  siteIds?: number[];
  accountIds?: number[];
  tokenIds?: number[];
  sourceRules?: SourceRules;
  models?: string[];
  scope?: ModelScope;
  minRate?: number;
  maxRate?: number;
  maxRpm: number;
  maxInflight: number;
  budgetMicro: number | null;
  maxRequestMicro: number | null;
  strategy?: string;
  version?: number;
  inversionBlocks?: InversionBlock[];
  createdAt?: string;
  lastUsedAt?: string;
}

export interface SourcesSummary {
  sites: number;
  accounts: number;
  tokens: number;
}

export interface KeyItem extends KeyPolicy {
  visibleModelCount: number;
  modelsSummary: string;
  sourcesSummary: SourcesSummary;
}

export interface KeyInflightItem {
  keyId: number;
  inflight: number;
}

// FR-UI-014：items=null 表示运行时计数源不可用（未知显示 —）；数组内缺失的 Key 即真实 0。
export interface KeyInflightSnapshot {
  items: KeyInflightItem[] | null;
}

export interface KeyPreviewHidden {
  model: string;
  reason: string;
}

export interface KeyPreview {
  visible: string[];
  hidden: KeyPreviewHidden[];
  warnings: string[];
}

export interface ModelCatalogModel {
  name: string;
  routeId: number;
  enabled: boolean;
  sources: number;
}

export interface ModelCatalog {
  models: ModelCatalogModel[];
  version: number;
}

export interface KeySourcesToken {
  id: number;
  name: string;
  enabled: boolean;
  hasKey: boolean;
  modelCount: number;
  windowRate: number | null;
  windowRateSource: string;
  /** AI provider platform (Sub2API group platform raw id); omitted when unknown. */
  providerPlatform?: string;
}

export interface KeySourcesAccount {
  id: number;
  name: string;
  enabled: boolean;
  tokens: KeySourcesToken[];
}

export interface KeySourcesSite {
  id: number;
  name: string;
  platform: string;
  enabled: boolean;
  accounts: KeySourcesAccount[];
}

export interface KeySources {
  sites: KeySourcesSite[];
}

export interface Cooldown {
  scope: string;
  untilAt: string;
  reason?: string;
}

export interface ChannelHealth {
  channelId: number;
  tokenId: number;
  state: string;
  cooldown: Cooldown | null;
}

export interface RouteHealth {
  channels: number;
  enabledChannels: number;
  coolingChannels: number;
  channelStates: ChannelHealth[];
}

export interface ChannelGatewaySettings {
  channelId?: number;
  protocol?: string;
  protocols?: string[];
  weight?: number;
  inputPriceMicro: number | null;
  outputPriceMicro: number | null;
  cacheReadPriceMicro: number | null;
  cacheWritePriceMicro: number | null;
  priceValidUntil?: string;
  priceSource?: string;
}

export interface RouteGatewaySettings {
  strategy?: string;
  maxAttempts: number;
  timeoutSeconds: number;
  allowConversion: boolean;
  allowContinuation: boolean;
  maxContextTokens?: number;
  channels?: ChannelGatewaySettings[];
  version?: number;
}

export interface RouteChannel {
  id: number;
  routeId: number;
  tokenId: number;
  upstreamModel: string;
  priority: number;
  enabled: boolean;
  settings?: ChannelGatewaySettings;
  siteId?: number;
  siteName?: string;
  accountId?: number;
  accountName?: string;
  tokenName?: string;
}

export interface Route {
  id: number;
  name: string;
  strategy: string;
  enabled: boolean;
  createdAt: string;
  settings: RouteGatewaySettings;
  channels?: RouteChannel[];
  health?: RouteHealth;
}

export interface RouteGatewayResponse {
  routeId: number;
  version: number;
  settings: RouteGatewaySettings;
}

export interface Candidate {
  routeId: number;
  channelId: number;
  tokenId: number;
  siteId: number;
  accountId: number;
  // FR-RT-047 / FR-UI-015: display names resolved by the request-detail endpoint for the
  // candidate path. Optional: old records without a current match fall back to IDs.
  siteName?: string;
  accountName?: string;
  tokenName?: string;
  model: string;
  upstreamModel: string;
  clientProtocol: string;
  upstreamProtocol: string;
  converted?: boolean;
  priority: number;
  reason: string;
  score?: number;
  // FR-RT-011/014: planner explainability fields; omitempty on the backend, so absent is unknown.
  samples?: number;
  successRate?: number;
  averageTtftMs?: number;
  inputPriceMicro?: number | null;
  outputPriceMicro?: number | null;
  estimatedMicro?: number | null;
}

export interface GatewayPreview {
  routeId: number;
  routeVersion: number;
  model: string;
  protocol: string;
  input: number;
  output: number;
  candidates: Candidate[];
  degraded: boolean;
  noEligibleUpstream: boolean;
  settings: RouteGatewaySettings;
}

export interface ChannelPreview {
  channelId: number;
  tokenId: number;
  upstreamModel: string;
  priority: number;
  enabled: boolean;
  siteId: number;
  siteName: string;
  accountId: number;
  accountName: string;
  tokenName: string;
  declaredProtocols: string[];
  siteEnabled?: boolean;
  accountEnabled?: boolean;
  tokenEnabled?: boolean;
  modelEnabled?: boolean;
  modelAvailable?: boolean;
  supportedProtocols?: string[];
  probes?: Array<{
    protocol: string;
    status: string;
    validUntil: string | null;
    nextAt: string | null;
    errorCode?: string;
  }>;
  cooldown: Cooldown | null;
}

export interface RoutePreview {
  routeId: number;
  model: string;
  strategy: string;
  enabled: boolean;
  version: number;
  channels: ChannelPreview[];
  capturedAt: string;
}

export interface PoolSource {
  siteId: number;
  siteName: string;
  accountId: number;
  accountName: string;
  tokenId: number;
  tokenName: string;
  protocol: string;
  status: string;
  validUntil: string | null;
  errorCode?: string;
}

export interface PoolModel {
  model: string;
  total: number;
  healthy: number;
  reachable: boolean;
  state: string;
  states: Record<string, number>;
  protocols: Record<string, number>;
  sources: PoolSource[];
}

export interface ModelPoolsResponse {
  total: number;
  reachable: number;
  unreachable: number;
  page: number;
  pageSize: number;
  models: PoolModel[];
}

export interface ModelPoolConfig {
  enabled: boolean;
  autoProbe: boolean;
  probeProfile: string;
  probeReasoning: boolean;
  probeContinuation: boolean;
  probeClientProtocols?: string[];
  refreshMinutes: number;
  probeDailyLimit: number;
  probeValidityHours: number;
  probeRatePerMinute: number;
  discoveryDailyLimit: number;
  revalidateBeforeHours: number;
  trafficFreshMinutes: number;
  protocols?: string[];
  strategy?: string;
}

export interface TokenModelPool {
  tokenId: number;
  version: number;
  config: ModelPoolConfig;
  nextRefresh: string | null;
  lastRefresh: string | null;
  lastError: string;
  catalogVersion: number;
  leaseUntil: string | null;
  usage: {
    discoveryToday: number;
    discoveryLimit: number;
    probes: number;
    passed: number;
  };
}

// FR-POOL-024, FR-RT-013: conversion probe counts (by controller/client-to-upstream pair).
export interface ProbeFlowConversion {
  total: number;
  passed: number;
  pending: number;
  failed: number;
  retry: number;
}

export interface ProbeFlowOverview {
  generatedAt: string;
  tokens: number;
  probes: {
    total: number;
    passed: number;
    pending: number;
    failed: number;
    retry: number;
  };
  // FR-POOL-024: omitted by pre-M3 backends; never interpreted as zero.
  conversion?: ProbeFlowConversion;
  failureClasses: Record<string, number>;
  evidence: {
    total: number;
    supported: number;
    unsupported: number;
  };
  lastEventAt: string | null;
  decisionsAvailable: boolean;
}

export interface ProbeFlowMatrixRow {
  model: string;
  protocol: string;
  total: number;
  passed: number;
  failed: number;
  retry: number;
  pending: number;
}

export interface ProbeFlowMatrix {
  generatedAt: string;
  rows: ProbeFlowMatrixRow[];
}

export interface ProbeTimelineItem {
  type: string;
  at: string;
  tokenId: number;
  model?: string;
  protocol?: string;
  // FR-POOL-024: present on conversion probe events; empty/absent on native events.
  clientProtocol?: string;
  tier?: string;
  status?: string;
  decision?: string;
  reason?: string;
  httpStatus?: number;
  errorCode?: string;
  failureClass?: string;
  durationMs?: number;
}

export interface ProbeTimeline {
  items: ProbeTimelineItem[];
  total: number;
  decisionsAvailable: boolean;
}

// FR-UI-030 / FR-POOL-034/035/038/039: read-only probe-flow ledger snapshot.
// GET /api/v1/admin/probe-flow/ledger returns every fact the causal ledger needs in
// one response; the browser only reads local records and never contacts upstream.
// JSON names are the API contract (backend `internal/httpapi/routeapi/probe_ledger.go`).
export interface ProbeFlowLedgerProbe {
  tokenId: number;
  model: string;
  protocol: string;
  status: string;
  // `owner` is omitted by the Go zero value when the row predates the first-probe
  // split; the page treats only an explicit `first` as the independent first queue.
  owner?: string;
  testedAt?: string;
  validUntil?: string;
  dueAt?: string;
  nextAt?: string;
  errorCode?: string;
  failureClass?: string;
  httpStatus?: number;
  failCount?: number;
  // FR-POOL-052/053: stagger offset and adaptive-retry pause state; old snapshots omit both.
  staggerOffsetSeconds?: number;
  autoRetryPaused?: boolean;
  siteId?: number;
  siteName?: string;
  accountId?: number;
  accountName?: string;
  tokenName?: string;
}

// FR-POOL-048/049: read-only policy view for each probe target. Optional so old
// snapshots remain renderable; absent values are shown as unavailable, never as
// "not hot" or "candidate".
export interface ProbeFlowLedgerPolicyTarget {
  tokenId: number;
  model: string;
  protocol: string;
  owner?: string;
  class: 'text' | 'image' | string;
  autoProbeEnabled: boolean;
  textHot: boolean;
  textSuccess24h: number;
  textSuccess7d: number;
  lastSuccessAt?: string;
  // FR-POOL-049 / GAP-70: effective rolling-calibrated thresholds for this row.
  // Optional for older servers; absent means the calibration view is unavailable.
  textHotCalibrated?: boolean;
  textHotMin24hSuccess?: number;
  textHotMin7dSuccess?: number;
  textHotFreshHours?: number;
  textHotCalibrationSamples?: number;
  imageCoverage?: 'covered' | 'candidate' | 'unlimited' | string;
  policyBlockReason?: string;
}

export interface ProbeFlowLedgerFirstQueueRow {
  tokenId: number;
  model: string;
  protocol: string;
  status: string;
  attempts: number;
  nextAt: string;
  enqueuedAt: string;
  expiresAt: string;
  lastError: string;
  testedAt: string | null;
}

export interface ProbeFlowLedgerTrafficRow {
  tokenId: number;
  model: string;
  protocol: string;
  lastSuccessAt: string;
}

export interface ProbeFlowLedgerAccountBackoff {
  accountId: number;
  nextAt: string;
  reason: string;
}

export interface ProbeFlowLedgerGate {
  origin: string;
  nextAt: string;
}

export interface ProbeFlowLedgerSiteUsage {
  siteId: number;
  minuteUsed: number;
  hourUsed: number;
}

// 首探每 Key 业务日已用次数（model_pool_first_reads, kind='daily'）；旧服务端快照可能不含。
export interface ProbeFlowLedgerKeyUsage {
  tokenId: number;
  dayUsed: number;
}

export interface ProbeFlowLedgerTokenConfigValues {
  enabled: boolean;
  autoProbe: boolean;
  probeProfile?: string;
  probeReasoning?: boolean;
  probeContinuation?: boolean;
  refreshMinutes?: number;
  probeDailyLimit?: number;
  probeValidityHours?: number;
  probeRatePerMinute?: number;
  discoveryDailyLimit?: number;
  revalidateBeforeHours?: number;
  trafficFreshMinutes?: number;
  protocols?: string[];
  strategy?: string;
}

export interface ProbeFlowLedgerTokenConfig {
  tokenId: number;
  config: ProbeFlowLedgerTokenConfigValues;
}

export interface ProbeFlowLedgerEvent {
  id: number;
  tokenId: number;
  model: string;
  protocol: string;
  tier: string;
  status: string;
  httpStatus: number;
  errorCode: string;
  failureClass: string;
  durationMs: number;
  at: string;
}

export interface ProbeFlowLedgerDecisionCount {
  reason: string;
  count: number;
}

// FR-POOL-050/051: read-only account-budget observation carried by the ledger
// snapshot. The whole `probeBudget` object is optional so older servers stay
// renderable; the page shows "unknown" instead of inventing zeros.
export interface ProbeBudgetBorrower {
  accountId: number;
  accountName: string;
  count: number;
}

export interface ProbeBudgetAccount {
  siteId: number;
  siteName: string;
  accountId: number;
  accountName: string;
  baseMinute: number;
  baseHour: number;
  siteCapMinute: number;
  siteCapHour: number;
  /** The account's own base budget consumed by itself or lent to peers. */
  usedOwnMinute: number;
  usedOwnHour: number;
  /** Tasks issued by this account, including borrowed budget. */
  selfUsedMinute: number;
  selfUsedHour: number;
  borrowedMinute: number;
  borrowedHour: number;
  lentMinute: number;
  lentHour: number;
  reservedMinute: number;
  reservedHour: number;
  firstReservedMinute: number;
  firstReservedHour: number;
  lendableMinute: number;
  lendableHour: number;
  firstPending: number;
  borrowers: ProbeBudgetBorrower[];
}

export interface ProbeBudgetEntry {
  id: number;
  at: string;
  siteId: number;
  accountId: number;
  budgetAccountId: number;
  tokenId: number;
  workKind: string;
  model: string;
  protocol: string;
  clientProtocol: string;
  state: string;
  borrowed: boolean;
}

export interface ProbeBudgetSuggestion {
  id: string;
  kind: 'account_budget_increase' | 'account_budget_decrease' | string;
  siteId: number;
  accountId: number;
  accountName: string;
  field: string;
  currentValue: number;
  suggestedValue: number;
  reason: string;
  usedOwnHour: number;
  reservedHour: number;
  firstReservedHour: number;
  pressurePercent: number;
}

export interface ProbeBudgetSnapshot {
  accounts: ProbeBudgetAccount[];
  entries: ProbeBudgetEntry[];
  /** FR-POOL-050 / GAP-67: advisory only; absent on old servers means unknown. */
  suggestions?: ProbeBudgetSuggestion[];
  generatedAt: string;
}

export interface ProbeFlowLedger {
  generatedAt: string;
  settings: ProbeSettings;
  probes: ProbeFlowLedgerProbe[];
  firstQueue: ProbeFlowLedgerFirstQueueRow[];
  traffic: ProbeFlowLedgerTrafficRow[];
  accountBackoffs: ProbeFlowLedgerAccountBackoff[];
  gates: ProbeFlowLedgerGate[];
  siteUsage: ProbeFlowLedgerSiteUsage[];
  // 主动探测站点读用量（model_pool_origin_reads，kind='probe'）；旧服务端快照不含此字段。
  siteProbeUsage?: ProbeFlowLedgerSiteUsage[];
  // 首探每 Key 今日已用次数；旧服务端快照不含此字段，缺失时推演标为未知。
  firstKeyUsage?: ProbeFlowLedgerKeyUsage[];
  tokenConfigs: ProbeFlowLedgerTokenConfig[];
  recentEvents: ProbeFlowLedgerEvent[];
  decisions24h: ProbeFlowLedgerDecisionCount[];
  policyTargets?: ProbeFlowLedgerPolicyTarget[];
  // FR-POOL-050/051: 账号预算/自助借账观测；旧服务端快照不含此字段。
  probeBudget?: ProbeBudgetSnapshot;
}

export interface Usage {
  promptTokens?: number | null;
  completionTokens?: number | null;
  totalTokens?: number | null;
  source?: string;
}

export interface Decision {
  routeId?: number;
  routeVersion?: number;
  capturedAt: string;
  candidates: Candidate[];
  degraded?: boolean;
}

// FR-RT-047 / FR-UI-015: where the captured raw error text came from. Old records and
// gateway-local failures leave the field absent; unknown future values are rendered as
// "source not recorded" rather than treated as a known label.
export type ErrorDetailSource =
  | 'upstream_http_body'
  | 'upstream_body_read_error'
  | 'upstream_stream_event'
  | 'transport_error';

export interface AttemptData {
  siteId?: number;
  // FR-RT-047 / FR-UI-015: resolved identity names for the attempt and its error panel.
  siteName?: string;
  upstreamSent?: boolean;
  groupRate?: number | null;
  accountId?: number;
  accountName?: string;
  tokenName?: string;
  upstreamModel?: string;
  clientProtocol?: string;
  upstreamProtocol?: string;
  converted?: boolean;
  // FR-PROTO-014: stable gateway diagnostic code for conversion failures; absent otherwise.
  diagnosticCode?: string;
  httpStatus?: number;
  errorCode?: string;
  errorClass?: string;
  // FR-RT-047 / FR-UI-015: raw upstream error body (or transport error text), kept verbatim
  // up to 64 KiB so the request-detail drawer can show it without fabricating content.
  errorDetail?: string;
  errorDetailSource?: ErrorDetailSource;
  errorDetailTruncated?: boolean;
  durationMs?: number;
  ttftMs?: number;
  bytes?: number;
  usage?: Usage;
  costMicro?: number | null;
  switched?: boolean;
  // M4 (FR-UP-012): management epoch of the account the attempt was routed to.
  managementEpoch?: number;
}

export interface Attempt {
  id?: number;
  requestId: number;
  sequence: number;
  tokenId: number;
  channelId: number;
  status: string;
  data: AttemptData;
}

// FR-POOL-040: snapshot of the explicit KeyScope mapping a request matched. It is recorded
// at request time and never rewritten when the rule is later edited or deleted.
export interface AppliedModelMapping {
  id: number;
  sourceModel: string;
  targetModel: string;
  updatedAt?: string;
}

export interface RequestData {
  keyName?: string;
  keySnapshot?: KeyPolicy;
  /** The routed target model actually called (kept as the primary `model` for old rows). */
  model?: string;
  /** Normalized client request name; always set on new records, absent on legacy rows. */
  requestedModel?: string;
  /** Present only when this request matched an explicit mapping belonging to its key. */
  appliedModelMapping?: AppliedModelMapping;
  platform?: string;
  protocol?: string;
  stream?: boolean;
  decision: Decision;
  usage?: Usage;
  costSource?: string;
  errorCode?: string;
  httpStatus?: number;
  durationMs?: number;
  attempts?: Attempt[];
}

export interface RequestRecord {
  id: number;
  keyId?: number;
  routeId?: number;
  startedAt: string;
  status: string;
  reservedMicro: number | null;
  settledMicro: number | null;
  upstreamActualCostUsd?: string | null;
  data: RequestData;
  attempts?: Attempt[];
}

export interface RequestListResponse {
  page: number;
  pageSize: number;
  total: number;
  items: RequestRecord[];
}

// FR-UI-028: safe request-log cleanup. Billing rows are retained; the preview counts
// what will be deleted and what is protected or carried into key accounting.
export interface RequestPurgeInput {
  before?: string;
}

export interface RequestPurgeExecuteInput extends RequestPurgeInput {
  confirm: string;
}

export interface RequestPurgePreview {
  before?: string;
  eligibleRequests: number;
  eligibleAttempts: number;
  retainedBillingRequests: number;
  carriedCommitmentRequests: number;
  carriedCommitmentMicro: number;
  runningRequests: number;
  recentRequests: number;
  unseededRequests: number;
  totalRequests: number;
}

export interface RequestPurgeResult {
  before?: string;
  deletedRequests: number;
  deletedAttempts: number;
  retainedBillingRequests: number;
  carriedCommitmentRequests: number;
  carriedCommitmentMicro: number;
}

export interface RequestSummary {
  page: number;
  pageSize: number;
  total: number;
  switched: number;
  byStatus: Record<string, number>;
  reasons: Record<string, number>;
  models: Record<string, number>;
  inputTokens: number;
  outputTokens: number;
  usageKnown: number;
  durationMs: number;
}

export interface StatusResponse {
  name: string;
  version: string;
  database: string;
  capabilities: { gateway: boolean; workers: boolean };
  timeZone: string;
}

export interface GatewaySettings {
  gatePolicy: string;
  capabilitySoftTtl: number;
}

// NFR-REL-009: detailed request/attempt logs are auto-pruned at this age.
// Financial tables are never part of this setting.
export interface RetentionSettings {
  requestLogRetentionDays: number;
}

// FR-POOL-038/039: global probe strategy (GET/PUT /admin/settings/probe).
// PUT accepts any subset and returns the full object; invalid values are rejected
// with 400 invalid_probe_settings.
export interface ProbeSettings {
  trafficDelayMinutes: number;
  activeEnabled: boolean;
  activeIntervalSeconds: number;
  activeConcurrency: number;
  activeTimeoutSeconds: number;
  activeSiteRatePerMinute: number;
  activeSiteRatePerHour: number;
  activeValidityHours: number;
  imagePolicy: ProbeClassPolicy;
  textHot: ProbeHotPolicy;
  firstEnabled: boolean;
  firstIntervalSeconds: number;
  firstConcurrency: number;
  firstTimeoutSeconds: number;
  firstSiteRatePerMinute: number;
  firstSiteRatePerHour: number;
  firstKeyDailyLimit: number;
  firstQueueTtlHours: number;
  firstMaxAttempts: number;
  firstRetryDelayMinutes: number;
  firstMaxOutputTokens: number;
  firstValidityHours: number;
  // FR-POOL-050/051: account-scoped budget, reservation and same-site lending.
  accountBudget: ProbeAccountBudgetPolicy;
  // FR-POOL-052/053: stagger, early review and adaptive retry/pause.
  scheduling: ProbeSchedulingPolicy;
}

/** FR-POOL-050/051: per-account base budget, reservation and same-site lending. */
export interface ProbeAccountBudgetPolicy {
  /** false falls back to the legacy shared activeSiteRate and firstSiteRate rules. */
  enabled: boolean;
  perMinute: number;
  perHour: number;
  /** 0 = automatic (sum of enabled accounts' base budget); 1–600. */
  siteCapPerMinute: number;
  /** 0 = automatic (sum of enabled accounts' base budget); 1–10000. */
  siteCapPerHour: number;
  lendingEnabled: boolean;
  reserveWindowMinutes: number;
  firstReservePercent: number;
}

/** FR-POOL-052/053: stagger/early-review and adaptive retry policy. */
export interface ProbeSchedulingPolicy {
  staggerEnabled: boolean;
  /** R minutes: window W = max(0, validity/3 - R). */
  revisitSafetyMinutes: number;
  /** 0 = no early review; 0–72 hours. */
  lookaheadHours: number;
  adaptiveRetryEnabled: boolean;
  /** 0 = only route dependency / priority list; 0–90 days. */
  priorityRecentUseDays: number;
  /** 0 = unlimited; 0–50 targets. */
  firstOnboardingBatch: number;
  /** Newline-separated `tokenId|model|protocol`; <=100 lines, <=512 chars each. */
  priorityTargets: string;
}

/** FR-POOL-048: independently configurable probe policy for one model class. */
export interface ProbeClassPolicy {
  enabled: boolean;
  validityHours: number;
  firstValidityHours: number;
  trafficDelayMinutes: number;
  maxRecoveryAttempts: number;
  coverageK: number;
}

/** FR-POOL-049: optional hot-text classification from real successful traffic. */
export interface ProbeHotPolicy {
  enabled: boolean;
  min24hSuccess: number;
  min7dSuccess: number;
  freshHours: number;
}

export interface SchedulerTask {
  name: string;
  state: string;
  available: boolean;
  runs: number;
  lastRunAt: string | null;
  lastDurationMs: number;
  lastError: string;
  nextRunAt: string | null;
  note: string;
}

export interface SchedulerResponse {
  tasks: SchedulerTask[];
  workersEnabled: boolean;
  note: string;
}

// FR-POOL-040: KeyScope — model mappings scoped to one distribution key (DEC-042).
// Every rule is (keyId, source request name) → one real route target; there is no global
// alias table anymore. List endpoints all return the same server-page envelope.

export interface KeyModelScope {
  mode: 'allow' | 'all';
  allow: string[];
  exclude: string[];
}

export interface KeyScopeStats {
  requestCount: number;
  succeeded: number;
  failed: number;
  outcomeUnknown: number;
  cancelled: number;
  running: number;
  modelCount: number;
  mappingCount: number;
}

/** One card in the key rail: identity, policy, scope and real request/mapping counts. */
export interface KeyScopeKey {
  id: number;
  name: string;
  prefix: string;
  enabled: boolean;
  revoked?: boolean;
  minRate: number | null;
  maxRate: number | null;
  strategy: string;
  version: number;
  scope: KeyModelScope;
  createdAt: string;
  stats: KeyScopeStats;
}

/** Historical request outcome counts for one client request name under one key. */
export interface KeyModelTraffic {
  total: number;
  succeeded: number;
  failed: number;
  outcomeUnknown: number;
  cancelled: number;
  running: number;
  protocols: string[];
}

/**
 * Static preflight for a target route. `eligible` only reflects route/channel/rate-window
 * configuration; it is not live health and never guarantees a request will be forwarded.
 * Known non-empty reasonCode values: target_not_found, route_disabled, target_not_allowed,
 * no_active_channel, no_rate_match; eligible rows carry an empty reasonCode.
 */
export interface KeyModelTargetInfo {
  routeId: number | null;
  enabled: boolean;
  activeChannels: number;
  ratePassChannels: number;
  rateMin: number | null;
  rateMax: number | null;
  upstreamNames: string[];
  eligible: boolean;
  reasonCode: string;
  reasonMessage: string;
}

/** One row of the selected key's model list: observed request names ∪ explicit mappings. */
export interface KeyModelRow {
  sourceModel: string;
  mapped: boolean;
  mappingId: number | null;
  targetModel: string;
  createdAt: string | null;
  updatedAt: string | null;
  sourceAllowed: boolean;
  traffic: KeyModelTraffic;
  target: KeyModelTargetInfo;
}

export interface KeyModelMappingSummary {
  observedModelCount: number;
  explicitMappingCount: number;
  rowCount: number;
}

/** Persisted rule; both names are normalized to trimmed lowercase by the server. */
export interface KeyModelMapping {
  id: number;
  keyId: number;
  sourceModel: string;
  targetModel: string;
  createdAt: string;
  updatedAt: string;
}

/** GET /key-model-mappings/keys — server-paginated key rail. */
export interface KeyScopeKeyPage {
  items: KeyScopeKey[];
  total: number;
  page: number;
  pageSize: number;
  totalPages: number;
}

/** GET /key-model-mappings?keyId= — selected key context, rows and summary. */
export interface KeyModelMappingPage {
  key: KeyScopeKey;
  items: KeyModelRow[];
  total: number;
  page: number;
  pageSize: number;
  totalPages: number;
  summary: KeyModelMappingSummary;
}

/** GET /key-model-mappings/targets — directory option; routeId is always present here. */
export interface KeyModelTargetOption extends Omit<KeyModelTargetInfo, 'routeId'> {
  name: string;
  routeId: number;
}

export interface KeyModelTargetOptionPage {
  items: KeyModelTargetOption[];
  total: number;
  page: number;
  pageSize: number;
  totalPages: number;
}

export interface PlatformDetect {
  platform: string;
  reasons?: string[];
}

export interface DeleteResult {
  ok?: boolean;
  deleted?: boolean;
}

export interface RequestFilters {
  page?: number;
  pageSize?: number;
  keyId?: number;
  status?: string;
  model?: string;
  platform?: string;
  switched?: boolean;
  from?: string;
  to?: string;
}

// ---------------------------------------------------------------------------
// Billing reports (M2, docs/plan-m2.md §4). Amounts are decimal strings or null;
// null means the upstream did not report the value and must never be shown as 0.
// ---------------------------------------------------------------------------

export interface ReportWindow {
  start: string;
  end: string;
  days: number;
  timeZone: string;
}

export type ReportDayState = 'settled' | 'partial' | 'empty' | 'today';
export type ReportGroupKind = 'model' | 'site' | 'account' | 'token' | 'key';

export interface ReportQuery {
  start: string;
  end: string;
  siteId?: number;
  accountId?: number;
  tokenId?: number;
  keyId?: number;
  model?: string;
}

export interface ReportPageQuery extends ReportQuery {
  page?: number;
  pageSize?: number;
}

export interface ProfitConnectionInput {
  host: string;
  port: number;
  database: string;
  username: string;
  password?: string;
  sslMode: string;
  connectTimeoutSeconds: number;
}

export interface ProfitConnectionSettings {
  host: string;
  port: number;
  database: string;
  username: string;
  sslMode: string;
  connectTimeoutSeconds: number;
  passwordSet: boolean;
}

export interface ProfitSettingsInput {
  connection?: ProfitConnectionInput;
  clearConnection?: boolean;
}

export interface ProfitSettings {
  configured: boolean;
  connection: ProfitConnectionSettings | null;
}

export interface ProfitKeyAccount {
  keyId: string;
  accountId: string;
}

export interface ProfitRules {
  groupIds: string[];
  excludedGroupIds: string[];
  excludedUsers: { groupId: string; userId: string }[];
  keyAccounts: ProfitKeyAccount[];
}

export interface ProfitLedgerAccount {
  accountId: string;
  accountName: string;
  platform: string;
  status: string;
  deleted: boolean;
}

export interface ProfitLedgerKey {
  keyId: string;
  name: string;
  enabled: boolean;
  accounts: ProfitLedgerAccount[];
}

export interface ProfitCostRow {
  day: string;
  keyId: string;
  model: string;
  siteId: string;
  siteName: string;
  accountId: string;
  accountName: string;
  status: 'confirmed' | 'pending' | 'unmatchable' | 'not_applicable' | 'other_unknown' | 'unseeded';
  confirmedUsd: string | null;
  count: number;
}

export interface ProfitProbeCosts {
  confirmedUsd: string;
  confirmedCount: number;
  unpricedCount: number;
  sites: { siteId: string; siteName: string; confirmedUsd: string; count: number }[];
}

export interface ProfitRevenueRow {
  day: string;
  keyId: string;
  accountId: string;
  accountName: string;
  groupId: string;
  groupName: string;
  userId: string;
  model: string;
  requests: number;
  amountUsd: string | null;
  /** FR-BILL-048: 已封存业务日固化在归档时刻的口径判定；实时行省略，按当前规则（含草稿）判定。 */
  scopeState?: 'included' | 'excluded_group' | 'excluded_user';
}

export interface ProfitEvidence {
  requestRows: number;
  confirmedRows: number;
  pendingRows: number;
  unmatchableRows: number;
  otherUnknownRows: number;
  unseededRows: number;
  notApplicableRows: number;
  probeConfirmedRows: number;
  probeUnpricedRows: number;
}

export interface ProfitMarginTotals {
  attributedRevenueUsd: string | null;
  excludedUsd: string | null;
  excludedByGroupUsd: string | null;
  excludedByUserUsd: string | null;
  requestConfirmedCostUsd: string | null;
  probeConfirmedCostUsd: string | null;
  confirmedCostUsd: string | null;
  confirmedMarginUsd: string | null;
}

export interface ProfitArchiveMeta {
  mode: 'live' | 'archived' | 'mixed';
  archivedDays: string[];
  liveDays: string[];
  missingDays: string[];
  liveStatus?: 'unconfigured' | 'scope_required' | 'mapping_required' | 'unavailable' | string;
  capturedAt?: string;
}

export type ProfitMarginStatus = 'unconfigured' | 'scope_required' | 'mapping_required' | 'unavailable' | 'ok' | 'partial' | 'not_archived';

export interface ProfitMarginReport {
  status: ProfitMarginStatus;
  window: { start: string; end: string; days: number; timeZone: string };
  scope: ProfitRules;
  keys: ProfitLedgerKey[];
  costs: ProfitCostRow[];
  probes: ProfitProbeCosts;
  revenueRows: ProfitRevenueRow[];
  evidence: ProfitEvidence;
  totals: ProfitMarginTotals;
  /** FR-BILL-048: 每个业务日的取数来源（实时 / 每日存档 / 缺失）。 */
  archive: ProfitArchiveMeta;
}

export interface ProfitDirectoryGroup {
  id: string;
  name: string;
  status: string;
  platform: string;
  subscriptionType: string;
  exclusive: boolean;
  rateMultiplier: string;
  createdAt: string;
  deleted: boolean;
}

export interface ProfitDirectoryUser {
  id: string;
  username: string;
  email: string;
  display: string;
  status: string;
  role: string;
  createdAt: string;
}

export interface ProfitDirectoryAccount {
  id: string;
  name: string;
  platform: string;
  type: string;
  status: string;
  deleted: boolean;
}

export interface ProfitDirectory {
  capturedAt: string;
  groups: ProfitDirectoryGroup[];
  users: ProfitDirectoryUser[];
  accounts: ProfitDirectoryAccount[];
  activeKeyPairs: string[];
  liveKeyPairs: string[];
  allowedPairs: string[];
  usagePairs: { key: string; requests: number; lastAt: string }[];
}

export interface ProfitAmounts {
  revenueUsd: string | null;
  costUsd: string | null;
  profitUsd: string | null;
}

export interface ProfitReport extends ProfitAmounts {
  status: 'unconfigured' | 'scope_required' | 'unavailable' | 'ok';
  window: { start: string; end: string; timeZone: string };
  excludedByGroupUsd: string | null;
  excludedByUserUsd: string | null;
  days: (ProfitAmounts & { day: string })[];
  groups: { groupId: string; groupName: string; revenueUsd: string | null; excluded: boolean }[];
}

export interface ConsumptionFreshness {
  lastMatchedAt: string | null;
  lastHeartbeatAt: string | null;
  oldestPendingMinutes: number | null;
  nextQueryAt: string | null;
  targetDelaySeconds: number;
  pendingRows: number;
  /** 正常待回写：来源尝试 succeeded，或尝试日志已清理而保守计入。 */
  normalPendingRows: number;
  oldestNormalPendingMinutes: number | null;
  /** 来源尝试 failed/cancelled/outcome_unknown 的待确认行，不参与正常回写停滞 P0。 */
  upstreamFailedPendingRows: number;
  oldestUpstreamFailedPendingMinutes: number | null;
  paused: boolean;
  pauseReasons: string[];
}

export interface ConsumptionProbeSpend {
  actualUsd: string | null;
  listedUsd: string | null;
  calls: number;
  unpriced: number;
  input: number;
  output: number;
  cacheRead: number;
  cacheCreation: number;
}

export interface ConsumptionTotals {
  actualUsd: string | null;
  listedUsd: string | null;
  combinedActualUsd: string | null;
  combinedListedUsd: string | null;
  inputCostUsd: string | null;
  outputCostUsd: string | null;
  cacheReadCostUsd: string | null;
  cacheCreationCostUsd: string | null;
  quotaUnits: number | null;
  requests: number;
  matched: number;
  quotaDerived: number;
  pending: number;
  unknown: number;
  notApplicable: number;
  input: number;
  output: number;
  cacheRead: number;
  cacheCreation: number;
  probe: ConsumptionProbeSpend;
}

export interface ConsumptionDay extends ConsumptionTotals {
  day: string;
  state: ReportDayState;
}

export interface ConsumptionGroup extends ConsumptionTotals {
  kind: ReportGroupKind;
  name: string;
  detail: string;
  id: number;
  siteId: number;
  accountId: number;
  tokenId: number;
  keyId: number;
}

export interface ConsumptionReport {
  window: ReportWindow;
  totals: ConsumptionTotals;
  freshness: ConsumptionFreshness;
  days: ConsumptionDay[];
  models: ConsumptionGroup[];
  sites: ConsumptionGroup[];
  accounts: ConsumptionGroup[];
  tokens: ConsumptionGroup[];
  keys: ConsumptionGroup[];
  generatedAt: string;
}

export interface ConsumptionRecord {
  requestId: number;
  sequence: number;
  day: string;
  model: string;
  siteId: number;
  siteName: string;
  accountId: number;
  accountName: string;
  tokenId: number;
  tokenName: string;
  keyId: number;
  keyName: string;
  status: string;
  queuedAt: string | null;
  matchedAt: string | null;
  actualCostUsd: string | null;
  listedCostUsd: string | null;
  inputCostUsd: string | null;
  outputCostUsd: string | null;
  cacheReadCostUsd: string | null;
  cacheCreationCostUsd: string | null;
  rateMultiplier: string | null;
  inputTokens: number;
  outputTokens: number;
  cacheReadTokens: number;
  cacheCreationTokens: number;
  imageInputTokens: number | null;
  imageOutputTokens: number | null;
  costSource: string;
  costCheck: string;
  reconcileError: string;
}

export interface ConsumptionRecordPage {
  items: ConsumptionRecord[];
  total: number;
  page: number;
  pageSize: number;
}

export interface PricingRate {
  min: string | null;
  max: string | null;
  current: string | null;
  changed: boolean;
}

export interface PricingClass {
  rows: number;
  tokens: number;
  costUsd: string | null;
  weighted: string | null;
  min: string | null;
  max: string | null;
  baseline: string | null;
  baselineAt: string | null;
  current: string | null;
  currentAt: string | null;
  currentEffective: string | null;
  levels: number;
  direction: string;
  change: string | null;
}

export interface PricingConfigured {
  input: string | null;
  output: string | null;
  inputBeforeRate: string | null;
  outputBeforeRate: string | null;
  inputRatio: string | null;
  outputRatio: string | null;
  status: string;
}

export interface PricingUpstream {
  model: string;
  siteId: number;
  siteName: string;
  accountId: number;
  accountName: string;
  tokenId: number;
  tokenName: string;
  rows: number;
  priced: number;
  unpriced: number;
// FR-BILL-043: window totals of the group's reconciled rows. actualCostUsd is upstream
  // reported cost; listedCostUsd is the pre-rate listed total. null = unknown, never 0.
  actualCostUsd: string | null;
  listedCostUsd: string | null;
  rate: PricingRate;
  input: PricingClass;
  output: PricingClass;
  cacheRead: PricingClass;
  cacheCreation: PricingClass;
  peerInput: string | null;
  peerOutput: string | null;
  configured: PricingConfigured | null;
  flags: string[];
}

export interface PricingChange {
  model: string;
  siteId: number;
  siteName: string;
  accountId: number;
  accountName: string;
  tokenId: number;
  tokenName: string;
  class: string;
  direction: string;
  from: string | null;
  to: string | null;
  ratio: string | null;
  oldLastAt: string | null;
  newFirstAt: string | null;
  oldRows: number;
  newRows: number;
  newTokens: number;
  longContextRows: number;
}

export interface PricingModel {
  model: string;
  upstreams: number;
  rows: number;
  inputMin: string | null;
  inputMax: string | null;
  outputMin: string | null;
  outputMax: string | null;
  raises: number;
}

export interface PricingTotals {
  rows: number;
  matched: number;
  priced: number;
  unpriced: number;
  pending: number;
  unknown: number;
  notApplicable: number;
  models: number;
  upstreams: number;
  raises: number;
  lowers: number;
  multiLevel: number;
  abovePeers: number;
  aboveConfigured: number;
  rateChanges: number;
}

export interface PricingReport {
  window: ReportWindow;
  totals: PricingTotals;
  changes: PricingChange[];
  upstreams: PricingUpstream[];
  models: PricingModel[];
  generatedAt: string;
}

export interface PricingRecord {
  requestId: number;
  sequence: number;
  day: string;
  startedAt: string | null;
  model: string;
  siteId: number;
  siteName: string;
  accountId: number;
  accountName: string;
  tokenId: number;
  tokenName: string;
  keyId: number;
  inputTokens: number;
  outputTokens: number;
  cacheReadTokens: number;
  cacheCreationTokens: number;
  imageInputTokens: number | null;
  imageOutputTokens: number | null;
  inputCostUsd: string | null;
  outputCostUsd: string | null;
  cacheReadCostUsd: string | null;
  cacheCreationCostUsd: string | null;
  inputPrice: string | null;
  outputPrice: string | null;
  cacheReadPrice: string | null;
  cacheCreationPrice: string | null;
  effectiveInputPrice: string | null;
  effectiveOutputPrice: string | null;
  rateMultiplier: string | null;
  actualCostUsd: string | null;
  listedCostUsd: string | null;
  costCheck: string;
  costSource: string;
  longContext: boolean;
  serviceTier: string;
  billingMode: string;
}

export interface PricingRecordPage {
  items: PricingRecord[];
  total: number;
  page: number;
  pageSize: number;
}

export interface PricingSeriesClass {
  tokens: number;
  costUsd: string | null;
  weighted: string | null;
  min: string | null;
  max: string | null;
}

export interface PricingSeriesDay {
  day: string;
  rows: number;
  input: PricingSeriesClass;
  output: PricingSeriesClass;
  cacheRead: PricingSeriesClass;
  cacheCreation: PricingSeriesClass;
  rateMin: string | null;
  rateMax: string | null;
  longContextRows: number;
}

export interface PricingLevel {
  class: string;
  price: string | null;
  effective: string | null;
  min: string | null;
  max: string | null;
  rows: number;
  tokens: number;
  firstAt: string | null;
  lastAt: string | null;
  minTokens: number;
  maxTokens: number;
  longContextRows: number;
}

export interface PricingSeries {
  model: string;
  window: ReportWindow;
  days: PricingSeriesDay[];
  levels: PricingLevel[];
  generatedAt: string;
}

// models.dev official standard-price benchmark (GET /pricing/standard-check).
// Mirrors internal/modelsdev/benchmark.go: amounts and multipliers are decimal strings;
// null means unknown and is never filled with 0.
export interface PricingBenchmarkBasis {
  provider: string;
  standardScope: string;
  currency: string;
  unit: string;
  discounted: string;
  equivalentMultiplier: string;
  weighted: string;
  weightedDerived: string;
  inversion: string;
}

export interface PricingBenchmarkSource {
  url: string;
  lastAttemptAt?: string;
  lastSuccessAt?: string;
  lastHttpStatus: number;
  lastError?: string;
  synced: boolean;
}

export interface PricingBenchmarkSummary {
  rows: number;
  matchedRows: number;
  comparableRows: number;
  invertedRows: number;
  weightedInvertedRows: number;
  unmatchedRows: number;
  ambiguousRows: number;
  comparableClasses: number;
  invertedClasses: number;
  weightedInvertedClasses: number;
  unavailableClasses: number;
}

export interface PricingStandardRef {
  canonicalId: string;
  name: string;
  officialProvider: string;
  officialModelId: string;
  fetchedAt: string;
  inputUsd: string | null;
  outputUsd: string | null;
  cacheReadUsd: string | null;
  cacheWriteUsd: string | null;
}

export interface PricingBenchmarkClass {
  class: string;
  standardPrice: string | null;
  upstreamCurrent: string | null;
  upstreamWeighted: string | null;
  discountedCurrent: string | null;
  discountedWeighted: string | null;
  equivalentMultiplier: string | null;
  weightedEquivalentMultiplier: string | null;
  status: string;
  reason?: string;
  weightedStatus: string;
  weightedReason?: string;
}

export interface PricingBenchmarkRow {
  model: string;
  siteId: number;
  siteName: string;
  accountId: number;
  accountName: string;
  tokenId: number;
  tokenName: string;
  matchStatus: string;
  standard: PricingStandardRef | null;
  candidateCanonicalIds?: string[];
  groupMultiplier: string | null;
  classes: PricingBenchmarkClass[];
  comparable: boolean;
  inverted: boolean;
  weightedInverted: boolean;
  maxEquivalentMultiplier: string | null;
  maxEquivalentClass?: string;
  maxWeightedEquivalentMultiplier: string | null;
  maxWeightedEquivalentClass?: string;
}

export interface PricingBenchmarkReport {
  generatedAt: string;
  window: ReportWindow;
  basis: PricingBenchmarkBasis;
  source: PricingBenchmarkSource;
  summary: PricingBenchmarkSummary;
  rows: PricingBenchmarkRow[];
}

// GET /pricing/standards → modelsdev sync state + stored standard prices.
export interface PricingStandardsState {
  sourceUrl: string;
  lastAttemptAt?: string;
  lastSuccessAt?: string;
  lastHttpStatus: number;
  lastNotModified?: boolean;
  lastError?: string;
  durationMs?: number;
  canonicalCount: number;
  standardCount: number;
  aliasCount: number;
  offerCount: number;
}

export interface PricingStandardsStatus {
  state: PricingStandardsState;
  items: unknown[];
}

// GET /pricing/downstream-check (contract .tmp/plan-b-contract.md §1.2).
// Window-only read model: one entry per upstream Key × eligible downstream Key.
export interface PricingDownstreamBilling {
  mode: string;
  rateSource: string;
  title: string;
  formula: string;
  inversion: string;
  note: string;
}

export interface PricingDownstreamSummary {
  upstreamKeysTotal: number;
  downstreamKeysTotal: number;
  eligibleUpstreamKeys: number;
  pairs: number;
  verifiedPairs: number;
  unverifiedPairs: number;
  invertedPairs: number;
  weightedInvertedPairs: number;
  invertedClasses: number;
  weightedInvertedClasses: number;
  // FR-BILL-050 当前展示口径：只统计仍在生效的倒挂；*Inverted 仍是窗口原始统计。
  currentInvertedPairs: number;
  currentReleasedPairs: number;
  currentInvertedClasses: number;
  currentWeightedInvertedClasses: number;
  comparableClasses: number;
  unavailableClasses: number;
  zeroHeadroomPairs: number;
  zeroHeadroomVerifiedPairs: number;
  auditRows: number;
  mappedAuditRows: number;
  unattributedAuditRows: number;
  trafficRows: number;
  actualCostUsd: string | null;
  downstreamRevenueUsd: string | null;
  modeledMarginUsd: string | null;
  modeledMarginPct: string | null;
  excludedUpstreamKeys: number;
  excludedByReason: Record<string, number>;
}

export interface PricingDownstreamScope {
  mode: string;
  allow?: string[];
  exclude?: string[];
  models?: string[];
}

export interface PricingDownstreamKey {
  id: number;
  name: string;
  prefix: string;
  enabled: boolean;
  maxRate: string | null;
  minRate: string | null;
  billingRate: string;
  billingSource: string;
  billingLabel: string;
  scope: PricingDownstreamScope;
  scopeLabel: string;
  sourcesSummary: { sites: number; accounts: number; tokens: number };
  visibleModelCount: number;
  visibleModels: string[];
  eligibleTokenIds: number[];
  eligibleTokenModels: Record<string, string[]>;
  pairs: number;
  verifiedPairs: number;
  unverifiedPairs: number;
  invertedPairs: number;
  weightedInvertedPairs: number;
  currentInvertedPairs: number;
  currentReleasedPairs: number;
  currentInvertedClasses: number;
  currentWeightedInvertedClasses: number;
  zeroHeadroomPairs: number;
  comparableClasses: number;
  invertedClasses: number;
  weightedInvertedClasses: number;
  trafficRows: number;
  actualCostUsd: string | null;
  downstreamRevenueUsd: string | null;
  modeledMarginUsd: string | null;
  modeledMarginPct: string | null;
}

export interface PricingDownstreamUpstreamRef {
  tokenId: number;
  tokenName: string;
  siteId: number;
  siteName: string;
  accountId: number;
  accountName: string;
  rate: string;
  rateSource: string;
}

export interface PricingDownstreamRef {
  keyId: number;
  name: string;
  prefix: string;
  maxRate: string | null;
  billingRate: string;
  billingLabel: string;
}

export interface PricingDownstreamClass {
  model: string;
  class: string;
  standardPrice: string | null;
  upstreamCurrent: string | null;
  upstreamWeighted: string | null;
  discountedCurrent: string | null;
  discountedWeighted: string | null;
  equivalentMultiplier: string | null;
  weightedEquivalentMultiplier: string | null;
  downstreamBillingRate: string;
  downstreamRevenuePerMillion: string | null;
  downstreamWeightedRevenuePerMillion: string | null;
  marginPerMillion: string | null;
  weightedMarginPerMillion: string | null;
  marginMultiplier: string | null;
  weightedMarginMultiplier: string | null;
  status: string;
  weightedStatus: string;
  reason?: string;
  weightedReason?: string;
}

export interface PricingDownstreamPair {
  id: string;
  upstreamTokenId: number;
  downstreamKeyId: number;
  upstream: PricingDownstreamUpstreamRef;
  downstream: PricingDownstreamRef;
  eligibleModels: string[];
  // 倒挂保护当前禁用的模型（pair 仍保留，只做标记）。
  blockedModels?: string[];
  blocked?: boolean;
  // FR-BILL-050：已释放/观察中的模型（存在非阻断的倒挂保护记录）。
  releasedModels?: string[];
  pricedModels: string[];
  unpricedModels: string[];
  evidence: string;
  status: string;
  inverted: boolean;
  weightedInverted: boolean;
  currentStatus: PricingDownstreamCurrentStatus;
  currentInverted: boolean;
  currentInvertedClasses: number;
  currentWeightedInvertedClasses: number;
  comparableClasses: number;
  weightedComparableClasses: number;
  invertedClasses: number;
  weightedInvertedClasses: number;
  unavailableClasses: number;
  maxEquivalent: string | null;
  maxEquivalentModel: string | null;
  maxEquivalentClass: string | null;
  maxWeightedEquivalent: string | null;
  maxWeightedEquivalentModel: string | null;
  maxWeightedEquivalentClass: string | null;
  worstEquivalent: string | null;
  minHeadroom: string | null;
  nominalHeadroom: string | null;
  zeroHeadroom: boolean;
  trafficRows: number;
  actualCostUsd: string | null;
  downstreamRevenueUsd: string | null;
  modeledMarginUsd: string | null;
  modeledMarginPct: string | null;
  revenueRowsKnown: number;
  revenueRowsUnknown: number;
  classes: PricingDownstreamClass[];
}

export interface PricingDownstreamExcluded {
  tokenId: number;
  tokenName: string;
  siteName: string;
  accountName: string;
  rate: string | null;
  rateSource: string;
  enabled: boolean;
  reason: string;
}

export interface PricingDownstreamReport {
  generatedAt: string;
  window: ReportWindow;
  billing: PricingDownstreamBilling;
  summary: PricingDownstreamSummary;
  keys: PricingDownstreamKey[];
  pairs: PricingDownstreamPair[];
  excluded: PricingDownstreamExcluded[];
}

export type PricingDownstreamCurrentStatus = 'inverted' | 'released' | 'clear' | 'unverified';

// Contract alias: a PairClass snapshot in an archive event has the same shape as the
// downstream-check class row. Amounts and multipliers are decimal strings or null.
export type PricingDownstreamPairClass = PricingDownstreamClass;

export type PricingInversionArchiveSource = 'auto' | 'manual';
export type PricingInversionArchiveState = 'blocked' | 'released';
export type PricingInversionArchiveReleaseReason = 'expired' | 'manual_release' | 'superseded' | 'key_deleted';

// FR-BILL-050: GET /pricing/inversion-archive list item (archive tables only; no live joins).
export interface PricingInversionIncident {
  id: number;
  downstreamKeyId: number;
  downstreamKeyName: string;
  upstreamTokenId: number;
  upstreamTokenName: string;
  siteName: string;
  accountName: string;
  model: string;
  source: PricingInversionArchiveSource;
  state: PricingInversionArchiveState;
  detectedAt: string;
  blockedUntil: string;
  releasedAt?: string;
  releaseReason?: PricingInversionArchiveReleaseReason;
  observeAfter?: string;
  previousIncidentId?: number;
}

export interface PricingInversionArchiveEvent {
  id: number;
  incidentId: number;
  kind: 'blocked' | 'released';
  at: string;
  recordedAt: string;
  source: string;
  reason?: string;
}

// Verdict summary frozen when the automatic incident was opened. It is a write-time
// raw verdict, not the current runtime state of the guard.
export interface PricingInversionArchiveVerdict {
  status: string;
  inverted: boolean;
  weightedInverted: boolean;
  invertedClasses: number;
  weightedInvertedClasses: number;
  comparableClasses: number;
  weightedComparableClasses: number;
  evidence: string;
}

// Automatic snapshots carry the full pair/classes/window/billing/verdict; manual
// snapshots only carry identity fields and a note. Every field beyond the identity
// header is optional so a manual or minimal snapshot is never given fabricated data.
export interface PricingInversionArchiveSnapshot {
  schema: number;
  capturedAt: string;
  trigger: string;
  source: string;
  model: string;
  note?: string;
  window?: ReportWindow;
  billing?: PricingDownstreamBilling;
  pair?: PricingDownstreamPair;
  classes?: PricingDownstreamClass[];
  verdict?: PricingInversionArchiveVerdict;
}

export interface PricingInversionIncidentDetail extends PricingInversionIncident {
  snapshot?: PricingInversionArchiveSnapshot;
  events?: PricingInversionArchiveEvent[];
}

export interface PricingInversionArchiveList {
  generatedAt: string;
  page: number;
  pageSize: number;
  total: number;
  items: PricingInversionIncident[];
}

// GET /pricing/inversion-archive filters. from/to are business-day strings
// (YYYY-MM-DD); positive IDs and valid enum values are validated by the backend.
export interface PricingInversionArchiveQuery {
  page?: number;
  pageSize?: number;
  source?: PricingInversionArchiveSource;
  state?: PricingInversionArchiveState;
  q?: string;
  downstreamKeyId?: number;
  upstreamTokenId?: number;
  model?: string;
  from?: string;
  to?: string;
}

export interface CacheStats {
  matched: number;
  unpriced: number;
  pending: number;
  unknown: number;
  notApplicable: number;
  unreported: number;
  input: number;
  cacheRead: number;
  cacheCreation: number;
  output: number;
  prompt: number;
  inputCostUsd: string | null;
  outputCostUsd: string | null;
  cacheReadCostUsd: string | null;
  cacheCreationCostUsd: string | null;
  cacheCostUsd: string | null;
  listedCostUsd: string | null;
  grossSavedUsd: string | null;
  writePremiumUsd: string | null;
  netSavedUsd: string | null;
  savingsRows: number;
}

export interface CacheDay extends CacheStats {
  day: string;
  state: ReportDayState;
}

export interface CacheGroup extends CacheStats {
  kind: ReportGroupKind;
  name: string;
  detail: string;
  id: number;
  siteId: number;
  accountId: number;
  tokenId: number;
  keyId: number;
}

export interface CacheHour extends CacheStats {
  day: string;
  hour: number;
  model: string;
  siteId: number;
  accountId: number;
  tokenId: number;
  keyId: number;
  siteName: string;
  accountName: string;
  tokenName: string;
  keyName: string;
}

export interface CacheReport {
  hours?: CacheHour[];
  window: ReportWindow;
  totals: CacheStats;
  freshness: ConsumptionFreshness;
  days: CacheDay[];
  models: CacheGroup[];
  sites: CacheGroup[];
  accounts: CacheGroup[];
  tokens: CacheGroup[];
  keys: CacheGroup[];
  generatedAt: string;
}

export interface CacheTrend {
  window: ReportWindow;
  days: CacheDay[];
  generatedAt: string;
}

export interface BillingScope {
  accountId: number;
  accountName: string;
  siteId: number;
  siteName: string;
  model: string;
  day: string;
  page: number;
  pageSize: number;
  total: number;
  scanCount: number;
  nextAt: string | null;
  lastAt: string | null;
  lastError: string;
  approximate: boolean;
  // FR-BILL-005/037：lookback 是正常边界确认阶段；noProgressReads 只统计连续原地重试，
  // stalled 由后端按阈值派生，供日志探针区分真实反复回读与正常回看。
  lookback: boolean;
  noProgressReads: number;
  stalled: boolean;
  paused: boolean;
  pausedReason: string;
  cooldownUntil: string | null;
}

export interface BillingSync {
  enabled: boolean;
  freshness: ConsumptionFreshness;
  scopes: BillingScope[];
  generatedAt: string;
}

// FR-BILL-037 / FR-UI-029: read-only 值班总览 payload. Telemetry null means unknown.
export interface BillingPendingBucket {
  accountId: number;
  accountName: string;
  model: string;
  rows: number;
}

export interface BillingOverviewHour {
  start: string;
  arrivals: number;
  matched: number;
}

export interface BillingLedgerSummary {
  rows: number;
  conflicts: number;
  expired: number;
  pendingKeyMatch: number;
}

export interface BillingReadTelemetry {
  windowHours: number;
  samples: number;
  failures: number;
  avgMs: number;
  p50Ms: number;
  p90Ms: number;
  p95Ms: number;
  maxMs: number;
}

export interface BillingOverview extends BillingSync {
  pendingByModel: BillingPendingBucket[];
  hourly: BillingOverviewHour[];
  ledger: BillingLedgerSummary;
  readTelemetry: BillingReadTelemetry | null;
}

// FR-UI-031 / FR-BILL-038: read-only backfill detail payload behind
// GET /api/v1/admin/billing/backfill-detail. It adds cursor state and recent page-read
// telemetry to the overview shapes; the endpoint never contacts upstream or writes state.
export interface BillingBackfillScope extends BillingScope {
  /** Exact billing_tasks.model spelling (case-sensitive); use this to target manual repair. */
  taskModel: string;
  headTime: string | null;
  headId: number;
  tailTime: string | null;
  tailId: number;
  lookback: boolean;
  checkpointTime: string | null;
  checkpointId: number;
  checkpointHit: boolean;
  cursorVersion: number;
  activeUntil: string | null;
  /** All telemetry rows for this scope in the full rolling 24h window (not capped at 200). */
  readsInWindow: number;
}

export interface BillingBackfillRead {
  readId: string;
  accountId: number;
  accountName: string;
  siteId: number;
  siteName: string;
  model: string;
  /** Exact billing_tasks.model spelling recorded by the worker (case-sensitive). */
  taskModel: string;
  day: string;
  page: number;
  pageSize: number;
  /** "committed" | "failed" (unknown values are tolerated and shown via the raw outcome). */
  outcome: string;
  records: number;
  total: number;
  elapsedMs: number;
  errorCode: string;
  at: string;
  nextPage: number | null;
  scanCount: number;
  checkpointHit: boolean;
  approximate: boolean;
  checkpointId: number;
  checkpointTime: string | null;
  nextAt: string | null;
}

export interface BillingBackfillDetail extends BillingSync {
  pendingByModel: BillingPendingBucket[];
  ledger: BillingLedgerSummary;
  readTelemetry: BillingReadTelemetry | null;
  scopes: BillingBackfillScope[];
  /** Newest-first page reads from the last 24h, hard-capped at 200 rows. */
  reads: BillingBackfillRead[];
}

export interface AccountBillingScopes {
  accountId: number;
  accountName: string;
  options: { pageSize: number };
  paused: boolean;
  pausedReason: string;
  cooldownUntil: string | null;
  scopes: BillingScope[];
}

export interface BillingResumeResult {
  accountId: number;
  resumed: boolean;
  paused: boolean;
}

export interface BillingOptionsResult {
  accountId: number;
  pageSize: number;
}

// FR-BILL-046 / FR-UI-036: explicit administrator cursor repair for one billing task.
export type BillingRepairAction = 'restart_round' | 'clear_checkpoint';

export interface BillingTaskRepairInput {
  accountId: number;
  /** Exact raw spelling from the backfill scope's taskModel, never the display model. */
  model: string;
  day: string;
  action: BillingRepairAction;
  expectedCursorVersion: number;
}

export interface BillingTaskRepairResult {
  accountId: number;
  model: string;
  day: string;
  action: BillingRepairAction;
  previousCursorVersion: number;
  cursorVersion: number;
  page: number;
  total: number;
  scanCount: number;
  checkpointId: number;
  approximate: boolean;
  nextAt: string;
  repairedAt: string;
}

// ---------------------------------------------------------------------------
// FR-UI-013 / FR-UI-034: model pool & routing cockpit (Tower + Atlas).
// One read-only local snapshot returned by GET /model-pool-routing/snapshot.
// Field names deliberately mirror the approved data contract; nullable values
// mean unknown, never zero. No credential or raw upstream error text travels
// in this shape.
// ---------------------------------------------------------------------------

export interface RoutingSnapshotMeta {
  title: string;
  capturedAtUtc: string;
  capturedAtLocal: string;
  timezone: string;
  source: string;
  schema: number;
  windowLocal: string;
  /** FR-UI-034 / DEC-044: traffic window of this snapshot (7d default, 30d or all). */
  window?: RoutingWindow;
  /** Inclusive UTC cutoff of a bounded window; null when window=all. */
  windowStartUtc?: string | null;
}

export type RoutingWindow = '7d' | '30d' | 'all';

export interface RoutingSnapshotOverview {
  sites: number;
  sitesEnabled: number;
  sitesWithAccounts: number;
  sitesWithTraffic: number;
  accounts: number;
  accountsEnabled: number;
  tokens: number;
  tokensEnabled: number;
  tokensDisabled: number;
  tokensWithCatalog: number;
  tokensWithPassed: number;
  tokensWithTraffic: number;
  catalogRows: number;
  catalogNames: number;
  probes: number;
  probesPassed: number;
  probesFailed: number;
  probesRetry: number;
  probesPending: number;
  probeEvents: number;
  probeEventsPassed: number;
  routes: number;
  routesEnabled: number;
  routesWithTraffic: number;
  routesWithZeroTraffic: number;
  routesSingleLane: number;
  lanes: number;
  lanesEnabledFlag: number;
  lanesAllProtocolsPassed: number;
  lanesPartialEvidence: number;
  lanesDisabledParent: number;
  lanesWithTraffic: number;
  lanesChosen: number;
  lanesObservedEligible: number;
  lanesWithRate: number;
  lanesWithAnyPrice: number;
  requests: number;
  succeeded: number;
  cancelled: number;
  outcomeUnknown: number;
  failed: number;
  running: number;
  attempts: number;
  attemptsSucceeded: number;
  promptTokens: number;
  completionTokens: number;
  reasonTotals: Record<string, number>;
  reasonEvaluations: number;
  firstRequestAt: string | null;
  lastRequestAt: string | null;
  firstProbeAt: string | null;
  lastProbeAt: string | null;
  top3Requests: number;
  top3SharePct: number | null;
  anomalies: number;
}

export interface RoutingSnapshotKey {
  id: number;
  name: string;
  enabled: boolean;
  maxRate: number | null;
  strategy: string;
  scopeAllow: string[];
  scopeExclude: string[];
  maxRpm: number;
  maxInflight: number;
  requests: number;
  succeeded: number;
  // The real backend emits only outcome buckets that occurred (a missing bucket
  // means real zero for display aggregation); the mockup fixture lists all five.
  outcomes: {
    succeeded?: number;
    running?: number;
    outcome_unknown?: number;
    failed?: number;
    cancelled?: number;
  };
  models: string[];
  protocols: string[];
}

export interface RoutingSnapshotSite {
  id: number;
  name: string;
  platform: string;
  enabled: boolean;
  accounts: number;
  tokensTotal: number;
  tokensEnabled: number;
  attempts: number;
  lanes: number;
  discovered: number;
  passed: number;
  probes: number;
  rates: Array<number | null>;
  balance: number | null;
  todayActualCost: number | null;
  concurrency: number | null;
  syncedAt: string | null;
}

export interface RoutingSnapshotAccount {
  id: number;
  name: string;
  enabled: boolean;
  siteId: number;
  site: string;
  enabledTokens: number;
  tokens: number;
  syncedAt: string | null;
  balance: number | null;
  frozenBalance: number | null;
  concurrency: number | null;
  rpmLimit: number | null;
  upstreamStatus: string | null;
  todayActualCost: number | null;
  todayOriginalCost: number | null;
  todayRequests: number | null;
  todayTokens: number | null;
  totalActualCost: number | null;
}

export interface RoutingSnapshotToken {
  id: number;
  name: string;
  enabled: boolean;
  siteId: number;
  site: string;
  accountId: number;
  account: string;
  effectiveRate: number | null;
  groupRate: number | null;
  snapshotRate: number | null;
  billingValidUntil: string | null;
  discovered: number;
  available: number;
  enabledCatalog: number;
  catalogNames: string[];
  probes: {
    total: number;
    passed: number;
    failed: number;
    retry: number;
    pending: number;
  };
  attempts: number;
  lanes: number;
}

export interface RoutingLaneEvidence {
  status: string;
  http_status: number;
  error_code: string | null;
  failure_class: string | null;
  tested_at: string | null;
  valid_until: string | null;
  fail_count: number;
  owner: string;
}

export interface RoutingLanePrices {
  inputPriceMicro: number | null;
  outputPriceMicro: number | null;
  cacheReadPriceMicro: number | null;
  cacheWritePriceMicro: number | null;
}

export interface RoutingLaneActual {
  attempts: number;
  succeeded: number;
  outcomeUnknown: number;
  cancelled: number;
  failed: number;
  completionPct: number | null;
  p50TtftMs: number | null;
  p50DurationMs: number | null;
  p95DurationMs: number | null;
  ttftSamples: number;
  requestStatuses: Record<string, number>;
}

export interface RoutingSnapshotLane {
  channelId: number;
  tokenId: number;
  tokenName: string;
  tokenEnabled: boolean;
  siteId: number;
  site: string;
  accountId: number;
  account: string;
  upstreamModel: string;
  priority: number;
  enabled: boolean;
  protocols: string[];
  prices: RoutingLanePrices;
  rate: number | null;
  groupRate: number | null;
  snapshotRate: number | null;
  billingValidUntil: string | null;
  evidence: Record<string, RoutingLaneEvidence | null>;
  observedEligibleIn: number;
  observedChosenIn: number;
  observedReasons: Record<string, number>;
  actual: RoutingLaneActual;
}

export interface RoutingDemandAnomaly {
  requestStatus: string;
  errorCode: string;
  errorClass: string;
  count: number;
}

export interface RoutingRouteDemand {
  total: number;
  succeeded: number;
  cancelled: number;
  outcomeUnknown: number;
  failed: number;
  running: number;
  completionPct: number | null;
  promptTokens: number;
  completionTokens: number;
  avgDurationMs: number | null;
  p50DurationMs: number | null;
  p95DurationMs: number | null;
  p50TtftMs: number | null;
  p95TtftMs: number | null;
  ttftSamples: number;
  firstAt: string | null;
  lastAt: string | null;
  keys: string[];
  protocols: string[];
  reasons: Record<string, number>;
  avgCandidates: number | null;
  eligibleLanes: number;
  chosenLanes: number;
  eligibleIn: Record<string, number>;
  chosenIn: Record<string, number>;
  anomalies: RoutingDemandAnomaly[];
}

export interface RoutingSnapshotRoute {
  id: number;
  name: string;
  enabled: boolean;
  strategy: string;
  settings: {
    strategy: string;
    maxAttempts: number;
    timeoutSeconds: number;
    allowConversion: boolean;
    allowContinuation: boolean;
  };
  createdAt: string;
  demand: RoutingRouteDemand;
  lanes: RoutingSnapshotLane[];
}

export interface RoutingHourlyPoint {
  hour: string;
  succeeded: number;
  cancelled: number;
  outcome_unknown: number;
  failed: number;
  running: number;
  total: number;
}

export interface RoutingProbeEvent {
  token_id: number;
  model: string;
  protocol: string;
  tier: string;
  status: string;
  http_status: number;
  error_code: string | null;
  failure_class: string | null;
  duration_ms: number;
  at: string;
  cost_usd: number | null;
  rate_multiplier: number | null;
  tokenName: string;
  site: string;
}

export interface RoutingSnapshot {
  meta: RoutingSnapshotMeta;
  overview: RoutingSnapshotOverview;
  keys: RoutingSnapshotKey[];
  sites: RoutingSnapshotSite[];
  accounts: RoutingSnapshotAccount[];
  tokens: RoutingSnapshotToken[];
  routes: RoutingSnapshotRoute[];
  hourly: RoutingHourlyPoint[];
  recentProbeEvents: RoutingProbeEvent[];
}

// FR-UP-044 / FR-UI-040: announcements visible to managed Sub2API accounts.
export interface AnnouncementItem {
  id: number;
  title: string;
  content: string;
  notifyMode: 'silent' | 'popup' | string;
  startsAt?: string;
  endsAt?: string;
  readAt?: string;
  // FR-UP-045: ModelHarbor-local read timestamp; never written back to Sub2API.
  localReadAt?: string;
  createdAt: string;
  updatedAt: string;
}

export interface AnnouncementSource {
  accountId: number;
  accountName: string;
  siteId: number;
  siteName: string;
  status: 'ok' | 'failed';
  errorCode?: string;
  announcements: AnnouncementItem[];
}

export interface AnnouncementListResponse {
  generatedAt: string;
  sources: AnnouncementSource[];
}

export interface AnnouncementLocalReadInput {
  siteId: number;
  id: number;
}

export interface AnnouncementLocalReadResponse {
  siteId: number;
  id: number;
  localReadAt: string;
}

// FR-QQ-001~008: QQ official bot platform capability. AppSecret is write-only and
// is never returned by the admin API; access tokens stay on the server.
// FR-QQ-009/010: passive LLM replies use an OpenAI-compatible endpoint; a custom
// API key is write-only and the settings response only reports hasLLMApiKey.
export type QQBotLLMKeySource = 'downstream' | 'custom';

// FR-QQ-010: optional draft for model discovery; omitted fields fall back to the
// saved settings on the server, so a blank saved key never crosses the wire.
export interface QQBotLLMModelsInput {
  baseUrl?: string;
  keySource?: QQBotLLMKeySource;
  downstreamKeyId?: number;
  apiKey?: string;
}

export interface QQBotLLMModelsResponse {
  models: string[];
  total: number;
}

export interface QQBotSettings {
  enabled: boolean;
  appId: string;
  hasAppSecret: boolean;
  callbackUrl: string;
  updatedAt?: string;
  // FR-QQ-009: LLM passive-reply settings; the custom key itself is never returned.
  llmEnabled: boolean;
  llmBaseUrl: string;
  llmKeySource: QQBotLLMKeySource;
  llmDownstreamKeyId: number;
  hasLLMApiKey: boolean;
  llmDefaultModel: string;
  llmHistoryTurns: number;
}

export interface QQBotSettingsInput {
  enabled?: boolean;
  appId?: string;
  appSecret?: string;
  callbackUrl?: string;
  // FR-QQ-009: llmApiKey is write-only; omit it to keep the saved custom key.
  llmEnabled?: boolean;
  llmBaseUrl?: string;
  llmKeySource?: QQBotLLMKeySource;
  llmDownstreamKeyId?: number;
  llmApiKey?: string;
  llmDefaultModel?: string;
  llmHistoryTurns?: number;
}

// FR-LOTTERY-001~008: lottery admin configuration, audit views, and command jobs.
export interface LotterySettings {
  enabled: boolean;
  sub2apiBaseUrl: string;
  hasSub2apiAdminKey: boolean;
  smtpEnabled: boolean;
  smtpHost: string;
  smtpPort: number;
  smtpUsername: string;
  smtpFrom: string;
  smtpFromName: string;
  smtpUseTls: boolean;
  hasSmtpPassword: boolean;
  minUsageDaily: string;
  payoutRatioPercent: string;
  multiplierMin: string;
  multiplierMax: string;
  maxReward: string;
  dailyBudget: string;
  updatedAt?: string;
}

export type LotterySettingsInput = Omit<LotterySettings, 'hasSub2apiAdminKey' | 'hasSmtpPassword' | 'updatedAt'> & {
  sub2apiAdminKey?: string;
  clearSub2apiAdminKey?: boolean;
  smtpPassword?: string;
  clearSmtpPassword?: boolean;
};

export interface LotteryDraw {
  id: number;
  channel: string;
  externalUserId: string;
  email: string;
  platformUserId: number;
  drawDate: string;
  usageWindowStart: string;
  usageWindowEnd: string;
  eligibleUsageUsd: string;
  payoutRatio: string;
  multiplier: string;
  rewardUsd: string;
  status: 'pending' | 'credited' | 'failed' | 'unknown' | 'no_prize';
  idempotencyKey: string;
  failureReason?: string;
  createdAt: string;
  creditedAt?: string;
  updatedAt: string;
}

export interface LotteryBinding {
  id: number;
  channel: string;
  externalUserId: string;
  email: string;
  verifiedAt: string;
  createdAt: string;
  updatedAt: string;
}

export interface LotteryCommandJob {
  id: number;
  eventId: string;
  targetType: string;
  openid: string;
  inboundMessageId: string;
  userOpenid: string;
  content: string;
  status: 'pending' | 'sending' | 'done' | 'failed' | 'unknown';
  responseText?: string;
  resultCode?: string;
  errorMessage?: string;
  createdAt: string;
  finishedAt?: string;
}

export interface LotteryDrawListResponse { draws: LotteryDraw[]; total: number; }
export interface LotteryBindingListResponse { bindings: LotteryBinding[]; total: number; }
export interface LotteryCommandListResponse { commands: LotteryCommandJob[]; total: number; }

export interface QQBotOverview {
  configured: boolean;
  enabled: boolean;
  appId: string;
  hasAppSecret: boolean;
  callbackUrl: string;
  callbackListenerEnabled: boolean;
  callbackPath: string;
  targetCount: number;
  eventCount: number;
  deliveryCount: number;
  failedDeliveryCount: number;
  unknownDeliveryCount: number;
  lastEventAt?: string;
  lastDeliveryAt?: string;
  lastDeliveryStatus?: string;
  lastDeliveryErrorCode?: string;
}

export interface QQBotVerifyResult {
  ok: boolean;
  expiresIn: number;
}

export interface QQBotTarget {
  id: number;
  type: 'c2c' | 'group';
  openid: string;
  name: string;
  enabled: boolean;
  source: 'manual' | 'event';
  lastEventAt?: string;
  createdAt: string;
  updatedAt: string;
}

export interface QQBotTargetInput {
  type: 'c2c' | 'group';
  openid: string;
  name?: string;
  enabled?: boolean;
}

export interface QQBotTargetPatch {
  name?: string;
  enabled?: boolean;
}

export interface QQBotTargetListResponse {
  targets: QQBotTarget[];
  total: number;
}

export interface QQBotDelivery {
  id: number;
  targetId: number;
  targetType: 'c2c' | 'group';
  openid: string;
  targetName: string;
  kind: string;
  content: string;
  status: 'sent' | 'failed' | 'unknown';
  errorCode?: string;
  upstreamCode?: string;
  errorMessage?: string;
  messageId?: string;
  createdAt: string;
  sentAt?: string;
  durationMs: number;
}

export interface QQBotDeliveryListResponse {
  deliveries: QQBotDelivery[];
  total: number;
}

export interface QQBotEvent {
  id: number;
  eventId: string;
  eventType: string;
  messageId?: string;
  userOpenid?: string;
  groupOpenid?: string;
  content?: string;
  occurredAt?: string;
  receivedAt: string;
  payload?: unknown;
}

export interface QQBotEventListResponse {
  events: QQBotEvent[];
  total: number;
}

export interface QQBotEventDetailResponse {
  event: QQBotEvent;
}

// PROP-003 / DEC-056: generic notification rules, recipients and deliveries.
// Balance thresholds and preview balances are decimal strings; `null` means unknown.
export type NotificationRuleKind = 'model.balance_low';
export type NotificationRepeatMode = 'never' | 'fixed';
export type NotificationDeliveryStatus = 'pending' | 'sent' | 'failed' | 'unknown' | 'cancelled';

export interface NotificationRuleInput {
  name: string;
  kind: NotificationRuleKind;
  typeVersion: 1;
  enabled: boolean;
  modelNames: string[];
  includeDisabledAccounts: boolean;
  thresholdUsd: string;
  recoveryThresholdUsd: string;
  maxSnapshotAgeSeconds: number;
  initialEnabled: boolean;
  repeatMode: NotificationRepeatMode;
  repeatIntervalSeconds: number;
  recoveryInitialEnabled: boolean;
  recoveryRepeatMode: NotificationRepeatMode;
  recoveryRepeatIntervalSeconds: number;
  recipientIds: number[];
}

export interface NotificationRule extends NotificationRuleInput {
  id: number;
  currentVersion: number;
  createdAt: string;
  updatedAt: string;
}

export interface NotificationBinding {
  id: number;
  channel: 'qq';
  targetId: number;
  targetName: string;
  targetEnabled: boolean;
  enabled: boolean;
  createdAt: string;
}

export interface NotificationRecipient {
  id: number;
  name: string;
  notes: string;
  enabled: boolean;
  createdAt: string;
  updatedAt: string;
  bindings: NotificationBinding[];
}

// qqTargetId > 0 binds or replaces the single QQ channel; 0 unbinds; omitted leaves it unchanged.
export interface NotificationRecipientInput {
  name: string;
  notes?: string;
  qqTargetId?: number;
}

export interface NotificationRecipientPatch {
  name?: string;
  notes?: string;
  enabled?: boolean;
  qqTargetId?: number;
}

export interface NotificationTestResult {
  ok: boolean;
  status: string;
  errorCode?: string;
}

export interface NotificationPreviewItem {
  accountId: number;
  siteId: number;
  siteName: string;
  accountName: string;
  models: string[];
  balanceUsd: string | null;
  snapshotAt?: string;
  snapshotExpiresAt?: string;
  reasonCode: string;
  matched: boolean;
  issueState: 'normal' | 'low';
  eligibleRecipientCount: number;
}

export interface NotificationPreview {
  items: NotificationPreviewItem[];
  evaluatedAt: string;
}

export interface NotificationIssue {
  id: number;
  ruleId: number;
  ruleName: string;
  ruleVersion: number;
  accountId: number;
  siteId: number;
  siteName: string;
  accountName: string;
  modelNames: string[];
  state: 'low' | 'resolved';
  openedAt: string;
  resolvedAt?: string;
  openedSnapshotAt: string;
  resolvedSnapshotAt?: string;
  lastBalanceUsd?: string;
  lastSnapshotAt?: string;
  lastEvalAt?: string;
  lastReasonCode: string;
  notifyReasonCode?: string;
}

export interface NotificationDelivery {
  id: number;
  ruleId: number;
  ruleName: string;
  ruleVersion: number;
  recipientId: number;
  recipientName: string;
  channel: 'qq';
  targetId: number;
  targetName: string;
  issueId: number;
  accountId: number;
  accountName: string;
  kind: 'low' | 'recovery';
  cycle: number;
  status: NotificationDeliveryStatus;
  reasonCode?: string;
  errorCode?: string;
  upstreamCode?: string;
  messageId?: string;
  content: string;
  createdAt: string;
  sentAt?: string;
  lastAttemptAt?: string;
  attemptCount: number;
}

export interface NotificationOverview {
  ruleCount: number;
  enabledRuleCount: number;
  recipientCount: number;
  activeIssueCount: number;
  pendingCount: number;
  failedCount: number;
  unknownCount: number;
  qqReady: boolean;
}

export interface NotificationRecipientListResponse {
  recipients: NotificationRecipient[];
  total: number;
}

export interface NotificationRuleListResponse {
  rules: NotificationRule[];
  total: number;
}

export interface NotificationIssueListResponse {
  issues: NotificationIssue[];
  total: number;
}

export interface NotificationDeliveryListResponse {
  notifications: NotificationDelivery[];
  total: number;
}
