package persistence

import (
	"context"
	"database/sql"
	"errors"
	"sort"
	"strings"
	"time"

	"modelharbor/internal/domain"
)

// 账号日任务（billing_day_tasks）：FR-BILL-003 / DEC-061。
//
// v5 把扫描范围从 (账号, 模型, 业务日) 改为 (账号, 业务日)，请求上游 usage 时不带 model。
// 任务是否被调度由“仍待回写 / 仍未回写探测”驱动，不再仅凭 active_until 继续空转。

const billingDayTaskSelect = `SELECT t.account_id, s.id, COALESCE(s.base_url,''), t.day,
	t.page, t.page_size, t.total, t.head_time, t.head_id, t.scan_count, t.next_at, t.last_at,
	t.last_error, t.checkpoint_time, t.checkpoint_id, t.checkpoint_hit, t.approximate,
	t.cursor_version, t.active_until, t.account_epoch, t.tail_time, t.tail_id, t.lookback, t.no_progress_reads,
	t.checkpoint_missing_reads
FROM billing_day_tasks t
JOIN accounts a ON a.id = t.account_id
JOIN sites s ON s.id = a.site_id`

func scanBillingDayTask(row rowScanner) (BillingTask, error) {
	var t BillingTask
	var baseURL, headTime, tailTime, nextAt, lastAt, checkpointTime, activeUntil string
	if err := row.Scan(&t.AccountID, &t.SiteID, &baseURL, &t.Day,
		&t.Page, &t.PageSize, &t.Total, &headTime, &t.HeadID, &t.ScanCount, &nextAt, &lastAt,
		&t.LastError, &checkpointTime, &t.CheckpointID, &t.CheckpointHit, &t.Approximate,
		&t.CursorVersion, &activeUntil, &t.AccountEpoch, &tailTime, &t.TailID, &t.Lookback, &t.NoProgressReads,
		&t.CheckpointMissingReads); err != nil {
		return t, err
	}
	t.Model = ""
	t.AccountDay = true
	t.BaseURL = baseURL
	t.Origin = originOf(baseURL)
	t.HeadTime = parseBillingTime(headTime)
	t.TailTime = parseBillingTime(tailTime)
	t.NextAt = parseBillingTime(nextAt)
	t.LastAt = parseBillingTime(lastAt)
	t.CheckpointTime = parseBillingTime(checkpointTime)
	t.ActiveUntil = parseBillingTime(activeUntil)
	return t, nil
}

// ensureBillingDayTaskTx 建/续一个账号日任务（FR-BILL-003）。
//
//   - 新任务从 page=1、无检查点基线开始，按账号页大小选项初始化；
//   - 同代次已存在：空闲任务（page=1 且 head_id=0）在新 pending 到来时提前 next_at 唤醒，
//     进行中的轮次不打断；active_until 只延长、不缩短；
//   - 管理代次变化：重置游标到新代次基线，避免旧身份进度污染新代次。
func ensureBillingDayTaskTx(ctx context.Context, tx *sql.Tx, accountID int64, day string,
	firstReadAt, activeUntil time.Time) error {
	if accountID <= 0 || day == "" {
		return nil
	}
	if _, err := tx.ExecContext(ctx, `
		INSERT INTO billing_day_tasks(account_id, day, page, page_size, total, next_at, active_until, account_epoch)
		VALUES(?,?,1,COALESCE((SELECT page_size FROM billing_options WHERE account_id=?),?),-1,?,?,
		       COALESCE((SELECT management_epoch FROM accounts WHERE id=?),0))
		ON CONFLICT(account_id, day) DO UPDATE SET
			active_until=MAX(billing_day_tasks.active_until, excluded.active_until),
			page=CASE WHEN billing_day_tasks.account_epoch<>excluded.account_epoch THEN 1 ELSE billing_day_tasks.page END,
			total=CASE WHEN billing_day_tasks.account_epoch<>excluded.account_epoch THEN -1 ELSE billing_day_tasks.total END,
			head_time=CASE WHEN billing_day_tasks.account_epoch<>excluded.account_epoch THEN '' ELSE billing_day_tasks.head_time END,
			head_id=CASE WHEN billing_day_tasks.account_epoch<>excluded.account_epoch THEN 0 ELSE billing_day_tasks.head_id END,
			scan_count=CASE WHEN billing_day_tasks.account_epoch<>excluded.account_epoch THEN 0 ELSE billing_day_tasks.scan_count END,
			tail_time=CASE WHEN billing_day_tasks.account_epoch<>excluded.account_epoch THEN '' ELSE billing_day_tasks.tail_time END,
			tail_id=CASE WHEN billing_day_tasks.account_epoch<>excluded.account_epoch THEN 0 ELSE billing_day_tasks.tail_id END,
			lookback=CASE WHEN billing_day_tasks.account_epoch<>excluded.account_epoch THEN 0 ELSE billing_day_tasks.lookback END,
			no_progress_reads=CASE WHEN billing_day_tasks.account_epoch<>excluded.account_epoch THEN 0 ELSE billing_day_tasks.no_progress_reads END,
			checkpoint_missing_reads=CASE WHEN billing_day_tasks.account_epoch<>excluded.account_epoch THEN 0 ELSE billing_day_tasks.checkpoint_missing_reads END,
			last_error=CASE WHEN billing_day_tasks.account_epoch<>excluded.account_epoch THEN '' ELSE billing_day_tasks.last_error END,
			checkpoint_time=CASE WHEN billing_day_tasks.account_epoch<>excluded.account_epoch THEN '' ELSE billing_day_tasks.checkpoint_time END,
			checkpoint_id=CASE WHEN billing_day_tasks.account_epoch<>excluded.account_epoch THEN 0 ELSE billing_day_tasks.checkpoint_id END,
			checkpoint_hit=CASE WHEN billing_day_tasks.account_epoch<>excluded.account_epoch THEN 0 ELSE billing_day_tasks.checkpoint_hit END,
			approximate=CASE WHEN billing_day_tasks.account_epoch<>excluded.account_epoch THEN 0 ELSE billing_day_tasks.approximate END,
			next_at=CASE
				WHEN billing_day_tasks.account_epoch<>excluded.account_epoch THEN excluded.next_at
				WHEN billing_day_tasks.page<=1 AND billing_day_tasks.head_id=0 THEN
					CASE WHEN billing_day_tasks.next_at='' THEN excluded.next_at
					     ELSE MIN(billing_day_tasks.next_at, excluded.next_at) END
				ELSE billing_day_tasks.next_at END,
			cursor_version=CASE WHEN billing_day_tasks.account_epoch<>excluded.account_epoch
				THEN billing_day_tasks.cursor_version+1 ELSE billing_day_tasks.cursor_version END,
			account_epoch=excluded.account_epoch`,
		accountID, day, accountID, domain.DefaultBillingPageSize,
		billingTime(firstReadAt), billingTime(activeUntil), accountID); err != nil {
		return wrap("ensure billing day task", err)
	}
	return nil
}

// GetBillingDayTask 读取一个账号日任务的最新游标。
func (s *Store) GetBillingDayTask(ctx context.Context, accountID int64, day string) (BillingTask, error) {
	row := s.db.QueryRowContext(ctx, billingDayTaskSelect+`
		WHERE t.account_id = ? AND t.day = ?`, accountID, day)
	task, err := scanBillingDayTask(row)
	if err != nil {
		if errors.Is(err, sql.ErrNoRows) {
			return task, ErrNotFound
		}
		return task, wrap("get billing day task", err)
	}
	return task, nil
}

type billingDayKey struct {
	accountID int64
	day       string
}

type billingDayWork struct {
	pending int
	oldest  string
	probes  int
}

// FR-BILL-003：先按实际业务日批量聚合，再截取名额。按账号粗筛后 LIMIT 会让旧空日
// 永久挡住有探测的日期。跨日 pending 同时唤醒两天，同日只计一次。
func (s *Store) billingDayWorkload(ctx context.Context, now time.Time) (map[billingDayKey]billingDayWork, error) {
	return billingDayWorkloadQuery(ctx, s.db, now)
}

func billingDayWorkloadQuery(ctx context.Context, db interface {
	QueryContext(context.Context, string, ...any) (*sql.Rows, error)
}, now time.Time) (map[billingDayKey]billingDayWork, error) {
	work := make(map[billingDayKey]billingDayWork)
	rows, err := db.QueryContext(ctx, `SELECT account_id, day, finished_day, COUNT(*), MIN(queued_at)
		FROM billing_pending WHERE status='pending' GROUP BY account_id, day, finished_day`)
	if err != nil {
		return nil, wrap("list pending billing days", err)
	}
	defer rows.Close()
	for rows.Next() {
		var id int64
		var day, finished, oldest string
		var count int
		if err := rows.Scan(&id, &day, &finished, &count, &oldest); err != nil {
			return nil, wrap("scan pending billing days", err)
		}
		for i, d := range [...]string{day, finished} {
			if d == "" || (i == 1 && finished == day) {
				continue
			}
			key := billingDayKey{id, d}
			w := work[key]
			if w.pending == 0 || oldest < w.oldest {
				w.oldest = oldest
			}
			w.pending += count
			work[key] = w
		}
	}
	if err := rows.Err(); err != nil {
		return nil, wrap("iterate pending billing days", err)
	}
	probes, err := db.QueryContext(ctx, `SELECT account_id, at FROM model_pool_probe_events
		WHERE cost_source='' AND external_id<>'' AND at>=?`, billingTime(now.Add(-billingWindow)))
	if err != nil {
		return nil, wrap("list probe billing days", err)
	}
	defer probes.Close()
	for probes.Next() {
		var id int64
		var at string
		if err := probes.Scan(&id, &at); err != nil {
			return nil, wrap("scan probe billing days", err)
		}
		key := billingDayKey{id, billingDay(parseBillingTime(at))}
		w := work[key]
		w.probes++
		work[key] = w
	}
	return work, wrap("iterate probe billing days", probes.Err())
}

// DueBillingDayTasksFair 优先可服务任务；久未服务的账号日轮转，余下按待回写年龄、积压数排序。
func (s *Store) DueBillingDayTasksFair(ctx context.Context, now time.Time, limit int) ([]BillingTask, error) {
	if limit <= 0 || limit > 100 {
		limit = 30
	}
	work, err := s.billingDayWorkload(ctx, now)
	if err != nil || len(work) == 0 {
		return nil, err
	}
	blocked, err := s.billingBlockedScopes(ctx, now)
	if err != nil {
		return nil, err
	}
	rows, err := s.db.QueryContext(ctx, billingDayTaskSelect+`
		WHERE t.next_at<>'' AND t.next_at<=? AND s.platform='sub2api' AND s.enabled=1 AND a.enabled=1`, billingTime(now))
	if err != nil {
		return nil, wrap("due billing day tasks fair", err)
	}
	defer rows.Close()
	tasks := make([]BillingTask, 0, limit)
	load := func(t BillingTask) billingDayWork { return work[billingDayKey{t.AccountID, t.Day}] }
	for rows.Next() {
		task, err := scanBillingDayTask(rows)
		if err != nil {
			return nil, wrap("scan billing day task fair", err)
		}
		if w := load(task); w.pending > 0 || w.probes > 0 {
			tasks = append(tasks, task)
		}
	}
	if err := rows.Err(); err != nil {
		return nil, wrap("iterate billing day tasks fair", err)
	}
	held := func(t BillingTask) bool {
		return blocked[billingAccountScope(t.AccountID)] || blocked[billingOriginScope(t.Origin)]
	}
	cutoff := now.Add(-time.Minute)
	sort.Slice(tasks, func(i, j int) bool {
		a, b := tasks[i], tasks[j]
		if held(a) != held(b) {
			return !held(a)
		}
		coldA, coldB := !a.LastAt.After(cutoff), !b.LastAt.After(cutoff)
		if coldA != coldB {
			return coldA
		}
		if coldA && !a.LastAt.Equal(b.LastAt) {
			return a.LastAt.Before(b.LastAt)
		}
		x, y := load(a), load(b)
		if (x.pending > 0) != (y.pending > 0) {
			return x.pending > 0
		}
		if x.oldest != y.oldest {
			return x.oldest < y.oldest
		}
		if x.pending != y.pending {
			return x.pending > y.pending
		}
		if !a.NextAt.Equal(b.NextAt) {
			return a.NextAt.Before(b.NextAt)
		}
		if !a.LastAt.Equal(b.LastAt) {
			return a.LastAt.Before(b.LastAt)
		}
		if a.AccountID != b.AccountID {
			return a.AccountID < b.AccountID
		}
		return a.Day < b.Day
	})
	return tasks[:min(len(tasks), limit)], nil
}

// BillingDayOutstanding 返回某账号业务日仍有待回写 pending 数与未回写探测数。
// 探测事件的业务日按当前业务时区在 Go 侧判定（与播种/调度同一口径）。
func (s *Store) BillingDayOutstanding(ctx context.Context, accountID int64, day string, since time.Time) (pending, probes int, err error) {
	if err := s.db.QueryRowContext(ctx, `
		SELECT COUNT(*) FROM billing_pending
		WHERE account_id=? AND status='pending' AND (day=? OR finished_day=?)`,
		accountID, day, day).Scan(&pending); err != nil {
		return 0, 0, wrap("count billing day pending", err)
	}
	cutoff := billingTime(since)
	rows, err := s.db.QueryContext(ctx, `
		SELECT at FROM model_pool_probe_events
		WHERE account_id=? AND cost_source='' AND external_id<>'' AND at >= ?`, accountID, cutoff)
	if err != nil {
		return 0, 0, wrap("list billing day probe backlog", err)
	}
	defer rows.Close()
	for rows.Next() {
		var at string
		if err := rows.Scan(&at); err != nil {
			return 0, 0, wrap("scan billing day probe backlog", err)
		}
		if billingDay(parseBillingTime(at)) == day {
			probes++
		}
	}
	if err := rows.Err(); err != nil {
		return 0, 0, wrap("iterate billing day probe backlog", err)
	}
	return pending, probes, nil
}

// billingDayOutstandingTx 是事务内版本：统计该账号日 pending（开始日/结束日）与
// 未回写探测事件（业务日按 Go 当前业务时区换算）。用于分页提交同事务决定是否暂停轮次。
func billingDayOutstandingTx(ctx context.Context, tx *sql.Tx, accountID int64, day string, now time.Time) (pending, probes int, err error) {
	window, err := billingDayWindowTx(ctx, tx, accountID, day, now)
	return window.pending, window.probes, err
}

// BillingHeadProbeTargets 返回某账号日最近入队（queued_at >= since）的待回写行入队时间，
// 按最早优先排序。头部探测用 queued_at（播种时刻）而不是 started_at，避免长请求把
// 探测窗口拉得过大（DEC-061）。
func (s *Store) BillingHeadProbeTargets(ctx context.Context, accountID int64, day string, since time.Time) ([]time.Time, error) {
	rows, err := s.db.QueryContext(ctx, `
		SELECT queued_at FROM billing_pending
		WHERE account_id=? AND status='pending' AND (day=? OR finished_day=?)
		  AND queued_at<>'' AND queued_at >= ?
		ORDER BY queued_at, request_id, sequence`,
		accountID, day, day, billingTime(since))
	if err != nil {
		return nil, wrap("list billing head targets", err)
	}
	defer rows.Close()
	out := make([]time.Time, 0)
	for rows.Next() {
		var raw string
		if err := rows.Scan(&raw); err != nil {
			return nil, wrap("scan billing head target", err)
		}
		if at := parseBillingTime(raw); !at.IsZero() {
			out = append(out, at)
		}
	}
	return out, wrap("iterate billing head targets", rows.Err())
}

// MarkBillingDayRead 仅给发起读取的账号代次与游标记录心跳。迟到的头部页不得覆盖换绑、人工修复。
func (s *Store) MarkBillingDayRead(ctx context.Context, task BillingTask, now time.Time, exhausted bool) error {
	_, err := s.db.ExecContext(ctx, `
		UPDATE billing_day_tasks SET last_at=?, last_error=CASE WHEN ? THEN ? ELSE last_error END
		WHERE account_id=? AND day=? AND account_epoch=? AND cursor_version=?`,
		billingTime(now), exhausted, domain.BillingErrorHeadWindowExhausted, task.AccountID, task.Day, task.AccountEpoch, task.CursorVersion)
	return wrap("mark billing day read", err)
}

// PauseBillingDayTaskRound 在账号日任务仍有未完成轮次（page>1 或 head_id<>0）但
// 待回写/未回写探测已清零时，把本轮游标重置为 page=1 基线并休眠（DEC-061）：
// 保留 checkpoint/scan_count，下一轮从最新页重新开始，避免新 pending 到来后从
// 旧页中间恢复而漏掉页首新行；pending 清零本身不删除任务，新 pending 会再次唤醒。
func (s *Store) PauseBillingDayTaskRound(ctx context.Context, task BillingTask, now time.Time) error {
	if !task.AccountDay || (task.Page <= 1 && task.HeadID == 0) {
		return nil
	}
	tx, err := s.db.BeginTx(ctx, nil)
	if err != nil {
		return wrap("begin pause billing day", err)
	}
	defer tx.Rollback()
	// worker 初查与暂停之间可能已有新播种；不能把刚唤醒的任务写成 next_at=''。
	pending, probes, err := billingDayOutstandingTx(ctx, tx, task.AccountID, task.Day, now)
	if err != nil || pending != 0 || probes != 0 {
		return err
	}
	_, err = tx.ExecContext(ctx, `
		UPDATE billing_day_tasks SET page=1, total=-1,
			head_time='', head_id=0, tail_time='', tail_id=0, lookback=0,
			no_progress_reads=0, checkpoint_missing_reads=0, checkpoint_hit=0, approximate=0,
			next_at='', last_at=?, last_error='', cursor_version=cursor_version+1
		WHERE account_id=? AND day=? AND cursor_version=? AND account_epoch=? AND (page>1 OR head_id<>0)`,
		billingTime(now), task.AccountID, task.Day, task.CursorVersion, task.AccountEpoch)
	if err != nil {
		return wrap("pause billing day task round", err)
	}
	return wrap("commit pause billing day", tx.Commit())
}

// DueBillingDaySafetyTasks 选出当前业务日可做低频 page 1 安全探测的空闲账号日任务
// （FR-BILL-003 / DEC-061）：page=1、head_id=0、active_until 仍在活动窗口、无当前日
// pending，且最近一次读取早于 since。探测事件的业务日由调用方按 BillingDayOutstanding
// 再过滤（本查询只做候选粗筛）。只读，不扣预算、不联网。
func (s *Store) DueBillingDaySafetyTasks(ctx context.Context, now, since time.Time, dayClosingGrace time.Duration, limit int) ([]BillingTask, error) {
	if limit <= 0 || limit > 100 {
		limit = 30
	}
	today := billingDay(now)
	dayClause := `t.day = ?`
	dayArgs := []any{today}
	if dayClosingGrace > 0 {
		loc := currentBillingLocation()
		local := now.In(loc)
		startOfDay := time.Date(local.Year(), local.Month(), local.Day(), 0, 0, 0, 0, loc)
		if now.Before(startOfDay.Add(dayClosingGrace)) {
			previous := billingDay(startOfDay.Add(-time.Second))
			dayClause = `t.day IN (?, ?)`
			dayArgs = []any{today, previous}
		}
	}
	work, err := s.billingDayWorkload(ctx, now)
	if err != nil {
		return nil, err
	}
	blocked, err := s.billingBlockedScopes(ctx, now)
	if err != nil {
		return nil, err
	}
	args := append(dayArgs, billingTime(now), billingTime(since))
	rows, err := s.db.QueryContext(ctx, billingDayTaskSelect+`
		WHERE `+dayClause+` AND t.page = 1 AND t.head_id = 0
		  AND t.active_until > ?
		  AND (t.last_at = '' OR t.last_at < ?)
		  AND s.platform = 'sub2api' AND s.enabled = 1 AND a.enabled = 1
		ORDER BY t.last_at, t.account_id, t.day`,
		args...)
	if err != nil {
		return nil, wrap("due billing day safety tasks", err)
	}
	defer rows.Close()
	out := make([]BillingTask, 0, limit)
	for rows.Next() {
		task, err := scanBillingDayTask(rows)
		if err != nil {
			return nil, wrap("scan billing day safety task", err)
		}
		if _, busy := work[billingDayKey{task.AccountID, task.Day}]; busy || blocked[billingAccountScope(task.AccountID)] || blocked[billingOriginScope(task.Origin)] {
			continue
		}
		out = append(out, task)
		if len(out) == limit {
			break
		}
	}
	return out, wrap("iterate billing day safety tasks", rows.Err())
}

// BillingHeadOutcome 是一次头部页只匹配提交的结果（不改游标）。
type BillingHeadOutcome struct {
	Task         BillingTask
	Cached       int
	Matched      []BillingMatch
	ProbeMatched []ProbeBillingMatch
}

// ApplyBillingHeadPage 把一页账号级 usage 写入账号账本缓存并精确匹配，但不改任务游标
// （FR-BILL-003 / DEC-061）。它只接受行级有效记录；页几何由调用方按头部窗口读取策略处理。
// 与深扫共用 billing_ledger / billing_matches，重复行幂等：缓存主键冲突更新，
// 已匹配行不再写入匹配；匹配成功仍删除账本行并重置门失败计数。
func (s *Store) ApplyBillingHeadPage(ctx context.Context, t BillingTask, records []domain.Sub2APIUsageRecord,
	now time.Time) (BillingHeadOutcome, error) {

	out := BillingHeadOutcome{Task: t}
	if !t.AccountDay || t.AccountID <= 0 || t.Day == "" {
		return out, errors.New("billing head page requires account-day task")
	}
	type positioned struct {
		rec domain.Sub2APIUsageRecord
		pos BillingPosition
	}
	items := make([]positioned, 0, len(records))
	seen := make(map[int64]struct{}, len(records))
	for i, rec := range records {
		if rec.ID <= 0 {
			return out, wrap("billing head page", ErrBillingInvalidPage)
		}
		at, err := time.Parse(time.RFC3339Nano, strings.TrimSpace(rec.CreatedAt))
		if err != nil || at.Year() < 2000 || at.Year() > 2200 {
			return out, wrap("billing head page", ErrBillingInvalidPage)
		}
		model := strings.ToLower(strings.TrimSpace(rec.Model))
		if model == "" || len([]rune(model)) > 200 {
			return out, wrap("billing head page", ErrBillingInvalidPage)
		}
		if billingDay(at) != t.Day {
			return out, wrap("billing head page", ErrBillingInvalidPage)
		}
		if _, dup := seen[rec.ID]; dup {
			return out, wrap("billing head page", ErrBillingInvalidPage)
		}
		seen[rec.ID] = struct{}{}
		pos := BillingPosition{At: at.UTC(), ID: rec.ID}
		if i > 0 && !pos.before(items[i-1].pos) {
			return out, wrap("billing head page", ErrBillingInvalidPage)
		}
		rec.Model = model
		items = append(items, positioned{rec: rec, pos: pos})
	}

	tx, err := s.db.BeginTx(ctx, nil)
	if err != nil {
		return out, wrap("begin billing head page", err)
	}
	defer tx.Rollback()
	if err := checkBillingEpoch(ctx, tx, t); err != nil {
		return out, err
	}
	if err := pruneBillingLedgerTx(ctx, tx, now); err != nil {
		return out, err
	}
	for _, item := range items {
		if err := cacheBillingRecordTx(ctx, tx, t.AccountID, item.rec, item.pos, now); err != nil {
			return out, err
		}
		out.Cached++
	}
	matched, err := matchBillingCacheTx(ctx, tx, now)
	if err != nil {
		return out, err
	}
	probeMatched, err := matchProbeBillingTx(ctx, tx, now)
	if err != nil {
		return out, err
	}
	if _, err := tx.ExecContext(ctx, `UPDATE billing_gates SET failures=0, last_error='' WHERE scope IN (?,?)`,
		billingOriginScope(t.Origin), billingAccountScope(t.AccountID)); err != nil {
		return out, wrap("reset billing head gate failures", err)
	}
	if err := tx.Commit(); err != nil {
		return out, wrap("commit billing head page", err)
	}
	out.Matched = matched
	out.ProbeMatched = probeMatched
	return out, nil
}
