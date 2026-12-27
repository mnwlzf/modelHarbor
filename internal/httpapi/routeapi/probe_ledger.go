package routeapi

import (
	"net/http"
	"time"

	"modelharbor/internal/domain"
	"modelharbor/internal/modelpool"
	"modelharbor/internal/persistence"
)

// probe_ledger.go 组装《探测因果台账》的一次加载快照（FR-POOL-034/035/038/039）。
//
// 端点只读本地库：不联网、不访问上游、不写库；响应只含本地探测事实与名称类静态字段，
// 不读取/不返回任何 credential、密文、base_url、请求正文或管理员令牌。

const probeLedgerEventsPerPair = 3

// probeLedgerFirstQueueItem 是首探队列行；字段名与前端约定一致，空值不省略。
type probeLedgerFirstQueueItem struct {
	TokenID    int64      `json:"tokenId"`
	Model      string     `json:"model"`
	Protocol   string     `json:"protocol"`
	Status     string     `json:"status"`
	Attempts   int        `json:"attempts"`
	NextAt     time.Time  `json:"nextAt"`
	EnqueuedAt time.Time  `json:"enqueuedAt"`
	ExpiresAt  time.Time  `json:"expiresAt"`
	LastError  string     `json:"lastError"`
	TestedAt   *time.Time `json:"testedAt"`
}

// probeLedgerTrafficItem 是 model_pool_traffic 的只读行。
type probeLedgerTrafficItem struct {
	TokenID       int64     `json:"tokenId"`
	Model         string    `json:"model"`
	Protocol      string    `json:"protocol"`
	LastSuccessAt time.Time `json:"lastSuccessAt"`
}

// probeLedgerAccountBackoffItem 是账号级探测退避行（含已到期，由前端按 generatedAt 判断）。
type probeLedgerAccountBackoffItem struct {
	AccountID int64     `json:"accountId"`
	NextAt    time.Time `json:"nextAt"`
	Reason    string    `json:"reason"`
}

// probeLedgerGateItem 是站点/账号探测闸门行（含已到期）。
type probeLedgerGateItem struct {
	Origin string    `json:"origin"`
	NextAt time.Time `json:"nextAt"`
}

// probeLedgerSiteUsageItem 是单个站点的首探同源读用量（最近 60s / 最近 1h）。
type probeLedgerSiteUsageItem struct {
	SiteID     int64 `json:"siteId"`
	MinuteUsed int   `json:"minuteUsed"`
	HourUsed   int   `json:"hourUsed"`
}

// probeLedgerSiteProbeUsageItem 是单个站点的主动探测读用量（最近 60s / 最近 1h）。
type probeLedgerSiteProbeUsageItem struct {
	SiteID     int64 `json:"siteId"`
	MinuteUsed int   `json:"minuteUsed"`
	HourUsed   int   `json:"hourUsed"`
}

// probeLedgerTokenUsageItem 是单个 Key 今日已用的首探次数（业务日 00:00 起累计）。
type probeLedgerTokenUsageItem struct {
	TokenID int64 `json:"tokenId"`
	DayUsed int   `json:"dayUsed"`
}

// probeLedgerTokenConfigItem 是 model_pool_config 的只读行（完整 ModelPoolConfig JSON）。
type probeLedgerTokenConfigItem struct {
	TokenID int64                  `json:"tokenId"`
	Config  domain.ModelPoolConfig `json:"config"`
}

// probeLedgerEventItem 是原生探测事件；errorCode/failureClass 为空时保留空串。
type probeLedgerEventItem struct {
	ID           int64     `json:"id"`
	TokenID      int64     `json:"tokenId"`
	Model        string    `json:"model"`
	Protocol     string    `json:"protocol"`
	Tier         string    `json:"tier"`
	Status       string    `json:"status"`
	HTTPStatus   int       `json:"httpStatus"`
	ErrorCode    string    `json:"errorCode"`
	FailureClass string    `json:"failureClass"`
	DurationMS   int64     `json:"durationMs"`
	At           time.Time `json:"at"`
}

// probeLedgerDecisionCountItem 是最近 24h 按原因码聚合的决策计数。
type probeLedgerDecisionCountItem struct {
	Reason string `json:"reason"`
	Count  int    `json:"count"`
}

// probeLedgerProbeBudget 是 FR-POOL-050/051 的只读账号预算与互借账本。
// 旧响应没有该字段；读取方不得把缺失当成 0/无预算。
type probeLedgerProbeBudget struct {
	GeneratedAt time.Time                            `json:"generatedAt"`
	Accounts    []persistence.ProbeBudgetAccountView `json:"accounts"`
	Entries     []persistence.ProbeBudgetEntryView   `json:"entries"`
	// FR-POOL-050 / GAP-67: advisory only; applying requires an explicit admin PUT.
	Suggestions []modelpool.ProbeBudgetSuggestion `json:"suggestions"`
}

// probeLedgerResponse 是 GET /api/v1/admin/probe-flow/ledger 的完整响应。
type probeLedgerResponse struct {
	GeneratedAt     time.Time                       `json:"generatedAt"`
	Settings        domain.ProbeSettings            `json:"settings"`
	Probes          []domain.Probe                  `json:"probes"`
	FirstQueue      []probeLedgerFirstQueueItem     `json:"firstQueue"`
	Traffic         []probeLedgerTrafficItem        `json:"traffic"`
	AccountBackoffs []probeLedgerAccountBackoffItem `json:"accountBackoffs"`
	Gates           []probeLedgerGateItem           `json:"gates"`
	SiteUsage       []probeLedgerSiteUsageItem      `json:"siteUsage"`
	SiteProbeUsage  []probeLedgerSiteProbeUsageItem `json:"siteProbeUsage"`
	FirstKeyUsage   []probeLedgerTokenUsageItem     `json:"firstKeyUsage"`
	TokenConfigs    []probeLedgerTokenConfigItem    `json:"tokenConfigs"`
	RecentEvents    []probeLedgerEventItem          `json:"recentEvents"`
	Decisions24h    []probeLedgerDecisionCountItem  `json:"decisions24h"`
	// FR-POOL-048/049：按目标展示类别、文本热门/成功数、图像覆盖与策略阻断原因。
	// 只读推导，不回写 textHot 状态；旧前端可忽略该字段。
	PolicyTargets []modelpool.ProbePolicyTargetView `json:"policyTargets"`
	// FR-POOL-050/051：账号预算/自留/借入借出与最近借账（只读，不改变预算）。
	ProbeBudget *probeLedgerProbeBudget `json:"probeBudget"`
}

// handleProbeFlowLedger 一次返回正式页面 /runtime/probe 的本地快照。
func (d Deps) handleProbeFlowLedger(w http.ResponseWriter, r *http.Request) {
	ctx := r.Context()
	now := d.now()

	// 全局探测策略（FR-POOL-038/039）。
	settings, err := d.Store.GetProbeSettings(ctx)
	if err != nil {
		writeError(w, http.StatusInternalServerError, domain.CodeStorageError, "读取探测策略失败")
		return
	}
	// 本地联表静态事实（FR-POOL-035），按 tokenId/model/protocol 稳定排序。
	probes, err := d.Store.ListAllProbes(ctx)
	if err != nil {
		writeError(w, http.StatusInternalServerError, domain.CodeStorageError, "读取探测证据失败")
		return
	}
	// 首探队列覆盖全部状态（FR-POOL-038），不只读 pending。
	firstQueue, err := d.Store.ListAllFirstQueue(ctx)
	if err != nil {
		writeError(w, http.StatusInternalServerError, domain.CodeStorageError, "读取首探队列失败")
		return
	}
	// 全部模型流量行（FR-POOL-039）。
	traffic, err := d.Store.ListAllTraffic(ctx)
	if err != nil {
		writeError(w, http.StatusInternalServerError, domain.CodeStorageError, "读取模型流量记录失败")
		return
	}
	// 全部账号退避与闸门行（含已到期；是否生效由前端按 generatedAt 判断）。
	backoffs, err := d.Store.ListAllAccountBackoffs(ctx)
	if err != nil {
		writeError(w, http.StatusInternalServerError, domain.CodeStorageError, "读取账号探测退避失败")
		return
	}
	gates, err := d.Store.ListAllGates(ctx)
	if err != nil {
		writeError(w, http.StatusInternalServerError, domain.CodeStorageError, "读取探测闸门失败")
		return
	}
	// 每个站点一条首探同源用量，含无读取记录的站点（真实 0）。
	siteUsage, err := d.Store.ListSiteFirstReadUsage(ctx, now)
	if err != nil {
		writeError(w, http.StatusInternalServerError, domain.CodeStorageError, "读取首探站点用量失败")
		return
	}
	// 每个站点一条主动探测同源用量，含无读取记录的站点（真实 0）；
	// 供共享闸门判断站点探测预算是否已满。
	siteProbeUsage, err := d.Store.ListSiteProbeUsage(ctx, now)
	if err != nil {
		writeError(w, http.StatusInternalServerError, domain.CodeStorageError, "读取站点探测用量失败")
		return
	}
	// 每 Key 今日已用的首探次数（业务日 00:00 起，daily 读记录按 token 聚合），供设置页推演；
	// 只返回有记录（已用 > 0）的 Key，始终是非 nil 数组。
	firstKeyUsage, err := d.Store.ListFirstKeyDayUsage(ctx, d.clockStartOfToday())
	if err != nil {
		writeError(w, http.StatusInternalServerError, domain.CodeStorageError, "读取首探每 Key 用量失败")
		return
	}
	// 所有模型池配置行；config 为现有 ModelPoolConfig JSON。
	tokenConfigs, err := d.Store.ListAllPoolConfigs(ctx)
	if err != nil {
		writeError(w, http.StatusInternalServerError, domain.CodeStorageError, "读取模型池配置失败")
		return
	}
	// 每 (tokenId, model, protocol) 最近 3 条原生事件（排除转换链事件）。
	events, err := d.Store.ListRecentNativeProbeEvents(ctx, probeLedgerEventsPerPair)
	if err != nil {
		writeError(w, http.StatusInternalServerError, domain.CodeStorageError, "读取探测事件失败")
		return
	}
	// 最近 24h 全部决策按原因码全表聚合（不受最近 500 条限制）。
	decisions, err := d.Store.ListProbeDecisionReasonCounts(ctx, now.Add(-24*time.Hour))
	if err != nil {
		writeError(w, http.StatusInternalServerError, domain.CodeStorageError, "读取探测决策统计失败")
		return
	}
	policyTargets, err := modelpool.LoadProbePolicySnapshot(ctx, d.Store, now)
	if err != nil {
		writeError(w, http.StatusInternalServerError, domain.CodeStorageError, "读取类别策略观测失败")
		return
	}
	budgetAccounts, err := d.Store.ListProbeBudgetAccounts(ctx, now, settings)
	if err != nil {
		writeError(w, http.StatusInternalServerError, domain.CodeStorageError, "读取探测预算观测失败")
		return
	}
	budgetEntries, err := d.Store.ListProbeBudgetEntries(ctx, now.Add(-time.Hour), 200)
	if err != nil {
		writeError(w, http.StatusInternalServerError, domain.CodeStorageError, "读取探测借账观测失败")
		return
	}
	budgetSuggestions := modelpool.BuildProbeBudgetSuggestions(now, settings, budgetAccounts, backoffs, gates)

	// 所有数组显式初始化为非 nil 空切片，保证 JSON 输出 [] 而非 null。
	resp := probeLedgerResponse{
		GeneratedAt:     now,
		Settings:        settings,
		Probes:          make([]domain.Probe, 0, len(probes)),
		FirstQueue:      make([]probeLedgerFirstQueueItem, 0, len(firstQueue)),
		Traffic:         make([]probeLedgerTrafficItem, 0, len(traffic)),
		AccountBackoffs: make([]probeLedgerAccountBackoffItem, 0, len(backoffs)),
		Gates:           make([]probeLedgerGateItem, 0, len(gates)),
		SiteUsage:       make([]probeLedgerSiteUsageItem, 0, len(siteUsage)),
		SiteProbeUsage:  make([]probeLedgerSiteProbeUsageItem, 0, len(siteProbeUsage)),
		FirstKeyUsage:   make([]probeLedgerTokenUsageItem, 0, len(firstKeyUsage)),
		TokenConfigs:    make([]probeLedgerTokenConfigItem, 0, len(tokenConfigs)),
		RecentEvents:    make([]probeLedgerEventItem, 0, len(events)),
		Decisions24h:    make([]probeLedgerDecisionCountItem, 0, len(decisions)),
		PolicyTargets:   make([]modelpool.ProbePolicyTargetView, 0, len(policyTargets)),
		ProbeBudget: &probeLedgerProbeBudget{
			GeneratedAt: now,
			Accounts:    make([]persistence.ProbeBudgetAccountView, 0, len(budgetAccounts)),
			Entries:     make([]persistence.ProbeBudgetEntryView, 0, len(budgetEntries)),
			Suggestions: budgetSuggestions,
		},
	}
	resp.Probes = append(resp.Probes, probes...)
	for _, item := range firstQueue {
		resp.FirstQueue = append(resp.FirstQueue, probeLedgerFirstQueueItem{
			TokenID: item.TokenID, Model: item.Model, Protocol: item.Protocol, Status: item.Status,
			Attempts: item.Attempts, NextAt: item.NextAt, EnqueuedAt: item.EnqueuedAt,
			ExpiresAt: item.ExpiresAt, LastError: item.LastError, TestedAt: item.TestedAt,
		})
	}
	for _, item := range traffic {
		resp.Traffic = append(resp.Traffic, probeLedgerTrafficItem{
			TokenID: item.TokenID, Model: item.Model, Protocol: item.Protocol, LastSuccessAt: item.LastSuccessAt,
		})
	}
	for _, item := range backoffs {
		resp.AccountBackoffs = append(resp.AccountBackoffs, probeLedgerAccountBackoffItem{
			AccountID: item.AccountID, NextAt: item.NextAt, Reason: item.Reason,
		})
	}
	for _, item := range gates {
		resp.Gates = append(resp.Gates, probeLedgerGateItem{Origin: item.Origin, NextAt: item.NextAt})
	}
	for _, item := range siteUsage {
		resp.SiteUsage = append(resp.SiteUsage, probeLedgerSiteUsageItem{
			SiteID: item.SiteID, MinuteUsed: item.MinuteUsed, HourUsed: item.HourUsed,
		})
	}
	for _, item := range siteProbeUsage {
		resp.SiteProbeUsage = append(resp.SiteProbeUsage, probeLedgerSiteProbeUsageItem{
			SiteID: item.SiteID, MinuteUsed: item.MinuteUsed, HourUsed: item.HourUsed,
		})
	}
	for _, item := range firstKeyUsage {
		resp.FirstKeyUsage = append(resp.FirstKeyUsage, probeLedgerTokenUsageItem{
			TokenID: item.TokenID, DayUsed: item.DayUsed,
		})
	}
	for _, item := range tokenConfigs {
		resp.TokenConfigs = append(resp.TokenConfigs, probeLedgerTokenConfigItem{
			TokenID: item.TokenID, Config: item.Config,
		})
	}
	for _, item := range events {
		resp.RecentEvents = append(resp.RecentEvents, probeLedgerEventItem{
			ID: item.ID, TokenID: item.TokenID, Model: item.Model, Protocol: item.Protocol,
			Tier: item.Tier, Status: item.Status, HTTPStatus: item.HTTPStatus,
			ErrorCode: item.ErrorCode, FailureClass: item.FailureClass,
			DurationMS: item.DurationMS, At: item.At,
		})
	}
	for _, item := range decisions {
		resp.Decisions24h = append(resp.Decisions24h, probeLedgerDecisionCountItem{
			Reason: item.Reason, Count: item.Count,
		})
	}
	resp.PolicyTargets = append(resp.PolicyTargets, policyTargets...)
	resp.ProbeBudget.Accounts = append(resp.ProbeBudget.Accounts, budgetAccounts...)
	resp.ProbeBudget.Entries = append(resp.ProbeBudget.Entries, budgetEntries...)
	writeOK(w, resp)
}
