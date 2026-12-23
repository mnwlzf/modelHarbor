package profit

import (
	"context"
	"errors"
	"math/big"
	"path/filepath"
	"testing"
	"time"

	"modelharbor/internal/domain"
	"modelharbor/internal/persistence"
)

func archiveTestStore(t *testing.T) *persistence.Store {
	t.Helper()
	store, err := persistence.Open(filepath.Join(t.TempDir(), "test.db"))
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = store.Close() })
	return store
}

func archiveTestRules() domain.ProfitRules {
	return domain.ProfitRules{
		GroupIDs: []string{"1", "2"}, ExcludedGroupIDs: []string{}, ExcludedUsers: []domain.ProfitGroupUser{},
		KeyAccounts: []domain.ProfitKeyAccount{{KeyID: "10", AccountID: "100"}, {KeyID: "11", AccountID: "101"}},
	}
}

func archiveTestKeys() []domain.ProfitLedgerKey {
	return []domain.ProfitLedgerKey{
		{KeyID: "10", Name: "key-a", Enabled: true, Accounts: []domain.ProfitLedgerAccount{}},
		{KeyID: "11", Name: "key-b", Enabled: true, Accounts: []domain.ProfitLedgerAccount{}},
	}
}

// archiveTestReport 构造一份已按归档规则固化口径的单日 Margin Lens 报表。
func archiveTestReport(t *testing.T, day string, loc *time.Location, revenue, cost, probe string) domain.ProfitMarginReport {
	t.Helper()
	return archiveTestReportWithRules(t, day, loc, revenue, cost, probe, archiveTestRules())
}

func archiveTestReportWithRules(t *testing.T, day string, loc *time.Location, revenue, cost, probe string, rules domain.ProfitRules) domain.ProfitMarginReport {
	t.Helper()
	start, err := time.ParseInLocation(time.DateOnly, day, loc)
	if err != nil {
		t.Fatal(err)
	}
	f := persistence.ReportFilter{Start: day, End: day}
	ledger := persistence.ProfitLedgerData{
		Rows: []domain.ProfitCostRow{
			{Day: day, KeyID: "10", Model: "model-a", SiteID: "7", SiteName: "site-7", AccountID: "1", AccountName: "acct-1", Status: domain.ProfitCostConfirmed, ConfirmedUSD: &cost, Count: 2},
			{Day: day, KeyID: "10", Model: "model-a", SiteID: "7", SiteName: "site-7", AccountID: "1", AccountName: "acct-1", Status: domain.ProfitCostPending, Count: 1},
		},
		Probes: domain.ProfitProbeCosts{
			ConfirmedUSD: probe, ConfirmedCount: 3, UnpricedCount: 1,
			Sites: []domain.ProfitProbeSite{{SiteID: "7", SiteName: "site-7", ConfirmedUSD: probe, Count: 3}},
		},
		Evidence: domain.ProfitEvidence{
			RequestRows: 3, ConfirmedRows: 2, PendingRows: 1, NotApplicableRows: 0,
			ProbeConfirmedRows: 3, ProbeUnpricedRows: 1,
		},
	}
	labels := []AccountLabel{
		{ID: "100", Name: "acct-100", Platform: "openai", Status: "active"},
		{ID: "101", Name: "acct-101", Platform: "openai", Status: "active"},
	}
	revenueResult := RevenueResult{
		Rows: []domain.ProfitRevenueRow{
			{Day: day, AccountID: "100", AccountName: "acct-100", GroupID: "1", GroupName: "group-1", UserID: "5", Model: "model-a", Requests: 3, AmountUSD: &revenue},
			{Day: day, AccountID: "101", AccountName: "acct-101", GroupID: "2", GroupName: "group-2", UserID: "6", Model: "model-a", Requests: 1, AmountUSD: &revenue},
		},
		Accounts: labels,
	}
	return FreezeArchivedMarginReport(BuildMarginReport("ok", f, start, loc, rules, archiveTestKeys(), ledger, revenueResult))
}

func assertRatEqual(t *testing.T, got *string, want string) {
	t.Helper()
	if got == nil {
		t.Fatalf("expected %s, got nil (unknown)", want)
	}
	g, ok := new(big.Rat).SetString(*got)
	if !ok {
		t.Fatalf("not a decimal: %q", *got)
	}
	w, ok := new(big.Rat).SetString(want)
	if !ok {
		t.Fatalf("bad expected decimal: %q", want)
	}
	if g.Cmp(w) != 0 {
		t.Fatalf("got %s, want %s", *got, want)
	}
}

// FR-BILL-048: 已封存业务日只读本地快照：即使没有下游连接、没有任何源数据行，
// 仍返回封存时的收入、成本、探测与证据计数；并按当前统计口径重算排除与合计。
func TestMarginReportReadsArchivedDayWithoutSources(t *testing.T) {
	store := archiveTestStore(t)
	loc := time.FixedZone("Asia/Shanghai", 8*3600)
	now := time.Date(2026, 12, 23, 10, 0, 0, 0, loc)
	ctx := context.Background()
	if err := store.PutProfitRules(ctx, archiveTestRules()); err != nil {
		t.Fatal(err)
	}
	capturedAt := time.Date(2026, 12, 21, 2, 5, 0, 0, loc)
	snapshot := archiveTestReport(t, "2026-12-20", loc, "12.345678901234567891", "0.100000000000000001", "0.2")
	if inserted, err := store.PutProfitArchiveIfAbsent(ctx, persistence.ProfitArchiveRecord{
		Day: "2026-12-20", TimeZone: loc.String(), CapturedAt: capturedAt, Report: snapshot,
	}); err != nil || !inserted {
		t.Fatalf("put archive: inserted=%v err=%v", inserted, err)
	}
	service := &MarginService{Store: store, Now: func() time.Time { return now }, Loc: loc}
	report, err := service.MarginReport(ctx, "2026-12-20", "2026-12-20")
	if err != nil {
		t.Fatal(err)
	}
	if report.Status != "ok" {
		t.Fatalf("status = %q, want ok", report.Status)
	}
	if report.Archive.Mode != "archived" || len(report.Archive.ArchivedDays) != 1 || report.Archive.ArchivedDays[0] != "2026-12-20" ||
		len(report.Archive.LiveDays) != 0 || len(report.Archive.MissingDays) != 0 {
		t.Fatalf("archive meta = %+v", report.Archive)
	}
	if report.Archive.CapturedAt != capturedAt.UTC().Format(time.RFC3339Nano) {
		t.Fatalf("capturedAt = %q", report.Archive.CapturedAt)
	}
	if report.Window.Start != "2026-12-20" || report.Window.End != "2026-12-20" || report.Window.Days != 1 {
		t.Fatalf("window = %+v", report.Window)
	}
	// 两个映射账号各 12.345678901234567891 计入 → 24.691357802469135782
	assertRatEqual(t, report.Totals.AttributedRevenueUSD, "24.691357802469135782")
	assertRatEqual(t, report.Totals.RequestConfirmedCostUSD, "0.100000000000000001")
	assertRatEqual(t, report.Totals.ProbeConfirmedCostUSD, "0.2")
	assertRatEqual(t, report.Totals.ConfirmedCostUSD, "0.300000000000000001")
	assertRatEqual(t, report.Totals.ConfirmedMarginUSD, "24.391357802469135781")
	if len(report.Revenue) != 2 || len(report.Costs) != 2 || len(report.Probes.Sites) != 1 {
		t.Fatalf("facts lost: revenue=%d costs=%d sites=%d", len(report.Revenue), len(report.Costs), len(report.Probes.Sites))
	}
	if report.Probes.ConfirmedCount != 3 || report.Probes.UnpricedCount != 1 || report.Probes.Sites[0].ConfirmedUSD == "" {
		t.Fatalf("probes = %+v", report.Probes)
	}
	if report.Evidence.ConfirmedRows != 2 || report.Evidence.PendingRows != 1 || report.Evidence.UnknownRows() != 2 {
		t.Fatalf("evidence = %+v", report.Evidence)
	}

	// 已封存业务日的口径固化：之后把当前口径改为排除用户 1:5，只影响未存档的实时日，
	// 不得改写 12-20 存档的收入/排除/毛利。返回的 scope 仍是当前已保存口径（供实时日/草稿）。
	rules := archiveTestRules()
	rules.ExcludedUsers = []domain.ProfitGroupUser{{GroupID: "1", UserID: "5"}}
	if err := store.PutProfitRules(ctx, rules); err != nil {
		t.Fatal(err)
	}
	report, err = service.MarginReport(ctx, "2026-12-20", "2026-12-20")
	if err != nil {
		t.Fatal(err)
	}
	assertRatEqual(t, report.Totals.AttributedRevenueUSD, "24.691357802469135782")
	assertRatEqual(t, report.Totals.ExcludedByUserUSD, "0")
	assertRatEqual(t, report.Totals.ConfirmedCostUSD, "0.300000000000000001")
	assertRatEqual(t, report.Totals.ConfirmedMarginUSD, "24.391357802469135781")
	if len(report.Scope.ExcludedUsers) != 1 {
		t.Fatalf("scope should expose current saved rules for live/draft, got %+v", report.Scope)
	}
	for i, row := range report.Revenue {
		if row.ScopeState != domain.ProfitScopeIncluded {
			t.Fatalf("archived row %d scope state = %q, want included", i, row.ScopeState)
		}
	}
}

// FR-BILL-048: 归档时已排除的分组/用户状态随快照固化；之后即使当前口径取消排除，
// 已封存业务日仍保持归档时的排除状态与金额，不被后续变更改写。
func TestArchivedScopeExclusionsAreFrozenAtCapture(t *testing.T) {
	store := archiveTestStore(t)
	loc := time.FixedZone("Asia/Shanghai", 8*3600)
	now := time.Date(2026, 12, 23, 10, 0, 0, 0, loc)
	ctx := context.Background()

	userExcluded := archiveTestRules()
	userExcluded.ExcludedUsers = []domain.ProfitGroupUser{{GroupID: "1", UserID: "5"}}
	if err := store.PutProfitRules(ctx, userExcluded); err != nil {
		t.Fatal(err)
	}
	snapshot := archiveTestReportWithRules(t, "2026-12-21", loc, "10", "1", "0.5", userExcluded)
	if _, err := store.PutProfitArchiveIfAbsent(ctx, persistence.ProfitArchiveRecord{
		Day: "2026-12-21", TimeZone: loc.String(), CapturedAt: now.Add(-24 * time.Hour), Report: snapshot,
	}); err != nil {
		t.Fatal(err)
	}

	groupExcluded := archiveTestRules()
	groupExcluded.ExcludedGroupIDs = []string{"1"}
	if err := store.PutProfitRules(ctx, groupExcluded); err != nil {
		t.Fatal(err)
	}
	snapshot2 := archiveTestReportWithRules(t, "2026-12-22", loc, "10", "1", "0.5", groupExcluded)
	if _, err := store.PutProfitArchiveIfAbsent(ctx, persistence.ProfitArchiveRecord{
		Day: "2026-12-22", TimeZone: loc.String(), CapturedAt: now.Add(-24 * time.Hour), Report: snapshot2,
	}); err != nil {
		t.Fatal(err)
	}

	// 当前口径改回「全部计入、不排除任何用户」。
	if err := store.PutProfitRules(ctx, archiveTestRules()); err != nil {
		t.Fatal(err)
	}
	service := &MarginService{Store: store, Now: func() time.Time { return now }, Loc: loc}

	userDay, err := service.MarginReport(ctx, "2026-12-21", "2026-12-21")
	if err != nil {
		t.Fatal(err)
	}
	if userDay.Status != "ok" || len(userDay.Scope.ExcludedUsers) != 0 {
		t.Fatalf("status/scope = %q / %+v", userDay.Status, userDay.Scope)
	}
	states := map[string]string{}
	for _, row := range userDay.Revenue {
		states[row.UserID] = row.ScopeState
	}
	if states["5"] != domain.ProfitScopeExcludedUser || states["6"] != domain.ProfitScopeIncluded {
		t.Fatalf("frozen user scope states = %+v", states)
	}
	// 两个账号各 10 元：归档时用户 1:5 被排除 → 计入实收 10、排除 10；成本不变。
	assertRatEqual(t, userDay.Totals.AttributedRevenueUSD, "10")
	assertRatEqual(t, userDay.Totals.ExcludedByUserUSD, "10")
	assertRatEqual(t, userDay.Totals.ConfirmedCostUSD, "1.5")
	assertRatEqual(t, userDay.Totals.ConfirmedMarginUSD, "8.5")

	groupDay, err := service.MarginReport(ctx, "2026-12-22", "2026-12-22")
	if err != nil {
		t.Fatal(err)
	}
	groupStates := map[string]string{}
	for _, row := range groupDay.Revenue {
		groupStates[row.GroupID] = row.ScopeState
	}
	if groupStates["1"] != domain.ProfitScopeExcludedGroup || groupStates["2"] != domain.ProfitScopeIncluded {
		t.Fatalf("frozen group scope states = %+v", groupStates)
	}
	assertRatEqual(t, groupDay.Totals.AttributedRevenueUSD, "10")
	assertRatEqual(t, groupDay.Totals.ExcludedByGroupUSD, "10")
	assertRatEqual(t, groupDay.Totals.ExcludedUSD, "10")
	assertRatEqual(t, groupDay.Totals.ConfirmedMarginUSD, "8.5")

	// 混合窗口：12-21/12-22 存档按各自固化口径（各计入 10、排除 10），合计不受当前口径影响。
	// 实时部分用当前口径且未配置下游 → partial，只汇总存档日。
	mixed, err := service.MarginReport(ctx, "2026-12-21", "2026-12-23")
	if err != nil {
		t.Fatal(err)
	}
	if mixed.Status != "partial" {
		t.Fatalf("mixed status = %q", mixed.Status)
	}
	assertRatEqual(t, mixed.Totals.AttributedRevenueUSD, "20")
	assertRatEqual(t, mixed.Totals.ConfirmedCostUSD, "3")
	assertRatEqual(t, mixed.Totals.ConfirmedMarginUSD, "17")
}

// FR-BILL-048: 混合窗口 = 已封存业务日 + 实时部分。实时部分不可用时状态为 partial：
// 存档事实照常展示并重算合计，实时失败原因与缺失日单独标注，不把缺失日当作零。
func TestMarginReportMixedWindowPartialKeepsArchivedData(t *testing.T) {
	store := archiveTestStore(t)
	loc := time.FixedZone("Asia/Shanghai", 8*3600)
	now := time.Date(2026, 12, 23, 10, 0, 0, 0, loc)
	ctx := context.Background()
	if err := store.PutProfitRules(ctx, archiveTestRules()); err != nil {
		t.Fatal(err)
	}
	snapshot := archiveTestReport(t, "2026-12-20", loc, "1.5", "0.25", "0.05")
	if _, err := store.PutProfitArchiveIfAbsent(ctx, persistence.ProfitArchiveRecord{
		Day: "2026-12-20", TimeZone: loc.String(), CapturedAt: now.Add(-24 * time.Hour), Report: snapshot,
	}); err != nil {
		t.Fatal(err)
	}
	service := &MarginService{Store: store, Now: func() time.Time { return now }, Loc: loc}
	report, err := service.MarginReport(ctx, "2026-12-20", "2026-12-23")
	if err != nil {
		t.Fatal(err)
	}
	if report.Status != "partial" {
		t.Fatalf("status = %q, want partial", report.Status)
	}
	if report.Archive.Mode != "mixed" || len(report.Archive.ArchivedDays) != 1 || report.Archive.ArchivedDays[0] != "2026-12-20" {
		t.Fatalf("archive = %+v", report.Archive)
	}
	if len(report.Archive.LiveDays) != 3 || report.Archive.LiveDays[0] != "2026-12-21" || report.Archive.LiveDays[2] != "2026-12-23" {
		t.Fatalf("live days = %+v", report.Archive.LiveDays)
	}
	if report.Archive.LiveStatus != "unconfigured" || len(report.Archive.MissingDays) != 0 {
		t.Fatalf("archive = %+v", report.Archive)
	}
	// 存档日：两个账号各 1.5 收入；成本 0.25 + 探测 0.05。
	assertRatEqual(t, report.Totals.AttributedRevenueUSD, "3")
	assertRatEqual(t, report.Totals.ConfirmedCostUSD, "0.3")
	assertRatEqual(t, report.Totals.ConfirmedMarginUSD, "2.7")
	if len(report.Revenue) != 2 || report.Window.Start != "2026-12-20" || report.Window.End != "2026-12-23" || report.Window.Days != 4 {
		t.Fatalf("merged window/facts wrong: revenue=%d window=%+v", len(report.Revenue), report.Window)
	}
}

// FR-BILL-048: 超过实时回看范围且未存档的日期返回 not_archived（200），收入/毛利为 null，
// 不伪造零；已存档的旧日期即使超过 30 天仍可读取。
func TestMarginReportOldDaysUseArchivesNotLookbackLimit(t *testing.T) {
	store := archiveTestStore(t)
	loc := time.FixedZone("Asia/Shanghai", 8*3600)
	now := time.Date(2026, 12, 23, 10, 0, 0, 0, loc)
	ctx := context.Background()
	if err := store.PutProfitRules(ctx, archiveTestRules()); err != nil {
		t.Fatal(err)
	}
	service := &MarginService{Store: store, Now: func() time.Time { return now }, Loc: loc}

	report, err := service.MarginReport(ctx, "2026-10-01", "2026-10-01")
	if err != nil {
		t.Fatal(err)
	}
	if report.Status != "not_archived" || report.Archive.Mode != "live" || len(report.Archive.MissingDays) != 1 || report.Archive.MissingDays[0] != "2026-10-01" {
		t.Fatalf("report = %+v", report)
	}
	if report.Totals.AttributedRevenueUSD != nil || report.Totals.ConfirmedMarginUSD != nil || len(report.Revenue) != 0 {
		t.Fatalf("missing day fabricated amounts: %+v", report.Totals)
	}
	// 没有存档时成本也没有任何可信事实：不能显示成 0 成本。
	if report.Totals.RequestConfirmedCostUSD != nil || report.Totals.ProbeConfirmedCostUSD != nil || report.Totals.ConfirmedCostUSD != nil {
		t.Fatalf("missing day fabricated costs: %+v", report.Totals)
	}

	// 归档 2026-10-01 后，即使它早于今日前 30 天，也能按存档读取。
	old := archiveTestReport(t, "2026-10-01", loc, "4.2", "1.1", "0.3")
	if _, err := store.PutProfitArchiveIfAbsent(ctx, persistence.ProfitArchiveRecord{
		Day: "2026-10-01", TimeZone: loc.String(), CapturedAt: time.Date(2026, 10, 2, 2, 0, 0, 0, loc), Report: old,
	}); err != nil {
		t.Fatal(err)
	}
	report, err = service.MarginReport(ctx, "2026-10-01", "2026-10-01")
	if err != nil {
		t.Fatal(err)
	}
	if report.Status != "ok" || report.Archive.Mode != "archived" {
		t.Fatalf("archived old day = %q / %+v", report.Status, report.Archive)
	}
	assertRatEqual(t, report.Totals.AttributedRevenueUSD, "8.4")
	assertRatEqual(t, report.Totals.ConfirmedCostUSD, "1.4")
	assertRatEqual(t, report.Totals.ConfirmedMarginUSD, "7")

	// 旧缺失日 + 新存档日混合窗口：partial，缺失日留在 missingDays。
	old2 := archiveTestReport(t, "2026-10-03", loc, "1", "0.1", "0")
	if _, err := store.PutProfitArchiveIfAbsent(ctx, persistence.ProfitArchiveRecord{
		Day: "2026-10-03", TimeZone: loc.String(), CapturedAt: now, Report: old2,
	}); err != nil {
		t.Fatal(err)
	}
	report, err = service.MarginReport(ctx, "2026-10-01", "2026-10-03")
	if err != nil {
		t.Fatal(err)
	}
	if report.Status != "partial" || report.Archive.Mode != "mixed" || len(report.Archive.MissingDays) != 1 || report.Archive.MissingDays[0] != "2026-10-02" {
		t.Fatalf("mixed old window = %q / %+v", report.Status, report.Archive)
	}
	assertRatEqual(t, report.Totals.AttributedRevenueUSD, "10.4")
}

// FR-BILL-048: 实时范围（今日/未存档近日）保持既有状态语义与实时条数说明。
func TestMarginReportLiveRangeKeepsExistingStatuses(t *testing.T) {
	store := archiveTestStore(t)
	loc := time.FixedZone("Asia/Shanghai", 8*3600)
	now := time.Date(2026, 12, 23, 10, 0, 0, 0, loc)
	ctx := context.Background()
	service := &MarginService{Store: store, Now: func() time.Time { return now }, Loc: loc}
	report, err := service.MarginReport(ctx, "", "")
	if err != nil {
		t.Fatal(err)
	}
	if report.Status != "unconfigured" || report.Archive.Mode != "live" || len(report.Archive.LiveDays) != 1 || report.Archive.LiveDays[0] != "2026-12-23" {
		t.Fatalf("live report = %q / %+v", report.Status, report.Archive)
	}
	if report.Archive.LiveStatus != "unconfigured" {
		t.Fatalf("liveStatus = %q", report.Archive.LiveStatus)
	}
	if report.Totals.AttributedRevenueUSD != nil || report.Totals.ConfirmedMarginUSD != nil {
		t.Fatalf("unconfigured fabricated revenue: %+v", report.Totals)
	}

	for _, tc := range [][2]string{
		{"2026-12-24", "2026-12-24"}, // future
		{"2026-12-23", "2026-12-22"}, // start > end
		{"2026-11-01", "2026-12-05"}, // > 31 days
		{"2026-12-1", "2026-12-01"},  // non-canonical
		{"bad", "bad"},
	} {
		if _, err := service.MarginReport(ctx, tc[0], tc[1]); !errors.Is(err, persistence.ErrReportInvalidRange) {
			t.Fatalf("range %v: err = %v, want ErrReportInvalidRange", tc, err)
		}
	}
	// 31 天窗口合法（即使全部未配置实时）。
	if report, err := service.MarginReport(ctx, "2026-11-23", "2026-12-23"); err != nil || report.Window.Days != 31 || report.Status != "unconfigured" {
		t.Fatalf("31-day live window: err=%v status=%q days=%d", err, report.Status, report.Window.Days)
	}
}

// FR-BILL-048: 合并多日事实时金额、探测站点、证据计数精确求和，且不丢未知口径。
func TestMergeMarginReportsSumsPrecisely(t *testing.T) {
	loc := time.UTC
	first := archiveTestReport(t, "2026-12-20", loc, "0.30000000000000000001", "0.1", "0.05")
	second := archiveTestReport(t, "2026-12-21", loc, "0.4", "0.2", "0.1")
	merged := mergeMarginReports("ok", persistence.ReportFilter{Start: "2026-12-20", End: "2026-12-21"},
		time.Date(2026, 12, 20, 0, 0, 0, 0, loc), loc, archiveTestRules(), []domain.ProfitMarginReport{first, second})
	// 两日各两个账号：收入 2×(0.30000000000000000001+0.4)；对外金额沿用 CostText 的 18 位小数输出。
	assertRatEqual(t, merged.Totals.AttributedRevenueUSD, "1.4")
	assertRatEqual(t, merged.Totals.RequestConfirmedCostUSD, "0.3")
	assertRatEqual(t, merged.Totals.ProbeConfirmedCostUSD, "0.15")
	assertRatEqual(t, merged.Totals.ConfirmedCostUSD, "0.45")
	assertRatEqual(t, merged.Totals.ConfirmedMarginUSD, "0.95")
	if len(merged.Revenue) != 4 || len(merged.Costs) != 4 || len(merged.Probes.Sites) != 1 || merged.Probes.Sites[0].Count != 6 {
		t.Fatalf("merged facts counts: revenue=%d costs=%d sites=%+v", len(merged.Revenue), len(merged.Costs), merged.Probes.Sites)
	}
	if merged.Probes.ConfirmedCount != 6 || merged.Probes.UnpricedCount != 2 || merged.Evidence.ConfirmedRows != 4 || merged.Evidence.PendingRows != 2 || merged.Evidence.UnknownRows() != 4 {
		t.Fatalf("merged evidence: probes=%+v evidence=%+v", merged.Probes, merged.Evidence)
	}
	if len(merged.Keys) != 2 || len(merged.Revenue) != 4 {
		t.Fatalf("merged keys not deduplicated: %d", len(merged.Keys))
	}
	for i, row := range merged.Revenue {
		if row.ScopeState != domain.ProfitScopeIncluded {
			t.Fatalf("merged row %d lost frozen scope state: %q", i, row.ScopeState)
		}
	}
	if merged.Window.Start != "2026-12-20" || merged.Window.End != "2026-12-21" || merged.Window.Days != 2 {
		t.Fatalf("merged window = %+v", merged.Window)
	}
}
