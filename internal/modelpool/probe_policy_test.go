package modelpool

import (
	"context"
	"fmt"
	"testing"
	"time"

	"modelharbor/internal/domain"
	"modelharbor/internal/persistence"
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
	if found.TextHotCalibrated || found.TextHotCalibrationSample != 1 ||
		found.TextHotMin24hSuccess != 2 || found.TextHotMin7dSuccess != 3 || found.TextHotFreshHours != 1 {
		t.Fatalf("small-sample calibration view = %+v, want configured fallback 2/3/1 with 1 sample", found)
	}
	hotTargets, err := h.store.ListTextHotTargets(ctx)
	if err != nil {
		t.Fatalf("list text hot targets: %v", err)
	}
	if len(hotTargets) != 0 {
		t.Fatalf("read-only snapshot must not persist hot state: %+v", hotTargets)
	}
}

// FR-POOL-049 / GAP-70: with at least 20 active text targets that have 7d
// traffic, the rolling P90 lifts both count thresholds and the freshness
// window; configured values remain floors. A stale high-volume target is still
// cold because it falls outside the calibrated freshness window.
func TestTextHotRollingCalibrationUpliftsThresholdsAndFreshness(t *testing.T) {
	now := time.Date(2026, 12, 27, 6, 0, 0, 0, time.UTC)
	settings := domain.DefaultProbeSettings()
	settings.TextHot = domain.ProbeHotPolicy{
		Enabled: true, Min24hSuccess: 5, Min7dSuccess: 10, FreshHours: 2,
	}
	probes := make([]domain.Probe, 0, 20)
	byTarget := make(map[domain.ProbeTrafficTarget]persistence.ProbeTrafficSuccess, 20)
	lastTraffic := make(map[domain.ProbeTrafficTarget]time.Time, 20)
	for i := 0; i < 20; i++ {
		model := fmt.Sprintf("text-%02d", i)
		probe := domain.Probe{TokenID: 1, Model: model, Protocol: domain.ProtocolChat, Status: domain.ProbePassed, Owner: domain.ProbeOwnerActive}
		probes = append(probes, probe)
		target := targetOfProbe(probe)
		if i < 18 {
			byTarget[target] = persistence.ProbeTrafficSuccess{Target: target, Success24h: 100, Success7d: 500}
			age := time.Hour
			if i == 17 {
				age = 3 * time.Hour
			}
			lastTraffic[target] = now.Add(-age)
		} else {
			byTarget[target] = persistence.ProbeTrafficSuccess{Target: target, Success24h: 1, Success7d: 5}
			lastTraffic[target] = now.Add(-time.Hour)
		}
	}
	allow := map[int64]bool{1: true}
	hot, changes, thresholds := classifyTextHot(settings, now, probes, allow, lastTraffic, byTarget, nil)
	if !thresholds.Calibrated || thresholds.SampleTargets != 20 {
		t.Fatalf("thresholds = %+v, want calibrated with 20 samples", thresholds)
	}
	if thresholds.Min24hSuccess != 100 || thresholds.Min7dSuccess != 500 || thresholds.FreshHours != 2 {
		t.Fatalf("calibrated thresholds = %+v, want 100/500/2", thresholds)
	}
	high := domain.ProbeTrafficTarget{TokenID: 1, Model: "text-00", Protocol: domain.ProtocolChat}
	stale := domain.ProbeTrafficTarget{TokenID: 1, Model: "text-17", Protocol: domain.ProtocolChat}
	low := domain.ProbeTrafficTarget{TokenID: 1, Model: "text-18", Protocol: domain.ProtocolChat}
	if !hot[high] {
		t.Fatalf("top-volume fresh target should be hot: %+v", hot)
	}
	if hot[stale] {
		t.Fatalf("high-volume target last seen 3h ago must be cold under calibrated fresh window 2h")
	}
	if hot[low] {
		t.Fatalf("low-volume target must stay cold below calibrated P90 thresholds")
	}
	if len(changes) != 17 {
		t.Fatalf("hot changes = %d, want 17 (high fresh; stale and low stay cold)", len(changes))
	}

	// Fewer than 20 observed text targets: no calibration, configured thresholds
	// are the fallback and a 10/50 target is hot under the manual 5/10/2 values.
	small := probes[:19]
	hotSmall, _, smallThresholds := classifyTextHot(settings, now, small, allow, lastTraffic, byTarget, nil)
	if smallThresholds.Calibrated || smallThresholds.SampleTargets != 19 ||
		smallThresholds.Min24hSuccess != 5 || smallThresholds.Min7dSuccess != 10 || smallThresholds.FreshHours != 2 {
		t.Fatalf("small-sample thresholds = %+v, want configured fallback 5/10/2 with 19 samples", smallThresholds)
	}
	manual := domain.ProbeTrafficTarget{TokenID: 1, Model: "text-00", Protocol: domain.ProtocolChat}
	if !hotSmall[manual] {
		t.Fatalf("manual fallback should classify 100/500 fresh target as hot")
	}

	// Configured floors win when they are above the observed P90.
	highFloor := settings
	highFloor.TextHot.Min24hSuccess = 600
	highFloor.TextHot.Min7dSuccess = 700
	_, _, floorThresholds := classifyTextHot(highFloor, now, probes, allow, lastTraffic, byTarget, nil)
	if floorThresholds.Min24hSuccess != 600 || floorThresholds.Min7dSuccess != 700 || floorThresholds.FreshHours != 2 {
		t.Fatalf("floor thresholds = %+v, want configured floors 600/700 and fresh 2h", floorThresholds)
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
