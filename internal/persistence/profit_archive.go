package persistence

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"time"

	"modelharbor/internal/domain"
)

// FR-BILL-048: 盈亏分析每日存档。每个业务日保留一份单日 Margin Lens 快照：
// 下游归因收入行（含归档时刻固化的口径判定 ScopeState）、本地请求成本行、
// 探测实计/未计价与证据计数在业务日次日 06:00（业务时区）截档时点后由后台封存。本地请求
// 日志被保留期清理、下游 Sub2API usage_logs 被删除后，历史盈亏分析仍只读本表。
//
// 首次封存写一次（PutProfitArchiveIfAbsent）；之后口径、收入行与 Key 归属不再
// 改变。仅成本/探测证据字段允许在最近 30 天内由后台 RefreshArchivedCosts 按
// 本地永久账本刷新迟到费用回写（UpdateProfitArchiveCosts），且必须通过防退化
// 守卫。存档不删除；未封存的业务日不会被读取路径（GET）顺手写入。
type ProfitArchiveRecord struct {
	Day        string
	TimeZone   string
	CapturedAt time.Time
	Report     domain.ProfitMarginReport
}

// ProfitArchives 读取 [startDay, endDay]（含首尾）内已封存的业务日快照。
func (s *Store) ProfitArchives(ctx context.Context, startDay, endDay string) (map[string]ProfitArchiveRecord, error) {
	rows, err := s.db.QueryContext(ctx,
		`SELECT day, time_zone, captured_at, report_json FROM profit_daily_archives WHERE day >= ? AND day <= ? ORDER BY day`,
		startDay, endDay)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := map[string]ProfitArchiveRecord{}
	for rows.Next() {
		var rec ProfitArchiveRecord
		var captured, raw string
		if err := rows.Scan(&rec.Day, &rec.TimeZone, &captured, &raw); err != nil {
			return nil, err
		}
		rec.CapturedAt = parseTime(captured)
		if err := json.Unmarshal([]byte(raw), &rec.Report); err != nil {
			return nil, err
		}
		out[rec.Day] = rec
	}
	if err := rows.Err(); err != nil {
		return nil, err
	}
	return out, nil
}

// HasProfitArchive 判断某业务日是否已封存。
func (s *Store) HasProfitArchive(ctx context.Context, day string) (bool, error) {
	var one int
	err := s.db.QueryRowContext(ctx, `SELECT 1 FROM profit_daily_archives WHERE day = ?`, day).Scan(&one)
	if errors.Is(err, sql.ErrNoRows) {
		return false, nil
	}
	return err == nil, err
}

// PutProfitArchiveIfAbsent 写入一份每日快照。已存在的业务日不会被首次封存覆盖；
// 返回 true 表示本次新建了存档。费用事实的迟到回写刷新走 UpdateProfitArchiveCosts
// （仅成本/探测证据字段，口径与收入行保持不变）。
func (s *Store) PutProfitArchiveIfAbsent(ctx context.Context, rec ProfitArchiveRecord) (bool, error) {
	raw, err := json.Marshal(rec.Report)
	if err != nil {
		return false, err
	}
	res, err := s.db.ExecContext(ctx,
		`INSERT INTO profit_daily_archives(day, time_zone, captured_at, report_json) VALUES(?,?,?,?)
		 ON CONFLICT(day) DO NOTHING`,
		rec.Day, rec.TimeZone, FormatTime(rec.CapturedAt), string(raw))
	if err != nil {
		return false, err
	}
	n, err := res.RowsAffected()
	if err != nil {
		return false, err
	}
	return n > 0, nil
}

// UpdateProfitArchiveCosts 仅更新已封存业务日的成本/探测证据与合计（FR-BILL-048），
// 不改 day/口径/收入行；由后台存档循环在费用事实出现迟到回写且新证据不比旧证据差时调用。
// 存档不存在时返回 ErrNotFound。读取路径（GET /profit/margin）不调用本方法。
func (s *Store) UpdateProfitArchiveCosts(ctx context.Context, rec ProfitArchiveRecord) error {
	raw, err := json.Marshal(rec.Report)
	if err != nil {
		return err
	}
	res, err := s.db.ExecContext(ctx,
		`UPDATE profit_daily_archives SET time_zone=?, captured_at=?, report_json=? WHERE day=?`,
		rec.TimeZone, FormatTime(rec.CapturedAt), string(raw), rec.Day)
	if err != nil {
		return err
	}
	n, err := res.RowsAffected()
	if err != nil {
		return err
	}
	if n == 0 {
		return ErrNotFound
	}
	return nil
}
