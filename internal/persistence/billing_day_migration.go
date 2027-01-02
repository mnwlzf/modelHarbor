package persistence

import (
	"context"
	"database/sql"
	"time"

	"modelharbor/internal/domain"
)

// migrateBillingDayTasksV1 为旧库补建账号日任务基线（FR-BILL-003；DEC-061）。
//
// 旧 billing_tasks 是 (账号, 模型, 业务日) 模型级任务，可能高达数百行；账号日调度启用后
// 只读 billing_day_tasks。迁移只新建任务行，不改 billing_pending / billing_ledger /
// billing_matches；旧表原样保留作为回滚路径。新任务从 page=1 建立基线（不继承某一模型
// 任务的局部游标），只覆盖仍有 pending、未回写探测或在途的账号日，避免为已完整回写的
// 历史任务制造新的空扫。
func migrateBillingDayTasksV1(ctx context.Context, tx *sql.Tx) error {
	const name = "billing_day_tasks_v1"
	var applied int
	if err := tx.QueryRowContext(ctx, `SELECT COUNT(*) FROM schema_migrations WHERE name=?`, name).Scan(&applied); err != nil {
		return wrap("check billing day task migration", err)
	}
	if applied > 0 {
		return nil
	}
	now := billingTime(time.Now())
	activeUntil := billingTime(time.Now().Add(billingCacheTTL))
	probeCutoff := time.Now().Add(-billingWindow)

	// 旧 pending 行的结束日尚未记录时先回填为开始日；新播种会写入真实 finished_day。
	if _, err := tx.ExecContext(ctx, `
		UPDATE billing_pending SET finished_day=day
		WHERE finished_day='' AND day<>''`); err != nil {
		return wrap("backfill billing pending finished day", err)
	}

	// 1) 从已有模型级任务聚合：仅保留进行中、仍有待回写或仍有未回写探测的账号日。
	if _, err := tx.ExecContext(ctx, `
		INSERT INTO billing_day_tasks(account_id, day, page, page_size, total, next_at, active_until, account_epoch)
		SELECT t.account_id, t.day, 1,
		       COALESCE((SELECT o.page_size FROM billing_options o WHERE o.account_id=t.account_id), ?),
		       -1, COALESCE(MIN(NULLIF(t.next_at,'')), ?), MAX(t.active_until), COALESCE(MAX(a.management_epoch),0)
		FROM billing_tasks t
		JOIN accounts a ON a.id=t.account_id
		JOIN sites s ON s.id=a.site_id
		WHERE s.platform='sub2api' AND (
			t.page > 1 OR t.head_id <> 0
			OR EXISTS(SELECT 1 FROM billing_pending p
				WHERE p.account_id=t.account_id AND p.status='pending'
				  AND (p.day=t.day OR p.finished_day=t.day))
		)
		GROUP BY t.account_id, t.day
		ON CONFLICT(account_id, day) DO NOTHING`,
		domain.DefaultBillingPageSize, now); err != nil {
		return wrap("migrate billing day tasks from model tasks", err)
	}

	// 2) 仅存在 billing_pending 的账号日（旧任务缺失/已清理）：直接建账号日任务。
	for _, column := range []string{"day", "finished_day"} {
		if _, err := tx.ExecContext(ctx, `
			INSERT INTO billing_day_tasks(account_id, day, page, page_size, total, next_at, active_until, account_epoch)
			SELECT p.account_id, p.`+column+`, 1,
			       COALESCE((SELECT o.page_size FROM billing_options o WHERE o.account_id=p.account_id), ?),
			       -1, ?, ?, COALESCE(MAX(a.management_epoch),0)
			FROM billing_pending p
			JOIN accounts a ON a.id=p.account_id
			JOIN sites s ON s.id=a.site_id
			WHERE p.status='pending' AND s.platform='sub2api' AND p.`+column+`<>''
			GROUP BY p.account_id, p.`+column+`
			ON CONFLICT(account_id, day) DO NOTHING`,
			domain.DefaultBillingPageSize, now, activeUntil); err != nil {
			return wrap("migrate billing day tasks from pending", err)
		}
	}

	// 3) 未回写探测事件：按 Go 业务时区计算事件所属账号日，仅给实际有探测的账号日建任务。
	type probeDay struct {
		accountID int64
		day       string
	}
	seenProbeDays := map[probeDay]bool{}
	prows, err := tx.QueryContext(ctx, `
		SELECT e.account_id, e.at FROM model_pool_probe_events e
		JOIN accounts a ON a.id=e.account_id
		JOIN sites s ON s.id=a.site_id
		WHERE e.cost_source='' AND e.external_id<>'' AND s.platform='sub2api' AND e.at >= ?`,
		billingTime(probeCutoff))
	if err != nil {
		return wrap("select billing day probe tasks", err)
	}
	var probeDays []probeDay
	for prows.Next() {
		var accountID int64
		var atRaw string
		if err := prows.Scan(&accountID, &atRaw); err != nil {
			prows.Close()
			return wrap("scan billing day probe task", err)
		}
		day := billingDay(parseBillingTime(atRaw))
		if accountID <= 0 || day == "" {
			continue
		}
		key := probeDay{accountID: accountID, day: day}
		if !seenProbeDays[key] {
			seenProbeDays[key] = true
			probeDays = append(probeDays, key)
		}
	}
	if err := prows.Err(); err != nil {
		prows.Close()
		return wrap("iterate billing day probe tasks", err)
	}
	prows.Close()
	for _, pd := range probeDays {
		if _, err := tx.ExecContext(ctx, `
			INSERT INTO billing_day_tasks(account_id, day, page, page_size, total, next_at, active_until, account_epoch)
			VALUES(?,?,1,COALESCE((SELECT o.page_size FROM billing_options o WHERE o.account_id=?),?),-1,?,?,
			       COALESCE((SELECT management_epoch FROM accounts WHERE id=?),0))
			ON CONFLICT(account_id, day) DO NOTHING`,
			pd.accountID, pd.day, pd.accountID, domain.DefaultBillingPageSize, now, activeUntil, pd.accountID); err != nil {
			return wrap("migrate billing day task from probe", err)
		}
	}

	if _, err := tx.ExecContext(ctx, `
		INSERT INTO schema_migrations(name, applied_at) VALUES(?, ?)`,
		name, nowString()); err != nil {
		return wrap("record billing day task migration", err)
	}
	return nil
}
