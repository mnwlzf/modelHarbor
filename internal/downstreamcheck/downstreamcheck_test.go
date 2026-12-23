package downstreamcheck

import (
	"encoding/json"
	"math/big"
	"regexp"
	"strings"
	"testing"
	"time"

	"modelharbor/internal/catalog"
	"modelharbor/internal/domain"
	"modelharbor/internal/modelsdev"
)

// ----------------------------- 测试夹具 -----------------------------

func sp(s string) *string   { return &s }
func pf(v float64) *float64 { return &v }

type channelSpec struct {
	tokenID int64
	enabled bool
}

func ch(tokenID int64, enabled bool) channelSpec {
	return channelSpec{tokenID: tokenID, enabled: enabled}
}

// fx 构造最小但自洽的目录事实 + 下游 Key 策略 + 账本聚合 + 标准价锚点。
type fx struct {
	t          *testing.T
	facts      *catalog.Facts
	keys       []domain.KeyPolicy
	upstreams  []domain.PricingUpstream
	downstream []domain.PricingDownstreamLane
	bench      []modelsdev.BenchmarkRow
	now        time.Time
	loc        *time.Location
}

func newFX() *fx {
	loc, err := time.LoadLocation("Asia/Shanghai")
	if err != nil {
		panic(err)
	}
	return &fx{
		t:   nil,
		now: time.Date(2026, 12, 21, 12, 0, 0, 0, loc),
		loc: loc,
		facts: &catalog.Facts{
			Tokens:          map[int64]catalog.TokenFacts{},
			Accounts:        map[int64]domain.Account{},
			TokenModels:     map[int64]map[string]domain.TokenModel{},
			TokenSettings:   map[int64]domain.TokenGatewaySettings{},
			ProtocolSupport: map[catalog.EvidenceKey]bool{},
		},
	}
}

func (f *fx) site(id int64, name string, enabled bool) {
	f.facts.Sites = append(f.facts.Sites, domain.Site{ID: id, Name: name, Enabled: enabled})
}

func (f *fx) account(id, siteID int64, name string, enabled bool) {
	f.facts.Accounts[id] = domain.Account{ID: id, SiteID: siteID, Name: name, Enabled: enabled}
}

// token 添加一把上游 Key；site/account 启停从已添加事实推导（与 catalog.build 一致）。
func (f *fx) token(id, siteID, accountID int64, name string, enabled, hasCred bool, rate *float64, source string) {
	var siteName, accountName string
	siteEnabled := false
	for _, s := range f.facts.Sites {
		if s.ID == siteID {
			siteName, siteEnabled = s.Name, s.Enabled
		}
	}
	acct, ok := f.facts.Accounts[accountID]
	accountEnabled := ok && acct.Enabled
	if ok {
		accountName = acct.Name
	}
	f.facts.Tokens[id] = catalog.TokenFacts{
		Token: domain.UpstreamToken{
			ID: id, AccountID: accountID, SiteID: siteID, Name: name,
			SiteName: siteName, AccountName: accountName, Enabled: enabled,
		},
		SiteEnabled: siteEnabled, AccountEnabled: accountEnabled, HasCredential: hasCred,
		WindowRate: rate, WindowRateSource: source,
	}
	f.facts.TokenIDs = append(f.facts.TokenIDs, id)
}

func (f *fx) route(name string, enabled bool, channels ...channelSpec) {
	r := domain.Route{Name: name, Enabled: enabled}
	for _, c := range channels {
		r.Channels = append(r.Channels, domain.RouteChannel{TokenID: c.tokenID, Enabled: c.enabled})
	}
	f.facts.Routes = append(f.facts.Routes, r)
}

func (f *fx) key(p domain.KeyPolicy) {
	if p.Name == "" {
		p.Name = "key"
	}
	if p.Prefix == "" {
		p.Prefix = "sk-test"
	}
	f.keys = append(f.keys, p)
}

// lane 添加一条「模型 × 上游 Key」窗口聚合（PricingReport.Upstreams 的一行）。
// 下游倒挂的窗口测算另走 laneFor；历史单下游 Key 用例默认归属到 Key #1。
func (f *fx) lane(model string, tokenID int64, rows int, actual string, usage [4]int64) {
	f.laneFor(1, model, tokenID, rows, actual, usage)
}

// laneFor 添加一条按实际下游 Key 归属的已对账流量聚合。
func (f *fx) laneFor(keyID int64, model string, tokenID int64, rows int, actual string, usage [4]int64) {
	u := domain.PricingUpstream{Model: model, TokenID: tokenID, Rows: rows, UsageTokens: usage}
	if actual != "" {
		u.ActualCostUSD = sp(actual)
	}
	f.upstreams = append(f.upstreams, u)
	downstream := domain.PricingDownstreamLane{
		KeyID: keyID, Model: model, TokenID: tokenID, Rows: rows, UsageTokens: usage,
	}
	if actual != "" {
		downstream.ActualCostUSD = sp(actual)
	}
	f.downstream = append(f.downstream, downstream)
}

// benchRow 添加一条 matched 的 standard-check 行；StandardRef 的标准价从各类 StandardPrice 推导。
func (f *fx) benchRow(model string, tokenID int64, classes ...modelsdev.BenchmarkClass) {
	std := &modelsdev.StandardRef{CanonicalID: "test/" + model, Name: model, OfficialProvider: "test", OfficialModelID: model}
	for _, c := range classes {
		switch c.Class {
		case "input":
			std.InputUSD = c.StandardPrice
		case "output":
			std.OutputUSD = c.StandardPrice
		case "cacheRead":
			std.CacheReadUSD = c.StandardPrice
		case "cacheCreation":
			std.CacheWriteUSD = c.StandardPrice
		}
	}
	f.bench = append(f.bench, modelsdev.BenchmarkRow{
		Model: model, TokenID: tokenID, MatchStatus: "matched", Standard: std, Classes: classes,
	})
}

// benchRowNoStandard 添加一条 matched 但无 StandardRef 的异常行（仅用于防御性测试）。
func (f *fx) benchRowNoStandard(model string, tokenID int64, classes ...modelsdev.BenchmarkClass) {
	f.bench = append(f.bench, modelsdev.BenchmarkRow{Model: model, TokenID: tokenID, MatchStatus: "not_found", Classes: classes})
}

// comparableBench 构造当前档与加权档都可比的 benchmark 价类（相对标准价均 below）。
func comparableBench(name, std, upstream, discounted, eq, weightedUpstream, weightedDiscounted, weightedEq string) modelsdev.BenchmarkClass {
	return modelsdev.BenchmarkClass{
		Class: name, StandardPrice: sp(std), UpstreamCurrent: sp(upstream), UpstreamWeighted: sp(weightedUpstream),
		DiscountedCurrent: sp(discounted), DiscountedWeighted: sp(weightedDiscounted),
		EquivalentMultiplier: sp(eq), WeightedEquivalentMultiplier: sp(weightedEq),
		Status: modelsdev.StatusBelow, WeightedStatus: modelsdev.StatusBelow,
	}
}

// unavailableBench 构造不可比价类（标准价可选；原因码沿用 standard-check）。
func unavailableBench(name string, std *string, reason, weightedReason string) modelsdev.BenchmarkClass {
	return modelsdev.BenchmarkClass{
		Class: name, StandardPrice: std, Status: modelsdev.StatusUnavailable, Reason: reason,
		WeightedStatus: modelsdev.StatusUnavailable, WeightedReason: weightedReason,
	}
}

func (f *fx) run() Report {
	f.t.Helper()
	out, err := Build(f.input(domain.PricingWindow{Start: "2026-12-15", End: "2026-12-21", Days: 7, TimeZone: "Asia/Shanghai"}))
	if err != nil {
		f.t.Fatalf("Build: %v", err)
	}
	return out
}

func (f *fx) input(window domain.PricingWindow) Input {
	return Input{
		Facts: f.facts, Keys: f.keys,
		Report:    domain.PricingReport{Window: window, Upstreams: f.upstreams, DownstreamLanes: f.downstream},
		Benchmark: modelsdev.BenchmarkReport{Rows: f.bench},
		Now:       f.now, Location: f.loc,
	}
}

func pairByID(t *testing.T, r Report, id string) Pair {
	t.Helper()
	for _, p := range r.Pairs {
		if p.ID == id {
			return p
		}
	}
	t.Fatalf("pair %q missing; pairs=%v", id, pairIDs(r))
	return Pair{}
}

func pairIDs(r Report) []string {
	out := make([]string, 0, len(r.Pairs))
	for _, p := range r.Pairs {
		out = append(out, p.ID)
	}
	return out
}

func keyByID(t *testing.T, r Report, id int64) KeyView {
	t.Helper()
	for _, k := range r.Keys {
		if k.ID == id {
			return k
		}
	}
	t.Fatalf("key %d missing", id)
	return KeyView{}
}

func classOf(t *testing.T, p Pair, model, class string) PairClass {
	t.Helper()
	for _, c := range p.Classes {
		if c.Model == model && c.Class == class {
			return c
		}
	}
	t.Fatalf("class %s/%s missing in pair %s", model, class, p.ID)
	return PairClass{}
}

func strVal(p *string) string {
	if p == nil {
		return "<nil>"
	}
	return *p
}

func wantStr(t *testing.T, label string, got *string, want string) {
	t.Helper()
	if got == nil || *got != want {
		t.Errorf("%s = %s, want %q", label, strVal(got), want)
	}
}

func wantNil(t *testing.T, label string, got *string) {
	t.Helper()
	if got != nil {
		t.Errorf("%s = %q, want null", label, *got)
	}
}

// ----------------------------- 映射规则 -----------------------------

// TestMappingRules 覆盖：来源范围（站点 ID / 来源名称规则）、模型范围（scope allow+exclude、
// 旧 models 回退）、未知倍率、超上限、超下限、停用（站点/无凭证）、无可见模型（scope 排除/
// 渠道停用/路由停用/无触达窗口）、下游 Key 停用/吊销/到期/到期边界，以及排序与排除主因优先级。
func TestMappingRules(t *testing.T) {
	f := newFX()
	f.t = t
	f.site(1, "alpha", true)
	f.site(2, "beta", true)
	f.site(3, "gamma", false)
	f.account(1, 1, "a1", true)
	f.account(2, 2, "a2", true)
	f.account(3, 3, "a3", true)
	f.token(1, 1, 1, "good", true, true, pf(0.1), "snapshot")
	f.token(2, 1, 1, "nocred", true, false, pf(0.1), "snapshot")
	f.token(3, 1, 1, "unknown-rate", true, true, nil, "unknown")
	f.token(4, 1, 1, "too-high", true, true, pf(0.5), "snapshot")
	f.token(5, 2, 2, "beta-key", true, true, pf(0.05), "snapshot")
	f.token(6, 3, 3, "site-disabled", true, true, pf(0.05), "snapshot")
	f.token(8, 1, 1, "only-other", true, true, pf(0.1), "snapshot")
	f.token(9, 2, 2, "route-off", true, true, pf(0.1), "snapshot")

	f.route("gpt-a", true, ch(1, true), ch(2, true), ch(3, true), ch(4, true), ch(5, true), ch(6, true))
	f.route("claude-b", true, ch(1, true), ch(5, true))
	f.route("gpt-image-x", true, ch(1, true))
	f.route("gpt-off", true, ch(1, false)) // 渠道停用：不算服务
	f.route("other-model", true, ch(8, true))
	f.route("off-route", false, ch(9, true)) // 路由停用：不算服务

	// k1：仅站点 1；scope 允许 gpt-*、排除 gpt-image-*；倍率窗口 [0.05, 0.14]。
	f.key(domain.KeyPolicy{ID: 1, Name: "cap-014", Prefix: "sk-k1", Enabled: true, SiteIDs: []int64{1}, MaxRate: pf(0.14), MinRate: pf(0.05),
		Scope: &domain.ModelScope{Mode: "allow", Allow: []string{"gpt-*"}, Exclude: []string{"gpt-image-*"}}})
	// k2：不设站点，来源名称规则只允许 token 名 beta-*；maxRate 0.2。
	f.key(domain.KeyPolicy{ID: 2, Enabled: true, SourceRules: domain.SourceRules{Token: []string{"beta-*"}}, MaxRate: pf(0.2)})
	// k3：站点 1，窗口 [0.12, 0.2] → 站点 1 上无任何合格倍率（0.1 低于下限、0.5 高于上限）。
	f.key(domain.KeyPolicy{ID: 3, Enabled: true, SiteIDs: []int64{1}, MaxRate: pf(0.2), MinRate: pf(0.12)})
	// k4/k5/k6/k8：停用 / 吊销 / 已过期 / 正好到期（ExpiresAt == now）→ 不参与映射，但 keys 仍列出。
	f.key(domain.KeyPolicy{ID: 4, Enabled: false, SiteIDs: []int64{1}, MaxRate: pf(0.1)})
	f.key(domain.KeyPolicy{ID: 5, Enabled: true, Revoked: true, SiteIDs: []int64{1}, MaxRate: pf(0.1)})
	expired := f.now.Add(-time.Minute)
	f.key(domain.KeyPolicy{ID: 6, Enabled: true, ExpiresAt: &expired, SiteIDs: []int64{1}, MaxRate: pf(0.1)})
	// k7：旧版 models 精确名单（无 scope）→ 只允许 claude-b；maxRate 0.2。
	f.key(domain.KeyPolicy{ID: 7, Enabled: true, SiteIDs: []int64{1}, MaxRate: pf(0.2), Models: []string{"claude-b"}})
	atBoundary := f.now
	f.key(domain.KeyPolicy{ID: 8, Enabled: true, ExpiresAt: &atBoundary, SiteIDs: []int64{1}, MaxRate: pf(0.1)})
	// k9：未来到期 → 仍参与映射；站点 1、maxRate 0.2、只允许 gpt-a 与 claude-b（other-model 不在其范围，
	// 因此 token 8 只被 k1 接受倍率却无可见模型 → 仍归 no_visible_model）。
	future := f.now.Add(time.Hour)
	f.key(domain.KeyPolicy{ID: 9, Enabled: true, ExpiresAt: &future, SiteIDs: []int64{1}, MaxRate: pf(0.2),
		Scope: &domain.ModelScope{Mode: "allow", Allow: []string{"gpt-a", "claude-b"}}})

	r := f.run()

	// --- 排序：keys 按 id；pairs 按 (downstreamKeyId, upstreamTokenId)；excluded 按 tokenId。
	if len(r.Keys) != 9 {
		t.Fatalf("keys = %d, want 9", len(r.Keys))
	}
	for i, k := range r.Keys {
		if k.ID != int64(i+1) {
			t.Errorf("keys[%d].id = %d, want %d", i, k.ID, i+1)
		}
	}
	wantPairs := []string{"1|1", "5|2", "1|7", "1|9"}
	if got := pairIDs(r); strings.Join(got, ",") != strings.Join(wantPairs, ",") {
		t.Fatalf("pairs = %v, want %v", got, wantPairs)
	}
	var excludedIDs []int64
	for _, e := range r.Excluded {
		excludedIDs = append(excludedIDs, e.TokenID)
	}
	if got, want := int64sText(excludedIDs), "2,3,4,6,8,9"; got != want {
		t.Fatalf("excluded tokenIds = %s, want %s", got, want)
	}

	// --- k1：只映射 token 1；可见模型只有 gpt-a（排除 gpt-image-*；渠道停用的 gpt-off 不算）。
	k1 := keyByID(t, r, 1)
	if k1.VisibleModelCount != 1 || strings.Join(k1.VisibleModels, ",") != "gpt-a" {
		t.Errorf("k1 visible = %d/%v, want [gpt-a]", k1.VisibleModelCount, k1.VisibleModels)
	}
	if len(k1.EligibleTokenIDs) != 1 || k1.EligibleTokenIDs[0] != 1 || strings.Join(k1.EligibleTokenModels["1"], ",") != "gpt-a" {
		t.Errorf("k1 eligible = %v / %v, want [1] -> [gpt-a]", k1.EligibleTokenIDs, k1.EligibleTokenModels)
	}
	if k1.MaxRate == nil || *k1.MaxRate != "0.14" || k1.MinRate == nil || *k1.MinRate != "0.05" {
		t.Errorf("k1 rates = max %v min %v", k1.MaxRate, k1.MinRate)
	}
	wantStr(t, "k1.billingRate", k1.BillingRate, "0.14")
	if k1.BillingSource != BillingSourceMaxCap || k1.BillingLabel != "官方标准价 × 0.14" {
		t.Errorf("k1 billing = %s / %s", k1.BillingSource, k1.BillingLabel)
	}
	if k1.Scope.Mode != "allow" || strings.Join(k1.Scope.Allow, ",") != "gpt-*" || strings.Join(k1.Scope.Exclude, ",") != "gpt-image-*" {
		t.Errorf("k1 scope = %+v", k1.Scope)
	}
	if k1.ScopeLabel != "允许 gpt-* · 排除 gpt-image-*" {
		t.Errorf("k1 scopeLabel = %q", k1.ScopeLabel)
	}
	if k1.SourcesSummary != (SourcesSummary{Sites: 1, Accounts: 1, Tokens: 5}) {
		t.Errorf("k1 sourcesSummary = %+v, want {1 1 5}", k1.SourcesSummary)
	}

	// --- k2：来源名称规则 beta-* 只命中 token 5；全部模型范围内可见 claude-b 与 gpt-a。
	k2 := keyByID(t, r, 2)
	if strings.Join(k2.VisibleModels, ",") != "claude-b,gpt-a" || len(k2.EligibleTokenIDs) != 1 || k2.EligibleTokenIDs[0] != 5 {
		t.Errorf("k2 visible/eligible = %v / %v", k2.VisibleModels, k2.EligibleTokenIDs)
	}
	if strings.Join(k2.EligibleTokenModels["5"], ",") != "claude-b,gpt-a" {
		t.Errorf("k2 eligibleTokenModels[5] = %v", k2.EligibleTokenModels["5"])
	}
	if k2.SourcesSummary != (SourcesSummary{Sites: 1, Accounts: 1, Tokens: 1}) {
		t.Errorf("k2 sourcesSummary = %+v, want {1 1 1}", k2.SourcesSummary)
	}
	if k2.Scope.Mode != "all" || k2.ScopeLabel != "全部模型" || k2.Scope.Allow != nil || k2.Scope.Exclude != nil {
		t.Errorf("k2 scope = %+v label=%q", k2.Scope, k2.ScopeLabel)
	}

	// --- k3：倍率窗口内无合格上游 → 0 对、无可见模型。
	k3 := keyByID(t, r, 3)
	if k3.Pairs != 0 || k3.VisibleModelCount != 0 || len(k3.EligibleTokenIDs) != 0 || len(k3.EligibleTokenModels) != 0 {
		t.Errorf("k3 should be empty: pairs=%d visible=%v eligible=%v", k3.Pairs, k3.VisibleModels, k3.EligibleTokenIDs)
	}
	if k3.VisibleModels == nil || k3.EligibleTokenIDs == nil || k3.EligibleTokenModels == nil {
		t.Errorf("k3 empty collections must be []/{}, not nil: %+v", k3)
	}

	// --- 停用/吊销/到期：keys 仍列出，但映射为 0。
	for _, id := range []int64{4, 5, 6, 8} {
		k := keyByID(t, r, id)
		if k.Pairs != 0 || k.VisibleModelCount != 0 || len(k.EligibleTokenIDs) != 0 {
			t.Errorf("inactive key %d must have no mapping: pairs=%d visible=%v eligible=%v", id, k.Pairs, k.VisibleModels, k.EligibleTokenIDs)
		}
		if k.VisibleModels == nil || k.EligibleTokenIDs == nil || k.EligibleTokenModels == nil {
			t.Errorf("inactive key %d collections must be []/{}, not nil", id)
		}
	}
	if keyByID(t, r, 4).Enabled {
		t.Error("key 4 enabled should stay false")
	}
	if !keyByID(t, r, 5).Enabled {
		t.Error("key 5 raw enabled flag should stay true (revoked keys still listed)")
	}

	// --- k7（旧 models 回退）：只允许 claude-b；仅 token 1 能服务可见模型 claude-b。
	k7 := keyByID(t, r, 7)
	if strings.Join(k7.VisibleModels, ",") != "claude-b" || len(k7.EligibleTokenIDs) != 1 || k7.EligibleTokenIDs[0] != 1 {
		t.Errorf("k7 visible/eligible = %v / %v", k7.VisibleModels, k7.EligibleTokenIDs)
	}
	if k7.Scope.Mode != "allow" || strings.Join(k7.Scope.Allow, ",") != "claude-b" || k7.ScopeLabel != "允许 claude-b" {
		t.Errorf("k7 scope = %+v label=%q", k7.Scope, k7.ScopeLabel)
	}

	// --- k9（未来到期）：站点 1、scope 允许 gpt-* 与 claude-b → 可见 gpt-a、claude-b；gpt-image-x 被排除；
	// other-model 不在范围 → 只映射 token 1，token 8 无可见模型。
	k9 := keyByID(t, r, 9)
	if strings.Join(k9.VisibleModels, ",") != "claude-b,gpt-a" {
		t.Errorf("k9 visible = %v", k9.VisibleModels)
	}
	if got := int64sText(k9.EligibleTokenIDs); got != "1" {
		t.Errorf("k9 eligibleTokenIds = %s, want 1", got)
	}
	if strings.Join(k9.EligibleTokenModels["1"], ",") != "claude-b,gpt-a" {
		t.Errorf("k9 eligibleTokenModels[1] = %v", k9.EligibleTokenModels["1"])
	}
	if k9.ScopeLabel != "允许 gpt-a、claude-b" {
		t.Errorf("k9 scopeLabel = %q", k9.ScopeLabel)
	}

	// --- pair 1|1：无对账行 → unverified、nominalHeadroom = 0.14 − 0.10 = 0.04；不补金额。
	p11 := pairByID(t, r, "1|1")
	if p11.UpstreamTokenID != 1 || p11.DownstreamKeyID != 1 || p11.Status != StatusUnverified || p11.Evidence != EvidenceNone || p11.Inverted || p11.WeightedInverted || p11.ZeroHeadroom {
		t.Errorf("pair 1|1 = %+v", p11)
	}
	if strings.Join(p11.EligibleModels, ",") != "gpt-a" || len(p11.PricedModels) != 0 || strings.Join(p11.UnpricedModels, ",") != "gpt-a" {
		t.Errorf("pair 1|1 models = eligible %v priced %v unpriced %v", p11.EligibleModels, p11.PricedModels, p11.UnpricedModels)
	}
	if p11.Classes == nil || len(p11.Classes) != 0 {
		t.Errorf("pair 1|1 classes = %v, want []", p11.Classes)
	}
	wantStr(t, "pair 1|1 nominalHeadroom", p11.NominalHeadroom, "0.04")
	wantNil(t, "pair 1|1 minHeadroom", p11.MinHeadroom)
	wantNil(t, "pair 1|1 worstEquivalent", p11.WorstEquivalent)
	wantNil(t, "pair 1|1 maxEquivalent", p11.MaxEquivalent)
	wantNil(t, "pair 1|1 actualCostUsd", p11.ActualCostUSD)
	wantNil(t, "pair 1|1 downstreamRevenueUsd", p11.DownstreamRevenueUSD)
	wantNil(t, "pair 1|1 modeledMarginUsd", p11.ModeledMarginUSD)
	wantNil(t, "pair 1|1 modeledMarginPct", p11.ModeledMarginPct)
	if p11.Upstream.TokenName != "good" || p11.Upstream.SiteName != "alpha" || p11.Upstream.AccountName != "a1" || p11.Upstream.SiteID != 1 || p11.Upstream.AccountID != 1 {
		t.Errorf("pair 1|1 upstream ref = %+v", p11.Upstream)
	}
	if strVal(p11.Upstream.Rate) != "0.1" || p11.Upstream.RateSource != "snapshot" {
		t.Errorf("pair 1|1 upstream rate = %s/%s", strVal(p11.Upstream.Rate), p11.Upstream.RateSource)
	}
	if p11.Downstream.KeyID != 1 || p11.Downstream.Name != "cap-014" || p11.Downstream.Prefix != "sk-k1" || strVal(p11.Downstream.MaxRate) != "0.14" || strVal(p11.Downstream.BillingRate) != "0.14" || p11.Downstream.BillingLabel != "官方标准价 × 0.14" {
		t.Errorf("pair 1|1 downstream ref = %+v", p11.Downstream)
	}
	wantStr(t, "pair 5|2 nominalHeadroom", pairByID(t, r, "5|2").NominalHeadroom, "0.15")
	wantStr(t, "pair 1|7 nominalHeadroom", pairByID(t, r, "1|7").NominalHeadroom, "0.1")
	wantStr(t, "pair 1|9 nominalHeadroom", pairByID(t, r, "1|9").NominalHeadroom, "0.1")

	// --- excluded：主因优先级 disabled > rate_unknown > rate_above_caps > no_visible_model。
	wantReasons := map[int64]string{
		2: ReasonDisabled,       // 无凭证
		3: ReasonRateUnknown,    // 未知倍率
		4: ReasonRateAboveCaps,  // 所有触达窗口都拒绝 0.5
		6: ReasonDisabled,       // 站点停用
		8: ReasonNoVisibleModel, // 倍率可被 k1 接受，但只服务 k1 范围外的 other-model
		9: ReasonNoVisibleModel, // 无任何可用窗口触达（路由停用且来源不匹配）
	}
	for _, e := range r.Excluded {
		if wantReasons[e.TokenID] != e.Reason {
			t.Errorf("excluded token %d reason = %s, want %s", e.TokenID, e.Reason, wantReasons[e.TokenID])
		}
	}
	ex2 := r.Excluded[0]
	if ex2.TokenID != 2 || ex2.TokenName != "nocred" || ex2.SiteName != "alpha" || ex2.AccountName != "a1" || ex2.Enabled || strVal(ex2.Rate) != "0.1" || ex2.RateSource != "snapshot" {
		t.Errorf("excluded token 2 = %+v", ex2)
	}
	// 未知倍率：rate=null、rateSource=unknown。
	var ex3 Excluded
	for _, e := range r.Excluded {
		if e.TokenID == 3 {
			ex3 = e
		}
	}
	if ex3.Rate != nil || ex3.RateSource != "unknown" || !ex3.Enabled || ex3.Reason != ReasonRateUnknown {
		t.Errorf("excluded token 3 = %+v", ex3)
	}

	// --- summary 计数（无对账数据 → 金额 null、审计行 0）。
	s := r.Summary
	if s.UpstreamKeysTotal != 8 || s.DownstreamKeysTotal != 9 || s.EligibleUpstreamKeys != 2 || s.Pairs != 4 ||
		s.VerifiedPairs != 0 || s.UnverifiedPairs != 4 || s.InvertedPairs != 0 || s.WeightedInvertedPairs != 0 ||
		s.ComparableClasses != 0 || s.UnavailableClasses != 0 || s.InvertedClasses != 0 || s.WeightedInvertedClasses != 0 ||
		s.ZeroHeadroomPairs != 0 || s.ZeroHeadroomVerifiedPairs != 0 ||
		s.AuditRows != 0 || s.MappedAuditRows != 0 || s.UnattributedAuditRows != 0 || s.TrafficRows != 0 ||
		s.ExcludedUpstreamKeys != 6 {
		t.Errorf("summary counts = %+v", s)
	}
	if s.ExcludedByReason[ReasonDisabled] != 2 || s.ExcludedByReason[ReasonRateUnknown] != 1 || s.ExcludedByReason[ReasonRateAboveCaps] != 1 || s.ExcludedByReason[ReasonNoVisibleModel] != 2 {
		t.Errorf("excludedByReason = %v", s.ExcludedByReason)
	}
	for label, v := range map[string]*string{"actualCostUsd": s.ActualCostUSD, "downstreamRevenueUsd": s.DownstreamRevenueUSD, "modeledMarginUsd": s.ModeledMarginUSD, "modeledMarginPct": s.ModeledMarginPct} {
		wantNil(t, "summary."+label, v)
	}
}

func int64sText(ids []int64) string {
	parts := make([]string, 0, len(ids))
	for _, id := range ids {
		parts = append(parts, big.NewInt(id).String())
	}
	return strings.Join(parts, ",")
}

// TestMappingDisabledSiteExcludesToken 验证站点/账号停用或上游 Key 停用都会归入 disabled（优先于其他原因）。
func TestMappingDisabledSiteExcludesToken(t *testing.T) {
	f := newFX()
	f.t = t
	f.site(1, "ok", true)
	f.site(2, "off-site", false)
	f.account(1, 1, "ok-acc", true)
	f.account(2, 2, "off-site-acc", true)
	f.account(3, 1, "off-acc", false)
	f.token(1, 2, 2, "site-off", true, true, pf(0.5), "snapshot") // 站点停用（即使倍率未知/超限也先归 disabled）
	f.token(2, 1, 3, "account-off", true, true, nil, "unknown")
	f.token(3, 1, 1, "token-off", false, true, pf(0.05), "snapshot")
	f.route("m", true, ch(1, true), ch(2, true), ch(3, true))
	f.key(domain.KeyPolicy{ID: 1, Enabled: true, MaxRate: pf(0.1)})

	r := f.run()
	if len(r.Excluded) != 3 || r.Summary.EligibleUpstreamKeys != 0 || r.Summary.Pairs != 0 {
		t.Fatalf("excluded=%d eligible=%d pairs=%d", len(r.Excluded), r.Summary.EligibleUpstreamKeys, r.Summary.Pairs)
	}
	for _, e := range r.Excluded {
		if e.Reason != ReasonDisabled || e.Enabled {
			t.Errorf("token %d reason=%s enabled=%v, want disabled/false", e.TokenID, e.Reason, e.Enabled)
		}
	}
	if r.Summary.ExcludedByReason[ReasonDisabled] != 3 {
		t.Errorf("excludedByReason = %v", r.Summary.ExcludedByReason)
	}
}

// ----------------------------- 倒挂判定 -----------------------------

// TestInversionClassification 覆盖：below / equal（持平）/ inverted（当前档、加权档）/
// unavailable 沿用原因码；标准价缺失或为 0 时收入保持 null 或真实 0、不除零；最大等效与安全垫。
func TestInversionClassification(t *testing.T) {
	f := newFX()
	f.t = t
	f.site(1, "s", true)
	f.account(1, 1, "a", true)
	f.token(1, 1, 1, "up", true, true, pf(0.06), "snapshot")
	f.route("m-below", true, ch(1, true))
	f.route("m-equal", true, ch(1, true))
	f.route("m-inverted", true, ch(1, true))
	f.route("m-weighted", true, ch(1, true))
	f.key(domain.KeyPolicy{ID: 1, Enabled: true, MaxRate: pf(0.14)}) // r_d = 0.14

	f.benchRow("m-below", 1,
		comparableBench("input", "2", "4", "0.24", "0.12", "3.99986544532849707", "0.239991926719709824", "0.119995963359854912"),
		comparableBench("output", "10", "15", "0.9", "0.09", "14.99743953360119751", "0.899846372016071851", "0.089984637201607185"),
		comparableBench("cacheRead", "0.1", "0.2", "0.012", "0.12", "0.199978495999485512", "0.011998709759969131", "0.119987097599691307"),
		unavailableBench("cacheCreation", sp("2.5"), modelsdev.ReasonUpstreamPriceMissing, modelsdev.ReasonWeightedMissing),
	)
	f.benchRow("m-equal", 1,
		comparableBench("input", "2", "4.666666666666666667", "0.28", "0.14", "4.666666666666666667", "0.28", "0.14"),
		unavailableBench("output", nil, modelsdev.ReasonStandardPriceMissing, modelsdev.ReasonStandardPriceMissing),
		unavailableBench("cacheRead", nil, modelsdev.ReasonStandardPriceMissing, modelsdev.ReasonStandardPriceMissing),
		unavailableBench("cacheCreation", nil, modelsdev.ReasonStandardPriceMissing, modelsdev.ReasonStandardPriceMissing),
	)
	// m-inverted：相对官方标准价仍 below（折后 2.1 < 标准 10），但等效倍率 0.21 > r_d 0.14 → 下游口径倒挂。
	f.benchRow("m-inverted", 1,
		unavailableBench("input", sp("10"), modelsdev.ReasonUpstreamPriceMissing, modelsdev.ReasonWeightedMissing),
		comparableBench("output", "10", "30", "2.1", "0.21", "31", "2.17", "0.217"),
		unavailableBench("cacheRead", nil, modelsdev.ReasonStandardPriceMissing, modelsdev.ReasonStandardPriceMissing),
		unavailableBench("cacheCreation", sp("0"), modelsdev.ReasonStandardPriceZero, modelsdev.ReasonStandardPriceZero),
	)
	// m-weighted：当前档 below，但加权等效 0.2 > 0.14 → 仅加权倒挂。
	f.benchRow("m-weighted", 1,
		comparableBench("input", "10", "1.666", "1.0", "0.1", "2", "2.0", "0.2"),
		comparableBench("output", "10", "2", "1.2", "0.12", "2.2", "1.3", "0.13"),
		unavailableBench("cacheRead", nil, modelsdev.ReasonStandardPriceMissing, modelsdev.ReasonStandardPriceMissing),
		unavailableBench("cacheCreation", nil, modelsdev.ReasonStandardPriceMissing, modelsdev.ReasonStandardPriceMissing),
	)

	r := f.run()
	if len(r.Pairs) != 1 {
		t.Fatalf("pairs = %v, want [1|1]", pairIDs(r))
	}
	p := r.Pairs[0]
	if p.ID != "1|1" || p.Status != StatusInverted || !p.Inverted || !p.WeightedInverted || p.Evidence != EvidencePriced {
		t.Errorf("pair = id %s status %s inverted=%v/%v evidence=%s", p.ID, p.Status, p.Inverted, p.WeightedInverted, p.Evidence)
	}
	if p.ComparableClasses != 7 || p.UnavailableClasses != 9 || p.WeightedComparableClasses != 7 || p.InvertedClasses != 1 || p.WeightedInvertedClasses != 2 {
		t.Errorf("pair class counts = comparable %d unavailable %d weightedComparable %d inverted %d weightedInverted %d, want 7/9/7/1/2",
			p.ComparableClasses, p.UnavailableClasses, p.WeightedComparableClasses, p.InvertedClasses, p.WeightedInvertedClasses)
	}
	if len(p.Classes) != 16 {
		t.Errorf("classes = %d, want 16", len(p.Classes))
	}
	// 最大等效取首次出现的最大值；worst = max(maxEquivalent, maxWeightedEquivalent)。
	wantStr(t, "maxEquivalent", p.MaxEquivalent, "0.21")
	wantStr(t, "maxEquivalentModel", p.MaxEquivalentModel, "m-inverted")
	wantStr(t, "maxEquivalentClass", p.MaxEquivalentClass, "output")
	wantStr(t, "maxWeightedEquivalent", p.MaxWeightedEquivalent, "0.217")
	wantStr(t, "maxWeightedEquivalentModel", p.MaxWeightedEquivalentModel, "m-inverted")
	wantStr(t, "maxWeightedEquivalentClass", p.MaxWeightedEquivalentClass, "output")
	wantStr(t, "worstEquivalent", p.WorstEquivalent, "0.217")
	wantStr(t, "minHeadroom", p.MinHeadroom, "-0.077")
	wantStr(t, "nominalHeadroom", p.NominalHeadroom, "0.08")
	if !p.ZeroHeadroom {
		t.Error("pair should be zeroHeadroom (minHeadroom -0.077 <= 0)")
	}
	// 无对账行：窗口金额 null，不因无可比金额而补 0。
	if p.TrafficRows != 0 || p.ActualCostUSD != nil || p.DownstreamRevenueUSD != nil || p.ModeledMarginUSD != nil || p.ModeledMarginPct != nil || p.RevenueRowsKnown != 0 || p.RevenueRowsUnknown != 0 {
		t.Errorf("pair amounts should be empty: rows=%d actual=%v revenue=%v margin=%v pct=%v known=%d unknown=%d",
			p.TrafficRows, p.ActualCostUSD, p.DownstreamRevenueUSD, p.ModeledMarginUSD, p.ModeledMarginPct, p.RevenueRowsKnown, p.RevenueRowsUnknown)
	}

	// --- m-below input：0.12× ＜ 0.14× → below；安全垫 +0.02×；每百万 $0.28 收入 / +$0.04 毛利。
	belowIn := classOf(t, p, "m-below", "input")
	wantStr(t, "belowIn.standardPrice", belowIn.StandardPrice, "2")
	wantStr(t, "belowIn.downstreamBillingRate", &belowIn.DownstreamBillingRate, "0.14")
	wantStr(t, "belowIn.downstreamRevenuePerMillion", belowIn.DownstreamRevenuePerMillion, "0.28")
	wantStr(t, "belowIn.downstreamWeightedRevenuePerMillion", belowIn.DownstreamWeightedRevenuePerMillion, "0.28")
	wantStr(t, "belowIn.marginPerMillion", belowIn.MarginPerMillion, "0.04")
	wantStr(t, "belowIn.marginMultiplier", belowIn.MarginMultiplier, "0.02")
	wantStr(t, "belowIn.weightedMarginPerMillion", belowIn.WeightedMarginPerMillion, "0.040008073280290176")
	wantStr(t, "belowIn.weightedMarginMultiplier", belowIn.WeightedMarginMultiplier, "0.020004036640145088")
	if belowIn.Status != modelsdev.StatusBelow || belowIn.WeightedStatus != modelsdev.StatusBelow || belowIn.Reason != "" || belowIn.WeightedReason != "" {
		t.Errorf("belowIn status = %s/%s reason=%q/%q", belowIn.Status, belowIn.WeightedStatus, belowIn.Reason, belowIn.WeightedReason)
	}
	// m-below cacheCreation：上游未报缓存写价 → 不可比，原因码沿用；标准价存在仍给收入 $0.35。
	belowCC := classOf(t, p, "m-below", "cacheCreation")
	if belowCC.Status != modelsdev.StatusUnavailable || belowCC.WeightedStatus != modelsdev.StatusUnavailable || belowCC.Reason != modelsdev.ReasonUpstreamPriceMissing || belowCC.WeightedReason != modelsdev.ReasonWeightedMissing {
		t.Errorf("belowCC status = %s/%s reason=%q/%q", belowCC.Status, belowCC.WeightedStatus, belowCC.Reason, belowCC.WeightedReason)
	}
	wantStr(t, "belowCC.downstreamRevenuePerMillion", belowCC.DownstreamRevenuePerMillion, "0.35")
	wantStr(t, "belowCC.downstreamWeightedRevenuePerMillion", belowCC.DownstreamWeightedRevenuePerMillion, "0.35")
	wantNil(t, "belowCC.marginPerMillion", belowCC.MarginPerMillion)
	wantNil(t, "belowCC.marginMultiplier", belowCC.MarginMultiplier)
	wantNil(t, "belowCC.weightedMarginPerMillion", belowCC.WeightedMarginPerMillion)
	wantNil(t, "belowCC.weightedMarginMultiplier", belowCC.WeightedMarginMultiplier)

	// --- m-equal：E_u == r_d → equal/equal，安全垫与毛利恰好 0（真实 0 输出 "0"，不是 null）。
	eqIn := classOf(t, p, "m-equal", "input")
	if eqIn.Status != modelsdev.StatusEqual || eqIn.WeightedStatus != modelsdev.StatusEqual || eqIn.Reason != "" || eqIn.WeightedReason != "" {
		t.Errorf("m-equal input status = %s/%s reason=%q/%q", eqIn.Status, eqIn.WeightedStatus, eqIn.Reason, eqIn.WeightedReason)
	}
	wantStr(t, "equal.marginMultiplier", eqIn.MarginMultiplier, "0")
	wantStr(t, "equal.weightedMarginMultiplier", eqIn.WeightedMarginMultiplier, "0")
	wantStr(t, "equal.marginPerMillion", eqIn.MarginPerMillion, "0")
	wantStr(t, "equal.weightedMarginPerMillion", eqIn.WeightedMarginPerMillion, "0")
	wantStr(t, "equal.downstreamRevenuePerMillion", eqIn.DownstreamRevenuePerMillion, "0.28")
	// 标准价缺失且无上游价：收入 null、原因码 standard_price_missing。
	eqOut := classOf(t, p, "m-equal", "output")
	if eqOut.Status != modelsdev.StatusUnavailable || eqOut.Reason != modelsdev.ReasonStandardPriceMissing || eqOut.WeightedReason != modelsdev.ReasonStandardPriceMissing {
		t.Errorf("m-equal output status = %s reason=%q/%q", eqOut.Status, eqOut.Reason, eqOut.WeightedReason)
	}
	wantNil(t, "eqOut.downstreamRevenuePerMillion", eqOut.DownstreamRevenuePerMillion)
	wantNil(t, "eqOut.downstreamWeightedRevenuePerMillion", eqOut.DownstreamWeightedRevenuePerMillion)
	wantNil(t, "eqOut.marginMultiplier", eqOut.MarginMultiplier)
	wantNil(t, "eqOut.marginPerMillion", eqOut.MarginPerMillion)

	// --- m-inverted output：当前档与加权档都倒挂，毛利为负。
	invOut := classOf(t, p, "m-inverted", "output")
	if invOut.Status != modelsdev.StatusInverted || invOut.WeightedStatus != modelsdev.StatusInverted {
		t.Errorf("m-inverted output status = %s/%s, want inverted/inverted", invOut.Status, invOut.WeightedStatus)
	}
	if invOut.Reason != ReasonUpstreamCostAboveDownstreamRate || invOut.WeightedReason != ReasonWeightedUpstreamCostAboveDownstreamRate {
		t.Errorf("m-inverted output reason = %q / %q", invOut.Reason, invOut.WeightedReason)
	}
	wantStr(t, "invOut.downstreamRevenuePerMillion", invOut.DownstreamRevenuePerMillion, "1.4")
	wantStr(t, "invOut.marginPerMillion", invOut.MarginPerMillion, "-0.7")
	wantStr(t, "invOut.marginMultiplier", invOut.MarginMultiplier, "-0.07")
	wantStr(t, "invOut.weightedMarginPerMillion", invOut.WeightedMarginPerMillion, "-0.77")
	wantStr(t, "invOut.weightedMarginMultiplier", invOut.WeightedMarginMultiplier, "-0.077")

	// --- m-inverted cacheCreation：标准价为 0 → 不除零、保持 unavailable + standard_price_zero；
	// 下游收入按 0 × r_d 为真实 "0"（标准价存在），但不可比、不计入可比数。
	invCC := classOf(t, p, "m-inverted", "cacheCreation")
	if invCC.Status != modelsdev.StatusUnavailable || invCC.WeightedStatus != modelsdev.StatusUnavailable || invCC.Reason != modelsdev.ReasonStandardPriceZero || invCC.WeightedReason != modelsdev.ReasonStandardPriceZero {
		t.Errorf("m-inverted cacheCreation status = %s/%s reason=%q/%q", invCC.Status, invCC.WeightedStatus, invCC.Reason, invCC.WeightedReason)
	}
	wantStr(t, "invCC.downstreamRevenuePerMillion", invCC.DownstreamRevenuePerMillion, "0")
	wantStr(t, "invCC.downstreamWeightedRevenuePerMillion", invCC.DownstreamWeightedRevenuePerMillion, "0")
	wantNil(t, "invCC.marginPerMillion", invCC.MarginPerMillion)
	wantNil(t, "invCC.marginMultiplier", invCC.MarginMultiplier)
	wantNil(t, "invCC.weightedMarginPerMillion", invCC.WeightedMarginPerMillion)

	// --- m-weighted input：当前档未倒挂（below），加权档 0.2 > 0.14 → 加权倒挂。
	wIn := classOf(t, p, "m-weighted", "input")
	if wIn.Status != modelsdev.StatusBelow || wIn.WeightedStatus != modelsdev.StatusInverted {
		t.Errorf("m-weighted input status = %s/%s, want below/inverted", wIn.Status, wIn.WeightedStatus)
	}
	if wIn.Reason != "" || wIn.WeightedReason != ReasonWeightedUpstreamCostAboveDownstreamRate {
		t.Errorf("m-weighted input reason = %q / %q", wIn.Reason, wIn.WeightedReason)
	}
	wantStr(t, "wIn.marginMultiplier", wIn.MarginMultiplier, "0.04")
	wantStr(t, "wIn.marginPerMillion", wIn.MarginPerMillion, "0.4")
	wantStr(t, "wIn.weightedMarginMultiplier", wIn.WeightedMarginMultiplier, "-0.06")
	wantStr(t, "wIn.weightedMarginPerMillion", wIn.WeightedMarginPerMillion, "-0.6")
	wOut := classOf(t, p, "m-weighted", "output")
	if wOut.Status != modelsdev.StatusBelow || wOut.WeightedStatus != modelsdev.StatusBelow {
		t.Errorf("m-weighted output status = %s/%s, want below/below", wOut.Status, wOut.WeightedStatus)
	}

	// --- summary：仅 1 对已核验但窗口金额（收入）无证据 → 金额全 null；倒挂按价类修正。
	s := r.Summary
	if s.Pairs != 1 || s.VerifiedPairs != 1 || s.UnverifiedPairs != 0 || s.InvertedPairs != 1 || s.WeightedInvertedPairs != 1 ||
		s.ComparableClasses != 7 || s.UnavailableClasses != 9 || s.InvertedClasses != 1 || s.WeightedInvertedClasses != 2 ||
		s.ZeroHeadroomPairs != 1 || s.ZeroHeadroomVerifiedPairs != 1 || s.TrafficRows != 0 {
		t.Errorf("summary = %+v", s)
	}
	wantNil(t, "summary.actualCostUsd", s.ActualCostUSD)
	wantNil(t, "summary.downstreamRevenueUsd", s.DownstreamRevenueUSD)
	wantNil(t, "summary.modeledMarginUsd", s.ModeledMarginUSD)
	wantNil(t, "summary.modeledMarginPct", s.ModeledMarginPct)
	kv := keyByID(t, r, 1)
	if kv.Pairs != 1 || kv.VerifiedPairs != 1 || kv.UnverifiedPairs != 0 || kv.InvertedPairs != 1 || kv.WeightedInvertedPairs != 1 ||
		kv.ZeroHeadroomPairs != 1 || kv.ComparableClasses != 7 || kv.InvertedClasses != 1 || kv.WeightedInvertedClasses != 2 || kv.TrafficRows != 0 {
		t.Errorf("key rollup = %+v", kv)
	}
	// 快照口径：key 只要有已核验 pair 就按已核验 pair 加总实报（无实报贡献 → "0"）；
	// 收入未知时下游收入/毛利/毛利率保持 null。
	wantStr(t, "key.actualCostUsd", kv.ActualCostUSD, "0")
	wantNil(t, "key.downstreamRevenueUsd", kv.DownstreamRevenueUSD)
	wantNil(t, "key.modeledMarginUsd", kv.ModeledMarginUSD)
	wantNil(t, "key.modeledMarginPct", kv.ModeledMarginPct)
}

// TestNegativeMarginInverts 覆盖：价类全部未倒挂，但窗口测算毛利 < 0 → pair 判 inverted。
func TestNegativeMarginInverts(t *testing.T) {
	f := newFX()
	f.t = t
	f.site(1, "s", true)
	f.account(1, 1, "a", true)
	f.token(1, 1, 1, "up", true, true, pf(0.06), "snapshot")
	f.route("m-loss", true, ch(1, true))
	f.key(domain.KeyPolicy{ID: 1, Enabled: true, MaxRate: pf(0.14)})
	f.benchRow("m-loss", 1,
		comparableBench("input", "2", "2", "0.12", "0.06", "2", "0.12", "0.06"),
		unavailableBench("output", nil, modelsdev.ReasonStandardPriceMissing, modelsdev.ReasonStandardPriceMissing),
		unavailableBench("cacheRead", nil, modelsdev.ReasonStandardPriceMissing, modelsdev.ReasonStandardPriceMissing),
		unavailableBench("cacheCreation", nil, modelsdev.ReasonStandardPriceMissing, modelsdev.ReasonStandardPriceMissing),
	)
	// 10 行、1,000,000 输入 token：收入 = 1e6 × $2 × 0.14 ÷ 1e6 = $0.28；上游实报 $0.50 → 毛利 −$0.22。
	f.lane("m-loss", 1, 10, "0.5", [4]int64{1000000, 0, 0, 0})

	r := f.run()
	p := pairByID(t, r, "1|1")
	if p.InvertedClasses != 0 || p.WeightedInvertedClasses != 0 || p.WeightedInverted {
		t.Errorf("no class should be inverted: %d/%d weighted=%v", p.InvertedClasses, p.WeightedInvertedClasses, p.WeightedInverted)
	}
	if !p.Inverted || p.Status != StatusInverted || p.Evidence != EvidencePriced {
		t.Errorf("margin-inverted pair = inverted=%v status=%s evidence=%s", p.Inverted, p.Status, p.Evidence)
	}
	if p.TrafficRows != 10 || p.RevenueRowsKnown != 10 || p.RevenueRowsUnknown != 0 {
		t.Errorf("rows = traffic %d known %d unknown %d", p.TrafficRows, p.RevenueRowsKnown, p.RevenueRowsUnknown)
	}
	wantStr(t, "actualCostUsd", p.ActualCostUSD, "0.5")
	wantStr(t, "downstreamRevenueUsd", p.DownstreamRevenueUSD, "0.28")
	wantStr(t, "modeledMarginUsd", p.ModeledMarginUSD, "-0.22")
	wantStr(t, "modeledMarginPct", p.ModeledMarginPct, "-78.571428571428571429")
	wantStr(t, "nominalHeadroom", p.NominalHeadroom, "0.08")
	wantStr(t, "minHeadroom", p.MinHeadroom, "0.08")
	wantStr(t, "maxEquivalent", p.MaxEquivalent, "0.06")
	if p.ZeroHeadroom {
		t.Error("zeroHeadroom should be false (minHeadroom 0.08 > 0)")
	}
	// summary：已核验 pair 的收入/成本都已知 → 金额给出；invertedPairs 含毛利倒挂。
	s := r.Summary
	wantStr(t, "summary.actualCostUsd", s.ActualCostUSD, "0.5")
	wantStr(t, "summary.downstreamRevenueUsd", s.DownstreamRevenueUSD, "0.28")
	wantStr(t, "summary.modeledMarginUsd", s.ModeledMarginUSD, "-0.22")
	wantStr(t, "summary.modeledMarginPct", s.ModeledMarginPct, "-78.571428571428571429")
	if s.InvertedPairs != 1 || s.WeightedInvertedPairs != 0 || s.VerifiedPairs != 1 || s.InvertedClasses != 0 || s.WeightedInvertedClasses != 0 || s.TrafficRows != 10 {
		t.Errorf("summary counts = %+v", s)
	}
	// key 汇总按已核验 pair 加总。
	kv := keyByID(t, r, 1)
	wantStr(t, "key.actualCostUsd", kv.ActualCostUSD, "0.5")
	wantStr(t, "key.downstreamRevenueUsd", kv.DownstreamRevenueUSD, "0.28")
	wantStr(t, "key.modeledMarginUsd", kv.ModeledMarginUSD, "-0.22")
	wantStr(t, "key.modeledMarginPct", kv.ModeledMarginPct, "-78.571428571428571429")
	if kv.InvertedPairs != 1 || kv.VerifiedPairs != 1 || kv.Pairs != 1 || kv.TrafficRows != 10 {
		t.Errorf("key counts = %+v", kv)
	}
}

// TestWindowAmountsStayWithActualDownstreamKey 复现线上误报：同一上游 Key 的同模型
// 流量分属多个下游 Key 时，旧实现把整条 model×token 的行数和成本复制给每个 pair，
// 再用低倍率 Key 的 r_d 计算收入，可能凭空产生负毛利。窗口测算只能使用实际归属
// 该下游 Key 的已对账行（FR-BILL-043）。
func TestWindowAmountsStayWithActualDownstreamKey(t *testing.T) {
	f := newFX()
	f.t = t
	f.site(1, "s", true)
	f.account(1, 1, "a", true)
	f.token(1, 1, 1, "up", true, true, pf(0.10), "snapshot")
	f.route("m-overlap", true, ch(1, true))
	f.key(domain.KeyPolicy{ID: 1, Enabled: true, MaxRate: pf(0.14)})
	f.key(domain.KeyPolicy{ID: 2, Enabled: true, MaxRate: pf(0.10)})
	// Key #3 同为可用映射，但本窗口没有任何实际流量；它不能把其它 pair 的合计拖成未知。
	f.key(domain.KeyPolicy{ID: 3, Enabled: true, MaxRate: pf(0.10)})
	f.benchRow("m-overlap", 1,
		comparableBench("input", "1", "1", "0.1", "0.1", "1", "0.1", "0.1"))
	// 17 行实际属于 Key #1，实报合计 0.10000002；Key #2 只有 1 行，实报 0.1、
	// 按 r_d=0.10 的标准价收入也是 0.1。把 18 行复制给 Key #2 会得到 0.2 的收入
	// 对 0.20000002 的成本，出现 -$0.00000002 的假倒挂。
	f.laneFor(1, "m-overlap", 1, 17, "0.10000002", [4]int64{1000000, 0, 0, 0})
	f.laneFor(2, "m-overlap", 1, 1, "0.1", [4]int64{1000000, 0, 0, 0})

	r := f.run()
	p1 := pairByID(t, r, "1|1")
	p2 := pairByID(t, r, "1|2")
	p3 := pairByID(t, r, "1|3")
	if p1.TrafficRows != 17 || p1.RevenueRowsKnown != 17 || p2.TrafficRows != 1 || p2.RevenueRowsKnown != 1 {
		t.Fatalf("pair rows = 1|1 %d/%d, 1|2 %d/%d; want 17/17 and 1/1",
			p1.TrafficRows, p1.RevenueRowsKnown, p2.TrafficRows, p2.RevenueRowsKnown)
	}
	wantStr(t, "pair 1|1 actualCostUsd", p1.ActualCostUSD, "0.10000002")
	wantStr(t, "pair 1|2 actualCostUsd", p2.ActualCostUSD, "0.1")
	wantStr(t, "pair 1|2 downstreamRevenueUsd", p2.DownstreamRevenueUSD, "0.1")
	wantStr(t, "pair 1|2 modeledMarginUsd", p2.ModeledMarginUSD, "0")
	if p2.Inverted || p2.Status != StatusClear {
		t.Errorf("pair 1|2 = inverted %v status %s, want clear (one real row, margin 0)", p2.Inverted, p2.Status)
	}
	if p1.Inverted || p1.Status != StatusClear {
		t.Errorf("pair 1|1 = inverted %v status %s, want clear", p1.Inverted, p1.Status)
	}
	if p3.TrafficRows != 0 || p3.ActualCostUSD != nil || p3.DownstreamRevenueUSD != nil || p3.ModeledMarginUSD != nil {
		t.Errorf("zero-traffic pair 1|3 = rows %d amounts %v/%v/%v, want 0 and nil amounts",
			p3.TrafficRows, p3.ActualCostUSD, p3.DownstreamRevenueUSD, p3.ModeledMarginUSD)
	}
	if r.Summary.TrafficRows != 18 || r.Summary.InvertedPairs != 0 || r.Summary.InvertedClasses != 0 {
		t.Errorf("summary rows/inverted = %d/%d/%d, want 18/0/0",
			r.Summary.TrafficRows, r.Summary.InvertedPairs, r.Summary.InvertedClasses)
	}
	wantStr(t, "summary actualCostUsd", r.Summary.ActualCostUSD, "0.20000002")
	wantStr(t, "summary downstreamRevenueUsd", r.Summary.DownstreamRevenueUSD, "0.24")
	wantStr(t, "summary modeledMarginUsd", r.Summary.ModeledMarginUSD, "0.03999998")
	k1, k2, k3 := keyByID(t, r, 1), keyByID(t, r, 2), keyByID(t, r, 3)
	if k1.TrafficRows != 17 || k2.TrafficRows != 1 || k3.TrafficRows != 0 {
		t.Errorf("key traffic rows = %d/%d/%d, want 17/1/0", k1.TrafficRows, k2.TrafficRows, k3.TrafficRows)
	}
	wantStr(t, "key1 actualCostUsd", k1.ActualCostUSD, "0.10000002")
	wantStr(t, "key2 downstreamRevenueUsd", k2.DownstreamRevenueUSD, "0.1")
	wantStr(t, "zero-traffic key3 actualCostUsd", k3.ActualCostUSD, "0")
	if k3.DownstreamRevenueUSD != nil || k3.ModeledMarginUSD != nil {
		t.Errorf("zero-traffic key 3 amounts = %v/%v, want revenue/margin nil", k3.DownstreamRevenueUSD, k3.ModeledMarginUSD)
	}
}

// TestMissingStandardPriceMakesRevenueUnknown 覆盖：某模型某价类有非零用量但缺标准价 →
// 收入与毛利 null、revenueRowsUnknown 记行数，不把未知价类当 0；零用量的缺价类不触发未知。
func TestMissingStandardPriceMakesRevenueUnknown(t *testing.T) {
	f := newFX()
	f.t = t
	f.site(1, "s", true)
	f.account(1, 1, "a", true)
	f.token(1, 1, 1, "up", true, true, pf(0.06), "snapshot")
	f.route("m-unk", true, ch(1, true))
	f.key(domain.KeyPolicy{ID: 1, Enabled: true, MaxRate: pf(0.14)})
	f.benchRow("m-unk", 1,
		comparableBench("input", "2", "2", "0.12", "0.06", "2", "0.12", "0.06"),
		unavailableBench("output", nil, modelsdev.ReasonStandardPriceMissing, modelsdev.ReasonStandardPriceMissing),
		comparableBench("cacheRead", "0.1", "0.1", "0.006", "0.06", "0.1", "0.006", "0.06"),
		unavailableBench("cacheCreation", sp("2.5"), modelsdev.ReasonUpstreamPriceMissing, modelsdev.ReasonWeightedMissing),
	)
	// 3 行：input 1000 tokens（标准价有）、output 2000 tokens（标准价缺失）、cacheRead/cacheCreation 无用量。
	f.lane("m-unk", 1, 3, "0.1", [4]int64{1000, 2000, 0, 0})

	r := f.run()
	p := pairByID(t, r, "1|1")
	if p.ComparableClasses != 2 || p.UnavailableClasses != 2 || p.WeightedComparableClasses != 2 || p.Inverted || p.Status != StatusClear || p.Evidence != EvidencePriced {
		t.Errorf("pair = comparable %d unavailable %d weighted %d inverted=%v status=%s evidence=%s", p.ComparableClasses, p.UnavailableClasses, p.WeightedComparableClasses, p.Inverted, p.Status, p.Evidence)
	}
	if p.TrafficRows != 3 || p.RevenueRowsKnown != 0 || p.RevenueRowsUnknown != 3 {
		t.Errorf("revenue rows = traffic %d known %d unknown %d, want 3/0/3", p.TrafficRows, p.RevenueRowsKnown, p.RevenueRowsUnknown)
	}
	wantStr(t, "pair.actualCostUsd", p.ActualCostUSD, "0.1")
	wantNil(t, "pair.downstreamRevenueUsd", p.DownstreamRevenueUSD)
	wantNil(t, "pair.modeledMarginUsd", p.ModeledMarginUSD)
	wantNil(t, "pair.modeledMarginPct", p.ModeledMarginPct)
	// 已可比的 input 仍给下游收入与毛利；output 缺标准价 → 收入/毛利 null、原因码保留。
	in := classOf(t, p, "m-unk", "input")
	wantStr(t, "input.downstreamRevenuePerMillion", in.DownstreamRevenuePerMillion, "0.28")
	wantStr(t, "input.marginPerMillion", in.MarginPerMillion, "0.16") // 2 × 0.14 − 0.12
	out := classOf(t, p, "m-unk", "output")
	if out.Status != modelsdev.StatusUnavailable || out.Reason != modelsdev.ReasonStandardPriceMissing || out.WeightedReason != modelsdev.ReasonStandardPriceMissing {
		t.Errorf("output status = %s reason=%q/%q", out.Status, out.Reason, out.WeightedReason)
	}
	wantNil(t, "output.downstreamRevenuePerMillion", out.DownstreamRevenuePerMillion)
	wantNil(t, "output.downstreamWeightedRevenuePerMillion", out.DownstreamWeightedRevenuePerMillion)
	wantNil(t, "output.marginPerMillion", out.MarginPerMillion)
	wantNil(t, "output.marginMultiplier", out.MarginMultiplier)
	// summary：有已核验 pair 但不是全部收入已知 → 四项金额全 null（不把已知部分当总额）。
	s := r.Summary
	for label, v := range map[string]*string{"actualCostUsd": s.ActualCostUSD, "downstreamRevenueUsd": s.DownstreamRevenueUSD, "modeledMarginUsd": s.ModeledMarginUSD, "modeledMarginPct": s.ModeledMarginPct} {
		wantNil(t, "summary."+label, v)
	}
	if s.VerifiedPairs != 1 || s.TrafficRows != 3 {
		t.Errorf("summary verified=%d traffic=%d", s.VerifiedPairs, s.TrafficRows)
	}
	kv := keyByID(t, r, 1)
	wantStr(t, "key.actualCostUsd", kv.ActualCostUSD, "0.1")
	wantNil(t, "key.downstreamRevenueUsd", kv.DownstreamRevenueUSD)
	wantNil(t, "key.modeledMarginUsd", kv.ModeledMarginUSD)
	wantNil(t, "key.modeledMarginPct", kv.ModeledMarginPct)
}

// TestZeroStandardPrice 覆盖：标准价为 0（真实记录但不可作除数）→ 不除零，保持 unavailable +
// standard_price_zero；下游收入 = 0 × r_d = 真实 "0"；无订单可比 → unverified，不计通过/倒挂。
func TestZeroStandardPrice(t *testing.T) {
	f := newFX()
	f.t = t
	f.site(1, "s", true)
	f.account(1, 1, "a", true)
	f.token(1, 1, 1, "up", true, true, pf(0.06), "snapshot")
	f.route("m-zero", true, ch(1, true))
	f.key(domain.KeyPolicy{ID: 1, Enabled: true, MaxRate: pf(0.14)})
	f.benchRow("m-zero", 1,
		unavailableBench("input", sp("0"), modelsdev.ReasonStandardPriceZero, modelsdev.ReasonStandardPriceZero),
		unavailableBench("output", nil, modelsdev.ReasonStandardPriceMissing, modelsdev.ReasonStandardPriceMissing),
		unavailableBench("cacheRead", nil, modelsdev.ReasonStandardPriceMissing, modelsdev.ReasonStandardPriceMissing),
		unavailableBench("cacheCreation", nil, modelsdev.ReasonStandardPriceMissing, modelsdev.ReasonStandardPriceMissing),
	)
	f.lane("m-zero", 1, 1, "0", [4]int64{1000000, 0, 0, 0})

	r := f.run()
	p := pairByID(t, r, "1|1")
	if p.ComparableClasses != 0 || p.WeightedComparableClasses != 0 || p.UnavailableClasses != 4 || p.Evidence != EvidenceNone || p.Status != StatusUnverified || p.Inverted || p.WeightedInverted {
		t.Errorf("pair = comparable %d unavailable %d evidence=%s status=%s inverted=%v", p.ComparableClasses, p.UnavailableClasses, p.Evidence, p.Status, p.Inverted)
	}
	wantNil(t, "pair.maxEquivalent", p.MaxEquivalent)
	wantNil(t, "pair.maxWeightedEquivalent", p.MaxWeightedEquivalent)
	wantNil(t, "pair.worstEquivalent", p.WorstEquivalent)
	wantNil(t, "pair.minHeadroom", p.MinHeadroom)
	wantStr(t, "pair.nominalHeadroom", p.NominalHeadroom, "0.08")
	if p.ZeroHeadroom {
		t.Error("zeroHeadroom should be false (nominal 0.08 > 0)")
	}
	in := classOf(t, p, "m-zero", "input")
	if in.Status != modelsdev.StatusUnavailable || in.WeightedStatus != modelsdev.StatusUnavailable || in.Reason != modelsdev.ReasonStandardPriceZero || in.WeightedReason != modelsdev.ReasonStandardPriceZero {
		t.Errorf("input status = %s/%s reason=%q/%q", in.Status, in.WeightedStatus, in.Reason, in.WeightedReason)
	}
	wantStr(t, "input.standardPrice", in.StandardPrice, "0")
	wantStr(t, "input.downstreamRevenuePerMillion", in.DownstreamRevenuePerMillion, "0")
	wantStr(t, "input.downstreamWeightedRevenuePerMillion", in.DownstreamWeightedRevenuePerMillion, "0")
	wantNil(t, "input.equivalentMultiplier", in.EquivalentMultiplier)
	wantNil(t, "input.marginMultiplier", in.MarginMultiplier)
	wantNil(t, "input.marginPerMillion", in.MarginPerMillion)
	wantNil(t, "input.weightedMarginMultiplier", in.WeightedMarginMultiplier)
	wantNil(t, "input.weightedMarginPerMillion", in.WeightedMarginPerMillion)
	// 收入真实 0：pair 给出 "0" 而不是 null；毛利 = 0 − 0 = "0"；但未核验、不计入 summary 金额。
	if p.TrafficRows != 1 || p.RevenueRowsKnown != 1 || p.RevenueRowsUnknown != 0 {
		t.Errorf("rows = traffic %d known %d unknown %d", p.TrafficRows, p.RevenueRowsKnown, p.RevenueRowsUnknown)
	}
	wantStr(t, "pair.actualCostUsd", p.ActualCostUSD, "0")
	wantStr(t, "pair.downstreamRevenueUsd", p.DownstreamRevenueUSD, "0")
	wantStr(t, "pair.modeledMarginUsd", p.ModeledMarginUSD, "0")
	wantNil(t, "pair.modeledMarginPct", p.ModeledMarginPct) // 收入为 0，不除零
	s := r.Summary
	if s.VerifiedPairs != 0 || s.UnverifiedPairs != 1 || s.TrafficRows != 1 {
		t.Errorf("summary verified=%d unverified=%d traffic=%d", s.VerifiedPairs, s.UnverifiedPairs, s.TrafficRows)
	}
	for label, v := range map[string]*string{"actualCostUsd": s.ActualCostUSD, "downstreamRevenueUsd": s.DownstreamRevenueUSD, "modeledMarginUsd": s.ModeledMarginUSD, "modeledMarginPct": s.ModeledMarginPct} {
		wantNil(t, "summary."+label, v)
	}
}

// TestNoMaxRateKeyUsesRateOne 覆盖：下游 Key 未设 maxRate → billingRate "1"、billingLabel 带「未设上限」，
// 倒挂仍按 r_d = 1 比较；名义安全垫 = 1 − r_u。
func TestNoMaxRateKeyUsesRateOne(t *testing.T) {
	f := newFX()
	f.t = t
	f.site(1, "s", true)
	f.account(1, 1, "a", true)
	f.token(1, 1, 1, "up", true, true, pf(0.6), "manual")
	f.route("m-hi", true, ch(1, true))
	f.key(domain.KeyPolicy{ID: 1, Enabled: true}) // 无 maxRate / minRate / scope → 全部模型、r_d = 1
	f.benchRow("m-hi", 1,
		comparableBench("input", "2", "2.4", "2.4", "1.2", "2.5", "2.5", "1.25"),
		unavailableBench("output", nil, modelsdev.ReasonStandardPriceMissing, modelsdev.ReasonStandardPriceMissing),
		unavailableBench("cacheRead", nil, modelsdev.ReasonStandardPriceMissing, modelsdev.ReasonStandardPriceMissing),
		unavailableBench("cacheCreation", nil, modelsdev.ReasonStandardPriceMissing, modelsdev.ReasonStandardPriceMissing),
	)

	r := f.run()
	k := keyByID(t, r, 1)
	if k.MaxRate != nil {
		t.Errorf("key.maxRate = %q, want null", *k.MaxRate)
	}
	if k.MinRate != nil {
		t.Errorf("key.minRate = %q, want null", *k.MinRate)
	}
	wantStr(t, "key.billingRate", k.BillingRate, "1")
	if k.BillingSource != BillingSourceMaxCap || k.BillingLabel != "官方标准价 × 1（未设上限）" {
		t.Errorf("key billing = %s / %s", k.BillingSource, k.BillingLabel)
	}
	p := pairByID(t, r, "1|1")
	wantStr(t, "pair.downstream.billingRate", p.Downstream.BillingRate, "1")
	wantNil(t, "pair.downstream.maxRate", p.Downstream.MaxRate)
	if p.Downstream.BillingLabel != DefaultBillingLabel {
		t.Errorf("pair downstream label = %q", p.Downstream.BillingLabel)
	}
	wantStr(t, "pair.nominalHeadroom", p.NominalHeadroom, "0.4")
	wantStr(t, "pair.maxEquivalent", p.MaxEquivalent, "1.2")
	wantStr(t, "pair.maxWeightedEquivalent", p.MaxWeightedEquivalent, "1.25")
	wantStr(t, "pair.worstEquivalent", p.WorstEquivalent, "1.25")
	wantStr(t, "pair.minHeadroom", p.MinHeadroom, "-0.25")
	if !p.ZeroHeadroom {
		t.Error("zeroHeadroom should be true: worst 1.25 > r_d 1")
	}
	in := classOf(t, p, "m-hi", "input")
	if in.Status != modelsdev.StatusInverted || in.WeightedStatus != modelsdev.StatusInverted {
		t.Errorf("input status = %s/%s, want inverted/inverted vs r_d=1", in.Status, in.WeightedStatus)
	}
	if in.Reason != ReasonUpstreamCostAboveDownstreamRate || in.WeightedReason != ReasonWeightedUpstreamCostAboveDownstreamRate {
		t.Errorf("input reason = %q/%q", in.Reason, in.WeightedReason)
	}
	wantStr(t, "input.downstreamBillingRate", &in.DownstreamBillingRate, "1")
	wantStr(t, "input.downstreamRevenuePerMillion", in.DownstreamRevenuePerMillion, "2") // S 2 × 1
	wantStr(t, "input.marginPerMillion", in.MarginPerMillion, "-0.4")                    // 2 − 2.4
	wantStr(t, "input.marginMultiplier", in.MarginMultiplier, "-0.2")                    // 1 − 1.2
	wantStr(t, "input.weightedMarginPerMillion", in.WeightedMarginPerMillion, "-0.5")    // 2 − 2.5
	wantStr(t, "input.weightedMarginMultiplier", in.WeightedMarginMultiplier, "-0.25")
	if p.Status != StatusInverted || !p.Inverted || !p.WeightedInverted || p.Evidence != EvidencePriced {
		t.Errorf("pair = status %s inverted=%v/%v evidence=%s", p.Status, p.Inverted, p.WeightedInverted, p.Evidence)
	}
	// 已核验且零安全垫（worst > r_d）→ zeroHeadroomVerifiedPairs = 1。
	s := r.Summary
	if s.ZeroHeadroomPairs != 1 || s.ZeroHeadroomVerifiedPairs != 1 || s.InvertedPairs != 1 || s.WeightedInvertedPairs != 1 || s.InvertedClasses != 1 || s.WeightedInvertedClasses != 1 {
		t.Errorf("summary = %+v", s)
	}
	// 无对账行：已核验（有可比价类）但收入未知 → summary 金额仍为 null。
	for label, v := range map[string]*string{"actualCostUsd": s.ActualCostUSD, "downstreamRevenueUsd": s.DownstreamRevenueUSD, "modeledMarginUsd": s.ModeledMarginUSD, "modeledMarginPct": s.ModeledMarginPct} {
		wantNil(t, "summary."+label, v)
	}
}

// TestUnverifiedZeroHeadroom 覆盖：无对账样本且名义倍率 = 上限（r_d − r_u = 0）→
// zeroHeadroom 风险提示、unverified、不计通过也不计倒挂；同时覆盖有流量但无标准价锚点（行未匹配）
// → 仍 unverified、actualCostUsd 有值但收入/毛利 null。
func TestUnverifiedZeroHeadroom(t *testing.T) {
	f := newFX()
	f.t = t
	f.site(1, "s", true)
	f.account(1, 1, "a", true)
	f.token(1, 1, 1, "at-cap", true, true, pf(0.14), "snapshot")
	f.token(2, 1, 1, "no-standard", true, true, pf(0.06), "snapshot")
	f.route("m-nosample", true, ch(1, true))
	f.route("m-unmatched", true, ch(2, true))
	f.key(domain.KeyPolicy{ID: 1, Enabled: true, MaxRate: pf(0.14), Scope: &domain.ModelScope{Mode: "all"}})
	// token 2 有对账行（PricingUpstream 行）但没有任何 standard-check 行 → unpricedModels。
	f.lane("m-unmatched", 2, 5, "0.25", [4]int64{10000, 1000, 0, 0})

	r := f.run()
	p1 := pairByID(t, r, "1|1")
	if p1.Evidence != EvidenceNone || p1.Status != StatusUnverified || p1.Inverted || p1.WeightedInverted || !p1.ZeroHeadroom {
		t.Errorf("pair 1|1 = evidence %s status %s inverted=%v/%v zero=%v", p1.Evidence, p1.Status, p1.Inverted, p1.WeightedInverted, p1.ZeroHeadroom)
	}
	wantStr(t, "pair 1|1 nominalHeadroom", p1.NominalHeadroom, "0")
	wantNil(t, "pair 1|1 minHeadroom", p1.MinHeadroom)
	wantNil(t, "pair 1|1 worstEquivalent", p1.WorstEquivalent)
	wantNil(t, "pair 1|1 maxEquivalent", p1.MaxEquivalent)
	wantNil(t, "pair 1|1 actualCostUsd", p1.ActualCostUSD)
	wantNil(t, "pair 1|1 downstreamRevenueUsd", p1.DownstreamRevenueUSD)
	wantNil(t, "pair 1|1 modeledMarginUsd", p1.ModeledMarginUSD)
	wantNil(t, "pair 1|1 modeledMarginPct", p1.ModeledMarginPct)
	if len(p1.Classes) != 0 || len(p1.PricedModels) != 0 || strings.Join(p1.UnpricedModels, ",") != "m-nosample" {
		t.Errorf("pair 1|1 classes=%d priced=%v unpriced=%v", len(p1.Classes), p1.PricedModels, p1.UnpricedModels)
	}

	// token 2：有 5 行实报 $0.25，但没有任何标准价锚点 → 收入未知、不补 0；unverified。
	p2 := pairByID(t, r, "2|1")
	if p2.Evidence != EvidenceNone || p2.Status != StatusUnverified || p2.Inverted || p2.ZeroHeadroom {
		t.Errorf("pair 2|1 = evidence %s status %s inverted=%v zero=%v", p2.Evidence, p2.Status, p2.Inverted, p2.ZeroHeadroom)
	}
	if p2.TrafficRows != 5 || p2.RevenueRowsKnown != 0 || p2.RevenueRowsUnknown != 5 {
		t.Errorf("pair 2|1 rows = traffic %d known %d unknown %d", p2.TrafficRows, p2.RevenueRowsKnown, p2.RevenueRowsUnknown)
	}
	wantStr(t, "pair 2|1 actualCostUsd", p2.ActualCostUSD, "0.25")
	wantNil(t, "pair 2|1 downstreamRevenueUsd", p2.DownstreamRevenueUSD)
	wantNil(t, "pair 2|1 modeledMarginUsd", p2.ModeledMarginUSD)
	wantNil(t, "pair 2|1 modeledMarginPct", p2.ModeledMarginPct)
	wantStr(t, "pair 2|1 nominalHeadroom", p2.NominalHeadroom, "0.08")
	if len(p2.Classes) != 0 || strings.Join(p2.PricedModels, ",") != "" || strings.Join(p2.UnpricedModels, ",") != "m-unmatched" {
		t.Errorf("pair 2|1 classes=%d priced=%v unpriced=%v", len(p2.Classes), p2.PricedModels, p2.UnpricedModels)
	}

	s := r.Summary
	if s.Pairs != 2 || s.VerifiedPairs != 0 || s.UnverifiedPairs != 2 || s.InvertedPairs != 0 || s.ZeroHeadroomPairs != 1 || s.ZeroHeadroomVerifiedPairs != 0 || s.TrafficRows != 5 {
		t.Errorf("summary counts = %+v", s)
	}
	wantNil(t, "summary.actualCostUsd", s.ActualCostUSD)
	wantNil(t, "summary.downstreamRevenueUsd", s.DownstreamRevenueUSD)
	wantNil(t, "summary.modeledMarginUsd", s.ModeledMarginUSD)
	wantNil(t, "summary.modeledMarginPct", s.ModeledMarginPct)
	kv := keyByID(t, r, 1)
	if kv.Pairs != 2 || kv.UnverifiedPairs != 2 || kv.VerifiedPairs != 0 || kv.ZeroHeadroomPairs != 1 || kv.TrafficRows != 5 {
		t.Errorf("key rollup = %+v", kv)
	}
	wantNil(t, "key.actualCostUsd", kv.ActualCostUSD)
	wantNil(t, "key.downstreamRevenueUsd", kv.DownstreamRevenueUSD)
	wantNil(t, "key.modeledMarginUsd", kv.ModeledMarginUSD)
	wantNil(t, "key.modeledMarginPct", kv.ModeledMarginPct)
}

// TestEqualHeadroomVerifiedZero 覆盖：E_u 恰好等于 r_d（持平）→ equal、安全垫恰好 0、
// 已核验且 zeroHeadroomVerifiedPairs 计入；pair 仍为 clear（不是 inverted）。
func TestEqualHeadroomVerifiedZero(t *testing.T) {
	f := newFX()
	f.t = t
	f.site(1, "s", true)
	f.account(1, 1, "a", true)
	f.token(1, 1, 1, "up", true, true, pf(0.14), "snapshot")
	f.route("m-edge", true, ch(1, true))
	f.key(domain.KeyPolicy{ID: 1, Enabled: true, MaxRate: pf(0.14)})
	f.benchRow("m-edge", 1,
		comparableBench("input", "2", "4.666666666666666667", "0.28", "0.14", "4.666666666666666667", "0.28", "0.14"),
		unavailableBench("output", nil, modelsdev.ReasonStandardPriceMissing, modelsdev.ReasonStandardPriceMissing),
		unavailableBench("cacheRead", nil, modelsdev.ReasonStandardPriceMissing, modelsdev.ReasonStandardPriceMissing),
		unavailableBench("cacheCreation", nil, modelsdev.ReasonStandardPriceMissing, modelsdev.ReasonStandardPriceMissing),
	)
	r := f.run()
	p := pairByID(t, r, "1|1")
	if p.Status != StatusClear || p.Inverted || p.WeightedInverted || p.Evidence != EvidencePriced {
		t.Errorf("pair = status %s inverted=%v/%v evidence=%s", p.Status, p.Inverted, p.WeightedInverted, p.Evidence)
	}
	wantStr(t, "maxEquivalent", p.MaxEquivalent, "0.14")
	wantStr(t, "maxWeightedEquivalent", p.MaxWeightedEquivalent, "0.14")
	wantStr(t, "minHeadroom", p.MinHeadroom, "0")
	wantStr(t, "nominalHeadroom", p.NominalHeadroom, "0")
	if !p.ZeroHeadroom {
		t.Error("zeroHeadroom should be true when minHeadroom == 0")
	}
	in := classOf(t, p, "m-edge", "input")
	if in.Status != modelsdev.StatusEqual || in.WeightedStatus != modelsdev.StatusEqual {
		t.Errorf("input status = %s/%s, want equal/equal", in.Status, in.WeightedStatus)
	}
	if p.InvertedClasses != 0 || p.WeightedInvertedClasses != 0 {
		t.Errorf("inverted classes = %d/%d", p.InvertedClasses, p.WeightedInvertedClasses)
	}
	s := r.Summary
	if s.ZeroHeadroomPairs != 1 || s.ZeroHeadroomVerifiedPairs != 1 || s.InvertedPairs != 0 || s.VerifiedPairs != 1 || s.ComparableClasses != 1 || s.UnavailableClasses != 3 {
		t.Errorf("summary = %+v", s)
	}
	// 已核验 pair 有收入吗？无流量 → 收入 null → summary 金额仍 null。
	wantNil(t, "summary.downstreamRevenueUsd", s.DownstreamRevenueUSD)
}

// TestAuditRowAttribution 覆盖：mappedAuditRows = 被任一 pair.eligibleModels 覆盖的 standard-check 行数；
// 未覆盖的链路行（模型不在 eligibleModels 或上游 Key 未被映射）计入 unattributedAuditRows。
func TestAuditRowAttribution(t *testing.T) {
	f := newFX()
	f.t = t
	f.site(1, "s", true)
	f.account(1, 1, "a", true)
	f.token(1, 1, 1, "mapped", true, true, pf(0.06), "snapshot")
	f.token(2, 1, 1, "unmapped-high", true, true, pf(0.5), "snapshot")
	f.route("m-in", true, ch(1, true), ch(2, true))
	f.route("m-out", true, ch(1, true), ch(2, true))
	f.key(domain.KeyPolicy{ID: 1, Enabled: true, MaxRate: pf(0.14), Scope: &domain.ModelScope{Mode: "allow", Allow: []string{"m-in"}}})
	// 4 条 standard-check 链路行：m-in|1 被 pair 覆盖；m-in|2 的上游 Key 超上限未映射；
	// m-out|1 的模型不在 k1 范围；m-out|2 两者都不在 → 后三条未归属。
	f.benchRow("m-in", 1, unavailableBench("input", nil, modelsdev.ReasonStandardPriceMissing, modelsdev.ReasonStandardPriceMissing))
	f.benchRow("m-in", 2, unavailableBench("input", nil, modelsdev.ReasonStandardPriceMissing, modelsdev.ReasonStandardPriceMissing))
	f.benchRow("m-out", 1, unavailableBench("input", nil, modelsdev.ReasonStandardPriceMissing, modelsdev.ReasonStandardPriceMissing))
	f.benchRow("m-out", 2, unavailableBench("input", nil, modelsdev.ReasonStandardPriceMissing, modelsdev.ReasonStandardPriceMissing))

	r := f.run()
	s := r.Summary
	if s.AuditRows != 4 || s.MappedAuditRows != 1 || s.UnattributedAuditRows != 3 {
		t.Errorf("audit attribution = %d/%d/%d, want 4/1/3", s.AuditRows, s.MappedAuditRows, s.UnattributedAuditRows)
	}
	p := pairByID(t, r, "1|1")
	if strings.Join(p.EligibleModels, ",") != "m-in" || p.Status != StatusUnverified {
		t.Errorf("pair 1|1 = models %v status %s", p.EligibleModels, p.Status)
	}
}

// TestExcludedWithoutActiveKeys 覆盖：没有可用下游 Key 时，已启用且倍率已知的上游 Key
// 被所有窗口拒绝 → rate_above_caps；disabled / rate_unknown 仍优先。
func TestExcludedWithoutActiveKeys(t *testing.T) {
	f := newFX()
	f.t = t
	f.site(1, "s", true)
	f.account(1, 1, "a", true)
	f.token(1, 1, 1, "rate-ok", true, true, pf(0.12), "snapshot")
	f.token(2, 1, 1, "no-cred", true, false, pf(0.12), "snapshot")
	f.token(3, 1, 1, "rate-missing", true, true, nil, "unknown")
	f.token(4, 1, 1, "rate-zero", true, true, pf(0), "snapshot")
	f.token(5, 1, 1, "token-off", false, true, pf(0.12), "snapshot")
	f.route("m", true, ch(1, true), ch(2, true), ch(3, true), ch(4, true), ch(5, true))
	// 全部下游 Key 都不可用：停用 + 已吊销 + 已到期。
	expired := f.now.Add(-time.Hour)
	f.key(domain.KeyPolicy{ID: 1, Enabled: false, MaxRate: pf(0.14)})
	f.key(domain.KeyPolicy{ID: 2, Enabled: true, Revoked: true, MaxRate: pf(0.14)})
	f.key(domain.KeyPolicy{ID: 3, Enabled: true, ExpiresAt: &expired, MaxRate: pf(0.14)})

	r := f.run()
	if len(r.Pairs) != 0 || len(r.Keys) != 3 {
		t.Fatalf("pairs=%d keys=%d, want 0/3", len(r.Pairs), len(r.Keys))
	}
	want := map[int64]string{
		1: ReasonRateAboveCaps,
		2: ReasonDisabled,
		3: ReasonRateUnknown,
		4: ReasonRateUnknown, // 倍率 0 不是有效倍率，按未知
		5: ReasonDisabled,
	}
	if len(r.Excluded) != 5 {
		t.Fatalf("excluded = %d, want 5", len(r.Excluded))
	}
	for _, e := range r.Excluded {
		if want[e.TokenID] != e.Reason {
			t.Errorf("token %d reason = %s, want %s", e.TokenID, e.Reason, want[e.TokenID])
		}
	}
	s := r.Summary
	if s.EligibleUpstreamKeys != 0 || s.Pairs != 0 || s.ExcludedUpstreamKeys != 5 || s.ExcludedByReason[ReasonRateAboveCaps] != 1 || s.ExcludedByReason[ReasonDisabled] != 2 || s.ExcludedByReason[ReasonRateUnknown] != 2 {
		t.Errorf("summary = %+v", s)
	}
	// 倍率为 0 的 Key：rate 输出真实 "0"（不是 null），但判为 rate_unknown。
	for _, e := range r.Excluded {
		if e.TokenID == 4 {
			wantStr(t, "excluded token 4 rate", e.Rate, "0")
			if e.RateSource != "snapshot" {
				t.Errorf("excluded token 4 rateSource = %q", e.RateSource)
			}
		}
	}
}

// TestEmptyDatabaseShape 覆盖空库形状：keys/pairs/excluded 为 []（不是 null）、
// excludedByReason 为 {}、金额为 null 而不是 0、billing 常量与窗口原样输出。
func TestEmptyDatabaseShape(t *testing.T) {
	f := newFX()
	f.t = t
	window := domain.PricingWindow{Start: "2026-12-21", End: "2026-12-21", Days: 1, TimeZone: "Asia/Shanghai"}
	out, err := Build(f.input(window))
	if err != nil {
		t.Fatalf("Build: %v", err)
	}
	if out.Window != window {
		t.Errorf("window = %+v, want %+v", out.Window, window)
	}
	if out.GeneratedAt != "2026-12-21T12:00:00+08:00" {
		t.Errorf("generatedAt = %q, want business-timezone RFC3339", out.GeneratedAt)
	}
	if out.Billing != DefaultBilling() || out.Billing.Mode != BillingMode || out.Billing.RateSource != BillingRateSource {
		t.Errorf("billing = %+v", out.Billing)
	}
	raw, err := json.Marshal(out)
	if err != nil {
		t.Fatalf("marshal: %v", err)
	}
	text := string(raw)
	for _, want := range []string{
		`"keys":[]`, `"pairs":[]`, `"excluded":[]`, `"excludedByReason":{}`,
		`"actualCostUsd":null`, `"downstreamRevenueUsd":null`, `"modeledMarginUsd":null`, `"modeledMarginPct":null`,
		`"upstreamKeysTotal":0`, `"downstreamKeysTotal":0`, `"eligibleUpstreamKeys":0`, `"pairs":0`,
		`"trafficRows":0`, `"auditRows":0`, `"excludedUpstreamKeys":0`,
	} {
		if !strings.Contains(text, want) {
			t.Errorf("empty JSON missing %s\n%s", want, text)
		}
	}
	s := out.Summary
	if s.ExcludedByReason == nil || out.Keys == nil || out.Pairs == nil || out.Excluded == nil {
		t.Errorf("empty collections must not be nil: keys=%v pairs=%v excluded=%v excludedByReason=%v", out.Keys, out.Pairs, out.Excluded, s.ExcludedByReason)
	}
	if s.ActualCostUSD != nil || s.DownstreamRevenueUSD != nil || s.ModeledMarginUSD != nil || s.ModeledMarginPct != nil {
		t.Errorf("empty summary amounts must be null: %+v", s)
	}
}

// TestBuildErrors 覆盖：缺少目录快照、下游 Key 来源规则非法时显式报错（不静默放行）。
func TestBuildErrors(t *testing.T) {
	if _, err := Build(Input{}); err == nil {
		t.Fatal("Build(nil facts) should fail")
	}
	f := newFX()
	f.t = t
	f.site(1, "s", true)
	f.account(1, 1, "a", true)
	f.token(1, 1, 1, "up", true, true, pf(0.1), "snapshot")
	f.key(domain.KeyPolicy{ID: 1, Enabled: true, MaxRate: pf(0.14), SourceRules: domain.SourceRules{Site: []string{"re:("}}})
	if _, err := Build(f.input(domain.PricingWindow{Start: "2026-12-21", End: "2026-12-21", Days: 1, TimeZone: "Asia/Shanghai"})); err == nil || !regexp.MustCompile(`下游 Key 1`).MatchString(err.Error()) {
		t.Fatalf("invalid source rule should fail with key id, got %v", err)
	}
}

// TestBillingFormulaOutput 验证下游计费口径文案与契约/快照完全一致。
func TestBillingFormulaOutput(t *testing.T) {
	b := DefaultBilling()
	if b.Mode != "default_standard" || b.RateSource != "downstream_key_max_rate" || b.Title != "下游计费默认按官方标准价" {
		t.Errorf("billing identity = %+v", b)
	}
	if b.Formula != "下游计费倍率 r_d = 下游 Key 倍率上限；下游收入 = models.dev 官方标准价 S × r_d；上游成本 = 上游牌价 P × 上游有效倍率 r_u" {
		t.Errorf("formula = %q", b.Formula)
	}
	if b.Inversion != "上游等效倍率 E_u = (P × r_u) ÷ S；E_u > r_d 即倒挂（加权口径同样比较）" {
		t.Errorf("inversion = %q", b.Inversion)
	}
	if !strings.Contains(b.Note, "模型测算") || !strings.Contains(b.Note, "不是下游真实收入账单") {
		t.Errorf("note = %q", b.Note)
	}
}
