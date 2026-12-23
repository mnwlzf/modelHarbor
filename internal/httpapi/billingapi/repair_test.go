package billingapi

import (
	"encoding/json"
	"fmt"
	"net/http"
	"strings"
	"testing"
	"time"

	"modelharbor/internal/domain"
	"modelharbor/internal/persistence"
)

// FR-BILL-046 / FR-UI-036：POST /billing/tasks/repair 的严格请求、两种动作、
// 乐观并发（409）、缺少任务（404）、参数错误（400）与存储失败（500）。
func TestBillingTaskRepairEndpoint(t *testing.T) {
	f := newAPIFixture(t)
	mux := f.mount(true)
	const target = "/api/v1/admin/billing/tasks/repair"
	const model = "deepseek-v4-pro"
	checkpointAt := f.now.Add(-90 * time.Minute)
	nextAt := f.now.Add(30 * time.Minute)
	if _, err := f.raw.Exec(`
		UPDATE billing_tasks SET page=2, total=65, head_time=?, head_id=6020, tail_time=?, tail_id=6001,
			scan_count=7, no_progress_reads=12, lookback=0, approximate=1, last_error='',
			checkpoint_time=?, checkpoint_id=5025, checkpoint_hit=0, checkpoint_missing_reads=2,
			next_at=?, cursor_version=9
		WHERE account_id=? AND model=? AND day=?`,
		persistence.FormatTime(f.now.Add(-40*time.Minute)), persistence.FormatTime(f.now.Add(-35*time.Minute)),
		persistence.FormatTime(checkpointAt), persistence.FormatTime(nextAt),
		f.accountID, model, f.today); err != nil {
		t.Fatalf("arrange stuck task: %v", err)
	}
	readsBefore := f.countTable("billing_reads")
	pendingBefore := f.countTable("billing_pending")
	ledgerBefore := f.countTable("billing_ledger")

	// restart_round：200 + 精确结果字段；保留 checkpoint/scanCount、版本 +1。
	body := fmt.Sprintf(`{"accountId":%d,"model":%q,"day":%q,"action":"restart_round","expectedCursorVersion":9}`,
		f.accountID, model, f.today)
	before := time.Now().UTC().Add(-time.Second)
	rec := f.do(mux, http.MethodPost, target, body)
	after := time.Now().UTC().Add(time.Second)
	if rec.Code != http.StatusOK {
		t.Fatalf("restart_round status = %d; body: %s", rec.Code, rec.Body.String())
	}
	if rec.Header().Get("Cache-Control") != "no-store" {
		t.Fatalf("Cache-Control = %q, want no-store", rec.Header().Get("Cache-Control"))
	}
	var res domain.BillingTaskRepairResult
	if err := json.Unmarshal(rec.Body.Bytes(), &res); err != nil {
		t.Fatalf("decode repair result: %v; body: %s", err, rec.Body.String())
	}
	if res.AccountID != f.accountID || res.Model != model || res.Day != f.today ||
		res.Action != domain.BillingRepairRestartRound || res.PreviousCursorVersion != 9 || res.CursorVersion != 10 ||
		res.Page != 1 || res.Total != -1 || res.ScanCount != 7 || res.CheckpointID != 5025 ||
		!res.Approximate || res.NextAt.Before(before) || res.NextAt.After(after) ||
		res.RepairedAt.Before(before) || res.RepairedAt.After(after) {
		t.Fatalf("restart_round result = %+v", res)
	}
	// 响应字段集合固定（camelCase，不含内部游标列）。
	var rawBody map[string]any
	if err := json.Unmarshal(rec.Body.Bytes(), &rawBody); err != nil {
		t.Fatalf("decode raw result: %v", err)
	}
	assertKeys(t, "repair result", rawBody, []string{
		"accountId", "model", "day", "action", "previousCursorVersion", "cursorVersion",
		"page", "total", "scanCount", "checkpointId", "approximate", "nextAt", "repairedAt",
	})
	var page, total, scanCount int
	var headID, tailID, noProgress, missing, checkpointID, checkpointHit, cursorVersion int64
	var approximate int
	var lastError, checkpointTime string
	if err := f.raw.QueryRow(`
		SELECT page, total, scan_count, head_id, tail_id, no_progress_reads, checkpoint_missing_reads,
		       checkpoint_id, checkpoint_hit, cursor_version, approximate, last_error, checkpoint_time
		FROM billing_tasks WHERE account_id=? AND model=? AND day=?`,
		f.accountID, model, f.today).Scan(&page, &total, &scanCount, &headID, &tailID, &noProgress,
		&missing, &checkpointID, &checkpointHit, &cursorVersion, &approximate, &lastError, &checkpointTime); err != nil {
		t.Fatalf("read repaired task: %v", err)
	}
	if page != 1 || total != -1 || scanCount != 7 || headID != 0 || tailID != 0 || noProgress != 0 ||
		missing != 0 || checkpointID != 5025 || checkpointHit != 0 || cursorVersion != 10 || approximate != 1 ||
		lastError != "" || checkpointTime == "" {
		t.Fatalf("restart_round persisted = page:%d total:%d scan:%d head:%d tail:%d noProg:%d missing:%d cp:%d hit:%d ver:%d approx:%d lastErr:%q cpTime:%q",
			page, total, scanCount, headID, tailID, noProgress, missing, checkpointID, checkpointHit, cursorVersion, approximate, lastError, checkpointTime)
	}

	// clear_checkpoint：版本 10 → 11，清除 checkpoint_time/id，保留 scanCount。
	checkpointAtText := persistence.FormatTime(checkpointAt)
	if checkpointTime != checkpointAtText {
		t.Fatalf("checkpoint_time = %q, want %q", checkpointTime, checkpointAtText)
	}
	body = fmt.Sprintf(`{"accountId":%d,"model":%q,"day":%q,"action":"clear_checkpoint","expectedCursorVersion":10}`,
		f.accountID, model, f.today)
	rec = f.do(mux, http.MethodPost, target, body)
	if rec.Code != http.StatusOK {
		t.Fatalf("clear_checkpoint status = %d; body: %s", rec.Code, rec.Body.String())
	}
	res = domain.BillingTaskRepairResult{}
	if err := json.Unmarshal(rec.Body.Bytes(), &res); err != nil {
		t.Fatalf("decode clear result: %v", err)
	}
	if res.Action != domain.BillingRepairClearCheckpoint || res.PreviousCursorVersion != 10 || res.CursorVersion != 11 ||
		res.ScanCount != 7 || res.CheckpointID != 0 || res.Page != 1 || res.Total != -1 || !res.Approximate {
		t.Fatalf("clear_checkpoint result = %+v", res)
	}
	if err := f.raw.QueryRow(`
		SELECT scan_count, checkpoint_id, checkpoint_time, cursor_version, last_error
		FROM billing_tasks WHERE account_id=? AND model=? AND day=?`,
		f.accountID, model, f.today).Scan(&scanCount, &checkpointID, &checkpointTime, &cursorVersion, &lastError); err != nil {
		t.Fatalf("read cleared task: %v", err)
	}
	if scanCount != 7 || checkpointID != 0 || checkpointTime != "" || cursorVersion != 11 || lastError != "" {
		t.Fatalf("clear_checkpoint persisted = scan:%d cp:%d cpTime:%q ver:%d lastErr:%q",
			scanCount, checkpointID, checkpointTime, cursorVersion, lastError)
	}
	if f.countTable("billing_reads") != readsBefore || f.countTable("billing_pending") != pendingBefore ||
		f.countTable("billing_ledger") != ledgerBefore {
		t.Fatal("repair must not touch billing_reads/billing_pending/billing_ledger")
	}

	// 409：重放旧版本号 / 其它写入已推进游标。
	rec = f.do(mux, http.MethodPost, target, body)
	decodeAPIError(t, rec, http.StatusConflict, domain.CodeBillingCursorConflict)

	// 404：任务不存在；模型大小写必须精确匹配。
	rec = f.do(mux, http.MethodPost, target, fmt.Sprintf(
		`{"accountId":%d,"model":"DeepSeek-V4-Pro","day":%q,"action":"restart_round","expectedCursorVersion":11}`,
		f.accountID, f.today))
	decodeAPIError(t, rec, http.StatusNotFound, domain.CodeBillingTaskNotFound)
	rec = f.do(mux, http.MethodPost, target, fmt.Sprintf(
		`{"accountId":%d,"model":%q,"day":"2026-01-01","action":"restart_round","expectedCursorVersion":11}`,
		f.accountID, model))
	decodeAPIError(t, rec, http.StatusNotFound, domain.CodeBillingTaskNotFound)

	// 400：严格 JSON（未知字段/缺字段/坏语法/多余内容/超大）→ invalid_json。
	for name, bad := range map[string]string{
		"syntax":     `{`,
		"unknown":    strings.Replace(body, `"expectedCursorVersion":10`, `"expectedCursorVersion":11,"extra":1`, 1),
		"trailing":   body + `{}`,
		"wrong type": strings.Replace(body, `"expectedCursorVersion":10`, `"expectedCursorVersion":"11"`, 1),
		"oversize":   fmt.Sprintf(`{"accountId":%d,"model":%q,"day":%q,"action":"restart_round","expectedCursorVersion":11}`, f.accountID, model, f.today) + strings.Repeat(" ", 65<<10),
	} {
		rec = f.do(mux, http.MethodPost, target, bad)
		if rec.Code != http.StatusBadRequest {
			t.Fatalf("%s: status = %d, want 400; body: %s", name, rec.Code, rec.Body.String())
		}
	}
	// 400：语义校验 → invalid_billing_repair（不修改任何任务）。
	valid := fmt.Sprintf(`{"accountId":%d,"model":%q,"day":%q,"action":"restart_round","expectedCursorVersion":11}`,
		f.accountID, model, f.today)
	for name, bad := range map[string]string{
		"empty":             ``,
		"missing account":   strings.Replace(valid, fmt.Sprintf(`"accountId":%d,`, f.accountID), ``, 1),
		"zero account":      strings.Replace(valid, fmt.Sprintf(`"accountId":%d`, f.accountID), `"accountId":0`, 1),
		"empty model":       strings.Replace(valid, fmt.Sprintf(`"model":%q`, model), `"model":""`, 1),
		"invalid day":       strings.Replace(valid, fmt.Sprintf(`"day":%q`, f.today), `"day":"2026-02-30"`, 1),
		"short day":         strings.Replace(valid, fmt.Sprintf(`"day":%q`, f.today), `"day":"2026-2-3"`, 1),
		"unknown action":    strings.Replace(valid, `"action":"restart_round"`, `"action":"drop_everything"`, 1),
		"zero expected":     strings.Replace(valid, `"expectedCursorVersion":11`, `"expectedCursorVersion":0`, 1),
		"negative expected": strings.Replace(valid, `"expectedCursorVersion":11`, `"expectedCursorVersion":-1`, 1),
		"null expected":     strings.Replace(valid, `"expectedCursorVersion":11`, `"expectedCursorVersion":null`, 1),
	} {
		rec = f.do(mux, http.MethodPost, target, bad)
		if name == "empty" {
			// 空体在严格解码阶段被拒：400 invalid_json。
			decodeAPIError(t, rec, http.StatusBadRequest, domain.CodeInvalidJSON)
			continue
		}
		decodeAPIError(t, rec, http.StatusBadRequest, domain.CodeInvalidBillingRepair)
	}
	var finalVersion int64
	if err := f.raw.QueryRow(`SELECT cursor_version FROM billing_tasks WHERE account_id=? AND model=? AND day=?`,
		f.accountID, model, f.today).Scan(&finalVersion); err != nil || finalVersion != 11 {
		t.Fatalf("rejected requests mutated cursor: version=%d err=%v", finalVersion, err)
	}
}

// FR-BILL-046：未初始化或已关闭的存储 → 500 storage_error；GET 不被 POST 路由接受。
func TestBillingTaskRepairStorageFailureAndMethod(t *testing.T) {
	const target = "/api/v1/admin/billing/tasks/repair"
	body := `{"accountId":1,"model":"m","day":"2026-12-22","action":"restart_round","expectedCursorVersion":1}`
	mux := http.NewServeMux()
	Mount(mux, Deps{})
	rec := newAPIFixture(t).do(mux, http.MethodPost, target, body)
	decodeAPIError(t, rec, http.StatusInternalServerError, domain.CodeStorageError)

	f := newAPIFixture(t)
	mux = f.mount(true)
	rec = f.do(mux, http.MethodGet, target, "")
	if rec.Code != http.StatusMethodNotAllowed {
		t.Fatalf("GET repair status = %d, want 405; body: %s", rec.Code, rec.Body.String())
	}
	if err := f.store.Close(); err != nil {
		t.Fatalf("close store: %v", err)
	}
	mux = http.NewServeMux()
	Mount(mux, Deps{Store: f.store, Clock: f.clock, WorkersEnabled: true})
	rec = f.do(mux, http.MethodPost, target, body)
	decodeAPIError(t, rec, http.StatusInternalServerError, domain.CodeStorageError)
}
