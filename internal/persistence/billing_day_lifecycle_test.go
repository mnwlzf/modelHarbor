package persistence

import (
	"errors"
	"testing"
	"time"

	"modelharbor/internal/domain"
)

// FR-BILL-003：在途回收和保留期删除是两条独立时间线，不能共用较早的截止点。
func TestCleanupBillingDayStaleBeforeRetention(t *testing.T) {
	f := newBillingFixture(t)
	enableBillingDayTasks(t)
	now := time.Date(2027, 1, 2, 10, 0, 0, 0, time.UTC)
	day := "2027-01-01"
	if _, err := f.store.db.ExecContext(f.ctx, `
		INSERT INTO billing_day_tasks(account_id,day,page,head_id,checkpoint_id,checkpoint_hit,
		    approximate,scan_count,cursor_version,active_until)
		VALUES(?,?,2,9,5,1,1,6,7,?)`, f.account.ID, day, billingTime(now.Add(-time.Hour))); err != nil {
		t.Fatal(err)
	}
	for _, check := range []struct {
		at   time.Time
		want BillingCleanupReport
	}{
		{now, BillingCleanupReport{}},
		{now.Add(time.Second), BillingCleanupReport{StaleInProgressReset: 1}},
		{now.Add(time.Minute), BillingCleanupReport{}},
	} {
		got, err := f.store.CleanupBillingReport(f.ctx, check.at)
		if err != nil || got != check.want {
			t.Fatalf("cleanup at %v = %+v, %v; want %+v", check.at, got, err, check.want)
		}
	}
	task, err := f.store.GetBillingDayTask(f.ctx, f.account.ID, day)
	if err != nil || task.Page != 1 || task.HeadID != 0 || task.CheckpointHit || task.Approximate ||
		task.CheckpointID != 5 || task.ScanCount != 6 || task.CursorVersion != 8 || task.LastError != domain.BillingErrorStaleInProgressReset {
		t.Fatalf("recycled task = %+v, %v", task, err)
	}
}

// FR-BILL-001/003：未播种保护只落在尝试所属的账号日；请求开始日和尝试开始日可不同。
func TestCleanupBillingDayPreservesUnseededCrossYear(t *testing.T) {
	f := newBillingFixture(t)
	enableBillingDayTasks(t)
	SetBillingLocation(time.FixedZone("UTC+8", 8*60*60))
	SetBillingLifecycle(1, time.Hour)
	now := time.Date(2027, 1, 4, 10, 0, 0, 0, time.UTC)
	started := time.Date(2026, 12, 31, 15, 59, 59, 0, time.UTC)
	finished := started.Add(2 * time.Second)
	req := f.newRequest(t, domain.RequestSucceeded, started.Add(-24*time.Hour))
	f.addAttempt(t, req, 1, started, true, domain.AttemptData{FinishedAt: &finished, HTTPStatus: 200, UpstreamClientRequestID: "late"})
	other, err := f.store.CreateAccount(f.ctx, domain.Account{SiteID: f.site.ID, Name: "other", Credential: "enc", Enabled: true})
	if err != nil {
		t.Fatal(err)
	}
	for _, id := range []int64{f.account.ID, other.ID} {
		for _, day := range []string{"2026-12-30", "2026-12-31", "2027-01-01"} {
			if _, err := f.store.db.ExecContext(f.ctx, `INSERT INTO billing_day_tasks(account_id,day,active_until)
				VALUES(?,?,?)`, id, day, billingTime(now.Add(-48*time.Hour))); err != nil {
				t.Fatal(err)
			}
		}
	}
	report, err := f.store.CleanupBillingReport(f.ctx, now)
	if err != nil || report.TasksDeleted != 4 {
		t.Fatalf("unseeded cleanup = %+v, %v; want 4 unrelated tasks deleted", report, err)
	}
	for _, day := range []string{"2026-12-31", "2027-01-01"} {
		if _, err := f.store.GetBillingDayTask(f.ctx, f.account.ID, day); err != nil {
			t.Fatalf("unseeded attempt's day %s must be preserved: %v", day, err)
		}
	}
	// 完成播种并回写后，保留期再次到期即可清理，不能被历史尝试永久挡住。
	if err := f.store.SeedBillingPending(f.ctx, now); err != nil {
		t.Fatal(err)
	}
	if _, err := f.store.db.ExecContext(f.ctx, `UPDATE billing_pending SET status='matched'`); err != nil {
		t.Fatal(err)
	}
	report, err = f.store.CleanupBillingReport(f.ctx, now.Add(49*time.Hour))
	if err != nil || report.TasksDeleted != 2 {
		t.Fatalf("matched cleanup = %+v, %v; want 2 deletions", report, err)
	}
}

func TestCleanupBillingDayUnseededEligibility(t *testing.T) {
	f := newBillingFixture(t)
	enableBillingDayTasks(t)
	SetBillingLifecycle(1, time.Hour)
	now := time.Date(2027, 1, 12, 10, 0, 0, 0, time.UTC)
	for i, tc := range []struct {
		days     int
		sent     bool
		epoch    int64
		code     int
		clientID string
		running  bool
		keep     bool
	}{
		{2, false, 0, 200, "not-sent", false, false},
		{3, true, 1, 200, "old-epoch", false, false},
		{4, true, 0, 429, "rejected", false, false},
		{5, true, 0, 200, "invalid id", false, false},
		{7, true, 0, 200, "boundary", false, true},
		{8, true, 0, 200, "expired", false, false},
		{9, false, 0, 0, "", true, true},
	} {
		started := now.AddDate(0, 0, -tc.days)
		day := billingDay(started)
		req := f.newRequest(t, domain.RequestSucceeded, started)
		f.addAttempt(t, req, 1, started, tc.sent, domain.AttemptData{ManagementEpoch: tc.epoch, HTTPStatus: tc.code, UpstreamClientRequestID: tc.clientID})
		if tc.running {
			if _, err := f.store.db.ExecContext(f.ctx, `UPDATE proxy_attempts SET status='running' WHERE request_id=?`, req); err != nil {
				t.Fatal(err)
			}
		}
		if _, err := f.store.db.ExecContext(f.ctx, `INSERT INTO billing_day_tasks(account_id,day,active_until) VALUES(?,?,?)`, f.account.ID, day, billingTime(started)); err != nil {
			t.Fatal(err)
		}
		if err := f.store.CleanupBilling(f.ctx, now); err != nil {
			t.Fatal(err)
		}
		_, err := f.store.GetBillingDayTask(f.ctx, f.account.ID, day)
		if tc.keep && err != nil || !tc.keep && !errors.Is(err, ErrNotFound) {
			t.Fatalf("case %d (%s) keep=%t: got %v", i, day, tc.keep, err)
		}
	}
}
