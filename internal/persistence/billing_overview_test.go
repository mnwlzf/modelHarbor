package persistence

import (
	"testing"
	"time"
)

// FR-BILL-037 / FR-UI-029: overview aggregates queue mix, 24 complete local hours,
// ledger diagnostics and latency samples without touching billing_reads.
func TestBillingOverviewAggregates(t *testing.T) {
	f := newBillingFixture(t)
	now := time.Date(2026, 12, 20, 10, 30, 0, 0, time.UTC)
	const model = "deepseek-v4.1-flash"
	exec := func(q string, args ...any) {
		t.Helper()
		if _, err := f.store.db.ExecContext(f.ctx, q, args...); err != nil {
			t.Fatalf("exec %q: %v", q, err)
		}
	}
	// Three pending rows: one in current (incomplete) hour, two in complete window.
	exec(`INSERT INTO billing_pending(request_id,sequence,account_id,site_id,upstream_id,model,day,queued_at,status) VALUES(?,?,?,?,?,?,?,?,?)`, 9001, 0, f.account.ID, f.site.ID, "client:current", model, "2026-12-20", billingTime(now.Add(-10*time.Minute)), "pending")
	exec(`INSERT INTO billing_pending(request_id,sequence,account_id,site_id,upstream_id,model,day,queued_at,status) VALUES(?,?,?,?,?,?,?,?,?)`, 9002, 0, f.account.ID, f.site.ID, "client:hit", model, "2026-12-20", billingTime(now.Add(-2*time.Hour)), "pending")
	exec(`INSERT INTO billing_pending(request_id,sequence,account_id,site_id,upstream_id,model,day,queued_at,status) VALUES(?,?,?,?,?,?,?,?,?)`, 9003, 0, f.account.ID, f.site.ID, "client:old", model, "2026-12-20", billingTime(now.Add(-3*time.Hour)), "matched")
	// One completed match in a complete hour; current-hour matches are excluded.
	exec(`INSERT INTO billing_matches(request_id,sequence,account_id,external_id,matched_at) VALUES(?,?,?,?,?)`, 9003, 0, f.account.ID, "ext-1", billingTime(now.Add(-90*time.Minute)))
	exec(`INSERT INTO billing_matches(request_id,sequence,account_id,external_id,matched_at) VALUES(?,?,?,?,?)`, 9004, 0, f.account.ID, "ext-2", billingTime(now.Add(-5*time.Minute)))
	// Ledger: one live exact-key match, one conflict, one expired, one unmatched live row.
	exec(`INSERT INTO billing_ledger(account_id,external_id,request_id,model,expires_at,conflicted) VALUES(?,?,?,?,?,?)`, f.account.ID, "e1", "client:hit", model, billingTime(now.Add(time.Hour)), 0)
	exec(`INSERT INTO billing_ledger(account_id,external_id,request_id,model,expires_at,conflicted) VALUES(?,?,?,?,?,?)`, f.account.ID, "e2", "client:old", model, billingTime(now.Add(time.Hour)), 1)
	exec(`INSERT INTO billing_ledger(account_id,external_id,request_id,model,expires_at,conflicted) VALUES(?,?,?,?,?,?)`, f.account.ID, "e3", "client:hit", model, billingTime(now.Add(-time.Hour)), 0)
	exec(`INSERT INTO billing_ledger(account_id,external_id,request_id,model,expires_at,conflicted) VALUES(?,?,?,?,?,?)`, f.account.ID, "e4", "client:unmatched", model, billingTime(now.Add(time.Hour)), 0)

	for i, ms := range []int64{500, 100, 400, 200, 300} {
		outcome := "committed"
		if i == 1 {
			outcome = "failed"
		}
		if err := f.store.RecordBillingReadSample(f.ctx, BillingReadSample{ReadID: "r", AccountID: f.account.ID, SiteID: f.site.ID, Model: model, Day: "2026-12-20", Page: 1, PageSize: 20, Outcome: outcome, ElapsedMs: ms, At: now.Add(-time.Duration(i+1) * time.Minute)}); err != nil {
			t.Fatalf("record sample: %v", err)
		}
	}

	got, err := f.store.BillingOverview(f.ctx, now, time.UTC, true)
	if err != nil {
		t.Fatalf("BillingOverview: %v", err)
	}
	if !got.Enabled || got.Freshness.PendingRows != 2 {
		t.Fatalf("enabled/pending = %v/%d, want true/2", got.Enabled, got.Freshness.PendingRows)
	}
	if len(got.PendingByModel) != 1 || got.PendingByModel[0].Rows != 2 || got.PendingByModel[0].Model != model {
		t.Fatalf("pending buckets = %+v", got.PendingByModel)
	}
	if len(got.Hourly) != 24 {
		t.Fatalf("hourly len = %d, want 24", len(got.Hourly))
	}
	var arrivals, matched int
	for _, h := range got.Hourly {
		arrivals += h.Arrivals
		matched += h.Matched
	}
	if arrivals != 2 || matched != 1 {
		t.Fatalf("complete-window arrivals/matched = %d/%d, want 2/1", arrivals, matched)
	}
	if got.Ledger.Rows != 4 || got.Ledger.Conflicts != 1 || got.Ledger.Expired != 1 || got.Ledger.PendingKeyMatch != 1 {
		t.Fatalf("ledger summary = %+v", got.Ledger)
	}
	if got.ReadTelemetry == nil || got.ReadTelemetry.Samples != 5 || got.ReadTelemetry.Failures != 1 || got.ReadTelemetry.AvgMs != 300 || got.ReadTelemetry.P50Ms != 300 || got.ReadTelemetry.P90Ms != 500 || got.ReadTelemetry.P95Ms != 500 || got.ReadTelemetry.MaxMs != 500 {
		t.Fatalf("telemetry = %+v", got.ReadTelemetry)
	}
	reads, err := f.store.BillingReadCount(f.ctx, f.account.ID, "", now.Add(-time.Hour))
	if err != nil {
		t.Fatalf("read count: %v", err)
	}
	if reads != 0 {
		t.Fatalf("overview wrote billing_reads = %d, want 0", reads)
	}
}

// With no telemetry rows latency stays unknown (nil), never a fabricated zero sample.
func TestBillingOverviewTelemetryUnknownWhenEmpty(t *testing.T) {
	f := newBillingFixture(t)
	now := time.Date(2026, 12, 20, 10, 30, 0, 0, time.UTC)
	got, err := f.store.BillingOverview(f.ctx, now, time.UTC, true)
	if err != nil {
		t.Fatalf("BillingOverview: %v", err)
	}
	if got.ReadTelemetry != nil {
		t.Fatalf("telemetry = %+v, want nil", got.ReadTelemetry)
	}
	if got.PendingByModel == nil || got.Hourly == nil || len(got.Hourly) != 24 {
		t.Fatalf("overview arrays must be non-nil: pending=%v hourly=%d", got.PendingByModel, len(got.Hourly))
	}
	if got.ReadTelemetry != nil {
		t.Fatalf("telemetry should remain nil, got %+v", got.ReadTelemetry)
	}
}
