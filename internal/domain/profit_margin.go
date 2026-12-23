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

// FR-BILL-048: 已封存业务日的行级口径判定。归档时按当时的分组/用户排除状态
// 固化为下列之一；读取与合并时一律按固化状态处理，后续统计口径变更不改写历史。
// 空字符串表示实时行，由当前口径（含前端草稿）即时判定。
const (
	ProfitScopeIncluded      = "included"
	ProfitScopeExcludedGroup = "excluded_group"
	ProfitScopeExcludedUser  = "excluded_user"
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
	// FR-BILL-048: 本窗口各业务日的取数来源（实时 / 每日存档 / 缺失）。
	Archive ProfitArchiveMeta `json:"archive"`
}

// FR-BILL-048: 每日存档取数元数据，用于向管理员说明当前展示的数据来源。
// mode=live 表示窗口没有使用任何存档日（全部实时计算或实时不可用）；
// archived 表示窗口内每个业务日都来自不可变存档；mixed 表示仅部分业务日来自存档，
// 其余实时计算或缺失。缺失日单独列在 missingDays，不得当作零流量；
// status=partial 时 liveStatus 记录实时部分的失败原因（如 unavailable）。
type ProfitArchiveMeta struct {
	Mode         string   `json:"mode"`
	ArchivedDays []string `json:"archivedDays"`
	LiveDays     []string `json:"liveDays"`
	MissingDays  []string `json:"missingDays"`
	LiveStatus   string   `json:"liveStatus,omitempty"`
	// CapturedAt 是窗口内最新一份被读取存档的抓取时间（UTC RFC3339Nano）。
	CapturedAt string `json:"capturedAt,omitempty"`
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
	// FR-BILL-048: 已封存业务日的行为 included / excluded_group / excluded_user；
	// 实时行为空（按当前口径判定）。归档后不随分组/用户排除规则变化。
	ScopeState string `json:"scopeState,omitempty"`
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
