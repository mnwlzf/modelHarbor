package persistence

import (
	"math"
	"sort"
	"strconv"
	"strings"
	"time"

	"modelharbor/internal/domain"
)

// model_pool_routing_calc.go 是快照的纯计算部分：把 loadModelPoolRoutingRaw 读到的真实行
// 聚合为 ModelPoolRoutingSnapshot。这里不访问数据库/网络/时钟（now 由调用方给出），便于单测。
//
// 统计口径（与 mockup README / data.json 核对一致，详见 backend-notes.md）：
//   - 请求窗口 = 库内全部 proxy_requests；requests 状态取 proxy_requests.status；
//   - 航道真实尝试按 proxy_attempts.channel_id 归属；requestStatuses 是尝试状态计数；
//   - 完成率 = succeeded / 分母（分母为 0 → null；分母>0 且 0 成功 → 0）；
//   - 耗时/首 Token 分位数只用成功样本（请求耗时用成功请求的 data.durationMs>0；
//     航道耗时/TTFT 用成功尝试的 data.durationMs>0 / data.ttftMs>0），无样本 → null；
//   - 分位数用线性插值后四舍五入到整数毫秒；均值四舍五入到整数毫秒；
//   - 探测证据按 now 判定：raw passed 且 valid_until 不晚于 now → 有效状态 "retry"（待复验）。

type mprProbeKey struct {
	tokenID  int64
	model    string
	protocol string
}

type mprKeyAgg struct {
	requests  int
	succeeded int
	outcomes  map[string]int
	models    map[string]struct{}
	protocols map[string]struct{}
}

func newMPRKeyAgg() *mprKeyAgg {
	return &mprKeyAgg{
		outcomes:  map[string]int{},
		models:    map[string]struct{}{},
		protocols: map[string]struct{}{},
	}
}

type mprAnomalyKey struct {
	status string
	code   string
	class  string
}

type mprRouteAgg struct {
	total           int
	succeeded       int
	cancelled       int
	outcomeUnknown  int
	failed          int
	running         int
	promptTokens    int64
	completionToken int64
	durations       []int64
	firstAt         time.Time
	lastAt          time.Time
	hasRange        bool
	keys            map[string]struct{}
	protocols       map[string]struct{}
	reasons         map[string]int
	candidates      int
	eligibleByCh    map[int64]int
	reasonsByCh     map[int64]map[string]int
	anomalies       map[mprAnomalyKey]int
}

func newMPRRouteAgg() *mprRouteAgg {
	return &mprRouteAgg{
		keys:         map[string]struct{}{},
		protocols:    map[string]struct{}{},
		reasons:      map[string]int{},
		eligibleByCh: map[int64]int{},
		reasonsByCh:  map[int64]map[string]int{},
		anomalies:    map[mprAnomalyKey]int{},
	}
}

type mprLaneAgg struct {
	attempts       int
	succeeded      int
	outcomeUnknown int
	cancelled      int
	failed         int
	statuses       map[string]int
	ttft           []int64
	durations      []int64
}

func newMPRLaneAgg() *mprLaneAgg {
	return &mprLaneAgg{statuses: map[string]int{}}
}

type mprHourAgg struct {
	succeeded      int
	cancelled      int
	outcomeUnknown int
	failed         int
	running        int
	total          int
}

type mprTokenStats struct {
	probes         ModelPoolRoutingProbeCounts
	discovered     int
	available      int
	enabledCatalog int
	names          []string
	attempts       int
	lanes          int
}

// buildModelPoolRoutingSnapshot 是纯函数：raw 已经全部加载完成。所有数组/映射都初始化为
// 非 nil 空值，保证 JSON 输出 [] / {} 而不是 null（未知标量仍为 null）。
func buildModelPoolRoutingSnapshot(raw modelPoolRoutingRaw, now time.Time, loc *time.Location) ModelPoolRoutingSnapshot {
	if now.IsZero() {
		now = time.Now().UTC()
	}
	now = now.UTC()
	if loc == nil {
		loc = time.UTC
	}

	// ---------- 探测证据：按 now 判定有效状态 ----------
	probeByKey := make(map[mprProbeKey]domain.Probe, len(raw.probes))
	tokenProbes := make(map[int64]*ModelPoolRoutingProbeCounts)
	for _, p := range raw.probes {
		probeByKey[mprProbeKey{p.TokenID, p.Model, p.Protocol}] = p
		counts := tokenProbes[p.TokenID]
		if counts == nil {
			counts = &ModelPoolRoutingProbeCounts{}
			tokenProbes[p.TokenID] = counts
		}
		counts.Total++
		switch mprEffectiveProbeStatus(p, now) {
		case domain.ProbePassed:
			counts.Passed++
		case domain.ProbeFailed:
			counts.Failed++
		case domain.ProbeRetry:
			counts.Retry++
		case domain.ProbePending:
			counts.Pending++
		}
	}

	// ---------- 目录行（token_models） ----------
	tokenStats := make(map[int64]*mprTokenStats)
	catalogRows := 0
	catalogNameSet := make(map[string]struct{})
	for _, row := range raw.catalog {
		catalogRows++
		catalogNameSet[strings.ToLower(strings.TrimSpace(row.Name))] = struct{}{}
		stats := tokenStats[row.TokenID]
		if stats == nil {
			stats = &mprTokenStats{}
			tokenStats[row.TokenID] = stats
		}
		stats.discovered++
		if row.Available {
			stats.available++
		}
		if row.Enabled && row.Available {
			stats.enabledCatalog++
		}
		stats.names = append(stats.names, row.Name)
	}
	for _, stats := range tokenStats {
		// 目录名保留原始大小写与全部行（同一模型的不同大小写拼写各自保留），仅按不区分大小写排序。
		stats.names = mprSortCatalogNames(stats.names)
	}
	// 回填每个 token 的探测四态统计（含没有目录行、只有 probe 的 token）：
	// tokens[].probes、sites[].passed/probes、overview.probes* 都读这一份，避免各算各的漂移。
	for _, t := range raw.tokens {
		stats := tokenStats[t.ID]
		if stats == nil {
			stats = &mprTokenStats{}
			tokenStats[t.ID] = stats
		}
		if counts := tokenProbes[t.ID]; counts != nil {
			stats.probes = *counts
		}
	}

	// ---------- 航道静态聚合：每 Key 的航道数 ----------
	lanesByToken := make(map[int64]int)
	channelRowsByRoute := make(map[int64][]mprChannelRow)
	for _, ch := range raw.channels {
		lanesByToken[ch.TokenID]++
		channelRowsByRoute[ch.RouteID] = append(channelRowsByRoute[ch.RouteID], ch)
	}

	// ---------- 尝试聚合（proxy_attempts） ----------
	attemptsTotal, attemptsSucceeded := 0, 0
	attemptsByToken := make(map[int64]int)
	laneAggs := make(map[int64]*mprLaneAgg)
	lastAttempt := make(map[int64]mprAttemptRow)
	for _, a := range raw.attempts {
		attemptsTotal++
		if a.Status == domain.RequestSucceeded {
			attemptsSucceeded++
		}
		attemptsByToken[a.TokenID]++
		lastAttempt[a.RequestID] = a
		agg := laneAggs[a.ChannelID]
		if agg == nil {
			agg = newMPRLaneAgg()
			laneAggs[a.ChannelID] = agg
		}
		agg.attempts++
		agg.statuses[a.Status]++
		switch a.Status {
		case domain.RequestSucceeded:
			agg.succeeded++
			// 只有成功尝试的耗时/首 Token 进入分位数样本；0 表示未记录（未知），不当作 0ms。
			if a.Data.DurationMS > 0 {
				agg.durations = append(agg.durations, a.Data.DurationMS)
			}
			if a.Data.TTFTMS > 0 {
				agg.ttft = append(agg.ttft, a.Data.TTFTMS)
			}
		case domain.RequestUnknown:
			agg.outcomeUnknown++
		case domain.RequestCancelled:
			agg.cancelled++
		case domain.RequestFailed:
			agg.failed++
		}
	}

	// ---------- 请求聚合（proxy_requests，窗口=全部） ----------
	routeIDs := make(map[int64]struct{}, len(raw.routes))
	for _, r := range raw.routes {
		routeIDs[r.ID] = struct{}{}
	}
	keyNameByID := make(map[int64]string, len(raw.keys))
	for _, k := range raw.keys {
		keyNameByID[k.ID] = k.Name
	}
	keyAggs := make(map[int64]*mprKeyAgg)
	routeAggs := make(map[int64]*mprRouteAgg)
	for _, r := range raw.routes {
		routeAggs[r.ID] = newMPRRouteAgg()
	}

	var (
		reqTotal, reqSucceeded, reqCancelled, reqUnknown, reqFailed, reqRunning int
		promptTokens, completionTokens                                          int64
		firstReqAt, lastReqAt                                                   time.Time
		hasReqRange                                                             bool
		reasonEvaluations                                                       int
	)
	reasonTotals := map[string]int{}
	hourAggs := make(map[string]*mprHourAgg)
	var firstBucket, lastBucket time.Time
	hasBuckets := false

	for _, r := range raw.requests {
		reqTotal++
		switch r.Status {
		case domain.RequestSucceeded:
			reqSucceeded++
		case domain.RequestCancelled:
			reqCancelled++
		case domain.RequestUnknown:
			reqUnknown++
		case domain.RequestFailed:
			reqFailed++
		case domain.RequestRunning:
			reqRunning++
		}
		started := r.StartedAt
		if !started.IsZero() {
			if !hasReqRange || started.Before(firstReqAt) {
				firstReqAt = started
			}
			if !hasReqRange || started.After(lastReqAt) {
				lastReqAt = started
			}
			hasReqRange = true
			local := started.In(loc)
			bucket := time.Date(local.Year(), local.Month(), local.Day(), local.Hour(), 0, 0, 0, loc)
			agg := hourAggs[bucket.Format("2006-01-02 15")]
			if agg == nil {
				agg = &mprHourAgg{}
				hourAggs[bucket.Format("2006-01-02 15")] = agg
			}
			agg.total++
			switch r.Status {
			case domain.RequestSucceeded:
				agg.succeeded++
			case domain.RequestCancelled:
				agg.cancelled++
			case domain.RequestUnknown:
				agg.outcomeUnknown++
			case domain.RequestFailed:
				agg.failed++
			case domain.RequestRunning:
				agg.running++
			}
			if !hasBuckets || bucket.Before(firstBucket) {
				firstBucket = bucket
			}
			if !hasBuckets || bucket.After(lastBucket) {
				lastBucket = bucket
			}
			hasBuckets = true
		}

		if r.Data.Usage != nil {
			if r.Data.Usage.PromptTokens != nil {
				promptTokens += *r.Data.Usage.PromptTokens
			}
			if r.Data.Usage.CompletionTokens != nil {
				completionTokens += *r.Data.Usage.CompletionTokens
			}
		}

		// 分发 Key 聚合（只对 id>0 的请求；key 行已删除的历史请求无法归到 keys[]，但仍计入 overview）。
		if r.KeyID > 0 {
			ka := keyAggs[r.KeyID]
			if ka == nil {
				ka = newMPRKeyAgg()
				keyAggs[r.KeyID] = ka
			}
			ka.requests++
			if r.Status != "" {
				ka.outcomes[r.Status]++
			}
			if r.Status == domain.RequestSucceeded {
				ka.succeeded++
			}
			if model := strings.TrimSpace(raw.resolver.Canonical(r.Data.Model)); model != "" {
				ka.models[model] = struct{}{}
			}
			if protocol := strings.TrimSpace(r.Data.Protocol); protocol != "" {
				ka.protocols[protocol] = struct{}{}
			}
		}

		ra := routeAggs[r.RouteID] // 不存在（route_id 为空或已删除）时为 nil，不参与路由统计
		if ra != nil {
			ra.total++
			switch r.Status {
			case domain.RequestSucceeded:
				ra.succeeded++
			case domain.RequestCancelled:
				ra.cancelled++
			case domain.RequestUnknown:
				ra.outcomeUnknown++
			case domain.RequestFailed:
				ra.failed++
			case domain.RequestRunning:
				ra.running++
			}
			if r.Data.Usage != nil {
				if r.Data.Usage.PromptTokens != nil {
					ra.promptTokens += *r.Data.Usage.PromptTokens
				}
				if r.Data.Usage.CompletionTokens != nil {
					ra.completionToken += *r.Data.Usage.CompletionTokens
				}
			}
			if r.Status == domain.RequestSucceeded && r.Data.DurationMS > 0 {
				ra.durations = append(ra.durations, r.Data.DurationMS)
			}
			if !started.IsZero() {
				if !ra.hasRange || started.Before(ra.firstAt) {
					ra.firstAt = started
				}
				if !ra.hasRange || started.After(ra.lastAt) {
					ra.lastAt = started
				}
				ra.hasRange = true
			}
			keyName := ""
			if r.KeyID > 0 {
				keyName = strings.TrimSpace(keyNameByID[r.KeyID])
			}
			if keyName == "" {
				keyName = strings.TrimSpace(r.Data.KeyName)
			}
			if keyName != "" {
				ra.keys[keyName] = struct{}{}
			}
			if protocol := strings.TrimSpace(r.Data.Protocol); protocol != "" {
				ra.protocols[protocol] = struct{}{}
			}
		}

		// 真实规划记录：所有候选评估（含未进入当前航道的候选，仍计入 reasons/avgCandidates）。
		// 空 reason 不是合法原因码：不计入 reasonTotals/reasonEvaluations/avgCandidates，避免制造 "" 键。
		for _, c := range r.Data.Decision.Candidates {
			reason := strings.TrimSpace(c.Reason)
			if reason == "" {
				continue
			}
			reasonEvaluations++
			reasonTotals[reason]++
			if ra == nil {
				continue
			}
			ra.candidates++
			ra.reasons[reason]++
			if reason == domain.ReasonEligible {
				ra.eligibleByCh[c.ChannelID]++
			}
			byReason := ra.reasonsByCh[c.ChannelID]
			if byReason == nil {
				byReason = map[string]int{}
				ra.reasonsByCh[c.ChannelID] = byReason
			}
			byReason[reason]++
		}

		// 非成功请求（取消/失败/结果未知）的异常归因：错误码/错误分类取最后一条尝试的
		// errorCode/errorClass（稳定枚举码，非上游原文）；无尝试或尝试未带错误码时回退请求终态
		// errorCode。不含 running（尚未有结论）。
		if ra != nil {
			switch r.Status {
			case domain.RequestCancelled, domain.RequestFailed, domain.RequestUnknown:
				code := ""
				class := ""
				if a, ok := lastAttempt[r.ID]; ok {
					code = strings.TrimSpace(a.Data.ErrorCode)
					class = strings.TrimSpace(a.Data.ErrorClass)
				}
				if code == "" {
					code = strings.TrimSpace(r.Data.ErrorCode)
				}
				ra.anomalies[mprAnomalyKey{status: r.Status, code: code, class: class}]++
			}
		}
	}

	// ---------- accounts ----------
	accounts := make([]ModelPoolRoutingAccount, 0, len(raw.accounts))
	tokensByAccount := make(map[int64]int)
	enabledTokensByAccount := make(map[int64]int)
	for _, t := range raw.tokens {
		tokensByAccount[t.AccountID]++
		if t.Enabled {
			enabledTokensByAccount[t.AccountID]++
		}
	}
	accountSnapshotByID := make(map[int64]*domain.ManagementSnapshot, len(raw.accounts))
	for _, a := range raw.accounts {
		accountSnapshotByID[a.ID] = a.Snapshot
		out := ModelPoolRoutingAccount{
			ID:            a.ID,
			Name:          a.Name,
			Enabled:       a.Enabled,
			SiteID:        a.SiteID,
			Site:          a.SiteName,
			EnabledTokens: enabledTokensByAccount[a.ID],
			Tokens:        tokensByAccount[a.ID],
		}
		if snap := a.Snapshot; snap != nil {
			out.SyncedAt = mprRFC3339Ptr(snap.SyncedAt)
			out.Balance = mprFloatPtr(snap.Profile.Balance)
			out.FrozenBalance = mprFloatPtr(snap.Profile.FrozenBalance)
			out.Concurrency = mprIntAsFloatPtr(snap.Profile.Concurrency)
			out.RPMLimit = mprIntAsFloatPtr(snap.Profile.RPMLimit)
			if status := strings.TrimSpace(snap.Profile.Status); status != "" {
				out.UpstreamStatus = &status
			}
			out.TodayActualCost = mprFloatPtr(snap.Usage.TodayActualCost)
			out.TodayOriginalCost = mprFloatPtr(snap.Usage.TodayOriginalCost)
			out.TodayRequests = mprInt64AsFloatPtr(snap.Usage.TodayRequests)
			out.TodayTokens = mprInt64AsFloatPtr(snap.Usage.TodayTokens)
			out.TotalActualCost = mprFloatPtr(snap.Usage.TotalActualCost)
		}
		accounts = append(accounts, out)
	}

	// ---------- tokens ----------
	tokens := make([]ModelPoolRoutingToken, 0, len(raw.tokens))
	for _, t := range raw.tokens {
		stats := tokenStats[t.ID]
		if stats == nil {
			stats = &mprTokenStats{}
		}
		names := stats.names
		if names == nil {
			names = []string{}
		}
		tokens = append(tokens, ModelPoolRoutingToken{
			ID:                t.ID,
			Name:              t.Name,
			Enabled:           t.Enabled,
			SiteID:            t.SiteID,
			Site:              t.SiteName,
			AccountID:         t.AccountID,
			Account:           t.AccountName,
			EffectiveRate:     mprFloatPtr(t.Settings.EffectiveRate),
			GroupRate:         mprFloatPtr(t.Settings.GroupRate),
			SnapshotRate:      mprFloatPtr(t.Settings.SnapshotRate),
			BillingValidUntil: mprTimePtr(t.Settings.BillingValidUntil),
			Discovered:        stats.discovered,
			Available:         stats.available,
			EnabledCatalog:    stats.enabledCatalog,
			CatalogNames:      names,
			Probes:            stats.probes,
			Attempts:          attemptsByToken[t.ID],
			Lanes:             lanesByToken[t.ID],
		})
	}

	// ---------- sites ----------
	type siteAccountAgg struct {
		count int
		only  *mprAccountRow
	}
	siteAccounts := make(map[int64]*siteAccountAgg)
	for i := range raw.accounts {
		a := &raw.accounts[i]
		agg := siteAccounts[a.SiteID]
		if agg == nil {
			agg = &siteAccountAgg{}
			siteAccounts[a.SiteID] = agg
		}
		agg.count++
		if agg.count == 1 {
			agg.only = a
		} else {
			agg.only = nil
		}
	}
	tokenByID := make(map[int64]mprTokenRow, len(raw.tokens))
	for _, t := range raw.tokens {
		tokenByID[t.ID] = t
	}
	sites := make([]ModelPoolRoutingSite, 0, len(raw.sites))
	for _, s := range raw.sites {
		out := ModelPoolRoutingSite{
			ID:       s.ID,
			Name:     s.Name,
			Platform: s.Platform,
			Enabled:  s.Enabled,
			Rates:    []float64{},
		}
		if agg := siteAccounts[s.ID]; agg != nil {
			out.Accounts = agg.count
		}
		rateSet := map[float64]struct{}{}
		for _, t := range raw.tokens {
			if t.SiteID != s.ID {
				continue
			}
			out.TokensTotal++
			if t.Enabled {
				out.TokensEnabled++
			}
			stats := tokenStats[t.ID]
			if stats != nil {
				out.Discovered += stats.discovered
				out.Passed += stats.probes.Passed
				out.Probes += stats.probes.Total
			}
			out.Attempts += attemptsByToken[t.ID]
			out.Lanes += lanesByToken[t.ID]
			// rates 只取启用中 Key 的已存生效倍率；停用 Key 与未知(null)不参与（与快照一致）。
			if t.Enabled && t.Settings.EffectiveRate != nil {
				rateSet[*t.Settings.EffectiveRate] = struct{}{}
			}
		}
		for rate := range rateSet {
			out.Rates = append(out.Rates, rate)
		}
		sort.Float64s(out.Rates)
		// 站点级余额/今日实付/并发/同步时间只在站点恰有一个账号时取该账号的管理快照；
		// 0 个账号或多账号时这些单值字段无法诚实归属 → null。
		if agg := siteAccounts[s.ID]; agg != nil && agg.count == 1 && agg.only != nil && agg.only.Snapshot != nil {
			snap := agg.only.Snapshot
			out.Balance = mprFloatPtr(snap.Profile.Balance)
			out.TodayActualCost = mprFloatPtr(snap.Usage.TodayActualCost)
			out.Concurrency = mprIntAsFloatPtr(snap.Profile.Concurrency)
			out.SyncedAt = mprRFC3339Ptr(snap.SyncedAt)
		}
		sites = append(sites, out)
	}

	// ---------- keys（分发 Key） ----------
	keys := make([]ModelPoolRoutingKey, 0, len(raw.keys))
	for _, k := range raw.keys {
		out := ModelPoolRoutingKey{
			ID:           k.ID,
			Name:         k.Name,
			Enabled:      mprKeyUsable(k, now),
			MaxRate:      mprFloatPtr(k.MaxRate),
			Strategy:     k.Strategy,
			ScopeAllow:   []string{},
			ScopeExclude: []string{},
			MaxRPM:       k.MaxRPM,
			MaxInflight:  k.MaxInflight,
			Outcomes:     map[string]int{},
			Models:       []string{},
			Protocols:    []string{},
		}
		if k.Scope != nil {
			out.ScopeAllow = append(out.ScopeAllow, k.Scope.Allow...)
			out.ScopeExclude = append(out.ScopeExclude, k.Scope.Exclude...)
		} else {
			// 旧版精确名单模型：无 scope 时 policy.models 等价于允许名单。
			out.ScopeAllow = append(out.ScopeAllow, k.Models...)
		}
		if agg := keyAggs[k.ID]; agg != nil {
			out.Requests = agg.requests
			out.Succeeded = agg.succeeded
			for status, count := range agg.outcomes {
				if count > 0 {
					out.Outcomes[status] = count
				}
			}
			out.Models = mprSortedSet(agg.models, false)
			out.Protocols = mprSortedSet(agg.protocols, false)
		}
		keys = append(keys, out)
	}

	// ---------- routes ----------
	routes := make([]ModelPoolRoutingRoute, 0, len(raw.routes))
	for _, r := range raw.routes {
		cfg, ok := raw.routeCfg[r.ID]
		if !ok {
			cfg = domain.DefaultRouteSettings()
		}
		if cfg.Strategy == "" {
			cfg.Strategy = r.Strategy
		}
		agg := routeAggs[r.ID]
		if agg == nil {
			agg = newMPRRouteAgg()
		}
		lanes := make([]ModelPoolRoutingLane, 0, len(channelRowsByRoute[r.ID]))
		eligibleIn := map[string]int{}
		chosenIn := map[string]int{}
		eligibleLanes, chosenLanes := 0, 0
		var routeTTFT []int64

		for _, ch := range channelRowsByRoute[r.ID] {
			protocols := mprLaneProtocols(ch.Settings)
			evidence := make(map[string]*ModelPoolRoutingEvidence, len(protocols))
			for _, protocol := range protocols {
				if probe, found := probeByKey[mprProbeKey{ch.TokenID, ch.UpstreamModel, protocol}]; found {
					evidence[protocol] = mprBuildEvidence(probe, now)
				} else {
					// 协议在航道配置里但没有 probe 行：保留 key、值为 null（页面显示"无记录"，不补 passed）。
					evidence[protocol] = nil
				}
			}
			laneAgg := laneAggs[ch.ID]
			actual := mprBuildLaneActual(laneAgg)
			observedReasons := map[string]int{}
			if byReason := agg.reasonsByCh[ch.ID]; byReason != nil {
				for reason, count := range byReason {
					observedReasons[reason] = count
				}
			}
			lane := ModelPoolRoutingLane{
				ChannelID:     ch.ID,
				TokenID:       ch.TokenID,
				TokenName:     ch.TokenName,
				TokenEnabled:  ch.TokenEnabled,
				SiteID:        ch.SiteID,
				Site:          ch.SiteName,
				AccountID:     ch.AccountID,
				Account:       ch.AccountName,
				UpstreamModel: ch.UpstreamModel,
				Priority:      ch.Priority,
				Enabled:       ch.Enabled,
				Protocols:     protocols,
				Prices: ModelPoolRoutingPrices{
					InputPriceMicro:      mprInt64Ptr(ch.Settings.InputPriceMicro),
					OutputPriceMicro:     mprInt64Ptr(ch.Settings.OutputPriceMicro),
					CacheReadPriceMicro:  mprInt64Ptr(ch.Settings.CacheReadPriceMicro),
					CacheWritePriceMicro: mprInt64Ptr(ch.Settings.CacheWritePriceMicro),
				},
				Evidence:           evidence,
				ObservedEligibleIn: agg.eligibleByCh[ch.ID],
				ObservedChosenIn:   actual.Attempts,
				ObservedReasons:    observedReasons,
				Actual:             actual,
			}
			if token, found := tokenByID[ch.TokenID]; found {
				lane.Rate = mprFloatPtr(token.Settings.EffectiveRate)
				lane.GroupRate = mprFloatPtr(token.Settings.GroupRate)
				lane.SnapshotRate = mprFloatPtr(token.Settings.SnapshotRate)
				lane.BillingValidUntil = mprTimePtr(token.Settings.BillingValidUntil)
			}
			lanes = append(lanes, lane)

			channelKey := strconv.FormatInt(ch.ID, 10)
			if lane.ObservedEligibleIn > 0 {
				eligibleLanes++
				eligibleIn[channelKey] = lane.ObservedEligibleIn
			}
			if lane.Actual.Attempts > 0 {
				chosenLanes++
				chosenIn[channelKey] = lane.Actual.Attempts
			}
			if laneAgg != nil {
				routeTTFT = append(routeTTFT, laneAgg.ttft...)
			}
		}

		demand := ModelPoolRoutingDemand{
			Total:            agg.total,
			Succeeded:        agg.succeeded,
			Cancelled:        agg.cancelled,
			OutcomeUnknown:   agg.outcomeUnknown,
			Failed:           agg.failed,
			Running:          agg.running,
			CompletionPct:    mprPct1(agg.succeeded, agg.total),
			PromptTokens:     agg.promptTokens,
			CompletionTokens: agg.completionToken,
			TtftSamples:      len(routeTTFT),
			Keys:             mprSortedSet(agg.keys, false),
			Protocols:        mprSortedSet(agg.protocols, false),
			Reasons:          map[string]int{},
			EligibleLanes:    eligibleLanes,
			ChosenLanes:      chosenLanes,
			EligibleIn:       eligibleIn,
			ChosenIn:         chosenIn,
			Anomalies:        mprBuildAnomalies(agg.anomalies),
		}
		for reason, count := range agg.reasons {
			if count > 0 {
				demand.Reasons[reason] = count
			}
		}
		if agg.hasRange {
			demand.FirstAt = mprTimePtr(&agg.firstAt)
			demand.LastAt = mprTimePtr(&agg.lastAt)
		}
		if agg.total > 0 {
			// 平均候选评估数 = 全部候选评估次数 / 请求数；保留 1 位小数（真实 0 保留 0）。
			avg := math.Round(float64(agg.candidates)/float64(agg.total)*10) / 10
			demand.AvgCandidates = &avg
		}
		if len(agg.durations) > 0 {
			avg := mprMeanRounded(agg.durations)
			demand.AvgDurationMs = &avg
			p50 := mprPercentile(agg.durations, 0.50)
			p95 := mprPercentile(agg.durations, 0.95)
			demand.P50DurationMs = &p50
			demand.P95DurationMs = &p95
		}
		if len(routeTTFT) > 0 {
			p50 := mprPercentile(routeTTFT, 0.50)
			p95 := mprPercentile(routeTTFT, 0.95)
			demand.P50TtftMs = &p50
			demand.P95TtftMs = &p95
		}

		route := ModelPoolRoutingRoute{
			ID:       r.ID,
			Name:     r.Name,
			Enabled:  r.Enabled,
			Strategy: r.Strategy,
			Settings: ModelPoolRoutingRouteSettings{
				Strategy:          cfg.Strategy,
				MaxAttempts:       cfg.MaxAttempts,
				TimeoutSeconds:    cfg.TimeoutSeconds,
				AllowConversion:   cfg.AllowConversion,
				AllowContinuation: cfg.AllowContinuation,
			},
			CreatedAt: r.CreatedAt.UTC(),
			Demand:    demand,
			Lanes:     lanes,
		}
		routes = append(routes, route)
	}

	// ---------- hourly（业务时区自然小时桶，首末小时之间空缺补真实 0） ----------
	hourly := make([]ModelPoolRoutingHour, 0)
	if hasBuckets {
		for bucket := firstBucket; !bucket.After(lastBucket); bucket = bucket.Add(time.Hour) {
			agg := hourAggs[bucket.Format("2006-01-02 15")]
			item := ModelPoolRoutingHour{Hour: bucket.Format("01-02 15:00")}
			if agg != nil {
				item.Succeeded = agg.succeeded
				item.Cancelled = agg.cancelled
				item.OutcomeUnknown = agg.outcomeUnknown
				item.Failed = agg.failed
				item.Running = agg.running
				item.Total = agg.total
			}
			hourly = append(hourly, item)
		}
	}

	// ---------- recentProbeEvents ----------
	recentEvents := make([]ModelPoolRoutingProbeEvent, 0, len(raw.recent))
	for _, e := range raw.recent {
		recentEvents = append(recentEvents, ModelPoolRoutingProbeEvent{
			TokenID:        e.TokenID,
			Model:          e.Model,
			Protocol:       e.Protocol,
			Tier:           e.Tier,
			Status:         e.Status,
			HTTPStatus:     e.HTTPStatus,
			ErrorCode:      mprCopyStringPtr(e.ErrorCode),
			FailureClass:   mprCopyStringPtr(e.FailureClass),
			DurationMs:     e.DurationMS,
			At:             e.At.UTC(),
			CostUSD:        mprCopyStringPtr(e.CostUSD),
			RateMultiplier: mprCopyStringPtr(e.RateMultiplier),
			TokenName:      e.TokenName,
			Site:           e.Site,
		})
	}

	// ---------- overview ----------
	ov := ModelPoolRoutingOverview{
		Sites:             len(sites),
		Accounts:          len(accounts),
		Tokens:            len(tokens),
		CatalogRows:       catalogRows,
		CatalogNames:      len(catalogNameSet),
		ReasonTotals:      map[string]int{},
		Routes:            len(routes),
		Attempts:          attemptsTotal,
		AttemptsSucceeded: attemptsSucceeded,
		Requests:          reqTotal,
		Succeeded:         reqSucceeded,
		Cancelled:         reqCancelled,
		OutcomeUnknown:    reqUnknown,
		Failed:            reqFailed,
		Running:           reqRunning,
		PromptTokens:      promptTokens,
		CompletionTokens:  completionTokens,
		ReasonEvaluations: reasonEvaluations,
		ProbeEvents:       raw.eventCount,
		ProbeEventsPassed: raw.eventPass,
	}
	for reason, count := range reasonTotals {
		if count > 0 {
			ov.ReasonTotals[reason] = count
		}
	}
	for _, s := range sites {
		if s.Enabled {
			ov.SitesEnabled++
		}
		if s.Accounts > 0 {
			ov.SitesWithAccounts++
		}
		if s.Attempts > 0 {
			ov.SitesWithTraffic++
		}
	}
	for _, a := range accounts {
		if a.Enabled {
			ov.AccountsEnabled++
		}
	}
	for _, t := range tokens {
		if t.Enabled {
			ov.TokensEnabled++
		}
		if t.Discovered > 0 {
			ov.TokensWithCatalog++
		}
		if t.Probes.Passed > 0 {
			ov.TokensWithPassed++
		}
		if t.Attempts > 0 {
			ov.TokensWithTraffic++
		}
		ov.Probes += t.Probes.Total
		ov.ProbesPassed += t.Probes.Passed
		ov.ProbesFailed += t.Probes.Failed
		ov.ProbesRetry += t.Probes.Retry
		ov.ProbesPending += t.Probes.Pending
	}
	ov.TokensDisabled = ov.Tokens - ov.TokensEnabled

	// 路由与航道维度
	routeTotals := make([]int, 0, len(routes))
	for _, r := range routes {
		if r.Enabled {
			ov.RoutesEnabled++
		}
		if r.Demand.Total > 0 {
			ov.RoutesWithTraffic++
		}
		if len(r.Lanes) == 1 {
			ov.RoutesSingleLane++
		}
		routeTotals = append(routeTotals, r.Demand.Total)
		for _, l := range r.Lanes {
			ov.Lanes++
			if l.Enabled {
				ov.LanesEnabledFlag++
			}
			allPassed := len(l.Evidence) > 0
			for _, ev := range l.Evidence {
				if ev == nil || ev.Status != domain.ProbePassed {
					allPassed = false
					break
				}
			}
			if allPassed {
				ov.LanesAllProtocolsPass++
			}
			if !l.TokenEnabled {
				ov.LanesDisabledParent++
			}
			if l.Actual.Attempts > 0 {
				ov.LanesWithTraffic++
				ov.LanesChosen++
			}
			if l.ObservedEligibleIn > 0 {
				ov.LanesObservedEligible++
			}
			if l.Rate != nil {
				ov.LanesWithRate++
			}
			if l.Prices.InputPriceMicro != nil || l.Prices.OutputPriceMicro != nil ||
				l.Prices.CacheReadPriceMicro != nil || l.Prices.CacheWritePriceMicro != nil {
				ov.LanesWithAnyPrice++
			}
		}
	}
	ov.RoutesWithZeroTraffic = ov.Routes - ov.RoutesWithTraffic
	ov.LanesPartialEvidence = ov.Lanes - ov.LanesAllProtocolsPass

	// top3：按路由真实请求量降序取前 3 条之和；占比分母 = 库内全部请求数。
	sort.Sort(sort.Reverse(sort.IntSlice(routeTotals)))
	for i := 0; i < len(routeTotals) && i < 3; i++ {
		ov.Top3Requests += routeTotals[i]
	}
	if ov.Requests > 0 {
		ov.Top3SharePct = mprPct1(ov.Top3Requests, ov.Requests)
	}
	ov.Anomalies = ov.Cancelled + ov.OutcomeUnknown + ov.Failed + ov.Running
	if hasReqRange {
		ov.FirstRequestAt = mprTimePtr(&firstReqAt)
		ov.LastRequestAt = mprTimePtr(&lastReqAt)
	}
	ov.FirstProbeAt = mprTimePtr(raw.firstEvent)
	ov.LastProbeAt = mprTimePtr(raw.lastEvent)

	// ---------- meta ----------
	localNow := now.In(loc)
	meta := ModelPoolRoutingMeta{
		Title:           modelPoolRoutingTitle,
		CapturedAtUTC:   now,
		CapturedAtLocal: localNow.Format("2006-01-02 15:04:05 -07:00"),
		Timezone:        loc.String(),
		Source:          modelPoolRoutingSource,
		Schema:          ModelPoolRoutingSchemaVersion,
		WindowLocal:     "—",
		Window:          string(raw.window),
	}
	if meta.Window == "" {
		meta.Window = string(domain.DefaultRoutingWindow)
	}
	if raw.windowStart != nil {
		start := raw.windowStart.UTC()
		meta.WindowStartUTC = &start
	}
	if hasReqRange {
		firstLocal := firstReqAt.In(loc)
		lastLocal := lastReqAt.In(loc)
		var window string
		if firstLocal.Format("2006-01-02") == lastLocal.Format("2006-01-02") {
			window = firstLocal.Format("2006-01-02 15:04:05") + " — " + lastLocal.Format("15:04:05")
		} else {
			window = firstLocal.Format("2006-01-02 15:04:05") + " — " + lastLocal.Format("2006-01-02 15:04:05")
		}
		meta.WindowLocal = window
	}

	return ModelPoolRoutingSnapshot{
		Meta:              meta,
		Overview:          ov,
		Keys:              keys,
		Sites:             sites,
		Accounts:          accounts,
		Tokens:            tokens,
		Routes:            routes,
		Hourly:            hourly,
		RecentProbeEvents: recentEvents,
	}
}

// ----------------------------- 小工具 -----------------------------

// mprEffectiveProbeStatus 按 now 判定探测证据的有效状态：
// 只有 passed 且 valid_until 晚于 now 才算 passed；已过期的 passed 降级为 retry（待复验），
// 不伪装成仍然通过，也不当作 failed（失败是另一回事）。
func mprEffectiveProbeStatus(p domain.Probe, now time.Time) string {
	if p.Status == domain.ProbePassed {
		if p.ValidUntil != nil && p.ValidUntil.After(now) {
			return domain.ProbePassed
		}
		return domain.ProbeRetry
	}
	return p.Status
}

// mprKeyUsable 报告分发 Key 在当前时刻是否可用（未吊销、已启用、未过期；与 KeyStateProblem 同口径）。
func mprKeyUsable(policy domain.KeyPolicy, now time.Time) bool {
	ok, _ := policy.KeyStateProblem(now)
	return ok
}

func mprBuildEvidence(probe domain.Probe, now time.Time) *ModelPoolRoutingEvidence {
	ev := &ModelPoolRoutingEvidence{
		Status:     mprEffectiveProbeStatus(probe, now),
		HTTPStatus: probe.HTTPStatus,
		FailCount:  probe.FailCount,
		Owner:      probe.Owner,
		TestedAt:   mprTimePtr(probe.TestedAt),
		ValidUntil: mprTimePtr(probe.ValidUntil),
	}
	if code := strings.TrimSpace(probe.ErrorCode); code != "" {
		ev.ErrorCode = &code
	}
	if class := strings.TrimSpace(probe.FailureClass); class != "" {
		ev.FailureClass = &class
	}
	return ev
}

// mprProtocolRank 固定协议顺序 [chat, messages, responses, gemini]，其余按字母序排在后面。
func mprProtocolRank(protocol string) int {
	switch protocol {
	case domain.ProtocolChat:
		return 0
	case domain.ProtocolMessages:
		return 1
	case domain.ProtocolResponses:
		return 2
	case domain.ProtocolGemini:
		return 3
	default:
		return 4
	}
}

// mprLaneProtocols 返回航道的原生协议集合：route_channels.settings.Protocols（modelpool 写入的
// 已确认原生协议），为空时回退 [settings.Protocol]；两者都没有 → []。顺序固定。
func mprLaneProtocols(settings domain.ChannelGatewaySettings) []string {
	out := make([]string, 0, len(settings.Protocols)+1)
	seen := map[string]struct{}{}
	add := func(protocol string) {
		protocol = strings.TrimSpace(protocol)
		if protocol == "" {
			return
		}
		if _, dup := seen[protocol]; dup {
			return
		}
		seen[protocol] = struct{}{}
		out = append(out, protocol)
	}
	for _, protocol := range settings.Protocols {
		add(protocol)
	}
	if len(out) == 0 {
		add(settings.Protocol)
	}
	sort.SliceStable(out, func(i, j int) bool {
		ri, rj := mprProtocolRank(out[i]), mprProtocolRank(out[j])
		if ri != rj {
			return ri < rj
		}
		return out[i] < out[j]
	})
	return out
}

func mprBuildLaneActual(agg *mprLaneAgg) ModelPoolRoutingLaneActual {
	out := ModelPoolRoutingLaneActual{RequestStatuses: map[string]int{}}
	if agg == nil {
		return out
	}
	out.Attempts = agg.attempts
	out.Succeeded = agg.succeeded
	out.OutcomeUnknown = agg.outcomeUnknown
	out.Cancelled = agg.cancelled
	out.Failed = agg.failed
	out.CompletionPct = mprPct1(agg.succeeded, agg.attempts)
	out.TtftSamples = len(agg.ttft)
	if len(agg.ttft) > 0 {
		p50 := mprPercentile(agg.ttft, 0.50)
		out.P50TtftMs = &p50
	}
	if len(agg.durations) > 0 {
		p50 := mprPercentile(agg.durations, 0.50)
		p95 := mprPercentile(agg.durations, 0.95)
		out.P50DurationMs = &p50
		out.P95DurationMs = &p95
	}
	for status, count := range agg.statuses {
		if count > 0 {
			out.RequestStatuses[status] = count
		}
	}
	return out
}

func mprBuildAnomalies(counts map[mprAnomalyKey]int) []ModelPoolRoutingAnomaly {
	out := make([]ModelPoolRoutingAnomaly, 0, len(counts))
	for key, count := range counts {
		if count <= 0 {
			continue
		}
		out = append(out, ModelPoolRoutingAnomaly{
			RequestStatus: key.status,
			ErrorCode:     key.code,
			ErrorClass:    key.class,
			Count:         count,
		})
	}
	sort.Slice(out, func(i, j int) bool {
		if out[i].Count != out[j].Count {
			return out[i].Count > out[j].Count
		}
		if out[i].RequestStatus != out[j].RequestStatus {
			return out[i].RequestStatus < out[j].RequestStatus
		}
		if out[i].ErrorCode != out[j].ErrorCode {
			return out[i].ErrorCode < out[j].ErrorCode
		}
		return out[i].ErrorClass < out[j].ErrorClass
	})
	return out
}

// mprPct1 返回 part/whole*100 保留 1 位小数的百分比；whole<=0 → null（未知，不写成 0）。
func mprPct1(part, whole int) *float64 {
	if whole <= 0 {
		return nil
	}
	v := math.Round(float64(part)/float64(whole)*1000) / 10
	return &v
}

// mprPercentile 用线性插值（与 numpy.percentile 默认 / Excel PERCENTILE.INC 相同）计算分位数，
// 并四舍五入到整数毫秒。samples 必须非空；会就地排序。p ∈ [0,1]。
func mprPercentile(samples []int64, p float64) int64 {
	n := len(samples)
	if n == 0 {
		return 0
	}
	sort.Slice(samples, func(i, j int) bool { return samples[i] < samples[j] })
	if n == 1 {
		return samples[0]
	}
	if p <= 0 {
		return samples[0]
	}
	if p >= 1 {
		return samples[n-1]
	}
	rank := p * float64(n-1)
	lo := int(math.Floor(rank))
	hi := int(math.Ceil(rank))
	if lo == hi {
		return samples[lo]
	}
	value := float64(samples[lo]) + (rank-float64(lo))*(float64(samples[hi])-float64(samples[lo]))
	return int64(math.Round(value))
}

// mprMeanRounded 返回样本均值四舍五入到整数；空样本返回 0（调用方只在非空时使用）。
func mprMeanRounded(samples []int64) int64 {
	if len(samples) == 0 {
		return 0
	}
	var sum int64
	for _, v := range samples {
		sum += v
	}
	return int64(math.Round(float64(sum) / float64(len(samples))))
}

// mprSortedStrings 返回去重排序后的副本（caseInsensitive=true 用于目录名，与 mockup 的排序一致）。
func mprSortedStrings(in []string, caseInsensitive bool) []string {
	out := make([]string, 0, len(in))
	seen := make(map[string]struct{}, len(in))
	for _, s := range in {
		key := s
		if caseInsensitive {
			key = strings.ToLower(s)
		}
		if _, dup := seen[key]; dup {
			continue
		}
		seen[key] = struct{}{}
		out = append(out, s)
	}
	if caseInsensitive {
		sort.Slice(out, func(i, j int) bool {
			li, lj := strings.ToLower(out[i]), strings.ToLower(out[j])
			if li != lj {
				return li < lj
			}
			return out[i] < out[j]
		})
	} else {
		sort.Strings(out)
	}
	return out
}

// mprSortCatalogNames 返回按不区分大小写排序的目录名副本（不去重：同一模型的原始拼写各自保留，
// 与快照 token 1 同时含 "Deepseek-V4-Pro" 与 "deepseek-v4-pro" 一致）。
func mprSortCatalogNames(in []string) []string {
	out := append([]string(nil), in...)
	sort.SliceStable(out, func(i, j int) bool {
		li, lj := strings.ToLower(out[i]), strings.ToLower(out[j])
		if li != lj {
			return li < lj
		}
		return out[i] < out[j]
	})
	return out
}

func mprSortedSet(set map[string]struct{}, caseInsensitive bool) []string {
	list := make([]string, 0, len(set))
	for v := range set {
		list = append(list, v)
	}
	return mprSortedStrings(list, caseInsensitive)
}

// mprRFC3339Ptr 把管理快照里的时间文本原样解析成 UTC RFC3339 指针；空/非法 → nil（不伪造时间）。
func mprRFC3339Ptr(raw string) *time.Time {
	raw = strings.TrimSpace(raw)
	if raw == "" {
		return nil
	}
	t := parseTime(raw)
	if t.IsZero() {
		return nil
	}
	utc := t.UTC()
	return &utc
}

func mprTimePtr(t *time.Time) *time.Time {
	if t == nil || t.IsZero() {
		return nil
	}
	utc := t.UTC()
	return &utc
}

func mprCopyStringPtr(v *string) *string {
	if v == nil {
		return nil
	}
	s := *v
	return &s
}

func mprFloatPtr(v *float64) *float64 {
	if v == nil {
		return nil
	}
	x := *v
	return &x
}

func mprInt64Ptr(v *int64) *int64 {
	if v == nil {
		return nil
	}
	x := *v
	return &x
}

func mprIntAsFloatPtr(v *int) *float64 {
	if v == nil {
		return nil
	}
	x := float64(*v)
	return &x
}

func mprInt64AsFloatPtr(v *int64) *float64 {
	if v == nil {
		return nil
	}
	x := float64(*v)
	return &x
}
