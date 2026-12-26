package modelpool

import (
	"context"
	"io"
	"net/http"
	"net/http/httptest"
	"sync/atomic"
	"testing"
	"time"

	"modelharbor/internal/domain"
)

// 主动探测队列参数（FR-POOL-010/016/024/038/039）：
// 以下测试证明 probe_settings.active* 在运行时真正驱动调度与执行，
// 且 Options 的非零字段仍可作为测试显式覆盖（优先于持久化设置）。

// TestActivePlanResolutionDefaultsAndOverrides 验证有效参数的解析顺序：
// Options 非零字段 > 持久化 active* 设置 > 与旧常量一致的默认值。
func TestActivePlanResolutionDefaultsAndOverrides(t *testing.T) {
	defaults := domain.DefaultProbeSettings()
	// 默认值必须与旧常量一致，避免未保存设置时改变既有行为。
	if defaults.ActiveConcurrency != DefaultConcurrency ||
		time.Duration(defaults.ActiveTimeoutSeconds)*time.Second != DefaultTimeout ||
		defaults.ActiveSiteRatePerMinute != DefaultSiteRatePerMinute ||
		defaults.ActiveSiteRatePerHour != DefaultSiteRatePerHour ||
		defaults.ActiveIntervalSeconds != int(DefaultInterval/time.Second) ||
		time.Duration(defaults.ActiveValidityHours)*time.Hour != DefaultValidity {
		t.Fatalf("probe_settings active 默认值与旧常量不一致：%+v", defaults)
	}

	// 默认值 + Options{}：全部取默认。
	plan := activePlanOf(defaults, Options{})
	wantDefaults := activePlan{
		Concurrency: DefaultConcurrency, Timeout: DefaultTimeout,
		SiteRatePerMinute: DefaultSiteRatePerMinute, SiteRatePerHour: DefaultSiteRatePerHour,
		Validity: DefaultValidity,
	}
	if plan != wantDefaults {
		t.Fatalf("default activePlan = %+v, want %+v", plan, wantDefaults)
	}
	if got := activeIntervalOf(defaults, Options{}); got != DefaultInterval {
		t.Fatalf("default interval = %s, want %s", got, DefaultInterval)
	}

	// 持久化设置生效（Options 未覆盖）。
	custom := domain.ProbeSettings{
		ActiveIntervalSeconds: 1, ActiveConcurrency: 7, ActiveTimeoutSeconds: 30,
		ActiveSiteRatePerMinute: 5, ActiveSiteRatePerHour: 50, ActiveValidityHours: 12,
	}
	wantCustom := activePlan{
		Concurrency: 7, Timeout: 30 * time.Second,
		SiteRatePerMinute: 5, SiteRatePerHour: 50, Validity: 12 * time.Hour,
	}
	if got := activePlanOf(custom, Options{}); got != wantCustom {
		t.Fatalf("settings activePlan = %+v, want %+v", got, wantCustom)
	}
	if got := activeIntervalOf(custom, Options{}); got != time.Second {
		t.Fatalf("settings interval = %s, want 1s", got)
	}

	// Options 非零字段优先于持久化设置（含毫秒级 Timeout 与短 Interval）。
	opts := Options{
		Interval: 25 * time.Millisecond, Concurrency: 2, Timeout: 60 * time.Millisecond,
		SiteRatePerMinute: 9, SiteRatePerHour: 90,
	}
	wantOverride := activePlan{
		Concurrency: 2, Timeout: 60 * time.Millisecond,
		SiteRatePerMinute: 9, SiteRatePerHour: 90, Validity: 12 * time.Hour,
	}
	if got := activePlanOf(custom, opts); got != wantOverride {
		t.Fatalf("overridden activePlan = %+v, want %+v", got, wantOverride)
	}
	if got := activeIntervalOf(custom, opts); got != 25*time.Millisecond {
		t.Fatalf("overridden interval = %s, want 25ms", got)
	}

	// 零值设置（旧库/损坏 JSON）回退默认值，不能变成 0 并发或 0 超时。
	if got := activePlanOf(domain.ProbeSettings{}, Options{}); got != wantDefaults {
		t.Fatalf("zero settings activePlan = %+v, want defaults %+v", got, wantDefaults)
	}
	if got := activeIntervalOf(domain.ProbeSettings{}, Options{}); got != DefaultInterval {
		t.Fatalf("zero settings interval = %s, want %s", got, DefaultInterval)
	}
}

// TestWorkerIntervalFollowsSavedSettings 验证 Start 每轮读取的节拍来源：
// 保存的 activeIntervalSeconds 立即反映到 w.interval(ctx)，Options.Interval 覆盖优先。
func TestWorkerIntervalFollowsSavedSettings(t *testing.T) {
	h := newHarness(t, "http://127.0.0.1:1", Options{})
	ctx := context.Background()
	if got := h.worker.interval(ctx); got != DefaultInterval {
		t.Fatalf("default worker interval = %s, want %s", got, DefaultInterval)
	}
	h.setProbeSettings(t, func(s *domain.ProbeSettings) { s.ActiveIntervalSeconds = 1 })
	if got := h.worker.interval(ctx); got != time.Second {
		t.Fatalf("worker interval after save = %s, want 1s", got)
	}
	h.setProbeSettings(t, func(s *domain.ProbeSettings) { s.ActiveIntervalSeconds = 300 })
	if got := h.worker.interval(ctx); got != 300*time.Second {
		t.Fatalf("worker interval after second save = %s, want 300s", got)
	}

	// Options.Interval 显式覆盖优先于设置值。
	overridden := newHarness(t, "http://127.0.0.1:1", Options{Interval: 25 * time.Millisecond})
	overridden.setProbeSettings(t, func(s *domain.ProbeSettings) { s.ActiveIntervalSeconds = 300 })
	if got := overridden.worker.interval(ctx); got != 25*time.Millisecond {
		t.Fatalf("Options.Interval override = %s, want 25ms", got)
	}
}

// TestActiveDisabledSkipsPlanningButStillMaintains 验证 activeEnabled=false：
// RunOnce 不出网探测、不执行到期探针、不消费人工定向复测目标，但 Maintain 仍照常补建/入队；
// 重新开启后下一轮立即恢复探测。
func TestActiveDisabledSkipsPlanningButStillMaintains(t *testing.T) {
	server := jsonServer(t, chatOK)
	h := newHarness(t, server.URL, Options{})
	h.setPoolConfig(t, func(cfg *domain.ModelPoolConfig) {
		cfg.Protocols = []string{domain.ProtocolChat}
		// per-key 速率不再驱动主动调度：放宽它也不能绕过 activeEnabled=false。
		cfg.ProbeRatePerMinute = 60
	})
	// 目录里有一个新模型：Maintain 应照常为它建 pending 证据行并入首探队列。
	h.setModels(t, "catalog-model")
	ctx := context.Background()
	past := h.clock.Now().Add(-time.Minute)
	h.seedActiveProbe(t, domain.Probe{
		Model: "gpt-test", Protocol: domain.ProtocolChat, Status: domain.ProbeRetry, NextAt: &past,
	})
	h.setProbeSettings(t, func(s *domain.ProbeSettings) { s.ActiveEnabled = false })
	// 人工定向复测同样停止规划：目标必须保留下来，不能被消费。
	h.worker.TriggerProbe(h.token.ID, "gpt-test", domain.ProtocolChat)

	h.run(t)

	if got := h.adapter.callCount(); got != 0 {
		t.Fatalf("activeEnabled=false 时 RunOnce 不得出网探测，got %d calls", got)
	}
	probe, err := h.store.GetProbe(ctx, h.token.ID, "gpt-test", domain.ProtocolChat)
	if err != nil {
		t.Fatalf("get seeded probe: %v", err)
	}
	if probe.Status != domain.ProbeRetry || probe.TestedAt != nil || probe.NextAt == nil || !probe.NextAt.Equal(past) {
		t.Fatalf("activeEnabled=false 时到期探针不得被执行或改动：%+v", probe)
	}
	events, err := h.store.ListProbeEvents(ctx, h.token.ID, 10)
	if err != nil {
		t.Fatalf("list probe events: %v", err)
	}
	if len(events) != 0 {
		t.Fatalf("activeEnabled=false 不得写入探测事件：%+v", events)
	}
	if native, _ := h.worker.manualTargetsFor(h.token.ID, h.clock.Now()); len(native) != 1 {
		t.Fatalf("activeEnabled=false 不得消费人工定向复测目标：%+v", native)
	}
	// Maintain 仍然执行：目录模型已建 pending 证据行（归首探队列）并入队。
	queued, err := h.store.GetProbe(ctx, h.token.ID, "catalog-model", domain.ProtocolChat)
	if err != nil {
		t.Fatalf("maintain did not enqueue catalog model: %v", err)
	}
	if queued.Status != domain.ProbePending || queued.Owner != domain.ProbeOwnerFirst {
		t.Fatalf("catalog pending probe = %s/%s, want pending/first", queued.Status, queued.Owner)
	}
	if item := h.firstQueueItem(t, "catalog-model", domain.ProtocolChat); item.Status != domain.FirstQueuePending {
		t.Fatalf("first queue item = %+v, want pending（维护仍须执行）", item)
	}

	// 重新开启后下一轮立即恢复：人工目标 + 到期 recovery 行正常探测。
	h.setProbeSettings(t, func(s *domain.ProbeSettings) { s.ActiveEnabled = true })
	h.run(t)
	if got := h.adapter.callCount(); got != 1 {
		t.Fatalf("activeEnabled=true 后下一轮应恢复探测，got %d calls", got)
	}
	probe, err = h.store.GetProbe(ctx, h.token.ID, "gpt-test", domain.ProtocolChat)
	if err != nil {
		t.Fatalf("get probe after re-enable: %v", err)
	}
	if probe.Status != domain.ProbePassed || probe.TestedAt == nil {
		t.Fatalf("probe after re-enable = %+v, want passed/tested", probe)
	}
}

// TestActiveSiteRatePerHourBlocksProbing 验证全局 activeSiteRatePerHour 生效：
// 每小时上限已满时普通档被挡住并留下 budget_rate 决策；未满时放行，
// 且 per-key probeRatePerMinute 不再能放宽或收紧主动调度。
func TestActiveSiteRatePerHourBlocksProbing(t *testing.T) {
	ctx := context.Background()

	t.Run("全局每小时上限已满", func(t *testing.T) {
		server := jsonServer(t, chatOK)
		h := newHarness(t, server.URL, Options{})
		h.setPoolConfig(t, func(cfg *domain.ModelPoolConfig) {
			cfg.Protocols = []string{domain.ProtocolChat}
			cfg.ProbeRatePerMinute = 60
		})
		h.setProbeSettings(t, func(s *domain.ProbeSettings) {
			// 该用例验证旧站点共享预算的回退路径，显式关闭账号预算。
			s.AccountBudget.Enabled = false
			s.ActiveSiteRatePerMinute = 60
			s.ActiveSiteRatePerHour = 1
		})
		past := h.clock.Now().Add(-time.Minute)
		h.seedActiveProbe(t, domain.Probe{
			Model: "gpt-test", Protocol: domain.ProtocolChat, Status: domain.ProbeRetry, NextAt: &past,
		})
		// 小时内已有 1 次主动探测读：分钟计数 1 < 60 仍可通过，但小时计数 1 >= 1 必须挡住。
		if err := h.store.AddOriginRead(ctx, siteOriginKey(h.site.ID), kindProbe, h.clock.Now(), 1); err != nil {
			t.Fatalf("add origin read: %v", err)
		}

		h.run(t)

		if got := h.adapter.callCount(); got != 0 {
			t.Fatalf("activeSiteRatePerHour 已满时必须挡住探测，got %d calls", got)
		}
		probe, err := h.store.GetProbe(ctx, h.token.ID, "gpt-test", domain.ProtocolChat)
		if err != nil {
			t.Fatalf("probe missing: %v", err)
		}
		if probe.Status != domain.ProbeRetry || probe.TestedAt != nil {
			t.Fatalf("被小时上限挡住的探针不得改动：%+v", probe)
		}
		decisions := h.decisionsSince(t, h.clock.Now().Add(-time.Minute))
		if len(decisions) == 0 || decisions[0].Decision != decisionSkipped || decisions[0].Reason != reasonBudgetRate {
			t.Fatalf("decisions = %+v, want newest skipped/%s", decisions, reasonBudgetRate)
		}
	})

	t.Run("全局每小时上限未满时放行", func(t *testing.T) {
		server := jsonServer(t, chatOK)
		h := newHarness(t, server.URL, Options{})
		h.setPoolConfig(t, func(cfg *domain.ModelPoolConfig) {
			cfg.Protocols = []string{domain.ProtocolChat}
			// per-key 每分钟上限故意设为 1：若仍读 per-key 会挡住（已用 1），
			// 现在应只认全局 activeSiteRatePerMinute=60 / activeSiteRatePerHour=2。
			cfg.ProbeRatePerMinute = 1
		})
		h.setProbeSettings(t, func(s *domain.ProbeSettings) {
			s.AccountBudget.Enabled = false
			s.ActiveSiteRatePerMinute = 60
			s.ActiveSiteRatePerHour = 2
		})
		past := h.clock.Now().Add(-time.Minute)
		h.seedActiveProbe(t, domain.Probe{
			Model: "gpt-test", Protocol: domain.ProtocolChat, Status: domain.ProbeRetry, NextAt: &past,
		})
		if err := h.store.AddOriginRead(ctx, siteOriginKey(h.site.ID), kindProbe, h.clock.Now(), 1); err != nil {
			t.Fatalf("add origin read: %v", err)
		}

		h.run(t)

		if got := h.adapter.callCount(); got != 1 {
			t.Fatalf("全局分钟/小时上限都未满时应放行（per-key 速率不再驱动调度），got %d calls", got)
		}
		probe, err := h.store.GetProbe(ctx, h.token.ID, "gpt-test", domain.ProtocolChat)
		if err != nil {
			t.Fatalf("probe missing: %v", err)
		}
		if probe.Status != domain.ProbePassed || probe.TestedAt == nil {
			t.Fatalf("probe = %+v, want passed/tested", probe)
		}
	})
}

// TestActiveValidityHoursDrivesPassedEvidence 验证 activeValidityHours 决定主动探测通过后的
// valid_until / due_at / next_at，且 per-key probeValidityHours 不再驱动调度。
func TestActiveValidityHoursDrivesPassedEvidence(t *testing.T) {
	server := jsonServer(t, chatOK)
	h := newHarness(t, server.URL, Options{})
	h.setPoolConfig(t, func(cfg *domain.ModelPoolConfig) {
		cfg.Protocols = []string{domain.ProtocolChat}
		// per-key 有效期故意设成 72h：新调度只认全局 activeValidityHours=6。
		cfg.ProbeValidityHours = 72
	})
	h.setProbeSettings(t, func(s *domain.ProbeSettings) {
		s.ActiveValidityHours = 6
		s.Scheduling.StaggerEnabled = false // 旧临期阈值只在错峰关闭时作为兼容路径保留。
	})
	ctx := context.Background()
	past := h.clock.Now().Add(-time.Minute)
	h.seedActiveProbe(t, domain.Probe{
		Model: "gpt-test", Protocol: domain.ProtocolChat, Status: domain.ProbeRetry, NextAt: &past,
	})

	h.run(t)

	probe, err := h.store.GetProbe(ctx, h.token.ID, "gpt-test", domain.ProtocolChat)
	if err != nil {
		t.Fatalf("probe missing: %v", err)
	}
	if probe.Status != domain.ProbePassed || probe.TestedAt == nil {
		t.Fatalf("probe = %+v, want passed with tested_at", probe)
	}
	wantValid := probe.TestedAt.Add(6 * time.Hour)
	wantDue := wantValid.Add(-(6 * time.Hour) / 3) // 有效期 2/3 处复审 → +4h
	if probe.ValidUntil == nil || !probe.ValidUntil.Equal(wantValid) {
		t.Fatalf("valid_until = %v, want %v (activeValidityHours=6h)", probe.ValidUntil, wantValid)
	}
	if probe.DueAt == nil || !probe.DueAt.Equal(wantDue) || probe.NextAt == nil || !probe.NextAt.Equal(wantDue) {
		t.Fatalf("due_at/next_at = %v/%v, want %v (valid_until - validity/3)", probe.DueAt, probe.NextAt, wantDue)
	}
}

// TestActiveValidityHoursDrivesRevalidateThreshold 验证复审临期判断使用全局 activeValidityHours：
// 同一 passed 行在 activeValidityHours=6（阈值 1h）时剩余 2h 不复审，改成 24h（阈值 4h）后立即复审。
func TestActiveValidityHoursDrivesRevalidateThreshold(t *testing.T) {
	server := jsonServer(t, chatOK)
	h := newHarness(t, server.URL, Options{})
	h.setPoolConfig(t, func(cfg *domain.ModelPoolConfig) { cfg.Protocols = []string{domain.ProtocolChat} })
	ctx := context.Background()
	now := h.clock.Now()
	tested := now.Add(-time.Hour)
	validUntil := now.Add(2 * time.Hour)
	dueAt := now.Add(30 * time.Minute)
	h.seedActiveProbe(t, domain.Probe{
		Model: "gpt-test", Protocol: domain.ProtocolChat, Status: domain.ProbePassed,
		TestedAt: &tested, ValidUntil: &validUntil, DueAt: &dueAt, NextAt: &dueAt,
	})

	// activeValidityHours=6 → 临期阈值 1h；剩余 2h > 1h 且 due_at 未到，不复审。
	h.setProbeSettings(t, func(s *domain.ProbeSettings) {
		s.ActiveValidityHours = 6
		s.Scheduling.StaggerEnabled = false
	})
	h.run(t)
	if got := h.adapter.callCount(); got != 0 {
		t.Fatalf("剩余 2h / 有效期 6h 不应临期复审，got %d calls", got)
	}
	kept, err := h.store.GetProbe(ctx, h.token.ID, "gpt-test", domain.ProtocolChat)
	if err != nil {
		t.Fatalf("probe missing: %v", err)
	}
	if kept.TestedAt == nil || !kept.TestedAt.Equal(tested) {
		t.Fatalf("未到期的 passed 行不得被重测：%+v", kept)
	}

	// activeValidityHours=24 → 临期阈值 4h；剩余 2h < 4h，立即进入 revalidation 复审。
	h.setProbeSettings(t, func(s *domain.ProbeSettings) {
		s.ActiveValidityHours = 24
		s.Scheduling.StaggerEnabled = false
	})
	h.run(t)
	if got := h.adapter.callCount(); got != 1 {
		t.Fatalf("剩余 2h / 有效期 24h 应临期复审，got %d calls", got)
	}
	renewed, err := h.store.GetProbe(ctx, h.token.ID, "gpt-test", domain.ProtocolChat)
	if err != nil {
		t.Fatalf("probe missing after revalidation: %v", err)
	}
	if renewed.Status != domain.ProbePassed || renewed.TestedAt == nil || renewed.TestedAt.Equal(tested) {
		t.Fatalf("revalidation did not refresh probe: %+v", renewed)
	}
	wantValid := renewed.TestedAt.Add(24 * time.Hour)
	if renewed.ValidUntil == nil || !renewed.ValidUntil.Equal(wantValid) {
		t.Fatalf("revalidated valid_until = %v, want %v (activeValidityHours=24h)", renewed.ValidUntil, wantValid)
	}
}

// TestActiveTimeoutOptionsOverrideSettings 验证单次访问超时：Options.Timeout 显式覆盖优先于
// 持久化 activeTimeoutSeconds（此处设置 5s，上游 800ms 才返回；若设置胜出会成功而不是超时）。
func TestActiveTimeoutOptionsOverrideSettings(t *testing.T) {
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		time.Sleep(800 * time.Millisecond)
		w.Header().Set("Content-Type", "application/json")
		_, _ = io.WriteString(w, `{"choices":[{"message":{"role":"assistant","content":"42"}}]}`)
	}))
	t.Cleanup(server.Close)

	h := newHarness(t, server.URL, Options{Timeout: 60 * time.Millisecond})
	h.setPoolConfig(t, func(cfg *domain.ModelPoolConfig) { cfg.Protocols = []string{domain.ProtocolChat} })
	h.setProbeSettings(t, func(s *domain.ProbeSettings) { s.ActiveTimeoutSeconds = 5 })
	past := h.clock.Now().Add(-time.Minute)
	h.seedActiveProbe(t, domain.Probe{
		Model: "gpt-test", Protocol: domain.ProtocolChat, Status: domain.ProbeRetry, NextAt: &past,
	})

	started := time.Now()
	h.run(t)
	elapsed := time.Since(started)

	if elapsed >= 700*time.Millisecond {
		t.Fatalf("Options.Timeout=60ms 应优先于 activeTimeoutSeconds=5s，实际耗时 %s", elapsed)
	}
	probe, err := h.store.GetProbe(context.Background(), h.token.ID, "gpt-test", domain.ProtocolChat)
	if err != nil {
		t.Fatalf("probe missing: %v", err)
	}
	if probe.Status != domain.ProbeRetry || probe.FailureClass != failureTransport || probe.ErrorCode != errUpstreamTimeout {
		t.Fatalf("probe = %s/%s/%s, want retry/transport/%s（应在上游返回前因 60ms 超时失败）",
			probe.Status, probe.FailureClass, probe.ErrorCode, errUpstreamTimeout)
	}
}

// TestActiveConcurrencyLimitsInFlightProbes 验证 activeConcurrency 在真实 goroutine 获取槽位处生效：
// 两个 Key 各有一件到期工作，并发 1 时上游同时最多 1 个请求，并发 2 时可达 2 个。
func TestActiveConcurrencyLimitsInFlightProbes(t *testing.T) {
	cases := []struct {
		name        string
		concurrency int
		wantMax     int64
	}{
		{name: "并发 1", concurrency: 1, wantMax: 1},
		{name: "并发 2", concurrency: 2, wantMax: 2},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			var inflight, maxInflight atomic.Int64
			server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
				cur := inflight.Add(1)
				for {
					old := maxInflight.Load()
					if cur <= old || maxInflight.CompareAndSwap(old, cur) {
						break
					}
				}
				time.Sleep(200 * time.Millisecond)
				inflight.Add(-1)
				w.Header().Set("Content-Type", "application/json")
				_, _ = io.WriteString(w, `{"choices":[{"message":{"role":"assistant","content":"42"}}]}`)
			}))
			t.Cleanup(server.Close)

			h := newHarness(t, server.URL, Options{})
			ctx := context.Background()
			h.setPoolConfig(t, func(cfg *domain.ModelPoolConfig) { cfg.Protocols = []string{domain.ProtocolChat} })
			secondToken, err := h.store.CreateToken(ctx, domain.UpstreamToken{
				AccountID: h.account.ID, Name: "mock-key-2", Credential: mustEncrypt(t, h, "sk-mock-token-2"), Enabled: true,
			})
			if err != nil {
				t.Fatalf("create second token: %v", err)
			}
			if err := h.store.PutTokenSettings(ctx, secondToken.ID, domain.TokenGatewaySettings{BillingMode: domain.BillingBalance}); err != nil {
				t.Fatalf("put second token settings: %v", err)
			}
			cfg := domain.DefaultModelPoolConfig()
			cfg.Protocols = []string{domain.ProtocolChat}
			if _, err := h.store.PutPoolState(ctx, secondToken.ID, cfg, nil, 0); err != nil {
				t.Fatalf("put second pool state: %v", err)
			}
			past := h.clock.Now().Add(-time.Minute)
			for _, tokenID := range []int64{h.token.ID, secondToken.ID} {
				if err := h.store.UpsertProbe(ctx, domain.Probe{
					TokenID: tokenID, Model: "gpt-test", Protocol: domain.ProtocolChat,
					Status: domain.ProbeRetry, Owner: domain.ProbeOwnerActive, NextAt: &past,
				}); err != nil {
					t.Fatalf("seed active probe for token %d: %v", tokenID, err)
				}
			}
			h.setProbeSettings(t, func(s *domain.ProbeSettings) {
				s.ActiveConcurrency = tc.concurrency
				s.ActiveSiteRatePerMinute = 60
				s.ActiveSiteRatePerHour = 600
			})

			h.run(t)

			if got := h.adapter.callCount(); got != 2 {
				t.Fatalf("two due probes should both run, got %d calls", got)
			}
			if got := maxInflight.Load(); got != tc.wantMax {
				t.Fatalf("max in-flight probes = %d, want %d (activeConcurrency=%d)", got, tc.wantMax, tc.concurrency)
			}
			for _, tokenID := range []int64{h.token.ID, secondToken.ID} {
				probe, err := h.store.GetProbe(ctx, tokenID, "gpt-test", domain.ProtocolChat)
				if err != nil {
					t.Fatalf("probe for token %d missing: %v", tokenID, err)
				}
				if probe.Status != domain.ProbePassed {
					t.Fatalf("probe for token %d = %s, want passed", tokenID, probe.Status)
				}
			}
		})
	}
}

func mustEncrypt(t *testing.T, h *harness, plain string) string {
	t.Helper()
	cipher, err := h.vault.Encrypt(plain)
	if err != nil {
		t.Fatalf("encrypt credential: %v", err)
	}
	return cipher
}
