package persistence

import (
	"context"
	"errors"
	"strconv"
	"testing"
	"time"

	"modelharbor/internal/domain"
)

type budgetTestAccount struct {
	Account domain.Account
	Token   domain.UpstreamToken
}

// createBudgetTestSite 建一个启用站点与若干启用账号/Key（一个账号一把 Key）。
func createBudgetTestSite(t *testing.T, store *Store, name string, accountNames ...string) (domain.Site, []budgetTestAccount) {
	t.Helper()
	ctx := context.Background()
	site, err := store.CreateSite(ctx, domain.Site{
		Name: name, Platform: domain.PlatformSub2API, BaseURL: "http://127.0.0.1:1", Enabled: true,
	})
	if err != nil {
		t.Fatalf("create site %s: %v", name, err)
	}
	accounts := make([]budgetTestAccount, 0, len(accountNames))
	for _, accountName := range accountNames {
		account, err := store.CreateAccount(ctx, domain.Account{
			SiteID: site.ID, Name: accountName, Credential: "x", Enabled: true,
		})
		if err != nil {
			t.Fatalf("create account %s: %v", accountName, err)
		}
		token, err := store.CreateToken(ctx, domain.UpstreamToken{
			AccountID: account.ID, Name: accountName + "-key", Credential: "x", Enabled: true,
		})
		if err != nil {
			t.Fatalf("create token %s: %v", accountName, err)
		}
		accounts = append(accounts, budgetTestAccount{Account: account, Token: token})
	}
	return site, accounts
}

// budgetTestSettings 默认把站点保护闸门放到很大，让账号额度/自留规则单独可测；
// 需要站点闸门的用例再显式改小或归零（0=自动）。
func budgetTestSettings() domain.ProbeSettings {
	settings := domain.DefaultProbeSettings()
	settings.AccountBudget.SiteCapPerMinute = 1000
	settings.AccountBudget.SiteCapPerHour = 10000
	return settings
}

func budgetReserveReq(site domain.Site, acc budgetTestAccount, kind string, now time.Time,
	settings domain.ProbeSettings) ProbeBudgetRequest {
	return ProbeBudgetRequest{
		Token: acc.Token, Site: site, Account: acc.Account, WorkKind: kind,
		Model: "m", Protocol: domain.ProtocolChat, Now: now, Settings: settings, RoundID: "round-1",
	}
}

func mustReserveProbeBudget(t *testing.T, store *Store, req ProbeBudgetRequest) ProbeBudgetReservation {
	t.Helper()
	res, err := store.ReserveProbeBudget(context.Background(), req)
	if err != nil {
		t.Fatalf("reserve probe budget (%s): %v", req.WorkKind, err)
	}
	return res
}

func probeBudgetRowState(t *testing.T, store *Store, id int64) string {
	t.Helper()
	var state string
	if err := store.db.QueryRow(`SELECT state FROM model_pool_origin_reads WHERE id=?`, id).Scan(&state); err != nil {
		t.Fatalf("read origin read state id=%d: %v", id, err)
	}
	return state
}

func hasBudgetAccountView(t *testing.T, views []ProbeBudgetAccountView, accountID int64) ProbeBudgetAccountView {
	t.Helper()
	for _, v := range views {
		if v.AccountID == accountID {
			return v
		}
	}
	t.Fatalf("budget account view for account %d not found in %+v", accountID, views)
	return ProbeBudgetAccountView{}
}

// TestReserveProbeBudgetAccountQuotaAndRollingWindow 覆盖账号基础额度、滚动分钟/小时窗口与拒绝原因。
func TestReserveProbeBudgetAccountQuotaAndRollingWindow(t *testing.T) {
	store := openTestStore(t)
	site, accs := createBudgetTestSite(t, store, "site", "a")
	acc := accs[0]
	now := time.Date(2026, 12, 27, 12, 0, 0, 0, time.UTC)
	settings := budgetTestSettings() // base 4/min, 60/hour；site cap 很大

	// 同一分钟 4 次 renewal 都用自己的额度。
	for i := 0; i < 4; i++ {
		res := mustReserveProbeBudget(t, store, budgetReserveReq(site, acc, ProbeWorkKindRenewal, now.Add(time.Duration(i)*time.Second), settings))
		if !res.OK || res.Borrowed || res.SourceAccountID != acc.Account.ID || res.ID <= 0 || res.Reason != "" {
			t.Fatalf("reservation %d = %+v, want own OK", i+1, res)
		}
		if !res.At.Equal(now.Add(time.Duration(i) * time.Second)) {
			t.Fatalf("reservation %d At = %v, want request now", i+1, res.At)
		}
	}
	// 第 5 次在分钟额度内无余量，且不是自留阻挡 → budget_account。
	denied := mustReserveProbeBudget(t, store, budgetReserveReq(site, acc, ProbeWorkKindRenewal, now.Add(10*time.Second), settings))
	if denied.OK || denied.Reason != ProbeBudgetReasonAccount || denied.ID != 0 {
		t.Fatalf("5th minute reservation = %+v, want budget_account", denied)
	}
	// 窗口滚动：65s 后最早的 4 条都已滑出分钟窗口（小时仍远未满）→ 重新可用。
	rolled := mustReserveProbeBudget(t, store, budgetReserveReq(site, acc, ProbeWorkKindRenewal, now.Add(65*time.Second), settings))
	if !rolled.OK {
		t.Fatalf("reservation after minute window roll = %+v, want OK", rolled)
	}

	// 小时额度：base 10/min & 10/hour，两分钟内分别用 10 次 → 第 21 次因小时额度被拒。
	t.Run("hour window", func(t *testing.T) {
		store := openTestStore(t)
		site, accs := createBudgetTestSite(t, store, "site-hour", "a")
		acc := accs[0]
		settings := budgetTestSettings()
		settings.AccountBudget.PerMinute = 10
		settings.AccountBudget.PerHour = 10
		for i := 0; i < 10; i++ {
			res := mustReserveProbeBudget(t, store, budgetReserveReq(site, acc, ProbeWorkKindRenewal, now.Add(time.Duration(i)*time.Second), settings))
			if !res.OK {
				t.Fatalf("hour setup reservation %d = %+v", i+1, res)
			}
		}
		// 分钟窗口已空，但小时窗口已满 10。
		denied := mustReserveProbeBudget(t, store, budgetReserveReq(site, acc, ProbeWorkKindRenewal, now.Add(61*time.Second), settings))
		if denied.OK || denied.Reason != ProbeBudgetReasonAccount {
			t.Fatalf("hour-cap reservation = %+v, want budget_account", denied)
		}
	})
}

// TestReserveProbeBudgetSiteGate 覆盖站点总闸：0=当前启用账号 base 之和、>0 用配置值、账号额度仍约束。
func TestReserveProbeBudgetSiteGate(t *testing.T) {
	store := openTestStore(t)
	ctx := context.Background()
	site, accs := createBudgetTestSite(t, store, "site", "a", "b", "c")
	a, b, c := accs[0], accs[1], accs[2]
	if err := store.SetAccountEnabled(ctx, c.Account.ID, false); err != nil {
		t.Fatalf("disable account c: %v", err)
	}
	now := time.Date(2026, 12, 27, 12, 0, 0, 0, time.UTC)
	settings := budgetTestSettings()
	settings.AccountBudget.SiteCapPerMinute = 0 // 自动 = 2 个启用账号 * 4 = 8
	settings.AccountBudget.SiteCapPerHour = 0   // 自动 = 2 * 60 = 120

	for i := 0; i < 4; i++ {
		for _, acc := range []budgetTestAccount{a, b} {
			res := mustReserveProbeBudget(t, store, budgetReserveReq(site, acc, ProbeWorkKindRenewal, now, settings))
			if !res.OK {
				t.Fatalf("auto-cap setup reservation account %d = %+v", acc.Account.ID, res)
			}
		}
	}
	// SiteCap*=0 的自动上限（=启用账号 base 之和 8/120）只用于观测，不做站点前置拒绝：
	// 站点已用 8/8 时第 9 次由账号额度/自留/互借给出准确原因 → budget_account（不是 budget_rate）。
	for _, kind := range []string{ProbeWorkKindRenewal, ProbeWorkKindRetry} {
		denied := mustReserveProbeBudget(t, store, budgetReserveReq(site, a, kind, now, settings))
		if denied.OK || denied.Reason != ProbeBudgetReasonAccount {
			t.Fatalf("auto site cap %s reservation = %+v, want budget_account (no auto site pre-reject)", kind, denied)
		}
	}
	// 观测口径：自动站点上限按启用账号计（停用的 c 不计、也不出现在 accounts）。
	views, err := store.ListProbeBudgetAccounts(ctx, now, settings)
	if err != nil {
		t.Fatalf("list budget accounts: %v", err)
	}
	if len(views) != 2 {
		t.Fatalf("budget account views = %d, want 2 enabled accounts only: %+v", len(views), views)
	}
	va := hasBudgetAccountView(t, views, a.Account.ID)
	if va.SiteCapMinute != 8 || va.SiteCapHour != 120 || va.UsedOwnMinute != 4 {
		t.Fatalf("account A view = %+v, want site cap 8/120 usedOwn 4", va)
	}
	if _, found := findBudgetAccountView(views, c.Account.ID); found {
		t.Fatalf("disabled account c must not be listed: %+v", views)
	}

	// 配置值 >0 时直接采用，站点闸门可与账号额度独立生效。
	t.Run("configured cap smaller than base sum", func(t *testing.T) {
		store := openTestStore(t)
		site, accs := createBudgetTestSite(t, store, "site-cap", "a", "b")
		settings := budgetTestSettings()
		settings.AccountBudget.SiteCapPerMinute = 2
		settings.AccountBudget.SiteCapPerHour = 100
		for i := 0; i < 2; i++ {
			res := mustReserveProbeBudget(t, store, budgetReserveReq(site, accs[i], ProbeWorkKindRenewal, now, settings))
			if !res.OK {
				t.Fatalf("configured cap setup %d = %+v", i+1, res)
			}
		}
		denied := mustReserveProbeBudget(t, store, budgetReserveReq(site, accs[0], ProbeWorkKindRenewal, now, settings))
		if denied.OK || denied.Reason != ProbeBudgetReasonRate {
			t.Fatalf("configured cap reservation = %+v, want budget_rate", denied)
		}
	})

	// 配置值 > 账号 base 之和：账号额度仍分别约束（A 4 次后 A 被拒，但 B 仍可用）。
	t.Run("configured cap larger than base sum keeps account quota", func(t *testing.T) {
		store := openTestStore(t)
		site, accs := createBudgetTestSite(t, store, "site-bigcap", "a", "b")
		settings := budgetTestSettings()
		settings.AccountBudget.SiteCapPerMinute = 100
		settings.AccountBudget.SiteCapPerHour = 1000
		settings.AccountBudget.LendingEnabled = false // 只验证账号额度仍分别约束，不引入互借
		for i := 0; i < 4; i++ {
			if res := mustReserveProbeBudget(t, store, budgetReserveReq(site, accs[0], ProbeWorkKindRenewal, now, settings)); !res.OK {
				t.Fatalf("bigcap setup %d = %+v", i+1, res)
			}
		}
		denied := mustReserveProbeBudget(t, store, budgetReserveReq(site, accs[0], ProbeWorkKindRenewal, now, settings))
		if denied.OK || denied.Reason != ProbeBudgetReasonAccount {
			t.Fatalf("account quota under big site cap = %+v, want budget_account", denied)
		}
		if res := mustReserveProbeBudget(t, store, budgetReserveReq(site, accs[1], ProbeWorkKindRenewal, now, settings)); !res.OK {
			t.Fatalf("account B should still have its own quota: %+v", res)
		}
	})
}

func findBudgetAccountView(views []ProbeBudgetAccountView, accountID int64) (ProbeBudgetAccountView, bool) {
	for _, v := range views {
		if v.AccountID == accountID {
			return v, true
		}
	}
	return ProbeBudgetAccountView{}, false
}

// TestReserveProbeBudgetProtectsFirstReserve 覆盖 renewal 必须为 pending 首探留出 firstReserved；
// first 可以使用自己的 first 预留。
func TestReserveProbeBudgetProtectsFirstReserve(t *testing.T) {
	store := openTestStore(t)
	ctx := context.Background()
	site, accs := createBudgetTestSite(t, store, "site", "a")
	acc := accs[0]
	now := time.Date(2026, 12, 27, 12, 0, 0, 0, time.UTC)
	settings := budgetTestSettings() // base 4/min 60/hour, firstReservePercent 10 → firstMinute=1

	if err := store.EnsureFirstProbe(ctx, acc.Token.ID, "first-target", domain.ProtocolChat, now, 24*time.Hour); err != nil {
		t.Fatalf("ensure first probe: %v", err)
	}
	// pending first 存在：firstReservedMinute = min(ceil(4*10/100)=1, 1) = 1。
	// renewal 只能用自己的 3 个（0/1/2+1 < 4）；第 4 次即使 usedOwn=3<4 也被自留挡住。
	for i := 0; i < 3; i++ {
		res := mustReserveProbeBudget(t, store, budgetReserveReq(site, acc, ProbeWorkKindRenewal, now, settings))
		if !res.OK {
			t.Fatalf("renewal %d = %+v, want OK", i+1, res)
		}
	}
	deniedRenewal := mustReserveProbeBudget(t, store, budgetReserveReq(site, acc, ProbeWorkKindRenewal, now, settings))
	if deniedRenewal.OK || deniedRenewal.Reason != ProbeBudgetReasonReserved {
		t.Fatalf("renewal using first reserve = %+v, want budget_reserved", deniedRenewal)
	}
	// retry/conversion 也不能动 first 预留。
	for _, kind := range []string{ProbeWorkKindRetry, ProbeWorkKindConversion} {
		denied := mustReserveProbeBudget(t, store, budgetReserveReq(site, acc, kind, now, settings))
		if denied.OK || denied.Reason != ProbeBudgetReasonReserved {
			t.Fatalf("%s using first reserve = %+v, want budget_reserved", kind, denied)
		}
	}
	// first 可以使用自己的 first 预留（只须留足 dueReserved，此处为 0）。
	first := mustReserveProbeBudget(t, store, budgetReserveReq(site, acc, ProbeWorkKindFirst, now, settings))
	if !first.OK || first.Borrowed || first.SourceAccountID != acc.Account.ID {
		t.Fatalf("first reservation using own first reserve = %+v, want own OK", first)
	}
	// 用完后 usedOwn=4=base，再 first 就真的没有账号额度了 → budget_account。
	deniedFirst := mustReserveProbeBudget(t, store, budgetReserveReq(site, acc, ProbeWorkKindFirst, now, settings))
	if deniedFirst.OK || deniedFirst.Reason != ProbeBudgetReasonAccount {
		t.Fatalf("first after exhausting base = %+v, want budget_account", deniedFirst)
	}
}

// TestReserveProbeBudgetProtectsDueRenewals 覆盖 retry/conversion 必须留足 dueReserved，
// 以及 usedOwn 触顶时原因从 budget_reserved 变为 budget_account。
func TestReserveProbeBudgetProtectsDueRenewals(t *testing.T) {
	store := openTestStore(t)
	ctx := context.Background()
	site, accs := createBudgetTestSite(t, store, "site", "a")
	acc := accs[0]
	now := time.Date(2026, 12, 27, 12, 0, 0, 0, time.UTC)
	settings := budgetTestSettings()
	settings.AccountBudget.PerMinute = 4
	settings.AccountBudget.PerHour = 4
	settings.AccountBudget.SiteCapPerMinute = 100
	settings.AccountBudget.SiteCapPerHour = 100
	settings.AccountBudget.LendingEnabled = false

	// 3 条 passed active 记录将在 30 分钟后到期：dueReservedHour=3、dueReservedMinute=0。
	due := now.Add(30 * time.Minute)
	tested := now.Add(-8 * time.Hour)
	valid := now.Add(16 * time.Hour)
	for i := 0; i < 3; i++ {
		if err := store.UpsertProbe(ctx, domain.Probe{
			TokenID: acc.Token.ID, Model: "due-" + string(rune('a'+i)), Protocol: domain.ProtocolChat,
			Status: domain.ProbePassed, Owner: domain.ProbeOwnerActive,
			TestedAt: &tested, ValidUntil: &valid, DueAt: &due, NextAt: &due,
		}); err != nil {
			t.Fatalf("seed due probe %d: %v", i, err)
		}
	}
	// 第一次 retry：usedOwn(0) + due(3) + first(0) = 3 < base 4 → 允许。
	allowed := mustReserveProbeBudget(t, store, budgetReserveReq(site, acc, ProbeWorkKindRetry, now, settings))
	if !allowed.OK {
		t.Fatalf("first retry leaving due reserve = %+v, want OK", allowed)
	}
	// 第二次：usedOwn(1) + due(3) = 4 不再 < 4 → budget_reserved（usedOwn 本身还 < base）。
	for _, kind := range []string{ProbeWorkKindRetry, ProbeWorkKindConversion} {
		denied := mustReserveProbeBudget(t, store, budgetReserveReq(site, acc, kind, now, settings))
		if denied.OK || denied.Reason != ProbeBudgetReasonReserved {
			t.Fatalf("%s eating due reserve = %+v, want budget_reserved", kind, denied)
		}
	}
	// 用 manual 把 usedOwn 填到 base：重试原因变为 budget_account（manual 不受限但仍记账）。
	for i := 0; i < 3; i++ {
		if res := mustReserveProbeBudget(t, store, budgetReserveReq(site, acc, ProbeWorkKindManual, now, settings)); !res.OK {
			t.Fatalf("manual fill %d = %+v", i+1, res)
		}
	}
	denied := mustReserveProbeBudget(t, store, budgetReserveReq(site, acc, ProbeWorkKindRetry, now, settings))
	if denied.OK || denied.Reason != ProbeBudgetReasonAccount {
		t.Fatalf("retry when usedOwn>=base = %+v, want budget_account", denied)
	}
}

// TestReserveProbeBudgetLendsWithinSiteAndSelectionOrder 覆盖同站点互借、借出方排序、
// 仅 renewal/first 可借、跨站点不借。
func TestReserveProbeBudgetLendsWithinSiteAndSelectionOrder(t *testing.T) {
	store := openTestStore(t)
	ctx := context.Background()
	site, accs := createBudgetTestSite(t, store, "site", "a", "b", "c")
	a, b, c := accs[0], accs[1], accs[2]
	now := time.Date(2026, 12, 27, 12, 0, 0, 0, time.UTC)
	settings := budgetTestSettings() // base 4/min 60/hour, lending enabled, site caps 很大

	// A 用掉自己的 4 个 renewal。
	for i := 0; i < 4; i++ {
		if res := mustReserveProbeBudget(t, store, budgetReserveReq(site, a, ProbeWorkKindRenewal, now, settings)); !res.OK {
			t.Fatalf("A own renewal %d = %+v", i+1, res)
		}
	}
	// retry / conversion 只能用自己的，即便 B/C 有大量可借额度也不借。
	for _, kind := range []string{ProbeWorkKindRetry, ProbeWorkKindConversion} {
		denied := mustReserveProbeBudget(t, store, budgetReserveReq(site, a, kind, now, settings))
		if denied.OK || denied.Reason != ProbeBudgetReasonAccount || denied.SourceAccountID != 0 {
			t.Fatalf("%s from exhausted A = %+v, want budget_account without borrowing", kind, denied)
		}
	}
	// 1) B 与 C 都可借（4/4）：按 accountId 升序选 B。
	r1 := mustReserveProbeBudget(t, store, budgetReserveReq(site, a, ProbeWorkKindRenewal, now, settings))
	if !r1.OK || !r1.Borrowed || r1.SourceAccountID != b.Account.ID {
		t.Fatalf("borrow #1 = %+v, want borrowed from B(%d)", r1, b.Account.ID)
	}
	// 2) B 剩 3，C 剩 4：lendable 降序选 C。
	r2 := mustReserveProbeBudget(t, store, budgetReserveReq(site, a, ProbeWorkKindRenewal, now, settings))
	if !r2.OK || !r2.Borrowed || r2.SourceAccountID != c.Account.ID {
		t.Fatalf("borrow #2 = %+v, want borrowed from C(%d)", r2, c.Account.ID)
	}
	// 3) B 与 C 都剩 3：同额度按 accountId 升序选 B。
	r3 := mustReserveProbeBudget(t, store, budgetReserveReq(site, a, ProbeWorkKindRenewal, now, settings))
	if !r3.OK || !r3.Borrowed || r3.SourceAccountID != b.Account.ID {
		t.Fatalf("borrow #3 = %+v, want borrowed from B(%d)", r3, b.Account.ID)
	}
	// 4) first 也可借：此时 B 剩 2、C 剩 3 → 选 C。
	r4 := mustReserveProbeBudget(t, store, budgetReserveReq(site, a, ProbeWorkKindFirst, now, settings))
	if !r4.OK || !r4.Borrowed || r4.SourceAccountID != c.Account.ID {
		t.Fatalf("first borrow #4 = %+v, want borrowed from C(%d)", r4, c.Account.ID)
	}

	// 观测：借入/借出/自用/额度来源口径。
	views, err := store.ListProbeBudgetAccounts(ctx, now, settings)
	if err != nil {
		t.Fatalf("list budget accounts: %v", err)
	}
	va := hasBudgetAccountView(t, views, a.Account.ID)
	vb := hasBudgetAccountView(t, views, b.Account.ID)
	vc := hasBudgetAccountView(t, views, c.Account.ID)
	if va.UsedOwnMinute != 4 || va.SelfUsedMinute != 8 || va.BorrowedMinute != 4 || va.LentMinute != 0 {
		t.Fatalf("A view usedOwn/selfUsed/borrowed/lent = %d/%d/%d/%d, want 4/8/4/0",
			va.UsedOwnMinute, va.SelfUsedMinute, va.BorrowedMinute, va.LentMinute)
	}
	if vb.UsedOwnMinute != 2 || vb.LentMinute != 2 || vb.SelfUsedMinute != 0 {
		t.Fatalf("B view usedOwn/lent/selfUsed = %d/%d/%d, want 2/2/0", vb.UsedOwnMinute, vb.LentMinute, vb.SelfUsedMinute)
	}
	if vc.UsedOwnMinute != 2 || vc.LentMinute != 2 || vc.SelfUsedMinute != 0 {
		t.Fatalf("C view usedOwn/lent/selfUsed = %d/%d/%d, want 2/2/0", vc.UsedOwnMinute, vc.LentMinute, vc.SelfUsedMinute)
	}
	for _, pair := range []struct {
		view ProbeBudgetAccountView
		want int
	}{
		{vb, 2}, {vc, 2},
	} {
		if len(pair.view.Borrowers) != 1 || pair.view.Borrowers[0].AccountID != a.Account.ID ||
			pair.view.Borrowers[0].AccountName != "a" || pair.view.Borrowers[0].Count != pair.want {
			t.Fatalf("lender %d borrowers = %+v, want A count %d", pair.view.AccountID, pair.view.Borrowers, pair.want)
		}
	}

	// 跨站点不借：siteX 只有 A、siteY 有可借账号；站点闸门配置放大，避免 rate 先挡。
	t.Run("no cross-site lending", func(t *testing.T) {
		store := openTestStore(t)
		siteX, accsX := createBudgetTestSite(t, store, "site-x", "a")
		_, accsY := createBudgetTestSite(t, store, "site-y", "y")
		_ = accsY
		settings := budgetTestSettings()
		settings.AccountBudget.SiteCapPerMinute = 100
		settings.AccountBudget.SiteCapPerHour = 1000
		for i := 0; i < 4; i++ {
			if res := mustReserveProbeBudget(t, store, budgetReserveReq(siteX, accsX[0], ProbeWorkKindRenewal, now, settings)); !res.OK {
				t.Fatalf("siteX own renewal %d = %+v", i+1, res)
			}
		}
		denied := mustReserveProbeBudget(t, store, budgetReserveReq(siteX, accsX[0], ProbeWorkKindRenewal, now, settings))
		if denied.OK || denied.Borrowed || denied.Reason != ProbeBudgetReasonAccount {
			t.Fatalf("cross-site renewal = %+v, want budget_account (same-site lenders only)", denied)
		}
	})
}

// TestReserveProbeBudgetManualExemptAndRefund 覆盖 manual 不受预算/站点闸门限制但记账，
// 以及 refunded 不计入用量、sent 不退款。
func TestReserveProbeBudgetManualExemptAndRefund(t *testing.T) {
	store := openTestStore(t)
	ctx := context.Background()
	site, accs := createBudgetTestSite(t, store, "site", "a")
	acc := accs[0]
	now := time.Date(2026, 12, 27, 12, 0, 0, 0, time.UTC)
	settings := budgetTestSettings()
	settings.AccountBudget.PerMinute = 2
	settings.AccountBudget.PerHour = 60
	settings.AccountBudget.SiteCapPerMinute = 3
	settings.AccountBudget.SiteCapPerHour = 100

	var ids []int64
	for i := 0; i < 3; i++ {
		res := mustReserveProbeBudget(t, store, budgetReserveReq(site, acc, ProbeWorkKindManual, now, settings))
		if !res.OK || res.Borrowed || res.SourceAccountID != acc.Account.ID || res.ID <= 0 {
			t.Fatalf("manual reservation %d = %+v, want own OK even beyond caps", i+1, res)
		}
		ids = append(ids, res.ID)
	}
	// 站点已用 3/3：自动非 manual 先撞站点闸门。
	denied := mustReserveProbeBudget(t, store, budgetReserveReq(site, acc, ProbeWorkKindRenewal, now, settings))
	if denied.OK || denied.Reason != ProbeBudgetReasonRate {
		t.Fatalf("renewal beyond site cap after manual = %+v, want budget_rate", denied)
	}
	origin := siteOriginKey(site.ID)
	if n, err := store.CountOriginReads(ctx, origin, "probe", now.Add(-time.Minute)); err != nil || n != 3 {
		t.Fatalf("CountOriginReads after manual = %d err=%v, want 3", n, err)
	}

	// sent 之后不能退款。
	if err := store.MarkProbeBudgetSent(ctx, ids[0], now); err != nil {
		t.Fatalf("mark sent: %v", err)
	}
	if got := probeBudgetRowState(t, store, ids[0]); got != probeBudgetStateSent {
		t.Fatalf("state after mark = %q, want sent", got)
	}
	if err := store.RefundProbeBudget(ctx, ids[0], now); err != nil {
		t.Fatalf("refund sent: %v", err)
	}
	if got := probeBudgetRowState(t, store, ids[0]); got != probeBudgetStateSent {
		t.Fatalf("state after refunding sent row = %q, want sent (no refund after send)", got)
	}
	// 退还 2、3：reserved→refunded；再退一次幂等。
	for _, id := range ids[1:] {
		if err := store.RefundProbeBudget(ctx, id, now); err != nil {
			t.Fatalf("refund %d: %v", id, err)
		}
		if err := store.RefundProbeBudget(ctx, id, now); err != nil {
			t.Fatalf("double refund %d: %v", id, err)
		}
		if got := probeBudgetRowState(t, store, id); got != probeBudgetStateRefunded {
			t.Fatalf("state after refund = %q, want refunded", got)
		}
	}
	// 退款计数：只剩 sent 的 1 条；站点用量也只有 1。
	if n, err := store.CountOriginReads(ctx, origin, "probe", now.Add(-time.Minute)); err != nil || n != 1 {
		t.Fatalf("CountOriginReads after refund = %d err=%v, want 1", n, err)
	}
	siteUsage, err := store.ListSiteProbeUsage(ctx, now)
	if err != nil || len(siteUsage) != 1 || siteUsage[0].MinuteUsed != 1 || siteUsage[0].HourUsed != 1 {
		t.Fatalf("ListSiteProbeUsage after refund = %+v err=%v, want 1/1", siteUsage, err)
	}
	views, err := store.ListProbeBudgetAccounts(ctx, now, settings)
	if err != nil || len(views) != 1 || views[0].UsedOwnMinute != 1 || views[0].SelfUsedMinute != 1 {
		t.Fatalf("budget view after refund = %+v err=%v, want usedOwn/selfUsed 1", views, err)
	}
	// 站点闸门恢复：used 1 + 1 <= cap 3，账号 usedOwn 1 + 0 < base 2 → renewal 成功。
	restored := mustReserveProbeBudget(t, store, budgetReserveReq(site, acc, ProbeWorkKindRenewal, now, settings))
	if !restored.OK {
		t.Fatalf("renewal after refunds = %+v, want OK (capacity restored)", restored)
	}

	// 账目 entries：包含 refunded 行（state 可见），按 id DESC。
	entries, err := store.ListProbeBudgetEntries(ctx, now.Add(-time.Hour), 200)
	if err != nil {
		t.Fatalf("list budget entries: %v", err)
	}
	if len(entries) != 4 {
		t.Fatalf("budget entries = %d, want 4 (3 manual + 1 renewal): %+v", len(entries), entries)
	}
	if entries[0].ID <= entries[1].ID {
		t.Fatalf("entries not ordered by id DESC: %+v", entries)
	}
	states := map[int64]string{}
	for _, e := range entries {
		states[e.ID] = e.State
		if e.WorkKind != ProbeWorkKindManual && e.ID != restored.ID {
			t.Fatalf("unexpected entry workKind: %+v", e)
		}
		if e.SiteID != site.ID || e.AccountID != acc.Account.ID || e.TokenID != acc.Token.ID ||
			e.BudgetAccountID != acc.Account.ID || e.Model != "m" || e.Protocol != domain.ProtocolChat ||
			e.ClientProtocol != "" || e.Borrowed {
			t.Fatalf("unexpected entry fields: %+v", e)
		}
		if !e.At.Equal(now) {
			t.Fatalf("entry at = %v, want %v", e.At, now)
		}
	}
	if states[ids[1]] != probeBudgetStateRefunded || states[ids[2]] != probeBudgetStateRefunded ||
		states[ids[0]] != probeBudgetStateSent {
		t.Fatalf("entry states = %+v, want refunded/refunded/sent", states)
	}
	// 最近窗口过滤 + limit 上限。
	if filtered, err := store.ListProbeBudgetEntries(ctx, now.Add(time.Second), 200); err != nil || len(filtered) != 0 {
		t.Fatalf("entries since future window = %+v err=%v, want empty", filtered, err)
	}
	if limited, err := store.ListProbeBudgetEntries(ctx, now.Add(-time.Hour), 2); err != nil || len(limited) != 2 {
		t.Fatalf("limited entries = %+v err=%v, want 2", limited, err)
	}
	if capped, err := store.ListProbeBudgetEntries(ctx, now.Add(-time.Hour), 9999); err != nil || len(capped) != 4 {
		t.Fatalf("capped entries = %d err=%v, want 4", len(capped), err)
	}
}

// TestProbeBudgetStateTransitions 覆盖预占状态机：Mark/Refund 幂等、不存在 ID 返回 ErrNotFound。
func TestProbeBudgetStateTransitions(t *testing.T) {
	store := openTestStore(t)
	ctx := context.Background()
	site, accs := createBudgetTestSite(t, store, "site", "a")
	acc := accs[0]
	now := time.Date(2026, 12, 27, 12, 0, 0, 0, time.UTC)
	settings := budgetTestSettings()

	first := mustReserveProbeBudget(t, store, budgetReserveReq(site, acc, ProbeWorkKindRenewal, now, settings))
	if !first.OK || probeBudgetRowState(t, store, first.ID) != probeBudgetStateReserved {
		t.Fatalf("new reservation = %+v state %q, want reserved", first, probeBudgetRowState(t, store, first.ID))
	}
	// 账目字段落库：round_id/work_kind/model/protocol/client_protocol/token_id。
	var roundID, workKind, model, protocol, clientProtocol string
	var tokenID int64
	if err := store.db.QueryRow(`SELECT round_id, work_kind, model, protocol, client_protocol, token_id
		FROM model_pool_origin_reads WHERE id=?`, first.ID).
		Scan(&roundID, &workKind, &model, &protocol, &clientProtocol, &tokenID); err != nil {
		t.Fatalf("read reservation ledger fields: %v", err)
	}
	if roundID != "round-1" || workKind != ProbeWorkKindRenewal || model != "m" ||
		protocol != domain.ProtocolChat || clientProtocol != "" || tokenID != acc.Token.ID {
		t.Fatalf("reservation ledger fields = %q/%q/%q/%q/%q/%d", roundID, workKind, model, protocol, clientProtocol, tokenID)
	}
	if err := store.MarkProbeBudgetSent(ctx, first.ID, now); err != nil {
		t.Fatalf("mark sent: %v", err)
	}
	if err := store.MarkProbeBudgetSent(ctx, first.ID, now); err != nil {
		t.Fatalf("mark sent twice should be idempotent: %v", err)
	}
	if got := probeBudgetRowState(t, store, first.ID); got != probeBudgetStateSent {
		t.Fatalf("state after double mark = %q", got)
	}

	second := mustReserveProbeBudget(t, store, budgetReserveReq(site, acc, ProbeWorkKindRenewal, now, settings))
	if !second.OK {
		t.Fatalf("second reservation = %+v", second)
	}
	if err := store.RefundProbeBudget(ctx, second.ID, now); err != nil {
		t.Fatalf("refund: %v", err)
	}
	// 已退款后 Mark 不生效（幂等 nil）。
	if err := store.MarkProbeBudgetSent(ctx, second.ID, now); err != nil {
		t.Fatalf("mark refunded should be harmless: %v", err)
	}
	if got := probeBudgetRowState(t, store, second.ID); got != probeBudgetStateRefunded {
		t.Fatalf("state after marking refunded = %q, want refunded", got)
	}
	// conversion 的 client_protocol 也随账落库（转换链探测的客户端协议）。
	convReq := budgetReserveReq(site, acc, ProbeWorkKindConversion, now, settings)
	convReq.ClientProtocol = domain.ProtocolMessages
	conv := mustReserveProbeBudget(t, store, convReq)
	if !conv.OK {
		t.Fatalf("conversion reservation = %+v, want OK", conv)
	}
	if err := store.db.QueryRow(`SELECT work_kind, client_protocol FROM model_pool_origin_reads WHERE id=?`, conv.ID).
		Scan(&workKind, &clientProtocol); err != nil {
		t.Fatalf("read conversion reservation fields: %v", err)
	}
	if workKind != ProbeWorkKindConversion || clientProtocol != domain.ProtocolMessages {
		t.Fatalf("conversion ledger fields = workKind %q clientProtocol %q", workKind, clientProtocol)
	}

	// 旧模式 no-op 的 ID=0 直接返回 nil。
	if err := store.MarkProbeBudgetSent(ctx, 0, now); err != nil {
		t.Fatalf("mark id=0 should be no-op: %v", err)
	}
	if err := store.RefundProbeBudget(ctx, 0, now); err != nil {
		t.Fatalf("refund id=0 should be no-op: %v", err)
	}
	// 不存在的 ID 报 ErrNotFound，避免静默丢账。
	if err := store.MarkProbeBudgetSent(ctx, 999999, now); !errors.Is(err, ErrNotFound) {
		t.Fatalf("mark missing id err = %v, want ErrNotFound", err)
	}
	if err := store.RefundProbeBudget(ctx, 999999, now); !errors.Is(err, ErrNotFound) {
		t.Fatalf("refund missing id err = %v, want ErrNotFound", err)
	}
}

// TestReserveProbeBudgetLegacyModeNoop 覆盖 AccountBudget.Enabled=false：不写 v2 账，返回 no-op OK，
// 旧 activeSiteRate*/AddOriginRead 路径由调用方负责。
func TestReserveProbeBudgetLegacyModeNoop(t *testing.T) {
	store := openTestStore(t)
	ctx := context.Background()
	site, accs := createBudgetTestSite(t, store, "site", "a")
	acc := accs[0]
	now := time.Date(2026, 12, 27, 12, 0, 0, 0, time.UTC)
	settings := budgetTestSettings()
	settings.AccountBudget.Enabled = false

	for _, kind := range []string{ProbeWorkKindManual, ProbeWorkKindRenewal, ProbeWorkKindFirst} {
		res := mustReserveProbeBudget(t, store, budgetReserveReq(site, acc, kind, now, settings))
		if !res.OK || res.ID != 0 || res.SourceAccountID != acc.Account.ID || res.Borrowed || res.Reason != "" {
			t.Fatalf("legacy mode %s reservation = %+v, want no-op OK with id 0", kind, res)
		}
	}
	var n int
	if err := store.db.QueryRow(`SELECT COUNT(*) FROM model_pool_origin_reads`).Scan(&n); err != nil || n != 0 {
		t.Fatalf("legacy mode wrote %d origin_reads rows, want 0", n)
	}
	if got, err := store.CountOriginReads(ctx, siteOriginKey(site.ID), "probe", now.Add(-time.Hour)); err != nil || got != 0 {
		t.Fatalf("legacy mode CountOriginReads = %d err=%v, want 0", got, err)
	}
}

// TestProbeBudgetAccountsObservation 覆盖观测字段：自留、首探自留、可借、借入借出、borrowers、
// 停用账号不计入站点自动上限、空集合非 nil。
func TestProbeBudgetAccountsObservation(t *testing.T) {
	store := openTestStore(t)
	ctx := context.Background()
	site1, accs1 := createBudgetTestSite(t, store, "site-1", "acc-a", "acc-b", "acc-d")
	a, b, d := accs1[0], accs1[1], accs1[2]
	if err := store.SetAccountEnabled(ctx, d.Account.ID, false); err != nil {
		t.Fatalf("disable D: %v", err)
	}
	_, accs2 := createBudgetTestSite(t, store, "site-2", "acc-e")
	e := accs2[0]
	now := time.Date(2026, 12, 27, 12, 0, 0, 0, time.UTC)
	settings := domain.DefaultProbeSettings() // base 4/min 60/hour, site cap auto, first 10%

	// A：1 条 30 分钟后到期的 passed active 记录 → reservedHour=1。
	due := now.Add(30 * time.Minute)
	tested := now.Add(-8 * time.Hour)
	valid := now.Add(16 * time.Hour)
	if err := store.UpsertProbe(ctx, domain.Probe{
		TokenID: a.Token.ID, Model: "due-a", Protocol: domain.ProtocolChat,
		Status: domain.ProbePassed, Owner: domain.ProbeOwnerActive,
		TestedAt: &tested, ValidUntil: &valid, DueAt: &due, NextAt: &due,
	}); err != nil {
		t.Fatalf("seed A due probe: %v", err)
	}
	// A：2 条 pending 首探 → firstPending=2；firstReservedMinute=min(1,2)=1，Hour=min(6,2)=2。
	for _, model := range []string{"first-a", "first-b"} {
		if err := store.EnsureFirstProbe(ctx, a.Token.ID, model, domain.ProtocolChat, now, 24*time.Hour); err != nil {
			t.Fatalf("ensure first probe %s: %v", model, err)
		}
	}
	// A 发 5 次 renewal：前 3 次用自己（留 first 预留），后 2 次向 B 借。
	for i := 0; i < 5; i++ {
		res := mustReserveProbeBudget(t, store, budgetReserveReq(site1, a, ProbeWorkKindRenewal, now, settings))
		if !res.OK {
			t.Fatalf("A renewal %d = %+v", i+1, res)
		}
		if i < 3 {
			if res.Borrowed || res.SourceAccountID != a.Account.ID {
				t.Fatalf("A renewal %d = %+v, want own", i+1, res)
			}
		} else if !res.Borrowed || res.SourceAccountID != b.Account.ID {
			t.Fatalf("A renewal %d = %+v, want borrowed from B", i+1, res)
		}
	}

	views, err := store.ListProbeBudgetAccounts(ctx, now, settings)
	if err != nil {
		t.Fatalf("list budget accounts: %v", err)
	}
	if len(views) != 3 {
		t.Fatalf("budget account views = %d, want 3 (A,B,E; D disabled): %+v", len(views), views)
	}
	if _, found := findBudgetAccountView(views, d.Account.ID); found {
		t.Fatalf("disabled account D must not be listed")
	}
	va := hasBudgetAccountView(t, views, a.Account.ID)
	vb := hasBudgetAccountView(t, views, b.Account.ID)
	ve := hasBudgetAccountView(t, views, e.Account.ID)

	if va.SiteID != site1.ID || va.SiteName != "site-1" || va.AccountName != "acc-a" ||
		va.BaseMinute != 4 || va.BaseHour != 60 || va.SiteCapMinute != 8 || va.SiteCapHour != 120 {
		t.Fatalf("A base/site fields = %+v", va)
	}
	if va.UsedOwnMinute != 3 || va.UsedOwnHour != 3 {
		t.Fatalf("A usedOwn = %d/%d, want 3/3 (own+borrowed source attribution)", va.UsedOwnMinute, va.UsedOwnHour)
	}
	if va.SelfUsedMinute != 5 || va.SelfUsedHour != 5 {
		t.Fatalf("A selfUsed = %d/%d, want 5/5", va.SelfUsedMinute, va.SelfUsedHour)
	}
	if va.BorrowedMinute != 2 || va.BorrowedHour != 2 || va.LentMinute != 0 || va.LentHour != 0 {
		t.Fatalf("A borrowed/lent = %d/%d/%d/%d, want 2/2/0/0", va.BorrowedMinute, va.BorrowedHour, va.LentMinute, va.LentHour)
	}
	if va.ReservedMinute != 0 || va.ReservedHour != 1 {
		t.Fatalf("A reserved (due) = %d/%d, want 0/1", va.ReservedMinute, va.ReservedHour)
	}
	if va.FirstPending != 2 || va.FirstReservedMinute != 1 || va.FirstReservedHour != 2 {
		t.Fatalf("A first = pending %d reserved %d/%d, want 2/1/2", va.FirstPending, va.FirstReservedMinute, va.FirstReservedHour)
	}
	if va.LendableMinute != 0 || va.LendableHour != 54 {
		t.Fatalf("A lendable = %d/%d, want 0/54 (4-3-0-1, 60-3-1-2)", va.LendableMinute, va.LendableHour)
	}
	if va.Borrowers == nil || len(va.Borrowers) != 0 {
		t.Fatalf("A borrowers = %#v, want non-nil empty", va.Borrowers)
	}

	if vb.SiteID != site1.ID || vb.UsedOwnMinute != 2 || vb.UsedOwnHour != 2 || vb.LentMinute != 2 || vb.LentHour != 2 {
		t.Fatalf("B usage = %+v, want usedOwn 2/2 lent 2/2", vb)
	}
	if vb.SelfUsedMinute != 0 || vb.BorrowedMinute != 0 || vb.ReservedMinute != 0 || vb.FirstReservedMinute != 0 || vb.FirstPending != 0 {
		t.Fatalf("B fields = %+v, want zero self/borrowed/reserved/first", vb)
	}
	if vb.LendableMinute != 2 || vb.LendableHour != 58 {
		t.Fatalf("B lendable = %d/%d, want 2/58", vb.LendableMinute, vb.LendableHour)
	}
	if vb.Borrowers == nil || len(vb.Borrowers) != 1 || vb.Borrowers[0].AccountID != a.Account.ID ||
		vb.Borrowers[0].AccountName != "acc-a" || vb.Borrowers[0].Count != 2 {
		t.Fatalf("B borrowers = %#v, want A count 2", vb.Borrowers)
	}

	if ve.SiteID != accs2[0].Account.SiteID || ve.SiteName != "site-2" || ve.BaseMinute != 4 || ve.BaseHour != 60 ||
		ve.SiteCapMinute != 4 || ve.SiteCapHour != 60 || ve.UsedOwnMinute != 0 || ve.SelfUsedMinute != 0 ||
		ve.LendableMinute != 4 || ve.LendableHour != 60 || ve.Borrowers == nil || len(ve.Borrowers) != 0 {
		t.Fatalf("E view = %+v, want isolated site with full own quota and non-nil empty borrowers", ve)
	}

	// 空库（没有启用账号）返回非 nil 空切片。
	emptyStore := openTestStore(t)
	emptyViews, err := emptyStore.ListProbeBudgetAccounts(ctx, now, settings)
	if err != nil || emptyViews == nil || len(emptyViews) != 0 {
		t.Fatalf("empty ListProbeBudgetAccounts = %#v err=%v, want non-nil empty", emptyViews, err)
	}
}

// TestTransportFailuresAndExtendAccountBackoff 覆盖错误隔离：传输失败按站点/时间计数不同账号，
// 以及账号退避只延长不缩短。
func TestTransportFailuresAndExtendAccountBackoff(t *testing.T) {
	store := openTestStore(t)
	ctx := context.Background()
	site, accs := createBudgetTestSite(t, store, "site", "a", "b")
	otherSite, otherAccs := createBudgetTestSite(t, store, "other-site", "x")
	now := time.Date(2026, 12, 27, 12, 0, 0, 0, time.UTC)

	// 1 分钟内同站点：账号 1 两次 + 账号 2 一次 = 2 个不同账号。
	for _, f := range []struct {
		siteID, accountID int64
		at                time.Time
	}{
		{site.ID, accs[0].Account.ID, now.Add(-40 * time.Second)},
		{site.ID, accs[1].Account.ID, now.Add(-30 * time.Second)},
		{site.ID, accs[0].Account.ID, now.Add(-20 * time.Second)},
		{otherSite.ID, otherAccs[0].Account.ID, now.Add(-10 * time.Second)},
		{site.ID, 9999, now.Add(-2 * time.Minute)}, // 窗口外
	} {
		if err := store.AddTransportFailure(ctx, f.siteID, f.accountID, f.at, "transport_timeout"); err != nil {
			t.Fatalf("add transport failure: %v", err)
		}
	}
	n, err := store.CountTransportFailureAccounts(ctx, site.ID, now.Add(-time.Minute))
	if err != nil || n != 2 {
		t.Fatalf("CountTransportFailureAccounts(1m) = %d err=%v, want 2 (distinct accounts in window)", n, err)
	}
	if n, err := store.CountTransportFailureAccounts(ctx, otherSite.ID, now.Add(-time.Minute)); err != nil || n != 1 {
		t.Fatalf("other site transport failure accounts = %d err=%v, want 1", n, err)
	}
	// 边界包含：since 恰等于某次失败的 at_ms。
	if n, err := store.CountTransportFailureAccounts(ctx, site.ID, now.Add(-40*time.Second)); err != nil || n != 2 {
		t.Fatalf("CountTransportFailureAccounts(boundary) = %d err=%v, want 2", n, err)
	}
	// 窗口外更早的 since 会带出第三个账号（9999），验证按 at_ms 窗口过滤。
	if n, err := store.CountTransportFailureAccounts(ctx, site.ID, now.Add(-3*time.Minute)); err != nil || n != 3 {
		t.Fatalf("CountTransportFailureAccounts(3m) = %d err=%v, want 3", n, err)
	}

	accountID := accs[0].Account.ID
	// 先有较晚的账号类退避（+30m），传输失败只能把退避推到 +15m → 不缩短、不改 reason。
	if err := store.SetAccountBackoff(ctx, accountID, now.Add(30*time.Minute), "account_unauthorized"); err != nil {
		t.Fatalf("set account backoff: %v", err)
	}
	if err := store.ExtendAccountBackoff(ctx, accountID, now.Add(15*time.Minute), "transport_timeout"); err != nil {
		t.Fatalf("extend account backoff shorter: %v", err)
	}
	next, reason, err := store.GetAccountBackoff(ctx, accountID)
	if err != nil || next == nil || !next.Equal(now.Add(30*time.Minute)) || reason != "account_unauthorized" {
		t.Fatalf("backoff after shorter extend = %v/%q err=%v, want +30m/account_unauthorized", next, reason, err)
	}
	// 更晚的传输退避（+45m）推进 next_at 与 reason。
	if err := store.ExtendAccountBackoff(ctx, accountID, now.Add(45*time.Minute), "transport_timeout"); err != nil {
		t.Fatalf("extend account backoff longer: %v", err)
	}
	next, reason, err = store.GetAccountBackoff(ctx, accountID)
	if err != nil || next == nil || !next.Equal(now.Add(45*time.Minute)) || reason != "transport_timeout" {
		t.Fatalf("backoff after longer extend = %v/%q err=%v, want +45m/transport_timeout", next, reason, err)
	}
	// 账号没有退避行时直接写入。
	otherID := accs[1].Account.ID
	if err := store.ExtendAccountBackoff(ctx, otherID, now.Add(time.Minute), "transport_timeout"); err != nil {
		t.Fatalf("extend account backoff insert: %v", err)
	}
	next, reason, err = store.GetAccountBackoff(ctx, otherID)
	if err != nil || next == nil || !next.Equal(now.Add(time.Minute)) || reason != "transport_timeout" {
		t.Fatalf("new backoff = %v/%q err=%v, want +1m/transport_timeout", next, reason, err)
	}
}

func addTargetAttempt(t *testing.T, store *Store, tokenID int64, started time.Time, status string, data domain.AttemptData) {
	t.Helper()
	ctx := context.Background()
	reqID, err := store.CreateRequest(ctx, domain.RequestRecord{
		StartedAt: started, Status: domain.RequestRunning, Data: domain.RequestData{},
	})
	if err != nil {
		t.Fatalf("create request: %v", err)
	}
	if err := store.AddAttempt(ctx, domain.Attempt{
		RequestID: reqID, Sequence: 1, TokenID: tokenID, Status: status, Data: data,
	}); err != nil {
		t.Fatalf("add attempt: %v", err)
	}
}

// TestListRecentTargetUses 覆盖近 7 天真实目标使用读取：token+upstreamModel+upstreamProtocol、
// protocol 缺失回退 clientProtocol、缺失字段/窗口外不计、同目标取最近 started_at。
func TestListRecentTargetUses(t *testing.T) {
	store := openTestStore(t)
	ctx := context.Background()
	_, accs := createBudgetTestSite(t, store, "site", "a")
	acc := accs[0]
	_, accs2 := createBudgetTestSite(t, store, "site2", "b")
	acc2 := accs2[0]
	now := time.Date(2026, 12, 27, 12, 0, 0, 0, time.UTC)
	since := now.Add(-time.Hour)

	// token1: m1/chat 两次，取最近 now-10m（即便较新的一次 status 不是 succeeded，仍算真实尝试）。
	addTargetAttempt(t, store, acc.Token.ID, now.Add(-30*time.Minute), "succeeded", domain.AttemptData{
		UpstreamModel: "m1", UpstreamProtocol: domain.ProtocolChat, ClientProtocol: domain.ProtocolChat,
	})
	addTargetAttempt(t, store, acc.Token.ID, now.Add(-10*time.Minute), "failed", domain.AttemptData{
		UpstreamModel: "m1", UpstreamProtocol: domain.ProtocolChat, ClientProtocol: domain.ProtocolChat,
		ErrorDetail: "secret-body-must-not-leak",
	})
	// upstreamProtocol 缺失 → 回退 clientProtocol=messages。
	addTargetAttempt(t, store, acc.Token.ID, now.Add(-20*time.Minute), "succeeded", domain.AttemptData{
		UpstreamModel: "m2", ClientProtocol: domain.ProtocolMessages,
	})
	// upstreamProtocol 有值优先于 clientProtocol。
	addTargetAttempt(t, store, acc.Token.ID, now.Add(-1*time.Minute), "succeeded", domain.AttemptData{
		UpstreamModel: "m5", ClientProtocol: domain.ProtocolChat, UpstreamProtocol: domain.ProtocolResponses,
	})
	// 同一模型/协议不同 token → 另一个 key。
	addTargetAttempt(t, store, acc2.Token.ID, now.Add(-15*time.Minute), "succeeded", domain.AttemptData{
		UpstreamModel: "m1", UpstreamProtocol: domain.ProtocolChat,
	})
	// 同一 token/model，不同协议（clientProtocol 回退）→ 另一个 key。
	addTargetAttempt(t, store, acc.Token.ID, now.Add(-40*time.Minute), "succeeded", domain.AttemptData{
		UpstreamModel: "m2", ClientProtocol: domain.ProtocolChat,
	})
	// 窗口边界：started_at 恰等于 since → 计入。
	addTargetAttempt(t, store, acc.Token.ID, since, "succeeded", domain.AttemptData{
		UpstreamModel: "boundary", UpstreamProtocol: domain.ProtocolChat,
	})
	// 缺失 upstreamModel → 不计。
	addTargetAttempt(t, store, acc.Token.ID, now.Add(-5*time.Minute), "succeeded", domain.AttemptData{
		UpstreamProtocol: domain.ProtocolChat, ClientProtocol: domain.ProtocolChat,
	})
	// 两个协议都缺失 → 不计。
	addTargetAttempt(t, store, acc.Token.ID, now.Add(-5*time.Minute), "succeeded", domain.AttemptData{
		UpstreamModel: "no-protocol",
	})
	// 窗口外（更早）→ 不计；若同目标有窗口内记录，取窗口内最近一条。
	addTargetAttempt(t, store, acc.Token.ID, now.Add(-2*time.Hour), "succeeded", domain.AttemptData{
		UpstreamModel: "m2", UpstreamProtocol: domain.ProtocolChat,
	})
	addTargetAttempt(t, store, acc.Token.ID, now.Add(-5*time.Minute), "succeeded", domain.AttemptData{
		UpstreamModel: "m2", UpstreamProtocol: domain.ProtocolChat,
	})
	addTargetAttempt(t, store, acc.Token.ID, now.Add(-2*time.Hour), "succeeded", domain.AttemptData{
		UpstreamModel: "old-only", UpstreamProtocol: domain.ProtocolChat,
	})

	got, err := store.ListRecentTargetUses(ctx, since)
	if err != nil {
		t.Fatalf("list recent target uses: %v", err)
	}
	key := func(tokenID int64, model, protocol string) string {
		return formatTargetUseKey(tokenID, model, protocol)
	}
	want := map[string]time.Time{
		key(acc.Token.ID, "m1", domain.ProtocolChat):       now.Add(-10 * time.Minute),
		key(acc.Token.ID, "m2", domain.ProtocolMessages):   now.Add(-20 * time.Minute),
		key(acc.Token.ID, "m5", domain.ProtocolResponses):  now.Add(-1 * time.Minute),
		key(acc2.Token.ID, "m1", domain.ProtocolChat):      now.Add(-15 * time.Minute),
		key(acc.Token.ID, "m2", domain.ProtocolChat):       now.Add(-5 * time.Minute),
		key(acc.Token.ID, "boundary", domain.ProtocolChat): since,
	}
	if len(got) != len(want) {
		t.Fatalf("recent target uses = %d keys %+v, want %d keys %+v", len(got), got, len(want), want)
	}
	for k, at := range want {
		gotAt, ok := got[k]
		if !ok {
			t.Fatalf("missing target use key %q in %+v", k, got)
		}
		if !gotAt.Equal(at) {
			t.Fatalf("target %q latest = %v, want %v", k, gotAt, at)
		}
	}
	for k := range got {
		if _, ok := want[k]; !ok {
			t.Fatalf("unexpected target use key %q", k)
		}
	}
	// 空窗口返回非 nil 空 map。
	empty, err := store.ListRecentTargetUses(ctx, now.Add(time.Hour))
	if err != nil || empty == nil || len(empty) != 0 {
		t.Fatalf("empty ListRecentTargetUses = %#v err=%v, want non-nil empty", empty, err)
	}
}

func formatTargetUseKey(tokenID int64, model, protocol string) string {
	return strconv.FormatInt(tokenID, 10) + "\x00" + model + "\x00" + protocol
}
