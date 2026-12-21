package modelsdev

import (
	"context"
	"fmt"
	"math/big"
	"time"

	"modelharbor/internal/domain"
	"modelharbor/internal/persistence"
)

const (
	StatusBelow       = "below"
	StatusEqual       = "equal"
	StatusInverted    = "inverted"
	StatusUnavailable = "unavailable"

	ReasonStandardNotFound     = "standard_not_found"
	ReasonStandardAmbiguous    = "standard_ambiguous"
	ReasonStandardPriceMissing = "standard_price_missing"
	ReasonStandardPriceZero    = "standard_price_zero"
	ReasonRateMissing          = "group_multiplier_missing"
	ReasonUpstreamPriceMissing = "upstream_price_missing"
	ReasonWeightedMissing      = "upstream_weighted_missing"
)

// StandardResolver 由持久层实现；按归一化别名返回所有命中的标准价记录。
type StandardResolver interface {
	FindModelStandardsByAlias(ctx context.Context, alias string) ([]persistence.ModelStandardPrice, error)
}

// BenchmarkBasis 在响应内固定口径，避免前端自行猜公式。
type BenchmarkBasis struct {
	Provider        string `json:"provider"`
	StandardScope   string `json:"standardScope"`
	Currency        string `json:"currency"`
	Unit            string `json:"unit"`
	Discounted      string `json:"discounted"`
	Equivalent      string `json:"equivalentMultiplier"`
	Weighted        string `json:"weighted"`
	WeightedDerived string `json:"weightedDerived"`
	Inversion       string `json:"inversion"`
}

type BenchmarkSource struct {
	URL            string `json:"url"`
	LastAttemptAt  string `json:"lastAttemptAt,omitempty"`
	LastSuccessAt  string `json:"lastSuccessAt,omitempty"`
	LastHTTPStatus int    `json:"lastHttpStatus"`
	LastError      string `json:"lastError,omitempty"`
	Synced         bool   `json:"synced"`
}

type BenchmarkSummary struct {
	Rows                    int `json:"rows"`
	MatchedRows             int `json:"matchedRows"`
	ComparableRows          int `json:"comparableRows"`
	InvertedRows            int `json:"invertedRows"`
	WeightedInvertedRows    int `json:"weightedInvertedRows"`
	UnmatchedRows           int `json:"unmatchedRows"`
	AmbiguousRows           int `json:"ambiguousRows"`
	ComparableClasses       int `json:"comparableClasses"`
	InvertedClasses         int `json:"invertedClasses"`
	WeightedInvertedClasses int `json:"weightedInvertedClasses"`
	UnavailableClasses      int `json:"unavailableClasses"`
}

type StandardRef struct {
	CanonicalID      string  `json:"canonicalId"`
	Name             string  `json:"name"`
	OfficialProvider string  `json:"officialProvider"`
	OfficialModelID  string  `json:"officialModelId"`
	FetchedAt        string  `json:"fetchedAt"`
	InputUSD         *string `json:"inputUsd"`
	OutputUSD        *string `json:"outputUsd"`
	CacheReadUSD     *string `json:"cacheReadUsd"`
	CacheWriteUSD    *string `json:"cacheWriteUsd"`
}

type BenchmarkClass struct {
	Class                        string  `json:"class"`
	StandardPrice                *string `json:"standardPrice"`
	UpstreamCurrent              *string `json:"upstreamCurrent"`
	UpstreamWeighted             *string `json:"upstreamWeighted"`
	DiscountedCurrent            *string `json:"discountedCurrent"`
	DiscountedWeighted           *string `json:"discountedWeighted"`
	EquivalentMultiplier         *string `json:"equivalentMultiplier"`
	WeightedEquivalentMultiplier *string `json:"weightedEquivalentMultiplier"`
	Status                       string  `json:"status"`
	Reason                       string  `json:"reason,omitempty"`
	WeightedStatus               string  `json:"weightedStatus"`
	WeightedReason               string  `json:"weightedReason,omitempty"`
}

type BenchmarkRow struct {
	Model                           string           `json:"model"`
	SiteID                          int64            `json:"siteId"`
	SiteName                        string           `json:"siteName"`
	AccountID                       int64            `json:"accountId"`
	AccountName                     string           `json:"accountName"`
	TokenID                         int64            `json:"tokenId"`
	TokenName                       string           `json:"tokenName"`
	MatchStatus                     string           `json:"matchStatus"` // matched / not_found / ambiguous
	Standard                        *StandardRef     `json:"standard"`
	CandidateCanonicalIDs           []string         `json:"candidateCanonicalIds,omitempty"`
	GroupMultiplier                 *string          `json:"groupMultiplier"`
	Classes                         []BenchmarkClass `json:"classes"`
	Comparable                      bool             `json:"comparable"`
	Inverted                        bool             `json:"inverted"`
	WeightedInverted                bool             `json:"weightedInverted"`
	MaxEquivalentMultiplier         *string          `json:"maxEquivalentMultiplier"`
	MaxEquivalentClass              string           `json:"maxEquivalentClass,omitempty"`
	MaxWeightedEquivalentMultiplier *string          `json:"maxWeightedEquivalentMultiplier"`
	MaxWeightedEquivalentClass      string           `json:"maxWeightedEquivalentClass,omitempty"`
}

type BenchmarkReport struct {
	GeneratedAt string               `json:"generatedAt"`
	Window      domain.PricingWindow `json:"window"`
	Basis       BenchmarkBasis       `json:"basis"`
	Source      BenchmarkSource      `json:"source"`
	Summary     BenchmarkSummary     `json:"summary"`
	Rows        []BenchmarkRow       `json:"rows"`
}

var benchmarkClasses = []struct {
	name string
	get  func(persistence.ModelStandardPrice) *string
}{
	{"input", func(p persistence.ModelStandardPrice) *string { return p.InputUSD }},
	{"output", func(p persistence.ModelStandardPrice) *string { return p.OutputUSD }},
	{"cacheRead", func(p persistence.ModelStandardPrice) *string { return p.CacheReadUSD }},
	{"cacheCreation", func(p persistence.ModelStandardPrice) *string { return p.CacheWriteUSD }},
}

// CheckStandardPrices 把已对账价格报表逐上游、逐价类折算为标准价锚点。
// 纯读取：只用调用方给的标准价目录与报表，不联网、不写库。金额/倍率全程 big.Rat。
func CheckStandardPrices(ctx context.Context, report domain.PricingReport, resolver StandardResolver, syncState persistence.ModelsDevSyncState, now time.Time) (BenchmarkReport, error) {
	out := BenchmarkReport{
		GeneratedAt: now.Format(time.RFC3339),
		Window:      report.Window,
		Basis: BenchmarkBasis{
			Provider: "models.dev", StandardScope: "official first-party base price",
			Currency: Currency, Unit: "USD per 1M tokens",
			Discounted:      "upstream price × current group multiplier",
			Equivalent:      "discounted price ÷ standard price",
			Weighted:        "window weighted upstream price (pre-multiplier)",
			WeightedDerived: "weighted discounted price ÷ standard price; weighted discounted = weighted upstream price × current multiplier",
			Inversion:       "inverted when discounted price > standard price (equivalent multiplier > 1)",
		},
		Source: BenchmarkSource{URL: syncState.SourceURL, LastAttemptAt: syncState.LastAttemptAt, LastSuccessAt: syncState.LastSuccessAt, LastHTTPStatus: syncState.LastHTTPStatus, LastError: syncState.LastError, Synced: syncState.LastSuccessAt != ""},
		Rows:   make([]BenchmarkRow, 0, len(report.Upstreams)),
	}
	out.Summary.Rows = len(report.Upstreams)
	for _, u := range report.Upstreams {
		row := BenchmarkRow{
			Model: u.Model, SiteID: u.SiteID, SiteName: u.SiteName, AccountID: u.AccountID, AccountName: u.AccountName,
			TokenID: u.TokenID, TokenName: u.TokenName, GroupMultiplier: u.Rate.Current,
			Classes: make([]BenchmarkClass, 0, len(benchmarkClasses)),
		}
		standard := persistence.ModelStandardPrice{}
		matched := false
		if resolver == nil {
			row.MatchStatus = "not_found"
		} else {
			candidates, err := resolver.FindModelStandardsByAlias(ctx, NormalizeModelID(u.Model))
			if err != nil {
				return out, fmt.Errorf("resolve standard price for %q: %w", u.Model, err)
			}
			switch len(candidates) {
			case 0:
				row.MatchStatus = "not_found"
			case 1:
				row.MatchStatus, standard, matched = "matched", candidates[0], true
				out.Summary.MatchedRows++
				row.Standard = &StandardRef{
					CanonicalID: standard.CanonicalID, Name: standard.Name, OfficialProvider: standard.OfficialProvider,
					OfficialModelID: standard.OfficialModelID, FetchedAt: standard.FetchedAt,
					InputUSD: standard.InputUSD, OutputUSD: standard.OutputUSD, CacheReadUSD: standard.CacheReadUSD, CacheWriteUSD: standard.CacheWriteUSD,
				}
			default:
				row.MatchStatus = "ambiguous"
				out.Summary.AmbiguousRows++
				for _, c := range candidates {
					row.CandidateCanonicalIDs = append(row.CandidateCanonicalIDs, c.CanonicalID)
				}
			}
		}
		if row.MatchStatus == "not_found" {
			out.Summary.UnmatchedRows++
		}
		rate, rateOK := positiveRat(u.Rate.Current)
		for _, spec := range benchmarkClasses {
			class := BenchmarkClass{Class: spec.name, Status: StatusUnavailable, WeightedStatus: StatusUnavailable}
			if row.MatchStatus == "ambiguous" {
				class.Reason, class.WeightedReason = ReasonStandardAmbiguous, ReasonStandardAmbiguous
			} else if !matched {
				class.Reason, class.WeightedReason = ReasonStandardNotFound, ReasonStandardNotFound
			} else {
				class.StandardPrice = spec.get(standard)
				class.UpstreamCurrent = upstreamText(u, spec.name, false)
				class.UpstreamWeighted = upstreamText(u, spec.name, true)
				if !rateOK {
					class.Reason, class.WeightedReason = ReasonRateMissing, ReasonRateMissing
				} else if class.StandardPrice == nil {
					class.Reason, class.WeightedReason = ReasonStandardPriceMissing, ReasonStandardPriceMissing
				} else {
					// 即使标准价为 0（不能作除数），仍保留可得的折后上游价供核对。
					sr, stdPositive := positiveRat(class.StandardPrice)
					var discountedCurrent, discountedWeighted *big.Rat
					if p, ok := positiveOrZeroRat(class.UpstreamCurrent); ok {
						discountedCurrent = new(big.Rat).Mul(p, rate)
						class.DiscountedCurrent = new(string)
						*class.DiscountedCurrent = trimDecimal(discountedCurrent.FloatString(18))
					} else {
						class.Reason = ReasonUpstreamPriceMissing
					}
					if p, ok := positiveOrZeroRat(class.UpstreamWeighted); ok {
						discountedWeighted = new(big.Rat).Mul(p, rate)
						class.DiscountedWeighted = new(string)
						*class.DiscountedWeighted = trimDecimal(discountedWeighted.FloatString(18))
					} else {
						class.WeightedReason = ReasonWeightedMissing
					}
					if !stdPositive {
						class.Reason, class.WeightedReason = ReasonStandardPriceZero, ReasonStandardPriceZero
					} else {
						if discountedCurrent != nil {
							class.EquivalentMultiplier = new(string)
							*class.EquivalentMultiplier = trimDecimal(new(big.Rat).Quo(discountedCurrent, sr).FloatString(18))
							class.Status = compareStatus(discountedCurrent, sr)
						}
						if discountedWeighted != nil {
							class.WeightedEquivalentMultiplier = new(string)
							*class.WeightedEquivalentMultiplier = trimDecimal(new(big.Rat).Quo(discountedWeighted, sr).FloatString(18))
							class.WeightedStatus = compareStatus(discountedWeighted, sr)
						}
					}
				}
			}
			row.Classes = append(row.Classes, class)
			switch class.Status {
			case StatusBelow, StatusEqual, StatusInverted:
				out.Summary.ComparableClasses++
				row.Comparable = true
				if class.EquivalentMultiplier != nil && greaterDecimal(*class.EquivalentMultiplier, row.MaxEquivalentMultiplier) {
					row.MaxEquivalentMultiplier, row.MaxEquivalentClass = class.EquivalentMultiplier, spec.name
				}
				if class.Status == StatusInverted {
					out.Summary.InvertedClasses++
					row.Inverted = true
				}
			default:
				out.Summary.UnavailableClasses++
			}
			switch class.WeightedStatus {
			case StatusBelow, StatusEqual, StatusInverted:
				if class.WeightedEquivalentMultiplier != nil && greaterDecimal(*class.WeightedEquivalentMultiplier, row.MaxWeightedEquivalentMultiplier) {
					row.MaxWeightedEquivalentMultiplier, row.MaxWeightedEquivalentClass = class.WeightedEquivalentMultiplier, spec.name
				}
				if class.WeightedStatus == StatusInverted {
					out.Summary.WeightedInvertedClasses++
					row.WeightedInverted = true
				}
			}
		}
		if row.Inverted {
			out.Summary.InvertedRows++
		}
		if row.Comparable {
			out.Summary.ComparableRows++
		}
		if row.WeightedInverted {
			out.Summary.WeightedInvertedRows++
		}
		out.Rows = append(out.Rows, row)
	}
	return out, nil
}

func compareStatus(discounted, standard *big.Rat) string {
	switch discounted.Cmp(standard) {
	case 1:
		return StatusInverted
	case 0:
		return StatusEqual
	default:
		return StatusBelow
	}
}

func greaterDecimal(value string, current *string) bool {
	if current == nil {
		return true
	}
	a, okA := new(big.Rat).SetString(value)
	b, okB := new(big.Rat).SetString(*current)
	return okA && okB && a.Cmp(b) > 0
}

func upstreamText(u domain.PricingUpstream, class string, weighted bool) *string {
	var c domain.PricingClass
	switch class {
	case "input":
		c = u.Input
	case "output":
		c = u.Output
	case "cacheRead":
		c = u.CacheRead
	default:
		c = u.CacheCreation
	}
	if weighted {
		return c.Weighted
	}
	return c.Current
}

func ratOf(raw *string) (*big.Rat, bool) {
	if raw == nil {
		return nil, false
	}
	r, ok := new(big.Rat).SetString(*raw)
	return r, ok
}

func positiveRat(raw *string) (*big.Rat, bool) {
	r, ok := ratOf(raw)
	return r, ok && r.Sign() > 0
}

func positiveOrZeroRat(raw *string) (*big.Rat, bool) {
	r, ok := ratOf(raw)
	return r, ok && r.Sign() >= 0
}
