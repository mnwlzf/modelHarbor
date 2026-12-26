package inversionguard

import (
	"encoding/json"
	"strings"
	"testing"
	"time"

	"modelharbor/internal/domain"
	"modelharbor/internal/downstreamcheck"
	"modelharbor/internal/modelsdev"
)

func strp(v string) *string { return &v }

// FR-BILL-050：自动事件冻结的归档快照必须自包含触发时的窗口、口径、pair 身份、
// 金额与逐价类价格/毛利/原因；后续修改报表对象不影响已生成的 JSON 字符串。
func TestSnapshotForTripleFreezesSelfContainedDetail(t *testing.T) {
	now := time.Date(2026, 12, 26, 10, 0, 0, 0, time.UTC)
	report := downstreamcheck.Report{
		Window:  domain.PricingWindow{Start: "2026-12-20", End: "2026-12-26", Days: 7, TimeZone: "Asia/Shanghai"},
		Billing: downstreamcheck.DefaultBilling(),
		Pairs: []downstreamcheck.Pair{
			{
				ID: "14|1", DownstreamKeyID: 1, UpstreamTokenID: 14, Evidence: downstreamcheck.EvidencePriced,
				Status: downstreamcheck.StatusInverted, Inverted: true, WeightedInverted: true,
				InvertedClasses: 1, WeightedInvertedClasses: 1, ComparableClasses: 2, WeightedComparableClasses: 2,
				Upstream:    downstreamcheck.UpstreamRef{TokenID: 14, TokenName: "plus分组", SiteID: 5, SiteName: "magic", AccountID: 5, AccountName: "magic-lc", Rate: strp("0.12"), RateSource: "snapshot"},
				Downstream:  downstreamcheck.DownstreamRef{KeyID: 1, Name: "自开发-openai-0.14", Prefix: "sk-test", MaxRate: strp("0.14"), BillingRate: strp("0.14"), BillingLabel: "官方标准价 × 0.14"},
				TrafficRows: 169, ActualCostUSD: strp("12.34"), DownstreamRevenueUSD: strp("11.00"), ModeledMarginUSD: strp("-1.34"), ModeledMarginPct: strp("-12.18"),
				Classes: []downstreamcheck.PairClass{
					{
						Model: "gpt-6.3-astra", Class: "input", StandardPrice: strp("10"), UpstreamCurrent: strp("4"),
						UpstreamWeighted: strp("4.5"), DiscountedCurrent: strp("2.1"), DiscountedWeighted: strp("2.16"),
						EquivalentMultiplier: strp("0.21"), WeightedEquivalentMultiplier: strp("0.216"), DownstreamBillingRate: "0.14",
						DownstreamRevenuePerMillion: strp("1.4"), DownstreamWeightedRevenuePerMillion: strp("1.4"),
						MarginPerMillion: strp("-0.7"), WeightedMarginPerMillion: strp("-0.76"),
						MarginMultiplier: strp("-0.07"), WeightedMarginMultiplier: strp("-0.076"),
						Status: modelsdev.StatusInverted, WeightedStatus: modelsdev.StatusInverted,
						Reason: downstreamcheck.ReasonUpstreamCostAboveDownstreamRate, WeightedReason: downstreamcheck.ReasonWeightedUpstreamCostAboveDownstreamRate,
					},
					{Model: "gpt-6.3-astra", Class: "output", EquivalentMultiplier: strp("0.1"), WeightedEquivalentMultiplier: strp("0.1"), StandardPrice: strp("20"), DiscountedCurrent: strp("2"), MarginPerMillion: strp("0.8"), Status: modelsdev.StatusBelow, WeightedStatus: modelsdev.StatusBelow, DownstreamBillingRate: "0.14"},
					{Model: "other-model", Class: "input", Status: modelsdev.StatusInverted, WeightedStatus: modelsdev.StatusInverted},
				},
			},
		},
	}
	raw, ok := snapshotForTriple(report, 1, 14, " GPT-6.3-ASTRA ", IncidentTriggerFresh, now)
	if !ok {
		t.Fatal("snapshotForTriple rejected inverted triple")
	}
	var snap IncidentSnapshot
	if err := json.Unmarshal([]byte(raw), &snap); err != nil {
		t.Fatalf("snapshot is not valid JSON: %v", err)
	}
	if snap.Schema != 1 || snap.Trigger != IncidentTriggerFresh || snap.Source != domain.InversionBlockSourceAuto ||
		snap.CapturedAt != "2026-12-26T10:00:00Z" || snap.Model != "gpt-6.3-astra" {
		t.Fatalf("snapshot header = %+v", snap)
	}
	if snap.Window.Start != "2026-12-20" || snap.Window.Days != 7 || snap.Billing.Mode != downstreamcheck.BillingMode {
		t.Fatalf("snapshot window/billing = %+v / %+v", snap.Window, snap.Billing)
	}
	if snap.Pair.ID != "14|1" || snap.Pair.Upstream.TokenName != "plus分组" || snap.Pair.Upstream.SiteName != "magic" ||
		snap.Pair.Upstream.AccountName != "magic-lc" || snap.Pair.Downstream.Name != "自开发-openai-0.14" ||
		snap.Pair.TrafficRows != 169 || snap.Pair.ActualCostUSD == nil || *snap.Pair.ActualCostUSD != "12.34" ||
		snap.Pair.ModeledMarginUSD == nil || *snap.Pair.ModeledMarginUSD != "-1.34" {
		t.Fatalf("snapshot pair identity/amounts = %+v", snap.Pair)
	}
	if len(snap.ModelClasses) != 2 || len(snap.Pair.Classes) != 3 {
		t.Fatalf("snapshot classes: model=%d pair=%d, want 2/3", len(snap.ModelClasses), len(snap.Pair.Classes))
	}
	if snap.Verdict.Status != modelsdev.StatusInverted || !snap.Verdict.Inverted || !snap.Verdict.WeightedInverted ||
		snap.Verdict.InvertedClasses != 1 || snap.Verdict.WeightedInvertedClasses != 1 ||
		snap.Verdict.ComparableClasses != 2 || snap.Verdict.WeightedComparableClasses != 2 ||
		snap.Verdict.Evidence != downstreamcheck.EvidencePriced {
		t.Fatalf("snapshot verdict = %+v", snap.Verdict)
	}
	input := snap.ModelClasses[0]
	if input.Class != "input" || input.StandardPrice == nil || *input.StandardPrice != "10" ||
		input.EquivalentMultiplier == nil || *input.EquivalentMultiplier != "0.21" ||
		input.MarginPerMillion == nil || *input.MarginPerMillion != "-0.7" ||
		input.DownstreamBillingRate != "0.14" || input.Reason != downstreamcheck.ReasonUpstreamCostAboveDownstreamRate {
		t.Fatalf("snapshot input class lost frozen details: %+v", input)
	}
	// 未知金额保持 null，不补 0。
	if snap.ModelClasses[1].UpstreamCurrent != nil || snap.ModelClasses[1].WeightedMarginPerMillion != nil ||
		snap.ModelClasses[1].DiscountedWeighted != nil {
		t.Fatalf("unknown values were fabricated: %+v", snap.ModelClasses[1])
	}
	// 原始报表对象之后被改写，已生成快照字符串不随之变化。
	report.Pairs[0].Upstream.TokenName = "改名后的上游"
	report.Pairs[0].Status = downstreamcheck.StatusClear
	report.Pairs[0].Classes[0].Status = modelsdev.StatusBelow
	var again IncidentSnapshot
	if err := json.Unmarshal([]byte(raw), &again); err != nil || again.Pair.Upstream.TokenName != "plus分组" {
		t.Fatalf("frozen snapshot depended on live object: %+v err=%v", again.Pair.Upstream, err)
	}
}

func TestSnapshotForTripleRejectsNonInvertedUnknownAndMissing(t *testing.T) {
	now := time.Date(2026, 12, 26, 10, 0, 0, 0, time.UTC)
	report := downstreamcheck.Report{Pairs: []downstreamcheck.Pair{{
		ID: "7|3", DownstreamKeyID: 3, UpstreamTokenID: 7, Inverted: true, Status: downstreamcheck.StatusInverted,
		Classes: []downstreamcheck.PairClass{
			{Model: "gpt-6.3-astra", Class: "input", Status: modelsdev.StatusBelow, WeightedStatus: modelsdev.StatusUnavailable},
			// 仅其它模型倒挂：不能为未倒挂的目标模型建档。
			{Model: "other-model", Class: "input", Status: modelsdev.StatusInverted, WeightedStatus: modelsdev.StatusInverted},
		},
	}}}
	if raw, ok := snapshotForTriple(report, 3, 7, "gpt-6.3-astra", IncidentTriggerInitial, now); ok || raw != "" {
		t.Fatalf("non-inverted model produced snapshot: ok=%v raw=%s", ok, raw)
	}
	if raw, ok := snapshotForTriple(report, 3, 8, "gpt-6.3-astra", IncidentTriggerInitial, now); ok || raw != "" {
		t.Fatalf("missing pair produced snapshot: ok=%v raw=%s", ok, raw)
	}
	if raw, ok := snapshotForTriple(report, 3, 7, " ", IncidentTriggerInitial, now); ok || raw != "" {
		t.Fatalf("empty model produced snapshot: ok=%v raw=%s", ok, raw)
	}
	// 仅加权档倒挂同样触发（与巡检 InvertedTriples 口径一致）。
	report.Pairs[0].Classes[0].WeightedStatus = modelsdev.StatusInverted
	report.Pairs[0].Classes[0].WeightedEquivalentMultiplier = strp("0.2")
	raw, ok := snapshotForTriple(report, 3, 7, "gpt-6.3-astra", IncidentTriggerInitial, now)
	if !ok || !strings.Contains(raw, `"weightedInverted":true`) {
		t.Fatalf("weighted-only inverted snapshot: ok=%v raw=%s", ok, raw)
	}
	var snap IncidentSnapshot
	if err := json.Unmarshal([]byte(raw), &snap); err != nil {
		t.Fatalf("decode weighted snapshot: %v", err)
	}
	if snap.Verdict.Inverted || !snap.Verdict.WeightedInverted || snap.Verdict.WeightedInvertedClasses != 1 || len(snap.ModelClasses) != 1 {
		t.Fatalf("weighted-only verdict = %+v classes=%d", snap.Verdict, len(snap.ModelClasses))
	}
	// Pair 内其它模型的价类不进入本事件的摘要 classes（但完整 pair 仍保留作背景）。
	if snap.ModelClasses[0].Model != "gpt-6.3-astra" {
		t.Fatalf("snapshot classes include other models: %+v", snap.ModelClasses)
	}
}
