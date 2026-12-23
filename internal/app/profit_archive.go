package app

import (
	"context"
	"time"

	"modelharbor/internal/persistence"
	"modelharbor/internal/profit"
)

// FR-BILL-048: 盈亏分析每日存档（daily archive）。
//
// 本地请求日志按保留期清理、下游 Sub2API usage_logs 也会被删除；Margin Lens 历史
// 业务日不能依赖每次重算。本后台循环每小时巡检一次：对已到截档时点（业务日次日
// 06:00，业务时区）的业务日，按当前配置实时计算一次单日报表并封存到 profit_daily_archives；写入后
// 口径/收入行/Key 归属不再改变，之后的页面读取只访问本地存档。
//
// 迟到费用回写：请求归属于其业务日（请求/尝试时间与 billing_pending.day），不随
// 回写时刻漂移。归档后 30 天内（实时回看窗口）每小时用本地永久账本刷新已封存日
// 的成本/探测证据：次日 06:00 截档前回写（如 12 日 23:59 请求、13 日 01:00 回写）
// 直接包含在首次封存中；06:00 之后才回写的通过 RefreshArchivedCosts 补进原业务日快照，
// 只改成本侧，不改口径/收入/Key 归属，且以防退化守卫拒绝更差的证据。
//
// 缺省策略：业务日次日 06:00（业务时区）截档封存；回看 30 天（与实时报表回看范围一致），
// 服务停机错过的日期在后续巡检中补档；每轮最多新封存 7 天，避免启动补历史时
// 长时间占用下游只读连接。实时状态非 ok（未配置、缺口径、下游不可用）时不写入
// 任何存档，本轮直接结束，下一小时再试。
const (
	profitArchiveInterval  = time.Hour
	profitArchiveMaxPerRun = 7
)

// runProfitArchive 启动每小时存档循环：启动先执行一轮，然后每小时一次，直到 ctx 取消。
// 与请求日志保留任务一样，MODELHARBOR_DISABLE_WORKERS 时不启动（见 StartWorkers）。
func (a *App) runProfitArchive(ctx context.Context) {
	a.archiveProfitDaysOnce(ctx)
	ticker := time.NewTicker(profitArchiveInterval)
	defer ticker.Stop()
	for {
		select {
		case <-ctx.Done():
			return
		case <-ticker.C:
			a.archiveProfitDaysOnce(ctx)
		}
	}
}

// archiveProfitDaysOnce 封存最近可归档但尚未存档的业务日（新→旧），
// 并用本地永久账本刷新近期已封存日的成本证据（迟到费用回写）。
func (a *App) archiveProfitDaysOnce(ctx context.Context) {
	if a.Store == nil || a.Clock == nil {
		return
	}
	loc := a.Clock.Location
	if loc == nil {
		loc = time.UTC
	}
	now := a.Clock.Now()
	service := profit.NewMarginService(a.Store, a.Clock.Now, loc)
	captured, skipped, err := profit.ArchiveClosedDays(ctx, a.Store, now, loc, service.LiveMarginReport, profitArchiveMaxPerRun)
	// 成本证据刷新只读本地永久账本（billing_pending / probe cost facts），
	// 即使下游暂不可用或尚未配置连接，也应补进迟到的费用回写。
	refreshed, refreshErr := service.RefreshArchivedCosts(ctx, now, persistence.ReportLookbackDays)
	if a.Logger != nil {
		for _, day := range captured {
			a.Logger.Info("profit.archive_captured", "day", day)
		}
		for _, day := range refreshed {
			a.Logger.Info("profit.archive_costs_refreshed", "day", day)
		}
		if skipped != "" {
			a.Logger.Info("profit.archive_skipped", "status", skipped)
		}
		if err != nil {
			a.Logger.Warn("profit.archive_failed", "error_class", "storage_or_live_failed")
		}
		if refreshErr != nil {
			a.Logger.Warn("profit.archive_cost_refresh_failed", "error_class", "storage_or_ledger_read_failed")
		}
	}
}
