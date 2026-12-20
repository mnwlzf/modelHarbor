package persistence

import (
	"context"
	"path/filepath"
	"testing"
	"time"

	"modelharbor/internal/domain"
)

func newPurgeTestStore(t *testing.T) *Store {
	t.Helper()
	store, err := Open(filepath.Join(t.TempDir(), "request-purge.db"))
	if err != nil {
		t.Fatalf("open purge test store: %v", err)
	}
	t.Cleanup(func() { _ = store.Close() })
	return store
}

func purgeRequest(t *testing.T, store *Store, keyID int64, started time.Time, status string, attempts ...domain.Attempt) int64 {
	t.Helper()
	id, err := store.CreateRequest(context.Background(), domain.RequestRecord{
		KeyID:     keyID,
		StartedAt: started,
		Status:    status,
		Data:      domain.RequestData{Model: "m-purge", Protocol: domain.ProtocolChat},
	})
	if err != nil {
		t.Fatalf("create purge test request: %v", err)
	}
	for _, attempt := range attempts {
		attempt.RequestID = id
		if err := store.AddAttempt(context.Background(), attempt); err != nil {
			t.Fatalf("add purge test attempt: %v", err)
		}
	}
	return id
}

func purgeTestKey(t *testing.T, store *Store) domain.KeyPolicy {
	t.Helper()
	key, err := store.CreateKey(context.Background(), domain.KeyPolicy{
		Name: "purge-key", Prefix: "sk-purge", BudgetMicro: purgePtrI64(1000),
	}, "purge-key-hash", "")
	if err != nil {
		t.Fatalf("create purge test key: %v", err)
	}
	return key
}

func purgePtrI64(v int64) *int64 { return &v }

func TestPurgeRequestLogsProtectsInFlightRecentAndUnseeded(t *testing.T) {
	store := newPurgeTestStore(t)
	ctx := context.Background()
	key := purgeTestKey(t, store)
	old := time.Date(2026, 12, 20, 0, 0, 0, 0, time.UTC)
	latestEligibleAt := time.Date(2026, 12, 20, 1, 30, 0, 0, time.UTC)
	cutoff := time.Date(2026, 12, 20, 2, 0, 0, 0, time.UTC)

	eligibleEmpty := purgeRequest(t, store, key.ID, old, domain.RequestSucceeded)
	eligiblePlainAttempt := purgeRequest(t, store, key.ID, old, domain.RequestFailed,
		domain.Attempt{Sequence: 1, Status: domain.RequestFailed},
	)
	eligibleMatched := purgeRequest(t, store, key.ID, old, domain.RequestSucceeded,
		domain.Attempt{Sequence: 1, Status: domain.RequestSucceeded, Data: domain.AttemptData{UpstreamSent: true}},
	)
	eligiblePending := purgeRequest(t, store, key.ID, old, domain.RequestFailed,
		domain.Attempt{Sequence: 1, Status: domain.RequestFailed, Data: domain.AttemptData{UpstreamSent: true}},
	)
	billingMatchOnly := purgeRequest(t, store, key.ID, old, domain.RequestSucceeded)
	unseeded := purgeRequest(t, store, key.ID, old, domain.RequestSucceeded,
		domain.Attempt{Sequence: 1, Status: domain.RequestSucceeded, Data: domain.AttemptData{UpstreamSent: true}},
	)
	running := purgeRequest(t, store, 0, old, domain.RequestRunning)
	attemptRunning := purgeRequest(t, store, 0, old, domain.RequestSucceeded,
		domain.Attempt{Sequence: 1, Status: domain.RequestRunning},
	)
	recent := purgeRequest(t, store, 0, time.Date(2026, 12, 20, 3, 0, 0, 0, time.UTC), domain.RequestSucceeded)
	runningRecent := purgeRequest(t, store, 0, time.Date(2026, 12, 20, 3, 0, 0, 0, time.UTC), domain.RequestRunning)
	eligibleCommitment := purgeRequest(t, store, key.ID, old, domain.RequestCancelled)
	if _, err := store.db.ExecContext(ctx, `UPDATE proxy_requests SET reserved_micro = 500 WHERE id = ?`, eligibleCommitment); err != nil {
		t.Fatalf("set purge reservation: %v", err)
	}
	latestEligible := purgeRequest(t, store, key.ID, latestEligibleAt, domain.RequestSucceeded)

	// Billing rows remain the source of truth for reconciliation/report/profit. Once
	// an upstream-sent attempt has entered billing_pending, its request log is eligible
	// for cleanup, but the billing row itself is never selected for deletion.
	if _, err := store.db.ExecContext(ctx, `INSERT INTO billing_pending(request_id, sequence, account_id, token_id, model, day, queued_at, started_at, status) VALUES(?,?,?,?,?,?,?,?,?)`,
		eligibleMatched, 1, 6, 7, "deepseek-v4-pro", "2026-12-20", "2026-12-20T00:01:00Z", "2026-12-20T00:00:00Z", domain.BillingStatusMatched); err != nil {
		t.Fatalf("insert matched billing row: %v", err)
	}
	if _, err := store.db.ExecContext(ctx, `INSERT INTO billing_pending(request_id, sequence, account_id, token_id, model, day, queued_at, started_at, status) VALUES(?,?,?,?,?,?,?,?,?)`,
		eligiblePending, 1, 6, 7, "deepseek-v4-pro", "2026-12-20", "2026-12-20T00:01:00Z", "2026-12-20T00:00:00Z", domain.BillingStatusPending); err != nil {
		t.Fatalf("insert pending billing row: %v", err)
	}
	if _, err := store.db.ExecContext(ctx, `INSERT INTO billing_matches(request_id, sequence, matched_at) VALUES(?,?,?)`,
		billingMatchOnly, 1, "2026-12-20T00:02:00Z"); err != nil {
		t.Fatalf("insert billing match: %v", err)
	}

	beforeCommit, err := store.SumKeyCommittedMicro(ctx, key.ID)
	if err != nil || beforeCommit != 500 {
		t.Fatalf("committed before purge = %d, %v; want 500", beforeCommit, err)
	}
	beforeKey, err := store.GetKey(ctx, key.ID)
	if err != nil || beforeKey.LastUsedAt == nil || !beforeKey.LastUsedAt.Equal(latestEligibleAt) {
		t.Fatalf("key last used before purge = %+v, %v; want %s", beforeKey.LastUsedAt, err, latestEligibleAt)
	}

	preview, err := store.PreviewRequestPurge(ctx, &cutoff)
	if err != nil {
		t.Fatalf("preview request purge: %v", err)
	}
	want := RequestPurgePreview{
		Before:                    FormatTime(cutoff),
		EligibleRequests:          7,
		EligibleAttempts:          3,
		RetainedBillingRequests:   3,
		CarriedCommitmentRequests: 1,
		CarriedCommitmentMicro:    500,
		RunningRequests:           3,
		RecentRequests:            1,
		UnseededRequests:          1,
		TotalRequests:             12,
	}
	if preview != want {
		t.Fatalf("preview = %+v, want %+v", preview, want)
	}
	if preview.EligibleRequests+preview.RunningRequests+preview.RecentRequests+preview.UnseededRequests != preview.TotalRequests {
		t.Fatalf("preview categories do not partition total: %+v", preview)
	}
	var untouched int
	if err := store.db.QueryRowContext(ctx, `SELECT COUNT(*) FROM proxy_requests`).Scan(&untouched); err != nil || untouched != 12 {
		t.Fatalf("preview mutated requests: count=%d err=%v", untouched, err)
	}

	result, err := store.PurgeRequestLogs(ctx, &cutoff)
	if err != nil {
		t.Fatalf("purge request logs: %v", err)
	}
	if result.DeletedRequests != 7 || result.DeletedAttempts != 3 || result.Before != FormatTime(cutoff) ||
		result.RetainedBillingRequests != 3 || result.CarriedCommitmentRequests != 1 || result.CarriedCommitmentMicro != 500 {
		t.Fatalf("purge result = %+v", result)
	}
	remaining := purgeIDs(t, store, `SELECT id FROM proxy_requests ORDER BY id`)
	got := make(map[int64]bool, len(remaining))
	for _, id := range remaining {
		got[id] = true
	}
	for _, deleted := range []int64{eligibleEmpty, eligiblePlainAttempt, eligibleMatched, eligiblePending, billingMatchOnly, eligibleCommitment, latestEligible} {
		if got[deleted] {
			t.Errorf("eligible request %d was not deleted", deleted)
		}
	}
	for _, kept := range []int64{unseeded, running, attemptRunning, recent, runningRecent} {
		if !got[kept] {
			t.Errorf("protected/recent request %d was deleted", kept)
		}
	}
	if len(remaining) != 5 {
		t.Errorf("remaining requests = %v, want 5 protected/recent rows", remaining)
	}
	var pendingRows, matchRows, attemptRows int
	if err := store.db.QueryRowContext(ctx, `SELECT COUNT(*) FROM billing_pending`).Scan(&pendingRows); err != nil {
		t.Fatalf("count billing pending: %v", err)
	}
	if err := store.db.QueryRowContext(ctx, `SELECT COUNT(*) FROM billing_matches`).Scan(&matchRows); err != nil {
		t.Fatalf("count billing matches: %v", err)
	}
	if err := store.db.QueryRowContext(ctx, `SELECT COUNT(*) FROM proxy_attempts`).Scan(&attemptRows); err != nil {
		t.Fatalf("count remaining attempts: %v", err)
	}
	if pendingRows != 2 || matchRows != 1 || attemptRows != 2 {
		t.Errorf("post-purge rows pending/matches/attempts = %d/%d/%d, want 2/1/2", pendingRows, matchRows, attemptRows)
	}

	// FR-DK-025: lifetime budget is unchanged by cleanup; new usage continues from the offset.
	afterCommit, err := store.SumKeyCommittedMicro(ctx, key.ID)
	if err != nil || afterCommit != 500 {
		t.Fatalf("committed after purge = %d, %v; want 500", afterCommit, err)
	}
	// FR-UI-015: last used remains visible even when all request rows for the key were cleared.
	afterKey, err := store.GetKey(ctx, key.ID)
	if err != nil || afterKey.LastUsedAt == nil || !afterKey.LastUsedAt.Equal(latestEligibleAt) {
		t.Fatalf("key last used after purge = %+v, %v; want %s", afterKey.LastUsedAt, err, latestEligibleAt)
	}
	keys, err := store.ListKeys(ctx)
	if err != nil || len(keys) != 1 || keys[0].LastUsedAt == nil || !keys[0].LastUsedAt.Equal(latestEligibleAt) {
		t.Fatalf("listed key last used after purge = %+v, err=%v", keys, err)
	}
	byHash, err := store.GetKeyByHash(ctx, "purge-key-hash")
	if err != nil || byHash.LastUsedAt == nil || !byHash.LastUsedAt.Equal(latestEligibleAt) {
		t.Fatalf("key by hash last used after purge = %+v, err=%v", byHash.LastUsedAt, err)
	}

	// New usage continues from the carried offset and becomes the newer last-used time.
	newUse := purgeRequest(t, store, key.ID, time.Date(2026, 12, 20, 4, 0, 0, 0, time.UTC), domain.RequestSucceeded)
	if _, err := store.db.ExecContext(ctx, `UPDATE proxy_requests SET reserved_micro = 200 WHERE id = ?`, newUse); err != nil {
		t.Fatalf("set new reservation: %v", err)
	}
	withNewUse, err := store.SumKeyCommittedMicro(ctx, key.ID)
	if err != nil || withNewUse != 700 {
		t.Fatalf("committed with new use = %d, %v; want 700", withNewUse, err)
	}
	afterNewUse, err := store.GetKey(ctx, key.ID)
	if err != nil || afterNewUse.LastUsedAt == nil || !afterNewUse.LastUsedAt.Equal(time.Date(2026, 12, 20, 4, 0, 0, 0, time.UTC)) {
		t.Fatalf("key last used after new use = %+v, %v; want 04:00", afterNewUse.LastUsedAt, err)
	}

	// Repeating the same cleanup is a no-op.
	again, err := store.PurgeRequestLogs(ctx, &cutoff)
	if err != nil || again.DeletedRequests != 0 || again.DeletedAttempts != 0 || again.RetainedBillingRequests != 0 || again.CarriedCommitmentMicro != 0 {
		t.Fatalf("repeated purge = %+v, %v; want no-op", again, err)
	}

	// Without a cutoff only the remaining unprotected terminal request is eligible;
	// unseeded and in-flight requests stay untouched.
	all, err := store.PreviewRequestPurge(ctx, nil)
	if err != nil {
		t.Fatalf("preview without cutoff: %v", err)
	}
	if all.EligibleRequests != 2 || all.EligibleAttempts != 0 || all.RetainedBillingRequests != 0 ||
		all.RunningRequests != 3 || all.UnseededRequests != 1 || all.RecentRequests != 0 {
		t.Fatalf("uncapped preview = %+v", all)
	}
	final, err := store.PurgeRequestLogs(ctx, nil)
	if err != nil {
		t.Fatalf("purge without cutoff: %v", err)
	}
	if final.DeletedRequests != 2 || final.DeletedAttempts != 0 {
		t.Fatalf("uncapped purge = %+v, want recent and post-purge new request", final)
	}
	remaining = purgeIDs(t, store, `SELECT id FROM proxy_requests ORDER BY id`)
	if len(remaining) != 4 {
		t.Errorf("final requests = %v, want 4 protected/running/unseeded rows", remaining)
	}
}

func TestPurgeRequestLogsRollsBackDeletionAndCarry(t *testing.T) {
	store := newPurgeTestStore(t)
	ctx := context.Background()
	key := purgeTestKey(t, store)
	started := time.Date(2026, 12, 19, 0, 0, 0, 0, time.UTC)
	id := purgeRequest(t, store, key.ID, started, domain.RequestSucceeded,
		domain.Attempt{Sequence: 1, Status: domain.RequestSucceeded},
	)
	if _, err := store.db.ExecContext(ctx, `UPDATE proxy_requests SET reserved_micro = 400 WHERE id = ?`, id); err != nil {
		t.Fatalf("set reservation: %v", err)
	}
	// A failing trigger makes the second delete fail after attempts were removed; the
	// transaction must roll back attempts, key carry columns and request deletion together.
	if _, err := store.db.ExecContext(ctx, `CREATE TRIGGER block_request_delete BEFORE DELETE ON proxy_requests BEGIN SELECT RAISE(ABORT, 'blocked for test'); END`); err != nil {
		t.Fatalf("create block trigger: %v", err)
	}
	if _, err := store.PurgeRequestLogs(ctx, nil); err == nil {
		t.Fatal("purge should fail when proxy_requests deletion is blocked")
	}
	var requests, attempts int
	if err := store.db.QueryRowContext(ctx, `SELECT COUNT(*) FROM proxy_requests WHERE id=?`, id).Scan(&requests); err != nil {
		t.Fatalf("count request after rollback: %v", err)
	}
	if err := store.db.QueryRowContext(ctx, `SELECT COUNT(*) FROM proxy_attempts WHERE request_id=?`, id).Scan(&attempts); err != nil {
		t.Fatalf("count attempts after rollback: %v", err)
	}
	if requests != 1 || attempts != 1 {
		t.Fatalf("after failed purge requests/attempts = %d/%d, want 1/1", requests, attempts)
	}
	keyAfter, err := store.GetKey(ctx, key.ID)
	if err != nil {
		t.Fatalf("get key after rollback: %v", err)
	}
	if keyAfter.LastUsedAt == nil || !keyAfter.LastUsedAt.Equal(started) {
		t.Fatalf("failed purge changed key last used = %+v, want %s", keyAfter.LastUsedAt, started)
	}
	if committed, err := store.SumKeyCommittedMicro(ctx, key.ID); err != nil || committed != 400 {
		t.Fatalf("failed purge changed committed micro = %d, %v; want 400", committed, err)
	}
}

func purgeIDs(t *testing.T, store *Store, query string, args ...any) []int64 {
	t.Helper()
	rows, err := store.db.QueryContext(context.Background(), query, args...)
	if err != nil {
		t.Fatalf("query purge rows: %v", err)
	}
	defer rows.Close()
	var ids []int64
	for rows.Next() {
		var id int64
		if err := rows.Scan(&id); err != nil {
			t.Fatalf("scan purge row: %v", err)
		}
		ids = append(ids, id)
	}
	if err := rows.Err(); err != nil {
		t.Fatalf("iterate purge rows: %v", err)
	}
	return ids
}
