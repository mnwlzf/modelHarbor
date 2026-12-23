package persistence

import (
	"context"
	"database/sql"
	"fmt"
	"path/filepath"
	"testing"
	"time"
)

func timePtrEqual(got *time.Time, want time.Time) bool {
	return got != nil && got.Equal(want)
}

// FR-BILL-038 / FR-UI-031: backfill detail extends the overview with task cursor
// evidence and the latest 24h page-read telemetry (newest first), joining account
// and site names, counting reads per full 24h key, and never writing billing state.
func TestBillingBackfillDetailAggregates(t *testing.T) {
	f := newBillingFixture(t)
	now := time.Date(2026, 12, 20, 10, 30, 0, 0, time.UTC)
	const (
		rawModel       = "rollback-alias"
		canonicalModel = "rollback-model"
		day            = "2026-12-20"
	)
	exec := func(q string, args ...any) {
		t.Helper()
		if _, err := f.store.db.ExecContext(f.ctx, q, args...); err != nil {
			t.Fatalf("exec %q: %v", q, err)
		}
	}
	// 模型别名：任务与遥测存原始模型名，作用域/读取事件展示规范模型名。
	exec(`INSERT INTO model_name_mappings(alias,target,created_at,updated_at) VALUES(?,?,?,?)`,
		rawModel, canonicalModel, billingTime(now), billingTime(now))

	// 一个待回写行：pendingByModel 仍按原始模型名聚合（沿用 /billing/overview）。
	exec(`INSERT INTO billing_pending(request_id,sequence,account_id,site_id,upstream_id,model,day,queued_at,status)
		VALUES(?,?,?,?,?,?,?,?,?)`,
		9101, 0, f.account.ID, f.site.ID, "client:bk-1", rawModel, day, billingTime(now.Add(-10*time.Minute)), "pending")

	headAt := now.Add(-2 * time.Hour)
	checkpointAt := now.Add(-5 * time.Minute)
	tailAt := now.Add(-6 * time.Hour)
	activeUntil := now.Add(12 * time.Hour)
	nextAt := now.Add(2 * time.Minute)
	lastAt := now.Add(-time.Minute)
	// 扫描中的作用域：带全部游标/检查点证据列。
	exec(`INSERT INTO billing_tasks(account_id,model,day,page,page_size,total,head_time,head_id,scan_count,next_at,last_at,last_error,
		checkpoint_time,checkpoint_id,checkpoint_hit,approximate,tail_time,tail_id,lookback,cursor_version,active_until,no_progress_reads)
		VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
		f.account.ID, rawModel, day, 2, 50, 120, billingTime(headAt), 900, 1, billingTime(nextAt), billingTime(lastAt), "",
		billingTime(checkpointAt), 800, 1, 0, billingTime(tailAt), 700, 1, 7, billingTime(activeUntil), 4)
	// 从未首读的作用域：所有游标证据为空/0。
	exec(`INSERT INTO billing_tasks(account_id,model,day,page,page_size,total,next_at,active_until,cursor_version)
		VALUES(?,?,?,?,?,?,?,?,?)`,
		f.account.ID, "idle-model", day, 1, 50, -1, billingTime(now.Add(5*time.Minute)), "", 1)
	// 有 1 条遥测的排队作用域。
	exec(`INSERT INTO billing_tasks(account_id,model,day,page,page_size,total,next_at,active_until,cursor_version)
		VALUES(?,?,?,?,?,?,?,?,?)`,
		f.account.ID, "other-model", day, 1, 50, -1, billingTime(now.Add(5*time.Minute)), "", 1)

	samples := []BillingReadSample{
		{ReadID: "bk-committed", AccountID: f.account.ID, SiteID: f.site.ID, Model: rawModel, Day: day,
			Page: 1, PageSize: 50, Outcome: "committed", Records: 28, Total: 28, ElapsedMs: 993,
			NextPage: 2, ScanCount: 1, CheckpointHit: true, CheckpointID: 800,
			CheckpointTime: checkpointAt, NextAt: nextAt, At: now.Add(-3 * time.Minute)},
		{ReadID: "bk-failed", AccountID: f.account.ID, SiteID: f.site.ID, Model: rawModel, Day: day,
			Page: 2, PageSize: 50, Outcome: "failed", ErrorCode: "upstream_unavailable", ElapsedMs: 41,
			ScanCount: 1, Approximate: true, CheckpointID: 800,
			CheckpointTime: checkpointAt, NextAt: now.Add(5 * time.Minute), At: now.Add(-time.Minute)},
		{ReadID: "bk-other", AccountID: f.account.ID, SiteID: f.site.ID, Model: "other-model", Day: day,
			Page: 1, PageSize: 50, Outcome: "committed", Records: 1, Total: 1, ElapsedMs: 12,
			NextPage: 2, At: now.Add(-2 * time.Minute)},
		// 窗口外（25h 前）的样本：不进入 reads / readTelemetry / readsInWindow。
		{ReadID: "bk-old", AccountID: f.account.ID, SiteID: f.site.ID, Model: rawModel, Day: day,
			Page: 1, PageSize: 50, Outcome: "committed", Records: 1, Total: 1, ElapsedMs: 9,
			NextPage: 2, At: now.Add(-25 * time.Hour)},
	}
	for _, sample := range samples {
		if err := f.store.RecordBillingReadSample(f.ctx, sample); err != nil {
			t.Fatalf("record sample %s: %v", sample.ReadID, err)
		}
	}
	// 旧遥测行（模拟迁移前的行）：游标列全部取默认 0/''，读取侧必须输出 null/0/false。
	exec(`INSERT INTO billing_read_telemetry(read_id,account_id,site_id,model,day,page,page_size,outcome,records,total,elapsed_ms,error_code,at)
		VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?)`,
		"bk-legacy", f.account.ID, f.site.ID, rawModel, day, 2, 50, "committed", 3, 10, 120, "",
		billingTime(now.Add(-4*time.Minute)))

	// 只读基线。
	taskBefore, err := f.store.GetBillingTask(f.ctx, f.account.ID, rawModel, day)
	if err != nil {
		t.Fatalf("get task before: %v", err)
	}
	countRows := func(table string) int {
		t.Helper()
		var n int
		if err := f.store.db.QueryRowContext(f.ctx, `SELECT COUNT(*) FROM `+table).Scan(&n); err != nil {
			t.Fatalf("count %s: %v", table, err)
		}
		return n
	}
	readsBefore, ledgerBefore := countRows("billing_reads"), countRows("billing_ledger")

	got, err := f.store.BillingBackfillDetail(f.ctx, now, time.UTC, true)
	if err != nil {
		t.Fatalf("BillingBackfillDetail: %v", err)
	}
	if !got.Enabled || got.GeneratedAt != "2026-12-20T10:30:00Z" {
		t.Fatalf("enabled/generatedAt = %v/%q", got.Enabled, got.GeneratedAt)
	}
	if got.Freshness.PendingRows != 1 {
		t.Fatalf("freshness.pendingRows = %d, want 1", got.Freshness.PendingRows)
	}
	if len(got.PendingByModel) != 1 || got.PendingByModel[0].Rows != 1 || got.PendingByModel[0].Model != rawModel ||
		got.PendingByModel[0].AccountName != "billing-account" {
		t.Fatalf("pendingByModel = %+v", got.PendingByModel)
	}

	// scopes：扫描中的在前；其余 day DESC、model ASC。别名归一为规范名。
	if len(got.Scopes) != 3 {
		t.Fatalf("scopes = %d, want 3", len(got.Scopes))
	}
	wantOrder := []string{canonicalModel, "idle-model", "other-model"}
	for i, want := range wantOrder {
		if got.Scopes[i].Model != want {
			t.Fatalf("scopes[%d].model = %q, want %q (order %v)", i, got.Scopes[i].Model, want, got.Scopes)
		}
	}
	scan := got.Scopes[0]
	if scan.AccountID != f.account.ID || scan.AccountName != "billing-account" ||
		scan.SiteID != f.site.ID || scan.SiteName != "billing-site" || scan.Day != day {
		t.Fatalf("scope identity = %+v", scan)
	}
	if scan.Page != 2 || scan.PageSize != 50 || scan.Total != 120 || scan.ScanCount != 1 ||
		scan.LastError != "" || scan.Approximate || scan.Paused || scan.PausedReason != "" || scan.CooldownUntil != nil {
		t.Fatalf("scope base fields = %+v", scan)
	}
	// FR-BILL-037/046：回填明细必须透传无进展计数与 stalled，不能把卡死任务显示成健康。
	if scan.NoProgressReads != 4 || !scan.Stalled || !scan.Lookback || scan.TaskModel != rawModel {
		t.Fatalf("scope diagnostic projection = noProgress:%d stalled:%v lookback:%v taskModel:%q",
			scan.NoProgressReads, scan.Stalled, scan.Lookback, scan.TaskModel)
	}
	if !timePtrEqual(scan.NextAt, nextAt) || !timePtrEqual(scan.LastAt, lastAt) {
		t.Fatalf("scope nextAt/lastAt = %v/%v", scan.NextAt, scan.LastAt)
	}
	if !timePtrEqual(scan.HeadTime, headAt) || scan.HeadID != 900 ||
		!timePtrEqual(scan.TailTime, tailAt) || scan.TailID != 700 {
		t.Fatalf("scope head/tail = %v/%d/%v/%d", scan.HeadTime, scan.HeadID, scan.TailTime, scan.TailID)
	}
	if !scan.Lookback || !timePtrEqual(scan.CheckpointTime, checkpointAt) || scan.CheckpointID != 800 ||
		!scan.CheckpointHit || scan.CursorVersion != 7 || !timePtrEqual(scan.ActiveUntil, activeUntil) ||
		scan.BillingScope.Lookback != true || scan.BillingScope.NoProgressReads != 4 || !scan.BillingScope.Stalled {
		t.Fatalf("scope cursor = %+v", scan)
	}
	// readsInWindow 统计完整 24h（含窗口内全部 committed+failed，不含窗口外），与 200 条上限无关。
	if scan.ReadsInWindow != 3 {
		t.Fatalf("scan.readsInWindow = %d, want 3", scan.ReadsInWindow)
	}
	idle := got.Scopes[1]
	if idle.HeadTime != nil || idle.HeadID != 0 || idle.TailTime != nil || idle.TailID != 0 || idle.Lookback ||
		idle.CheckpointTime != nil || idle.CheckpointID != 0 || idle.CheckpointHit || idle.CursorVersion != 1 ||
		idle.ActiveUntil != nil || idle.ReadsInWindow != 0 {
		t.Fatalf("idle scope cursor = %+v", idle)
	}
	if got.Scopes[2].ReadsInWindow != 1 {
		t.Fatalf("other scope readsInWindow = %d, want 1", got.Scopes[2].ReadsInWindow)
	}

	// readTelemetry 继承 overview：窗口内 4 条样本（3 committed + 1 failed）。
	if got.ReadTelemetry == nil || got.ReadTelemetry.WindowHours != 24 || got.ReadTelemetry.Samples != 4 ||
		got.ReadTelemetry.Failures != 1 {
		t.Fatalf("readTelemetry = %+v", got.ReadTelemetry)
	}

	// reads：最近 24h、新→旧；包含 committed 与 failed，排除窗口外。
	if len(got.Reads) != 4 {
		t.Fatalf("reads = %d, want 4: %+v", len(got.Reads), got.Reads)
	}
	wantReadOrder := []string{"bk-failed", "bk-other", "bk-committed", "bk-legacy"}
	for i, want := range wantReadOrder {
		if got.Reads[i].ReadID != want {
			t.Fatalf("reads[%d].readId = %q, want %q", i, got.Reads[i].ReadID, want)
		}
	}
	// 失败行：不虚构 nextPage/checkpointHit；nextAt 取失败后的重排时间；游标来自任务。
	failed := got.Reads[0]
	if failed.AccountID != f.account.ID || failed.AccountName != "billing-account" ||
		failed.SiteID != f.site.ID || failed.SiteName != "billing-site" ||
		failed.Model != canonicalModel || failed.Day != day || failed.Page != 2 || failed.PageSize != 50 ||
		failed.Outcome != "failed" || failed.ErrorCode != "upstream_unavailable" ||
		failed.Records != 0 || failed.Total != 0 || failed.ElapsedMs != 41 {
		t.Fatalf("failed read = %+v", failed)
	}
	if failed.NextPage != nil || failed.ScanCount != 1 || failed.CheckpointHit || !failed.Approximate ||
		failed.CheckpointID != 800 || !timePtrEqual(failed.CheckpointTime, checkpointAt) ||
		!timePtrEqual(failed.NextAt, now.Add(5*time.Minute)) || !failed.At.Equal(now.Add(-time.Minute)) {
		t.Fatalf("failed read cursor = %+v", failed)
	}
	other := got.Reads[1]
	if other.Model != "other-model" || other.NextPage == nil || *other.NextPage != 2 ||
		!other.At.Equal(now.Add(-2*time.Minute)) || other.CheckpointTime != nil || other.NextAt != nil {
		t.Fatalf("other read = %+v", other)
	}
	committed := got.Reads[2]
	if committed.Model != canonicalModel || committed.Outcome != "committed" || committed.ErrorCode != "" ||
		committed.Records != 28 || committed.Total != 28 || committed.ElapsedMs != 993 ||
		committed.NextPage == nil || *committed.NextPage != 2 || committed.ScanCount != 1 ||
		!committed.CheckpointHit || committed.Approximate || committed.CheckpointID != 800 ||
		!timePtrEqual(committed.CheckpointTime, checkpointAt) || !timePtrEqual(committed.NextAt, nextAt) ||
		!committed.At.Equal(now.Add(-3*time.Minute)) {
		t.Fatalf("committed read = %+v", committed)
	}
	// 旧遥测行：nextPage=null，游标列 0/false/null，不编造。
	legacy := got.Reads[3]
	if legacy.ReadID != "bk-legacy" || legacy.NextPage != nil || legacy.ScanCount != 0 ||
		legacy.CheckpointHit || legacy.Approximate || legacy.CheckpointID != 0 ||
		legacy.CheckpointTime != nil || legacy.NextAt != nil ||
		legacy.Records != 3 || legacy.Total != 10 || legacy.ElapsedMs != 120 ||
		!legacy.At.Equal(now.Add(-4*time.Minute)) {
		t.Fatalf("legacy read = %+v", legacy)
	}

	// 只读：不改任务游标、不新增 billing_reads/billing_ledger。
	taskAfter, err := f.store.GetBillingTask(f.ctx, f.account.ID, rawModel, day)
	if err != nil {
		t.Fatalf("get task after: %v", err)
	}
	if taskAfter != taskBefore {
		t.Fatalf("task changed by read-only detail: %+v -> %+v", taskBefore, taskAfter)
	}
	if after := countRows("billing_reads"); after != readsBefore {
		t.Fatalf("billing_reads changed by read-only detail: %d -> %d", readsBefore, after)
	}
	if after := countRows("billing_ledger"); after != ledgerBefore {
		t.Fatalf("billing_ledger changed by read-only detail: %d -> %d", ledgerBefore, after)
	}

	// enabled 透传采集开关（false 时仍可读已落库数据）。
	disabled, err := f.store.BillingBackfillDetail(f.ctx, now, time.UTC, false)
	if err != nil {
		t.Fatalf("BillingBackfillDetail(disabled): %v", err)
	}
	if disabled.Enabled || len(disabled.Scopes) != 3 || len(disabled.Reads) != 4 {
		t.Fatalf("disabled detail = enabled:%v scopes:%d reads:%d", disabled.Enabled, len(disabled.Scopes), len(disabled.Reads))
	}
}

// FR-BILL-038: reads are capped at the fixed 200 newest events in the 24h window,
// while readsInWindow still counts every telemetry row in that full window.
func TestBillingBackfillDetailReadLimitAndWindowCount(t *testing.T) {
	f := newBillingFixture(t)
	now := time.Date(2026, 12, 21, 10, 0, 0, 0, time.UTC)
	const (
		model = "bulk-model"
		day   = "2026-12-21"
	)
	if _, err := f.store.db.ExecContext(f.ctx, `INSERT INTO billing_tasks(account_id,model,day,page,page_size,total,next_at,active_until,cursor_version)
		VALUES(?,?,?,?,?,?,?,?,?)`,
		f.account.ID, model, day, 1, 50, 500, billingTime(now.Add(time.Minute)), billingTime(now.Add(12*time.Hour)), 1); err != nil {
		t.Fatalf("insert task: %v", err)
	}
	tx, err := f.store.db.BeginTx(f.ctx, nil)
	if err != nil {
		t.Fatalf("begin bulk insert: %v", err)
	}
	stmt, err := tx.PrepareContext(f.ctx, `INSERT INTO billing_read_telemetry(read_id,account_id,site_id,model,day,page,page_size,outcome,
		records,total,elapsed_ms,error_code,next_page,scan_count,checkpoint_hit,approximate,checkpoint_id,checkpoint_time,next_at,at)
		VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`)
	if err != nil {
		t.Fatalf("prepare bulk insert: %v", err)
	}
	for i := 0; i < 205; i++ {
		at := now.Add(-time.Duration(i+1) * time.Second)
		if _, err := stmt.ExecContext(f.ctx, fmt.Sprintf("bulk-%03d", i), f.account.ID, f.site.ID, model, day,
			1, 50, "committed", 10, 200, int64(10+i), "", 2, 0, 0, 0, 0, "", "", billingTime(at)); err != nil {
			t.Fatalf("insert bulk telemetry %d: %v", i, err)
		}
	}
	// 窗口外一条：不进入 reads，也不计入 readsInWindow。
	if _, err := stmt.ExecContext(f.ctx, "bulk-old", f.account.ID, f.site.ID, model, day,
		1, 50, "committed", 1, 1, 5, "", 2, 0, 0, 0, 0, "", "", billingTime(now.Add(-25*time.Hour))); err != nil {
		t.Fatalf("insert out-of-window telemetry: %v", err)
	}
	stmt.Close()
	if err := tx.Commit(); err != nil {
		t.Fatalf("commit bulk insert: %v", err)
	}

	got, err := f.store.BillingBackfillDetail(f.ctx, now, time.UTC, true)
	if err != nil {
		t.Fatalf("BillingBackfillDetail: %v", err)
	}
	if len(got.Reads) != 200 {
		t.Fatalf("reads = %d, want fixed limit 200", len(got.Reads))
	}
	if got.Reads[0].ReadID != "bulk-000" || got.Reads[199].ReadID != "bulk-199" {
		t.Fatalf("newest-first window = %q..%q", got.Reads[0].ReadID, got.Reads[199].ReadID)
	}
	for i := 1; i < len(got.Reads); i++ {
		if got.Reads[i].At.After(got.Reads[i-1].At) {
			t.Fatalf("reads not newest-first at %d: %s after %s", i, got.Reads[i].At, got.Reads[i-1].At)
		}
	}
	if last := got.Reads[199]; last.NextPage == nil || *last.NextPage != 2 || last.ScanCount != 0 ||
		last.CheckpointTime != nil || last.NextAt != nil {
		t.Fatalf("bulk last read = %+v", last)
	}
	if len(got.Scopes) != 1 || got.Scopes[0].ReadsInWindow != 205 {
		t.Fatalf("readsInWindow = %+v, want 205 over the full 24h window", got.Scopes)
	}
	if got.ReadTelemetry == nil || got.ReadTelemetry.Samples != 205 || got.ReadTelemetry.Failures != 0 {
		t.Fatalf("readTelemetry = %+v, want 205 samples", got.ReadTelemetry)
	}
}

// FR-BILL-038: an old database whose billing_read_telemetry lacks the cursor columns
// is migrated idempotently; legacy rows keep 0/” defaults (rendered null where
// unknown) and new cursor fields survive a second Open.
func TestBillingReadTelemetryCursorColumnsMigration(t *testing.T) {
	now := time.Date(2026, 12, 20, 10, 30, 0, 0, time.UTC)
	path := filepath.Join(t.TempDir(), "legacy-telemetry.db")
	raw, err := sql.Open("sqlite", path)
	if err != nil {
		t.Fatalf("open legacy db: %v", err)
	}
	legacy := `
CREATE TABLE billing_read_telemetry (
	id         INTEGER PRIMARY KEY AUTOINCREMENT,
	read_id    TEXT NOT NULL DEFAULT '',
	account_id INTEGER NOT NULL DEFAULT 0,
	site_id    INTEGER NOT NULL DEFAULT 0,
	model      TEXT NOT NULL DEFAULT '',
	day        TEXT NOT NULL DEFAULT '',
	page       INTEGER NOT NULL DEFAULT 0,
	page_size  INTEGER NOT NULL DEFAULT 0,
	outcome    TEXT NOT NULL DEFAULT 'committed',
	records    INTEGER NOT NULL DEFAULT 0,
	total      INTEGER NOT NULL DEFAULT 0,
	elapsed_ms INTEGER NOT NULL DEFAULT 0,
	error_code TEXT NOT NULL DEFAULT '',
	at         TEXT NOT NULL
);
INSERT INTO billing_read_telemetry(read_id,account_id,site_id,model,day,page,page_size,outcome,records,total,elapsed_ms,error_code,at)
VALUES('legacy-row',1,1,'legacy-model','2026-12-20',2,50,'committed',3,10,120,'','2026-12-20T09:30:00.000000000Z');
`
	if _, err := raw.Exec(legacy); err != nil {
		raw.Close()
		t.Fatalf("create legacy schema: %v", err)
	}
	if err := raw.Close(); err != nil {
		t.Fatalf("close legacy db: %v", err)
	}

	store, err := Open(path)
	if err != nil {
		t.Fatalf("Open migrated db: %v", err)
	}
	for _, name := range []string{"next_page", "scan_count", "checkpoint_hit", "approximate", "checkpoint_id", "checkpoint_time", "next_at"} {
		var found int
		if err := store.db.QueryRow(`SELECT COUNT(*) FROM pragma_table_info('billing_read_telemetry') WHERE name=?`, name).Scan(&found); err != nil {
			t.Fatalf("table_info billing_read_telemetry.%s: %v", name, err)
		}
		if found != 1 {
			t.Fatalf("billing_read_telemetry.%s column was not added by migration", name)
		}
	}
	exec := func(q string, args ...any) {
		t.Helper()
		if _, err := store.db.ExecContext(context.Background(), q, args...); err != nil {
			t.Fatalf("exec %q: %v", q, err)
		}
	}
	exec(`INSERT INTO sites(id,name,platform,base_url,enabled,options,created_at) VALUES(1,'legacy-site','sub2api','https://up.example.com',1,'{}',?)`, billingTime(now))
	exec(`INSERT INTO accounts(id,site_id,name,credential,enabled,created_at) VALUES(1,1,'legacy-account','enc',1,?)`, billingTime(now))
	exec(`INSERT INTO billing_tasks(account_id,model,day,page,page_size,total,head_time,head_id,scan_count,next_at,last_at,checkpoint_time,checkpoint_id,checkpoint_hit,approximate,tail_time,tail_id,lookback,cursor_version,active_until)
		VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
		1, "legacy-model", "2026-12-20", 2, 50, 10, billingTime(now.Add(-2*time.Hour)), 44, 2,
		billingTime(now.Add(time.Minute)), billingTime(now.Add(-time.Minute)), billingTime(now.Add(-90*time.Minute)),
		40, 1, 1, billingTime(now.Add(-3*time.Hour)), 30, 1, 5, billingTime(now.Add(12*time.Hour)))

	// 旧行取默认值 0/''。
	var nextPage, scanCount, checkpointHit, approximate, checkpointID int
	var checkpointTime, nextAt string
	if err := store.db.QueryRow(`SELECT next_page,scan_count,checkpoint_hit,approximate,checkpoint_id,checkpoint_time,next_at
		FROM billing_read_telemetry WHERE read_id='legacy-row'`).Scan(
		&nextPage, &scanCount, &checkpointHit, &approximate, &checkpointID, &checkpointTime, &nextAt); err != nil {
		t.Fatalf("read legacy defaults: %v", err)
	}
	if nextPage != 0 || scanCount != 0 || checkpointHit != 0 || approximate != 0 || checkpointID != 0 || checkpointTime != "" || nextAt != "" {
		t.Fatalf("legacy defaults = %d/%d/%d/%d/%d/%q/%q, want zeros", nextPage, scanCount, checkpointHit, approximate, checkpointID, checkpointTime, nextAt)
	}

	// 旧行经明细读取：nextPage=null、游标 0/false/null，但名称与基础遥测字段保留。
	got, err := store.BillingBackfillDetail(context.Background(), now, time.UTC, true)
	if err != nil {
		t.Fatalf("BillingBackfillDetail legacy: %v", err)
	}
	if len(got.Reads) != 1 {
		t.Fatalf("legacy reads = %d, want 1", len(got.Reads))
	}
	legacyRead := got.Reads[0]
	if legacyRead.ReadID != "legacy-row" || legacyRead.AccountName != "legacy-account" || legacyRead.SiteName != "legacy-site" ||
		legacyRead.NextPage != nil || legacyRead.ScanCount != 0 || legacyRead.CheckpointHit || legacyRead.Approximate ||
		legacyRead.CheckpointID != 0 || legacyRead.CheckpointTime != nil || legacyRead.NextAt != nil ||
		legacyRead.Records != 3 || legacyRead.Total != 10 || legacyRead.ElapsedMs != 120 ||
		!legacyRead.At.Equal(now.Add(-time.Hour)) {
		t.Fatalf("legacy detail read = %+v", legacyRead)
	}
	if len(got.Scopes) != 1 || got.Scopes[0].ReadsInWindow != 1 || got.Scopes[0].HeadID != 44 || got.Scopes[0].CursorVersion != 5 {
		t.Fatalf("legacy detail scopes = %+v", got.Scopes)
	}

	// 新行：cursor 字段完整落库。
	checkpointAt := now.Add(-20 * time.Minute)
	nextAtWanted := now.Add(5 * time.Minute)
	if err := store.RecordBillingReadSample(context.Background(), BillingReadSample{
		ReadID: "new-row", AccountID: 1, SiteID: 1, Model: "legacy-model", Day: "2026-12-20",
		Page: 2, PageSize: 50, Outcome: "committed", Records: 5, Total: 25, ElapsedMs: 88,
		NextPage: 3, ScanCount: 2, CheckpointHit: true, Approximate: true,
		CheckpointID: 55, CheckpointTime: checkpointAt, NextAt: nextAtWanted,
		At: now.Add(-10 * time.Minute),
	}); err != nil {
		t.Fatalf("record new cursor sample: %v", err)
	}
	if err := store.Close(); err != nil {
		t.Fatalf("close store: %v", err)
	}

	// 幂等：再次 Open 不报错，旧行与新行都保留。
	again, err := Open(path)
	if err != nil {
		t.Fatalf("second Open should be idempotent: %v", err)
	}
	defer again.Close()
	got, err = again.BillingBackfillDetail(context.Background(), now, time.UTC, true)
	if err != nil {
		t.Fatalf("BillingBackfillDetail after reopen: %v", err)
	}
	if len(got.Reads) != 2 || got.Reads[0].ReadID != "new-row" || got.Reads[1].ReadID != "legacy-row" {
		t.Fatalf("reopened reads = %+v", got.Reads)
	}
	newRow := got.Reads[0]
	if newRow.NextPage == nil || *newRow.NextPage != 3 || newRow.ScanCount != 2 || !newRow.CheckpointHit ||
		!newRow.Approximate || newRow.CheckpointID != 55 || !timePtrEqual(newRow.CheckpointTime, checkpointAt) ||
		!timePtrEqual(newRow.NextAt, nextAtWanted) {
		t.Fatalf("new cursor row after reopen = %+v", newRow)
	}
	if got.Reads[1].NextPage != nil || got.Reads[1].CheckpointTime != nil || got.Reads[1].NextAt != nil {
		t.Fatalf("legacy row changed after reopen: %+v", got.Reads[1])
	}
	if len(got.Scopes) != 1 || got.Scopes[0].ReadsInWindow != 2 {
		t.Fatalf("reopened scopes = %+v", got.Scopes)
	}
}
