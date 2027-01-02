// Package domain 中与上游账单对账相关的共享类型与精确十进制工具（MH-SPEC-07）。
//
// 约定（AGENTS.md §3 / MH-SPEC-07 §1.3）：
//   - 上游金额是美元十进制字符串，可为未知（nil）；**禁止 float**，不得把未知写成 0。
//   - 四段费用之和 = 标准费用；标准费用 × 倍率 = 实际费用；不一致只标记，不改写原值。
//   - 本地额度（int64 微单位）与上游美元账单是两套账，互不冲抵。
package domain

import (
	"errors"
	"fmt"
	"math/big"
	"strings"
	"time"
)

// 对账状态（MH-SPEC-10 §5.4 / FR-BILL-001）。
const (
	BillingStatusPending       = "pending"
	BillingStatusMatched       = "matched"
	BillingStatusExpired       = "expired"
	BillingStatusUnmatchable   = "unmatchable"
	BillingStatusDetached      = "detached"
	BillingStatusNotApplicable = "not_applicable"
	// BillingStatusPaused 用于对外状态展示，不落 billing_pending.status；采集暂停走 billing_gates。
	BillingStatusPaused = "paused"
)

// 对账来源与费用来源。
const (
	BillingSourceSub2APIUsageLog = "sub2api_usage_log"

	CostSourceActual         = "actual"
	CostSourceRateDerived    = "rate_derived"
	CostSourceQuotaDerived   = "quota_derived"
	CostSourceExplicitReject = "explicit_rejection"
	CostSourceUnknown        = "unknown"
)

// costCheck 取值（FR-BILL-013）。
const (
	CostCheckOK                 = "ok"
	CostCheckIncomplete         = "incomplete"
	CostCheckComponentsMismatch = "components_mismatch"
	CostCheckRateMismatch       = "rate_mismatch"
)

// 对账无法完成的原因码（写入 UpstreamBilling.ReconcileError）。
const (
	ReconcileMissingResponse = "upstream_response_missing"
	ReconcileMissingClientID = "upstream_client_request_id_missing"
	ReconcileWindowExpired   = "reconciliation_window_expired"
	ReconcileAccountDeleted  = "account_deleted"
	ReconcileIdentityChanged = "management_identity_changed"
	ReconcileNoPending       = "no_matching_pending"
	ReconcileMultiplePending = "multiple_pending"
	ReconcileConflict        = "ledger_conflict"
)

// 新增错误码（MH-SPEC-10 §5.1 中已登记，本仓库补常量）。
const (
	CodeInvalidRange    = "invalid_range"
	CodeInvalidLimit    = "invalid_limit"
	CodeInvalidPageSize = "invalid_page_size"
	// FR-BILL-046：账单游标手动修复的稳定错误码。
	CodeInvalidBillingRepair  = "invalid_billing_repair"
	CodeBillingTaskNotFound   = "billing_task_not_found"
	CodeBillingCursorConflict = "billing_cursor_conflict"
)

// BillingPageSizes 是允许的每账号页大小（FR-BILL-011）。
var BillingPageSizes = []int{20, 50, 100}

// DefaultBillingPageSize 是未保存 billing_options 的账号使用的页大小
// （FR-BILL-011；DEC-030）。默认取中间档 50：相比旧默认 20 减少翻页次数、
// 降低头部新插入造成整页 OFFSET 重叠的概率，同时把单页 JSON 与事务体积
// 控制在更保守的范围；100 仍允许按账号显式选择。
const DefaultBillingPageSize = 50

// BillingAllModelsLabel 是账号日任务（一次扫描当天全部模型）在只读 API/遥测/日志中的
// 展示键；不是 billing_day_tasks 的身份列。前端将其本地化为「全部模型」。
const BillingAllModelsLabel = "*"

// BillingStalledNoProgressReads 是游标“反复回读无进展”的告警阈值（FR-BILL-037 /
// FR-UI-029）：连续至少该次数已提交的读取仍停在同一页且游标状态完全未推进。
// 单次整页重叠重试可能是瞬时 OFFSET 漂移，不直接告警；正常 lookback 会翻页或
// 完成本轮，NoProgressReads 恒为 0，不进入该判定。
const BillingStalledNoProgressReads = 3

// BillingCheckpointAbandonAfterMisses 是自动放弃旧检查点前的连续缺失轮次数（FR-BILL-005）：
// 每完成一次“到末页仍未认证旧检查点”的扫描记 1 次；连续达到该次数说明旧检查点对应的
// 记录在上游已不可见（例如上游清理了当日 usage），任务清除旧检查点并标 approximate 后
// 重新建立基线，而不是每 30 分钟无限空转。手动修复（FR-BILL-046）可立即执行同一出口。
const BillingCheckpointAbandonAfterMisses = 3

// 账单任务游标相关的原因码（写入 billing_tasks.last_error）。
const (
	BillingErrorCheckpointMissing   = "checkpoint_missing"
	BillingErrorCheckpointAbandoned = "checkpoint_abandoned"
	// BillingErrorStaleInProgressReset 在途僵尸被 janitor 重置后写入 last_error。
	BillingErrorStaleInProgressReset = "stale_in_progress_reset"
	// BillingErrorHeadWindowExhausted 头部探测达到 H_max 仍未覆盖全部目标，后续交给深扫；
	// 深扫成功提交一页后该标记随 last_error 清空。
	BillingErrorHeadWindowExhausted = "head_window_exhausted"
)

// FR-BILL-046：管理员手动修复账单游标的两种动作。
const (
	// BillingRepairRestartRound 重置本轮扫描游标（page=1、清 head/tail/lookback），
	// 保留旧检查点与 scanCount，下一轮重扫时仍按检查点认证并单调推进。
	BillingRepairRestartRound = "restart_round"
	// BillingRepairClearCheckpoint 在重启本轮的同时清除旧检查点，用于上游已删除
	// 对应记录（checkpoint_missing / checkpoint_abandoned）时重新建立基线。
	BillingRepairClearCheckpoint = "clear_checkpoint"
)

// BillingTaskRepairResult 是手动修复后返回的新任务游标事实（FR-BILL-046）。
type BillingTaskRepairResult struct {
	AccountID             int64     `json:"accountId"`
	Model                 string    `json:"model"`
	Day                   string    `json:"day"`
	Action                string    `json:"action"`
	PreviousCursorVersion int64     `json:"previousCursorVersion"`
	CursorVersion         int64     `json:"cursorVersion"`
	Page                  int       `json:"page"`
	Total                 int       `json:"total"`
	ScanCount             int       `json:"scanCount"`
	CheckpointID          int64     `json:"checkpointId"`
	Approximate           bool      `json:"approximate"`
	NextAt                time.Time `json:"nextAt"`
	RepairedAt            time.Time `json:"repairedAt"`
}

// UpstreamBilling 是一次上游尝试对账后的账单结果，整体以 JSON 存进
// billing_pending.billing。金额字段为十进制字符串；nil 表示上游未提供/未知。
type UpstreamBilling struct {
	Status         string `json:"status,omitempty"`
	Source         string `json:"source,omitempty"`
	RequestID      string `json:"requestId,omitempty"`
	ReconcileError string `json:"reconcileError,omitempty"`

	ActualCostUSD        *string `json:"actualCostUsd"`
	ListedCostUSD        *string `json:"listedCostUsd"`
	InputCostUSD         *string `json:"inputCostUsd"`
	OutputCostUSD        *string `json:"outputCostUsd"`
	CacheReadCostUSD     *string `json:"cacheReadCostUsd"`
	CacheCreationCostUSD *string `json:"cacheCreationCostUsd"`
	RateMultiplier       *string `json:"rateMultiplier"`

	InputTokens         *int64 `json:"inputTokens,omitempty"`
	OutputTokens        *int64 `json:"outputTokens,omitempty"`
	CacheReadTokens     *int64 `json:"cacheReadTokens,omitempty"`
	CacheCreationTokens *int64 `json:"cacheCreationTokens,omitempty"`
	ImageInputTokens    *int64 `json:"imageInputTokens,omitempty"`
	ImageOutputTokens   *int64 `json:"imageOutputTokens,omitempty"`
	QuotaUnits          *int64 `json:"quotaUnits,omitempty"`

	// CostSource：actual / rate_derived / quota_derived / explicit_rejection。
	CostSource string `json:"costSource,omitempty"`
	// CostCheck：ok / incomplete / components_mismatch / rate_mismatch。
	CostCheck string `json:"costCheck,omitempty"`

	LongContextBillingApplied *bool  `json:"longContextBillingApplied,omitempty"`
	ServiceTier               string `json:"serviceTier,omitempty"`
	BillingMode               string `json:"billingMode,omitempty"`
}

// Sub2APIUsageRecord 是上游 GET /api/v1/usage 的一行（FR-BILL-002/004）。
// 金额与倍率按十进制字符串保留；未知为 nil。
type Sub2APIUsageRecord struct {
	ID        int64
	RequestID string
	Model     string
	CreatedAt string // RFC3339Nano

	InputTokens         *int64
	OutputTokens        *int64
	CacheReadTokens     *int64
	CacheCreationTokens *int64
	ImageInputTokens    *int64
	ImageOutputTokens   *int64
	QuotaUnits          *int64
	RequestTimeMs       *int64

	ActualCostUSD        *string
	ListedCostUSD        *string
	InputCostUSD         *string
	OutputCostUSD        *string
	CacheReadCostUSD     *string
	CacheCreationCostUSD *string
	RateMultiplier       *string

	LongContextBillingApplied *bool
	ServiceTier               string
	BillingMode               string
}

// Sub2APIUsagePage 是一页上游 usage 记录与分页元数据。
type Sub2APIUsagePage struct {
	Records  []Sub2APIUsageRecord
	Total    int
	Page     int
	PageSize int
	// Approximate 表示上游 COUNT 与列表不是同一快照，分页几何不一致但行级校验全部通过。
	// 仅账号级宽松读取会置位；此时 total 只作参考，不据此截断本轮。
	Approximate bool
}

// BillingScope 是对账任务的一个 (账号 × 模型 × 业务日) 作用域，用于
// /billing-sync 与 /accounts/{id}/billing-scopes（MH-SPEC-07 FR-BILL-012）。
type BillingScope struct {
	AccountID     int64      `json:"accountId"`
	AccountName   string     `json:"accountName"`
	SiteID        int64      `json:"siteId"`
	SiteName      string     `json:"siteName"`
	Model         string     `json:"model"`
	Day           string     `json:"day"`
	Page          int        `json:"page"`
	PageSize      int        `json:"pageSize"`
	Total         int        `json:"total"`
	ScanCount     int        `json:"scanCount"`
	NextAt        *time.Time `json:"nextAt"`
	LastAt        *time.Time `json:"lastAt"`
	LastError     string     `json:"lastError"`
	Approximate   bool       `json:"approximate"`
	Paused        bool       `json:"paused"`
	PausedReason  string     `json:"pausedReason"`
	CooldownUntil *time.Time `json:"cooldownUntil"`
	// Lookback 表示当前游标处于命中旧检查点后的边界确认阶段（FR-BILL-005）。
	// 正常的 lookback 会继续翻页或完成本轮，不能仅凭 page==2 判为卡死。
	Lookback bool `json:"lookback"`
	// NoProgressReads 是连续多少次已提交读取仍原地重试同一页（page/scan_count/
	// checkpoint/head/tail 均未推进）。正常翻页或完成本轮会归零；Stalled 由
	// NoProgressReads 达到 BillingStalledNoProgressReads 派生。
	NoProgressReads int  `json:"noProgressReads"`
	Stalled         bool `json:"stalled"`
}

// ConsumptionFreshness 是报表页头的新鲜度与暂停信息（FR-BILL-018）。
type ConsumptionFreshness struct {
	LastMatchedAt        *time.Time `json:"lastMatchedAt"`
	LastHeartbeatAt      *time.Time `json:"lastHeartbeatAt"`
	OldestPendingMinutes *int       `json:"oldestPendingMinutes"`
	NextQueryAt          *time.Time `json:"nextQueryAt"`
	TargetDelaySeconds   int        `json:"targetDelaySeconds"`
	PendingRows          int        `json:"pendingRows"`
	// NormalPendingRows 是仍按正常目标延迟衡量的待回写行：来源尝试为 succeeded，
	// 或尝试日志已清理而无法归因（保守计入）。上游失败待确认行不计入该值与
	// 对应的最久等待时间，避免失败孤儿长期冒充回写停滞。
	NormalPendingRows          int  `json:"normalPendingRows"`
	OldestNormalPendingMinutes *int `json:"oldestNormalPendingMinutes"`
	// UpstreamFailedPendingRows 是来源尝试状态为 failed/cancelled/outcome_unknown
	// 的待回写行。它们仍保留 pending 与未知金额，送达上游的 usage 出现后仍可匹配，
	// 但不参与“正常回写停滞”P0 判定。
	UpstreamFailedPendingRows          int      `json:"upstreamFailedPendingRows"`
	OldestUpstreamFailedPendingMinutes *int     `json:"oldestUpstreamFailedPendingMinutes"`
	Paused                             bool     `json:"paused"`
	PauseReasons                       []string `json:"pauseReasons"`
}

// Sub2APIBillingRequestID 把上游客户端关联 ID 折成账本 request_id。
func Sub2APIBillingRequestID(clientID string) string {
	clientID = strings.TrimSpace(clientID)
	if clientID == "" {
		return ""
	}
	return "client:" + clientID
}

// NormalizeDecimalString 校验并规范化一个十进制字符串；接受普通小数与科学计数法，
// 拒绝负数/非法值/超长值。结果去掉多余的尾零，真实零写 "0"。
func NormalizeDecimalString(raw string) (*string, error) {
	s := strings.TrimSpace(raw)
	if s == "" {
		return nil, errors.New("empty decimal")
	}
	if len(s) > 100 {
		return nil, fmt.Errorf("decimal too long")
	}
	r, ok := new(big.Rat).SetString(s)
	if !ok || r.Sign() < 0 {
		return nil, fmt.Errorf("invalid decimal %q", raw)
	}
	out := CostText(r)
	return &out, nil
}

// ParseCost 解析十进制金额字符串；nil/空/非法/负数返回 nil,false。
func ParseCost(raw *string) (*big.Rat, bool) {
	if raw == nil {
		return nil, false
	}
	s := strings.TrimSpace(*raw)
	if s == "" {
		return nil, false
	}
	r, ok := new(big.Rat).SetString(s)
	if !ok || r.Sign() < 0 {
		return nil, false
	}
	return r, true
}

// CostText 以 18 位小数输出后裁剪尾零；负零归一为 "0"。
func CostText(r *big.Rat) string {
	if r == nil {
		return ""
	}
	s := strings.TrimRight(strings.TrimRight(r.FloatString(18), "0"), ".")
	if s == "" || s == "-0" {
		return "0"
	}
	return s
}

// SumCosts 对若干金额做精确求和；任一输入缺失/非法则返回 nil,false（不补 0）。
func SumCosts(parts ...*string) (*string, bool) {
	total := new(big.Rat)
	for _, part := range parts {
		v, ok := ParseCost(part)
		if !ok {
			return nil, false
		}
		total.Add(total, v)
	}
	s := CostText(total)
	return &s, true
}

// AddCosts 在已知合计上再加一段；任一侧未知则保持未知。
func AddCosts(left, right *string) (*string, bool) {
	if left == nil || right == nil {
		return nil, false
	}
	return SumCosts(left, right)
}

// MulCosts 精确相乘（标准费用 × 倍率等）；任一缺失返回 nil,false。
func MulCosts(a, b *string) (*string, bool) {
	x, ok := ParseCost(a)
	if !ok {
		return nil, false
	}
	y, ok := ParseCost(b)
	if !ok {
		return nil, false
	}
	s := CostText(new(big.Rat).Mul(x, y))
	return &s, true
}

// DivCosts 精确相除（a ÷ b）；b 为 0 或缺失返回 nil,false。
func DivCosts(a, b *string) (*string, bool) {
	x, ok := ParseCost(a)
	if !ok {
		return nil, false
	}
	y, ok := ParseCost(b)
	if !ok || y.Sign() == 0 {
		return nil, false
	}
	s := CostText(new(big.Rat).Quo(x, y))
	return &s, true
}

// costEpsilon 是恒等式校验的绝对容差：上游各段费用打印的小数位比总额少，
// 精确比较会把每一行都标成不一致。
var costEpsilon = new(big.Rat).SetFrac64(1, 1000000000)

func sameCost(want, got *big.Rat) bool {
	if want == nil || got == nil {
		return false
	}
	diff := new(big.Rat).Sub(want, got)
	if diff.Sign() < 0 {
		diff.Neg(diff)
	}
	limit := new(big.Rat).Set(costEpsilon)
	if want.Sign() != 0 {
		scaled := new(big.Rat).Mul(want, costEpsilon)
		if scaled.Sign() < 0 {
			scaled.Neg(scaled)
		}
		if scaled.Cmp(limit) > 0 {
			limit = scaled
		}
	}
	return diff.Cmp(limit) <= 0
}

// DeriveBillingCost 依据上游给出的字段补全并校验恒等式（FR-BILL-013）：
//
//	input + output + cacheRead + cacheCreation = listed
//	listed × rateMultiplier = actual
//
// 缺失的段保持缺失：不完整的拆分不会拼出总额；上游报出的金额永不被改写。
func DeriveBillingCost(b *UpstreamBilling) {
	if b == nil {
		return
	}
	components := []*string{b.InputCostUSD, b.OutputCostUSD, b.CacheReadCostUSD, b.CacheCreationCostUSD}
	if b.ListedCostUSD == nil {
		if sum, ok := SumCosts(components...); ok {
			b.ListedCostUSD = sum
		}
	}
	if b.ActualCostUSD == nil && b.ListedCostUSD != nil && b.RateMultiplier != nil {
		if v, ok := MulCosts(b.ListedCostUSD, b.RateMultiplier); ok {
			b.ActualCostUSD = v
			b.CostSource = CostSourceRateDerived
		}
	}
	b.CostCheck = billingCostCheck(b, components)
}

func billingCostCheck(b *UpstreamBilling, components []*string) string {
	checked := false
	if sumText, ok := SumCosts(components...); ok && b.ListedCostUSD != nil {
		listed, ok1 := ParseCost(b.ListedCostUSD)
		sum, ok2 := ParseCost(sumText)
		if !ok1 || !ok2 {
			return CostCheckIncomplete
		}
		checked = true
		if !sameCost(listed, sum) {
			return CostCheckComponentsMismatch
		}
	}
	if b.ListedCostUSD != nil && b.RateMultiplier != nil && b.ActualCostUSD != nil {
		listed, ok1 := ParseCost(b.ListedCostUSD)
		rate, ok2 := ParseCost(b.RateMultiplier)
		actual, ok3 := ParseCost(b.ActualCostUSD)
		if ok1 && ok2 && ok3 {
			checked = true
			if !sameCost(actual, new(big.Rat).Mul(listed, rate)) {
				return CostCheckRateMismatch
			}
		}
	}
	if !checked {
		return CostCheckIncomplete
	}
	return CostCheckOK
}
