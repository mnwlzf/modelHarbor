package billing

import (
	"errors"
	"fmt"
	"io"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync"
	"sync/atomic"
	"testing"
	"time"

	"modelharbor/internal/domain"
	"modelharbor/internal/persistence"
)

// 账号日任务（v5）worker 契约测试：FR-BILL-001/002/003；DEC-061。

func TestWorkerDayTaskEndToEndOmitsModel(t *testing.T) {
	oldDays := persistence.BillingDayTasksEnabled()
	t.Cleanup(func() { persistence.SetBillingDayTasksEnabled(oldDays) })
	opts := testWorkerOptions()
	opts.DayTasks = true
	h := newWorkerHarness(t, opts)
	now := h.clock.Now()
	started := now.Add(-2 * time.Minute)
	reqA := h.addAttempt(t, started, true, 200, "day-a", "Model-A")
	reqB := h.addAttempt(t, started, true, 200, "day-b", "Model-B")

	var hits atomic.Int64
	var mu sync.Mutex
	var query map[string][]string
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		hits.Add(1)
		mu.Lock()
		query = r.URL.Query()
		mu.Unlock()
		w.Header().Set("Content-Type", "application/json")
		_, _ = io.WriteString(w, usagePage([]string{
			usageItem(12, "day-b", "MODEL-B", started),
			usageItem(11, "day-a", "Model-A", started.Add(-time.Second)),
		}, 2))
	}))
	t.Cleanup(srv.Close)
	h.setBaseURL(t, srv.URL)

	h.runOnce(t)

	mu.Lock()
	captured := query
	mu.Unlock()
	if hits.Load() != 1 {
		t.Fatalf("upstream hits = %d, want 1 head page", hits.Load())
	}
	if values, ok := captured["model"]; ok {
		t.Fatalf("account-day usage query must omit model, got %v", values)
	}
	if got := captured["page_size"]; len(got) != 1 || got[0] != "50" {
		t.Fatalf("page_size = %v, want [50] (never large page)", got)
	}
	for _, req := range []int64{reqA, reqB} {
		p, err := h.store.GetBillingPending(h.ctx, req, 1)
		if err != nil {
			t.Fatalf("get pending %d: %v", req, err)
		}
		if p.Status != domain.BillingStatusMatched {
			t.Fatalf("pending %d status = %q, want matched", req, p.Status)
		}
	}
	task, err := h.store.GetBillingDayTask(h.ctx, h.account.ID, persistence.BillingDay(started))
	if err != nil {
		t.Fatalf("get day task: %v", err)
	}
	if _, err := h.store.GetBillingTask(h.ctx, h.account.ID, "Model-A", persistence.BillingDay(started)); !errors.Is(err, persistence.ErrNotFound) {
		t.Fatalf("legacy model task err = %v, want ErrNotFound (account-day mode)", err)
	}
	if task.Page != 1 || task.ScanCount != 0 {
		t.Fatalf("head-only match changed deep cursor: page=%d scan=%d", task.Page, task.ScanCount)
	}
}

// 突发流量把目标推到第 3 页：头部窗口 H>=3 仍能命中；查询全程不带 model。
func TestWorkerHeadProbeReachesPageThree(t *testing.T) {
	oldDays := persistence.BillingDayTasksEnabled()
	t.Cleanup(func() { persistence.SetBillingDayTasksEnabled(oldDays) })
	opts := testWorkerOptions()
	opts.DayTasks = true
	opts.HeadMaxPages = 4
	h := newWorkerHarness(t, opts)
	now := h.clock.Now()
	started := now.Add(-5 * time.Minute)
	if err := h.store.SetBillingOptions(h.ctx, h.account.ID, 20); err != nil {
		t.Fatalf("set page size: %v", err)
	}
	req := h.addAttempt(t, started, true, 200, "deep-target", "Model-A")
	if err := h.store.SeedBillingPending(h.ctx, now); err != nil {
		t.Fatalf("seed: %v", err)
	}
	// 突发 42 条比目标更新的 usage 把目标推到第 3 页；queued_at 为播种时刻，
	// 目标行 created_at 仍在其 5 分钟余量内，因此头部窗口必须继续翻到第 3 页。
	const total = 44
	items := make([]string, 0, total)
	for j := 0; j < total; j++ {
		id := int64(200 - j)
		at := started.Add(time.Duration(42-j) * 5 * time.Second)
		if j > 42 {
			at = started.Add(-time.Minute)
		}
		clientID := fmt.Sprintf("filler-%d", j)
		if j == 42 {
			clientID = "deep-target"
		}
		items = append(items, usageItem(id, clientID, "Model-A", at))
	}
	var pages atomic.Int64
	var mu sync.Mutex
	var models []string
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		pages.Add(1)
		q := r.URL.Query()
		mu.Lock()
		models = append(models, q.Get("model"))
		mu.Unlock()
		pageNo := 1
		if raw := q.Get("page"); raw != "" {
			_, _ = fmt.Sscanf(raw, "%d", &pageNo)
		}
		lo := (pageNo - 1) * 20
		hi := lo + 20
		if hi > len(items) {
			hi = len(items)
		}
		var pageItems []string
		if lo < len(items) {
			pageItems = items[lo:hi]
		}
		w.Header().Set("Content-Type", "application/json")
		_, _ = io.WriteString(w, fmt.Sprintf(
			`{"code":0,"data":{"items":[%s],"total":%d,"page":%d,"page_size":20}}`,
			strings.Join(pageItems, ","), total, pageNo))
	}))
	t.Cleanup(srv.Close)
	h.setBaseURL(t, srv.URL)

	h.runOnce(t)

	if pages.Load() < 3 {
		t.Fatalf("head probe pages = %d, want at least 3 to reach deep target", pages.Load())
	}
	mu.Lock()
	seenModels := append([]string(nil), models...)
	mu.Unlock()
	for _, m := range seenModels {
		if m != "" {
			t.Fatalf("head probe sent model=%q; account-day queries must omit model", m)
		}
	}
	p, err := h.store.GetBillingPending(h.ctx, req, 1)
	if err != nil {
		t.Fatalf("get pending: %v", err)
	}
	if p.Status != domain.BillingStatusMatched {
		t.Fatalf("deep target status = %q, want matched via head window", p.Status)
	}
	task, err := h.store.GetBillingDayTask(h.ctx, h.account.ID, persistence.BillingDay(started))
	if err != nil {
		t.Fatalf("get day task: %v", err)
	}
	if task.Page != 1 || task.CursorVersion != 1 {
		t.Fatalf("head probe changed deep cursor: page=%d version=%d", task.Page, task.CursorVersion)
	}
}

// invalid_pagination 短重试：严格读 3 次仍不一致时才宽松降级为近似页；每次读取都计预算。
func TestWorkerDeepPaginationRetryFallsBackToApproximate(t *testing.T) {
	oldDays := persistence.BillingDayTasksEnabled()
	t.Cleanup(func() { persistence.SetBillingDayTasksEnabled(oldDays) })
	opts := testWorkerOptions()
	opts.DayTasks = true
	h := newWorkerHarness(t, opts)
	now := h.clock.Now()
	started := now.Add(-2 * time.Minute)
	req := h.addAttempt(t, started, true, 200, "retry-target", "Model-A")
	if err := h.store.SeedBillingPending(h.ctx, now); err != nil {
		t.Fatalf("seed: %v", err)
	}
	day := persistence.BillingDay(started)
	// 跳过头部探测，直接验证深扫的分页短重试/降级路径。
	initial, err := h.store.GetBillingDayTask(h.ctx, h.account.ID, day)
	if err != nil {
		t.Fatal(err)
	}
	if err := h.store.MarkBillingDayRead(h.ctx, initial, now, true); err != nil {
		t.Fatalf("mark head exhausted: %v", err)
	}
	var hits atomic.Int64
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		hits.Add(1)
		w.Header().Set("Content-Type", "application/json")
		// total=1 但返回 2 条：严格几何非法，行级全部合法（并严格倒序）。
		_, _ = io.WriteString(w, fmt.Sprintf(
			`{"code":0,"data":{"items":[%s,%s],"total":1,"page":1,"page_size":50}}`,
			usageItem(31, "retry-target", "Model-A", started),
			usageItem(30, "other-row", "Model-B", started.Add(-time.Second))))
	}))
	t.Cleanup(srv.Close)
	h.setBaseURL(t, srv.URL)

	h.runOnce(t)

	if hits.Load() != 4 {
		t.Fatalf("upstream hits = %d, want 4 (3 strict attempts + 1 lenient fallback)", hits.Load())
	}
	p, err := h.store.GetBillingPending(h.ctx, req, 1)
	if err != nil {
		t.Fatalf("get pending: %v", err)
	}
	if p.Status != domain.BillingStatusMatched {
		t.Fatalf("pending status = %q, want matched", p.Status)
	}
	reads, err := h.store.BillingReadCount(h.ctx, h.account.ID, "", now.Add(-time.Hour))
	if err != nil {
		t.Fatalf("count billing reads: %v", err)
	}
	if reads != 4 {
		t.Fatalf("billing_reads = %d, want 4 (every retry counted)", reads)
	}
	task, err := h.store.GetBillingDayTask(h.ctx, h.account.ID, day)
	if err != nil {
		t.Fatalf("get day task: %v", err)
	}
	if !task.Approximate || task.ScanCount != 1 || task.Page != 1 || task.LastError != "" {
		t.Fatalf("task after approximate fallback = %+v, want approximate complete round", task)
	}
}

// 当前业务日 pending 清零后，空闲账号日按间隔执行一次 page 1 安全探测并刷新 last_at。
func TestWorkerCurrentDaySafetyProbe(t *testing.T) {
	oldDays := persistence.BillingDayTasksEnabled()
	t.Cleanup(func() { persistence.SetBillingDayTasksEnabled(oldDays) })
	opts := testWorkerOptions()
	opts.DayTasks = true
	opts.DaySafetyInterval = 5 * time.Minute
	h := newWorkerHarness(t, opts)
	now := h.clock.Now()
	started := now.Add(-2 * time.Minute)
	req := h.addAttempt(t, started, true, 200, "safety-target", "Model-A")
	day := persistence.BillingDay(started)
	if err := h.store.SeedBillingPending(h.ctx, now); err != nil {
		t.Fatalf("seed: %v", err)
	}
	task, err := h.store.GetBillingDayTask(h.ctx, h.account.ID, day)
	if err != nil {
		t.Fatalf("get day task: %v", err)
	}
	// 用一个头部匹配把 pending 清空，然后不保留任何待回写/探测。
	if _, err := h.store.ApplyBillingHeadPage(h.ctx, task, []domain.Sub2APIUsageRecord{{
		ID: 41, RequestID: "client:safety-target", Model: "Model-A",
		CreatedAt: started.UTC().Format(time.RFC3339Nano),
	}}, now); err != nil {
		t.Fatalf("match pending: %v", err)
	}
	p, err := h.store.GetBillingPending(h.ctx, req, 1)
	if err != nil || p.Status != domain.BillingStatusMatched {
		t.Fatalf("pending after head match = %+v, %v; want matched", p, err)
	}
	if err := h.store.MarkBillingDayRead(h.ctx, task, now.Add(-time.Hour), false); err != nil {
		t.Fatalf("age last read: %v", err)
	}
	var hits atomic.Int64
	var mu sync.Mutex
	var query map[string][]string
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		hits.Add(1)
		mu.Lock()
		query = r.URL.Query()
		mu.Unlock()
		w.Header().Set("Content-Type", "application/json")
		_, _ = io.WriteString(w, usagePage(nil, 0))
	}))
	t.Cleanup(srv.Close)
	h.setBaseURL(t, srv.URL)

	h.runOnce(t)

	if hits.Load() != 1 {
		t.Fatalf("upstream hits = %d, want 1 current-day safety page", hits.Load())
	}
	mu.Lock()
	captured := query
	mu.Unlock()
	if len(captured["model"]) != 0 {
		t.Fatalf("safety probe must omit model, got %v", captured["model"])
	}
	if got := captured["page"]; len(got) != 1 || got[0] != "1" {
		t.Fatalf("safety probe page = %v, want [1]", got)
	}
	task, err = h.store.GetBillingDayTask(h.ctx, h.account.ID, day)
	if err != nil {
		t.Fatalf("get day task after safety: %v", err)
	}
	if task.LastAt.IsZero() || task.LastAt.Before(now.Add(-time.Minute)) {
		t.Fatalf("safety probe did not refresh last_at: %v", task.LastAt)
	}
	if task.Page != 1 || task.ScanCount != 0 {
		t.Fatalf("safety probe changed cursor: page=%d scan=%d", task.Page, task.ScanCount)
	}
}
