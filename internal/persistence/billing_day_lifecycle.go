package persistence

import (
	"context"
	"database/sql"
	"time"

	"modelharbor/internal/domain"
	"modelharbor/internal/platform"
)

// billingCleanupCounts 是账号日任务生命周期处理的计数（worker 日志/验收观测用）。
type billingCleanupCounts struct {
	StaleReset int
	Deleted    int
}

// cleanupBillingDayTasksTx 完成账号日任务的两类生命周期处理（FR-BILL-003；DEC-061）：
//
//  1. 在途僵尸回收：page>1 或 head_id<>0，但无 pending、无未回写探测，且 active_until
//     已过期超过 stale 阈值 → 重置为第 1 页基线（保留检查点），记录 stale_in_progress_reset；
//  2. 保留期清理：无 pending、无未回写探测、非在途，且 active_until 早于 now-N 天 → 删除。
//
// 有 pending 的任务永不删除/重置；当前日/未来日、仍有运行中或未播种尝试的任务不删除。
// 与调度共用业务日及探测事件窗口口径；候选、守卫和写入均在同一事务内。
func cleanupBillingDayTasksTx(ctx context.Context, tx *sql.Tx, now time.Time, counts *billingCleanupCounts) error {
	retentionDays, stale := currentBillingLifecycle()
	if retentionDays <= 0 {
		retentionDays = 7
	}
	if stale <= 0 {
		stale = time.Hour
	}
	staleCutoff := now.Add(-stale)
	retentionCutoff := now.AddDate(0, 0, -retentionDays)
	today := billingDay(now)
	// 两种阈值分别筛选：用较早的截止时间会把 1 小时回收错误地推迟到 7 天后。
	rows, err := tx.QueryContext(ctx, `
		SELECT account_id, day, (page>1 OR head_id<>0)
		FROM billing_day_tasks
		WHERE active_until <> '' AND (
		    ((page>1 OR head_id<>0) AND active_until < ?)
		 OR (page=1 AND head_id=0 AND day < ? AND active_until < ?))`,
		billingTime(staleCutoff), today, billingTime(retentionCutoff))
	if err != nil {
		return wrap("select billing day task lifecycle candidates", err)
	}
	type candidate struct {
		billingDayKey
		inProgress bool
	}
	var candidates []candidate
	for rows.Next() {
		var c candidate
		if err := rows.Scan(&c.accountID, &c.day, &c.inProgress); err != nil {
			rows.Close()
			return wrap("scan billing day task lifecycle candidate", err)
		}
		candidates = append(candidates, c)
	}
	if err := rows.Err(); err != nil {
		rows.Close()
		return wrap("iterate billing day task lifecycle candidates", err)
	}
	rows.Close()
	if len(candidates) == 0 {
		return nil
	}

	work, err := billingDayWorkloadQuery(ctx, tx, now)
	if err != nil {
		return err
	}
	var protected map[billingDayKey]bool
	for _, c := range candidates {
		if _, busy := work[c.billingDayKey]; busy {
			continue
		}
		if c.inProgress {
			// 本轮命中/近似标识清零，保留已认证的 checkpoint 和 scan_count。
			if _, err := tx.ExecContext(ctx, `
					UPDATE billing_day_tasks SET page=1, total=-1,
						head_time='', head_id=0, tail_time='', tail_id=0, lookback=0,
						checkpoint_hit=0, approximate=0,
						no_progress_reads=0, checkpoint_missing_reads=0,
						next_at='', last_error=?, cursor_version=cursor_version+1
					WHERE account_id=? AND day=? AND (page>1 OR head_id<>0)`,
				domain.BillingErrorStaleInProgressReset, c.accountID, c.day); err != nil {
				return wrap("recycle stale billing day task", err)
			}
			if counts != nil {
				counts.StaleReset++
			}
			continue
		}
		// 仅在确实有待删除任务时读取请求，批量检查，不为每个账号日重复扫描。
		if protected == nil {
			protected, err = billingUnclosedDaysTx(ctx, tx, now)
			if err != nil {
				return err
			}
		}
		if protected[c.billingDayKey] || protected[billingDayKey{day: c.day}] {
			continue
		}
		if _, err := tx.ExecContext(ctx, `
			DELETE FROM billing_day_tasks WHERE account_id=? AND day=? AND page=1 AND head_id=0`,
			c.accountID, c.day); err != nil {
			return wrap("delete expired billing day task", err)
		}
		if counts != nil {
			counts.Deleted++
		}
	}
	return nil
}

// FR-BILL-001/003：与播种一样，尝试开始时间优先于请求开始时间。运行中请求还没有
// 可定位账号的尝试时，以 accountID=0 保护该业务日；已完成尝试只保护仍可产生 pending 的行。
func billingUnclosedDaysTx(ctx context.Context, tx *sql.Tx, now time.Time) (map[billingDayKey]bool, error) {
	rows, err := tx.QueryContext(ctx, `
		SELECT r.started_at, r.status='running' OR a.status='running',
		       COALESCE(t.account_id, CAST(json_extract(a.data,'$.accountId') AS INTEGER), 0),
		       COALESCE(json_extract(a.data,'$.startedAt'),''), COALESCE(json_extract(a.data,'$.finishedAt'),''),
		       COALESCE(json_extract(a.data,'$.upstreamClientRequestId'),'')
		FROM proxy_requests r
		LEFT JOIN proxy_attempts a ON a.request_id=r.id
		LEFT JOIN account_tokens t ON t.id=a.token_id
		LEFT JOIN accounts ac ON ac.id=COALESCE(t.account_id, CAST(json_extract(a.data,'$.accountId') AS INTEGER))
		LEFT JOIN sites s ON s.id=ac.site_id
		WHERE r.status='running' OR a.status='running' OR (
		    NOT EXISTS(SELECT 1 FROM billing_pending p WHERE p.request_id=a.request_id AND p.sequence=a.sequence)
		    AND s.platform='sub2api'
		    AND COALESCE(CAST(json_extract(a.data,'$.upstreamSent') AS INTEGER),0)=1
		    AND COALESCE(CAST(json_extract(a.data,'$.managementEpoch') AS INTEGER),0)=ac.management_epoch
		    AND COALESCE(CAST(json_extract(a.data,'$.httpStatus') AS INTEGER),0) NOT BETWEEN 400 AND 499)`)
	if err != nil {
		return nil, wrap("list unclosed billing days", err)
	}
	defer rows.Close()
	protected := make(map[billingDayKey]bool)
	for rows.Next() {
		var requestAt, startedAt, finishedAt, correlationID string
		var accountID int64
		var running bool
		if err := rows.Scan(&requestAt, &running, &accountID, &startedAt, &finishedAt, &correlationID); err != nil {
			return nil, wrap("scan unclosed billing days", err)
		}
		started := parseBillingTime(startedAt)
		if started.IsZero() {
			started = parseBillingTime(requestAt)
		}
		if !running && (now.Sub(started) > billingWindow || !platform.ValidCorrelationID(correlationID)) {
			continue
		}
		protected[billingDayKey{accountID, billingDay(started)}] = true
		if finished := parseBillingTime(finishedAt); !finished.IsZero() {
			protected[billingDayKey{accountID, billingDay(finished)}] = true
		}
	}
	return protected, wrap("iterate unclosed billing days", rows.Err())
}
