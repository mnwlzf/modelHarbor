package keymappingapi

import (
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"path/filepath"
	"strconv"
	"strings"
	"testing"
	"time"

	"modelharbor/internal/bizclock"
	"modelharbor/internal/domain"
	"modelharbor/internal/httpapi/httpx"
	"modelharbor/internal/persistence"
)

type mappingAPIFixture struct {
	t    *testing.T
	ctx  context.Context
	mux  *http.ServeMux
	key1 domain.KeyPolicy
	key2 domain.KeyPolicy
}

func newMappingAPIFixture(t *testing.T) *mappingAPIFixture {
	t.Helper()
	store, err := persistence.Open(filepath.Join(t.TempDir(), "api.db"))
	if err != nil {
		t.Fatalf("open store: %v", err)
	}
	t.Cleanup(func() { _ = store.Close() })
	ctx := context.Background()
	now := time.Now().UTC()
	valid := now.Add(24 * time.Hour)
	site, err := store.CreateSite(ctx, domain.Site{Name: "api-site", Platform: domain.PlatformSub2API, BaseURL: "http://127.0.0.1:1", Enabled: true})
	if err != nil {
		t.Fatal(err)
	}
	account, err := store.CreateAccount(ctx, domain.Account{SiteID: site.ID, Name: "api-account", Credential: "enc", Enabled: true})
	if err != nil {
		t.Fatal(err)
	}
	token, err := store.CreateToken(ctx, domain.UpstreamToken{AccountID: account.ID, Name: "api-token", Credential: "enc", Enabled: true})
	if err != nil {
		t.Fatal(err)
	}
	rate := 0.10
	if err := store.PutTokenSettings(ctx, token.ID, domain.TokenGatewaySettings{BillingMode: domain.BillingBalance, BillingValidUntil: &valid, EffectiveRate: &rate}); err != nil {
		t.Fatal(err)
	}
	for _, name := range []string{"gpt-target-a", "gpt-target-b"} {
		route, err := store.CreateRoute(ctx, name, domain.StrategyPriority)
		if err != nil {
			t.Fatal(err)
		}
		if _, err := store.UpsertChannel(ctx, route.ID, token.ID, "Upstream-"+name, 0); err != nil {
			t.Fatal(err)
		}
	}
	maxRate := 0.14
	key1, err := store.CreateKey(ctx, domain.KeyPolicy{Name: "API Key Alpha", Prefix: "sk-alpha…", Enabled: true, Scope: &domain.ModelScope{Mode: "allow", Allow: []string{"gpt-*"}}, MaxRate: &maxRate}, "api-hash-1", "cipher")
	if err != nil {
		t.Fatal(err)
	}
	key2, err := store.CreateKey(ctx, domain.KeyPolicy{Name: "API Key Beta", Prefix: "sk-beta…", Enabled: true, Scope: &domain.ModelScope{Mode: "all"}}, "api-hash-2", "cipher")
	if err != nil {
		t.Fatal(err)
	}
	for i := 0; i < 6; i++ {
		if _, err := store.CreateKey(ctx, domain.KeyPolicy{Name: "API extra key " + string(rune('a'+i)), Enabled: true, Scope: &domain.ModelScope{Mode: "all"}}, "api-extra-"+string(rune('a'+i)), "cipher"); err != nil {
			t.Fatal(err)
		}
	}
	for i := 0; i < 3; i++ {
		if _, err := store.CreateRequest(ctx, domain.RequestRecord{
			KeyID: key1.ID, StartedAt: now.Add(time.Duration(i) * time.Second), Status: domain.RequestSucceeded,
			Data: domain.RequestData{Model: "gpt-request", RequestedModel: "gpt-request", Protocol: domain.ProtocolResponses},
		}); err != nil {
			t.Fatal(err)
		}
	}
	mux := http.NewServeMux()
	Mount(mux, Deps{Store: store, Clock: bizclock.New(time.UTC)})
	return &mappingAPIFixture{t: t, ctx: ctx, mux: mux, key1: key1, key2: key2}
}

func (f *mappingAPIFixture) do(method, path, body string) *httptest.ResponseRecorder {
	f.t.Helper()
	var req *http.Request
	if body == "" {
		req = httptest.NewRequest(method, path, nil)
	} else {
		req = httptest.NewRequest(method, path, strings.NewReader(body))
		req.Header.Set("Content-Type", "application/json")
	}
	rec := httptest.NewRecorder()
	f.mux.ServeHTTP(rec, req)
	return rec
}

func wantError(t *testing.T, rec *httptest.ResponseRecorder, status int, code string) {
	t.Helper()
	if rec.Code != status {
		t.Fatalf("status=%d want %d body=%s", rec.Code, status, rec.Body.String())
	}
	var env httpx.ErrorEnvelope
	if err := json.Unmarshal(rec.Body.Bytes(), &env); err != nil {
		t.Fatalf("decode error envelope: %v body=%s", err, rec.Body.String())
	}
	if env.Error.Code != code {
		t.Fatalf("error code=%q want %q body=%s", env.Error.Code, code, rec.Body.String())
	}
	if rec.Header().Get("Cache-Control") != "no-store" {
		t.Fatalf("error response must be no-store, got %q", rec.Header().Get("Cache-Control"))
	}
}

func TestKeyMappingAPICRUDAndErrors(t *testing.T) {
	f := newMappingAPIFixture(t)
	base := "/api/v1/admin/key-model-mappings"
	// 严格解码：未知字段/空 body → invalid_json。
	wantError(t, f.do(http.MethodPost, base, `{"keyId":1,"sourceModel":"gpt-x","targetModel":"gpt-target-a","unknown":true}`), 400, domain.CodeInvalidJSON)
	wantError(t, f.do(http.MethodPost, base, ``), 400, domain.CodeInvalidJSON)
	wantError(t, f.do(http.MethodPost, base, `{"keyId":0,"sourceModel":"gpt-x","targetModel":"gpt-target-a"}`), 400, domain.CodeInvalidKeyModelMapping)
	wantError(t, f.do(http.MethodPost, base, `{"keyId":999999,"sourceModel":"gpt-x","targetModel":"gpt-target-a"}`), 404, domain.CodeKeyNotFound)
	wantError(t, f.do(http.MethodPost, base, `{"keyId":`+itoa(f.key1.ID)+`,"sourceModel":"gpt-*","targetModel":"gpt-target-a"}`), 400, domain.CodeInvalidKeyModelMapping)
	wantError(t, f.do(http.MethodPost, base, `{"keyId":`+itoa(f.key1.ID)+`,"sourceModel":"deepseek-x","targetModel":"gpt-target-a"}`), 400, domain.CodeModelMappingSourceDenied)
	wantError(t, f.do(http.MethodPost, base, `{"keyId":`+itoa(f.key1.ID)+`,"sourceModel":"gpt-x","targetModel":"missing-route"}`), 400, domain.CodeModelMappingTargetUnavailable)
	wantError(t, f.do(http.MethodPost, base, `{"keyId":`+itoa(f.key1.ID)+`,"sourceModel":"gpt-x","targetModel":"gpt-x"}`), 400, domain.CodeInvalidKeyModelMapping)

	rec := f.do(http.MethodPost, base, `{"keyId":`+itoa(f.key1.ID)+`,"sourceModel":" GPT-Alias-One ","targetModel":" GPT-TARGET-A "}`)
	if rec.Code != http.StatusCreated || rec.Header().Get("Cache-Control") != "no-store" {
		t.Fatalf("create status=%d header=%q body=%s", rec.Code, rec.Header().Get("Cache-Control"), rec.Body.String())
	}
	var one domain.KeyModelMapping
	if err := json.Unmarshal(rec.Body.Bytes(), &one); err != nil {
		t.Fatal(err)
	}
	if one.ID == 0 || one.KeyID != f.key1.ID || one.SourceModel != "gpt-alias-one" || one.TargetModel != "gpt-target-a" || one.CreatedAt.IsZero() {
		t.Fatalf("created = %+v", one)
	}
	wantError(t, f.do(http.MethodPost, base, `{"keyId":`+itoa(f.key1.ID)+`,"sourceModel":"GPT-ALIAS-ONE","targetModel":"gpt-target-a"}`), 409, domain.CodeDuplicateKeyModelMapping)
	// 同名在另一把 Key 下允许（独立作用域）。
	rec = f.do(http.MethodPost, base, `{"keyId":`+itoa(f.key2.ID)+`,"sourceModel":"gpt-alias-one","targetModel":"gpt-target-b"}`)
	if rec.Code != http.StatusCreated {
		t.Fatalf("create same source other key =%d %s", rec.Code, rec.Body.String())
	}
	var two domain.KeyModelMapping
	if err := json.Unmarshal(rec.Body.Bytes(), &two); err != nil || two.KeyID != f.key2.ID || two.TargetModel != "gpt-target-b" {
		t.Fatalf("second = %+v err=%v", two, err)
	}
	// PUT 更新目标。
	rec = f.do(http.MethodPut, base+"/"+itoa(one.ID), `{"sourceModel":"gpt-alias-one","targetModel":"gpt-target-b"}`)
	if rec.Code != http.StatusOK {
		t.Fatalf("update =%d %s", rec.Code, rec.Body.String())
	}
	var updated domain.KeyModelMapping
	if err := json.Unmarshal(rec.Body.Bytes(), &updated); err != nil || updated.ID != one.ID || updated.KeyID != f.key1.ID || updated.TargetModel != "gpt-target-b" || !updated.UpdatedAt.After(one.UpdatedAt) {
		t.Fatalf("updated = %+v err=%v", updated, err)
	}
	wantError(t, f.do(http.MethodPut, base+"/"+itoa(one.ID), `{"sourceModel":" gpt-* ","targetModel":"gpt-target-a"}`), 400, domain.CodeInvalidKeyModelMapping)
	wantError(t, f.do(http.MethodPut, base+"/999999", `{"sourceModel":"gpt-other","targetModel":"gpt-target-a"}`), 404, domain.CodeKeyModelMappingNotFound)
	wantError(t, f.do(http.MethodPut, base+"/abc", `{"sourceModel":"gpt-other","targetModel":"gpt-target-a"}`), 400, domain.CodeInvalidID)
	// DELETE 只删指定记录。
	rec = f.do(http.MethodDelete, base+"/"+itoa(one.ID), "")
	if rec.Code != http.StatusOK {
		t.Fatalf("delete =%d %s", rec.Code, rec.Body.String())
	}
	var deleted struct {
		Deleted bool  `json:"deleted"`
		ID      int64 `json:"id"`
	}
	if err := json.Unmarshal(rec.Body.Bytes(), &deleted); err != nil || !deleted.Deleted || deleted.ID != one.ID {
		t.Fatalf("delete body=%s err=%v", rec.Body.String(), err)
	}
	wantError(t, f.do(http.MethodDelete, base+"/"+itoa(one.ID), ""), 404, domain.CodeKeyModelMappingNotFound)
	wantError(t, f.do(http.MethodDelete, base+"/abc", ""), 400, domain.CodeInvalidID)
	// 另一把 Key 的记录未受影响，列表可见。
	rec = f.do(http.MethodGet, base+"?keyId="+itoa(f.key2.ID)+"&page=1&pageSize=10", "")
	if rec.Code != http.StatusOK {
		t.Fatalf("list key2 =%d %s", rec.Code, rec.Body.String())
	}
	var rows rowPageResponse
	if err := json.Unmarshal(rec.Body.Bytes(), &rows); err != nil {
		t.Fatal(err)
	}
	if rows.Key.ID != f.key2.ID || len(rows.Items) != 1 || !rows.Items[0].Mapped || rows.Items[0].MappingID == nil || *rows.Items[0].MappingID != two.ID || rows.Items[0].TargetModel != "gpt-target-b" || rows.Summary.ExplicitMappingCount != 1 {
		t.Fatalf("key2 rows = %+v", rows)
	}
}

func TestKeyMappingAPIPaginationSearchAndTargets(t *testing.T) {
	f := newMappingAPIFixture(t)
	base := "/api/v1/admin/key-model-mappings"
	// 默认 Keys 页大小 6，共 8 把；第二页 2 把；按名称搜索。
	rec := f.do(http.MethodGet, base+"/keys", "")
	if rec.Code != http.StatusOK {
		t.Fatalf("keys =%d %s", rec.Code, rec.Body.String())
	}
	var keys keyPageResponse
	if err := json.Unmarshal(rec.Body.Bytes(), &keys); err != nil {
		t.Fatal(err)
	}
	if keys.Total != 8 || keys.Page != 1 || keys.PageSize != 6 || keys.TotalPages != 2 || len(keys.Items) != 6 || keys.Items[0].Stats.RequestCount != 3 || keys.Items[0].Stats.ModelCount != 1 {
		t.Fatalf("keys page1 = %+v", keys)
	}
	rec = f.do(http.MethodGet, base+"/keys?page=2&pageSize=6", "")
	if err := json.Unmarshal(rec.Body.Bytes(), &keys); err != nil || rec.Code != 200 || keys.Page != 2 || len(keys.Items) != 2 {
		t.Fatalf("keys page2 status=%d page=%+v err=%v", rec.Code, keys, err)
	}
	rec = f.do(http.MethodGet, base+"/keys?q=ALPHA&page=1", "")
	if err := json.Unmarshal(rec.Body.Bytes(), &keys); err != nil || rec.Code != 200 || keys.Total != 1 || len(keys.Items) != 1 || keys.Items[0].ID != f.key1.ID {
		t.Fatalf("keys search status=%d page=%+v err=%v", rec.Code, keys, err)
	}
	wantError(t, f.do(http.MethodGet, base+"/keys?page=0", ""), 400, domain.CodeInvalidPagination)
	wantError(t, f.do(http.MethodGet, base+"/keys?page=abc", ""), 400, domain.CodeInvalidPagination)
	wantError(t, f.do(http.MethodGet, base+"/keys?pageSize=51", ""), 400, domain.CodeInvalidPagination)
	wantError(t, f.do(http.MethodGet, base+"/keys?q="+strings.Repeat("a", 201), ""), 400, domain.CodeInvalidFilter)

	// Rows：默认页大小 10，真实流量行 + 显式新别名；服务端分页字段齐全。
	rec = f.do(http.MethodPost, base, `{"keyId":`+itoa(f.key1.ID)+`,"sourceModel":"gpt-new-alias","targetModel":"gpt-target-a"}`)
	if rec.Code != 201 {
		t.Fatalf("seed alias =%d %s", rec.Code, rec.Body.String())
	}
	rec = f.do(http.MethodGet, base+"?keyId="+itoa(f.key1.ID), "")
	if rec.Code != 200 {
		t.Fatalf("rows =%d %s", rec.Code, rec.Body.String())
	}
	var rows rowPageResponse
	if err := json.Unmarshal(rec.Body.Bytes(), &rows); err != nil {
		t.Fatal(err)
	}
	if rows.Key.ID != f.key1.ID || rows.Total != 2 || rows.Page != 1 || rows.PageSize != 10 || rows.TotalPages != 1 || len(rows.Items) != 2 || rows.Summary.ObservedModelCount != 1 || rows.Summary.ExplicitMappingCount != 1 || rows.Summary.RowCount != 2 {
		t.Fatalf("rows = %+v", rows)
	}
	if rows.Items[0].SourceModel != "gpt-request" || rows.Items[0].Mapped || rows.Items[0].Traffic.Total != 3 || rows.Items[0].Traffic.Succeeded != 3 {
		t.Fatalf("observed row = %+v", rows.Items[0])
	}
	if rows.Items[1].SourceModel != "gpt-new-alias" || !rows.Items[1].Mapped || rows.Items[1].Traffic.Total != 0 || !rows.Items[1].Target.Eligible || rows.Items[1].Target.ActiveChannels != 1 {
		t.Fatalf("new alias row = %+v", rows.Items[1])
	}
	rec = f.do(http.MethodGet, base+"?keyId="+itoa(f.key1.ID)+"&q=target-a&page=1&pageSize=1", "")
	if err := json.Unmarshal(rec.Body.Bytes(), &rows); err != nil || rec.Code != 200 || rows.Total != 1 || rows.PageSize != 1 || rows.Items[0].SourceModel != "gpt-new-alias" || rows.Summary.RowCount != 2 {
		t.Fatalf("rows search status=%d rows=%+v err=%v", rec.Code, rows, err)
	}
	wantError(t, f.do(http.MethodGet, base, ""), 400, domain.CodeInvalidID)
	wantError(t, f.do(http.MethodGet, base+"?keyId=abc", ""), 400, domain.CodeInvalidID)
	wantError(t, f.do(http.MethodGet, base+"?keyId=999999", ""), 404, domain.CodeKeyNotFound)
	wantError(t, f.do(http.MethodGet, base+"?keyId="+itoa(f.key1.ID)+"&pageSize=101", ""), 400, domain.CodeInvalidPagination)
	wantError(t, f.do(http.MethodGet, base+"?keyId="+itoa(f.key1.ID)+"&page=0", ""), 400, domain.CodeInvalidPagination)

	// Targets：真实目录、静态预检、搜索与分页；不可用项保留原因而不混入 eligible。
	rec = f.do(http.MethodGet, base+"/targets?keyId="+itoa(f.key1.ID), "")
	if rec.Code != 200 {
		t.Fatalf("targets =%d %s", rec.Code, rec.Body.String())
	}
	var targets targetPageResponse
	if err := json.Unmarshal(rec.Body.Bytes(), &targets); err != nil {
		t.Fatal(err)
	}
	if targets.Total != 2 || len(targets.Items) != 2 || targets.Items[0].Name != "gpt-target-a" || !targets.Items[0].Eligible || targets.Items[0].ActiveChannels != 1 || targets.Items[0].RatePassChannels != 1 || targets.Items[0].RouteID == nil {
		t.Fatalf("targets = %+v", targets)
	}
	if len(targets.Items[0].UpstreamNames) != 1 || targets.Items[0].UpstreamNames[0] != "Upstream-gpt-target-a" {
		t.Fatalf("target upstream names = %+v", targets.Items[0].UpstreamNames)
	}
	rec = f.do(http.MethodGet, base+"/targets?keyId="+itoa(f.key1.ID)+"&q=target-b&page=1&pageSize=1", "")
	if err := json.Unmarshal(rec.Body.Bytes(), &targets); err != nil || rec.Code != 200 || targets.Total != 1 || targets.PageSize != 1 || targets.Items[0].Name != "gpt-target-b" {
		t.Fatalf("target search status=%d targets=%+v err=%v", rec.Code, targets, err)
	}
	wantError(t, f.do(http.MethodGet, base+"/targets", ""), 400, domain.CodeInvalidID)
	wantError(t, f.do(http.MethodGet, base+"/targets?keyId=999999", ""), 404, domain.CodeKeyNotFound)
	wantError(t, f.do(http.MethodGet, base+"/targets?keyId="+itoa(f.key1.ID)+"&pageSize=101", ""), 400, domain.CodeInvalidPagination)
}

func itoa(n int64) string {
	return strconv.FormatInt(n, 10)
}
