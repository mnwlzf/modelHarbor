import { del, get, patch, post, put, request, withQuery } from './client';
import type {
  Account,
  AccountBillingScopes,
  AccountSession,
  AnnouncementListResponse,
  AnnouncementLocalReadInput,
  AnnouncementLocalReadResponse,
  BillingBackfillDetail,
  BillingOptionsResult,
  BillingOverview,
  BillingResumeResult,
  BillingSync,
  BillingTaskRepairInput,
  BillingTaskRepairResult,
  BulkCreateKeysInput,
  BulkCreateKeysResult,
  CacheReport,
  CacheTrend,
  ChannelHealth,
  ConnectAccountInput,
  ConnectAccountResult,
  ConsumptionRecordPage,
  ConsumptionReport,
  CredentialUpdateInput,
  CredentialUpdateResult,
  DeleteResult,
  GatewayPreview,
  GatewaySettings,
  KeyGroupsResponse,
  KeyInflightSnapshot,
  KeyItem,
  KeyModelMapping,
  KeyModelMappingPage,
  KeyModelTargetOptionPage,
  KeyPolicy,
  KeyPreview,
  KeyScopeKeyPage,
  KeySources,
  LotteryBindingListResponse,
  LotteryCommandListResponse,
  LotteryDrawListResponse,
  LotterySettings,
  LotterySettingsInput,
  ManagementSettings,
  ManagementState,
  ModelCatalog,
  ModelPoolConfig,
  ModelPoolsResponse,
  NotificationDelivery,
  NotificationDeliveryListResponse,
  NotificationIssueListResponse,
  NotificationOverview,
  NotificationPreview,
  NotificationRecipient,
  NotificationRecipientInput,
  NotificationRecipientListResponse,
  NotificationRecipientPatch,
  NotificationRule,
  NotificationRuleInput,
  NotificationRuleListResponse,
  NotificationTestResult,
  PlatformDetect,
  PricingBenchmarkReport,
  PricingDownstreamReport,
  PricingInversionArchiveList,
  PricingInversionArchiveQuery,
  PricingInversionIncidentDetail,
  PricingRecordPage,
  PricingReport,
  PricingSeries,
  PricingStandardsStatus,
  ProbeFlowLedger,
  ProbeFlowMatrix,
  ProbeFlowOverview,
  ProbeSettings,
  ProbeTargetsResponse,
  ProbeTimeline,
  ProfitReport,
  ProfitSettings,
  ProfitSettingsInput,
  ProfitMarginReport,
  ProfitRules,
  ProfitDirectory,
  ProfitDirectoryAccount,
  QQBotDelivery,
  QQBotDeliveryListResponse,
  QQBotEventDetailResponse,
  QQBotEventListResponse,
  QQBotLLMModelsInput,
  QQBotLLMModelsResponse,
  QQBotOverview,
  QQBotSettings,
  QQBotSettingsInput,
  QQBotTarget,
  QQBotTargetInput,
  QQBotTargetListResponse,
  QQBotTargetPatch,
  QQBotVerifyResult,
  ReportPageQuery,
  ReportQuery,
  RequestFilters,
  RequestPurgeExecuteInput,
  RequestPurgeInput,
  RequestPurgePreview,
  RequestPurgeResult,
  RequestListResponse,
  RequestRecord,
  RequestSummary,
  RetentionSettings,
  Route,
  RouteGatewayResponse,
  RouteHealth,
  RoutePreview,
  RoutingSnapshot,
  RoutingWindow,
  SchedulerResponse,
  SessionVerifyResult,
  Site,
  SiteOptions,
  StatusResponse,
  SyncJobsResponse,
  SyncResponse,
  TokenGatewaySettings,
  TokenModel,
  TokenModelPool,
  TokenUpdateInput,
  TokenUpdateResult,
  UpdateSessionInput,
  UpstreamToken,
} from './types';

const ADMIN = '/api/v1/admin';

export const api = {
  validateAdminToken: (token: string) =>
    request<StatusResponse>(`${ADMIN}/status`, {
      method: 'GET',
      headers: { Authorization: `Bearer ${token}` },
    }, { auth: false }),
  status: () => get<StatusResponse>(`${ADMIN}/status`),
  gatewaySettings: () => get<GatewaySettings>(`${ADMIN}/settings/gateway`),
  updateGatewaySettings: (input: Partial<GatewaySettings>) =>
    put<GatewaySettings>(`${ADMIN}/settings/gateway`, input),
  retentionSettings: () => get<RetentionSettings>(`${ADMIN}/settings/retention`),
  updateRetentionSettings: (input: Partial<RetentionSettings>) =>
    put<RetentionSettings>(`${ADMIN}/settings/retention`, input),
  // FR-POOL-038/039: global probe strategy. PUT accepts any subset of fields.
  probeSettings: () => get<ProbeSettings>(`${ADMIN}/settings/probe`),
  updateProbeSettings: (input: Partial<ProbeSettings>) =>
    put<ProbeSettings>(`${ADMIN}/settings/probe`, input),
  profitReport: (input: { start: string; end: string }) =>
    get<ProfitReport>(withQuery(`${ADMIN}/profit`, input)),
  profitMargin: (input: { start: string; end: string }) =>
    get<ProfitMarginReport>(withQuery(`${ADMIN}/profit/margin`, input)),
  profitScope: () => get<ProfitRules>(`${ADMIN}/profit/scope`),
  updateProfitScope: (input: ProfitRules) =>
    put<ProfitRules>(`${ADMIN}/profit/scope`, input),
  profitDirectory: () => get<ProfitDirectory>(`${ADMIN}/profit/directory`),
  profitAccount: (id: string) => get<ProfitDirectoryAccount | null>(`${ADMIN}/profit/accounts/${encodeURIComponent(id)}`),
  profitSettings: () => get<ProfitSettings>(`${ADMIN}/profit/settings`),
  updateProfitSettings: (input: ProfitSettingsInput) =>
    put<ProfitSettings>(`${ADMIN}/profit/settings`, input),
  scheduler: () => get<SchedulerResponse>(`${ADMIN}/scheduler`),
  // FR-POOL-040: KeyScope model mappings. Every list is server-paginated and searched by
  // `q`; a write takes effect for the key's next requests immediately and never touches
  // another key or creates a route.
  keyModelMappingKeys: (query: { page?: number; pageSize?: number; q?: string } = {}) =>
    get<KeyScopeKeyPage>(withQuery(`${ADMIN}/key-model-mappings/keys`, query)),
  keyModelMappings: (query: { keyId: number; page?: number; pageSize?: number; q?: string }) =>
    get<KeyModelMappingPage>(withQuery(`${ADMIN}/key-model-mappings`, query)),
  keyModelMappingTargets: (query: {
    keyId: number;
    page?: number;
    pageSize?: number;
    q?: string;
  }) => get<KeyModelTargetOptionPage>(withQuery(`${ADMIN}/key-model-mappings/targets`, query)),
  createKeyModelMapping: (input: { keyId: number; sourceModel: string; targetModel: string }) =>
    post<KeyModelMapping>(`${ADMIN}/key-model-mappings`, input),
  updateKeyModelMapping: (
    id: number,
    input: { sourceModel: string; targetModel: string },
  ) => put<KeyModelMapping>(`${ADMIN}/key-model-mappings/${id}`, input),
  deleteKeyModelMapping: (id: number) =>
    del<{ deleted: true; id: number }>(`${ADMIN}/key-model-mappings/${id}`),

  listSites: () => get<{ sites: Site[]; total: number }>(`${ADMIN}/sites`),
  createSite: (input: { name: string; platform: string; baseUrl: string; enabled?: boolean; options?: SiteOptions }) =>
    post<{ site: Site }>(`${ADMIN}/sites`, input),
  detectPlatform: (baseUrl: string) => post<PlatformDetect>(`${ADMIN}/sites/detect`, { baseUrl }),
  updateSite: (
    id: number,
    input: { name?: string; platform?: string; baseUrl?: string; enabled?: boolean; options?: SiteOptions },
  ) => put<{ site: Site }>(`${ADMIN}/sites/${id}`, input),
  deleteSite: (id: number) => del<void>(`${ADMIN}/sites/${id}`),

  listAccounts: (siteId: number) =>
    get<{ accounts: Account[]; total: number }>(`${ADMIN}/sites/${siteId}/accounts`),
  createAccount: (siteId: number, input: { name: string; credential?: string; enabled?: boolean }) =>
    post<{ account: Account }>(`${ADMIN}/sites/${siteId}/accounts`, input),
  verifyAccount: (siteId: number, accessToken: string) =>
    post<SessionVerifyResult>(`${ADMIN}/sites/${siteId}/accounts/verify`, { accessToken }),
  connectAccount: (siteId: number, input: ConnectAccountInput) =>
    post<ConnectAccountResult>(`${ADMIN}/sites/${siteId}/accounts/connect`, input),
  updateAccount: (id: number, input: { name?: string; credential?: string; enabled?: boolean }) =>
    put<{ account: Account }>(`${ADMIN}/accounts/${id}`, input),
  deleteAccount: (id: number) => del<void>(`${ADMIN}/accounts/${id}`),
  accountManagement: (id: number) => get<ManagementState>(`${ADMIN}/accounts/${id}/management`),
  updateAccountManagement: (id: number, input: ManagementSettings) =>
    put<ManagementState>(`${ADMIN}/accounts/${id}/management`, input),
  accountSession: (id: number) => get<AccountSession>(`${ADMIN}/accounts/${id}/session`),
  updateAccountSession: (id: number, input: UpdateSessionInput) =>
    put<AccountSession>(`${ADMIN}/accounts/${id}/session`, input),
  refreshAccountSession: (id: number) =>
    post<AccountSession>(`${ADMIN}/accounts/${id}/session/refresh`),
  updateAccountCredential: (id: number, input: CredentialUpdateInput) =>
    put<CredentialUpdateResult>(`${ADMIN}/accounts/${id}/credential`, input),
  accountKeyGroups: (id: number) => get<KeyGroupsResponse>(`${ADMIN}/accounts/${id}/key-groups`),
  bulkCreateAccountKeys: (id: number, input: BulkCreateKeysInput) =>
    post<BulkCreateKeysResult>(`${ADMIN}/accounts/${id}/keys/bulk`, input),

  listTokens: (accountId: number) =>
    get<{ tokens: UpstreamToken[]; total: number }>(`${ADMIN}/accounts/${accountId}/tokens`),
  createToken: (accountId: number, input: { name: string; credential: string; enabled?: boolean; isDefault?: boolean }) =>
    post<{ token: UpstreamToken }>(`${ADMIN}/accounts/${accountId}/tokens`, input),
  updateToken: (id: number, input: TokenUpdateInput) =>
    put<TokenUpdateResult>(`${ADMIN}/tokens/${id}`, input),
  setTokenEnabled: (id: number, enabled: boolean) =>
    patch<TokenUpdateResult>(`${ADMIN}/tokens/${id}`, { enabled }),
  deleteToken: (id: number) => del<void>(`${ADMIN}/tokens/${id}`),
  tokenSecret: (id: number) => get<{ secret: string }>(`${ADMIN}/tokens/${id}/secret`),
  tokenModels: (id: number) => get<{ models: TokenModel[]; total: number }>(`${ADMIN}/tokens/${id}/models`),
  refreshTokenModels: (id: number) =>
    post<{ models: TokenModel[]; total: number }>(`${ADMIN}/tokens/${id}/models`),
  patchTokenModels: (id: number, input: { names: string[]; enabled: boolean }) =>
    patch<{ models: TokenModel[]; total: number }>(`${ADMIN}/tokens/${id}/models`, input),
  probeTargets: (id: number) => get<ProbeTargetsResponse>(`${ADMIN}/tokens/${id}/probe-targets`),
  tokenGateway: (id: number) => get<TokenGatewaySettings>(`${ADMIN}/tokens/${id}/gateway`),
  updateTokenGateway: (id: number, input: TokenGatewaySettings) =>
    put<TokenGatewaySettings>(`${ADMIN}/tokens/${id}/gateway`, input),
  inspectTokenBilling: (id: number, upstreamId: number) =>
    post<TokenGatewaySettings>(`${ADMIN}/tokens/${id}/inspect-billing`, { upstreamId }),

  syncAccount: (id: number, options: { billing?: boolean } = {}) =>
    post<SyncResponse>(
      withQuery(`${ADMIN}/accounts/${id}/sync`, { billing: options.billing === false ? 'false' : undefined }),
    ),
  syncSite: (id: number) => post<SyncResponse>(`${ADMIN}/sites/${id}/sync`),
  syncAll: () => post<SyncResponse>(`${ADMIN}/sync`),
  syncJobs: () => get<SyncJobsResponse>(`${ADMIN}/sync-jobs`),

  listPools: (query: { page?: number; pageSize?: number; search?: string; reach?: string; siteId?: number } = {}) =>
    get<ModelPoolsResponse>(withQuery(`${ADMIN}/model-pools`, query)),
  tokenModelPool: (tokenId: number) => get<TokenModelPool>(`${ADMIN}/tokens/${tokenId}/model-pool`),
  updateTokenModelPool: (tokenId: number, input: { version: number } & ModelPoolConfig) =>
    put<{ tokenId: number; version: number; config: ModelPoolConfig }>(
      `${ADMIN}/tokens/${tokenId}/model-pool`,
      input,
    ),
  resetProbe: (tokenId: number) =>
    post<{ reset: boolean; tokenId: number; targets: number }>(`${ADMIN}/tokens/${tokenId}/probe-reset`),

  listRoutes: () => get<{ routes: Route[]; total: number }>(`${ADMIN}/routes`),
  // FR-UI-034: one local read-only snapshot for the model-pool & routing page.
  // DEC-044: window=7d|30d|all bounds only traffic aggregation; default 7d.
  modelPoolRoutingSnapshot: (window: RoutingWindow = '7d') =>
    request<RoutingSnapshot>(`${ADMIN}/model-pool-routing/snapshot?window=${window}`, {
      method: 'GET',
      cache: 'no-store',
    }),
  routeGateway: (id: number) => get<RouteGatewayResponse>(`${ADMIN}/routes/${id}/gateway`),
  updateRouteGateway: (id: number, input: RouteGatewayResponse['settings']) =>
    put<{ routeId: number; settings: RouteGatewayResponse['settings'] }>(
      `${ADMIN}/routes/${id}/gateway`,
      input,
    ),
  patchRoute: (id: number, enabled: boolean) =>
    patch<{ routeId: number; enabled: boolean }>(`${ADMIN}/routes/${id}`, { enabled }),
  deleteRoute: (id: number) => del<DeleteResult>(`${ADMIN}/routes/${id}`),
  routePreview: (id: number) => post<RoutePreview>(`${ADMIN}/routes/${id}/preview`),
  routeGatewayPreview: (id: number, input: { keyId: number; protocol: string; input: number; output: number }) =>
    post<GatewayPreview>(`${ADMIN}/routes/${id}/gateway-preview`, input),
  routeHealth: (id: number) =>
    get<{ routeId: number; model: string; health: RouteHealth; channels: ChannelHealth[] }>(
      `${ADMIN}/routes/${id}/health`,
    ),
  resetCooldown: (id: number, input: { channelId?: number; scope?: string }) =>
    post<{ reset: boolean; scope: string }>(`${ADMIN}/routes/${id}/cooldown-reset`, input),

  listKeys: () => get<KeyItem[]>(`${ADMIN}/downstream-keys`),
  // FR-UI-014：只读进程内并发快照，不查库、不重算目录；页面独立轮询，不触发完整列表重取。
  keyInflight: () => get<KeyInflightSnapshot>(`${ADMIN}/downstream-keys/inflight`),
  getKey: (id: number) => get<{ key: KeyPolicy }>(`${ADMIN}/downstream-keys/${id}`),
  createKey: (input: KeyPolicy) =>
    post<{ key: KeyPolicy; secret: string }>(`${ADMIN}/downstream-keys`, input),
  updateKey: (id: number, input: KeyPolicy) =>
    put<{ key: KeyPolicy }>(`${ADMIN}/downstream-keys/${id}`, input),
  patchKey: (id: number, input: { enabled?: boolean; revoke?: boolean }) =>
    patch<{ key: KeyPolicy }>(`${ADMIN}/downstream-keys/${id}`, input),
  deleteKey: (id: number) => del<DeleteResult>(`${ADMIN}/downstream-keys/${id}`),
  revealKeySecret: (id: number) => get<{ secret: string }>(`${ADMIN}/downstream-keys/${id}/secret`),
  rotateKey: (id: number) => post<{ secret: string }>(`${ADMIN}/downstream-keys/${id}/rotate`),
  // FR-DK-038：手动临时禁用/解除倒挂保护（30 分钟；其他模型/上游 Key 不受影响）。
  disableKeyInversionBlock: (id: number, input: { tokenId: number; model: string }) =>
    post<{ key: KeyPolicy }>(`${ADMIN}/downstream-keys/${id}/inversion-blocks/disable`, input),
  releaseKeyInversionBlock: (id: number, input: { tokenId: number; model: string }) =>
    post<{ key: KeyPolicy }>(`${ADMIN}/downstream-keys/${id}/inversion-blocks/release`, input),
  previewKey: (input: Partial<KeyPolicy>, signal?: AbortSignal) =>
    request<KeyPreview>(`${ADMIN}/downstream-keys/preview`, {
      method: 'POST',
      body: JSON.stringify(input),
      signal,
    }),
  modelCatalog: () => get<ModelCatalog>(`${ADMIN}/model-catalog`),
  keySources: () => get<KeySources>(`${ADMIN}/key-sources`),

  listRequests: (filters: RequestFilters = {}) =>
    get<RequestListResponse>(withQuery(`${ADMIN}/requests`, filters)),
  requestSummary: (filters: RequestFilters = {}) =>
    get<RequestSummary>(withQuery(`${ADMIN}/requests/summary`, filters)),
  requestDetail: (id: number) => get<RequestRecord>(`${ADMIN}/requests/${id}`),
  requestPurgePreview: (input: RequestPurgeInput = {}) =>
    post<RequestPurgePreview>(`${ADMIN}/requests/purge/preview`, input),
  purgeRequests: (input: RequestPurgeExecuteInput) =>
    post<RequestPurgeResult>(`${ADMIN}/requests/purge`, input),

  probeFlowOverview: () => get<ProbeFlowOverview>(`${ADMIN}/probe-flow/overview`),
  probeFlowMatrix: () => get<ProbeFlowMatrix>(`${ADMIN}/probe-flow/matrix`),
  probeFlowTimeline: (query: { limit?: number; tokenId?: number } = {}) =>
    get<ProbeTimeline>(withQuery(`${ADMIN}/probe-flow/timeline`, query)),
  // FR-UI-030: one read-only snapshot for /runtime/probe; no query params, no upstream call.
  probeFlowLedger: () => get<ProbeFlowLedger>(`${ADMIN}/probe-flow/ledger`),

  // M2 billing reports (plan-m2 §4). Read-only; none of these triggers an upstream call.
  consumption: (query: ReportQuery) =>
    get<ConsumptionReport>(withQuery(`${ADMIN}/consumption`, query)),
  consumptionRecords: (query: ReportPageQuery) =>
    get<ConsumptionRecordPage>(withQuery(`${ADMIN}/consumption/records`, query)),
  pricing: (query: ReportQuery) => get<PricingReport>(withQuery(`${ADMIN}/pricing`, query)),
  pricingRecords: (query: ReportPageQuery) =>
    get<PricingRecordPage>(withQuery(`${ADMIN}/pricing/records`, query)),
  pricingSeries: (query: ReportQuery & { model: string }) =>
    get<PricingSeries>(withQuery(`${ADMIN}/pricing/series`, query)),
  // Window-only read models: standard-price anchor and downstream-key inversion never
  // accept site/account/model/key filters (contract .tmp/plan-b-contract.md §1, §2).
  pricingStandardCheck: (query: { start: string; end: string }) =>
    get<PricingBenchmarkReport>(withQuery(`${ADMIN}/pricing/standard-check`, query)),
  pricingDownstreamCheck: (query: { start: string; end: string }) =>
    get<PricingDownstreamReport>(withQuery(`${ADMIN}/pricing/downstream-check`, query)),
  // FR-BILL-050: read-only inversion incident archive (frozen snapshots, no live joins).
  // The list is requested only when the archive tab is mounted; detail only on row click.
  pricingInversionArchive: (query: PricingInversionArchiveQuery = {}) =>
    get<PricingInversionArchiveList>(withQuery(`${ADMIN}/pricing/inversion-archive`, query)),
  pricingInversionArchiveDetail: (id: number) =>
    get<PricingInversionIncidentDetail>(`${ADMIN}/pricing/inversion-archive/${encodeURIComponent(String(id))}`),
  pricingStandards: () => get<PricingStandardsStatus>(`${ADMIN}/pricing/standards`),
  cache: (query: ReportQuery & { includeHours?: boolean }) => get<CacheReport>(withQuery(`${ADMIN}/cache`, query)),
  cacheTrend: (query: ReportQuery & { limit?: number }) =>
    get<CacheTrend>(withQuery(`${ADMIN}/cache/trend`, query)),
  billingSync: () => get<BillingSync>(`${ADMIN}/billing-sync`),
  billingOverview: () => get<BillingOverview>(`${ADMIN}/billing/overview`),
  billingBackfillDetail: () => get<BillingBackfillDetail>(`${ADMIN}/billing/backfill-detail`),
  // FR-BILL-046: explicit cursor repair of one billing task; only local DB state is changed.
  repairBillingTask: (input: BillingTaskRepairInput) =>
    post<BillingTaskRepairResult>(`${ADMIN}/billing/tasks/repair`, input),
  accountBillingScopes: (id: number) =>
    get<AccountBillingScopes>(`${ADMIN}/accounts/${id}/billing-scopes`),
  resumeAccountBilling: (id: number) =>
    post<BillingResumeResult>(`${ADMIN}/accounts/${id}/billing-resume`),
  updateAccountBillingOptions: (id: number, pageSize: number) =>
    put<BillingOptionsResult>(`${ADMIN}/accounts/${id}/billing-options`, { pageSize }),

  // FR-UP-044 / FR-UI-040: read-only aggregate of announcements visible to managed
  // Sub2API accounts. The backend contacts upstream per source; the browser never does.
  announcements: () => get<AnnouncementListResponse>(`${ADMIN}/announcements`),
  // FR-UP-045: mark an announcement read inside ModelHarbor only; never calls upstream.
  markAnnouncementRead: (input: AnnouncementLocalReadInput) =>
    post<AnnouncementLocalReadResponse>(`${ADMIN}/announcements/read`, input),

  // QQ official bot platform (FR-QQ-001~008). Secrets are write-only: the settings
  // response only reports hasAppSecret, and access tokens never reach the browser.
  qqbotOverview: () => get<QQBotOverview>(`${ADMIN}/qqbot/overview`),
  // FR-LOTTERY-001~008: secrets are write-only; list views are bounded audit snapshots.
  lotterySettings: () => get<LotterySettings>(`${ADMIN}/lottery/settings`),
  updateLotterySettings: (input: LotterySettingsInput) =>
    put<LotterySettings>(`${ADMIN}/lottery/settings`, input),
  testLotterySmtp: () => post<{ ok: boolean }>(`${ADMIN}/lottery/smtp/test`),
  lotteryDraws: (limit = 50) =>
    get<LotteryDrawListResponse>(withQuery(`${ADMIN}/lottery/draws`, { limit })),
  lotteryBindings: (limit = 50) =>
    get<LotteryBindingListResponse>(withQuery(`${ADMIN}/lottery/bindings`, { limit })),
  lotteryCommands: (limit = 50) =>
    get<LotteryCommandListResponse>(withQuery(`${ADMIN}/lottery/commands`, { limit })),
  qqbotSettings: () => get<QQBotSettings>(`${ADMIN}/qqbot/settings`),
  updateQqbotSettings: (input: QQBotSettingsInput) =>
    put<QQBotSettings>(`${ADMIN}/qqbot/settings`, input),
  verifyQqbot: () => post<QQBotVerifyResult>(`${ADMIN}/qqbot/verify`),
  qqbotLLMModels: (input: QQBotLLMModelsInput) =>
    post<QQBotLLMModelsResponse>(`${ADMIN}/qqbot/llm/models`, input),
  qqbotTargets: () => get<QQBotTargetListResponse>(`${ADMIN}/qqbot/targets`),
  createQqbotTarget: (input: QQBotTargetInput) =>
    post<{ target: QQBotTarget }>(`${ADMIN}/qqbot/targets`, input),
  updateQqbotTarget: (id: number, input: QQBotTargetPatch) =>
    patch<{ target: QQBotTarget }>(`${ADMIN}/qqbot/targets/${id}`, input),
  deleteQqbotTarget: (id: number) =>
    del<{ deleted: boolean }>(`${ADMIN}/qqbot/targets/${id}`),
  sendQqbotMessage: (input: { targetId: number; content: string }) =>
    post<{ delivery: QQBotDelivery }>(`${ADMIN}/qqbot/send`, input),
  qqbotEvents: (limit = 100) =>
    get<QQBotEventListResponse>(withQuery(`${ADMIN}/qqbot/events`, { limit })),
  qqbotEvent: (id: number) =>
    get<QQBotEventDetailResponse>(`${ADMIN}/qqbot/events/${encodeURIComponent(String(id))}`),
  qqbotDeliveries: (limit = 100) =>
    get<QQBotDeliveryListResponse>(withQuery(`${ADMIN}/qqbot/deliveries`, { limit })),

  // PROP-003 / DEC-056: generic notifications. Rules are full replacements on PUT;
  // preview is read-only and never creates a notification or a delivery.
  notificationOverview: () => get<NotificationOverview>(`${ADMIN}/notifications/overview`),
  notificationRecipients: () =>
    get<NotificationRecipientListResponse>(`${ADMIN}/notifications/recipients`),
  createNotificationRecipient: (input: NotificationRecipientInput) =>
    post<{ recipient: NotificationRecipient }>(`${ADMIN}/notifications/recipients`, input),
  updateNotificationRecipient: (id: number, input: NotificationRecipientPatch) =>
    patch<{ recipient: NotificationRecipient }>(
      `${ADMIN}/notifications/recipients/${encodeURIComponent(String(id))}`,
      input,
    ),
  testNotificationRecipient: (id: number) =>
    post<NotificationTestResult>(
      `${ADMIN}/notifications/recipients/${encodeURIComponent(String(id))}/test`,
    ),
  notificationRules: () => get<NotificationRuleListResponse>(`${ADMIN}/notifications/rules`),
  createNotificationRule: (input: NotificationRuleInput) =>
    post<{ rule: NotificationRule }>(`${ADMIN}/notifications/rules`, input),
  updateNotificationRule: (id: number, input: NotificationRuleInput) =>
    put<{ rule: NotificationRule }>(
      `${ADMIN}/notifications/rules/${encodeURIComponent(String(id))}`,
      input,
    ),
  previewNotificationRule: (input: NotificationRuleInput) =>
    post<NotificationPreview>(`${ADMIN}/notifications/rules/preview`, input),
  notificationIssues: (limit = 100) =>
    get<NotificationIssueListResponse>(withQuery(`${ADMIN}/notifications/issues`, { limit })),
  notificationDeliveries: (limit = 100) =>
    get<NotificationDeliveryListResponse>(
      withQuery(`${ADMIN}/notifications/notifications`, { limit }),
    ),
  retryNotification: (id: number) =>
    post<{ notification: NotificationDelivery }>(
      `${ADMIN}/notifications/notifications/${encodeURIComponent(String(id))}/retry`,
    ),
};
