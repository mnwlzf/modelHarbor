package routing

import (
	"context"
	"testing"

	"modelharbor/internal/domain"
)

// TestPlannerCandidateCarriesIdentityNames：候选快照带准入时的站点/账号/上游 Key 真实名称
// （取自 facts；渠道同名字段兜底），与 ID 并存（FR-RT-047）。
func TestPlannerCandidateCarriesIdentityNames(t *testing.T) {
	f := newFixture(t)
	plan := f.plan(t, f.input())
	if len(plan.Candidates) != 1 {
		t.Fatalf("candidates = %d, want 1", len(plan.Candidates))
	}
	cand := plan.Candidates[0]
	if cand.Reason != domain.ReasonEligible {
		t.Fatalf("reason = %q, want eligible", cand.Reason)
	}
	if cand.SiteName != f.site.Name || cand.AccountName != f.account.Name || cand.TokenName != f.token.Name {
		t.Fatalf("candidate identity names = %q/%q/%q, want %q/%q/%q",
			cand.SiteName, cand.AccountName, cand.TokenName, f.site.Name, f.account.Name, f.token.Name)
	}
	// 名称不替代 ID。
	if cand.SiteID != f.site.ID || cand.AccountID != f.account.ID || cand.TokenID != f.token.ID {
		t.Fatalf("candidate ids = %d/%d/%d, want %d/%d/%d",
			cand.SiteID, cand.AccountID, cand.TokenID, f.site.ID, f.account.ID, f.token.ID)
	}
}

// TestPlannerExcludedCandidateCarriesIdentityNames：被硬过滤排除的候选同样保留名称快照，
// 便于管理台看清是哪一来源被排除（FR-RT-047）。
func TestPlannerExcludedCandidateCarriesIdentityNames(t *testing.T) {
	f := newFixture(t)
	ctx := context.Background()
	if err := f.store.SetTokenEnabled(ctx, f.token.ID, false); err != nil {
		t.Fatalf("disable token: %v", err)
	}
	plan, err := f.planner.Plan(ctx, f.input())
	if err != nil {
		t.Fatalf("plan: %v", err)
	}
	if len(plan.Candidates) != 1 {
		t.Fatalf("candidates = %d, want 1", len(plan.Candidates))
	}
	cand := plan.Candidates[0]
	if cand.Reason != domain.ReasonKeySourceDisabled {
		t.Fatalf("reason = %q, want %q", cand.Reason, domain.ReasonKeySourceDisabled)
	}
	if cand.SiteName != f.site.Name || cand.AccountName != f.account.Name || cand.TokenName != f.token.Name {
		t.Fatalf("excluded candidate identity names = %q/%q/%q, want %q/%q/%q",
			cand.SiteName, cand.AccountName, cand.TokenName, f.site.Name, f.account.Name, f.token.Name)
	}
}
