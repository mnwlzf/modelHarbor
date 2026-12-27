package modelpool

import (
	"context"
	"net/http"
	"testing"
	"time"

	"modelharbor/internal/domain"
)

// TestDueRevalidationBeatsOtherModelRecovery 是本次线上事故的回归：
// 同 Key 下模型 A 的已通过探测已到期，模型 B 的失败探测也到期时，必须先复核 A；
// 以前所有 failed/retry 无差别排在 passed 之前，A 会被 B 的无限恢复重试饿到过期。
func TestDueRevalidationBeatsOtherModelRecovery(t *testing.T) {
	server := jsonServer(t, chatOK)
	h := newHarness(t, server.URL, Options{})
	h.setPoolConfig(t, func(cfg *domain.ModelPoolConfig) { cfg.Protocols = []string{domain.ProtocolChat} })

	now := h.clock.Now()
	past := now.Add(-time.Hour)
	validSoon := now.Add(time.Hour)
	h.seedActiveProbe(t, domain.Probe{
		Model: "gpt-6.2-astra", Protocol: domain.ProtocolChat, Status: domain.ProbePassed,
		TestedAt: &past, ValidUntil: &validSoon, DueAt: &past, NextAt: &past, FailCount: 0,
	})
	h.seedActiveProbe(t, domain.Probe{
		Model: "unsupported-other", Protocol: domain.ProtocolMessages, Status: domain.ProbeRetry,
		FailureClass: failureTransport, NextAt: &past, FailCount: 1,
	})

	h.run(t)

	if got := h.adapter.callCount(); got != 1 {
		t.Fatalf("upstream calls = %d, want 1 (only expiring healthy row)", got)
	}
	if paths := h.adapter.requestedPaths(); len(paths) != 1 || paths[0] != "/v1/chat/completions" {
		t.Fatalf("paths = %v, want [/v1/chat/completions] for gpt-6.2-astra revalidation", paths)
	}
	ctx := context.Background()
	healthy, err := h.store.GetProbe(ctx, h.token.ID, "gpt-6.2-astra", domain.ProtocolChat)
	if err != nil {
		t.Fatalf("get revalidated probe: %v", err)
	}
	if healthy.Status != domain.ProbePassed || healthy.TestedAt == nil || healthy.ValidUntil == nil {
		t.Fatalf("healthy row not refreshed: %+v", healthy)
	}
	if d := healthy.ValidUntil.Sub(now); d < 23*time.Hour || d > 25*time.Hour {
		t.Fatalf("revalidated valid_until = %s from now, want ~24h", d)
	}
	other, err := h.store.GetProbe(ctx, h.token.ID, "unsupported-other", domain.ProtocolMessages)
	if err != nil {
		t.Fatalf("get other probe: %v", err)
	}
	if other.Status != domain.ProbeRetry || other.TestedAt != nil {
		t.Fatalf("failed-other must wait while healthy row revalidates: %+v", other)
	}
	decisions := h.decisionsSince(t, now.Add(-time.Minute))
	if len(decisions) == 0 {
		t.Fatal("missing scheduling decision")
	}
	latest := decisions[0]
	if latest.Decision != decisionProbed || latest.Tier != TierRevalidation || latest.Model != "gpt-6.2-astra" ||
		latest.Protocol != domain.ProtocolChat || !latest.Selected || latest.Reason != domain.ProbePassed {
		t.Fatalf("latest decision = %+v, want probed/passed/revalidation with model/protocol selected", latest)
	}
}

// TestRevalidationUsesEarliestDeadlineFirst 验证 P0 桶内按 valid_until（EDF）而非行顺序选择。
func TestRevalidationUsesEarliestDeadlineFirst(t *testing.T) {
	now := time.Now().UTC()
	past := now.Add(-time.Hour)
	later := now.Add(4 * time.Hour)
	earlier := now.Add(time.Hour)
	probes := []domain.Probe{
		{Model: "z-later", Protocol: domain.ProtocolChat, Status: domain.ProbePassed,
			ValidUntil: &later, DueAt: &past, NextAt: &past},
		{Model: "a-earlier", Protocol: domain.ProtocolResponses, Status: domain.ProbePassed,
			ValidUntil: &earlier, DueAt: &past, NextAt: &past},
	}
	work, skip := legacyChooseWork(probes, now, 24*time.Hour, nil)
	if work == nil {
		t.Fatalf("expected revalidation work, skip=%q", skip)
	}
	if work.tier != TierRevalidation || work.probe.Model != "a-earlier" {
		t.Fatalf("picked %s/%s, want a-earlier/revalidation by earliest valid_until", work.probe.Model, work.tier)
	}
}

// TestRecoveryQuotaProtectsHealthyPassedEvidence：legacy 站点共享模式关闭账号预算后，
// 同 Key 已有健康通过证据时到期的失败恢复项最多每 recoveryEvery 个可恢复轮次获得一次执行，
// 其余轮次留下 recovery_budget（FR-POOL-042 的旧回退语义）。
func TestRecoveryQuotaProtectsHealthyPassedEvidence(t *testing.T) {
	server := jsonServer(t, func(string) (int, string) {
		return http.StatusInternalServerError, `{"error":{"message":"boom"}}`
	})
	h := newHarness(t, server.URL, Options{})
	h.setProbeSettings(t, func(s *domain.ProbeSettings) { s.AccountBudget.Enabled = false })
	h.setPoolConfig(t, func(cfg *domain.ModelPoolConfig) { cfg.Protocols = []string{domain.ProtocolChat} })
	now := h.clock.Now()
	past := now.Add(-time.Minute)
	future := now.Add(20 * time.Hour)
	h.seedActiveProbe(t, domain.Probe{
		Model: "healthy", Protocol: domain.ProtocolChat, Status: domain.ProbePassed,
		TestedAt: &past, ValidUntil: &future, DueAt: &future, NextAt: &future,
	})
	h.seedActiveProbe(t, domain.Probe{
		Model: "flaky", Protocol: domain.ProtocolChat, Status: domain.ProbeRetry,
		FailureClass: failureTransport, NextAt: &past, FailCount: 0,
	})

	for round := 1; round < recoveryEvery; round++ {
		h.run(t)
		if got := h.adapter.callCount(); got != 0 {
			t.Fatalf("round %d: recovery must be capped while healthy evidence exists, calls=%d", round, got)
		}
		decisions := h.decisionsSince(t, now.Add(-time.Minute))
		if len(decisions) == 0 || decisions[0].Reason != reasonRecoveryBudget || decisions[0].Decision != decisionSkipped {
			t.Fatalf("round %d: newest decision = %+v, want skipped/%s", round, decisions, reasonRecoveryBudget)
		}
	}
	h.run(t)
	if got := h.adapter.callCount(); got != 1 {
		t.Fatalf("round %d: recovery must get its reserved turn, calls=%d", recoveryEvery, got)
	}
	result, err := h.store.GetProbe(context.Background(), h.token.ID, "flaky", domain.ProtocolChat)
	if err != nil {
		t.Fatalf("get flaky probe: %v", err)
	}
	if result.Status != domain.ProbeRetry || result.FailureClass != failureTransport || result.NextAt == nil ||
		!result.NextAt.After(now) {
		t.Fatalf("recovery attempt result = %+v, want retry/transport with jittered future next_at", result)
	}
	// 一次恢复后配额重新累计：接下来的 recoveryEvery-1 轮又被挡住。
	for round := 1; round < recoveryEvery; round++ {
		h.run(t)
	}
	if got := h.adapter.callCount(); got != 1 {
		t.Fatalf("recovery burst too dense: calls=%d after %d extra rounds, want still 1", got, recoveryEvery-1)
	}
}

// FR-POOL-052 / DEC-052 / GAP-68 线上回归：v2 启用账号预算后，旧 1/4 恢复配额
// 不得再覆盖全局顺序；同一 Key 同时有健康 passed 与到期 retry 时，retry 可立即被选中，
// 不得再产生 recovery_budget 跳过。
func TestV2RecoveryDoesNotUseLegacyQuarterQuota(t *testing.T) {
	server := jsonServer(t, func(string) (int, string) {
		return http.StatusInternalServerError, `{"error":{"message":"boom"}}`
	})
	h := newHarness(t, server.URL, Options{})
	h.setPoolConfig(t, func(cfg *domain.ModelPoolConfig) { cfg.Protocols = []string{domain.ProtocolChat} })
	now := h.clock.Now()
	past := now.Add(-time.Minute)
	future := now.Add(20 * time.Hour)
	h.seedActiveProbe(t, domain.Probe{
		Model: "healthy", Protocol: domain.ProtocolChat, Status: domain.ProbePassed,
		TestedAt: &past, ValidUntil: &future, DueAt: &future, NextAt: &future,
	})
	h.seedActiveProbe(t, domain.Probe{
		Model: "flaky", Protocol: domain.ProtocolChat, Status: domain.ProbeRetry,
		FailureClass: failureTransport, NextAt: &past,
	})
	settings, err := h.store.GetProbeSettings(context.Background())
	if err != nil {
		t.Fatal(err)
	}
	if !settings.AccountBudget.Enabled {
		t.Fatal("test requires v2 account budget enabled")
	}
	h.run(t)
	if got := h.adapter.callCount(); got != 1 {
		t.Fatalf("v2 recovery calls = %d, want 1 immediately without legacy quota", got)
	}
	for _, d := range h.decisionsSince(t, now.Add(-time.Minute)) {
		if d.Reason == reasonRecoveryBudget {
			t.Fatalf("v2 must not emit legacy recovery_budget: %+v", d)
		}
	}
	result, err := h.store.GetProbe(context.Background(), h.token.ID, "flaky", domain.ProtocolChat)
	if err != nil {
		t.Fatal(err)
	}
	if result.Status != domain.ProbeRetry || result.FailureClass != failureTransport ||
		result.NextAt == nil || !result.NextAt.After(now) {
		t.Fatalf("flaky recovery result = %+v, want retry/transport with future next_at", result)
	}
}

// TestCapabilityFailureSleeps24hThen7d：明确的 400 能力失败不再每 10 分钟重试；
// 首次休眠 24h，人工强制复测再次确认后拉长到 7 天。
func TestCapabilityFailureSleeps24hThen7d(t *testing.T) {
	server := jsonServer(t, func(string) (int, string) {
		return http.StatusBadRequest, `{"error":{"message":"unsupported model"}}`
	})
	h := newHarness(t, server.URL, Options{})
	h.setPoolConfig(t, func(cfg *domain.ModelPoolConfig) { cfg.Protocols = []string{domain.ProtocolChat} })
	now := h.clock.Now()
	past := now.Add(-time.Minute)
	h.seedActiveProbe(t, domain.Probe{
		Model: "m-bad", Protocol: domain.ProtocolChat, Status: domain.ProbeRetry,
		FailureClass: failureTransport, NextAt: &past, FailCount: 0,
	})

	h.run(t)
	if got := h.adapter.callCount(); got != 1 {
		t.Fatalf("first capability probe calls=%d, want 1", got)
	}
	first, err := h.store.GetProbe(context.Background(), h.token.ID, "m-bad", domain.ProtocolChat)
	if err != nil {
		t.Fatalf("get probe: %v", err)
	}
	if first.Status != domain.ProbeFailed || first.FailureClass != failureModel || first.NextAt == nil {
		t.Fatalf("first failure = %+v, want failed/model with next_at", first)
	}
	if d := first.NextAt.Sub(now); d < 23*time.Hour || d > 25*time.Hour {
		t.Fatalf("first capability sleep = %s, want ~24h", d)
	}
	if next, _, err := h.store.GetAccountBackoff(context.Background(), h.account.ID); err != nil || next != nil {
		t.Fatalf("model capability failure must not back off account: next=%v err=%v", next, err)
	}

	// 定向人工复测可以跨过休眠，但只重测这一行；再次确认失败后进入 7 天休眠。
	h.worker.TriggerProbe(h.token.ID, "m-bad", domain.ProtocolChat)
	h.run(t)
	if got := h.adapter.callCount(); got != 2 {
		t.Fatalf("targeted recheck calls=%d, want 2", got)
	}
	second, err := h.store.GetProbe(context.Background(), h.token.ID, "m-bad", domain.ProtocolChat)
	if err != nil {
		t.Fatalf("get probe after recheck: %v", err)
	}
	if second.Status != domain.ProbeFailed || second.FailureClass != failureModel || second.NextAt == nil {
		t.Fatalf("second failure = %+v, want failed/model with next_at", second)
	}
	if d := second.NextAt.Sub(now); d < 6*24*time.Hour || d > 8*24*time.Hour {
		t.Fatalf("confirmed capability sleep = %s, want ~7d", d)
	}
	if got := len(mustEvidence(t, h)); got != 0 {
		t.Fatalf("generic 400 on native chat must not fabricate protocol unsupported evidence, got %d rows", got)
	}
}

// TestRepeatedPathForbiddenParksWithoutAccountBackoff：同一路径第三次 403 按路径级拒绝休眠 24h，
// 不写 account backoff、不写协议不支持证据，也不影响同账号其他协议。
func TestRepeatedPathForbiddenParksWithoutAccountBackoff(t *testing.T) {
	server := jsonServer(t, func(string) (int, string) {
		return http.StatusForbidden, `{"error":{"message":"forbidden"}}`
	})
	h := newHarness(t, server.URL, Options{})
	h.setPoolConfig(t, func(cfg *domain.ModelPoolConfig) { cfg.Protocols = []string{domain.ProtocolChat} })
	now := h.clock.Now()
	past := now.Add(-time.Minute)
	h.seedActiveProbe(t, domain.Probe{
		Model: "m-forbidden", Protocol: domain.ProtocolChat, Status: domain.ProbeRetry,
		FailureClass: failureAccount, HTTPStatus: http.StatusForbidden, ErrorCode: errUpstreamForbidden,
		NextAt: &past, FailCount: pathRejectThreshold - 1,
	})

	h.run(t)

	if got := h.adapter.callCount(); got != 1 {
		t.Fatalf("calls=%d, want 1", got)
	}
	probe, err := h.store.GetProbe(context.Background(), h.token.ID, "m-forbidden", domain.ProtocolChat)
	if err != nil {
		t.Fatalf("get probe: %v", err)
	}
	if probe.Status != domain.ProbeFailed || probe.FailureClass != failureModel || probe.HTTPStatus != http.StatusForbidden {
		t.Fatalf("probe = %+v, want failed/model http403 parked", probe)
	}
	if probe.NextAt == nil {
		t.Fatal("parked path failure must have next_at")
	}
	if d := probe.NextAt.Sub(now); d < 23*time.Hour || d > 25*time.Hour {
		t.Fatalf("path-reject sleep = %s, want ~24h", d)
	}
	if next, _, err := h.store.GetAccountBackoff(context.Background(), h.account.ID); err != nil || next != nil {
		t.Fatalf("path-scoped 403 must not set account backoff, next=%v err=%v", next, err)
	}
	if got := len(mustEvidence(t, h)); got != 0 {
		t.Fatalf("repeated 403 must not write capability evidence, got %d rows", got)
	}
	events, err := h.store.ListProbeEvents(context.Background(), h.token.ID, 10)
	if err != nil || len(events) != 1 {
		t.Fatalf("events=%+v err=%v, want 1", events, err)
	}
	if events[0].FailureClass != failureModel || events[0].Status != domain.ProbeFailed || events[0].HTTPStatus != http.StatusForbidden {
		t.Fatalf("parked event = %+v, want failed/model http403", events[0])
	}
}

// TestTriggerOnlyWakesAndTargetedProbeRefreshesOneRow：Trigger 不再把全实例切 manual；
// 定向请求只复核指定 (Key, 模型, 协议)，其他未到期 passed 行保持不动。
func TestTriggerOnlyWakesAndTargetedProbeRefreshesOneRow(t *testing.T) {
	server := jsonServer(t, chatOK)
	h := newHarness(t, server.URL, Options{})
	h.setPoolConfig(t, func(cfg *domain.ModelPoolConfig) { cfg.Protocols = []string{domain.ProtocolChat} })
	now := h.clock.Now()
	past := now.Add(-time.Hour)
	future := now.Add(20 * time.Hour)
	dueLater := now.Add(4 * time.Hour)
	for _, model := range []string{"model-a", "model-b"} {
		h.seedActiveProbe(t, domain.Probe{
			Model: model, Protocol: domain.ProtocolChat, Status: domain.ProbePassed,
			TestedAt: &past, ValidUntil: &future, DueAt: &dueLater, NextAt: &dueLater,
		})
	}

	h.worker.Trigger()
	h.run(t)
	if got := h.adapter.callCount(); got != 0 {
		t.Fatalf("wake-only Trigger must not probe healthy rows before due, got %d calls", got)
	}

	h.worker.TriggerProbe(h.token.ID, "model-a", domain.ProtocolChat)
	h.run(t)
	if got := h.adapter.callCount(); got != 1 {
		t.Fatalf("targeted probe calls=%d, want 1", got)
	}
	a, _ := h.store.GetProbe(context.Background(), h.token.ID, "model-a", domain.ProtocolChat)
	b, _ := h.store.GetProbe(context.Background(), h.token.ID, "model-b", domain.ProtocolChat)
	if a.TestedAt == nil || !a.TestedAt.After(past) {
		t.Fatalf("targeted model was not refreshed: %+v", a)
	}
	if b.TestedAt == nil || !b.TestedAt.Equal(past) || b.ValidUntil == nil || !b.ValidUntil.Equal(future) {
		t.Fatalf("non-targeted model must remain untouched: %+v", b)
	}
	decisions := h.decisionsSince(t, now.Add(-time.Minute))
	if len(decisions) == 0 || decisions[0].Tier != TierManual || decisions[0].Model != "model-a" || !decisions[0].Selected {
		t.Fatalf("newest decision = %+v, want selected manual model-a", decisions)
	}

	// 一次性消费：下一轮没有新的定向请求，不再重复探测未到期的 model-a。
	h.run(t)
	if got := h.adapter.callCount(); got != 1 {
		t.Fatalf("targeted request must be one-shot, calls=%d want 1", got)
	}
}

// TestGovernanceBlockedTokenSkipsProbeUntilBalanceRestores：余额≤0 的管理快照是治理阻塞，
// 不是健康失败；不探测、不扣预算，留下具体 skipped 原因。余额恢复且健康租约仍有效时下一轮直接恢复探测。
func TestGovernanceBlockedTokenSkipsProbeUntilBalanceRestores(t *testing.T) {
	server := jsonServer(t, chatOK)
	h := newHarness(t, server.URL, Options{})
	h.store.SetVault(h.vault)
	h.setPoolConfig(t, func(cfg *domain.ModelPoolConfig) { cfg.Protocols = []string{domain.ProtocolChat} })
	now := h.clock.Now()
	past := now.Add(-time.Hour)
	valid := now.Add(2 * time.Hour)
	h.seedActiveProbe(t, domain.Probe{
		Model: "gpt-6.2-astra", Protocol: domain.ProtocolChat, Status: domain.ProbePassed,
		TestedAt: &past, ValidUntil: &valid, DueAt: &past, NextAt: &past,
	})
	ctx := context.Background()
	zero := 0.0
	blocked := domain.ManagementSnapshot{
		Profile: domain.ManagementProfile{ID: 42, Username: "up-user", Status: "active", Balance: &zero},
	}
	if _, err := h.store.SaveManagementSnapshot(ctx, h.account.ID, blocked, "account-secret", now); err != nil {
		t.Fatalf("save blocked management snapshot: %v", err)
	}

	h.run(t)
	if got := h.adapter.callCount(); got != 0 {
		t.Fatalf("balance-exhausted token must not spend probe calls, got %d", got)
	}
	used, err := h.store.CountOriginReads(ctx, siteOriginKey(h.site.ID), kindProbe, now.Add(-time.Minute))
	if err != nil || used != 0 {
		t.Fatalf("governance-blocked probe spent origin budget: used=%d err=%v", used, err)
	}
	probe, _ := h.store.GetProbe(ctx, h.token.ID, "gpt-6.2-astra", domain.ProtocolChat)
	if probe.TestedAt == nil || !probe.TestedAt.Equal(past) {
		t.Fatalf("blocked probe row must stay untouched: %+v", probe)
	}
	decisions := h.decisionsSince(t, now.Add(-time.Minute))
	if len(decisions) == 0 || decisions[0].Decision != decisionSkipped ||
		decisions[0].Reason != domain.ReasonUpstreamBalanceExhausted {
		t.Fatalf("newest decision = %+v, want skipped/%s", decisions, domain.ReasonUpstreamBalanceExhausted)
	}

	positive := 12.5
	restored := domain.ManagementSnapshot{
		Profile: domain.ManagementProfile{ID: 42, Username: "up-user", Status: "active", Balance: &positive},
	}
	if _, err := h.store.SaveManagementSnapshot(ctx, h.account.ID, restored, "account-secret", now); err != nil {
		t.Fatalf("save restored management snapshot: %v", err)
	}
	h.run(t)
	if got := h.adapter.callCount(); got != 1 {
		t.Fatalf("after balance restored the due healthy row must revalidate, calls=%d", got)
	}
}

// TestTransportRetryDelayHasBoundedJitter：传输退避保留阶梯下界，只叠加 [0,10%] 抖动。
func TestTransportRetryDelayHasBoundedJitter(t *testing.T) {
	for failCount, base := range map[int]time.Duration{
		0: 10 * time.Minute, 1: 20 * time.Minute, 2: 40 * time.Minute, 3: 60 * time.Minute, 9: 60 * time.Minute,
	} {
		maxDelay := base + base/10
		seenJitter := false
		for i := 0; i < 100; i++ {
			got := transportRetryDelay(failCount)
			if got < base || got > maxDelay {
				t.Fatalf("transportRetryDelay(%d)=%s outside [%s,%s]", failCount, got, base, maxDelay)
			}
			if got > base {
				seenJitter = true
			}
		}
		if !seenJitter {
			t.Fatalf("transportRetryDelay(%d) never produced jitter across 100 samples", failCount)
		}
	}
}
