package persistence

import (
	"context"
	"database/sql"
	"time"
)

// FR-BILL-005 / DEC-061：深扫边界来自尚未回写的事实，不是旧游标、队列写入时间或缓存。
type billingDayWindow struct {
	pending, probes int
	lower           time.Time // 零值表示没有可靠下界，仍有待办时保守读到末页。
}

// billingDayWindowTx 与缓存匹配、游标 CAS 同一事务。started_at 为固定宽度 UTC，
// 旧库缺失或非规范值令整组下界失效；跨日结束任务保留原始开始时间，不截到结束日。
func billingDayWindowTx(ctx context.Context, tx *sql.Tx, accountID int64, day string, now time.Time) (billingDayWindow, error) {
	var w billingDayWindow
	var raw string
	if err := tx.QueryRowContext(ctx, `
		SELECT COUNT(*), COALESCE(MIN(CASE WHEN started_at GLOB '????-??-??T??:??:??.?????????Z'
			THEN started_at ELSE '' END), '') FROM billing_pending
		WHERE account_id=? AND status='pending' AND (day=? OR finished_day=?)`,
		accountID, day, day).Scan(&w.pending, &raw); err != nil {
		return billingDayWindow{}, wrap("read billing day pending window", err)
	}
	oldest := parseBillingTime(raw)
	unknown := w.pending > 0 && (oldest.IsZero() || oldest.After(now))
	rows, err := tx.QueryContext(ctx, `
		SELECT at, duration_ms FROM model_pool_probe_events
		WHERE account_id=? AND cost_source='' AND external_id<>'' AND at >= ?`,
		accountID, billingTime(now.Add(-billingWindow)))
	if err != nil {
		return billingDayWindow{}, wrap("list billing day probe backlog in tx", err)
	}
	defer rows.Close()
	for rows.Next() {
		var durationMS int64
		if err := rows.Scan(&raw, &durationMS); err != nil {
			return billingDayWindow{}, wrap("scan billing day probe backlog in tx", err)
		}
		at := parseBillingTime(raw)
		if billingDay(at) != day {
			continue
		}
		w.probes++
		// 探测 at 可能是完成时刻。扣掉整段时长，异常值不做溢出换算。
		if durationMS < 0 || durationMS > billingWindow.Milliseconds() || at.After(now) {
			unknown = true
			continue
		}
		start := at.Add(-time.Duration(durationMS) * time.Millisecond)
		if oldest.IsZero() || start.Before(oldest) {
			oldest = start
		}
	}
	if err := rows.Err(); err != nil {
		return billingDayWindow{}, wrap("iterate billing day probe backlog in tx", err)
	}
	if !unknown && !oldest.IsZero() {
		w.lower = oldest.Add(-5 * time.Minute) // 两端时钟偏差与异步落账余量。
	}
	return w, nil
}
