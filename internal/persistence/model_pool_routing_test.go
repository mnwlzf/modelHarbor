package persistence

import (
	"context"
	"encoding/json"
	"path/filepath"
	"reflect"
	"sort"
	"strconv"
	"strings"
	"testing"
	"time"

	"modelharbor/internal/domain"
)

// model_pool_routing_test.go 覆盖「模型池与路由」只读快照在持久层的聚合口径：
// 有数据（真实行聚合 + 证据 now 有效性 + 停用 Key 航道 + 未知不补 0）、空库、只读（total_changes 不变）、
// 关闭的 Store 返回错误、JSON 键集合/脱敏。

type mprSeeded struct {
	store      *Store
	ctx        context.Context
	now        time.Time
	loc        *time.Location
	siteAlpha  domain.Site
	siteBeta   domain.Site
	siteGamma  domain.Site
	acc1       domain.Account
	acc2       domain.Account
	token1     domain.UpstreamToken
	token2     domain.UpstreamToken
	token3     domain.UpstreamToken
	route1     domain.Route
	route2     domain.Route
	chA        int64
	chB        int64
	chC        int64
	chD        int64
	chE        int64
	chF        int64
	key1       domain.KeyPolicy
	key2       domain.KeyPolicy
	key3       domain.KeyPolicy
	billingEnd time.Time
	syncedAt   time.Time
}

func mprI(v int) *int             { return &v }
func mprI64(v int64) *int64       { return &v }
func mprT(v time.Time) *time.Time { return &v }
func mprStr(v string) *string     { return &v }

func mprMust(t *testing.T, what string, err error) {
	t.Helper()
	if err != nil {
		t.Fatalf("%s: %v", what, err)
	}
}

func mprAssert(t *testing.T, path string, got, want any) {
	t.Helper()
	if !reflect.DeepEqual(got, want) {
		t.Errorf("%s = %#v, want %#v", path, got, want)
	}
}

func mprAssertTime(t *testing.T, path string, got *time.Time, want time.Time) {
	t.Helper()
	if got == nil || !got.Equal(want) {
		t.Errorf("%s = %v, want %v", path, got, want)
	}
}

func mprAssertNilTime(t *testing.T, path string, got *time.Time) {
	t.Helper()
	if got != nil {
		t.Errorf("%s = %v, want nil", path, *got)
	}
}

// seedModelPoolRouting 构造一份可手算期望值的真实库：3 站点 / 2 账号 / 3 上游 Key / 2 路由 /
// 6 条航道（含停用父 Key、停用航道、缺 probe 行、空协议）/ 3 个分发 Key / 8 请求 / 8 尝试 / 7 探测 / 4 事件。
func seedModelPoolRouting(t *testing.T) *mprSeeded {
	t.Helper()
	store, err := Open(filepath.Join(t.TempDir(), "mpr.db"))
	mprMust(t, "open store", err)
	t.Cleanup(func() { _ = store.Close() })
	ctx := context.Background()
	now := time.Date(2026, 12, 21, 14, 46, 34, 0, time.UTC)
	loc := time.FixedZone("Asia/Shanghai", 8*3600)
	f := &mprSeeded{store: store, ctx: ctx, now: now, loc: loc, billingEnd: now.Add(20 * time.Minute), syncedAt: now.Add(-10 * time.Minute)}

	// ----- 站点 / 账号 -----
	f.siteAlpha, err = store.CreateSite(ctx, domain.Site{Name: "alpha", Platform: domain.PlatformSub2API, BaseURL: "https://alpha-secret.example.invalid/v1", Enabled: true})
	mprMust(t, "create alpha site", err)
	f.siteBeta, err = store.CreateSite(ctx, domain.Site{Name: "beta", Platform: domain.PlatformSub2API, BaseURL: "https://beta-secret.example.invalid/v1", Enabled: true})
	mprMust(t, "create beta site", err)
	f.siteGamma, err = store.CreateSite(ctx, domain.Site{Name: "gamma", Platform: domain.PlatformSub2API, BaseURL: "https://gamma-secret.example.invalid/v1", Enabled: true})
	mprMust(t, "create gamma site", err)
	f.acc1, err = store.CreateAccount(ctx, domain.Account{SiteID: f.siteAlpha.ID, Name: "acc-alpha", Credential: "cipher-ACCOUNT-SECRET-1", Enabled: true})
	mprMust(t, "create acc1", err)
	f.acc2, err = store.CreateAccount(ctx, domain.Account{SiteID: f.siteBeta.ID, Name: "acc-beta", Credential: "cipher-ACCOUNT-SECRET-2", Enabled: true})
	mprMust(t, "create acc2", err)

	// acc1 的管理快照（真实结构 ManagementSnapshot；直接落库只为固定测试时点，不经过同步逻辑）。
	snap := domain.ManagementSnapshot{
		Profile: domain.ManagementProfile{
			ID: 5001, Username: "upstream-user", Status: "active",
			Balance: mgmtF64(100.5), FrozenBalance: mgmtF64(0), Concurrency: mprI(50), RPMLimit: mprI(0),
		},
		Usage: domain.ManagementUsage{
			TodayActualCost: mgmtF64(1.25), TodayOriginalCost: mgmtF64(2.5),
			TodayRequests: mgmtI64(10), TodayTokens: mgmtI64(1000), TotalActualCost: mgmtF64(9.75),
		},
		SyncedAt: FormatTime(f.syncedAt), Source: "test",
	}
	snapRaw, err := json.Marshal(snap)
	mprMust(t, "marshal management snapshot", err)
	_, err = store.db.ExecContext(ctx, `
		INSERT INTO account_management(account_id, snapshot, settings, last_attempt_at, last_error) VALUES(?,?,?,?,?)`,
		f.acc1.ID, string(snapRaw), `{"intervalMinutes":15}`, FormatTime(now), "")
	mprMust(t, "insert account_management", err)

	// ----- 上游 Key -----
	f.token1, err = store.CreateToken(ctx, domain.UpstreamToken{AccountID: f.acc1.ID, Name: "key-alpha", Credential: "cipher-TOKEN-SECRET-1", Enabled: true})
	mprMust(t, "create token1", err)
	f.token2, err = store.CreateToken(ctx, domain.UpstreamToken{AccountID: f.acc1.ID, Name: "key-alpha-disabled", Credential: "cipher-TOKEN-SECRET-2", Enabled: true})
	mprMust(t, "create token2", err)
	f.token3, err = store.CreateToken(ctx, domain.UpstreamToken{AccountID: f.acc2.ID, Name: "key-beta", Credential: "cipher-TOKEN-SECRET-3", Enabled: true})
	mprMust(t, "create token3", err)
	mprMust(t, "disable token2", store.SetTokenEnabled(ctx, f.token2.ID, false))
	mprMust(t, "token1 settings", store.PutTokenSettings(ctx, f.token1.ID, domain.TokenGatewaySettings{
		BillingMode: domain.BillingBalance, EffectiveRate: mgmtF64(0.05), GroupRate: mgmtF64(0.05), SnapshotRate: mgmtF64(0.04), BillingValidUntil: mprT(f.billingEnd),
	}))
	mprMust(t, "token2 settings", store.PutTokenSettings(ctx, f.token2.ID, domain.TokenGatewaySettings{
		BillingMode: domain.BillingBalance, EffectiveRate: mgmtF64(0.35), GroupRate: mgmtF64(0.35), SnapshotRate: mgmtF64(0.35), BillingValidUntil: mprT(f.billingEnd),
	}))
	// token3 不写 settings：倍率/账期全部未知（null），不是 0。

	// 目录：token1 三个模型（其中 Model-C 人工禁用）；token2 一个模型；token3 无目录。
	_, err = store.ReplaceTokenModels(ctx, f.token1.ID, []string{"Model-B", "model-a", "Model-C"})
	mprMust(t, "token1 catalog", err)
	mprMust(t, "disable Model-C", store.SetTokenModelsEnabled(ctx, f.token1.ID, []string{"Model-C"}, false))
	_, err = store.ReplaceTokenModels(ctx, f.token2.ID, []string{"shared-model"})
	mprMust(t, "token2 catalog", err)

	// ----- 探测证据（model_pool_probes） -----
	passedAt1 := now.Add(-1 * time.Hour)
	validFar := now.Add(23 * time.Hour)
	// chA: chat 有效 passed；messages 原始 passed 但 valid_until 已过期 → 有效状态 retry。
	mprMust(t, "probe t1 Alpha chat", store.UpsertProbe(ctx, domain.Probe{
		TokenID: f.token1.ID, Model: "Alpha-Model", Protocol: domain.ProtocolChat, Status: domain.ProbePassed,
		TestedAt: mprT(passedAt1), ValidUntil: mprT(validFar), HTTPStatus: 200, FailureClass: "none", FailCount: 0, Owner: domain.ProbeOwnerActive,
	}))
	mprMust(t, "probe t1 Alpha messages", store.UpsertProbe(ctx, domain.Probe{
		TokenID: f.token1.ID, Model: "Alpha-Model", Protocol: domain.ProtocolMessages, Status: domain.ProbePassed,
		TestedAt: mprT(now.Add(-2 * time.Hour)), ValidUntil: mprT(now.Add(-1 * time.Minute)), HTTPStatus: 200, FailureClass: "none", FailCount: 0, Owner: domain.ProbeOwnerActive,
	}))
	// chA 多出的 responses 探测失败重试（不计入 chA 的 protocols/evidence）。
	mprMust(t, "probe t1 Alpha responses", store.UpsertProbe(ctx, domain.Probe{
		TokenID: f.token1.ID, Model: "Alpha-Model", Protocol: domain.ProtocolResponses, Status: domain.ProbeRetry,
		TestedAt: mprT(now.Add(-5 * time.Minute)), ValidUntil: mprT(now.Add(10 * time.Minute)), HTTPStatus: 200,
		ErrorCode: "probe_empty_response", FailureClass: "transport", FailCount: 2, Owner: domain.ProbeOwnerActive,
	}))
	// chB: chat 失败（稳定错误码）；messages 待探测（无 tested_at/valid_until）。
	mprMust(t, "probe t1 alpha-model chat", store.UpsertProbe(ctx, domain.Probe{
		TokenID: f.token1.ID, Model: "alpha-model", Protocol: domain.ProtocolChat, Status: domain.ProbeFailed,
		TestedAt: mprT(now.Add(-10 * time.Minute)), ValidUntil: mprT(now.Add(time.Hour)), HTTPStatus: 403,
		ErrorCode: "upstream_forbidden", FailureClass: "account", FailCount: 1, Owner: domain.ProbeOwnerActive,
	}))
	mprMust(t, "probe t1 alpha-model messages", store.UpsertProbe(ctx, domain.Probe{
		TokenID: f.token1.ID, Model: "alpha-model", Protocol: domain.ProtocolMessages, Status: domain.ProbePending,
		Owner: domain.ProbeOwnerFirst,
	}))
	// chC: 父 Key 已停用，但证据本身仍是有效 passed。
	mprMust(t, "probe t2 Alpha chat", store.UpsertProbe(ctx, domain.Probe{
		TokenID: f.token2.ID, Model: "Alpha-Model", Protocol: domain.ProtocolChat, Status: domain.ProbePassed,
		TestedAt: mprT(passedAt1), ValidUntil: mprT(validFar), HTTPStatus: 200, FailureClass: "none", FailCount: 0, Owner: domain.ProbeOwnerActive,
	}))
	// token3 的 greek-model 探测待探测，不在任何航道协议里。
	mprMust(t, "probe t3 greek", store.UpsertProbe(ctx, domain.Probe{
		TokenID: f.token3.ID, Model: "greek-model", Protocol: domain.ProtocolChat, Status: domain.ProbePending,
		Owner: domain.ProbeOwnerActive,
	}))

	// ----- 路由 / 航道 -----
	f.route1, err = store.CreateRoute(ctx, "model-a", domain.StrategyPriority)
	mprMust(t, "create route1", err)
	_, err = store.UpdateRouteSettings(ctx, f.route1.ID, domain.RouteGatewaySettings{
		Strategy: domain.StrategyPriority, MaxAttempts: 4, TimeoutSeconds: 120, AllowConversion: true, AllowContinuation: false,
	}, 0)
	mprMust(t, "route1 settings", err)
	f.route2, err = store.CreateRoute(ctx, "model-b", domain.StrategyPriority)
	mprMust(t, "create route2", err)

	upsertChannel := func(routeID, tokenID int64, upstream string) int64 {
		t.Helper()
		id, err := store.UpsertChannel(ctx, routeID, tokenID, upstream, 0)
		mprMust(t, "upsert channel "+upstream, err)
		return id
	}
	// chA: 协议输入乱序 ["messages","chat"] → 输出固定顺序 [chat,messages]；配置了输入单价（其余未知）。
	f.chA = upsertChannel(f.route1.ID, f.token1.ID, "Alpha-Model")
	mprMust(t, "chA settings", store.UpdateChannelSettings(ctx, f.chA, domain.ChannelGatewaySettings{
		Protocol: domain.ProtocolChat, Protocols: []string{domain.ProtocolMessages, domain.ProtocolChat}, InputPriceMicro: mprI64(1000),
	}))
	// chB: [chat,messages]；无价格。
	f.chB = upsertChannel(f.route1.ID, f.token1.ID, "alpha-model")
	mprMust(t, "chB settings", store.UpdateChannelSettings(ctx, f.chB, domain.ChannelGatewaySettings{
		Protocol: domain.ProtocolChat, Protocols: []string{domain.ProtocolChat, domain.ProtocolMessages},
	}))
	// chC: 父 Key token2 已停用；航道自身 enabled=true，仍返回并保留证据。
	f.chC = upsertChannel(f.route1.ID, f.token2.ID, "Alpha-Model")
	mprMust(t, "chC settings", store.UpdateChannelSettings(ctx, f.chC, domain.ChannelGatewaySettings{
		Protocol: domain.ProtocolChat, Protocols: []string{domain.ProtocolChat},
	}))
	// chD: 只有 Protocol 回退；该 (token, 上游模型, chat) 没有 probe 行 → evidence.chat = null。
	f.chD = upsertChannel(f.route1.ID, f.token1.ID, "Model-X")
	mprMust(t, "chD settings", store.UpdateChannelSettings(ctx, f.chD, domain.ChannelGatewaySettings{Protocol: domain.ProtocolChat}))
	// chE: 航道自身停用、无协议配置 → protocols=[], evidence={}。
	f.chE = upsertChannel(f.route1.ID, f.token1.ID, "No-Proto")
	mprMust(t, "disable chE", store.SetChannelEnabled(ctx, f.chE, false))
	// chF: route2 唯一航道（零请求路由），有协议但无 probe 行。
	f.chF = upsertChannel(f.route2.ID, f.token3.ID, "Greek-Model")
	mprMust(t, "chF settings", store.UpdateChannelSettings(ctx, f.chF, domain.ChannelGatewaySettings{Protocol: domain.ProtocolChat}))

	// ----- 分发 Key -----
	f.key1, err = store.CreateKey(ctx, domain.KeyPolicy{
		Name: "downstream-1", Enabled: true, MaxRate: mgmtF64(0.14), Strategy: "stable_first",
		Scope:  &domain.ModelScope{Mode: "allow", Allow: []string{"gpt-*"}, Exclude: []string{"gpt-image-*"}},
		MaxRPM: 10, MaxInflight: 2,
	}, "hash-DOWNSTREAM-SECRET-1", "cipher-DOWNSTREAM-SECRET-1")
	mprMust(t, "create key1", err)
	f.key2, err = store.CreateKey(ctx, domain.KeyPolicy{
		Name: "downstream-2", Enabled: true, Models: []string{"deepseek-*"},
	}, "hash-DOWNSTREAM-SECRET-2", "cipher-DOWNSTREAM-SECRET-2")
	mprMust(t, "create key2", err)
	// key3 已过期：enabled 折算为 false；没有任何请求 → outcomes {}。
	f.key3, err = store.CreateKey(ctx, domain.KeyPolicy{
		Name: "downstream-expired", Enabled: true, ExpiresAt: mprT(now.Add(-1 * time.Hour)),
	}, "hash-DOWNSTREAM-SECRET-3", "cipher-DOWNSTREAM-SECRET-3")
	mprMust(t, "create key3", err)

	// ----- 请求 / 尝试 -----
	cand := func(channelID int64, reason string) domain.Candidate {
		return domain.Candidate{ChannelID: channelID, Reason: reason}
	}
	newRequest := func(keyID int64, status string, started time.Time, model, protocol, errorCode string, durationMS int64, prompt, completion *int64, candidates ...domain.Candidate) int64 {
		t.Helper()
		data := domain.RequestData{
			KeyName:    "snapshot-key-name",
			Model:      model,
			Protocol:   protocol,
			Decision:   domain.Decision{CapturedAt: started, Candidates: candidates},
			ErrorCode:  errorCode,
			DurationMS: durationMS,
		}
		if prompt != nil || completion != nil {
			data.Usage = &domain.Usage{PromptTokens: prompt, CompletionTokens: completion}
		}
		id, err := store.CreateRequest(ctx, domain.RequestRecord{
			KeyID: keyID, RouteID: f.route1.ID, StartedAt: started, Status: status, Data: data,
		})
		mprMust(t, "create request", err)
		return id
	}
	addAttempt := func(requestID, channelID, tokenID int64, seq int, status string, durationMS, ttftMS int64, errorCode, errorClass string) {
		t.Helper()
		mprMust(t, "add attempt", store.AddAttempt(ctx, domain.Attempt{
			RequestID: requestID, Sequence: seq, TokenID: tokenID, ChannelID: channelID, Status: status,
			Data: domain.AttemptData{DurationMS: durationMS, TTFTMS: ttftMS, ErrorCode: errorCode, ErrorClass: errorClass},
		}))
	}

	// r1: succeeded，chA 成功（duration 800 / ttft 100）。
	r1 := newRequest(f.key1.ID, domain.RequestSucceeded, now.Add(-3*time.Hour), "model-a", "chat", "", 1000, mprI64(100), mprI64(10),
		cand(f.chA, domain.ReasonEligible), cand(f.chB, domain.ReasonEligible), cand(f.chC, domain.ReasonRateAboveMaximum))
	addAttempt(r1, f.chA, f.token1.ID, 1, domain.RequestSucceeded, 800, 100, "", "")
	// r2: succeeded，chA 成功（duration 1600 / ttft 200）。
	r2 := newRequest(f.key1.ID, domain.RequestSucceeded, now.Add(-2*time.Hour), "model-a", "chat", "", 2000, mprI64(200), mprI64(20),
		cand(f.chA, domain.ReasonEligible), cand(f.chB, domain.ReasonEligible), cand(f.chC, domain.ReasonEvidenceFailed))
	addAttempt(r2, f.chA, f.token1.ID, 1, domain.RequestSucceeded, 1600, 200, "", "")
	// r3: succeeded 落在 chB（duration 2500，无 TTFT）。
	r3 := newRequest(f.key1.ID, domain.RequestSucceeded, now.Add(-1*time.Hour), "model-a", "chat", "", 3000, mprI64(300), mprI64(30),
		cand(f.chA, domain.ReasonEligible), cand(f.chB, domain.ReasonRateAboveMaximum), cand(f.chC, domain.ReasonEligible))
	addAttempt(r3, f.chB, f.token1.ID, 1, domain.RequestSucceeded, 2500, 0, "", "")
	// r4: outcome_unknown，chA 结果未知；候选里出现任意/未知 reason code（必须原样透传）。
	r4 := newRequest(f.key1.ID, domain.RequestUnknown, now.Add(-30*time.Minute), "model-a", "chat", "upstream_stream_incomplete", 4000, mprI64(50), mprI64(5),
		cand(f.chA, domain.ReasonEligible), cand(f.chB, domain.ReasonEligible), cand(f.chC, domain.ReasonEligible),
		cand(f.chD, domain.ReasonEligible), cand(f.chE, domain.ReasonChannelDisabled))
	addAttempt(r4, f.chA, f.token1.ID, 1, domain.RequestUnknown, 3500, 0, "upstream_stream_incomplete", "invalid_response")
	// r5: failed，两次尝试：首次 chA（network/upstream_execution_interrupted），末次 chB（upstream_rejected/upstream_request_rejected）。
	r5 := newRequest(f.key1.ID, domain.RequestFailed, now.Add(-20*time.Minute), "model-a", "chat", "upstream_request_rejected", 1200, nil, nil,
		cand(f.chA, domain.ReasonEligible), cand(f.chB, domain.ReasonEligible), cand(f.chC, "cooldown_active"), cand(f.chE, domain.ReasonChannelDisabled))
	addAttempt(r5, f.chA, f.token1.ID, 1, domain.RequestFailed, 300, 0, "upstream_execution_interrupted", "network")
	addAttempt(r5, f.chB, f.token1.ID, 2, domain.RequestFailed, 600, 0, "upstream_request_rejected", "upstream_rejected")
	// r6: cancelled，由 key2 发起（协议 responses），chA 取消。
	r6 := newRequest(f.key2.ID, domain.RequestCancelled, now.Add(-15*time.Minute), "Model-A", "responses", "request_cancelled", 450, nil, nil,
		cand(f.chA, domain.ReasonEligible), cand(f.chB, domain.ReasonEligible))
	addAttempt(r6, f.chA, f.token1.ID, 1, domain.RequestCancelled, 400, 0, "request_cancelled", "cancelled")
	// r7: running，尚无 attempt 行（attempts 可以少于 requests）。
	r7 := newRequest(f.key2.ID, domain.RequestRunning, now.Add(-2*time.Minute), "Model-A", "responses", "", 0, nil, nil,
		cand(f.chA, domain.ReasonEligible), cand(f.chB, domain.ReasonEligible))
	_ = r7
	// r8: succeeded，由 key2 发起，落在 chA。
	r8 := newRequest(f.key2.ID, domain.RequestSucceeded, now.Add(-10*time.Minute), "Model-A", "responses", "", 5000, mprI64(400), mprI64(40),
		cand(f.chA, domain.ReasonEligible), cand(f.chB, domain.ReasonEligible), cand(f.chD, domain.ReasonEligible),
		cand(f.chE, domain.ReasonUpstreamStatusUnverified), cand(f.chC, domain.ReasonEvidenceFailed))
	addAttempt(r8, f.chA, f.token1.ID, 1, domain.RequestSucceeded, 4800, 300, "", "")

	// ----- 探测事件（model_pool_probe_events） -----
	insertEvent := func(tokenID int64, model, protocol, tier, status string, httpStatus int, errorCode, failureClass string, dur int64, at time.Time, costUSD, rate *string) {
		t.Helper()
		var errVal, classVal any
		if errorCode != "" {
			errVal = errorCode
		}
		if failureClass != "" {
			classVal = failureClass
		}
		_, err := store.db.ExecContext(ctx, `
			INSERT INTO model_pool_probe_events(token_id, model, protocol, tier, status, http_status, error_code, failure_class,
				duration_ms, at, account_id, external_id, cost_usd, rate_multiplier, cost_source, client_protocol)
			VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
			tokenID, model, protocol, tier, status, httpStatus, errVal, classVal, dur, FormatTime(at), 0, "", costUSD, rate, "", "")
		mprMust(t, "insert probe event", err)
	}
	insertEvent(f.token1.ID, "Alpha-Model", "chat", "manual", "passed", 200, "", "none", 120, now.Add(-5*time.Minute), mprStr("0.0000009"), mprStr("0.05"))
	insertEvent(f.token1.ID, "Alpha-Model", "messages", "manual", "retry", 502, "upstream_server_error", "transport", 300, now.Add(-4*time.Minute), nil, nil)
	insertEvent(f.token2.ID, "Alpha-Model", "chat", "recovery", "failed", 403, "upstream_forbidden", "account", 50, now.Add(-3*time.Minute), nil, nil)
	insertEvent(f.token3.ID, "Greek-Model", "chat", "first", "passed", 200, "", "none", 80, now.Add(-2*time.Minute), nil, nil)
	return f
}

func TestModelPoolRoutingSnapshotRich(t *testing.T) {
	f := seedModelPoolRouting(t)
	before := mprTotalChanges(t, f.store)
	snap, err := f.store.LoadModelPoolRoutingSnapshot(f.ctx, f.now, f.loc)
	mprMust(t, "load snapshot", err)
	after := mprTotalChanges(t, f.store)
	if before != after {
		t.Fatalf("snapshot load wrote to the database: total_changes %d -> %d", before, after)
	}
	// 再加载一次必须一致（统计确定、与加载次数无关）。
	again, err := f.store.LoadModelPoolRoutingSnapshot(f.ctx, f.now, f.loc)
	mprMust(t, "reload snapshot", err)
	mprAssert(t, "second load equals first", again, snap)

	// ----- meta -----
	mprAssert(t, "meta.title", snap.Meta.Title, "模型池与路由 · 真实运行快照")
	if !snap.Meta.CapturedAtUTC.Equal(f.now) {
		t.Errorf("meta.capturedAtUtc = %v, want %v", snap.Meta.CapturedAtUTC, f.now)
	}
	mprAssert(t, "meta.capturedAtLocal", snap.Meta.CapturedAtLocal, "2026-12-21 22:46:34 +08:00")
	mprAssert(t, "meta.timezone", snap.Meta.Timezone, "Asia/Shanghai")
	mprAssert(t, "meta.schema", snap.Meta.Schema, 2)
	mprAssert(t, "meta.windowLocal", snap.Meta.WindowLocal, "2026-12-21 19:46:34 — 22:44:34")
	mprAssert(t, "meta.window", snap.Meta.Window, "7d")
	if snap.Meta.WindowStartUTC == nil || !snap.Meta.WindowStartUTC.Equal(f.now.Add(-7*24*time.Hour)) {
		t.Errorf("meta.windowStartUtc = %v, want %v", snap.Meta.WindowStartUTC, f.now.Add(-7*24*time.Hour))
	}
	if snap.Meta.Source == "" || strings.Contains(snap.Meta.Source, "quick_check") {
		t.Errorf("meta.source = %q, want honest local read-only description", snap.Meta.Source)
	}

	// ----- overview（整结构核对） -----
	wantOverview := ModelPoolRoutingOverview{
		Sites: 3, SitesEnabled: 3, SitesWithAccounts: 2, SitesWithTraffic: 1,
		Accounts: 2, AccountsEnabled: 2,
		Tokens: 3, TokensEnabled: 2, TokensDisabled: 1, TokensWithCatalog: 2, TokensWithPassed: 2, TokensWithTraffic: 1,
		CatalogRows: 4, CatalogNames: 4,
		Probes: 7, ProbesPassed: 2, ProbesFailed: 1, ProbesRetry: 2, ProbesPending: 2,
		ProbeEvents: 4, ProbeEventsPassed: 2,
		Routes: 2, RoutesEnabled: 2, RoutesWithTraffic: 1, RoutesWithZeroTraffic: 1, RoutesSingleLane: 1,
		Lanes: 6, LanesEnabledFlag: 5, LanesAllProtocolsPass: 1, LanesPartialEvidence: 5, LanesDisabledParent: 1,
		LanesWithTraffic: 2, LanesChosen: 2, LanesObservedEligible: 4, LanesWithRate: 5, LanesWithAnyPrice: 1,
		Requests: 8, Succeeded: 4, Cancelled: 1, OutcomeUnknown: 1, Failed: 1, Running: 1,
		Attempts: 8, AttemptsSucceeded: 4, PromptTokens: 1050, CompletionTokens: 105,
		ReasonTotals: map[string]int{
			domain.ReasonEligible: 19, domain.ReasonRateAboveMaximum: 2, domain.ReasonEvidenceFailed: 2,
			"cooldown_active": 1, domain.ReasonChannelDisabled: 2, domain.ReasonUpstreamStatusUnverified: 1,
		},
		ReasonEvaluations: 27,
		FirstRequestAt:    mprT(f.now.Add(-3 * time.Hour)),
		LastRequestAt:     mprT(f.now.Add(-2 * time.Minute)),
		FirstProbeAt:      mprT(f.now.Add(-5 * time.Minute)),
		LastProbeAt:       mprT(f.now.Add(-2 * time.Minute)),
		Top3Requests:      8,
		Top3SharePct:      mgmtF64(100),
		Anomalies:         4,
	}
	mprAssert(t, "overview", snap.Overview, wantOverview)

	if len(snap.Keys) != 3 || len(snap.Sites) != 3 || len(snap.Accounts) != 2 || len(snap.Tokens) != 3 || len(snap.Routes) != 2 {
		t.Fatalf("collection lengths: keys=%d sites=%d accounts=%d tokens=%d routes=%d", len(snap.Keys), len(snap.Sites), len(snap.Accounts), len(snap.Tokens), len(snap.Routes))
	}

	// ----- keys（分发 Key） -----
	wantKeys := []ModelPoolRoutingKey{
		{
			ID: f.key1.ID, Name: "downstream-1", Enabled: true, MaxRate: mgmtF64(0.14), Strategy: "stable_first",
			ScopeAllow: []string{"gpt-*"}, ScopeExclude: []string{"gpt-image-*"}, MaxRPM: 10, MaxInflight: 2,
			Requests: 5, Succeeded: 3,
			Outcomes: map[string]int{"succeeded": 3, "outcome_unknown": 1, "failed": 1},
			Models:   []string{"model-a"}, Protocols: []string{"chat"},
		},
		{
			ID: f.key2.ID, Name: "downstream-2", Enabled: true, MaxRate: nil, Strategy: "",
			ScopeAllow: []string{"deepseek-*"}, ScopeExclude: []string{}, MaxRPM: 0, MaxInflight: 0,
			Requests: 3, Succeeded: 1,
			Outcomes: map[string]int{"succeeded": 1, "cancelled": 1, "running": 1},
			Models:   []string{"model-a"}, Protocols: []string{"responses"},
		},
		{
			ID: f.key3.ID, Name: "downstream-expired", Enabled: false, MaxRate: nil, Strategy: "",
			ScopeAllow: []string{}, ScopeExclude: []string{}, MaxRPM: 0, MaxInflight: 0,
			Requests: 0, Succeeded: 0, Outcomes: map[string]int{},
			Models: []string{}, Protocols: []string{},
		},
	}
	mprAssert(t, "keys", snap.Keys, wantKeys)

	// ----- sites -----
	wantSites := []ModelPoolRoutingSite{
		{
			ID: f.siteAlpha.ID, Name: "alpha", Platform: domain.PlatformSub2API, Enabled: true,
			Accounts: 1, TokensTotal: 2, TokensEnabled: 1, Attempts: 8, Lanes: 5,
			Discovered: 4, Passed: 2, Probes: 6, Rates: []float64{0.05},
			Balance: mgmtF64(100.5), TodayActualCost: mgmtF64(1.25), Concurrency: mgmtF64(50), SyncedAt: mprT(f.syncedAt),
		},
		{
			ID: f.siteBeta.ID, Name: "beta", Platform: domain.PlatformSub2API, Enabled: true,
			Accounts: 1, TokensTotal: 1, TokensEnabled: 1, Attempts: 0, Lanes: 1,
			Discovered: 0, Passed: 0, Probes: 1, Rates: []float64{},
		},
		{
			ID: f.siteGamma.ID, Name: "gamma", Platform: domain.PlatformSub2API, Enabled: true,
			Accounts: 0, TokensTotal: 0, TokensEnabled: 0, Attempts: 0, Lanes: 0,
			Discovered: 0, Passed: 0, Probes: 0, Rates: []float64{},
		},
	}
	mprAssert(t, "sites", snap.Sites, wantSites)
	// 站点 Inspector 依赖值："探测通过 s.passed/s.probes" 与 overview 同源（sites 合计 = overview）。
	sumSitePassed, sumSiteProbes := 0, 0
	for _, s := range snap.Sites {
		sumSitePassed += s.Passed
		sumSiteProbes += s.Probes
		if s.Passed > s.Probes {
			t.Errorf("site %s passed %d > probes %d", s.Name, s.Passed, s.Probes)
		}
	}
	mprAssert(t, "sites[].passed sum = overview.probesPassed", sumSitePassed, snap.Overview.ProbesPassed)
	mprAssert(t, "sites[].probes sum = overview.probes", sumSiteProbes, snap.Overview.Probes)
	mprAssert(t, "alpha site inspector passed/probes", snap.Sites[0].Passed, 2)
	mprAssert(t, "alpha site inspector probes", snap.Sites[0].Probes, 6)

	// ----- accounts -----
	wantAccounts := []ModelPoolRoutingAccount{
		{
			ID: f.acc1.ID, Name: "acc-alpha", Enabled: true, SiteID: f.siteAlpha.ID, Site: "alpha", EnabledTokens: 1, Tokens: 2,
			SyncedAt: mprT(f.syncedAt), Balance: mgmtF64(100.5), FrozenBalance: mgmtF64(0), Concurrency: mgmtF64(50), RPMLimit: mgmtF64(0),
			UpstreamStatus: mprStr("active"), TodayActualCost: mgmtF64(1.25), TodayOriginalCost: mgmtF64(2.5),
			TodayRequests: mgmtF64(10), TodayTokens: mgmtF64(1000), TotalActualCost: mgmtF64(9.75),
		},
		{
			ID: f.acc2.ID, Name: "acc-beta", Enabled: true, SiteID: f.siteBeta.ID, Site: "beta", EnabledTokens: 1, Tokens: 1,
			// 没有管理快照：金额/时间/状态全部 null，不补 0。
		},
	}
	mprAssert(t, "accounts", snap.Accounts, wantAccounts)

	// ----- tokens -----
	wantTokens := []ModelPoolRoutingToken{
		{
			ID: f.token1.ID, Name: "key-alpha", Enabled: true, SiteID: f.siteAlpha.ID, Site: "alpha", AccountID: f.acc1.ID, Account: "acc-alpha",
			EffectiveRate: mgmtF64(0.05), GroupRate: mgmtF64(0.05), SnapshotRate: mgmtF64(0.04), BillingValidUntil: mprT(f.billingEnd),
			Discovered: 3, Available: 3, EnabledCatalog: 2, CatalogNames: []string{"model-a", "Model-B", "Model-C"},
			Probes:   ModelPoolRoutingProbeCounts{Total: 5, Passed: 1, Failed: 1, Retry: 2, Pending: 1},
			Attempts: 8, Lanes: 4,
		},
		{
			ID: f.token2.ID, Name: "key-alpha-disabled", Enabled: false, SiteID: f.siteAlpha.ID, Site: "alpha", AccountID: f.acc1.ID, Account: "acc-alpha",
			EffectiveRate: mgmtF64(0.35), GroupRate: mgmtF64(0.35), SnapshotRate: mgmtF64(0.35), BillingValidUntil: mprT(f.billingEnd),
			Discovered: 1, Available: 1, EnabledCatalog: 1, CatalogNames: []string{"shared-model"},
			Probes:   ModelPoolRoutingProbeCounts{Total: 1, Passed: 1},
			Attempts: 0, Lanes: 1,
		},
		{
			ID: f.token3.ID, Name: "key-beta", Enabled: true, SiteID: f.siteBeta.ID, Site: "beta", AccountID: f.acc2.ID, Account: "acc-beta",
			// 未配置 token_gateway_settings：倍率/账期未知，不是 0。
			CatalogNames: []string{},
			Probes:       ModelPoolRoutingProbeCounts{Total: 1, Pending: 1},
			Attempts:     0, Lanes: 1,
		},
	}
	mprAssert(t, "tokens", snap.Tokens, wantTokens)

	// ----- routes / lanes -----
	route1, route2 := snap.Routes[0], snap.Routes[1]
	mprAssert(t, "route1.id", route1.ID, f.route1.ID)
	mprAssert(t, "route1.name", route1.Name, "model-a")
	mprAssert(t, "route1.enabled", route1.Enabled, true)
	mprAssert(t, "route1.strategy", route1.Strategy, "priority")
	mprAssert(t, "route1.settings", route1.Settings, ModelPoolRoutingRouteSettings{
		Strategy: "priority", MaxAttempts: 4, TimeoutSeconds: 120, AllowConversion: true, AllowContinuation: false,
	})
	if route1.CreatedAt.IsZero() {
		t.Errorf("route1.createdAt is zero")
	}

	wantDemand := ModelPoolRoutingDemand{
		Total: 8, Succeeded: 4, Cancelled: 1, OutcomeUnknown: 1, Failed: 1, Running: 1,
		CompletionPct: mgmtF64(50.0), PromptTokens: 1050, CompletionTokens: 105,
		AvgDurationMs: mprI64(2750), P50DurationMs: mprI64(2500), P95DurationMs: mprI64(4700),
		P50TtftMs: mprI64(200), P95TtftMs: mprI64(290), TtftSamples: 3,
		FirstAt: mprT(f.now.Add(-3 * time.Hour)), LastAt: mprT(f.now.Add(-2 * time.Minute)),
		Keys:      []string{"downstream-1", "downstream-2"},
		Protocols: []string{"chat", "responses"},
		Reasons: map[string]int{
			domain.ReasonEligible: 19, domain.ReasonRateAboveMaximum: 2, domain.ReasonEvidenceFailed: 2,
			"cooldown_active": 1, domain.ReasonChannelDisabled: 2, domain.ReasonUpstreamStatusUnverified: 1,
		},
		AvgCandidates: mgmtF64(3.4), EligibleLanes: 4, ChosenLanes: 2,
		EligibleIn: map[string]int{itoa64(f.chA): 8, itoa64(f.chB): 7, itoa64(f.chC): 2, itoa64(f.chD): 2},
		ChosenIn:   map[string]int{itoa64(f.chA): 6, itoa64(f.chB): 2},
		Anomalies: []ModelPoolRoutingAnomaly{
			{RequestStatus: "cancelled", ErrorCode: "request_cancelled", ErrorClass: "cancelled", Count: 1},
			{RequestStatus: "failed", ErrorCode: "upstream_request_rejected", ErrorClass: "upstream_rejected", Count: 1},
			{RequestStatus: "outcome_unknown", ErrorCode: "upstream_stream_incomplete", ErrorClass: "invalid_response", Count: 1},
		},
	}
	mprAssert(t, "route1.demand", route1.Demand, wantDemand)

	if len(route1.Lanes) != 5 {
		t.Fatalf("route1 lanes = %d, want 5", len(route1.Lanes))
	}
	// 航道顺序 = channelId 升序（= 创建顺序 chA..chE）。
	mprAssert(t, "lane order", []int64{route1.Lanes[0].ChannelID, route1.Lanes[1].ChannelID, route1.Lanes[2].ChannelID, route1.Lanes[3].ChannelID, route1.Lanes[4].ChannelID},
		[]int64{f.chA, f.chB, f.chC, f.chD, f.chE})

	// chA：协议乱序输入 → 固定输出；messages 的 passed 已过期 → 有效 retry；配置了输入单价。
	laneA := route1.Lanes[0]
	wantLaneA := ModelPoolRoutingLane{
		ChannelID: f.chA, TokenID: f.token1.ID, TokenName: "key-alpha", TokenEnabled: true,
		SiteID: f.siteAlpha.ID, Site: "alpha", AccountID: f.acc1.ID, Account: "acc-alpha",
		UpstreamModel: "Alpha-Model", Priority: 0, Enabled: true,
		Protocols: []string{"chat", "messages"},
		Prices:    ModelPoolRoutingPrices{InputPriceMicro: mprI64(1000)},
		Rate:      mgmtF64(0.05), GroupRate: mgmtF64(0.05), SnapshotRate: mgmtF64(0.04),
		BillingValidUntil: mprT(f.billingEnd),
		Evidence: map[string]*ModelPoolRoutingEvidence{
			"chat": {
				Status: "passed", HTTPStatus: 200, FailureClass: mprStr("none"),
				TestedAt: mprT(f.now.Add(-1 * time.Hour)), ValidUntil: mprT(f.now.Add(23 * time.Hour)),
				FailCount: 0, Owner: "active",
			},
			"messages": {
				Status: "retry", HTTPStatus: 200, FailureClass: mprStr("none"),
				TestedAt: mprT(f.now.Add(-2 * time.Hour)), ValidUntil: mprT(f.now.Add(-1 * time.Minute)),
				FailCount: 0, Owner: "active",
			},
		},
		ObservedEligibleIn: 8, ObservedChosenIn: 6, ObservedReasons: map[string]int{"eligible": 8},
		Actual: ModelPoolRoutingLaneActual{
			Attempts: 6, Succeeded: 3, OutcomeUnknown: 1, Cancelled: 1, Failed: 1,
			CompletionPct: mgmtF64(50.0), P50TtftMs: mprI64(200), P50DurationMs: mprI64(1600), P95DurationMs: mprI64(4480),
			TtftSamples:     3,
			RequestStatuses: map[string]int{"succeeded": 3, "outcome_unknown": 1, "cancelled": 1, "failed": 1},
		},
	}
	mprAssert(t, "lane chA", laneA, wantLaneA)

	// chB：chat failed、messages pending（无时间）；只有一次成功尝试（ttft=0 → 不计样本）。
	laneB := route1.Lanes[1]
	wantLaneB := ModelPoolRoutingLane{
		ChannelID: f.chB, TokenID: f.token1.ID, TokenName: "key-alpha", TokenEnabled: true,
		SiteID: f.siteAlpha.ID, Site: "alpha", AccountID: f.acc1.ID, Account: "acc-alpha",
		UpstreamModel: "alpha-model", Priority: 0, Enabled: true,
		Protocols: []string{"chat", "messages"},
		Prices:    ModelPoolRoutingPrices{},
		Rate:      mgmtF64(0.05), GroupRate: mgmtF64(0.05), SnapshotRate: mgmtF64(0.04),
		BillingValidUntil: mprT(f.billingEnd),
		Evidence: map[string]*ModelPoolRoutingEvidence{
			"chat": {
				Status: "failed", HTTPStatus: 403, ErrorCode: mprStr("upstream_forbidden"), FailureClass: mprStr("account"),
				TestedAt: mprT(f.now.Add(-10 * time.Minute)), ValidUntil: mprT(f.now.Add(time.Hour)),
				FailCount: 1, Owner: "active",
			},
			"messages": {
				Status: "pending", HTTPStatus: 0, FailCount: 0, Owner: "first",
			},
		},
		ObservedEligibleIn: 7, ObservedChosenIn: 2,
		ObservedReasons: map[string]int{"eligible": 7, "effective_rate_above_maximum": 1},
		Actual: ModelPoolRoutingLaneActual{
			Attempts: 2, Succeeded: 1, Failed: 1,
			CompletionPct: mgmtF64(50.0), P50DurationMs: mprI64(2500), P95DurationMs: mprI64(2500),
			TtftSamples: 0, RequestStatuses: map[string]int{"succeeded": 1, "failed": 1},
		},
	}
	mprAssert(t, "lane chB", laneB, wantLaneB)

	// chC：父 Key 停用 → 航道仍返回，tokenEnabled=false，证据仍有效 passed；实际零尝试（completionPct null）。
	laneC := route1.Lanes[2]
	wantLaneC := ModelPoolRoutingLane{
		ChannelID: f.chC, TokenID: f.token2.ID, TokenName: "key-alpha-disabled", TokenEnabled: false,
		SiteID: f.siteAlpha.ID, Site: "alpha", AccountID: f.acc1.ID, Account: "acc-alpha",
		UpstreamModel: "Alpha-Model", Priority: 0, Enabled: true,
		Protocols: []string{"chat"},
		Prices:    ModelPoolRoutingPrices{},
		Rate:      mgmtF64(0.35), GroupRate: mgmtF64(0.35), SnapshotRate: mgmtF64(0.35),
		BillingValidUntil: mprT(f.billingEnd),
		Evidence: map[string]*ModelPoolRoutingEvidence{
			"chat": {
				Status: "passed", HTTPStatus: 200, FailureClass: mprStr("none"),
				TestedAt: mprT(f.now.Add(-1 * time.Hour)), ValidUntil: mprT(f.now.Add(23 * time.Hour)),
				FailCount: 0, Owner: "active",
			},
		},
		ObservedEligibleIn: 2, ObservedChosenIn: 0,
		ObservedReasons: map[string]int{"eligible": 2, "effective_rate_above_maximum": 1, "evidence_failed": 2, "cooldown_active": 1},
		Actual: ModelPoolRoutingLaneActual{
			CompletionPct: nil, TtftSamples: 0, RequestStatuses: map[string]int{},
		},
	}
	mprAssert(t, "lane chC", laneC, wantLaneC)

	// chD：设置了 Protocol 但无 probe 行 → protocols=[chat]，evidence 保留 key 且值为 null。
	laneD := route1.Lanes[3]
	wantLaneD := ModelPoolRoutingLane{
		ChannelID: f.chD, TokenID: f.token1.ID, TokenName: "key-alpha", TokenEnabled: true,
		SiteID: f.siteAlpha.ID, Site: "alpha", AccountID: f.acc1.ID, Account: "acc-alpha",
		UpstreamModel: "Model-X", Priority: 0, Enabled: true,
		Protocols: []string{"chat"},
		Prices:    ModelPoolRoutingPrices{},
		Rate:      mgmtF64(0.05), GroupRate: mgmtF64(0.05), SnapshotRate: mgmtF64(0.04),
		BillingValidUntil:  mprT(f.billingEnd),
		Evidence:           map[string]*ModelPoolRoutingEvidence{"chat": nil},
		ObservedEligibleIn: 2, ObservedChosenIn: 0, ObservedReasons: map[string]int{"eligible": 2},
		Actual: ModelPoolRoutingLaneActual{RequestStatuses: map[string]int{}},
	}
	mprAssert(t, "lane chD", laneD, wantLaneD)
	if ev, ok := laneD.Evidence["chat"]; !ok || ev != nil {
		t.Errorf("lane chD evidence.chat = %v (present=%v), want explicit null", ev, ok)
	}

	// chE：航道自身停用、无协议 → protocols=[] / evidence={}；从未进入候选 → observedReasons {} 非 nil。
	laneE := route1.Lanes[4]
	wantLaneE := ModelPoolRoutingLane{
		ChannelID: f.chE, TokenID: f.token1.ID, TokenName: "key-alpha", TokenEnabled: true,
		SiteID: f.siteAlpha.ID, Site: "alpha", AccountID: f.acc1.ID, Account: "acc-alpha",
		UpstreamModel: "No-Proto", Priority: 0, Enabled: false,
		Protocols: []string{},
		Prices:    ModelPoolRoutingPrices{},
		Rate:      mgmtF64(0.05), GroupRate: mgmtF64(0.05), SnapshotRate: mgmtF64(0.04),
		BillingValidUntil:  mprT(f.billingEnd),
		Evidence:           map[string]*ModelPoolRoutingEvidence{},
		ObservedEligibleIn: 0, ObservedChosenIn: 0,
		ObservedReasons: map[string]int{"channel_disabled": 2, "upstream_status_unverified": 1},
		Actual:          ModelPoolRoutingLaneActual{RequestStatuses: map[string]int{}},
	}
	mprAssert(t, "lane chE", laneE, wantLaneE)

	// route2：零请求路由 —— 需求派生值全部 null/空集合（不是 0.0）；唯一航道有协议无 probe 行。
	mprAssert(t, "route2.id", route2.ID, f.route2.ID)
	mprAssert(t, "route2.strategy", route2.Strategy, "priority")
	mprAssert(t, "route2.settings defaults", route2.Settings, ModelPoolRoutingRouteSettings{
		Strategy: "priority", MaxAttempts: 3, TimeoutSeconds: 300, AllowConversion: false, AllowContinuation: false,
	})
	wantZeroDemand := ModelPoolRoutingDemand{
		CompletionPct: nil, AvgDurationMs: nil, P50DurationMs: nil, P95DurationMs: nil,
		P50TtftMs: nil, P95TtftMs: nil, TtftSamples: 0, FirstAt: nil, LastAt: nil,
		Keys: []string{}, Protocols: []string{}, Reasons: map[string]int{},
		AvgCandidates: nil, EligibleLanes: 0, ChosenLanes: 0,
		EligibleIn: map[string]int{}, ChosenIn: map[string]int{}, Anomalies: []ModelPoolRoutingAnomaly{},
	}
	mprAssert(t, "route2.demand", route2.Demand, wantZeroDemand)
	if len(route2.Lanes) != 1 {
		t.Fatalf("route2 lanes = %d, want 1", len(route2.Lanes))
	}
	wantLaneF := ModelPoolRoutingLane{
		ChannelID: f.chF, TokenID: f.token3.ID, TokenName: "key-beta", TokenEnabled: true,
		SiteID: f.siteBeta.ID, Site: "beta", AccountID: f.acc2.ID, Account: "acc-beta",
		UpstreamModel: "Greek-Model", Priority: 0, Enabled: true,
		Protocols: []string{"chat"}, Prices: ModelPoolRoutingPrices{},
		Rate: nil, GroupRate: nil, SnapshotRate: nil, BillingValidUntil: nil,
		Evidence:           map[string]*ModelPoolRoutingEvidence{"chat": nil},
		ObservedEligibleIn: 0, ObservedChosenIn: 0, ObservedReasons: map[string]int{},
		Actual: ModelPoolRoutingLaneActual{RequestStatuses: map[string]int{}},
	}
	mprAssert(t, "lane chF", route2.Lanes[0], wantLaneF)
	if route2.Lanes[0].Rate != nil || route2.Lanes[0].GroupRate != nil || route2.Lanes[0].SnapshotRate != nil {
		t.Errorf("route2 lane rates = %v/%v/%v, want all nil (unknown, not 0)", route2.Lanes[0].Rate, route2.Lanes[0].GroupRate, route2.Lanes[0].SnapshotRate)
	}

	// ----- hourly（+08:00 自然小时桶，首末桶之间连续） -----
	wantHourly := []ModelPoolRoutingHour{
		{Hour: "12-21 19:00", Succeeded: 1, Total: 1},
		{Hour: "12-21 20:00", Succeeded: 1, Total: 1},
		{Hour: "12-21 21:00", Succeeded: 1, Total: 1},
		{Hour: "12-21 22:00", Succeeded: 1, Cancelled: 1, OutcomeUnknown: 1, Failed: 1, Running: 1, Total: 5},
	}
	mprAssert(t, "hourly", snap.Hourly, wantHourly)

	// ----- recentProbeEvents（最新 24 条，id DESC；名称 JOIN；金额十进制字符串原样） -----
	if len(snap.RecentProbeEvents) != 4 {
		t.Fatalf("recentProbeEvents = %d, want 4", len(snap.RecentProbeEvents))
	}
	wantEvents := []ModelPoolRoutingProbeEvent{
		{TokenID: f.token3.ID, Model: "Greek-Model", Protocol: "chat", Tier: "first", Status: "passed", HTTPStatus: 200,
			FailureClass: mprStr("none"), DurationMs: 80, At: f.now.Add(-2 * time.Minute), TokenName: "key-beta", Site: "beta"},
		{TokenID: f.token2.ID, Model: "Alpha-Model", Protocol: "chat", Tier: "recovery", Status: "failed", HTTPStatus: 403,
			ErrorCode: mprStr("upstream_forbidden"), FailureClass: mprStr("account"), DurationMs: 50, At: f.now.Add(-3 * time.Minute),
			TokenName: "key-alpha-disabled", Site: "alpha"},
		{TokenID: f.token1.ID, Model: "Alpha-Model", Protocol: "messages", Tier: "manual", Status: "retry", HTTPStatus: 502,
			ErrorCode: mprStr("upstream_server_error"), FailureClass: mprStr("transport"), DurationMs: 300, At: f.now.Add(-4 * time.Minute),
			TokenName: "key-alpha", Site: "alpha"},
		{TokenID: f.token1.ID, Model: "Alpha-Model", Protocol: "chat", Tier: "manual", Status: "passed", HTTPStatus: 200,
			FailureClass: mprStr("none"), DurationMs: 120, At: f.now.Add(-5 * time.Minute),
			CostUSD: mprStr("0.0000009"), RateMultiplier: mprStr("0.05"), TokenName: "key-alpha", Site: "alpha"},
	}
	mprAssert(t, "recentProbeEvents", snap.RecentProbeEvents, wantEvents)
}

func itoa64(v int64) string {
	return strconv.FormatInt(v, 10)
}

func mprTotalChanges(t *testing.T, s *Store) int64 {
	t.Helper()
	var n int64
	if err := s.db.QueryRow(`SELECT total_changes()`).Scan(&n); err != nil {
		t.Fatalf("read total_changes: %v", err)
	}
	return n
}

// TestModelPoolRoutingSnapshotEmpty 空库：所有数组为 []（非 null）、计数 0、派生比率/分位数为 null、
// 可空金额/时间/倍率为 null；不 panic、不写库。
func TestModelPoolRoutingSnapshotEmpty(t *testing.T) {
	store, err := Open(filepath.Join(t.TempDir(), "empty.db"))
	mprMust(t, "open store", err)
	t.Cleanup(func() { _ = store.Close() })
	now := time.Date(2026, 12, 21, 14, 46, 34, 0, time.UTC)
	before := mprTotalChanges(t, store)
	snap, err := store.LoadModelPoolRoutingSnapshot(context.Background(), now, time.FixedZone("Asia/Shanghai", 8*3600))
	mprMust(t, "load empty snapshot", err)
	if after := mprTotalChanges(t, store); after != before {
		t.Fatalf("empty snapshot load wrote to the database: %d -> %d", before, after)
	}
	for name, n := range map[string]int{"keys": len(snap.Keys), "sites": len(snap.Sites), "accounts": len(snap.Accounts), "tokens": len(snap.Tokens), "routes": len(snap.Routes), "hourly": len(snap.Hourly), "recentProbeEvents": len(snap.RecentProbeEvents)} {
		if n != 0 {
			t.Errorf("%s length = %d, want 0", name, n)
		}
	}
	mprAssert(t, "empty overview", snap.Overview, ModelPoolRoutingOverview{
		ReasonTotals: map[string]int{},
		// 其余计数都是真实 0；比率/分位数不在这里（在下方单独断言为 null）。
	})
	mprAssert(t, "empty meta.windowLocal", snap.Meta.WindowLocal, "—")
	mprAssert(t, "empty meta.schema", snap.Meta.Schema, 2)
	mprAssert(t, "empty meta.window", snap.Meta.Window, "7d")
	if snap.Meta.WindowStartUTC == nil || !snap.Meta.WindowStartUTC.Equal(now.Add(-7*24*time.Hour)) {
		t.Errorf("empty meta.windowStartUtc = %v, want %v", snap.Meta.WindowStartUTC, now.Add(-7*24*time.Hour))
	}
	mprAssert(t, "empty meta.timezone", snap.Meta.Timezone, "Asia/Shanghai")
	mprAssert(t, "empty meta.title", snap.Meta.Title, "模型池与路由 · 真实运行快照")
	if snap.Overview.Top3SharePct != nil {
		t.Errorf("overview.top3SharePct = %v, want nil for zero requests", *snap.Overview.Top3SharePct)
	}
	// JSON 形状：数组必须是 [] 而不是 null；null 标量保留 null。
	raw, err := json.Marshal(snap)
	mprMust(t, "marshal empty snapshot", err)
	var generic map[string]any
	mprMust(t, "unmarshal empty snapshot", json.Unmarshal(raw, &generic))
	for _, key := range []string{"keys", "sites", "accounts", "tokens", "routes", "hourly", "recentProbeEvents"} {
		arr, ok := generic[key].([]any)
		if !ok || arr == nil {
			t.Errorf("empty snapshot %s = %#v, want JSON array []", key, generic[key])
		}
		if len(arr) != 0 {
			t.Errorf("empty snapshot %s length = %d, want 0", key, len(arr))
		}
	}
	ov := generic["overview"].(map[string]any)
	for _, key := range []string{"firstRequestAt", "lastRequestAt", "firstProbeAt", "lastProbeAt", "top3SharePct"} {
		if v, ok := ov[key]; !ok || v != nil {
			t.Errorf("empty overview.%s = %#v (present=%v), want null", key, v, ok)
		}
	}
	meta := generic["meta"].(map[string]any)
	for _, key := range []string{"title", "capturedAtUtc", "capturedAtLocal", "timezone", "source", "schema", "windowLocal", "window", "windowStartUtc"} {
		if _, ok := meta[key]; !ok {
			t.Errorf("empty meta missing %q", key)
		}
	}
}

// TestModelPoolRoutingSnapshotClosedStore 关闭的 Store 返回错误（处理器据此映射 500 storage_error）。
func TestModelPoolRoutingSnapshotClosedStore(t *testing.T) {
	store, err := Open(filepath.Join(t.TempDir(), "closed.db"))
	mprMust(t, "open store", err)
	mprMust(t, "close store", store.Close())
	_, err = store.LoadModelPoolRoutingSnapshot(context.Background(), time.Now().UTC(), time.UTC)
	if err == nil {
		t.Fatal("LoadModelPoolRoutingSnapshot on closed store returned nil error")
	}
}

// TestModelPoolRoutingSnapshotJSONShape 核对 JSON 键集合与 mockup data.json 完全一致（不增不减），
// 并确认响应中没有任何密钥/凭据/完整 URL/原始错误原文。
func TestModelPoolRoutingSnapshotJSONShape(t *testing.T) {
	f := seedModelPoolRouting(t)
	snap, err := f.store.LoadModelPoolRoutingSnapshot(f.ctx, f.now, f.loc)
	mprMust(t, "load snapshot", err)
	raw, err := json.Marshal(snap)
	mprMust(t, "marshal snapshot", err)
	text := string(raw)
	var generic map[string]any
	mprMust(t, "unmarshal snapshot", json.Unmarshal(raw, &generic))

	mprAssert(t, "top-level keys", mprKeySet(generic), []string{
		"accounts", "hourly", "keys", "meta", "overview", "recentProbeEvents", "routes", "sites", "tokens",
	})
	// meta / overview：与 data.json 完全同键。注意 overview 的字段集合已由整结构断言覆盖，此处核 key 名。
	mprAssert(t, "meta keys", mprKeySet(generic["meta"].(map[string]any)), []string{
		"capturedAtLocal", "capturedAtUtc", "schema", "source", "timezone", "title", "window", "windowLocal", "windowStartUtc",
	})
	wantOverviewKeys := []string{
		"accounts", "accountsEnabled", "anomalies", "attempts", "attemptsSucceeded", "cancelled", "catalogNames", "catalogRows",
		"completionTokens", "failed", "firstProbeAt", "firstRequestAt", "lanes", "lanesAllProtocolsPassed", "lanesChosen",
		"lanesDisabledParent", "lanesEnabledFlag", "lanesObservedEligible", "lanesPartialEvidence", "lanesWithAnyPrice",
		"lanesWithRate", "lanesWithTraffic", "lastProbeAt", "lastRequestAt", "outcomeUnknown", "probeEvents", "probeEventsPassed",
		"probes", "probesFailed", "probesPassed", "probesPending", "probesRetry", "promptTokens", "reasonEvaluations", "reasonTotals",
		"requests", "routes", "routesEnabled", "routesSingleLane", "routesWithTraffic", "routesWithZeroTraffic", "running",
		"sites", "sitesEnabled", "sitesWithAccounts", "sitesWithTraffic", "succeeded", "tokens", "tokensDisabled", "tokensEnabled",
		"tokensWithCatalog", "tokensWithPassed", "tokensWithTraffic", "top3Requests", "top3SharePct",
	}
	mprAssert(t, "overview keys", mprKeySet(generic["overview"].(map[string]any)), wantOverviewKeys)

	arr := func(key string) []any { return generic[key].([]any) }
	obj := func(v any) map[string]any { return v.(map[string]any) }

	mprAssert(t, "keys[] keys", mprKeySet(obj(arr("keys")[0])), []string{
		"enabled", "id", "maxInflight", "maxRate", "maxRpm", "models", "name", "outcomes", "protocols", "requests", "scopeAllow", "scopeExclude", "strategy", "succeeded",
	})
	mprAssert(t, "sites[] keys", mprKeySet(obj(arr("sites")[0])), []string{
		"accounts", "attempts", "balance", "concurrency", "discovered", "enabled", "id", "lanes", "name", "passed", "platform", "probes", "rates", "syncedAt", "todayActualCost", "tokensEnabled", "tokensTotal",
	})
	mprAssert(t, "accounts[] keys", mprKeySet(obj(arr("accounts")[0])), []string{
		"balance", "concurrency", "enabled", "enabledTokens", "frozenBalance", "id", "name", "rpmLimit", "site", "siteId", "syncedAt",
		"todayActualCost", "todayOriginalCost", "todayRequests", "todayTokens", "tokens", "totalActualCost", "upstreamStatus",
	})
	mprAssert(t, "tokens[] keys", mprKeySet(obj(arr("tokens")[0])), []string{
		"account", "accountId", "attempts", "available", "billingValidUntil", "catalogNames", "discovered", "effectiveRate", "enabled",
		"enabledCatalog", "groupRate", "id", "lanes", "name", "probes", "site", "siteId", "snapshotRate",
	})
	mprAssert(t, "tokens[].probes keys", mprKeySet(obj(obj(arr("tokens")[0])["probes"])), []string{"failed", "passed", "pending", "retry", "total"})

	route := obj(arr("routes")[0])
	mprAssert(t, "routes[] keys", mprKeySet(route), []string{"createdAt", "demand", "enabled", "id", "lanes", "name", "settings", "strategy"})
	mprAssert(t, "routes[].settings keys", mprKeySet(obj(route["settings"])), []string{"allowContinuation", "allowConversion", "maxAttempts", "strategy", "timeoutSeconds"})
	mprAssert(t, "routes[].demand keys", mprKeySet(obj(route["demand"])), []string{
		"anomalies", "avgCandidates", "avgDurationMs", "cancelled", "chosenIn", "chosenLanes", "completionPct", "completionTokens",
		"eligibleIn", "eligibleLanes", "failed", "firstAt", "keys", "lastAt", "outcomeUnknown", "p50DurationMs", "p50TtftMs", "p95DurationMs", "p95TtftMs",
		"promptTokens", "protocols", "reasons", "running", "succeeded", "total", "ttftSamples",
	})
	routeLanes := route["lanes"].([]any)
	lane := obj(routeLanes[0])
	mprAssert(t, "routes[].lanes[] keys", mprKeySet(lane), []string{
		"account", "accountId", "actual", "billingValidUntil", "channelId", "enabled", "evidence", "groupRate", "observedChosenIn",
		"observedEligibleIn", "observedReasons", "prices", "priority", "protocols", "rate", "site", "siteId", "snapshotRate",
		"tokenEnabled", "tokenId", "tokenName", "upstreamModel",
	})
	mprAssert(t, "lane.prices keys", mprKeySet(obj(lane["prices"])), []string{"cacheReadPriceMicro", "cacheWritePriceMicro", "inputPriceMicro", "outputPriceMicro"})
	mprAssert(t, "lane.actual keys", mprKeySet(obj(lane["actual"])), []string{
		"attempts", "cancelled", "completionPct", "failed", "outcomeUnknown", "p50DurationMs", "p50TtftMs", "p95DurationMs", "requestStatuses", "succeeded", "ttftSamples",
	})
	evChat := obj(obj(lane["evidence"])["chat"])
	mprAssert(t, "lane.evidence[].keys", mprKeySet(evChat), []string{"error_code", "fail_count", "failure_class", "http_status", "owner", "status", "tested_at", "valid_until"})
	mprAssert(t, "hourly[] keys", mprKeySet(obj(arr("hourly")[0])), []string{"cancelled", "failed", "hour", "outcome_unknown", "running", "succeeded", "total"})
	mprAssert(t, "recentProbeEvents[] keys", mprKeySet(obj(arr("recentProbeEvents")[0])), []string{
		"at", "cost_usd", "duration_ms", "error_code", "failure_class", "http_status", "model", "protocol", "rate_multiplier", "site", "status", "tier", "tokenName", "token_id",
	})
	// 缺 probe 行的协议保留 key 且为 null。
	chDLane := obj(routeLanes[3])
	if v, ok := obj(chDLane["evidence"])["chat"]; !ok || v != nil {
		t.Errorf("chD evidence.chat = %#v (present=%v), want explicit null in JSON", v, ok)
	}
	// 空集合输出 [] / {}，不是 null。
	chEActual := obj(obj(routeLanes[4])["actual"])
	if v, ok := chEActual["requestStatuses"].(map[string]any); !ok || len(v) != 0 {
		t.Errorf("chE actual.requestStatuses = %#v, want {}", chEActual["requestStatuses"])
	}
	zeroRoute := obj(arr("routes")[1])
	zd := obj(zeroRoute["demand"])
	for _, key := range []string{"completionPct", "avgCandidates", "avgDurationMs", "p50DurationMs", "p95DurationMs", "p50TtftMs", "p95TtftMs", "firstAt", "lastAt"} {
		if v, ok := zd[key]; !ok || v != nil {
			t.Errorf("zero route demand.%s = %#v (present=%v), want null", key, v, ok)
		}
	}

	// 脱敏：响应不得包含凭据/密文/哈希/secret/admin token/base_url/原始错误文本。
	forbidden := []string{
		"cipher-ACCOUNT-SECRET-1", "cipher-ACCOUNT-SECRET-2", "cipher-TOKEN-SECRET-1", "cipher-TOKEN-SECRET-2", "cipher-TOKEN-SECRET-3",
		"hash-DOWNSTREAM-SECRET-1", "hash-DOWNSTREAM-SECRET-2", "hash-DOWNSTREAM-SECRET-3", "cipher-DOWNSTREAM-SECRET-1",
		"alpha-secret.example.invalid", "beta-secret.example.invalid", "gamma-secret.example.invalid",
		"key_hash", "keyHash", `"secret"`, `"credential"`, `"base_url"`, `"baseUrl"`, "ciphertext", `"password"`, `"last_error"`,
	}
	for _, needle := range forbidden {
		if strings.Contains(text, needle) {
			t.Errorf("snapshot JSON leaks forbidden content %q", needle)
		}
	}
}

// TestModelPoolRoutingSnapshotWindowFiltersTraffic 验证 FR-UI-034 / DEC-044 的流量窗口：
// 只按请求 started_at_ms 过滤 requests 与 attempts（包含起点，1ms 之外不计），静态供给与探测证据不截断；
// 默认近 7 天，30d 覆盖更早流量，all 保留全量历史。
func TestModelPoolRoutingSnapshotWindowFiltersTraffic(t *testing.T) {
	f := seedModelPoolRouting(t)
	load := func(window domain.RoutingWindow) ModelPoolRoutingSnapshot {
		t.Helper()
		snap, err := f.store.LoadModelPoolRoutingSnapshotWindow(f.ctx, f.now, f.loc, window)
		mprMust(t, "load windowed snapshot", err)
		return snap
	}
	base := load(domain.RoutingWindow7d)
	if base.Meta.Window != "7d" || base.Meta.Schema != 2 || base.Meta.WindowStartUTC == nil {
		t.Fatalf("base meta window/schema/start = %q/%d/%v", base.Meta.Window, base.Meta.Schema, base.Meta.WindowStartUTC)
	}

	createOld := func(started time.Time) {
		t.Helper()
		id, err := f.store.CreateRequest(f.ctx, domain.RequestRecord{
			KeyID: f.key1.ID, RouteID: f.route1.ID, StartedAt: started, Status: domain.RequestSucceeded,
			Data: domain.RequestData{
				KeyName: "old-key", Model: "model-a", Protocol: "chat", DurationMS: 100,
				Decision: domain.Decision{CapturedAt: started, Candidates: []domain.Candidate{{ChannelID: f.chA, Reason: domain.ReasonEligible}}},
			},
		})
		mprMust(t, "create old request", err)
		mprMust(t, "add old attempt", f.store.AddAttempt(f.ctx, domain.Attempt{
			RequestID: id, Sequence: 1, TokenID: f.token1.ID, ChannelID: f.chA, Status: domain.RequestSucceeded,
			Data: domain.AttemptData{DurationMS: 100, TTFTMS: 20},
		}))
	}
	cutoff7 := f.now.Add(-7 * 24 * time.Hour)
	createOld(f.now.Add(-10 * 24 * time.Hour)) // 30d 内、7d 外
	createOld(f.now.Add(-40 * 24 * time.Hour)) // 仅 all 可见
	createOld(cutoff7)                         // 恰在 7d 包含式起点
	createOld(cutoff7.Add(-time.Millisecond))  // 起点前 1ms，7d 不计

	s7 := load(domain.RoutingWindow7d)
	s30 := load(domain.RoutingWindow30d)
	sAll := load(domain.RoutingWindowAll)

	if s7.Overview.Requests != base.Overview.Requests+1 || s7.Overview.Attempts != base.Overview.Attempts+1 || s7.Overview.Succeeded != base.Overview.Succeeded+1 {
		t.Errorf("7d traffic = requests %d attempts %d succeeded %d, want base+1 (%d/%d/%d)", s7.Overview.Requests, s7.Overview.Attempts, s7.Overview.Succeeded, base.Overview.Requests+1, base.Overview.Attempts+1, base.Overview.Succeeded+1)
	}
	if s30.Overview.Requests != base.Overview.Requests+3 || s30.Overview.Attempts != base.Overview.Attempts+3 {
		t.Errorf("30d traffic = requests %d attempts %d, want base+3 (%d/%d)", s30.Overview.Requests, s30.Overview.Attempts, base.Overview.Requests+3, base.Overview.Attempts+3)
	}
	if sAll.Overview.Requests != base.Overview.Requests+4 || sAll.Overview.Attempts != base.Overview.Attempts+4 {
		t.Errorf("all traffic = requests %d attempts %d, want base+4 (%d/%d)", sAll.Overview.Requests, sAll.Overview.Attempts, base.Overview.Requests+4, base.Overview.Attempts+4)
	}

	// 静态供给与探测证据不随流量窗口变化。
	if s7.Overview.Sites != sAll.Overview.Sites || s7.Overview.Tokens != sAll.Overview.Tokens || s7.Overview.Probes != sAll.Overview.Probes || s7.Overview.ProbeEvents != sAll.Overview.ProbeEvents {
		t.Errorf("supply/probe overview changed with window: 7d=%+v all=%+v", s7.Overview, sAll.Overview)
	}
	if len(s7.Routes) != len(sAll.Routes) || len(s7.Keys) != len(sAll.Keys) {
		t.Errorf("static route/key lists changed with window")
	}

	if s30.Meta.Window != "30d" || s30.Meta.WindowStartUTC == nil || !s30.Meta.WindowStartUTC.Equal(f.now.Add(-30*24*time.Hour)) {
		t.Errorf("30d meta window/start = %q/%v", s30.Meta.Window, s30.Meta.WindowStartUTC)
	}
	if sAll.Meta.Window != "all" || sAll.Meta.WindowStartUTC != nil {
		t.Errorf("all meta window/start = %q/%v, want all/nil", sAll.Meta.Window, sAll.Meta.WindowStartUTC)
	}
	if s7.Meta.WindowStartUTC == nil || !s7.Meta.WindowStartUTC.Equal(f.now.Add(-7*24*time.Hour)) {
		t.Errorf("7d meta windowStartUtc = %v, want %v", s7.Meta.WindowStartUTC, f.now.Add(-7*24*time.Hour))
	}
}

// mprKeySet 返回 JSON 对象键的字典序切片。
func mprKeySet(m map[string]any) []string {
	out := make([]string, 0, len(m))
	for k := range m {
		out = append(out, k)
	}
	sort.Strings(out)
	return out
}
