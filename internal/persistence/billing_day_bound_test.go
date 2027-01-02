package persistence

import (
	"errors"
	"testing"
	"time"

	"modelharbor/internal/domain"
)

func seedDayWindow(t *testing.T, start, now time.Time) (*billingFixture, int64, BillingTask) {
	t.Helper()
	f := newBillingFixture(t)
	enableBillingDayTasks(t)
	if err := f.store.SetBillingOptions(f.ctx, f.account.ID, 20); err != nil {
		t.Fatal(err)
	}
	id := f.newRequest(t, domain.RequestSucceeded, start)
	f.addAttempt(t, id, 1, start, true, domain.AttemptData{
		UpstreamModel: "A", HTTPStatus: 200, UpstreamClientRequestID: "bound-target", FinishedAt: &now,
	})
	if err := f.store.SeedBillingPending(f.ctx, now); err != nil {
		t.Fatal(err)
	}
	task, err := f.store.GetBillingDayTask(f.ctx, f.account.ID, billingDay(now))
	if err != nil {
		t.Fatal(err)
	}
	return f, id, task
}

func dayWindowPage(now time.Time, page int) []domain.Sub2APIUsageRecord {
	rows := make([]domain.Sub2APIUsageRecord, 20)
	for i := range rows {
		n := 20*(page-1) + i
		rows[i] = plainUsageRow(int64(500-n), now.Add(-time.Duration(n)*time.Minute), "other", "B")
	}
	return rows
}

// FR-BILL-005：休眠后前移到真实首行，但旧 checkpoint 未命中不能记为 hit；页尾
// 恰好等于下界不能停，越过才收轮，不为追旧检查点继续读。未匹配行下一轮仍能命中。
func TestBillingDayWindowFastForwardAndRetry(t *testing.T) {
	now := time.Date(2027, 1, 2, 10, 0, 0, 0, time.UTC)
	f, id, task := seedDayWindow(t, now.Add(-14*time.Minute), now)
	if _, err := f.store.db.ExecContext(f.ctx, `UPDATE billing_day_tasks SET checkpoint_time=?,
		checkpoint_id=1,last_at=? WHERE account_id=? AND day=?`, billingTime(now.Add(-5*time.Hour)),
		billingTime(now.Add(-2*time.Hour)), task.AccountID, task.Day); err != nil {
		t.Fatal(err)
	}
	task, err := f.store.GetBillingDayTask(f.ctx, task.AccountID, task.Day)
	if err != nil {
		t.Fatal(err)
	}
	first, err := f.store.ApplyBillingPage(f.ctx, task, dayWindowPage(now, 1), 1000, now, testTiming())
	if err != nil {
		t.Fatal(err)
	}
	if first.Task.Page != 2 || first.Task.CheckpointID != 500 || !first.Task.CheckpointTime.Equal(now) ||
		first.Task.CheckpointHit || first.Task.ScanCount != 0 {
		t.Fatalf("must fast-forward but keep scanning at exact lower bound: %+v", first.Task)
	}
	reloaded, err := f.store.GetBillingDayTask(f.ctx, task.AccountID, task.Day)
	if err != nil || reloaded.CheckpointID != first.Task.CheckpointID {
		t.Fatalf("persisted checkpoint: %+v, %v", reloaded, err)
	}
	second, err := f.store.ApplyBillingPage(f.ctx, reloaded, dayWindowPage(now, 2), 1000, now.Add(time.Minute), testTiming())
	if err != nil {
		t.Fatal(err)
	}
	if second.Task.Page != 1 || second.Task.ScanCount != 1 || second.Task.CheckpointID != 500 ||
		second.Task.CheckpointHit || second.Task.LastError != "" || !second.Task.NextAt.Equal(now.Add(6*time.Minute)) ||
		f.pending(t, id, 1).Status != domain.BillingStatusPending {
		t.Fatalf("pending window should finish without dropping target: %+v", second.Task)
	}
	late := dayWindowPage(now, 1)
	late[0] = usageRow(600, now.Add(2*time.Minute), "bound-target", "A")
	if _, err := f.store.ApplyBillingPage(f.ctx, task, late, 1000, now.Add(6*time.Minute), testTiming()); !errors.Is(err, ErrBillingCursorConflict) {
		t.Fatalf("stale page should fail CAS: %v", err)
	}
	if f.pending(t, id, 1).Status != domain.BillingStatusPending {
		t.Fatal("stale page leaked a match")
	}
	retry, err := f.store.ApplyBillingPage(f.ctx, second.Task, late, 1000, now.Add(6*time.Minute), testTiming())
	if err != nil || len(retry.Matched) != 1 || !retry.Task.NextAt.IsZero() {
		t.Fatalf("late row should match on retry and pause: %+v, %v", retry, err)
	}
}

// 新检查点、旧版残留 lookback、晚播种及跨天结束日都不能遮住更早的待回写。
func TestBillingDayWindowDoesNotStopAtNewerCheckpoint(t *testing.T) {
	now := time.Date(2027, 1, 2, 10, 0, 0, 0, time.UTC)
	for _, tc := range []struct {
		name string
		age  time.Duration
	}{
		{"late_seed", time.Hour}, {"cross_year_finish", 48 * time.Hour},
	} {
		t.Run(tc.name, func(t *testing.T) {
			f, id, task := seedDayWindow(t, now.Add(-tc.age), now)
			task.CheckpointTime, task.CheckpointID = now, 500
			for page := 1; page <= 3; page++ {
				rows := dayWindowPage(now, page)
				if page == 2 {
					task.Lookback = true
				}
				if page == 3 {
					rows[0] = usageRow(460, now.Add(-40*time.Minute), "bound-target", "A")
				}
				out, err := f.store.ApplyBillingPage(f.ctx, task, rows, 1000, now.Add(time.Duration(page)*time.Minute), testTiming())
				if err != nil {
					t.Fatal(err)
				}
				task = out.Task
				if page < 3 && (task.Page != page+1 || task.ScanCount != 0 || task.Lookback || task.CheckpointHit != (page == 1)) {
					t.Fatalf("page %d stopped before oldest target: %+v", page, task)
				}
			}
			if f.pending(t, id, 1).Status != domain.BillingStatusMatched || task.Page != 1 || !task.NextAt.IsZero() {
				t.Fatalf("older target not matched: %+v", task)
			}
		})
	}
}

func TestBillingDayWindowIncludesProbeDuration(t *testing.T) {
	now := time.Date(2027, 1, 2, 10, 0, 0, 0, time.UTC)
	f, id, task := seedDayWindow(t, now.Add(-time.Minute), now)
	_, err := f.store.AddProbeBillingEvent(f.ctx, ProbeBillingEvent{
		TokenID: f.token.ID, AccountID: f.account.ID, Model: "B", Protocol: domain.ProtocolChat,
		Tier: "discovery", Status: domain.ProbePassed, HTTPStatus: 200, At: now,
		DurationMS: (25 * time.Minute).Milliseconds(), ExternalID: "probe-target",
	})
	if err != nil {
		t.Fatal(err)
	}
	first, err := f.store.ApplyBillingPage(f.ctx, task, dayWindowPage(now, 1), 1000, now, testTiming())
	if err != nil || first.Task.Page != 2 {
		t.Fatalf("probe window lost: %+v, %v", first.Task, err)
	}
	rows := dayWindowPage(now, 2)
	rows[0] = usageRow(480, now.Add(-20*time.Minute), "probe-target", "B")
	second, err := f.store.ApplyBillingPage(f.ctx, first.Task, rows, 1000, now.Add(time.Minute), testTiming())
	if err != nil || len(second.ProbeMatched) != 1 || second.Task.ScanCount != 1 || f.pending(t, id, 1).Status != domain.BillingStatusPending {
		t.Fatalf("probe should match and shrink remaining window: %+v, %v", second, err)
	}
}

func TestBillingDayWindowUnknownStartAndApproximateFullPage(t *testing.T) {
	now := time.Date(2027, 1, 2, 10, 0, 0, 0, time.UTC)
	f, id, task := seedDayWindow(t, now.Add(-time.Minute), now)
	in := testTiming()
	in.Approximate = true
	first, err := f.store.ApplyBillingPage(f.ctx, task, dayWindowPage(now, 1), 2, now, in)
	if err != nil || first.Task.Page != 2 || !first.Task.Approximate {
		t.Fatalf("full approximate page cannot terminate early: %+v, %v", first.Task, err)
	}
	if _, err := f.store.db.ExecContext(f.ctx, `UPDATE billing_pending SET started_at='' WHERE request_id=?`, id); err != nil {
		t.Fatal(err)
	}
	second, err := f.store.ApplyBillingPage(f.ctx, first.Task, dayWindowPage(now, 2), 1000, now.Add(time.Minute), testTiming())
	if err != nil || second.Task.Page != 3 || second.Task.ScanCount != 0 {
		t.Fatalf("missing start must not be replaced by queued_at: %+v, %v", second.Task, err)
	}
}
