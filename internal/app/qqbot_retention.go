package app

import (
	"context"
	"time"
)

// FR-QQ-006 / DEC-055：QQ 事件与发送记录按保留期清理；默认 30 天，目标与设置不清理。
// 与其它后台循环一样，MODELHARBOR_DISABLE_WORKERS 时不启动。
func (a *App) runQQBotRetention(ctx context.Context) {
	a.pruneQQBotDataOnce(ctx, a.Clock.Now())
	ticker := time.NewTicker(time.Hour)
	defer ticker.Stop()
	for {
		select {
		case <-ctx.Done():
			return
		case <-ticker.C:
			a.pruneQQBotDataOnce(ctx, a.Clock.Now())
		}
	}
}

func (a *App) pruneQQBotDataOnce(ctx context.Context, now time.Time) {
	days := a.Config.QQBotRetentionDays
	if days <= 0 {
		return
	}
	cutoff := now.UTC().Add(-time.Duration(days) * 24 * time.Hour)
	events, deliveries, err := a.Store.DeleteQQBotDataBefore(ctx, cutoff)
	if err != nil {
		if a.Logger != nil {
			a.Logger.Warn("qqbot.retention_failed", "error_class", "storage_error")
		}
		return
	}
	if (events > 0 || deliveries > 0) && a.Logger != nil {
		a.Logger.Info("qqbot.retention_pruned",
			"deletedEvents", events, "deletedDeliveries", deliveries, "retentionDays", days)
	}
}
