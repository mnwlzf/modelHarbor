package standardapi

import (
	"encoding/json"
	"io"
	"log/slog"
	"net/http"
	"net/http/httptest"
	"path/filepath"
	"testing"
	"time"

	"modelharbor/internal/bizclock"
	"modelharbor/internal/modelsdev"
	"modelharbor/internal/persistence"
)

func newTestAPI(t *testing.T, withWorker bool) (*http.ServeMux, *persistence.Store) {
	t.Helper()
	store, err := persistence.Open(filepath.Join(t.TempDir(), "standardapi.db"))
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = store.Close() })
	mux := http.NewServeMux()
	deps := Deps{Store: store, Clock: bizclock.New(time.UTC), Logger: slog.New(slog.NewTextHandler(io.Discard, nil))}
	if withWorker {
		payload := `{"openai":{"id":"openai","models":{"m":{"id":"m","name":"Model M","canonical_model_id":"openai/m","cost":{"input":2,"output":10,"cache_read":0.1,"cache_write":2.5}}}}}`
		srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) { _, _ = w.Write([]byte(payload)) }))
		t.Cleanup(srv.Close)
		deps.Worker = modelsdev.NewWorker(store, deps.Logger, modelsdev.Options{URL: srv.URL, Timeout: time.Second})
	}
	Mount(mux, deps)
	return mux, store
}

func doJSON(t *testing.T, mux http.Handler, method, target string) *httptest.ResponseRecorder {
	t.Helper()
	rec := httptest.NewRecorder()
	mux.ServeHTTP(rec, httptest.NewRequest(method, target, nil))
	return rec
}

func TestStatusSyncAndValidation(t *testing.T) {
	mux, _ := newTestAPI(t, true)
	rec := doJSON(t, mux, http.MethodGet, "/api/v1/admin/pricing/standards")
	if rec.Code != http.StatusOK {
		t.Fatalf("GET standards status=%d body=%s", rec.Code, rec.Body.String())
	}
	var before struct {
		State persistence.ModelsDevSyncState   `json:"state"`
		Items []persistence.ModelStandardPrice `json:"items"`
	}
	if err := json.Unmarshal(rec.Body.Bytes(), &before); err != nil {
		t.Fatal(err)
	}
	if before.State.LastSuccessAt != "" || len(before.Items) != 0 {
		t.Fatalf("unsynced state wrong: %+v", before)
	}

	rec = doJSON(t, mux, http.MethodPost, "/api/v1/admin/pricing/standards/sync")
	if rec.Code != http.StatusOK {
		t.Fatalf("POST sync status=%d body=%s", rec.Code, rec.Body.String())
	}
	var state persistence.ModelsDevSyncState
	if err := json.Unmarshal(rec.Body.Bytes(), &state); err != nil {
		t.Fatal(err)
	}
	if state.LastHTTPStatus != 200 || state.StandardCount != 1 || state.AliasCount == 0 || state.LastSuccessAt == "" {
		t.Fatalf("synced state wrong: %+v", state)
	}

	rec = doJSON(t, mux, http.MethodGet, "/api/v1/admin/pricing/standards")
	var after struct {
		State persistence.ModelsDevSyncState   `json:"state"`
		Items []persistence.ModelStandardPrice `json:"items"`
	}
	_ = json.Unmarshal(rec.Body.Bytes(), &after)
	if len(after.Items) != 1 || after.Items[0].CanonicalID != "openai/m" || after.Items[0].InputUSD == nil || *after.Items[0].InputUSD != "2" {
		t.Fatalf("items wrong: %+v", after.Items)
	}

	// 非法日期由报表口径拒绝；读取标准价锚点本身绝不触发同步。
	rec = doJSON(t, mux, http.MethodGet, "/api/v1/admin/pricing/standard-check?start=bad&end=2026-12-21")
	if rec.Code != http.StatusBadRequest {
		t.Fatalf("invalid report range should be 400, got %d body=%s", rec.Code, rec.Body.String())
	}
	// 有效窗口但库内没有请求/账单：返回空 rows、零汇总，不报错且不伪造数值。
	rec = doJSON(t, mux, http.MethodGet, "/api/v1/admin/pricing/standard-check?start=2026-12-20&end=2026-12-21")
	if rec.Code != http.StatusOK {
		t.Fatalf("empty report check status=%d body=%s", rec.Code, rec.Body.String())
	}
	var report modelsdev.BenchmarkReport
	if err := json.Unmarshal(rec.Body.Bytes(), &report); err != nil {
		t.Fatalf("decode benchmark: %v body=%s", err, rec.Body.String())
	}
	if len(report.Rows) != 0 || report.Summary.Rows != 0 || report.Summary.InvertedRows != 0 || report.Basis.Provider != "models.dev" || !report.Source.Synced {
		t.Fatalf("unexpected empty benchmark: %+v", report)
	}
}

func TestManualSyncWithoutWorker(t *testing.T) {
	mux, _ := newTestAPI(t, false)
	rec := doJSON(t, mux, http.MethodPost, "/api/v1/admin/pricing/standards/sync")
	if rec.Code != http.StatusServiceUnavailable || !stringsContains(rec.Body.String(), "modelsdev_sync_unavailable") {
		t.Fatalf("want 503 unavailable, got %d body=%s", rec.Code, rec.Body.String())
	}
}

func stringsContains(s, sub string) bool {
	for i := 0; i+len(sub) <= len(s); i++ {
		if s[i:i+len(sub)] == sub {
			return true
		}
	}
	return false
}
