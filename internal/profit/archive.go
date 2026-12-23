package profit

import (
	"context"
	"math/big"
	"reflect"
	"sort"
	"strings"
	"time"

	"modelharbor/internal/domain"
	"modelharbor/internal/persistence"
)

// ArchiveCutoffHour 是业务日的截档/首次封存时点（业务时区秒）：每个业务日在
// **次日 06:00** 截档封存。账单对账通常在上游 usage 返回后几分钟内回写；次日
// 06:00 截档让当日夜间回写（例如 12 日 23:59 的请求在 13 日 01:00 匹配）都进入
// 12 日首个存档。06:00 之后才回写的费用由 RefreshArchivedCosts 在 30 天内补进
// 原业务日（只改成本证据）。用户 2026-12-23 明确截档时点为第二日 06:00。
const ArchiveCutoffHour = 6

// archiveCutoffAt 返回业务日 dayDate 的次日 06:00（业务时区 loc）。
func archiveCutoffAt(dayDate time.Time, loc *time.Location) time.Time {
	next := dayDate.AddDate(0, 0, 1)
	return time.Date(next.Year(), next.Month(), next.Day(), ArchiveCutoffHour, 0, 0, 0, loc)
}

// ArchiveClosedDays 是 FR-BILL-048 的每日存档核心循环：从最近一个已到截档时点
// （次日 06:00 业务时区）的业务日开始，向旧回看（最多 persistence.ReportLookbackDays 天），
// 为尚未封存的业务日调用 live 计算单日报表、冻结口径后写入 profit_daily_archives。
//
//   - 只写入 status=ok 的报表；非 ok 状态立即停止本轮并返回该状态，不写空档；
//   - 已存在的业务日不会被重新封存覆盖（首次封存写一次；之后仅成本证据可刷新）；
//   - 每轮最多新建 maxPerRun 份，服务停机错过的日期由后续巡检继续补档；
//   - 返回本轮新建的日期列表（新→旧）、跳过的实时状态与首个错误。
func ArchiveClosedDays(ctx context.Context, store *persistence.Store, now time.Time, loc *time.Location,
	live func(context.Context, persistence.ReportFilter) (domain.ProfitMarginReport, error), maxPerRun int) ([]string, string, error) {
	captured := []string{}
	if store == nil || live == nil {
		return captured, "", nil
	}
	if loc == nil {
		loc = time.UTC
	}
	if maxPerRun <= 0 {
		maxPerRun = 1
	}
	local := now.In(loc)
	todayDate, err := time.ParseInLocation(time.DateOnly, local.Format(time.DateOnly), loc)
	if err != nil {
		return captured, "", err
	}
	for offset := 1; offset <= persistence.ReportLookbackDays; offset++ {
		if err := ctx.Err(); err != nil {
			return captured, "", err
		}
		if len(captured) >= maxPerRun {
			break
		}
		dayDate := todayDate.AddDate(0, 0, -offset)
		day := dayDate.Format(time.DateOnly)
		// 业务日次日 06:00（业务时区）截档；未到截档时点不封存。
		eligibleAt := archiveCutoffAt(dayDate, loc)
		if now.Before(eligibleAt) {
			continue
		}
		exists, err := store.HasProfitArchive(ctx, day)
		if err != nil {
			return captured, "", err
		}
		if exists {
			continue
		}
		report, err := live(ctx, persistence.ReportFilter{Start: day, End: day})
		if err != nil {
			return captured, "", err
		}
		if report.Status != "ok" {
			return captured, report.Status, nil
		}
		// FR-BILL-048: 固化归档时刻的分组/用户排除状态；后续口径变更不改写本日快照。
		report = FreezeArchivedMarginReport(report)
		report.Archive = domain.ProfitArchiveMeta{Mode: "live", ArchivedDays: []string{}, LiveDays: []string{day}, MissingDays: []string{}}
		inserted, err := store.PutProfitArchiveIfAbsent(ctx, persistence.ProfitArchiveRecord{
			Day: day, TimeZone: loc.String(), CapturedAt: now, Report: report,
		})
		if err != nil {
			return captured, "", err
		}
		if inserted {
			captured = append(captured, day)
		}
	}
	return captured, "", nil
}

// FR-BILL-048 / DEC-043: 迟到费用回写刷新。
//
// 请求的归属业务日由请求/尝试时间（或账本 billing_pending.day）决定，而不是费用
// 回写时刻：12 日 23:59 的请求即使到 13 日 01:00 才由上游对账回写为 matched，
// 仍计入 12 日。首个封存发生在次日 06:00 截档时点，13 日 01:00（以及 06:00 前）的
// 回写已包含在 12 日首个存档里；06:00 之后才回写的（只要业务日仍在最近 30 天实时
// 回看窗口内）由后台每小时按本地永久账本（billing_pending + probe cost facts）
// 刷新该日存档的成本/探测证据，不访问下游。
//
// 刷新只改成本侧：Costs / Probes / Evidence 与成本合计；Scope、Revenue（含固化
// 的 ScopeState）、Keys 与收入/排除合计保持封存时状态不变，因此后续修改统计口径
// 不会改写历史。为防止源日志清理造成退化覆盖，新证据必须满足单调性：
// 请求已确认行数不减少、请求证据总行数不减少、探测实计与探测总记录不减少；
// 否则保留旧快照不更新。

// ApplyCostEvidenceRefresh 把最新本地账本证据应用到已封存快照，返回更新后的快照
// 与是否有变化。旧快照的 Scope、Revenue、Keys 与收入/排除合计原样保留。
func ApplyCostEvidenceRefresh(old domain.ProfitMarginReport, fresh persistence.ProfitLedgerData) (domain.ProfitMarginReport, bool) {
	if old.Status != "ok" {
		return old, false
	}
	oldUnknown := old.Evidence.PendingRows + old.Evidence.UnmatchableRows + old.Evidence.OtherUnknownRows + old.Evidence.UnseededRows
	newUnknown := fresh.Evidence.PendingRows + fresh.Evidence.UnmatchableRows + fresh.Evidence.OtherUnknownRows + fresh.Evidence.UnseededRows
	if fresh.Evidence.ConfirmedRows < old.Evidence.ConfirmedRows ||
		fresh.Evidence.ConfirmedRows+fresh.Evidence.NotApplicableRows+newUnknown < old.Evidence.ConfirmedRows+old.Evidence.NotApplicableRows+oldUnknown ||
		fresh.Evidence.RequestRows < old.Evidence.RequestRows {
		return old, false
	}
	if fresh.Probes.ConfirmedCount < old.Probes.ConfirmedCount ||
		fresh.Probes.ConfirmedCount+fresh.Probes.UnpricedCount < old.Probes.ConfirmedCount+old.Probes.UnpricedCount {
		return old, false
	}
	updated := old
	updated.Costs = fresh.Rows
	if updated.Costs == nil {
		updated.Costs = []domain.ProfitCostRow{}
	}
	updated.Probes = fresh.Probes
	if updated.Probes.Sites == nil {
		updated.Probes.Sites = []domain.ProfitProbeSite{}
	}
	updated.Evidence = fresh.Evidence
	if reflect.DeepEqual(old.Costs, updated.Costs) && reflect.DeepEqual(old.Probes, updated.Probes) && old.Evidence == updated.Evidence {
		return old, false
	}

	requestCost := new(big.Rat)
	for _, row := range updated.Costs {
		if row.Status != domain.ProfitCostConfirmed || row.ConfirmedUSD == nil {
			continue
		}
		if v, ok := new(big.Rat).SetString(strings.TrimSpace(*row.ConfirmedUSD)); ok {
			requestCost.Add(requestCost, v)
		}
	}
	probeCost := new(big.Rat)
	if v, ok := new(big.Rat).SetString(strings.TrimSpace(updated.Probes.ConfirmedUSD)); ok {
		probeCost.Add(probeCost, v)
	}
	totalCost := new(big.Rat).Add(new(big.Rat).Set(requestCost), probeCost)
	updated.Totals.RequestConfirmedCostUSD = costText(requestCost)
	updated.Totals.ProbeConfirmedCostUSD = costText(probeCost)
	updated.Totals.ConfirmedCostUSD = costText(totalCost)
	updated.Totals.ConfirmedMarginUSD = nil
	if old.Totals.AttributedRevenueUSD != nil {
		if revenue, ok := new(big.Rat).SetString(strings.TrimSpace(*old.Totals.AttributedRevenueUSD)); ok {
			updated.Totals.ConfirmedMarginUSD = costText(new(big.Rat).Sub(revenue, totalCost))
		}
	}
	return updated, true
}

// RefreshArchivedCosts 对最近 windowDays 天内已封存的业务日，用 ledger(day) 返回的
// 最新本地账本证据刷新成本侧；返回实际更新的日期（升序）。没有变化时不写库。
func RefreshArchivedCosts(ctx context.Context, store *persistence.Store, now time.Time, loc *time.Location,
	ledger func(context.Context, string) (persistence.ProfitLedgerData, error), windowDays int) ([]string, error) {
	refreshed := []string{}
	if store == nil || ledger == nil {
		return refreshed, nil
	}
	if loc == nil {
		loc = time.UTC
	}
	if windowDays <= 0 {
		windowDays = persistence.ReportLookbackDays
	}
	local := now.In(loc)
	todayDate, err := time.ParseInLocation(time.DateOnly, local.Format(time.DateOnly), loc)
	if err != nil {
		return refreshed, err
	}
	fromDay := todayDate.AddDate(0, 0, -windowDays).Format(time.DateOnly)
	yesterday := todayDate.AddDate(0, 0, -1).Format(time.DateOnly)
	archives, err := store.ProfitArchives(ctx, fromDay, yesterday)
	if err != nil {
		return refreshed, err
	}
	days := make([]string, 0, len(archives))
	for day := range archives {
		days = append(days, day)
	}
	sort.Strings(days)
	for _, day := range days {
		if err := ctx.Err(); err != nil {
			return refreshed, err
		}
		rec := archives[day]
		fresh, err := ledger(ctx, day)
		if err != nil {
			return refreshed, err
		}
		updated, changed := ApplyCostEvidenceRefresh(rec.Report, fresh)
		if !changed {
			continue
		}
		rec.Report = updated
		rec.CapturedAt = now
		if err := store.UpdateProfitArchiveCosts(ctx, rec); err != nil {
			return refreshed, err
		}
		refreshed = append(refreshed, day)
	}
	return refreshed, nil
}
