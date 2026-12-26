package persistence

import (
	"context"
	"database/sql"
	"time"

	"modelharbor/internal/domain"
)

// ProbeTrafficSuccess 是最近 24h / 7d 的去重成功请求数（FR-POOL-049）。
// 只从真实请求的 proxy_attempts 的 succeeded 尝试统计：同一请求即使有多个失败尝试，
// 也只在成功的那一次计入；失败/取消/未知不进入热门判定。
type ProbeTrafficSuccess struct {
	Target     domain.ProbeTrafficTarget
	Success24h int
	Success7d  int
}

// ListTrafficSuccessCounts 聚合最近 7 天的真实成功流量。只在 textHot 开启时调用。
// 使用代理请求的 started_at_ms 作为窗口边界；完成后成功但客户端取消的尝试不计
// （其 attempt 状态是 cancelled），与成功业务流量的定义保持一致。
func (s *Store) ListTrafficSuccessCounts(ctx context.Context, now time.Time) ([]ProbeTrafficSuccess, error) {
	since24 := now.Add(-24 * time.Hour).UnixMilli()
	since7 := now.Add(-7 * 24 * time.Hour).UnixMilli()
	rows, err := s.db.QueryContext(ctx, `
		SELECT a.token_id,
		       json_extract(a.data, '$.upstreamModel') AS model,
		       json_extract(a.data, '$.upstreamProtocol') AS protocol,
		       COUNT(DISTINCT CASE WHEN r.started_at_ms >= ? THEN a.request_id END) AS n24,
		       COUNT(DISTINCT a.request_id) AS n7
		FROM proxy_attempts a
		JOIN proxy_requests r ON r.id = a.request_id
		WHERE a.status = 'succeeded'
		  AND r.started_at_ms >= ?
		  AND COALESCE(json_extract(a.data, '$.upstreamModel'), '') <> ''
		  AND COALESCE(json_extract(a.data, '$.upstreamProtocol'), '') <> ''
		GROUP BY a.token_id, model, protocol`, since24, since7)
	if err != nil {
		return nil, wrap("list traffic success counts", err)
	}
	defer rows.Close()
	out := make([]ProbeTrafficSuccess, 0)
	for rows.Next() {
		var (
			item            ProbeTrafficSuccess
			model, protocol sql.NullString
		)
		if err := rows.Scan(&item.Target.TokenID, &model, &protocol, &item.Success24h, &item.Success7d); err != nil {
			return nil, wrap("scan traffic success counts", err)
		}
		item.Target.Model = model.String
		item.Target.Protocol = protocol.String
		out = append(out, item)
	}
	return out, wrap("iterate traffic success counts", rows.Err())
}

// ListTextHotTargets 读取上一轮已标记为热门的文本目标，用于滞回退出判定。
func (s *Store) ListTextHotTargets(ctx context.Context) (map[domain.ProbeTrafficTarget]bool, error) {
	rows, err := s.db.QueryContext(ctx, `SELECT token_id, model, protocol FROM model_pool_text_hot WHERE hot=1`)
	if err != nil {
		return nil, wrap("list text hot targets", err)
	}
	defer rows.Close()
	out := make(map[domain.ProbeTrafficTarget]bool)
	for rows.Next() {
		var target domain.ProbeTrafficTarget
		if err := rows.Scan(&target.TokenID, &target.Model, &target.Protocol); err != nil {
			return nil, wrap("scan text hot target", err)
		}
		out[target] = true
	}
	return out, wrap("iterate text hot targets", rows.Err())
}

// SaveTextHotTarget 持久化一个目标的文本热门状态（仅在有变化时由调用方写入）。
func (s *Store) SaveTextHotTarget(ctx context.Context, target domain.ProbeTrafficTarget, hot bool, now time.Time) error {
	_, err := s.db.ExecContext(ctx, `
		INSERT INTO model_pool_text_hot(token_id, model, protocol, hot, updated_at) VALUES(?,?,?,?,?)
		ON CONFLICT(token_id, model, protocol) DO UPDATE SET hot=excluded.hot, updated_at=excluded.updated_at`,
		target.TokenID, target.Model, target.Protocol, boolInt(hot), FormatTime(now))
	return wrap("save text hot target", err)
}
