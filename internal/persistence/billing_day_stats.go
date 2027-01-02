package persistence

import (
	"context"
	"database/sql"
	"time"
)

// BillingDayBacklogStats 是账号日账单采集的后台健康快照（FR-BILL-012/018；DEC-061）。
// 只读本地表，不触发上游查询、不写预算/游标；worker 用它在日志中输出容量与积压告警。
type BillingDayBacklogStats struct {
	PendingRows                 int
	NormalPendingRows           int
	OldestNormalPendingMinutes  *int
	OldestNormalPendingAt       time.Time
	PendingAccounts             int
	ArrivalRowsLastMinute       int
	CommittedRowsLastMinute     int
	PageReadsLastMinute         int
	InvalidPaginationLastMinute int
	ActiveDayTasks              int
	DormantDayTasks             int
	StaleInProgressTasks        int
	HeadExhaustedTasks          int
	LedgerRows                  int
	LedgerConflictedRows        int
}

// BillingDayBacklogStats 聚合当前待回写、账号日任务与账本缓存的只读计数。
func (s *Store) BillingDayBacklogStats(ctx context.Context, now time.Time) (BillingDayBacklogStats, error) {
	out := BillingDayBacklogStats{}
	var oldest sql.NullString
	if err := s.db.QueryRowContext(ctx, `
		SELECT COUNT(*), COUNT(DISTINCT p.account_id),
		       COALESCE(SUM(CASE WHEN a.status IN ('failed','cancelled','outcome_unknown') THEN 0 ELSE 1 END),0),
		       MIN(CASE WHEN a.status IN ('failed','cancelled','outcome_unknown') THEN NULL ELSE p.queued_at END)
		FROM billing_pending p
		LEFT JOIN proxy_attempts a ON a.request_id=p.request_id AND a.sequence=p.sequence
		WHERE p.status='pending'`).Scan(&out.PendingRows, &out.PendingAccounts, &out.NormalPendingRows, &oldest); err != nil {
		return out, wrap("read billing backlog pending stats", err)
	}
	if oldest.Valid {
		if at := parseBillingTime(oldest.String); !at.IsZero() {
			out.OldestNormalPendingAt = at
			minutes := int(now.Sub(at) / time.Minute)
			if minutes < 0 {
				minutes = 0
			}
			out.OldestNormalPendingMinutes = &minutes
		}
	}

	// FR-BILL-012：只统计近一分钟本地播种与实际上游页吞吐；重复读取也占读口，不等于唯一匹配量。
	start, end := billingTime(now.Add(-time.Minute)), billingTime(now)
	if err := s.db.QueryRowContext(ctx, `SELECT COUNT(*) FROM billing_pending
		WHERE queued_at>? AND queued_at<=? AND status IN ('pending','matched')`, start, end).Scan(&out.ArrivalRowsLastMinute); err != nil {
		return out, wrap("count billing arrivals", err)
	}
	if err := s.db.QueryRowContext(ctx, `SELECT COUNT(*), COALESCE(SUM(CASE WHEN outcome='committed' THEN records ELSE 0 END),0),
		COUNT(CASE WHEN error_code='upstream_invalid_pagination' THEN 1 END) FROM billing_read_telemetry
		WHERE at>? AND at<=? AND model='*'`, start, end).Scan(&out.PageReadsLastMinute, &out.CommittedRowsLastMinute, &out.InvalidPaginationLastMinute); err != nil {
		return out, wrap("count billing read throughput", err)
	}
	work, err := s.billingDayWorkload(ctx, now)
	if err != nil {
		return out, err
	}
	_, stale := currentBillingLifecycle()
	rows, err := s.db.QueryContext(ctx, `
		SELECT t.account_id,t.day,t.page,t.head_id,t.active_until,t.last_error FROM billing_day_tasks t
		JOIN accounts a ON a.id=t.account_id JOIN sites s ON s.id=a.site_id
		WHERE s.platform='sub2api' AND s.enabled=1 AND a.enabled=1`)
	if err != nil {
		return out, wrap("list billing day states", err)
	}
	defer rows.Close()
	for rows.Next() {
		var key billingDayKey
		var page, head int64
		var active, reason string
		if err := rows.Scan(&key.accountID, &key.day, &page, &head, &active, &reason); err != nil {
			return out, wrap("scan billing day states", err)
		}
		if reason == "head_window_exhausted" {
			out.HeadExhaustedTasks++
		}
		if _, ok := work[key]; ok {
			out.ActiveDayTasks++
			continue
		}
		until := parseBillingTime(active)
		if page == 1 && head == 0 {
			if until.After(now) {
				out.DormantDayTasks++
			}
		} else if !until.IsZero() && until.Before(now.Add(-stale)) {
			out.StaleInProgressTasks++
		}
	}
	if err := rows.Err(); err != nil {
		return out, wrap("iterate billing day states", err)
	}
	if err := s.db.QueryRowContext(ctx, `
		SELECT COUNT(*), COALESCE(SUM(CASE WHEN conflicted<>0 THEN 1 ELSE 0 END),0)
		FROM billing_ledger`).Scan(&out.LedgerRows, &out.LedgerConflictedRows); err != nil {
		return out, wrap("count billing ledger cache stats", err)
	}
	return out, nil
}
