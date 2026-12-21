package persistence

import (
	"context"
	"database/sql"
	"errors"
	"fmt"
	"path/filepath"
	"reflect"
	"testing"
	"time"

	"modelharbor/internal/domain"
)

// FR-BILL-002/004/005/016：billing_tasks.model 保存网关实际发往上游的原始拼写（区分大小写），
// pending/ledger/报表键保持规范小写；同一小写 model 的多种大小写拼写各自拥有独立任务。

// TestSeedBillingPendingKeepsRawTaskModelAndLowerPending 覆盖：大写 attempt → 任务 raw 拼写，
// pending 仍小写；同一小写模型的两种拼写并存为不同任务；无 attempt 的 probe 任务按原始
// 大小写各自生成；同拼写 probe 复用已有案件且不重置游标。
func TestSeedBillingPendingKeepsRawTaskModelAndLowerPending(t *testing.T) {
	f := newBillingFixture(t)
	now := time.Date(2026, 12, 15, 10, 0, 0, 0, time.UTC)
	started := now.Add(-10 * time.Minute)
	const upper = "DeepSeek-V4.1-Flash"
	const shout = "DEEPSEEK-V4.1-FLASH"
	const lower = "qwen-max"

	reqUpper := f.newRequest(t, domain.RequestSucceeded, started)
	f.addAttempt(t, reqUpper, 1, started, true, domain.AttemptData{
		UpstreamModel: upper, HTTPStatus: 200, UpstreamClientRequestID: "cid-spelling-upper",
	})
	reqShout := f.newRequest(t, domain.RequestSucceeded, started)
	f.addAttempt(t, reqShout, 1, started, true, domain.AttemptData{
		UpstreamModel: shout, HTTPStatus: 200, UpstreamClientRequestID: "cid-spelling-shout",
	})
	reqLower := f.newRequest(t, domain.RequestSucceeded, started)
	f.addAttempt(t, reqLower, 1, started, true, domain.AttemptData{
		UpstreamModel: lower, HTTPStatus: 200, UpstreamClientRequestID: "cid-spelling-lower",
	})

	if err := f.store.SeedBillingPending(f.ctx, now); err != nil {
		t.Fatalf("seed: %v", err)
	}

	// pending 的账单/匹配键保持规范小写（两种大写拼写与小写拼写同属一个小写 model 范围）。
	for _, tc := range []struct {
		reqID int64
		want  string
	}{
		{reqUpper, "deepseek-v4.1-flash"},
		{reqShout, "deepseek-v4.1-flash"},
		{reqLower, "qwen-max"},
	} {
		p := f.pending(t, tc.reqID, 1)
		if p.Status != domain.BillingStatusPending || p.Model != tc.want {
			t.Fatalf("pending(%d) = status %q model %q, want pending/%q", tc.reqID, p.Status, p.Model, tc.want)
		}
	}

	// 任务 identity 保留原始上游拼写：大写与全大写拼写各自成任务，小写 attempt 仍为小写任务。
	for _, model := range []string{upper, shout, lower} {
		task, err := f.store.GetBillingTask(f.ctx, f.account.ID, model, "2026-12-15")
		if err != nil {
			t.Fatalf("task %q missing: %v", model, err)
		}
		if task.Model != model || task.Page != 1 || task.Total != -1 || task.ScanCount != 0 {
			t.Fatalf("task %q = %+v", model, task)
		}
		if got := task.NextAt.Sub(now); got != 0 {
			t.Fatalf("task %q next_at = %s, want now (zero first-read delay)", model, task.NextAt)
		}
	}
	// 旧口径的 lower 任务不得被创建/改名。
	if _, err := f.store.GetBillingTask(f.ctx, f.account.ID, "deepseek-v4.1-flash", "2026-12-15"); !errors.Is(err, ErrNotFound) {
		t.Fatalf("lowercase task must not exist for raw attempts: err=%v", err)
	}

	// probe 事件保留原始大小写：GPT-Test 与 gpt-test 为两个独立任务（无 attempt 也同样建任务）。
	for _, model := range []string{"GPT-Test", "gpt-test"} {
		if _, err := f.store.AddProbeBillingEvent(f.ctx, ProbeBillingEvent{
			TokenID: f.token.ID, AccountID: f.account.ID, Model: model,
			Protocol: domain.ProtocolChat, Tier: "discovery", Status: domain.ProbePassed,
			HTTPStatus: 200, At: started, ExternalID: "probe-spelling-" + model,
		}); err != nil {
			t.Fatalf("add probe event %q: %v", model, err)
		}
		task, err := f.store.GetBillingTask(f.ctx, f.account.ID, model, "2026-12-15")
		if err != nil || task.Model != model {
			t.Fatalf("probe task %q missing or wrong model: %+v err=%v", model, task, err)
		}
	}
	// 与 attempt 同拼写的 probe 复用已有 raw 任务：不新增、不重置游标/页码。
	before, err := f.store.GetBillingTask(f.ctx, f.account.ID, upper, "2026-12-15")
	if err != nil {
		t.Fatalf("get upper task: %v", err)
	}
	if _, err := f.store.AddProbeBillingEvent(f.ctx, ProbeBillingEvent{
		TokenID: f.token.ID, AccountID: f.account.ID, Model: upper,
		Protocol: domain.ProtocolChat, Tier: "discovery", Status: domain.ProbePassed,
		HTTPStatus: 200, At: now, ExternalID: "probe-spelling-upper",
	}); err != nil {
		t.Fatalf("add probe event for existing raw task: %v", err)
	}
	after, err := f.store.GetBillingTask(f.ctx, f.account.ID, upper, "2026-12-15")
	if err != nil {
		t.Fatalf("get upper task after probe: %v", err)
	}
	if !after.NextAt.Equal(before.NextAt) || after.Page != before.Page || after.CursorVersion != before.CursorVersion {
		t.Fatalf("probe ensure must not reset existing raw task: before=%+v after=%+v", before, after)
	}
	var taskCount int
	if err := f.store.db.QueryRowContext(f.ctx, `SELECT COUNT(*) FROM billing_tasks WHERE account_id=?`, f.account.ID).Scan(&taskCount); err != nil {
		t.Fatalf("count tasks: %v", err)
	}
	// 3 个 attempt 拼写任务（upper/shout/lower）+ 2 个 probe 拼写任务（GPT-Test/gpt-test）。
	if taskCount != 5 {
		t.Fatalf("billing_tasks = %d, want 5", taskCount)
	}
}

// TestSeedBillingPendingCrossDayTaskKeepsRawModel 覆盖：结束日落在下一业务日的任务同样
// 使用上游原始拼写作为 identity，pending 仍按发起日/小写记账。
func TestSeedBillingPendingCrossDayTaskKeepsRawModel(t *testing.T) {
	f := newBillingFixture(t)
	loc, err := time.LoadLocation("Asia/Shanghai")
	if err != nil {
		t.Fatalf("load zone: %v", err)
	}
	SetBillingLocation(loc)
	const raw = "DeepSeek-V4.1-Flash"

	started := time.Date(2026, 12, 15, 23, 30, 0, 0, loc)
	finished := time.Date(2026, 12, 16, 0, 30, 0, 0, loc)
	now := time.Date(2026, 12, 16, 1, 0, 0, 0, loc)
	reqID := f.newRequest(t, domain.RequestSucceeded, started)
	f.addAttempt(t, reqID, 1, started, true, domain.AttemptData{
		UpstreamModel: raw, HTTPStatus: 200, UpstreamClientRequestID: "cid-spelling-cross-day",
		FinishedAt: &finished,
	})
	if err := f.store.SeedBillingPending(f.ctx, now); err != nil {
		t.Fatalf("seed: %v", err)
	}
	p := f.pending(t, reqID, 1)
	if p.Model != "deepseek-v4.1-flash" || p.Day != "2026-12-15" {
		t.Fatalf("pending model/day = %q/%q, want lowercase model and started day", p.Model, p.Day)
	}
	for _, day := range []string{"2026-12-15", "2026-12-16"} {
		task, err := f.store.GetBillingTask(f.ctx, f.account.ID, raw, day)
		if err != nil {
			t.Fatalf("raw task for %s missing: %v", day, err)
		}
		if task.Model != raw {
			t.Fatalf("task %s model = %q, want raw %q", day, task.Model, raw)
		}
	}
}

// TestProbeBillingEventCaseVariantsCreateDistinctTasks 覆盖：同一小写模型的三种 probe 拼写
// 各有独立任务；同拼写重复探测不新增任务、不重置已有游标。
func TestProbeBillingEventCaseVariantsCreateDistinctTasks(t *testing.T) {
	f := newBillingFixture(t)
	now := time.Date(2026, 12, 15, 10, 0, 0, 0, time.UTC)
	models := []string{"DeepSeek-V4-Pro", "deepseek-v4-pro", "DEEPSEEK-V4-PRO"}
	for i, model := range models {
		if _, err := f.store.AddProbeBillingEvent(f.ctx, ProbeBillingEvent{
			TokenID: f.token.ID, AccountID: f.account.ID, Model: model,
			Protocol: domain.ProtocolChat, Tier: "discovery", Status: domain.ProbePassed,
			HTTPStatus: 200, At: now.Add(-time.Duration(i) * time.Minute),
			ExternalID: fmt.Sprintf("probe-case-variant-%d", i),
		}); err != nil {
			t.Fatalf("add probe event %q: %v", model, err)
		}
	}
	for _, model := range models {
		if task, err := f.store.GetBillingTask(f.ctx, f.account.ID, model, "2026-12-15"); err != nil || task.Model != model {
			t.Fatalf("probe task %q missing or wrong: %+v err=%v", model, task, err)
		}
	}
	before, err := f.store.GetBillingTask(f.ctx, f.account.ID, "DEEPSEEK-V4-PRO", "2026-12-15")
	if err != nil {
		t.Fatalf("get repeated probe task: %v", err)
	}
	if _, err := f.store.AddProbeBillingEvent(f.ctx, ProbeBillingEvent{
		TokenID: f.token.ID, AccountID: f.account.ID, Model: "DEEPSEEK-V4-PRO",
		Protocol: domain.ProtocolChat, Tier: "discovery", Status: domain.ProbePassed,
		HTTPStatus: 200, At: now, ExternalID: "probe-case-variant-repeat",
	}); err != nil {
		t.Fatalf("repeat probe event: %v", err)
	}
	after, err := f.store.GetBillingTask(f.ctx, f.account.ID, "DEEPSEEK-V4-PRO", "2026-12-15")
	if err != nil {
		t.Fatalf("get repeated probe task after: %v", err)
	}
	if !after.NextAt.Equal(before.NextAt) || after.CursorVersion != before.CursorVersion || after.Page != before.Page {
		t.Fatalf("repeat probe event reset existing task: before=%+v after=%+v", before, after)
	}
	if got := f.count(t, "billing_tasks"); got != 3 {
		t.Fatalf("billing_tasks = %d, want 3 distinct spellings", got)
	}
}

// TestDueTasksAndFreshnessNormalizeRawTaskModelAgainstLowerPending 覆盖 DueBillingTasks /
// DueBillingTasksFair 的 pending 资格与 reportNextQueryAt 的 pending 范围匹配：任务 model
// 是上游原始大小写，pending.model 是小写，必须按小写归一后才认作「仍有待补账行」。
func TestDueTasksAndFreshnessNormalizeRawTaskModelAgainstLowerPending(t *testing.T) {
	f := newBillingFixture(t)
	now := time.Date(2026, 12, 15, 10, 0, 0, 0, time.UTC)
	started := now.Add(-10 * time.Minute)
	const raw = "DeepSeek-V4.1-Flash"
	reqID := f.newRequest(t, domain.RequestSucceeded, started)
	f.addAttempt(t, reqID, 1, started, true, domain.AttemptData{
		UpstreamModel: raw, HTTPStatus: 200, UpstreamClientRequestID: "cid-due-case",
	})
	if err := f.store.SeedBillingPending(f.ctx, now); err != nil {
		t.Fatalf("seed: %v", err)
	}
	// 去掉活动窗口与在途标记：任务是否到期只剩「该小写 model 范围仍有 pending」这一支撑。
	updateTask := func(nextAt time.Time) {
		t.Helper()
		if _, err := f.store.db.ExecContext(f.ctx, `
			UPDATE billing_tasks SET active_until='2000-01-01T00:00:00.000000000Z', page=1, head_id=0, next_at=?
			WHERE account_id=? AND model=? AND day=?`,
			billingTime(nextAt), f.account.ID, raw, "2026-12-15"); err != nil {
			t.Fatalf("update task for eligibility: %v", err)
		}
	}
	setPending := func(status string) {
		t.Helper()
		if _, err := f.store.db.ExecContext(f.ctx,
			`UPDATE billing_pending SET status=? WHERE request_id=? AND sequence=1`, status, reqID); err != nil {
			t.Fatalf("update pending status: %v", err)
		}
	}
	updateTask(now.Add(-time.Second))

	loaders := []struct {
		name string
		load func(context.Context, time.Time, int) ([]BillingTask, error)
	}{
		{"DueBillingTasks", f.store.DueBillingTasks},
		{"DueBillingTasksFair", f.store.DueBillingTasksFair},
	}
	for _, l := range loaders {
		tasks, err := l.load(f.ctx, now, 100)
		if err != nil {
			t.Fatalf("%s: %v", l.name, err)
		}
		if len(tasks) != 1 || tasks[0].Model != raw {
			t.Fatalf("%s = %+v, want raw-spelling task supported by lowercase pending", l.name, tasks)
		}
	}

	// reportNextQueryAt：任务下一次查询在未来、活动窗口已过、无在途 head；仅靠 pending 支撑。
	future := now.Add(5 * time.Minute)
	updateTask(future)
	next, err := f.store.reportNextQueryAt(f.ctx, now, time.UTC)
	if err != nil {
		t.Fatalf("reportNextQueryAt: %v", err)
	}
	if next == nil || !next.Equal(future.UTC()) {
		t.Fatalf("reportNextQueryAt = %v, want %s (raw task matched to lowercase pending scope)", next, future.UTC())
	}

	// pending 不再存在后：任务既不再到期，也不算计划中的下一次查询。
	setPending(domain.BillingStatusMatched)
	for _, l := range loaders {
		tasks, err := l.load(f.ctx, now, 100)
		if err != nil {
			t.Fatalf("%s after match: %v", l.name, err)
		}
		if len(tasks) != 0 {
			t.Fatalf("%s after pending gone = %+v, want none", l.name, tasks)
		}
	}
	next, err = f.store.reportNextQueryAt(f.ctx, now, time.UTC)
	if err != nil {
		t.Fatalf("reportNextQueryAt after match: %v", err)
	}
	if next != nil {
		t.Fatalf("reportNextQueryAt after pending gone = %v, want nil", next)
	}
}

// ---------------------------------------------------------------------------
// 存量迁移：billing_query_spelling_tasks_v1
// ---------------------------------------------------------------------------

// spellingTaskSnapshot 是 billing_tasks 一行的完整快照（时间保留数据库文本），用于证明
// 迁移不改动/不重置任何既有任务。
type spellingTaskSnapshot struct {
	Model          string
	Page           int
	PageSize       int
	Total          int
	HeadTime       string
	HeadID         int64
	TailTime       string
	TailID         int64
	Lookback       int
	ScanCount      int
	NextAt         string
	LastAt         string
	LastError      string
	CheckpointTime string
	CheckpointID   int64
	CheckpointHit  int
	Approximate    int
	CursorVersion  int64
	ActiveUntil    string
	AccountEpoch   int64
}

func readSpellingTask(t *testing.T, db *sql.DB, accountID int64, model, day string) spellingTaskSnapshot {
	t.Helper()
	var s spellingTaskSnapshot
	err := db.QueryRow(`
		SELECT model, page, page_size, total, head_time, head_id, tail_time, tail_id, lookback,
		       scan_count, next_at, last_at, last_error, checkpoint_time, checkpoint_id,
		       checkpoint_hit, approximate, cursor_version, active_until, account_epoch
		FROM billing_tasks WHERE account_id=? AND model=? AND day=?`, accountID, model, day).
		Scan(&s.Model, &s.Page, &s.PageSize, &s.Total, &s.HeadTime, &s.HeadID, &s.TailTime, &s.TailID,
			&s.Lookback, &s.ScanCount, &s.NextAt, &s.LastAt, &s.LastError, &s.CheckpointTime,
			&s.CheckpointID, &s.CheckpointHit, &s.Approximate, &s.CursorVersion, &s.ActiveUntil, &s.AccountEpoch)
	if err != nil {
		t.Fatalf("read billing task (%d,%q,%q): %v", accountID, model, day, err)
	}
	return s
}

func spellingTaskKeys(t *testing.T, db *sql.DB) map[string]bool {
	t.Helper()
	rows, err := db.Query(`SELECT account_id, model, day FROM billing_tasks ORDER BY account_id, model, day`)
	if err != nil {
		t.Fatalf("list billing task keys: %v", err)
	}
	defer rows.Close()
	out := map[string]bool{}
	for rows.Next() {
		var accountID int64
		var model, day string
		if err := rows.Scan(&accountID, &model, &day); err != nil {
			t.Fatalf("scan billing task key: %v", err)
		}
		out[fmt.Sprintf("%d|%s|%s", accountID, model, day)] = true
	}
	if err := rows.Err(); err != nil {
		t.Fatalf("iterate billing task keys: %v", err)
	}
	return out
}

func snapshotSpellingTasks(t *testing.T, db *sql.DB) map[string]spellingTaskSnapshot {
	t.Helper()
	out := map[string]spellingTaskSnapshot{}
	rows, err := db.Query(`SELECT account_id, model, day FROM billing_tasks ORDER BY account_id, model, day`)
	if err != nil {
		t.Fatalf("list billing tasks for snapshot: %v", err)
	}
	type key struct {
		accountID  int64
		model, day string
	}
	var keys []key
	for rows.Next() {
		var k key
		if err := rows.Scan(&k.accountID, &k.model, &k.day); err != nil {
			rows.Close()
			t.Fatalf("scan billing task key for snapshot: %v", err)
		}
		keys = append(keys, k)
	}
	if err := rows.Err(); err != nil {
		rows.Close()
		t.Fatalf("iterate billing task keys for snapshot: %v", err)
	}
	rows.Close()
	for _, k := range keys {
		out[fmt.Sprintf("%d|%s|%s", k.accountID, k.model, k.day)] = readSpellingTask(t, db, k.accountID, k.model, k.day)
	}
	return out
}

func insertLegacySpellingTask(t *testing.T, db *sql.DB, accountID int64, model, day string, page, pageSize int,
	headTime string, headID int64, scanCount int, nextAt, activeUntil string, cursorVersion, accountEpoch int64) {
	t.Helper()
	if _, err := db.Exec(`
		INSERT INTO billing_tasks(account_id, model, day, page, page_size, total, head_time, head_id,
			tail_time, tail_id, lookback, scan_count, next_at, last_at, last_error,
			checkpoint_time, checkpoint_id, checkpoint_hit, approximate, cursor_version,
			active_until, account_epoch)
		VALUES(?,?,?,?,?,-1,?,?,'',0,0,?,?,'','', '',0,0,0,?,?,?)`,
		accountID, model, day, page, pageSize, headTime, headID, scanCount, nextAt, cursorVersion,
		activeUntil, accountEpoch); err != nil {
		t.Fatalf("insert legacy task (%d,%q,%q): %v", accountID, model, day, err)
	}
}

func insertLegacySpellingAttempt(t *testing.T, db *sql.DB, tokenID int64, upstreamModel string) {
	t.Helper()
	res, err := db.Exec(`INSERT INTO proxy_requests(started_at, status, data) VALUES('2026-12-20T00:00:00Z','succeeded','{}')`)
	if err != nil {
		t.Fatalf("insert legacy request: %v", err)
	}
	requestID, err := res.LastInsertId()
	if err != nil {
		t.Fatalf("legacy request id: %v", err)
	}
	data := `{"upstreamModel":` + jsonString(upstreamModel) + `}`
	if _, err := db.Exec(`
		INSERT INTO proxy_attempts(request_id, sequence, token_id, status, data)
		VALUES(?,1,?,'succeeded',?)`, requestID, tokenID, data); err != nil {
		t.Fatalf("insert legacy attempt %q: %v", upstreamModel, err)
	}
}

func insertLegacySpellingProbe(t *testing.T, db *sql.DB, tokenID, accountID int64, model, at, externalID string) {
	t.Helper()
	if _, err := db.Exec(`
		INSERT INTO model_pool_probe_events(token_id, model, protocol, tier, status, http_status, at, account_id, external_id)
		VALUES(?,?,'chat','discovery','passed',200,?,?,?)`,
		tokenID, model, at, accountID, externalID); err != nil {
		t.Fatalf("insert legacy probe event %q: %v", model, err)
	}
}

// TestBillingQuerySpellingMigration 覆盖：旧库（无新守卫）经 Open 自动补齐缺失的原始拼写
// 任务——a) 既有任务从最新 attempt 的 upstreamModel 派生（仅 insert 缺失目标，保留已有
// raw 任务、不重置旧小写任务）；b) 混合大小写 probe 事件按业务日补任务（启用账号 +
// sub2api + 带 external_id）；二次 Open 与删除守卫重跑均幂等，账目表不被改动。
func TestBillingQuerySpellingMigration(t *testing.T) {
	oldLoc := currentBillingLocation()
	t.Cleanup(func() { SetBillingLocation(oldLoc) })
	loc, err := time.LoadLocation("Asia/Shanghai")
	if err != nil {
		t.Fatalf("load zone: %v", err)
	}
	SetBillingLocation(loc)

	const day = "2026-12-21"
	path := filepath.Join(t.TempDir(), "legacy-query-spelling.db")
	raw, err := sql.Open("sqlite", path)
	if err != nil {
		t.Fatalf("open legacy db: %v", err)
	}
	if _, err := raw.Exec(schemaV1); err != nil {
		raw.Close()
		t.Fatalf("create legacy schema: %v", err)
	}
	// 模拟已上过 M4 的旧库：account_epoch / management_epoch 已存在，仅缺本次新迁移守卫。
	for _, stmt := range []string{
		`ALTER TABLE accounts ADD COLUMN management_epoch INTEGER NOT NULL DEFAULT 0`,
		`ALTER TABLE billing_tasks ADD COLUMN account_epoch INTEGER NOT NULL DEFAULT 0`,
	} {
		if _, err := raw.Exec(stmt); err != nil {
			raw.Close()
			t.Fatalf("alter legacy schema %q: %v", stmt, err)
		}
	}
	exec := func(query string, args ...any) {
		t.Helper()
		if _, err := raw.Exec(query, args...); err != nil {
			raw.Close()
			t.Fatalf("legacy exec %q: %v", query, err)
		}
	}
	exec(`INSERT INTO sites(id,name,platform,base_url,enabled,options,created_at) VALUES
		(1,'site-sub2api','sub2api','https://up.example.com',1,'{}','2026-12-01T00:00:00Z'),
		(2,'site-newapi','new-api','https://newapi.example.com',1,'{}','2026-12-01T00:00:00Z'),
		(3,'site-off','sub2api','https://off.example.com',0,'{}','2026-12-01T00:00:00Z')`)
	exec(`INSERT INTO accounts(id,site_id,name,credential,enabled,created_at,management_epoch) VALUES
		(1,1,'acct-1','enc',1,'2026-12-01T00:00:00Z',3),
		(2,2,'acct-2','enc',1,'2026-12-01T00:00:00Z',5),
		(3,3,'acct-3','enc',1,'2026-12-01T00:00:00Z',1),
		(4,1,'acct-4','enc',1,'2026-12-01T00:00:00Z',7),
		(5,1,'acct-off','enc',0,'2026-12-01T00:00:00Z',3)`)
	exec(`INSERT INTO account_tokens(id,account_id,name,credential,enabled,is_default,created_at) VALUES
		(11,1,'tok-11','enc',1,0,'2026-12-01T00:00:00Z'),
		(12,4,'tok-12','enc',1,0,'2026-12-01T00:00:00Z'),
		(13,3,'tok-13','enc',1,0,'2026-12-01T00:00:00Z'),
		(14,2,'tok-14','enc',1,0,'2026-12-01T00:00:00Z'),
		(15,5,'tok-15','enc',1,0,'2026-12-01T00:00:00Z')`)
	exec(`INSERT INTO billing_options(account_id,page_size) VALUES(1,20),(4,100)`)

	const farFuture = "2099-01-01T00:00:00.000000000Z"
	const activeUntil1 = "2098-01-01T00:00:00.000000000Z"
	const activeUntil4 = "2098-06-01T00:00:00.000000000Z"
	// 既有小写任务（旧口径）。
	insertLegacySpellingTask(t, raw, 1, "deepseek-v4.1-flash", day, 2, 20, "2026-12-21T08:00:00.000000000Z", 500, 3, farFuture, activeUntil1, 7, 3)
	insertLegacySpellingTask(t, raw, 1, "qwen-max", day, 1, 50, "", 0, 0, farFuture, activeUntil1, 4, 3)
	insertLegacySpellingTask(t, raw, 4, "deepseek-v4-pro", day, 1, 50, "", 0, 0, farFuture, activeUntil4, 1, 7)
	insertLegacySpellingTask(t, raw, 4, "vendor-x", day, 1, 50, "", 0, 0, farFuture, activeUntil4, 2, 7)
	insertLegacySpellingTask(t, raw, 4, "plain-model", day, 1, 50, "", 0, 0, farFuture, activeUntil4, 1, 7)
	insertLegacySpellingTask(t, raw, 4, "no-attempt", day, 1, 50, "", 0, 0, farFuture, activeUntil4, 1, 7)
	insertLegacySpellingTask(t, raw, 4, "scoped-model", day, 1, 50, "", 0, 0, farFuture, activeUntil4, 1, 7)
	// 已存在的 raw 拼写任务：迁移不得重命名/重置（含不同 day 的同一拼写任务）。
	insertLegacySpellingTask(t, raw, 1, "DeepSeek-V4.1-Flash", "2026-12-22", 2, 20, "2026-12-22T08:00:00.000000000Z", 600, 2, farFuture, activeUntil1, 9, 3)
	insertLegacySpellingTask(t, raw, 1, "Already-Raw", day, 2, 20, "2026-12-21T09:00:00.000000000Z", 700, 1, farFuture, "2097-01-01T00:00:00.000000000Z", 5, 3)
	// 已有 raw 任务，但最新尝试是另一种大小写拼写 → 守卫缺失重跑时仍能识别 lower(raw)=lower(task.model)。
	insertLegacySpellingTask(t, raw, 4, "Case-Raw", day, 2, 50, "2026-12-21T07:00:00.000000000Z", 800, 2, farFuture, activeUntil4, 6, 7)

	// 历史尝试：最新 a.id 决定 raw 拼写；token 归属决定账号范围。
	insertLegacySpellingAttempt(t, raw, 11, "DEEPSEEK-V4.1-FLASH") // 旧拼写
	insertLegacySpellingAttempt(t, raw, 11, "DeepSeek-V4.1-Flash") // 最新 → account1 取它
	insertLegacySpellingAttempt(t, raw, 11, "SCOPED-MODEL")        // account1 的 token，不得喂给 account4
	insertLegacySpellingAttempt(t, raw, 12, "Vendor-X")
	insertLegacySpellingAttempt(t, raw, 12, "VENDOR-X") // 最新
	insertLegacySpellingAttempt(t, raw, 12, "plain-model")
	insertLegacySpellingAttempt(t, raw, 12, "Other-Model")
	insertLegacySpellingAttempt(t, raw, 12, "Case-Raw")
	insertLegacySpellingAttempt(t, raw, 12, "CASE-RAW") // 最新

	// probe 事件：2026-12-20T16:30Z = 上海 2026-12-21 00:30，必须按业务日 2026-12-21 建任务。
	insertLegacySpellingProbe(t, raw, 11, 1, "Deepseek-V4-Pro", "2026-12-20T16:30:00.000000000Z", "probe-raw-1")
	insertLegacySpellingProbe(t, raw, 11, 1, "Deepseek-V4-Pro", "2026-12-21T03:00:00.000000000Z", "probe-raw-2")
	insertLegacySpellingProbe(t, raw, 12, 4, "GPT-6-Astra", "2026-12-21T01:00:00.000000000Z", "probe-raw-3")
	insertLegacySpellingProbe(t, raw, 11, 1, "Already-Raw", "2026-12-21T02:00:00.000000000Z", "probe-raw-4")
	insertLegacySpellingProbe(t, raw, 11, 1, "deepseek-v4.1-flash", "2026-12-21T02:00:00.000000000Z", "probe-raw-5")
	insertLegacySpellingProbe(t, raw, 11, 1, "No-External", "2026-12-21T02:00:00.000000000Z", "")
	insertLegacySpellingProbe(t, raw, 15, 5, "Off-Model", "2026-12-21T02:00:00.000000000Z", "probe-raw-6")
	insertLegacySpellingProbe(t, raw, 13, 3, "Off-Site-Model", "2026-12-21T02:00:00.000000000Z", "probe-raw-7")
	insertLegacySpellingProbe(t, raw, 14, 2, "NewApi-Model", "2026-12-21T02:00:00.000000000Z", "probe-raw-8")

	// 账目表在迁移前后必须完全不变。
	exec(`INSERT INTO billing_pending(request_id,sequence,account_id,site_id,token_id,upstream_id,model,day,queued_at,started_at,status,billing,matched_at)
		VALUES(1,1,1,1,11,'client:legacy-cid','deepseek-v4.1-flash','2026-12-21','2026-12-21T01:00:00Z','2026-12-21T00:59:00Z','pending','{"status":"pending"}',NULL)`)
	exec(`INSERT INTO billing_ledger(account_id,external_id,request_id,model,record,expires_at,conflicted)
		VALUES(1,'555','client:legacy-ledger','deepseek-v4.1-flash','{"input":10}','2099-01-01T00:00:00Z',0)`)

	// 迁移前既有任务快照（10 行）。
	existing := []struct {
		accountID  int64
		model, day string
	}{
		{1, "deepseek-v4.1-flash", day},
		{1, "qwen-max", day},
		{4, "deepseek-v4-pro", day},
		{4, "vendor-x", day},
		{4, "plain-model", day},
		{4, "no-attempt", day},
		{4, "scoped-model", day},
		{1, "DeepSeek-V4.1-Flash", "2026-12-22"},
		{1, "Already-Raw", day},
		{4, "Case-Raw", day},
	}
	beforeExisting := map[string]spellingTaskSnapshot{}
	for _, k := range existing {
		beforeExisting[fmt.Sprintf("%d|%s|%s", k.accountID, k.model, k.day)] = readSpellingTask(t, raw, k.accountID, k.model, k.day)
	}
	if err := raw.Close(); err != nil {
		t.Fatalf("close legacy db: %v", err)
	}

	openedBefore := time.Now().Add(-time.Second)
	store, err := Open(path)
	if err != nil {
		t.Fatalf("open migrated db: %v", err)
	}
	t.Cleanup(func() { _ = store.Close() })
	openedAfter := time.Now().Add(time.Second)

	// 守卫已写入同一事务。
	var appliedAt string
	if err := store.db.QueryRow(`SELECT applied_at FROM schema_migrations WHERE name=?`, billingQuerySpellingTasksMigration).Scan(&appliedAt); err != nil || appliedAt == "" {
		t.Fatalf("query spelling migration guard missing: applied_at=%q err=%v", appliedAt, err)
	}
	if _, err := time.Parse(time.RFC3339Nano, appliedAt); err != nil {
		t.Fatalf("parse migration applied_at %q: %v", appliedAt, err)
	}

	// 精确期望：只新增 5 个缺失拼写任务，不重命名/不新增小写任务。
	wantKeys := map[string]bool{}
	for _, k := range existing {
		wantKeys[fmt.Sprintf("%d|%s|%s", k.accountID, k.model, k.day)] = true
	}
	for _, k := range []string{
		"1|DeepSeek-V4.1-Flash|2026-12-21", // a) 从最新 attempt 派生（T1 小写任务的 raw 兄弟）
		"4|VENDOR-X|2026-12-21",            // a) 最新 attempt 拼写
		"4|CASE-RAW|2026-12-21",            // a) 源任务已是另一种 raw 拼写（lower(?) 匹配）
		"1|Deepseek-V4-Pro|2026-12-21",     // b) probe 事件（业务日 2026-12-21，非 UTC 12-20）
		"4|GPT-6-Astra|2026-12-21",         // b) probe 事件
	} {
		wantKeys[k] = true
	}
	gotKeys := spellingTaskKeys(t, store.db)
	if !reflect.DeepEqual(gotKeys, wantKeys) {
		t.Fatalf("billing task keys after migration:\n got=%v\nwant=%v", gotKeys, wantKeys)
	}

	// 既有 10 行逐字段完全不变（含旧小写任务、已有 raw 任务、page>1 在途状态与 account_epoch）。
	for _, k := range existing {
		key := fmt.Sprintf("%d|%s|%s", k.accountID, k.model, k.day)
		if got := readSpellingTask(t, store.db, k.accountID, k.model, k.day); !reflect.DeepEqual(got, beforeExisting[key]) {
			t.Fatalf("existing task %s changed by migration:\n got=%+v\nwant=%+v", key, got, beforeExisting[key])
		}
	}

	// 新任务字段：干净游标、立即到期、page_size 来源正确、active_until/account_epoch 正确。
	checkNewTask := func(accountID int64, model, day string, wantPageSize int, wantActiveUntil string, wantEpoch int64) spellingTaskSnapshot {
		t.Helper()
		task := readSpellingTask(t, store.db, accountID, model, day)
		if task.Page != 1 || task.PageSize != wantPageSize || task.Total != -1 || task.HeadTime != "" ||
			task.HeadID != 0 || task.TailTime != "" || task.TailID != 0 || task.Lookback != 0 ||
			task.ScanCount != 0 || task.CheckpointTime != "" || task.CheckpointID != 0 ||
			task.CheckpointHit != 0 || task.Approximate != 0 || task.LastError != "" ||
			task.CursorVersion != 1 || task.AccountEpoch != wantEpoch {
			t.Fatalf("new task %d/%s/%s cursor/epoch = %+v, want clean page-1 task size=%d epoch=%d",
				accountID, model, day, task, wantPageSize, wantEpoch)
		}
		nextAt, err := time.Parse(time.RFC3339Nano, task.NextAt)
		if err != nil {
			t.Fatalf("new task %d/%s/%s next_at %q: %v", accountID, model, day, task.NextAt, err)
		}
		if nextAt.Before(openedBefore) || nextAt.After(openedAfter) {
			t.Fatalf("new task %d/%s/%s next_at %s not at migration time [%s,%s]",
				accountID, model, day, task.NextAt, openedBefore.Format(time.RFC3339Nano), openedAfter.Format(time.RFC3339Nano))
		}
		if wantActiveUntil != "" && task.ActiveUntil != wantActiveUntil {
			t.Fatalf("new task %d/%s/%s active_until = %q, want %q", accountID, model, day, task.ActiveUntil, wantActiveUntil)
		}
		return task
	}
	// a) T1 page_size=20 沿用，active_until=MAX(原任务 2098..., now+24h)=原任务值，epoch=3。
	checkNewTask(1, "DeepSeek-V4.1-Flash", day, 20, activeUntil1, 3)
	// a) T5 page_size=50（来自原任务，而非账号 billing_options=100），epoch=7。
	checkNewTask(4, "VENDOR-X", day, 50, activeUntil4, 7)
	// a) 源任务本身就是另一种 raw 拼写：同样补出缺失拼写任务，page_size/active_until 沿用源任务。
	checkNewTask(4, "CASE-RAW", day, 50, activeUntil4, 7)
	// b) probe 任务：page_size 取账号 billing_options（1→20、4→100），active_until=now+24h，epoch=当前代次。
	probe1 := checkNewTask(1, "Deepseek-V4-Pro", day, 20, "", 3)
	probe1Next, _ := time.Parse(time.RFC3339Nano, probe1.NextAt)
	if want := billingTime(probe1Next.Add(billingCacheTTL)); probe1.ActiveUntil != want {
		t.Fatalf("probe task active_until = %q, want next_at+24h %q", probe1.ActiveUntil, want)
	}
	probe2 := checkNewTask(4, "GPT-6-Astra", day, 100, "", 7)
	probe2Next, _ := time.Parse(time.RFC3339Nano, probe2.NextAt)
	if want := billingTime(probe2Next.Add(billingCacheTTL)); probe2.ActiveUntil != want {
		t.Fatalf("probe task active_until = %q, want next_at+24h %q", probe2.ActiveUntil, want)
	}
	// 探测事件的业务日按 Asia/Shanghai 计算：不得生成 UTC 日期 2026-12-20 的任务。
	if _, err := store.db.Exec(`SELECT 1`); err != nil {
		t.Fatalf("db unavailable: %v", err)
	}
	var wrongDay int
	if err := store.db.QueryRow(`SELECT COUNT(*) FROM billing_tasks WHERE account_id=1 AND model='Deepseek-V4-Pro' AND day='2026-12-20'`).Scan(&wrongDay); err != nil || wrongDay != 0 {
		t.Fatalf("probe task must use business day 2026-12-21, found UTC-day rows=%d err=%v", wrongDay, err)
	}

	// 账目表未被触碰。
	var pUpstream, pStatus, pBilling, pModel string
	var pMatched sql.NullString
	if err := store.db.QueryRow(`
		SELECT upstream_id, model, status, billing, matched_at FROM billing_pending WHERE request_id=1 AND sequence=1`).
		Scan(&pUpstream, &pModel, &pStatus, &pBilling, &pMatched); err != nil {
		t.Fatalf("read preserved pending: %v", err)
	}
	if pUpstream != "client:legacy-cid" || pModel != "deepseek-v4.1-flash" || pStatus != "pending" ||
		pBilling != `{"status":"pending"}` || pMatched.Valid {
		t.Fatalf("billing_pending changed: upstream=%q model=%q status=%q billing=%q matched=%v", pUpstream, pModel, pStatus, pBilling, pMatched)
	}
	var lRequest, lModel, lRecord, lExpires string
	var lConflicted int
	if err := store.db.QueryRow(`
		SELECT request_id, model, record, expires_at, conflicted FROM billing_ledger WHERE account_id=1 AND external_id='555'`).
		Scan(&lRequest, &lModel, &lRecord, &lExpires, &lConflicted); err != nil {
		t.Fatalf("read preserved ledger: %v", err)
	}
	if lRequest != "client:legacy-ledger" || lModel != "deepseek-v4.1-flash" || lRecord != `{"input":10}` ||
		lExpires != "2099-01-01T00:00:00Z" || lConflicted != 0 {
		t.Fatalf("billing_ledger changed: %q %q %q %q %d", lRequest, lModel, lRecord, lExpires, lConflicted)
	}

	// 幂等 1：守卫存在时再次 Open，所有任务逐字段不变。
	afterFirst := snapshotSpellingTasks(t, store.db)
	if err := store.Close(); err != nil {
		t.Fatalf("close store: %v", err)
	}
	reopened, err := Open(path)
	if err != nil {
		t.Fatalf("reopen migrated store: %v", err)
	}
	t.Cleanup(func() { _ = reopened.Close() })
	if got := snapshotSpellingTasks(t, reopened.db); !reflect.DeepEqual(got, afterFirst) {
		t.Fatalf("guarded second open changed tasks:\n got=%v\nwant=%v", got, afterFirst)
	}

	// 幂等 2：删除守卫后重跑：所有目标均已存在 → 不新增、不重置（含已有 raw 任务 Case-Raw 与
	// 新建的 CASE-RAW 任务）；账号/attempt/probe 数据不变时结果逐字段一致。
	if _, err := reopened.db.Exec(`DELETE FROM schema_migrations WHERE name=?`, billingQuerySpellingTasksMigration); err != nil {
		t.Fatalf("delete query spelling guard: %v", err)
	}
	if err := reopened.Close(); err != nil {
		t.Fatalf("close reopened store: %v", err)
	}
	reopenedAgain, err := Open(path)
	if err != nil {
		t.Fatalf("reopen after deleting guard: %v", err)
	}
	t.Cleanup(func() { _ = reopenedAgain.Close() })
	if got := snapshotSpellingTasks(t, reopenedAgain.db); !reflect.DeepEqual(got, afterFirst) {
		t.Fatalf("guardless rerun changed tasks:\n got=%v\nwant=%v", got, afterFirst)
	}
	var guards int
	if err := reopenedAgain.db.QueryRow(`SELECT COUNT(*) FROM schema_migrations WHERE name=?`, billingQuerySpellingTasksMigration).Scan(&guards); err != nil || guards != 1 {
		t.Fatalf("query spelling guard after rerun = %d, err=%v", guards, err)
	}
	// 已有 raw 任务与它的新拼写任务都保留各自游标（Case-Raw page=2 未被重置）。
	if s := readSpellingTask(t, reopenedAgain.db, 4, "Case-Raw", day); s.Page != 2 || s.CursorVersion != 6 {
		t.Fatalf("existing raw task was reset on rerun: %+v", s)
	}
	if s := readSpellingTask(t, reopenedAgain.db, 4, "CASE-RAW", day); s.Page != 1 || s.CursorVersion != 1 {
		t.Fatalf("newly inserted raw task was reset on rerun: %+v", s)
	}
}
