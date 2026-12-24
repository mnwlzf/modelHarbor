package persistence

import (
	"context"
	"database/sql"
	"strings"
	"time"

	"modelharbor/internal/domain"
)

// model_pool_routing.go 提供「模型池与路由」单页（路由塔台 + 池谱）一次加载的本地只读快照。
//
// 契约来源：mockups/model-pool-routing-redesign/data.json 的 top-level / nested keys。
// 本文件只做只读 SELECT（不联网、不写库、不触发目录版本、不清理冷却），并把真实 SQLite
// 行聚合成与 mockup 字段形状一致的 DTO；派生口径与缺口见 .tmp/model-pool-routing/backend-notes.md。
//
// 不变量：
//   - 未知 ≠ 0：无快照的金额/倍率、无样本的百分比/分位数输出 null，真实 0 保留 0；
//   - 金额只透传管理快照里的上游美元数值，不换算本地微单位；倍率只透传 number；
//   - 不读取/不输出 key_hash、secret、credential、base_url、请求正文、模型输出、上游原始错误文本；
//   - 错误码只输出稳定枚举（probe/attempt 的 error_code / errorClass），不输出原始错误消息。

// ModelPoolRoutingSchemaVersion 是快照契约版本（meta.schema）。
// v2（DEC-044）：meta 增加 window / windowStartUtc，流量统计按 window 收取。
const ModelPoolRoutingSchemaVersion = 2

// ModelPoolRoutingRecentProbeEvents 是 recentProbeEvents 的条数（最新 N 条事件，id DESC）。
const ModelPoolRoutingRecentProbeEvents = 24

// 快照 meta 的稳定文案；source 只陈述本端点事实，不冒充外部备份校验结果。
const (
	modelPoolRoutingTitle  = "模型池与路由 · 真实运行快照"
	modelPoolRoutingSource = "ModelHarbor 本地 SQLite 只读查询；不联网、不写库"
)

// ModelPoolRoutingSnapshot 是 GET /api/v1/admin/model-pool-routing/snapshot 的完整响应。
type ModelPoolRoutingSnapshot struct {
	Meta              ModelPoolRoutingMeta         `json:"meta"`
	Overview          ModelPoolRoutingOverview     `json:"overview"`
	Keys              []ModelPoolRoutingKey        `json:"keys"`
	Sites             []ModelPoolRoutingSite       `json:"sites"`
	Accounts          []ModelPoolRoutingAccount    `json:"accounts"`
	Tokens            []ModelPoolRoutingToken      `json:"tokens"`
	Routes            []ModelPoolRoutingRoute      `json:"routes"`
	Hourly            []ModelPoolRoutingHour       `json:"hourly"`
	RecentProbeEvents []ModelPoolRoutingProbeEvent `json:"recentProbeEvents"`
}

// ModelPoolRoutingMeta 是快照元信息；所有时间均为 UTC RFC3339Nano，展示时区按业务时区配置。
type ModelPoolRoutingMeta struct {
	Title           string    `json:"title"`
	CapturedAtUTC   time.Time `json:"capturedAtUtc"`
	CapturedAtLocal string    `json:"capturedAtLocal"`
	Timezone        string    `json:"timezone"`
	Source          string    `json:"source"`
	Schema          int       `json:"schema"`
	// WindowLocal 是所选流量窗口内实际出现的首末请求时刻（业务时区文本）；无请求时为 "—"。
	WindowLocal string `json:"windowLocal"`
	// Window 是本次流量统计窗口：7d / 30d / all（FR-UI-034 / DEC-044）。
	Window string `json:"window"`
	// WindowStartUTC 是有界窗口的包含式起点（UTC）；window=all 时为 null。
	WindowStartUTC *time.Time `json:"windowStartUtc"`
}

// ModelPoolRoutingOverview 是供给/候选/实流的总览计数；全部来自真实行。
type ModelPoolRoutingOverview struct {
	Sites                 int            `json:"sites"`
	SitesEnabled          int            `json:"sitesEnabled"`
	SitesWithAccounts     int            `json:"sitesWithAccounts"`
	SitesWithTraffic      int            `json:"sitesWithTraffic"`
	Accounts              int            `json:"accounts"`
	AccountsEnabled       int            `json:"accountsEnabled"`
	Tokens                int            `json:"tokens"`
	TokensEnabled         int            `json:"tokensEnabled"`
	TokensDisabled        int            `json:"tokensDisabled"`
	TokensWithCatalog     int            `json:"tokensWithCatalog"`
	TokensWithPassed      int            `json:"tokensWithPassed"`
	TokensWithTraffic     int            `json:"tokensWithTraffic"`
	CatalogRows           int            `json:"catalogRows"`
	CatalogNames          int            `json:"catalogNames"`
	Probes                int            `json:"probes"`
	ProbesPassed          int            `json:"probesPassed"`
	ProbesFailed          int            `json:"probesFailed"`
	ProbesRetry           int            `json:"probesRetry"`
	ProbesPending         int            `json:"probesPending"`
	ProbeEvents           int            `json:"probeEvents"`
	ProbeEventsPassed     int            `json:"probeEventsPassed"`
	Routes                int            `json:"routes"`
	RoutesEnabled         int            `json:"routesEnabled"`
	RoutesWithTraffic     int            `json:"routesWithTraffic"`
	RoutesWithZeroTraffic int            `json:"routesWithZeroTraffic"`
	RoutesSingleLane      int            `json:"routesSingleLane"`
	Lanes                 int            `json:"lanes"`
	LanesEnabledFlag      int            `json:"lanesEnabledFlag"`
	LanesAllProtocolsPass int            `json:"lanesAllProtocolsPassed"`
	LanesPartialEvidence  int            `json:"lanesPartialEvidence"`
	LanesDisabledParent   int            `json:"lanesDisabledParent"`
	LanesWithTraffic      int            `json:"lanesWithTraffic"`
	LanesChosen           int            `json:"lanesChosen"`
	LanesObservedEligible int            `json:"lanesObservedEligible"`
	LanesWithRate         int            `json:"lanesWithRate"`
	LanesWithAnyPrice     int            `json:"lanesWithAnyPrice"`
	Requests              int            `json:"requests"`
	Succeeded             int            `json:"succeeded"`
	Cancelled             int            `json:"cancelled"`
	OutcomeUnknown        int            `json:"outcomeUnknown"`
	Failed                int            `json:"failed"`
	Running               int            `json:"running"`
	Attempts              int            `json:"attempts"`
	AttemptsSucceeded     int            `json:"attemptsSucceeded"`
	PromptTokens          int64          `json:"promptTokens"`
	CompletionTokens      int64          `json:"completionTokens"`
	ReasonTotals          map[string]int `json:"reasonTotals"`
	ReasonEvaluations     int            `json:"reasonEvaluations"`
	FirstRequestAt        *time.Time     `json:"firstRequestAt"`
	LastRequestAt         *time.Time     `json:"lastRequestAt"`
	FirstProbeAt          *time.Time     `json:"firstProbeAt"`
	LastProbeAt           *time.Time     `json:"lastProbeAt"`
	Top3Requests          int            `json:"top3Requests"`
	Top3SharePct          *float64       `json:"top3SharePct"`
	Anomalies             int            `json:"anomalies"`
}

// ModelPoolRoutingKey 是分发 Key（downstream_keys）的安全字段与请求聚合。
type ModelPoolRoutingKey struct {
	ID           int64          `json:"id"`
	Name         string         `json:"name"`
	Enabled      bool           `json:"enabled"`
	MaxRate      *float64       `json:"maxRate"`
	Strategy     string         `json:"strategy"`
	ScopeAllow   []string       `json:"scopeAllow"`
	ScopeExclude []string       `json:"scopeExclude"`
	MaxRPM       int            `json:"maxRpm"`
	MaxInflight  int            `json:"maxInflight"`
	Requests     int            `json:"requests"`
	Succeeded    int            `json:"succeeded"`
	Outcomes     map[string]int `json:"outcomes"`
	Models       []string       `json:"models"`
	Protocols    []string       `json:"protocols"`
}

// ModelPoolRoutingSite 是上游站点及聚合；余额/并发/同步时间为该站点唯一账号的管理快照，多账号时 null。
type ModelPoolRoutingSite struct {
	ID              int64      `json:"id"`
	Name            string     `json:"name"`
	Platform        string     `json:"platform"`
	Enabled         bool       `json:"enabled"`
	Accounts        int        `json:"accounts"`
	TokensTotal     int        `json:"tokensTotal"`
	TokensEnabled   int        `json:"tokensEnabled"`
	Attempts        int        `json:"attempts"`
	Lanes           int        `json:"lanes"`
	Discovered      int        `json:"discovered"`
	Passed          int        `json:"passed"`
	Probes          int        `json:"probes"`
	Rates           []float64  `json:"rates"`
	Balance         *float64   `json:"balance"`
	TodayActualCost *float64   `json:"todayActualCost"`
	Concurrency     *float64   `json:"concurrency"`
	SyncedAt        *time.Time `json:"syncedAt"`
}

// ModelPoolRoutingAccount 是上游账号与最近一次成功的上游管理快照；无快照字段为 null。
type ModelPoolRoutingAccount struct {
	ID                int64      `json:"id"`
	Name              string     `json:"name"`
	Enabled           bool       `json:"enabled"`
	SiteID            int64      `json:"siteId"`
	Site              string     `json:"site"`
	EnabledTokens     int        `json:"enabledTokens"`
	Tokens            int        `json:"tokens"`
	SyncedAt          *time.Time `json:"syncedAt"`
	Balance           *float64   `json:"balance"`
	FrozenBalance     *float64   `json:"frozenBalance"`
	Concurrency       *float64   `json:"concurrency"`
	RPMLimit          *float64   `json:"rpmLimit"`
	UpstreamStatus    *string    `json:"upstreamStatus"`
	TodayActualCost   *float64   `json:"todayActualCost"`
	TodayOriginalCost *float64   `json:"todayOriginalCost"`
	TodayRequests     *float64   `json:"todayRequests"`
	TodayTokens       *float64   `json:"todayTokens"`
	TotalActualCost   *float64   `json:"totalActualCost"`
}

// ModelPoolRoutingProbeCounts 是单个上游 Key 的探测目标四态计数（按 now 判定有效性后）。
type ModelPoolRoutingProbeCounts struct {
	Total   int `json:"total"`
	Passed  int `json:"passed"`
	Failed  int `json:"failed"`
	Retry   int `json:"retry"`
	Pending int `json:"pending"`
}

// ModelPoolRoutingToken 是上游 Key（account_tokens，页面里的"上游 Key/供水 Key"）。
type ModelPoolRoutingToken struct {
	ID                int64                       `json:"id"`
	Name              string                      `json:"name"`
	Enabled           bool                        `json:"enabled"`
	SiteID            int64                       `json:"siteId"`
	Site              string                      `json:"site"`
	AccountID         int64                       `json:"accountId"`
	Account           string                      `json:"account"`
	EffectiveRate     *float64                    `json:"effectiveRate"`
	GroupRate         *float64                    `json:"groupRate"`
	SnapshotRate      *float64                    `json:"snapshotRate"`
	BillingValidUntil *time.Time                  `json:"billingValidUntil"`
	Discovered        int                         `json:"discovered"`
	Available         int                         `json:"available"`
	EnabledCatalog    int                         `json:"enabledCatalog"`
	CatalogNames      []string                    `json:"catalogNames"`
	Probes            ModelPoolRoutingProbeCounts `json:"probes"`
	Attempts          int                         `json:"attempts"`
	Lanes             int                         `json:"lanes"`
}

// ModelPoolRoutingRoute 是路由及其在池航道与真实需求复盘。
type ModelPoolRoutingRoute struct {
	ID        int64                         `json:"id"`
	Name      string                        `json:"name"`
	Enabled   bool                          `json:"enabled"`
	Strategy  string                        `json:"strategy"`
	Settings  ModelPoolRoutingRouteSettings `json:"settings"`
	CreatedAt time.Time                     `json:"createdAt"`
	Demand    ModelPoolRoutingDemand        `json:"demand"`
	Lanes     []ModelPoolRoutingLane        `json:"lanes"`
}

// ModelPoolRoutingRouteSettings 是路由级网关设置的安全子集（沿用 GetRoute 的语义）。
type ModelPoolRoutingRouteSettings struct {
	Strategy          string `json:"strategy"`
	MaxAttempts       int    `json:"maxAttempts"`
	TimeoutSeconds    int    `json:"timeoutSeconds"`
	AllowConversion   bool   `json:"allowConversion"`
	AllowContinuation bool   `json:"allowContinuation"`
}

// ModelPoolRoutingAnomaly 是路由下非成功请求的 (状态, 错误码, 错误分类) 聚合；不含上游原始错误文本。
type ModelPoolRoutingAnomaly struct {
	RequestStatus string `json:"requestStatus"`
	ErrorCode     string `json:"errorCode"`
	ErrorClass    string `json:"errorClass"`
	Count         int    `json:"count"`
}

// ModelPoolRoutingDemand 是路由的真实需求复盘（requests 窗口 = 库内全部该路由请求）。
type ModelPoolRoutingDemand struct {
	Total            int                       `json:"total"`
	Succeeded        int                       `json:"succeeded"`
	Cancelled        int                       `json:"cancelled"`
	OutcomeUnknown   int                       `json:"outcomeUnknown"`
	Failed           int                       `json:"failed"`
	Running          int                       `json:"running"`
	CompletionPct    *float64                  `json:"completionPct"`
	PromptTokens     int64                     `json:"promptTokens"`
	CompletionTokens int64                     `json:"completionTokens"`
	AvgDurationMs    *int64                    `json:"avgDurationMs"`
	P50DurationMs    *int64                    `json:"p50DurationMs"`
	P95DurationMs    *int64                    `json:"p95DurationMs"`
	P50TtftMs        *int64                    `json:"p50TtftMs"`
	P95TtftMs        *int64                    `json:"p95TtftMs"`
	TtftSamples      int                       `json:"ttftSamples"`
	FirstAt          *time.Time                `json:"firstAt"`
	LastAt           *time.Time                `json:"lastAt"`
	Keys             []string                  `json:"keys"`
	Protocols        []string                  `json:"protocols"`
	Reasons          map[string]int            `json:"reasons"`
	AvgCandidates    *float64                  `json:"avgCandidates"`
	EligibleLanes    int                       `json:"eligibleLanes"`
	ChosenLanes      int                       `json:"chosenLanes"`
	EligibleIn       map[string]int            `json:"eligibleIn"`
	ChosenIn         map[string]int            `json:"chosenIn"`
	Anomalies        []ModelPoolRoutingAnomaly `json:"anomalies"`
}

// ModelPoolRoutingPrices 是航道级模型单价配置（微单位原值；未知为 null，不补 0）。
type ModelPoolRoutingPrices struct {
	InputPriceMicro      *int64 `json:"inputPriceMicro"`
	OutputPriceMicro     *int64 `json:"outputPriceMicro"`
	CacheReadPriceMicro  *int64 `json:"cacheReadPriceMicro"`
	CacheWritePriceMicro *int64 `json:"cacheWritePriceMicro"`
}

// ModelPoolRoutingEvidence 是 (Key, 上游模型, 协议) 的探测证据只读视图。
// status 已按 now 判定：raw passed 但 valid_until 不晚于 now 时输出 "retry"（待复验）。
type ModelPoolRoutingEvidence struct {
	Status       string     `json:"status"`
	HTTPStatus   int        `json:"http_status"`
	ErrorCode    *string    `json:"error_code"`
	FailureClass *string    `json:"failure_class"`
	TestedAt     *time.Time `json:"tested_at"`
	ValidUntil   *time.Time `json:"valid_until"`
	FailCount    int        `json:"fail_count"`
	Owner        string     `json:"owner"`
}

// ModelPoolRoutingLaneActual 是落在某条航道上的真实尝试聚合（proxy_attempts.channel_id）。
type ModelPoolRoutingLaneActual struct {
	Attempts        int            `json:"attempts"`
	Succeeded       int            `json:"succeeded"`
	OutcomeUnknown  int            `json:"outcomeUnknown"`
	Cancelled       int            `json:"cancelled"`
	Failed          int            `json:"failed"`
	CompletionPct   *float64       `json:"completionPct"`
	P50TtftMs       *int64         `json:"p50TtftMs"`
	P50DurationMs   *int64         `json:"p50DurationMs"`
	P95DurationMs   *int64         `json:"p95DurationMs"`
	TtftSamples     int            `json:"ttftSamples"`
	RequestStatuses map[string]int `json:"requestStatuses"`
}

// ModelPoolRoutingLane 是一条在池航道（route_channels 行 + 上游 Key 静态事实 + 探测证据 + 真实规划/实战）。
// 停用父 Key 的航道仍返回，并由 tokenEnabled=false 标记；不因父 Key 停用而删除航道行。
type ModelPoolRoutingLane struct {
	ChannelID          int64                                `json:"channelId"`
	TokenID            int64                                `json:"tokenId"`
	TokenName          string                               `json:"tokenName"`
	TokenEnabled       bool                                 `json:"tokenEnabled"`
	SiteID             int64                                `json:"siteId"`
	Site               string                               `json:"site"`
	AccountID          int64                                `json:"accountId"`
	Account            string                               `json:"account"`
	UpstreamModel      string                               `json:"upstreamModel"`
	Priority           int                                  `json:"priority"`
	Enabled            bool                                 `json:"enabled"`
	Protocols          []string                             `json:"protocols"`
	Prices             ModelPoolRoutingPrices               `json:"prices"`
	Rate               *float64                             `json:"rate"`
	GroupRate          *float64                             `json:"groupRate"`
	SnapshotRate       *float64                             `json:"snapshotRate"`
	BillingValidUntil  *time.Time                           `json:"billingValidUntil"`
	Evidence           map[string]*ModelPoolRoutingEvidence `json:"evidence"`
	ObservedEligibleIn int                                  `json:"observedEligibleIn"`
	ObservedChosenIn   int                                  `json:"observedChosenIn"`
	ObservedReasons    map[string]int                       `json:"observedReasons"`
	Actual             ModelPoolRoutingLaneActual           `json:"actual"`
}

// ModelPoolRoutingHour 是业务时区自然小时桶（label "MM-DD HH:00"；状态键 outcome_unknown 为蛇形）。
type ModelPoolRoutingHour struct {
	Hour           string `json:"hour"`
	Succeeded      int    `json:"succeeded"`
	Cancelled      int    `json:"cancelled"`
	OutcomeUnknown int    `json:"outcome_unknown"`
	Failed         int    `json:"failed"`
	Running        int    `json:"running"`
	Total          int    `json:"total"`
}

// ModelPoolRoutingProbeEvent 是最近探测事件（model_pool_probe_events，最新 N 条 id DESC）。
// cost_usd / rate_multiplier 保持库内十进制字符串；未知为 null。error_code/failure_class 只含稳定码。
type ModelPoolRoutingProbeEvent struct {
	TokenID        int64     `json:"token_id"`
	Model          string    `json:"model"`
	Protocol       string    `json:"protocol"`
	Tier           string    `json:"tier"`
	Status         string    `json:"status"`
	HTTPStatus     int       `json:"http_status"`
	ErrorCode      *string   `json:"error_code"`
	FailureClass   *string   `json:"failure_class"`
	DurationMs     int64     `json:"duration_ms"`
	At             time.Time `json:"at"`
	CostUSD        *string   `json:"cost_usd"`
	RateMultiplier *string   `json:"rate_multiplier"`
	TokenName      string    `json:"tokenName"`
	Site           string    `json:"site"`
}

// ----------------------------- 只读加载 -----------------------------

type mprSiteRow struct {
	ID       int64
	Name     string
	Platform string
	Enabled  bool
}

type mprAccountRow struct {
	ID       int64
	SiteID   int64
	Name     string
	Enabled  bool
	SiteName string
	// Snapshot 是最近一次成功的管理快照；无快照（或占位 '{}'）时为 nil。
	Snapshot *domain.ManagementSnapshot
}

type mprTokenRow struct {
	ID          int64
	AccountID   int64
	AccountName string
	Name        string
	Enabled     bool
	SiteID      int64
	SiteName    string
	// Settings 是 token_gateway_settings 已存的计费倍率/账期（已解码）。
	Settings domain.TokenGatewaySettings
}

type mprCatalogRow struct {
	TokenID   int64
	Name      string
	Enabled   bool
	Available bool
}

type mprRouteRow struct {
	ID        int64
	Name      string
	Strategy  string
	Enabled   bool
	CreatedAt time.Time
}

type mprChannelRow struct {
	ID            int64
	RouteID       int64
	TokenID       int64
	UpstreamModel string
	Priority      int
	Enabled       bool
	Settings      domain.ChannelGatewaySettings
	TokenName     string
	TokenEnabled  bool
	AccountID     int64
	AccountName   string
	SiteID        int64
	SiteName      string
}

// mprAttemptLite 只解出快照需要的尝试数据子集，避免把上游原始错误文本/请求正文带进内存与响应。
type mprAttemptLite struct {
	DurationMS int64  `json:"durationMs"`
	TTFTMS     int64  `json:"ttftMs"`
	ErrorCode  string `json:"errorCode"`
	ErrorClass string `json:"errorClass"`
}

type mprAttemptRow struct {
	ID        int64
	RequestID int64
	ChannelID int64
	TokenID   int64
	Status    string
	Data      mprAttemptLite
}

// mprRequestLite 只解出快照需要的请求数据子集（决策候选、usage、耗时、错误码、Key/模型/协议）。
type mprRequestLite struct {
	KeyName    string          `json:"keyName"`
	Model      string          `json:"model"`
	Protocol   string          `json:"protocol"`
	Decision   domain.Decision `json:"decision"`
	Usage      *domain.Usage   `json:"usage"`
	ErrorCode  string          `json:"errorCode"`
	DurationMS int64           `json:"durationMs"`
}

type mprRequestRow struct {
	ID        int64
	KeyID     int64
	RouteID   int64
	StartedAt time.Time
	Status    string
	Data      mprRequestLite
}

type mprRecentEventRow struct {
	TokenID        int64
	Model          string
	Protocol       string
	Tier           string
	Status         string
	HTTPStatus     int
	ErrorCode      *string
	FailureClass   *string
	DurationMS     int64
	At             time.Time
	CostUSD        *string
	RateMultiplier *string
	TokenName      string
	Site           string
}

type modelPoolRoutingRaw struct {
	sites       []mprSiteRow
	accounts    []mprAccountRow
	tokens      []mprTokenRow
	catalog     []mprCatalogRow
	probes      []domain.Probe
	routes      []mprRouteRow
	routeCfg    map[int64]domain.RouteGatewaySettings
	channels    []mprChannelRow
	attempts    []mprAttemptRow
	requests    []mprRequestRow
	keys        []domain.KeyPolicy
	resolver    domain.ModelNameResolver
	eventCount  int
	eventPass   int
	firstEvent  *time.Time
	lastEvent   *time.Time
	recent      []mprRecentEventRow
	window      domain.RoutingWindow
	windowStart *time.Time
}

// LoadModelPoolRoutingSnapshot 读取并聚合默认窗口（近 7 天）的模型池与路由快照。
// now 用于判定探测证据有效性/元信息时间与窗口起点；loc 是业务时区（nil 视为 UTC）。
// 只读、不联网、不写库。
func (s *Store) LoadModelPoolRoutingSnapshot(ctx context.Context, now time.Time, loc *time.Location) (ModelPoolRoutingSnapshot, error) {
	return s.LoadModelPoolRoutingSnapshotWindow(ctx, now, loc, domain.DefaultRoutingWindow)
}

// LoadModelPoolRoutingSnapshotWindow 读取并聚合指定流量窗口的快照。
// window 仅过滤 proxy_requests / proxy_attempts（按请求 started_at 的 UTC 毫秒判定，
// 包含起点、不晚于 now）；站点/账号/Key/目录/探测证据仍是当前状态。
func (s *Store) LoadModelPoolRoutingSnapshotWindow(ctx context.Context, now time.Time, loc *time.Location, window domain.RoutingWindow) (ModelPoolRoutingSnapshot, error) {
	raw, err := s.loadModelPoolRoutingRaw(ctx, now, window)
	if err != nil {
		return ModelPoolRoutingSnapshot{}, err
	}
	return buildModelPoolRoutingSnapshot(raw, now, loc), nil
}

func (s *Store) loadModelPoolRoutingRaw(ctx context.Context, now time.Time, requested domain.RoutingWindow) (modelPoolRoutingRaw, error) {
	var raw modelPoolRoutingRaw
	window, ok := domain.ParseRoutingWindow(string(requested))
	if !ok {
		window = domain.DefaultRoutingWindow
	}
	raw.window = window
	var bounds *mprTrafficBounds
	if start, bounded := window.Start(now); bounded {
		fromMs := start.UnixMilli()
		toMs := now.UTC().UnixMilli()
		raw.windowStart = &start
		bounds = &mprTrafficBounds{fromMs: fromMs, toMs: toMs}
	}
	if err := s.loadMPRSites(ctx, &raw); err != nil {
		return raw, err
	}
	if err := s.loadMPRAccounts(ctx, &raw); err != nil {
		return raw, err
	}
	if err := s.loadMPRTokens(ctx, &raw); err != nil {
		return raw, err
	}
	if err := s.loadMPRCatalog(ctx, &raw); err != nil {
		return raw, err
	}
	probes, err := s.ListAllProbes(ctx)
	if err != nil {
		return raw, err
	}
	raw.probes = probes
	if err := s.loadMPRRoutes(ctx, &raw); err != nil {
		return raw, err
	}
	if err := s.loadMPRChannels(ctx, &raw); err != nil {
		return raw, err
	}
	if err := s.loadMPRAttempts(ctx, &raw, bounds); err != nil {
		return raw, err
	}
	if err := s.loadMPRRequests(ctx, &raw, bounds); err != nil {
		return raw, err
	}
	if err := s.loadMPRProbeEvents(ctx, &raw); err != nil {
		return raw, err
	}
	if err := s.loadMPRKeys(ctx, &raw); err != nil {
		return raw, err
	}
	resolver, err := s.ModelNameResolver(ctx)
	if err != nil {
		return raw, err
	}
	raw.resolver = resolver
	return raw, nil
}

func (s *Store) loadMPRSites(ctx context.Context, raw *modelPoolRoutingRaw) error {
	rows, err := s.db.QueryContext(ctx, `SELECT id, name, platform, enabled FROM sites ORDER BY id`)
	if err != nil {
		return wrap("load model pool routing sites", err)
	}
	defer rows.Close()
	raw.sites = make([]mprSiteRow, 0)
	for rows.Next() {
		var row mprSiteRow
		var enabled int
		if err := rows.Scan(&row.ID, &row.Name, &row.Platform, &enabled); err != nil {
			return wrap("scan model pool routing site", err)
		}
		row.Enabled = intBool(enabled)
		raw.sites = append(raw.sites, row)
	}
	return wrap("load model pool routing sites", rows.Err())
}

// loadMPRAccounts 只读 accounts 与 account_management.snapshot（不读 credential，不读 last_error 原文）。
func (s *Store) loadMPRAccounts(ctx context.Context, raw *modelPoolRoutingRaw) error {
	rows, err := s.db.QueryContext(ctx, `
		SELECT a.id, a.site_id, a.name, a.enabled, s.name, COALESCE(m.snapshot, '')
		FROM accounts a
		JOIN sites s ON s.id = a.site_id
		LEFT JOIN account_management m ON m.account_id = a.id
		ORDER BY a.id`)
	if err != nil {
		return wrap("load model pool routing accounts", err)
	}
	defer rows.Close()
	raw.accounts = make([]mprAccountRow, 0)
	for rows.Next() {
		var row mprAccountRow
		var enabled int
		var snapshotRaw string
		if err := rows.Scan(&row.ID, &row.SiteID, &row.Name, &enabled, &row.SiteName, &snapshotRaw); err != nil {
			return wrap("scan model pool routing account", err)
		}
		row.Enabled = intBool(enabled)
		if trimmed := strings.TrimSpace(snapshotRaw); trimmed != "" && trimmed != "{}" {
			var snapshot domain.ManagementSnapshot
			if err := decodeJSON(trimmed, &snapshot); err != nil {
				return wrap("decode model pool routing account snapshot", err)
			}
			row.Snapshot = &snapshot
		}
		raw.accounts = append(raw.accounts, row)
	}
	return wrap("load model pool routing accounts", rows.Err())
}

// loadMPRTokens 只读 Key 的静态字段与 token_gateway_settings 的已存倍率/账期（不读 credential）。
func (s *Store) loadMPRTokens(ctx context.Context, raw *modelPoolRoutingRaw) error {
	rows, err := s.db.QueryContext(ctx, `
		SELECT t.id, t.account_id, a.name, t.name, t.enabled, a.site_id, s.name, COALESCE(g.settings, '')
		FROM account_tokens t
		JOIN accounts a ON a.id = t.account_id
		JOIN sites s ON s.id = a.site_id
		LEFT JOIN token_gateway_settings g ON g.token_id = t.id
		ORDER BY t.id`)
	if err != nil {
		return wrap("load model pool routing tokens", err)
	}
	defer rows.Close()
	raw.tokens = make([]mprTokenRow, 0)
	for rows.Next() {
		var row mprTokenRow
		var enabled int
		var settingsRaw string
		if err := rows.Scan(&row.ID, &row.AccountID, &row.AccountName, &row.Name, &enabled,
			&row.SiteID, &row.SiteName, &settingsRaw); err != nil {
			return wrap("scan model pool routing token", err)
		}
		row.Enabled = intBool(enabled)
		if err := decodeJSON(settingsRaw, &row.Settings); err != nil {
			return wrap("decode model pool routing token settings", err)
		}
		raw.tokens = append(raw.tokens, row)
	}
	return wrap("load model pool routing tokens", rows.Err())
}

func (s *Store) loadMPRCatalog(ctx context.Context, raw *modelPoolRoutingRaw) error {
	rows, err := s.db.QueryContext(ctx, `
		SELECT token_id, name, enabled, available FROM token_models ORDER BY token_id, name`)
	if err != nil {
		return wrap("load model pool routing catalog", err)
	}
	defer rows.Close()
	raw.catalog = make([]mprCatalogRow, 0)
	for rows.Next() {
		var row mprCatalogRow
		var enabled, available int
		if err := rows.Scan(&row.TokenID, &row.Name, &enabled, &available); err != nil {
			return wrap("scan model pool routing catalog", err)
		}
		row.Enabled = intBool(enabled)
		row.Available = intBool(available)
		raw.catalog = append(raw.catalog, row)
	}
	return wrap("load model pool routing catalog", rows.Err())
}

func (s *Store) loadMPRRoutes(ctx context.Context, raw *modelPoolRoutingRaw) error {
	rows, err := s.db.QueryContext(ctx, `SELECT id, name, strategy, enabled, created_at FROM routes ORDER BY id`)
	if err != nil {
		return wrap("load model pool routing routes", err)
	}
	defer rows.Close()
	raw.routes = make([]mprRouteRow, 0)
	for rows.Next() {
		var row mprRouteRow
		var enabled int
		var created string
		if err := rows.Scan(&row.ID, &row.Name, &row.Strategy, &enabled, &created); err != nil {
			return wrap("scan model pool routing route", err)
		}
		row.Enabled = intBool(enabled)
		row.CreatedAt = parseTime(created)
		raw.routes = append(raw.routes, row)
	}
	if err := rows.Err(); err != nil {
		return wrap("load model pool routing routes", err)
	}
	raw.routeCfg = make(map[int64]domain.RouteGatewaySettings)
	cfgRows, err := s.db.QueryContext(ctx, `SELECT route_id, settings FROM route_gateway_settings ORDER BY route_id`)
	if err != nil {
		return wrap("load model pool routing route settings", err)
	}
	defer cfgRows.Close()
	for cfgRows.Next() {
		var routeID int64
		var rawSettings string
		if err := cfgRows.Scan(&routeID, &rawSettings); err != nil {
			return wrap("scan model pool routing route settings", err)
		}
		var settings domain.RouteGatewaySettings
		if err := decodeJSON(rawSettings, &settings); err != nil {
			return wrap("decode model pool routing route settings", err)
		}
		raw.routeCfg[routeID] = settings
	}
	return wrap("load model pool routing route settings", cfgRows.Err())
}

func (s *Store) loadMPRChannels(ctx context.Context, raw *modelPoolRoutingRaw) error {
	rows, err := s.db.QueryContext(ctx, `
		SELECT c.id, c.route_id, c.token_id, c.upstream_model, c.priority, c.enabled, c.settings,
		       t.name, t.enabled, a.id, a.name, s.id, s.name
		FROM route_channels c
		JOIN account_tokens t ON t.id = c.token_id
		JOIN accounts a ON a.id = t.account_id
		JOIN sites s ON s.id = a.site_id
		ORDER BY c.route_id, c.id`)
	if err != nil {
		return wrap("load model pool routing channels", err)
	}
	defer rows.Close()
	raw.channels = make([]mprChannelRow, 0)
	for rows.Next() {
		var row mprChannelRow
		var enabled, tokenEnabled int
		var settingsRaw string
		if err := rows.Scan(&row.ID, &row.RouteID, &row.TokenID, &row.UpstreamModel, &row.Priority, &enabled,
			&settingsRaw, &row.TokenName, &tokenEnabled, &row.AccountID, &row.AccountName, &row.SiteID, &row.SiteName); err != nil {
			return wrap("scan model pool routing channel", err)
		}
		row.Enabled = intBool(enabled)
		row.TokenEnabled = intBool(tokenEnabled)
		if err := decodeJSON(settingsRaw, &row.Settings); err != nil {
			return wrap("decode model pool routing channel settings", err)
		}
		row.Settings.ChannelID = row.ID
		raw.channels = append(raw.channels, row)
	}
	return wrap("load model pool routing channels", rows.Err())
}

// mprTrafficBounds 是以请求 started_at_ms 判定的包含式毫秒窗口（UTC）。
type mprTrafficBounds struct {
	fromMs int64
	toMs   int64
}

func (s *Store) loadMPRAttempts(ctx context.Context, raw *modelPoolRoutingRaw, bounds *mprTrafficBounds) error {
	query := `
		SELECT id, request_id, channel_id, COALESCE(token_id, 0), status, data
		FROM proxy_attempts ORDER BY id`
	var args []any
	if bounds != nil {
		// 尝试本身没有时间列，按所属请求的 started_at_ms 收窗口；排序仍按 attempt id
		// 升序，保证 lastAttempt[request_id] 取到最新一次尝试。
		query = `
			SELECT a.id, a.request_id, a.channel_id, COALESCE(a.token_id, 0), a.status, a.data
			FROM proxy_attempts a
			JOIN proxy_requests r ON r.id = a.request_id
			WHERE r.started_at_ms >= ? AND r.started_at_ms <= ?
			ORDER BY a.id`
		args = []any{bounds.fromMs, bounds.toMs}
	}
	rows, err := s.db.QueryContext(ctx, query, args...)
	if err != nil {
		return wrap("load model pool routing attempts", err)
	}
	defer rows.Close()
	raw.attempts = make([]mprAttemptRow, 0)
	for rows.Next() {
		var row mprAttemptRow
		var dataRaw string
		if err := rows.Scan(&row.ID, &row.RequestID, &row.ChannelID, &row.TokenID, &row.Status, &dataRaw); err != nil {
			return wrap("scan model pool routing attempt", err)
		}
		if err := decodeJSON(dataRaw, &row.Data); err != nil {
			return wrap("decode model pool routing attempt", err)
		}
		raw.attempts = append(raw.attempts, row)
	}
	return wrap("load model pool routing attempts", rows.Err())
}

func (s *Store) loadMPRRequests(ctx context.Context, raw *modelPoolRoutingRaw, bounds *mprTrafficBounds) error {
	query := `
		SELECT id, COALESCE(key_id, 0), COALESCE(route_id, 0), started_at, status, data
		FROM proxy_requests ORDER BY id`
	var args []any
	if bounds != nil {
		// 走 idx_proxy_requests_started_ms_id 范围扫描；聚合不依赖行序，无需再按 id 排序。
		query = `
			SELECT id, COALESCE(key_id, 0), COALESCE(route_id, 0), started_at, status, data
			FROM proxy_requests
			WHERE started_at_ms >= ? AND started_at_ms <= ?`
		args = []any{bounds.fromMs, bounds.toMs}
	}
	rows, err := s.db.QueryContext(ctx, query, args...)
	if err != nil {
		return wrap("load model pool routing requests", err)
	}
	defer rows.Close()
	raw.requests = make([]mprRequestRow, 0)
	for rows.Next() {
		var row mprRequestRow
		var started, dataRaw string
		if err := rows.Scan(&row.ID, &row.KeyID, &row.RouteID, &started, &row.Status, &dataRaw); err != nil {
			return wrap("scan model pool routing request", err)
		}
		row.StartedAt = parseTime(started)
		if err := decodeJSON(dataRaw, &row.Data); err != nil {
			return wrap("decode model pool routing request", err)
		}
		raw.requests = append(raw.requests, row)
	}
	return wrap("load model pool routing requests", rows.Err())
}

func (s *Store) loadMPRProbeEvents(ctx context.Context, raw *modelPoolRoutingRaw) error {
	if err := s.db.QueryRowContext(ctx, `
		SELECT COUNT(*), COALESCE(SUM(CASE WHEN status = 'passed' THEN 1 ELSE 0 END), 0)
		FROM model_pool_probe_events`).Scan(&raw.eventCount, &raw.eventPass); err != nil {
		return wrap("count model pool routing probe events", err)
	}
	first, err := s.mprProbeEventEdge(ctx, true)
	if err != nil {
		return err
	}
	last, err := s.mprProbeEventEdge(ctx, false)
	if err != nil {
		return err
	}
	raw.firstEvent, raw.lastEvent = first, last

	rows, err := s.db.QueryContext(ctx, `
		SELECT e.token_id, e.model, e.protocol, e.tier, e.status, e.http_status,
		       e.error_code, e.failure_class, e.duration_ms, e.at, e.cost_usd, e.rate_multiplier,
		       COALESCE(t.name, ''), COALESCE(s.name, '')
		FROM model_pool_probe_events e
		LEFT JOIN account_tokens t ON t.id = e.token_id
		LEFT JOIN accounts a ON a.id = t.account_id
		LEFT JOIN sites s ON s.id = a.site_id
		ORDER BY e.id DESC LIMIT ?`, ModelPoolRoutingRecentProbeEvents)
	if err != nil {
		return wrap("load model pool routing recent probe events", err)
	}
	defer rows.Close()
	raw.recent = make([]mprRecentEventRow, 0, ModelPoolRoutingRecentProbeEvents)
	for rows.Next() {
		var row mprRecentEventRow
		var errCode, failClass, cost, rate sql.NullString
		var at string
		if err := rows.Scan(&row.TokenID, &row.Model, &row.Protocol, &row.Tier, &row.Status, &row.HTTPStatus,
			&errCode, &failClass, &row.DurationMS, &at, &cost, &rate, &row.TokenName, &row.Site); err != nil {
			return wrap("scan model pool routing recent probe event", err)
		}
		row.ErrorCode = nullableText(errCode)
		row.FailureClass = nullableText(failClass)
		row.CostUSD = nullableText(cost)
		row.RateMultiplier = nullableText(rate)
		row.At = parseTime(at)
		raw.recent = append(raw.recent, row)
	}
	return wrap("load model pool routing recent probe events", rows.Err())
}

// mprProbeEventEdge 返回最早/最晚探测事件的 at；按 julianday() 比较时刻，避免小数秒位数不同导致文本错序。
func (s *Store) mprProbeEventEdge(ctx context.Context, first bool) (*time.Time, error) {
	order := `julianday(at) DESC, id DESC`
	op := "latest"
	if first {
		order = `julianday(at) ASC, id ASC`
		op = "earliest"
	}
	var at string
	err := s.db.QueryRowContext(ctx, `SELECT at FROM model_pool_probe_events ORDER BY `+order+` LIMIT 1`).Scan(&at)
	if err == sql.ErrNoRows {
		return nil, nil
	}
	if err != nil {
		return nil, wrap("load model pool routing "+op+" probe event", err)
	}
	t := parseTime(at)
	if t.IsZero() {
		return nil, nil
	}
	utc := t.UTC()
	return &utc, nil
}

// loadMPRKeys 只读分发 Key 的 policy JSON（不读 key_hash / secret 列）。
func (s *Store) loadMPRKeys(ctx context.Context, raw *modelPoolRoutingRaw) error {
	rows, err := s.db.QueryContext(ctx, `SELECT id, policy FROM downstream_keys ORDER BY id`)
	if err != nil {
		return wrap("load model pool routing keys", err)
	}
	defer rows.Close()
	raw.keys = make([]domain.KeyPolicy, 0)
	for rows.Next() {
		var id int64
		var policyRaw string
		if err := rows.Scan(&id, &policyRaw); err != nil {
			return wrap("scan model pool routing key", err)
		}
		var policy domain.KeyPolicy
		if err := decodeJSON(policyRaw, &policy); err != nil {
			return wrap("decode model pool routing key", err)
		}
		policy.ID = id
		raw.keys = append(raw.keys, policy)
	}
	return wrap("load model pool routing keys", rows.Err())
}

// nullableText 把可空文本列转为 *string；空串/NULL 都视为未知（null）。
func nullableText(v sql.NullString) *string {
	if !v.Valid {
		return nil
	}
	s := strings.TrimSpace(v.String)
	if s == "" {
		return nil
	}
	return &s
}
