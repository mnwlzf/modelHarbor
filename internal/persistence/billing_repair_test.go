package persistence

import (
	"crypto/sha256"
	"database/sql"
	"encoding/hex"
	"fmt"
	"os"
	"reflect"
	"testing"
	"time"
)

// FR-BILL-005 / NFR-REL-002：旧版本 lookback 终态缺陷遗留的存量卡死任务修复。
//
// 生产快照（2026-12-21 07:44 UTC）：
//   - billing_tasks 56 行 = 33 行 page>1 AND lookback=1（29 行 page=2、1 行 page=3、3 行 page=4），
//     全部 approximate=1、checkpoint_hit=0、scan_count=1、checkpoint_id 非 0；
//   - 其余 23 行都是干净的 page=1、total=-1、lookback=0、head/tail=0 的空闲任务，没有其它形状；
//   - pending 395 行全部 pending、ledger 3067 行、matches 0 行、reads 4518 行。
//
// 迁移只归一化 page>1 AND lookback=1 的行，其余行与 pending/ledger/matches/reads/gates
// 必须原样保留；守卫保证重复启动幂等。

// repairTaskRow 是 billing_tasks 的原始行视图（时间保留数据库文本，便于逐字段断言未改动）。
type repairTaskRow struct {
	Page           int
	PageSize       int
	Total          int
	HeadTime       string
	TailTime       string
	HeadID         int64
	TailID         int64
	ScanCount      int
	NextAt         string
	LastAt         string
	LastError      string
	CheckpointTime string
	CheckpointID   int64
	CheckpointHit  int
	Approximate    int
	Lookback       int
	CursorVersion  int64
	ActiveUntil    string
	AccountEpoch   int64
}

func readRepairTask(t *testing.T, db *sql.DB, accountID int64, model, day string) repairTaskRow {
	t.Helper()
	var r repairTaskRow
	err := db.QueryRow(`
		SELECT page, page_size, total, head_time, tail_time, head_id, tail_id, scan_count,
		       next_at, last_at, last_error, checkpoint_time, checkpoint_id, checkpoint_hit,
		       approximate, lookback, cursor_version, active_until, account_epoch
		FROM billing_tasks WHERE account_id=? AND model=? AND day=?`, accountID, model, day).
		Scan(&r.Page, &r.PageSize, &r.Total, &r.HeadTime, &r.TailTime, &r.HeadID, &r.TailID,
			&r.ScanCount, &r.NextAt, &r.LastAt, &r.LastError, &r.CheckpointTime, &r.CheckpointID,
			&r.CheckpointHit, &r.Approximate, &r.Lookback, &r.CursorVersion, &r.ActiveUntil, &r.AccountEpoch)
	if err != nil {
		t.Fatalf("read billing task %q: %v", model, err)
	}
	return r
}

type repairTaskSeed struct {
	model                      string
	page, pageSize, total      int
	headTime, tailTime         string
	headID, tailID             int64
	scanCount                  int
	nextAt, lastAt, lastError  string
	checkpointTime             string
	checkpointID               int64
	checkpointHit, approximate int
	lookback                   int
	cursorVersion              int64
	activeUntil                string
}

func insertRepairTask(t *testing.T, db *sql.DB, accountID int64, day string, s repairTaskSeed) {
	t.Helper()
	if _, err := db.Exec(`
		INSERT INTO billing_tasks(account_id, model, day, page, page_size, total, head_time, head_id,
			scan_count, next_at, last_at, last_error, checkpoint_time, checkpoint_id, checkpoint_hit,
			approximate, tail_time, tail_id, lookback, cursor_version, active_until, account_epoch)
		VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,0)`,
		accountID, s.model, day, s.page, s.pageSize, s.total, s.headTime, s.headID,
		s.scanCount, s.nextAt, s.lastAt, s.lastError, s.checkpointTime, s.checkpointID, s.checkpointHit,
		s.approximate, s.tailTime, s.tailID, s.lookback, s.cursorVersion, s.activeUntil); err != nil {
		t.Fatalf("insert billing task %q: %v", s.model, err)
	}
}

func mustExecRepair(t *testing.T, db *sql.DB, query string, args ...any) {
	t.Helper()
	if _, err := db.Exec(query, args...); err != nil {
		t.Fatalf("exec %q: %v", query, err)
	}
}

func countRepairRows(t *testing.T, db *sql.DB, table string) int {
	t.Helper()
	var n int
	if err := db.QueryRow(`SELECT COUNT(*) FROM ` + table).Scan(&n); err != nil {
		t.Fatalf("count %s: %v", table, err)
	}
	return n
}

// TestBillingStuckLookbackRepairMigration 覆盖：守卫接线、只重置目标行、保留 checkpoint 与
// 账目/审计、cursor_version 递增并令旧游标 CAS 失效、next_at 立即可调度、二次执行幂等。
func TestBillingStuckLookbackRepairMigration(t *testing.T) {
	f := newBillingFixture(t)
	ctx := f.ctx
	const day = "2026-12-21"

	// 目标行 1：生产主形状（page=2、lookback=1、空 lookback 页、total=15<50）。
	insertRepairTask(t, f.store.db, f.account.ID, day, repairTaskSeed{
		model: "stuck-page2", page: 2, pageSize: 50, total: 15,
		headTime: "2026-12-21T05:17:21.697915000Z", headID: 54255,
		tailTime: "2026-12-21T05:15:10.474892000Z", tailID: 54238,
		scanCount: 1, nextAt: "2099-01-01T00:00:00Z", lastAt: "2026-12-21T07:28:37.695435085Z",
		checkpointTime: "2026-12-21T05:16:39.670125000Z", checkpointID: 54250,
		checkpointHit: 0, approximate: 1, lookback: 1, cursorVersion: 7,
		activeUntil: "2099-01-02T00:00:00Z",
	})
	// 目标行 2：另一变体（page=4、checkpoint==head、checkpoint_hit=1、last_error 非空）。
	insertRepairTask(t, f.store.db, f.account.ID, day, repairTaskSeed{
		model: "stuck-page4", page: 4, pageSize: 50, total: 125,
		headTime: "2026-12-21T07:15:29.088766000Z", headID: 53351670,
		tailTime: "2026-12-20T20:39:23.378758000Z", tailID: 52431734,
		scanCount: 1, nextAt: "2099-01-01T00:00:00Z", lastAt: "2026-12-21T07:35:27.774490767Z",
		lastError: "checkpoint_missing", checkpointTime: "2026-12-21T07:15:29.088766000Z",
		checkpointID: 53351670, checkpointHit: 1, approximate: 1, lookback: 1, cursorVersion: 3,
		activeUntil: "2099-01-02T00:00:00Z",
	})
	// 正常在途行：page>1 但 lookback=0（普通整页重叠防漂移重试）→ 不迁移。
	normalInflight := repairTaskSeed{
		model: "normal-inflight", page: 3, pageSize: 50, total: 100,
		headTime: "2026-12-21T06:00:00Z", headID: 900,
		tailTime: "2026-12-21T04:00:00Z", tailID: 800,
		scanCount: 2, nextAt: "2099-01-01T00:00:00Z", lastAt: "2026-12-21T07:00:00Z",
		checkpointTime: "2026-12-21T03:00:00Z", checkpointID: 700,
		checkpointHit: 0, approximate: 0, lookback: 0, cursorVersion: 11,
		activeUntil: "2099-01-02T00:00:00Z",
	}
	insertRepairTask(t, f.store.db, f.account.ID, day, normalInflight)
	// 正常空闲行：page=1、total=-1、head/tail=0、lookback=0 → 不迁移。
	normalIdle := repairTaskSeed{
		model: "normal-idle", page: 1, pageSize: 50, total: -1,
		scanCount: 5, nextAt: "2099-01-01T00:00:00Z", lastAt: "2026-12-21T07:00:00Z",
		checkpointTime: "2026-12-21T06:00:00Z", checkpointID: 500,
		checkpointHit: 0, approximate: 0, lookback: 0, cursorVersion: 4,
		activeUntil: "2099-01-02T00:00:00Z",
	}
	insertRepairTask(t, f.store.db, f.account.ID, day, normalIdle)

	beforeInflight := readRepairTask(t, f.store.db, f.account.ID, "normal-inflight", day)
	beforeIdle := readRepairTask(t, f.store.db, f.account.ID, "normal-idle", day)

	// 账目/待对账/匹配/读取审计/预算门：迁移不得删除或改写其中任何一行。
	mustExecRepair(t, f.store.db, `
		INSERT INTO billing_pending(request_id, sequence, key_id, account_id, site_id, token_id, origin,
			upstream_id, model, day, queued_at, started_at, status, billing, matched_at, account_epoch)
		VALUES(1001,1,0,?,?,?,'https://up.example.com','client:cid-preserved','stuck-page2',?,
			'2026-12-21T07:00:00Z','2026-12-21T06:59:59Z','pending','{"status":"pending"}',NULL,0)`,
		f.account.ID, f.site.ID, f.token.ID, day)
	mustExecRepair(t, f.store.db, `
		INSERT INTO billing_ledger(account_id, external_id, request_id, model, record, expires_at, conflicted)
		VALUES(?,'9001','client:cid-ledger','stuck-page2','{"input":10}','2099-01-01T00:00:00Z',0)`,
		f.account.ID)
	mustExecRepair(t, f.store.db, `
		INSERT INTO billing_matches(request_id, sequence, account_id, external_id, matched_at, account_epoch)
		VALUES(1002,1,?,'555','2026-12-21T07:01:00Z',0)`, f.account.ID)
	mustExecRepair(t, f.store.db, `
		INSERT INTO billing_reads(origin, account_id, at) VALUES
		('https://up.example.com', ?, '2026-12-21T07:02:00Z'),
		('https://up.example.com', ?, '2026-12-21T07:03:00Z')`, f.account.ID, f.account.ID)
	mustExecRepair(t, f.store.db, `
		INSERT INTO billing_gates(scope, next_at, cooldown, paused, last_error, failures)
		VALUES(?, '2026-12-21T07:05:00Z', '', 0, 'keep_gate', 0)`, billingAccountScope(f.account.ID))

	// 模拟从旧版本升级：删除修复迁移守卫（保留 page_size 迁移守卫），重开数据库走 Open→migrate。
	mustExecRepair(t, f.store.db,
		`DELETE FROM schema_migrations WHERE name=?`, billingStuckLookbackRepairMigration)
	path := f.store.path
	if err := f.store.Close(); err != nil {
		t.Fatalf("close store: %v", err)
	}
	reopened, err := Open(path)
	if err != nil {
		t.Fatalf("reopen migrated store: %v", err)
	}
	t.Cleanup(func() { _ = reopened.Close() })

	// 守卫与迁移时刻。
	var appliedAt string
	if err := reopened.db.QueryRow(`SELECT applied_at FROM schema_migrations WHERE name=?`,
		billingStuckLookbackRepairMigration).Scan(&appliedAt); err != nil {
		t.Fatalf("repair migration guard missing: %v", err)
	}
	if appliedAt == "" {
		t.Fatal("repair migration guard must record applied_at")
	}
	repairedAt, err := time.Parse(time.RFC3339Nano, appliedAt)
	if err != nil {
		t.Fatalf("parse repair applied_at %q: %v", appliedAt, err)
	}

	// 目标行 1：本轮状态清空；checkpoint/scan_count/last_at/page_size/active_until 保留；
	// cursor_version+1；next_at 立即到期。
	a := readRepairTask(t, reopened.db, f.account.ID, "stuck-page2", day)
	if a.Page != 1 || a.Total != -1 || a.HeadTime != "" || a.HeadID != 0 || a.TailTime != "" || a.TailID != 0 ||
		a.Lookback != 0 || a.CheckpointHit != 0 || a.Approximate != 0 {
		t.Fatalf("stuck-page2 round state not cleared: %+v", a)
	}
	if a.CheckpointID != 54250 || a.CheckpointTime != "2026-12-21T05:16:39.670125000Z" ||
		a.ScanCount != 1 || a.LastAt != "2026-12-21T07:28:37.695435085Z" || a.LastError != "" ||
		a.PageSize != 50 || a.ActiveUntil != "2099-01-02T00:00:00Z" || a.AccountEpoch != 0 {
		t.Fatalf("stuck-page2 audit/checkpoint fields changed: %+v", a)
	}
	if a.CursorVersion != 8 {
		t.Fatalf("stuck-page2 cursor_version = %d, want 8", a.CursorVersion)
	}
	nextAt, err := time.Parse(time.RFC3339Nano, a.NextAt)
	if err != nil {
		t.Fatalf("parse repaired next_at %q: %v", a.NextAt, err)
	}
	if !nextAt.Equal(repairedAt) || nextAt.After(time.Now().Add(time.Second)) {
		t.Fatalf("repaired next_at = %s, want migration time %s and due now", a.NextAt, appliedAt)
	}

	// 目标行 2：即使 checkpoint_hit=1 / last_error 非空也同样归一化；审计字段保留。
	b := readRepairTask(t, reopened.db, f.account.ID, "stuck-page4", day)
	if b.Page != 1 || b.Total != -1 || b.HeadTime != "" || b.HeadID != 0 || b.TailTime != "" || b.TailID != 0 ||
		b.Lookback != 0 || b.CheckpointHit != 0 || b.Approximate != 0 {
		t.Fatalf("stuck-page4 round state not cleared: %+v", b)
	}
	if b.CheckpointID != 53351670 || b.CheckpointTime != "2026-12-21T07:15:29.088766000Z" ||
		b.ScanCount != 1 || b.LastAt != "2026-12-21T07:35:27.774490767Z" ||
		b.LastError != "checkpoint_missing" || b.CursorVersion != 4 {
		t.Fatalf("stuck-page4 audit/checkpoint fields changed: %+v", b)
	}
	// 非目标行逐字段完全不变（含 cursor_version、next_at、checkpoint、lookback 等）。
	if got := readRepairTask(t, reopened.db, f.account.ID, "normal-inflight", day); !reflect.DeepEqual(got, beforeInflight) {
		t.Fatalf("normal in-flight task changed:\n got=%+v\nwant=%+v", got, beforeInflight)
	}
	if got := readRepairTask(t, reopened.db, f.account.ID, "normal-idle", day); !reflect.DeepEqual(got, beforeIdle) {
		t.Fatalf("normal idle task changed:\n got=%+v\nwant=%+v", got, beforeIdle)
	}

	// pending 保留：仍为 pending、billing JSON 与 upstream 关联 ID 未改、未伪造 matched_at。
	var pUpstream, pStatus, pBilling string
	var pMatched sql.NullString
	if err := reopened.db.QueryRow(`
		SELECT upstream_id, status, billing, matched_at FROM billing_pending
		WHERE request_id=1001 AND sequence=1`).Scan(&pUpstream, &pStatus, &pBilling, &pMatched); err != nil {
		t.Fatalf("read preserved pending: %v", err)
	}
	if pUpstream != "client:cid-preserved" || pStatus != "pending" || pBilling != `{"status":"pending"}` || pMatched.Valid {
		t.Fatalf("pending row changed: upstream=%q status=%q billing=%q matched=%v", pUpstream, pStatus, pBilling, pMatched)
	}
	if n := countRepairRows(t, reopened.db, "billing_pending"); n != 1 {
		t.Fatalf("billing_pending rows = %d, want 1", n)
	}
	// ledger / matches / reads / gates 原样保留。
	var lRequestID, lModel, lRecord, lExpires string
	var lConflicted int
	if err := reopened.db.QueryRow(`
		SELECT request_id, model, record, expires_at, conflicted FROM billing_ledger
		WHERE account_id=? AND external_id='9001'`, f.account.ID).
		Scan(&lRequestID, &lModel, &lRecord, &lExpires, &lConflicted); err != nil {
		t.Fatalf("read preserved ledger: %v", err)
	}
	if lRequestID != "client:cid-ledger" || lModel != "stuck-page2" || lRecord != `{"input":10}` ||
		lExpires != "2099-01-01T00:00:00Z" || lConflicted != 0 {
		t.Fatalf("ledger row changed: %q %q %q %q %d", lRequestID, lModel, lRecord, lExpires, lConflicted)
	}
	if n := countRepairRows(t, reopened.db, "billing_ledger"); n != 1 {
		t.Fatalf("billing_ledger rows = %d, want 1", n)
	}
	var mExternal, mMatchedAt string
	if err := reopened.db.QueryRow(`SELECT external_id, matched_at FROM billing_matches WHERE request_id=1002 AND sequence=1`).
		Scan(&mExternal, &mMatchedAt); err != nil {
		t.Fatalf("read preserved match: %v", err)
	}
	if mExternal != "555" || mMatchedAt != "2026-12-21T07:01:00Z" {
		t.Fatalf("match row changed: %q %q", mExternal, mMatchedAt)
	}
	if n := countRepairRows(t, reopened.db, "billing_matches"); n != 1 {
		t.Fatalf("billing_matches rows = %d, want 1", n)
	}
	if n := countRepairRows(t, reopened.db, "billing_reads"); n != 2 {
		t.Fatalf("billing_reads rows = %d, want 2 (read budget audit must be preserved)", n)
	}
	var gNext, gCooldown, gLastError string
	var gPaused, gFailures int
	if err := reopened.db.QueryRow(`SELECT next_at, cooldown, paused, last_error, failures FROM billing_gates WHERE scope=?`,
		billingAccountScope(f.account.ID)).Scan(&gNext, &gCooldown, &gPaused, &gLastError, &gFailures); err != nil {
		t.Fatalf("read preserved gate: %v", err)
	}
	if gNext != "2026-12-21T07:05:00Z" || gCooldown != "" || gPaused != 0 || gLastError != "keep_gate" || gFailures != 0 {
		t.Fatalf("billing_gates row changed: %s %s %d %s %d", gNext, gCooldown, gPaused, gLastError, gFailures)
	}

	// 修复后的任务下一 tick 即可被调度（next_at 已到期、活动窗口内）；非目标行未到期不动。
	due, err := reopened.DueBillingTasks(ctx, time.Now().Add(time.Second), 100)
	if err != nil {
		t.Fatalf("due after repair: %v", err)
	}
	dueModels := map[string]bool{}
	for _, task := range due {
		dueModels[task.Model] = true
	}
	if len(due) != 2 || !dueModels["stuck-page2"] || !dueModels["stuck-page4"] {
		t.Fatalf("repaired tasks must be due immediately, got %+v", dueModels)
	}

	// 幂等 1：守卫已写入时再次 Open 不再重置（cursor_version/next_at 等逐字段不变）。
	afterFirst := readRepairTask(t, reopened.db, f.account.ID, "stuck-page2", day)
	if err := reopened.Close(); err != nil {
		t.Fatalf("close reopened store: %v", err)
	}
	reopenedAgain, err := Open(path)
	if err != nil {
		t.Fatalf("reopen again: %v", err)
	}
	t.Cleanup(func() { _ = reopenedAgain.Close() })
	if got := readRepairTask(t, reopenedAgain.db, f.account.ID, "stuck-page2", day); !reflect.DeepEqual(got, afterFirst) {
		t.Fatalf("guarded second open reset repaired task:\n got=%+v\nwant=%+v", got, afterFirst)
	}
	if got := readRepairTask(t, reopenedAgain.db, f.account.ID, "stuck-page4", day); !reflect.DeepEqual(got, b) {
		t.Fatalf("guarded second open reset second repaired task:\n got=%+v\nwant=%+v", got, b)
	}

	// 幂等 2：即使守卫丢失后重跑，目标谓词也已无行可改（UPDATE 0 行），不重复递增 cursor_version。
	mustExecRepair(t, reopenedAgain.db,
		`DELETE FROM schema_migrations WHERE name=?`, billingStuckLookbackRepairMigration)
	if err := reopenedAgain.Close(); err != nil {
		t.Fatalf("close reopenedAgain store: %v", err)
	}
	reopenedThird, err := Open(path)
	if err != nil {
		t.Fatalf("reopen third: %v", err)
	}
	t.Cleanup(func() { _ = reopenedThird.Close() })
	if got := readRepairTask(t, reopenedThird.db, f.account.ID, "stuck-page2", day); !reflect.DeepEqual(got, afterFirst) {
		t.Fatalf("guardless rerun reset repaired task:\n got=%+v\nwant=%+v", got, afterFirst)
	}
	var guards int
	if err := reopenedThird.db.QueryRow(`SELECT COUNT(*) FROM schema_migrations WHERE name=?`,
		billingStuckLookbackRepairMigration).Scan(&guards); err != nil || guards != 1 {
		t.Fatalf("repair guard after rerun = %d, err=%v", guards, err)
	}
}

// TestBillingStuckLookbackRepairResumesCleanRound 证明修复后的游标能被（修复后的）分页提交
// 状态机从页 1 干净接管：保留的旧 checkpoint 命中后进入 lookback，lookback 越界空页/末页
// 正常完成本轮、checkpoint 单调推进到新 head、scan_count+1，而不是退回旧的原地重读死循环。
// 本测试不依赖 migration 之外的存量数据；不产生 matched 或金额。
func TestBillingStuckLookbackRepairResumesCleanRound(t *testing.T) {
	f := newBillingFixture(t)
	ctx := f.ctx
	const model = "deepseek-v4-pro"
	const day = "2026-12-15"
	now := time.Date(2026, 12, 15, 10, 0, 0, 0, time.UTC)
	base := now.Add(-2 * time.Hour)
	if err := f.store.SetBillingOptions(ctx, f.account.ID, 20); err != nil {
		t.Fatalf("set page size 20: %v", err)
	}

	// 旧库里的卡死行：page=2、lookback=1、空 lookback 页，旧 checkpoint=1025（上一轮头部）。
	oldRows := paginatedUsageRows(1001, base.Add(30*time.Minute), 25, model) // 1025..1001
	insertRepairTask(t, f.store.db, f.account.ID, day, repairTaskSeed{
		model: model, page: 2, pageSize: 20, total: 25,
		headTime: billingTime(usageTime(t, oldRows[0])), headID: 1025,
		tailTime: billingTime(usageTime(t, oldRows[19])), tailID: 1006,
		scanCount: 1, nextAt: billingTime(now), lastAt: billingTime(now),
		checkpointTime: billingTime(usageTime(t, oldRows[0])), checkpointID: 1025,
		checkpointHit: 0, approximate: 1, lookback: 1, cursorVersion: 5,
		activeUntil: billingTime(now.Add(24 * time.Hour)),
	})
	mustExecRepair(t, f.store.db, `DELETE FROM schema_migrations WHERE name=?`, billingStuckLookbackRepairMigration)
	path := f.store.path
	if err := f.store.Close(); err != nil {
		t.Fatalf("close store: %v", err)
	}
	store, err := Open(path)
	if err != nil {
		t.Fatalf("reopen migrated store: %v", err)
	}
	t.Cleanup(func() { _ = store.Close() })

	repaired, err := store.GetBillingTask(ctx, f.account.ID, model, day)
	if err != nil {
		t.Fatalf("get repaired task: %v", err)
	}
	if repaired.Page != 1 || repaired.Total != -1 || repaired.HeadID != 0 || repaired.TailID != 0 ||
		repaired.Lookback || repaired.CheckpointHit || repaired.Approximate ||
		repaired.CheckpointID != 1025 || repaired.ScanCount != 1 || repaired.CursorVersion != 6 {
		t.Fatalf("task not repaired to clean page-1 round: %+v", repaired)
	}

	// 新数据在头部出现 20 行（2020..2001），总数 25→45；第 1 页全是新行、未命中旧检查点。
	newRows := paginatedUsageRows(2001, base.Add(60*time.Minute), 20, model)
	out, err := store.ApplyBillingPage(ctx, repaired, newRows, 45, now.Add(6*time.Minute), testTiming())
	if err != nil {
		t.Fatalf("repaired task page1: %v", err)
	}
	if out.Task.Page != 2 || out.Task.Total != 45 || out.Task.HeadID != 2020 || out.Task.HeadTime.Equal(time.Time{}) ||
		out.Task.Lookback || out.Task.CheckpointID != 1025 || out.Task.CursorVersion != 7 {
		t.Fatalf("after repaired page1: %+v", out.Task)
	}

	// 第 2 页以旧检查点 1025 开头，命中：安排 lookback 第 3 页，保留旧 checkpoint 直到认证完成。
	task, err := store.GetBillingTask(ctx, f.account.ID, model, day)
	if err != nil {
		t.Fatalf("reload after page1: %v", err)
	}
	out, err = store.ApplyBillingPage(ctx, task, oldRows[:20], 45, now.Add(7*time.Minute), testTiming())
	if err != nil {
		t.Fatalf("repaired task page2: %v", err)
	}
	if !out.Task.CheckpointHit || !out.Task.Lookback || out.Task.Page != 3 || out.Task.Total != 45 ||
		out.Task.ScanCount != 1 || out.Task.CheckpointID != 1025 || out.Task.CursorVersion != 8 {
		t.Fatalf("repaired task hit page should schedule lookback: %+v", out.Task)
	}

	// 第 3 页 lookback 读取更旧的 5 行（越过末尾，end）：本轮完成，checkpoint 推进到新 head 2020。
	task, err = store.GetBillingTask(ctx, f.account.ID, model, day)
	if err != nil {
		t.Fatalf("reload after page2: %v", err)
	}
	out, err = store.ApplyBillingPage(ctx, task, oldRows[20:], 45, now.Add(8*time.Minute), testTiming())
	if err != nil {
		t.Fatalf("repaired task lookback page: %v", err)
	}
	if out.Task.Page != 1 || out.Task.Total != -1 || out.Task.ScanCount != 2 || out.Task.Lookback ||
		out.Task.HeadID != 0 || out.Task.TailID != 0 || out.Task.LastError != "" || out.Task.Approximate {
		t.Fatalf("repaired task must complete clean round after lookback: %+v", out.Task)
	}
	if out.Task.CheckpointID != 2020 || !out.Task.CheckpointTime.Equal(usageTime(t, newRows[0])) {
		t.Fatalf("checkpoint must advance to new head 2020, got (%s,%d)", out.Task.CheckpointTime, out.Task.CheckpointID)
	}
	if out.Task.CursorVersion != 9 {
		t.Fatalf("cursor_version = %d, want 9", out.Task.CursorVersion)
	}
	if got := out.Task.NextAt.Sub(now.Add(8 * time.Minute)); got != 5*time.Minute {
		t.Fatalf("next_at after completed round = +%s, want RoundInterval 5m", got)
	}
	// 只有账本缓存被读取内容填充；没有 pending 时不得伪造 matched 或 billing_matches。
	if n := countRepairRows(t, store.db, "billing_matches"); n != 0 {
		t.Fatalf("billing_matches = %d, want 0 (must not fabricate matches)", n)
	}
	if n := countRepairRows(t, store.db, "billing_pending"); n != 0 {
		t.Fatalf("billing_pending = %d, want 0", n)
	}
	if n := countRepairRows(t, store.db, "billing_ledger"); n == 0 {
		t.Fatal("ledger cache should have been populated by the resumed scan")
	}
}

// repairTableFingerprint 对查询结果逐行逐列做 SHA-256 指纹（列宽/类型不参与），用于证明
// 迁移未改动账目、审计或预算表。查询必须自带 ORDER BY 以保证确定性。
func repairTableFingerprint(t *testing.T, db *sql.DB, query string) string {
	t.Helper()
	rows, err := db.Query(query)
	if err != nil {
		t.Fatalf("fingerprint query: %v", err)
	}
	defer rows.Close()
	cols, err := rows.Columns()
	if err != nil {
		t.Fatalf("fingerprint columns: %v", err)
	}
	h := sha256.New()
	for rows.Next() {
		vals := make([]any, len(cols))
		ptrs := make([]any, len(cols))
		for i := range vals {
			ptrs[i] = &vals[i]
		}
		if err := rows.Scan(ptrs...); err != nil {
			t.Fatalf("fingerprint scan: %v", err)
		}
		for i, v := range vals {
			var s string
			switch x := v.(type) {
			case nil:
				s = "<null>"
			case []byte:
				s = string(x)
			case string:
				s = x
			default:
				s = fmt.Sprint(x)
			}
			fmt.Fprintf(h, "%d:%d:%s|", i, len(s), s)
		}
		h.Write([]byte("\n"))
	}
	if err := rows.Err(); err != nil {
		t.Fatalf("fingerprint rows: %v", err)
	}
	return hex.EncodeToString(h.Sum(nil))
}

// TestBillingStuckLookbackRepairRehearsalSnapshot 是可选的离线演练：对一份“生产库可写副本”
// 走完整 Open→migrate 路径，核对修复行级语义、非目标行与账目/审计/预算表指纹完全不变、
// 第二次 Open 幂等。设置环境变量后运行（未设置时跳过）：
//
//	MH_REPAIR_REHEARSAL_DB=.tmp/repair-rehearsal.db go test ./internal/persistence \
//	  -run TestBillingStuckLookbackRepairRehearsalSnapshot -v -count=1
//
// 本测试只操作给定的本地副本，绝不连接生产库；验收/回滚步骤见交付 runbook。
func TestBillingStuckLookbackRepairRehearsalSnapshot(t *testing.T) {
	path := os.Getenv("MH_REPAIR_REHEARSAL_DB")
	if path == "" {
		t.Skip("MH_REPAIR_REHEARSAL_DB 未设置：跳过生产快照离线演练")
	}
	raw, err := sql.Open("sqlite", path)
	if err != nil {
		t.Fatalf("open rehearsal snapshot: %v", err)
	}
	type taskKey struct {
		accountID int64
		model     string
		day       string
	}
	keys := make([]taskKey, 0)
	rows, err := raw.Query(`SELECT account_id, model, day FROM billing_tasks ORDER BY account_id, model, day`)
	if err != nil {
		t.Fatalf("list rehearsal tasks: %v", err)
	}
	for rows.Next() {
		var k taskKey
		if err := rows.Scan(&k.accountID, &k.model, &k.day); err != nil {
			t.Fatalf("scan rehearsal task key: %v", err)
		}
		keys = append(keys, k)
	}
	if err := rows.Err(); err != nil {
		t.Fatalf("iterate rehearsal task keys: %v", err)
	}
	rows.Close()
	before := make(map[taskKey]repairTaskRow, len(keys))
	for _, k := range keys {
		before[k] = readRepairTask(t, raw, k.accountID, k.model, k.day)
	}
	// 以下表全部不得被存量修复迁移改动（账目、待对账、匹配、读取审计、预算门、页大小、
	// 采集计划、读取遥测、实测倍率审计）。
	sideQueries := []struct{ name, query string }{
		{"billing_pending", `SELECT request_id, sequence, key_id, account_id, site_id, token_id, origin, upstream_id,
			model, day, queued_at, started_at, status, billing, COALESCE(matched_at,'<null>'), account_epoch
			FROM billing_pending ORDER BY request_id, sequence`},
		{"billing_ledger", `SELECT account_id, external_id, request_id, model, record, expires_at, conflicted
			FROM billing_ledger ORDER BY account_id, external_id`},
		{"billing_matches", `SELECT request_id, sequence, account_id, external_id, matched_at, account_epoch
			FROM billing_matches ORDER BY request_id, sequence`},
		{"billing_reads", `SELECT id, origin, account_id, at FROM billing_reads ORDER BY id`},
		{"billing_read_telemetry", `SELECT id, read_id, account_id, site_id, model, day, page, page_size, outcome,
			records, total, elapsed_ms, error_code, at FROM billing_read_telemetry ORDER BY id`},
		{"billing_gates", `SELECT scope, next_at, cooldown, paused, last_error, failures FROM billing_gates ORDER BY scope`},
		{"billing_options", `SELECT account_id, page_size FROM billing_options ORDER BY account_id`},
		{"billing_schedule", `SELECT id, first_read_delay_seconds, page_interval_seconds, jitter_seconds,
			round_interval_seconds, account_budget_per_hour, origin_budget_per_hour FROM billing_schedule ORDER BY id`},
		{"token_log_rates", `SELECT id, token_id, rate, occurred_at, matched_at, request_id FROM token_log_rates ORDER BY id`},
	}
	beforeSide := make(map[string]string, len(sideQueries))
	for _, sq := range sideQueries {
		beforeSide[sq.name] = repairTableFingerprint(t, raw, sq.query)
	}
	if err := raw.Close(); err != nil {
		t.Fatalf("close raw snapshot handle: %v", err)
	}

	// 走真实 Open→migrate：应自动执行存量修复迁移并写入守卫。
	store, err := Open(path)
	if err != nil {
		t.Fatalf("open rehearsal copy (migrate): %v", err)
	}
	var appliedAt string
	if err := store.db.QueryRow(`SELECT applied_at FROM schema_migrations WHERE name=?`,
		billingStuckLookbackRepairMigration).Scan(&appliedAt); err != nil || appliedAt == "" {
		t.Fatalf("rehearsal migration guard missing: applied_at=%q err=%v", appliedAt, err)
	}
	afterFirst := make(map[taskKey]repairTaskRow, len(keys))
	repaired, preserved := 0, 0
	for _, k := range keys {
		want := before[k]
		got := readRepairTask(t, store.db, k.accountID, k.model, k.day)
		afterFirst[k] = got
		if !(want.Lookback == 1 && want.Page > 1) {
			preserved++
			if !reflect.DeepEqual(got, want) {
				t.Fatalf("non-target task changed by rehearsal migration: %+v -> %+v", want, got)
			}
			continue
		}
		repaired++
		if got.Page != 1 || got.Total != -1 || got.HeadTime != "" || got.HeadID != 0 ||
			got.TailTime != "" || got.TailID != 0 || got.Lookback != 0 || got.CheckpointHit != 0 || got.Approximate != 0 {
			t.Fatalf("stuck task round state not cleared: %+v -> %+v", want, got)
		}
		if got.CursorVersion != want.CursorVersion+1 {
			t.Fatalf("cursor_version = %d, want %d+1: %+v", got.CursorVersion, want.CursorVersion, want)
		}
		if got.CheckpointTime != want.CheckpointTime || got.CheckpointID != want.CheckpointID ||
			got.ScanCount != want.ScanCount || got.LastAt != want.LastAt || got.LastError != want.LastError ||
			got.PageSize != want.PageSize || got.ActiveUntil != want.ActiveUntil || got.AccountEpoch != want.AccountEpoch {
			t.Fatalf("stuck task checkpoint/audit fields changed: %+v -> %+v", want, got)
		}
		nextAt, err := time.Parse(time.RFC3339Nano, got.NextAt)
		if err != nil || nextAt.After(time.Now().Add(time.Second)) {
			t.Fatalf("repaired next_at %q not due now: %v", got.NextAt, err)
		}
	}
	if repaired == 0 {
		t.Fatal("rehearsal found no stuck lookback rows; is the snapshot the right file?")
	}
	for _, sq := range sideQueries {
		if got := repairTableFingerprint(t, store.db, sq.query); got != beforeSide[sq.name] {
			t.Fatalf("%s fingerprint changed by repair migration", sq.name)
		}
	}
	if err := store.Close(); err != nil {
		t.Fatalf("close rehearsal store: %v", err)
	}

	// 第二次 Open：守卫存在，tasks/账目/审计必须一个字节都不变（cursor_version 不再递增）。
	again, err := Open(path)
	if err != nil {
		t.Fatalf("reopen rehearsal copy: %v", err)
	}
	defer again.Close()
	for _, k := range keys {
		if got := readRepairTask(t, again.db, k.accountID, k.model, k.day); !reflect.DeepEqual(got, afterFirst[k]) {
			t.Fatalf("second open changed task after repair: %+v -> %+v", afterFirst[k], got)
		}
	}
	for _, sq := range sideQueries {
		if got := repairTableFingerprint(t, again.db, sq.query); got != beforeSide[sq.name] {
			t.Fatalf("%s fingerprint changed on second open", sq.name)
		}
	}
	var guards int
	if err := again.db.QueryRow(`SELECT COUNT(*) FROM schema_migrations WHERE name=?`,
		billingStuckLookbackRepairMigration).Scan(&guards); err != nil || guards != 1 {
		t.Fatalf("repair guard after second open = %d, err=%v", guards, err)
	}
	t.Logf("rehearsal ok: tasks=%d repaired=%d preserved=%d side_tables=%d guard=%q",
		len(keys), repaired, preserved, len(sideQueries), appliedAt)
}
