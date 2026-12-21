package persistence

import (
	"context"
	"database/sql"
	"errors"
	"strings"
	"time"

	"modelharbor/internal/domain"
)

// billingQuerySpellingTasksMigration 是「为存量数据补齐上游原始拼写扫描任务」迁移在
// schema_migrations 中的守卫名。
const billingQuerySpellingTasksMigration = "billing_query_spelling_tasks_v1"

// migrateBillingQuerySpellingTasksV1 为旧库补齐上游 usage 原始拼写的扫描任务（FR-BILL-002/004/005/016）。
//
// 背景：billing_tasks.model 现在是任务 identity 与上游 GET /api/v1/usage 的 model 过滤参数。
// 上游按 requested_model 精确匹配、区分大小写；网关实际发往上游的拼写记录在
// proxy_attempts.data.upstreamModel 与 model_pool_probe_events.model。旧版本任务只存小写
// model，切到原始拼写查询后会漏掉大小写不同的流量；同一小写 model 也可能同时存在多种
// 大小写拼写（如 attempts 的 DeepSeek-V4.1-Flash 与 probe 的 deepseek-v4.1-flash），
// 必须各自拥有独立任务才能分别精确查询。
//
// 本迁移只 INSERT 缺失的原始拼写任务，不新增列、不重命名、不重置旧任务（旧小写任务的
// 页码/检查点/审计字段/active_until 原样保留），也不触碰 billing_pending/billing_ledger/
// billing_matches 等账目。来源：
//
//	a) 每个既有 billing_tasks 行：在同账号（proxy_attempts JOIN account_tokens）、
//	   lower(raw)=lower(task.model) 且 raw 非空的尝试中取最新（a.id 最大）的 raw 拼写；若
//	   raw<>task.model 且目标 (account,raw,day) 不存在 → 插入新任务。page_size 沿用原任务，
//	   active_until=MAX(原任务 active_until, now+24h)。
//	b) model_pool_probe_events：取启用账号/启用 sub2api 站点下、带 external_id 的探测事件，
//	   distinct (account, raw model, 业务日 of at)，raw<>lower(raw) 且目标不存在 → 插入
//	   新任务（page_size 沿用账号 billing_options / 默认 50，active_until=now+24h）。
//
// 新任务 page=1、total=-1、head/tail 为空、lookback=0、scan_count=0、next_at=迁移时刻
// （立即到期）、account_epoch=账号当前代次、cursor_version=1。守卫与全部 INSERT 在同一
// 事务（Open 的 migrate 事务）内提交，重复打开幂等；失败整体回滚（NFR-REL-002）。
// 无目标行时同样登记守卫。
func migrateBillingQuerySpellingTasksV1(ctx context.Context, tx *sql.Tx) error {
	var applied int
	if err := tx.QueryRowContext(ctx,
		`SELECT COUNT(*) FROM schema_migrations WHERE name=?`, billingQuerySpellingTasksMigration).Scan(&applied); err != nil {
		return wrap("check billing query spelling migration", err)
	}
	if applied > 0 {
		return nil
	}
	now := time.Now().UTC()
	nowText := billingTime(now)
	probeActiveUntil := billingTime(now.Add(billingCacheTTL))

	// 先快照既有任务（在插入任何新任务之前），避免边扫描边插入影响源集合。
	type existingTask struct {
		accountID   int64
		model       string
		day         string
		pageSize    int
		activeUntil string
	}
	tasks := make([]existingTask, 0, 64)
	rows, err := tx.QueryContext(ctx, `
		SELECT account_id, model, day, page_size, active_until
		FROM billing_tasks
		ORDER BY account_id, model, day`)
	if err != nil {
		return wrap("load billing tasks for query spelling migration", err)
	}
	for rows.Next() {
		var t existingTask
		if err := rows.Scan(&t.accountID, &t.model, &t.day, &t.pageSize, &t.activeUntil); err != nil {
			rows.Close()
			return wrap("scan billing task for query spelling migration", err)
		}
		tasks = append(tasks, t)
	}
	if err := rows.Err(); err != nil {
		rows.Close()
		return wrap("iterate billing tasks for query spelling migration", err)
	}
	rows.Close()

	// a) 既有任务 → 同账号同模型的原始 upstreamModel 拼写任务。
	for _, t := range tasks {
		var raw sql.NullString
		err := tx.QueryRowContext(ctx, `
			SELECT TRIM(json_extract(a.data, '$.upstreamModel'))
			FROM proxy_attempts a
			JOIN account_tokens tk ON tk.id = a.token_id
			WHERE tk.account_id = ?
			  AND TRIM(COALESCE(json_extract(a.data, '$.upstreamModel'), '')) <> ''
			  AND lower(TRIM(json_extract(a.data, '$.upstreamModel'))) = lower(?)
			ORDER BY a.id DESC
			LIMIT 1`, t.accountID, t.model).Scan(&raw)
		switch {
		case errors.Is(err, sql.ErrNoRows):
			continue
		case err != nil:
			return wrap("find latest attempt upstream model spelling", err)
		}
		rawModel := strings.TrimSpace(raw.String)
		if rawModel == "" || rawModel == t.model {
			continue
		}
		exists, err := billingTaskExistsTx(ctx, tx, t.accountID, rawModel, t.day)
		if err != nil {
			return err
		}
		if exists {
			continue
		}
		if _, err := tx.ExecContext(ctx, `
			INSERT INTO billing_tasks(account_id, model, day, page, page_size, total, next_at, active_until, account_epoch)
			VALUES(?,?,?,1,?,-1,?,MAX(?, ?),COALESCE((SELECT management_epoch FROM accounts WHERE id=?),0))
			ON CONFLICT(account_id, model, day) DO NOTHING`,
			t.accountID, rawModel, t.day, t.pageSize, nowText, t.activeUntil, probeActiveUntil, t.accountID); err != nil {
			return wrap("insert billing task for attempt model spelling", err)
		}
	}

	// b) 探测事件里的混合大小写模型拼写：只在启用账号 + 启用 sub2api 站点下补任务，
	// 业务日按探测事件 at 的当前业务时区计算（与 AddProbeBillingEvent 的 billingDay 同口径）。
	type probeSpelling struct {
		accountID int64
		model     string
		at        string
	}
	probes := make([]probeSpelling, 0, 32)
	prows, err := tx.QueryContext(ctx, `
		SELECT DISTINCT e.account_id, TRIM(e.model), e.at
		FROM model_pool_probe_events e
		JOIN accounts a ON a.id = e.account_id
		JOIN sites s ON s.id = a.site_id
		WHERE s.platform = 'sub2api' AND s.enabled = 1 AND a.enabled = 1
		  AND e.external_id <> ''
		  AND TRIM(e.model) <> ''
		  AND TRIM(e.model) <> lower(TRIM(e.model))
		ORDER BY e.account_id, TRIM(e.model), e.at`)
	if err != nil {
		return wrap("load probe event model spellings", err)
	}
	for prows.Next() {
		var p probeSpelling
		if err := prows.Scan(&p.accountID, &p.model, &p.at); err != nil {
			prows.Close()
			return wrap("scan probe event model spelling", err)
		}
		probes = append(probes, p)
	}
	if err := prows.Err(); err != nil {
		prows.Close()
		return wrap("iterate probe event model spellings", err)
	}
	prows.Close()

	type spellingKey struct {
		accountID  int64
		model, day string
	}
	seen := make(map[spellingKey]bool, len(probes))
	for _, p := range probes {
		at := parseBillingTime(p.at)
		if at.IsZero() {
			continue
		}
		day := billingDay(at)
		key := spellingKey{accountID: p.accountID, model: p.model, day: day}
		if seen[key] || p.model == "" {
			continue
		}
		seen[key] = true
		exists, err := billingTaskExistsTx(ctx, tx, p.accountID, p.model, day)
		if err != nil {
			return err
		}
		if exists {
			continue
		}
		if _, err := tx.ExecContext(ctx, `
			INSERT INTO billing_tasks(account_id, model, day, page, page_size, total, next_at, active_until, account_epoch)
			VALUES(?,?,?,1,COALESCE((SELECT page_size FROM billing_options WHERE account_id=?),?),-1,?,?,
			       COALESCE((SELECT management_epoch FROM accounts WHERE id=?),0))
			ON CONFLICT(account_id, model, day) DO NOTHING`,
			p.accountID, p.model, day, p.accountID, domain.DefaultBillingPageSize,
			nowText, probeActiveUntil, p.accountID); err != nil {
			return wrap("insert billing task for probe model spelling", err)
		}
	}

	if _, err := tx.ExecContext(ctx,
		`INSERT INTO schema_migrations(name, applied_at) VALUES(?, ?)`,
		billingQuerySpellingTasksMigration, nowString()); err != nil {
		return wrap("record billing query spelling migration", err)
	}
	return nil
}

// billingTaskExistsTx 判断 (account, model, day) 任务是否已存在（model 精确匹配，区分大小写）。
func billingTaskExistsTx(ctx context.Context, tx *sql.Tx, accountID int64, model, day string) (bool, error) {
	var one int
	err := tx.QueryRowContext(ctx,
		`SELECT 1 FROM billing_tasks WHERE account_id=? AND model=? AND day=?`,
		accountID, model, day).Scan(&one)
	if errors.Is(err, sql.ErrNoRows) {
		return false, nil
	}
	if err != nil {
		return false, wrap("check billing task spelling target", err)
	}
	return true, nil
}
