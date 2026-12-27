package modelpool

import (
	"sort"
	"time"

	"modelharbor/internal/domain"
	"modelharbor/internal/persistence"
)

// ProbeBudgetSuggestion is a read-only FR-POOL-050 / GAP-67 advisory. Applying
// it is an explicit administrator action through PUT /settings/probe; it is
// never written back automatically.
type ProbeBudgetSuggestion struct {
	ID                string `json:"id"`
	Kind              string `json:"kind"`
	SiteID            int64  `json:"siteId"`
	AccountID         int64  `json:"accountId"`
	AccountName       string `json:"accountName"`
	Field             string `json:"field"`
	CurrentValue      int    `json:"currentValue"`
	SuggestedValue    int    `json:"suggestedValue"`
	Reason            string `json:"reason"`
	UsedOwnHour       int    `json:"usedOwnHour"`
	ReservedHour      int    `json:"reservedHour"`
	FirstReservedHour int    `json:"firstReservedHour"`
	PressurePercent   int    `json:"pressurePercent"`
}

const (
	BudgetAdviceIncrease = "account_budget_increase"
	BudgetAdviceDecrease = "account_budget_decrease"
)

// BuildProbeBudgetSuggestions returns conservative manual-adjustment advice for
// the next administrator review. Rules:
//   - active upstream error (account backoff or site gate) -> one small decrease
//     suggestion per affected account, down to perMinute (never below it);
//   - otherwise, if own + due-reserve + first-reserve hourly pressure reaches
//     100% of the account's base, suggest a +25% step (at least +5) capped at
//     1000 and at explicit siteCapPerHour headroom; no suggestion if headroom
//     is zero.
//
// It never edits settings, inserts rows or performs an automatic increase.
func BuildProbeBudgetSuggestions(now time.Time, settings domain.ProbeSettings, accounts []persistence.ProbeBudgetAccountView,
	backoffs []persistence.ProbeLedgerAccountBackoff, gates []persistence.ProbeLedgerGate) []ProbeBudgetSuggestion {
	out := make([]ProbeBudgetSuggestion, 0)
	if !settings.AccountBudget.Enabled {
		return out
	}
	accountBackoff := make(map[int64]bool)
	for _, b := range backoffs {
		if b.NextAt.After(now) {
			accountBackoff[b.AccountID] = true
		}
	}
	gatedSite := make(map[int64]bool)
	for _, g := range gates {
		if !g.NextAt.After(now) {
			continue
		}
		var siteID int64
		if _, err := fmtSscanSite(g.Origin, &siteID); err == nil {
			gatedSite[siteID] = true
		}
	}
	siteSum := make(map[int64]int)
	for _, a := range accounts {
		siteSum[a.SiteID] += a.BaseHour
	}
	for _, a := range accounts {
		base := a.BaseHour
		if base <= 0 {
			continue
		}
		item := ProbeBudgetSuggestion{
			SiteID: a.SiteID, AccountID: a.AccountID, AccountName: a.AccountName, Field: "accountBudget.perHour",
			CurrentValue: base, UsedOwnHour: a.UsedOwnHour, ReservedHour: a.ReservedHour,
			FirstReservedHour: a.FirstReservedHour,
		}
		pressure := a.UsedOwnHour + a.ReservedHour + a.FirstReservedHour
		if base > 0 {
			item.PressurePercent = pressure * 100 / base
		}
		errorActive := accountBackoff[a.AccountID] || gatedSite[a.SiteID]
		if errorActive {
			floor := settings.AccountBudget.PerMinute
			if floor < 1 {
				floor = 1
			}
			step := (base*20 + 99) / 100
			if step < 5 {
				step = 5
			}
			suggested := base - step
			if suggested < floor {
				suggested = floor
			}
			if suggested >= base {
				continue
			}
			item.ID = "account:" + itoa64(a.AccountID) + ":perHour:decrease"
			item.Kind = BudgetAdviceDecrease
			item.SuggestedValue = suggested
			item.Reason = "upstream_error_guard"
			out = append(out, item)
			continue
		}
		if pressure < base {
			continue
		}
		step := (base*25 + 99) / 100
		if step < 5 {
			step = 5
		}
		suggested := base + step
		if suggested > 1000 {
			suggested = 1000
		}
		if settings.AccountBudget.SiteCapPerHour > 0 {
			headroom := settings.AccountBudget.SiteCapPerHour - siteSum[a.SiteID]
			if headroom <= 0 {
				continue
			}
			if suggested-base > headroom {
				suggested = base + headroom
			}
		}
		if suggested <= base {
			continue
		}
		item.ID = "account:" + itoa64(a.AccountID) + ":perHour:increase"
		item.Kind = BudgetAdviceIncrease
		item.SuggestedValue = suggested
		item.Reason = "demand_pressure"
		out = append(out, item)
	}
	sort.Slice(out, func(i, j int) bool {
		if out[i].SiteID != out[j].SiteID {
			return out[i].SiteID < out[j].SiteID
		}
		return out[i].AccountID < out[j].AccountID
	})
	return out
}

func itoa64(v int64) string {
	if v == 0 {
		return "0"
	}
	var buf [20]byte
	i := len(buf)
	negative := v < 0
	if negative {
		v = -v
	}
	for v > 0 {
		i--
		buf[i] = byte('0' + v%10)
		v /= 10
	}
	if negative {
		i--
		buf[i] = '-'
	}
	return string(buf[i:])
}

// fmtSscanSite parses the internal gate origin shape "site:<id>".
func fmtSscanSite(origin string, out *int64) (int, error) {
	const prefix = "site:"
	if len(origin) <= len(prefix) || origin[:len(prefix)] != prefix {
		return 0, errBadGateOrigin
	}
	var value int64
	for i := len(prefix); i < len(origin); i++ {
		c := origin[i]
		if c < '0' || c > '9' {
			return 0, errBadGateOrigin
		}
		value = value*10 + int64(c-'0')
	}
	*out = value
	return 1, nil
}

var errBadGateOrigin = &gateOriginError{}

type gateOriginError struct{}

func (*gateOriginError) Error() string { return "invalid gate origin" }
