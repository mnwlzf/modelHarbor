package modelpool

import (
	"sort"
	"strconv"
	"strings"
	"time"

	"modelharbor/internal/domain"
)

// FR-POOL-050/051/052/053：探测预算、错峰与自适应重试的纯计算。
// 这里不读写数据库、不联网，便于用单元测试锁定调度不变量。

// 新决策原因码（登记 MH-SPEC-10 §5 与双语 errors.json）。
const (
	// reasonBudgetAccount：该账号自身额度已用尽（且本任务不可借或没有可借额度）。
	reasonBudgetAccount = "budget_account"
	// reasonBudgetReserved：该账号仍有额度，但已留给到期续期/首探，重试或转换不可占用。
	reasonBudgetReserved = "budget_reserved"
	// reasonRetryPaused：失败记录达到最长等待后再次失败，自动重试已暂停，等待人工/真实成功唤醒。
	reasonRetryPaused = "retry_paused"
)

// probeTarget 是调度优先级使用的目标身份（Key + 模型 + 协议）。
type probeTarget struct {
	TokenID  int64
	Model    string
	Protocol string
}

func probeTargetOf(p domain.Probe) probeTarget {
	return probeTarget{TokenID: p.TokenID, Model: p.Model, Protocol: p.Protocol}
}

func targetStorageKey(tokenID int64, model, protocol string) string {
	return strconv.FormatInt(tokenID, 10) + "\x00" + model + "\x00" + protocol
}

// probeWorkKind 返回自动任务类别（FR-POOL-050/051）。
func probeWorkKind(work *probeWork) string {
	if work == nil {
		return ""
	}
	if work.tier == TierManual {
		return "manual"
	}
	if work.tier == TierRevalidation {
		return "renewal"
	}
	if work.clientProtocol != "" {
		if work.tier == TierDiscovery {
			return "conversion"
		}
		return "retry"
	}
	return "retry"
}

// nextFailureRetry 返回失败后的下一次自动重试时间与是否暂停（FR-POOL-053）。
//
// 自适应开启时沿用现有的每类退避阶梯，但不再无限循环：走到最长等待后再次失败就暂停，
// 等人工成功或同目标真实成功唤醒。文本/图像传输类继续叠加 [0,10%] 抖动。
// 自适应关闭时完整退回旧规则（不因走到最长等待而暂停）。
func nextFailureRetry(settings domain.ProbeSettings, model, failureClass string, pathScoped bool,
	prevFailCount int, now time.Time) (time.Time, bool) {
	adaptive := settings.Scheduling.AdaptiveRetryEnabled
	image := domain.ProbeModelClassOf(model) == domain.ProbeModelClassImage
	failAfter := prevFailCount + 1

	switch failureClass {
	case failureTransport:
		if image {
			if adaptive && failAfter > 3 {
				// 已依次用过 1h、6h、24h，再次失败即停；next_at 留作展示/人工确认。
				return now.Add(24 * time.Hour), true
			}
			return now.Add(imageTransportRetryDelay(prevFailCount)), false
		}
		if adaptive && failAfter > 4 {
			// 已依次用过 10m、20m、40m、60m；60m 再失败后暂停。
			return now.Add(transportBackoff(3)), true
		}
		return now.Add(transportRetryDelay(prevFailCount)), false
	case failureAccount:
		if !adaptive {
			return now.Add(accountBackoff), false
		}
		ladder := []time.Duration{
			15 * time.Minute, 30 * time.Minute, time.Hour,
			2 * time.Hour, 4 * time.Hour, 6 * time.Hour,
		}
		if failAfter > len(ladder) {
			return now.Add(ladder[len(ladder)-1]), true
		}
		return now.Add(ladder[failAfter-1]), false
	case failureModel:
		if pathScoped {
			if !adaptive {
				return now.Add(pathRejectRetryAfter), false
			}
			// 第 3 次 403 进入路径级停放：先 24h，再 7d；7d 后仍失败暂停。
			switch {
			case failAfter <= pathRejectThreshold:
				return now.Add(pathRejectRetryAfter), false
			case failAfter == pathRejectThreshold+1:
				return now.Add(capabilityRepeatRetryAfter), false
			default:
				return now.Add(capabilityRepeatRetryAfter), true
			}
		}
		if !adaptive {
			return now.Add(capabilityBackoff(failAfter)), false
		}
		// 第一次确认 24h；再次确认 7d；7d 后仍失败暂停。
		switch failAfter {
		case 1:
			return now.Add(capabilityRetryAfter), false
		case 2:
			return now.Add(capabilityRepeatRetryAfter), false
		default:
			return now.Add(capabilityRepeatRetryAfter), true
		}
	default:
		return now.Add(transportRetryDelay(prevFailCount)), false
	}
}

// revalidateDue 判定通过证据是否进入复审（FR-POOL-052）。
//
// 错峰开启：只认该行自己的 due_at（错峰开始时间），不再用“剩余有效期 < validity/6”
// 之外再加一层提前触发——否则 off 较大的记录又会在第 20 小时一起被拉回来。
// 错峰关闭：回到旧规则（due_at 已到，或剩余不足 validity/6，或已到有效期 2/3 处）。
func revalidateDue(p domain.Probe, now time.Time, validity time.Duration, staggerEnabled bool) bool {
	if staggerEnabled {
		return due(p.DueAt, now)
	}
	// 错峰关闭：回到旧规则。之前启用错峰写入的 offset>0 记录，其 due_at 会晚于旧的
	// “有效期 2/3 处”，因此用 valid_until - validity/3 作为旧的复核起点；offset=0
	// 的旧行/测试种子仍按原有 due_at 判断，保持旧语义。
	if p.StaggerOffsetSeconds > 0 && p.ValidUntil != nil && validity > 0 {
		base := p.ValidUntil.Add(-validity / 3)
		if !base.After(now) {
			return true
		}
	}
	if due(p.DueAt, now) {
		return true
	}
	return p.ValidUntil != nil && validity > 0 && p.ValidUntil.Sub(now) < validity/6
}

type chooseWorkOptions struct {
	validityFor    func(model string) time.Duration
	staggerEnabled bool
	delayed        func(domain.Probe) bool
	early          map[probeTarget]bool
}

// chooseWork 按续期优先于失败重试的顺序选出一件普通自动工作。
//
// 顺序：due passed（EDF）→ early passed（错峰提前）→ 瞬态恢复（按 next_at 等待最久优先）
// → 能力休眠复验（同）→ retry_paused / traffic_fresh / not_due。
//
// 错峰开启时 passed 只看 due_at；热门不再在这里跳过任何到期复核（FR-POOL-055）。
func chooseWork(probes []domain.Probe, now time.Time, opts chooseWorkOptions) (*probeWork, string) {
	owned := activeProbes(probes)
	if len(owned) == 0 {
		return nil, reasonQueueEmpty
	}
	validityFor := opts.validityFor
	if validityFor == nil {
		validityFor = func(string) time.Duration { return DefaultValidity }
	}

	var dueReval *domain.Probe
	for i := range owned {
		p := &owned[i]
		if p.Status != domain.ProbePassed || !revalidateDue(*p, now, validityFor(p.Model), opts.staggerEnabled) {
			continue
		}
		if dueReval == nil || earlierDeadline(*p, *dueReval) {
			dueReval = p
		}
	}
	if dueReval != nil {
		return &probeWork{probe: *dueReval, tier: TierRevalidation}, ""
	}

	if len(opts.early) > 0 {
		var earlyRow *domain.Probe
		for i := range owned {
			p := &owned[i]
			if p.Status != domain.ProbePassed || !opts.early[probeTargetOf(*p)] {
				continue
			}
			if earlyRow == nil || earlierDeadline(*p, *earlyRow) {
				earlyRow = p
			}
		}
		if earlyRow != nil {
			return &probeWork{probe: *earlyRow, tier: TierRevalidation, early: true}, ""
		}
	}

	delayedAny := false
	pausedAny := false
	// 恢复类：先瞬态失败（账号/传输），再能力类失败；同类按等待最久（next_at 最早）
	// 与失败次数稳定决胜，避免固定按 model/protocol 顺序造成饥饿（FR-POOL-052/053）。
	pickRecovery := func(modelClass bool) *domain.Probe {
		var best *domain.Probe
		for i := range owned {
			p := &owned[i]
			if p.Status == domain.ProbePassed {
				continue
			}
			if p.Status != domain.ProbeFailed && p.Status != domain.ProbeRetry {
				continue
			}
			isModelClass := p.FailureClass == failureModel
			if isModelClass != modelClass {
				continue
			}
			if p.AutoRetryPaused {
				pausedAny = true
				continue
			}
			if !due(p.NextAt, now) {
				continue
			}
			if opts.delayed != nil && opts.delayed(*p) {
				delayedAny = true
				continue
			}
			if best != nil && !retryEarlier(*p, *best) {
				continue
			}
			best = p
		}
		return best
	}
	if p := pickRecovery(false); p != nil {
		return &probeWork{probe: *p, tier: TierRecovery}, ""
	}
	if p := pickRecovery(true); p != nil {
		return &probeWork{probe: *p, tier: TierRecovery}, ""
	}
	if pausedAny {
		return nil, reasonRetryPaused
	}
	if delayedAny {
		return nil, reasonTrafficFresh
	}
	return nil, reasonNotDue
}

// retryEarlier 比较两条自动恢复任务：等待更久（next_at 更早）的优先；
// 同到期时失败次数更少者优先（失败越多的行机会越少）；再按模型/协议稳定决胜。
func retryEarlier(a, b domain.Probe) bool {
	if a.NextAt != nil || b.NextAt != nil {
		if a.NextAt == nil && b.NextAt != nil {
			return true
		}
		if a.NextAt != nil && b.NextAt == nil {
			return false
		}
		if !a.NextAt.Equal(*b.NextAt) {
			return a.NextAt.Before(*b.NextAt)
		}
	}
	if a.FailCount != b.FailCount {
		return a.FailCount < b.FailCount
	}
	if a.Model != b.Model {
		return a.Model < b.Model
	}
	return a.Protocol < b.Protocol
}

// earlyReviewBuckets 是 computeEarlyReviews 的时钟桶大小；分钟粒度已足够，
// 提前判定只用于把未来过载桶里、已进入最早复审窗口的记录拉来当前轮。
const earlyReviewBucket = time.Hour

// computeEarlyReviews 计算本轮可“趁低峰提前做”的 passed 目标（FR-POOL-052）。
//
// 仅当未来 1..LookaheadHours 的某个 UTC 小时桶超过账号小时额度或站点小时闸门，
// 且该记录已到最早复审起点（通过 + validity - validity/3）时，才把它标记为可提前。
// 不落库；下一轮重新计算。提前执行仍由预算分配器按 due > early > retry 的顺序限量。
func computeEarlyReviews(probes []domain.Probe, tokens []domain.UpstreamToken,
	accounts map[int64]domain.Account, siteByID map[int64]domain.Site,
	settings domain.ProbeSettings, now time.Time) map[probeTarget]bool {
	out := make(map[probeTarget]bool)
	if !settings.AccountBudget.Enabled || !settings.Scheduling.StaggerEnabled ||
		settings.Scheduling.LookaheadHours <= 0 {
		return out
	}
	tokenByID := make(map[int64]domain.UpstreamToken, len(tokens))
	for _, t := range tokens {
		if t.Enabled {
			tokenByID[t.ID] = t
		}
	}
	enabledAccounts := make(map[int64]bool)
	for id, a := range accounts {
		if a.Enabled {
			enabledAccounts[id] = true
		}
	}
	// 当前小时桶与纳入前瞻的最后一个小时桶（含）。
	currentBucket := now.Truncate(earlyReviewBucket)
	endBucket := now.Add(time.Duration(settings.Scheduling.LookaheadHours) * time.Hour).Truncate(earlyReviewBucket)
	effectiveSiteCap := func(siteID int64) int {
		if settings.AccountBudget.SiteCapPerHour > 0 {
			return settings.AccountBudget.SiteCapPerHour
		}
		sum := 0
		seen := map[int64]bool{}
		for _, a := range accounts {
			if a.SiteID == siteID && a.Enabled && !seen[a.ID] {
				seen[a.ID] = true
				sum += settings.AccountBudget.PerHour
			}
		}
		return sum
	}

	type row struct {
		target    probeTarget
		accountID int64
		siteID    int64
		bucket    time.Time
		earliest  time.Time
		preferred time.Time
	}
	rowsByBucket := make(map[time.Time][]row)
	accountCount := make(map[time.Time]map[int64]int)
	siteCount := make(map[time.Time]map[int64]int)
	for i := range probes {
		p := &probes[i]
		if p.Status != domain.ProbePassed || (p.Owner != "" && p.Owner != domain.ProbeOwnerActive) {
			continue
		}
		token, ok := tokenByID[p.TokenID]
		if !ok {
			continue
		}
		account, ok := accounts[token.AccountID]
		if !ok || !account.Enabled {
			continue
		}
		site, ok := siteByID[account.SiteID]
		if !ok || !site.Enabled {
			continue
		}
		validity := time.Duration(settings.PolicyForModel(p.Model).ValidityHours) * time.Hour
		if validity <= 0 {
			validity = DefaultValidity
		}
		preferred := p.DueAt
		if preferred == nil && p.ValidUntil != nil {
			t := p.ValidUntil.Add(-validity / 3)
			preferred = &t
		}
		if preferred == nil {
			continue
		}
		if !preferred.After(now) {
			continue // 已到期/过期，交给正常优先与预算分配。
		}
		if preferred.After(endBucket.Add(earlyReviewBucket - time.Nanosecond)) {
			continue
		}
		// 最早复审起点 = 最近通过时刻 + validity - validity/3（文本 24h 即 16h）。
		// 错峰 off 只把“开始检查”从 earliest 推到 preferred，提前复核不得早于 earliest。
		var earliest time.Time
		switch {
		case p.TestedAt != nil:
			earliest = p.TestedAt.Add(validity - validity/3)
		case p.ValidUntil != nil:
			earliest = p.ValidUntil.Add(-validity / 3)
		default:
			earliest = preferred.Add(-time.Duration(p.StaggerOffsetSeconds) * time.Second)
		}
		bucket := preferred.Truncate(earlyReviewBucket)
		if !bucket.After(currentBucket) {
			continue // 只提前未来桶，当前桶已按正常 due/过载排序。
		}
		target := probeTargetOf(*p)
		rowsByBucket[bucket] = append(rowsByBucket[bucket], row{
			target: target, accountID: account.ID, siteID: site.ID,
			bucket: bucket, earliest: earliest, preferred: *preferred,
		})
		if accountCount[bucket] == nil {
			accountCount[bucket] = make(map[int64]int)
		}
		accountCount[bucket][account.ID]++
		if siteCount[bucket] == nil {
			siteCount[bucket] = make(map[int64]int)
		}
		siteCount[bucket][site.ID]++
	}

	// 未来桶是否过载：账号 base 或站点保护闸门任一超限。
	overloaded := make(map[time.Time]bool)
	for bucket, counts := range accountCount {
		for _, n := range counts {
			if n > settings.AccountBudget.PerHour {
				overloaded[bucket] = true
				break
			}
		}
		if overloaded[bucket] {
			continue
		}
		for siteID, n := range siteCount[bucket] {
			if n > effectiveSiteCap(siteID) {
				overloaded[bucket] = true
				break
			}
		}
	}
	for bucket, rows := range rowsByBucket {
		if !overloaded[bucket] {
			continue
		}
		for _, r := range rows {
			if !r.earliest.After(now) {
				out[r.target] = true
			}
		}
	}
	return out
}

// candidateClassRank 是全局预算分配顺序：manual > due renewal > early renewal > retry > conversion。
func candidateClassRank(work *probeWork) int {
	if work == nil {
		return 99
	}
	switch work.tier {
	case TierManual:
		return 0
	case TierRevalidation:
		if work.early {
			return 2
		}
		return 1
	case TierRecovery:
		if work.clientProtocol != "" {
			return 4 // 转换链恢复统一排在原生失败重试之后
		}
		return 3
	case TierDiscovery:
		return 4
	default:
		return 5
	}
}

// candidateMeta 是预算分配排序用的只读事实。
type candidateMeta struct {
	rank      int
	protect   bool // 最近真实使用 或 路由依赖
	operator  bool // 运营重点清单
	early     bool
	kind      string
	deadline  time.Time
	failCount int
	model     string
	protocol  string
	client    string
	tokenID   int64
}

func candidateLess(a, b candidateMeta) bool {
	if a.rank != b.rank {
		return a.rank < b.rank
	}
	switch a.rank {
	case 0: // manual：同轮都执行，按稳定身份
	case 1, 2: // renewal：保护优先级 > 运营清单 > 普通；同级到期早者先
		if a.protect != b.protect {
			return a.protect
		}
		if a.operator != b.operator {
			return a.operator
		}
		if !a.deadline.Equal(b.deadline) {
			return a.deadline.Before(b.deadline)
		}
	case 3: // retry：等待最久（next_at 最早）先；失败次数少者先
		if !a.deadline.Equal(b.deadline) {
			return a.deadline.Before(b.deadline)
		}
		if a.failCount != b.failCount {
			return a.failCount < b.failCount
		}
	case 4: // conversion：按 next_at
		if !a.deadline.Equal(b.deadline) {
			return a.deadline.Before(b.deadline)
		}
	}
	if a.tokenID != b.tokenID {
		return a.tokenID < b.tokenID
	}
	if a.model != b.model {
		return a.model < b.model
	}
	if a.protocol != b.protocol {
		return a.protocol < b.protocol
	}
	return a.client < b.client
}

func isRecentUse(last time.Time, has bool, days int, now time.Time) bool {
	if !has || days <= 0 || last.IsZero() {
		return false
	}
	return !last.After(now) && now.Sub(last) <= time.Duration(days)*24*time.Hour
}

// candidatePriorityTargets 解析运营重点清单；保存入口已校验，读取时容错忽略坏行。
func candidatePriorityTargets(raw string) map[probeTarget]bool {
	out := make(map[probeTarget]bool)
	targets, err := domain.ParseProbePriorityTargets(raw)
	if err != nil {
		return out
	}
	for _, t := range targets {
		out[probeTarget{TokenID: t.TokenID, Model: t.Model, Protocol: t.Protocol}] = true
	}
	return out
}

// routeDependencies 返回当前启用的路由/渠道所依赖的目标（FR-POOL-052）。
// 渠道 Settings.Protocols 为空时按“任意协议”保守视为依赖，避免把唯一渠道误判成无人使用。
func routeDependencies(routes []domain.Route) map[probeTarget]bool {
	out := make(map[probeTarget]bool)
	for _, r := range routes {
		if !r.Enabled {
			continue
		}
		for _, ch := range r.Channels {
			if !ch.Enabled {
				continue
			}
			protocols := ch.Settings.Protocols
			if len(protocols) == 0 && ch.Settings.Protocol != "" {
				protocols = []string{ch.Settings.Protocol}
			}
			if len(protocols) == 0 {
				out[probeTarget{TokenID: ch.TokenID, Model: ch.UpstreamModel, Protocol: "*"}] = true
				continue
			}
			for _, protocol := range protocols {
				out[probeTarget{TokenID: ch.TokenID, Model: ch.UpstreamModel, Protocol: protocol}] = true
			}
		}
	}
	return out
}

func routeDependencyOf(deps map[probeTarget]bool, target probeTarget) bool {
	if deps[target] {
		return true
	}
	wildcard := target
	wildcard.Protocol = "*"
	return deps[wildcard]
}

// sortCandidateMetas 只用于测试/调试排序；真实调度在 RunOnce 用 sort.SliceStable。
func sortCandidateMetas(metas []candidateMeta) {
	sort.SliceStable(metas, func(i, j int) bool { return candidateLess(metas[i], metas[j]) })
}

// splitPriorityTargetsLines 保留给旧调用/测试的轻量辅助，不用于校验。
func splitPriorityTargetsLines(raw string) []string {
	var out []string
	for _, line := range strings.Split(raw, "\n") {
		if s := strings.TrimSpace(line); s != "" {
			out = append(out, s)
		}
	}
	return out
}
