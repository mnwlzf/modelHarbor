package modelsdev

import (
	"context"
	"errors"
	"io"
	"log/slog"
	"net/http"
	"net/http/httptest"
	"path/filepath"
	"sync"
	"testing"
	"time"

	"modelharbor/internal/persistence"
)

func testWorkerStore(t *testing.T) *persistence.Store {
	t.Helper()
	store, err := persistence.Open(filepath.Join(t.TempDir(), "modelsdev.db"))
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = store.Close() })
	return store
}

func TestWorker_SyncETagAndFailureKeepsLastGoodCatalog(t *testing.T) {
	store := testWorkerStore(t)
	var mu sync.Mutex
	mode := "ok"
	requests := 0
	var sawConditional bool
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		mu.Lock()
		defer mu.Unlock()
		requests++
		switch mode {
		case "fail":
			http.Error(w, "secret upstream body must not be persisted", http.StatusInternalServerError)
			return
		case "badjson":
			w.Header().Set("ETag", `"bad"`)
			_, _ = w.Write([]byte(`{broken`))
			return
		}
		w.Header().Set("ETag", `"v1"`)
		if r.Header.Get("If-None-Match") == `"v1"` {
			sawConditional = true
			w.WriteHeader(http.StatusNotModified)
			return
		}
		_, _ = w.Write(catalogFixture())
	}))
	defer srv.Close()
	logger := slog.New(slog.NewTextHandler(io.Discard, nil))
	worker := NewWorker(store, logger, Options{URL: srv.URL, Interval: time.Hour, Timeout: 3 * time.Second})
	ctx := context.Background()

	if err := worker.RunOnce(ctx); err != nil {
		t.Fatal(err)
	}
	state, err := store.GetModelsDevSyncState(ctx)
	if err != nil {
		t.Fatal(err)
	}
	if state.SourceURL != srv.URL || state.ETag != `"v1"` || state.LastHTTPStatus != 200 || state.LastError != "" || state.LastSuccessAt == "" || state.LastNotModified {
		t.Fatalf("unexpected state after first sync: %+v", state)
	}
	if state.StandardCount != 3 || state.CanonicalCount != 5 || state.OfferCount != 11 || state.AliasCount == 0 {
		t.Fatalf("unexpected counts: %+v", state)
	}
	items, err := store.ListModelStandardPrices(ctx)
	if err != nil || len(items) != 3 {
		t.Fatalf("items=%d err=%v", len(items), err)
	}
	if items[0].SourceURL != srv.URL || items[0].FetchedAt == "" || items[0].UpdatedAt == "" {
		t.Fatalf("snapshot provenance not stamped: %+v", items[0])
	}
	got, err := store.FindModelStandardsByAlias(ctx, "my-flash")
	if err != nil || len(got) != 1 || got[0].CanonicalID != "deepseek/flash-1214" {
		t.Fatalf("alias resolution got=%+v err=%v", got, err)
	}
	if bad, err := store.FindModelStandardsByAlias(ctx, "cheap-gpt-x"); err != nil || len(bad) != 1 || *bad[0].InputUSD != "8" {
		t.Fatalf("third-party alias should resolve to official price: %+v err=%v", bad, err)
	}
	firstSuccess := state.LastSuccessAt
	time.Sleep(2 * time.Millisecond)

	// 第二次带 If-None-Match；304 不重写目录，只更新校验状态。
	if err := worker.RunOnce(ctx); err != nil {
		t.Fatal(err)
	}
	state, _ = store.GetModelsDevSyncState(ctx)
	if !sawConditional || state.LastHTTPStatus != 304 || !state.LastNotModified || state.LastError != "" || state.StandardCount != 3 || state.LastSuccessAt == firstSuccess {
		t.Fatalf("304 handling wrong: conditional=%v state=%+v", sawConditional, state)
	}
	itemsAfter304, _ := store.ListModelStandardPrices(ctx)
	if len(itemsAfter304) != 3 || itemsAfter304[0].FetchedAt != items[0].FetchedAt {
		t.Fatal("304 must not replace stored catalog rows")
	}
	lastGoodSuccess := state.LastSuccessAt

	// 500：失败状态落库，但保留上次成功的目录与最后成功时间。
	mu.Lock()
	mode = "fail"
	mu.Unlock()
	err = worker.RunOnce(ctx)
	var syncErr *Error
	if !errors.As(err, &syncErr) || syncErr.Code != "http_status" || syncErr.Status != 500 {
		t.Fatalf("want http_status error, got %v", err)
	}
	state, _ = store.GetModelsDevSyncState(ctx)
	if state.LastHTTPStatus != 500 || state.LastError != "http_status" || state.LastNotModified || state.LastSuccessAt != lastGoodSuccess || state.DurationMS < 0 {
		t.Fatalf("failure state wrong: %+v", state)
	}
	if got, _ := store.ListModelStandardPrices(ctx); len(got) != 3 {
		t.Fatalf("failure cleared catalog: %d", len(got))
	}
	if state.LastError != "http_status" || state.LastError == "secret upstream body must not be persisted" {
		t.Fatal("must persist only stable error code")
	}

	// 损坏 JSON：也不覆盖上次成功目录。
	mu.Lock()
	mode = "badjson"
	mu.Unlock()
	err = worker.RunOnce(ctx)
	if !errors.As(err, &syncErr) || syncErr.Code != "decode_failed" {
		t.Fatalf("want decode_failed, got %v", err)
	}
	if got, _ := store.ListModelStandardPrices(ctx); len(got) != 3 {
		t.Fatal("bad payload cleared prior catalog")
	}
	mu.Lock()
	totalRequests := requests
	mu.Unlock()
	if totalRequests != 4 {
		t.Fatalf("requests=%d want 4", totalRequests)
	}
}

func TestWorker_ResponseSizeLimitAndMissingStore(t *testing.T) {
	store := testWorkerStore(t)
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		_, _ = w.Write(make([]byte, 2048))
	}))
	defer srv.Close()
	worker := NewWorker(store, slog.New(slog.NewTextHandler(io.Discard, nil)), Options{URL: srv.URL, MaxBytes: 128, Timeout: time.Second})
	err := worker.RunOnce(context.Background())
	var syncErr *Error
	if !errors.As(err, &syncErr) || syncErr.Code != "response_too_large" {
		t.Fatalf("want response_too_large, got %v", err)
	}
	if state, _ := store.GetModelsDevSyncState(context.Background()); state.LastError != "response_too_large" || state.LastSuccessAt != "" {
		t.Fatalf("bad state: %+v", state)
	}
	if err := NewWorker(nil, nil, Options{}).RunOnce(context.Background()); err == nil {
		t.Fatal("nil store must fail safely")
	}
}
