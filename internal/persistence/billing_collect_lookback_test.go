package persistence

import (
	"fmt"
	"testing"
	"time"

	"modelharbor/internal/domain"
)

// FR-BILL-005 回归：lookback 终态与 OFFSET 整页重叠防漂移。
//
// 生产快照里 32/55 个任务停在 page=2~4、lookback=1、approximate=1、checkpointHit=0：
// lookback 页返回空页或整页都不比持久化 tail 旧时 progressed=false，旧状态机既不能
// 认证完成（lookbackDone 要求 progressed），又因 page>1&&!progressed 留在原页重试，
// 于是每轮重读同一页，checkpoint/scan_count/next_at 都不前进。这里锁定修复后的状态机。

const (
	lookbackTestModel = "deepseek-v4-pro"
	lookbackTestDay   = "2026-12-15"
)

// newLookbackFixture 建一个 20 行/页、UTC 业务日 2026-12-15 的账单任务。
// 返回固定 now 与 base（now-2h），所有测试行时间都落在同一个业务日内。
func newLookbackFixture(t *testing.T) (*billingFixture, time.Time, time.Time) {
	t.Helper()
	f := newBillingFixture(t)
	now := time.Date(2026, 12, 15, 10, 0, 0, 0, time.UTC)
	base := now.Add(-2 * time.Hour)
	if err := f.store.SetBillingOptions(f.ctx, f.account.ID, 20); err != nil {
		t.Fatalf("set page size 20: %v", err)
	}
	f.seedProbeTask(t, lookbackTestModel, base, "probe-lookback")
	return f, now, base
}

// lookbackApply 读取最新持久化游标并提交一页；失败直接中止测试。
func lookbackApply(t *testing.T, f *billingFixture, now time.Time,
	rows []domain.Sub2APIUsageRecord, total int) BillingPageOutcome {
	t.Helper()
	task, err := f.store.GetBillingTask(f.ctx, f.account.ID, lookbackTestModel, lookbackTestDay)
	if err != nil {
		t.Fatalf("get billing task: %v", err)
	}
	out, err := f.store.ApplyBillingPage(f.ctx, task, rows, total, now, testTiming())
	if err != nil {
		t.Fatalf("apply page (page=%d rows=%d total=%d): %v", task.Page, len(rows), total, err)
	}
	return out
}

// lookbackCheckPersisted 确认提交结果确实落库，并且不是只改了内存里的 outcome。
func lookbackCheckPersisted(t *testing.T, f *billingFixture, out BillingPageOutcome) BillingTask {
	t.Helper()
	got, err := f.store.GetBillingTask(f.ctx, f.account.ID, lookbackTestModel, lookbackTestDay)
	if err != nil {
		t.Fatalf("reload billing task: %v", err)
	}
	want := out.Task
	if got.Page != want.Page || got.Total != want.Total || got.ScanCount != want.ScanCount ||
		got.HeadID != want.HeadID || !got.HeadTime.Equal(want.HeadTime) ||
		got.TailID != want.TailID || !got.TailTime.Equal(want.TailTime) ||
		got.Lookback != want.Lookback || got.Approximate != want.Approximate ||
		got.NoProgressReads != want.NoProgressReads ||
		got.CheckpointID != want.CheckpointID || !got.CheckpointTime.Equal(want.CheckpointTime) ||
		got.LastError != want.LastError || !got.NextAt.Equal(want.NextAt) ||
		got.CursorVersion != want.CursorVersion {
		t.Fatalf("persisted task differs from outcome:\n got=%+v\nwant=%+v", got, want)
	}
	return got
}

// 生产主故障：命中旧检查点后安排 lookback 页，但 lookback 页越过末尾返回空页（total 还缩小了）。
// progressed=false 也必须认证完成，不能留在 page=3 原地重读，也不能因 total 变小走 drift。
func TestLookbackEndEmptyPageCompletes(t *testing.T) {
	f, now, base := newLookbackFixture(t)
	oldRows := paginatedUsageRows(1001, base.Add(30*time.Minute), 25, lookbackTestModel) // 1025..1001

	// 第 1 轮建立检查点 1025（25 行、20 行/页 → 两页完成，scan_count=1）。
	out := lookbackApply(t, f, now, oldRows[:20], 25)
	if out.Task.Page != 2 || out.Task.Total != 25 {
		t.Fatalf("round1 page1 = %+v", out.Task)
	}
	out = lookbackApply(t, f, now.Add(time.Minute), oldRows[20:], 25)
	if out.Task.Page != 1 || out.Task.Total != -1 || out.Task.ScanCount != 1 || out.Task.CheckpointID != 1025 {
		t.Fatalf("round1 should establish checkpoint 1025: %+v", out.Task)
	}

	// 第 2 轮头部新增 20 行：第 1 页全是新行；第 2 页命中 1025 且不是末页（40<45）→ lookback 第 3 页。
	newRows := paginatedUsageRows(2001, base.Add(60*time.Minute), 20, lookbackTestModel) // 2020..2001
	out = lookbackApply(t, f, now.Add(6*time.Minute), newRows, 45)
	if out.Task.Page != 2 || out.Task.Total != 45 || out.Task.HeadID != 2020 || out.Task.Lookback {
		t.Fatalf("round2 page1 = %+v", out.Task)
	}
	out = lookbackApply(t, f, now.Add(7*time.Minute), oldRows[:20], 45)
	if !out.Task.CheckpointHit || !out.Task.Lookback || out.Task.Page != 3 || out.Task.Total != 45 ||
		out.Task.HeadID != 2020 || out.Task.TailID != 1006 || out.Task.ScanCount != 1 {
		t.Fatalf("hit page should schedule lookback page3: %+v", out.Task)
	}

	// lookback 页越过末尾返回空页，total 从 45 缩到 25（3*20 >= 25）：必须完成本轮。
	nowEnd := now.Add(8 * time.Minute)
	out = lookbackApply(t, f, nowEnd, nil, 25)
	if out.Task.Page != 1 || out.Task.Total != -1 || out.Task.ScanCount != 2 || out.Task.Lookback {
		t.Fatalf("lookback empty end page must complete the round: %+v", out.Task)
	}
	if out.Task.HeadID != 0 || !out.Task.HeadTime.IsZero() || out.Task.TailID != 0 || !out.Task.TailTime.IsZero() {
		t.Fatalf("head/tail must reset after lookback completion: %+v", out.Task)
	}
	if out.Task.CheckpointID != 2020 || !out.Task.CheckpointTime.Equal(usageTime(t, newRows[0])) {
		t.Fatalf("checkpoint must advance to frozen head 2020: %+v", out.Task)
	}
	if out.Task.LastError != "" {
		t.Fatalf("lookback completion must clear last_error, got %q", out.Task.LastError)
	}
	if out.Task.Approximate {
		t.Fatalf("empty lookback page past end is not OFFSET drift: %+v", out.Task)
	}
	if got := out.Task.NextAt.Sub(nowEnd); got != 5*time.Minute {
		t.Fatalf("next_at after lookback completion = +%s, want RoundInterval 5m", got)
	}
	lookbackCheckPersisted(t, f, out)
}

// 命中旧检查点的当前页已经是末页时直接完成，不再多读一页空 lookback 页。
func TestLookbackHitOnFinalPageCompletesDirectly(t *testing.T) {
	t.Run("total within one page", func(t *testing.T) {
		f, now, base := newLookbackFixture(t)
		oldRows := paginatedUsageRows(1001, base.Add(10*time.Minute), 5, lookbackTestModel) // 1005..1001
		out := lookbackApply(t, f, now, oldRows, 5)
		if out.Task.Page != 1 || out.Task.ScanCount != 1 || out.Task.CheckpointID != 1005 {
			t.Fatalf("round1 should establish checkpoint 1005: %+v", out.Task)
		}

		// 第 2 轮：头部新增 3 行 + 旧 5 行，total=8 <= pageSize=20 → 第 1 页即末页并命中 1005。
		newRows := paginatedUsageRows(2001, base.Add(30*time.Minute), 3, lookbackTestModel) // 2003..2001
		round2 := append(append([]domain.Sub2APIUsageRecord{}, newRows...), oldRows...)
		now2 := now.Add(6 * time.Minute)
		out = lookbackApply(t, f, now2, round2, len(round2))
		if out.Task.Page != 1 || out.Task.Total != -1 || out.Task.ScanCount != 2 || out.Task.Lookback {
			t.Fatalf("hit on final page must complete directly (no extra lookback page): %+v", out.Task)
		}
		if out.Task.CheckpointID != 2003 || !out.Task.CheckpointTime.Equal(usageTime(t, newRows[0])) {
			t.Fatalf("checkpoint must advance to frozen head 2003: %+v", out.Task)
		}
		if out.Task.HeadID != 0 || !out.Task.HeadTime.IsZero() || out.Task.TailID != 0 || !out.Task.TailTime.IsZero() {
			t.Fatalf("head/tail must reset after completion: %+v", out.Task)
		}
		if out.Task.LastError != "" {
			t.Fatalf("last_error = %q, want empty", out.Task.LastError)
		}
		if got := out.Task.NextAt.Sub(now2); got != 5*time.Minute {
			t.Fatalf("next_at = +%s, want RoundInterval 5m", got)
		}
		lookbackCheckPersisted(t, f, out)
	})

	t.Run("hit on final page two", func(t *testing.T) {
		f, now, base := newLookbackFixture(t)
		oldRows := paginatedUsageRows(1001, base.Add(30*time.Minute), 20, lookbackTestModel) // 1020..1001
		out := lookbackApply(t, f, now, oldRows, 20)
		if out.Task.Page != 1 || out.Task.ScanCount != 1 || out.Task.CheckpointID != 1020 {
			t.Fatalf("round1 should establish checkpoint 1020: %+v", out.Task)
		}

		// 第 2 轮头部新增 20 行 → total=40：第 1 页新行；第 2 页是末页并命中 1020。
		newRows := paginatedUsageRows(2001, base.Add(60*time.Minute), 20, lookbackTestModel) // 2020..2001
		out = lookbackApply(t, f, now.Add(6*time.Minute), newRows, 40)
		if out.Task.Page != 2 || out.Task.Total != 40 || out.Task.HeadID != 2020 || out.Task.TailID != 2001 {
			t.Fatalf("round2 page1 = %+v", out.Task)
		}
		now2 := now.Add(7 * time.Minute)
		out = lookbackApply(t, f, now2, oldRows, 40)
		if out.Task.Page != 1 || out.Task.Total != -1 || out.Task.ScanCount != 2 || out.Task.Lookback {
			t.Fatalf("hit on final page 2 must complete directly: %+v", out.Task)
		}
		if out.Task.CheckpointID != 2020 || !out.Task.CheckpointTime.Equal(usageTime(t, newRows[0])) {
			t.Fatalf("checkpoint must advance to frozen head 2020: %+v", out.Task)
		}
		if out.Task.HeadID != 0 || out.Task.TailID != 0 || out.Task.LastError != "" {
			t.Fatalf("completion must reset head/tail and clear last_error: %+v", out.Task)
		}
		if got := out.Task.NextAt.Sub(now2); got != 5*time.Minute {
			t.Fatalf("next_at = +%s, want RoundInterval 5m", got)
		}
		lookbackCheckPersisted(t, f, out)
	})
}

// lookback 页存在但 total 已缩到一页以内（含恰好等于 pageSize）：lookback 页为空页且 end，
// 必须完成而不是卡在 page>1 重读；total 变小不能触发 drift 丢掉已命中的边界。
func TestLookbackTotalWithinPageSizeStillCompletes(t *testing.T) {
	for _, total := range []int{20, 8} {
		t.Run(fmt.Sprintf("total_%d", total), func(t *testing.T) {
			f, now, base := newLookbackFixture(t)
			oldRows := paginatedUsageRows(1001, base.Add(30*time.Minute), 25, lookbackTestModel)
			lookbackApply(t, f, now, oldRows[:20], 25)
			out := lookbackApply(t, f, now.Add(time.Minute), oldRows[20:], 25)
			if out.Task.ScanCount != 1 || out.Task.CheckpointID != 1025 {
				t.Fatalf("round1 checkpoint = %+v", out.Task)
			}

			newRows := paginatedUsageRows(2001, base.Add(60*time.Minute), 20, lookbackTestModel)
			lookbackApply(t, f, now.Add(6*time.Minute), newRows, 45)
			out = lookbackApply(t, f, now.Add(7*time.Minute), oldRows[:20], 45)
			if !out.Task.Lookback || out.Task.Page != 3 || out.Task.Total != 45 {
				t.Fatalf("hit page should schedule lookback page3: %+v", out.Task)
			}

			nowEnd := now.Add(8 * time.Minute)
			out = lookbackApply(t, f, nowEnd, nil, total)
			if out.Task.Page != 1 || out.Task.Total != -1 || out.Task.ScanCount != 2 || out.Task.Lookback {
				t.Fatalf("lookback end page with total=%d must complete: %+v", total, out.Task)
			}
			if out.Task.HeadID != 0 || out.Task.TailID != 0 || out.Task.LastError != "" {
				t.Fatalf("completion must reset round state: %+v", out.Task)
			}
			if out.Task.CheckpointID != 2020 || !out.Task.CheckpointTime.Equal(usageTime(t, newRows[0])) {
				t.Fatalf("checkpoint must advance to frozen head 2020: %+v", out.Task)
			}
			if out.Task.Approximate {
				t.Fatalf("empty lookback page is not OFFSET drift: %+v", out.Task)
			}
			if got := out.Task.NextAt.Sub(nowEnd); got != 5*time.Minute {
				t.Fatalf("next_at = +%s, want RoundInterval 5m", got)
			}
			lookbackCheckPersisted(t, f, out)
		})
	}
}

// lookback 页非空、是本页 end，但整页都不比持久化 tail 旧（最旧行恰好等于 tail）：
// 没有更旧记录可读 → 认证完成；approximate 标 true（整页没有进展）。
func TestLookbackNonEmptyFinalPageAllNewerCompletes(t *testing.T) {
	f, now, base := newLookbackFixture(t)
	oldRows := paginatedUsageRows(1001, base.Add(30*time.Minute), 25, lookbackTestModel) // 1025..1001
	lookbackApply(t, f, now, oldRows[:20], 25)
	out := lookbackApply(t, f, now.Add(time.Minute), oldRows[20:], 25)
	if out.Task.ScanCount != 1 || out.Task.CheckpointID != 1025 {
		t.Fatalf("round1 checkpoint = %+v", out.Task)
	}

	newRows := paginatedUsageRows(2001, base.Add(60*time.Minute), 20, lookbackTestModel) // 2020..2001
	lookbackApply(t, f, now.Add(6*time.Minute), newRows, 45)
	out = lookbackApply(t, f, now.Add(7*time.Minute), oldRows[:20], 45)
	if !out.Task.Lookback || out.Task.Page != 3 || out.Task.HeadID != 2020 || out.Task.TailID != 1006 {
		t.Fatalf("hit page should schedule lookback page3: %+v", out.Task)
	}

	// 上游：删除最旧 5 行（1005..1001），头部新增 5 行（3005..3001），total 仍为 45。
	// lookback 第 3 页（位置 41..45）= 旧 1010..1006，全部 >= tail(1006)，没有比 tail 更旧的行。
	newest := paginatedUsageRows(3001, base.Add(75*time.Minute), 5, lookbackTestModel) // 3005..3001
	grown := append(append(append([]domain.Sub2APIUsageRecord{}, newest...), newRows...), oldRows[:20]...)
	if len(grown) != 45 {
		t.Fatalf("grown rows = %d, want 45", len(grown))
	}
	page3 := grown[40:45]
	if page3[4].ID != 1006 {
		t.Fatalf("fixture page3 oldest = %d, want tail 1006", page3[4].ID)
	}
	nowEnd := now.Add(8 * time.Minute)
	out = lookbackApply(t, f, nowEnd, page3, 45)
	if out.Task.Page != 1 || out.Task.Total != -1 || out.Task.ScanCount != 2 || out.Task.Lookback {
		t.Fatalf("non-empty end lookback page with no older row must complete: %+v", out.Task)
	}
	if out.Task.HeadID != 0 || out.Task.TailID != 0 || out.Task.LastError != "" {
		t.Fatalf("completion must reset round state: %+v", out.Task)
	}
	if out.Task.CheckpointID != 2020 || !out.Task.CheckpointTime.Equal(usageTime(t, newRows[0])) {
		t.Fatalf("checkpoint must advance to frozen head 2020: %+v", out.Task)
	}
	if !out.Task.Approximate {
		t.Fatalf("non-empty lookback page without progress must be marked approximate: %+v", out.Task)
	}
	if got := out.Task.NextAt.Sub(nowEnd); got != 5*time.Minute {
		t.Fatalf("next_at = +%s, want RoundInterval 5m", got)
	}
	lookbackCheckPersisted(t, f, out)
}

// lookback 页在 total 内、非末页，但整页都不比 tail 旧（total > page*size）：保持 lookback
// 继续向更旧页翻，直到看到比 tail 更旧的行才完成；不能留在 lookback 页原地重试成死循环。
func TestLookbackAllNewerNonFinalPageAdvancesThenCompletes(t *testing.T) {
	f, now, base := newLookbackFixture(t)
	oldRows := paginatedUsageRows(1001, base.Add(30*time.Minute), 25, lookbackTestModel) // 1025..1001
	lookbackApply(t, f, now, oldRows[:20], 25)
	out := lookbackApply(t, f, now.Add(time.Minute), oldRows[20:], 25)
	if out.Task.ScanCount != 1 || out.Task.CheckpointID != 1025 {
		t.Fatalf("round1 checkpoint = %+v", out.Task)
	}

	newRows := paginatedUsageRows(2001, base.Add(60*time.Minute), 20, lookbackTestModel) // 2020..2001
	lookbackApply(t, f, now.Add(6*time.Minute), newRows, 45)
	out = lookbackApply(t, f, now.Add(7*time.Minute), oldRows[:20], 45)
	if !out.Task.Lookback || out.Task.Page != 3 || out.Task.HeadID != 2020 || out.Task.TailID != 1006 {
		t.Fatalf("hit page should schedule lookback page3: %+v", out.Task)
	}

	// 再前插 20 行 → total=65。lookback 第 3 页 = 旧 1025..1006，整页 >= tail(1006)，
	// 且 3*20=60 < 65 不是末页：必须推进到第 4 页并保持 lookback。
	moreRows := paginatedUsageRows(3001, base.Add(90*time.Minute), 20, lookbackTestModel)               // 3020..3001
	grown := append(append(append([]domain.Sub2APIUsageRecord{}, moreRows...), newRows...), oldRows...) // 65
	if len(grown) != 65 {
		t.Fatalf("grown rows = %d, want 65", len(grown))
	}
	page3 := grown[40:60]
	out = lookbackApply(t, f, now.Add(8*time.Minute), page3, 65)
	if out.Task.Page != 4 || out.Task.Total != 65 || !out.Task.Lookback || out.Task.ScanCount != 1 {
		t.Fatalf("pushed-back non-final lookback page must advance to page4 and keep lookback: %+v", out.Task)
	}
	if out.Task.HeadID != 2020 || out.Task.TailID != 1006 {
		t.Fatalf("head/tail must stay at the hit page boundary: %+v", out.Task)
	}
	if out.Task.CheckpointID != 1025 || !out.Task.CheckpointTime.Equal(usageTime(t, oldRows[0])) {
		t.Fatalf("checkpoint must stay at old boundary until lookback certifies: %+v", out.Task)
	}
	if !out.Task.Approximate || out.Task.LastError != "" {
		t.Fatalf("pushed-back lookback page must mark approximate without error: %+v", out.Task)
	}

	// 第 4 页（位置 61..65）= 旧 1005..1001，全部比 tail 更旧，且是末页 → 完成。
	nowEnd := now.Add(9 * time.Minute)
	out = lookbackApply(t, f, nowEnd, grown[60:], 65)
	if out.Task.Page != 1 || out.Task.Total != -1 || out.Task.ScanCount != 2 || out.Task.Lookback {
		t.Fatalf("lookback must complete after reaching rows older than tail: %+v", out.Task)
	}
	if out.Task.HeadID != 0 || out.Task.TailID != 0 || out.Task.LastError != "" {
		t.Fatalf("completion must reset round state: %+v", out.Task)
	}
	if out.Task.CheckpointID != 2020 || !out.Task.CheckpointTime.Equal(usageTime(t, newRows[0])) {
		t.Fatalf("checkpoint must advance to frozen head 2020: %+v", out.Task)
	}
	if got := out.Task.NextAt.Sub(nowEnd); got != 5*time.Minute {
		t.Fatalf("next_at = +%s, want RoundInterval 5m", got)
	}
	lookbackCheckPersisted(t, f, out)
}

// lookback 页被新数据持续顶回（total 45→65→85），每页都不比 tail 旧但都不是末页：
// 保持 lookback 逐页推进，直到末页出现更旧的行（或到末尾）后完成，不会无限重读。
func TestLookbackKeepsAdvancingWhileDataGrowsThenCompletes(t *testing.T) {
	f, now, base := newLookbackFixture(t)
	oldRows := paginatedUsageRows(4001, base.Add(30*time.Minute), 25, lookbackTestModel) // 4025..4001
	lookbackApply(t, f, now, oldRows[:20], 25)
	out := lookbackApply(t, f, now.Add(time.Minute), oldRows[20:], 25)
	if out.Task.ScanCount != 1 || out.Task.CheckpointID != 4025 {
		t.Fatalf("round1 checkpoint = %+v", out.Task)
	}

	newRows := paginatedUsageRows(5001, base.Add(60*time.Minute), 20, lookbackTestModel) // 5020..5001
	lookbackApply(t, f, now.Add(6*time.Minute), newRows, 45)
	out = lookbackApply(t, f, now.Add(7*time.Minute), oldRows[:20], 45)
	if !out.Task.Lookback || out.Task.Page != 3 || out.Task.HeadID != 5020 || out.Task.TailID != 4006 {
		t.Fatalf("hit page should schedule lookback page3: %+v", out.Task)
	}

	// 第一次增长：头部再插 20 行，total=65。第 3 页 = 旧 4025..4006，整页 >= tail(4006)，非末页。
	more1 := paginatedUsageRows(6001, base.Add(90*time.Minute), 20, lookbackTestModel)
	grown65 := append(append(append([]domain.Sub2APIUsageRecord{}, more1...), newRows...), oldRows...)
	if len(grown65) != 65 {
		t.Fatalf("grown65 rows = %d, want 65", len(grown65))
	}
	out = lookbackApply(t, f, now.Add(8*time.Minute), grown65[40:60], 65)
	if out.Task.Page != 4 || out.Task.Total != 65 || !out.Task.Lookback || out.Task.ScanCount != 1 ||
		out.Task.CheckpointID != 4025 || out.Task.HeadID != 5020 || out.Task.TailID != 4006 {
		t.Fatalf("first pushed-back lookback page = %+v", out.Task)
	}

	// 第二次增长：再插 20 行，total=85。第 4 页仍是旧 4025..4006，非末页（80<85）。
	more2 := paginatedUsageRows(7001, base.Add(120*time.Minute), 20, lookbackTestModel)
	grown85 := append(append(append(append([]domain.Sub2APIUsageRecord{}, more2...), more1...), newRows...), oldRows...)
	if len(grown85) != 85 {
		t.Fatalf("grown85 rows = %d, want 85", len(grown85))
	}
	out = lookbackApply(t, f, now.Add(9*time.Minute), grown85[60:80], 85)
	if out.Task.Page != 5 || out.Task.Total != 85 || !out.Task.Lookback || out.Task.ScanCount != 1 ||
		out.Task.CheckpointID != 4025 || out.Task.HeadID != 5020 || out.Task.TailID != 4006 {
		t.Fatalf("second pushed-back lookback page = %+v", out.Task)
	}

	// 不再增长：第 5 页（位置 81..85）= 旧 4005..4001，比 tail 更旧且是末页 → 完成。
	nowEnd := now.Add(10 * time.Minute)
	out = lookbackApply(t, f, nowEnd, grown85[80:], 85)
	if out.Task.Page != 1 || out.Task.Total != -1 || out.Task.ScanCount != 2 || out.Task.Lookback {
		t.Fatalf("lookback must complete after data growth stops: %+v", out.Task)
	}
	if out.Task.HeadID != 0 || out.Task.TailID != 0 || out.Task.LastError != "" {
		t.Fatalf("completion must reset round state: %+v", out.Task)
	}
	if out.Task.CheckpointID != 5020 || !out.Task.CheckpointTime.Equal(usageTime(t, newRows[0])) {
		t.Fatalf("checkpoint must advance to frozen head 5020: %+v", out.Task)
	}
	if got := out.Task.NextAt.Sub(nowEnd); got != 5*time.Minute {
		t.Fatalf("next_at = +%s, want RoundInterval 5m", got)
	}
	lookbackCheckPersisted(t, f, out)
}

// 普通（非 lookback）非末页整页重叠不再原地重试（DEC-040）：保留 tail、标 approximate、
// 不推进 checkpoint，但页码向更旧方向推进一页；被新数据顶走的旧行重新进入窗口后恢复推进。
func TestOrdinaryWholePageOverlapAdvancesAndRecovers(t *testing.T) {
	f, now, base := newLookbackFixture(t)
	oldRows := paginatedUsageRows(5001, base.Add(30*time.Minute), 25, lookbackTestModel) // 5025..5001
	lookbackApply(t, f, now, oldRows[:20], 25)
	out := lookbackApply(t, f, now.Add(time.Minute), oldRows[20:], 25)
	if out.Task.ScanCount != 1 || out.Task.CheckpointID != 5025 {
		t.Fatalf("round1 checkpoint = %+v", out.Task)
	}

	newRows := paginatedUsageRows(6001, base.Add(60*time.Minute), 20, lookbackTestModel) // 6020..6001
	out = lookbackApply(t, f, now.Add(6*time.Minute), newRows, 45)
	if out.Task.Page != 2 || out.Task.HeadID != 6020 || out.Task.TailID != 6001 {
		t.Fatalf("round2 page1 = %+v", out.Task)
	}

	// 上游又前插一页：第 2 页返回的仍是刚才那 20 行（非末页，40<65），没有比 tail=6001
	// 更旧的行，也未命中。旧实现会永远停在第 2 页；现在必须前移到第 3 页继续追。
	nowOverlap := now.Add(7 * time.Minute)
	out = lookbackApply(t, f, nowOverlap, newRows, 65)
	if out.Task.Page != 3 || out.Task.Total != 65 {
		t.Fatalf("ordinary overlap must advance past the stuck offset: %+v", out.Task)
	}
	if !out.Task.Approximate {
		t.Fatalf("ordinary whole-page overlap must mark approximate: %+v", out.Task)
	}
	if out.Task.NoProgressReads != 1 || out.Task.Lookback {
		t.Fatalf("ordinary overlap must count one no-progress read and stay non-lookback: %+v", out.Task)
	}
	if out.Task.CheckpointID != 5025 || !out.Task.CheckpointTime.Equal(usageTime(t, oldRows[0])) {
		t.Fatalf("ordinary overlap must not advance checkpoint: %+v", out.Task)
	}
	if out.Task.HeadID != 6020 || out.Task.TailID != 6001 || out.Task.ScanCount != 1 || out.Task.Lookback {
		t.Fatalf("ordinary overlap must freeze head/tail and keep scan_count/lookback: %+v", out.Task)
	}
	if out.Task.LastError != "" {
		t.Fatalf("ordinary overlap is not an error, lastError = %q", out.Task.LastError)
	}
	lookbackCheckPersisted(t, f, out)

	// 第 3 页重新读到被顶走的旧行（5025..5006）: 越过 tail 且命中 5025，恢复推进并转入 lookback 第 4 页。
	out = lookbackApply(t, f, now.Add(8*time.Minute), oldRows[:20], 65)
	if out.Task.Page != 4 || !out.Task.Lookback || out.Task.NoProgressReads != 0 || out.Task.CheckpointID != 5025 ||
		out.Task.HeadID != 6020 || out.Task.TailID != 5006 || out.Task.ScanCount != 1 {
		t.Fatalf("page must resume after passing tail: %+v", out.Task)
	}
}

// Lead 指出的边界 1：非 lookback、带旧 checkpoint、page>1 且本页恰为末页，但整页没有比 tail
// 更旧的行（progressed=false）且未命中旧检查点 → 不能留在原页无限重试，必须 checkpoint_missing。
func TestFinalPageWholeOverlapWithoutHitMarksCheckpointMissing(t *testing.T) {
	f, now, base := newLookbackFixture(t)
	oldRows := paginatedUsageRows(1001, base.Add(30*time.Minute), 20, lookbackTestModel) // 1020..1001
	out := lookbackApply(t, f, now, oldRows, 20)
	if out.Task.Page != 1 || out.Task.ScanCount != 1 || out.Task.CheckpointID != 1020 {
		t.Fatalf("round1 should establish checkpoint 1020: %+v", out.Task)
	}

	// 第 2 轮头部新增 20 行，total=40：第 1 页新行；第 2 页应为末页。
	newRows := paginatedUsageRows(2001, base.Add(60*time.Minute), 20, lookbackTestModel) // 2020..2001
	out = lookbackApply(t, f, now.Add(6*time.Minute), newRows, 40)
	if out.Task.Page != 2 || out.Task.Total != 40 || out.Task.HeadID != 2020 || out.Task.TailID != 2001 {
		t.Fatalf("round2 page1 = %+v", out.Task)
	}

	// 第 2 页再次返回与第 1 页相同的整页：末页（2*20>=40）、progressed=false、未命中 1020。
	nowEnd := now.Add(7 * time.Minute)
	out = lookbackApply(t, f, nowEnd, newRows, 40)
	if out.Task.LastError != "checkpoint_missing" {
		t.Fatalf("final-page whole overlap without hit must report checkpoint_missing, got %+v", out.Task)
	}
	if out.Task.Page != 1 || out.Task.Total != -1 || out.Task.ScanCount != 1 || out.Task.Lookback {
		t.Fatalf("checkpoint_missing must reopen page1 without certifying the round: %+v", out.Task)
	}
	if !out.Task.Approximate {
		t.Fatalf("final-page overlap must mark approximate: %+v", out.Task)
	}
	if out.Task.CheckpointID != 1020 || !out.Task.CheckpointTime.Equal(usageTime(t, oldRows[0])) {
		t.Fatalf("checkpoint_missing must preserve old checkpoint: %+v", out.Task)
	}
	if out.Task.HeadID != 0 || !out.Task.HeadTime.IsZero() || out.Task.TailID != 0 || !out.Task.TailTime.IsZero() {
		t.Fatalf("checkpoint_missing must clear round head/tail: %+v", out.Task)
	}
	if got := out.Task.NextAt.Sub(nowEnd); got != 30*time.Minute {
		t.Fatalf("next_at after checkpoint_missing = +%s, want RoundGap 30m", got)
	}
	lookbackCheckPersisted(t, f, out)
}

// 既有 checkpoint_missing 语义不回归：非 lookback 到末页未命中 → 保留旧检查点、+RoundGap、
// 不计 scan_count；页 1 为空（total=0）也不能卡在 page>1。
func TestCheckpointMissingStillMarksAndBacksOff(t *testing.T) {
	t.Run("end without hit", func(t *testing.T) {
		f, now, base := newLookbackFixture(t)
		oldRows := paginatedUsageRows(3001, base.Add(10*time.Minute), 25, lookbackTestModel) // 3025..3001
		lookbackApply(t, f, now, oldRows[:20], 25)
		out := lookbackApply(t, f, now.Add(time.Minute), oldRows[20:], 25)
		if out.Task.ScanCount != 1 || out.Task.CheckpointID != 3025 {
			t.Fatalf("round1 checkpoint = %+v", out.Task)
		}

		// 第 2 轮：旧检查点 3025 被删除，只剩更旧的 2925..2901 → 末页未命中。
		older := paginatedUsageRows(2901, base.Add(5*time.Minute), 25, lookbackTestModel)
		lookbackApply(t, f, now.Add(6*time.Minute), older[:20], 25)
		nowEnd := now.Add(7 * time.Minute)
		out = lookbackApply(t, f, nowEnd, older[20:], 25)
		if out.Task.LastError != "checkpoint_missing" || out.Task.Page != 1 || out.Task.Total != -1 || !out.Task.Approximate {
			t.Fatalf("end without hit = %+v", out.Task)
		}
		if out.Task.CheckpointID != 3025 || !out.Task.CheckpointTime.Equal(usageTime(t, oldRows[0])) {
			t.Fatalf("checkpoint_missing must preserve old checkpoint: %+v", out.Task)
		}
		if out.Task.HeadID != 0 || out.Task.TailID != 0 || out.Task.Lookback || out.Task.ScanCount != 1 {
			t.Fatalf("checkpoint_missing round state = %+v", out.Task)
		}
		if got := out.Task.NextAt.Sub(nowEnd); got != 30*time.Minute {
			t.Fatalf("next_at after checkpoint_missing = +%s, want RoundGap 30m", got)
		}
		lookbackCheckPersisted(t, f, out)
	})

	t.Run("empty page one", func(t *testing.T) {
		f, now, base := newLookbackFixture(t)
		rows := paginatedUsageRows(3101, base.Add(10*time.Minute), 5, lookbackTestModel) // 3105..3101
		out := lookbackApply(t, f, now, rows, 5)
		if out.Task.ScanCount != 1 || out.Task.CheckpointID != 3105 {
			t.Fatalf("round1 checkpoint = %+v", out.Task)
		}

		// 上游把当天行全删了：page1 total=0，未命中旧检查点。不能落到 page=2 空页死循环。
		nowEnd := now.Add(6 * time.Minute)
		out = lookbackApply(t, f, nowEnd, nil, 0)
		if out.Task.LastError != "checkpoint_missing" || out.Task.Page != 1 || out.Task.Total != -1 ||
			out.Task.ScanCount != 1 || !out.Task.Approximate {
			t.Fatalf("empty page1 with old checkpoint = %+v", out.Task)
		}
		if out.Task.CheckpointID != 3105 || out.Task.HeadID != 0 || out.Task.TailID != 0 || out.Task.Lookback {
			t.Fatalf("empty page1 must preserve checkpoint and reset round state: %+v", out.Task)
		}
		if got := out.Task.NextAt.Sub(nowEnd); got != 30*time.Minute {
			t.Fatalf("next_at after empty-page checkpoint_missing = +%s, want RoundGap 30m", got)
		}
		lookbackCheckPersisted(t, f, out)

		// 再来一次仍然停 page1 报 checkpoint_missing（而不是前进到 page2 一直重读）。
		out = lookbackApply(t, f, now.Add(31*time.Minute), nil, 0)
		if out.Task.LastError != "checkpoint_missing" || out.Task.Page != 1 || out.Task.Total != -1 ||
			out.Task.ScanCount != 1 || out.Task.CheckpointID != 3105 {
			t.Fatalf("second empty page1 = %+v", out.Task)
		}
	})
}

// 直接复现生产快照形状：page=3、lookback=1、total=25、approximate=1、checkpoint_hit=0，
// 下一次读取返回越过末尾的空页（total 仍为 25）→ 一次提交即完成，checkpoint 推进到冻结 head 2020。
func TestStuckLookbackSnapshotRecoversOnNextPage(t *testing.T) {
	f, now, base := newLookbackFixture(t)
	headTime := base.Add(60 * time.Minute)
	tailTime := base.Add(11 * time.Minute)
	cpTime := base.Add(30 * time.Minute)
	if _, err := f.store.db.ExecContext(f.ctx, `
		UPDATE billing_tasks SET page=3, page_size=20, total=25, head_time=?, head_id=2020,
			tail_time=?, tail_id=1006, lookback=1, scan_count=1, next_at=?,
			checkpoint_time=?, checkpoint_id=1025, checkpoint_hit=0, approximate=1,
			cursor_version=cursor_version+1
		WHERE account_id=? AND model=? AND day=?`,
		billingTime(headTime), billingTime(tailTime), billingTime(now), billingTime(cpTime),
		f.account.ID, lookbackTestModel, lookbackTestDay); err != nil {
		t.Fatalf("seed stuck lookback cursor: %v", err)
	}
	task, err := f.store.GetBillingTask(f.ctx, f.account.ID, lookbackTestModel, lookbackTestDay)
	if err != nil {
		t.Fatalf("get stuck task: %v", err)
	}
	if task.Page != 3 || task.Total != 25 || !task.Lookback || !task.Approximate || task.CheckpointID != 1025 || task.HeadID != 2020 {
		t.Fatalf("stuck snapshot not seeded: %+v", task)
	}

	now2 := now.Add(time.Minute)
	out, err := f.store.ApplyBillingPage(f.ctx, task, nil, 25, now2, testTiming())
	if err != nil {
		t.Fatalf("apply empty end lookback page: %v", err)
	}
	if out.Task.Page != 1 || out.Task.Total != -1 || out.Task.ScanCount != 2 || out.Task.Lookback {
		t.Fatalf("stuck lookback task must complete in one commit: %+v", out.Task)
	}
	if out.Task.HeadID != 0 || out.Task.TailID != 0 || out.Task.LastError != "" {
		t.Fatalf("completion must reset round state and clear last_error: %+v", out.Task)
	}
	if out.Task.CheckpointID != 2020 || !out.Task.CheckpointTime.Equal(headTime) {
		t.Fatalf("checkpoint must advance to frozen head (2020, %s): %+v", billingTime(headTime), out.Task)
	}
	if got := out.Task.NextAt.Sub(now2); got != 5*time.Minute {
		t.Fatalf("next_at = +%s, want RoundInterval 5m", got)
	}
	if !out.Task.Approximate {
		t.Fatalf("completion must preserve the task's existing approximate flag: %+v", out.Task)
	}
	lookbackCheckPersisted(t, f, out)
}
