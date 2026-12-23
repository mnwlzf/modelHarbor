package billing

import (
	"database/sql"
	"fmt"
	"io"
	"net/http"
	"net/http/httptest"
	"strconv"
	"strings"
	"sync"
	"testing"
	"time"

	"modelharbor/internal/domain"
)

// worker 层公平调度回归（FR-BILL-003/005）：
// 9 个 page>1 的在途“僵尸”任务 + 1 个承载多条 pending 的逾期空闲作用域（模拟 account1 /
// deepseek-v4.1-flash 的 347 条待回写），同源共用一个分页门。旧 DueBillingTasks 把在途任务
// 无条件排在最前，tick 的第一个名额永远给僵尸、其余任务被门挡住，空闲作用域永远轮不到。
// 公平查询按 next_at 让逾期空闲任务先读；空闲作用域读完后，僵尸任务再轮流续跑，且仍保持
// page>1 的游标不被丢弃。

const fairBillingTimeLayout = "2006-01-02T15:04:05.000000000Z"

func fairBillingTime(t time.Time) string {
	if t.IsZero() {
		return ""
	}
	return t.UTC().Format(fairBillingTimeLayout)
}

// fairUsagePageJSON 拼一页可被 platform 解析并严格校验的 usage 响应（回显 page/page_size/total）。
func fairUsagePageJSON(items []string, total, page, pageSize int) string {
	return fmt.Sprintf(`{"code":0,"data":{"items":[%s],"total":%d,"page":%d,"page_size":%d}}`,
		strings.Join(items, ","), total, page, pageSize)
}

// 直接落 worker 级测试用的任务与 pending 支撑（绕过尝试播种，聚焦调度）。
func insertFairWorkerTask(t *testing.T, db *sql.DB, accountID int64, model, day string, nextAt, activeUntil time.Time) {
	t.Helper()
	if _, err := db.Exec(`
		INSERT INTO billing_tasks(account_id, model, day, page, page_size, total, next_at, last_at, active_until, cursor_version)
		VALUES(?,?,?,1,50,-1,?,'',?,1)`,
		accountID, model, day, fairBillingTime(nextAt), fairBillingTime(activeUntil)); err != nil {
		t.Fatalf("insert fair worker task %s: %v", model, err)
	}
}

func insertFairWorkerPending(t *testing.T, db *sql.DB, requestID, accountID int64, model, day string) {
	t.Helper()
	if _, err := db.Exec(`
		INSERT INTO billing_pending(request_id, sequence, account_id, model, day, queued_at, status)
		VALUES(?,1,?,?,?,?,'pending')`,
		requestID, accountID, model, day, fairBillingTime(time.Now())); err != nil {
		t.Fatalf("insert fair worker pending %s: %v", model, err)
	}
}

// fairZombieItems 生成本页全部比任务持久化 tail 新的行：ApplyBillingPage 会判定“整页重叠、
// 未向更旧位置推进”，保持 page 与 checkpoint 不变并把 next_at 排到 now+PageInterval。
func fairZombieItems(model, dayText string, pageSize int) []string {
	dayStart, err := time.Parse("2006-01-02", strings.TrimSpace(dayText))
	if err != nil {
		return nil
	}
	base := dayStart.Add(12 * time.Hour)
	items := make([]string, 0, pageSize)
	for i := 0; i < pageSize; i++ {
		at := base.Add(-time.Duration(i) * time.Second)
		id := int64(6_000_000 - i)
		items = append(items, fmt.Sprintf(`{"id":%d,"request_id":"fair-raw-%d","model":%q,"created_at":%q}`,
			id, id, model, at.UTC().Format(time.RFC3339Nano)))
	}
	return items
}

func TestRunOnceFairSelectionSchedulesOverdueIdleBeforeZombies(t *testing.T) {
	opts := testWorkerOptions()
	opts.Interval = time.Hour
	// 拉大页间隔，确保慢 CI 上单 tick 的本地读页/日志处理不会越过门而一次读多个任务；
	// 每 tick 最多一次接受读取，严格验证跨 tick 的轮转顺序。
	opts.PageInterval = 200 * time.Millisecond
	opts.PageJitter = 0
	opts.RoundInterval = time.Hour
	opts.RoundGap = time.Hour
	opts.HTTPTimeout = 5 * time.Second
	h := newWorkerHarness(t, opts)

	now := h.clock.Now()
	started := now.Add(-2 * time.Minute)
	day := persistenceDay(started)
	db := openHarnessDB(t, h)

	// 空闲账号（account1 的一个作用域）承载 3 条待回写 pending；模型与生产快照一致。
	const idleModel = "deepseek-v4.1-flash"
	idleClients := []string{"fair-idle-0", "fair-idle-1", "fair-idle-2"}
	idleReqIDs := make([]int64, 0, len(idleClients))
	for _, clientID := range idleClients {
		idleReqIDs = append(idleReqIDs, h.addAttempt(t, started, true, 200, clientID, idleModel))
	}

	// 第二个账号：9 个 page>1 的在途任务（僵尸轮次）。
	const zombieCount = 9
	zombieAccount, err := h.store.CreateAccount(h.ctx, domain.Account{
		SiteID: h.site.ID, Name: "fair-zombie-account", Credential: h.mustEncrypt(t, "zombie-mgmt-secret"), Enabled: true,
	})
	if err != nil {
		t.Fatalf("create zombie account: %v", err)
	}
	zombieToken, err := h.store.CreateToken(h.ctx, domain.UpstreamToken{
		AccountID: zombieAccount.ID, Name: "fair-zombie-token", Credential: h.mustEncrypt(t, "sk-zombie"), Enabled: true,
	})
	if err != nil {
		t.Fatalf("create zombie token: %v", err)
	}
	zombieModels := make([]string, 0, zombieCount)
	for i := 0; i < zombieCount; i++ {
		model := fmt.Sprintf("fair-zombie-%02d", i)
		zombieModels = append(zombieModels, model)
		addAttemptFor(t, h, zombieAccount.ID, zombieToken.ID, started, fmt.Sprintf("fair-zcid-%02d", i), model)
	}

	if err := h.store.SeedBillingPending(h.ctx, now); err != nil {
		t.Fatalf("seed billing pending: %v", err)
	}

	// 空闲作用域：next_at 已逾期 10 分钟（被僵尸占满名额而一直轮不到）。
	if res, err := db.Exec(`UPDATE billing_tasks SET next_at=?, last_at='' WHERE account_id=? AND model=? AND day=?`,
		fairBillingTime(now.Add(-10*time.Minute)), h.account.ID, idleModel, day); err != nil {
		t.Fatalf("age idle billing task: %v", err)
	} else if n, _ := res.RowsAffected(); n != 1 {
		t.Fatalf("aged idle tasks = %d, want 1", n)
	}

	// 僵尸任务：page=2、head/checkpoint/tail 已存在（一轮进行中），next_at 刚被排到几秒前，
	// 表示它们上一 tick 刚读过；pending 仍存在支撑其活跃。
	dayStart, err := time.Parse("2006-01-02", day)
	if err != nil {
		t.Fatalf("parse day %q: %v", day, err)
	}
	for _, model := range zombieModels {
		res, err := db.Exec(`
			UPDATE billing_tasks SET page=2, page_size=50, total=200,
				head_time=?, head_id=888, checkpoint_time=?, checkpoint_id=777,
				tail_time=?, tail_id=1, lookback=0, scan_count=1,
				next_at=?, last_at=?, last_error='', checkpoint_hit=0, approximate=0
			WHERE account_id=? AND model=? AND day=?`,
			fairBillingTime(dayStart.Add(3*time.Hour)), fairBillingTime(dayStart.Add(2*time.Hour)),
			fairBillingTime(dayStart.Add(time.Hour)),
			fairBillingTime(now.Add(-5*time.Second)), fairBillingTime(now.Add(-4*time.Second)),
			zombieAccount.ID, model, day)
		if err != nil {
			t.Fatalf("prepare zombie task %s: %v", model, err)
		}
		if n, _ := res.RowsAffected(); n != 1 {
			t.Fatalf("prepared zombie tasks for %s = %d, want 1", model, n)
		}
		task, err := h.store.GetBillingTask(h.ctx, zombieAccount.ID, model, day)
		if err != nil || task.Page != 2 || task.HeadID != 888 || task.CheckpointID != 777 {
			t.Fatalf("zombie task %s not prepared: %+v err=%v", model, task, err)
		}
	}
	// 空闲作用域任务确认仍是 page=1（空闲）。
	if task, err := h.store.GetBillingTask(h.ctx, h.account.ID, idleModel, day); err != nil || task.Page != 1 || task.HeadID != 0 {
		t.Fatalf("idle task should be page 1/idle: %+v err=%v", task, err)
	}

	// 上游：空闲模型 page=1 返回 3 条匹配 pending 的 usage；僵尸 page=2 返回整页重叠
	// （比持久化 tail 新）的 50 条 usage，任务保留 tail 并向更旧页前移一格（DEC-040），
	// next_at 被排回 PageInterval 后，仍是进行中的在途任务。
	var (
		mu   sync.Mutex
		seen = map[string]int{}
	)
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		q := r.URL.Query()
		model := q.Get("model")
		page, _ := strconv.Atoi(q.Get("page"))
		pageSize, _ := strconv.Atoi(q.Get("page_size"))
		mu.Lock()
		seen[model]++
		mu.Unlock()
		w.Header().Set("Content-Type", "application/json")
		if model == idleModel && page == 1 {
			items := make([]string, 0, len(idleClients))
			// 同 created_at 下按 id 严格降序。
			for i := len(idleClients) - 1; i >= 0; i-- {
				items = append(items, usageItem(int64(9201+i), idleClients[i], model, started))
			}
			_, _ = io.WriteString(w, fairUsagePageJSON(items, len(items), page, pageSize))
			return
		}
		if page == 2 && pageSize == 50 {
			// total=200、page=2/50：不是末页，整页重叠不再原地重读，page 前移为 3（next_at=+PageInterval）。
			items := fairZombieItems(model, q.Get("start_date"), pageSize)
			_, _ = io.WriteString(w, fairUsagePageJSON(items, 200, page, pageSize))
			return
		}
		_, _ = io.WriteString(w, fairUsagePageJSON(nil, 0, page, pageSize))
	}))
	t.Cleanup(srv.Close)
	h.setBaseURL(t, srv.URL)

	// 同源单页门：tick 第一个名额给 next_at 最老的可服务任务（空闲作用域）；200ms 的
	// PageInterval 大于本地读页与日志处理耗时，因此每 tick 只接受一次读取，跨 tick 的
	// page_started 必须严格按公平顺序轮转。
	idleRead := false
	zombieReads := map[string]int{}
	maxTicks := zombieCount + 9
	for tick := 1; tick <= maxTicks; tick++ {
		h.logs.Reset()
		if err := h.worker.RunOnce(h.ctx); err != nil {
			t.Fatalf("tick %d RunOnce: %v", tick, err)
		}
		logs := h.parseLogs(t)
		startedLogs := logsWithEvent(logs, "billing.page_started")
		if len(startedLogs) == 0 {
			t.Fatalf("tick %d: no billing.page_started while %d/%d zombies remain; logs=%v",
				tick, len(zombieReads), zombieCount, logs)
		}
		for _, entry := range startedLogs {
			model, _ := entry["model"].(string)
			if model == idleModel {
				if idleRead {
					t.Fatalf("tick %d: idle task %q read again while zombie backlog pending", tick, model)
				}
				if tick != 1 || len(zombieReads) != 0 {
					t.Fatalf("tick %d: overdue idle task must be the very first read, before any zombie; zombieReads=%v",
						tick, zombieReads)
				}
				idleRead = true
				continue
			}
			zombieReads[model]++
			if zombieReads[model] > 1 && len(zombieReads) < zombieCount {
				t.Fatalf("tick %d: zombie %s read twice before all %d zombies were read once: %v",
					tick, model, zombieCount, zombieReads)
			}
		}
		if !idleRead {
			t.Fatalf("tick %d: overdue idle task was not read first; page_started=%v", tick, startedLogs)
		}

		if tick == 1 {
			// 空闲任务的 3 条 pending 在同一页内全部精确匹配写回；账号门归空闲账号，而不是僵尸。
			for i, reqID := range idleReqIDs {
				p, err := h.store.GetBillingPending(h.ctx, reqID, 1)
				if err != nil || p.Status != domain.BillingStatusMatched || p.MatchedAt == nil {
					t.Fatalf("idle pending[%d] after tick 1 = %+v err=%v; want matched", i, p, err)
				}
			}
			if reads, err := h.store.BillingReadCount(h.ctx, h.account.ID, "", now.Add(-time.Hour)); err != nil || reads != 1 {
				t.Fatalf("idle account reads after tick 1 = %d err=%v, want 1", reads, err)
			}
			task, err := h.store.GetBillingTask(h.ctx, h.account.ID, idleModel, day)
			if err != nil || task.Page != 1 || task.ScanCount != 1 || task.LastError != "" {
				t.Fatalf("idle task cursor after tick 1 = %+v err=%v; want completed round", task, err)
			}
		}

		if len(zombieReads) == zombieCount {
			break
		}
		if tick == maxTicks {
			t.Fatalf("only %d/%d zombies got a read within %d ticks: %v", len(zombieReads), zombieCount, maxTicks, zombieReads)
		}
		// 让上一 tick 的 PageInterval 门过期；下一 tick 的第一个可服务任务轮到下一个僵尸。
		time.Sleep(250 * time.Millisecond)
	}

	if len(zombieReads) != zombieCount {
		t.Fatalf("zombie reads = %v, want all %d zombies read once within finite ticks", zombieReads, zombieCount)
	}
	for _, model := range zombieModels {
		if zombieReads[model] != 1 {
			t.Fatalf("zombie %s reads = %d, want 1 (round-robin, no repeat before all served): %v",
				model, zombieReads[model], zombieReads)
		}
		// 在途任务续跑：整页重叠后向更旧页前移一格（2→3），head/checkpoint/scanCount 保持，
		// tail 保持原值并累计一次无进展读取；读取过一次（cursor_version 递增、last_at 更新）。
		task, err := h.store.GetBillingTask(h.ctx, zombieAccount.ID, model, day)
		if err != nil {
			t.Fatalf("get zombie task %s: %v", model, err)
		}
		if task.Page != 3 || !task.Approximate || task.NoProgressReads != 1 ||
			task.HeadID != 888 || task.CheckpointID != 777 || task.ScanCount != 1 {
			t.Fatalf("zombie task %s lost its in-progress cursor: %+v", model, task)
		}
		if task.CursorVersion < 2 || task.LastAt.IsZero() || !task.LastAt.After(now.Add(-4*time.Second)) {
			t.Fatalf("zombie task %s was not read/advanced: %+v", model, task)
		}
	}

	// 每次接受读取先写一条 billing_reads（先扣预算再联网）：1 次空闲 + 9 次僵尸续跑。
	if reads, err := h.store.BillingReadCount(h.ctx, 0, "", now.Add(-time.Hour)); err != nil || reads != 1+zombieCount {
		t.Fatalf("total billing_reads = %d err=%v, want %d (reserve before network per accepted read)", reads, err, 1+zombieCount)
	}
	if reads, err := h.store.BillingReadCount(h.ctx, zombieAccount.ID, "", now.Add(-time.Hour)); err != nil || reads != zombieCount {
		t.Fatalf("zombie account reads = %d err=%v, want %d", reads, err, zombieCount)
	}
	mu.Lock()
	defer mu.Unlock()
	if got := seen[idleModel]; got != 1 {
		t.Fatalf("upstream idle fetches = %d, want 1", got)
	}
	for _, model := range zombieModels {
		if got := seen[model]; got != 1 {
			t.Fatalf("upstream fetches for %s = %d, want 1", model, got)
		}
	}
}

// 被账号门挡住（暂停/冷却/预算推到未来）的旧积压即使 next_at 更早，也不能占满 30 个名额
// 让其它可服务账号饿死：公平查询把此刻门关闭的账号任务放到候选末尾，worker 先读健康账号；
// 门恢复后旧积压按 next_at 重新回到队首（不丢失、不改变预算/门规则）。
func TestRunOnceFairSelectionServiceableAccountBeforeGateBlockedBacklog(t *testing.T) {
	opts := testWorkerOptions()
	opts.Interval = time.Hour
	opts.PageInterval = 20 * time.Millisecond
	opts.PageJitter = 0
	opts.RoundInterval = time.Hour
	opts.RoundGap = time.Hour
	opts.HTTPTimeout = 5 * time.Second
	h := newWorkerHarness(t, opts)
	db := openHarnessDB(t, h)

	now := h.clock.Now()
	day := persistenceDay(now)
	healthyAccount, err := h.store.CreateAccount(h.ctx, domain.Account{
		SiteID: h.site.ID, Name: "fair-healthy-account", Credential: h.mustEncrypt(t, "healthy-mgmt-secret"), Enabled: true,
	})
	if err != nil {
		t.Fatalf("create healthy account: %v", err)
	}

	// 账号 A：35 个更早到期的旧任务（比 limit=30 多），但账号门处于暂停。
	const blockedBacklog = 35
	for i := 0; i < blockedBacklog; i++ {
		model := fmt.Sprintf("fair-blocked-%02d", i)
		insertFairWorkerTask(t, db, h.account.ID, model, day, now.Add(-10*time.Minute), now.Add(time.Hour))
		insertFairWorkerPending(t, db, int64(20000+i), h.account.ID, model, day)
	}
	// 账号 B：1 个较新到期的健康任务。
	const healthyModel = "fair-healthy-model"
	insertFairWorkerTask(t, db, healthyAccount.ID, healthyModel, day, now.Add(-time.Minute), now.Add(time.Hour))
	insertFairWorkerPending(t, db, 30000, healthyAccount.ID, healthyModel, day)

	blockedScope := "account:" + strconv.FormatInt(h.account.ID, 10)
	if _, err := db.Exec(`INSERT INTO billing_gates(scope, paused) VALUES(?,1)`, blockedScope); err != nil {
		t.Fatalf("pause blocked account gate: %v", err)
	}

	var (
		mu   sync.Mutex
		seen []string
	)
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		q := r.URL.Query()
		model := q.Get("model")
		page, _ := strconv.Atoi(q.Get("page"))
		pageSize, _ := strconv.Atoi(q.Get("page_size"))
		mu.Lock()
		seen = append(seen, model)
		mu.Unlock()
		w.Header().Set("Content-Type", "application/json")
		_, _ = io.WriteString(w, fairUsagePageJSON(nil, 0, page, pageSize))
	}))
	t.Cleanup(srv.Close)
	h.setBaseURL(t, srv.URL)

	// tick 1：健康账号 B 先读；被门挡住的 A 只记 page_waiting，不扣预算、不联网。
	h.logs.Reset()
	if err := h.worker.RunOnce(h.ctx); err != nil {
		t.Fatalf("tick 1 RunOnce: %v", err)
	}
	logs := h.parseLogs(t)
	started := logsWithEvent(logs, "billing.page_started")
	if len(started) != 1 || started[0]["model"] != healthyModel {
		t.Fatalf("tick 1 page_started = %v, want only healthy model %q (blocked backlog must not take the slot): logs=%v",
			started, healthyModel, logs)
	}
	if got := logsWithEvent(logs, "billing.page_waiting"); len(got) == 0 {
		t.Fatal("tick 1 must still record billing.page_waiting for gate-blocked backlog")
	}
	if reads, err := h.store.BillingReadCount(h.ctx, healthyAccount.ID, "", h.clock.Now().Add(-time.Hour)); err != nil || reads != 1 {
		t.Fatalf("healthy account reads after tick 1 = %d err=%v, want 1", reads, err)
	}
	if reads, err := h.store.BillingReadCount(h.ctx, h.account.ID, "", h.clock.Now().Add(-time.Hour)); err != nil || reads != 0 {
		t.Fatalf("blocked account reads after tick 1 = %d err=%v, want 0", reads, err)
	}
	blockedTask, err := h.store.GetBillingTask(h.ctx, h.account.ID, "fair-blocked-00", day)
	if err != nil || !blockedTask.LastAt.IsZero() || blockedTask.ScanCount != 0 {
		t.Fatalf("blocked task must stay untouched while gated: %+v err=%v", blockedTask, err)
	}
	healthyTask, err := h.store.GetBillingTask(h.ctx, healthyAccount.ID, healthyModel, day)
	if err != nil || healthyTask.ScanCount != 1 || healthyTask.LastAt.IsZero() {
		t.Fatalf("healthy task should have completed a round: %+v err=%v", healthyTask, err)
	}

	// 门恢复（只清 paused，与 ResumeAccountBilling 语义一致）且上一 tick 页间隔已过期后：
	// A 的旧积压按 next_at 重新排到队首并恢复推进；健康账号任务仍在 +1h 轮间隔里。
	if _, err := db.Exec(`UPDATE billing_gates SET paused=0 WHERE scope=?`, blockedScope); err != nil {
		t.Fatalf("resume blocked account gate: %v", err)
	}
	time.Sleep(35 * time.Millisecond)
	h.logs.Reset()
	if err := h.worker.RunOnce(h.ctx); err != nil {
		t.Fatalf("tick 2 RunOnce: %v", err)
	}
	started = logsWithEvent(h.parseLogs(t), "billing.page_started")
	if len(started) == 0 || started[0]["model"] != "fair-blocked-00" {
		t.Fatalf("tick 2 page_started = %v, want the oldest resumed backlog task fair-blocked-00 first", started)
	}
	for _, entry := range started {
		if model, _ := entry["model"].(string); !strings.HasPrefix(model, "fair-blocked-") {
			t.Fatalf("tick 2 read unexpected model %q (healthy task must stay in its round interval): %v", model, started)
		}
	}
	blockedTask, err = h.store.GetBillingTask(h.ctx, h.account.ID, "fair-blocked-00", day)
	if err != nil || blockedTask.ScanCount != 1 || blockedTask.LastAt.IsZero() {
		t.Fatalf("resumed backlog task should complete a round: %+v err=%v", blockedTask, err)
	}
	if reads, err := h.store.BillingReadCount(h.ctx, h.account.ID, "", h.clock.Now().Add(-time.Hour)); err != nil || reads < 1 || reads > blockedBacklog {
		t.Fatalf("resumed account reads = %d err=%v, want 1..%d", reads, err, blockedBacklog)
	}
	if reads, err := h.store.BillingReadCount(h.ctx, healthyAccount.ID, "", h.clock.Now().Add(-time.Hour)); err != nil || reads != 1 {
		t.Fatalf("healthy account reads after tick 2 = %d err=%v, want still 1", reads, err)
	}
	mu.Lock()
	defer mu.Unlock()
	if len(seen) < 2 || seen[0] != healthyModel || seen[1] != "fair-blocked-00" {
		t.Fatalf("upstream fetch order = %v, want %s then fair-blocked-00", seen, healthyModel)
	}
	for _, model := range seen[2:] {
		if !strings.HasPrefix(model, "fair-blocked-") {
			t.Fatalf("unexpected upstream fetch %q after resumed backlog: %v", model, seen)
		}
	}
}
