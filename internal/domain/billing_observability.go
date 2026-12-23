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

// BillingBackfillScope 是回填明细页的游标作用域：在 BillingScope 的全部字段之上，
// 补充 billing_tasks 的头部/尾部/检查点/回看游标与窗口读取计数。
// 内嵌 BillingScope 由 encoding/json 展平，字段名与 /billing-sync 的 scope 一致。
type BillingBackfillScope struct {
	BillingScope
	// TaskModel 是 billing_tasks.model 的原始拼写（区分大小写，FR-BILL-046）。
	// Model 仍是按当前映射归一的展示名；手动修复必须用 TaskModel 精确指向任务，
	// 否则同账号/同业务日的大小写变体（如 DeepSeek-V4.1-Flash 与 deepseek-v4.1-flash）
	// 会被误认成同一个任务。
	TaskModel string `json:"taskModel"`
	// 头部（本轮冻结的最高位置）：head_time 为空 → null；headId 0 表示尚未首读。
	HeadTime *time.Time `json:"headTime"`
	HeadID   int64      `json:"headId"`
	// 尾部（上一次扫描到的最旧位置）：尚未扫描到尾部时 tailTime 为 null、tailId 为 0。
	TailTime *time.Time `json:"tailTime"`
	TailID   int64      `json:"tailId"`
	// Lookback 表示本轮正在从尾部回看，直到越过 checkpoint。
	Lookback bool `json:"lookback"`
	// 检查点（命中后用于结束本轮回看）：未建立检查点时 checkpointTime 为 null、checkpointId 为 0。
	CheckpointTime *time.Time `json:"checkpointTime"`
	CheckpointID   int64      `json:"checkpointId"`
	CheckpointHit  bool       `json:"checkpointHit"`
	// CursorVersion 是 optimistic CAS 版本；任何游标重置都会递增。
	CursorVersion int64 `json:"cursorVersion"`
	// ActiveUntil 是任务活动窗口截止时间；为空 → null。
	ActiveUntil *time.Time `json:"activeUntil"`
	// ReadsInWindow 是该 (accountId, model, day) 在最近 24 小时内的全部遥测读取条数
	// （committed + failed），不受 reads 的 200 条上限影响。
	ReadsInWindow int `json:"readsInWindow"`
}

// BillingBackfillRead 是回填明细页的一条页读取遥测事件（最近 24 小时，最新在前，最多 200 条）。
// 游标结果字段来自 worker 提交/失败落状态时的采样；旧遥测行缺列时：
// nextPage=null、checkpointId=0、checkpointTime=null、nextAt=null、scanCount=0、
// checkpointHit=false、approximate=false，不伪造数据。
type BillingBackfillRead struct {
	ReadID      string `json:"readId"`
	AccountID   int64  `json:"accountId"`
	AccountName string `json:"accountName"`
	SiteID      int64  `json:"siteId"`
	SiteName    string `json:"siteName"`
	Model       string `json:"model"`
	// TaskModel 是写入遥测时的任务原始拼写（区分大小写），用于把读取事件精确归到
	// 对应大小写变体任务；Model 仍是按当前映射归一的展示名（FR-BILL-046）。
	TaskModel      string     `json:"taskModel"`
	Day            string     `json:"day"`
	Page           int        `json:"page"`
	PageSize       int        `json:"pageSize"`
	Outcome        string     `json:"outcome"`
	Records        int        `json:"records"`
	Total          int        `json:"total"`
	ElapsedMs      int64      `json:"elapsedMs"`
	ErrorCode      string     `json:"errorCode"`
	At             time.Time  `json:"at"`
	NextPage       *int       `json:"nextPage"`
	ScanCount      int        `json:"scanCount"`
	CheckpointHit  bool       `json:"checkpointHit"`
	Approximate    bool       `json:"approximate"`
	CheckpointID   int64      `json:"checkpointId"`
	CheckpointTime *time.Time `json:"checkpointTime"`
	NextAt         *time.Time `json:"nextAt"`
}

// BillingBackfillDetail 是 GET /api/v1/admin/billing/backfill-detail 的只读响应。
// 以 BillingOverview 的聚合（enabled/freshness/generatedAt/pendingByModel/ledger/readTelemetry）
// 为基础，补充游标作用域 scopes 与最近 24 小时的页读取事件 reads；不写库、不联网。
// 注意：与 BillingOverview 不同，这里不返回 hourly 事件序列。
type BillingBackfillDetail struct {
	Enabled        bool                   `json:"enabled"`
	Freshness      ConsumptionFreshness   `json:"freshness"`
	GeneratedAt    string                 `json:"generatedAt"`
	PendingByModel []BillingPendingBucket `json:"pendingByModel"`
	Ledger         BillingLedgerSummary   `json:"ledger"`
	ReadTelemetry  *BillingReadTelemetry  `json:"readTelemetry"`
	Scopes         []BillingBackfillScope `json:"scopes"`
	Reads          []BillingBackfillRead  `json:"reads"`
}
