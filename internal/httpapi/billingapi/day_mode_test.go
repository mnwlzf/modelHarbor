package billingapi

import (
	"encoding/json"
	"fmt"
	"net/http"
	"testing"
	"time"

	"modelharbor/internal/domain"
	"modelharbor/internal/persistence"
)

// FR-BILL-012/038/046 / DEC-061：账号日模式下管理 API 只暴露 "*" 账号日作用域，
// 手动修复按 model="*" 定位 billing_day_tasks，不改旧模型级任务。
func TestBillingAPIAccountDayMode(t *testing.T) {
	old := persistence.BillingDayTasksEnabled()
	t.Cleanup(func() { persistence.SetBillingDayTasksEnabled(old) })
	persistence.SetBillingDayTasksEnabled(true)

	f := newAPIFixture(t)
	f.exec(`INSERT INTO billing_day_tasks(account_id,day,page,page_size,total,head_time,head_id,scan_count,next_at,last_at,last_error,approximate,active_until,cursor_version)
		VALUES(?,?,2,20,10,'',3,1,?,?,'',0,'',1)`,
		f.accountID, f.today, persistence.FormatTime(f.now.Add(10*time.Minute)), persistence.FormatTime(f.now.Add(-5*time.Minute)))
	mux := f.mount(true)

	rec := f.do(mux, http.MethodGet, "/api/v1/admin/billing-sync", "")
	if rec.Code != http.StatusOK {
		t.Fatalf("GET /billing-sync status = %d; body: %s", rec.Code, rec.Body.String())
	}
	var sync domain.BillingSync
	if err := json.Unmarshal(rec.Body.Bytes(), &sync); err != nil {
		t.Fatalf("decode billing-sync: %v", err)
	}
	if len(sync.Scopes) != 1 || sync.Scopes[0].Model != domain.BillingAllModelsLabel ||
		sync.Scopes[0].Page != 2 || sync.Scopes[0].Day != f.today {
		t.Fatalf("billing-sync scopes = %+v, want one account-day '*' scope", sync.Scopes)
	}

	rec = f.do(mux, http.MethodGet, "/api/v1/admin/billing/backfill-detail", "")
	if rec.Code != http.StatusOK {
		t.Fatalf("GET /billing/backfill-detail status = %d; body: %s", rec.Code, rec.Body.String())
	}
	var detail domain.BillingBackfillDetail
	if err := json.Unmarshal(rec.Body.Bytes(), &detail); err != nil {
		t.Fatalf("decode backfill-detail: %v", err)
	}
	if len(detail.Scopes) != 1 || detail.Scopes[0].Model != domain.BillingAllModelsLabel ||
		detail.Scopes[0].TaskModel != domain.BillingAllModelsLabel {
		t.Fatalf("backfill scopes = %+v, want model/taskModel '*'", detail.Scopes)
	}

	body := fmt.Sprintf(`{"accountId":%d,"model":"*","day":%q,"action":"restart_round","expectedCursorVersion":1}`,
		f.accountID, f.today)
	rec = f.do(mux, http.MethodPost, "/api/v1/admin/billing/tasks/repair", body)
	if rec.Code != http.StatusOK {
		t.Fatalf("POST /billing/tasks/repair status = %d; body: %s", rec.Code, rec.Body.String())
	}
	var page, version int
	if err := f.raw.QueryRow(`SELECT page, cursor_version FROM billing_day_tasks WHERE account_id=? AND day=?`,
		f.accountID, f.today).Scan(&page, &version); err != nil {
		t.Fatalf("read day task after repair: %v", err)
	}
	if page != 1 || version != 2 {
		t.Fatalf("day task page/version = %d/%d, want 1/2", page, version)
	}
	if err := f.raw.QueryRow(`SELECT page FROM billing_tasks WHERE account_id=? AND model='deepseek-v4-pro' AND day=?`,
		f.accountID, f.today).Scan(&page); err != nil {
		t.Fatalf("read legacy task: %v", err)
	}
	if page != 2 {
		t.Fatalf("legacy billing_tasks page = %d, want 2 (must not be touched)", page)
	}
}
