package persistence

import (
	"context"
	"strings"
	"testing"
	"time"

	"modelharbor/internal/domain"
)

func TestRequestLogRetentionBatchQueryUsesIDCursor(t *testing.T) {
	s := newPurgeTestStore(t)
	plan := queryPlan(t, s, requestPurgeClassificationSQL+`
		SELECT c.id, c.category, c.key_id, c.started_at, c.commitment, c.has_billing,
			(SELECT COUNT(*) FROM proxy_attempts a WHERE a.request_id = c.id)
		FROM classified c
		WHERE c.category = 'eligible' AND c.started_at_ms < ? AND c.id > ?
		ORDER BY c.id LIMIT ?`, int64(1), int64(1), int64(0), 500)
	if !strings.Contains(plan, "SEARCH r USING INTEGER PRIMARY KEY (rowid>?)") {
		t.Fatalf("batch query plan does not use the rowid cursor:\n%s", plan)
	}
}

func TestRequestLogRetentionSettingPersists(t *testing.T) {
	store := newPurgeTestStore(t)
	ctx := context.Background()

	got, err := store.GetRequestLogRetentionDays(ctx, domain.RequestLogRetentionDaysDefault)
	if err != nil || got != domain.RequestLogRetentionDaysDefault {
		t.Fatalf("default retention = %d, %v; want %d", got, err, domain.RequestLogRetentionDaysDefault)
	}
	if err := store.SetRequestLogRetentionDays(ctx, 12); err != nil {
		t.Fatalf("set retention: %v", err)
	}
	got, err = store.GetRequestLogRetentionDays(ctx, domain.RequestLogRetentionDaysDefault)
	if err != nil || got != 12 {
		t.Fatalf("persisted retention = %d, %v; want 12", got, err)
	}
	// A fallback is only used when no valid persisted value exists.
	got, err = store.GetRequestLogRetentionDays(ctx, 99)
	if err != nil || got != 12 {
		t.Fatalf("persisted retention overrides fallback: %d, %v; want 12", got, err)
	}
}

func TestPurgeRequestLogsBatchUsesSameSafetyAndCarriesBudget(t *testing.T) {
	store := newPurgeTestStore(t)
	ctx := context.Background()
	key := purgeTestKey(t, store)
	old := time.Date(2026, 12, 20, 0, 0, 0, 0, time.UTC)
	cutoff := time.Date(2026, 12, 20, 2, 0, 0, 0, time.UTC)

	var eligible []int64
	for i := 0; i < 3; i++ {
		id := purgeRequest(t, store, key.ID, old, domain.RequestSucceeded,
			domain.Attempt{Sequence: 1, Status: domain.RequestSucceeded, Data: domain.AttemptData{UpstreamSent: true}},
		)
		if _, err := store.db.ExecContext(ctx, `
			INSERT INTO billing_pending(request_id, sequence, account_id, token_id, model, day, queued_at, started_at, status)
			VALUES(?,?,?,?,?,?,?,?,?)`,
			id, 1, 6, 7, "deepseek-v4-pro", "2026-12-20", "2026-12-20T00:01:00Z",
			"2026-12-20T00:00:00Z", domain.BillingStatusMatched); err != nil {
			t.Fatalf("insert billing pending for %d: %v", id, err)
		}
		if _, err := store.db.ExecContext(ctx, `UPDATE proxy_requests SET reserved_micro=100 WHERE id=?`, id); err != nil {
			t.Fatalf("set reservation for %d: %v", id, err)
		}
		eligible = append(eligible, id)
	}
	unseeded := purgeRequest(t, store, key.ID, old, domain.RequestSucceeded,
		domain.Attempt{Sequence: 1, Status: domain.RequestSucceeded, Data: domain.AttemptData{UpstreamSent: true}},
	)
	running := purgeRequest(t, store, key.ID, old, domain.RequestRunning)
	recent := purgeRequest(t, store, key.ID, time.Date(2026, 12, 20, 3, 0, 0, 0, time.UTC), domain.RequestSucceeded)

	beforeCommit, err := store.SumKeyCommittedMicro(ctx, key.ID)
	if err != nil || beforeCommit != 300 {
		t.Fatalf("committed before batch = %d, %v; want 300", beforeCommit, err)
	}

	first, last, err := store.PurgeRequestLogsBatch(ctx, cutoff, 0, 2)
	if err != nil {
		t.Fatalf("first batch: %v", err)
	}
	if first.DeletedRequests != 2 || first.DeletedAttempts != 2 || first.RetainedBillingRequests != 2 ||
		first.CarriedCommitmentRequests != 2 || first.CarriedCommitmentMicro != 200 || last != eligible[1] {
		t.Fatalf("first batch = %+v last=%d, want 2 requests/attempts, carry 200, last=%d", first, last, eligible[1])
	}
	if got, err := store.SumKeyCommittedMicro(ctx, key.ID); err != nil || got != beforeCommit {
		t.Fatalf("committed after first batch = %d, %v; want %d", got, err, beforeCommit)
	}
	if n := len(purgeIDs(t, store, `SELECT id FROM proxy_requests`)); n != 4 {
		t.Fatalf("requests after first batch = %d, want 4 (3 eligible + protected)", n)
	}
	if got := purgeIDs(t, store, `SELECT id FROM proxy_requests WHERE id IN (?,?,?) ORDER BY id`, unseeded, running, recent); len(got) != 3 {
		t.Fatalf("protected requests deleted: %v", got)
	}

	second, _, err := store.PurgeRequestLogsBatch(ctx, cutoff, last, 2)
	if err != nil {
		t.Fatalf("second batch: %v", err)
	}
	if second.DeletedRequests != 1 || second.DeletedAttempts != 1 || second.CarriedCommitmentMicro != 100 {
		t.Fatalf("second batch = %+v, want 1 request carry 100", second)
	}
	if got, err := store.SumKeyCommittedMicro(ctx, key.ID); err != nil || got != beforeCommit {
		t.Fatalf("committed after second batch = %d, %v; want %d", got, err, beforeCommit)
	}
	if got := purgeIDs(t, store, `SELECT id FROM proxy_requests ORDER BY id`); len(got) != 3 {
		t.Fatalf("remaining requests = %v, want 3 protected rows", got)
	}
	third, lastThird, err := store.PurgeRequestLogsBatch(ctx, cutoff, last, 2)
	if err != nil || third.DeletedRequests != 0 || lastThird != 0 {
		t.Fatalf("third batch = %+v last=%d err=%v, want empty", third, lastThird, err)
	}
}
