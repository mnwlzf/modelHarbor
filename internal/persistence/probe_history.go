package persistence

import (
	"context"
	"time"
)

// ProbeHistoryPruneResult 是一次历史清理的删除行数（用于后台任务日志，不对外暴露）。
type ProbeHistoryPruneResult struct {
	Decisions         int64
	Events            int64
	FirstReads        int64
	OriginReads       int64
	TransportFailures int64
}

func (s *Store) pruneProbeTableBefore(ctx context.Context, table string, cutoffMS int64, batch int) (int64, error) {
	if batch <= 0 {
		batch = 1000
	}
	var query string
	switch table {
	case "model_pool_probe_decisions":
		query = `DELETE FROM model_pool_probe_decisions
			WHERE id IN (SELECT id FROM model_pool_probe_decisions WHERE at_ms < ? ORDER BY id LIMIT ?)`
	case "model_pool_probe_events":
		query = `DELETE FROM model_pool_probe_events
			WHERE id IN (SELECT id FROM model_pool_probe_events WHERE at_ms < ? ORDER BY id LIMIT ?)`
	case "model_pool_first_reads":
		query = `DELETE FROM model_pool_first_reads
			WHERE id IN (SELECT id FROM model_pool_first_reads WHERE at_ms < ? ORDER BY id LIMIT ?)`
	case "model_pool_origin_reads":
		query = `DELETE FROM model_pool_origin_reads
			WHERE id IN (SELECT id FROM model_pool_origin_reads WHERE at_ms < ? ORDER BY id LIMIT ?)`
	case "model_pool_transport_failures":
		// FR-POOL-054 / GAP-71: only the last minute feeds the site-gate decision;
		// retain it alongside the other read observations for 48h, then prune in batches.
		query = `DELETE FROM model_pool_transport_failures
			WHERE id IN (SELECT id FROM model_pool_transport_failures WHERE at_ms < ? ORDER BY id LIMIT ?)`
	default:
		return 0, nil
	}
	res, err := s.db.ExecContext(ctx, query, cutoffMS, batch)
	if err != nil {
		return 0, wrap("prune "+table, err)
	}
	n, err := res.RowsAffected()
	return n, wrap("prune "+table+" rows", err)
}

// PruneProbeHistory 分批清理过期探测历史，每批一个短事务，避免单条大 DELETE
// 长时间阻塞唯一写连接（FR-POOL-022 / NFR-PERF-002）。每张表每次最多处理
// maxBatches 批；剩余行由下一轮继续处理。
func (s *Store) PruneProbeHistory(ctx context.Context, now time.Time,
	decisionRetention, eventRetention time.Duration, batch, maxBatches int) (ProbeHistoryPruneResult, error) {
	var out ProbeHistoryPruneResult
	if batch <= 0 {
		batch = 1000
	}
	if maxBatches <= 0 {
		maxBatches = 25
	}
	if decisionRetention <= 0 {
		decisionRetention = 7 * 24 * time.Hour
	}
	if eventRetention < billingWindow {
		eventRetention = billingWindow
	}
	readRetention := 48 * time.Hour
	tasks := []struct {
		table  string
		cutoff int64
		dst    *int64
	}{
		{"model_pool_probe_decisions", now.Add(-decisionRetention).UnixMilli(), &out.Decisions},
		{"model_pool_probe_events", now.Add(-eventRetention).UnixMilli(), &out.Events},
		{"model_pool_first_reads", now.Add(-readRetention).UnixMilli(), &out.FirstReads},
		{"model_pool_origin_reads", now.Add(-readRetention).UnixMilli(), &out.OriginReads},
		{"model_pool_transport_failures", now.Add(-readRetention).UnixMilli(), &out.TransportFailures},
	}
	for _, task := range tasks {
		for i := 0; i < maxBatches; i++ {
			if err := ctx.Err(); err != nil {
				return out, err
			}
			n, err := s.pruneProbeTableBefore(ctx, task.table, task.cutoff, batch)
			if err != nil {
				return out, err
			}
			*task.dst += n
			if n < int64(batch) {
				break
			}
		}
	}
	return out, nil
}

// OptimizeQueryPlanner 让 SQLite 按真实行数刷新统计/优化查询计划；由周期维护
// 任务调用，避免每次启动重复全库 ANALYZE。
func (s *Store) OptimizeQueryPlanner(ctx context.Context) error {
	_, err := s.db.ExecContext(ctx, `PRAGMA optimize`)
	return wrap("optimize query planner", err)
}
