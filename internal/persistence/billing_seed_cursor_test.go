package persistence

import (
	"testing"
	"time"

	"modelharbor/internal/domain"
)

func TestSeedBillingPendingUsesWatermarkAndRunningFloor(t *testing.T) {
	f := newBillingFixture(t)
	now := time.Date(2026, 12, 22, 10, 0, 0, 0, time.UTC)
	req1 := f.newRequest(t, domain.RequestSucceeded, now.Add(-time.Minute))
	f.addAttempt(t, req1, 1, now.Add(-time.Minute), true, domain.AttemptData{UpstreamModel: "m"})
	if err := f.store.SeedBillingPending(f.ctx, now); err != nil {
		t.Fatal(err)
	}
	if got := f.count(t, "billing_pending"); got != 1 {
		t.Fatalf("pending after first seed = %d, want 1", got)
	}
	firstCursor, err := f.store.billingSeedCursor(f.ctx)
	if err != nil || firstCursor == 0 {
		t.Fatalf("seed cursor = %d err=%v, want persisted high-water", firstCursor, err)
	}

	// 新请求尚在 running：本轮不能播种，但游标也不能越过它。
	req2, err := f.store.CreateRequest(f.ctx, domain.RequestRecord{
		StartedAt: now, Status: domain.RequestRunning, Data: domain.RequestData{},
	})
	if err != nil {
		t.Fatal(err)
	}
	if err := f.store.AddAttempt(f.ctx, domain.Attempt{
		RequestID: req2, Sequence: 1, TokenID: f.token.ID, Status: domain.RequestRunning,
		Data: domain.AttemptData{
			SiteID: f.site.ID, AccountID: f.account.ID, UpstreamModel: "m", UpstreamSent: true,
			StartedAt: &now, FinishedAt: &now,
		},
	}); err != nil {
		t.Fatal(err)
	}
	if err := f.store.SeedBillingPending(f.ctx, now); err != nil {
		t.Fatal(err)
	}
	if got := f.count(t, "billing_pending"); got != 1 {
		t.Fatalf("pending while request running = %d, want 1", got)
	}
	cursorWhileRunning, _ := f.store.billingSeedCursor(f.ctx)
	if cursorWhileRunning >= firstCursor+2 {
		t.Fatalf("seed cursor advanced past running attempt: %d", cursorWhileRunning)
	}

	// 完成后必须被同一份高水位重新扫到，不能漏播种。
	if _, err := f.store.db.ExecContext(f.ctx, `UPDATE proxy_requests SET status='succeeded' WHERE id=?`, req2); err != nil {
		t.Fatal(err)
	}
	if _, err := f.store.db.ExecContext(f.ctx, `UPDATE proxy_attempts SET status='succeeded' WHERE request_id=?`, req2); err != nil {
		t.Fatal(err)
	}
	if err := f.store.SeedBillingPending(f.ctx, now); err != nil {
		t.Fatal(err)
	}
	if got := f.count(t, "billing_pending"); got != 2 {
		t.Fatalf("pending after request completes = %d, want 2", got)
	}
}
