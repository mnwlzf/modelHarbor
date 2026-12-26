package modelpool

import (
	"context"
	"net/http"
	"testing"
	"time"

	"modelharbor/internal/domain"
	"modelharbor/internal/persistence"
)

// FR-POOL-050/051/052/053/054/055/056 的调度契约测试。
// 这些测试显式打开 v2 账号预算；旧站点预算仍由原测试覆盖其回退路径。

func (h *harness) addAccountToken(t *testing.T, name string, models ...string) (domain.Account, domain.UpstreamToken) {
	t.Helper()
	ctx := context.Background()
	accCipher, err := h.vault.Encrypt("account-" + name)
	if err != nil {
		t.Fatalf("encrypt account credential: %v", err)
	}
	account, err := h.store.CreateAccount(ctx, domain.Account{
		SiteID: h.site.ID, Name: name, Credential: accCipher, Enabled: true,
	})
	if err != nil {
		t.Fatalf("create account %s: %v", name, err)
	}
	tokCipher, err := h.vault.Encrypt("sk-" + name)
	if err != nil {
		t.Fatalf("encrypt token credential: %v", err)
	}
	token, err := h.store.CreateToken(ctx, domain.UpstreamToken{
		AccountID: account.ID, Name: name + "-key", Credential: tokCipher, Enabled: true,
	})
	if err != nil {
		t.Fatalf("create token %s: %v", name, err)
	}
	if err := h.store.PutTokenSettings(ctx, token.ID, domain.TokenGatewaySettings{BillingMode: domain.BillingBalance}); err != nil {
		t.Fatalf("put token settings: %v", err)
	}
	cfg := domain.DefaultModelPoolConfig()
	cfg.Protocols = []string{domain.ProtocolChat}
	if _, err := h.store.PutPoolState(ctx, token.ID, cfg, nil, 0); err != nil {
		t.Fatalf("put pool state: %v", err)
	}
	if len(models) > 0 {
		if _, err := h.store.ReplaceTokenModels(ctx, token.ID, models); err != nil {
			t.Fatalf("replace token models: %v", err)
		}
	}
	return account, token
}

func (h *harness) seedActiveProbeFor(t *testing.T, tokenID int64, probe domain.Probe) {
	t.Helper()
	probe.TokenID = tokenID
	if probe.Owner == "" {
		probe.Owner = domain.ProbeOwnerActive
	}
	if err := h.store.UpsertProbe(context.Background(), probe); err != nil {
		t.Fatalf("seed probe %d/%s/%s: %v", tokenID, probe.Model, probe.Protocol, err)
	}
}

func (h *harness) currentSettings(t *testing.T) domain.ProbeSettings {
	t.Helper()
	settings, err := h.store.GetProbeSettings(context.Background())
	if err != nil {
		t.Fatalf("get probe settings: %v", err)
	}
	return settings
}

// exhaustAccountBudget 用一条 manual 账占用该账号的一份额度（manual 自身不受限，但仍记账）。
func (h *harness) exhaustAccountBudget(t *testing.T, token domain.UpstreamToken, account domain.Account) {
	t.Helper()
	res, err := h.store.ReserveProbeBudget(context.Background(), persistence.ProbeBudgetRequest{
		Token: token, Site: h.site, Account: account, WorkKind: "manual",
		Model: "budget-hold", Protocol: domain.ProtocolChat,
		Now: h.clock.Now(), Settings: h.currentSettings(t), RoundID: "test-hold",
	})
	if err != nil || !res.OK {
		t.Fatalf("exhaust account budget: res=%+v err=%v", res, err)
	}
}

func (h *harness) clearAccountBackoff(t *testing.T, accountID int64) {
	t.Helper()
	if err := h.store.SetAccountBackoff(context.Background(), accountID,
		h.clock.Now().Add(-time.Minute), ""); err != nil {
		t.Fatalf("clear account backoff: %v", err)
	}
}

func (h *harness) budgetEntries(t *testing.T) []persistence.ProbeBudgetEntryView {
	t.Helper()
	entries, err := h.store.ListProbeBudgetEntries(context.Background(), h.clock.Now().Add(-time.Hour), 100)
	if err != nil {
		t.Fatalf("list budget entries: %v", err)
	}
	return entries
}

func TestAccountBudgetIsPerAccountAndSiteAutoScales(t *testing.T) {
	server := jsonServer(t, chatOK)
	h := newHarness(t, server.URL, Options{})
	h.setPoolConfig(t, func(cfg *domain.ModelPoolConfig) { cfg.Protocols = []string{domain.ProtocolChat} })
	h.setProbeSettings(t, func(s *domain.ProbeSettings) {
		s.AccountBudget.PerMinute = 1
		s.AccountBudget.PerHour = 1
		s.AccountBudget.FirstReservePercent = 0
	})
	account2, token2 := h.addAccountToken(t, "second")
	past := h.clock.Now().Add(-time.Minute)
	h.seedActiveProbe(t, domain.Probe{
		Model: "gpt-test", Protocol: domain.ProtocolChat, Status: domain.ProbeRetry, NextAt: &past,
	})
	h.seedActiveProbeFor(t, token2.ID, domain.Probe{
		Model: "gpt-test", Protocol: domain.ProtocolChat, Status: domain.ProbeRetry, NextAt: &past,
	})

	h.run(t)

	// 两个账号各有一份 1/min 基础额度；站点自动总闸=2，不再合分固定 1。
	if got := h.adapter.callCount(); got != 2 {
		t.Fatalf("per-account budgets should allow both accounts to probe, got %d calls", got)
	}
	for _, tokenID := range []int64{h.token.ID, token2.ID} {
		p, err := h.store.GetProbe(context.Background(), tokenID, "gpt-test", domain.ProtocolChat)
		if err != nil || p.Status != domain.ProbePassed {
			t.Fatalf("token %d probe = %+v err=%v, want passed", tokenID, p, err)
		}
	}
	accounts, err := h.store.ListProbeBudgetAccounts(context.Background(), h.clock.Now(), h.currentSettings(t))
	if err != nil {
		t.Fatalf("list budget accounts: %v", err)
	}
	if len(accounts) != 2 {
		t.Fatalf("budget accounts = %d, want 2: %+v", len(accounts), accounts)
	}
	for _, a := range accounts {
		if a.BaseMinute != 1 || a.BaseHour != 1 || a.SiteCapHour != 2 {
			t.Fatalf("account budget view = %+v, want base 1/1 and auto site cap 2", a)
		}
		if a.AccountID == account2.ID && a.UsedOwnMinute != 1 {
			t.Fatalf("second account used = %+v, want own usage 1", a)
		}
	}
}

func TestExplicitSiteCapBlocksAcrossAccounts(t *testing.T) {
	server := jsonServer(t, chatOK)
	h := newHarness(t, server.URL, Options{})
	h.setPoolConfig(t, func(cfg *domain.ModelPoolConfig) { cfg.Protocols = []string{domain.ProtocolChat} })
	h.setProbeSettings(t, func(s *domain.ProbeSettings) {
		s.AccountBudget.PerMinute = 2
		s.AccountBudget.PerHour = 2
		s.AccountBudget.SiteCapPerMinute = 1
		s.AccountBudget.SiteCapPerHour = 1
		s.AccountBudget.FirstReservePercent = 0
	})
	_, token2 := h.addAccountToken(t, "second")
	past := h.clock.Now().Add(-time.Minute)
	h.seedActiveProbe(t, domain.Probe{
		Model: "gpt-test", Protocol: domain.ProtocolChat, Status: domain.ProbeRetry, NextAt: &past,
	})
	h.seedActiveProbeFor(t, token2.ID, domain.Probe{
		Model: "gpt-test", Protocol: domain.ProtocolChat, Status: domain.ProbeRetry, NextAt: &past,
	})

	h.run(t)

	if got := h.adapter.callCount(); got != 1 {
		t.Fatalf("explicit site cap 1/min must allow only one probe, got %d", got)
	}
	decisions := h.decisionsSince(t, h.clock.Now().Add(-time.Minute))
	found := false
	for _, d := range decisions {
		if d.Decision == decisionSkipped && d.Reason == reasonBudgetRate {
			found = true
		}
	}
	if !found {
		t.Fatalf("missing budget_rate decision for explicit site cap: %+v", decisions)
	}
}

func TestRenewalBorrowsIdleSameSiteBudget(t *testing.T) {
	server := jsonServer(t, chatOK)
	h := newHarness(t, server.URL, Options{})
	h.setPoolConfig(t, func(cfg *domain.ModelPoolConfig) { cfg.Protocols = []string{domain.ProtocolChat} })
	h.setProbeSettings(t, func(s *domain.ProbeSettings) {
		s.AccountBudget.PerMinute = 1
		s.AccountBudget.PerHour = 1
		s.AccountBudget.FirstReservePercent = 0
	})
	lender, _ := h.addAccountToken(t, "lender")
	h.exhaustAccountBudget(t, h.token, h.account)
	now := h.clock.Now()
	tested := now.Add(-20 * time.Hour)
	valid := now.Add(4 * time.Hour)
	due := now.Add(-time.Minute)
	h.seedActiveProbe(t, domain.Probe{
		Model: "gpt-test", Protocol: domain.ProtocolChat, Status: domain.ProbePassed,
		TestedAt: &tested, ValidUntil: &valid, DueAt: &due, NextAt: &due,
	})

	h.run(t)

	if got := h.adapter.callCount(); got != 1 {
		t.Fatalf("borrowed renewal should run once, got %d calls", got)
	}
	probe, err := h.store.GetProbe(context.Background(), h.token.ID, "gpt-test", domain.ProtocolChat)
	if err != nil || probe.Status != domain.ProbePassed {
		t.Fatalf("borrowed renewal probe = %+v err=%v, want passed", probe, err)
	}
	found := false
	for _, entry := range h.budgetEntries(t) {
		if entry.WorkKind == "renewal" && entry.Borrowed && entry.AccountID == h.account.ID &&
			entry.BudgetAccountID == lender.ID && entry.State == "sent" {
			found = true
		}
	}
	if !found {
		t.Fatalf("missing sent borrowed renewal entry lender=%d: %+v", lender.ID, h.budgetEntries(t))
	}
}

func TestRetryCannotBorrowIdleBudget(t *testing.T) {
	server := jsonServer(t, chatOK)
	h := newHarness(t, server.URL, Options{})
	h.setPoolConfig(t, func(cfg *domain.ModelPoolConfig) { cfg.Protocols = []string{domain.ProtocolChat} })
	h.setProbeSettings(t, func(s *domain.ProbeSettings) {
		s.AccountBudget.PerMinute = 1
		s.AccountBudget.PerHour = 1
		s.AccountBudget.FirstReservePercent = 0
	})
	_, _ = h.addAccountToken(t, "idle")
	h.exhaustAccountBudget(t, h.token, h.account)
	past := h.clock.Now().Add(-time.Minute)
	h.seedActiveProbe(t, domain.Probe{
		Model: "gpt-test", Protocol: domain.ProtocolChat, Status: domain.ProbeRetry, NextAt: &past,
	})

	h.run(t)

	if got := h.adapter.callCount(); got != 0 {
		t.Fatalf("retry must not borrow another account's idle budget, got %d calls", got)
	}
	decisions := h.decisionsSince(t, h.clock.Now().Add(-time.Minute))
	if len(decisions) == 0 || decisions[0].Decision != decisionSkipped || decisions[0].Reason != reasonBudgetAccount {
		t.Fatalf("decisions = %+v, want skipped/%s", decisions, reasonBudgetAccount)
	}
	for _, entry := range h.budgetEntries(t) {
		if entry.WorkKind == "retry" {
			t.Fatalf("retry must not create a budget entry when denied: %+v", entry)
		}
	}
}

func TestRenewalReserveIsNotLendable(t *testing.T) {
	server := jsonServer(t, chatOK)
	h := newHarness(t, server.URL, Options{})
	h.setPoolConfig(t, func(cfg *domain.ModelPoolConfig) { cfg.Protocols = []string{domain.ProtocolChat} })
	h.setProbeSettings(t, func(s *domain.ProbeSettings) {
		s.AccountBudget.PerMinute = 1
		s.AccountBudget.PerHour = 1
		s.AccountBudget.FirstReservePercent = 0
	})
	_, lenderToken := h.addAccountToken(t, "reserved")
	now := h.clock.Now()
	// 出借方 30 分钟内有一条自己要到期的续期：这一份小时额度是自留，不能借出。
	lenderTested := now.Add(-20 * time.Hour)
	lenderValid := now.Add(4 * time.Hour)
	lenderDue := now.Add(30 * time.Minute)
	h.seedActiveProbeFor(t, lenderToken.ID, domain.Probe{
		Model: "gpt-test", Protocol: domain.ProtocolChat, Status: domain.ProbePassed,
		TestedAt: &lenderTested, ValidUntil: &lenderValid, DueAt: &lenderDue, NextAt: &lenderDue,
	})
	h.exhaustAccountBudget(t, h.token, h.account)
	due := now.Add(-time.Minute)
	h.seedActiveProbe(t, domain.Probe{
		Model: "gpt-test", Protocol: domain.ProtocolChat, Status: domain.ProbePassed,
		TestedAt: &lenderTested, ValidUntil: &lenderValid, DueAt: &due, NextAt: &due,
	})

	h.run(t)

	if got := h.adapter.callCount(); got != 0 {
		t.Fatalf("reserved renewal capacity must not be lent, got %d calls", got)
	}
	decisions := h.decisionsSince(t, now.Add(-time.Minute))
	if len(decisions) == 0 || decisions[0].Decision != decisionSkipped {
		t.Fatalf("decisions = %+v, want a skipped budget decision", decisions)
	}
}

func TestStaggerEnabledIgnoresRemainingValidityTrigger(t *testing.T) {
	server := jsonServer(t, chatOK)
	h := newHarness(t, server.URL, Options{})
	h.setPoolConfig(t, func(cfg *domain.ModelPoolConfig) { cfg.Protocols = []string{domain.ProtocolChat} })
	now := h.clock.Now()
	tested := now.Add(-20 * time.Hour)
	valid := now.Add(4 * time.Hour)
	due := now.Add(30 * time.Minute)
	h.seedActiveProbe(t, domain.Probe{
		Model: "gpt-test", Protocol: domain.ProtocolChat, Status: domain.ProbePassed,
		TestedAt: &tested, ValidUntil: &valid, DueAt: &due, NextAt: &due,
	})

	h.run(t)
	if got := h.adapter.callCount(); got != 0 {
		t.Fatalf("stagger-enabled due_at must be the only trigger; remaining < validity/6 must not revalidate, got %d calls", got)
	}

	duePast := now.Add(-time.Minute)
	h.seedActiveProbe(t, domain.Probe{
		Model: "gpt-test", Protocol: domain.ProtocolChat, Status: domain.ProbePassed,
		TestedAt: &tested, ValidUntil: &valid, DueAt: &duePast, NextAt: &duePast,
	})
	h.run(t)
	if got := h.adapter.callCount(); got != 1 {
		t.Fatalf("due_at reached should revalidate, got %d calls", got)
	}
}

func TestComputeEarlyReviewsMarksOverloadedFutureBucket(t *testing.T) {
	now := time.Date(2026, 1, 1, 11, 0, 0, 0, time.UTC)
	tested := now.Add(-16*time.Hour - 30*time.Minute) // earliest = tested+16h = 10:30 <= now
	valid := tested.Add(24 * time.Hour)
	preferred := tested.Add(18 * time.Hour) // 12:30, bucket 12:00
	settings := domain.DefaultProbeSettings()
	settings.AccountBudget.PerMinute = 1
	settings.AccountBudget.PerHour = 1
	settings.AccountBudget.SiteCapPerMinute = 0
	settings.AccountBudget.SiteCapPerHour = 0
	settings.Scheduling.LookaheadHours = 6
	site := domain.Site{ID: 1, Name: "s", Enabled: true}
	account := domain.Account{ID: 10, SiteID: 1, Enabled: true}
	tokens := []domain.UpstreamToken{{ID: 100, AccountID: 10, SiteID: 1, Enabled: true}, {ID: 101, AccountID: 10, SiteID: 1, Enabled: true}}
	probes := []domain.Probe{
		{TokenID: 100, Model: "m", Protocol: domain.ProtocolChat, Status: domain.ProbePassed, Owner: domain.ProbeOwnerActive,
			TestedAt: &tested, ValidUntil: &valid, DueAt: &preferred, NextAt: &preferred, StaggerOffsetSeconds: 7200},
		{TokenID: 101, Model: "m2", Protocol: domain.ProtocolChat, Status: domain.ProbePassed, Owner: domain.ProbeOwnerActive,
			TestedAt: &tested, ValidUntil: &valid, DueAt: &preferred, NextAt: &preferred, StaggerOffsetSeconds: 7200},
	}
	early := computeEarlyReviews(probes, tokens, map[int64]domain.Account{10: account}, map[int64]domain.Site{1: site}, settings, now)
	if len(early) != 2 {
		t.Fatalf("overloaded account hour should mark both eligible rows early, got %v", early)
	}

	// 同一批记录在每账号 2/小时下不过载，不应标记提前。
	settings.AccountBudget.PerHour = 2
	early = computeEarlyReviews(probes, tokens, map[int64]domain.Account{10: account}, map[int64]domain.Site{1: site}, settings, now)
	if len(early) != 0 {
		t.Fatalf("non-overloaded bucket must not mark early, got %v", early)
	}

	// earliest 尚未到（通过后未满 16h）也不能提前。
	settings.AccountBudget.PerHour = 1
	fresh := now.Add(-12 * time.Hour)
	probes[0].TestedAt = &fresh
	probes[0].DueAt = &preferred
	probes[0].StaggerOffsetSeconds = 7200
	probes = probes[:1]
	early = computeEarlyReviews(probes, tokens[:1], map[int64]domain.Account{10: account}, map[int64]domain.Site{1: site}, settings, now)
	if len(early) != 0 {
		t.Fatalf("row before earliest review start must not be early, got %v", early)
	}
}

func TestAdaptiveRetryPausesAndIsWokenByManualOrTraffic(t *testing.T) {
	t.Run("auto pauses after longest ladder and does not auto retry", func(t *testing.T) {
		server := jsonServer(t, func(string) (int, string) { return http.StatusInternalServerError, `{"error":"boom"}` })
		h := newHarness(t, server.URL, Options{})
		h.setPoolConfig(t, func(cfg *domain.ModelPoolConfig) { cfg.Protocols = []string{domain.ProtocolChat} })
		h.setProbeSettings(t, func(s *domain.ProbeSettings) {
			s.AccountBudget.PerMinute = 20
			s.AccountBudget.PerHour = 60
		})
		past := h.clock.Now().Add(-time.Minute)
		h.seedActiveProbe(t, domain.Probe{
			Model: "gpt-test", Protocol: domain.ProtocolChat, Status: domain.ProbeRetry,
			NextAt: &past, FailCount: 4,
		})

		h.run(t)
		if got := h.adapter.callCount(); got != 1 {
			t.Fatalf("fifth transport failure should run once, got %d", got)
		}
		p, err := h.store.GetProbe(context.Background(), h.token.ID, "gpt-test", domain.ProtocolChat)
		if err != nil {
			t.Fatalf("get probe: %v", err)
		}
		if p.Status != domain.ProbeRetry || p.FailCount != 5 || !p.AutoRetryPaused || p.NextAt == nil {
			t.Fatalf("probe after max-wait failure = %+v, want retry/fail5/paused with next_at", p)
		}
		// 即使把 next_at 拨到过去，paused 行也不能被自动再次选中。
		duePast := h.clock.Now().Add(-time.Minute)
		p.NextAt = &duePast
		if err := h.store.UpsertProbe(context.Background(), p); err != nil {
			t.Fatalf("make paused row due: %v", err)
		}
		h.clearAccountBackoff(t, h.account.ID)
		h.run(t)
		if got := h.adapter.callCount(); got != 1 {
			t.Fatalf("paused retry must not auto-run, got %d calls", got)
		}
		decisions := h.decisionsSince(t, h.clock.Now().Add(-time.Minute))
		found := false
		for _, d := range decisions {
			if d.Reason == reasonRetryPaused {
				found = true
			}
		}
		if !found {
			t.Fatalf("missing retry_paused decision: %+v", decisions)
		}

		// 人工定向复测可以跨过暂停并成功，成功后 fail_count/paused 清零。
		h.worker.TriggerProbe(h.token.ID, "gpt-test", domain.ProtocolChat)
		h.run(t)
		if got := h.adapter.callCount(); got != 2 {
			t.Fatalf("manual run against failing upstream should be attempted once more, got %d", got)
		}
	})

	t.Run("manual success wakes paused row", func(t *testing.T) {
		server := jsonServer(t, chatOK)
		h := newHarness(t, server.URL, Options{})
		h.setPoolConfig(t, func(cfg *domain.ModelPoolConfig) { cfg.Protocols = []string{domain.ProtocolChat} })
		future := h.clock.Now().Add(6 * time.Hour)
		h.seedActiveProbe(t, domain.Probe{
			Model: "gpt-test", Protocol: domain.ProtocolChat, Status: domain.ProbeRetry,
			NextAt: &future, FailCount: 5, AutoRetryPaused: true,
		})
		h.run(t)
		if got := h.adapter.callCount(); got != 0 {
			t.Fatalf("paused row must not auto retry, got %d", got)
		}
		h.worker.TriggerProbe(h.token.ID, "gpt-test", domain.ProtocolChat)
		h.run(t)
		if got := h.adapter.callCount(); got != 1 {
			t.Fatalf("manual trigger must run paused row, got %d", got)
		}
		p, _ := h.store.GetProbe(context.Background(), h.token.ID, "gpt-test", domain.ProtocolChat)
		if p.Status != domain.ProbePassed || p.AutoRetryPaused || p.FailCount != 0 {
			t.Fatalf("manual success should reset pause/fail count and pass: %+v", p)
		}
	})

	t.Run("real success traffic wakes paused row without faking passed", func(t *testing.T) {
		server := jsonServer(t, chatOK)
		h := newHarness(t, server.URL, Options{})
		h.setPoolConfig(t, func(cfg *domain.ModelPoolConfig) { cfg.Protocols = []string{domain.ProtocolChat} })
		future := h.clock.Now().Add(6 * time.Hour)
		h.seedActiveProbe(t, domain.Probe{
			Model: "gpt-test", Protocol: domain.ProtocolChat, Status: domain.ProbeRetry,
			NextAt: &future, FailCount: 5, AutoRetryPaused: true, ErrorCode: errUpstreamServerError,
		})
		if err := h.store.TouchTraffic(context.Background(), h.token.ID, "gpt-test", domain.ProtocolChat, h.clock.Now()); err != nil {
			t.Fatalf("touch traffic: %v", err)
		}
		p, _ := h.store.GetProbe(context.Background(), h.token.ID, "gpt-test", domain.ProtocolChat)
		if p.Status != domain.ProbeRetry || p.AutoRetryPaused || p.FailCount != 0 || p.NextAt == nil ||
			p.NextAt.After(h.clock.Now()) {
			t.Fatalf("traffic wake should clear pause and make due, without faking passed: %+v", p)
		}
		// 30 分钟流量延时仍然只作用于失败重试：真实成功刚发生，这条 retry 先被延迟，
		// 不会被立即重试；关闭延时后才允许下一轮执行。
		h.run(t)
		if got := h.adapter.callCount(); got != 0 {
			t.Fatalf("recent real success must still delay failed retry, got %d calls", got)
		}
		h.setProbeSettings(t, func(s *domain.ProbeSettings) { s.TrafficDelayMinutes = 0 })
		h.run(t)
		if got := h.adapter.callCount(); got != 1 {
			t.Fatalf("woken retry should probe once, got %d", got)
		}
	})
}

func TestTransportFailureIsAccountScopedUntilMultipleAccountsFail(t *testing.T) {
	server := jsonServer(t, func(string) (int, string) { return http.StatusBadGateway, `{"error":"bad gateway"}` })
	h := newHarness(t, server.URL, Options{})
	h.setPoolConfig(t, func(cfg *domain.ModelPoolConfig) { cfg.Protocols = []string{domain.ProtocolChat} })
	_, token2 := h.addAccountToken(t, "second")
	past := h.clock.Now().Add(-time.Minute)
	h.seedActiveProbe(t, domain.Probe{
		Model: "gpt-test", Protocol: domain.ProtocolChat, Status: domain.ProbeRetry, NextAt: &past,
	})
	// 给第二账号的 probe 用另一个模型名，避免与第一条共享 target 语义造成混淆。
	h.seedActiveProbeFor(t, token2.ID, domain.Probe{
		Model: "gpt-test-2", Protocol: domain.ProtocolChat, Status: domain.ProbeRetry, NextAt: &past,
	})

	h.run(t)

	if got := h.adapter.callCount(); got != 2 {
		t.Fatalf("two accounts should each attempt once, got %d", got)
	}
	now := h.clock.Now()
	if gate, err := h.store.GetGate(context.Background(), siteOriginKey(h.site.ID)); err != nil || gate == nil || !gate.After(now) {
		t.Fatalf("two accounts with same transport errors should set site gate: gate=%v err=%v", gate, err)
	}
	accounts, err := h.store.ListAccounts(context.Background(), h.site.ID)
	if err != nil {
		t.Fatalf("list accounts: %v", err)
	}
	for _, a := range accounts {
		next, _, err := h.store.GetAccountBackoff(context.Background(), a.ID)
		if err != nil || next == nil || !next.After(now) {
			t.Fatalf("account %d should be paused by transport failure: next=%v err=%v", a.ID, next, err)
		}
	}
}

func TestTrafficDelayIsScopedToSameProtocol(t *testing.T) {
	messagesOK := `{"content":[{"type":"text","text":"42"}]}`
	server := jsonServer(t, func(path string) (int, string) {
		if path == "/v1/messages" {
			return http.StatusOK, messagesOK
		}
		return chatOK(path)
	})
	h := newHarness(t, server.URL, Options{})
	h.setPoolConfig(t, func(cfg *domain.ModelPoolConfig) {
		cfg.Protocols = []string{domain.ProtocolChat, domain.ProtocolMessages}
	})
	now := h.clock.Now()
	past := now.Add(-time.Minute)
	h.seedActiveProbe(t, domain.Probe{
		Model: "gpt-test", Protocol: domain.ProtocolChat, Status: domain.ProbeRetry, NextAt: &past,
	})
	h.seedActiveProbe(t, domain.Probe{
		Model: "gpt-test", Protocol: domain.ProtocolMessages, Status: domain.ProbeRetry, NextAt: &past,
	})
	// 同一个 Key + 同一个模型，只有 chat 有真实成功；messages 的失败重试不能被跨协议顺延。
	if err := h.store.TouchTraffic(context.Background(), h.token.ID, "gpt-test", domain.ProtocolChat, now); err != nil {
		t.Fatalf("touch chat traffic: %v", err)
	}

	h.run(t)

	if got := h.adapter.callCount(); got != 1 {
		t.Fatalf("only non-delayed messages retry should run, got %d calls", got)
	}
	msg, _ := h.store.GetProbe(context.Background(), h.token.ID, "gpt-test", domain.ProtocolMessages)
	chat, _ := h.store.GetProbe(context.Background(), h.token.ID, "gpt-test", domain.ProtocolChat)
	if msg.Status != domain.ProbePassed || msg.TestedAt == nil {
		t.Fatalf("messages retry should not be delayed by chat success: %+v", msg)
	}
	if chat.Status != domain.ProbeRetry || chat.TestedAt != nil {
		t.Fatalf("chat retry should still be delayed by its own successful traffic: %+v", chat)
	}
}

func TestNextFailureRetryAdaptiveLaddersAndLegacyFallback(t *testing.T) {
	now := time.Date(2026, 1, 1, 12, 0, 0, 0, time.UTC)
	adaptive := domain.DefaultProbeSettings()
	if !adaptive.Scheduling.AdaptiveRetryEnabled {
		t.Fatal("adaptive retry must default on")
	}
	type step struct {
		model      string
		class      string
		pathScoped bool
		prev       int
		wantDelay  time.Duration
		wantPaused bool
		wantMax    time.Duration
	}
	steps := []step{
		{"gpt-test", failureTransport, false, 0, 10 * time.Minute, false, 11 * time.Minute},
		{"gpt-test", failureTransport, false, 3, 60 * time.Minute, false, 66 * time.Minute},
		{"gpt-test", failureTransport, false, 4, 60 * time.Minute, true, 60 * time.Minute},
		{"gpt-image-1", failureTransport, false, 0, time.Hour, false, time.Hour + 6*time.Minute},
		{"gpt-image-1", failureTransport, false, 2, 24 * time.Hour, false, 24*time.Hour + 144*time.Minute},
		{"gpt-image-1", failureTransport, false, 3, 24 * time.Hour, true, 24 * time.Hour},
		{"gpt-test", failureModel, false, 0, 24 * time.Hour, false, 24 * time.Hour},
		{"gpt-test", failureModel, false, 1, 7 * 24 * time.Hour, false, 7 * 24 * time.Hour},
		{"gpt-test", failureModel, false, 2, 7 * 24 * time.Hour, true, 7 * 24 * time.Hour},
		{"gpt-test", failureModel, true, 2, 24 * time.Hour, false, 24 * time.Hour},
		{"gpt-test", failureModel, true, 3, 7 * 24 * time.Hour, false, 7 * 24 * time.Hour},
		{"gpt-test", failureModel, true, 4, 7 * 24 * time.Hour, true, 7 * 24 * time.Hour},
		{"gpt-test", failureAccount, false, 0, 15 * time.Minute, false, 15 * time.Minute},
		{"gpt-test", failureAccount, false, 5, 6 * time.Hour, false, 6 * time.Hour},
		{"gpt-test", failureAccount, false, 6, 6 * time.Hour, true, 6 * time.Hour},
	}
	for _, tc := range steps {
		next, paused := nextFailureRetry(adaptive, tc.model, tc.class, tc.pathScoped, tc.prev, now)
		delay := next.Sub(now)
		if paused != tc.wantPaused || delay < tc.wantDelay || delay > tc.wantMax {
			t.Fatalf("%s %s prev=%d path=%v: delay=%s paused=%v, want %s..%s paused=%v",
				tc.model, tc.class, tc.prev, tc.pathScoped, delay, paused, tc.wantDelay, tc.wantMax, tc.wantPaused)
		}
	}

	// 关闭自适应后完整退回旧规则：到最长等待继续循环，不暂停；账户固定 15m。
	legacy := adaptive
	legacy.Scheduling.AdaptiveRetryEnabled = false
	oldCases := []struct {
		model      string
		class      string
		pathScoped bool
		prev       int
		wantMin    time.Duration
		wantMax    time.Duration
	}{
		{"gpt-test", failureTransport, false, 9, 60 * time.Minute, 66 * time.Minute},
		{"gpt-image-1", failureTransport, false, 9, 24 * time.Hour, 24*time.Hour + 144*time.Minute},
		{"gpt-test", failureModel, false, 9, 7 * 24 * time.Hour, 7 * 24 * time.Hour},
		{"gpt-test", failureModel, true, 9, 24 * time.Hour, 24 * time.Hour},
		{"gpt-test", failureAccount, false, 9, 15 * time.Minute, 15 * time.Minute},
	}
	for _, tc := range oldCases {
		next, paused := nextFailureRetry(legacy, tc.model, tc.class, tc.pathScoped, tc.prev, now)
		delay := next.Sub(now)
		if paused || delay < tc.wantMin || delay > tc.wantMax {
			t.Fatalf("legacy %s %s prev=%d path=%v: delay=%s paused=%v, want %s..%s not paused",
				tc.model, tc.class, tc.prev, tc.pathScoped, delay, paused, tc.wantMin, tc.wantMax)
		}
	}
}

func TestCandidatePriorityOrder(t *testing.T) {
	now := time.Date(2026, 1, 1, 12, 0, 0, 0, time.UTC)
	metas := []candidateMeta{
		{rank: 4, tokenID: 10, model: "conversion"},
		{rank: 3, tokenID: 9, model: "retry"},
		{rank: 2, tokenID: 8, model: "early"},
		{rank: 1, tokenID: 3, model: "ordinary"},
		{rank: 1, tokenID: 2, model: "operator", operator: true},
		{rank: 1, tokenID: 1, model: "protected-later", protect: true, deadline: now.Add(time.Hour)},
		{rank: 1, tokenID: 4, model: "protected-earlier", protect: true, deadline: now.Add(-time.Hour)},
		{rank: 0, tokenID: 99, model: "manual"},
	}
	sortCandidateMetas(metas)
	got := make([]string, 0, len(metas))
	for _, m := range metas {
		got = append(got, m.model)
	}
	want := []string{
		"manual", "protected-earlier", "protected-later", "operator",
		"ordinary", "early", "retry", "conversion",
	}
	for i := range want {
		if got[i] != want[i] {
			t.Fatalf("priority order = %v, want %v", got, want)
		}
	}
}

func TestFirstOnboardingBatchOnlyProbesPreferredTargets(t *testing.T) {
	server := jsonServer(t, chatOK)
	h := newHarness(t, server.URL, Options{})
	h.setPoolConfig(t, func(cfg *domain.ModelPoolConfig) {
		cfg.Protocols = []string{domain.ProtocolChat, domain.ProtocolMessages}
	})
	h.setModels(t, "a-model", "b-model")
	h.setProbeSettings(t, func(s *domain.ProbeSettings) {
		s.Scheduling.FirstOnboardingBatch = 1
	})
	h.run(t) // Maintain 入队
	h.runFirst(t)

	if got := h.adapter.callCount(); got != 1 {
		t.Fatalf("first onboarding batch must only probe one preferred target, got %d", got)
	}
	aChat, err := h.store.GetProbe(context.Background(), h.token.ID, "a-model", domain.ProtocolChat)
	if err != nil || aChat.Status != domain.ProbePassed {
		t.Fatalf("preferred first target a-model/chat = %+v err=%v, want passed", aChat, err)
	}
	for _, tc := range []struct {
		model, protocol string
	}{
		{"b-model", domain.ProtocolChat},
		{"a-model", domain.ProtocolMessages},
		{"b-model", domain.ProtocolMessages},
	} {
		p, err := h.store.GetProbe(context.Background(), h.token.ID, tc.model, tc.protocol)
		if err != nil || p.Status != domain.ProbePending || p.Owner != domain.ProbeOwnerFirst {
			t.Fatalf("non-batch target %s/%s = %+v err=%v, want pending/first", tc.model, tc.protocol, p, err)
		}
	}

	// 首批通过后恢复一轮一件，但不会再被首批数量锁死。
	h.runFirst(t)
	if h.adapter.callCount() != 2 {
		t.Fatalf("after first pass another first target should be allowed, got %d", h.adapter.callCount())
	}
}

func TestFirstProbeCanBorrowIdleSameSiteBudget(t *testing.T) {
	server := jsonServer(t, chatOK)
	h := newHarness(t, server.URL, Options{})
	h.setPoolConfig(t, func(cfg *domain.ModelPoolConfig) { cfg.Protocols = []string{domain.ProtocolChat} })
	h.setModels(t, "gpt-test")
	h.setProbeSettings(t, func(s *domain.ProbeSettings) {
		s.AccountBudget.PerMinute = 1
		s.AccountBudget.PerHour = 1
		s.AccountBudget.FirstReservePercent = 0
	})
	lender, _ := h.addAccountToken(t, "lender")
	h.exhaustAccountBudget(t, h.token, h.account)
	h.run(t) // active Maintain 只补建/入队
	h.runFirst(t)

	if got := h.adapter.callCount(); got != 1 {
		t.Fatalf("first probe should borrow idle same-site budget, got %d calls", got)
	}
	p, _ := h.store.GetProbe(context.Background(), h.token.ID, "gpt-test", domain.ProtocolChat)
	if p.Status != domain.ProbePassed {
		t.Fatalf("first probe after borrowing = %+v, want passed", p)
	}
	found := false
	for _, entry := range h.budgetEntries(t) {
		if entry.WorkKind == "first" && entry.Borrowed && entry.AccountID == h.account.ID &&
			entry.BudgetAccountID == lender.ID && entry.State == "sent" {
			found = true
		}
	}
	if !found {
		t.Fatalf("missing borrowed first entry lender=%d: %+v", lender.ID, h.budgetEntries(t))
	}
}
