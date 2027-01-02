package persistence

import (
	"errors"
	"testing"
	"time"

	"modelharbor/internal/domain"
)

// 账号日任务（billing_day_tasks）契约测试：FR-BILL-001/003/004/005；DEC-061。

func enableBillingDayTasks(t *testing.T) {
	t.Helper()
	old := BillingDayTasksEnabled()
	oldRetention, oldStale := currentBillingLifecycle()
	SetBillingDayTasksEnabled(true)
	SetBillingLifecycle(7, time.Hour)
	t.Cleanup(func() {
		SetBillingDayTasksEnabled(old)
		SetBillingLifecycle(oldRetention, oldStale)
	})
}

func dayTaskCount(t *testing.T, f *billingFixture) int {
	t.Helper()
	return f.count(t, "billing_day_tasks")
}

// 播种把同账号同日的不同模型合并为一个账号日任务；不再创建模型级任务。
func TestSeedBillingPendingDayTaskAggregatesModels(t *testing.T) {
	f := newBillingFixture(t)
	enableBillingDayTasks(t)
	now := time.Date(2027, 1, 2, 10, 0, 0, 0, time.UTC)

	reqA := f.newRequest(t, domain.RequestSucceeded, now.Add(-time.Minute))
	f.addAttempt(t, reqA, 1, now.Add(-time.Minute), true, domain.AttemptData{
		UpstreamModel: "Model-A", HTTPStatus: 200, UpstreamClientRequestID: "req-a",
	})
	reqB := f.newRequest(t, domain.RequestSucceeded, now.Add(-time.Minute))
	f.addAttempt(t, reqB, 1, now.Add(-time.Minute), true, domain.AttemptData{
		UpstreamModel: "Model-B", HTTPStatus: 200, UpstreamClientRequestID: "req-b",
	})

	if err := f.store.SeedBillingPending(f.ctx, now); err != nil {
		t.Fatalf("seed: %v", err)
	}
	if got := dayTaskCount(t, f); got != 1 {
		t.Fatalf("billing_day_tasks = %d, want 1 (all models in one account-day task)", got)
	}
	if got := f.count(t, "billing_tasks"); got != 0 {
		t.Fatalf("billing_tasks = %d, want 0 when account-day mode is enabled", got)
	}
	task, err := f.store.GetBillingDayTask(f.ctx, f.account.ID, "2027-01-02")
	if err != nil {
		t.Fatalf("get day task: %v", err)
	}
	if !task.AccountDay || task.Model != "" || task.Page != 1 || task.PageSize != domain.DefaultBillingPageSize {
		t.Fatalf("unexpected day task: %+v", task)
	}
	if got := f.pending(t, reqA, 1); got.Model != "model-a" || got.Day != "2027-01-02" || got.Status != "pending" {
		t.Fatalf("pending A = %+v", got)
	}
}

// 跨天请求记录 finished_day，开始日与结束日各有一个账号日任务，二者都因该 pending eligible。
func TestSeedBillingPendingCrossDayLinksBothDayTasks(t *testing.T) {
	f := newBillingFixture(t)
	enableBillingDayTasks(t)
	started := time.Date(2027, 1, 1, 23, 59, 0, 0, time.UTC)
	finished := time.Date(2027, 1, 2, 0, 1, 0, 0, time.UTC)
	now := finished.Add(time.Minute)
	req := f.newRequest(t, domain.RequestSucceeded, started)
	f.addAttempt(t, req, 1, started, true, domain.AttemptData{
		UpstreamModel: "Model-A", HTTPStatus: 200, UpstreamClientRequestID: "cross-day",
		FinishedAt: &finished,
	})
	if err := f.store.SeedBillingPending(f.ctx, now); err != nil {
		t.Fatalf("seed: %v", err)
	}
	if got := dayTaskCount(t, f); got != 2 {
		t.Fatalf("billing_day_tasks = %d, want 2 (start + finish day)", got)
	}
	var finishedDay string
	if err := f.store.db.QueryRowContext(f.ctx, `
		SELECT finished_day FROM billing_pending WHERE request_id=? AND sequence=1`, req).Scan(&finishedDay); err != nil {
		t.Fatalf("read finished_day: %v", err)
	}
	if finishedDay != "2027-01-02" {
		t.Fatalf("finished_day = %q, want 2027-01-02", finishedDay)
	}
	// 开始日任务 next_at 稍后到期，使用更晚的 now 查询应同时选中两个账号日。
	later := now.Add(2 * time.Hour)
	for _, day := range []string{"2027-01-02", "2027-01-03"} {
		if _, err := f.store.db.ExecContext(f.ctx, `
			UPDATE billing_day_tasks SET next_at=? WHERE account_id=? AND day=?`,
			billingTime(now), f.account.ID, day); err != nil {
			t.Fatalf("make day task due: %v", err)
		}
	}
	due, err := f.store.DueBillingDayTasksFair(f.ctx, later, 30)
	if err != nil {
		t.Fatalf("due day tasks: %v", err)
	}
	if len(due) != 2 || due[0].Day != "2027-01-01" || due[1].Day != "2027-01-02" {
		t.Fatalf("due = %+v, want both linked days", due)
	}
}

// 资格只由待回写/未回写探测驱动：active_until 单独不再让任务持续参与；在途无活也不入选。
func TestDueBillingDayTasksRequiresPendingOrProbe(t *testing.T) {
	f := newBillingFixture(t)
	enableBillingDayTasks(t)
	now := time.Date(2027, 1, 2, 10, 0, 0, 0, time.UTC)
	req := f.newRequest(t, domain.RequestSucceeded, now.Add(-time.Minute))
	f.addAttempt(t, req, 1, now.Add(-time.Minute), true, domain.AttemptData{
		UpstreamModel: "Model-A", HTTPStatus: 200, UpstreamClientRequestID: "due-day",
	})
	if err := f.store.SeedBillingPending(f.ctx, now); err != nil {
		t.Fatalf("seed: %v", err)
	}
	// 把 next_at 调到 now，active_until 保持未来。
	if _, err := f.store.db.ExecContext(f.ctx, `
		UPDATE billing_day_tasks SET next_at=?, active_until=? WHERE account_id=?`,
		billingTime(now), billingTime(now.Add(24*time.Hour)), f.account.ID); err != nil {
		t.Fatalf("prepare task: %v", err)
	}
	if due, err := f.store.DueBillingDayTasksFair(f.ctx, now, 30); err != nil || len(due) != 1 {
		t.Fatalf("pending task due = %v, %v; want 1", due, err)
	}
	// pending 清零后即使 active_until 仍在未来也不得继续调度。
	if _, err := f.store.db.ExecContext(f.ctx, `UPDATE billing_pending SET status='matched'`); err != nil {
		t.Fatalf("match pending: %v", err)
	}
	if due, err := f.store.DueBillingDayTasksFair(f.ctx, now, 30); err != nil || len(due) != 0 {
		t.Fatalf("matched task due = %v, %v; want 0 despite future active_until", due, err)
	}
	// 在途但没有 pending/探测，同样不得入选（僵尸由生命周期回收，不占读口）。
	if _, err := f.store.db.ExecContext(f.ctx, `UPDATE billing_day_tasks SET page=2, head_id=11`); err != nil {
		t.Fatalf("mark in progress: %v", err)
	}
	if due, err := f.store.DueBillingDayTasksFair(f.ctx, now, 30); err != nil || len(due) != 0 {
		t.Fatalf("in-progress idle task due = %v, %v; want 0", due, err)
	}
	// 未回写探测事件重新赋予同账号日任务资格。
	f.seedProbeTask(t, "Model-A", now.Add(-time.Minute), "probe-external")
	if _, err := f.store.db.ExecContext(f.ctx, `
		UPDATE billing_day_tasks SET next_at=? WHERE account_id=? AND day='2027-01-02'`,
		billingTime(now), f.account.ID); err != nil {
		t.Fatalf("prepare probe task: %v", err)
	}
	if due, err := f.store.DueBillingDayTasksFair(f.ctx, now, 30); err != nil || len(due) != 1 {
		t.Fatalf("probe task due = %v, %v; want 1", due, err)
	}
}

// 先按探测事件业务日筛选再截取名额，不能让同账号其他日期的探测占满队列。
func TestDueBillingDayTasksFiltersProbeDaysBeforeLimit(t *testing.T) {
	f := newBillingFixture(t)
	enableBillingDayTasks(t)
	now := time.Date(2027, 1, 2, 10, 15, 0, 0, time.UTC)
	for _, day := range []string{"2027-01-01", "2027-01-02"} {
		if _, err := f.store.db.ExecContext(f.ctx, `INSERT INTO billing_day_tasks(account_id,day,next_at) VALUES(?,?,?)`, f.account.ID, day, billingTime(now)); err != nil {
			t.Fatal(err)
		}
	}
	// 两条 probe 属于不同历史日；只有第二条的业务日对应任务且排在 limit=1 的候选范围。
	if _, err := f.store.db.ExecContext(f.ctx, `INSERT INTO model_pool_probe_events(token_id,model,protocol,tier,status,http_status,duration_ms,at,account_id,external_id,cost_source)
		VALUES(?,?,?,'discovery',?,200,0,?,?,?,'')`, f.token.ID, "Model-A", domain.ProtocolChat,
		domain.ProbePassed, FormatTime(now.Add(-48*time.Hour)), f.account.ID, "probe-old"); err != nil {
		t.Fatal(err)
	}
	if _, err := f.store.db.ExecContext(f.ctx, `INSERT INTO model_pool_probe_events(token_id,model,protocol,tier,status,http_status,duration_ms,at,account_id,external_id,cost_source) VALUES(?,?,?,'discovery',?,200,0,?,?,?,'')`, f.token.ID, "Model-B", domain.ProtocolChat, domain.ProbePassed, FormatTime(now.Add(-time.Minute)), f.account.ID, "probe-today"); err != nil {
		t.Fatal(err)
	}
	if _, err := f.store.db.ExecContext(f.ctx, `UPDATE billing_day_tasks SET active_until=? WHERE day='2027-01-02'`, billingTime(now.Add(-time.Hour))); err != nil {
		t.Fatal(err)
	}
	due, err := f.store.DueBillingDayTasksFair(f.ctx, now, 1)
	if err != nil || len(due) != 1 || due[0].Day != "2027-01-02" {
		t.Fatalf("due = %+v, %v; want today's probe despite older probe dates", due, err)
	}
}

// 游标自愈：id 不大于游标但尚未播种的合格尝试必须被重新发现，不能被永久跳过。
func TestSeedBillingPendingRepairsCursorGap(t *testing.T) {
	f := newBillingFixture(t)
	enableBillingDayTasks(t)
	now := time.Date(2027, 1, 2, 10, 0, 0, 0, time.UTC)
	req1 := f.newRequest(t, domain.RequestSucceeded, now.Add(-time.Minute))
	f.addAttempt(t, req1, 1, now.Add(-time.Minute), true, domain.AttemptData{
		UpstreamModel: "Model-A", HTTPStatus: 200, UpstreamClientRequestID: "gap-1",
	})
	if err := f.store.SeedBillingPending(f.ctx, now); err != nil {
		t.Fatalf("seed first: %v", err)
	}
	req2 := f.newRequest(t, domain.RequestSucceeded, now.Add(-time.Minute))
	f.addAttempt(t, req2, 1, now.Add(-time.Minute), true, domain.AttemptData{
		UpstreamModel: "Model-B", HTTPStatus: 200, UpstreamClientRequestID: "gap-2",
	})
	// 模拟旧竞态把游标推到 gap-2 之后但没有播种它。
	if _, err := f.store.db.ExecContext(f.ctx, `
		UPDATE gateway_settings SET value=CAST((SELECT MAX(id) FROM proxy_attempts) AS TEXT)
		WHERE name='billing.seed_cursor'`); err != nil {
		t.Fatalf("advance cursor past unseeded attempt: %v", err)
	}
	if err := f.store.SeedBillingPending(f.ctx, now); err != nil {
		t.Fatalf("seed with gap: %v", err)
	}
	if !f.pendingExists(t, req2, 1) {
		t.Fatal("unseeded attempt below seed cursor was permanently skipped")
	}
	if got := dayTaskCount(t, f); got != 1 {
		t.Fatalf("billing_day_tasks = %d, want 1", got)
	}
	if gapID, err := f.store.BillingSeedGapLastRepaired(f.ctx); err != nil || gapID <= 0 {
		t.Fatalf("seed gap repair record = %d, %v; want positive attempt id", gapID, err)
	}
}

// 账号级分页提交：混合模型页通过，模型归一化为小写并按 (账号, upstream_id, model) 匹配。
func TestApplyBillingPageDayMatchesMixedModels(t *testing.T) {
	f := newBillingFixture(t)
	enableBillingDayTasks(t)
	now := time.Date(2027, 1, 2, 10, 0, 0, 0, time.UTC)
	reqA := f.newRequest(t, domain.RequestSucceeded, now.Add(-time.Minute))
	f.addAttempt(t, reqA, 1, now.Add(-time.Minute), true, domain.AttemptData{
		UpstreamModel: "Model-A", HTTPStatus: 200, UpstreamClientRequestID: "mix-a",
	})
	reqB := f.newRequest(t, domain.RequestSucceeded, now.Add(-time.Minute))
	f.addAttempt(t, reqB, 1, now.Add(-time.Minute), true, domain.AttemptData{
		UpstreamModel: "Model-B", HTTPStatus: 200, UpstreamClientRequestID: "mix-b",
	})
	if err := f.store.SeedBillingPending(f.ctx, now); err != nil {
		t.Fatalf("seed: %v", err)
	}
	task, err := f.store.GetBillingDayTask(f.ctx, f.account.ID, "2027-01-02")
	if err != nil {
		t.Fatalf("get day task: %v", err)
	}
	records := []domain.Sub2APIUsageRecord{
		usageRow(2, now.Add(-time.Minute), "mix-b", "MODEL-B"),
		usageRow(1, now.Add(-2*time.Minute), "mix-a", "Model-A"),
	}
	out, err := f.store.ApplyBillingPage(f.ctx, task, records, 2, now, testTiming())
	if err != nil {
		t.Fatalf("apply day page: %v", err)
	}
	if len(out.Matched) != 2 || out.Task.Page != 1 || out.Task.ScanCount != 1 {
		t.Fatalf("outcome matched=%d page=%d scans=%d", len(out.Matched), out.Task.Page, out.Task.ScanCount)
	}
	if got := f.pending(t, reqA, 1); got.Status != "matched" || got.Model != "model-a" {
		t.Fatalf("pending A = %+v", got)
	}
	if got := f.pending(t, reqB, 1); got.Status != "matched" || got.Model != "model-b" {
		t.Fatalf("pending B = %+v", got)
	}
	if got := f.count(t, "billing_ledger"); got != 0 {
		t.Fatalf("billing_ledger = %d, want 0", got)
	}
}

// 宽松分页：满页近似页不得按 total 截断为 end；下一短页才收轮。
func TestApplyBillingPageDayApproximateContinuesOnFullPage(t *testing.T) {
	f := newBillingFixture(t)
	enableBillingDayTasks(t)
	now := time.Date(2027, 1, 2, 10, 0, 0, 0, time.UTC)
	if err := f.store.SetBillingOptions(f.ctx, f.account.ID, 20); err != nil {
		t.Fatalf("set page size: %v", err)
	}
	req := f.newRequest(t, domain.RequestSucceeded, now.Add(-time.Hour))
	f.addAttempt(t, req, 1, now.Add(-time.Hour), true, domain.AttemptData{
		UpstreamModel: "Model-A", HTTPStatus: 200, UpstreamClientRequestID: "approx-a",
	})
	if err := f.store.SeedBillingPending(f.ctx, now); err != nil {
		t.Fatalf("seed: %v", err)
	}
	task, err := f.store.GetBillingDayTask(f.ctx, f.account.ID, "2027-01-02")
	if err != nil {
		t.Fatalf("get day task: %v", err)
	}
	records := make([]domain.Sub2APIUsageRecord, 0, 20)
	for i := 0; i < 20; i++ {
		records = append(records, plainUsageRow(int64(100-i), now.Add(-time.Duration(i+1)*time.Minute),
			"no-match", "Model-A"))
	}
	out, err := f.store.ApplyBillingPage(f.ctx, task, records, 5, now, BillingPageInput{
		Approximate: true, Timing: testTiming().Timing,
	})
	if err != nil {
		t.Fatalf("apply approximate full page: %v", err)
	}
	if out.Task.Page != 2 || out.Task.ScanCount != 0 || !out.Task.Approximate {
		t.Fatalf("approx task page=%d scans=%d approximate=%v; want page 2, scans 0, approximate", out.Task.Page, out.Task.ScanCount, out.Task.Approximate)
	}
	// 下一短页（即使上游 total 仍不可信）才结束本轮。
	out, err = f.store.ApplyBillingPage(f.ctx, out.Task, []domain.Sub2APIUsageRecord{
		plainUsageRow(50, now.Add(-30*time.Minute), "no-match", "Model-B"),
	}, 1, now.Add(time.Minute), BillingPageInput{Approximate: true, Timing: testTiming().Timing})
	if err != nil {
		t.Fatalf("apply short page: %v", err)
	}
	if out.Task.Page != 1 || out.Task.ScanCount != 1 {
		t.Fatalf("short page page=%d scans=%d; want round complete", out.Task.Page, out.Task.ScanCount)
	}
}

// 深扫页把最后一笔 pending 匹配掉后，立即把本轮暂停回第 1 页基线并休眠（不用等 janitor/下一 tick）。
func TestApplyBillingPageDayPausesRoundWhenPendingCleared(t *testing.T) {
	f := newBillingFixture(t)
	enableBillingDayTasks(t)
	now := time.Date(2027, 1, 2, 10, 0, 0, 0, time.UTC)
	if err := f.store.SetBillingOptions(f.ctx, f.account.ID, 20); err != nil {
		t.Fatalf("set page size: %v", err)
	}
	req := f.newRequest(t, domain.RequestSucceeded, now.Add(-time.Minute))
	f.addAttempt(t, req, 1, now.Add(-time.Minute), true, domain.AttemptData{
		UpstreamModel: "Model-A", HTTPStatus: 200, UpstreamClientRequestID: "pause-target",
	})
	if err := f.store.SeedBillingPending(f.ctx, now); err != nil {
		t.Fatalf("seed: %v", err)
	}
	task, err := f.store.GetBillingDayTask(f.ctx, f.account.ID, "2027-01-02")
	if err != nil {
		t.Fatalf("get day task: %v", err)
	}
	records := make([]domain.Sub2APIUsageRecord, 0, 20)
	records = append(records, usageRow(200, now.Add(-time.Minute), "pause-target", "Model-A"))
	for i := 1; i < 20; i++ {
		records = append(records, plainUsageRow(int64(200-i), now.Add(-time.Duration(i+1)*time.Minute),
			"no-match", "Model-A"))
	}
	out, err := f.store.ApplyBillingPage(f.ctx, task, records, 40, now, testTiming())
	if err != nil {
		t.Fatalf("apply page that clears last pending: %v", err)
	}
	if out.Task.Page != 1 || out.Task.Total != -1 || out.Task.HeadID != 0 || out.Task.TailID != 0 ||
		out.Task.ScanCount != 0 || !out.Task.NextAt.IsZero() {
		t.Fatalf("cleared-pending task = %+v, want paused at page 1 baseline", out.Task)
	}
	if got := f.pending(t, req, 1); got.Status != "matched" {
		t.Fatalf("pending status = %q, want matched", got.Status)
	}
}

// 头部窗口耗尽标记在深扫进行中保留，本轮完成才清除，避免深扫每页都重新触发头部探测。
func TestApplyBillingPageDayPreservesHeadExhaustedMarker(t *testing.T) {
	f := newBillingFixture(t)
	enableBillingDayTasks(t)
	now := time.Date(2027, 1, 2, 10, 0, 0, 0, time.UTC)
	if err := f.store.SetBillingOptions(f.ctx, f.account.ID, 20); err != nil {
		t.Fatalf("set page size: %v", err)
	}
	req := f.newRequest(t, domain.RequestSucceeded, now.Add(-time.Hour))
	f.addAttempt(t, req, 1, now.Add(-time.Hour), true, domain.AttemptData{
		UpstreamModel: "Model-A", HTTPStatus: 200, UpstreamClientRequestID: "marker-a",
	})
	if err := f.store.SeedBillingPending(f.ctx, now); err != nil {
		t.Fatalf("seed: %v", err)
	}
	if _, err := f.store.db.ExecContext(f.ctx, `
		UPDATE billing_day_tasks SET last_error=? WHERE account_id=?`,
		domain.BillingErrorHeadWindowExhausted, f.account.ID); err != nil {
		t.Fatalf("set marker: %v", err)
	}
	task, _ := f.store.GetBillingDayTask(f.ctx, f.account.ID, "2027-01-02")
	rows := func(base int64) []domain.Sub2APIUsageRecord {
		out := make([]domain.Sub2APIUsageRecord, 0, 20)
		for i := 0; i < 20; i++ {
			out = append(out, plainUsageRow(base-int64(i), now.Add(-time.Duration(i+1)*time.Minute), "none", "Model-A"))
		}
		return out
	}
	out, err := f.store.ApplyBillingPage(f.ctx, task, rows(200), 40, now, testTiming())
	if err != nil {
		t.Fatalf("apply page1: %v", err)
	}
	if out.Task.LastError != domain.BillingErrorHeadWindowExhausted {
		t.Fatalf("in-progress last_error = %q, want marker preserved", out.Task.LastError)
	}
	out, err = f.store.ApplyBillingPage(f.ctx, out.Task, rows(100), 40, now.Add(time.Minute), testTiming())
	if err != nil {
		t.Fatalf("apply page2: %v", err)
	}
	if out.Task.ScanCount != 1 || out.Task.LastError != "" {
		t.Fatalf("completed task scans=%d last_error=%q; want 1/empty", out.Task.ScanCount, out.Task.LastError)
	}
}

// 头部探测只匹配不改深扫游标；未匹配模型缓存可供后续 pending 复用，重复提交幂等。
func TestApplyBillingHeadPageMatchesAcrossModelsWithoutCursorChange(t *testing.T) {
	f := newBillingFixture(t)
	enableBillingDayTasks(t)
	now := time.Date(2027, 1, 2, 10, 0, 0, 0, time.UTC)
	reqA := f.newRequest(t, domain.RequestSucceeded, now.Add(-time.Minute))
	f.addAttempt(t, reqA, 1, now.Add(-time.Minute), true, domain.AttemptData{
		UpstreamModel: "Model-A", HTTPStatus: 200, UpstreamClientRequestID: "head-a",
	})
	if err := f.store.SeedBillingPending(f.ctx, now); err != nil {
		t.Fatalf("seed: %v", err)
	}
	task, err := f.store.GetBillingDayTask(f.ctx, f.account.ID, "2027-01-02")
	if err != nil {
		t.Fatalf("get day task: %v", err)
	}
	// 游标设成非基线，证明头部提交不会触碰它。
	if _, err := f.store.db.ExecContext(f.ctx, `
		UPDATE billing_day_tasks SET page=7, checkpoint_time=?, checkpoint_id=99 WHERE account_id=? AND day=?`,
		billingTime(now), f.account.ID, task.Day); err != nil {
		t.Fatalf("set cursor sentinel: %v", err)
	}
	task, _ = f.store.GetBillingDayTask(f.ctx, f.account.ID, task.Day)
	beforeVersion := task.CursorVersion
	records := []domain.Sub2APIUsageRecord{
		usageRow(3, now.Add(-time.Minute), "head-a", "MODEL-A"),
		usageRow(2, now.Add(-2*time.Minute), "future-b", "Model-B"),
	}
	out, err := f.store.ApplyBillingHeadPage(f.ctx, task, records, now)
	if err != nil {
		t.Fatalf("apply head page: %v", err)
	}
	if len(out.Matched) != 1 || out.Cached != 2 {
		t.Fatalf("head outcome matched=%d cached=%d; want 1/2", len(out.Matched), out.Cached)
	}
	after, _ := f.store.GetBillingDayTask(f.ctx, f.account.ID, task.Day)
	if after.Page != 7 || after.CheckpointID != 99 || after.CursorVersion != beforeVersion {
		t.Fatalf("head page changed cursor: %+v", after)
	}
	if got := f.count(t, "billing_ledger"); got != 1 {
		t.Fatalf("billing_ledger = %d, want 1 cached unmatched model row", got)
	}
	// 扫描时还不存在的 pending B 稍后播种：可直接复用账号缓存，不需要再扫一次。
	if _, err := f.store.db.ExecContext(f.ctx, `
		INSERT INTO billing_pending(request_id, sequence, account_id, site_id, token_id, origin,
			upstream_id, model, day, finished_day, queued_at, started_at, status, billing)
		VALUES(?,1,?,?,?,'',?,'model-b','2027-01-02','2027-01-02',?,?,'pending','{}')`,
		999, f.account.ID, f.site.ID, f.token.ID, "client:future-b", billingTime(now), billingTime(now)); err != nil {
		t.Fatalf("insert later pending: %v", err)
	}
	if _, err := f.store.MatchCachedBilling(f.ctx, now); err != nil {
		t.Fatalf("match cached: %v", err)
	}
	var status string
	if err := f.store.db.QueryRowContext(f.ctx, `SELECT status FROM billing_pending WHERE request_id=999`).Scan(&status); err != nil {
		t.Fatalf("read later pending: %v", err)
	}
	if status != "matched" {
		t.Fatalf("later pending status = %q, want matched from account cache", status)
	}
	// 重复头部提交幂等：不会再产生匹配或账本行。
	matchesBefore := f.count(t, "billing_matches")
	if _, err := f.store.ApplyBillingHeadPage(f.ctx, task, records, now.Add(time.Second)); err != nil {
		t.Fatalf("repeat head page: %v", err)
	}
	if got := f.count(t, "billing_matches"); got != matchesBefore {
		t.Fatalf("billing_matches = %d after repeat, want %d", got, matchesBefore)
	}
}

// pending 清零时暂停在途轮次：回到第 1 页基线、保留 checkpoint、不删除任务。
func TestPauseBillingDayTaskRound(t *testing.T) {
	f := newBillingFixture(t)
	enableBillingDayTasks(t)
	now := time.Date(2027, 1, 2, 10, 0, 0, 0, time.UTC)
	req := f.newRequest(t, domain.RequestSucceeded, now.Add(-time.Minute))
	f.addAttempt(t, req, 1, now.Add(-time.Minute), true, domain.AttemptData{
		UpstreamModel: "Model-A", HTTPStatus: 200, UpstreamClientRequestID: "pause-a",
	})
	if err := f.store.SeedBillingPending(f.ctx, now); err != nil {
		t.Fatalf("seed: %v", err)
	}
	if _, err := f.store.db.ExecContext(f.ctx, `
		UPDATE billing_day_tasks SET page=3, total=90, head_time=?, head_id=77, tail_time=?, tail_id=10,
			lookback=1, no_progress_reads=2, checkpoint_time=?, checkpoint_id=55, checkpoint_hit=1,
			last_error='upstream_unavailable'
		WHERE account_id=?`, billingTime(now), billingTime(now), billingTime(now.Add(-time.Hour)), f.account.ID); err != nil {
		t.Fatalf("prepare in-progress task: %v", err)
	}
	task, err := f.store.GetBillingDayTask(f.ctx, f.account.ID, "2027-01-02")
	if err != nil {
		t.Fatalf("get task: %v", err)
	}
	if err := f.store.PauseBillingDayTaskRound(f.ctx, task, now); err != nil {
		t.Fatal(err)
	}
	if fresh, err := f.store.GetBillingDayTask(f.ctx, task.AccountID, task.Day); err != nil || fresh.Page != 3 || fresh.NextAt.IsZero() {
		t.Fatalf("a concurrent wake-up must survive pause: %+v, %v", fresh, err)
	}
	if _, err := f.store.db.ExecContext(f.ctx, `UPDATE billing_pending SET status='matched'`); err != nil {
		t.Fatal(err)
	}
	if err := f.store.PauseBillingDayTaskRound(f.ctx, task, now); err != nil {
		t.Fatalf("pause round: %v", err)
	}
	paused, err := f.store.GetBillingDayTask(f.ctx, f.account.ID, "2027-01-02")
	if err != nil {
		t.Fatalf("get paused task: %v", err)
	}
	if paused.Page != 1 || paused.Total != -1 || paused.HeadID != 0 || paused.TailID != 0 ||
		paused.Lookback || paused.NoProgressReads != 0 || paused.NextAt != (time.Time{}) ||
		paused.LastError != "" || paused.CursorVersion != task.CursorVersion+1 {
		t.Fatalf("paused task = %+v", paused)
	}
	if paused.CheckpointID != 55 || !paused.CheckpointTime.Equal(now.Add(-time.Hour)) {
		t.Fatalf("pause must preserve checkpoint, got id=%d time=%v", paused.CheckpointID, paused.CheckpointTime)
	}
}

// 当前业务日安全探测候选：只选空闲、无当前日 pending、最近读取早于间隔的账号日。
func TestDueBillingDaySafetyTasks(t *testing.T) {
	f := newBillingFixture(t)
	enableBillingDayTasks(t)
	now := time.Date(2027, 1, 2, 10, 0, 0, 0, time.UTC)
	req := f.newRequest(t, domain.RequestSucceeded, now.Add(-time.Minute))
	f.addAttempt(t, req, 1, now.Add(-time.Minute), true, domain.AttemptData{
		UpstreamModel: "Model-A", HTTPStatus: 200, UpstreamClientRequestID: "safety-a",
	})
	if err := f.store.SeedBillingPending(f.ctx, now); err != nil {
		t.Fatalf("seed: %v", err)
	}
	if _, err := f.store.db.ExecContext(f.ctx, `UPDATE billing_pending SET status='matched'`); err != nil {
		t.Fatalf("clear pending: %v", err)
	}
	task, err := f.store.GetBillingDayTask(f.ctx, f.account.ID, "2027-01-02")
	if err != nil {
		t.Fatal(err)
	}
	if err := f.store.MarkBillingDayRead(f.ctx, task, now.Add(-time.Hour), false); err != nil {
		t.Fatalf("age last read: %v", err)
	}
	candidates, err := f.store.DueBillingDaySafetyTasks(f.ctx, now, now.Add(-10*time.Minute), 30*time.Minute, 30)
	if err != nil {
		t.Fatalf("safety candidates: %v", err)
	}
	if len(candidates) != 1 || candidates[0].AccountID != f.account.ID || candidates[0].Day != "2027-01-02" {
		t.Fatalf("safety candidates = %+v, want idle current-day task", candidates)
	}
	// 最近读过 → 不重复探测。
	if err := f.store.MarkBillingDayRead(f.ctx, task, now, false); err != nil {
		t.Fatalf("mark recent read: %v", err)
	}
	if candidates, _ := f.store.DueBillingDaySafetyTasks(f.ctx, now, now.Add(-10*time.Minute), 30*time.Minute, 30); len(candidates) != 0 {
		t.Fatalf("recently read safety candidates = %+v, want none", candidates)
	}
	// 在途页 → 不按安全探测处理。
	if _, err := f.store.db.ExecContext(f.ctx, `UPDATE billing_day_tasks SET page=2`); err != nil {
		t.Fatalf("mark in progress: %v", err)
	}
	if err := f.store.MarkBillingDayRead(f.ctx, task, now.Add(-time.Hour), false); err != nil {
		t.Fatalf("age last read again: %v", err)
	}
	if candidates, _ := f.store.DueBillingDaySafetyTasks(f.ctx, now, now.Add(-10*time.Minute), 30*time.Minute, 30); len(candidates) != 0 {
		t.Fatalf("in-progress safety candidates = %+v, want none", candidates)
	}
	// 有当前日 pending → 交给常规调度，不走安全探测。
	if _, err := f.store.db.ExecContext(f.ctx, `UPDATE billing_day_tasks SET page=1`); err != nil {
		t.Fatalf("reset page: %v", err)
	}
	if _, err := f.store.db.ExecContext(f.ctx, `UPDATE billing_pending SET status='pending'`); err != nil {
		t.Fatalf("restore pending: %v", err)
	}
	if candidates, _ := f.store.DueBillingDaySafetyTasks(f.ctx, now, now.Add(-10*time.Minute), 30*time.Minute, 30); len(candidates) != 0 {
		t.Fatalf("pending safety candidates = %+v, want none", candidates)
	}
}

// 安全探测过滤完实际业务日和读门后再应用 limit，旧日/被门挡候选不能饿死后续任务。
func TestDueBillingDaySafetyTasksFiltersBeforeLimit(t *testing.T) {
	f := newBillingFixture(t)
	enableBillingDayTasks(t)
	now := time.Date(2027, 1, 2, 0, 15, 0, 0, time.UTC)
	for _, day := range []string{"2027-01-01", "2027-01-02"} {
		if _, err := f.store.db.ExecContext(f.ctx, `INSERT INTO billing_day_tasks(account_id,day,page_size,active_until,last_at)
			VALUES(?,?,50,?,?)`, f.account.ID, day, billingTime(now.Add(time.Hour)), ""); err != nil {
			t.Fatal(err)
		}
	}
	// 当前日候选排在前面，但被当前日探测工作量过滤；limit=1 仍应继续找到前一日。
	if _, err := f.store.db.ExecContext(f.ctx, `INSERT INTO model_pool_probe_events(token_id,model,protocol,tier,status,http_status,duration_ms,at,account_id,external_id,cost_source)
		VALUES(?,?,?,'discovery',?,200,0,?,?,?,'')`, f.token.ID, "Model-B", domain.ProtocolChat,
		domain.ProbePassed, FormatTime(now.Add(-time.Minute)), f.account.ID, "probe-current-day"); err != nil {
		t.Fatal(err)
	}
	if _, err := f.store.db.ExecContext(f.ctx, `UPDATE billing_day_tasks SET page=2 WHERE day='2027-01-02'`); err != nil {
		t.Fatal(err)
	}
	candidates, err := f.store.DueBillingDaySafetyTasks(f.ctx, now, now.Add(-time.Hour), 30*time.Minute, 1)
	if err != nil || len(candidates) != 1 || candidates[0].Day != "2027-01-01" {
		t.Fatalf("safety candidates = %+v, %v; want previous-day candidate after excluding current-day probe", candidates, err)
	}
}

func TestReserveBillingDayReadSlidingMinuteCap(t *testing.T) {
	f := newBillingFixture(t)
	enableBillingDayTasks(t)
	now := time.Date(2027, 1, 2, 12, 0, 0, 0, time.UTC)
	task := BillingTask{AccountID: f.account.ID, AccountDay: true, AccountEpoch: f.account.ManagementEpoch,
		Day: "2027-01-02", Page: 1, PageSize: 50, Origin: "https://up.example.com"}
	if _, err := f.store.db.ExecContext(f.ctx, `INSERT INTO billing_reads(origin,account_id,at) VALUES(?,?,?)`,
		"https://up.example.com", f.account.ID, billingTime(now.Add(-30*time.Second))); err != nil {
		t.Fatal(err)
	}
	for i := 1; i < 30; i++ {
		if _, err := f.store.db.ExecContext(f.ctx, `INSERT INTO billing_reads(origin,account_id,at) VALUES(?,?,?)`,
			"https://up.example.com", f.account.ID, billingTime(now.Add(-time.Duration(i)*time.Second))); err != nil {
			t.Fatal(err)
		}
	}
	accepted, err := f.store.ReserveBillingHeadRead(f.ctx, task, now, 0, 0, 1200, 1800)
	if err != nil || accepted {
		t.Fatalf("31st read accepted=%t err=%v; want minute cap", accepted, err)
	}
	if got := f.count(t, "billing_reads"); got != 30 {
		t.Fatalf("read audit rows=%d, want unchanged 30", got)
	}
	accepted, err = f.store.ReserveBillingHeadRead(f.ctx, task, now.Add(time.Minute+time.Second), 0, 0, 1200, 1800)
	if err != nil || !accepted {
		t.Fatalf("read after sliding window accepted=%t err=%v", accepted, err)
	}
}

// 日终 grace：业务日结束后宽限期内仍为上一业务日空闲任务做一次 page 1 安全探测。
func TestDueBillingDaySafetyTasksClosingGrace(t *testing.T) {
	f := newBillingFixture(t)
	enableBillingDayTasks(t)
	dayOne := time.Date(2027, 1, 1, 10, 0, 0, 0, time.UTC)
	req := f.newRequest(t, domain.RequestSucceeded, dayOne.Add(-time.Minute))
	f.addAttempt(t, req, 1, dayOne.Add(-time.Minute), true, domain.AttemptData{
		UpstreamModel: "Model-A", HTTPStatus: 200, UpstreamClientRequestID: "grace-a",
	})
	if err := f.store.SeedBillingPending(f.ctx, dayOne); err != nil {
		t.Fatalf("seed: %v", err)
	}
	if _, err := f.store.db.ExecContext(f.ctx, `UPDATE billing_pending SET status='matched'`); err != nil {
		t.Fatalf("clear pending: %v", err)
	}
	task, err := f.store.GetBillingDayTask(f.ctx, f.account.ID, "2027-01-01")
	if err != nil {
		t.Fatal(err)
	}
	if err := f.store.MarkBillingDayRead(f.ctx, task, dayOne.Add(-time.Hour), false); err != nil {
		t.Fatalf("age last read: %v", err)
	}
	afterMidnight := time.Date(2027, 1, 2, 0, 10, 0, 0, time.UTC)
	candidates, err := f.store.DueBillingDaySafetyTasks(f.ctx, afterMidnight, afterMidnight.Add(-10*time.Minute), 30*time.Minute, 30)
	if err != nil {
		t.Fatalf("grace candidates: %v", err)
	}
	if len(candidates) != 1 || candidates[0].Day != "2027-01-01" {
		t.Fatalf("grace candidates = %+v, want previous day task", candidates)
	}
	// 宽限期已过（00:10 不在 00:00–00:05 内）：不再为上一业务日探测。
	if candidates, _ := f.store.DueBillingDaySafetyTasks(f.ctx, afterMidnight, afterMidnight.Add(-10*time.Minute), 5*time.Minute, 30); len(candidates) != 0 {
		t.Fatalf("past-grace candidates = %+v, want none", candidates)
	}
}

// 生命周期：在途僵尸重置；保留期删除；有 pending 的任务绝不删。
func TestCleanupBillingDayTaskLifecycle(t *testing.T) {
	f := newBillingFixture(t)
	enableBillingDayTasks(t)
	now := time.Date(2027, 1, 2, 10, 0, 0, 0, time.UTC)
	req := f.newRequest(t, domain.RequestSucceeded, now.Add(-time.Minute))
	f.addAttempt(t, req, 1, now.Add(-time.Minute), true, domain.AttemptData{
		UpstreamModel: "Model-A", HTTPStatus: 200, UpstreamClientRequestID: "life-a",
	})
	if err := f.store.SeedBillingPending(f.ctx, now); err != nil {
		t.Fatalf("seed: %v", err)
	}
	// 有 pending 且 active_until 很老：不得删除/重置。
	if _, err := f.store.db.ExecContext(f.ctx, `
		UPDATE billing_day_tasks SET active_until=?, page=2, head_id=5, next_at=? WHERE account_id=?`,
		billingTime(now.AddDate(0, 0, -10)), billingTime(now), f.account.ID); err != nil {
		t.Fatalf("age pending task: %v", err)
	}
	if err := f.store.CleanupBilling(f.ctx, now); err != nil {
		t.Fatalf("cleanup with pending: %v", err)
	}
	if task, err := f.store.GetBillingDayTask(f.ctx, f.account.ID, "2027-01-02"); err != nil || task.Page != 2 {
		t.Fatalf("pending task after cleanup = %+v, %v; want preserved in progress", task, err)
	}
	// pending 清零：在途僵尸重置为第 1 页基线，记录原因，任务保留。
	if _, err := f.store.db.ExecContext(f.ctx, `UPDATE billing_pending SET status='matched'`); err != nil {
		t.Fatalf("clear pending: %v", err)
	}
	report, err := f.store.CleanupBillingReport(f.ctx, now)
	if err != nil {
		t.Fatalf("cleanup janitor: %v", err)
	}
	if report.StaleInProgressReset != 1 || report.TasksDeleted != 0 {
		t.Fatalf("janitor report = %+v, want 1 reset / 0 deleted", report)
	}
	task, err := f.store.GetBillingDayTask(f.ctx, f.account.ID, "2027-01-02")
	if err != nil {
		t.Fatalf("get recycled task: %v", err)
	}
	if task.Page != 1 || task.HeadID != 0 || task.Total != -1 || task.LastError != domain.BillingErrorStaleInProgressReset {
		t.Fatalf("recycled task = %+v", task)
	}
	// 保留期到期且无 pending/在途/探测：删除。
	later := now.AddDate(0, 0, 8)
	if _, err := f.store.db.ExecContext(f.ctx, `
		UPDATE billing_day_tasks SET active_until=? WHERE account_id=?`,
		billingTime(later.AddDate(0, 0, -8)), f.account.ID); err != nil {
		t.Fatalf("age dormant task: %v", err)
	}
	// 当前日即使 active_until 被写旧也不得按保留期删除。
	if err := f.store.CleanupBilling(f.ctx, now); err != nil {
		t.Fatalf("cleanup current day: %v", err)
	}
	if _, err := f.store.GetBillingDayTask(f.ctx, f.account.ID, "2027-01-02"); err != nil {
		t.Fatalf("current-day task must not be deleted: %v", err)
	}
	// 该业务日仍有 running 请求（超长跨日）时，保留期清理也不得删除任务。
	runningReq := f.newRequest(t, domain.RequestRunning, time.Date(2027, 1, 2, 9, 0, 0, 0, time.UTC))
	report, err = f.store.CleanupBillingReport(f.ctx, later)
	if err != nil {
		t.Fatalf("cleanup retention with running request: %v", err)
	}
	if report.TasksDeleted != 0 || report.StaleInProgressReset != 0 {
		t.Fatalf("retention report with running request = %+v, want 0 deleted", report)
	}
	if _, err := f.store.GetBillingDayTask(f.ctx, f.account.ID, "2027-01-02"); err != nil {
		t.Fatalf("task with running request must not be deleted: %v", err)
	}
	if _, err := f.store.db.ExecContext(f.ctx, `UPDATE proxy_requests SET status='succeeded' WHERE id=?`, runningReq); err != nil {
		t.Fatalf("complete running request: %v", err)
	}
	report, err = f.store.CleanupBillingReport(f.ctx, later)
	if err != nil {
		t.Fatalf("cleanup retention: %v", err)
	}
	if report.TasksDeleted != 1 || report.StaleInProgressReset != 0 {
		t.Fatalf("retention report = %+v, want 1 deleted / 0 reset", report)
	}
	if _, err := f.store.GetBillingDayTask(f.ctx, f.account.ID, "2027-01-02"); !errors.Is(err, ErrNotFound) {
		t.Fatalf("expired day task err = %v, want ErrNotFound", err)
	}
}

// 后台健康快照：pending/账号日任务/账本缓存计数与最老年龄，不触发任何写入或上游读取。
func TestBillingDayBacklogStats(t *testing.T) {
	f := newBillingFixture(t)
	enableBillingDayTasks(t)
	now := time.Date(2027, 1, 2, 10, 0, 0, 0, time.UTC)
	req := f.newRequest(t, domain.RequestSucceeded, now.Add(-time.Minute))
	f.addAttempt(t, req, 1, now.Add(-time.Minute), true, domain.AttemptData{
		UpstreamModel: "Model-A", HTTPStatus: 200, UpstreamClientRequestID: "stats-a",
	})
	if err := f.store.SeedBillingPending(f.ctx, now); err != nil {
		t.Fatalf("seed: %v", err)
	}
	stats, err := f.store.BillingDayBacklogStats(f.ctx, now)
	if err != nil {
		t.Fatalf("backlog stats: %v", err)
	}
	if stats.PendingRows != 1 || stats.NormalPendingRows != 1 ||
		stats.ActiveDayTasks != 1 || stats.DormantDayTasks != 0 || stats.StaleInProgressTasks != 0 {
		t.Fatalf("stats with pending = %+v", stats)
	}
	if stats.OldestNormalPendingMinutes == nil || *stats.OldestNormalPendingMinutes != 0 {
		t.Fatalf("oldest normal pending minutes = %v, want 0", stats.OldestNormalPendingMinutes)
	}
	if _, err := f.store.db.ExecContext(f.ctx, `
		INSERT INTO billing_ledger(account_id, external_id, request_id, model, record, expires_at, conflicted)
		VALUES(?, 'ext-1', 'client:stats', 'model-a', '{}', ?, 1)`,
		f.account.ID, billingTime(now.Add(time.Hour))); err != nil {
		t.Fatalf("insert ledger row: %v", err)
	}
	if _, err := f.store.db.ExecContext(f.ctx, `UPDATE billing_pending SET status='matched'`); err != nil {
		t.Fatalf("clear pending: %v", err)
	}
	task, err := f.store.GetBillingDayTask(f.ctx, f.account.ID, "2027-01-02")
	if err != nil {
		t.Fatal(err)
	}
	if err := f.store.MarkBillingDayRead(f.ctx, task, now, true); err != nil {
		t.Fatalf("mark head exhausted: %v", err)
	}
	stats, err = f.store.BillingDayBacklogStats(f.ctx, now)
	if err != nil {
		t.Fatalf("backlog stats idle: %v", err)
	}
	if stats.PendingRows != 0 || stats.ActiveDayTasks != 0 || stats.DormantDayTasks != 1 ||
		stats.HeadExhaustedTasks != 1 || stats.LedgerRows != 1 || stats.LedgerConflictedRows != 1 {
		t.Fatalf("stats idle = %+v", stats)
	}
	// 在途僵尸（无 pending/探测且 active_until 过期超过阈值）。
	if _, err := f.store.db.ExecContext(f.ctx, `
		UPDATE billing_day_tasks SET page=2, active_until=? WHERE account_id=?`,
		billingTime(now.Add(-2*time.Hour)), f.account.ID); err != nil {
		t.Fatalf("mark stale in progress: %v", err)
	}
	stats, err = f.store.BillingDayBacklogStats(f.ctx, now)
	if err != nil {
		t.Fatalf("backlog stats stale: %v", err)
	}
	if stats.StaleInProgressTasks != 1 || stats.DormantDayTasks != 0 {
		t.Fatalf("stats stale = %+v", stats)
	}
}

// 账号日模式下的手动修复：model="*" 路由到 billing_day_tasks；模型级请求不可见。
func TestRepairBillingDayTaskCursor(t *testing.T) {
	f := newBillingFixture(t)
	enableBillingDayTasks(t)
	now := time.Date(2027, 1, 2, 10, 0, 0, 0, time.UTC)
	req := f.newRequest(t, domain.RequestSucceeded, now.Add(-time.Minute))
	f.addAttempt(t, req, 1, now.Add(-time.Minute), true, domain.AttemptData{
		UpstreamModel: "Model-A", HTTPStatus: 200, UpstreamClientRequestID: "repair-day",
	})
	if err := f.store.SeedBillingPending(f.ctx, now); err != nil {
		t.Fatalf("seed: %v", err)
	}
	task, err := f.store.GetBillingDayTask(f.ctx, f.account.ID, "2027-01-02")
	if err != nil {
		t.Fatalf("get day task: %v", err)
	}
	if _, err := f.store.db.ExecContext(f.ctx, `
		UPDATE billing_day_tasks SET page=3, total=65, head_id=7, scan_count=4 WHERE account_id=?`,
		f.account.ID); err != nil {
		t.Fatalf("prepare cursor: %v", err)
	}
	task, _ = f.store.GetBillingDayTask(f.ctx, f.account.ID, "2027-01-02")
	res, err := f.store.RepairBillingTaskCursor(f.ctx, BillingTaskRepairInput{
		AccountID: f.account.ID, Model: domain.BillingAllModelsLabel, Day: "2027-01-02",
		Action: domain.BillingRepairRestartRound, ExpectedCursorVersion: task.CursorVersion,
	}, now)
	if err != nil {
		t.Fatalf("repair day task: %v", err)
	}
	if res.Model != domain.BillingAllModelsLabel || res.Page != 1 || res.Total != -1 || res.ScanCount != 4 {
		t.Fatalf("repair result = %+v", res)
	}
	repaired, _ := f.store.GetBillingDayTask(f.ctx, f.account.ID, "2027-01-02")
	if repaired.Page != 1 || repaired.Total != -1 || repaired.HeadID != 0 || repaired.CursorVersion != task.CursorVersion+1 {
		t.Fatalf("repaired day task = %+v", repaired)
	}
	// 账号日模式下模型级标识不可修复，必须明确 404，而不是改到旧表。
	if _, err := f.store.RepairBillingTaskCursor(f.ctx, BillingTaskRepairInput{
		AccountID: f.account.ID, Model: "Model-A", Day: "2027-01-02",
		Action: domain.BillingRepairRestartRound, ExpectedCursorVersion: repaired.CursorVersion,
	}, now); !errors.Is(err, ErrBillingTaskNotFound) {
		t.Fatalf("model-level repair in day mode err = %v, want ErrBillingTaskNotFound", err)
	}
}

// 读侧跟随同一开关切到账号日任务：API 只暴露一条 "*" 作用域，回填明细的 taskModel 同步为 "*"。
func TestBillingReadsUseDayTasksAndAllModelsLabel(t *testing.T) {
	f := newBillingFixture(t)
	enableBillingDayTasks(t)
	now := time.Date(2027, 1, 2, 10, 0, 0, 0, time.UTC)
	req := f.newRequest(t, domain.RequestSucceeded, now.Add(-time.Minute))
	f.addAttempt(t, req, 1, now.Add(-time.Minute), true, domain.AttemptData{
		UpstreamModel: "Model-A", HTTPStatus: 200, UpstreamClientRequestID: "read-day",
	})
	if err := f.store.SeedBillingPending(f.ctx, now); err != nil {
		t.Fatalf("seed: %v", err)
	}
	if _, err := f.store.db.ExecContext(f.ctx, `
		UPDATE billing_day_tasks SET next_at=?, last_at=?, page=2, head_id=5 WHERE account_id=?`,
		billingTime(now.Add(time.Minute)), billingTime(now), f.account.ID); err != nil {
		t.Fatalf("prepare day task: %v", err)
	}
	sync, err := f.store.BillingSync(f.ctx, now, time.UTC, true)
	if err != nil {
		t.Fatalf("billing sync: %v", err)
	}
	if len(sync.Scopes) != 1 || sync.Scopes[0].Model != domain.BillingAllModelsLabel ||
		sync.Scopes[0].AccountID != f.account.ID || sync.Scopes[0].Day != "2027-01-02" {
		t.Fatalf("billing sync scopes = %+v", sync.Scopes)
	}
	if sync.Freshness.LastHeartbeatAt == nil {
		t.Fatal("freshness heartbeat must read billing_day_tasks.last_at")
	}
	if sync.Freshness.NextQueryAt == nil {
		t.Fatal("freshness nextQueryAt must reflect pending-backed day task")
	}
	detail, err := f.store.BillingBackfillDetail(f.ctx, now, time.UTC, true)
	if err != nil {
		t.Fatalf("backfill detail: %v", err)
	}
	if len(detail.Scopes) != 1 || detail.Scopes[0].Model != domain.BillingAllModelsLabel ||
		detail.Scopes[0].TaskModel != domain.BillingAllModelsLabel {
		t.Fatalf("backfill scopes = %+v", detail.Scopes)
	}
}

// 旧库迁移：从模型级任务/pending 聚合出账号日任务，不改旧表与账目。
func TestMigrateBillingDayTasksV1FromLegacyRows(t *testing.T) {
	f := newBillingFixture(t)
	now := time.Date(2027, 1, 2, 10, 0, 0, 0, time.UTC)
	// 清理自动迁移标记与可能存在的 day 任务，构造旧库状态。
	if _, err := f.store.db.ExecContext(f.ctx, `DELETE FROM schema_migrations WHERE name='billing_day_tasks_v1'`); err != nil {
		t.Fatalf("reset migration marker: %v", err)
	}
	if _, err := f.store.db.ExecContext(f.ctx, `DELETE FROM billing_day_tasks`); err != nil {
		t.Fatalf("reset day tasks: %v", err)
	}
	if _, err := f.store.db.ExecContext(f.ctx, `
		INSERT INTO billing_tasks(account_id, model, day, page, page_size, total, next_at, active_until, account_epoch)
		VALUES(?, 'Model-A', '2027-01-02', 2, 20, 30, ?, ?, 0),
		       (?, 'Model-B', '2027-01-02', 1, 20, 5, ?, ?, 0)`,
		f.account.ID, billingTime(now.Add(time.Minute)), billingTime(now.Add(24*time.Hour)),
		f.account.ID, billingTime(now.Add(2*time.Minute)), billingTime(now.Add(24*time.Hour))); err != nil {
		t.Fatalf("insert legacy tasks: %v", err)
	}
	if _, err := f.store.db.ExecContext(f.ctx, `
		INSERT INTO billing_pending(request_id, sequence, account_id, site_id, token_id, upstream_id, model, day, queued_at, status, billing)
		VALUES(77, 1, ?, ?, ?, 'client:x', 'model-a', '2027-01-02', ?, 'pending', '{}')`,
		f.account.ID, f.site.ID, f.token.ID, billingTime(now)); err != nil {
		t.Fatalf("insert legacy pending: %v", err)
	}
	tx, err := f.store.db.BeginTx(f.ctx, nil)
	if err != nil {
		t.Fatalf("begin migration: %v", err)
	}
	if err := migrateBillingDayTasksV1(f.ctx, tx); err != nil {
		tx.Rollback()
		t.Fatalf("migrate day tasks: %v", err)
	}
	if err := tx.Commit(); err != nil {
		t.Fatalf("commit migration: %v", err)
	}
	task, err := f.store.GetBillingDayTask(f.ctx, f.account.ID, "2027-01-02")
	if err != nil {
		t.Fatalf("get migrated day task: %v", err)
	}
	if task.Page != 1 || task.PageSize != domain.DefaultBillingPageSize || task.Total != -1 {
		t.Fatalf("migrated day task = %+v", task)
	}
	if task.NextAt.IsZero() || task.NextAt.After(now.Add(2*time.Minute)) {
		t.Fatalf("migrated next_at = %v, want earliest legacy next_at", task.NextAt)
	}
	var finishedDay string
	if err := f.store.db.QueryRowContext(f.ctx, `SELECT finished_day FROM billing_pending WHERE request_id=77`).Scan(&finishedDay); err != nil {
		t.Fatalf("read migrated pending: %v", err)
	}
	if finishedDay != "2027-01-02" {
		t.Fatalf("migrated finished_day = %q", finishedDay)
	}
	if got := f.count(t, "billing_tasks"); got != 2 {
		t.Fatalf("legacy billing_tasks = %d, want 2 untouched", got)
	}
}
