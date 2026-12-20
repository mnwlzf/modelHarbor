package persistence

import (
	"context"
	"encoding/json"
	"reflect"
	"testing"
	"time"

	"modelharbor/internal/domain"
)

// FR-UI-028 + FR-BILL-006: clearing a request log after its upstream attempt has been
// seeded must not make the pending billing row unmatchable or lose the measured rate.
func TestPurgeKeepsPendingReconcilable(t *testing.T) {
	f := newBillingFixture(t)
	now := time.Date(2026, 12, 15, 10, 0, 0, 0, time.UTC)
	started := now.Add(-10 * time.Minute)
	key, err := f.store.CreateKey(f.ctx, domain.KeyPolicy{Name: "billing-key", Prefix: "sk-billing"}, "purge-billing-key-hash", "")
	if err != nil {
		t.Fatalf("create billing key: %v", err)
	}
	reqID := f.newRequest(t, domain.RequestSucceeded, started)
	if _, err := f.store.db.ExecContext(f.ctx, `UPDATE proxy_requests SET key_id=? WHERE id=?`, key.ID, reqID); err != nil {
		t.Fatalf("attach key to request: %v", err)
	}
	f.addAttempt(t, reqID, 1, started, true, domain.AttemptData{
		UpstreamModel: "deepseek-v4-pro", HTTPStatus: 200, UpstreamClientRequestID: "cid-purge-match",
	})
	if err := f.store.SeedBillingPending(f.ctx, now); err != nil {
		t.Fatalf("seed: %v", err)
	}
	var pendingKeyID int64
	if err := f.store.db.QueryRowContext(f.ctx, `SELECT key_id FROM billing_pending WHERE request_id=? AND sequence=1`, reqID).Scan(&pendingKeyID); err != nil {
		t.Fatalf("read pending key id: %v", err)
	}
	if pendingKeyID != key.ID {
		t.Fatalf("billing_pending.key_id = %d, want %d", pendingKeyID, key.ID)
	}

	result, err := f.store.PurgeRequestLogs(f.ctx, nil)
	if err != nil {
		t.Fatalf("purge seeded request log: %v", err)
	}
	if result.DeletedRequests != 1 || result.DeletedAttempts != 1 || result.RetainedBillingRequests != 1 {
		t.Fatalf("purge result = %+v, want 1 request / 1 attempt / 1 retained billing request", result)
	}
	if got := purgeTableCount(t, f.store, "proxy_requests"); got != 0 {
		t.Fatalf("proxy_requests rows after purge = %d, want 0", got)
	}
	if got := purgeTableCount(t, f.store, "proxy_attempts"); got != 0 {
		t.Fatalf("proxy_attempts rows after purge = %d, want 0", got)
	}
	if !f.pendingExists(t, reqID, 1) {
		t.Fatal("billing_pending row was deleted with the request log")
	}

	task, err := f.store.GetBillingTask(f.ctx, f.account.ID, "deepseek-v4-pro", "2026-12-15")
	if err != nil {
		t.Fatalf("task missing after purge: %v", err)
	}
	rec := usageRow(202, now.Add(-5*time.Minute), "cid-purge-match", "DeepSeek-V4-Pro")
	out, err := f.store.ApplyBillingPage(f.ctx, task, []domain.Sub2APIUsageRecord{rec}, 1, now, testTiming())
	if err != nil {
		t.Fatalf("apply page after purge: %v", err)
	}
	if len(out.Matched) != 1 {
		t.Fatalf("matched after purge = %d, want 1", len(out.Matched))
	}
	p := f.pending(t, reqID, 1)
	if p.Status != domain.BillingStatusMatched {
		t.Fatalf("pending status after purge+match = %q, want matched", p.Status)
	}
	var tokenID, rateRequestID int64
	var rate string
	if err := f.store.db.QueryRowContext(f.ctx, `SELECT token_id, rate, request_id FROM token_log_rates WHERE request_id=?`, reqID).Scan(&tokenID, &rate, &rateRequestID); err != nil {
		t.Fatalf("read measured rate after purge+match: %v", err)
	}
	if tokenID != f.token.ID || rate != "0.9" || rateRequestID != reqID {
		t.Fatalf("token_log_rates after purge = token %d rate %q request %d, want token %d rate 0.9", tokenID, rate, rateRequestID, f.token.ID)
	}
}

// FR-UI-028 + FR-BILL-020/036: clearing request logs keeps billing reports keyed and
// profit cost totals unchanged because billing_pending retains attribution and rows.
func TestPurgeKeepsBillingReportAndProfit(t *testing.T) {
	f := newReportFixture(t)
	ctx := context.Background()
	seed := f.seedDefault()
	req := f.newRequest(seed.keyID)
	day := f.now.In(f.loc).Format(time.DateOnly)
	startedAt := f.now.UTC().Format(time.RFC3339Nano)
	matchedAt := f.now.Add(5 * time.Minute).UTC().Format(time.RFC3339Nano)
	f.insertBilling(rptBillingRow{
		requestID: req, sequence: 1, keyID: seed.keyID,
		accountID: seed.accountID, siteID: seed.siteID, tokenID: seed.tokenID,
		model: "deepseek-v4-pro", day: day, status: domain.BillingStatusMatched,
		queuedAt: startedAt, startedAt: startedAt, matchedAt: matchedAt,
		billing: rptMatchedBilling("0.25", "0.25", "0.15", "0.10", "0", "0", "1", "100", "50", "0", "0"),
	})
	attemptData, _ := json.Marshal(domain.AttemptData{
		UpstreamSent: true, UpstreamModel: "deepseek-v4-pro", HTTPStatus: 200,
		StartedAt: &f.now, UpstreamClientRequestID: "cid-report",
	})
	f.exec(`INSERT INTO proxy_attempts(request_id, sequence, token_id, channel_id, status, data) VALUES(?,?,?,?,?,?)`,
		req, 1, seed.tokenID, 1, domain.RequestSucceeded, string(attemptData))

	filter := ReportFilter{Start: day, End: day}
	reportBefore, err := f.store.ConsumptionReport(ctx, filter, f.now, f.loc)
	if err != nil {
		t.Fatalf("report before purge: %v", err)
	}
	costsBefore, err := f.store.ProfitCosts(ctx, filter, f.loc)
	if err != nil {
		t.Fatalf("profit costs before purge: %v", err)
	}
	if costsBefore[day] == nil || *costsBefore[day] != "0.25" {
		t.Fatalf("profit costs before purge = %v, want 0.25", costsBefore[day])
	}
	if reportBefore.Totals.ActualUSD == nil || *reportBefore.Totals.ActualUSD != "0.25" {
		t.Fatalf("report actual before purge = %v, want 0.25", reportBefore.Totals.ActualUSD)
	}

	result, err := f.store.PurgeRequestLogs(ctx, nil)
	if err != nil {
		t.Fatalf("purge matched request log: %v", err)
	}
	if result.DeletedRequests != 1 || result.DeletedAttempts != 1 || result.RetainedBillingRequests != 1 {
		t.Fatalf("purge result = %+v, want 1 request / 1 attempt / 1 retained billing request", result)
	}
	if r, a, b := purgeTableCount(t, f.store, "proxy_requests"), purgeTableCount(t, f.store, "proxy_attempts"), purgeTableCount(t, f.store, "billing_pending"); r != 0 || a != 0 || b != 1 {
		t.Fatalf("post-purge rows requests/attempts/billing = %d/%d/%d, want 0/0/1", r, a, b)
	}

	reportAfter, err := f.store.ConsumptionReport(ctx, filter, f.now, f.loc)
	if err != nil {
		t.Fatalf("report after purge: %v", err)
	}
	costsAfter, err := f.store.ProfitCosts(ctx, filter, f.loc)
	if err != nil {
		t.Fatalf("profit costs after purge: %v", err)
	}
	if !reflect.DeepEqual(reportBefore.Totals, reportAfter.Totals) {
		t.Fatalf("report totals changed after purge:\nbefore=%+v\nafter=%+v", reportBefore.Totals, reportAfter.Totals)
	}
	if !reflect.DeepEqual(reportBefore.Keys, reportAfter.Keys) {
		t.Fatalf("report key attribution changed after purge:\nbefore=%+v\nafter=%+v", reportBefore.Keys, reportAfter.Keys)
	}
	if len(reportAfter.Keys) != 1 || reportAfter.Keys[0].ID != seed.keyID || reportAfter.Keys[0].Name != "demo-key" {
		t.Fatalf("report keys after purge = %+v, want demo-key #%d", reportAfter.Keys, seed.keyID)
	}
	filtered, err := f.store.ConsumptionReport(ctx, ReportFilter{Start: day, End: day, KeyID: seed.keyID}, f.now, f.loc)
	if err != nil {
		t.Fatalf("key-filtered report after purge: %v", err)
	}
	if len(filtered.Keys) != 1 || filtered.Keys[0].ID != seed.keyID {
		t.Fatalf("key-filtered report keys after purge = %+v", filtered.Keys)
	}
	if !reflect.DeepEqual(costsBefore, costsAfter) {
		t.Fatalf("profit costs changed after purge: before=%v after=%v", costsBefore, costsAfter)
	}
}

func purgeTableCount(t *testing.T, store *Store, table string) int {
	t.Helper()
	var count int
	if err := store.db.QueryRowContext(context.Background(), `SELECT COUNT(*) FROM `+table).Scan(&count); err != nil {
		t.Fatalf("count %s: %v", table, err)
	}
	return count
}
