package persistence

import (
	"context"
	"reflect"
	"strconv"
	"testing"
	"time"

	"modelharbor/internal/domain"
)

// FR-POOL-034/038：台账的首探队列必须覆盖全部状态并稳定排序。
func TestListAllFirstQueueCoversAllStatusesSorted(t *testing.T) {
	store, token := openProbeSettingsStore(t)
	ctx := context.Background()
	second, err := store.CreateToken(ctx, domain.UpstreamToken{
		AccountID: token.AccountID, Name: "key-2", Credential: "x", Enabled: true,
	})
	if err != nil {
		t.Fatalf("create second token: %v", err)
	}
	base := time.Date(2026, 12, 21, 10, 0, 0, 0, time.UTC)
	tested := base.Add(-time.Minute)
	rows := []FirstQueueItem{
		{TokenID: token.ID, Model: "z-model", Protocol: domain.ProtocolChat, Status: domain.FirstQueuePending,
			Attempts: 0, NextAt: base, EnqueuedAt: base, ExpiresAt: base.Add(24 * time.Hour), LastError: ""},
		{TokenID: token.ID, Model: "a-model", Protocol: domain.ProtocolChat, Status: domain.FirstQueueDone,
			Attempts: 2, NextAt: base.Add(10 * time.Minute), EnqueuedAt: base.Add(-time.Hour),
			ExpiresAt: base.Add(23 * time.Hour), LastError: "", TestedAt: &tested},
		{TokenID: token.ID, Model: "a-model", Protocol: domain.ProtocolMessages, Status: domain.FirstQueueExpired,
			Attempts: 1, NextAt: base.Add(5 * time.Minute), EnqueuedAt: base.Add(-2 * time.Hour),
			ExpiresAt: base.Add(22 * time.Hour), LastError: "first_expired"},
		{TokenID: second.ID, Model: "a-model", Protocol: domain.ProtocolChat, Status: domain.FirstQueueFailed,
			Attempts: 1, NextAt: base.Add(10 * time.Minute), EnqueuedAt: base, ExpiresAt: base.Add(24 * time.Hour),
			LastError: "upstream_server_error", TestedAt: &tested},
	}
	for _, item := range rows {
		if err := store.SaveFirstQueueItem(ctx, item); err != nil {
			t.Fatalf("save first queue item: %v", err)
		}
	}

	got, err := store.ListAllFirstQueue(ctx)
	if err != nil {
		t.Fatalf("list all first queue: %v", err)
	}
	if len(got) != 4 {
		t.Fatalf("first queue rows = %d, want 4 (all statuses, not only pending): %+v", len(got), got)
	}
	wantOrder := []struct {
		tokenID  int64
		model    string
		protocol string
		status   string
		attempts int
	}{
		{token.ID, "a-model", domain.ProtocolChat, domain.FirstQueueDone, 2},
		{token.ID, "a-model", domain.ProtocolMessages, domain.FirstQueueExpired, 1},
		{token.ID, "z-model", domain.ProtocolChat, domain.FirstQueuePending, 0},
		{second.ID, "a-model", domain.ProtocolChat, domain.FirstQueueFailed, 1},
	}
	for i, w := range wantOrder {
		g := got[i]
		if g.TokenID != w.tokenID || g.Model != w.model || g.Protocol != w.protocol ||
			g.Status != w.status || g.Attempts != w.attempts {
			t.Fatalf("firstQueue[%d] = %+v, want token=%d %s/%s status=%s attempts=%d",
				i, g, w.tokenID, w.model, w.protocol, w.status, w.attempts)
		}
	}
	// 字段保真：空 lastError 保留空串，缺失 testedAt 为 nil，其余时间原样返回。
	if got[0].LastError != "" || got[0].TestedAt == nil || !got[0].TestedAt.Equal(tested) {
		t.Fatalf("done row = %+v, want testedAt=%s and empty lastError", got[0], tested)
	}
	if got[2].LastError != "" || got[2].TestedAt != nil {
		t.Fatalf("pending row = %+v, want testedAt=nil and empty lastError", got[2])
	}
	if got[1].LastError != "first_expired" || !got[1].NextAt.Equal(base.Add(5*time.Minute)) ||
		!got[1].EnqueuedAt.Equal(base.Add(-2*time.Hour)) || !got[1].ExpiresAt.Equal(base.Add(22*time.Hour)) {
		t.Fatalf("expired row = %+v", got[1])
	}
	if got[3].LastError != "upstream_server_error" || got[3].TestedAt == nil {
		t.Fatalf("failed row = %+v", got[3])
	}
}

// FR-POOL-010/038：站点首探用量按最近 60s / 最近 1h 聚合，边界包含、按站点含 0。
func TestListSiteFirstReadUsageWindowBoundaryAndZero(t *testing.T) {
	store, token := openProbeSettingsStore(t)
	ctx := context.Background()
	site1 := token.SiteID
	site2, err := store.CreateSite(ctx, domain.Site{
		Name: "site-2", Platform: domain.PlatformSub2API, BaseURL: "http://127.0.0.1:2", Enabled: true,
	})
	if err != nil {
		t.Fatalf("create site 2: %v", err)
	}
	site3, err := store.CreateSite(ctx, domain.Site{
		Name: "site-3", Platform: domain.PlatformSub2API, BaseURL: "http://127.0.0.1:3", Enabled: true,
	})
	if err != nil {
		t.Fatalf("create site 3: %v", err)
	}

	now := time.Date(2026, 12, 21, 12, 0, 0, 0, time.UTC)
	origin1 := "site:" + strconv.FormatInt(site1, 10)
	origin2 := "site:" + strconv.FormatInt(site2.ID, 10)
	origin3 := "site:" + strconv.FormatInt(site3.ID, 10)
	reads := []struct {
		origin string
		kind   string
		at     time.Time
		count  int
	}{
		{origin1, "probe", now.Add(-30 * time.Second), 2},         // 分钟 + 小时
		{origin1, "probe", now.Add(-60 * time.Second), 5},         // 恰好 60s 边界：包含
		{origin1, "probe", now.Add(-61 * time.Second), 7},         // 仅小时
		{origin1, "probe", now.Add(-time.Hour), 11},               // 恰好 1h 边界：包含
		{origin1, "probe", now.Add(-time.Hour - time.Second), 13}, // 窗口外
		{origin1, "catalog", now.Add(-10 * time.Second), 17},      // 非 probe：不计
		{origin2, "probe", now.Add(-5 * time.Second), 3},          // 另一个站点
		{origin3, "catalog", now.Add(-5 * time.Second), 19},       // 仅非 probe：真实 0
	}
	for _, r := range reads {
		if err := store.AddFirstRead(ctx, r.origin, r.kind, r.at, r.count); err != nil {
			t.Fatalf("add first read: %v", err)
		}
	}
	// 与站点无关的 origin 不得计入任何 siteUsage。
	if err := store.AddFirstRead(ctx, "account:1", "probe", now.Add(-5*time.Second), 100); err != nil {
		t.Fatalf("add account first read: %v", err)
	}

	got, err := store.ListSiteFirstReadUsage(ctx, now)
	if err != nil {
		t.Fatalf("list site first read usage: %v", err)
	}
	if len(got) != 3 {
		t.Fatalf("siteUsage rows = %d, want 3 (one per site incl. zero): %+v", len(got), got)
	}
	want := []ProbeLedgerSiteUsage{
		{SiteID: site1, MinuteUsed: 7, HourUsed: 25},
		{SiteID: site2.ID, MinuteUsed: 3, HourUsed: 3},
		{SiteID: site3.ID, MinuteUsed: 0, HourUsed: 0},
	}
	if !reflect.DeepEqual(got, want) {
		t.Fatalf("siteUsage = %+v, want %+v", got, want)
	}

	// 与现有 CountFirstReads(..., now.Add(-window)) 的 at >= since 口径一致。
	minute, err := store.CountFirstReads(ctx, origin1, "probe", now.Add(-time.Minute))
	if err != nil {
		t.Fatalf("count first reads minute: %v", err)
	}
	hour, err := store.CountFirstReads(ctx, origin1, "probe", now.Add(-time.Hour))
	if err != nil {
		t.Fatalf("count first reads hour: %v", err)
	}
	if minute != got[0].MinuteUsed || hour != got[0].HourUsed {
		t.Fatalf("ledger site1 minute/hour = %d/%d, CountFirstReads = %d/%d",
			got[0].MinuteUsed, got[0].HourUsed, minute, hour)
	}
}

// FR-POOL-010/038：主动探测站点用量按 model_pool_origin_reads 最近 60s / 最近 1h 聚合，
// kind='probe' 才算，边界包含、按站点含 0，结果按 siteId 升序。
func TestListSiteProbeUsageWindowBoundaryAndZero(t *testing.T) {
	store, token := openProbeSettingsStore(t)
	ctx := context.Background()
	site1 := token.SiteID
	site2, err := store.CreateSite(ctx, domain.Site{
		Name: "site-2", Platform: domain.PlatformSub2API, BaseURL: "http://127.0.0.1:2", Enabled: true,
	})
	if err != nil {
		t.Fatalf("create site 2: %v", err)
	}
	site3, err := store.CreateSite(ctx, domain.Site{
		Name: "site-3", Platform: domain.PlatformSub2API, BaseURL: "http://127.0.0.1:3", Enabled: true,
	})
	if err != nil {
		t.Fatalf("create site 3: %v", err)
	}

	now := time.Date(2026, 12, 21, 12, 0, 0, 0, time.UTC)
	origin1 := "site:" + strconv.FormatInt(site1, 10)
	origin2 := "site:" + strconv.FormatInt(site2.ID, 10)
	origin3 := "site:" + strconv.FormatInt(site3.ID, 10)
	reads := []struct {
		origin string
		kind   string
		at     time.Time
		count  int
	}{
		{origin1, "probe", now.Add(-30 * time.Second), 4},        // 分钟 + 小时
		{origin1, "probe", now.Add(-60 * time.Second), 5},        // 恰好 60s 边界：包含
		{origin1, "probe", now.Add(-61 * time.Second), 6},        // 仅小时
		{origin1, "probe", now.Add(-time.Hour), 7},               // 恰好 1h 边界：包含
		{origin1, "probe", now.Add(-time.Hour - time.Second), 8}, // 窗口外
		{origin1, "catalog", now.Add(-10 * time.Second), 9},      // 非 probe：不计
		{origin2, "probe", now.Add(-5 * time.Second), 3},         // 另一个站点
		{origin3, "catalog", now.Add(-5 * time.Second), 2},       // 仅非 probe：真实 0
	}
	for _, r := range reads {
		if err := store.AddOriginRead(ctx, r.origin, r.kind, r.at, r.count); err != nil {
			t.Fatalf("add origin read: %v", err)
		}
	}
	// 与站点无关的 origin 不得计入任何 siteProbeUsage。
	if err := store.AddOriginRead(ctx, "account:1", "probe", now.Add(-5*time.Second), 100); err != nil {
		t.Fatalf("add account origin read: %v", err)
	}

	got, err := store.ListSiteProbeUsage(ctx, now)
	if err != nil {
		t.Fatalf("list site probe usage: %v", err)
	}
	if len(got) != 3 {
		t.Fatalf("siteProbeUsage rows = %d, want 3 (one per site incl. zero): %+v", len(got), got)
	}
	want := []ProbeLedgerSiteUsage{
		{SiteID: site1, MinuteUsed: 9, HourUsed: 22},
		{SiteID: site2.ID, MinuteUsed: 3, HourUsed: 3},
		{SiteID: site3.ID, MinuteUsed: 0, HourUsed: 0},
	}
	if !reflect.DeepEqual(got, want) {
		t.Fatalf("siteProbeUsage = %+v, want %+v", got, want)
	}

	// 与现有 CountOriginReads(..., now.Add(-window)) 的 at >= since 口径一致。
	minute, err := store.CountOriginReads(ctx, origin1, "probe", now.Add(-time.Minute))
	if err != nil {
		t.Fatalf("count origin reads minute: %v", err)
	}
	hour, err := store.CountOriginReads(ctx, origin1, "probe", now.Add(-time.Hour))
	if err != nil {
		t.Fatalf("count origin reads hour: %v", err)
	}
	if minute != got[0].MinuteUsed || hour != got[0].HourUsed {
		t.Fatalf("ledger site1 minute/hour = %d/%d, CountOriginReads = %d/%d",
			got[0].MinuteUsed, got[0].HourUsed, minute, hour)
	}
}

// FR-POOL-038：首探每 Key 今日用量只聚合 at >= since 的 kind='daily' 且 origin='token:<id>' 的记录，
// 同一 Key 多条求和、按 tokenId 升序；非 daily、非 token origin 与窗口外的记录都不计。
func TestListFirstKeyDayUsageAggregatesDailyTokenReads(t *testing.T) {
	store, token := openProbeSettingsStore(t)
	ctx := context.Background()
	second, err := store.CreateToken(ctx, domain.UpstreamToken{
		AccountID: token.AccountID, Name: "key-2", Credential: "x", Enabled: true,
	})
	if err != nil {
		t.Fatalf("create second token: %v", err)
	}
	since := time.Date(2026, 12, 21, 0, 0, 0, 0, time.UTC)
	tokenOrigin := "token:" + strconv.FormatInt(token.ID, 10)
	secondOrigin := "token:" + strconv.FormatInt(second.ID, 10)
	reads := []struct {
		origin string
		kind   string
		at     time.Time
		count  int
	}{
		{tokenOrigin, "daily", since.Add(30 * time.Second), 2},
		{tokenOrigin, "daily", since.Add(10 * time.Minute), 3},
		{tokenOrigin, "daily", since, 1},                          // 恰好 since 边界：包含
		{tokenOrigin, "daily", since.Add(-time.Millisecond), 100}, // 窗口外（昨日）：不计
		{tokenOrigin, "probe", since.Add(time.Minute), 7},         // 非 daily：不计
		{secondOrigin, "daily", since.Add(time.Hour), 4},
		{secondOrigin, "daily", since.Add(-time.Minute), 40}, // 窗口外：不计
		{"site:1", "daily", since.Add(time.Minute), 50},      // 非 token origin：不计
		{"account:1", "daily", since.Add(time.Minute), 60},   // 非 token origin：不计
	}
	for _, r := range reads {
		if err := store.AddFirstRead(ctx, r.origin, r.kind, r.at, r.count); err != nil {
			t.Fatalf("add first read: %v", err)
		}
	}

	got, err := store.ListFirstKeyDayUsage(ctx, since)
	if err != nil {
		t.Fatalf("list first key day usage: %v", err)
	}
	want := []ProbeLedgerTokenUsage{
		{TokenID: token.ID, DayUsed: 6},
		{TokenID: second.ID, DayUsed: 4},
	}
	if !reflect.DeepEqual(got, want) {
		t.Fatalf("firstKeyUsage = %+v, want %+v", got, want)
	}

	// 没有记录时返回非 nil 空切片，调用方可直接序列化为 []。
	empty, err := store.ListFirstKeyDayUsage(ctx, since.Add(24*time.Hour))
	if err != nil {
		t.Fatalf("list empty first key day usage: %v", err)
	}
	if empty == nil || len(empty) != 0 {
		t.Fatalf("empty firstKeyUsage = %#v, want non-nil empty slice", empty)
	}
}

// FR-POOL-034：tokenConfigs 覆盖所有 model_pool_config 行并保留/归一完整 config。
func TestListAllPoolConfigsNormalizesAndCoversAllRows(t *testing.T) {
	store, token := openProbeSettingsStore(t)
	ctx := context.Background()
	second, err := store.CreateToken(ctx, domain.UpstreamToken{
		AccountID: token.AccountID, Name: "key-2", Credential: "x", Enabled: true,
	})
	if err != nil {
		t.Fatalf("create second token: %v", err)
	}
	third, err := store.CreateToken(ctx, domain.UpstreamToken{
		AccountID: token.AccountID, Name: "key-3", Credential: "x", Enabled: true,
	})
	if err != nil {
		t.Fatalf("create third token: %v", err)
	}

	custom := domain.DefaultModelPoolConfig()
	custom.Enabled = false
	custom.AutoProbe = false
	custom.ProbeProfile = "coding"
	custom.ProbeReasoning = true
	custom.ProbeContinuation = true
	custom.RefreshMinutes = 45
	custom.ProbeDailyLimit = 20
	custom.ProbeValidityHours = 12
	custom.ProbeRatePerMinute = 3
	custom.DiscoveryDailyLimit = 5
	custom.RevalidateBeforeHours = 3
	custom.TrafficFreshMinutes = 7
	custom.Protocols = []string{domain.ProtocolChat, domain.ProtocolMessages}
	custom.Strategy = "priority"
	if _, err := store.PutPoolState(ctx, token.ID, custom, nil, 0); err != nil {
		t.Fatalf("put custom pool state: %v", err)
	}
	if _, err := store.PutPoolState(ctx, second.ID, domain.DefaultModelPoolConfig(), nil, 0); err != nil {
		t.Fatalf("put default pool state: %v", err)
	}
	// RecordPoolRefresh 会落一行 config='{}'；读取时须回填 Normalize 默认值（不 panic/不丢行）。
	if err := store.RecordPoolRefresh(ctx, third.ID, time.Date(2026, 12, 21, 10, 0, 0, 0, time.UTC), ""); err != nil {
		t.Fatalf("record pool refresh: %v", err)
	}

	got, err := store.ListAllPoolConfigs(ctx)
	if err != nil {
		t.Fatalf("list all pool configs: %v", err)
	}
	if len(got) != 3 {
		t.Fatalf("pool config rows = %d, want 3: %+v", len(got), got)
	}
	if got[0].TokenID != token.ID || got[1].TokenID != second.ID || got[2].TokenID != third.ID {
		t.Fatalf("pool config order = [%d %d %d], want [%d %d %d]",
			got[0].TokenID, got[1].TokenID, got[2].TokenID, token.ID, second.ID, third.ID)
	}
	if !reflect.DeepEqual(got[0].Config, custom) {
		t.Fatalf("custom config = %+v, want %+v", got[0].Config, custom)
	}
	if !reflect.DeepEqual(got[1].Config, domain.DefaultModelPoolConfig()) {
		t.Fatalf("default config = %+v, want %+v", got[1].Config, domain.DefaultModelPoolConfig())
	}
	var zero domain.ModelPoolConfig
	if !reflect.DeepEqual(got[2].Config, zero.Normalize()) {
		t.Fatalf("empty '{}' config = %+v, want Normalize defaults %+v", got[2].Config, zero.Normalize())
	}
	if got[2].Config.ProbeValidityHours != 24 || got[2].Config.ProbeRatePerMinute != 2 ||
		got[2].Config.DiscoveryDailyLimit != 12 || got[2].Config.RefreshMinutes != 30 ||
		got[2].Config.TrafficFreshMinutes != 10 || len(got[2].Config.Protocols) != 3 {
		t.Fatalf("normalized empty config = %+v", got[2].Config)
	}
}

// FR-POOL-039/038：traffic、account_backoffs、gates 均返回全部行（含已到期），稳定排序。
func TestListAllTrafficBackoffsAndGatesReturnAllRows(t *testing.T) {
	store, token := openProbeSettingsStore(t)
	ctx := context.Background()
	account2, err := store.CreateAccount(ctx, domain.Account{
		SiteID: token.SiteID, Name: "account-2", Credential: "x", Enabled: true,
	})
	if err != nil {
		t.Fatalf("create second account: %v", err)
	}
	token2, err := store.CreateToken(ctx, domain.UpstreamToken{
		AccountID: account2.ID, Name: "key-2", Credential: "x", Enabled: true,
	})
	if err != nil {
		t.Fatalf("create second token: %v", err)
	}
	base := time.Date(2026, 12, 21, 10, 0, 0, 0, time.UTC)

	trafficSeed := []struct {
		tokenID  int64
		model    string
		protocol string
		at       time.Time
	}{
		{token.ID, "z-model", domain.ProtocolMessages, base.Add(-3 * time.Hour)},
		{token.ID, "a-model", domain.ProtocolChat, base.Add(-time.Hour)},
		{token.ID, "a-model", domain.ProtocolMessages, base.Add(-2 * time.Hour)},
		{token2.ID, "a-model", domain.ProtocolChat, base.Add(-4 * time.Hour)},
	}
	for _, r := range trafficSeed {
		if err := store.TouchTraffic(ctx, r.tokenID, r.model, r.protocol, r.at); err != nil {
			t.Fatalf("touch traffic: %v", err)
		}
	}
	traffic, err := store.ListAllTraffic(ctx)
	if err != nil {
		t.Fatalf("list all traffic: %v", err)
	}
	wantTraffic := []ProbeLedgerTraffic{
		{TokenID: token.ID, Model: "a-model", Protocol: domain.ProtocolChat, LastSuccessAt: base.Add(-time.Hour)},
		{TokenID: token.ID, Model: "a-model", Protocol: domain.ProtocolMessages, LastSuccessAt: base.Add(-2 * time.Hour)},
		{TokenID: token.ID, Model: "z-model", Protocol: domain.ProtocolMessages, LastSuccessAt: base.Add(-3 * time.Hour)},
		{TokenID: token2.ID, Model: "a-model", Protocol: domain.ProtocolChat, LastSuccessAt: base.Add(-4 * time.Hour)},
	}
	if !reflect.DeepEqual(traffic, wantTraffic) {
		t.Fatalf("traffic = %+v, want %+v", traffic, wantTraffic)
	}

	if err := store.SetAccountBackoff(ctx, token.AccountID, base.Add(time.Hour), "account_rate_limited"); err != nil {
		t.Fatalf("set account backoff 1: %v", err)
	}
	if err := store.SetAccountBackoff(ctx, account2.ID, base.Add(-time.Hour), ""); err != nil {
		t.Fatalf("set account backoff 2: %v", err)
	}
	backoffs, err := store.ListAllAccountBackoffs(ctx)
	if err != nil {
		t.Fatalf("list all account backoffs: %v", err)
	}
	wantBackoffs := []ProbeLedgerAccountBackoff{
		{AccountID: token.AccountID, NextAt: base.Add(time.Hour), Reason: "account_rate_limited"},
		{AccountID: account2.ID, NextAt: base.Add(-time.Hour), Reason: ""},
	}
	if !reflect.DeepEqual(backoffs, wantBackoffs) {
		t.Fatalf("accountBackoffs = %+v, want %+v (all rows incl. expired)", backoffs, wantBackoffs)
	}

	for origin, next := range map[string]time.Time{
		"site:9":    base.Add(-time.Minute), // 已到期也必须返回
		"account:2": base.Add(2 * time.Hour),
		"site:1":    base.Add(time.Hour),
	} {
		if err := store.SetGate(ctx, origin, next); err != nil {
			t.Fatalf("set gate %s: %v", origin, err)
		}
	}
	gates, err := store.ListAllGates(ctx)
	if err != nil {
		t.Fatalf("list all gates: %v", err)
	}
	wantGates := []ProbeLedgerGate{
		{Origin: "account:2", NextAt: base.Add(2 * time.Hour)},
		{Origin: "site:1", NextAt: base.Add(time.Hour)},
		{Origin: "site:9", NextAt: base.Add(-time.Minute)},
	}
	if !reflect.DeepEqual(gates, wantGates) {
		t.Fatalf("gates = %+v, want %+v", gates, wantGates)
	}
}

// FR-POOL-034/035：recentEvents 每个 (tokenId,model,protocol) 仅最近 3 条原生事件，
// 排除转换链事件，组内 at DESC/id DESC，整体 at DESC/id DESC，空失败字段还原为空串。
func TestListRecentNativeProbeEventsPerPairLatestThree(t *testing.T) {
	store := openTestStore(t)
	ctx := context.Background()
	base := time.Date(2026, 12, 21, 10, 0, 0, 0, time.UTC)
	add := func(tokenID int64, model, protocol, tier, status string, httpStatus int, errCode, failClass string,
		duration int64, at time.Time, client ...string) {
		t.Helper()
		if _, err := store.AddProbeEvent(ctx, tokenID, model, protocol, tier, status, httpStatus,
			errCode, failClass, duration, at, client...); err != nil {
			t.Fatalf("add probe event: %v", err)
		}
	}

	// (1, m-chat, chat)：5 条原生 + 1 条转换事件（转换事件必须被排除）。
	add(1, "m-chat", domain.ProtocolChat, "revalidation", domain.ProbePassed, 200, "", "", 100, base.Add(-10*time.Minute))
	add(1, "m-chat", domain.ProtocolChat, "revalidation", domain.ProbePassed, 200, "", "", 120, base.Add(-5*time.Minute))
	add(1, "m-chat", domain.ProtocolChat, "revalidation", domain.ProbePassed, 200, "", "", 130, base.Add(-2*time.Minute))
	add(1, "m-chat", domain.ProtocolChat, "manual", domain.ProbeFailed, 404,
		"upstream_model_not_found", "model", 140, base.Add(-time.Minute))
	add(1, "m-chat", domain.ProtocolChat, "manual", domain.ProbePassed, 200, "", "", 150, base.Add(-30*time.Second))
	add(1, "m-chat", domain.ProtocolChat, "manual", domain.ProbePassed, 200, "", "", 999,
		base.Add(-20*time.Second), domain.ProtocolMessages)

	// (1, m-chat, messages)：2 条原生 + 1 条转换事件。
	add(1, "m-chat", domain.ProtocolMessages, "revalidation", domain.ProbePassed, 200, "", "", 200, base.Add(-4*time.Minute))
	add(1, "m-chat", domain.ProtocolMessages, "revalidation", domain.ProbePassed, 200, "", "", 210, base.Add(-90*time.Second))
	add(1, "m-chat", domain.ProtocolMessages, "manual", domain.ProbePassed, 200, "", "", 998,
		base.Add(-20*time.Second), domain.ProtocolChat)

	// (2, m-chat, chat)：4 条原生，只留最近 3 条（丢弃 duration=330 的最旧一条）。
	add(2, "m-chat", domain.ProtocolChat, "first", domain.ProbePassed, 200, "", "", 300, base.Add(-3*time.Minute))
	add(2, "m-chat", domain.ProtocolChat, "first", domain.ProbePassed, 200, "", "", 310, base.Add(-6*time.Minute))
	add(2, "m-chat", domain.ProtocolChat, "first", domain.ProbePassed, 200, "", "", 320, base.Add(-7*time.Minute))
	add(2, "m-chat", domain.ProtocolChat, "first", domain.ProbePassed, 200, "", "", 330, base.Add(-8*time.Minute))

	// (4, m-tie, chat)：同一 at 的两条按 id DESC 决胜（后插入的 duration=402 在前）。
	add(4, "m-tie", domain.ProtocolChat, "manual", domain.ProbePassed, 200, "", "", 401, base.Add(-time.Minute))
	add(4, "m-tie", domain.ProtocolChat, "manual", domain.ProbePassed, 200, "", "", 402, base.Add(-time.Minute))
	add(4, "m-tie", domain.ProtocolChat, "manual", domain.ProbePassed, 200, "", "", 403, base.Add(-2*time.Minute))

	// (3, m-chat, chat)：只有转换链事件 → 不出现在台账。
	add(3, "m-chat", domain.ProtocolChat, "manual", domain.ProbePassed, 200, "", "", 888,
		base.Add(-10*time.Second), domain.ProtocolMessages)

	got, err := store.ListRecentNativeProbeEvents(ctx, 3)
	if err != nil {
		t.Fatalf("list recent native probe events: %v", err)
	}
	if len(got) != 11 {
		t.Fatalf("recent events = %d, want 11 (3+2+3+3; conversion excluded): %+v", len(got), got)
	}

	// 整体 at DESC, id DESC；时间相同必须 id 降序。
	for i := 1; i < len(got); i++ {
		prev, cur := got[i-1], got[i]
		if cur.At.After(prev.At) {
			t.Fatalf("events not ordered by at DESC at %d: %s after %s", i, cur.At, prev.At)
		}
		if cur.At.Equal(prev.At) && cur.ID >= prev.ID {
			t.Fatalf("same-at events must be id DESC at %d: prev id=%d cur id=%d", i, prev.ID, cur.ID)
		}
	}

	groups := map[string][]int64{}
	for _, e := range got {
		key := strconv.FormatInt(e.TokenID, 10) + "/" + e.Model + "/" + e.Protocol
		groups[key] = append(groups[key], e.DurationMS)
	}
	wantGroups := map[string][]int64{
		"1/m-chat/chat":     {150, 140, 130},
		"1/m-chat/messages": {210, 200},
		"2/m-chat/chat":     {300, 310, 320},
		"4/m-tie/chat":      {402, 401, 403},
	}
	if !reflect.DeepEqual(groups, wantGroups) {
		t.Fatalf("per-pair latest 3 = %+v, want %+v", groups, wantGroups)
	}

	// 字段保真：空失败字段（NULL）还原为空串；失败事件保留错误码/分类/HTTP/阶段。
	for _, e := range got {
		if e.DurationMS == 999 || e.DurationMS == 998 || e.DurationMS == 888 {
			t.Fatalf("conversion event leaked into recentEvents: %+v", e)
		}
		if e.DurationMS == 330 {
			t.Fatalf("4th oldest event of a pair must be dropped: %+v", e)
		}
		if e.DurationMS == 150 {
			if e.ErrorCode != "" || e.FailureClass != "" {
				t.Fatalf("empty failure fields = %q/%q, want empty strings", e.ErrorCode, e.FailureClass)
			}
			if e.Tier != "manual" || e.Status != domain.ProbePassed || e.HTTPStatus != 200 ||
				!e.At.Equal(base.Add(-30*time.Second)) || e.Protocol != domain.ProtocolChat ||
				e.Model != "m-chat" || e.TokenID != 1 || e.ID <= 0 {
				t.Fatalf("passed event fields = %+v", e)
			}
		}
		if e.DurationMS == 140 {
			if e.Tier != "manual" || e.Status != domain.ProbeFailed || e.HTTPStatus != 404 ||
				e.ErrorCode != "upstream_model_not_found" || e.FailureClass != "model" ||
				!e.At.Equal(base.Add(-time.Minute)) {
				t.Fatalf("failed event fields = %+v", e)
			}
		}
	}
}

// FR-POOL-022/034：decisions24h 全表聚合（>500 行也不截断），空 reason 回退 decision，
// 24h 边界包含，按 count DESC, reason ASC。
func TestListProbeDecisionReasonCounts24hAggregatesWholeTable(t *testing.T) {
	store := openTestStore(t)
	ctx := context.Background()
	base := time.Date(2026, 12, 21, 12, 0, 0, 0, time.UTC)
	add := func(decision, reason, tier string, at time.Time) {
		t.Helper()
		if err := store.AddProbeDecision(ctx, 1, decision, reason, tier, at); err != nil {
			t.Fatalf("add decision: %v", err)
		}
	}

	// 520 条 first_rate_limited（远大于旧读取上限 500）证明是全表聚合而非最近 500 条。
	for i := 0; i < 520; i++ {
		add("skipped", "first_rate_limited", "first", base.Add(-6*time.Hour))
	}
	for i := 0; i < 3; i++ {
		add("skipped", "first_rate_limited", "first", base.Add(-time.Hour))
	}
	for i := 0; i < 2; i++ {
		add("skipped", "first_rate_limited", "first", base.Add(-2*time.Hour))
		add("skipped", "gate_cooldown", "revalidation", base.Add(-3*time.Hour))
		add("skipped", "not_due", "revalidation", base.Add(-4*time.Hour))
	}
	// reason 为 NULL/空串时回退 decision：一条 "probe"，一条 reason=probe（即使 decision 不同）。
	add("probe", "", "", base.Add(-5*time.Hour))
	add("skipped", "probe", "manual", base.Add(-5*time.Hour))
	add("skipped", "", "revalidation", base.Add(-7*time.Hour))                     // → "skipped" 1
	add("skipped", "boundary", "revalidation", base.Add(-24*time.Hour))            // 恰好 24h：包含
	add("skipped", "outside", "revalidation", base.Add(-24*time.Hour-time.Second)) // 24h 外：排除
	add("skipped", "first_rate_limited", "first", base.Add(-25*time.Hour))         // 24h 外：排除

	got, err := store.ListProbeDecisionReasonCounts(ctx, base.Add(-24*time.Hour))
	if err != nil {
		t.Fatalf("list probe decision reason counts: %v", err)
	}
	want := []ProbeDecisionReasonCount{
		{Reason: "first_rate_limited", Count: 525},
		{Reason: "gate_cooldown", Count: 2},
		{Reason: "not_due", Count: 2},
		{Reason: "probe", Count: 2},
		{Reason: "boundary", Count: 1},
		{Reason: "skipped", Count: 1},
	}
	if !reflect.DeepEqual(got, want) {
		t.Fatalf("decisions24h = %+v, want %+v", got, want)
	}

	// 空窗口返回非 nil 空切片。
	empty, err := store.ListProbeDecisionReasonCounts(ctx, base.Add(48*time.Hour))
	if err != nil {
		t.Fatalf("list empty decision counts: %v", err)
	}
	if empty == nil || len(empty) != 0 {
		t.Fatalf("empty decision counts = %#v, want non-nil empty slice", empty)
	}
}

// 所有列表查询在空库上返回非 nil 空切片，供 JSON 输出 [] 而非 null。
func TestProbeLedgerEmptyListQueriesReturnNonNil(t *testing.T) {
	store := openTestStore(t)
	ctx := context.Background()
	now := time.Date(2026, 12, 21, 12, 0, 0, 0, time.UTC)

	if got, err := store.ListAllFirstQueue(ctx); err != nil || got == nil || len(got) != 0 {
		t.Fatalf("ListAllFirstQueue = %#v err=%v, want non-nil empty", got, err)
	}
	if got, err := store.ListAllTraffic(ctx); err != nil || got == nil || len(got) != 0 {
		t.Fatalf("ListAllTraffic = %#v err=%v, want non-nil empty", got, err)
	}
	if got, err := store.ListAllAccountBackoffs(ctx); err != nil || got == nil || len(got) != 0 {
		t.Fatalf("ListAllAccountBackoffs = %#v err=%v, want non-nil empty", got, err)
	}
	if got, err := store.ListAllGates(ctx); err != nil || got == nil || len(got) != 0 {
		t.Fatalf("ListAllGates = %#v err=%v, want non-nil empty", got, err)
	}
	if got, err := store.ListSiteFirstReadUsage(ctx, now); err != nil || got == nil || len(got) != 0 {
		t.Fatalf("ListSiteFirstReadUsage = %#v err=%v, want non-nil empty (no sites)", got, err)
	}
	if got, err := store.ListSiteProbeUsage(ctx, now); err != nil || got == nil || len(got) != 0 {
		t.Fatalf("ListSiteProbeUsage = %#v err=%v, want non-nil empty (no sites)", got, err)
	}
	if got, err := store.ListAllPoolConfigs(ctx); err != nil || got == nil || len(got) != 0 {
		t.Fatalf("ListAllPoolConfigs = %#v err=%v, want non-nil empty", got, err)
	}
	if got, err := store.ListRecentNativeProbeEvents(ctx, 3); err != nil || got == nil || len(got) != 0 {
		t.Fatalf("ListRecentNativeProbeEvents = %#v err=%v, want non-nil empty", got, err)
	}
	if got, err := store.ListProbeDecisionReasonCounts(ctx, now.Add(-24*time.Hour)); err != nil || got == nil || len(got) != 0 {
		t.Fatalf("ListProbeDecisionReasonCounts = %#v err=%v, want non-nil empty", got, err)
	}
}
