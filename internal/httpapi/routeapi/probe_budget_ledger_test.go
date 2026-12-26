package routeapi

import (
	"context"
	"encoding/json"
	"net/http"
	"testing"

	"modelharbor/internal/domain"
	"modelharbor/internal/persistence"
)

// FR-POOL-050/051：探测台账必须暴露只读账号预算视图与最近借账。
func TestProbeFlowLedgerProbeBudgetSnapshot(t *testing.T) {
	f := newAPIFixture(t, 1)
	ctx := context.Background()
	accounts, err := f.store.ListAccounts(ctx, f.site.ID)
	if err != nil || len(accounts) != 1 {
		t.Fatalf("list accounts = %d err=%v, want 1", len(accounts), err)
	}
	settings, err := f.store.GetProbeSettings(ctx)
	if err != nil {
		t.Fatalf("get probe settings: %v", err)
	}
	res, err := f.store.ReserveProbeBudget(ctx, persistence.ProbeBudgetRequest{
		Token: f.token, Site: f.site, Account: accounts[0], WorkKind: "manual",
		Model: f.model, Protocol: domain.ProtocolChat, Now: f.clock.Now(), Settings: settings, RoundID: "ledger-test",
	})
	if err != nil || !res.OK || res.ID == 0 {
		t.Fatalf("reserve manual budget: res=%+v err=%v", res, err)
	}
	if err := f.store.MarkProbeBudgetSent(ctx, res.ID, f.clock.Now()); err != nil {
		t.Fatalf("mark budget sent: %v", err)
	}

	rec := f.do(t, http.MethodGet, "/api/v1/admin/probe-flow/ledger", nil)
	if rec.Code != http.StatusOK {
		t.Fatalf("ledger = %d (body=%s)", rec.Code, rec.Body.String())
	}
	var out struct {
		ProbeBudget *struct {
			GeneratedAt string                               `json:"generatedAt"`
			Accounts    []persistence.ProbeBudgetAccountView `json:"accounts"`
			Entries     []persistence.ProbeBudgetEntryView   `json:"entries"`
		} `json:"probeBudget"`
	}
	if err := json.Unmarshal(rec.Body.Bytes(), &out); err != nil {
		t.Fatalf("decode ledger: %v", err)
	}
	if out.ProbeBudget == nil || out.ProbeBudget.GeneratedAt == "" {
		t.Fatalf("missing probeBudget: %s", rec.Body.String())
	}
	if len(out.ProbeBudget.Accounts) != 1 || len(out.ProbeBudget.Entries) != 1 {
		t.Fatalf("probeBudget = %+v, want 1 account and 1 entry", out.ProbeBudget)
	}
	a := out.ProbeBudget.Accounts[0]
	if a.AccountID != accounts[0].ID || a.BaseMinute != 4 || a.BaseHour != 60 ||
		a.UsedOwnMinute != 1 || a.UsedOwnHour != 1 || a.SelfUsedMinute != 1 ||
		a.BorrowedMinute != 0 || a.LentMinute != 0 || a.LendableMinute != 3 || a.LendableHour != 59 {
		t.Fatalf("budget account = %+v", a)
	}
	e := out.ProbeBudget.Entries[0]
	if e.WorkKind != "manual" || e.AccountID != accounts[0].ID || e.BudgetAccountID != accounts[0].ID ||
		e.Borrowed || e.State != "sent" || e.TokenID != f.token.ID || e.Model != f.model ||
		e.Protocol != domain.ProtocolChat {
		t.Fatalf("budget entry = %+v", e)
	}
}
