package routeapi

import (
	"context"
	"encoding/json"
	"io"
	"log/slog"
	"net/http"
	"net/http/httptest"
	"path/filepath"
	"reflect"
	"strings"
	"testing"
	"time"

	"modelharbor/internal/bizclock"
	"modelharbor/internal/domain"
	"modelharbor/internal/persistence"
	"modelharbor/internal/secure"
)

// model_pool_routing_api_test.go 覆盖 GET /api/v1/admin/model-pool-routing/snapshot 的 HTTP 契约：
// 有数据快照（字段形状/关键计数/证据有效期）、空库、停用 Key 航道与未知不补 0、脱敏、
// 只读（GET 前后数据不变）、错误路径（关库/缺 Store → 500 storage_error，无内部错误原文）、Mount 注册。

const mprAPISnapshotPath = "/api/v1/admin/model-pool-routing/snapshot"

func mprAPIF(v float64) *float64     { return &v }
func mprAPII(v int) *int             { return &v }
func mprAPII64(v int64) *int64       { return &v }
func mprAPIT(v time.Time) *time.Time { return &v }
func mprAPIS(v string) *string       { return &v }

func mprAPIMust(t *testing.T, what string, err error) {
	t.Helper()
	if err != nil {
		t.Fatalf("%s: %v", what, err)
	}
}

func mprAPIEqual(t *testing.T, path string, got, want any) {
	t.Helper()
	if !reflect.DeepEqual(got, want) {
		t.Errorf("%s = %#v, want %#v", path, got, want)
	}
}

type mprAPIFixture struct {
	store       *persistence.Store
	mux         *http.ServeMux
	ctx         context.Context
	now         time.Time
	loc         *time.Location
	siteSpec    domain.Site
	siteEmpty   domain.Site
	account     domain.Account
	tokenDeep   domain.UpstreamToken
	tokenClaude domain.UpstreamToken
	routeDeep   domain.Route
	routeClaude domain.Route
	ch1         int64
	ch2         int64
	ch3         int64
	key         domain.KeyPolicy
	syncedAt    time.Time
	billingEnd  time.Time
}

// newMPRAPIFixture 构造 HTTP 层测试库（真实当前时间附近，证据有效期由 now 判定）：
// 2 站点 / 1 账号（有管理快照）/ 2 上游 Key（1 个停用）/ 2 路由 / 3 航道 / 1 分发 Key / 5 请求 / 5 尝试 / 3 探测 / 2 事件。
func newMPRAPIFixture(t *testing.T) *mprAPIFixture {
	t.Helper()
	dir := t.TempDir()
	vault, err := secure.Open(filepath.Join(dir, "vault"))
	mprAPIMust(t, "open vault", err)
	store, err := persistence.Open(filepath.Join(dir, "harbor.db"))
	mprAPIMust(t, "open store", err)
	store.SetVault(vault)
	t.Cleanup(func() { _ = store.Close() })
	ctx := context.Background()
	loc := time.FixedZone("Asia/Shanghai", 8*3600)
	clock := bizclock.New(loc)
	now := time.Now().UTC().Truncate(time.Second)
	logger := slog.New(slog.NewTextHandler(io.Discard, nil))
	f := &mprAPIFixture{store: store, ctx: ctx, now: now, loc: loc, billingEnd: now.Add(30 * time.Minute), syncedAt: now.Add(-10 * time.Minute)}

	// ----- 站点 / 账号 -----
	f.siteSpec, err = store.CreateSite(ctx, domain.Site{Name: "spec", Platform: domain.PlatformSub2API, BaseURL: "https://upstream-SECRET.example.invalid/v1", Enabled: true})
	mprAPIMust(t, "create spec site", err)
	f.siteEmpty, err = store.CreateSite(ctx, domain.Site{Name: "empty", Platform: domain.PlatformSub2API, BaseURL: "https://empty-SECRET.example.invalid/v1", Enabled: true})
	mprAPIMust(t, "create empty site", err)
	mgmtPlain := "mgmt-SECRET-ACCESS-TOKEN"
	accCipher, err := vault.Encrypt(mgmtPlain)
	mprAPIMust(t, "encrypt account credential", err)
	f.account, err = store.CreateAccount(ctx, domain.Account{SiteID: f.siteSpec.ID, Name: "agent2api", Credential: accCipher, Enabled: true})
	mprAPIMust(t, "create account", err)

	// 真实走一次 SaveManagementSnapshot，让 accounts[].balance 等来自真实管理快照结构。
	_, err = store.SaveManagementSnapshot(ctx, f.account.ID, domain.ManagementSnapshot{
		Profile: domain.ManagementProfile{
			ID: 77, Username: "upstream-user-SECRET", Status: "active",
			Balance: mprAPIF(12.34), FrozenBalance: mprAPIF(0), Concurrency: mprAPII(5), RPMLimit: mprAPII(0),
		},
		Usage: domain.ManagementUsage{
			TodayActualCost: mprAPIF(0.5), TodayOriginalCost: mprAPIF(1.0),
			TodayRequests: mprAPII64(7), TodayTokens: mprAPII64(700), TotalActualCost: mprAPIF(3.21),
		},
	}, mgmtPlain, f.syncedAt)
	mprAPIMust(t, "save management snapshot", err)

	// ----- 上游 Key -----
	deepCipher, err := vault.Encrypt("sk-TOKEN-SECRET-deepseek")
	mprAPIMust(t, "encrypt deepseek token", err)
	claudeCipher, err := vault.Encrypt("sk-TOKEN-SECRET-claude")
	mprAPIMust(t, "encrypt claude token", err)
	f.tokenDeep, err = store.CreateToken(ctx, domain.UpstreamToken{AccountID: f.account.ID, Name: "key-deepseek", Credential: deepCipher, Enabled: true})
	mprAPIMust(t, "create tokenDeep", err)
	f.tokenClaude, err = store.CreateToken(ctx, domain.UpstreamToken{AccountID: f.account.ID, Name: "key-claude", Credential: claudeCipher, Enabled: true})
	mprAPIMust(t, "create tokenClaude", err)
	mprAPIMust(t, "disable tokenClaude", store.SetTokenEnabled(ctx, f.tokenClaude.ID, false))
	mprAPIMust(t, "tokenDeep settings", store.PutTokenSettings(ctx, f.tokenDeep.ID, domain.TokenGatewaySettings{
		BillingMode: domain.BillingBalance, EffectiveRate: mprAPIF(0.05), GroupRate: mprAPIF(0.05), SnapshotRate: mprAPIF(0.04), BillingValidUntil: mprAPIT(f.billingEnd),
	}))
	mprAPIMust(t, "tokenClaude settings", store.PutTokenSettings(ctx, f.tokenClaude.ID, domain.TokenGatewaySettings{
		BillingMode: domain.BillingBalance, EffectiveRate: mprAPIF(0.4), GroupRate: mprAPIF(0.4), SnapshotRate: mprAPIF(0.4), BillingValidUntil: mprAPIT(f.billingEnd),
	}))
	// tokenDeep 两个模型（大小写不同的同一规范名各自保留）；tokenClaude 一个模型。
	_, err = store.ReplaceTokenModels(ctx, f.tokenDeep.ID, []string{"DeepSeek-V4.1-Flash", "deepseek-v4.1-flash"})
	mprAPIMust(t, "tokenDeep catalog", err)
	_, err = store.ReplaceTokenModels(ctx, f.tokenClaude.ID, []string{"claude-haiku"})
	mprAPIMust(t, "tokenClaude catalog", err)

	// ----- 探测证据 -----
	tested1h := now.Add(-1 * time.Hour)
	valid23h := now.Add(23 * time.Hour)
	mprAPIMust(t, "probe deep chat", store.UpsertProbe(ctx, domain.Probe{
		TokenID: f.tokenDeep.ID, Model: "DeepSeek-V4.1-Flash", Protocol: domain.ProtocolChat, Status: domain.ProbePassed,
		TestedAt: mprAPIT(tested1h), ValidUntil: mprAPIT(valid23h), HTTPStatus: 200, FailureClass: "none", Owner: domain.ProbeOwnerActive,
	}))
	// 原始 passed 已过 valid_until → 有效状态 retry（待复验），不计入 passed。
	mprAPIMust(t, "probe deep messages", store.UpsertProbe(ctx, domain.Probe{
		TokenID: f.tokenDeep.ID, Model: "DeepSeek-V4.1-Flash", Protocol: domain.ProtocolMessages, Status: domain.ProbePassed,
		TestedAt: mprAPIT(now.Add(-2 * time.Hour)), ValidUntil: mprAPIT(now.Add(-1 * time.Hour)), HTTPStatus: 200, FailureClass: "none", Owner: domain.ProbeOwnerActive,
	}))
	mprAPIMust(t, "probe claude chat", store.UpsertProbe(ctx, domain.Probe{
		TokenID: f.tokenClaude.ID, Model: "claude-haiku", Protocol: domain.ProtocolChat, Status: domain.ProbePassed,
		TestedAt: mprAPIT(tested1h), ValidUntil: mprAPIT(valid23h), HTTPStatus: 200, FailureClass: "none", Owner: domain.ProbeOwnerActive,
	}))

	// ----- 路由 / 航道 -----
	f.routeDeep, err = store.CreateRoute(ctx, "deepseek-v4.1-flash", domain.StrategyPriority)
	mprAPIMust(t, "create routeDeep", err)
	f.routeClaude, err = store.CreateRoute(ctx, "claude-haiku", domain.StrategyPriority)
	mprAPIMust(t, "create routeClaude", err)
	f.ch1, err = store.UpsertChannel(ctx, f.routeDeep.ID, f.tokenDeep.ID, "DeepSeek-V4.1-Flash", 0)
	mprAPIMust(t, "upsert ch1", err)
	mprAPIMust(t, "ch1 settings", store.UpdateChannelSettings(ctx, f.ch1, domain.ChannelGatewaySettings{
		Protocol: domain.ProtocolChat, Protocols: []string{domain.ProtocolChat, domain.ProtocolMessages},
	}))
	f.ch2, err = store.UpsertChannel(ctx, f.routeDeep.ID, f.tokenDeep.ID, "deepseek-v4.1-flash", 0)
	mprAPIMust(t, "upsert ch2", err)
	mprAPIMust(t, "ch2 settings", store.UpdateChannelSettings(ctx, f.ch2, domain.ChannelGatewaySettings{
		Protocol: domain.ProtocolChat, Protocols: []string{domain.ProtocolChat},
	}))
	f.ch3, err = store.UpsertChannel(ctx, f.routeClaude.ID, f.tokenClaude.ID, "claude-haiku", 0)
	mprAPIMust(t, "upsert ch3", err)
	mprAPIMust(t, "ch3 settings", store.UpdateChannelSettings(ctx, f.ch3, domain.ChannelGatewaySettings{
		Protocol: domain.ProtocolChat, Protocols: []string{domain.ProtocolChat},
	}))

	// ----- 分发 Key -----
	f.key, err = store.CreateKey(ctx, domain.KeyPolicy{
		Name: "downstream-main", Enabled: true, MaxRate: mprAPIF(0.1), Strategy: "stable_first",
		Scope: &domain.ModelScope{Mode: "allow", Allow: []string{"deepseek-*"}}, MaxRPM: 60, MaxInflight: 4,
	}, "hash-SECRET-downstream", "cipher-KEY-SECRET-downstream")
	mprAPIMust(t, "create key", err)

	// ----- 请求 / 尝试 -----
	cand := func(channelID int64, reason string) domain.Candidate {
		return domain.Candidate{ChannelID: channelID, Reason: reason}
	}
	newRequest := func(status string, started time.Time, errorCode string, durationMS int64, prompt, completion *int64, candidates ...domain.Candidate) int64 {
		t.Helper()
		data := domain.RequestData{
			KeyName: "downstream-main", Model: "deepseek-v4.1-flash", Protocol: "chat",
			Decision: domain.Decision{CapturedAt: started, Candidates: candidates}, ErrorCode: errorCode, DurationMS: durationMS,
		}
		if prompt != nil || completion != nil {
			data.Usage = &domain.Usage{PromptTokens: prompt, CompletionTokens: completion}
		}
		id, err := store.CreateRequest(ctx, domain.RequestRecord{
			KeyID: f.key.ID, RouteID: f.routeDeep.ID, StartedAt: started, Status: status, Data: data,
		})
		mprAPIMust(t, "create request", err)
		return id
	}
	addAttempt := func(requestID, channelID, tokenID int64, seq int, status string, durationMS, ttftMS int64, errorCode, errorClass string) {
		t.Helper()
		mprAPIMust(t, "add attempt", store.AddAttempt(ctx, domain.Attempt{
			RequestID: requestID, Sequence: seq, TokenID: tokenID, ChannelID: channelID, Status: status,
			Data: domain.AttemptData{DurationMS: durationMS, TTFTMS: ttftMS, ErrorCode: errorCode, ErrorClass: errorClass},
		}))
	}
	// r1 succeeded：ch1 成功（1000ms / TTFT 200）。
	r1 := newRequest(domain.RequestSucceeded, now.Add(-90*time.Minute), "", 1200, mprAPII64(1000), mprAPII64(50),
		cand(f.ch1, domain.ReasonEligible), cand(f.ch2, domain.ReasonEligible))
	addAttempt(r1, f.ch1, f.tokenDeep.ID, 1, domain.RequestSucceeded, 1000, 200, "", "")
	// r2 succeeded：ch1 成功（1500ms / TTFT 300）。
	r2 := newRequest(domain.RequestSucceeded, now.Add(-30*time.Minute), "", 1800, mprAPII64(2000), mprAPII64(60),
		cand(f.ch1, domain.ReasonEligible), cand(f.ch2, domain.ReasonRateAboveMaximum))
	addAttempt(r2, f.ch1, f.tokenDeep.ID, 1, domain.RequestSucceeded, 1500, 300, "", "")
	// r3 outcome_unknown：ch1 发送后流中断（结果未知）。
	r3 := newRequest(domain.RequestUnknown, now.Add(-10*time.Minute), "upstream_stream_incomplete", 3000, mprAPII64(500), mprAPII64(10),
		cand(f.ch1, domain.ReasonEligible), cand(f.ch2, domain.ReasonEligible))
	addAttempt(r3, f.ch1, f.tokenDeep.ID, 1, domain.RequestUnknown, 2800, 0, "upstream_stream_incomplete", "invalid_response")
	// r4 failed：两次尝试，末次在 ch2（upstream_request_rejected / upstream_rejected）。
	r4 := newRequest(domain.RequestFailed, now.Add(-5*time.Minute), "upstream_request_rejected", 900, nil, nil,
		cand(f.ch1, domain.ReasonEligible), cand(f.ch2, domain.ReasonEligible))
	addAttempt(r4, f.ch1, f.tokenDeep.ID, 1, domain.RequestFailed, 300, 0, "upstream_execution_interrupted", "network")
	addAttempt(r4, f.ch2, f.tokenDeep.ID, 2, domain.RequestFailed, 600, 0, "upstream_request_rejected", "upstream_rejected")
	// r5 running：尚无 attempt 行（attempts 可少于 requests；不得强行配平）。
	_ = newRequest(domain.RequestRunning, now.Add(-1*time.Minute), "", 0, nil, nil,
		cand(f.ch1, domain.ReasonEligible), cand(f.ch2, domain.ReasonEligible))

	// ----- 探测事件（真实写入路径；不访问上游） -----
	_, err = store.AddProbeBillingEvent(ctx, persistence.ProbeBillingEvent{
		TokenID: f.tokenDeep.ID, AccountID: f.account.ID, Model: "DeepSeek-V4.1-Flash", Protocol: "chat", Tier: "manual",
		Status: "passed", HTTPStatus: 200, FailureClass: "none", DurationMS: 150, At: now.Add(-2 * time.Minute),
	})
	mprAPIMust(t, "add probe event 1", err)
	_, err = store.AddProbeBillingEvent(ctx, persistence.ProbeBillingEvent{
		TokenID: f.tokenClaude.ID, AccountID: f.account.ID, Model: "claude-haiku", Protocol: "chat", Tier: "recovery",
		Status: "failed", HTTPStatus: 403, ErrorCode: "upstream_forbidden", FailureClass: "account", DurationMS: 80, At: now.Add(-1 * time.Minute),
	})
	mprAPIMust(t, "add probe event 2", err)

	mux := http.NewServeMux()
	Mount(mux, Deps{Store: store, Clock: clock, Logger: logger})
	f.mux = mux
	return f
}

func (f *mprAPIFixture) do(t *testing.T, method, path string) *httptest.ResponseRecorder {
	t.Helper()
	req := httptest.NewRequest(method, path, nil)
	rec := httptest.NewRecorder()
	f.mux.ServeHTTP(rec, req)
	return rec
}

func decodeMPRSnapshot(t *testing.T, rec *httptest.ResponseRecorder) persistence.ModelPoolRoutingSnapshot {
	t.Helper()
	var snap persistence.ModelPoolRoutingSnapshot
	if err := json.Unmarshal(rec.Body.Bytes(), &snap); err != nil {
		t.Fatalf("decode snapshot: %v (body %.400s)", err, rec.Body.String())
	}
	return snap
}

func TestModelPoolRoutingSnapshotHTTPWithData(t *testing.T) {
	f := newMPRAPIFixture(t)
	ctx := f.ctx

	// 只读基线：GET 前后真实行数不变（持久层另有 total_changes 断言）。
	beforeRequests, err := f.store.CountRequests(ctx, domain.RequestFilter{})
	mprAPIMust(t, "count requests before", err)
	beforeRoutes, err := f.store.ListRoutes(ctx)
	mprAPIMust(t, "list routes before", err)
	beforeKeys, err := f.store.ListKeys(ctx)
	mprAPIMust(t, "list keys before", err)
	beforeProbes, err := f.store.ListAllProbes(ctx)
	mprAPIMust(t, "list probes before", err)

	rec := f.do(t, http.MethodGet, mprAPISnapshotPath)
	if rec.Code != http.StatusOK {
		t.Fatalf("GET %s status = %d, want 200 (body %.500s)", mprAPISnapshotPath, rec.Code, rec.Body.String())
	}
	if ct := rec.Header().Get("Cache-Control"); !strings.Contains(strings.ToLower(ct), "no-store") {
		t.Errorf("Cache-Control = %q, want no-store", ct)
	}
	body := rec.Body.String()
	snap := decodeMPRSnapshot(t, rec)

	// 只读：数据行未被快照读取改变。
	afterRequests, err := f.store.CountRequests(ctx, domain.RequestFilter{})
	mprAPIMust(t, "count requests after", err)
	afterRoutes, err := f.store.ListRoutes(ctx)
	mprAPIMust(t, "list routes after", err)
	afterKeys, err := f.store.ListKeys(ctx)
	mprAPIMust(t, "list keys after", err)
	afterProbes, err := f.store.ListAllProbes(ctx)
	mprAPIMust(t, "list probes after", err)
	mprAPIEqual(t, "requests unchanged by GET", afterRequests, beforeRequests)
	mprAPIEqual(t, "routes unchanged by GET", len(afterRoutes), len(beforeRoutes))
	mprAPIEqual(t, "keys unchanged by GET", len(afterKeys), len(beforeKeys))
	mprAPIEqual(t, "probes unchanged by GET", len(afterProbes), len(beforeProbes))

	// ----- 顶层与数组形状 -----
	var generic map[string]any
	mprAPIMust(t, "unmarshal generic", json.Unmarshal(rec.Body.Bytes(), &generic))
	for _, key := range []string{"meta", "overview", "keys", "sites", "accounts", "tokens", "routes", "hourly", "recentProbeEvents"} {
		if _, ok := generic[key]; !ok {
			t.Errorf("response missing top-level %q", key)
		}
	}
	if len(generic) != 9 {
		t.Errorf("top-level keys = %d, want exactly 9", len(generic))
	}
	for _, key := range []string{"keys", "sites", "accounts", "tokens", "routes", "hourly", "recentProbeEvents"} {
		if _, ok := generic[key].([]any); !ok {
			t.Errorf("top-level %s = %T, want JSON array", key, generic[key])
		}
	}

	// ----- meta -----
	if snap.Meta.Title != "模型池与路由 · 真实运行快照" {
		t.Errorf("meta.title = %q", snap.Meta.Title)
	}
	if snap.Meta.Schema != 2 || snap.Meta.Timezone != "Asia/Shanghai" {
		t.Errorf("meta schema/timezone = %d/%q, want 2/Asia/Shanghai", snap.Meta.Schema, snap.Meta.Timezone)
	}
	if snap.Meta.Window != "7d" || snap.Meta.WindowStartUTC == nil || !snap.Meta.WindowStartUTC.Equal(snap.Meta.CapturedAtUTC.Add(-7*24*time.Hour)) {
		t.Errorf("meta window/windowStartUtc = %q/%v, want 7d/%v", snap.Meta.Window, snap.Meta.WindowStartUTC, snap.Meta.CapturedAtUTC.Add(-7*24*time.Hour))
	}
	if !strings.HasSuffix(snap.Meta.CapturedAtLocal, "+08:00") {
		t.Errorf("meta.capturedAtLocal = %q, want +08:00 local text", snap.Meta.CapturedAtLocal)
	}
	if snap.Meta.CapturedAtUTC.IsZero() || snap.Meta.CapturedAtUTC.Location() != time.UTC {
		t.Errorf("meta.capturedAtUtc = %v, want non-zero UTC", snap.Meta.CapturedAtUTC)
	}
	if snap.Meta.CapturedAtUTC.Before(f.now) || snap.Meta.CapturedAtUTC.After(time.Now().UTC().Add(time.Minute)) {
		t.Errorf("meta.capturedAtUtc = %v, want close to now", snap.Meta.CapturedAtUTC)
	}
	if snap.Meta.Source == "" || strings.Contains(snap.Meta.Source, "quick_check") {
		t.Errorf("meta.source = %q", snap.Meta.Source)
	}
	if snap.Meta.WindowLocal == "" || !strings.Contains(snap.Meta.WindowLocal, " — ") {
		t.Errorf("meta.windowLocal = %q, want local request window", snap.Meta.WindowLocal)
	}

	// ----- overview（整结构核对；requests 窗口=库内全部 5 条） -----
	wantOverview := persistence.ModelPoolRoutingOverview{
		Sites: 2, SitesEnabled: 2, SitesWithAccounts: 1, SitesWithTraffic: 1,
		Accounts: 1, AccountsEnabled: 1,
		Tokens: 2, TokensEnabled: 1, TokensDisabled: 1, TokensWithCatalog: 2, TokensWithPassed: 2, TokensWithTraffic: 1,
		CatalogRows: 3, CatalogNames: 2,
		Probes: 3, ProbesPassed: 2, ProbesFailed: 0, ProbesRetry: 1, ProbesPending: 0,
		ProbeEvents: 2, ProbeEventsPassed: 1,
		Routes: 2, RoutesEnabled: 2, RoutesWithTraffic: 1, RoutesWithZeroTraffic: 1, RoutesSingleLane: 1,
		Lanes: 3, LanesEnabledFlag: 3, LanesAllProtocolsPass: 1, LanesPartialEvidence: 2, LanesDisabledParent: 1,
		LanesWithTraffic: 2, LanesChosen: 2, LanesObservedEligible: 2, LanesWithRate: 3, LanesWithAnyPrice: 0,
		Requests: 5, Succeeded: 2, Cancelled: 0, OutcomeUnknown: 1, Failed: 1, Running: 1,
		Attempts: 5, AttemptsSucceeded: 2, PromptTokens: 3500, CompletionTokens: 120,
		ReasonTotals:      map[string]int{domain.ReasonEligible: 9, domain.ReasonRateAboveMaximum: 1},
		ReasonEvaluations: 10,
		FirstRequestAt:    mprAPIT(f.now.Add(-90 * time.Minute)),
		LastRequestAt:     mprAPIT(f.now.Add(-1 * time.Minute)),
		FirstProbeAt:      mprAPIT(f.now.Add(-2 * time.Minute)),
		LastProbeAt:       mprAPIT(f.now.Add(-1 * time.Minute)),
		Top3Requests:      5,
		Top3SharePct:      mprAPIF(100),
		Anomalies:         3,
	}
	if !reflect.DeepEqual(snap.Overview, wantOverview) {
		t.Errorf("overview = %#v\nwant %#v", snap.Overview, wantOverview)
	}

	// ----- sites：站点 Inspector 依赖的 passed/probes/attempts/lanes 与 tokens 合计一致 -----
	if len(snap.Sites) != 2 || snap.Sites[0].Name != "spec" || snap.Sites[1].Name != "empty" {
		t.Fatalf("sites = %#v", snap.Sites)
	}
	spec := snap.Sites[0]
	mprAPIEqual(t, "spec.accounts", spec.Accounts, 1)
	mprAPIEqual(t, "spec.tokensTotal", spec.TokensTotal, 2)
	mprAPIEqual(t, "spec.tokensEnabled", spec.TokensEnabled, 1)
	mprAPIEqual(t, "spec.attempts", spec.Attempts, 5)
	mprAPIEqual(t, "spec.lanes", spec.Lanes, 3)
	mprAPIEqual(t, "spec.discovered", spec.Discovered, 3)
	mprAPIEqual(t, "spec.passed", spec.Passed, 2)
	mprAPIEqual(t, "spec.probes", spec.Probes, 3)
	mprAPIEqual(t, "spec.rates", spec.Rates, []float64{0.05})
	mprAPIEqual(t, "spec.balance", spec.Balance, mprAPIF(12.34))
	mprAPIEqual(t, "spec.todayActualCost", spec.TodayActualCost, mprAPIF(0.5))
	mprAPIEqual(t, "spec.concurrency", spec.Concurrency, mprAPIF(5))
	if spec.SyncedAt == nil || !spec.SyncedAt.Equal(f.syncedAt) {
		t.Errorf("spec.syncedAt = %v, want %v", spec.SyncedAt, f.syncedAt)
	}
	// 站点合计 = overview（sites[].passed / probes 不再恒为 0）。
	sumPassed, sumProbes, sumDiscovered, sumAttempts, sumLanes := 0, 0, 0, 0, 0
	for _, s := range snap.Sites {
		sumPassed += s.Passed
		sumProbes += s.Probes
		sumDiscovered += s.Discovered
		sumAttempts += s.Attempts
		sumLanes += s.Lanes
	}
	mprAPIEqual(t, "Σsites.passed = overview.probesPassed", sumPassed, snap.Overview.ProbesPassed)
	mprAPIEqual(t, "Σsites.probes = overview.probes", sumProbes, snap.Overview.Probes)
	mprAPIEqual(t, "Σsites.discovered = catalogRows", sumDiscovered, snap.Overview.CatalogRows)
	mprAPIEqual(t, "Σsites.attempts = overview.attempts", sumAttempts, snap.Overview.Attempts)
	mprAPIEqual(t, "Σsites.lanes = overview.lanes", sumLanes, snap.Overview.Lanes)
	// 无账号站点：计数真实 0，快照字段 null（未知不补 0）。
	empty := snap.Sites[1]
	mprAPIEqual(t, "empty.accounts", empty.Accounts, 0)
	mprAPIEqual(t, "empty.tokensTotal", empty.TokensTotal, 0)
	mprAPIEqual(t, "empty.rates is empty array", empty.Rates, []float64{})
	if empty.Balance != nil || empty.TodayActualCost != nil || empty.Concurrency != nil || empty.SyncedAt != nil {
		t.Errorf("empty site snapshot fields = %v/%v/%v/%v, want all nil", empty.Balance, empty.TodayActualCost, empty.Concurrency, empty.SyncedAt)
	}

	// ----- accounts：管理快照字段原样；无账号的站不产生 account -----
	if len(snap.Accounts) != 1 {
		t.Fatalf("accounts = %d, want 1", len(snap.Accounts))
	}
	acc := snap.Accounts[0]
	mprAPIEqual(t, "account.id", acc.ID, f.account.ID)
	mprAPIEqual(t, "account.name", acc.Name, "agent2api")
	mprAPIEqual(t, "account.site", acc.Site, "spec")
	mprAPIEqual(t, "account.tokens", acc.Tokens, 2)
	mprAPIEqual(t, "account.enabledTokens", acc.EnabledTokens, 1)
	mprAPIEqual(t, "account.balance", acc.Balance, mprAPIF(12.34))
	mprAPIEqual(t, "account.frozenBalance", acc.FrozenBalance, mprAPIF(0))
	mprAPIEqual(t, "account.concurrency", acc.Concurrency, mprAPIF(5))
	mprAPIEqual(t, "account.rpmLimit", acc.RPMLimit, mprAPIF(0))
	mprAPIEqual(t, "account.upstreamStatus", acc.UpstreamStatus, mprAPIS("active"))
	mprAPIEqual(t, "account.todayActualCost", acc.TodayActualCost, mprAPIF(0.5))
	mprAPIEqual(t, "account.todayOriginalCost", acc.TodayOriginalCost, mprAPIF(1.0))
	mprAPIEqual(t, "account.todayRequests", acc.TodayRequests, mprAPIF(7))
	mprAPIEqual(t, "account.todayTokens", acc.TodayTokens, mprAPIF(700))
	mprAPIEqual(t, "account.totalActualCost", acc.TotalActualCost, mprAPIF(3.21))
	if acc.SyncedAt == nil || !acc.SyncedAt.Equal(f.syncedAt) {
		t.Errorf("account.syncedAt = %v, want %v", acc.SyncedAt, f.syncedAt)
	}

	// ----- tokens -----
	if len(snap.Tokens) != 2 {
		t.Fatalf("tokens = %d, want 2", len(snap.Tokens))
	}
	deep, claude := snap.Tokens[0], snap.Tokens[1]
	mprAPIEqual(t, "deepseek token name", deep.Name, "key-deepseek")
	mprAPIEqual(t, "deepseek token enabled", deep.Enabled, true)
	mprAPIEqual(t, "deepseek effectiveRate", deep.EffectiveRate, mprAPIF(0.05))
	mprAPIEqual(t, "deepseek groupRate", deep.GroupRate, mprAPIF(0.05))
	mprAPIEqual(t, "deepseek snapshotRate", deep.SnapshotRate, mprAPIF(0.04))
	if deep.BillingValidUntil == nil || !deep.BillingValidUntil.Equal(f.billingEnd) {
		t.Errorf("deepseek billingValidUntil = %v, want %v", deep.BillingValidUntil, f.billingEnd)
	}
	mprAPIEqual(t, "deepseek discovered", deep.Discovered, 2)
	mprAPIEqual(t, "deepseek catalogNames (原始大小写各自保留、按小写排序)", deep.CatalogNames, []string{"DeepSeek-V4.1-Flash", "deepseek-v4.1-flash"})
	mprAPIEqual(t, "deepseek probes", deep.Probes, persistence.ModelPoolRoutingProbeCounts{Total: 2, Passed: 1, Retry: 1})
	mprAPIEqual(t, "deepseek attempts", deep.Attempts, 5)
	mprAPIEqual(t, "deepseek lanes", deep.Lanes, 2)
	mprAPIEqual(t, "claude token name", claude.Name, "key-claude")
	mprAPIEqual(t, "claude token enabled (停用)", claude.Enabled, false)
	mprAPIEqual(t, "claude effectiveRate", claude.EffectiveRate, mprAPIF(0.4))
	mprAPIEqual(t, "claude probes", claude.Probes, persistence.ModelPoolRoutingProbeCounts{Total: 1, Passed: 1})
	mprAPIEqual(t, "claude attempts", claude.Attempts, 0)
	mprAPIEqual(t, "claude lanes", claude.Lanes, 1)

	// ----- keys（分发 Key；策略字段安全输出） -----
	if len(snap.Keys) != 1 {
		t.Fatalf("keys = %d, want 1", len(snap.Keys))
	}
	mprAPIEqual(t, "keys[0]", snap.Keys[0], persistence.ModelPoolRoutingKey{
		ID: f.key.ID, Name: "downstream-main", Enabled: true, MaxRate: mprAPIF(0.1), Strategy: "stable_first",
		ScopeAllow: []string{"deepseek-*"}, ScopeExclude: []string{}, MaxRPM: 60, MaxInflight: 4,
		Requests: 5, Succeeded: 2,
		Outcomes: map[string]int{"succeeded": 2, "outcome_unknown": 1, "failed": 1, "running": 1},
		Models:   []string{"deepseek-v4.1-flash"}, Protocols: []string{"chat"},
	})

	// ----- routes -----
	if len(snap.Routes) != 2 {
		t.Fatalf("routes = %d, want 2", len(snap.Routes))
	}
	routeDeep, routeClaude := snap.Routes[0], snap.Routes[1]
	mprAPIEqual(t, "routeDeep.name", routeDeep.Name, "deepseek-v4.1-flash")
	mprAPIEqual(t, "routeDeep.strategy", routeDeep.Strategy, "priority")
	mprAPIEqual(t, "routeDeep.settings", routeDeep.Settings, persistence.ModelPoolRoutingRouteSettings{
		Strategy: "priority", MaxAttempts: 3, TimeoutSeconds: 300, AllowConversion: false, AllowContinuation: false,
	})
	wantDemand := persistence.ModelPoolRoutingDemand{
		Total: 5, Succeeded: 2, Cancelled: 0, OutcomeUnknown: 1, Failed: 1, Running: 1,
		CompletionPct: mprAPIF(40.0), PromptTokens: 3500, CompletionTokens: 120,
		AvgDurationMs: mprAPII64(1500), P50DurationMs: mprAPII64(1500), P95DurationMs: mprAPII64(1770),
		P50TtftMs: mprAPII64(250), P95TtftMs: mprAPII64(295), TtftSamples: 2,
		FirstAt: mprAPIT(f.now.Add(-90 * time.Minute)), LastAt: mprAPIT(f.now.Add(-1 * time.Minute)),
		Keys: []string{"downstream-main"}, Protocols: []string{"chat"},
		Reasons:       map[string]int{domain.ReasonEligible: 9, domain.ReasonRateAboveMaximum: 1},
		AvgCandidates: mprAPIF(2), EligibleLanes: 2, ChosenLanes: 2,
		EligibleIn: map[string]int{strconvI64(f.ch1): 5, strconvI64(f.ch2): 4},
		ChosenIn:   map[string]int{strconvI64(f.ch1): 4, strconvI64(f.ch2): 1},
		Anomalies: []persistence.ModelPoolRoutingAnomaly{
			{RequestStatus: "failed", ErrorCode: "upstream_request_rejected", ErrorClass: "upstream_rejected", Count: 1},
			{RequestStatus: "outcome_unknown", ErrorCode: "upstream_stream_incomplete", ErrorClass: "invalid_response", Count: 1},
		},
	}
	if !reflect.DeepEqual(routeDeep.Demand, wantDemand) {
		t.Errorf("routeDeep.demand = %#v\nwant %#v", routeDeep.Demand, wantDemand)
	}
	if len(routeDeep.Lanes) != 2 || len(routeClaude.Lanes) != 1 {
		t.Fatalf("lanes count deep=%d claude=%d, want 2/1", len(routeDeep.Lanes), len(routeClaude.Lanes))
	}

	// ch1：协议 [chat,messages]；messages 原始 passed 已过期 → 有效 retry（不伪装通过）。
	lane1 := routeDeep.Lanes[0]
	mprAPIEqual(t, "ch1.channelId", lane1.ChannelID, f.ch1)
	mprAPIEqual(t, "ch1.protocols", lane1.Protocols, []string{"chat", "messages"})
	mprAPIEqual(t, "ch1.evidence.chat.status", lane1.Evidence["chat"].Status, "passed")
	mprAPIEqual(t, "ch1.evidence.messages.status (过期 passed→retry)", lane1.Evidence["messages"].Status, "retry")
	if !lane1.Evidence["messages"].ValidUntil.Equal(f.now.Add(-1 * time.Hour)) {
		t.Errorf("ch1 messages valid_until = %v, want original expired timestamp preserved", lane1.Evidence["messages"].ValidUntil)
	}
	mprAPIEqual(t, "ch1.evidence.messages.failure_class", lane1.Evidence["messages"].FailureClass, mprAPIS("none"))
	mprAPIEqual(t, "ch1.actual", lane1.Actual, persistence.ModelPoolRoutingLaneActual{
		Attempts: 4, Succeeded: 2, OutcomeUnknown: 1, Failed: 1,
		CompletionPct: mprAPIF(50.0), P50TtftMs: mprAPII64(250), P50DurationMs: mprAPII64(1250), P95DurationMs: mprAPII64(1475),
		TtftSamples: 2, RequestStatuses: map[string]int{"succeeded": 2, "outcome_unknown": 1, "failed": 1},
	})
	mprAPIEqual(t, "ch1.observedEligibleIn", lane1.ObservedEligibleIn, 5)
	mprAPIEqual(t, "ch1.observedChosenIn", lane1.ObservedChosenIn, 4)
	mprAPIEqual(t, "ch1.observedReasons", lane1.ObservedReasons, map[string]int{"eligible": 5})
	mprAPIEqual(t, "ch1.rate", lane1.Rate, mprAPIF(0.05))
	mprAPIEqual(t, "ch1.prices all null", lane1.Prices, persistence.ModelPoolRoutingPrices{})

	// ch2：有协议但无 probe 行 → evidence 保留 key、值 null；1 次尝试失败 → completionPct 真实 0.0（不是 null）。
	lane2 := routeDeep.Lanes[1]
	mprAPIEqual(t, "ch2.channelId", lane2.ChannelID, f.ch2)
	mprAPIEqual(t, "ch2.protocols", lane2.Protocols, []string{"chat"})
	if ev, ok := lane2.Evidence["chat"]; !ok || ev != nil {
		t.Errorf("ch2 evidence.chat = %v (present=%v), want explicit null (no probe row)", ev, ok)
	}
	mprAPIEqual(t, "ch2.actual", lane2.Actual, persistence.ModelPoolRoutingLaneActual{
		Attempts: 1, Succeeded: 0, Failed: 1, CompletionPct: mprAPIF(0), TtftSamples: 0,
		RequestStatuses: map[string]int{"failed": 1},
	})
	mprAPIEqual(t, "ch2.observedEligibleIn", lane2.ObservedEligibleIn, 4)
	mprAPIEqual(t, "ch2.observedChosenIn", lane2.ObservedChosenIn, 1)
	mprAPIEqual(t, "ch2.observedReasons", lane2.ObservedReasons, map[string]int{"eligible": 4, "effective_rate_above_maximum": 1})

	// 零请求路由 claude-haiku：派生比率/分位数为 null、集合为空；唯一航道挂在停用 Key 下仍返回且 tokenEnabled=false。
	mprAPIEqual(t, "routeClaude.name", routeClaude.Name, "claude-haiku")
	if routeClaude.Demand.CompletionPct != nil || routeClaude.Demand.AvgCandidates != nil || routeClaude.Demand.P50DurationMs != nil ||
		routeClaude.Demand.P50TtftMs != nil || routeClaude.Demand.FirstAt != nil || routeClaude.Demand.LastAt != nil {
		t.Errorf("zero route demand has non-nil derived values: %#v", routeClaude.Demand)
	}
	mprAPIEqual(t, "zero route reasons", routeClaude.Demand.Reasons, map[string]int{})
	mprAPIEqual(t, "zero route anomalies", routeClaude.Demand.Anomalies, []persistence.ModelPoolRoutingAnomaly{})
	mprAPIEqual(t, "zero route eligibleIn", routeClaude.Demand.EligibleIn, map[string]int{})
	lane3 := routeClaude.Lanes[0]
	mprAPIEqual(t, "ch3.channelId", lane3.ChannelID, f.ch3)
	mprAPIEqual(t, "ch3.tokenId", lane3.TokenID, f.tokenClaude.ID)
	mprAPIEqual(t, "ch3.tokenEnabled (停用 Key 的航道仍返回)", lane3.TokenEnabled, false)
	mprAPIEqual(t, "ch3.enabled", lane3.Enabled, true)
	mprAPIEqual(t, "ch3.evidence.chat.status", lane3.Evidence["chat"].Status, "passed")
	mprAPIEqual(t, "ch3.actual zero", lane3.Actual, persistence.ModelPoolRoutingLaneActual{RequestStatuses: map[string]int{}})
	if lane3.Actual.CompletionPct != nil {
		t.Errorf("ch3 completionPct = %v, want null for zero attempts", *lane3.Actual.CompletionPct)
	}
	mprAPIEqual(t, "ch3.rate", lane3.Rate, mprAPIF(0.4))
	mprAPIEqual(t, "ch3.observedReasons is empty object", lane3.ObservedReasons, map[string]int{})

	// ----- hourly：合计必须等于 overview 的请求终态计数 -----
	sumHourly, sumHourlySucceeded, sumHourlyUnknown, sumHourlyFailed, sumHourlyRunning := 0, 0, 0, 0, 0
	parseHour := func(label string) (time.Time, error) {
		t, err := time.Parse("01-02 15:04", label)
		if err != nil {
			return time.Time{}, err
		}
		// 标签只带月日；用闰年基准解析，跨年时再补一年，避免 12-31 → 01-01 被字典序误判。
		return time.Date(2000, t.Month(), t.Day(), t.Hour(), t.Minute(), 0, 0, time.UTC), nil
	}
	for i, h := range snap.Hourly {
		if i > 0 {
			prev, prevErr := parseHour(snap.Hourly[i-1].Hour)
			curr, currErr := parseHour(h.Hour)
			if prevErr != nil || currErr != nil {
				t.Errorf("hourly label invalid at %d: %q then %q", i, snap.Hourly[i-1].Hour, h.Hour)
			} else {
				if curr.Before(prev) {
					curr = curr.AddDate(1, 0, 0)
				}
				if curr.Sub(prev) != time.Hour {
					t.Errorf("hourly not consecutive at %d: %q then %q", i, snap.Hourly[i-1].Hour, h.Hour)
				}
			}
		}
		if len(h.Hour) != len("01-02 15:00") {
			t.Errorf("hourly[%d].hour = %q, want MM-DD HH:00", i, h.Hour)
		}
		sumHourly += h.Total
		sumHourlySucceeded += h.Succeeded
		sumHourlyUnknown += h.OutcomeUnknown
		sumHourlyFailed += h.Failed
		sumHourlyRunning += h.Running
	}
	mprAPIEqual(t, "Σhourly.total", sumHourly, snap.Overview.Requests)
	mprAPIEqual(t, "Σhourly.succeeded", sumHourlySucceeded, snap.Overview.Succeeded)
	mprAPIEqual(t, "Σhourly.outcome_unknown", sumHourlyUnknown, snap.Overview.OutcomeUnknown)
	mprAPIEqual(t, "Σhourly.failed", sumHourlyFailed, snap.Overview.Failed)
	mprAPIEqual(t, "Σhourly.running", sumHourlyRunning, snap.Overview.Running)
	if len(snap.Hourly) == 0 {
		t.Error("hourly is empty, want at least one bucket for seeded requests")
	}

	// ----- recentProbeEvents：最新 2 条，id DESC，JOIN 名称，稳定错误码 -----
	if len(snap.RecentProbeEvents) != 2 {
		t.Fatalf("recentProbeEvents = %d, want 2", len(snap.RecentProbeEvents))
	}
	ev0, ev1 := snap.RecentProbeEvents[0], snap.RecentProbeEvents[1]
	mprAPIEqual(t, "recent[0].token_id", ev0.TokenID, f.tokenClaude.ID)
	mprAPIEqual(t, "recent[0].model", ev0.Model, "claude-haiku")
	mprAPIEqual(t, "recent[0].protocol", ev0.Protocol, "chat")
	mprAPIEqual(t, "recent[0].tier", ev0.Tier, "recovery")
	mprAPIEqual(t, "recent[0].status", ev0.Status, "failed")
	mprAPIEqual(t, "recent[0].http_status", ev0.HTTPStatus, 403)
	mprAPIEqual(t, "recent[0].error_code", ev0.ErrorCode, mprAPIS("upstream_forbidden"))
	mprAPIEqual(t, "recent[0].failure_class", ev0.FailureClass, mprAPIS("account"))
	mprAPIEqual(t, "recent[0].duration_ms", ev0.DurationMs, int64(80))
	mprAPIEqual(t, "recent[0].tokenName", ev0.TokenName, "key-claude")
	mprAPIEqual(t, "recent[0].site", ev0.Site, "spec")
	if ev0.CostUSD != nil || ev0.RateMultiplier != nil {
		t.Errorf("recent[0] cost/rate = %v/%v, want nil (未知≠0)", ev0.CostUSD, ev0.RateMultiplier)
	}
	mprAPIEqual(t, "recent[1].token_id", ev1.TokenID, f.tokenDeep.ID)
	mprAPIEqual(t, "recent[1].status", ev1.Status, "passed")
	mprAPIEqual(t, "recent[1].error_code nil", ev1.ErrorCode, (*string)(nil))
	mprAPIEqual(t, "recent[1].failure_class", ev1.FailureClass, mprAPIS("none"))
	mprAPIEqual(t, "recent[1].tokenName", ev1.TokenName, "key-deepseek")
	mprAPIEqual(t, "recent[1].site", ev1.Site, "spec")
	if ev0.At.Before(ev1.At) {
		t.Errorf("recentProbeEvents order: [0].at=%v before [1].at=%v, want id DESC (newest first)", ev0.At, ev1.At)
	}

	// ----- 脱敏：不得出现任何密文/密钥/哈希/完整 URL/管理令牌/原始错误文本 -----
	forbidden := []string{
		"mgmt-SECRET-ACCESS-TOKEN", "sk-TOKEN-SECRET-deepseek", "sk-TOKEN-SECRET-claude", "hash-SECRET-downstream", "cipher-KEY-SECRET-downstream",
		"upstream-SECRET.example.invalid", "empty-SECRET.example.invalid", "upstream-user-SECRET",
		"key_hash", "keyHash", `"secret"`, `"credential"`, `"base_url"`, `"baseUrl"`, "ciphertext",
	}
	for _, needle := range forbidden {
		if strings.Contains(body, needle) {
			t.Errorf("snapshot response leaks forbidden content %q", needle)
		}
	}
}

// TestModelPoolRoutingSnapshotHTTPWindow 覆盖 window=7d|30d|all 的流量过滤、
// 缺省回 7d、非法值 400 invalid_filter；静态供给/探测证据不随窗口变化。
func TestModelPoolRoutingSnapshotHTTPWindow(t *testing.T) {
	f := newMPRAPIFixture(t)
	base := decodeMPRSnapshot(t, f.do(t, http.MethodGet, mprAPISnapshotPath))
	if base.Meta.Window != "7d" {
		t.Fatalf("default meta.window = %q, want 7d", base.Meta.Window)
	}

	// 10 天前的旧请求：7d 不可见，30d / all 可见。
	started := f.now.Add(-10 * 24 * time.Hour)
	id, err := f.store.CreateRequest(f.ctx, domain.RequestRecord{
		KeyID: f.key.ID, RouteID: f.routeDeep.ID, StartedAt: started, Status: domain.RequestSucceeded,
		Data: domain.RequestData{
			KeyName: f.key.Name, Model: f.routeDeep.Name, Protocol: "chat", DurationMS: 100,
			Decision: domain.Decision{CapturedAt: started, Candidates: []domain.Candidate{{ChannelID: f.ch1, Reason: domain.ReasonEligible}}},
		},
	})
	mprAPIMust(t, "create old request", err)
	mprAPIMust(t, "add old attempt", f.store.AddAttempt(f.ctx, domain.Attempt{
		RequestID: id, Sequence: 1, TokenID: f.tokenDeep.ID, ChannelID: f.ch1, Status: domain.RequestSucceeded,
		Data: domain.AttemptData{DurationMS: 100, TTFTMS: 20},
	}))

	for _, tc := range []struct {
		query         string
		window        string
		requestsDelta int
		startOffset   time.Duration
	}{
		{"", "7d", 0, -7 * 24 * time.Hour},
		{"?window=7d", "7d", 0, -7 * 24 * time.Hour},
		{"?window=30d", "30d", 1, -30 * 24 * time.Hour},
		{"?window=all", "all", 1, 0},
	} {
		rec := f.do(t, http.MethodGet, mprAPISnapshotPath+tc.query)
		if rec.Code != http.StatusOK {
			t.Fatalf("GET %s status = %d, want 200 (body %.300s)", tc.query, rec.Code, rec.Body.String())
		}
		snap := decodeMPRSnapshot(t, rec)
		if snap.Meta.Window != tc.window {
			t.Errorf("%s meta.window = %q, want %q", tc.query, snap.Meta.Window, tc.window)
		}
		if snap.Meta.Schema != 2 {
			t.Errorf("%s meta.schema = %d, want 2", tc.query, snap.Meta.Schema)
		}
		if tc.window == "all" {
			if snap.Meta.WindowStartUTC != nil {
				t.Errorf("all meta.windowStartUtc = %v, want nil", snap.Meta.WindowStartUTC)
			}
		} else if snap.Meta.WindowStartUTC == nil || !snap.Meta.WindowStartUTC.Equal(snap.Meta.CapturedAtUTC.Add(tc.startOffset)) {
			t.Errorf("%s meta.windowStartUtc = %v, want %v", tc.query, snap.Meta.WindowStartUTC, snap.Meta.CapturedAtUTC.Add(tc.startOffset))
		}
		if snap.Overview.Requests != base.Overview.Requests+tc.requestsDelta || snap.Overview.Attempts != base.Overview.Attempts+tc.requestsDelta {
			t.Errorf("%s requests/attempts = %d/%d, want %d/%d", tc.query, snap.Overview.Requests, snap.Overview.Attempts, base.Overview.Requests+tc.requestsDelta, base.Overview.Attempts+tc.requestsDelta)
		}
		if snap.Overview.Probes != base.Overview.Probes || snap.Overview.Sites != base.Overview.Sites || snap.Overview.Tokens != base.Overview.Tokens {
			t.Errorf("%s static supply/probe counts changed with window", tc.query)
		}
	}

	for _, bad := range []string{"?window=24h", "?window=ALL", "?window=7"} {
		rec := f.do(t, http.MethodGet, mprAPISnapshotPath+bad)
		if rec.Code != http.StatusBadRequest {
			t.Errorf("GET %s status = %d, want 400", bad, rec.Code)
			continue
		}
		if !strings.Contains(rec.Body.String(), `"invalid_filter"`) {
			t.Errorf("GET %s body = %.300s, want invalid_filter", bad, rec.Body.String())
		}
		if ct := rec.Header().Get("Cache-Control"); !strings.Contains(strings.ToLower(ct), "no-store") {
			t.Errorf("GET %s Cache-Control = %q, want no-store", bad, ct)
		}
	}
}

func TestModelPoolRoutingSnapshotHTTPEmpty(t *testing.T) {
	store, err := persistence.Open(filepath.Join(t.TempDir(), "empty.db"))
	mprAPIMust(t, "open empty store", err)
	t.Cleanup(func() { _ = store.Close() })
	loc := time.FixedZone("Asia/Shanghai", 8*3600)
	mux := http.NewServeMux()
	Mount(mux, Deps{Store: store, Clock: bizclock.New(loc), Logger: slog.New(slog.NewTextHandler(io.Discard, nil))})
	req := httptest.NewRequest(http.MethodGet, mprAPISnapshotPath, nil)
	rec := httptest.NewRecorder()
	mux.ServeHTTP(rec, req)
	if rec.Code != http.StatusOK {
		t.Fatalf("empty snapshot status = %d, want 200 (body %s)", rec.Code, rec.Body.String())
	}
	// 空库也必须输出合法 JSON 数组 []（不是 null），且没有 panic。
	var generic map[string]any
	mprAPIMust(t, "unmarshal empty body", json.Unmarshal(rec.Body.Bytes(), &generic))
	for _, key := range []string{"keys", "sites", "accounts", "tokens", "routes", "hourly", "recentProbeEvents"} {
		arr, ok := generic[key].([]any)
		if !ok || arr == nil {
			t.Errorf("empty snapshot %s = %#v, want []", key, generic[key])
			continue
		}
		if len(arr) != 0 {
			t.Errorf("empty snapshot %s length = %d, want 0", key, len(arr))
		}
	}
	snap := decodeMPRSnapshot(t, rec)
	// 空库零值：计数真实 0；派生比率/分位数/时间 null；可空字段 null。
	for name, n := range map[string]int{
		"sites": snap.Overview.Sites, "accounts": snap.Overview.Accounts, "tokens": snap.Overview.Tokens,
		"routes": snap.Overview.Routes, "lanes": snap.Overview.Lanes, "requests": snap.Overview.Requests,
		"attempts": snap.Overview.Attempts, "probes": snap.Overview.Probes, "probeEvents": snap.Overview.ProbeEvents,
	} {
		if n != 0 {
			t.Errorf("empty overview.%s = %d, want 0", name, n)
		}
	}
	if snap.Overview.Top3SharePct != nil || snap.Overview.FirstRequestAt != nil || snap.Overview.LastRequestAt != nil ||
		snap.Overview.FirstProbeAt != nil || snap.Overview.LastProbeAt != nil {
		t.Errorf("empty overview should have nil derived values, got %#v", snap.Overview)
	}
	mprAPIEqual(t, "empty overview.reasonTotals", snap.Overview.ReasonTotals, map[string]int{})
	mprAPIEqual(t, "empty meta.windowLocal", snap.Meta.WindowLocal, "—")
	mprAPIEqual(t, "empty meta.timezone", snap.Meta.Timezone, "Asia/Shanghai")
}

// TestModelPoolRoutingSnapshotMountAndMethod 确认端点由 Mount 注册（GET 200；POST 不被接受）。
func TestModelPoolRoutingSnapshotMountAndMethod(t *testing.T) {
	store, err := persistence.Open(filepath.Join(t.TempDir(), "mount.db"))
	mprAPIMust(t, "open store", err)
	t.Cleanup(func() { _ = store.Close() })
	mux := http.NewServeMux()
	// 不注入 Clock/Logger：验证兜底为 UTC、默认 logger，不 panic。
	Mount(mux, Deps{Store: store})
	rec := httptest.NewRecorder()
	mux.ServeHTTP(rec, httptest.NewRequest(http.MethodGet, mprAPISnapshotPath, nil))
	if rec.Code != http.StatusOK {
		t.Fatalf("mounted GET status = %d, want 200 (body %s)", rec.Code, rec.Body.String())
	}
	snap := decodeMPRSnapshot(t, rec)
	mprAPIEqual(t, "nil-clock timezone fallback", snap.Meta.Timezone, "UTC")
	if !strings.HasSuffix(snap.Meta.CapturedAtLocal, "+00:00") {
		t.Errorf("nil-clock capturedAtLocal = %q, want +00:00", snap.Meta.CapturedAtLocal)
	}
	post := httptest.NewRecorder()
	mux.ServeHTTP(post, httptest.NewRequest(http.MethodPost, mprAPISnapshotPath, strings.NewReader("{}")))
	if post.Code != http.StatusMethodNotAllowed {
		t.Errorf("POST status = %d, want 405 (snapshot is GET-only)", post.Code)
	}
}

// TestModelPoolRoutingSnapshotErrorPaths 存储故障/未装配 Store：返回 500 + storage_error，
// 响应只含状态码/码名与安全文案，不泄露内部错误原文（如 "database is closed"），且不 panic。
func TestModelPoolRoutingSnapshotErrorPaths(t *testing.T) {
	t.Run("closed store", func(t *testing.T) {
		f := newMPRAPIFixture(t)
		mprAPIMust(t, "close store", f.store.Close())
		rec := f.do(t, http.MethodGet, mprAPISnapshotPath)
		if rec.Code != http.StatusInternalServerError {
			t.Fatalf("closed-store GET status = %d, want 500 (body %s)", rec.Code, rec.Body.String())
		}
		body := rec.Body.String()
		decoded := decodeEnvelope(t, rec)
		errObj, ok := decoded["error"].(map[string]any)
		if !ok {
			t.Fatalf("missing error envelope: %s", body)
		}
		mprAPIEqual(t, "error.code", errObj["code"], domain.CodeStorageError)
		for _, leak := range []string{"database is closed", "sql:", "model pool routing", "SELECT", "proxy_requests"} {
			if strings.Contains(strings.ToLower(body), strings.ToLower(leak)) {
				t.Errorf("error response leaks internal detail %q: %s", leak, body)
			}
		}
	})
	t.Run("nil store", func(t *testing.T) {
		mux := http.NewServeMux()
		Mount(mux, Deps{})
		rec := httptest.NewRecorder()
		mux.ServeHTTP(rec, httptest.NewRequest(http.MethodGet, mprAPISnapshotPath, nil))
		if rec.Code != http.StatusInternalServerError {
			t.Fatalf("nil-store GET status = %d, want 500 (body %s)", rec.Code, rec.Body.String())
		}
		expectError(t, rec, http.StatusInternalServerError, domain.CodeStorageError)
	})
}
