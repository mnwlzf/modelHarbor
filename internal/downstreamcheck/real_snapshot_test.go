package downstreamcheck

import (
	"encoding/json"
	"os"
	"path/filepath"
	"reflect"
	"testing"
	"time"

	"modelharbor/internal/catalog"
	"modelharbor/internal/domain"
	"modelharbor/internal/modelsdev"
)

// realSnapshotFixture 是 internal/downstreamcheck/testdata/real_snapshot_d7.json 的结构。
// 夹具由 .tmp/pricing-redesign/raw2（2026-12-21 11:57 真实只读抓取）聚合而来：
//   - pricingUpstreams：按 (model, tokenId) 聚合的 d7 已对账行数、逐行 Billing.ActualCostUSD 之和、
//     原始用量 token（[input, output, cacheRead, cacheCreation]，输入/输出扣图片 token）；
//     keyId 由 windows.d7 中该 token 唯一有流量的 pair 还原（旧快照没有逐 Key 行，但当时每个
//     有流量的 token 只对应一个可用下游 Key）；
//   - benchmarkRows：snapshot.modelsDev.audit.d7（即生产 CheckStandardPrices 对同一报表的输出）；
//   - windows.*：mockup snapshot.downstream.windows.* 的真实参考输出（去掉契约不包含的
//     apiVisibleModelCount/lastUsedAt/createdAt 三个展示字段）。
type realSnapshotFixture struct {
	Facts struct {
		Sites []struct {
			ID       int64  `json:"id"`
			Name     string `json:"name"`
			Enabled  bool   `json:"enabled"`
			Accounts []struct {
				ID      int64  `json:"id"`
				Name    string `json:"name"`
				Enabled bool   `json:"enabled"`
				Tokens  []struct {
					ID               int64    `json:"id"`
					Name             string   `json:"name"`
					Enabled          bool     `json:"enabled"`
					HasKey           bool     `json:"hasKey"`
					WindowRate       *float64 `json:"windowRate"`
					WindowRateSource string   `json:"windowRateSource"`
				} `json:"tokens"`
			} `json:"accounts"`
		} `json:"sites"`
	} `json:"facts"`
	Routes []struct {
		Name     string `json:"name"`
		Enabled  bool   `json:"enabled"`
		Channels []struct {
			TokenID int64 `json:"tokenId"`
			Enabled bool  `json:"enabled"`
		} `json:"channels"`
	} `json:"routes"`
	Keys             []domain.KeyPolicy `json:"keys"`
	PricingUpstreams []struct {
		Model         string   `json:"model"`
		KeyID         int64    `json:"keyId"`
		TokenID       int64    `json:"tokenId"`
		Rows          int      `json:"rows"`
		ActualCostUSD *string  `json:"actualCostUsd"`
		UsageTokens   [4]int64 `json:"usageTokens"`
	} `json:"pricingUpstreams"`
	BenchmarkRows []modelsdev.BenchmarkRow   `json:"benchmarkRows"`
	Windows       map[string]json.RawMessage `json:"windows"`
}

func loadRealSnapshotFixture(t *testing.T) *realSnapshotFixture {
	t.Helper()
	raw, err := os.ReadFile(filepath.Join("testdata", "real_snapshot_d7.json"))
	if err != nil {
		t.Fatalf("read fixture: %v", err)
	}
	var fx realSnapshotFixture
	if err := json.Unmarshal(raw, &fx); err != nil {
		t.Fatalf("decode fixture: %v", err)
	}
	return &fx
}

// factsFromReal 把夹具里的站点/账号/Key 三层事实装配为 catalog.Facts（与 catalog.build 同构）。
func factsFromReal(t *testing.T, fx *realSnapshotFixture) *catalog.Facts {
	t.Helper()
	facts := &catalog.Facts{
		Tokens:          map[int64]catalog.TokenFacts{},
		Accounts:        map[int64]domain.Account{},
		TokenModels:     map[int64]map[string]domain.TokenModel{},
		TokenSettings:   map[int64]domain.TokenGatewaySettings{},
		ProtocolSupport: map[catalog.EvidenceKey]bool{},
	}
	for _, site := range fx.Facts.Sites {
		facts.Sites = append(facts.Sites, domain.Site{ID: site.ID, Name: site.Name, Enabled: site.Enabled})
		for _, acct := range site.Accounts {
			facts.Accounts[acct.ID] = domain.Account{ID: acct.ID, SiteID: site.ID, Name: acct.Name, Enabled: acct.Enabled}
			for _, tok := range acct.Tokens {
				facts.Tokens[tok.ID] = catalog.TokenFacts{
					Token: domain.UpstreamToken{
						ID: tok.ID, AccountID: acct.ID, SiteID: site.ID, Name: tok.Name,
						SiteName: site.Name, AccountName: acct.Name, Enabled: tok.Enabled,
					},
					SiteEnabled: site.Enabled, AccountEnabled: acct.Enabled, HasCredential: tok.HasKey,
					WindowRate: tok.WindowRate, WindowRateSource: tok.WindowRateSource,
				}
				facts.TokenIDs = append(facts.TokenIDs, tok.ID)
			}
		}
	}
	for _, r := range fx.Routes {
		route := domain.Route{Name: r.Name, Enabled: r.Enabled}
		for _, ch := range r.Channels {
			route.Channels = append(route.Channels, domain.RouteChannel{TokenID: ch.TokenID, Enabled: ch.Enabled})
		}
		facts.Routes = append(facts.Routes, route)
	}
	return facts
}

// TestBuildMatchesRealSnapshot 用真实只读抓取数据回归：d7 与 today 两个窗口的完整响应
// （billing/window/summary/keys/pairs/excluded）必须与参考快照逐字段一致。
func TestBuildMatchesRealSnapshot(t *testing.T) {
	fx := loadRealSnapshotFixture(t)
	facts := factsFromReal(t, fx)
	loc, err := time.LoadLocation("Asia/Shanghai")
	if err != nil {
		t.Fatal(err)
	}
	now := time.Date(2026, 12, 21, 11, 57, 0, 0, loc)
	for _, tc := range []struct {
		name     string
		withData bool
	}{
		{"d7", true},
		{"today", false},
	} {
		t.Run(tc.name, func(t *testing.T) {
			expectedRaw := fx.Windows[tc.name]
			var expected struct {
				Window domain.PricingWindow `json:"window"`
			}
			if err := json.Unmarshal(expectedRaw, &expected); err != nil {
				t.Fatalf("decode expected window: %v", err)
			}
			report := domain.PricingReport{Window: expected.Window, Upstreams: []domain.PricingUpstream{}}
			bench := modelsdev.BenchmarkReport{Rows: []modelsdev.BenchmarkRow{}}
			if tc.withData {
				for _, u := range fx.PricingUpstreams {
					report.Upstreams = append(report.Upstreams, domain.PricingUpstream{
						Model: u.Model, TokenID: u.TokenID, Rows: u.Rows,
						ActualCostUSD: cloneStr(u.ActualCostUSD), UsageTokens: u.UsageTokens,
					})
					report.DownstreamLanes = append(report.DownstreamLanes, domain.PricingDownstreamLane{
						KeyID: u.KeyID, Model: u.Model, TokenID: u.TokenID, Rows: u.Rows,
						ActualCostUSD: cloneStr(u.ActualCostUSD), UsageTokens: u.UsageTokens,
					})
				}
				bench.Rows = append(bench.Rows, fx.BenchmarkRows...)
			}
			got, err := Build(Input{Facts: facts, Keys: fx.Keys, Report: report, Benchmark: bench, Now: now, Location: loc})
			if err != nil {
				t.Fatalf("Build: %v", err)
			}
			gotRaw, err := json.Marshal(got)
			if err != nil {
				t.Fatalf("marshal: %v", err)
			}
			var gotMap, wantMap map[string]any
			if err := json.Unmarshal(gotRaw, &gotMap); err != nil {
				t.Fatalf("decode got: %v", err)
			}
			if err := json.Unmarshal(expectedRaw, &wantMap); err != nil {
				t.Fatalf("decode expected: %v", err)
			}
			delete(gotMap, "generatedAt")
			if got, want := gotMap["generatedAt"], wantMap["generatedAt"]; got != want {
				t.Fatalf("generatedAt present mismatch: got=%v want=%v", got, want)
			}
			if reflect.DeepEqual(gotMap, wantMap) {
				return
			}
			gotPretty, _ := json.MarshalIndent(gotMap, "", "  ")
			wantPretty, _ := json.MarshalIndent(wantMap, "", "  ")
			t.Fatalf("response differs from real snapshot (%s window)\n--- got ---\n%s\n--- want ---\n%s", tc.name, gotPretty, wantPretty)
		})
	}
}

// TestBuildRealSnapshotKeyNumbers 对真实 d7 的关键数字做显式断言，避免只靠整包 JSON 对比。
func TestBuildRealSnapshotKeyNumbers(t *testing.T) {
	fx := loadRealSnapshotFixture(t)
	facts := factsFromReal(t, fx)
	loc, _ := time.LoadLocation("Asia/Shanghai")
	report := domain.PricingReport{Upstreams: []domain.PricingUpstream{}}
	for _, u := range fx.PricingUpstreams {
		report.Upstreams = append(report.Upstreams, domain.PricingUpstream{
			Model: u.Model, TokenID: u.TokenID, Rows: u.Rows,
			ActualCostUSD: cloneStr(u.ActualCostUSD), UsageTokens: u.UsageTokens,
		})
		report.DownstreamLanes = append(report.DownstreamLanes, domain.PricingDownstreamLane{
			KeyID: u.KeyID, Model: u.Model, TokenID: u.TokenID, Rows: u.Rows,
			ActualCostUSD: cloneStr(u.ActualCostUSD), UsageTokens: u.UsageTokens,
		})
	}
	got, err := Build(Input{
		Facts: facts, Keys: fx.Keys, Report: report,
		Benchmark: modelsdev.BenchmarkReport{Rows: fx.BenchmarkRows},
		Now:       time.Date(2026, 12, 21, 11, 57, 0, 0, loc), Location: loc,
	})
	if err != nil {
		t.Fatalf("Build: %v", err)
	}
	s := got.Summary
	if s.UpstreamKeysTotal != 37 || s.DownstreamKeysTotal != 2 || s.EligibleUpstreamKeys != 9 || s.Pairs != 9 ||
		s.VerifiedPairs != 4 || s.UnverifiedPairs != 5 || s.InvertedPairs != 0 || s.WeightedInvertedPairs != 0 ||
		s.ComparableClasses != 24 || s.UnavailableClasses != 8 || s.InvertedClasses != 0 || s.WeightedInvertedClasses != 0 ||
		s.ZeroHeadroomPairs != 1 || s.ZeroHeadroomVerifiedPairs != 0 ||
		s.AuditRows != 8 || s.MappedAuditRows != 8 || s.UnattributedAuditRows != 0 || s.TrafficRows != 2790 ||
		s.ExcludedUpstreamKeys != 28 {
		t.Fatalf("summary counts mismatch: %+v", s)
	}
	for field, want := range map[string]string{
		"actualCostUsd":        "20.3759592048",
		"downstreamRevenueUsd": "44.2468710687",
		"modeledMarginUsd":     "23.8709118639",
		"modeledMarginPct":     "53.949378311602592418",
	} {
		var gotVal *string
		switch field {
		case "actualCostUsd":
			gotVal = s.ActualCostUSD
		case "downstreamRevenueUsd":
			gotVal = s.DownstreamRevenueUSD
		case "modeledMarginUsd":
			gotVal = s.ModeledMarginUSD
		case "modeledMarginPct":
			gotVal = s.ModeledMarginPct
		}
		if gotVal == nil || *gotVal != want {
			t.Errorf("summary.%s = %v, want %q", field, gotVal, want)
		}
	}
	if s.ExcludedByReason["rate_above_caps"] != 18 || s.ExcludedByReason["disabled"] != 5 || s.ExcludedByReason["rate_unknown"] != 4 || s.ExcludedByReason["no_visible_model"] != 1 {
		t.Errorf("excludedByReason = %v", s.ExcludedByReason)
	}
	// 10|2：star 福利组 ×0.06 → open-0.14；gpt-6.2-sol 输入 0.12× / 加权 0.119995963359854912 / 安全垫 +0.02× / 收入 $0.28、毛利 $0.04。
	var pair *Pair
	for i := range got.Pairs {
		if got.Pairs[i].ID == "10|2" {
			pair = &got.Pairs[i]
		}
	}
	if pair == nil {
		t.Fatal("pair 10|2 missing")
	}
	if pair.Status != StatusClear || pair.Evidence != EvidencePriced || pair.Inverted || pair.WeightedInverted {
		t.Errorf("pair 10|2 status = %s/%s inverted=%v/%v", pair.Status, pair.Evidence, pair.Inverted, pair.WeightedInverted)
	}
	if pair.MaxEquivalent == nil || *pair.MaxEquivalent != "0.12" || pair.MaxEquivalentModel == nil || *pair.MaxEquivalentModel != "gpt-6.2-sol" || pair.MaxEquivalentClass == nil || *pair.MaxEquivalentClass != "input" {
		t.Errorf("pair 10|2 maxEquivalent = %v/%v/%v", pair.MaxEquivalent, pair.MaxEquivalentModel, pair.MaxEquivalentClass)
	}
	if pair.MaxWeightedEquivalent == nil || *pair.MaxWeightedEquivalent != "0.119995963359854912" {
		t.Errorf("pair 10|2 maxWeightedEquivalent = %v", pair.MaxWeightedEquivalent)
	}
	if pair.WorstEquivalent == nil || *pair.WorstEquivalent != "0.12" || pair.MinHeadroom == nil || *pair.MinHeadroom != "0.02" || pair.NominalHeadroom == nil || *pair.NominalHeadroom != "0.08" || pair.ZeroHeadroom {
		t.Errorf("pair 10|2 headroom = worst %v min %v nominal %v zero=%v", pair.WorstEquivalent, pair.MinHeadroom, pair.NominalHeadroom, pair.ZeroHeadroom)
	}
	if pair.TrafficRows != 1849 || pair.ActualCostUSD == nil || *pair.ActualCostUSD != "14.350303782" ||
		pair.DownstreamRevenueUSD == nil || *pair.DownstreamRevenueUSD != "29.792255878" ||
		pair.ModeledMarginUSD == nil || *pair.ModeledMarginUSD != "15.441952096" ||
		pair.ModeledMarginPct == nil || *pair.ModeledMarginPct != "51.83210079570732398" {
		t.Errorf("pair 10|2 window amounts = rows %d actual %v revenue %v margin %v pct %v", pair.TrafficRows, pair.ActualCostUSD, pair.DownstreamRevenueUSD, pair.ModeledMarginUSD, pair.ModeledMarginPct)
	}
	if pair.RevenueRowsKnown != 1849 || pair.RevenueRowsUnknown != 0 {
		t.Errorf("pair 10|2 revenue rows = %d/%d", pair.RevenueRowsKnown, pair.RevenueRowsUnknown)
	}
	var sol *PairClass
	for i := range pair.Classes {
		c := &pair.Classes[i]
		if c.Model == "gpt-6.2-sol" && c.Class == "input" {
			sol = c
		}
	}
	if sol == nil {
		t.Fatal("pair 10|2 gpt-6.2-sol input class missing")
	}
	if sol.StandardPrice == nil || *sol.StandardPrice != "2" || sol.DownstreamRevenuePerMillion == nil || *sol.DownstreamRevenuePerMillion != "0.28" ||
		sol.DownstreamWeightedRevenuePerMillion == nil || *sol.DownstreamWeightedRevenuePerMillion != "0.28" ||
		sol.MarginPerMillion == nil || *sol.MarginPerMillion != "0.04" || sol.MarginMultiplier == nil || *sol.MarginMultiplier != "0.02" ||
		sol.WeightedMarginPerMillion == nil || *sol.WeightedMarginPerMillion != "0.040008073280290176" ||
		sol.WeightedMarginMultiplier == nil || *sol.WeightedMarginMultiplier != "0.020004036640145088" ||
		sol.Status != modelsdev.StatusBelow || sol.WeightedStatus != modelsdev.StatusBelow || sol.Reason != "" || sol.WeightedReason != "" {
		t.Errorf("gpt-6.2-sol input class = %+v", *sol)
	}
	// 22|2：magic Pro/Team ×0.14 == 上限 ×0.14 → 零安全垫、无对账样本、仅风险提示（不是倒挂）。
	var zero *Pair
	for i := range got.Pairs {
		if got.Pairs[i].ID == "22|2" {
			zero = &got.Pairs[i]
		}
	}
	if zero == nil {
		t.Fatal("pair 22|2 missing")
	}
	if zero.Status != StatusUnverified || zero.Evidence != EvidenceNone || zero.Inverted || !zero.ZeroHeadroom || zero.MinHeadroom != nil {
		t.Errorf("pair 22|2 = status %s evidence %s inverted=%v zero=%v minHeadroom=%v", zero.Status, zero.Evidence, zero.Inverted, zero.ZeroHeadroom, zero.MinHeadroom)
	}
	if zero.NominalHeadroom == nil || *zero.NominalHeadroom != "0" || zero.TrafficRows != 0 || zero.ActualCostUSD != nil || zero.DownstreamRevenueUSD != nil || zero.ModeledMarginUSD != nil || zero.ModeledMarginPct != nil {
		t.Errorf("pair 22|2 amounts = nominal %v rows %d actual %v revenue %v margin %v pct %v", zero.NominalHeadroom, zero.TrafficRows, zero.ActualCostUSD, zero.DownstreamRevenueUSD, zero.ModeledMarginUSD, zero.ModeledMarginPct)
	}
}
