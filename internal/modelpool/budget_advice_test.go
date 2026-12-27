package modelpool

import (
	"testing"
	"time"

	"modelharbor/internal/domain"
	"modelharbor/internal/persistence"
)

func TestBudgetSuggestionsAreAdvisoryOnlyAndRespectSiteHeadroom(t *testing.T) {
	now := time.Date(2026, 12, 27, 8, 0, 0, 0, time.UTC)
	settings := domain.DefaultProbeSettings()
	settings.AccountBudget.SiteCapPerHour = 125
	accounts := []persistence.ProbeBudgetAccountView{
		{SiteID: 1, AccountID: 10, AccountName: "heavy", BaseHour: 60, UsedOwnHour: 20, ReservedHour: 30, FirstReservedHour: 10},
		{SiteID: 1, AccountID: 11, AccountName: "peer", BaseHour: 60},
		{SiteID: 2, AccountID: 20, AccountName: "quiet", BaseHour: 60},
	}
	got := BuildProbeBudgetSuggestions(now, settings, accounts, nil, nil)
	if len(got) != 1 || got[0].AccountID != 10 || got[0].Kind != BudgetAdviceIncrease || got[0].SuggestedValue != 65 {
		t.Fatalf("suggestions = %+v, want only account10 +5 within explicit site cap headroom", got)
	}
	if got[0].PressurePercent != 100 || got[0].Field != "accountBudget.perHour" {
		t.Fatalf("advice evidence = %+v", got[0])
	}
	// Zero could never be inferred from missing height; just confirm no mutation.
	if accounts[0].BaseHour != 60 || accounts[1].BaseHour != 60 {
		t.Fatalf("suggestion builder mutated account input")
	}
}

func TestBudgetSuggestionsProposeDecreaseOnActiveErrors(t *testing.T) {
	now := time.Date(2026, 12, 27, 8, 0, 0, 0, time.UTC)
	settings := domain.DefaultProbeSettings()
	accounts := []persistence.ProbeBudgetAccountView{
		{SiteID: 1, AccountID: 10, AccountName: "a", BaseHour: 60},
		{SiteID: 1, AccountID: 11, AccountName: "b", BaseHour: 60},
	}
	backoffs := []persistence.ProbeLedgerAccountBackoff{{AccountID: 10, NextAt: now.Add(time.Minute), Reason: "upstream_timeout"}}
	gates := []persistence.ProbeLedgerGate{{Origin: "site:1", NextAt: now.Add(time.Minute)}}
	got := BuildProbeBudgetSuggestions(now, settings, accounts, backoffs, gates)
	if len(got) != 2 {
		t.Fatalf("suggestions = %+v, want a decrease for both accounts affected by the site gate", got)
	}
	for _, s := range got {
		if s.Kind != BudgetAdviceDecrease || s.Reason != "upstream_error_guard" || s.SuggestedValue != 48 {
			t.Fatalf("decrease suggestion = %+v, want base60 -> 48", s)
		}
	}
	// Expired errors are history, not a reason to shrink the next hour.
	got = BuildProbeBudgetSuggestions(now.Add(2*time.Minute), settings, accounts, backoffs, gates)
	if len(got) != 0 {
		t.Fatalf("expired errors produced advice: %+v", got)
	}
	// Disabled account budgets never produce advice.
	settings.AccountBudget.Enabled = false
	if got := BuildProbeBudgetSuggestions(now, settings, accounts, backoffs, gates); len(got) != 0 {
		t.Fatalf("legacy mode produced advice: %+v", got)
	}
}
