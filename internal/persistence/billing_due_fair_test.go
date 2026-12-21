package persistence

import (
	"context"
	"fmt"
	"reflect"
	"testing"
	"time"

	"modelharbor/internal/domain"
)

// 公平到期任务选择（FR-BILL-003/005）：真实到期时间 next_at 先到先服务、同到期时间账号轮转、
// 门关闭的旧任务不占用可服务名额，并保持既有过滤条件与稳定排序。

const fairDay = "2026-12-15"

// insertFairTask 直接落一条 billing_tasks 候选（本文件只测查询排序/筛选，不驱动游标提交）。
func insertFairTask(t *testing.T, s *Store, accountID int64, model string, page int, headID int64,
	nextAt, lastAt, activeUntil time.Time) {
	t.Helper()
	if _, err := s.db.ExecContext(context.Background(), `
		INSERT INTO billing_tasks(account_id, model, day, page, page_size, total, head_id,
			next_at, last_at, active_until, cursor_version)
		VALUES(?,?,?,?,50,-1,?,?,?,?,1)`,
		accountID, model, fairDay, page, headID,
		billingTime(nextAt), billingTime(lastAt), billingTime(activeUntil)); err != nil {
		t.Fatalf("insert fair billing task %s: %v", model, err)
	}
}

// insertFairPending 为任务补一条 pending 支撑（requestID 全库唯一）。
func insertFairPending(t *testing.T, s *Store, requestID, accountID int64, model, day string) {
	t.Helper()
	if _, err := s.db.ExecContext(context.Background(), `
		INSERT INTO billing_pending(request_id, sequence, account_id, model, day, queued_at, status)
		VALUES(?,1,?,?,?,?,'pending')`,
		requestID, accountID, model, day, billingTime(time.Now())); err != nil {
		t.Fatalf("insert fair billing pending %s: %v", model, err)
	}
}

// setFairGate 写入/覆盖一个账单门（空串表示该列未设置）。
func setFairGate(t *testing.T, s *Store, scope, nextAt, cooldown string, paused int) {
	t.Helper()
	if _, err := s.db.ExecContext(context.Background(), `
		INSERT INTO billing_gates(scope, next_at, cooldown, paused) VALUES(?,?,?,?)
		ON CONFLICT(scope) DO UPDATE SET
			next_at=excluded.next_at, cooldown=excluded.cooldown, paused=excluded.paused`,
		scope, nextAt, cooldown, paused); err != nil {
		t.Fatalf("set fair billing gate %s: %v", scope, err)
	}
}

// markFairTaskRead 模拟一次已完成的读取对任务的调度结果：推进 next_at 与 last_at。
func markFairTaskRead(t *testing.T, s *Store, task BillingTask, nextAt, lastAt time.Time) {
	t.Helper()
	if _, err := s.db.ExecContext(context.Background(), `
		UPDATE billing_tasks SET next_at=?, last_at=? WHERE account_id=? AND model=? AND day=?`,
		billingTime(nextAt), billingTime(lastAt), task.AccountID, task.Model, task.Day); err != nil {
		t.Fatalf("mark fair task read %s: %v", task.Model, err)
	}
}

func fairModels(tasks []BillingTask) []string {
	out := make([]string, len(tasks))
	for i, task := range tasks {
		out[i] = task.Model
	}
	return out
}

func fairAccountModels(tasks []BillingTask) []string {
	out := make([]string, len(tasks))
	for i, task := range tasks {
		out[i] = fmt.Sprintf("%d/%s", task.AccountID, task.Model)
	}
	return out
}

func fairTaskSet(tasks []BillingTask) map[string]bool {
	out := make(map[string]bool, len(tasks))
	for _, task := range tasks {
		out[fmt.Sprintf("%d/%s/%s", task.AccountID, task.Model, task.Day)] = true
	}
	return out
}

func fairNewAccount(t *testing.T, s *Store, siteID int64, name string) int64 {
	t.Helper()
	account, err := s.CreateAccount(context.Background(), domain.Account{
		SiteID: siteID, Name: name, Credential: "enc", Enabled: true,
	})
	if err != nil {
		t.Fatalf("create fair account %s: %v", name, err)
	}
	return account.ID
}

// 生产快照的核心不公平：旧查询把 page>1 的 32 个在途任务无条件排在最前，占满 30 个名额；
// 23 个 next_at 已逾期数分钟的空闲任务永远抢不到读取。公平查询按真实 next_at 排序后，
// 空闲任务必须全部排在刚读过的在途任务之前，且已读在途任务（now+2s）不能插队。
func TestDueBillingTasksFairOverdueIdleBeforeRecentlyReadInProgress(t *testing.T) {
	f := newBillingFixture(t)
	now := time.Date(2026, 12, 15, 10, 0, 0, 0, time.UTC)
	active := now.Add(24 * time.Hour)

	var zombies []string
	for i := 0; i < 10; i++ {
		model := fmt.Sprintf("zombie-%02d", i)
		zombies = append(zombies, model)
		insertFairTask(t, f.store, f.account.ID, model, 2, int64(100+i),
			now.Add(-8*time.Second), now.Add(-5*time.Second), active)
		insertFairPending(t, f.store, int64(1000+i), f.account.ID, model, fairDay)
	}
	var idles []string
	for i := 0; i < 5; i++ {
		model := fmt.Sprintf("idle-%02d", i)
		idles = append(idles, model)
		insertFairTask(t, f.store, f.account.ID, model, 1, 0,
			now.Add(-5*time.Minute), time.Time{}, active)
		insertFairPending(t, f.store, int64(2000+i), f.account.ID, model, fairDay)
	}
	// next_at == now 正好到期；晚 1ns 不算到期；未来任务不算到期。
	insertFairTask(t, f.store, f.account.ID, "boundary-now", 1, 0, now, time.Time{}, active)
	insertFairPending(t, f.store, 3001, f.account.ID, "boundary-now", fairDay)
	insertFairTask(t, f.store, f.account.ID, "just-after", 1, 0, now.Add(time.Nanosecond), time.Time{}, active)
	insertFairPending(t, f.store, 3002, f.account.ID, "just-after", fairDay)
	insertFairTask(t, f.store, f.account.ID, "future", 1, 0, now.Add(time.Minute), time.Time{}, active)
	insertFairPending(t, f.store, 3003, f.account.ID, "future", fairDay)

	due, err := f.store.DueBillingTasksFair(f.ctx, now, 30)
	if err != nil {
		t.Fatalf("fair due: %v", err)
	}
	want := append(append(append([]string{}, idles...), zombies...), "boundary-now")
	if got := fairModels(due); !reflect.DeepEqual(got, want) {
		t.Fatalf("fair order = %v, want overdue idle (%v) before in-progress zombies (%v), then boundary; all=%v",
			got, idles, zombies, want)
	}

	// 旧方法保留原优先级（既有测试不回归），用于对照根因：在途任务仍被无条件排在最前。
	old, err := f.store.DueBillingTasks(f.ctx, now, 30)
	if err != nil {
		t.Fatalf("legacy due: %v", err)
	}
	if len(old) == 0 || old[0].Page <= 1 || old[0].Model != zombies[0] {
		t.Fatalf("legacy DueBillingTasks should still rank in-progress first, got %v", fairModels(old))
	}
	if !reflect.DeepEqual(fairTaskSet(old), fairTaskSet(due)) {
		t.Fatalf("fair/legacy eligible sets differ: fair=%v legacy=%v", fairTaskSet(due), fairTaskSet(old))
	}

	// 默认/上限与稳定排序。
	one, err := f.store.DueBillingTasksFair(f.ctx, now, 1)
	if err != nil || len(one) != 1 || one[0].Model != idles[0] {
		t.Fatalf("limit 1 = %v err=%v, want [%s]", fairModels(one), err, idles[0])
	}
	for _, limit := range []int{0, 30, 100, 101} {
		got, err := f.store.DueBillingTasksFair(f.ctx, now, limit)
		if err != nil {
			t.Fatalf("fair due limit %d: %v", limit, err)
		}
		if limit == 30 || limit == 100 || limit == 0 || limit == 101 {
			if len(got) != len(want) {
				t.Fatalf("fair due limit %d returned %d tasks, want all %d", limit, len(got), len(want))
			}
		}
		if !reflect.DeepEqual(fairModels(got), want) {
			t.Fatalf("fair due limit %d order = %v, want %v", limit, fairModels(got), want)
		}
	}
	again, err := f.store.DueBillingTasksFair(f.ctx, now, 30)
	if err != nil || !reflect.DeepEqual(fairModels(again), fairModels(due)) {
		t.Fatalf("fair due must be stable across calls: %v vs %v (err=%v)", fairModels(again), fairModels(due), err)
	}

	// 刚读过一页的在途任务（page 仍为 2，next_at=now+2s）在下一 tick（now+10s）重新到期；
	// 它不能插队到逾期数分钟的空闲任务之前，也不能插队到尚未读过的旧在途任务之前。
	readZombie := due[len(due)-1]
	if readZombie.Model != zombies[len(zombies)-1] {
		// due 的最后一个元素是 boundary-now，取最后一个 zombie 任务本身。
		for _, task := range due {
			if task.Model == zombies[len(zombies)-1] {
				readZombie = task
				break
			}
		}
	}
	markFairTaskRead(t, f.store, readZombie, now.Add(2*time.Second), now)

	later := now.Add(10 * time.Second)
	next, err := f.store.DueBillingTasksFair(f.ctx, later, 100)
	if err != nil {
		t.Fatalf("fair due after read: %v", err)
	}
	index := map[string]int{}
	for i, task := range next {
		index[task.Model] = i
	}
	justRead := zombies[len(zombies)-1]
	for _, idle := range idles {
		if index[idle] >= index[justRead] {
			t.Fatalf("just-read in-progress %s jumped ahead of overdue idle %s: order=%v", justRead, idle, fairModels(next))
		}
	}
	for _, zombie := range zombies[:len(zombies)-1] {
		if index[zombie] >= index[justRead] {
			t.Fatalf("just-read in-progress %s jumped ahead of older in-progress %s: order=%v", justRead, zombie, fairModels(next))
		}
	}
	if index[idles[len(idles)-1]] >= index[zombies[0]] {
		t.Fatalf("overdue idle must precede all zombies at next tick: %v", fairModels(next))
	}
}

// 生产快照规模（55 个到期任务：32 个 page>1 在途僵尸 + 23 个逾期空闲）下的确定性 tick 模拟。
// 每个 tick 只让公平查询的第一个任务真正读取（同源翻页门决定一 tick 至多一读）：
// 空闲任务在前 23 个 tick 全部得到服务，随后 32 个在途任务轮流续跑，55 个任务在 55 tick 内
// 都至少被服务一次，无任务在全部服务前被重复选中。
func TestDueBillingTasksFairProductionSnapshot(t *testing.T) {
	f := newBillingFixture(t)
	now := time.Date(2026, 12, 15, 10, 0, 0, 0, time.UTC)
	active := now.Add(24 * time.Hour)
	zombieAccount := fairNewAccount(t, f.store, f.site.ID, "fair-zombie-account")

	const idleCount, zombieCount = 23, 32
	for i := 0; i < idleCount; i++ {
		model := fmt.Sprintf("idle-%02d", i)
		insertFairTask(t, f.store, f.account.ID, model, 1, 0,
			now.Add(-5*time.Minute), time.Time{}, active)
		insertFairPending(t, f.store, int64(5000+i), f.account.ID, model, fairDay)
	}
	for i := 0; i < zombieCount; i++ {
		model := fmt.Sprintf("zombie-%02d", i)
		insertFairTask(t, f.store, zombieAccount, model, 2, int64(700+i),
			now.Add(-8*time.Second), now.Add(-5*time.Second), active)
		insertFairPending(t, f.store, int64(6000+i), zombieAccount, model, fairDay)
	}

	due, err := f.store.DueBillingTasksFair(f.ctx, now, 30)
	if err != nil {
		t.Fatalf("fair due snapshot: %v", err)
	}
	if len(due) != 30 {
		t.Fatalf("first tick selected %d tasks, want 30", len(due))
	}
	for i := 0; i < idleCount; i++ {
		if due[i].AccountID != f.account.ID {
			t.Fatalf("first tick slot %d = %d/%s, want overdue idle from account %d: %v",
				i, due[i].AccountID, due[i].Model, f.account.ID, fairAccountModels(due))
		}
	}
	for i := idleCount; i < 30; i++ {
		if due[i].AccountID != zombieAccount || due[i].Page <= 1 {
			t.Fatalf("first tick slot %d = %d/%s page %d, want in-progress zombie from account %d",
				i, due[i].AccountID, due[i].Model, due[i].Page, zombieAccount)
		}
	}

	tick := now
	served := map[string]bool{}
	order := make([]string, 0, idleCount+zombieCount)
	for step := 0; step < 80 && len(served) < idleCount+zombieCount; step++ {
		due, err := f.store.DueBillingTasksFair(f.ctx, tick, 30)
		if err != nil {
			t.Fatalf("tick %d fair due: %v", step, err)
		}
		if len(due) == 0 {
			t.Fatalf("tick %d: no due task while only %d/%d served", step, len(served), idleCount+zombieCount)
		}
		first := due[0]
		key := fmt.Sprintf("%d/%s", first.AccountID, first.Model)
		if served[key] {
			t.Fatalf("tick %d: task %s selected again before all due tasks served (%d/%d): order=%v",
				step, key, len(served), idleCount+zombieCount, order)
		}
		if step < idleCount && first.AccountID != f.account.ID {
			t.Fatalf("tick %d: zombie %s served before all overdue idle tasks drained (step %d of %d)",
				step, key, step, idleCount)
		}
		if step >= idleCount && first.AccountID != zombieAccount {
			t.Fatalf("tick %d: idle task %s served after overdue idle should have drained", step, key)
		}
		served[key] = true
		order = append(order, key)
		// 空闲任务本轮完成 → next_at=+RoundInterval(5min)；在途任务页未推进 → next_at=+PageInterval(2s)。
		nextAt := tick.Add(5 * time.Minute)
		if first.Page > 1 || first.HeadID != 0 {
			nextAt = tick.Add(2 * time.Second)
		}
		markFairTaskRead(t, f.store, first, nextAt, tick)
		tick = tick.Add(10 * time.Second)
	}
	if len(served) != idleCount+zombieCount {
		t.Fatalf("only %d/%d tasks served in 80 ticks: order=%v", len(served), idleCount+zombieCount, order)
	}

	// 在途任务保持 page>1（未丢游标/未重置），仍可继续续跑。
	task, err := f.store.GetBillingTask(f.ctx, zombieAccount, "zombie-00", fairDay)
	if err != nil || task.Page != 2 || task.HeadID == 0 {
		t.Fatalf("in-progress zombie cursor changed: %+v err=%v", task, err)
	}
}

// 所有账号到期时间完全相同时，纯 next_at 排序会让 account_id 最小的多作用域账号占满候选。
// 公平查询用账号级“最近一次读取时间”轮转：每个账号都在 ≤账号数的 tick 内先被服务一次，
// 之后按最久未服务交替；同一账号的多个作用域也在有限 tick 内全部推进。
func TestDueBillingTasksFairRotatesAccountsOnEqualDueTime(t *testing.T) {
	f := newBillingFixture(t)
	now := time.Date(2026, 12, 15, 10, 0, 0, 0, time.UTC)
	active := now.Add(24 * time.Hour)

	accountIDs := []int64{f.account.ID}
	for i := 1; i < 4; i++ {
		accountIDs = append(accountIDs, fairNewAccount(t, f.store, f.site.ID, fmt.Sprintf("fair-rot-%d", i)))
	}
	scopeCounts := []int{20, 3, 2, 1}
	total := 0
	reqID := int64(7000)
	for ai, accountID := range accountIDs {
		for si := 0; si < scopeCounts[ai]; si++ {
			model := fmt.Sprintf("rot-%d-%02d", ai, si)
			insertFairTask(t, f.store, accountID, model, 1, 0, now.Add(-10*time.Minute), time.Time{}, active)
			insertFairPending(t, f.store, reqID, accountID, model, fairDay)
			reqID++
			total++
		}
	}

	first, err := f.store.DueBillingTasksFair(f.ctx, now, 30)
	if err != nil {
		t.Fatalf("fair due equal time: %v", err)
	}
	if len(first) != total {
		t.Fatalf("equal due time selected %d tasks, want all %d", len(first), total)
	}
	stable, err := f.store.DueBillingTasksFair(f.ctx, now, 30)
	if err != nil || !reflect.DeepEqual(fairAccountModels(first), fairAccountModels(stable)) {
		t.Fatalf("equal due time order must be stable: err=%v", err)
	}

	served := map[string]bool{}
	firstTick := map[int64]int{}
	order := make([]int64, 0, total)
	tick := now
	for step := 0; step < total+5 && len(served) < total; step++ {
		due, err := f.store.DueBillingTasksFair(f.ctx, tick, 30)
		if err != nil {
			t.Fatalf("tick %d: %v", step, err)
		}
		if len(due) == 0 {
			t.Fatalf("tick %d: no due task, served %d/%d", step, len(served), total)
		}
		picked := due[0]
		key := fmt.Sprintf("%d/%s", picked.AccountID, picked.Model)
		if served[key] {
			t.Fatalf("tick %d: %s served twice before all %d tasks served", step, key, total)
		}
		served[key] = true
		order = append(order, picked.AccountID)
		if _, seen := firstTick[picked.AccountID]; !seen {
			firstTick[picked.AccountID] = step
		}
		markFairTaskRead(t, f.store, picked, tick.Add(5*time.Minute), tick)
		tick = tick.Add(10 * time.Second)
	}
	if len(served) != total {
		t.Fatalf("only %d/%d tasks served: account order=%v", len(served), total, order)
	}
	seenFirst := map[int64]bool{}
	for _, accountID := range accountIDs {
		step, ok := firstTick[accountID]
		if !ok {
			t.Fatalf("account %d never served within %d ticks: order=%v", accountID, total, order)
		}
		if step >= len(accountIDs) {
			t.Fatalf("account %d first served at tick %d, want within %d ticks (one per account): order=%v",
				accountID, step+1, len(accountIDs), order)
		}
		seenFirst[accountID] = true
	}
	for step := 0; step < len(accountIDs); step++ {
		if !seenFirst[order[step]] {
			t.Fatalf("first %d ticks should each serve a distinct account, got %v", len(accountIDs), order[:len(accountIDs)])
		}
		seenFirst[order[step]] = false
	}
	// 每个账号的作用域都被服务：served 计数即 scopeCounts。
	got := map[int64]int{}
	for _, accountID := range order {
		got[accountID]++
	}
	for ai, accountID := range accountIDs {
		if got[accountID] != scopeCounts[ai] {
			t.Fatalf("account %d served %d scopes, want %d (order=%v)", accountID, got[accountID], scopeCounts[ai], order)
		}
	}
}

// 被门挡住的旧任务（paused / cooldown / 门 next_at 未到 / 预算推到未来）不能推进；若它们凭
// 更老的 next_at 占满 30 个名额，其它可服务账号会被饿死。公平查询把此刻门关闭的账号/同源
// 任务放到候选末尾；名额有余时仍返回它们（保留 worker 的 billing.page_waiting 记录）。
func TestDueBillingTasksFairGateBlockedBacklogDoesNotStarve(t *testing.T) {
	f := newBillingFixture(t)
	now := time.Date(2026, 12, 15, 10, 0, 0, 0, time.UTC)
	active := now.Add(24 * time.Hour)

	otherSite, err := f.store.CreateSite(f.ctx, domain.Site{
		Name: "fair-other-site", Platform: domain.PlatformSub2API,
		BaseURL: "https://other.example.com", Enabled: true,
	})
	if err != nil {
		t.Fatalf("create other site: %v", err)
	}
	otherAccount := fairNewAccount(t, f.store, otherSite.ID, "fair-other-account")

	// 账号 A：35 个更早到期、next_at 更老的旧任务（比 limit=30 多）。
	for i := 0; i < 35; i++ {
		model := fmt.Sprintf("backlog-%02d", i)
		insertFairTask(t, f.store, f.account.ID, model, 1, 0, now.Add(-10*time.Minute), time.Time{}, active)
		insertFairPending(t, f.store, int64(8000+i), f.account.ID, model, fairDay)
	}
	// 账号 B（同平台另一同源）：2 个较新的到期任务。
	for i := 0; i < 2; i++ {
		model := fmt.Sprintf("fresh-%02d", i)
		insertFairTask(t, f.store, otherAccount, model, 1, 0, now.Add(-1*time.Minute), time.Time{}, active)
		insertFairPending(t, f.store, int64(9000+i), otherAccount, model, fairDay)
	}

	// 对照：旧 DueBillingTasks 只按 next_at + account_id 取前 30，B 的两个任务完全进不了候选。
	legacy, err := f.store.DueBillingTasks(f.ctx, now, 30)
	if err != nil {
		t.Fatalf("legacy due: %v", err)
	}
	for _, task := range legacy {
		if task.AccountID == otherAccount {
			t.Fatalf("legacy query unexpectedly included fresh task %s in top 30", task.Model)
		}
	}
	// 没有门生效时，公平查询严格按 next_at：A 的 30 个最老任务先来。
	open, err := f.store.DueBillingTasksFair(f.ctx, now, 30)
	if err != nil {
		t.Fatalf("fair due no gates: %v", err)
	}
	if len(open) != 30 || open[0].AccountID != f.account.ID || open[0].Model != "backlog-00" {
		t.Fatalf("no-gates fair order = %v, want backlog first", fairAccountModels(open))
	}

	accountScope := billingAccountScope(f.account.ID)
	originScope := billingOriginScope(originOf(f.site.BaseURL))
	assertFreshFirst := func(label string) {
		t.Helper()
		due, err := f.store.DueBillingTasksFair(f.ctx, now, 30)
		if err != nil {
			t.Fatalf("%s: fair due: %v", label, err)
		}
		if len(due) != 30 {
			t.Fatalf("%s: selected %d tasks, want 30", label, len(due))
		}
		if due[0].AccountID != otherAccount || due[0].Model != "fresh-00" ||
			due[1].AccountID != otherAccount || due[1].Model != "fresh-01" {
			t.Fatalf("%s: serviceable tasks must come first, got %v", label, fairAccountModels(due))
		}
		for _, task := range due[2:] {
			if task.AccountID != f.account.ID {
				t.Fatalf("%s: unexpected task after fresh tasks: %d/%s", label, task.AccountID, task.Model)
			}
		}
		if due[2].Model != "backlog-00" {
			t.Fatalf("%s: held backlog must keep its own FCFS order, got %s", label, due[2].Model)
		}
	}

	// 账号门 paused=1（凭证缺失/401 后的暂停）。
	setFairGate(t, f.store, accountScope, "", "", 1)
	assertFreshFirst("account paused")

	// 账号门 cooldown 未到（失败冷却）。
	setFairGate(t, f.store, accountScope, "", billingTime(now.Add(10*time.Minute)), 0)
	assertFreshFirst("account cooldown")

	// 账号门 next_at 未到（预算推到本小时首读 + 3600s / 页间隔门）。
	setFairGate(t, f.store, accountScope, billingTime(now.Add(time.Minute)), "", 0)
	assertFreshFirst("account gate next_at")

	// 同源门关闭：账号 A 所在站点冻结，另一同源的可服务任务仍优先。
	if _, err := f.store.db.ExecContext(f.ctx, `DELETE FROM billing_gates WHERE scope=?`, accountScope); err != nil {
		t.Fatalf("clear account gate: %v", err)
	}
	setFairGate(t, f.store, originScope, "", billingTime(now.Add(5*time.Minute)), 0)
	assertFreshFirst("origin cooldown")

	// 门已过期（next_at/cooldown <= now）不算阻塞：回到纯 next_at FCFS，A 的旧任务先来。
	setFairGate(t, f.store, originScope, billingTime(now.Add(-time.Second)), billingTime(now.Add(-time.Second)), 0)
	expired, err := f.store.DueBillingTasksFair(f.ctx, now, 30)
	if err != nil {
		t.Fatalf("fair due expired gates: %v", err)
	}
	if len(expired) == 0 || expired[0].AccountID != f.account.ID || expired[0].Model != "backlog-00" {
		t.Fatalf("expired gate should not block: got %v", fairAccountModels(expired))
	}

	// 名额有余时（limit=40 > 37 个到期任务）：被门挡住的 35 个旧任务仍按序返回，
	// worker 仍能像以前一样记录 billing.page_waiting，而不是永远看不到它们。
	setFairGate(t, f.store, accountScope, "", "", 1)
	room, err := f.store.DueBillingTasksFair(f.ctx, now, 40)
	if err != nil {
		t.Fatalf("fair due with room: %v", err)
	}
	if len(room) != 37 {
		t.Fatalf("room query returned %d tasks, want 37 (2 fresh + 35 blocked backlog)", len(room))
	}
	if room[0].Model != "fresh-00" || room[1].Model != "fresh-01" ||
		room[2].AccountID != f.account.ID || room[2].Model != "backlog-00" ||
		room[len(room)-1].Model != "backlog-34" {
		t.Fatalf("room query order wrong: first=%v last=%v", fairAccountModels(room[:3]), room[len(room)-1].Model)
	}
}

// 公平查询必须与既有 DueBillingTasks 保持相同的资格过滤（活跃窗口/在途一轮/pending 支撑、
// 启用账号/站点、仅 sub2api、next_at<=now），并保留旧代次任务交给 worker 识别。
func TestDueBillingTasksFairMatchesEligibilityFilters(t *testing.T) {
	f := newBillingFixture(t)
	now := time.Date(2026, 12, 15, 10, 0, 0, 0, time.UTC)
	active := now.Add(24 * time.Hour)
	expired := now.Add(-time.Hour)
	prevDay := time.Date(2026, 12, 14, 0, 0, 0, 0, time.UTC).Format("2006-01-02")
	reqID := int64(10000)

	add := func(accountID int64, model string, page int, headID int64, nextAt, activeUntil time.Time, pendingDay string) {
		t.Helper()
		insertFairTask(t, f.store, accountID, model, page, headID, nextAt, time.Time{}, activeUntil)
		if pendingDay != "" {
			reqID++
			insertFairPending(t, f.store, reqID, accountID, model, pendingDay)
		}
	}

	// 应选中：
	add(f.account.ID, "eligible-pending", 1, 0, now.Add(-time.Minute), time.Time{}, fairDay)
	add(f.account.ID, "eligible-active", 1, 0, now.Add(-time.Minute), active, "")
	add(f.account.ID, "eligible-prevday-pending", 1, 0, now.Add(-time.Minute), time.Time{}, prevDay)
	add(f.account.ID, "eligible-in-progress-expired", 2, 77, now.Add(-time.Minute), expired, "")
	// 不应选中：
	add(f.account.ID, "expired-no-pending", 1, 0, now.Add(-time.Minute), expired, "")
	add(f.account.ID, "future", 1, 0, now.Add(time.Minute), active, "")
	add(f.account.ID, "active-until-equals-now", 1, 0, now.Add(-time.Minute), now, "")

	// 停用账号（运行时判定，不级联写库）。
	disabledAccount := fairNewAccount(t, f.store, f.site.ID, "fair-disabled-account")
	add(disabledAccount, "disabled-account", 1, 0, now.Add(-time.Minute), active, "")
	if err := f.store.SetAccountEnabled(f.ctx, disabledAccount, false); err != nil {
		t.Fatalf("disable fair account: %v", err)
	}

	// 停用站点。
	disabledSite, err := f.store.CreateSite(f.ctx, domain.Site{
		Name: "fair-disabled-site", Platform: domain.PlatformSub2API,
		BaseURL: "https://disabled.example.com", Enabled: true,
	})
	if err != nil {
		t.Fatalf("create disabled site: %v", err)
	}
	disabledSiteAccount := fairNewAccount(t, f.store, disabledSite.ID, "fair-disabled-site-account")
	add(disabledSiteAccount, "disabled-site", 1, 0, now.Add(-time.Minute), active, "")
	if err := f.store.SetSiteEnabled(f.ctx, disabledSite.ID, false); err != nil {
		t.Fatalf("disable fair site: %v", err)
	}

	// 非 sub2api 站点不参与账单任务。
	otherPlatformSite, err := f.store.CreateSite(f.ctx, domain.Site{
		Name: "fair-newapi-site", Platform: domain.PlatformNewAPI,
		BaseURL: "https://newapi.example.com", Enabled: true,
	})
	if err != nil {
		t.Fatalf("create new-api site: %v", err)
	}
	otherPlatformAccount := fairNewAccount(t, f.store, otherPlatformSite.ID, "fair-newapi-account")
	add(otherPlatformAccount, "newapi-site", 1, 0, now.Add(-time.Minute), active, "")

	wantSet := map[string]bool{}
	for _, model := range []string{"eligible-pending", "eligible-active", "eligible-prevday-pending", "eligible-in-progress-expired"} {
		wantSet[fmt.Sprintf("%d/%s/%s", f.account.ID, model, fairDay)] = true
	}

	old, err := f.store.DueBillingTasks(f.ctx, now, 100)
	if err != nil {
		t.Fatalf("legacy due: %v", err)
	}
	fair, err := f.store.DueBillingTasksFair(f.ctx, now, 100)
	if err != nil {
		t.Fatalf("fair due: %v", err)
	}
	if !reflect.DeepEqual(fairTaskSet(old), wantSet) {
		t.Fatalf("legacy eligibility set = %v, want %v", fairTaskSet(old), wantSet)
	}
	if !reflect.DeepEqual(fairTaskSet(fair), wantSet) {
		t.Fatalf("fair eligibility set = %v, want %v", fairTaskSet(fair), wantSet)
	}
	// 无门生效时，公平查询与旧查询的集合相同；排序由 next_at 决定。
	for i := 1; i < len(fair); i++ {
		if fair[i].NextAt.Before(fair[i-1].NextAt) {
			t.Fatalf("fair result not sorted by next_at: %v", fairModels(fair))
		}
	}

	// 管理代次不一致的旧任务仍应被选出（由 worker 识别 ErrManagementChanged 后跳过整个账号，
	// 再由下一轮 Reserve 拒绝），不能静默从查询中消失。
	if _, err := f.store.db.ExecContext(f.ctx, `UPDATE accounts SET management_epoch=management_epoch+1 WHERE id=?`, f.account.ID); err != nil {
		t.Fatalf("bump fair account epoch: %v", err)
	}
	stale, err := f.store.DueBillingTasksFair(f.ctx, now, 100)
	if err != nil {
		t.Fatalf("fair due stale epoch: %v", err)
	}
	if !reflect.DeepEqual(fairTaskSet(stale), wantSet) {
		t.Fatalf("stale-epoch tasks must remain selectable for worker: %v, want %v", fairTaskSet(stale), wantSet)
	}
	if len(stale) == 0 || stale[0].AccountEpoch != 0 {
		t.Fatalf("stale task must carry its old account epoch (0) for worker check: %+v", stale)
	}
}
