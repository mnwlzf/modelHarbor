package profit

import (
	"context"
	"errors"
	"reflect"
	"testing"
	"time"

	"modelharbor/internal/domain"
	"modelharbor/internal/persistence"
)

func okDayReport(t *testing.T, day string, loc *time.Location) domain.ProfitMarginReport {
	t.Helper()
	return archiveTestReport(t, day, loc, "1", "0.1", "0.05")
}

// FR-BILL-048: 每日封存核心循环：业务日到次日 06:00 截档时点才封存；从新到旧、
// 每轮有上限、已封存日不重复计算、非 ok 状态不写空档。
func TestArchiveClosedDaysCapturesOnceNewestFirst(t *testing.T) {
	store := archiveTestStore(t)
	loc := time.UTC
	ctx := context.Background()
	// 12-22 业务日的截档时点为 12-23 06:00（UTC 业务时区）。
	now := time.Date(2026, 12, 23, 7, 0, 0, 0, loc)
	var requested []string
	live := func(_ context.Context, f persistence.ReportFilter) (domain.ProfitMarginReport, error) {
		requested = append(requested, f.Start)
		return okDayReport(t, f.Start, loc), nil
	}
	captured, skipped, err := ArchiveClosedDays(ctx, store, now, loc, live, 7)
	if err != nil || skipped != "" {
		t.Fatalf("archive: err=%v skipped=%q", err, skipped)
	}
	want := []string{"2026-12-22", "2026-12-21", "2026-12-20", "2026-12-19", "2026-12-18", "2026-12-17", "2026-12-16"}
	if len(captured) != len(want) {
		t.Fatalf("captured = %v, want %v", captured, want)
	}
	for i := range want {
		if captured[i] != want[i] || requested[i] != want[i] {
			t.Fatalf("order[%d]: captured=%v requested=%v want=%s", i, captured, requested, want[i])
		}
	}
	archives, err := store.ProfitArchives(ctx, "2026-12-01", "2026-12-31")
	if err != nil {
		t.Fatal(err)
	}
	if len(archives) != 7 {
		t.Fatalf("stored archives = %d, want 7", len(archives))
	}
	rec := archives["2026-12-22"]
	if !rec.CapturedAt.Equal(now) || rec.TimeZone != "UTC" || rec.Report.Status != "ok" || rec.Report.Archive.Mode != "live" {
		t.Fatalf("record metadata = %+v", rec)
	}
	// FR-BILL-048: 封存时把归档时刻的分组/用户排除状态固化进每一笔收入行。
	if len(rec.Report.Revenue) == 0 {
		t.Fatal("archived report lost revenue rows")
	}
	for i, row := range rec.Report.Revenue {
		if row.ScopeState != domain.ProfitScopeIncluded {
			t.Fatalf("archived row %d scopeState = %q, want included", i, row.ScopeState)
		}
	}

	// 下一轮：已封存日不再调用 live，只补更旧的日期。
	requested = nil
	captured, skipped, err = ArchiveClosedDays(ctx, store, now.Add(time.Hour), loc, live, 3)
	if err != nil || skipped != "" {
		t.Fatalf("second archive: err=%v skipped=%q", err, skipped)
	}
	wantNext := []string{"2026-12-15", "2026-12-14", "2026-12-13"}
	if len(captured) != 3 || len(requested) != 3 {
		t.Fatalf("second run captured=%v requested=%v", captured, requested)
	}
	for i := range wantNext {
		if captured[i] != wantNext[i] || requested[i] != wantNext[i] {
			t.Fatalf("second order[%d]: captured=%v requested=%v want=%s", i, captured, requested, wantNext[i])
		}
	}
}

// FR-BILL-048: 截档/首次封存时点为业务日次日 06:00（业务时区）；06:00 前不封存
// 当日业务日，到点后才封存。用户 2026-12-23 明确该时点。
func TestArchiveClosedDaysCutoffAtNextDaySix(t *testing.T) {
	store := archiveTestStore(t)
	// 业务时区 Asia/Shanghai：12-23 06:00 +08 = 12-22 22:00 UTC。
	loc := time.FixedZone("Asia/Shanghai", 8*3600)
	ctx := context.Background()
	var requested []string
	live := func(_ context.Context, f persistence.ReportFilter) (domain.ProfitMarginReport, error) {
		requested = append(requested, f.Start)
		return okDayReport(t, f.Start, loc), nil
	}
	// 12-23 05:59 +08（12-22 21:59 UTC）：12-22 业务日尚未到 06:00 截档时点，
	// 只能封存更早的 12-21；12-22 不得提前落库。
	before := time.Date(2026, 12, 22, 21, 59, 0, 0, time.UTC)
	captured, _, err := ArchiveClosedDays(ctx, store, before, loc, live, 1)
	if err != nil {
		t.Fatal(err)
	}
	if len(captured) != 1 || captured[0] != "2026-12-21" || len(requested) != 1 || requested[0] != "2026-12-21" {
		t.Fatalf("cutoff not applied before 06:00: captured=%v requested=%v", captured, requested)
	}
	exists, err := store.HasProfitArchive(ctx, "2026-12-22")
	if err != nil || exists {
		t.Fatalf("too-early day archived: exists=%v err=%v", exists, err)
	}
	// 12-23 06:00 +08（12-22 22:00 UTC）整点到截档时点：12-22 可以封存。
	at := time.Date(2026, 12, 22, 22, 0, 0, 0, time.UTC)
	requested = nil
	captured, _, err = ArchiveClosedDays(ctx, store, at, loc, live, 1)
	if err != nil {
		t.Fatal(err)
	}
	if len(captured) != 1 || captured[0] != "2026-12-22" || len(requested) != 1 || requested[0] != "2026-12-22" {
		t.Fatalf("cutoff at 06:00 not applied: captured=%v requested=%v", captured, requested)
	}
}

// FR-BILL-048: 服务停机错过的旧日仍会在后续巡检中按新→旧补档（已过截档时点）。
func TestArchiveClosedDaysBackfill(t *testing.T) {
	store := archiveTestStore(t)
	loc := time.UTC
	ctx := context.Background()
	var requested []string
	live := func(_ context.Context, f persistence.ReportFilter) (domain.ProfitMarginReport, error) {
		requested = append(requested, f.Start)
		return okDayReport(t, f.Start, loc), nil
	}
	// 12-27 09:00 UTC：12-26 业务日已过 12-27 06:00 截档时点；错过的 12-22..12-26 仍可补档。
	later := time.Date(2026, 12, 27, 9, 0, 0, 0, loc)
	captured, _, err := ArchiveClosedDays(ctx, store, later, loc, live, 5)
	if err != nil {
		t.Fatal(err)
	}
	want := []string{"2026-12-26", "2026-12-25", "2026-12-24", "2026-12-23", "2026-12-22"}
	if len(captured) != len(want) {
		t.Fatalf("backfill captured = %v, want %v", captured, want)
	}
	for i := range want {
		if captured[i] != want[i] {
			t.Fatalf("backfill order[%d] = %s, want %s", i, captured, want[i])
		}
	}
}

// FR-BILL-048: 实时状态非 ok 时不写入任何存档（不伪造零），且本轮立即停止；
// 已有存档永不覆盖（即使后续实时值不同）。
func TestArchiveClosedDaysSkipsNonOKAndNeverOverwrites(t *testing.T) {
	store := archiveTestStore(t)
	loc := time.UTC
	ctx := context.Background()
	// 12-22 业务日已过 12-23 06:00 截档时点。
	now := time.Date(2026, 12, 23, 7, 0, 0, 0, loc)

	calls := 0
	skippedLive := func(_ context.Context, f persistence.ReportFilter) (domain.ProfitMarginReport, error) {
		calls++
		rep := okDayReport(t, f.Start, loc)
		rep.Status = "unavailable"
		rep.Totals.AttributedRevenueUSD = nil
		rep.Revenue = []domain.ProfitRevenueRow{}
		return rep, nil
	}
	captured, skipped, err := ArchiveClosedDays(ctx, store, now, loc, skippedLive, 7)
	if err != nil || len(captured) != 0 || skipped != "unavailable" || calls != 1 {
		t.Fatalf("non-ok archive: captured=%v skipped=%q calls=%d err=%v", captured, skipped, calls, err)
	}
	if exists, err := store.HasProfitArchive(ctx, "2026-12-22"); err != nil || exists {
		t.Fatalf("non-ok day archived: exists=%v err=%v", exists, err)
	}

	// 成功的存档写入后，即使后续 live 报告金额不同也不会被覆盖。
	live := func(_ context.Context, f persistence.ReportFilter) (domain.ProfitMarginReport, error) {
		return okDayReport(t, f.Start, loc), nil
	}
	if _, _, err := ArchiveClosedDays(ctx, store, now, loc, live, 1); err != nil {
		t.Fatal(err)
	}
	before, err := store.ProfitArchives(ctx, "2026-12-22", "2026-12-22")
	if err != nil {
		t.Fatal(err)
	}
	replacement := okDayReport(t, "2026-12-22", loc)
	replacement.Totals.AttributedRevenueUSD = func() *string { s := "999"; return &s }()
	inserted, err := store.PutProfitArchiveIfAbsent(ctx, persistence.ProfitArchiveRecord{
		Day: "2026-12-22", TimeZone: "UTC", CapturedAt: now.Add(time.Hour), Report: replacement,
	})
	if err != nil || inserted {
		t.Fatalf("overwrite archive: inserted=%v err=%v", inserted, err)
	}
	after, err := store.ProfitArchives(ctx, "2026-12-22", "2026-12-22")
	if err != nil {
		t.Fatal(err)
	}
	if *after["2026-12-22"].Report.Totals.AttributedRevenueUSD != *before["2026-12-22"].Report.Totals.AttributedRevenueUSD ||
		!after["2026-12-22"].CapturedAt.Equal(before["2026-12-22"].CapturedAt) {
		t.Fatal("existing archive was overwritten")
	}
}

// FR-BILL-048: 存储错误与上下文取消向上返回，不让后台循环误认为已封存。
func TestArchiveClosedDaysPropagatesErrors(t *testing.T) {
	store := archiveTestStore(t)
	loc := time.UTC
	now := time.Date(2026, 12, 23, 7, 0, 0, 0, loc)
	boom := errors.New("boom")
	failLive := func(context.Context, persistence.ReportFilter) (domain.ProfitMarginReport, error) {
		return domain.ProfitMarginReport{}, boom
	}
	if _, _, err := ArchiveClosedDays(context.Background(), store, now, loc, failLive, 1); !errors.Is(err, boom) {
		t.Fatalf("err = %v, want boom", err)
	}
	ctx, cancel := context.WithCancel(context.Background())
	cancel()
	live := func(_ context.Context, f persistence.ReportFilter) (domain.ProfitMarginReport, error) {
		t.Fatal("live must not be called on cancelled context")
		return domain.ProfitMarginReport{}, nil
	}
	if _, _, err := ArchiveClosedDays(ctx, store, now, loc, live, 1); !errors.Is(err, context.Canceled) {
		t.Fatalf("cancelled err = %v", err)
	}
}

func refreshLedgerDay(t *testing.T, day, confirmedCost, probeCost string, probesResolved bool) persistence.ProfitLedgerData {
	t.Helper()
	pendingNowConfirmed := confirmedCost
	evidence := domain.ProfitEvidence{RequestRows: 3, ConfirmedRows: 3}
	probes := domain.ProfitProbeCosts{ConfirmedUSD: probeCost, ConfirmedCount: 4, UnpricedCount: 0, Sites: []domain.ProfitProbeSite{{SiteID: "7", SiteName: "site-7", ConfirmedUSD: probeCost, Count: 4}}}
	if !probesResolved {
		evidence.ProbeConfirmedRows, evidence.ProbeUnpricedRows = 3, 1
		probes.ConfirmedCount, probes.UnpricedCount = 3, 1
		probes.Sites[0].Count = 3
	} else {
		evidence.ProbeConfirmedRows = 4
	}
	return persistence.ProfitLedgerData{
		Rows: []domain.ProfitCostRow{
			{Day: day, KeyID: "10", Model: "model-a", SiteID: "7", SiteName: "site-7", AccountID: "1", AccountName: "acct-1", Status: domain.ProfitCostConfirmed, ConfirmedUSD: &confirmedCost, Count: 2},
			{Day: day, KeyID: "10", Model: "model-a", SiteID: "7", SiteName: "site-7", AccountID: "1", AccountName: "acct-1", Status: domain.ProfitCostConfirmed, ConfirmedUSD: &pendingNowConfirmed, Count: 1},
		},
		Probes:   probes,
		Evidence: evidence,
	}
}

// FR-BILL-048: 迟到费用回写刷新只改成本/探测证据与成本合计；口径、收入行与 Key 归属
// 保持封存时不变；更差的证据（源日志被清理导致行数减少）被防退化守卫拒绝。
func TestApplyCostEvidenceRefreshKeepsScopeAndRevenueFrozen(t *testing.T) {
	loc := time.FixedZone("Asia/Shanghai", 8*3600)
	old := archiveTestReport(t, "2026-12-22", loc, "5", "0.1", "0.05")
	// old 快照：请求确认 2 行 0.1、待补账 1 行；探测实计 3 笔 0.05、未计价 1 笔；两个账号各 5 元。
	assertRatEqual(t, old.Totals.RequestConfirmedCostUSD, "0.1")
	assertRatEqual(t, old.Totals.ConfirmedMarginUSD, "9.85")

	fresh := refreshLedgerDay(t, "2026-12-22", "0.1", "0.07", true)
	updated, changed := ApplyCostEvidenceRefresh(old, fresh)
	if !changed {
		t.Fatal("more complete cost evidence was not applied")
	}
	// 成本侧更新：待补账 → 确认，费用 0.1+0.1、探测 0.07 → 合计 0.27。
	assertRatEqual(t, updated.Totals.RequestConfirmedCostUSD, "0.2")
	assertRatEqual(t, updated.Totals.ProbeConfirmedCostUSD, "0.07")
	assertRatEqual(t, updated.Totals.ConfirmedCostUSD, "0.27")
	assertRatEqual(t, updated.Totals.ConfirmedMarginUSD, "9.73")
	if updated.Evidence.ConfirmedRows != 3 || updated.Evidence.PendingRows != 0 || updated.Evidence.ProbeUnpricedRows != 0 {
		t.Fatalf("updated evidence = %+v", updated.Evidence)
	}
	// 口径、收入、Key 归属与排除合计保持封存时状态。
	if len(updated.Revenue) != len(old.Revenue) || !reflect.DeepEqual(updated.Scope, old.Scope) {
		t.Fatalf("revenue/scope changed")
	}
	for i := range old.Revenue {
		if updated.Revenue[i] != old.Revenue[i] {
			t.Fatalf("revenue row %d changed: %+v -> %+v", i, old.Revenue[i], updated.Revenue[i])
		}
	}
	if len(updated.Keys) != len(old.Keys) || !reflect.DeepEqual(updated.Keys, old.Keys) {
		t.Fatalf("keys changed: %+v -> %+v", old.Keys, updated.Keys)
	}
	assertRatEqual(t, updated.Totals.AttributedRevenueUSD, "10")
	assertRatEqual(t, updated.Totals.ExcludedUSD, "0")

	// 相同证据再次刷新不应产生变化。
	if again, changedAgain := ApplyCostEvidenceRefresh(updated, fresh); changedAgain || again.Totals.ConfirmedCostUSD == nil || *again.Totals.ConfirmedCostUSD != *updated.Totals.ConfirmedCostUSD {
		t.Fatalf("idempotent refresh failed: changed=%v", changedAgain)
	}

	// 退化证据：pending 行消失但未确认（总量减少）→ 拒绝，保留旧快照。
	degraded := fresh
	degraded.Rows = fresh.Rows[:1]
	degraded.Evidence = domain.ProfitEvidence{RequestRows: 2, ConfirmedRows: 2, ProbeConfirmedRows: 4}
	if kept, changed := ApplyCostEvidenceRefresh(updated, degraded); changed || kept.Evidence.ConfirmedRows != 3 {
		t.Fatalf("degraded evidence overwrote archive: changed=%v evidence=%+v", changed, kept.Evidence)
	}
	// 已确认行数减少 → 拒绝。
	lessConfirmed := fresh
	lessConfirmed.Evidence.ConfirmedRows = 1
	if _, changed := ApplyCostEvidenceRefresh(updated, lessConfirmed); changed {
		t.Fatal("fewer confirmed rows were accepted")
	}
	// 探测实计减少 → 拒绝。
	lessProbe := fresh
	lessProbe.Probes.ConfirmedCount = 2
	if _, changed := ApplyCostEvidenceRefresh(updated, lessProbe); changed {
		t.Fatal("fewer probe confirmations were accepted")
	}
}

// FR-BILL-048: 后台刷新只处理最近 30 天内的已封存日；有变化才写库并更新
// captured_at；未变化不写；更早的存档不查询、不改写。
func TestRefreshArchivedCostsUpdatesArchivedDayInPlace(t *testing.T) {
	store := archiveTestStore(t)
	loc := time.UTC
	ctx := context.Background()
	now := time.Date(2026, 12, 23, 10, 0, 0, 0, loc)
	old := archiveTestReport(t, "2026-12-22", loc, "5", "0.1", "0.05")
	oldCaptured := now.Add(-8 * time.Hour)
	if _, err := store.PutProfitArchiveIfAbsent(ctx, persistence.ProfitArchiveRecord{Day: "2026-12-22", TimeZone: "UTC", CapturedAt: oldCaptured, Report: old}); err != nil {
		t.Fatal(err)
	}
	oldOutside := archiveTestReport(t, "2026-11-01", loc, "5", "0.1", "0.05")
	if _, err := store.PutProfitArchiveIfAbsent(ctx, persistence.ProfitArchiveRecord{Day: "2026-11-01", TimeZone: "UTC", CapturedAt: oldCaptured, Report: oldOutside}); err != nil {
		t.Fatal(err)
	}
	fresh := refreshLedgerDay(t, "2026-12-22", "0.1", "0.07", true)
	queried := []string{}
	ledger := func(_ context.Context, day string) (persistence.ProfitLedgerData, error) {
		queried = append(queried, day)
		return fresh, nil
	}
	refreshed, err := RefreshArchivedCosts(ctx, store, now, loc, ledger, persistence.ReportLookbackDays)
	if err != nil {
		t.Fatal(err)
	}
	if len(refreshed) != 1 || refreshed[0] != "2026-12-22" || len(queried) != 1 || queried[0] != "2026-12-22" {
		t.Fatalf("refreshed=%v queried=%v", refreshed, queried)
	}
	archives, err := store.ProfitArchives(ctx, "2026-11-01", "2026-12-31")
	if err != nil {
		t.Fatal(err)
	}
	rec := archives["2026-12-22"]
	if !rec.CapturedAt.Equal(now) {
		t.Fatalf("captured_at not refreshed: %v", rec.CapturedAt)
	}
	assertRatEqual(t, rec.Report.Totals.RequestConfirmedCostUSD, "0.2")
	assertRatEqual(t, rec.Report.Totals.ProbeConfirmedCostUSD, "0.07")
	assertRatEqual(t, rec.Report.Totals.ConfirmedCostUSD, "0.27")
	assertRatEqual(t, rec.Report.Totals.AttributedRevenueUSD, "10")
	assertRatEqual(t, rec.Report.Totals.ConfirmedMarginUSD, "9.73")
	if rec.Report.Evidence.ConfirmedRows != 3 || rec.Report.Evidence.PendingRows != 0 {
		t.Fatalf("refreshed evidence = %+v", rec.Report.Evidence)
	}
	for i, row := range rec.Report.Revenue {
		if row.ScopeState != domain.ProfitScopeIncluded || !reflect.DeepEqual(row, old.Revenue[i]) {
			t.Fatalf("refreshed archive rewrote frozen revenue row %d: %+v", i, row)
		}
	}
	// 30 天窗口外的旧存档不查询也不更新。
	outside := archives["2026-11-01"]
	if !outside.CapturedAt.Equal(oldCaptured) || outside.Report.Totals.RequestConfirmedCostUSD == nil || *outside.Report.Totals.RequestConfirmedCostUSD != "0.1" {
		t.Fatalf("archive outside refresh window was modified: %+v", outside)
	}
	// 第二次相同证据不产生写入。
	refreshed, err = RefreshArchivedCosts(ctx, store, now.Add(time.Hour), loc, ledger, persistence.ReportLookbackDays)
	if err != nil || len(refreshed) != 0 {
		t.Fatalf("second refresh: refreshed=%v err=%v", refreshed, err)
	}
}
