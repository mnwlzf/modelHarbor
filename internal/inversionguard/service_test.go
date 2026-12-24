package inversionguard

import (
	"context"
	"io"
	"log/slog"
	"path/filepath"
	"testing"
	"time"

	"modelharbor/internal/bizclock"
	"modelharbor/internal/catalog"
	"modelharbor/internal/domain"
	"modelharbor/internal/downstreamcheck"
	"modelharbor/internal/persistence"
)

func TestInvertedTriplesMatchesPerModelPageVerdict(t *testing.T) {
	report := downstreamcheck.Report{Pairs: []downstreamcheck.Pair{{
		DownstreamKeyID: 1, UpstreamTokenID: 2,
		Classes: []downstreamcheck.PairClass{
			{Model: "Model-A", Status: "below", WeightedStatus: "inverted"},
			{Model: "Model-B", Status: "unavailable", WeightedStatus: "unavailable"},
			{Model: "model-c", Status: "inverted", WeightedStatus: "below"},
			{Model: "model-d", Status: "equal", WeightedStatus: "below"},
		},
	}}}
	got := InvertedTriples(report)
	models := got[1][2]
	if len(models) != 2 || !models["model-a"] || !models["model-c"] {
		t.Fatalf("inverted models = %+v, want model-a/model-c only", models)
	}
	if models["model-b"] || models["model-d"] {
		t.Fatalf("unknown/equal models must not be marked inverted: %+v", models)
	}
}

func KeyPolicyActive(blocks []domain.InversionBlock, tokenID int64, model string, now time.Time) bool {
	return domain.KeyPolicy{InversionBlocks: blocks}.ActiveInversionBlock(tokenID, model, now)
}

func freshMap(inverted, evaluated bool, latest time.Time) map[blockRef]freshResult {
	return map[blockRef]freshResult{
		{tokenID: 2, model: "gpt-x"}: {evaluated: evaluated, inverted: inverted, latest: latest},
	}
}

// 半开生命周期：30 分钟禁用期内不提前续禁；到期无条件恢复放行进入 observing；
// 旧窗口结论（inverted 仍为 true）不得重新禁用；只认恢复后新对账证据。
func TestApplyScanHalfOpenLifecycle(t *testing.T) {
	now := time.Date(2026, 12, 24, 10, 0, 0, 0, time.UTC)
	inverted := map[int64]map[string]bool{2: {"gpt-x": true}}
	duration := domain.InversionBlockDuration

	blocks, added, reblocked := applyScan(nil, inverted, nil, now, duration)
	if added != 1 || reblocked != 0 || len(blocks) != 1 {
		t.Fatalf("initial scan added=%d reblocked=%d blocks=%+v", added, reblocked, blocks)
	}
	if blocks[0].State != domain.InversionBlockStateBlocked || blocks[0].Source != domain.InversionBlockSourceAuto ||
		!blocks[0].Until.Equal(now.Add(duration)) {
		t.Fatalf("initial block = %+v", blocks[0])
	}
	// 禁用期内即使全局窗口仍倒挂，也不得提前续期或后推 Until。
	for _, at := range []time.Time{now.Add(10 * time.Minute), now.Add(25 * time.Minute), now.Add(29 * time.Minute)} {
		kept, a, r := applyScan(blocks, inverted, nil, at, duration)
		if a != 0 || r != 0 || len(kept) != 1 || kept[0].State != domain.InversionBlockStateBlocked ||
			!kept[0].Until.Equal(blocks[0].Until) {
			t.Fatalf("active block changed at %v (old-data renewal must not happen): %+v added=%d reblocked=%d", at, kept, a, r)
		}
	}
	if !KeyPolicyActive(blocks, 2, "gpt-x", now.Add(duration-time.Nanosecond)) {
		t.Fatal("block must be active before Until")
	}

	// 到期时刻：旧窗口仍为 inverted，但没有任何恢复后的新证据 → 无条件恢复放行（observing）。
	restored, a, r := applyScan(blocks, inverted, nil, now.Add(duration), duration)
	if a != 0 || r != 0 || len(restored) != 1 {
		t.Fatalf("restore at expiry: added=%d reblocked=%d blocks=%+v", a, r, restored)
	}
	if restored[0].State != domain.InversionBlockStateObserving || !restored[0].Until.IsZero() ||
		!restored[0].ObserveAfter.Equal(now.Add(duration)) {
		t.Fatalf("restored state = %+v, want observing with watermark at original Until", restored[0])
	}
	if KeyPolicyActive(restored, 2, "gpt-x", now.Add(duration)) {
		t.Fatal("restored observing state must allow traffic")
	}

	// 观察态没有新证据（即使旧全局窗口仍倒挂）：继续保持放行，不重新禁用。
	held, a, r := applyScan(restored, inverted, nil, now.Add(40*time.Minute), duration)
	if a != 0 || r != 0 || len(held) != 1 || held[0].State != domain.InversionBlockStateObserving ||
		!held[0].ObserveAfter.Equal(now.Add(duration)) {
		t.Fatalf("observing without fresh evidence changed: %+v added=%d reblocked=%d", held, a, r)
	}

	// 恢复后新流量已对账，且新证据显示已恢复：保持放行，水位推进到最新证据时间。
	firstTraffic := now.Add(42 * time.Minute)
	recovered, a, r := applyScan(held, inverted, freshMap(false, true, firstTraffic), now.Add(43*time.Minute), duration)
	if a != 0 || r != 0 || len(recovered) != 1 || recovered[0].State != domain.InversionBlockStateObserving ||
		!recovered[0].ObserveAfter.Equal(firstTraffic) {
		t.Fatalf("fresh recovered evidence = %+v added=%d reblocked=%d", recovered, a, r)
	}
	if KeyPolicyActive(recovered, 2, "gpt-x", now.Add(43*time.Minute)) {
		t.Fatal("recovered evidence must keep traffic allowed")
	}

	// 之后的新对账证据仍倒挂：重新禁用 30 分钟。
	reblockAt := now.Add(50 * time.Minute)
	secondTraffic := now.Add(49 * time.Minute)
	reblockedBlocks, a, r := applyScan(recovered, inverted, freshMap(true, true, secondTraffic), reblockAt, duration)
	if a != 0 || r != 1 || len(reblockedBlocks) != 1 || reblockedBlocks[0].State != domain.InversionBlockStateBlocked ||
		reblockedBlocks[0].Source != domain.InversionBlockSourceAuto || !reblockedBlocks[0].Until.Equal(reblockAt.Add(duration)) {
		t.Fatalf("fresh inverted evidence must reblock 30m: %+v added=%d reblocked=%d", reblockedBlocks, a, r)
	}
	// 新禁用必须完整走完 30 分钟；到期再次恢复观察。
	keptSecond := reblockedBlocks[0].Until.Add(-time.Second)
	if got, _, _ := applyScan(reblockedBlocks, inverted, nil, keptSecond, duration); got[0].State != domain.InversionBlockStateBlocked {
		t.Fatalf("second block ended early: %+v", got[0])
	}
	restoredAgain, _, _ := applyScan(reblockedBlocks, inverted, nil, reblockedBlocks[0].Until, duration)
	if restoredAgain[0].State != domain.InversionBlockStateObserving ||
		!restoredAgain[0].ObserveAfter.Equal(reblockedBlocks[0].Until) {
		t.Fatalf("second restore = %+v", restoredAgain[0])
	}
}

func TestApplyScanReleasedWindowAndFreshEvidence(t *testing.T) {
	now := time.Date(2026, 12, 24, 10, 0, 0, 0, time.UTC)
	inverted := map[int64]map[string]bool{2: {"gpt-x": true}}
	duration := domain.InversionBlockDuration

	// 手动解除：released 30 分钟放行窗口，ObserveAfter 为放行起点。
	released := []domain.InversionBlock{{
		TokenID: 2, Model: "gpt-x", State: domain.InversionBlockStateReleased,
		Source: domain.InversionBlockSourceManual, Until: now.Add(duration), ObserveAfter: now,
	}}
	// 窗口内即使仍倒挂（fresh 仍为倒挂）也不重新禁用。
	windowFresh := freshMap(true, true, now.Add(5*time.Minute))
	inWindow, a, r := applyScan(released, inverted, windowFresh, now.Add(10*time.Minute), duration)
	if a != 0 || r != 0 || len(inWindow) != 1 || inWindow[0].State != domain.InversionBlockStateReleased ||
		!inWindow[0].Until.Equal(now.Add(duration)) {
		t.Fatalf("released window was overridden: %+v added=%d reblocked=%d", inWindow, a, r)
	}
	// 放行窗口到期、期间新流量仍倒挂 → 重新禁用 30 分钟。
	reblockAt := now.Add(duration)
	reblocked, a, r := applyScan(released, inverted, freshMap(true, true, now.Add(20*time.Minute)), reblockAt, duration)
	if a != 0 || r != 1 || reblocked[0].State != domain.InversionBlockStateBlocked ||
		!reblocked[0].Until.Equal(reblockAt.Add(duration)) {
		t.Fatalf("released expiry with fresh inverted = %+v added=%d reblocked=%d", reblocked, a, r)
	}
	// 放行窗口到期、没有新证据（即使旧全局窗口仍倒挂）→ 观察放行，水位仍是放行起点。
	observed, a, r := applyScan(released, inverted, nil, reblockAt, duration)
	if a != 0 || r != 0 || observed[0].State != domain.InversionBlockStateObserving ||
		!observed[0].ObserveAfter.Equal(now) || !observed[0].Until.IsZero() {
		t.Fatalf("released expiry without fresh evidence = %+v added=%d reblocked=%d", observed, a, r)
	}
	// 放行窗口到期、期间新证据显示已恢复 → 观察放行，水位推进到最新证据时间。
	latest := now.Add(25 * time.Minute)
	recovered, a, r := applyScan(released, inverted, freshMap(false, true, latest), reblockAt, duration)
	if a != 0 || r != 0 || recovered[0].State != domain.InversionBlockStateObserving ||
		!recovered[0].ObserveAfter.Equal(latest) {
		t.Fatalf("released expiry recovered = %+v added=%d reblocked=%d", recovered, a, r)
	}
	// 仅有 observing 记录时，全局旧窗口的 inverted 不能绕过水位再次首次发现。
	observedOnly := []domain.InversionBlock{{
		TokenID: 2, Model: "gpt-x", State: domain.InversionBlockStateObserving, ObserveAfter: now,
	}}
	held, a, r := applyScan(observedOnly, inverted, nil, now.Add(time.Hour), duration)
	if a != 0 || r != 0 || len(held) != 1 || held[0].State != domain.InversionBlockStateObserving {
		t.Fatalf("old global inverted bypassed observing watermark: %+v added=%d reblocked=%d", held, a, r)
	}
}

// TestScanUnverifiedReportDoesNotBlock 用真实持久层 + 目录快照跑一轮巡检：
// 没有已对账报价时报告为 unverified，不产生自动禁用；已有手动记录在未到期前不被改动。
func TestScanUnverifiedReportDoesNotBlock(t *testing.T) {
	dir := t.TempDir()
	store, err := persistence.Open(filepath.Join(dir, "guard.db"))
	if err != nil {
		t.Fatalf("open store: %v", err)
	}
	t.Cleanup(func() { _ = store.Close() })
	ctx := context.Background()
	site, err := store.CreateSite(ctx, domain.Site{Name: "site", Platform: domain.PlatformSub2API, BaseURL: "https://up.example.com", Enabled: true})
	if err != nil {
		t.Fatalf("site: %v", err)
	}
	account, err := store.CreateAccount(ctx, domain.Account{SiteID: site.ID, Name: "acc", Credential: "enc", Enabled: true})
	if err != nil {
		t.Fatalf("account: %v", err)
	}
	rate := 0.06
	token, err := store.CreateToken(ctx, domain.UpstreamToken{AccountID: account.ID, Name: "tok", Credential: "enc", Enabled: true})
	if err != nil {
		t.Fatalf("token: %v", err)
	}
	if err := store.PutTokenSettings(ctx, token.ID, domain.TokenGatewaySettings{BillingMode: domain.BillingUnknown, SnapshotRate: &rate}); err != nil {
		t.Fatalf("token settings: %v", err)
	}
	route, err := store.CreateRoute(ctx, "gpt-test", domain.StrategyPriority)
	if err != nil {
		t.Fatalf("route: %v", err)
	}
	if _, err := store.UpsertChannel(ctx, route.ID, token.ID, "gpt-test", 0); err != nil {
		t.Fatalf("channel: %v", err)
	}
	maxRate := 0.14
	key, err := store.CreateKey(ctx, domain.KeyPolicy{
		Name: "open", Enabled: true, MaxRate: &maxRate, Scope: &domain.ModelScope{Mode: "all"},
	}, "guard-hash", "secret")
	if err != nil {
		t.Fatalf("key: %v", err)
	}
	clock := bizclock.New(time.UTC)
	cat := catalog.New(store, clock)
	svc := &Service{Store: store, Catalog: cat, Clock: clock, Logger: slog.New(slog.NewTextHandler(io.Discard, nil))}
	res, err := svc.Scan(ctx)
	if err != nil {
		t.Fatalf("scan: %v", err)
	}
	if res.Added != 0 || res.Reblocked != 0 {
		t.Fatalf("unverified report created blocks: %+v", res)
	}
	got, err := store.GetKey(ctx, key.ID)
	if err != nil || len(got.InversionBlocks) != 0 {
		t.Fatalf("unexpected auto blocks: %+v err=%v", got.InversionBlocks, err)
	}
	// 未到期的手动记录在未知结论下保持原 Until，不提前续期也不提前解除。
	now := clock.Now()
	blocked, err := store.DisableKeyInversionBlock(ctx, key.ID, token.ID, "gpt-test", now)
	if err != nil || len(blocked.InversionBlocks) != 1 {
		t.Fatalf("manual block: %+v err=%v", blocked.InversionBlocks, err)
	}
	if _, err := svc.Scan(ctx); err != nil {
		t.Fatalf("second scan: %v", err)
	}
	got, err = store.GetKey(ctx, key.ID)
	if err != nil || len(got.InversionBlocks) != 1 || !got.InversionBlocks[0].Until.Equal(blocked.InversionBlocks[0].Until) {
		t.Fatalf("manual block should stay until its original expiry: %+v err=%v", got.InversionBlocks, err)
	}
}
