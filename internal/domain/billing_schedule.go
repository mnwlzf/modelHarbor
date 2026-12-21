package domain

// BillingSchedule is the global billing collection schedule; durations are in seconds.
type BillingSchedule struct {
	FirstReadDelaySeconds int `json:"firstReadDelaySeconds"`
	PageIntervalSeconds   int `json:"pageIntervalSeconds"`
	JitterSeconds         int `json:"jitterSeconds"`
	RoundIntervalSeconds  int `json:"roundIntervalSeconds"`
	AccountBudgetPerHour  int `json:"accountBudgetPerHour"`
	OriginBudgetPerHour   int `json:"originBudgetPerHour"`
}

// DefaultBillingSchedule returns the defaults documented in FR-BILL-003.
//
// 默认值按 Sub2API 面板限流默认值标定（DEC-026）：重查询
// HeavyRPM=60 次/分钟/用户、全局面板 UserRPM=240 次/分钟/用户；
// 一次 /api/v1/usage 读取同时消耗两档。翻页 2 秒 + 0–1 秒抖动使峰值
// 不超过 30 次/分钟（Heavy 的一半），给同一凭证的面板操作留出余量。
// 账号/同源小时预算是异常配置的兜底上限；轮间隔 5 分钟保证稳态
// 单作用域每轮只需 2 页（命中检查点 + 一页 lookback）。
func DefaultBillingSchedule() BillingSchedule {
	return BillingSchedule{
		FirstReadDelaySeconds: 90, PageIntervalSeconds: 2, JitterSeconds: 1,
		RoundIntervalSeconds: 300, AccountBudgetPerHour: 1200, OriginBudgetPerHour: 1800,
	}
}

const CodeInvalidBillingSchedule = "invalid_billing_schedule"

// Validate rejects unsupported administrator overrides. Legacy environment values
// are read as configured and do not go through this validation.
func (s BillingSchedule) Validate() error {
	for _, f := range []struct {
		name            string
		value, min, max int
	}{
		{"firstReadDelaySeconds", s.FirstReadDelaySeconds, 0, 86400},
		{"pageIntervalSeconds", s.PageIntervalSeconds, 1, 86400},
		{"jitterSeconds", s.JitterSeconds, 1, 3600},
		{"roundIntervalSeconds", s.RoundIntervalSeconds, 1, 86400},
		{"accountBudgetPerHour", s.AccountBudgetPerHour, 1, 3600},
		{"originBudgetPerHour", s.OriginBudgetPerHour, 1, 3600},
	} {
		if f.value < f.min || f.value > f.max {
			return Invalid(CodeInvalidBillingSchedule, "%s 必须是 %d–%d 之间的整数", f.name, f.min, f.max)
		}
	}
	return nil
}
