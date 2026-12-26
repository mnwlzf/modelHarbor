package httpapi

import (
	"fmt"
	"net/http"
	"strings"

	"modelharbor/internal/domain"
	"modelharbor/internal/httpapi/httpx"
	"modelharbor/internal/observability"
)

// 全局探测策略（FR-POOL-038/039；DEC-014）：
//   - GET  /api/v1/admin/settings/probe  返回完整对象（未保存过返回默认值）
//   - PUT  /api/v1/admin/settings/probe  接受任意子集（未提供的字段保持不变），返回完整对象
//
// 非法值一律 400 invalid_probe_settings，不静默夹紧到边界（AGENTS §3.3）。

// probeSettingsInput 用指针区分"未提供"与"显式取值"；0 与 false 都是合法取值。
type probeSettingsInput struct {
	TrafficDelayMinutes *int  `json:"trafficDelayMinutes"`
	FirstEnabled        *bool `json:"firstEnabled"`

	FirstIntervalSeconds   *int  `json:"firstIntervalSeconds"`
	FirstConcurrency       *int  `json:"firstConcurrency"`
	FirstTimeoutSeconds    *int  `json:"firstTimeoutSeconds"`
	FirstSiteRatePerMinute *int  `json:"firstSiteRatePerMinute"`
	FirstSiteRatePerHour   *int  `json:"firstSiteRatePerHour"`
	FirstKeyDailyLimit     *int  `json:"firstKeyDailyLimit"`
	FirstQueueTTLHours     *int  `json:"firstQueueTtlHours"`
	FirstMaxAttempts       *int  `json:"firstMaxAttempts"`
	FirstRetryDelayMinutes *int  `json:"firstRetryDelayMinutes"`
	FirstMaxOutputTokens   *int  `json:"firstMaxOutputTokens"`
	FirstValidityHours     *int  `json:"firstValidityHours"`
	ActiveEnabled          *bool `json:"activeEnabled"`

	ActiveIntervalSeconds   *int `json:"activeIntervalSeconds"`
	ActiveConcurrency       *int `json:"activeConcurrency"`
	ActiveTimeoutSeconds    *int `json:"activeTimeoutSeconds"`
	ActiveSiteRatePerMinute *int `json:"activeSiteRatePerMinute"`
	ActiveSiteRatePerHour   *int `json:"activeSiteRatePerHour"`
	ActiveValidityHours     *int `json:"activeValidityHours"`

	ImagePolicy *probeClassPolicyInput `json:"imagePolicy"`
	TextHot     *probeHotPolicyInput   `json:"textHot"`
	// FR-POOL-050/051：账号预算与同站点互借。
	AccountBudget *probeAccountBudgetInput `json:"accountBudget"`
	// FR-POOL-052/053：错峰、提前与失败重试自适应。
	Scheduling *probeSchedulingInput `json:"scheduling"`
}

// probeClassPolicyInput 用指针区分"未提供"与显式 false/0；按类别解耦的参数组
// （FR-POOL-048）。只允许已知字段，避免嵌套层的未知字段被静默忽略。
type probeClassPolicyInput struct {
	Enabled             *bool `json:"enabled"`
	ValidityHours       *int  `json:"validityHours"`
	FirstValidityHours  *int  `json:"firstValidityHours"`
	TrafficDelayMinutes *int  `json:"trafficDelayMinutes"`
	MaxRecoveryAttempts *int  `json:"maxRecoveryAttempts"`
	CoverageK           *int  `json:"coverageK"`
}

type probeHotPolicyInput struct {
	Enabled       *bool `json:"enabled"`
	Min24hSuccess *int  `json:"min24hSuccess"`
	Min7dSuccess  *int  `json:"min7dSuccess"`
	FreshHours    *int  `json:"freshHours"`
}

type probeAccountBudgetInput struct {
	Enabled              *bool `json:"enabled"`
	PerMinute            *int  `json:"perMinute"`
	PerHour              *int  `json:"perHour"`
	SiteCapPerMinute     *int  `json:"siteCapPerMinute"`
	SiteCapPerHour       *int  `json:"siteCapPerHour"`
	LendingEnabled       *bool `json:"lendingEnabled"`
	ReserveWindowMinutes *int  `json:"reserveWindowMinutes"`
	FirstReservePercent  *int  `json:"firstReservePercent"`
}

type probeSchedulingInput struct {
	StaggerEnabled        *bool   `json:"staggerEnabled"`
	RevisitSafetyMinutes  *int    `json:"revisitSafetyMinutes"`
	LookaheadHours        *int    `json:"lookaheadHours"`
	AdaptiveRetryEnabled  *bool   `json:"adaptiveRetryEnabled"`
	PriorityRecentUseDays *int    `json:"priorityRecentUseDays"`
	FirstOnboardingBatch  *int    `json:"firstOnboardingBatch"`
	PriorityTargets       *string `json:"priorityTargets"`
}

const (
	codeInvalidProbeSettings = "invalid_probe_settings"
)

func (c *Core) handleGetProbeSettings(w http.ResponseWriter, r *http.Request) {
	if c.Store == nil {
		httpx.WriteError(w, http.StatusInternalServerError, domain.CodeStorageError, "存储未初始化")
		return
	}
	settings, err := c.Store.GetProbeSettings(r.Context())
	if err != nil {
		if c.Logger != nil {
			c.Logger.Error("management.probe_settings_read_failed", "error_class", observability.ErrorClass(err))
		}
		httpx.WriteError(w, http.StatusInternalServerError, domain.CodeStorageError, "读取探测策略失败")
		return
	}
	httpx.WriteJSON(w, http.StatusOK, settings)
}

func (c *Core) handlePutProbeSettings(w http.ResponseWriter, r *http.Request) {
	if c.Store == nil {
		httpx.WriteError(w, http.StatusInternalServerError, domain.CodeStorageError, "存储未初始化")
		return
	}
	var in probeSettingsInput
	if err := httpx.Decode(w, r, &in, 128<<10); err != nil {
		httpx.WriteError(w, http.StatusBadRequest, domain.CodeInvalidJSON, "请求体非法："+err.Error())
		return
	}
	current, err := c.Store.GetProbeSettings(r.Context())
	if err != nil {
		if c.Logger != nil {
			c.Logger.Error("management.probe_settings_read_failed", "error_class", observability.ErrorClass(err))
		}
		httpx.WriteError(w, http.StatusInternalServerError, domain.CodeStorageError, "读取探测策略失败")
		return
	}

	provided := false
	applyInt := func(target *int, value *int) {
		if value != nil {
			*target = *value
			provided = true
		}
	}
	applyInt(&current.TrafficDelayMinutes, in.TrafficDelayMinutes)
	if in.FirstEnabled != nil {
		current.FirstEnabled = *in.FirstEnabled
		provided = true
	}
	applyInt(&current.FirstIntervalSeconds, in.FirstIntervalSeconds)
	applyInt(&current.FirstConcurrency, in.FirstConcurrency)
	applyInt(&current.FirstTimeoutSeconds, in.FirstTimeoutSeconds)
	applyInt(&current.FirstSiteRatePerMinute, in.FirstSiteRatePerMinute)
	applyInt(&current.FirstSiteRatePerHour, in.FirstSiteRatePerHour)
	applyInt(&current.FirstKeyDailyLimit, in.FirstKeyDailyLimit)
	applyInt(&current.FirstQueueTTLHours, in.FirstQueueTTLHours)
	applyInt(&current.FirstMaxAttempts, in.FirstMaxAttempts)
	applyInt(&current.FirstRetryDelayMinutes, in.FirstRetryDelayMinutes)
	applyInt(&current.FirstMaxOutputTokens, in.FirstMaxOutputTokens)
	applyInt(&current.FirstValidityHours, in.FirstValidityHours)
	if in.ActiveEnabled != nil {
		current.ActiveEnabled = *in.ActiveEnabled
		provided = true
	}
	applyInt(&current.ActiveIntervalSeconds, in.ActiveIntervalSeconds)
	applyInt(&current.ActiveConcurrency, in.ActiveConcurrency)
	applyInt(&current.ActiveTimeoutSeconds, in.ActiveTimeoutSeconds)
	applyInt(&current.ActiveSiteRatePerMinute, in.ActiveSiteRatePerMinute)
	applyInt(&current.ActiveSiteRatePerHour, in.ActiveSiteRatePerHour)
	applyInt(&current.ActiveValidityHours, in.ActiveValidityHours)
	if in.ImagePolicy != nil {
		provided = true
		p := &current.ImagePolicy
		if in.ImagePolicy.Enabled != nil {
			p.Enabled = *in.ImagePolicy.Enabled
		}
		applyInt(&p.ValidityHours, in.ImagePolicy.ValidityHours)
		applyInt(&p.FirstValidityHours, in.ImagePolicy.FirstValidityHours)
		applyInt(&p.TrafficDelayMinutes, in.ImagePolicy.TrafficDelayMinutes)
		applyInt(&p.MaxRecoveryAttempts, in.ImagePolicy.MaxRecoveryAttempts)
		applyInt(&p.CoverageK, in.ImagePolicy.CoverageK)
	}
	if in.TextHot != nil {
		provided = true
		p := &current.TextHot
		if in.TextHot.Enabled != nil {
			p.Enabled = *in.TextHot.Enabled
		}
		applyInt(&p.Min24hSuccess, in.TextHot.Min24hSuccess)
		applyInt(&p.Min7dSuccess, in.TextHot.Min7dSuccess)
		applyInt(&p.FreshHours, in.TextHot.FreshHours)
	}
	if in.AccountBudget != nil {
		provided = true
		p := &current.AccountBudget
		if in.AccountBudget.Enabled != nil {
			p.Enabled = *in.AccountBudget.Enabled
		}
		applyInt(&p.PerMinute, in.AccountBudget.PerMinute)
		applyInt(&p.PerHour, in.AccountBudget.PerHour)
		applyInt(&p.SiteCapPerMinute, in.AccountBudget.SiteCapPerMinute)
		applyInt(&p.SiteCapPerHour, in.AccountBudget.SiteCapPerHour)
		if in.AccountBudget.LendingEnabled != nil {
			p.LendingEnabled = *in.AccountBudget.LendingEnabled
		}
		applyInt(&p.ReserveWindowMinutes, in.AccountBudget.ReserveWindowMinutes)
		applyInt(&p.FirstReservePercent, in.AccountBudget.FirstReservePercent)
	}
	if in.Scheduling != nil {
		provided = true
		p := &current.Scheduling
		if in.Scheduling.StaggerEnabled != nil {
			p.StaggerEnabled = *in.Scheduling.StaggerEnabled
		}
		applyInt(&p.RevisitSafetyMinutes, in.Scheduling.RevisitSafetyMinutes)
		applyInt(&p.LookaheadHours, in.Scheduling.LookaheadHours)
		if in.Scheduling.AdaptiveRetryEnabled != nil {
			p.AdaptiveRetryEnabled = *in.Scheduling.AdaptiveRetryEnabled
		}
		applyInt(&p.PriorityRecentUseDays, in.Scheduling.PriorityRecentUseDays)
		applyInt(&p.FirstOnboardingBatch, in.Scheduling.FirstOnboardingBatch)
		if in.Scheduling.PriorityTargets != nil {
			p.PriorityTargets = *in.Scheduling.PriorityTargets
		}
	}

	if !provided {
		httpx.WriteError(w, http.StatusBadRequest, domain.CodeInvalidJSON, "没有可更新的字段")
		return
	}
	if message := validateProbeSettings(current); message != "" {
		httpx.WriteError(w, http.StatusBadRequest, codeInvalidProbeSettings, message)
		return
	}
	// FR-POOL-052：重点清单规范化为去重后的 `tokenId|model|protocol` 多行文本（空行忽略）。
	if targets, err := domain.ParseProbePriorityTargets(current.Scheduling.PriorityTargets); err == nil {
		lines := make([]string, 0, len(targets))
		for _, target := range targets {
			lines = append(lines, fmt.Sprintf("%d|%s|%s", target.TokenID, target.Model, target.Protocol))
		}
		current.Scheduling.PriorityTargets = strings.Join(lines, "\n")
	}
	if err := c.Store.PutProbeSettings(r.Context(), current); err != nil {
		if c.Logger != nil {
			c.Logger.Error("management.probe_settings_write_failed", "error_class", observability.ErrorClass(err))
		}
		httpx.WriteError(w, http.StatusInternalServerError, domain.CodeStorageError, "保存探测策略失败")
		return
	}
	httpx.WriteJSON(w, http.StatusOK, current)
}

// validateProbeSettings 返回第一条越界说明；全部合法时返回空串。
func validateProbeSettings(s domain.ProbeSettings) string {
	type bound struct {
		name     string
		value    int
		min, max int
	}
	checks := []bound{
		{"trafficDelayMinutes", s.TrafficDelayMinutes, domain.ProbeTrafficDelayMin, domain.ProbeTrafficDelayMax},
		{"firstIntervalSeconds", s.FirstIntervalSeconds, domain.ProbeFirstIntervalMin, domain.ProbeFirstIntervalMax},
		{"firstConcurrency", s.FirstConcurrency, domain.ProbeFirstConcurrencyMin, domain.ProbeFirstConcurrencyMax},
		{"firstTimeoutSeconds", s.FirstTimeoutSeconds, domain.ProbeFirstTimeoutMin, domain.ProbeFirstTimeoutMax},
		{"firstSiteRatePerMinute", s.FirstSiteRatePerMinute, domain.ProbeFirstRatePerMinuteMin, domain.ProbeFirstRatePerMinuteMax},
		{"firstSiteRatePerHour", s.FirstSiteRatePerHour, domain.ProbeFirstRatePerHourMin, domain.ProbeFirstRatePerHourMax},
		{"firstKeyDailyLimit", s.FirstKeyDailyLimit, 0, domain.ProbeFirstKeyDailyLimitMax},
		{"firstQueueTtlHours", s.FirstQueueTTLHours, domain.ProbeFirstQueueTTLMin, domain.ProbeFirstQueueTTLMax},
		{"firstMaxAttempts", s.FirstMaxAttempts, domain.ProbeFirstMaxAttemptsMin, domain.ProbeFirstMaxAttemptsMax},
		{"firstRetryDelayMinutes", s.FirstRetryDelayMinutes, domain.ProbeFirstRetryDelayMin, domain.ProbeFirstRetryDelayMax},
		{"firstMaxOutputTokens", s.FirstMaxOutputTokens, domain.ProbeFirstMaxOutputTokensMin, domain.ProbeFirstMaxOutputTokensMax},
		{"firstValidityHours", s.FirstValidityHours, domain.ProbeFirstValidityMin, domain.ProbeFirstValidityMax},
		{"activeIntervalSeconds", s.ActiveIntervalSeconds, domain.ProbeActiveIntervalMin, domain.ProbeActiveIntervalMax},
		{"activeConcurrency", s.ActiveConcurrency, domain.ProbeActiveConcurrencyMin, domain.ProbeActiveConcurrencyMax},
		{"activeTimeoutSeconds", s.ActiveTimeoutSeconds, domain.ProbeActiveTimeoutMin, domain.ProbeActiveTimeoutMax},
		{"activeSiteRatePerMinute", s.ActiveSiteRatePerMinute, domain.ProbeActiveRatePerMinuteMin, domain.ProbeActiveRatePerMinuteMax},
		{"activeSiteRatePerHour", s.ActiveSiteRatePerHour, domain.ProbeActiveRatePerHourMin, domain.ProbeActiveRatePerHourMax},
		{"activeValidityHours", s.ActiveValidityHours, domain.ProbeActiveValidityMin, domain.ProbeActiveValidityMax},
		{"imagePolicy.validityHours", s.ImagePolicy.ValidityHours, domain.ProbeImageValidityMin, domain.ProbeImageValidityMax},
		{"imagePolicy.firstValidityHours", s.ImagePolicy.FirstValidityHours, domain.ProbeImageValidityMin, domain.ProbeImageValidityMax},
		{"imagePolicy.trafficDelayMinutes", s.ImagePolicy.TrafficDelayMinutes, domain.ProbeTrafficDelayMin, domain.ProbeTrafficDelayMax},
		{"imagePolicy.maxRecoveryAttempts", s.ImagePolicy.MaxRecoveryAttempts, domain.ProbeImageMaxRecoveryMin, domain.ProbeImageMaxRecoveryMax},
		{"imagePolicy.coverageK", s.ImagePolicy.CoverageK, domain.ProbeImageCoverageMin, domain.ProbeImageCoverageMax},
		{"textHot.min24hSuccess", s.TextHot.Min24hSuccess, domain.ProbeHotMin24hSuccessMin, domain.ProbeHotMin24hSuccessMax},
		{"textHot.min7dSuccess", s.TextHot.Min7dSuccess, domain.ProbeHotMin7dSuccessMin, domain.ProbeHotMin7dSuccessMax},
		{"textHot.freshHours", s.TextHot.FreshHours, domain.ProbeHotFreshHoursMin, domain.ProbeHotFreshHoursMax},
		{"accountBudget.perMinute", s.AccountBudget.PerMinute, domain.ProbeAccountPerMinuteMin, domain.ProbeAccountPerMinuteMax},
		{"accountBudget.perHour", s.AccountBudget.PerHour, domain.ProbeAccountPerHourMin, domain.ProbeAccountPerHourMax},
		{"accountBudget.siteCapPerMinute", s.AccountBudget.SiteCapPerMinute, domain.ProbeAccountSiteCapMinuteMin, domain.ProbeAccountSiteCapMinuteMax},
		{"accountBudget.siteCapPerHour", s.AccountBudget.SiteCapPerHour, domain.ProbeAccountSiteCapHourMin, domain.ProbeAccountSiteCapHourMax},
		{"accountBudget.reserveWindowMinutes", s.AccountBudget.ReserveWindowMinutes, domain.ProbeAccountReserveWindowMin, domain.ProbeAccountReserveWindowMax},
		{"accountBudget.firstReservePercent", s.AccountBudget.FirstReservePercent, domain.ProbeAccountFirstReservePctMin, domain.ProbeAccountFirstReservePctMax},
		{"scheduling.revisitSafetyMinutes", s.Scheduling.RevisitSafetyMinutes, domain.ProbeSchedulingSafetyMin, domain.ProbeSchedulingSafetyMax},
		{"scheduling.lookaheadHours", s.Scheduling.LookaheadHours, domain.ProbeSchedulingLookaheadMin, domain.ProbeSchedulingLookaheadMax},
		{"scheduling.priorityRecentUseDays", s.Scheduling.PriorityRecentUseDays, domain.ProbeSchedulingRecentUseMin, domain.ProbeSchedulingRecentUseMax},
		{"scheduling.firstOnboardingBatch", s.Scheduling.FirstOnboardingBatch, domain.ProbeSchedulingOnboardingMin, domain.ProbeSchedulingOnboardingMax},
	}
	for _, check := range checks {
		if check.value < check.min || check.value > check.max {
			return check.name + " 超出允许范围"
		}
	}
	if s.FirstSiteRatePerHour < s.FirstSiteRatePerMinute {
		return "firstSiteRatePerHour 不能小于 firstSiteRatePerMinute"
	}
	if s.ActiveSiteRatePerHour < s.ActiveSiteRatePerMinute {
		return "activeSiteRatePerHour 不能小于 activeSiteRatePerMinute"
	}
	if s.TextHot.Min7dSuccess < s.TextHot.Min24hSuccess {
		return "textHot.min7dSuccess 不能小于 textHot.min24hSuccess"
	}
	if s.AccountBudget.PerHour < s.AccountBudget.PerMinute {
		return "accountBudget.perHour 不能小于 accountBudget.perMinute"
	}
	if s.AccountBudget.SiteCapPerMinute > 0 && s.AccountBudget.SiteCapPerHour > 0 &&
		s.AccountBudget.SiteCapPerHour < s.AccountBudget.SiteCapPerMinute {
		return "accountBudget.siteCapPerHour 不能小于 accountBudget.siteCapPerMinute"
	}
	if strings.TrimSpace(s.Scheduling.PriorityTargets) != "" {
		if _, err := domain.ParseProbePriorityTargets(s.Scheduling.PriorityTargets); err != nil {
			return err.Error()
		}
	}
	return ""
}
