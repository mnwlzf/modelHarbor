package modelpool

import (
	"context"
	"math/rand/v2"
	"sort"
	"time"

	"modelharbor/internal/domain"
	"modelharbor/internal/persistence"
)

// 按类探测策略的运行期处理（FR-POOL-048/049）。
//
// 这里只做本地事实计算：不联网、不改模型目录、不改变路由身份。模型类别
// 参数决定证据有效期、类开关、恢复上限、图像类覆盖数和文本热门复验跳过；
// 任何真实成功流量都不被这些自动调度规则删除。

const (
	reasonModelClassDisabled = "model_class_disabled"
	reasonCoverageSaturated  = "coverage_saturated"
	reasonImageRecoveryLimit = "recovery_exhausted"
	reasonTextTrafficHot     = "text_traffic_hot"

	// FR-POOL-049 rolling calibration: a percentile over the observed active
	// text fleet is only used when enough targets actually have 7d traffic.
	textHotCalibrationMinTargets = 20
	textHotCalibrationPercentile = 90
)

type probePolicyCycle struct {
	settings domain.ProbeSettings
	// lastTraffic 是每个 (Key, 模型, 协议) 最近一次真实成功流量时间（FR-POOL-055：
	// 30 分钟延时只看同一 Key+模型+调用方式）。缺失表示没有成功流量。
	lastTraffic map[domain.ProbeTrafficTarget]time.Time
	// textHot 只包含本轮仍判定为热门的文本目标（T = Key/模型/协议）。
	textHot map[domain.ProbeTrafficTarget]bool
	// imageCovered 包含图像类允许进入自动调度的目标；只有覆盖数 K>0
	// 的组才会被写入（K=0 表示不限制，调用方按 true 处理）。
	imageCovered map[domain.ProbeTrafficTarget]bool
}

type firstProbePolicyCycle struct {
	imageCovered map[domain.ProbeTrafficTarget]bool
}

// ProbePolicyTargetView 是探测台账的策略观测行（FR-POOL-048/049）。
// 只包含本地策略/流量事实，不包含凭据、请求正文或上游原文。
type ProbePolicyTargetView struct {
	TokenID          int64      `json:"tokenId"`
	Model            string     `json:"model"`
	Protocol         string     `json:"protocol"`
	Owner            string     `json:"owner,omitempty"`
	Class            string     `json:"class"`
	AutoProbeEnabled bool       `json:"autoProbeEnabled"`
	TextHot          bool       `json:"textHot"`
	TextSuccess24h   int        `json:"textSuccess24h"`
	TextSuccess7d    int        `json:"textSuccess7d"`
	LastSuccessAt    *time.Time `json:"lastSuccessAt,omitempty"`
	// FR-POOL-049: effective rolling-calibrated thresholds used for this row.
	// Absent on old servers; explicit fields let the ledger explain the badge.
	TextHotCalibrated        bool   `json:"textHotCalibrated,omitempty"`
	TextHotMin24hSuccess     int    `json:"textHotMin24hSuccess,omitempty"`
	TextHotMin7dSuccess      int    `json:"textHotMin7dSuccess,omitempty"`
	TextHotFreshHours        int    `json:"textHotFreshHours,omitempty"`
	TextHotCalibrationSample int    `json:"textHotCalibrationSamples,omitempty"`
	ImageCoverage            string `json:"imageCoverage,omitempty"`
	PolicyBlockReason        string `json:"policyBlockReason,omitempty"`
}

// textHotThresholds 是一轮内生效的热门阈值；配置值是下限和样本不足时的回退。
type textHotThresholds struct {
	Min24hSuccess int
	Min7dSuccess  int
	FreshHours    int
	Calibrated    bool
	SampleTargets int
}

type textHotChange struct {
	target domain.ProbeTrafficTarget
	hot    bool
}

func targetOfProbe(p domain.Probe) domain.ProbeTrafficTarget {
	return domain.ProbeTrafficTarget{TokenID: p.TokenID, Model: p.Model, Protocol: p.Protocol}
}

func modelPolicy(settings domain.ProbeSettings, model string) domain.ProbeClassPolicy {
	return settings.PolicyForModel(model)
}

// imageTransportRetryDelay 是图像类传输失败的超低频退避：1h → 6h → 24h。
// 仍叠加 [0,10%] 抖动，避免同源同时到期；达到 MaxRecoveryAttempts 后由调度器
// 不再选择该行（人工复测/真实成功流量仍可用）。FR-POOL-048。
func imageTransportRetryDelay(failCount int) time.Duration {
	base := 24 * time.Hour
	switch {
	case failCount <= 0:
		base = time.Hour
	case failCount == 1:
		base = 6 * time.Hour
	default:
		base = 24 * time.Hour
	}
	maxJitter := base / 10
	if maxJitter <= 0 {
		return base
	}
	return base + time.Duration(rand.Int64N(int64(maxJitter)+1))
}

// buildPolicyCycle 在每轮规划前读取一次本地事实。只有启用相关策略时才读取
// 代理请求统计与文本热门状态，避免默认文本行为产生额外开销。
func (w *Worker) buildPolicyCycle(ctx context.Context, now time.Time, settings domain.ProbeSettings,
	tokens []domain.UpstreamToken, siteByID map[int64]domain.Site, accounts map[int64]domain.Account) (probePolicyCycle, error) {
	cycle := probePolicyCycle{
		settings: settings, lastTraffic: map[domain.ProbeTrafficTarget]time.Time{},
		textHot: map[domain.ProbeTrafficTarget]bool{}, imageCovered: map[domain.ProbeTrafficTarget]bool{},
	}

	allowToken := allowedTokenIDs(tokens, siteByID, accounts)

	probes, err := w.store.ListAllProbes(ctx)
	if err != nil {
		return cycle, err
	}
	lastTraffic := cycle.lastTraffic
	if anyTrafficDelayEnabled(settings) || anyImageCoverageLimited(settings) {
		list, err := w.store.ListAllTraffic(ctx)
		if err != nil {
			return cycle, err
		}
		for _, item := range list {
			lastTraffic[domain.ProbeTrafficTarget{TokenID: item.TokenID, Model: item.Model, Protocol: item.Protocol}] = item.LastSuccessAt
		}
	}

	if anyImageCoverageLimited(settings) {
		cycle.imageCovered = imageCoverageTargets(probes, allowToken, lastTraffic, settings, now)
	}
	if settings.TextHot.Enabled {
		hot, err := w.computeTextHot(ctx, now, settings, probes, allowToken, lastTraffic)
		if err != nil {
			return cycle, err
		}
		cycle.textHot = hot
	}
	return cycle, nil
}

func allowedTokenIDs(tokens []domain.UpstreamToken, siteByID map[int64]domain.Site, accounts map[int64]domain.Account) map[int64]bool {
	allowToken := make(map[int64]bool, len(tokens))
	for _, token := range tokens {
		site, okSite := siteByID[token.SiteID]
		account, okAccount := accounts[token.AccountID]
		if token.Enabled && okSite && site.Enabled && okAccount && account.Enabled {
			allowToken[token.ID] = true
		}
	}
	return allowToken
}

func anyImageCoverageLimited(settings domain.ProbeSettings) bool {
	// 目前仅图像类拥有覆盖数；文本类保持原样。
	return settings.ImagePolicy.CoverageK > 0
}

func anyTrafficDelayEnabled(settings domain.ProbeSettings) bool {
	if settings.TrafficDelayMinutes > 0 || settings.TextHot.Enabled {
		return true
	}
	return settings.ImagePolicy.TrafficDelayMinutes > 0
}

// buildFirstPolicyCycle 给首探队列应用图像类的覆盖 K：同一 (站点, 模型)
// 已有健康证据时不再为其它 Key/协议发首探；没有健康证据时只放行 K 个候选。
// 队列行不被删除；被挡下的行仍保持 pending，后续健康缺口/人工流量后有机会补位。
func (f *FirstWorker) buildFirstPolicyCycle(ctx context.Context, now time.Time, settings domain.ProbeSettings,
	tokens []domain.UpstreamToken, siteByID map[int64]domain.Site, accounts map[int64]domain.Account) (firstProbePolicyCycle, error) {
	cycle := firstProbePolicyCycle{imageCovered: map[domain.ProbeTrafficTarget]bool{}}
	if !anyImageCoverageLimited(settings) {
		return cycle, nil
	}
	items, err := f.store.ListAllFirstQueue(ctx)
	if err != nil {
		return cycle, err
	}
	hasImage := false
	for _, item := range items {
		if (item.Status == domain.FirstQueuePending || item.Status == domain.FirstQueueFailed) &&
			domain.ProbeModelClassOf(item.Model) == domain.ProbeModelClassImage {
			hasImage = true
			break
		}
	}
	if !hasImage {
		return cycle, nil
	}
	probes, err := f.store.ListAllProbes(ctx)
	if err != nil {
		return cycle, err
	}
	byTarget := make(map[domain.ProbeTrafficTarget]domain.Probe, len(probes))
	for _, p := range probes {
		byTarget[targetOfProbe(p)] = p
	}
	allowToken := make(map[int64]domain.UpstreamToken, len(tokens))
	for _, token := range tokens {
		site, okSite := siteByID[token.SiteID]
		account, okAccount := accounts[token.AccountID]
		if token.Enabled && okSite && site.Enabled && okAccount && account.Enabled {
			allowToken[token.ID] = token
		}
	}
	type groupKey struct {
		siteID int64
		model  string
	}
	healthy := make(map[groupKey]int)
	for _, p := range probes {
		if p.Owner != "" && p.Owner != domain.ProbeOwnerActive {
			continue
		}
		token, ok := allowToken[p.TokenID]
		if !ok || domain.ProbeModelClassOf(p.Model) != domain.ProbeModelClassImage {
			continue
		}
		if p.Status == domain.ProbePassed && p.ValidUntil != nil && p.ValidUntil.After(now) {
			healthy[groupKey{siteID: token.SiteID, model: p.Model}]++
		}
	}
	candidates := make(map[groupKey][]domain.ProbeTrafficTarget)
	for _, item := range items {
		if item.Status != domain.FirstQueuePending && item.Status != domain.FirstQueueFailed {
			continue
		}
		target := domain.ProbeTrafficTarget{TokenID: item.TokenID, Model: item.Model, Protocol: item.Protocol}
		p, ok := byTarget[target]
		if !ok || p.Owner != domain.ProbeOwnerFirst {
			continue
		}
		token, ok := allowToken[item.TokenID]
		if !ok || domain.ProbeModelClassOf(item.Model) != domain.ProbeModelClassImage {
			continue
		}
		group := groupKey{siteID: token.SiteID, model: item.Model}
		candidates[group] = append(candidates[group], target)
	}
	for group, list := range candidates {
		policy := settings.PolicyForModel(group.model)
		if !policy.Enabled {
			continue
		}
		remaining := policy.CoverageK - healthy[group]
		if remaining <= 0 {
			continue
		}
		sort.SliceStable(list, func(i, j int) bool {
			if list[i].TokenID != list[j].TokenID {
				return list[i].TokenID < list[j].TokenID
			}
			return list[i].Protocol < list[j].Protocol
		})
		for i := 0; i < len(list) && i < remaining; i++ {
			cycle.imageCovered[list[i]] = true
		}
	}
	return cycle, nil
}

// imageCoverageTargets 按 (站点, 模型) 组选自动调度槽位：
//   - 最近 24h 有成功流量的目标全部保留（可突破 K）；
//   - 否则最多 K 个当前健康目标（passed 且证据未过期）；
//   - 健康目标不足 K 时，用未超恢复上限的非健康目标补位；
//   - 其余目标只是候补，不标记为失败。
func imageCoverageTargets(probes []domain.Probe, allowToken map[int64]bool,
	lastTraffic map[domain.ProbeTrafficTarget]time.Time, settings domain.ProbeSettings, now time.Time) map[domain.ProbeTrafficTarget]bool {
	type groupKey struct {
		siteID int64
		model  string
	}
	groups := make(map[groupKey][]domain.Probe)
	for _, p := range probes {
		if p.Owner != "" && p.Owner != domain.ProbeOwnerActive {
			continue
		}
		if !allowToken[p.TokenID] || p.SiteID == 0 || domain.ProbeModelClassOf(p.Model) != domain.ProbeModelClassImage {
			continue
		}
		key := groupKey{siteID: p.SiteID, model: p.Model}
		groups[key] = append(groups[key], p)
	}
	out := make(map[domain.ProbeTrafficTarget]bool)
	for key, rows := range groups {
		policy := settings.PolicyForModel(key.model)
		if !policy.Enabled {
			continue
		}
		kLimit := policy.CoverageK
		if kLimit <= 0 {
			for _, p := range rows {
				out[targetOfProbe(p)] = true
			}
			continue
		}
		recent := func(p domain.Probe) bool {
			last, ok := lastTraffic[targetOfProbe(p)]
			return ok && !last.IsZero() && !last.After(now) && now.Sub(last) <= 24*time.Hour
		}
		var healthy, recovery []domain.Probe
		for _, p := range rows {
			if recent(p) {
				out[targetOfProbe(p)] = true
				continue
			}
			valid := p.Status == domain.ProbePassed && p.ValidUntil != nil && p.ValidUntil.After(now)
			if valid {
				healthy = append(healthy, p)
				continue
			}
			if policy.MaxRecoveryAttempts > 0 && p.FailCount > policy.MaxRecoveryAttempts {
				continue
			}
			recovery = append(recovery, p)
		}
		sort.SliceStable(healthy, func(i, j int) bool {
			a, b := healthy[i], healthy[j]
			if a.ValidUntil != nil && b.ValidUntil != nil && !a.ValidUntil.Equal(*b.ValidUntil) {
				return a.ValidUntil.After(*b.ValidUntil)
			}
			if a.TokenID != b.TokenID {
				return a.TokenID < b.TokenID
			}
			return a.Protocol < b.Protocol
		})
		taken := 0
		for _, p := range healthy {
			if taken >= kLimit {
				break
			}
			out[targetOfProbe(p)] = true
			taken++
		}
		if taken < kLimit && len(recovery) > 0 {
			sort.SliceStable(recovery, func(i, j int) bool {
				a, b := recovery[i], recovery[j]
				aPassed := a.Status == domain.ProbePassed
				bPassed := b.Status == domain.ProbePassed
				if aPassed != bPassed {
					return aPassed
				}
				if a.FailCount != b.FailCount {
					return a.FailCount < b.FailCount
				}
				if a.TokenID != b.TokenID {
					return a.TokenID < b.TokenID
				}
				return a.Protocol < b.Protocol
			})
			for _, p := range recovery {
				if taken >= kLimit {
					break
				}
				out[targetOfProbe(p)] = true
				taken++
			}
		}
	}
	return out
}

// computeTextHot 根据最近 24h/7d 成功请求数更新文本类的热门状态（FR-POOL-049）。
// 进入与退出使用滞回：进入需达到配置阈值且 6 小时内成功；已在热门态时，
// 只有 24h 成功低于进入阈值一半，或最近成功超过 24h，才退出。
func (w *Worker) computeTextHot(ctx context.Context, now time.Time, settings domain.ProbeSettings,
	probes []domain.Probe, allowToken map[int64]bool, lastTraffic map[domain.ProbeTrafficTarget]time.Time) (map[domain.ProbeTrafficTarget]bool, error) {
	stats, err := w.store.ListTrafficSuccessCounts(ctx, now)
	if err != nil {
		return nil, err
	}
	byTarget := make(map[domain.ProbeTrafficTarget]persistence.ProbeTrafficSuccess, len(stats))
	for _, row := range stats {
		byTarget[row.Target] = row
	}
	prev, err := w.store.ListTextHotTargets(ctx)
	if err != nil {
		return nil, err
	}
	hot, changes, _ := classifyTextHot(settings, now, probes, allowToken, lastTraffic, byTarget, prev)
	for _, change := range changes {
		if err := w.store.SaveTextHotTarget(ctx, change.target, change.hot, now); err != nil {
			return nil, err
		}
	}
	return hot, nil
}

// classifyTextHot 是只读的热门状态推导：返回当前热门集合和需要持久化的变化。
// Worker 与只读台账共用它，避免展示与调度采用不同口径。
func classifyTextHot(settings domain.ProbeSettings, now time.Time, probes []domain.Probe,
	allowToken map[int64]bool, lastTraffic map[domain.ProbeTrafficTarget]time.Time,
	byTarget map[domain.ProbeTrafficTarget]persistence.ProbeTrafficSuccess,
	prev map[domain.ProbeTrafficTarget]bool) (map[domain.ProbeTrafficTarget]bool, []textHotChange, textHotThresholds) {
	targets := make(map[domain.ProbeTrafficTarget]bool)
	activeText := make([]domain.ProbeTrafficTarget, 0, len(probes))
	for _, p := range probes {
		if p.Owner != "" && p.Owner != domain.ProbeOwnerActive {
			continue
		}
		if allowToken[p.TokenID] && domain.ProbeModelClassOf(p.Model) == domain.ProbeModelClassText {
			target := targetOfProbe(p)
			if !targets[target] {
				activeText = append(activeText, target)
			}
			targets[target] = true
		}
	}
	// 已标记但已从目录/启停拓扑消失的目标也要退出，避免陈旧状态阻止未来重新进入。
	for target := range prev {
		targets[target] = true
	}
	hot := make(map[domain.ProbeTrafficTarget]bool)
	thresholds := calibrateTextHotThresholds(settings, now, activeText, lastTraffic, byTarget)
	minExit := thresholds.Min24hSuccess / 2
	if minExit < 1 {
		minExit = 1
	}
	changes := make([]textHotChange, 0)
	for target := range targets {
		st := byTarget[target]
		last, hasLast := lastTraffic[target]
		within24 := hasLast && !last.IsZero() && !last.After(now) && now.Sub(last) <= 24*time.Hour
		withinFresh := hasLast && !last.IsZero() && !last.After(now) &&
			now.Sub(last) <= time.Duration(settings.TextHot.FreshHours)*time.Hour
		var isHot bool
		if prev[target] {
			isHot = st.Success24h >= minExit && within24
		} else {
			isHot = st.Success24h >= thresholds.Min24hSuccess &&
				st.Success7d >= thresholds.Min7dSuccess && withinFresh
		}
		if prev[target] != isHot {
			changes = append(changes, textHotChange{target: target, hot: isHot})
		}
		if isHot {
			hot[target] = true
		}
	}
	sort.Slice(changes, func(i, j int) bool {
		if changes[i].target.TokenID != changes[j].target.TokenID {
			return changes[i].target.TokenID < changes[j].target.TokenID
		}
		if changes[i].target.Model != changes[j].target.Model {
			return changes[i].target.Model < changes[j].target.Model
		}
		return changes[i].target.Protocol < changes[j].target.Protocol
	})
	return hot, changes, thresholds
}

// calibrateTextHotThresholds 用滚动 7 天成功流量分布校准文本热门阈值（FR-POOL-049）。
//
// 规则保持保守、可解释：
//   - 手动配置的 min24hSuccess/min7dSuccess/freshHours 是下限，也是样本不足时的回退；
//   - 只统计当前启用链上的 active 文本目标中 7 天内至少有一次真实成功的样本；
//   - 样本少于 20 个时不校准；达到 20 个后，24h/7d 阈值取样本的 P90 与配置下限的较大值；
//   - 新鲜期取达到计数阈值的样本最近成功“距现在小时数”的 P90（向上取整），同样不低于配置下限，最大 168h；
//   - 不新增持久化：同一轮 worker 与只读台账使用同一统计快照和同一函数，下一轮滚动重算。
func calibrateTextHotThresholds(settings domain.ProbeSettings, now time.Time,
	activeText []domain.ProbeTrafficTarget, lastTraffic map[domain.ProbeTrafficTarget]time.Time,
	byTarget map[domain.ProbeTrafficTarget]persistence.ProbeTrafficSuccess) textHotThresholds {
	base := textHotThresholds{
		Min24hSuccess: settings.TextHot.Min24hSuccess,
		Min7dSuccess:  settings.TextHot.Min7dSuccess,
		FreshHours:    settings.TextHot.FreshHours,
	}
	if base.Min24hSuccess < 1 {
		base.Min24hSuccess = 1
	}
	if base.Min7dSuccess < base.Min24hSuccess {
		base.Min7dSuccess = base.Min24hSuccess
	}
	if base.FreshHours < 1 {
		base.FreshHours = 1
	}
	count24 := make([]int, 0, len(activeText))
	count7 := make([]int, 0, len(activeText))
	for _, target := range activeText {
		st := byTarget[target]
		if st.Success7d <= 0 {
			continue
		}
		count24 = append(count24, st.Success24h)
		count7 = append(count7, st.Success7d)
	}
	base.SampleTargets = len(count7)
	if len(count7) < textHotCalibrationMinTargets {
		return base
	}
	eff24 := max(base.Min24hSuccess, nearestRankPercentile(count24, textHotCalibrationPercentile))
	eff7 := max(base.Min7dSuccess, eff24, nearestRankPercentile(count7, textHotCalibrationPercentile))
	ages := make([]int, 0, len(activeText))
	for _, target := range activeText {
		st := byTarget[target]
		if st.Success24h < eff24 || st.Success7d < eff7 {
			continue
		}
		last, ok := lastTraffic[target]
		if !ok || last.IsZero() || last.After(now) {
			continue
		}
		ageHours := int((now.Sub(last) + time.Hour - 1) / time.Hour)
		if ageHours < 1 {
			ageHours = 1
		}
		if ageHours > 168 {
			ageHours = 168
		}
		ages = append(ages, ageHours)
	}
	fresh := base.FreshHours
	if len(ages) > 0 {
		fresh = max(fresh, nearestRankPercentile(ages, textHotCalibrationPercentile))
	}
	if fresh > 168 {
		fresh = 168
	}
	return textHotThresholds{
		Min24hSuccess: eff24,
		Min7dSuccess:  eff7,
		FreshHours:    fresh,
		Calibrated:    true,
		SampleTargets: len(count7),
	}
}

// nearestRankPercentile 返回升序样本的最近秩百分位；空样本返回 0。
func nearestRankPercentile(values []int, percentile int) int {
	if len(values) == 0 {
		return 0
	}
	sorted := append([]int(nil), values...)
	sort.Ints(sorted)
	if percentile < 1 {
		percentile = 1
	}
	if percentile > 100 {
		percentile = 100
	}
	rank := (len(sorted)*percentile + 99) / 100
	if rank < 1 {
		rank = 1
	}
	if rank > len(sorted) {
		rank = len(sorted)
	}
	return sorted[rank-1]
}

// LoadProbePolicySnapshot 是探测台账的只读策略视图（FR-POOL-048/049）。
// 它与 worker 的调度采用同一组纯函数计算 class/热门/图像覆盖，但不写任何状态；
// 因此 GET /probe-flow/ledger 不会因为展示而推进文本热门滞回或修改调度事实。
func LoadProbePolicySnapshot(ctx context.Context, store *persistence.Store, now time.Time) ([]ProbePolicyTargetView, error) {
	settings, err := store.GetProbeSettings(ctx)
	if err != nil {
		return nil, err
	}
	tokens, siteByID, accounts, err := loadTopology(ctx, store)
	if err != nil {
		return nil, err
	}
	allowToken := allowedTokenIDs(tokens, siteByID, accounts)
	probes, err := store.ListAllProbes(ctx)
	if err != nil {
		return nil, err
	}
	lastTraffic := make(map[domain.ProbeTrafficTarget]time.Time)
	list, err := store.ListAllTraffic(ctx)
	if err != nil {
		return nil, err
	}
	for _, item := range list {
		lastTraffic[domain.ProbeTrafficTarget{TokenID: item.TokenID, Model: item.Model, Protocol: item.Protocol}] = item.LastSuccessAt
	}

	covered := map[domain.ProbeTrafficTarget]bool{}
	if anyImageCoverageLimited(settings) {
		covered = imageCoverageTargets(probes, allowToken, lastTraffic, settings, now)
	}
	statsRows, err := store.ListTrafficSuccessCounts(ctx, now)
	if err != nil {
		return nil, err
	}
	byTarget := make(map[domain.ProbeTrafficTarget]persistence.ProbeTrafficSuccess, len(statsRows))
	for _, row := range statsRows {
		byTarget[row.Target] = row
	}
	hot := map[domain.ProbeTrafficTarget]bool{}
	var thresholds textHotThresholds
	if settings.TextHot.Enabled {
		prev, err := store.ListTextHotTargets(ctx)
		if err != nil {
			return nil, err
		}
		hot, _, thresholds = classifyTextHot(settings, now, probes, allowToken, lastTraffic, byTarget, prev)
	}

	out := make([]ProbePolicyTargetView, 0, len(probes))
	for _, p := range probes {
		target := targetOfProbe(p)
		class := domain.ProbeModelClassOf(p.Model)
		policy := settings.PolicyForModel(p.Model)
		owner := p.Owner
		if owner == "" {
			owner = domain.ProbeOwnerActive
		}
		enabled := policy.Enabled
		if owner == domain.ProbeOwnerFirst {
			enabled = enabled && settings.FirstEnabled
		} else {
			enabled = enabled && settings.ActiveEnabled
		}
		view := ProbePolicyTargetView{
			TokenID: p.TokenID, Model: p.Model, Protocol: p.Protocol, Owner: owner,
			Class: class, AutoProbeEnabled: enabled,
		}
		if last, ok := lastTraffic[target]; ok && !last.IsZero() {
			copied := last
			view.LastSuccessAt = &copied
		}
		if class == domain.ProbeModelClassText {
			st := byTarget[target]
			view.TextSuccess24h = st.Success24h
			view.TextSuccess7d = st.Success7d
			if owner != domain.ProbeOwnerFirst {
				view.TextHot = hot[target]
				if settings.TextHot.Enabled && thresholds.Min24hSuccess > 0 {
					view.TextHotCalibrated = thresholds.Calibrated
					view.TextHotMin24hSuccess = thresholds.Min24hSuccess
					view.TextHotMin7dSuccess = thresholds.Min7dSuccess
					view.TextHotFreshHours = thresholds.FreshHours
					view.TextHotCalibrationSample = thresholds.SampleTargets
				}
			}
		}
		if class == domain.ProbeModelClassImage && owner == domain.ProbeOwnerActive && policy.CoverageK > 0 {
			if covered[target] {
				view.ImageCoverage = "covered"
			} else {
				view.ImageCoverage = "candidate"
			}
		} else if class == domain.ProbeModelClassImage && policy.CoverageK == 0 {
			view.ImageCoverage = "unlimited"
		}
		if !policy.Enabled || (owner == domain.ProbeOwnerActive && !settings.ActiveEnabled) {
			view.PolicyBlockReason = reasonModelClassDisabled
		} else if owner == domain.ProbeOwnerActive && class == domain.ProbeModelClassImage && policy.CoverageK > 0 && !covered[target] {
			view.PolicyBlockReason = reasonCoverageSaturated
		} else if owner == domain.ProbeOwnerActive && class == domain.ProbeModelClassImage &&
			policy.MaxRecoveryAttempts > 0 && p.Status != domain.ProbePassed && p.FailCount > policy.MaxRecoveryAttempts {
			view.PolicyBlockReason = reasonImageRecoveryLimit
		}
		out = append(out, view)
	}
	return out, nil
}
