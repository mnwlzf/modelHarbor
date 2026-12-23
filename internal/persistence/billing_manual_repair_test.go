package persistence

import (
	"errors"
	"testing"
	"time"

	"modelharbor/internal/domain"
)

// FR-BILL-005 / DEC-040：旧检查点连续缺失达到阈值后自动放弃，任务重新建立基线，
// 不再每 30 分钟对已不存在的上游记录无限空转。
func TestAutoCheckpointAbandonAfterConsecutiveMisses(t *testing.T) {
	f, now, base := newLookbackFixture(t)
	oldRows := paginatedUsageRows(5001, base.Add(30*time.Minute), 25, lookbackTestModel)
	lookbackApply(t, f, now, oldRows[:20], 25)
	out := lookbackApply(t, f, now.Add(time.Minute), oldRows[20:], 25)
	if out.Task.ScanCount != 1 || out.Task.CheckpointID != 5025 {
		t.Fatalf("round1 checkpoint = %+v", out.Task)
	}

	empty := []domain.Sub2APIUsageRecord{}
	missAt := now.Add(6 * time.Minute)
	for i := 1; i < domain.BillingCheckpointAbandonAfterMisses; i++ {
		at := missAt.Add(time.Duration(i-1) * 30 * time.Minute)
		out = lookbackApply(t, f, at, empty, 0)
		if out.Task.LastError != domain.BillingErrorCheckpointMissing || out.Task.CheckpointID != 5025 ||
			!out.Task.CheckpointTime.Equal(usageTime(t, oldRows[0])) || !out.Task.Approximate {
			t.Fatalf("miss %d must keep old checkpoint as checkpoint_missing: %+v", i, out.Task)
		}
		if out.Task.Page != 1 || out.Task.Total != -1 || out.Task.ScanCount != 1 || out.Task.Lookback ||
			out.Task.CheckpointMissingReads != i {
			t.Fatalf("miss %d cursor = %+v", i, out.Task)
		}
		if got := out.Task.NextAt.Sub(at); got != 30*time.Minute {
			t.Fatalf("miss %d nextAt = +%s, want RoundGap 30m", i, got)
		}
		lookbackCheckPersisted(t, f, out)
	}

	// 连续第 N 次缺失：放弃旧检查点并写可读原因码 checkpoint_abandoned，approximate 保持为真。
	lastMissAt := missAt.Add(time.Duration(domain.BillingCheckpointAbandonAfterMisses-1) * 30 * time.Minute)
	out = lookbackApply(t, f, lastMissAt, empty, 0)
	if out.Task.LastError != domain.BillingErrorCheckpointAbandoned || out.Task.CheckpointID != 0 ||
		!out.Task.CheckpointTime.IsZero() || out.Task.CheckpointHit {
		t.Fatalf("abandon must clear checkpoint and explain why: %+v", out.Task)
	}
	if out.Task.Page != 1 || out.Task.Total != -1 || out.Task.ScanCount != 1 || out.Task.Lookback ||
		!out.Task.Approximate || out.Task.CheckpointMissingReads != 0 {
		t.Fatalf("abandon cursor = %+v", out.Task)
	}
	if got := out.Task.NextAt.Sub(lastMissAt); got != 30*time.Minute {
		t.Fatalf("abandon nextAt = +%s, want RoundGap 30m", got)
	}
	lookbackCheckPersisted(t, f, out)

	// 无检查点的新一轮：空页按普通末页完成（scanCount 前进），不再报 checkpoint_missing。
	finalAt := lastMissAt.Add(30 * time.Minute)
	out = lookbackApply(t, f, finalAt, empty, 0)
	if out.Task.LastError != "" || out.Task.CheckpointID != 0 || out.Task.ScanCount != 2 ||
		out.Task.Page != 1 || out.Task.Total != -1 || !out.Task.Approximate || out.Task.CheckpointMissingReads != 0 {
		t.Fatalf("fresh baseline completion = %+v", out.Task)
	}
	if got := out.Task.NextAt.Sub(finalAt); got != 5*time.Minute {
		t.Fatalf("fresh baseline nextAt = +%s, want RoundInterval 5m", got)
	}

	// 上游数据重新出现后，无检查点的一轮正常建立新检查点（头=最新行 7025）。
	freshRows := paginatedUsageRows(7001, base.Add(3*time.Hour), 25, lookbackTestModel)
	lookbackApply(t, f, finalAt.Add(5*time.Minute), freshRows[:20], 25)
	out = lookbackApply(t, f, finalAt.Add(6*time.Minute), freshRows[20:], 25)
	if out.Task.ScanCount != 3 || out.Task.CheckpointID != 7025 || out.Task.LastError != "" ||
		!out.Task.Approximate || out.Task.Page != 1 || out.Task.Total != -1 {
		t.Fatalf("re-baselined completion = %+v", out.Task)
	}
}

// 一次缺失后下一轮重新命中旧检查点时，缺失计数必须清零，不能把不连续的缺失累计到放弃。
func TestCheckpointMissingStreakResetsWhenCheckpointFoundAgain(t *testing.T) {
	f, now, base := newLookbackFixture(t)
	oldRows := paginatedUsageRows(5001, base.Add(30*time.Minute), 25, lookbackTestModel)
	lookbackApply(t, f, now, oldRows[:20], 25)
	out := lookbackApply(t, f, now.Add(time.Minute), oldRows[20:], 25)
	if out.Task.CheckpointID != 5025 {
		t.Fatalf("round1 checkpoint = %+v", out.Task)
	}
	out = lookbackApply(t, f, now.Add(6*time.Minute), nil, 0)
	if out.Task.LastError != domain.BillingErrorCheckpointMissing || out.Task.CheckpointMissingReads != 1 {
		t.Fatalf("first miss = %+v", out.Task)
	}
	// 数据仍在：从页1重扫命中检查点并进入 lookback，计数清零。
	out = lookbackApply(t, f, now.Add(36*time.Minute), oldRows[:20], 25)
	if !out.Task.CheckpointHit || !out.Task.Lookback || out.Task.LastError != "" ||
		out.Task.CheckpointMissingReads != 0 || out.Task.CheckpointID != 5025 {
		t.Fatalf("renewed hit must reset missing streak: %+v", out.Task)
	}
}

// FR-BILL-046：restart_round 保留旧检查点/scanCount，仅重置本轮游标并递增版本；
// 持有旧游标的迟到提交 CAS 失败，账本/待回写/门/设置不受影响。
func TestRepairBillingTaskRestartRoundKeepsCheckpointAndBlocksStaleCommit(t *testing.T) {
	f, now, base := newLookbackFixture(t)
	oldRows := paginatedUsageRows(5001, base.Add(30*time.Minute), 25, lookbackTestModel)
	lookbackApply(t, f, now, oldRows[:20], 25)
	lookbackApply(t, f, now.Add(time.Minute), oldRows[20:], 25)
	// 把任务摆成生产 page>1 无进展僵死形态（保留真实检查点 5025 / scanCount 1）。
	nextAt := now.Add(2 * time.Second)
	if _, err := f.store.db.ExecContext(f.ctx, `
		UPDATE billing_tasks SET page=2, total=65, head_time=?, head_id=6020, tail_time=?, tail_id=6001,
			lookback=0, no_progress_reads=362, approximate=1, last_error='', checkpoint_hit=0,
			checkpoint_missing_reads=2, next_at=?, cursor_version=9
		WHERE account_id=? AND model=? AND day=?`,
		billingTime(base.Add(60*time.Minute)), billingTime(base.Add(60*time.Minute+19*time.Minute)),
		billingTime(nextAt), f.account.ID, lookbackTestModel, lookbackTestDay); err != nil {
		t.Fatalf("arrange stuck task: %v", err)
	}
	before := map[string]int{}
	for _, table := range []string{"billing_pending", "billing_ledger", "billing_matches", "billing_reads",
		"billing_gates", "billing_options", "billing_schedule"} {
		before[table] = f.count(t, table)
	}
	stale, err := f.store.GetBillingTask(f.ctx, f.account.ID, lookbackTestModel, lookbackTestDay)
	if err != nil {
		t.Fatalf("load stuck task: %v", err)
	}
	repairedAt := now.Add(90 * time.Minute)
	res, err := f.store.RepairBillingTaskCursor(f.ctx, BillingTaskRepairInput{
		AccountID: f.account.ID, Model: lookbackTestModel, Day: lookbackTestDay,
		Action: domain.BillingRepairRestartRound, ExpectedCursorVersion: 9,
	}, repairedAt)
	if err != nil {
		t.Fatalf("repair restart_round: %v", err)
	}
	if res.Action != domain.BillingRepairRestartRound || res.PreviousCursorVersion != 9 || res.CursorVersion != 10 ||
		res.Page != 1 || res.Total != -1 || res.ScanCount != 1 || res.CheckpointID != 5025 ||
		!res.Approximate || !res.NextAt.Equal(repairedAt) || !res.RepairedAt.Equal(repairedAt) {
		t.Fatalf("repair result = %+v", res)
	}
	got, err := f.store.GetBillingTask(f.ctx, f.account.ID, lookbackTestModel, lookbackTestDay)
	if err != nil {
		t.Fatalf("reload repaired task: %v", err)
	}
	if got.Page != 1 || got.Total != -1 || got.HeadID != 0 || !got.HeadTime.IsZero() ||
		got.TailID != 0 || !got.TailTime.IsZero() || got.Lookback || got.NoProgressReads != 0 ||
		got.CheckpointHit || got.CheckpointMissingReads != 0 || got.LastError != "" || !got.Approximate ||
		got.NextAt.Sub(repairedAt) != 0 || got.CursorVersion != 10 {
		t.Fatalf("repaired cursor = %+v", got)
	}
	if got.CheckpointID != 5025 || !got.CheckpointTime.Equal(usageTime(t, oldRows[0])) ||
		got.ScanCount != 1 || got.PageSize != 20 || !got.ActiveUntil.Equal(stale.ActiveUntil) ||
		got.AccountEpoch != stale.AccountEpoch || !got.LastAt.Equal(stale.LastAt) {
		t.Fatalf("restart_round must preserve checkpoint/scanCount/pageSize/activeUntil/epoch/lastAt: %+v", got)
	}
	for _, table := range []string{"billing_pending", "billing_ledger", "billing_matches", "billing_reads",
		"billing_gates", "billing_options", "billing_schedule"} {
		if after := f.count(t, table); after != before[table] {
			t.Fatalf("%s changed by repair: %d -> %d", table, before[table], after)
		}
	}

	// 迟到的页提交仍带 cursor_version=9：必须整页回滚并以 CAS 冲突结束。
	lateRows := paginatedUsageRows(6001, base.Add(60*time.Minute), 20, lookbackTestModel)
	if _, err := f.store.ApplyBillingPage(f.ctx, stale, lateRows, 65, repairedAt.Add(time.Second), testTiming()); !errors.Is(err, ErrBillingCursorConflict) {
		t.Fatalf("stale page commit error = %v, want ErrBillingCursorConflict", err)
	}
	if got2, _ := f.store.GetBillingTask(f.ctx, f.account.ID, lookbackTestModel, lookbackTestDay); got2.CursorVersion != 10 || got2.Page != 1 {
		t.Fatalf("stale page commit mutated repaired task: %+v", got2)
	}
}

// FR-BILL-046：clear_checkpoint 在重置本轮的同时清除旧检查点并保留 scanCount；
// 版本不匹配 → ErrBillingCursorConflict，模型拼写/业务日不精确匹配 → ErrBillingTaskNotFound。
func TestRepairBillingTaskClearCheckpointAndErrors(t *testing.T) {
	f := newBillingFixture(t)
	now := time.Date(2026, 12, 15, 10, 0, 0, 0, time.UTC)
	base := now.Add(-2 * time.Hour)
	const rawModel = "DeepSeek-V4.1-Flash"
	f.seedProbeTask(t, rawModel, base, "probe-repair-raw")
	task, err := f.store.GetBillingTask(f.ctx, f.account.ID, rawModel, lookbackTestDay)
	if err != nil {
		t.Fatalf("load raw task: %v", err)
	}
	if task.Model != rawModel || task.CursorVersion != 1 {
		t.Fatalf("seeded raw task = %+v", task)
	}
	// 模拟 checkpoint_missing 的 6 条线上形态（检查点旧行已在上游消失）。
	checkpointAt := base.Add(30 * time.Minute)
	if _, err := f.store.db.ExecContext(f.ctx, `
		UPDATE billing_tasks SET page=1, total=-1, scan_count=55, approximate=1, lookback=0,
			checkpoint_time=?, checkpoint_id=5025, checkpoint_hit=0, last_error='checkpoint_missing',
			no_progress_reads=0, checkpoint_missing_reads=2, next_at=?, cursor_version=7
		WHERE account_id=? AND model=? AND day=?`,
		billingTime(checkpointAt), billingTime(now.Add(30*time.Minute)),
		f.account.ID, rawModel, lookbackTestDay); err != nil {
		t.Fatalf("arrange checkpoint_missing task: %v", err)
	}
	repairedAt := now.Add(5 * time.Minute)
	// 展示名（小写）不能误中原始拼写任务。
	if _, err := f.store.RepairBillingTaskCursor(f.ctx, BillingTaskRepairInput{
		AccountID: f.account.ID, Model: "deepseek-v4.1-flash", Day: lookbackTestDay,
		Action: domain.BillingRepairClearCheckpoint, ExpectedCursorVersion: 7,
	}, repairedAt); !errors.Is(err, ErrBillingTaskNotFound) {
		t.Fatalf("lowercase model lookup error = %v, want ErrBillingTaskNotFound", err)
	}
	// 旧版本号不能覆盖已被并发推进的游标。
	if _, err := f.store.RepairBillingTaskCursor(f.ctx, BillingTaskRepairInput{
		AccountID: f.account.ID, Model: rawModel, Day: lookbackTestDay,
		Action: domain.BillingRepairClearCheckpoint, ExpectedCursorVersion: 6,
	}, repairedAt); !errors.Is(err, ErrBillingCursorConflict) {
		t.Fatalf("stale repair error = %v, want ErrBillingCursorConflict", err)
	}
	res, err := f.store.RepairBillingTaskCursor(f.ctx, BillingTaskRepairInput{
		AccountID: f.account.ID, Model: rawModel, Day: lookbackTestDay,
		Action: domain.BillingRepairClearCheckpoint, ExpectedCursorVersion: 7,
	}, repairedAt)
	if err != nil {
		t.Fatalf("repair clear_checkpoint: %v", err)
	}
	if res.Action != domain.BillingRepairClearCheckpoint || res.PreviousCursorVersion != 7 || res.CursorVersion != 8 ||
		res.ScanCount != 55 || res.CheckpointID != 0 || res.Page != 1 || res.Total != -1 || !res.Approximate ||
		!res.NextAt.Equal(repairedAt) || res.Model != rawModel {
		t.Fatalf("clear_checkpoint result = %+v", res)
	}
	got, err := f.store.GetBillingTask(f.ctx, f.account.ID, rawModel, lookbackTestDay)
	if err != nil {
		t.Fatalf("reload cleared task: %v", err)
	}
	if got.CheckpointID != 0 || !got.CheckpointTime.IsZero() || got.CheckpointHit || got.LastError != "" ||
		got.CheckpointMissingReads != 0 || got.NoProgressReads != 0 || got.Page != 1 || got.Total != -1 ||
		got.Lookback || !got.Approximate || got.ScanCount != 55 || got.CursorVersion != 8 ||
		got.NextAt.Sub(repairedAt) != 0 {
		t.Fatalf("cleared cursor = %+v", got)
	}
	// clear_checkpoint 之后仍以旧版本号修复：已成功后的重试必须冲突，不重复自增。
	if _, err := f.store.RepairBillingTaskCursor(f.ctx, BillingTaskRepairInput{
		AccountID: f.account.ID, Model: rawModel, Day: lookbackTestDay,
		Action: domain.BillingRepairClearCheckpoint, ExpectedCursorVersion: 7,
	}, repairedAt); !errors.Is(err, ErrBillingCursorConflict) {
		t.Fatalf("retry error = %v, want ErrBillingCursorConflict", err)
	}
	if _, err := f.store.RepairBillingTaskCursor(f.ctx, BillingTaskRepairInput{
		AccountID: f.account.ID, Model: rawModel, Day: lookbackTestDay,
		Action: "drop_table", ExpectedCursorVersion: 8,
	}, repairedAt); err == nil {
		t.Fatal("unknown repair action must be rejected")
	}
}

// FR-BILL-046 / FR-BILL-038：同账号同日的大小写变体是两条任务；回填明细保留原始拼写，
// 读取计数与手动修复都精确归属各自任务，不按展示名合并。
func TestBackfillDetailSeparatesRawSpelledTasksForManualRepair(t *testing.T) {
	f := newBillingFixture(t)
	now := time.Date(2026, 12, 15, 10, 0, 0, 0, time.UTC)
	base := now.Add(-2 * time.Hour)
	const upper, lower = "DeepSeek-V4.1-Flash", "deepseek-v4.1-flash"
	f.seedProbeTask(t, upper, base, "probe-upper")
	f.seedProbeTask(t, lower, base, "probe-lower")
	for _, sample := range []BillingReadSample{
		{ReadID: "raw-upper", AccountID: f.account.ID, SiteID: f.site.ID, Model: upper, Day: lookbackTestDay,
			Page: 2, PageSize: 50, Outcome: "committed", Records: 50, Total: 1899, ElapsedMs: 700,
			NextPage: 2, At: now.Add(-time.Minute)},
		{ReadID: "raw-lower", AccountID: f.account.ID, SiteID: f.site.ID, Model: lower, Day: lookbackTestDay,
			Page: 1, PageSize: 50, Outcome: "committed", Records: 50, Total: 300, ElapsedMs: 500,
			NextPage: 2, At: now.Add(-time.Minute)},
	} {
		if err := f.store.RecordBillingReadSample(f.ctx, sample); err != nil {
			t.Fatalf("record sample %s: %v", sample.ReadID, err)
		}
	}
	detail, err := f.store.BillingBackfillDetail(f.ctx, now, time.UTC, true)
	if err != nil {
		t.Fatalf("BillingBackfillDetail: %v", err)
	}
	byTask := map[string]domain.BillingBackfillScope{}
	for _, scope := range detail.Scopes {
		byTask[scope.TaskModel] = scope
		if scope.Model != lower {
			t.Fatalf("display model = %q, want canonical %q", scope.Model, lower)
		}
	}
	if len(byTask) != 2 {
		t.Fatalf("raw spelling variants collapsed: %+v", detail.Scopes)
	}
	if up := byTask[upper]; up.ReadsInWindow != 1 || up.CursorVersion != 1 {
		t.Fatalf("upper scope = %+v", up)
	}
	if lo := byTask[lower]; lo.ReadsInWindow != 1 || lo.CursorVersion != 1 {
		t.Fatalf("lower scope = %+v", lo)
	}
	readsByTask := map[string]domain.BillingBackfillRead{}
	for _, read := range detail.Reads {
		readsByTask[read.TaskModel] = read
		if read.Model != lower {
			t.Fatalf("read display model = %q, want canonical %q", read.Model, lower)
		}
	}
	if readsByTask[upper].ReadID != "raw-upper" || readsByTask[lower].ReadID != "raw-lower" {
		t.Fatalf("reads not attributed by raw task spelling: %+v", detail.Reads)
	}

	// 只修复原始拼写为 DeepSeek-V4.1-Flash 的任务；小写任务原样保留。
	res, err := f.store.RepairBillingTaskCursor(f.ctx, BillingTaskRepairInput{
		AccountID: f.account.ID, Model: upper, Day: lookbackTestDay,
		Action: domain.BillingRepairRestartRound, ExpectedCursorVersion: byTask[upper].CursorVersion,
	}, now)
	if err != nil {
		t.Fatalf("repair upper task: %v", err)
	}
	if res.Model != upper || res.CursorVersion != 2 || res.ScanCount != 0 || res.CheckpointID != 0 {
		t.Fatalf("upper repair result = %+v", res)
	}
	upAfter, err := f.store.GetBillingTask(f.ctx, f.account.ID, upper, lookbackTestDay)
	if err != nil || upAfter.CursorVersion != 2 || !upAfter.Approximate || upAfter.Page != 1 {
		t.Fatalf("upper after repair = %+v, err=%v", upAfter, err)
	}
	loAfter, err := f.store.GetBillingTask(f.ctx, f.account.ID, lower, lookbackTestDay)
	if err != nil || loAfter.CursorVersion != 1 || loAfter.Approximate || loAfter.Page != 1 || loAfter.ScanCount != 0 {
		t.Fatalf("lower task must stay untouched = %+v, err=%v", loAfter, err)
	}
}
