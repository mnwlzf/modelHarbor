// Package downstreamcheck 实现 FR-BILL-043：下游 Key 映射、默认标准计费与倒挂判定。
//
// 纯计算：只读调用方传入的目录快照（catalog.Facts）、下游 Key 策略、窗口报表聚合
// （PricingReport）与标准价锚点（modelsdev.BenchmarkReport），不联网、不写库、不改账本。
// 金额与倍率全程 *big.Rat；输出十进制字符串保留必要精度并裁剪尾零，未知保持 null。
package downstreamcheck

import (
	"time"

	"modelharbor/internal/catalog"
	"modelharbor/internal/domain"
	"modelharbor/internal/modelsdev"
)

// Input 是组装下游 Key 倒挂报告所需的全部只读事实。
type Input struct {
	// Facts 是 catalog 当前静态快照：路由/渠道/站点/账号/上游 Key 启停、凭证与有效倍率。
	Facts *catalog.Facts
	// Keys 是全部下游 Key 策略（含停用/吊销/到期；仅可用 Key 参与映射）。
	Keys []domain.KeyPolicy
	// Report 是窗口全量 PricingReport 聚合；窗口测算只读取按实际下游 Key 拆分的
	// DownstreamLanes，Upstreams 仅提供上游报价口径，不能再当作每个 pair 的流量。
	Report domain.PricingReport
	// Benchmark 是 modelsdev.CheckStandardPrices 对同一报表产出的逐链路逐价类结果。
	Benchmark modelsdev.BenchmarkReport
	Now       time.Time
	Location  *time.Location
}

// 下游默认计费口径常量（FR-BILL-043）。
const (
	BillingMode         = "default_standard"
	BillingRateSource   = "downstream_key_max_rate"
	BillingSourceMaxCap = "default_standard_x_max_rate"
	BillingTitle        = "下游计费默认按官方标准价"
	BillingFormula      = "下游计费倍率 r_d = 下游 Key 倍率上限；下游收入 = models.dev 官方标准价 S × r_d；上游成本 = 上游牌价 P × 上游有效倍率 r_u"
	BillingInversion    = "上游等效倍率 E_u = (P × r_u) ÷ S；E_u > r_d 即倒挂（加权口径同样比较）"
	BillingNote         = "未配置独立下游售价时，以倍率上限作为默认计费倍率，是可收的最高倍率；实际售价低于上限时安全垫更薄。未对账链路没有上游牌价证据，只给名义倍率与名义安全垫，不判为通过或倒挂。窗口毛利为按默认标准计费的模型测算，不是下游真实收入账单。"

	// 无上限下游 Key：r_d = 1。
	DefaultBillingRate    = "1"
	DefaultBillingLabel   = "官方标准价 × 1（未设上限）"
	BillingLabelPrefix    = "官方标准价 × "
	BillingLabelNoMaxRate = "缺倍率上限"
)

// 映射结论与不可用主因。
const (
	EvidencePriced = "priced"
	EvidenceNone   = "none"

	StatusClear      = "clear"
	StatusInverted   = "inverted"
	StatusUnverified = "unverified"
	// StatusReleased 是 FR-BILL-050 的当前展示状态：该模型曾倒挂并触发保护，现已释放
	// 或在观察中；原始窗口结论仍在 Status/Inverted 里，不伪造为 clear。
	StatusReleased = "released"

	// 不可用上游 Key 主因优先级：disabled > rate_unknown > rate_above_caps > no_visible_model。
	ReasonDisabled       = "disabled"
	ReasonRateUnknown    = "rate_unknown"
	ReasonRateAboveCaps  = "rate_above_caps"
	ReasonNoVisibleModel = "no_visible_model"

	// 倒挂原因码（与 FR-BILL-042 原因码同风格；不可比沿用 benchmark 的原始原因码）。
	ReasonUpstreamCostAboveDownstreamRate         = "upstream_cost_above_downstream_rate"
	ReasonWeightedUpstreamCostAboveDownstreamRate = "upstream_weighted_cost_above_downstream_rate"
)

// Billing 是响应内固定的计费口径说明，避免前端自行猜公式。
type Billing struct {
	Mode       string `json:"mode"`
	RateSource string `json:"rateSource"`
	Title      string `json:"title"`
	Formula    string `json:"formula"`
	Inversion  string `json:"inversion"`
	Note       string `json:"note"`
}

// DefaultBilling 返回固定的默认标准计费口径。
func DefaultBilling() Billing {
	return Billing{
		Mode: BillingMode, RateSource: BillingRateSource, Title: BillingTitle,
		Formula: BillingFormula, Inversion: BillingInversion, Note: BillingNote,
	}
}

// Report 是 GET /api/v1/admin/pricing/downstream-check 的响应。
type Report struct {
	GeneratedAt string               `json:"generatedAt"`
	Window      domain.PricingWindow `json:"window"`
	Billing     Billing              `json:"billing"`
	Summary     Summary              `json:"summary"`
	Keys        []KeyView            `json:"keys"`
	Pairs       []Pair               `json:"pairs"`
	Excluded    []Excluded           `json:"excluded"`
}

// Summary 是窗口全量汇总（不随台账筛选变化）。
type Summary struct {
	UpstreamKeysTotal       int `json:"upstreamKeysTotal"`
	DownstreamKeysTotal     int `json:"downstreamKeysTotal"`
	EligibleUpstreamKeys    int `json:"eligibleUpstreamKeys"`
	Pairs                   int `json:"pairs"`
	VerifiedPairs           int `json:"verifiedPairs"`
	UnverifiedPairs         int `json:"unverifiedPairs"`
	InvertedPairs           int `json:"invertedPairs"`
	WeightedInvertedPairs   int `json:"weightedInvertedPairs"`
	InvertedClasses         int `json:"invertedClasses"`
	WeightedInvertedClasses int `json:"weightedInvertedClasses"`
	// FR-BILL-050 当前展示口径：只统计仍在生效的倒挂（含已被再次禁用的），
	// 已释放/观察中的旧窗口证据不计入；原始窗口统计仍保留在上面的 *Inverted 字段。
	CurrentInvertedPairs           int            `json:"currentInvertedPairs"`
	CurrentReleasedPairs           int            `json:"currentReleasedPairs"`
	CurrentInvertedClasses         int            `json:"currentInvertedClasses"`
	CurrentWeightedInvertedClasses int            `json:"currentWeightedInvertedClasses"`
	ComparableClasses              int            `json:"comparableClasses"`
	UnavailableClasses             int            `json:"unavailableClasses"`
	ZeroHeadroomPairs              int            `json:"zeroHeadroomPairs"`
	ZeroHeadroomVerifiedPairs      int            `json:"zeroHeadroomVerifiedPairs"`
	AuditRows                      int            `json:"auditRows"`
	MappedAuditRows                int            `json:"mappedAuditRows"`
	UnattributedAuditRows          int            `json:"unattributedAuditRows"`
	TrafficRows                    int            `json:"trafficRows"`
	ActualCostUSD                  *string        `json:"actualCostUsd"`
	DownstreamRevenueUSD           *string        `json:"downstreamRevenueUsd"`
	ModeledMarginUSD               *string        `json:"modeledMarginUsd"`
	ModeledMarginPct               *string        `json:"modeledMarginPct"`
	ExcludedUpstreamKeys           int            `json:"excludedUpstreamKeys"`
	ExcludedByReason               map[string]int `json:"excludedByReason"`
}

// SourcesSummary 是下游 Key 来源范围覆盖的站点/账号/上游 Key 数。
type SourcesSummary struct {
	Sites    int `json:"sites"`
	Accounts int `json:"accounts"`
	Tokens   int `json:"tokens"`
}

// KeyView 是一个下游 Key 的默认标准计费口径与映射汇总。
type KeyView struct {
	ID                             int64               `json:"id"`
	Name                           string              `json:"name"`
	Prefix                         string              `json:"prefix"`
	Enabled                        bool                `json:"enabled"`
	MaxRate                        *string             `json:"maxRate"`
	MinRate                        *string             `json:"minRate"`
	BillingRate                    *string             `json:"billingRate"`
	BillingSource                  string              `json:"billingSource"`
	BillingLabel                   string              `json:"billingLabel"`
	Scope                          domain.ModelScope   `json:"scope"`
	ScopeLabel                     string              `json:"scopeLabel"`
	SourcesSummary                 SourcesSummary      `json:"sourcesSummary"`
	VisibleModelCount              int                 `json:"visibleModelCount"`
	VisibleModels                  []string            `json:"visibleModels"`
	EligibleTokenIDs               []int64             `json:"eligibleTokenIds"`
	EligibleTokenModels            map[string][]string `json:"eligibleTokenModels"`
	Pairs                          int                 `json:"pairs"`
	VerifiedPairs                  int                 `json:"verifiedPairs"`
	UnverifiedPairs                int                 `json:"unverifiedPairs"`
	InvertedPairs                  int                 `json:"invertedPairs"`
	WeightedInvertedPairs          int                 `json:"weightedInvertedPairs"`
	CurrentInvertedPairs           int                 `json:"currentInvertedPairs"`
	CurrentReleasedPairs           int                 `json:"currentReleasedPairs"`
	CurrentInvertedClasses         int                 `json:"currentInvertedClasses"`
	CurrentWeightedInvertedClasses int                 `json:"currentWeightedInvertedClasses"`
	ZeroHeadroomPairs              int                 `json:"zeroHeadroomPairs"`
	ComparableClasses              int                 `json:"comparableClasses"`
	InvertedClasses                int                 `json:"invertedClasses"`
	WeightedInvertedClasses        int                 `json:"weightedInvertedClasses"`
	TrafficRows                    int                 `json:"trafficRows"`
	ActualCostUSD                  *string             `json:"actualCostUsd"`
	DownstreamRevenueUSD           *string             `json:"downstreamRevenueUsd"`
	ModeledMarginUSD               *string             `json:"modeledMarginUsd"`
	ModeledMarginPct               *string             `json:"modeledMarginPct"`
}

// UpstreamRef 是映射对里的上游 Key 事实（有效倍率来自 catalog 快照）。
type UpstreamRef struct {
	TokenID     int64   `json:"tokenId"`
	TokenName   string  `json:"tokenName"`
	SiteID      int64   `json:"siteId"`
	SiteName    string  `json:"siteName"`
	AccountID   int64   `json:"accountId"`
	AccountName string  `json:"accountName"`
	Rate        *string `json:"rate"`
	RateSource  string  `json:"rateSource"`
}

// DownstreamRef 是映射对里的下游 Key 计费口径。
type DownstreamRef struct {
	KeyID        int64   `json:"keyId"`
	Name         string  `json:"name"`
	Prefix       string  `json:"prefix"`
	MaxRate      *string `json:"maxRate"`
	BillingRate  *string `json:"billingRate"`
	BillingLabel string  `json:"billingLabel"`
}

// PairClass 是「上游 Key × 下游 Key × 模型 × 价类」的倒挂明细。
type PairClass struct {
	Model                               string  `json:"model"`
	Class                               string  `json:"class"`
	StandardPrice                       *string `json:"standardPrice"`
	UpstreamCurrent                     *string `json:"upstreamCurrent"`
	UpstreamWeighted                    *string `json:"upstreamWeighted"`
	DiscountedCurrent                   *string `json:"discountedCurrent"`
	DiscountedWeighted                  *string `json:"discountedWeighted"`
	EquivalentMultiplier                *string `json:"equivalentMultiplier"`
	WeightedEquivalentMultiplier        *string `json:"weightedEquivalentMultiplier"`
	DownstreamBillingRate               string  `json:"downstreamBillingRate"`
	DownstreamRevenuePerMillion         *string `json:"downstreamRevenuePerMillion"`
	DownstreamWeightedRevenuePerMillion *string `json:"downstreamWeightedRevenuePerMillion"`
	MarginPerMillion                    *string `json:"marginPerMillion"`
	WeightedMarginPerMillion            *string `json:"weightedMarginPerMillion"`
	MarginMultiplier                    *string `json:"marginMultiplier"`
	WeightedMarginMultiplier            *string `json:"weightedMarginMultiplier"`
	Status                              string  `json:"status"`
	WeightedStatus                      string  `json:"weightedStatus"`
	Reason                              string  `json:"reason"`
	WeightedReason                      string  `json:"weightedReason"`
}

// Pair 是一组「上游 Key × 下游 Key」的可用映射与倒挂结论。
type Pair struct {
	ID              string        `json:"id"`
	UpstreamTokenID int64         `json:"upstreamTokenId"`
	DownstreamKeyID int64         `json:"downstreamKeyId"`
	Upstream        UpstreamRef   `json:"upstream"`
	Downstream      DownstreamRef `json:"downstream"`
	EligibleModels  []string      `json:"eligibleModels"`
	// FR-BILL-043/FR-BILL-049：该 pair 的可用模型中当前被倒挂保护禁用的模型。
	// pair 仍保留在映射与倒挂统计里，只附加标记；未禁用时为 []。
	BlockedModels []string `json:"blockedModels,omitempty"`
	Blocked       bool     `json:"blocked,omitempty"`
	// FR-BILL-050：已释放/观察中的模型（存在非阻断的倒挂保护记录）。页面不把它们
	// 继续标成“当前倒挂”，而是作为中性观察提示；直到新证据再次写入生效禁用。
	ReleasedModels            []string `json:"releasedModels,omitempty"`
	PricedModels              []string `json:"pricedModels"`
	UnpricedModels            []string `json:"unpricedModels"`
	Evidence                  string   `json:"evidence"`
	Status                    string   `json:"status"`
	Inverted                  bool     `json:"inverted"`
	WeightedInverted          bool     `json:"weightedInverted"`
	ComparableClasses         int      `json:"comparableClasses"`
	WeightedComparableClasses int      `json:"weightedComparableClasses"`
	InvertedClasses           int      `json:"invertedClasses"`
	WeightedInvertedClasses   int      `json:"weightedInvertedClasses"`
	// CurrentStatus/CurrentInverted 是页面“当前状态”口径：inverted = 仍在生效的倒挂；
	// released = 已释放/观察中（中性提示，不算倒挂）；其余沿用原始 clear/unverified。
	CurrentStatus                  string      `json:"currentStatus"`
	CurrentInverted                bool        `json:"currentInverted"`
	CurrentInvertedClasses         int         `json:"currentInvertedClasses"`
	CurrentWeightedInvertedClasses int         `json:"currentWeightedInvertedClasses"`
	UnavailableClasses             int         `json:"unavailableClasses"`
	MaxEquivalent                  *string     `json:"maxEquivalent"`
	MaxEquivalentModel             *string     `json:"maxEquivalentModel"`
	MaxEquivalentClass             *string     `json:"maxEquivalentClass"`
	MaxWeightedEquivalent          *string     `json:"maxWeightedEquivalent"`
	MaxWeightedEquivalentModel     *string     `json:"maxWeightedEquivalentModel"`
	MaxWeightedEquivalentClass     *string     `json:"maxWeightedEquivalentClass"`
	WorstEquivalent                *string     `json:"worstEquivalent"`
	MinHeadroom                    *string     `json:"minHeadroom"`
	NominalHeadroom                *string     `json:"nominalHeadroom"`
	ZeroHeadroom                   bool        `json:"zeroHeadroom"`
	TrafficRows                    int         `json:"trafficRows"`
	ActualCostUSD                  *string     `json:"actualCostUsd"`
	DownstreamRevenueUSD           *string     `json:"downstreamRevenueUsd"`
	ModeledMarginUSD               *string     `json:"modeledMarginUsd"`
	ModeledMarginPct               *string     `json:"modeledMarginPct"`
	RevenueRowsKnown               int         `json:"revenueRowsKnown"`
	RevenueRowsUnknown             int         `json:"revenueRowsUnknown"`
	Classes                        []PairClass `json:"classes"`
}

// Excluded 是一个未进入任何可用映射的上游 Key 及其主因。
type Excluded struct {
	TokenID     int64   `json:"tokenId"`
	TokenName   string  `json:"tokenName"`
	SiteName    string  `json:"siteName"`
	AccountName string  `json:"accountName"`
	Rate        *string `json:"rate"`
	RateSource  string  `json:"rateSource"`
	Enabled     bool    `json:"enabled"`
	Reason      string  `json:"reason"`
}
