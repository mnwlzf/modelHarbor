package domain

import "testing"

// DEC-030：采集默认参数按 Sub2API 面板限流默认值标定。
//
// Sub2API 的 PanelRateLimiter 默认（setting_panel_rate_limit.go）：
//   - 认证面板全局 UserRPM = 240 次/分钟/用户；
//   - 重查询 HeavyRPM = 60 次/分钟/用户（/api/v1/usage 所在用户路由组）；
//   - 一次 usage GET 同时消耗两档；窗口固定 1 分钟。
//
// 本测试锁定：默认翻页间隔的最坏峰值不超过 Heavy 的一半，预算不超过
// 翻页节拍能给出的能力，且至少能覆盖 20 个作用域的稳态轮询。
func TestDefaultBillingScheduleMatchesSub2APIPanelRateLimitDefaults(t *testing.T) {
	sched := DefaultBillingSchedule()
	if err := sched.Validate(); err != nil {
		t.Fatalf("DefaultBillingSchedule invalid: %v", err)
	}

	const (
		sub2APIGlobalRPM = 240
		sub2APIHeavyRPM  = 60
	)
	// 抖动只会增大间隔，所以最坏峰值由 pageIntervalSeconds 决定。
	peakPerMinute := 60 / sched.PageIntervalSeconds
	if peakPerMinute*2 > sub2APIHeavyRPM {
		t.Fatalf("peak %d/min must leave at least half of Sub2API HeavyRPM %d/min unused", peakPerMinute, sub2APIHeavyRPM)
	}
	if peakPerMinute > sub2APIGlobalRPM {
		t.Fatalf("peak %d/min exceeds Sub2API UserRPM %d/min", peakPerMinute, sub2APIGlobalRPM)
	}
	if sched.AccountBudgetPerHour > peakPerMinute*60 {
		t.Fatalf("account budget %d/h exceeds pacing capacity %d/h", sched.AccountBudgetPerHour, peakPerMinute*60)
	}
	if sched.OriginBudgetPerHour < sched.AccountBudgetPerHour {
		t.Fatalf("origin budget %d/h must not be below account budget %d/h", sched.OriginBudgetPerHour, sched.AccountBudgetPerHour)
	}

	// 稳态：每个 (账号,模型,日) 作用域每轮读 2 页（命中检查点 + 一页 lookback）。
	roundsPerHour := 3600 / sched.RoundIntervalSeconds
	const steadyScopes = 20
	if need := 2 * roundsPerHour * steadyScopes; sched.AccountBudgetPerHour < need {
		t.Fatalf("account budget %d/h cannot sustain %d scopes at 2 pages/round (%d/h)", sched.AccountBudgetPerHour, steadyScopes, need)
	}

	// 默认页大小取中间档 50：减少翻页次数并扩大 OFFSET 漂移余量，同时
	// 不把单页 JSON/事务体积直接推到契约上限；100 仍允许按账号显式选择。
	if DefaultBillingPageSize != 50 {
		t.Fatalf("DefaultBillingPageSize = %d, want 50", DefaultBillingPageSize)
	}
	found := false
	for _, size := range BillingPageSizes {
		if size == DefaultBillingPageSize {
			found = true
		}
	}
	if !found {
		t.Fatalf("DefaultBillingPageSize %d is not in BillingPageSizes %v", DefaultBillingPageSize, BillingPageSizes)
	}
	found = false
	for _, size := range BillingPageSizes {
		if size == 100 {
			found = true
		}
	}
	if !found {
		t.Fatalf("BillingPageSizes %v must keep 100 as an opt-in page size", BillingPageSizes)
	}
}
