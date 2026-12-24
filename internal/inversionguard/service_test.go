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

func TestApplyScanBlockRenewReleaseAndRestore(t *testing.T) {
	now := time.Date(2026, 12, 24, 10, 0, 0, 0, time.UTC)
	inverted := map[int64]map[string]bool{2: {"gpt-x": true}}
	duration, renewBefore := 30*time.Minute, 5*time.Minute

	blocks, added, renewed := applyScan(nil, inverted, now, duration, renewBefore)
	if added != 1 || renewed != 0 || len(blocks) != 1 {
		t.Fatalf("initial scan added=%d renewed=%d blocks=%+v", added, renewed, blocks)
	}
	if blocks[0].State != domain.InversionBlockStateBlocked || blocks[0].Source != domain.InversionBlockSourceAuto ||
		!blocks[0].Until.Equal(now.Add(duration)) {
		t.Fatalf("initial block = %+v", blocks[0])
	}
	// 仍倒挂但剩余充足：不重复写库、不无限后推。
	kept, added, renewed := applyScan(blocks, inverted, now.Add(10*time.Minute), duration, renewBefore)
	if added != 0 || renewed != 0 || !kept[0].Until.Equal(blocks[0].Until) {
		t.Fatalf("no renewal expected while remaining >= renewBefore: %+v", kept)
	}
	// 剩余不足续禁阈值且仍倒挂：续到 now+30m。
	at := now.Add(26 * time.Minute)
	next, added, renewed := applyScan(blocks, inverted, at, duration, renewBefore)
	if added != 0 || renewed != 1 || !next[0].Until.Equal(at.Add(duration)) || next[0].Source != domain.InversionBlockSourceAuto {
		t.Fatalf("renewal = %+v added=%d renewed=%d", next, added, renewed)
	}
	// 不再倒挂（或未知）：不续期，原到期时刻后自然失效。
	cleared, added, renewed := applyScan(next, nil, at.Add(2*time.Minute), duration, renewBefore)
	if added != 0 || renewed != 0 || !cleared[0].Until.Equal(next[0].Until) {
		t.Fatalf("cleared scan must not renew: %+v", cleared)
	}
	last := cleared[0].Until
	if !KeyPolicyActive(cleared, 2, "gpt-x", last.Add(-time.Second)) {
		t.Fatal("block must stay active until its last detection term ends")
	}
	if KeyPolicyActive(cleared, 2, "gpt-x", last) {
		t.Fatal("block must expire at until")
	}

	// 手动解除后的放行窗口：即使仍倒挂也不自动重新禁用。
	released := []domain.InversionBlock{{
		TokenID: 2, Model: "gpt-x", State: domain.InversionBlockStateReleased,
		Source: domain.InversionBlockSourceManual, Until: now.Add(duration),
	}}
	snoozed, added, renewed := applyScan(released, inverted, now.Add(time.Minute), duration, renewBefore)
	if added != 0 || renewed != 0 || snoozed[0].State != domain.InversionBlockStateReleased {
		t.Fatalf("released snooze was overridden: %+v", snoozed)
	}
	// 放行窗口到期且仍倒挂：重新自动禁用 30 分钟。
	afterSnooze := now.Add(duration)
	reblocked, added, renewed := applyScan(snoozed, inverted, afterSnooze, duration, renewBefore)
	if added != 1 || renewed != 0 || reblocked[0].State != domain.InversionBlockStateBlocked ||
		!reblocked[0].Until.Equal(afterSnooze.Add(duration)) {
		t.Fatalf("reblock after snooze = %+v added=%d renewed=%d", reblocked, added, renewed)
	}
}

func KeyPolicyActive(blocks []domain.InversionBlock, tokenID int64, model string, now time.Time) bool {
	return domain.KeyPolicy{InversionBlocks: blocks}.ActiveInversionBlock(tokenID, model, now)
}

// TestScanUnverifiedReportDoesNotBlock 用真实持久层 + 目录快照跑一轮巡检：
// 没有已对账报价时报告为 unverified，按“未知恢复放行”不产生任何自动禁用；已有手动记录
// 在不倒挂/未知时也不被续期或清除（保留到 until 自然过期）。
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
	if res.Added != 0 || res.Renewed != 0 {
		t.Fatalf("unverified report created blocks: %+v", res)
	}
	got, err := store.GetKey(ctx, key.ID)
	if err != nil || len(got.InversionBlocks) != 0 {
		t.Fatalf("unexpected auto blocks: %+v err=%v", got.InversionBlocks, err)
	}
	// 手动记录在未知结论下不续期、到期自动失效。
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
