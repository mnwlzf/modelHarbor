package app

import (
	"context"
	"time"

	"modelharbor/internal/inversionguard"
)

// FR-BILL-049：倒挂自动禁用巡检。启动先巡一轮，之后每分钟一轮；与其它后台任务一样
// MODELHARBOR_DISABLE_WORKERS 时不启动。禁用 30 分钟到期无条件恢复放行；之后只有
// 恢复后新流量产生的对账证据仍倒挂时才重新禁用，旧窗口结论不续禁。
func (a *App) runInversionGuard(ctx context.Context) {
	if a.InversionGuard == nil {
		return
	}
	a.scanInversionGuardOnce(ctx)
	ticker := time.NewTicker(inversionguard.DefaultInterval)
	defer ticker.Stop()
	for {
		select {
		case <-ctx.Done():
			return
		case <-ticker.C:
			a.scanInversionGuardOnce(ctx)
		}
	}
}

func (a *App) scanInversionGuardOnce(ctx context.Context) {
	if ctx.Err() != nil {
		return
	}
	result, err := a.InversionGuard.Scan(ctx)
	if err != nil {
		if ctx.Err() == nil && a.Logger != nil {
			a.Logger.Warn("inversion_guard.scan_failed", "error_class", "scan_failed")
		}
		return
	}
	if a.Logger != nil && (result.Added > 0 || result.Reblocked > 0 || result.KeyErrors > 0) {
		a.Logger.Info("inversion_guard.scanned",
			"pairs", result.Pairs, "invertedTriples", result.InvertedTriples,
			"added", result.Added, "reblocked", result.Reblocked, "keyErrors", result.KeyErrors)
	}
}
