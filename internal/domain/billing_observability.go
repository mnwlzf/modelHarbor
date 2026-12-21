package domain

import "time"

// BillingPendingBucket 是待回写队列按 (账号, 模型) 聚合后的数量（FR-BILL-037）。
// 仅用于观察页面，不改变任何对账状态或金额口径。
type BillingPendingBucket struct {
	AccountID   int64  `json:"accountId"`
	AccountName string `json:"accountName"`
	Model       string `json:"model"`
	Rows        int    `json:"rows"`
}

// BillingOverviewHour 是一个业务时区自然小时的入队与回写事件计数。
// Start 是该小时的起点（含），Arrivals 统计 queued_at，Matched 统计 matched_at；
// 两者都是事件量，不是同一批记录的队列余额。
type BillingOverviewHour struct {
	Start    time.Time `json:"start"`
	Arrivals int       `json:"arrivals"`
	Matched  int       `json:"matched"`
}

// BillingLedgerSummary 是只读账本缓存核对结果（FR-BILL-037）。
type BillingLedgerSummary struct {
	Rows            int `json:"rows"`
	Conflicts       int `json:"conflicts"`
	Expired         int `json:"expired"`
	PendingKeyMatch int `json:"pendingKeyMatch"`
}

// BillingReadTelemetry 是最近分页读取的耗时汇总（FR-BILL-037）。
// Samples 为 0 时调用方必须展示未知，不能把缺省耗时写成 0。
type BillingReadTelemetry struct {
	WindowHours int   `json:"windowHours"`
	Samples     int   `json:"samples"`
	Failures    int   `json:"failures"`
	AvgMs       int64 `json:"avgMs"`
	P50Ms       int64 `json:"p50Ms"`
	P90Ms       int64 `json:"p90Ms"`
	P95Ms       int64 `json:"p95Ms"`
	MaxMs       int64 `json:"maxMs"`
}

// BillingOverview 是日志探针「值班总览」的只读响应（FR-BILL-037 / FR-UI-029）。
// 只暴露采集队列、缓存核对与耗时观测，不包含金额口径，全部来自本地库。
type BillingOverview struct {
	BillingSync
	PendingByModel []BillingPendingBucket `json:"pendingByModel"`
	Hourly         []BillingOverviewHour  `json:"hourly"`
	Ledger         BillingLedgerSummary   `json:"ledger"`
	ReadTelemetry  *BillingReadTelemetry  `json:"readTelemetry"`
}
