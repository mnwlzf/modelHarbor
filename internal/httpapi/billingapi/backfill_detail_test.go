package billingapi

import (
	"context"
	"encoding/json"
	"fmt"
	"net/http"
	"testing"
	"time"

	"modelharbor/internal/domain"
	"modelharbor/internal/persistence"
)

// FR-BILL-038 / FR-UI-031: the backfill-detail endpoint is a read-only aggregate
// whose exact camelCase JSON contract (and nullability) the detail page consumes.
func TestBackfillDetailEndpointShape(t *testing.T) {
	f := newAPIFixture(t)
	mux := f.mount(true)
	now := f.now
	const model = "deepseek-v4-pro"

	// 让种子任务带完整游标证据（种子本身只有 page/head_id 等基础列）。
	if _, err := f.raw.Exec(`UPDATE billing_tasks SET head_time=?, head_id=?, tail_time=?, tail_id=?, lookback=1,
		checkpoint_time=?, checkpoint_id=?, checkpoint_hit=1, approximate=0, cursor_version=9, active_until=?, no_progress_reads=3
		WHERE account_id=? AND model=?`,
		persistence.FormatTime(now.Add(-2*time.Hour)), 901,
		persistence.FormatTime(now.Add(-3*time.Hour)), 700,
		persistence.FormatTime(now.Add(-90*time.Minute)), 800,
		persistence.FormatTime(now.Add(12*time.Hour)), f.accountID, model); err != nil {
		t.Fatalf("seed task cursor: %v", err)
	}

	ctx := context.Background()
	checkpointAt := now.Add(-90 * time.Minute)
	samples := []persistence.BillingReadSample{
		{ReadID: "bd-committed", AccountID: f.accountID, SiteID: f.siteID, Model: model, Day: f.today,
			Page: 1, PageSize: 20, Outcome: "committed", Records: 2, Total: 10, ElapsedMs: 321,
			NextPage: 2, ScanCount: 1, CheckpointHit: true, CheckpointID: 800,
			CheckpointTime: checkpointAt, NextAt: now.Add(10 * time.Minute), At: now.Add(-3 * time.Minute)},
		{ReadID: "bd-failed", AccountID: f.accountID, SiteID: f.siteID, Model: model, Day: f.today,
			Page: 2, PageSize: 20, Outcome: "failed", ErrorCode: "upstream_unavailable", ElapsedMs: 55,
			ScanCount: 1, Approximate: true, CheckpointID: 800,
			CheckpointTime: checkpointAt, NextAt: now.Add(5 * time.Minute), At: now.Add(-2 * time.Minute)},
	}
	for _, sample := range samples {
		if err := f.store.RecordBillingReadSample(ctx, sample); err != nil {
			t.Fatalf("record sample %s: %v", sample.ReadID, err)
		}
	}
	// 旧遥测行：缺游标列 → nextPage/checkpointTime/nextAt 必须是 null。
	if _, err := f.raw.Exec(`INSERT INTO billing_read_telemetry(read_id,account_id,site_id,model,day,page,page_size,outcome,records,total,elapsed_ms,error_code,at)
		VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?)`,
		"bd-legacy", f.accountID, f.siteID, model, f.today, 2, 20, "committed", 1, 10, 44, "",
		persistence.FormatTime(now.Add(-time.Minute))); err != nil {
		t.Fatalf("insert legacy telemetry: %v", err)
	}

	readsBefore := f.countTable("billing_reads")
	taskBefore := f.taskCursor()

	rec := f.do(mux, http.MethodGet, "/api/v1/admin/billing/backfill-detail", "")
	if rec.Code != http.StatusOK {
		t.Fatalf("GET /billing/backfill-detail status = %d; body: %s", rec.Code, rec.Body.String())
	}
	var body map[string]any
	if err := json.Unmarshal(rec.Body.Bytes(), &body); err != nil {
		t.Fatalf("decode backfill-detail: %v", err)
	}
	// 顶层字段与契约完全一致（本端点不返回 hourly）。
	wantTop := []string{"enabled", "freshness", "generatedAt", "pendingByModel", "ledger", "readTelemetry", "scopes", "reads"}
	if len(body) != len(wantTop) {
		t.Fatalf("top-level keys = %v, want exactly %v", mapKeys(body), wantTop)
	}
	for _, key := range wantTop {
		if _, ok := body[key]; !ok {
			t.Fatalf("top-level key %q missing; body keys = %v", key, mapKeys(body))
		}
	}
	if body["enabled"] != true {
		t.Fatalf("enabled = %v, want true", body["enabled"])
	}
	if _, ok := body["freshness"].(map[string]any); !ok {
		t.Fatalf("freshness = %T, want object", body["freshness"])
	}
	if _, ok := body["generatedAt"].(string); !ok {
		t.Fatalf("generatedAt = %T, want string", body["generatedAt"])
	}
	if _, ok := body["ledger"].(map[string]any); !ok {
		t.Fatalf("ledger = %T, want object", body["ledger"])
	}
	telemetry, ok := body["readTelemetry"].(map[string]any)
	if !ok {
		t.Fatalf("readTelemetry = %T, want object", body["readTelemetry"])
	}
	if telemetry["samples"] != float64(3) || telemetry["failures"] != float64(1) || telemetry["windowHours"] != float64(24) {
		t.Fatalf("readTelemetry = %v", telemetry)
	}

	// scopes：BillingScope 全部字段 + 游标证据，字段名固定 camelCase。
	scopes, ok := body["scopes"].([]any)
	if !ok || len(scopes) != 1 {
		t.Fatalf("scopes = %#v, want 1 entry", body["scopes"])
	}
	scope, ok := scopes[0].(map[string]any)
	if !ok {
		t.Fatalf("scope type = %T", scopes[0])
	}
	wantScope := []string{
		"accountId", "accountName", "siteId", "siteName", "model", "taskModel", "day", "page", "pageSize", "total",
		"scanCount", "nextAt", "lastAt", "lastError", "approximate", "paused", "pausedReason", "cooldownUntil",
		"lookback", "noProgressReads", "stalled",
		"headTime", "headId", "tailTime", "tailId", "checkpointTime", "checkpointId",
		"checkpointHit", "cursorVersion", "activeUntil", "readsInWindow",
	}
	assertKeys(t, "scope", scope, wantScope)
	if scope["accountName"] != "Main Account" || scope["siteName"] != "Demo Site" || scope["model"] != model {
		t.Fatalf("scope names/model = %v/%v/%v", scope["accountName"], scope["siteName"], scope["model"])
	}
	if scope["taskModel"] != model {
		t.Fatalf("scope.taskModel = %v, want the exact billing_tasks.model spelling %q", scope["taskModel"], model)
	}
	if scope["headId"] != float64(901) || scope["tailId"] != float64(700) || scope["checkpointId"] != float64(800) ||
		scope["cursorVersion"] != float64(9) || scope["lookback"] != true || scope["checkpointHit"] != true ||
		scope["readsInWindow"] != float64(3) || scope["noProgressReads"] != float64(3) || scope["stalled"] != true {
		t.Fatalf("scope cursor numbers = %v", scope)
	}
	if _, ok := scope["headTime"].(string); !ok {
		t.Fatalf("headTime = %T, want string", scope["headTime"])
	}
	if _, ok := scope["tailTime"].(string); !ok {
		t.Fatalf("tailTime = %T, want string", scope["tailTime"])
	}
	if _, ok := scope["checkpointTime"].(string); !ok {
		t.Fatalf("checkpointTime = %T, want string", scope["checkpointTime"])
	}
	if _, ok := scope["activeUntil"].(string); !ok {
		t.Fatalf("activeUntil = %T, want string", scope["activeUntil"])
	}
	if scope["paused"] != true || scope["pausedReason"] != "upstream_unauthorized" {
		t.Fatalf("scope paused fields = %v/%v", scope["paused"], scope["pausedReason"])
	}
	if _, ok := scope["cooldownUntil"].(string); !ok {
		t.Fatalf("cooldownUntil = %T, want string", scope["cooldownUntil"])
	}

	// reads：最近 24h 新→旧，包含 committed 与 failed，旧行游标为 null。
	reads, ok := body["reads"].([]any)
	if !ok || len(reads) != 3 {
		t.Fatalf("reads = %#v, want 3 entries", body["reads"])
	}
	wantReadOrder := []string{"bd-legacy", "bd-failed", "bd-committed"}
	wantRead := []string{
		"readId", "accountId", "accountName", "siteId", "siteName", "model", "taskModel", "day", "page", "pageSize",
		"outcome", "records", "total", "elapsedMs", "errorCode", "at", "nextPage", "scanCount",
		"checkpointHit", "approximate", "checkpointId", "checkpointTime", "nextAt",
	}
	for i, wantID := range wantReadOrder {
		read, ok := reads[i].(map[string]any)
		if !ok {
			t.Fatalf("reads[%d] type = %T", i, reads[i])
		}
		assertKeys(t, "read", read, wantRead)
		if read["readId"] != wantID {
			t.Fatalf("reads[%d].readId = %v, want %v", i, read["readId"], wantID)
		}
		if read["accountName"] != "Main Account" || read["siteName"] != "Demo Site" ||
			read["accountId"] != float64(f.accountID) || read["siteId"] != float64(f.siteID) {
			t.Fatalf("reads[%d] names = %v", i, read)
		}
	}
	legacy := reads[0].(map[string]any)
	if legacy["nextPage"] != nil || legacy["checkpointTime"] != nil || legacy["nextAt"] != nil ||
		legacy["scanCount"] != float64(0) || legacy["checkpointHit"] != false || legacy["approximate"] != false ||
		legacy["checkpointId"] != float64(0) {
		t.Fatalf("legacy read cursors = %v", legacy)
	}
	failed := reads[1].(map[string]any)
	if failed["outcome"] != "failed" || failed["errorCode"] != "upstream_unavailable" ||
		failed["nextPage"] != nil || failed["checkpointHit"] != false || failed["approximate"] != true ||
		failed["scanCount"] != float64(1) || failed["checkpointId"] != float64(800) {
		t.Fatalf("failed read = %v", failed)
	}
	committed := reads[2].(map[string]any)
	if committed["outcome"] != "committed" || committed["nextPage"] != float64(2) ||
		committed["checkpointHit"] != true || committed["scanCount"] != float64(1) ||
		committed["checkpointId"] != float64(800) || committed["records"] != float64(2) ||
		committed["total"] != float64(10) || committed["elapsedMs"] != float64(321) {
		t.Fatalf("committed read = %v", committed)
	}
	if _, ok := committed["checkpointTime"].(string); !ok {
		t.Fatalf("committed checkpointTime = %T, want string", committed["checkpointTime"])
	}
	if _, ok := committed["nextAt"].(string); !ok {
		t.Fatalf("committed nextAt = %T, want string", committed["nextAt"])
	}
	if _, ok := committed["at"].(string); !ok {
		t.Fatalf("committed at = %T, want string", committed["at"])
	}

	// 只读：不增加 billing_reads、不改任务游标。
	if after := f.countTable("billing_reads"); after != readsBefore {
		t.Fatalf("billing_reads changed by detail endpoint: %d -> %d", readsBefore, after)
	}
	if after := f.taskCursor(); after != taskBefore {
		t.Fatalf("billing_tasks changed by detail endpoint: %+v -> %+v", taskBefore, after)
	}
}

// 存储未初始化 / 已关闭 → 500 storage_error（沿用报表错误约定）。
func TestBackfillDetailStorageFailure(t *testing.T) {
	mux := http.NewServeMux()
	Mount(mux, Deps{})
	rec := newAPIFixture(t).do(mux, http.MethodGet, "/api/v1/admin/billing/backfill-detail", "")
	decodeAPIError(t, rec, http.StatusInternalServerError, domain.CodeStorageError)

	f := newAPIFixture(t)
	if err := f.store.Close(); err != nil {
		t.Fatalf("close store: %v", err)
	}
	mux = http.NewServeMux()
	Mount(mux, Deps{Store: f.store, Clock: f.clock, WorkersEnabled: true})
	rec = f.do(mux, http.MethodGet, "/api/v1/admin/billing/backfill-detail", "")
	decodeAPIError(t, rec, http.StatusInternalServerError, domain.CodeStorageError)
}

func (f *apiFixture) countTable(table string) int {
	f.t.Helper()
	var n int
	if err := f.raw.QueryRow(`SELECT COUNT(*) FROM ` + table).Scan(&n); err != nil {
		f.t.Fatalf("count %s: %v", table, err)
	}
	return n
}

func (f *apiFixture) taskCursor() string {
	f.t.Helper()
	var page, pageSize, total, headID, scanCount, approx, cursorVersion, tailID, checkpointID, checkpointHit int64
	var lookback int
	var nextAt, lastAt, lastError, headTime, tailTime, checkpointTime, activeUntil string
	if err := f.raw.QueryRow(`SELECT page, page_size, total, head_id, scan_count, next_at, last_at, last_error,
		approximate, cursor_version, head_time, tail_time, tail_id, lookback, checkpoint_time, checkpoint_id,
		checkpoint_hit, active_until FROM billing_tasks LIMIT 1`).Scan(
		&page, &pageSize, &total, &headID, &scanCount, &nextAt, &lastAt, &lastError,
		&approx, &cursorVersion, &headTime, &tailTime, &tailID, &lookback, &checkpointTime, &checkpointID,
		&checkpointHit, &activeUntil); err != nil {
		f.t.Fatalf("read task cursor: %v", err)
	}
	return fmt.Sprintf("%d|%d|%d|%d|%d|%s|%s|%s|%d|%d|%s|%s|%d|%d|%s|%d|%d|%s",
		page, pageSize, total, headID, scanCount, nextAt, lastAt, lastError,
		approx, cursorVersion, headTime, tailTime, tailID, lookback, checkpointTime, checkpointID,
		checkpointHit, activeUntil)
}

func assertKeys(t *testing.T, label string, got map[string]any, want []string) {
	t.Helper()
	if len(got) != len(want) {
		t.Fatalf("%s keys = %v, want exactly %v", label, mapKeys(got), want)
	}
	for _, key := range want {
		if _, ok := got[key]; !ok {
			t.Fatalf("%s key %q missing; keys = %v", label, key, mapKeys(got))
		}
	}
}

func mapKeys(m map[string]any) []string {
	keys := make([]string, 0, len(m))
	for key := range m {
		keys = append(keys, key)
	}
	return keys
}
