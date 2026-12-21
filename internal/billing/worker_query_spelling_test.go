package billing

import (
	"io"
	"net/http"
	"net/http/httptest"
	"sync"
	"testing"
	"time"

	"modelharbor/internal/domain"
	"modelharbor/internal/persistence"
)

// FR-BILL-002/004/006（DEC-032）：上游 usage 的 model 过滤区分大小写。网关实际发往
// 上游的拼写（attempt.data.upstreamModel）必须原样作为查询参数；任务 identity 保留
// 该原始拼写，而 pending/ledger 仍写小写规范键，匹配与报表口径不变。
func TestRunOnceQueriesRawModelSpellingAndMatchesPending(t *testing.T) {
	h := newWorkerHarness(t, testWorkerOptions())
	now := h.clock.Now()
	started := now.Add(-2 * time.Minute)
	clientID := "cid-spelling-exact"
	reqID := h.addAttempt(t, started, true, 200, clientID, "DeepSeek-V4.1-Flash")

	var mu sync.Mutex
	var queries []string
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		model := r.URL.Query().Get("model")
		mu.Lock()
		queries = append(queries, model)
		mu.Unlock()
		w.Header().Set("Content-Type", "application/json")
		// 模拟大小写敏感的上游：只有原始拼写（大写）才能查到 pending 对应行。
		if model != "DeepSeek-V4.1-Flash" {
			_, _ = io.WriteString(w, `{"code":0,"data":{"items":[],"total":0,"page":1,"page_size":50}}`)
			return
		}
		// 严格 (created_at,id) 倒序：同时间先大 id；9102 是孤儿行，用于验证 ledger 小写口径。
		items := []string{
			usageItem(9102, "cid-spelling-orphan", "DeepSeek-V4.1-Flash", started),
			usageItem(9101, clientID, "DeepSeek-V4.1-Flash", started),
		}
		_, _ = io.WriteString(w, usagePage(items, 2))
	}))
	t.Cleanup(srv.Close)
	h.setBaseURL(t, srv.URL)

	h.runOnce(t)

	mu.Lock()
	gotQueries := append([]string(nil), queries...)
	mu.Unlock()
	if len(gotQueries) != 1 || gotQueries[0] != "DeepSeek-V4.1-Flash" {
		t.Fatalf("upstream model queries = %v, want exactly [DeepSeek-V4.1-Flash]", gotQueries)
	}

	p, err := h.store.GetBillingPending(h.ctx, reqID, 1)
	if err != nil {
		t.Fatalf("get pending: %v", err)
	}
	if p.Status != domain.BillingStatusMatched || p.MatchedAt == nil {
		t.Fatalf("pending status = %+v, want matched with matched_at", p)
	}
	if p.Model != "deepseek-v4.1-flash" {
		t.Fatalf("pending model = %q, want lowercase normalized key", p.Model)
	}

	day := persistence.BillingDay(started)
	task, err := h.store.GetBillingTask(h.ctx, h.account.ID, "DeepSeek-V4.1-Flash", day)
	if err != nil {
		t.Fatalf("get raw-spelling task: %v", err)
	}
	if task.Model != "DeepSeek-V4.1-Flash" || task.ScanCount != 1 || task.CheckpointID != 9102 {
		t.Fatalf("task = %+v, want raw model with scan_count=1 and checkpoint=head 9102", task)
	}

	// 账本缓存的小写规范键口径由 persistence 层测试覆盖；这里锁定的端到端结果是：
	// 原始拼写查询成功、pending 匹配成功、任务 identity 保留原始拼写。
}
