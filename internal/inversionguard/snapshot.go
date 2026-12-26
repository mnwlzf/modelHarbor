package inversionguard

import (
	"encoding/json"
	"time"

	"modelharbor/internal/domain"
	"modelharbor/internal/downstreamcheck"
	"modelharbor/internal/modelsdev"
)

// 倒挂事件归档快照（FR-BILL-050）。快照在写入归档事件的同一事务之前生成，事件写入后
// 不再修改；包含触发时的完整 pair 判定（含逐价类价格、毛利与原因）与窗口口径，
// 因此归档详情不需要回查之后的账单、价格、Key 名称或路由。
const (
	IncidentTriggerInitial = "initial_detection"
	IncidentTriggerFresh   = "fresh_evidence"
	IncidentTriggerManual  = "manual_disable"
)

// IncidentSnapshot 是冻结在归档事件里的自包含判定快照。
type IncidentSnapshot struct {
	Schema       int                         `json:"schema"`
	CapturedAt   string                      `json:"capturedAt"`
	Trigger      string                      `json:"trigger"`
	Source       string                      `json:"source"`
	Window       domain.PricingWindow        `json:"window"`
	Billing      downstreamcheck.Billing     `json:"billing"`
	Pair         downstreamcheck.Pair        `json:"pair"`
	Model        string                      `json:"model"`
	ModelClasses []downstreamcheck.PairClass `json:"classes"`
	Verdict      IncidentVerdict             `json:"verdict"`
}

// IncidentVerdict 是本事件触发时该模型的倒挂结论摘要。
type IncidentVerdict struct {
	Status                    string `json:"status"`
	Inverted                  bool   `json:"inverted"`
	WeightedInverted          bool   `json:"weightedInverted"`
	InvertedClasses           int    `json:"invertedClasses"`
	WeightedInvertedClasses   int    `json:"weightedInvertedClasses"`
	ComparableClasses         int    `json:"comparableClasses"`
	WeightedComparableClasses int    `json:"weightedComparableClasses"`
	Evidence                  string `json:"evidence"`
}

// snapshotForTriple 从倒挂报告中截取指定三元组的冻结快照。只有该模型至少存在一个
// 当前档或加权倒挂价类时 ok=true（与自动巡检触发口径一致）。
func snapshotForTriple(report downstreamcheck.Report, keyID, tokenID int64, model, trigger string, now time.Time) (string, bool) {
	model = domain.NormalizeModelName(model)
	if model == "" {
		return "", false
	}
	var pair *downstreamcheck.Pair
	for i := range report.Pairs {
		if report.Pairs[i].DownstreamKeyID == keyID && report.Pairs[i].UpstreamTokenID == tokenID {
			pair = &report.Pairs[i]
			break
		}
	}
	if pair == nil {
		return "", false
	}
	classes := make([]downstreamcheck.PairClass, 0)
	verdict := IncidentVerdict{Status: modelsdev.StatusInverted, Evidence: pair.Evidence}
	for _, class := range pair.Classes {
		if domain.NormalizeModelName(class.Model) != model {
			continue
		}
		classes = append(classes, class)
		if class.EquivalentMultiplier != nil {
			verdict.ComparableClasses++
		}
		if class.WeightedEquivalentMultiplier != nil {
			verdict.WeightedComparableClasses++
		}
		if class.Status == modelsdev.StatusInverted {
			verdict.InvertedClasses++
			verdict.Inverted = true
		}
		if class.WeightedStatus == modelsdev.StatusInverted {
			verdict.WeightedInvertedClasses++
			verdict.WeightedInverted = true
		}
	}
	if !verdict.Inverted && !verdict.WeightedInverted {
		return "", false
	}
	snapshot := IncidentSnapshot{
		Schema:       1,
		CapturedAt:   now.UTC().Format(time.RFC3339Nano),
		Trigger:      trigger,
		Source:       domain.InversionBlockSourceAuto,
		Window:       report.Window,
		Billing:      report.Billing,
		Pair:         *pair,
		Model:        model,
		ModelClasses: classes,
		Verdict:      verdict,
	}
	raw, err := json.Marshal(snapshot)
	if err != nil {
		return "", false
	}
	return string(raw), true
}
