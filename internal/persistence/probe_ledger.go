package persistence

import (
	"context"
	"database/sql"
	"time"

	"modelharbor/internal/domain"
)

// probe_ledger.go 提供《探测因果台账》一次加载所需的纯本地只读查询
// （FR-POOL-034/035/038/039）。这里不访问上游、不写库，也不暴露 *sql.DB。
//
// 所有列表方法在空结果时都返回非 nil 空切片，调用方无需区分 nil；
// 时间窗口按时刻用 julianday() 比较（与 ListProbeDecisions 一致），避免
// RFC3339Nano 文本因小数位长度不同造成字符串比较错序；边界仍为 at >= since。

// ProbeLedgerTraffic 是 model_pool_traffic 的只读行（按模型最近一次成功流量）。
type ProbeLedgerTraffic struct {
	TokenID       int64
	Model         string
	Protocol      string
	LastSuccessAt time.Time
}

// ProbeLedgerAccountBackoff 是 model_pool_account_backoffs 的只读行；是否到期由调用方判断。
type ProbeLedgerAccountBackoff struct {
	AccountID int64
	NextAt    time.Time
	Reason    string
}

// ProbeLedgerGate 是 model_pool_gates 的只读行；是否到期由调用方判断。
type ProbeLedgerGate struct {
	Origin string
	NextAt time.Time
}

// ProbeLedgerSiteUsage 是单个站点的首探同源读用量（最近 1 分钟 / 最近 1 小时）。
type ProbeLedgerSiteUsage struct {
	SiteID     int64
	MinuteUsed int
	HourUsed   int
}

// ProbeLedgerTokenConfig 是一个 Key 的模型池配置行（config 已归一为现有 JSON 结构）。
type ProbeLedgerTokenConfig struct {
	TokenID int64
	Config  domain.ModelPoolConfig
}

// ProbeLedgerTokenUsage 是单个 Key 的首探每 Key 每日用量（业务日累计）。
// 由 model_pool_first_reads 中 kind='daily'、origin='token:<id>' 的行聚合而来。
type ProbeLedgerTokenUsage struct {
	TokenID int64
	DayUsed int
}

// ProbeLedgerEvent 是一条原生探测事件（client_protocol 为空）的只读视图。
type ProbeLedgerEvent struct {
	ID           int64
	TokenID      int64
	Model        string
	Protocol     string
	Tier         string
	Status       string
	HTTPStatus   int
	ErrorCode    string
	FailureClass string
	DurationMS   int64
	At           time.Time
}

// ProbeDecisionReasonCount 是最近 24 小时按原因码聚合的决策计数。
type ProbeDecisionReasonCount struct {
	Reason string
	Count  int
}

// 首探站点同源用量窗口（FR-POOL-010/038：每分钟与每小时上限）。
const (
	ProbeLedgerMinuteWindow = time.Minute
	ProbeLedgerHourWindow   = time.Hour
)

func scanFirstQueueLedgerItem(row rowScanner) (FirstQueueItem, error) {
	var (
		item                    FirstQueueItem
		next, enqueued, expires string
		lastError, tested       sql.NullString
	)
	if err := row.Scan(&item.TokenID, &item.Model, &item.Protocol, &item.Status, &item.Attempts,
		&next, &enqueued, &expires, &lastError, &tested); err != nil {
		return item, wrap("scan first queue", err)
	}
	item.NextAt = parseTime(next)
	item.EnqueuedAt = parseTime(enqueued)
	item.ExpiresAt = parseTime(expires)
	item.LastError = lastError.String
	item.TestedAt = parseTimePtr(tested)
	return item, nil
}

// ListAllFirstQueue 读取全部首探队列行（pending/failed/done/expired 全状态），
// 按 tokenId、model、protocol 稳定排序；空结果非 nil。
func (s *Store) ListAllFirstQueue(ctx context.Context) ([]FirstQueueItem, error) {
	rows, err := s.db.QueryContext(ctx, `
		SELECT token_id, model, protocol, status, attempts, next_at, enqueued_at, expires_at, last_error, tested_at
		FROM model_pool_first_queue ORDER BY token_id, model, protocol`)
	if err != nil {
		return nil, wrap("list all first queue", err)
	}
	defer rows.Close()
	out := make([]FirstQueueItem, 0)
	for rows.Next() {
		item, err := scanFirstQueueLedgerItem(rows)
		if err != nil {
			return nil, err
		}
		out = append(out, item)
	}
	return out, wrap("list all first queue", rows.Err())
}

// ListAllTraffic 读取所有 model_pool_traffic 行，按 tokenId、model、protocol 排序。
func (s *Store) ListAllTraffic(ctx context.Context) ([]ProbeLedgerTraffic, error) {
	rows, err := s.db.QueryContext(ctx, `
		SELECT token_id, model, protocol, last_success_at
		FROM model_pool_traffic ORDER BY token_id, model, protocol`)
	if err != nil {
		return nil, wrap("list all traffic", err)
	}
	defer rows.Close()
	out := make([]ProbeLedgerTraffic, 0)
	for rows.Next() {
		var (
			item ProbeLedgerTraffic
			at   string
		)
		if err := rows.Scan(&item.TokenID, &item.Model, &item.Protocol, &at); err != nil {
			return nil, wrap("scan traffic", err)
		}
		item.LastSuccessAt = parseTime(at)
		out = append(out, item)
	}
	return out, wrap("list all traffic", rows.Err())
}

// ListAllAccountBackoffs 读取所有账号级探测退避行（含已到期），按 accountId 排序。
func (s *Store) ListAllAccountBackoffs(ctx context.Context) ([]ProbeLedgerAccountBackoff, error) {
	rows, err := s.db.QueryContext(ctx, `
		SELECT account_id, next_at, reason
		FROM model_pool_account_backoffs ORDER BY account_id`)
	if err != nil {
		return nil, wrap("list all account backoffs", err)
	}
	defer rows.Close()
	out := make([]ProbeLedgerAccountBackoff, 0)
	for rows.Next() {
		var (
			item   ProbeLedgerAccountBackoff
			next   string
			reason sql.NullString
		)
		if err := rows.Scan(&item.AccountID, &next, &reason); err != nil {
			return nil, wrap("scan account backoff", err)
		}
		item.NextAt = parseTime(next)
		item.Reason = reason.String
		out = append(out, item)
	}
	return out, wrap("list all account backoffs", rows.Err())
}

// ListAllGates 读取所有站点/账号探测闸门行（含已到期），按 origin 排序。
func (s *Store) ListAllGates(ctx context.Context) ([]ProbeLedgerGate, error) {
	rows, err := s.db.QueryContext(ctx, `
		SELECT origin, next_at FROM model_pool_gates ORDER BY origin`)
	if err != nil {
		return nil, wrap("list all gates", err)
	}
	defer rows.Close()
	out := make([]ProbeLedgerGate, 0)
	for rows.Next() {
		var (
			item ProbeLedgerGate
			next string
		)
		if err := rows.Scan(&item.Origin, &next); err != nil {
			return nil, wrap("scan gate", err)
		}
		item.NextAt = parseTime(next)
		out = append(out, item)
	}
	return out, wrap("list all gates", rows.Err())
}

// ListSiteFirstReadUsage 返回每个站点（含没有任何首探读记录的站点，真实 0）的
// model_pool_first_reads 用量：minuteUsed = 最近 60s 内 origin='site:<id>' AND kind='probe'
// 的 SUM(request_count)，hourUsed = 最近 1h 的同口径合计。
//
// 窗口以 now 切边界，等价于现有 CountFirstReads(..., now.Add(-window)) 的 at >= since，
// 用 at_ms 按真实时刻比较，避免小数秒文本比较错序。只做一次聚合查询，
// 不对每个站点逐个 COUNT（避免 N+1）。
func (s *Store) ListSiteFirstReadUsage(ctx context.Context, now time.Time) ([]ProbeLedgerSiteUsage, error) {
	minuteSince := now.Add(-ProbeLedgerMinuteWindow)
	hourSince := now.Add(-ProbeLedgerHourWindow)
	rows, err := s.db.QueryContext(ctx, `
		WITH windowed AS (
			SELECT origin,
			       COALESCE(SUM(CASE WHEN at_ms >= ? THEN request_count ELSE 0 END), 0) AS minute_used,
			       COALESCE(SUM(request_count), 0) AS hour_used
			FROM model_pool_first_reads
			WHERE kind = 'probe' AND at_ms >= ?
			GROUP BY origin
		)
		SELECT s.id, COALESCE(w.minute_used, 0), COALESCE(w.hour_used, 0)
		FROM sites s
		LEFT JOIN windowed w ON w.origin = 'site:' || s.id
		ORDER BY s.id`, minuteSince.UnixMilli(), hourSince.UnixMilli())
	if err != nil {
		return nil, wrap("list site first read usage", err)
	}
	defer rows.Close()
	out := make([]ProbeLedgerSiteUsage, 0)
	for rows.Next() {
		var item ProbeLedgerSiteUsage
		if err := rows.Scan(&item.SiteID, &item.MinuteUsed, &item.HourUsed); err != nil {
			return nil, wrap("scan site first read usage", err)
		}
		out = append(out, item)
	}
	return out, wrap("list site first read usage", rows.Err())
}

// ListSiteProbeUsage 返回每个站点（含没有任何主动探测读记录的站点，真实 0）的
// model_pool_origin_reads 主动探测用量：minuteUsed = 最近 60s 内 origin='site:<id>'
// AND kind='probe' 的 SUM(request_count)，hourUsed = 最近 1h 的同口径合计。
//
// 与 ListSiteFirstReadUsage 同口径：窗口以 now 切边界，等价于现有
// CountOriginReads(..., now.Add(-window)) 的 at >= since，按 at_ms 比较真实时刻；
// 只做一次聚合查询，结果按 siteId 稳定升序，供共享闸门判断站点探测预算。
// FR-POOL-050：state='refunded' 的预占未发出，不计入站点用量（退款计数口径）。
func (s *Store) ListSiteProbeUsage(ctx context.Context, now time.Time) ([]ProbeLedgerSiteUsage, error) {
	minuteSince := now.Add(-ProbeLedgerMinuteWindow)
	hourSince := now.Add(-ProbeLedgerHourWindow)
	rows, err := s.db.QueryContext(ctx, `
		WITH windowed AS (
			SELECT origin,
			       COALESCE(SUM(CASE WHEN at_ms >= ? THEN request_count ELSE 0 END), 0) AS minute_used,
			       COALESCE(SUM(request_count), 0) AS hour_used
			FROM model_pool_origin_reads
			WHERE kind = 'probe' AND state <> 'refunded' AND at_ms >= ?
			GROUP BY origin
		)
		SELECT s.id, COALESCE(w.minute_used, 0), COALESCE(w.hour_used, 0)
		FROM sites s
		LEFT JOIN windowed w ON w.origin = 'site:' || s.id
		ORDER BY s.id`, minuteSince.UnixMilli(), hourSince.UnixMilli())
	if err != nil {
		return nil, wrap("list site probe usage", err)
	}
	defer rows.Close()
	out := make([]ProbeLedgerSiteUsage, 0)
	for rows.Next() {
		var item ProbeLedgerSiteUsage
		if err := rows.Scan(&item.SiteID, &item.MinuteUsed, &item.HourUsed); err != nil {
			return nil, wrap("scan site probe usage", err)
		}
		out = append(out, item)
	}
	return out, wrap("list site probe usage", rows.Err())
}

// ListFirstKeyDayUsage 按 at >= since 聚合 model_pool_first_reads 中每 Key 的今日首探用量：
// 只统计 kind='daily' 且 origin LIKE 'token:%' 的行，origin 解析出 token ID，
// dayUsed = SUM(request_count)，结果按 tokenId 升序；没有记录时返回非 nil 空切片，
// 调用方无需区分 nil（JSON 输出 [] 而非 null）。
//
// 只做一次 GROUP BY 聚合查询，不按 Key 逐个 COUNT（避免 N+1）；时间窗口按 at_ms 比较真实时刻。
func (s *Store) ListFirstKeyDayUsage(ctx context.Context, since time.Time) ([]ProbeLedgerTokenUsage, error) {
	rows, err := s.db.QueryContext(ctx, `
		SELECT CAST(substr(origin, 7) AS INTEGER) AS token_id,
		       COALESCE(SUM(request_count), 0) AS day_used
		FROM model_pool_first_reads
		WHERE kind = 'daily' AND origin LIKE 'token:%' AND at_ms >= ?
		GROUP BY CAST(substr(origin, 7) AS INTEGER)
		ORDER BY token_id`, since.UnixMilli())
	if err != nil {
		return nil, wrap("list first key day usage", err)
	}
	defer rows.Close()
	out := make([]ProbeLedgerTokenUsage, 0)
	for rows.Next() {
		var item ProbeLedgerTokenUsage
		if err := rows.Scan(&item.TokenID, &item.DayUsed); err != nil {
			return nil, wrap("scan first key day usage", err)
		}
		out = append(out, item)
	}
	return out, wrap("list first key day usage", rows.Err())
}

// ListAllPoolConfigs 读取所有 model_pool_config 行并解码为现有 ModelPoolConfig JSON；
// 与 GetPoolState 一致，解码后执行 Normalize（空 '{}' 行回填默认值）。只查一次，不逐个 N+1。
func (s *Store) ListAllPoolConfigs(ctx context.Context) ([]ProbeLedgerTokenConfig, error) {
	rows, err := s.db.QueryContext(ctx, `
		SELECT token_id, config FROM model_pool_config ORDER BY token_id`)
	if err != nil {
		return nil, wrap("list all pool configs", err)
	}
	defer rows.Close()
	out := make([]ProbeLedgerTokenConfig, 0)
	for rows.Next() {
		var (
			item ProbeLedgerTokenConfig
			raw  string
		)
		if err := rows.Scan(&item.TokenID, &raw); err != nil {
			return nil, wrap("scan pool config", err)
		}
		if err := decodeJSON(raw, &item.Config); err != nil {
			return nil, wrap("decode pool config", err)
		}
		item.Config = item.Config.Normalize()
		out = append(out, item)
	}
	return out, wrap("list all pool configs", rows.Err())
}

// ListRecentNativeProbeEvents 为每个 (tokenId, model, protocol) 只取最近 perPair 条
// 原生探测事件（COALESCE(client_protocol,”)=”，转换链事件不进入台账），
// 组内按 at DESC, id DESC；整体也按 at DESC, id DESC 输出。空结果非 nil。
//
// 用 SQLite 窗口函数一次取回，不按 Key/模型逐个查询；时间比较用 at_ms。
func (s *Store) ListRecentNativeProbeEvents(ctx context.Context, perPair int) ([]ProbeLedgerEvent, error) {
	if perPair <= 0 {
		perPair = 3
	}
	rows, err := s.db.QueryContext(ctx, `
		SELECT id, token_id, model, protocol, tier, status, http_status, error_code, failure_class, duration_ms, at, at_ms
		FROM (
			SELECT id, token_id, model, protocol, tier, status, http_status, error_code, failure_class,
			       duration_ms, at, at_ms,
			       ROW_NUMBER() OVER (
			           PARTITION BY token_id, model, protocol
			           ORDER BY at_ms DESC, id DESC
			       ) AS rn
			FROM model_pool_probe_events
			WHERE COALESCE(client_protocol, '') = ''
		)
		WHERE rn <= ?
		ORDER BY at_ms DESC, id DESC`, perPair)
	if err != nil {
		return nil, wrap("list recent native probe events", err)
	}
	defer rows.Close()
	out := make([]ProbeLedgerEvent, 0)
	for rows.Next() {
		var (
			item               ProbeLedgerEvent
			errCode, failClass sql.NullString
			at                 string
			atMS               int64
		)
		if err := rows.Scan(&item.ID, &item.TokenID, &item.Model, &item.Protocol, &item.Tier, &item.Status,
			&item.HTTPStatus, &errCode, &failClass, &item.DurationMS, &at, &atMS); err != nil {
			return nil, wrap("scan recent native probe event", err)
		}
		item.ErrorCode = errCode.String
		item.FailureClass = failClass.String
		item.At = parseTime(at)
		out = append(out, item)
	}
	return out, wrap("list recent native probe events", rows.Err())
}

// ListProbeDecisionReasonCounts 对 at >= since 的全部决策做全表聚合（不受 500 条读取上限影响）：
// 原因码取 COALESCE(NULLIF(reason,”), decision)，按 count 降序、reason 升序返回。
func (s *Store) ListProbeDecisionReasonCounts(ctx context.Context, since time.Time) ([]ProbeDecisionReasonCount, error) {
	rows, err := s.db.QueryContext(ctx, `
		SELECT COALESCE(NULLIF(reason, ''), decision) AS reason_key, COUNT(*) AS n
		FROM model_pool_probe_decisions
		WHERE at_ms >= ?
		GROUP BY COALESCE(NULLIF(reason, ''), decision)
		ORDER BY n DESC, reason_key ASC`, since.UnixMilli())
	if err != nil {
		return nil, wrap("count probe decision reasons", err)
	}
	defer rows.Close()
	out := make([]ProbeDecisionReasonCount, 0)
	for rows.Next() {
		var item ProbeDecisionReasonCount
		if err := rows.Scan(&item.Reason, &item.Count); err != nil {
			return nil, wrap("scan probe decision reason count", err)
		}
		out = append(out, item)
	}
	return out, wrap("count probe decision reasons", rows.Err())
}
