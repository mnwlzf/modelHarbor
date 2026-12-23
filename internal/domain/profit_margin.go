package domain

// Margin Lens（盈亏分析方案3 V3）的只读报表契约，FR-BILL-044/045。
//
// 金额一律是十进制字符串：已确认金额是本地账本中可核实的实扣，
// 未知（nil 或未知计数）绝不被补成 0；排除规则只影响收入，不改变成本。

const (
	ProfitCostConfirmed     = "confirmed"
	ProfitCostPending       = "pending"
	ProfitCostUnmatchable   = "unmatchable"
	ProfitCostNotApplicable = "not_applicable"
	ProfitCostOtherUnknown  = "other_unknown"
	ProfitCostUnseeded      = "unseeded"
)

type ProfitMarginReport struct {
	Status   string             `json:"status"`
	Window   ConsumptionWindow  `json:"window"`
	Scope    ProfitRules        `json:"scope"`
	Keys     []ProfitLedgerKey  `json:"keys"`
	Costs    []ProfitCostRow    `json:"costs"`
	Probes   ProfitProbeCosts   `json:"probes"`
	Revenue  []ProfitRevenueRow `json:"revenueRows"`
	Evidence ProfitEvidence     `json:"evidence"`
	Totals   ProfitMarginTotals `json:"totals"`
}

type ProfitLedgerKey struct {
	KeyID    string                `json:"keyId"`
	Name     string                `json:"name"`
	Enabled  bool                  `json:"enabled"`
	Accounts []ProfitLedgerAccount `json:"accounts"`
}

type ProfitLedgerAccount struct {
	AccountID   string `json:"accountId"`
	AccountName string `json:"accountName"`
	Platform    string `json:"platform"`
	Status      string `json:"status"`
	Deleted     bool   `json:"deleted"`
}

// ProfitCostRow 是本地账本按业务日/Key/模型/上游账号/证据状态的聚合。
// ConfirmedUSD 仅 confirmed 行有值，其余证据状态表示尚未确认的未知成本。
type ProfitCostRow struct {
	Day          string  `json:"day"`
	KeyID        string  `json:"keyId"`
	Model        string  `json:"model"`
	SiteID       string  `json:"siteId"`
	SiteName     string  `json:"siteName"`
	AccountID    string  `json:"accountId"`
	AccountName  string  `json:"accountName"`
	Status       string  `json:"status"`
	ConfirmedUSD *string `json:"confirmedUsd"`
	Count        int     `json:"count"`
}

type ProfitProbeCosts struct {
	ConfirmedUSD   string            `json:"confirmedUsd"`
	ConfirmedCount int               `json:"confirmedCount"`
	UnpricedCount  int               `json:"unpricedCount"`
	Sites          []ProfitProbeSite `json:"sites"`
}

type ProfitProbeSite struct {
	SiteID       string `json:"siteId"`
	SiteName     string `json:"siteName"`
	ConfirmedUSD string `json:"confirmedUsd"`
	Count        int    `json:"count"`
}

// ProfitRevenueRow 是下游 Sub2API usage_logs 在归因账号、业务日、分组、
// 用户、模型上的只读聚合。AmountUSD 为 nil 表示该聚合包含 actual_cost 缺失的行，
// 收入未知；Requests 仍是真实成功请求数。
type ProfitRevenueRow struct {
	Day         string  `json:"day"`
	KeyID       string  `json:"keyId"`
	AccountID   string  `json:"accountId"`
	AccountName string  `json:"accountName"`
	GroupID     string  `json:"groupId"`
	GroupName   string  `json:"groupName"`
	UserID      string  `json:"userId"`
	Model       string  `json:"model"`
	Requests    int64   `json:"requests"`
	AmountUSD   *string `json:"amountUsd"`
}

type ProfitEvidence struct {
	RequestRows        int `json:"requestRows"`
	ConfirmedRows      int `json:"confirmedRows"`
	PendingRows        int `json:"pendingRows"`
	UnmatchableRows    int `json:"unmatchableRows"`
	OtherUnknownRows   int `json:"otherUnknownRows"`
	UnseededRows       int `json:"unseededRows"`
	NotApplicableRows  int `json:"notApplicableRows"`
	ProbeConfirmedRows int `json:"probeConfirmedRows"`
	ProbeUnpricedRows  int `json:"probeUnpricedRows"`
}

func (e ProfitEvidence) UnknownRows() int {
	return e.PendingRows + e.UnmatchableRows + e.OtherUnknownRows + e.UnseededRows + e.ProbeUnpricedRows
}

type ProfitMarginTotals struct {
	AttributedRevenueUSD    *string `json:"attributedRevenueUsd"`
	ExcludedUSD             *string `json:"excludedUsd"`
	ExcludedByGroupUSD      *string `json:"excludedByGroupUsd"`
	ExcludedByUserUSD       *string `json:"excludedByUserUsd"`
	RequestConfirmedCostUSD *string `json:"requestConfirmedCostUsd"`
	ProbeConfirmedCostUSD   *string `json:"probeConfirmedCostUsd"`
	ConfirmedCostUSD        *string `json:"confirmedCostUsd"`
	ConfirmedMarginUSD      *string `json:"confirmedMarginUsd"`
}

// ProfitDirectory 是下游 Sub2API 的全量可用目录（只读事务内一致快照）。
// 仅用于管理员在统计口径弹窗中直接选定分组/用户与 Key 承接账号，
// 不包含密码哈希、TOTP、API Key 明文或任何凭证。
type ProfitDirectory struct {
	CapturedAt     string                   `json:"capturedAt"`
	Groups         []ProfitDirectoryGroup   `json:"groups"`
	Users          []ProfitDirectoryUser    `json:"users"`
	Accounts       []ProfitDirectoryAccount `json:"accounts"`
	ActiveKeyPairs []string                 `json:"activeKeyPairs"`
	LiveKeyPairs   []string                 `json:"liveKeyPairs"`
	AllowedPairs   []string                 `json:"allowedPairs"`
	UsagePairs     []ProfitDirectoryUsage   `json:"usagePairs"`
}

type ProfitDirectoryGroup struct {
	ID               string `json:"id"`
	Name             string `json:"name"`
	Status           string `json:"status"`
	Platform         string `json:"platform"`
	SubscriptionType string `json:"subscriptionType"`
	Exclusive        bool   `json:"exclusive"`
	RateMultiplier   string `json:"rateMultiplier"`
	CreatedAt        string `json:"createdAt"`
	// Deleted 表示下游分组已软删除。盈亏统计历史仍引用该分组，目录不能把它移除。
	Deleted bool `json:"deleted"`
}

type ProfitDirectoryUser struct {
	ID        string `json:"id"`
	Username  string `json:"username"`
	Email     string `json:"email"`
	Display   string `json:"display"`
	Status    string `json:"status"`
	Role      string `json:"role"`
	CreatedAt string `json:"createdAt"`
}

type ProfitDirectoryAccount struct {
	ID       string `json:"id"`
	Name     string `json:"name"`
	Platform string `json:"platform"`
	Type     string `json:"type"`
	Status   string `json:"status"`
	Deleted  bool   `json:"deleted"`
}

type ProfitDirectoryUsage struct {
	Key      string `json:"key"`
	Requests int64  `json:"requests"`
	LastAt   string `json:"lastAt"`
}
