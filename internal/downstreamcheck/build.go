package downstreamcheck

import (
	"fmt"
	"math/big"
	"sort"
	"strconv"
	"strings"
	"time"

	"modelharbor/internal/catalog"
	"modelharbor/internal/domain"
	"modelharbor/internal/modelsdev"
)

// 价类下标顺序与 domain.PricingUpstream.UsageTokens 一致。
const (
	classInput = iota
	classOutput
	classCacheRead
	classCacheCreation
	classCount
)

// keyModel 是一个下游 Key 的静态判定状态。
type keyModel struct {
	policy         domain.KeyPolicy
	active         bool // Enabled && !Revoked && 未到期：只有可用 Key 参与映射
	scope          domain.ModelScope
	scopeLabel     string
	sources        *domain.SourceSet
	sourcesSummary SourcesSummary
	rd             *big.Rat // 默认标准计费倍率：倍率上限，未设上限按 1
	rdText         string
	maxRateText    *string
	minRateText    *string
	billingLabel   string

	visibleModels       []string
	eligibleTokenIDs    []int64
	eligibleTokenModels map[string][]string
}

// tokenState 是一把上游 Key 的静态事实。
type tokenState struct {
	id         int64
	facts      catalog.TokenFacts
	source     domain.Source
	enabled    bool // 站点/账号/上游 Key 启用 + 有凭证
	rate       *float64
	rateRat    *big.Rat
	rateText   *string
	rateSource string
}

// laneKey 是「模型 × 上游 Key」链路（与 standard-check 的 rows 对应）。
type laneKey struct {
	model   string
	tokenID int64
}

// downstreamLaneKey 是下游倒挂窗口测算的实际归属键。
// 同一上游 Key 的同模型流量可被多个下游 Key 承接，必须按下游 Key 拆开。
type downstreamLaneKey struct {
	model   string
	tokenID int64
	keyID   int64
}

// laneAgg 是「下游 Key × 模型 × 上游 Key」的窗口账本聚合：流量行数、逐行上游
// 实报合计、原始用量 token。
type laneAgg struct {
	trafficRows int
	actual      *big.Rat
	usage       [classCount]int64
}

type builder struct {
	facts     *catalog.Facts
	report    domain.PricingReport
	benchmark modelsdev.BenchmarkReport
	now       time.Time
	loc       *time.Location

	tokens    []*tokenState
	tokenByID map[int64]*tokenState
	served    map[string]map[int64]bool

	keys        []*keyModel
	laneAgg     map[downstreamLaneKey]*laneAgg
	benchByLane map[laneKey]*modelsdev.BenchmarkRow
}

// Build 按 FR-BILL-043 / 契约 §1.3 组装下游 Key 倒挂报告。纯计算、确定性排序：
// keys 按 id、pairs 按 (downstreamKeyId, upstreamTokenId)、excluded 按 tokenId。
func Build(in Input) (Report, error) {
	if in.Facts == nil {
		return Report{}, fmt.Errorf("downstreamcheck: 缺少目录快照")
	}
	loc := in.Location
	if loc == nil {
		loc = time.UTC
	}
	now := in.Now
	if now.IsZero() {
		now = time.Now()
	}
	b := &builder{
		facts: in.Facts, report: in.Report, benchmark: in.Benchmark, now: now, loc: loc,
		tokenByID: map[int64]*tokenState{}, served: map[string]map[int64]bool{},
		laneAgg: map[downstreamLaneKey]*laneAgg{}, benchByLane: map[laneKey]*modelsdev.BenchmarkRow{},
	}
	b.indexTokens()
	b.indexServed()
	b.indexLanes()
	if err := b.buildKeys(in.Keys); err != nil {
		return Report{}, err
	}
	b.mapKeys()
	pairs := b.buildPairs()
	keys := b.rollupKeys(pairs)
	excluded, byReason := b.collectExcluded(pairs)
	summary := b.summarize(pairs, keys, excluded, byReason)

	return Report{
		GeneratedAt: now.In(loc).Format(time.RFC3339),
		Window:      in.Report.Window,
		Billing:     DefaultBilling(),
		Summary:     summary,
		Keys:        keys,
		Pairs:       pairs,
		Excluded:    excluded,
	}, nil
}

// indexTokens 汇总全部上游 Key 静态事实（含停用/无凭证）。
func (b *builder) indexTokens() {
	seen := map[int64]bool{}
	ids := make([]int64, 0, len(b.facts.Tokens))
	for _, id := range b.facts.TokenIDs {
		if !seen[id] {
			seen[id] = true
			ids = append(ids, id)
		}
	}
	for id := range b.facts.Tokens {
		if !seen[id] {
			seen[id] = true
			ids = append(ids, id)
		}
	}
	sort.Slice(ids, func(i, j int) bool { return ids[i] < ids[j] })
	b.tokens = make([]*tokenState, 0, len(ids))
	for _, id := range ids {
		tf, ok := b.facts.Token(id)
		if !ok {
			continue
		}
		// 上游 Key 事实：站点/账号/上游 Key 启用 + 有凭证（FR-BILL-043）。
		ts := &tokenState{
			id: id, facts: tf,
			source: domain.Source{
				SiteID: tf.Token.SiteID, AccountID: tf.Token.AccountID, TokenID: id,
				SiteName: tf.Token.SiteName, AccountName: tf.Token.AccountName, TokenName: tf.Token.Name,
			},
			enabled: tf.SiteEnabled && tf.AccountEnabled && tf.Token.Enabled && tf.HasCredential,
		}
		rate, source := b.facts.WindowRate(id)
		if source == "" {
			source = "unknown"
		}
		ts.rateSource = source
		if rate != nil {
			if r, ok := floatRateRat(*rate); ok {
				ts.rate, ts.rateRat, ts.rateText = rate, r, ratPtr(r)
			} else {
				// NaN/Inf 不是有效倍率：按未知处理，rateSource 保持原值便于排查。
				ts.rateSource = "unknown"
			}
		}
		b.tokens = append(b.tokens, ts)
		b.tokenByID[id] = ts
	}
}

// indexServed 建立「启用路由 → 能服务它的已启用且有凭证的上游 Key」。
// 已启用路由 + 已启用渠道 + 已启用且有凭证的上游 Key，缺一不可。
func (b *builder) indexServed() {
	for _, route := range b.facts.Routes {
		if !route.Enabled {
			continue
		}
		for _, ch := range route.Channels {
			if !ch.Enabled {
				continue
			}
			ts := b.tokenByID[ch.TokenID]
			if ts == nil || !ts.enabled {
				continue
			}
			if b.served[route.Name] == nil {
				b.served[route.Name] = map[int64]bool{}
			}
			b.served[route.Name][ch.TokenID] = true
		}
	}
}

// indexLanes 按 (下游 Key, model, tokenId) 聚合窗口报表的实际已对账流量、逐行上游
// 实报（ActualCostUSD）与原始用量 token；并索引 standard-check 的逐链路行。
// pair 的窗口测算只能使用归属于该下游 Key 的行；同一上游链路的其它 Key 流量不得
// 复制过来（FR-BILL-043）。金额只用逐行实报累加，绝不用四类 CostUSD 相加替代。
func (b *builder) indexLanes() {
	for _, u := range b.report.DownstreamLanes {
		lane := downstreamLaneKey{model: u.Model, tokenID: u.TokenID, keyID: u.KeyID}
		agg := b.laneAgg[lane]
		if agg == nil {
			agg = &laneAgg{}
			b.laneAgg[lane] = agg
		}
		agg.trafficRows += u.Rows
		if actual := reportRat(u.ActualCostUSD); actual != nil {
			if agg.actual == nil {
				agg.actual = new(big.Rat).Set(actual)
			} else {
				agg.actual.Add(agg.actual, actual)
			}
		}
		for c := 0; c < classCount; c++ {
			agg.usage[c] += u.UsageTokens[c]
		}
	}
	for i := range b.benchmark.Rows {
		row := &b.benchmark.Rows[i]
		lane := laneKey{model: row.Model, tokenID: row.TokenID}
		if _, exists := b.benchByLane[lane]; !exists {
			b.benchByLane[lane] = row
		}
	}
}

// reportRat 解析 PricingUpstream 上已规范化的金额字符串；nil/非法 → nil。
func reportRat(raw *string) *big.Rat {
	r, ok := parseRat(raw)
	if !ok {
		return nil
	}
	return r
}

// buildKeys 构造下游 Key 判定状态，按 id 升序（Store.ListKeys 已按 id，仍显式排序保证确定性）。
func (b *builder) buildKeys(policies []domain.KeyPolicy) error {
	sorted := make([]domain.KeyPolicy, len(policies))
	copy(sorted, policies)
	sort.SliceStable(sorted, func(i, j int) bool { return sorted[i].ID < sorted[j].ID })
	b.keys = make([]*keyModel, 0, len(sorted))
	for _, p := range sorted {
		sources, err := domain.NewSourceSet(p)
		if err != nil {
			return fmt.Errorf("downstreamcheck: 下游 Key %d 来源规则非法: %w", p.ID, err)
		}
		km := &keyModel{policy: p, sources: sources, scope: effectiveScope(p)}
		km.scopeLabel = scopeLabel(km.scope)
		km.sourcesSummary = summarizeSources(sources, b.tokens)
		// 仅 Enabled && !Revoked && (ExpiresAt == nil || ExpiresAt.After(now)) 参与映射。
		if _, problem := p.KeyStateProblem(b.now); problem == "" {
			km.active = true
		}
		km.rd = new(big.Rat).Set(ratOne)
		km.rdText = DefaultBillingRate
		km.billingLabel = DefaultBillingLabel
		if p.MaxRate != nil {
			if r, ok := floatRateRat(*p.MaxRate); ok {
				km.rd, km.rdText = r, ratText(r)
				km.maxRateText = ratPtr(r)
				km.billingLabel = BillingLabelPrefix + km.rdText
			} else {
				km.maxRateText = nil
				km.billingLabel = BillingLabelNoMaxRate
			}
		}
		if p.MinRate != nil {
			if r, ok := floatRateRat(*p.MinRate); ok {
				km.minRateText = ratPtr(r)
			}
		}
		km.visibleModels = []string{}
		km.eligibleTokenIDs = []int64{}
		km.eligibleTokenModels = map[string][]string{}
		b.keys = append(b.keys, km)
	}
	return nil
}

// effectiveScope 返回对外展示/判定用的模型范围：scope 优先；旧 models 精确名单回退为
// allow 列表（只影响展示，判定仍走 policy.ModelsAllow）；都未配置 = 全部模型。
func effectiveScope(p domain.KeyPolicy) domain.ModelScope {
	if p.Scope != nil {
		return p.Scope.Normalize()
	}
	if len(p.Models) > 0 {
		return domain.ModelScope{Mode: "allow", Allow: domain.TrimSpaceAll(p.Models)}
	}
	return domain.ModelScope{Mode: "all"}
}

// scopeLabel 生成与快照一致的范围文案：「全部模型」/「允许 a、b · 排除 c」。
func scopeLabel(scope domain.ModelScope) string {
	if scope.Mode == "" || scope.Mode == "all" {
		return "全部模型"
	}
	parts := []string{"允许 " + strings.Join(scope.Allow, "、")}
	if len(scope.Exclude) > 0 {
		parts = append(parts, "排除 "+strings.Join(scope.Exclude, "、"))
	}
	return strings.Join(parts, " · ")
}

// summarizeSources 统计策略来源范围覆盖的站点/账号/上游 Key（与 keyapi 的
// sourcesSummary 同口径：含停用 Key，按 SourceSet.Allows 判定）。
func summarizeSources(set *domain.SourceSet, tokens []*tokenState) SourcesSummary {
	sites := map[int64]bool{}
	accounts := map[int64]bool{}
	n := 0
	for _, ts := range tokens {
		if !set.Allows(ts.source) {
			continue
		}
		n++
		sites[ts.source.SiteID] = true
		accounts[ts.source.AccountID] = true
	}
	return SourcesSummary{Sites: len(sites), Accounts: len(accounts), Tokens: n}
}

// rateAccepts 判定上游有效倍率是否落在该下游 Key 的倍率窗口内：
// 必须已知且 > 0；RateWithin 通过；若设了上限/下限则再显式比较一次（同一 float 事实）。
func (k *keyModel) rateAccepts(ts *tokenState) bool {
	if ts == nil || ts.rate == nil || ts.rateRat == nil || ts.rateRat.Sign() <= 0 {
		return false
	}
	if k.policy.MaxRate != nil && *ts.rate > *k.policy.MaxRate {
		return false
	}
	if k.policy.MinRate != nil && *ts.rate < *k.policy.MinRate {
		return false
	}
	if ok, _ := k.policy.RateWithin(ts.rate); !ok {
		return false
	}
	return true
}

// mapKeys 计算每个下游 Key 的可见模型、合格上游 Key 与「上游 Key → 可服务可见模型」。
func (b *builder) mapKeys() {
	for _, km := range b.keys {
		if !km.active {
			continue // 停用/吊销/到期：不参与映射，pairs 为空
		}
		rateEligible := map[int64]bool{}
		for _, ts := range b.tokens {
			if !ts.enabled {
				continue
			}
			if !km.sources.Allows(ts.source) {
				continue
			}
			if km.rateAccepts(ts) {
				rateEligible[ts.id] = true
			}
		}
		visibleSet := map[string]bool{}
		for model, toks := range b.served {
			// 模型范围：policy.ModelsAllow（scope 优先，旧 models 回退，exclude 优先）。
			if allowed, _, _ := km.policy.ModelsAllow(model); !allowed {
				continue
			}
			for tid := range toks {
				if rateEligible[tid] {
					visibleSet[model] = true
					break
				}
			}
		}
		visible := make([]string, 0, len(visibleSet))
		for model := range visibleSet {
			visible = append(visible, model)
		}
		sort.Strings(visible)
		km.visibleModels = visible
		for _, ts := range b.tokens {
			if !rateEligible[ts.id] {
				continue
			}
			models := make([]string, 0, len(visible))
			for _, model := range visible {
				if b.served[model][ts.id] {
					models = append(models, model)
				}
			}
			if len(models) == 0 {
				continue
			}
			km.eligibleTokenIDs = append(km.eligibleTokenIDs, ts.id)
			km.eligibleTokenModels[strconv.FormatInt(ts.id, 10)] = models
		}
		sort.Slice(km.eligibleTokenIDs, func(i, j int) bool { return km.eligibleTokenIDs[i] < km.eligibleTokenIDs[j] })
	}
}

// buildPairs 生成全部可用映射对，按 (downstreamKeyId, upstreamTokenId) 排序。
func (b *builder) buildPairs() []Pair {
	pairs := make([]Pair, 0)
	for _, km := range b.keys {
		if !km.active {
			continue
		}
		for _, tid := range km.eligibleTokenIDs {
			ts := b.tokenByID[tid]
			if ts == nil {
				continue
			}
			models := km.eligibleTokenModels[strconv.FormatInt(tid, 10)]
			pairs = append(pairs, b.buildPair(ts, km, models))
		}
	}
	sort.SliceStable(pairs, func(i, j int) bool {
		if pairs[i].DownstreamKeyID != pairs[j].DownstreamKeyID {
			return pairs[i].DownstreamKeyID < pairs[j].DownstreamKeyID
		}
		return pairs[i].UpstreamTokenID < pairs[j].UpstreamTokenID
	})
	return pairs
}

// buildPair 计算一组「上游 Key × 下游 Key」映射的逐价类倒挂与窗口测算。
func (b *builder) buildPair(ts *tokenState, km *keyModel, eligible []string) Pair {
	rd := km.rd
	p := Pair{
		ID:              fmt.Sprintf("%d|%d", ts.id, km.policy.ID),
		UpstreamTokenID: ts.id,
		DownstreamKeyID: km.policy.ID,
		Upstream: UpstreamRef{
			TokenID: ts.id, TokenName: ts.facts.Token.Name,
			SiteID: ts.source.SiteID, SiteName: ts.source.SiteName,
			AccountID: ts.source.AccountID, AccountName: ts.source.AccountName,
			Rate: cloneStr(ts.rateText), RateSource: ts.rateSource,
		},
		Downstream: DownstreamRef{
			KeyID: km.policy.ID, Name: km.policy.Name, Prefix: km.policy.Prefix,
			MaxRate: cloneStr(km.maxRateText), BillingRate: strPtr(km.rdText), BillingLabel: km.billingLabel,
		},
		EligibleModels:       append(make([]string, 0, len(eligible)), eligible...),
		BlockedModels:        []string{},
		PricedModels:         []string{},
		UnpricedModels:       []string{},
		Classes:              []PairClass{},
		Evidence:             EvidenceNone,
		Status:               StatusUnverified,
		ActualCostUSD:        nil,
		DownstreamRevenueUSD: nil,
		ModeledMarginUSD:     nil,
		ModeledMarginPct:     nil,
	}
	// FR-BILL-043/FR-BILL-049：倒挂保护生效时 pair 不删除，保留原有静态映射与金额口径，
	// 只把当前处于禁用状态的模型写进 blockedModels 供页面标记。
	for _, model := range eligible {
		if km.policy.ActiveInversionBlock(ts.id, model, b.now) {
			p.BlockedModels = append(p.BlockedModels, model)
		} else if km.policy.HasReleasedInversionRecord(ts.id, model, b.now) {
			p.ReleasedModels = append(p.ReleasedModels, model)
		}
	}
	p.Blocked = len(p.BlockedModels) > 0
	revenue := new(big.Rat)
	actualCost := new(big.Rat)
	trafficRows, revenueKnownRows, revenueUnknownRows := 0, 0, 0

	for _, model := range eligible {
		lane := laneKey{model: model, tokenID: ts.id}
		bench := b.benchByLane[lane]
		if bench == nil {
			p.UnpricedModels = append(p.UnpricedModels, model)
		} else {
			p.PricedModels = append(p.PricedModels, model)
			for _, ac := range bench.Classes {
				p.Classes = append(p.Classes, buildClass(model, ac, rd, km.rdText))
			}
		}
		agg := b.laneAgg[downstreamLaneKey{model: model, tokenID: ts.id, keyID: km.policy.ID}]
		if agg == nil || agg.trafficRows == 0 {
			continue
		}
		trafficRows += agg.trafficRows
		if agg.actual != nil {
			actualCost.Add(actualCost, agg.actual)
		}
		// 模型收入 = Σ 原始用量 token × 标准价 S × r_d ÷ 1e6。
		// 非零用量但缺标准价（含模型未匹配/别名歧义）→ 该链路收入未知，不把未知价类当 0。
		var std *modelsdev.StandardRef
		if bench != nil && bench.MatchStatus == "matched" {
			std = bench.Standard
		}
		known := std != nil
		if known {
			for c, raw := range [classCount]*string{std.InputUSD, std.OutputUSD, std.CacheReadUSD, std.CacheWriteUSD} {
				tokens := agg.usage[c]
				if tokens <= 0 {
					continue
				}
				sr, ok := parseRat(raw)
				if !ok {
					known = false
					break
				}
				term := new(big.Rat).Mul(new(big.Rat).SetInt64(tokens), sr)
				term.Mul(term, rd)
				term.Quo(term, ratMillion)
				revenue.Add(revenue, term)
			}
		}
		if known {
			revenueKnownRows += agg.trafficRows
		} else {
			revenueUnknownRows += agg.trafficRows
		}
	}
	p.TrafficRows = trafficRows
	p.RevenueRowsKnown = revenueKnownRows
	p.RevenueRowsUnknown = revenueUnknownRows
	// 无流量 → actualCostUsd null；有流量时按逐行实报累加（缺失行按 0 贡献）。
	if trafficRows > 0 {
		p.ActualCostUSD = ratPtr(actualCost)
	}
	var margin *big.Rat
	if trafficRows > 0 && revenueUnknownRows == 0 {
		margin = subRat(revenue, actualCost)
		p.ModeledMarginUSD = ratPtr(margin)
	}
	if revenueKnownRows > 0 && revenueUnknownRows == 0 {
		p.DownstreamRevenueUSD = ratPtr(revenue)
	}
	if margin != nil && p.DownstreamRevenueUSD != nil {
		p.ModeledMarginPct = ratPtr(percentOf(margin, revenue))
	}

	// 逐价类统计：可比 = 当前档等效倍率可得；最大等效取首次出现的最大值（严格大于才替换）。
	var maxEq, maxWEq *big.Rat
	var maxEqModel, maxEqClass, maxWEqModel, maxWEqClass string
	for _, c := range p.Classes {
		if c.EquivalentMultiplier != nil {
			p.ComparableClasses++
			if eq, ok := parseRat(c.EquivalentMultiplier); ok && (maxEq == nil || eq.Cmp(maxEq) > 0) {
				maxEq, maxEqModel, maxEqClass = eq, c.Model, c.Class
			}
		}
		if c.WeightedEquivalentMultiplier != nil {
			p.WeightedComparableClasses++
			if weq, ok := parseRat(c.WeightedEquivalentMultiplier); ok && (maxWEq == nil || weq.Cmp(maxWEq) > 0) {
				maxWEq, maxWEqModel, maxWEqClass = weq, c.Model, c.Class
			}
		}
		if c.Status == modelsdev.StatusInverted {
			p.InvertedClasses++
		}
		if c.WeightedStatus == modelsdev.StatusInverted {
			p.WeightedInvertedClasses++
		}
	}
	p.UnavailableClasses = len(p.Classes) - p.ComparableClasses
	if maxEq != nil {
		p.MaxEquivalent = ratPtr(maxEq)
		p.MaxEquivalentModel = strPtr(maxEqModel)
		p.MaxEquivalentClass = strPtr(maxEqClass)
	}
	if maxWEq != nil {
		p.MaxWeightedEquivalent = ratPtr(maxWEq)
		p.MaxWeightedEquivalentModel = strPtr(maxWEqModel)
		p.MaxWeightedEquivalentClass = strPtr(maxWEqClass)
	}
	var worst *big.Rat
	if maxEq != nil {
		worst = new(big.Rat).Set(maxEq)
	}
	if maxWEq != nil && (worst == nil || maxWEq.Cmp(worst) > 0) {
		worst = new(big.Rat).Set(maxWEq)
	}
	nominalHeadroom := subRat(rd, ts.rateRat)
	p.NominalHeadroom = ratPtr(nominalHeadroom)
	if worst != nil {
		// 有证据用 minHeadroom；无证据用名义安全垫 nominalHeadroom。
		minHeadroom := subRat(rd, worst)
		p.WorstEquivalent = ratPtr(worst)
		p.MinHeadroom = ratPtr(minHeadroom)
		p.ZeroHeadroom = minHeadroom.Sign() <= 0
	} else {
		p.ZeroHeadroom = nominalHeadroom.Sign() <= 0
	}

	// Pair 状态：任一当前档/加权价类倒挂，或测算毛利 < 0 → inverted；
	// 否则有可比当前档 → clear；否则 unverified（不计通过也不计倒挂）。
	p.Inverted = p.InvertedClasses > 0 || p.WeightedInvertedClasses > 0 || (margin != nil && margin.Sign() < 0)
	p.WeightedInverted = p.WeightedInvertedClasses > 0
	if p.ComparableClasses > 0 {
		p.Evidence = EvidencePriced
	}
	switch {
	case p.Inverted:
		p.Status = StatusInverted
	case p.ComparableClasses > 0:
		p.Status = StatusClear
	default:
		p.Status = StatusUnverified
	}
	// FR-BILL-050 当前展示口径：释放后默认不再展示倒挂标志/不计入当前倒挂数，
	// 直到新证据再次写入生效 blocked。原始 Status/Inverted 与全窗口金额保持原口径。
	p.CurrentStatus, p.CurrentInverted, p.CurrentInvertedClasses, p.CurrentWeightedInvertedClasses = currentPairVerdict(p)
	return p
}

// currentPairVerdict 计算当前展示状态。只有“窗口判定倒挂，且倒挂并非全部来自已经
// 释放/观察中的模型”时才继续显示为倒挂；若全部倒挂模型都已释放，则显示 released。
// 仍处于生效 blocked 的模型不在 ReleasedModels 中，因此再次倒挂会立即恢复倒挂标志。
// 仅由窗口毛利为负触发（无逐价类倒挂）且 pair 已有释放记录时同样按已释放处理。
func currentPairVerdict(p Pair) (status string, current bool, invertedClasses, weightedInvertedClasses int) {
	if !p.Inverted {
		return p.Status, false, 0, 0
	}
	released := make(map[string]bool, len(p.ReleasedModels))
	for _, model := range p.ReleasedModels {
		released[domain.NormalizeModelName(model)] = true
	}
	rawInvertedModels := map[string]bool{}
	for _, class := range p.Classes {
		model := domain.NormalizeModelName(class.Model)
		hitCurrent := class.Status == modelsdev.StatusInverted
		hitWeighted := class.WeightedStatus == modelsdev.StatusInverted
		if !hitCurrent && !hitWeighted {
			continue
		}
		rawInvertedModels[model] = true
		if released[model] {
			continue
		}
		if hitCurrent {
			invertedClasses++
		}
		if hitWeighted {
			weightedInvertedClasses++
		}
	}
	suppressed := false
	if len(rawInvertedModels) > 0 {
		suppressed = true
		for model := range rawInvertedModels {
			if !released[model] {
				suppressed = false
				break
			}
		}
	} else if len(p.ReleasedModels) > 0 {
		// 无逐价类倒挂（仅测算毛利为负）且该 pair 存在已释放模型。
		suppressed = true
	}
	if suppressed {
		return StatusReleased, false, 0, 0
	}
	return StatusInverted, true, invertedClasses, weightedInvertedClasses
}

// buildClass 把 standard-check 的价类结果换算为下游口径：
// 下游每百万收入 = S × r_d；毛利/百万 = S × r_d − 折后上游价；安全垫（倍率）= r_d − E_u；
// 任一标准价存在时给出收入（真实 0 也输出 "0"），缺失时保持 null 并沿用原因码。
func buildClass(model string, ac modelsdev.BenchmarkClass, rd *big.Rat, rdText string) PairClass {
	c := PairClass{
		Model:                        model,
		Class:                        ac.Class,
		StandardPrice:                cloneStr(ac.StandardPrice),
		UpstreamCurrent:              cloneStr(ac.UpstreamCurrent),
		UpstreamWeighted:             cloneStr(ac.UpstreamWeighted),
		DiscountedCurrent:            cloneStr(ac.DiscountedCurrent),
		DiscountedWeighted:           cloneStr(ac.DiscountedWeighted),
		EquivalentMultiplier:         cloneStr(ac.EquivalentMultiplier),
		WeightedEquivalentMultiplier: cloneStr(ac.WeightedEquivalentMultiplier),
		DownstreamBillingRate:        rdText,
		Status:                       modelsdev.StatusUnavailable,
		WeightedStatus:               modelsdev.StatusUnavailable,
	}
	stdRat, stdOK := parseRat(ac.StandardPrice)
	if stdOK {
		rev := mulRat(stdRat, rd)
		c.DownstreamRevenuePerMillion = ratPtr(rev)
		c.DownstreamWeightedRevenuePerMillion = ratPtr(rev)
	}
	// 当前档：E_u 与下游计费倍率 r_d 比较（> 倒挂，= 持平，< 未倒挂）。
	if comparableStatus(ac.Status) && ac.EquivalentMultiplier != nil {
		if eq, ok := parseRat(ac.EquivalentMultiplier); ok {
			c.Status = compareToRate(eq, rd)
			c.MarginMultiplier = ratPtr(subRat(rd, eq))
			if disc, ok := parseRat(ac.DiscountedCurrent); ok && stdOK {
				c.MarginPerMillion = ratPtr(subRat(mulRat(stdRat, rd), disc))
			}
			if c.Status == modelsdev.StatusInverted {
				c.Reason = ReasonUpstreamCostAboveDownstreamRate
			}
		}
	}
	if c.Status == modelsdev.StatusUnavailable {
		c.Reason = ac.Reason
		if c.Reason == "" {
			c.Reason = modelsdev.ReasonStandardNotFound
		}
	}
	// 加权口径：E_w 与 r_d 同样比较。
	if comparableStatus(ac.WeightedStatus) && ac.WeightedEquivalentMultiplier != nil {
		if weq, ok := parseRat(ac.WeightedEquivalentMultiplier); ok {
			c.WeightedStatus = compareToRate(weq, rd)
			c.WeightedMarginMultiplier = ratPtr(subRat(rd, weq))
			if disc, ok := parseRat(ac.DiscountedWeighted); ok && stdOK {
				c.WeightedMarginPerMillion = ratPtr(subRat(mulRat(stdRat, rd), disc))
			}
			if c.WeightedStatus == modelsdev.StatusInverted {
				c.WeightedReason = ReasonWeightedUpstreamCostAboveDownstreamRate
			}
		}
	}
	if c.WeightedStatus == modelsdev.StatusUnavailable {
		c.WeightedReason = ac.WeightedReason
		if c.WeightedReason == "" {
			c.WeightedReason = modelsdev.ReasonWeightedMissing
		}
	}
	return c
}

func comparableStatus(status string) bool {
	switch status {
	case modelsdev.StatusBelow, modelsdev.StatusEqual, modelsdev.StatusInverted:
		return true
	}
	return false
}

func compareToRate(eq, rd *big.Rat) string {
	switch eq.Cmp(rd) {
	case 1:
		return modelsdev.StatusInverted
	case 0:
		return modelsdev.StatusEqual
	default:
		return modelsdev.StatusBelow
	}
}

// verifiedWindowAmounts 只合计有实际已对账流量的已核验 pair。price 已核验但本窗口
// 零流量的 pair 没有窗口样本，既不计金额，也不把其它有流量 pair 的合计拖成未知；
// 有流量但收入未知时 revenue/margin 仍保持 nil（不把未知当 0）。
func verifiedWindowAmounts(pairs []Pair) (actual, revenue, margin, pct *string) {
	cost, rev := new(big.Rat), new(big.Rat)
	active, revenueKnown := 0, true
	for i := range pairs {
		p := &pairs[i]
		if p.TrafficRows == 0 {
			continue
		}
		active++
		if r, ok := parseRat(p.ActualCostUSD); ok {
			cost.Add(cost, r)
		}
		r, ok := parseRat(p.DownstreamRevenueUSD)
		if !ok {
			revenueKnown = false
			continue
		}
		rev.Add(rev, r)
	}
	if active == 0 {
		return nil, nil, nil, nil
	}
	actual = ratPtr(cost)
	if !revenueKnown {
		return actual, nil, nil, nil
	}
	m := subRat(rev, cost)
	return actual, ratPtr(rev), ratPtr(m), ratPtr(percentOf(m, rev))
}

// rollupKeys 生成 keys（按 id 升序）；金额只按有实际窗口流量的已核验 pair 加总。
func (b *builder) rollupKeys(pairs []Pair) []KeyView {
	out := make([]KeyView, 0, len(b.keys))
	for _, km := range b.keys {
		kv := KeyView{
			ID: km.policy.ID, Name: km.policy.Name, Prefix: km.policy.Prefix, Enabled: km.policy.Enabled,
			MaxRate: cloneStr(km.maxRateText), MinRate: cloneStr(km.minRateText),
			BillingRate: strPtr(km.rdText), BillingSource: BillingSourceMaxCap, BillingLabel: km.billingLabel,
			Scope: km.scope, ScopeLabel: km.scopeLabel, SourcesSummary: km.sourcesSummary,
			VisibleModelCount: len(km.visibleModels), VisibleModels: append([]string{}, km.visibleModels...),
			EligibleTokenIDs: append([]int64{}, km.eligibleTokenIDs...), EligibleTokenModels: map[string][]string{},
		}
		for tid, models := range km.eligibleTokenModels {
			kv.EligibleTokenModels[tid] = append([]string{}, models...)
		}
		verified := make([]Pair, 0)
		for _, p := range pairs {
			if p.DownstreamKeyID != km.policy.ID {
				continue
			}
			kv.Pairs++
			if p.Evidence == EvidencePriced {
				kv.VerifiedPairs++
				verified = append(verified, p)
			} else {
				kv.UnverifiedPairs++
			}
			if p.Inverted {
				kv.InvertedPairs++
			}
			if p.CurrentInverted {
				kv.CurrentInvertedPairs++
			}
			if p.CurrentStatus == StatusReleased {
				kv.CurrentReleasedPairs++
			}
			kv.CurrentInvertedClasses += p.CurrentInvertedClasses
			kv.CurrentWeightedInvertedClasses += p.CurrentWeightedInvertedClasses
			if p.WeightedInverted {
				kv.WeightedInvertedPairs++
			}
			if p.ZeroHeadroom {
				kv.ZeroHeadroomPairs++
			}
			kv.ComparableClasses += p.ComparableClasses
			kv.InvertedClasses += p.InvertedClasses
			kv.WeightedInvertedClasses += p.WeightedInvertedClasses
			kv.TrafficRows += p.TrafficRows
		}
		if len(verified) > 0 {
			kv.ActualCostUSD, kv.DownstreamRevenueUSD, kv.ModeledMarginUSD, kv.ModeledMarginPct = verifiedWindowAmounts(verified)
			// 保持原快照口径：仅有已核验 pair、本窗口无任何已对账行时，实报合计为真实 "0"。
			if kv.TrafficRows == 0 {
				kv.ActualCostUSD = strPtr("0")
			}
		}
		out = append(out, kv)
	}
	return out
}

// collectExcluded 列出未进入任何可用映射的上游 Key 与主因。
// 主因优先级：disabled > rate_unknown > rate_above_caps > no_visible_model。
// rate_above_caps = 能触达该 Key 的可用下游窗口全部拒绝其倍率（没有可用下游 Key 时同样归此，
// 与契约「整体无可用下游 Key 且被所有窗口拒绝」一致）；能被某窗口接受倍率却仍未映射 → no_visible_model。
func (b *builder) collectExcluded(pairs []Pair) ([]Excluded, map[string]int) {
	eligible := map[int64]bool{}
	for _, p := range pairs {
		eligible[p.UpstreamTokenID] = true
	}
	excluded := make([]Excluded, 0, len(b.tokens))
	byReason := map[string]int{}
	for _, ts := range b.tokens {
		if eligible[ts.id] {
			continue
		}
		reason := b.exclusionReason(ts)
		byReason[reason]++
		excluded = append(excluded, Excluded{
			TokenID: ts.id, TokenName: ts.facts.Token.Name,
			SiteName: ts.source.SiteName, AccountName: ts.source.AccountName,
			Rate: cloneStr(ts.rateText), RateSource: ts.rateSource, Enabled: ts.enabled, Reason: reason,
		})
	}
	sort.SliceStable(excluded, func(i, j int) bool { return excluded[i].TokenID < excluded[j].TokenID })
	return excluded, byReason
}

func (b *builder) exclusionReason(ts *tokenState) string {
	if !ts.enabled {
		return ReasonDisabled
	}
	if ts.rate == nil || ts.rateRat == nil || ts.rateRat.Sign() <= 0 {
		return ReasonRateUnknown
	}
	reaching, active := 0, 0
	for _, km := range b.keys {
		if !km.active {
			continue
		}
		active++
		if !km.sources.Allows(ts.source) {
			continue
		}
		reaching++
		if km.rateAccepts(ts) {
			// 倍率能被某可用窗口接受，却没有任何可见模型/渠道可映射。
			return ReasonNoVisibleModel
		}
	}
	if reaching > 0 || active == 0 {
		return ReasonRateAboveCaps
	}
	return ReasonNoVisibleModel
}

// summarize 计算窗口全量 summary（同快照口径）。
func (b *builder) summarize(pairs []Pair, keys []KeyView, excluded []Excluded, byReason map[string]int) Summary {
	s := Summary{
		UpstreamKeysTotal:    len(b.tokens),
		DownstreamKeysTotal:  len(keys),
		Pairs:                len(pairs),
		AuditRows:            len(b.benchmark.Rows),
		ExcludedUpstreamKeys: len(excluded),
		ExcludedByReason:     byReason,
	}
	if s.ExcludedByReason == nil {
		s.ExcludedByReason = map[string]int{}
	}
	eligibleTokens := map[int64]bool{}
	pairEligible := map[int64]map[string]bool{}
	verifiedAll := make([]Pair, 0)
	for _, p := range pairs {
		eligibleTokens[p.UpstreamTokenID] = true
		if pairEligible[p.UpstreamTokenID] == nil {
			pairEligible[p.UpstreamTokenID] = map[string]bool{}
		}
		for _, m := range p.EligibleModels {
			pairEligible[p.UpstreamTokenID][m] = true
		}
		s.TrafficRows += p.TrafficRows
		s.ComparableClasses += p.ComparableClasses
		s.UnavailableClasses += p.UnavailableClasses
		s.InvertedClasses += p.InvertedClasses
		s.WeightedInvertedClasses += p.WeightedInvertedClasses
		if p.Evidence == EvidencePriced {
			s.VerifiedPairs++
			verifiedAll = append(verifiedAll, p)
			if p.ZeroHeadroom {
				s.ZeroHeadroomVerifiedPairs++
			}
		} else {
			s.UnverifiedPairs++
		}
		if p.Inverted {
			s.InvertedPairs++
		}
		if p.CurrentInverted {
			s.CurrentInvertedPairs++
		}
		if p.CurrentStatus == StatusReleased {
			s.CurrentReleasedPairs++
		}
		s.CurrentInvertedClasses += p.CurrentInvertedClasses
		s.CurrentWeightedInvertedClasses += p.CurrentWeightedInvertedClasses
		if p.WeightedInverted {
			s.WeightedInvertedPairs++
		}
		if p.ZeroHeadroom {
			s.ZeroHeadroomPairs++
		}
	}
	s.EligibleUpstreamKeys = len(eligibleTokens)
	for _, row := range b.benchmark.Rows {
		if models := pairEligible[row.TokenID]; models != nil && models[row.Model] {
			s.MappedAuditRows++
		}
	}
	s.UnattributedAuditRows = s.AuditRows - s.MappedAuditRows

	// 有实际流量的已核验 pair 才参与窗口合计；零流量已核验 pair 不贡献也不拖成未知。
	// 有流量但收入未知时，summary 四项金额继续保持全 null（与原未知口径一致）。
	actual, revenue, margin, pct := verifiedWindowAmounts(verifiedAll)
	if revenue != nil {
		s.ActualCostUSD, s.DownstreamRevenueUSD, s.ModeledMarginUSD, s.ModeledMarginPct = actual, revenue, margin, pct
	}
	return s
}
