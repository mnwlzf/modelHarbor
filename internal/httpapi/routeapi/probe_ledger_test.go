package routeapi

import (
	"bytes"
	"context"
	"database/sql"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"path/filepath"
	"strconv"
	"strings"
	"testing"
	"time"

	_ "modernc.org/sqlite"

	"modelharbor/internal/domain"
	"modelharbor/internal/persistence"
)

type ledgerFirstQueueJSON struct {
	TokenID    int64      `json:"tokenId"`
	Model      string     `json:"model"`
	Protocol   string     `json:"protocol"`
	Status     string     `json:"status"`
	Attempts   int        `json:"attempts"`
	NextAt     time.Time  `json:"nextAt"`
	EnqueuedAt time.Time  `json:"enqueuedAt"`
	ExpiresAt  time.Time  `json:"expiresAt"`
	LastError  string     `json:"lastError"`
	TestedAt   *time.Time `json:"testedAt"`
}

type ledgerTrafficJSON struct {
	TokenID       int64     `json:"tokenId"`
	Model         string    `json:"model"`
	Protocol      string    `json:"protocol"`
	LastSuccessAt time.Time `json:"lastSuccessAt"`
}

type ledgerBackoffJSON struct {
	AccountID int64     `json:"accountId"`
	NextAt    time.Time `json:"nextAt"`
	Reason    string    `json:"reason"`
}

type ledgerGateJSON struct {
	Origin string    `json:"origin"`
	NextAt time.Time `json:"nextAt"`
}

type ledgerSiteUsageJSON struct {
	SiteID     int64 `json:"siteId"`
	MinuteUsed int   `json:"minuteUsed"`
	HourUsed   int   `json:"hourUsed"`
}

type ledgerTokenUsageJSON struct {
	TokenID int64 `json:"tokenId"`
	DayUsed int   `json:"dayUsed"`
}

type ledgerTokenConfigJSON struct {
	TokenID int64                  `json:"tokenId"`
	Config  domain.ModelPoolConfig `json:"config"`
}

type ledgerEventJSON struct {
	ID           int64     `json:"id"`
	TokenID      int64     `json:"tokenId"`
	Model        string    `json:"model"`
	Protocol     string    `json:"protocol"`
	Tier         string    `json:"tier"`
	Status       string    `json:"status"`
	HTTPStatus   int       `json:"httpStatus"`
	ErrorCode    string    `json:"errorCode"`
	FailureClass string    `json:"failureClass"`
	DurationMS   int64     `json:"durationMs"`
	At           time.Time `json:"at"`
}

type ledgerDecisionCountJSON struct {
	Reason string `json:"reason"`
	Count  int    `json:"count"`
}

type ledgerResponseJSON struct {
	GeneratedAt     time.Time                 `json:"generatedAt"`
	Settings        domain.ProbeSettings      `json:"settings"`
	Probes          []domain.Probe            `json:"probes"`
	FirstQueue      []ledgerFirstQueueJSON    `json:"firstQueue"`
	Traffic         []ledgerTrafficJSON       `json:"traffic"`
	AccountBackoffs []ledgerBackoffJSON       `json:"accountBackoffs"`
	Gates           []ledgerGateJSON          `json:"gates"`
	SiteUsage       []ledgerSiteUsageJSON     `json:"siteUsage"`
	SiteProbeUsage  []ledgerSiteUsageJSON     `json:"siteProbeUsage"`
	FirstKeyUsage   []ledgerTokenUsageJSON    `json:"firstKeyUsage"`
	TokenConfigs    []ledgerTokenConfigJSON   `json:"tokenConfigs"`
	RecentEvents    []ledgerEventJSON         `json:"recentEvents"`
	Decisions24h    []ledgerDecisionCountJSON `json:"decisions24h"`
}

// getLedger 调用台账端点并返回原始响应与解码后的响应。
func getLedger(t *testing.T, f *apiFixture) (*httptest.ResponseRecorder, map[string]json.RawMessage, ledgerResponseJSON) {
	t.Helper()
	rec := f.do(t, http.MethodGet, "/api/v1/admin/probe-flow/ledger", nil)
	if rec.Code != http.StatusOK {
		t.Fatalf("ledger status = %d (body %s)", rec.Code, rec.Body.String())
	}
	if got := rec.Header().Get("Cache-Control"); got != "no-store" {
		t.Fatalf("Cache-Control = %q, want no-store", got)
	}
	var raw map[string]json.RawMessage
	if err := json.Unmarshal(rec.Body.Bytes(), &raw); err != nil {
		t.Fatalf("decode raw ledger: %v (body %s)", err, rec.Body.String())
	}
	var out ledgerResponseJSON
	if err := json.Unmarshal(rec.Body.Bytes(), &out); err != nil {
		t.Fatalf("decode ledger: %v (body %s)", err, rec.Body.String())
	}
	return rec, raw, out
}

// rawObject 把顶层字段解为 key→原始 JSON，用于校验字段名存在与空串/null 语义。
func rawObject(t *testing.T, raw map[string]json.RawMessage, key string, index int) map[string]json.RawMessage {
	t.Helper()
	value, ok := raw[key]
	if !ok {
		t.Fatalf("ledger missing top-level key %q", key)
	}
	var rows []map[string]json.RawMessage
	if err := json.Unmarshal(value, &rows); err != nil {
		t.Fatalf("decode ledger.%s: %v", key, err)
	}
	if index >= len(rows) {
		t.Fatalf("ledger.%s has %d rows, need index %d", key, len(rows), index)
	}
	return rows[index]
}

func requireKeys(t *testing.T, where string, obj map[string]json.RawMessage, keys ...string) {
	t.Helper()
	for _, key := range keys {
		if _, ok := obj[key]; !ok {
			t.Fatalf("%s missing key %q: %v", where, key, obj)
		}
	}
}

// FR-POOL-010/011/034/035/038/039：一次加载的完整台账快照。
func TestProbeFlowLedgerFullSnapshot(t *testing.T) {
	f := newAPIFixture(t, 1)
	ctx := context.Background()
	seedNow := time.Now().UTC()

	// 凭据与站点 base_url 必须绝不出现在响应里。
	if err := f.store.UpdateAccount(ctx, f.token.AccountID, "account", "sk-account-secret-123"); err != nil {
		t.Fatalf("update account credential: %v", err)
	}
	if err := f.store.UpdateToken(ctx, f.token.ID, "key-0", "sk-token-secret-456"); err != nil {
		t.Fatalf("update token credential: %v", err)
	}
	secondToken, err := f.store.CreateToken(ctx, domain.UpstreamToken{
		AccountID: f.token.AccountID, Name: "key-1", Credential: "sk-token-secret-789", Enabled: true,
	})
	if err != nil {
		t.Fatalf("create second token: %v", err)
	}
	secondSite, err := f.store.CreateSite(ctx, domain.Site{
		Name: "ledger-empty-site", Platform: domain.PlatformSub2API,
		BaseURL: "https://secret-upstream.example.invalid", Enabled: true,
	})
	if err != nil {
		t.Fatalf("create second site: %v", err)
	}

	// ---------- settings ----------
	settings := domain.ProbeSettings{
		TrafficDelayMinutes: 15, FirstEnabled: false, FirstIntervalSeconds: 3, FirstConcurrency: 4,
		FirstTimeoutSeconds: 30, FirstSiteRatePerMinute: 5, FirstSiteRatePerHour: 70,
		FirstKeyDailyLimit: 9, FirstQueueTTLHours: 12, FirstMaxAttempts: 4,
		FirstRetryDelayMinutes: 11, FirstMaxOutputTokens: 16, FirstValidityHours: 48,
	}
	if err := f.store.PutProbeSettings(ctx, settings); err != nil {
		t.Fatalf("put probe settings: %v", err)
	}

	// ---------- probes（fixture 已有一条 token1/gpt-test/chat passed） ----------
	probeAt := seedNow.Add(-10 * time.Minute)
	probeNext := seedNow.Add(10 * time.Minute)
	if err := f.store.UpsertProbe(ctx, domain.Probe{
		TokenID: f.token.ID, Model: f.model, Protocol: domain.ProtocolMessages,
		Status: domain.ProbeFailed, Owner: domain.ProbeOwnerFirst,
		TestedAt: &probeAt, NextAt: &probeNext, ErrorCode: "upstream_model_not_found",
		FailureClass: "model", HTTPStatus: 404, FailCount: 2,
	}); err != nil {
		t.Fatalf("upsert failed probe: %v", err)
	}
	if err := f.store.UpsertProbe(ctx, domain.Probe{
		TokenID: secondToken.ID, Model: f.model, Protocol: domain.ProtocolChat,
		Status: domain.ProbePending, Owner: domain.ProbeOwnerFirst,
	}); err != nil {
		t.Fatalf("upsert pending probe: %v", err)
	}

	// ---------- firstQueue：覆盖全部 4 种状态 ----------
	firstQueueRows := []persistence.FirstQueueItem{
		{TokenID: f.token.ID, Model: f.model, Protocol: domain.ProtocolChat, Status: domain.FirstQueueDone,
			Attempts: 2, NextAt: seedNow.Add(5 * time.Minute), EnqueuedAt: seedNow.Add(-time.Hour),
			ExpiresAt: seedNow.Add(23 * time.Hour), LastError: "", TestedAt: &probeAt},
		{TokenID: f.token.ID, Model: "z-model", Protocol: domain.ProtocolChat, Status: domain.FirstQueuePending,
			Attempts: 0, NextAt: seedNow, EnqueuedAt: seedNow, ExpiresAt: seedNow.Add(24 * time.Hour)},
		{TokenID: secondToken.ID, Model: f.model, Protocol: domain.ProtocolChat, Status: domain.FirstQueueFailed,
			Attempts: 1, NextAt: seedNow.Add(10 * time.Minute), EnqueuedAt: seedNow.Add(-time.Hour),
			ExpiresAt: seedNow.Add(23 * time.Hour), LastError: "upstream_server_error"},
		{TokenID: secondToken.ID, Model: f.model, Protocol: domain.ProtocolMessages, Status: domain.FirstQueueExpired,
			Attempts: 1, NextAt: seedNow.Add(-time.Hour), EnqueuedAt: seedNow.Add(-25 * time.Hour),
			ExpiresAt: seedNow.Add(-time.Hour), LastError: "first_expired"},
	}
	for _, item := range firstQueueRows {
		if err := f.store.SaveFirstQueueItem(ctx, item); err != nil {
			t.Fatalf("save first queue item: %v", err)
		}
	}

	// ---------- traffic ----------
	for _, row := range []struct {
		tokenID  int64
		protocol string
		at       time.Time
	}{
		{f.token.ID, domain.ProtocolChat, seedNow.Add(-2 * time.Minute)},
		{f.token.ID, domain.ProtocolMessages, seedNow.Add(-5 * time.Minute)},
		{secondToken.ID, domain.ProtocolChat, seedNow.Add(-time.Minute)},
	} {
		if err := f.store.TouchTraffic(ctx, row.tokenID, f.model, row.protocol, row.at); err != nil {
			t.Fatalf("touch traffic: %v", err)
		}
	}

	// ---------- accountBackoffs：含已到期与空 reason ----------
	secondAccount, err := f.store.CreateAccount(ctx, domain.Account{
		SiteID: f.site.ID, Name: "account-2", Credential: "sk-other-account-secret", Enabled: true,
	})
	if err != nil {
		t.Fatalf("create second account: %v", err)
	}
	backoffFuture := seedNow.Add(30 * time.Minute)
	backoffPast := seedNow.Add(-30 * time.Minute)
	if err := f.store.SetAccountBackoff(ctx, f.token.AccountID, backoffFuture, "account_rate_limited"); err != nil {
		t.Fatalf("set backoff 1: %v", err)
	}
	if err := f.store.SetAccountBackoff(ctx, secondAccount.ID, backoffPast, ""); err != nil {
		t.Fatalf("set backoff 2: %v", err)
	}

	// ---------- gates：含已到期 ----------
	gateFuture := seedNow.Add(5 * time.Minute)
	gatePast := seedNow.Add(-5 * time.Minute)
	if err := f.store.SetGate(ctx, "site:"+strconv.FormatInt(f.site.ID, 10), gateFuture); err != nil {
		t.Fatalf("set site gate: %v", err)
	}
	if err := f.store.SetGate(ctx, "account:"+strconv.FormatInt(f.token.AccountID, 10), gatePast); err != nil {
		t.Fatalf("set account gate: %v", err)
	}

	// ---------- siteUsage：窗口、kind 过滤、0 站点 ----------
	readBase := time.Now().UTC()
	siteOrigin := "site:" + strconv.FormatInt(f.site.ID, 10)
	for _, r := range []struct {
		origin string
		kind   string
		at     time.Time
		count  int
	}{
		{siteOrigin, "probe", readBase.Add(-2 * time.Second), 2},   // 分钟 + 小时
		{siteOrigin, "probe", readBase.Add(-90 * time.Second), 3},  // 仅小时
		{siteOrigin, "probe", readBase.Add(-2 * time.Hour), 5},     // 窗口外
		{siteOrigin, "catalog", readBase.Add(-2 * time.Second), 7}, // 非 probe
		{"account:" + strconv.FormatInt(f.token.AccountID, 10), "probe", readBase.Add(-2 * time.Second), 100},
	} {
		if err := f.store.AddFirstRead(ctx, r.origin, r.kind, r.at, r.count); err != nil {
			t.Fatalf("add first read: %v", err)
		}
	}

	// ---------- siteProbeUsage：主动探测 origin reads 的窗口、kind 过滤、0 站点 ----------
	for _, r := range []struct {
		origin string
		kind   string
		at     time.Time
		count  int
	}{
		{siteOrigin, "probe", readBase.Add(-5 * time.Second), 4},   // 分钟 + 小时
		{siteOrigin, "probe", readBase.Add(-120 * time.Second), 6}, // 仅小时
		{siteOrigin, "probe", readBase.Add(-2 * time.Hour), 5},     // 窗口外
		{siteOrigin, "catalog", readBase.Add(-5 * time.Second), 7}, // 非 probe
		{"account:" + strconv.FormatInt(f.token.AccountID, 10), "probe", readBase.Add(-5 * time.Second), 100},
	} {
		if err := f.store.AddOriginRead(ctx, r.origin, r.kind, r.at, r.count); err != nil {
			t.Fatalf("add origin read: %v", err)
		}
	}

	// ---------- firstKeyUsage：每 Key 今日已用首探次数（业务日 00:00 起，daily 读记录） ----------
	todayStart := time.Now().UTC().Truncate(24 * time.Hour)
	tokenReadOrigin := "token:" + strconv.FormatInt(f.token.ID, 10)
	secondTokenReadOrigin := "token:" + strconv.FormatInt(secondToken.ID, 10)
	for _, r := range []struct {
		origin string
		kind   string
		at     time.Time
		count  int
	}{
		{tokenReadOrigin, "daily", todayStart.Add(1 * time.Second), 2},     // 今日
		{tokenReadOrigin, "daily", todayStart.Add(2 * time.Minute), 3},     // 同 Key 今日再累加
		{tokenReadOrigin, "daily", todayStart.Add(-time.Millisecond), 100}, // 昨日（窗口外）：不计
		{tokenReadOrigin, "probe", todayStart.Add(4 * time.Minute), 7},     // 非 daily：不计
		{secondTokenReadOrigin, "daily", todayStart.Add(3 * time.Minute), 4},
		{secondTokenReadOrigin, "daily", todayStart.Add(-time.Minute), 40}, // 昨日：不计
		{siteOrigin, "daily", todayStart.Add(5 * time.Minute), 50},         // 非 token origin：不计
		{"account:" + strconv.FormatInt(f.token.AccountID, 10), "daily", todayStart.Add(6 * time.Minute), 60},
	} {
		if err := f.store.AddFirstRead(ctx, r.origin, r.kind, r.at, r.count); err != nil {
			t.Fatalf("add first key daily read: %v", err)
		}
	}

	// ---------- tokenConfigs：token1 fixture 默认（protocols=[chat]）+ token2 自定义 ----------
	custom := domain.DefaultModelPoolConfig()
	custom.Enabled = false
	custom.AutoProbe = false
	custom.ProbeProfile = "coding"
	custom.ProbeReasoning = true
	custom.ProbeContinuation = true
	custom.RefreshMinutes = 45
	custom.ProbeDailyLimit = 20
	custom.ProbeValidityHours = 12
	custom.ProbeRatePerMinute = 5
	custom.DiscoveryDailyLimit = 9
	custom.RevalidateBeforeHours = 3
	custom.TrafficFreshMinutes = 7
	custom.Protocols = []string{domain.ProtocolChat, domain.ProtocolMessages}
	custom.Strategy = "priority"
	if _, err := f.store.PutPoolState(ctx, secondToken.ID, custom, nil, 0); err != nil {
		t.Fatalf("put second pool state: %v", err)
	}

	// ---------- recentEvents：每对最近 3 条原生事件 ----------
	eventBase := time.Now().UTC()
	addEvent := func(tokenID int64, protocol, tier, status string, httpStatus int, errCode, failClass string,
		duration int64, at time.Time, client ...string) {
		t.Helper()
		if _, err := f.store.AddProbeEvent(ctx, tokenID, f.model, protocol, tier, status, httpStatus,
			errCode, failClass, duration, at, client...); err != nil {
			t.Fatalf("add probe event: %v", err)
		}
	}
	addEvent(f.token.ID, domain.ProtocolChat, "revalidation", domain.ProbePassed, 200, "", "", 110, eventBase.Add(-10*time.Minute))
	addEvent(f.token.ID, domain.ProtocolChat, "revalidation", domain.ProbePassed, 200, "", "", 150, eventBase.Add(-5*time.Minute))
	addEvent(f.token.ID, domain.ProtocolChat, "revalidation", domain.ProbePassed, 200, "", "", 130, eventBase.Add(-3*time.Minute))
	addEvent(f.token.ID, domain.ProtocolChat, "manual", domain.ProbePassed, 200, "", "", 120, eventBase.Add(-2*time.Minute))
	addEvent(f.token.ID, domain.ProtocolChat, "manual", domain.ProbeFailed, 404,
		"upstream_model_not_found", "model", 111, eventBase.Add(-time.Minute))
	// 转换链事件（client_protocol 非空）不得进入 recentEvents，即使时间更新。
	addEvent(f.token.ID, domain.ProtocolChat, "manual", domain.ProbePassed, 200, "", "", 999,
		eventBase.Add(-20*time.Second), domain.ProtocolMessages)
	addEvent(f.token.ID, domain.ProtocolMessages, "first", domain.ProbePassed, 200, "", "", 140, eventBase.Add(-4*time.Minute))
	addEvent(f.token.ID, domain.ProtocolMessages, "first", domain.ProbePassed, 200, "", "", 141, eventBase.Add(-90*time.Second))
	addEvent(f.token.ID, domain.ProtocolMessages, "manual", domain.ProbePassed, 200, "", "", 998,
		eventBase.Add(-10*time.Second), domain.ProtocolChat)

	// ---------- decisions24h ----------
	decisionBase := time.Now().UTC()
	addDecision := func(decision, reason, tier string, at time.Time) {
		t.Helper()
		if err := f.store.AddProbeDecision(ctx, f.token.ID, decision, reason, tier, at); err != nil {
			t.Fatalf("add probe decision: %v", err)
		}
	}
	for i := 0; i < 3; i++ {
		addDecision("skipped", "first_rate_limited", "first", decisionBase.Add(-time.Hour))
	}
	for i := 0; i < 2; i++ {
		addDecision("skipped", "first_rate_limited", "first", decisionBase.Add(-2*time.Hour))
		addDecision("skipped", "gate_cooldown", "revalidation", decisionBase.Add(-3*time.Hour))
		addDecision("skipped", "not_due", "revalidation", decisionBase.Add(-4*time.Hour))
	}
	addDecision("probe", "", "", decisionBase.Add(-5*time.Hour))              // 空 reason 回退 decision → probe
	addDecision("skipped", "probe", "manual", decisionBase.Add(-6*time.Hour)) // reason 优先 → probe
	addDecision("skipped", "outside_reason", "revalidation", decisionBase.Add(-25*time.Hour))
	addDecision("skipped", "first_rate_limited", "first", decisionBase.Add(-26*time.Hour))

	// ---------- 请求 ----------
	before := time.Now().UTC()
	rec, raw, resp := getLedger(t, f)
	after := time.Now().UTC()

	// 顶层 13 个字段必须全部存在，11 个数组均非 null（且本用例均非空）。
	wantTop := []string{"generatedAt", "settings", "probes", "firstQueue", "traffic", "accountBackoffs",
		"gates", "siteUsage", "siteProbeUsage", "firstKeyUsage", "tokenConfigs", "recentEvents", "decisions24h"}
	requireKeys(t, "ledger", raw, wantTop...)
	for _, key := range wantTop[2:] {
		trimmed := bytes.TrimSpace(raw[key])
		if len(trimmed) == 0 || trimmed[0] != '[' {
			t.Fatalf("ledger.%s = %s, want JSON array", key, raw[key])
		}
	}
	// generatedAt 用 d.now()，应是本次请求时间窗内的 RFC3339。
	if resp.GeneratedAt.Before(before.Add(-time.Second)) || resp.GeneratedAt.After(after.Add(time.Second)) {
		t.Fatalf("generatedAt = %s, want within request window [%s, %s]", resp.GeneratedAt, before, after)
	}
	var generatedRaw string
	if err := json.Unmarshal(raw["generatedAt"], &generatedRaw); err != nil {
		t.Fatalf("generatedAt raw = %s: %v", raw["generatedAt"], err)
	}
	if _, err := time.Parse(time.RFC3339, generatedRaw); err != nil {
		t.Fatalf("generatedAt %q is not RFC3339: %v", generatedRaw, err)
	}
	// settings：domain.ProbeSettings 现有 camelCase JSON 原样返回。
	if resp.Settings != settings {
		t.Fatalf("settings = %+v, want %+v", resp.Settings, settings)
	}
	var settingsRaw map[string]json.RawMessage
	if err := json.Unmarshal(raw["settings"], &settingsRaw); err != nil {
		t.Fatalf("decode settings raw: %v", err)
	}
	requireKeys(t, "ledger.settings", settingsRaw, "trafficDelayMinutes", "firstEnabled",
		"firstIntervalSeconds", "firstConcurrency", "firstTimeoutSeconds", "firstSiteRatePerMinute",
		"firstSiteRatePerHour", "firstKeyDailyLimit", "firstQueueTtlHours", "firstMaxAttempts",
		"firstRetryDelayMinutes", "firstMaxOutputTokens", "firstValidityHours",
		"activeEnabled", "activeIntervalSeconds", "activeConcurrency", "activeTimeoutSeconds",
		"activeSiteRatePerMinute", "activeSiteRatePerHour", "activeValidityHours")

	// probes：按 tokenId/model/protocol 排序，保留联表静态事实与失败字段。
	if len(resp.Probes) != 3 {
		t.Fatalf("probes = %d, want 3: %+v", len(resp.Probes), resp.Probes)
	}
	p0 := resp.Probes[0]
	if p0.TokenID != f.token.ID || p0.Model != f.model || p0.Protocol != domain.ProtocolChat ||
		p0.Status != domain.ProbePassed || p0.Owner != domain.ProbeOwnerActive {
		t.Fatalf("probe[0] = %+v", p0)
	}
	if p0.SiteID != f.site.ID || p0.SiteName != "site" || p0.AccountID != f.token.AccountID ||
		p0.AccountName != "account" || p0.TokenName != "key-0" {
		t.Fatalf("probe[0] static facts = %+v", p0)
	}
	if p0.TestedAt == nil || p0.ValidUntil == nil || p0.DueAt == nil || p0.NextAt == nil {
		t.Fatalf("probe[0] timestamps missing: %+v", p0)
	}
	p1 := resp.Probes[1]
	// FR-POOL-053：同一目标的真实成功流量会把 failed/retry 唤醒（next_at=成功时刻、
	// fail_count=0），但不会把它伪造为 passed；本 fixture 的 traffic 恰好在 -5m 命中该目标。
	if p1.TokenID != f.token.ID || p1.Model != f.model || p1.Protocol != domain.ProtocolMessages ||
		p1.Status != domain.ProbeFailed || p1.Owner != domain.ProbeOwnerFirst ||
		p1.ErrorCode != "upstream_model_not_found" || p1.FailureClass != "model" ||
		p1.HTTPStatus != 404 || p1.FailCount != 0 ||
		p1.TestedAt == nil || !p1.TestedAt.Equal(probeAt) || p1.NextAt == nil ||
		!p1.NextAt.Equal(seedNow.Add(-5*time.Minute)) || p1.AutoRetryPaused {
		t.Fatalf("probe[1] = %+v", p1)
	}
	_ = probeNext
	if p1.SiteName != "site" || p1.AccountName != "account" || p1.TokenName != "key-0" ||
		p1.SiteID != f.site.ID || p1.AccountID != f.token.AccountID {
		t.Fatalf("probe[1] static facts = %+v", p1)
	}
	p2 := resp.Probes[2]
	if p2.TokenID != secondToken.ID || p2.Protocol != domain.ProtocolChat ||
		p2.Status != domain.ProbePending || p2.Owner != domain.ProbeOwnerFirst || p2.TokenName != "key-1" {
		t.Fatalf("probe[2] = %+v", p2)
	}
	rawProbe1 := rawObject(t, raw, "probes", 1)
	requireKeys(t, "ledger.probes[1]", rawProbe1, "tokenId", "model", "protocol", "status", "owner",
		"testedAt", "nextAt", "errorCode", "failureClass", "httpStatus", "failCount",
		"siteId", "siteName", "accountId", "accountName", "tokenName")

	// firstQueue：全 4 状态，稳定排序，字段与 null/空串语义。
	if len(resp.FirstQueue) != 4 {
		t.Fatalf("firstQueue = %d, want 4: %+v", len(resp.FirstQueue), resp.FirstQueue)
	}
	wantFirst := []struct {
		tokenID  int64
		model    string
		protocol string
		status   string
		attempts int
	}{
		{f.token.ID, f.model, domain.ProtocolChat, domain.FirstQueueDone, 2},
		{f.token.ID, "z-model", domain.ProtocolChat, domain.FirstQueuePending, 0},
		{secondToken.ID, f.model, domain.ProtocolChat, domain.FirstQueueFailed, 1},
		{secondToken.ID, f.model, domain.ProtocolMessages, domain.FirstQueueExpired, 1},
	}
	for i, w := range wantFirst {
		g := resp.FirstQueue[i]
		if g.TokenID != w.tokenID || g.Model != w.model || g.Protocol != w.protocol ||
			g.Status != w.status || g.Attempts != w.attempts {
			t.Fatalf("firstQueue[%d] = %+v, want %+v", i, g, w)
		}
	}
	if resp.FirstQueue[0].TestedAt == nil || !resp.FirstQueue[0].TestedAt.Equal(probeAt) ||
		resp.FirstQueue[0].LastError != "" || resp.FirstQueue[0].NextAt.IsZero() ||
		resp.FirstQueue[0].EnqueuedAt.IsZero() || resp.FirstQueue[0].ExpiresAt.IsZero() {
		t.Fatalf("firstQueue[0] = %+v", resp.FirstQueue[0])
	}
	if resp.FirstQueue[1].TestedAt != nil || resp.FirstQueue[1].LastError != "" {
		t.Fatalf("firstQueue[1] = %+v, want testedAt=null lastError=\"\"", resp.FirstQueue[1])
	}
	if resp.FirstQueue[2].LastError != "upstream_server_error" || resp.FirstQueue[3].LastError != "first_expired" {
		t.Fatalf("firstQueue lastError = %q/%q", resp.FirstQueue[2].LastError, resp.FirstQueue[3].LastError)
	}
	fqKeys := []string{"tokenId", "model", "protocol", "status", "attempts", "nextAt", "enqueuedAt",
		"expiresAt", "lastError", "testedAt"}
	rawFQ0 := rawObject(t, raw, "firstQueue", 0)
	requireKeys(t, "ledger.firstQueue[0]", rawFQ0, fqKeys...)
	rawFQ1 := rawObject(t, raw, "firstQueue", 1)
	requireKeys(t, "ledger.firstQueue[1]", rawFQ1, fqKeys...)
	if string(bytes.TrimSpace(rawFQ1["testedAt"])) != "null" {
		t.Fatalf("firstQueue[1].testedAt = %s, want null", rawFQ1["testedAt"])
	}
	if string(bytes.TrimSpace(rawFQ1["lastError"])) != `""` {
		t.Fatalf("firstQueue[1].lastError = %s, want empty string", rawFQ1["lastError"])
	}

	// traffic：全部行，按 tokenId/model/protocol。
	if len(resp.Traffic) != 3 {
		t.Fatalf("traffic = %d, want 3: %+v", len(resp.Traffic), resp.Traffic)
	}
	wantTraffic := []ledgerTrafficJSON{
		{TokenID: f.token.ID, Model: f.model, Protocol: domain.ProtocolChat, LastSuccessAt: seedNow.Add(-2 * time.Minute)},
		{TokenID: f.token.ID, Model: f.model, Protocol: domain.ProtocolMessages, LastSuccessAt: seedNow.Add(-5 * time.Minute)},
		{TokenID: secondToken.ID, Model: f.model, Protocol: domain.ProtocolChat, LastSuccessAt: seedNow.Add(-time.Minute)},
	}
	for i, w := range wantTraffic {
		g := resp.Traffic[i]
		if g.TokenID != w.TokenID || g.Model != w.Model || g.Protocol != w.Protocol ||
			!g.LastSuccessAt.Equal(w.LastSuccessAt) {
			t.Fatalf("traffic[%d] = %+v, want %+v", i, g, w)
		}
	}
	requireKeys(t, "ledger.traffic[0]", rawObject(t, raw, "traffic", 0),
		"tokenId", "model", "protocol", "lastSuccessAt")

	// accountBackoffs：含已到期行与空 reason。
	if len(resp.AccountBackoffs) != 2 {
		t.Fatalf("accountBackoffs = %d, want 2: %+v", len(resp.AccountBackoffs), resp.AccountBackoffs)
	}
	if b0 := resp.AccountBackoffs[0]; b0.AccountID != f.token.AccountID ||
		!b0.NextAt.Equal(backoffFuture) || b0.Reason != "account_rate_limited" {
		t.Fatalf("accountBackoffs[0] = %+v", b0)
	}
	if b1 := resp.AccountBackoffs[1]; b1.AccountID != secondAccount.ID ||
		!b1.NextAt.Equal(backoffPast) || b1.Reason != "" {
		t.Fatalf("accountBackoffs[1] = %+v (expired row incl. empty reason)", b1)
	}
	requireKeys(t, "ledger.accountBackoffs[0]", rawObject(t, raw, "accountBackoffs", 0),
		"accountId", "nextAt", "reason")

	// gates：含已到期行。
	if len(resp.Gates) != 2 {
		t.Fatalf("gates = %d, want 2: %+v", len(resp.Gates), resp.Gates)
	}
	wantGates := []ledgerGateJSON{
		{Origin: "account:" + strconv.FormatInt(f.token.AccountID, 10), NextAt: gatePast},
		{Origin: "site:" + strconv.FormatInt(f.site.ID, 10), NextAt: gateFuture},
	}
	for i, w := range wantGates {
		g := resp.Gates[i]
		if g.Origin != w.Origin || !g.NextAt.Equal(w.NextAt) {
			t.Fatalf("gates[%d] = %+v, want %+v", i, g, w)
		}
	}
	requireKeys(t, "ledger.gates[0]", rawObject(t, raw, "gates", 0), "origin", "nextAt")

	// siteUsage：每个站点一条；窗口口径正确；无读取记录的站点真实 0。
	if len(resp.SiteUsage) != 2 {
		t.Fatalf("siteUsage = %d, want 2 (incl. zero site): %+v", len(resp.SiteUsage), resp.SiteUsage)
	}
	wantUsage := []ledgerSiteUsageJSON{
		{SiteID: f.site.ID, MinuteUsed: 2, HourUsed: 5},
		{SiteID: secondSite.ID, MinuteUsed: 0, HourUsed: 0},
	}
	for i, w := range wantUsage {
		g := resp.SiteUsage[i]
		if g.SiteID != w.SiteID || g.MinuteUsed != w.MinuteUsed || g.HourUsed != w.HourUsed {
			t.Fatalf("siteUsage[%d] = %+v, want %+v", i, g, w)
		}
	}
	requireKeys(t, "ledger.siteUsage[0]", rawObject(t, raw, "siteUsage", 0),
		"siteId", "minuteUsed", "hourUsed")

	// siteProbeUsage：与 siteUsage 同形，但来源是 model_pool_origin_reads 的主动探测读。
	if len(resp.SiteProbeUsage) != 2 {
		t.Fatalf("siteProbeUsage = %d, want 2 (incl. zero site): %+v", len(resp.SiteProbeUsage), resp.SiteProbeUsage)
	}
	wantProbeUsage := []ledgerSiteUsageJSON{
		{SiteID: f.site.ID, MinuteUsed: 4, HourUsed: 10},
		{SiteID: secondSite.ID, MinuteUsed: 0, HourUsed: 0},
	}
	for i, w := range wantProbeUsage {
		g := resp.SiteProbeUsage[i]
		if g.SiteID != w.SiteID || g.MinuteUsed != w.MinuteUsed || g.HourUsed != w.HourUsed {
			t.Fatalf("siteProbeUsage[%d] = %+v, want %+v", i, g, w)
		}
	}
	requireKeys(t, "ledger.siteProbeUsage[0]", rawObject(t, raw, "siteProbeUsage", 0),
		"siteId", "minuteUsed", "hourUsed")

	// firstKeyUsage：每 Key 今日已用的首探次数；只聚合业务日 00:00 起的 daily token 读记录，按 tokenId 升序。
	if len(resp.FirstKeyUsage) != 2 {
		t.Fatalf("firstKeyUsage = %d, want 2: %+v", len(resp.FirstKeyUsage), resp.FirstKeyUsage)
	}
	wantFirstKeyUsage := []ledgerTokenUsageJSON{
		{TokenID: f.token.ID, DayUsed: 5},
		{TokenID: secondToken.ID, DayUsed: 4},
	}
	for i, w := range wantFirstKeyUsage {
		if g := resp.FirstKeyUsage[i]; g != w {
			t.Fatalf("firstKeyUsage[%d] = %+v, want %+v", i, g, w)
		}
	}
	requireKeys(t, "ledger.firstKeyUsage[0]", rawObject(t, raw, "firstKeyUsage", 0),
		"tokenId", "dayUsed")

	// tokenConfigs：两行；完整 ModelPoolConfig JSON（含 enabled/autoProbe/probeValidityHours 等）。
	if len(resp.TokenConfigs) != 2 {
		t.Fatalf("tokenConfigs = %d, want 2: %+v", len(resp.TokenConfigs), resp.TokenConfigs)
	}
	tc0 := resp.TokenConfigs[0]
	if tc0.TokenID != f.token.ID || !tc0.Config.Enabled || !tc0.Config.AutoProbe ||
		tc0.Config.ProbeValidityHours != 24 || tc0.Config.ProbeRatePerMinute != 2 ||
		tc0.Config.DiscoveryDailyLimit != 12 || tc0.Config.RefreshMinutes != 30 ||
		len(tc0.Config.Protocols) != 1 || tc0.Config.Protocols[0] != domain.ProtocolChat {
		t.Fatalf("tokenConfigs[0] = %+v", tc0)
	}
	tc1 := resp.TokenConfigs[1]
	if tc1.TokenID != secondToken.ID || tc1.Config.Enabled || tc1.Config.AutoProbe ||
		tc1.Config.ProbeValidityHours != 12 || tc1.Config.ProbeRatePerMinute != 5 ||
		tc1.Config.DiscoveryDailyLimit != 9 || tc1.Config.ProbeProfile != "coding" ||
		!tc1.Config.ProbeReasoning || !tc1.Config.ProbeContinuation ||
		tc1.Config.RefreshMinutes != 45 || tc1.Config.ProbeDailyLimit != 20 ||
		tc1.Config.RevalidateBeforeHours != 3 || tc1.Config.TrafficFreshMinutes != 7 ||
		tc1.Config.Strategy != "priority" || len(tc1.Config.Protocols) != 2 {
		t.Fatalf("tokenConfigs[1] = %+v", tc1)
	}
	var rawTokenConfigs []struct {
		Config map[string]json.RawMessage `json:"config"`
	}
	if err := json.Unmarshal(raw["tokenConfigs"], &rawTokenConfigs); err != nil {
		t.Fatalf("decode raw tokenConfigs: %v", err)
	}
	for i, row := range rawTokenConfigs {
		requireKeys(t, "ledger.tokenConfigs["+strconv.Itoa(i)+"]", row.Config,
			"enabled", "autoProbe", "probeProfile", "probeReasoning", "probeContinuation",
			"refreshMinutes", "probeDailyLimit", "probeValidityHours", "probeRatePerMinute",
			"discoveryDailyLimit", "revalidateBeforeHours", "trafficFreshMinutes")
	}
	rawConfig := rawTokenConfigs[1].Config
	requireKeys(t, "ledger.tokenConfigs[1].config", rawConfig, "protocols", "strategy")
	var cfgValidity int
	if err := json.Unmarshal(rawConfig["probeValidityHours"], &cfgValidity); err != nil || cfgValidity != 12 {
		t.Fatalf("tokenConfigs[1].config.probeValidityHours = %s, want 12", rawConfig["probeValidityHours"])
	}

	// recentEvents：每对最近 3 条原生事件，转换链事件排除。
	if len(resp.RecentEvents) != 5 {
		t.Fatalf("recentEvents = %d, want 5: %+v", len(resp.RecentEvents), resp.RecentEvents)
	}
	wantDurations := []int64{111, 141, 120, 130, 140}
	for i, wantDur := range wantDurations {
		if resp.RecentEvents[i].DurationMS != wantDur {
			t.Fatalf("recentEvents[%d].durationMs = %d, want %d (all=%+v)",
				i, resp.RecentEvents[i].DurationMS, wantDur, resp.RecentEvents)
		}
	}
	ev0 := resp.RecentEvents[0]
	if ev0.TokenID != f.token.ID || ev0.Protocol != domain.ProtocolChat || ev0.Tier != "manual" ||
		ev0.Status != domain.ProbeFailed || ev0.HTTPStatus != 404 ||
		ev0.ErrorCode != "upstream_model_not_found" || ev0.FailureClass != "model" ||
		!ev0.At.Equal(eventBase.Add(-time.Minute)) {
		t.Fatalf("recentEvents[0] = %+v", ev0)
	}
	ev1 := resp.RecentEvents[1]
	if ev1.TokenID != f.token.ID || ev1.Model != f.model || ev1.Protocol != domain.ProtocolMessages ||
		ev1.Tier != "first" || ev1.Status != domain.ProbePassed || ev1.HTTPStatus != 200 ||
		ev1.ErrorCode != "" || ev1.FailureClass != "" || !ev1.At.Equal(eventBase.Add(-90*time.Second)) {
		t.Fatalf("recentEvents[1] = %+v", ev1)
	}
	ev2 := resp.RecentEvents[2]
	if ev2.Protocol != domain.ProtocolChat || ev2.DurationMS != 120 || ev2.ErrorCode != "" || ev2.FailureClass != "" {
		t.Fatalf("recentEvents[2] = %+v", ev2)
	}
	for i := 0; i < len(resp.RecentEvents); i++ {
		e := resp.RecentEvents[i]
		if e.DurationMS == 999 || e.DurationMS == 998 {
			t.Fatalf("conversion event leaked into recentEvents: %+v", e)
		}
		if i > 0 && resp.RecentEvents[i-1].At.Before(e.At) {
			t.Fatalf("recentEvents not ordered by at DESC at %d: %s then %s", i, resp.RecentEvents[i-1].At, e.At)
		}
		rawEv := rawObject(t, raw, "recentEvents", i)
		requireKeys(t, "ledger.recentEvents["+strconv.Itoa(i)+"]", rawEv,
			"id", "tokenId", "model", "protocol", "tier", "status", "httpStatus",
			"errorCode", "failureClass", "durationMs", "at")
		if _, ok := rawEv["clientProtocol"]; ok {
			t.Fatalf("recentEvents[%d] must not include clientProtocol: %v", i, rawEv)
		}
	}
	rawEv2 := rawObject(t, raw, "recentEvents", 2)
	if string(bytes.TrimSpace(rawEv2["errorCode"])) != `""` || string(bytes.TrimSpace(rawEv2["failureClass"])) != `""` {
		t.Fatalf("empty failure fields must be kept as empty strings: %s / %s",
			rawEv2["errorCode"], rawEv2["failureClass"])
	}

	// decisions24h：全表聚合、空 reason 回退 decision、count DESC/reason ASC。
	wantDecisions := []ledgerDecisionCountJSON{
		{Reason: "first_rate_limited", Count: 5},
		{Reason: "gate_cooldown", Count: 2},
		{Reason: "not_due", Count: 2},
		{Reason: "probe", Count: 2},
	}
	if len(resp.Decisions24h) != len(wantDecisions) {
		t.Fatalf("decisions24h = %+v, want %+v", resp.Decisions24h, wantDecisions)
	}
	for i, w := range wantDecisions {
		if resp.Decisions24h[i] != w {
			t.Fatalf("decisions24h[%d] = %+v, want %+v", i, resp.Decisions24h[i], w)
		}
	}
	requireKeys(t, "ledger.decisions24h[0]", rawObject(t, raw, "decisions24h", 0), "reason", "count")

	// 安全：不返回凭据/密文/base_url/上游 URL/请求正文/管理员 token。
	body := rec.Body.String()
	for _, secret := range []string{
		"sk-account-secret-123", "sk-token-secret-456", "sk-token-secret-789", "sk-other-account-secret",
		"cipher", "127.0.0.1:1", "secret-upstream.example.invalid",
		`"credential"`, `"baseUrl"`, `"base_url"`, `"managementCredential"`,
	} {
		if strings.Contains(body, secret) {
			t.Fatalf("ledger response leaked %q", secret)
		}
	}
	if strings.Contains(body, "http://") || strings.Contains(body, "https://") {
		t.Fatalf("ledger response contains a URL, must not expose upstream/base_url: %s", body)
	}
}

// 空库时 11 个数组必须都是 []（不是 null），settings 为默认值（含 active* 新字段），no-store；仅 GET。
func TestProbeFlowLedgerEmptySnapshotArraysNotNull(t *testing.T) {
	store, err := persistence.Open(filepath.Join(t.TempDir(), "empty-ledger.db"))
	if err != nil {
		t.Fatalf("open store: %v", err)
	}
	t.Cleanup(func() { _ = store.Close() })
	mux := http.NewServeMux()
	Mount(mux, Deps{Store: store})

	rec := getFromMux(t, mux, "/api/v1/admin/probe-flow/ledger")
	if rec.Code != http.StatusOK {
		t.Fatalf("ledger status = %d (body %s)", rec.Code, rec.Body.String())
	}
	if got := rec.Header().Get("Cache-Control"); got != "no-store" {
		t.Fatalf("Cache-Control = %q, want no-store", got)
	}
	var raw map[string]json.RawMessage
	if err := json.Unmarshal(rec.Body.Bytes(), &raw); err != nil {
		t.Fatalf("decode raw ledger: %v (body %s)", err, rec.Body.String())
	}
	for _, key := range []string{"probes", "firstQueue", "traffic", "accountBackoffs", "gates",
		"siteUsage", "siteProbeUsage", "firstKeyUsage", "tokenConfigs", "recentEvents", "decisions24h", "policyTargets"} {
		value, ok := raw[key]
		if !ok {
			t.Fatalf("empty ledger missing key %q", key)
		}
		trimmed := bytes.TrimSpace(value)
		if string(trimmed) != "[]" {
			t.Fatalf("empty ledger %s = %s, want [] (not null)", key, value)
		}
	}
	var resp struct {
		GeneratedAt time.Time            `json:"generatedAt"`
		Settings    domain.ProbeSettings `json:"settings"`
	}
	if err := json.Unmarshal(rec.Body.Bytes(), &resp); err != nil {
		t.Fatalf("decode empty ledger: %v", err)
	}
	if resp.GeneratedAt.IsZero() {
		t.Fatal("empty ledger generatedAt is zero")
	}
	if resp.Settings != domain.DefaultProbeSettings() {
		t.Fatalf("empty ledger settings = %+v, want defaults %+v", resp.Settings, domain.DefaultProbeSettings())
	}
	// 旧库/未保存设置时，settings 里的 active* 新字段也必须按默认值完整返回。
	var rawSettings map[string]json.RawMessage
	if err := json.Unmarshal(raw["settings"], &rawSettings); err != nil {
		t.Fatalf("decode empty ledger settings: %v", err)
	}
	requireKeys(t, "ledger.settings", rawSettings, "activeEnabled", "activeIntervalSeconds",
		"activeConcurrency", "activeTimeoutSeconds", "activeSiteRatePerMinute",
		"activeSiteRatePerHour", "activeValidityHours", "imagePolicy", "textHot")
	wantActive := map[string]string{
		"activeEnabled": "true", "activeIntervalSeconds": "15", "activeConcurrency": "3",
		"activeTimeoutSeconds": "45", "activeSiteRatePerMinute": "2",
		"activeSiteRatePerHour": "30", "activeValidityHours": "24",
	}
	for key, want := range wantActive {
		if got := string(bytes.TrimSpace(rawSettings[key])); got != want {
			t.Fatalf("default ledger settings.%s = %s, want %s", key, got, want)
		}
	}

	// 路由只注册 GET；其它方法由 ServeMux 返回 405。
	for _, method := range []string{http.MethodPost, http.MethodPut, http.MethodDelete} {
		req := httptest.NewRequest(method, "/api/v1/admin/probe-flow/ledger", nil)
		other := httptest.NewRecorder()
		mux.ServeHTTP(other, req)
		if other.Code != http.StatusMethodNotAllowed {
			t.Fatalf("%s /probe-flow/ledger status = %d, want 405", method, other.Code)
		}
	}
}

// 存储读取失败统一 500 storage_error（writeError），不泄露内部细节。
func TestProbeFlowLedgerStorageError(t *testing.T) {
	f := newAPIFixture(t, 1)
	if err := f.store.Close(); err != nil {
		t.Fatalf("close store: %v", err)
	}
	rec := f.do(t, http.MethodGet, "/api/v1/admin/probe-flow/ledger", nil)
	expectError(t, rec, http.StatusInternalServerError, domain.CodeStorageError)
	if got := rec.Header().Get("Cache-Control"); got != "no-store" {
		t.Fatalf("error Cache-Control = %q, want no-store", got)
	}
}

// 新增的主动探测站点用量读取失败时，与其它读取一致返回 500 storage_error。
func TestProbeFlowLedgerSiteProbeUsageStorageError(t *testing.T) {
	dir := t.TempDir()
	path := filepath.Join(dir, "harbor.db")
	store, err := persistence.Open(path)
	if err != nil {
		t.Fatalf("open store: %v", err)
	}
	t.Cleanup(func() { _ = store.Close() })

	// 仅让 model_pool_origin_reads 不可读，确保失败发生在新加的 ListSiteProbeUsage 上。
	db, err := sql.Open("sqlite", path)
	if err != nil {
		t.Fatalf("open raw db: %v", err)
	}
	defer db.Close()
	if _, err := db.Exec(`DROP TABLE model_pool_origin_reads`); err != nil {
		t.Fatalf("drop model_pool_origin_reads: %v", err)
	}

	mux := http.NewServeMux()
	Mount(mux, Deps{Store: store})
	rec := getFromMux(t, mux, "/api/v1/admin/probe-flow/ledger")
	expectError(t, rec, http.StatusInternalServerError, domain.CodeStorageError)
	if got := rec.Header().Get("Cache-Control"); got != "no-store" {
		t.Fatalf("error Cache-Control = %q, want no-store", got)
	}
}
