package persistence

import (
	"context"
	"time"
)

// billingDueFairQuery 是公平到期任务查询（FR-BILL-003/005）。
//
// 过滤条件与 DueBillingTasks 保持一致：next_at 已到、仍活跃（活动窗口内 / 进行中一轮 /
// 该范围仍有 pending 行，含前一业务日）、启用中的 sub2api 账号与站点。
//
// 排序分三层：
//  1. t.next_at 升序——真实到期时间先到先服务；不再把 page>1 / head_id<>0 的在途任务
//     无条件排到空闲任务之前，刚读过被排到 now+2s 的任务不会插队到逾期数分钟的任务前。
//  2. 账号级 last_served_at 升序——同一账号所有任务里最晚的一次读取时间（MAX(last_at)，
//     从未读过为空串，排最前）。next_at 相同的账号因此按“最久没有被服务”轮转，避免
//     多作用域账号仅凭 account_id 较小就长期占满候选。
//  3. t.last_at 升序——同账号内优先最久未读过的任务；最后以主键 (account_id, model, day)
//     稳定排序，重复查询得到同一顺序。
const billingDueFairQuery = `
WITH eligible AS (
	SELECT t.account_id, t.model, t.day, t.next_at, t.last_at
	FROM billing_tasks t
	JOIN accounts a ON a.id = t.account_id
	JOIN sites s ON s.id = a.site_id
	WHERE t.next_at <> '' AND t.next_at <= ?
	  AND s.platform = 'sub2api' AND s.enabled = 1 AND a.enabled = 1
	  AND (t.active_until > ? OR t.page > 1 OR t.head_id <> 0 OR EXISTS(
		SELECT 1 FROM billing_pending p
		-- 任务 model 保留上游原始拼写，pending.model 仍是规范小写；按小写归一判断该范围
		-- 是否仍有待补账行，避免大写拼写任务因大小写不相等被误判为无 pending。
		WHERE p.account_id = t.account_id AND LOWER(p.model) = LOWER(t.model) AND p.status = 'pending'
		  AND (p.day = t.day OR p.day = date(t.day, '-1 day'))))
),
account_served AS (
	SELECT account_id, MAX(last_at) AS last_served_at
	FROM billing_tasks
	GROUP BY account_id
),
ranked AS (
	SELECT e.account_id, e.model, e.day, e.next_at, e.last_at,
	       COALESCE(sv.last_served_at, '') AS last_served_at
	FROM eligible e
	LEFT JOIN account_served sv ON sv.account_id = e.account_id
)
` + billingTaskSelect + `
JOIN ranked r ON r.account_id = t.account_id AND r.model = t.model AND r.day = t.day
ORDER BY r.next_at, r.last_served_at, r.last_at, r.account_id, r.model, r.day`

// DueBillingTasksFair 选出公平排序后的到期任务（≤limit，默认 30），供 billing worker 使用
// （FR-BILL-003/005）。旧的 DueBillingTasks 保留原排序语义以兼容既有测试与只读调用方。
//
// 与 DueBillingTasks 的差异：
//   - 不再无条件优先“进行中的一轮”（page>1 / head_id<>0）：所有真正到期的任务按 next_at
//     先到先服务。刚读过并被排到 now+2s 的在途任务，不会插队到 next_at 已逾期数分钟的
//     空闲任务之前；在途任务仍在到期后被选中并续跑。
//   - next_at 相同时按账号轮转：先选最久没有读过任何任务的账号（账号级 MAX(last_at)，
//     从未读过为空串最优先），同账号内优先最久未读过的任务（任务级 last_at），最后按
//     (account_id, model, day) 稳定排序。多作用域账号因此不会凭较小的 account_id 长期
//     挤占同一到期时间的其它账号。
//   - 选中前读取 billing_gates（与 ReserveBillingRead 同口径：paused、cooldown、门 next_at
//     未到）：此刻门关闭的账号/同源任务不能推进，排到候选末尾；名额有余时仍会返回它们，
//     保持 worker 原先对门挡住任务的 billing.page_waiting 记录与预算等待行为不变。
//
// 过滤条件与 DueBillingTasks 一致（活跃窗口/进行中一轮/仍有 pending 行、启用中的 sub2api
// 账号与站点、next_at<=now、limit∈(0,100] 否则默认 30）。本方法只读，不扣预算、不联网、
// 不改游标；返回顺序对给定数据库状态与 now 稳定可复现。
func (s *Store) DueBillingTasksFair(ctx context.Context, now time.Time, limit int) ([]BillingTask, error) {
	if limit <= 0 || limit > 100 {
		limit = 30
	}
	nowText := billingTime(now)

	// 门状态用与 ReserveBillingRead 完全相同的判定（parseBillingTime 后比较），不受
	// 字符串格式细节影响；账单门数量很少（按账号/同源），一次读入即可。
	blocked, err := s.billingBlockedScopes(ctx, now)
	if err != nil {
		return nil, err
	}

	rows, err := s.db.QueryContext(ctx, billingDueFairQuery, nowText, nowText)
	if err != nil {
		return nil, wrap("due billing tasks fair", err)
	}
	defer rows.Close()

	// open 按公平顺序收集可服务任务；held 收集此刻被门挡住的任务（同样保持公平顺序）。
	// 一旦 open 已有 limit 个就可以停止扫描：held 任务本来也不会进入前 limit 名。
	open := make([]BillingTask, 0, limit)
	held := make([]BillingTask, 0, limit)
	for rows.Next() {
		task, err := scanBillingTask(rows)
		if err != nil {
			return nil, wrap("scan billing task fair", err)
		}
		if blocked[billingAccountScope(task.AccountID)] || blocked[billingOriginScope(task.Origin)] {
			if len(held) < limit {
				held = append(held, task)
			}
			continue
		}
		open = append(open, task)
		if len(open) == limit {
			break
		}
	}
	if err := rows.Err(); err != nil {
		return nil, wrap("iterate billing tasks fair", err)
	}

	out := open
	if room := limit - len(out); room > 0 && len(held) > 0 {
		if len(held) > room {
			held = held[:room]
		}
		out = append(out, held...)
	}
	return out, nil
}

// billingBlockedScopes 返回此刻处于生效状态（paused / cooldown / next_at 晚于 now）的账单门
// scope 集合；判定顺序与 ReserveBillingRead 的 gate 检查一致（FR-BILL-003/007）。
func (s *Store) billingBlockedScopes(ctx context.Context, now time.Time) (map[string]bool, error) {
	rows, err := s.db.QueryContext(ctx, `SELECT scope, next_at, cooldown, paused FROM billing_gates`)
	if err != nil {
		return nil, wrap("load billing gates", err)
	}
	defer rows.Close()
	blocked := make(map[string]bool)
	for rows.Next() {
		var scope, nextAt, cooldown string
		var paused int
		if err := rows.Scan(&scope, &nextAt, &cooldown, &paused); err != nil {
			return nil, wrap("scan billing gate", err)
		}
		if paused != 0 || parseBillingTime(nextAt).After(now) || parseBillingTime(cooldown).After(now) {
			blocked[scope] = true
		}
	}
	return blocked, wrap("iterate billing gates", rows.Err())
}
