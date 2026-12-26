package modelpool

import (
	"context"
	"testing"
	"time"

	"modelharbor/internal/domain"
)

// 图像类类别策略（FR-POOL-048）：默认有效期 168h、可关闭、覆盖 K=1，
// 文本类在默认设置下仍走旧 24h。
func TestImageProbeUsesSevenDayValidity(t *testing.T) {
	server := jsonServer(t, chatOK)
	h := newHarness(t, server.URL, Options{})
	h.setPoolConfig(t, func(cfg *domain.ModelPoolConfig) {
		cfg.Protocols = []string{domain.ProtocolChat}
	})
	past := h.clock.Now().Add(-time.Minute)
	h.seedActiveProbe(t, domain.Probe{
		Model: "gpt-image-1", Protocol: domain.ProtocolChat, Status: domain.ProbeRetry, NextAt: &past,
	})

	h.run(t)

	probe, err := h.store.GetProbe(context.Background(), h.token.ID, "gpt-image-1", domain.ProtocolChat)
	if err != nil {
		t.Fatalf("get image probe: %v", err)
	}
	if probe.Status != domain.ProbePassed || probe.TestedAt == nil || probe.ValidUntil == nil {
		t.Fatalf("image probe = %+v, want passed", probe)
	}
	if got := probe.ValidUntil.Sub(*probe.TestedAt); got != 168*time.Hour {
		t.Fatalf("image validity = %s, want 168h", got)
	}
	wantDue := probe.ValidUntil.Add(-56 * time.Hour)
	if probe.DueAt == nil || !probe.DueAt.Equal(wantDue) {
		t.Fatalf("image due_at = %v, want %v", probe.DueAt, wantDue)
	}
}

func TestImageProbeClassCanBeDisabledButManualWorks(t *testing.T) {
	server := jsonServer(t, chatOK)
	h := newHarness(t, server.URL, Options{})
	h.setPoolConfig(t, func(cfg *domain.ModelPoolConfig) {
		cfg.Protocols = []string{domain.ProtocolChat}
	})
	h.setProbeSettings(t, func(s *domain.ProbeSettings) {
		s.ImagePolicy.Enabled = false
	})
	past := h.clock.Now().Add(-time.Minute)
	h.seedActiveProbe(t, domain.Probe{
		Model: "gpt-image-1", Protocol: domain.ProtocolChat, Status: domain.ProbeRetry, NextAt: &past,
	})

	h.run(t)
	if got := h.adapter.callCount(); got != 0 {
		t.Fatalf("disabled image class made %d calls, want 0", got)
	}
	probe, err := h.store.GetProbe(context.Background(), h.token.ID, "gpt-image-1", domain.ProtocolChat)
	if err != nil || probe.TestedAt != nil || probe.Status != domain.ProbeRetry {
		t.Fatalf("disabled image class must preserve seeded probe, got %+v err=%v", probe, err)
	}

	h.worker.TriggerProbe(h.token.ID, "gpt-image-1", domain.ProtocolChat)
	h.run(t)
	if got := h.adapter.callCount(); got != 1 {
		t.Fatalf("manual image probe should still run once, got %d calls", got)
	}
}

func TestImageCoverageKKeepsOnlyOneHealthyKeyPerSiteModel(t *testing.T) {
	server := jsonServer(t, chatOK)
	h := newHarness(t, server.URL, Options{})
	ctx := context.Background()
	h.setPoolConfig(t, func(cfg *domain.ModelPoolConfig) {
		cfg.Protocols = []string{domain.ProtocolChat}
	})
	second, err := h.store.CreateToken(ctx, domain.UpstreamToken{
		AccountID: h.account.ID, Name: "mock-key-2", Credential: mustEncrypt(t, h, "sk-mock-token-2"), Enabled: true,
	})
	if err != nil {
		t.Fatalf("create second token: %v", err)
	}
	if err := h.store.PutTokenSettings(ctx, second.ID, domain.TokenGatewaySettings{BillingMode: domain.BillingBalance}); err != nil {
		t.Fatalf("put second token settings: %v", err)
	}
	cfg := domain.DefaultModelPoolConfig()
	cfg.Protocols = []string{domain.ProtocolChat}
	if _, err := h.store.PutPoolState(ctx, second.ID, cfg, nil, 0); err != nil {
		t.Fatalf("put second pool state: %v", err)
	}
	now := h.clock.Now()
	tested := now.Add(-time.Hour)
	valid := now.Add(time.Hour)
	due := now.Add(-time.Minute)
	for _, tokenID := range []int64{h.token.ID, second.ID} {
		if err := h.store.UpsertProbe(ctx, domain.Probe{
			TokenID: tokenID, Model: "gpt-image-1", Protocol: domain.ProtocolChat,
			Status: domain.ProbePassed, Owner: domain.ProbeOwnerActive,
			TestedAt: &tested, ValidUntil: &valid, DueAt: &due, NextAt: &due,
		}); err != nil {
			t.Fatalf("seed healthy image probe token %d: %v", tokenID, err)
		}
	}

	h.run(t)
	if got := h.adapter.callCount(); got != 1 {
		t.Fatalf("image coverage K=1 should revalidate one key per site/model, got %d calls", got)
	}
	kept, err := h.store.GetProbe(ctx, h.token.ID, "gpt-image-1", domain.ProtocolChat)
	if err != nil {
		t.Fatalf("get kept probe: %v", err)
	}
	other, err := h.store.GetProbe(ctx, second.ID, "gpt-image-1", domain.ProtocolChat)
	if err != nil {
		t.Fatalf("get other probe: %v", err)
	}
	if kept.TestedAt == nil || kept.TestedAt.Equal(tested) {
		t.Fatalf("one representative must be revalidated: %+v", kept)
	}
	if other.TestedAt != nil && !other.TestedAt.Equal(tested) {
		t.Fatalf("non-covered image key must not be revalidated: %+v", other)
	}
}

func TestImageFirstProbeUsesSevenDayValidity(t *testing.T) {
	server := jsonServer(t, chatOK)
	h := newHarness(t, server.URL, Options{})
	h.setPoolConfig(t, func(cfg *domain.ModelPoolConfig) {
		cfg.Protocols = []string{domain.ProtocolChat}
	})
	h.setModels(t, "gpt-image-1")
	if err := h.worker.Maintain(context.Background(), h.clock.Now()); err != nil {
		t.Fatalf("maintain: %v", err)
	}
	h.runFirst(t)
	if got := h.adapter.callCount(); got != 1 {
		t.Fatalf("first image probe calls = %d, want 1", got)
	}
	probe, err := h.store.GetProbe(context.Background(), h.token.ID, "gpt-image-1", domain.ProtocolChat)
	if err != nil || probe.Status != domain.ProbePassed || probe.TestedAt == nil || probe.ValidUntil == nil {
		t.Fatalf("first image probe = %+v err=%v", probe, err)
	}
	if got := probe.ValidUntil.Sub(*probe.TestedAt); got != 168*time.Hour {
		t.Fatalf("first image validity = %s, want 168h", got)
	}
}

func TestImageFirstProbeCanBeDisabled(t *testing.T) {
	server := jsonServer(t, chatOK)
	h := newHarness(t, server.URL, Options{})
	h.setPoolConfig(t, func(cfg *domain.ModelPoolConfig) {
		cfg.Protocols = []string{domain.ProtocolChat}
	})
	h.setModels(t, "gpt-image-1")
	h.setProbeSettings(t, func(s *domain.ProbeSettings) {
		s.ImagePolicy.Enabled = false
	})
	if err := h.worker.Maintain(context.Background(), h.clock.Now()); err != nil {
		t.Fatalf("maintain: %v", err)
	}
	h.runFirst(t)
	if got := h.adapter.callCount(); got != 0 {
		t.Fatalf("disabled image first queue made %d calls, want 0", got)
	}
	if item := h.firstQueueItem(t, "gpt-image-1", domain.ProtocolChat); item.Status != domain.FirstQueuePending {
		t.Fatalf("disabled image queue item = %+v, want pending (preserved)", item)
	}
}

func TestImageFirstProbeCoverageKKOnePerSiteModel(t *testing.T) {
	server := jsonServer(t, chatOK)
	h := newHarness(t, server.URL, Options{})
	ctx := context.Background()
	h.setPoolConfig(t, func(cfg *domain.ModelPoolConfig) { cfg.Protocols = []string{domain.ProtocolChat} })
	second, err := h.store.CreateToken(ctx, domain.UpstreamToken{
		AccountID: h.account.ID, Name: "mock-key-2", Credential: mustEncrypt(t, h, "sk-mock-token-2"), Enabled: true,
	})
	if err != nil {
		t.Fatalf("create second token: %v", err)
	}
	if err := h.store.PutTokenSettings(ctx, second.ID, domain.TokenGatewaySettings{BillingMode: domain.BillingBalance}); err != nil {
		t.Fatalf("put second token settings: %v", err)
	}
	cfg := domain.DefaultModelPoolConfig()
	cfg.Protocols = []string{domain.ProtocolChat}
	if _, err := h.store.PutPoolState(ctx, second.ID, cfg, nil, 0); err != nil {
		t.Fatalf("put second pool state: %v", err)
	}
	h.setModels(t, "gpt-image-1")
	if _, err := h.store.ReplaceTokenModels(ctx, second.ID, []string{"gpt-image-1"}); err != nil {
		t.Fatalf("replace second token models: %v", err)
	}
	if err := h.worker.Maintain(ctx, h.clock.Now()); err != nil {
		t.Fatalf("maintain: %v", err)
	}
	h.runFirst(t)
	if got := h.adapter.callCount(); got != 1 {
		t.Fatalf("image first coverage K=1 made %d calls, want 1", got)
	}
}

func seedSuccessfulTraffic(t *testing.T, h *harness, model, protocol string, count int, at time.Time) {
	t.Helper()
	ctx := context.Background()
	for i := 0; i < count; i++ {
		requestID, err := h.store.CreateRequest(ctx, domain.RequestRecord{
			StartedAt: at.Add(-time.Duration(i) * time.Minute), Status: domain.RequestSucceeded,
		})
		if err != nil {
			t.Fatalf("create traffic request: %v", err)
		}
		if err := h.store.AddAttempt(ctx, domain.Attempt{
			RequestID: requestID, Sequence: 1, TokenID: h.token.ID, Status: "succeeded",
			Data: domain.AttemptData{UpstreamModel: model, UpstreamProtocol: protocol},
		}); err != nil {
			t.Fatalf("add traffic attempt: %v", err)
		}
	}
	if err := h.store.TouchTraffic(ctx, h.token.ID, model, protocol, at); err != nil {
		t.Fatalf("touch traffic: %v", err)
	}
}

func TestTextHotDoesNotSkipDueRevalidation(t *testing.T) {
	server := jsonServer(t, chatOK)
	h := newHarness(t, server.URL, Options{})
	h.setPoolConfig(t, func(cfg *domain.ModelPoolConfig) {
		cfg.Protocols = []string{domain.ProtocolChat}
	})
	h.setProbeSettings(t, func(s *domain.ProbeSettings) {
		s.TextHot = domain.ProbeHotPolicy{Enabled: true, Min24hSuccess: 2, Min7dSuccess: 3, FreshHours: 1}
	})
	now := h.clock.Now()
	tested := now.Add(-time.Hour)
	valid := now.Add(time.Hour)
	due := now.Add(-time.Minute)
	seedSuccessfulTraffic(t, h, "gpt-text", domain.ProtocolChat, 3, now.Add(-time.Minute))
	h.seedActiveProbe(t, domain.Probe{
		Model: "gpt-text", Protocol: domain.ProtocolChat, Status: domain.ProbePassed,
		TestedAt: &tested, ValidUntil: &valid, DueAt: &due, NextAt: &due,
	})

	h.run(t)
	// FR-POOL-055：热门保留为展示/观测，但不能再把已到期的复核拖到过期。
	if got := h.adapter.callCount(); got != 1 {
		t.Fatalf("hot text target must still revalidate when due, got %d calls", got)
	}
	decisions := h.decisionsSince(t, now.Add(-time.Minute))
	for _, decision := range decisions {
		if decision.Reason == reasonTextTrafficHot {
			t.Fatalf("text_traffic_hot must no longer block due revalidation: %+v", decisions)
		}
	}
}

func TestTextHotDefaultDisabledKeepsRevalidation(t *testing.T) {
	server := jsonServer(t, chatOK)
	h := newHarness(t, server.URL, Options{})
	h.setPoolConfig(t, func(cfg *domain.ModelPoolConfig) {
		cfg.Protocols = []string{domain.ProtocolChat}
	})
	now := h.clock.Now()
	tested := now.Add(-time.Hour)
	valid := now.Add(time.Hour)
	due := now.Add(-time.Minute)
	seedSuccessfulTraffic(t, h, "gpt-text", domain.ProtocolChat, 3, now.Add(-time.Minute))
	h.seedActiveProbe(t, domain.Probe{
		Model: "gpt-text", Protocol: domain.ProtocolChat, Status: domain.ProbePassed,
		TestedAt: &tested, ValidUntil: &valid, DueAt: &due, NextAt: &due,
	})
	h.run(t)
	if got := h.adapter.callCount(); got != 1 {
		t.Fatalf("default textHot disabled must keep existing revalidation, got %d calls", got)
	}
}

func TestTextHotStaysWhenPreviouslyHotAboveExitThreshold(t *testing.T) {
	server := jsonServer(t, chatOK)
	h := newHarness(t, server.URL, Options{})
	ctx := context.Background()
	h.setPoolConfig(t, func(cfg *domain.ModelPoolConfig) {
		cfg.Protocols = []string{domain.ProtocolChat}
	})
	h.setProbeSettings(t, func(s *domain.ProbeSettings) {
		s.TextHot = domain.ProbeHotPolicy{Enabled: true, Min24hSuccess: 4, Min7dSuccess: 4, FreshHours: 1}
	})
	now := h.clock.Now()
	seedSuccessfulTraffic(t, h, "gpt-text", domain.ProtocolChat, 2, now.Add(-time.Minute))
	target := domain.ProbeTrafficTarget{TokenID: h.token.ID, Model: "gpt-text", Protocol: domain.ProtocolChat}
	if err := h.store.SaveTextHotTarget(ctx, target, true, now); err != nil {
		t.Fatalf("seed previous hot state: %v", err)
	}
	tested := now.Add(-time.Hour)
	valid := now.Add(time.Hour)
	due := now.Add(-time.Minute)
	h.seedActiveProbe(t, domain.Probe{
		Model: "gpt-text", Protocol: domain.ProtocolChat, Status: domain.ProbePassed,
		TestedAt: &tested, ValidUntil: &valid, DueAt: &due, NextAt: &due,
	})
	h.run(t)
	// 热门状态仅作观测；已到期的复核照常执行，避免热门把记录拖到过期。
	if got := h.adapter.callCount(); got != 1 {
		t.Fatalf("previously hot target must still revalidate when due, got %d calls", got)
	}
}

func TestImageTransportRetryUsesClassBackoffAndStopsAfterLimit(t *testing.T) {
	server := jsonServer(t, func(string) (int, string) { return 502, `{"error":"temporary"}` })
	h := newHarness(t, server.URL, Options{})
	ctx := context.Background()
	h.setPoolConfig(t, func(cfg *domain.ModelPoolConfig) { cfg.Protocols = []string{domain.ProtocolChat} })
	h.setProbeSettings(t, func(s *domain.ProbeSettings) {
		// 同源速率是另一条预算测试的职责；本测试只验证图像类恢复阶梯与上限。
		s.ActiveSiteRatePerMinute = 60
		s.ActiveSiteRatePerHour = 600
	})
	past := h.clock.Now().Add(-time.Minute)
	h.seedActiveProbe(t, domain.Probe{Model: "gpt-image-1", Protocol: domain.ProtocolChat, Status: domain.ProbeRetry, NextAt: &past})
	h.run(t)
	probe, err := h.store.GetProbe(ctx, h.token.ID, "gpt-image-1", domain.ProtocolChat)
	if err != nil {
		t.Fatalf("get retried image probe: %v", err)
	}
	if probe.NextAt == nil {
		t.Fatalf("image transport retry missing next_at: %+v", probe)
	}
	delay := probe.NextAt.Sub(h.clock.Now())
	if delay < time.Hour || delay > time.Hour+6*time.Minute {
		t.Fatalf("image transport first retry = %s, want ~1h with <=10%% jitter", delay)
	}

	// 继续模拟到恢复上限：FailCount 从 0 开始，每次失败 +1；超过 3 后被调度器跳过。
	for i := 0; i < 3; i++ {
		probe, _ = h.store.GetProbe(ctx, h.token.ID, "gpt-image-1", domain.ProtocolChat)
		next := h.clock.Now().Add(-time.Minute)
		probe.NextAt = &next
		if err := h.store.UpsertProbe(ctx, probe); err != nil {
			t.Fatalf("make image retry due: %v", err)
		}
		// 每个失败会写 1 分钟的传输类站点闸门；测试里让它到期，不实际等待。
		if err := h.store.SetGate(ctx, siteOriginKey(h.site.ID), h.clock.Now().Add(-time.Minute)); err != nil {
			t.Fatalf("clear site gate: %v", err)
		}
		// 单账号传输错误会暂停该账号 1 分钟；同样拨到过去模拟时间推进。
		if err := h.store.SetAccountBackoff(ctx, h.account.ID, h.clock.Now().Add(-time.Minute), ""); err != nil {
			t.Fatalf("clear account backoff: %v", err)
		}
		before := h.adapter.callCount()
		h.run(t)
		if i == 0 || i == 1 {
			if got := h.adapter.callCount(); got != before+1 {
				t.Fatalf("retry %d should run until limit, calls %d -> %d", i, before, got)
			}
		}
	}
	probe, _ = h.store.GetProbe(ctx, h.token.ID, "gpt-image-1", domain.ProtocolChat)
	if probe.FailCount <= 3 {
		t.Fatalf("image probe should exceed max recovery attempts after retries: %+v", probe)
	}
}

func TestProbePolicySnapshotReflectsTextHotWithoutWriting(t *testing.T) {
	server := jsonServer(t, chatOK)
	h := newHarness(t, server.URL, Options{})
	ctx := context.Background()
	h.setPoolConfig(t, func(cfg *domain.ModelPoolConfig) {
		cfg.Protocols = []string{domain.ProtocolChat}
	})
	h.setProbeSettings(t, func(s *domain.ProbeSettings) {
		s.TextHot = domain.ProbeHotPolicy{Enabled: true, Min24hSuccess: 2, Min7dSuccess: 3, FreshHours: 1}
	})
	now := h.clock.Now()
	seedSuccessfulTraffic(t, h, "gpt-text", domain.ProtocolChat, 3, now.Add(-time.Minute))
	tested := now.Add(-time.Hour)
	valid := now.Add(time.Hour)
	due := now.Add(-time.Minute)
	h.seedActiveProbe(t, domain.Probe{
		Model: "gpt-text", Protocol: domain.ProtocolChat, Status: domain.ProbePassed,
		TestedAt: &tested, ValidUntil: &valid, DueAt: &due, NextAt: &due,
	})
	rows, err := LoadProbePolicySnapshot(ctx, h.store, now)
	if err != nil {
		t.Fatalf("load policy snapshot: %v", err)
	}
	var found *ProbePolicyTargetView
	for i := range rows {
		if rows[i].TokenID == h.token.ID && rows[i].Model == "gpt-text" && rows[i].Protocol == domain.ProtocolChat {
			found = &rows[i]
			break
		}
	}
	if found == nil {
		t.Fatalf("policy snapshot missing text target: %+v", rows)
	}
	if found.Class != domain.ProbeModelClassText || !found.TextHot || found.TextSuccess24h < 3 ||
		found.TextSuccess7d < 3 || found.PolicyBlockReason != "" {
		t.Fatalf("text policy row = %+v, want hot display with counts and no scheduling block", found)
	}
	hotTargets, err := h.store.ListTextHotTargets(ctx)
	if err != nil {
		t.Fatalf("list text hot targets: %v", err)
	}
	if len(hotTargets) != 0 {
		t.Fatalf("read-only snapshot must not persist hot state: %+v", hotTargets)
	}
}

func TestProbePolicySnapshotImageClassAndDisable(t *testing.T) {
	server := jsonServer(t, chatOK)
	h := newHarness(t, server.URL, Options{})
	ctx := context.Background()
	h.setPoolConfig(t, func(cfg *domain.ModelPoolConfig) {
		cfg.Protocols = []string{domain.ProtocolChat}
	})
	past := h.clock.Now().Add(-time.Minute)
	h.seedActiveProbe(t, domain.Probe{
		Model: "gpt-image-1", Protocol: domain.ProtocolChat, Status: domain.ProbeRetry, NextAt: &past,
	})
	rows, err := LoadProbePolicySnapshot(ctx, h.store, h.clock.Now())
	if err != nil {
		t.Fatalf("load image policy snapshot: %v", err)
	}
	if len(rows) != 1 || rows[0].Class != domain.ProbeModelClassImage || !rows[0].AutoProbeEnabled ||
		rows[0].ImageCoverage != "covered" {
		t.Fatalf("image policy row = %+v, want image/covered", rows)
	}
	h.setProbeSettings(t, func(s *domain.ProbeSettings) { s.ImagePolicy.Enabled = false })
	rows, err = LoadProbePolicySnapshot(ctx, h.store, h.clock.Now())
	if err != nil {
		t.Fatalf("load disabled image policy snapshot: %v", err)
	}
	if len(rows) != 1 || rows[0].AutoProbeEnabled || rows[0].PolicyBlockReason != reasonModelClassDisabled {
		t.Fatalf("disabled image policy row = %+v, want class-disabled", rows)
	}
}
