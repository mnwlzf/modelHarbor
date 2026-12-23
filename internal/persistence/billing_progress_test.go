package persistence

import (
	"testing"
	"time"

	"modelharbor/internal/domain"
)

func billingScopeForModel(t *testing.T, f *billingFixture, now time.Time, model string) domain.BillingScope {
	t.Helper()
	sync, err := f.store.BillingSync(f.ctx, now, time.UTC, true)
	if err != nil {
		t.Fatalf("BillingSync: %v", err)
	}
	for _, scope := range sync.Scopes {
		if scope.Model == model && scope.AccountID == f.account.ID {
			return scope
		}
	}
	t.Fatalf("scope %s not found in %+v", model, sync.Scopes)
	return domain.BillingScope{}
}

// FR-BILL-005 / FR-BILL-037 / FR-UI-029 / DEC-040：整页重叠时保留 tail、标 approximate，
// 并把页码向更旧方向推进一页（不再原地重读）；连续无进展仍累计 NoProgressReads，
// 达到阈值后总览可据 stalled 告警，恢复推进立即清零。
func TestNoProgressReadsAdvancePageAndResetOnRecovery(t *testing.T) {
	f, now, base := newLookbackFixture(t)
	oldRows := paginatedUsageRows(5001, base.Add(30*time.Minute), 25, lookbackTestModel)
	lookbackApply(t, f, now, oldRows[:20], 25)
	out := lookbackApply(t, f, now.Add(time.Minute), oldRows[20:], 25)
	if out.Task.ScanCount != 1 || out.Task.CheckpointID != 5025 || out.Task.NoProgressReads != 0 {
		t.Fatalf("round1 checkpoint/counter = %+v", out.Task)
	}

	newRows := paginatedUsageRows(6001, base.Add(60*time.Minute), 20, lookbackTestModel)
	out = lookbackApply(t, f, now.Add(6*time.Minute), newRows, 45)
	if out.Task.Page != 2 || out.Task.TailID != 6001 || out.Task.NoProgressReads != 0 {
		t.Fatalf("round2 page1 = %+v", out.Task)
	}

	for i := 1; i <= domain.BillingStalledNoProgressReads; i++ {
		at := now.Add(7*time.Minute + time.Duration(i-1)*time.Minute)
		total := 45 + 20*i // 每读一次前插又累积一页，offset 窗口仍整页比 tail 新
		out = lookbackApply(t, f, at, newRows, total)
		if out.Task.Page != 2+i || out.Task.Total != total || out.Task.ScanCount != 1 ||
			out.Task.HeadID != 6020 || out.Task.TailID != 6001 {
			t.Fatalf("overlap %d must advance page while freezing head/tail/checkpoint: %+v", i, out.Task)
		}
		if !out.Task.Approximate || out.Task.LastError != "" {
			t.Fatalf("overlap %d must be approximate but not an error: %+v", i, out.Task)
		}
		if out.Task.NoProgressReads != i {
			t.Fatalf("retry %d NoProgressReads = %d, want %d", i, out.Task.NoProgressReads, i)
		}
		persisted := lookbackCheckPersisted(t, f, out)
		if persisted.NoProgressReads != i {
			t.Fatalf("persisted retry %d NoProgressReads = %d, want %d", i, persisted.NoProgressReads, i)
		}
		scope := billingScopeForModel(t, f, at, lookbackTestModel)
		wantStalled := i >= domain.BillingStalledNoProgressReads
		if scope.NoProgressReads != i || scope.Stalled != wantStalled || scope.Lookback {
			t.Fatalf("retry %d scope counter/stalled/lookback = %d/%v/%v, want %d/%v/false", i, scope.NoProgressReads, scope.Stalled, scope.Lookback, i, wantStalled)
		}
	}

	// 页面终于读到比 tail 更旧且命中旧检查点的行：计数归零，并进入正常 lookback。
	recoverAt := now.Add(11 * time.Minute)
	recoverTotal := 45 + 20*domain.BillingStalledNoProgressReads
	out = lookbackApply(t, f, recoverAt, oldRows[:20], recoverTotal)
	if out.Task.Page != 3+domain.BillingStalledNoProgressReads || !out.Task.Lookback || out.Task.NoProgressReads != 0 {
		t.Fatalf("recovered lookback = %+v, want lookback on next page with zero counter", out.Task)
	}
	if got := lookbackCheckPersisted(t, f, out); got.NoProgressReads != 0 {
		t.Fatalf("persisted recovered NoProgressReads = %d, want 0", got.NoProgressReads)
	}
	scope := billingScopeForModel(t, f, recoverAt, lookbackTestModel)
	if !scope.Lookback || scope.NoProgressReads != 0 || scope.Stalled {
		t.Fatalf("normal lookback scope = %+v, want lookback=true counter=0 stalled=false", scope)
	}
}

// 正常的多页扫描与 lookback 推进不属于“反复回读”，计数始终为 0。
func TestNormalLookbackNeverMarksStalled(t *testing.T) {
	f, now, base := newLookbackFixture(t)
	oldRows := paginatedUsageRows(5001, base.Add(30*time.Minute), 25, lookbackTestModel)
	lookbackApply(t, f, now, oldRows[:20], 25)
	out := lookbackApply(t, f, now.Add(time.Minute), oldRows[20:], 25)
	if out.Task.ScanCount != 1 || out.Task.NoProgressReads != 0 {
		t.Fatalf("round1 completion = %+v", out.Task)
	}

	newRows := paginatedUsageRows(6001, base.Add(60*time.Minute), 20, lookbackTestModel)
	at := now.Add(6 * time.Minute)
	out = lookbackApply(t, f, at, newRows, 45)
	if out.Task.Page != 2 || out.Task.NoProgressReads != 0 {
		t.Fatalf("normal page2 = %+v", out.Task)
	}
	scope := billingScopeForModel(t, f, at, lookbackTestModel)
	if scope.Page != 2 || scope.Lookback || scope.NoProgressReads != 0 || scope.Stalled {
		t.Fatalf("normal page2 scope = %+v, want page=2 lookback=false counter=0 stalled=false", scope)
	}

	at = now.Add(7 * time.Minute)
	out = lookbackApply(t, f, at, oldRows[:20], 45)
	if out.Task.Page != 3 || !out.Task.Lookback || out.Task.NoProgressReads != 0 {
		t.Fatalf("lookback hit page = %+v, want page3 lookback with zero counter", out.Task)
	}
	scope = billingScopeForModel(t, f, at, lookbackTestModel)
	if scope.Page != 3 || !scope.Lookback || scope.NoProgressReads != 0 || scope.Stalled {
		t.Fatalf("normal lookback scope = %+v, want page=3 lookback=true counter=0 stalled=false", scope)
	}

	at = now.Add(8 * time.Minute)
	out = lookbackApply(t, f, at, oldRows[20:], 45)
	if out.Task.Page != 1 || out.Task.ScanCount != 2 || out.Task.Lookback || out.Task.NoProgressReads != 0 {
		t.Fatalf("normal lookback completion = %+v", out.Task)
	}
	scope = billingScopeForModel(t, f, at, lookbackTestModel)
	if scope.Page != 1 || scope.ScanCount != 2 || scope.Lookback || scope.Stalled || scope.NoProgressReads != 0 {
		t.Fatalf("completed scope = %+v", scope)
	}
}

// 管理员改页大小会重置游标：旧的反复回读计数不得残留到新一轮。
func TestNoProgressCounterClearedByPageSizeReset(t *testing.T) {
	f, now, base := newLookbackFixture(t)
	oldRows := paginatedUsageRows(5001, base.Add(30*time.Minute), 25, lookbackTestModel)
	lookbackApply(t, f, now, oldRows[:20], 25)
	lookbackApply(t, f, now.Add(time.Minute), oldRows[20:], 25)
	newRows := paginatedUsageRows(6001, base.Add(60*time.Minute), 20, lookbackTestModel)
	lookbackApply(t, f, now.Add(6*time.Minute), newRows, 45)
	var out BillingPageOutcome
	for i := 0; i < domain.BillingStalledNoProgressReads; i++ {
		out = lookbackApply(t, f, now.Add(7*time.Minute+time.Duration(i)*time.Minute), newRows, 65+20*i)
	}
	if out.Task.NoProgressReads != domain.BillingStalledNoProgressReads || out.Task.Page != 2+domain.BillingStalledNoProgressReads {
		t.Fatalf("precondition NoProgressReads/Page = %d/%d", out.Task.NoProgressReads, out.Task.Page)
	}
	if err := f.store.SetBillingOptions(f.ctx, f.account.ID, 100); err != nil {
		t.Fatalf("SetBillingOptions: %v", err)
	}
	got, err := f.store.GetBillingTask(f.ctx, f.account.ID, lookbackTestModel, lookbackTestDay)
	if err != nil {
		t.Fatalf("GetBillingTask: %v", err)
	}
	if got.Page != 1 || got.NoProgressReads != 0 || got.Lookback {
		t.Fatalf("page-size reset left stale progress state: %+v", got)
	}
	scope := billingScopeForModel(t, f, now.Add(20*time.Minute), lookbackTestModel)
	if scope.Stalled || scope.NoProgressReads != 0 {
		t.Fatalf("page-size reset scope still stalled: %+v", scope)
	}
}
