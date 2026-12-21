package billing

import (
	"io"
	"net/http"
	"net/http/httptest"
	"testing"
	"time"

	"modelharbor/internal/persistence"
)

// FR-BILL-038: a committed page persists the post-commit cursor outcome on the
// telemetry row, so the read detail can show nextPage/scanCount/checkpoint/nextAt.
func TestRunOncePersistsCommittedReadTelemetryCursor(t *testing.T) {
	h := newWorkerHarness(t, testWorkerOptions())
	now := h.clock.Now()
	started := now.Add(-2 * time.Minute)
	const clientID = "cid-telemetry-commit"
	h.addAttempt(t, started, true, 200, clientID, "deepseek-v4-pro")
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "application/json")
		_, _ = io.WriteString(w, usagePage([]string{usageItem(901, clientID, "DeepSeek-V4-Pro", started)}, 1))
	}))
	t.Cleanup(srv.Close)
	h.setBaseURL(t, srv.URL)
	h.runOnce(t)

	day := persistence.BillingDay(started)
	task, err := h.store.GetBillingTask(h.ctx, h.account.ID, "deepseek-v4-pro", day)
	if err != nil {
		t.Fatalf("get task: %v", err)
	}
	detail, err := h.store.BillingBackfillDetail(h.ctx, h.clock.Now(), time.UTC, true)
	if err != nil {
		t.Fatalf("BillingBackfillDetail: %v", err)
	}
	if len(detail.Reads) != 1 {
		t.Fatalf("reads = %d, want 1: %+v", len(detail.Reads), detail.Reads)
	}
	read := detail.Reads[0]
	if read.Outcome != "committed" || read.ErrorCode != "" || read.Records != 1 || read.Total != 1 {
		t.Fatalf("committed read = %+v", read)
	}
	if read.NextPage == nil || *read.NextPage != task.Page {
		t.Fatalf("nextPage = %v, want persisted task page %d", read.NextPage, task.Page)
	}
	if read.ScanCount != task.ScanCount || read.CheckpointHit != task.CheckpointHit ||
		read.Approximate != task.Approximate || read.CheckpointID != task.CheckpointID {
		t.Fatalf("read cursor = %+v, task cursor = %+v", read, task)
	}
	if read.CheckpointTime == nil || !read.CheckpointTime.Equal(task.CheckpointTime) {
		t.Fatalf("checkpointTime = %v, want %v", read.CheckpointTime, task.CheckpointTime)
	}
	if read.NextAt == nil || !read.NextAt.Equal(task.NextAt) {
		t.Fatalf("nextAt = %v, want %v", read.NextAt, task.NextAt)
	}
	if read.AccountName != "billing-account" || read.SiteName != "billing-site" || read.SiteID != h.site.ID {
		t.Fatalf("read names = %+v", read)
	}
	if len(detail.Scopes) != 1 || detail.Scopes[0].ReadsInWindow != 1 {
		t.Fatalf("scopes = %+v, want readsInWindow 1", detail.Scopes)
	}
}

// FR-BILL-038: a failed read persists the failure result without inventing a
// nextPage; nextAt is the post-failure retry time written by BillingReadFailed.
func TestRunOncePersistsFailedReadTelemetryWithoutNextPage(t *testing.T) {
	h := newWorkerHarness(t, testWorkerOptions())
	now := h.clock.Now()
	started := now.Add(-2 * time.Minute)
	h.addAttempt(t, started, true, 200, "cid-telemetry-fail", "deepseek-v4-pro")
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.WriteHeader(http.StatusInternalServerError)
		_, _ = io.WriteString(w, `{"error":"upstream-raw-secret-text"}`)
	}))
	t.Cleanup(srv.Close)
	h.setBaseURL(t, srv.URL)
	h.runOnce(t)

	day := persistence.BillingDay(started)
	task, err := h.store.GetBillingTask(h.ctx, h.account.ID, "deepseek-v4-pro", day)
	if err != nil {
		t.Fatalf("get task: %v", err)
	}
	detail, err := h.store.BillingBackfillDetail(h.ctx, h.clock.Now(), time.UTC, true)
	if err != nil {
		t.Fatalf("BillingBackfillDetail: %v", err)
	}
	if len(detail.Reads) != 1 {
		t.Fatalf("reads = %d, want 1: %+v", len(detail.Reads), detail.Reads)
	}
	read := detail.Reads[0]
	if read.Outcome != "failed" || read.ErrorCode != "upstream_unavailable" || read.NextPage != nil || read.CheckpointHit {
		t.Fatalf("failed read = %+v", read)
	}
	if read.Records != 0 || read.Total != 0 || read.ErrorCode == "upstream-raw-secret-text" {
		t.Fatalf("failed read must not store raw upstream text: %+v", read)
	}
	// 失败后任务 next_at 已推到冷却结束；遥测的 nextAt 必须取落库后的重试时间。
	if read.NextAt == nil || !read.NextAt.Equal(task.NextAt) {
		t.Fatalf("nextAt = %v, want post-failure task next_at %v", read.NextAt, task.NextAt)
	}
	if read.ScanCount != task.ScanCount || read.Approximate != task.Approximate ||
		read.CheckpointID != task.CheckpointID {
		t.Fatalf("failed read cursor = %+v, task cursor = %+v", read, task)
	}
	if read.CheckpointTime != nil && !read.CheckpointTime.Equal(task.CheckpointTime) {
		t.Fatalf("checkpointTime = %v, want %v", read.CheckpointTime, task.CheckpointTime)
	}
}
