package app

import (
	"context"
	"time"
)

// runProbeHistoryPruner 接上既有 MODELHARBOR_PROBE_*_RETENTION_* / PRUNE_INTERVAL 配置，
// 周期性清理决策、探测事件与读取预算表；不批量扫描请求正文或业务账本。
func (a *App) runProbeHistoryPruner(ctx context.Context) {
	interval := time.Duration(a.Config.ProbePruneIntervalMinutes) * time.Minute
	if interval <= 0 {
		interval = time.Hour
	}
	ticker := time.NewTicker(interval)
	defer ticker.Stop()
	for {
		select {
		case <-ctx.Done():
			return
		case <-ticker.C:
			if err := a.Store.OptimizeQueryPlanner(ctx); err != nil && ctx.Err() == nil {
				a.Logger.Warn("query planner optimize failed", "error", err.Error())
			}
			now := a.Clock.Now()
			result, err := a.Store.PruneProbeHistory(ctx, now,
				time.Duration(a.Config.ProbeDecisionRetentionHours)*time.Hour,
				time.Duration(a.Config.ProbeEventRetentionHours)*time.Hour, 1000, 25)
			if err != nil {
				if ctx.Err() == nil {
					a.Logger.Warn("probe history prune failed", "error", err.Error())
				}
				continue
			}
			if result.Decisions+result.Events+result.FirstReads+result.OriginReads+result.TransportFailures > 0 {
				a.Logger.Info("probe history pruned",
					"decisions", result.Decisions, "events", result.Events,
					"firstReads", result.FirstReads, "originReads", result.OriginReads,
					"transportFailures", result.TransportFailures)
			}
		}
	}
}
