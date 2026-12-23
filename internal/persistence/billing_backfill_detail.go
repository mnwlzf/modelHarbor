package persistence

import (
	"context"
	"sort"
	"strings"
	"time"

	"modelharbor/internal/domain"
)

// FR-BILL-038：日志回填明细页的只读聚合（GET /api/v1/admin/billing/backfill-detail）。
//
// 复用 BillingOverview 的队列/账本/耗时遥测聚合，再只读查询 billing_tasks 的游标列与
// billing_read_telemetry 最近 24 小时的读取事件；不查上游、不写 billing_reads /
// billing_tasks / billing_ledger，也不改变任何金额口径。

// billingBackfillReadLimit 是固定返回的最近读取事件上限（最新在前）。
const billingBackfillReadLimit = 200

// billingBackfillScopeKey 是作用域与窗口读取计数的匹配键。
// Model 使用任务的原始拼写（与 billing_tasks.model 一致，FR-BILL-046）：同账号同日的
// 大小写变体是两条独立任务，读取计数必须分别归属，不能按展示名合并。
type billingBackfillScopeKey struct {
	AccountID int64
	Model     string
	Day       string
}

// buildBillingBackfillScopes 把任务行投影为回填明细的游标作用域。
// 排序与 buildBillingScopes 保持一致：正在扫描的（page>1 或有 head）优先，
// 其次 day DESC、model、account 升序。reads 是该 (账号, 原始拼写模型, 业务日)
// 在完整 24 小时窗口内的遥测条数。
func buildBillingBackfillScopes(tasks []reportBillingTaskRow, accounts map[int64]reportAccountRow,
	gates map[int64]*reportAccountGate, reads map[billingBackfillScopeKey]int,
	loc *time.Location) []domain.BillingBackfillScope {

	loc = reportLocation(loc)
	type item struct {
		scope    domain.BillingBackfillScope
		scanning bool
	}
	items := make([]item, 0, len(tasks))
	for _, t := range tasks {
		scope := domain.BillingBackfillScope{
			TaskModel: t.rawModel,
			BillingScope: domain.BillingScope{
				AccountID:   t.accountID,
				Model:       strings.ToLower(strings.TrimSpace(t.model)),
				Day:         t.day,
				Page:        t.page,
				PageSize:    t.pageSize,
				Total:       t.total,
				ScanCount:   t.scanCount,
				NextAt:      reportTimePtr(t.nextAt, loc),
				LastAt:      reportTimePtr(t.lastAt, loc),
				LastError:   t.lastError,
				Approximate: t.approximate,
				Lookback:    t.lookback,
				// FR-BILL-037/038 / FR-BILL-046: the detail page consumes the same
				// no-progress/stalled projection as /billing-sync; leaving these at their
				// zero values would hide a stalled task from the repair view.
				NoProgressReads: t.noProgress,
				Stalled:         t.noProgress >= domain.BillingStalledNoProgressReads,
			},
			HeadTime:       reportTimePtr(t.headTime, loc),
			HeadID:         t.headID,
			TailTime:       reportTimePtr(t.tailTime, loc),
			TailID:         t.tailID,
			Lookback:       t.lookback,
			CheckpointTime: reportTimePtr(t.checkpointTime, loc),
			CheckpointID:   t.checkpointID,
			CheckpointHit:  t.checkpointHit,
			CursorVersion:  t.cursorVersion,
			ActiveUntil:    reportTimePtr(t.activeUntil, loc),
		}
		if acct, ok := accounts[t.accountID]; ok {
			scope.AccountName = acct.Name
			scope.SiteID = acct.SiteID
			scope.SiteName = acct.SiteName
		}
		if g := gates[t.accountID]; g != nil {
			scope.Paused = g.Paused
			scope.PausedReason = g.PausedReason
			scope.CooldownUntil = g.CooldownUntil
		}
		scope.ReadsInWindow = reads[billingBackfillScopeKey{AccountID: t.accountID, Model: t.rawModel, Day: t.day}]
		items = append(items, item{scope: scope, scanning: t.page > 1 || t.headID > 0})
	}
	sort.SliceStable(items, func(i, j int) bool {
		a, b := items[i], items[j]
		if a.scanning != b.scanning {
			return a.scanning
		}
		if a.scope.Day != b.scope.Day {
			return a.scope.Day > b.scope.Day
		}
		if a.scope.Model != b.scope.Model {
			return a.scope.Model < b.scope.Model
		}
		return a.scope.AccountID < b.scope.AccountID
	})
	out := make([]domain.BillingBackfillScope, 0, len(items))
	for _, it := range items {
		out = append(out, it.scope)
	}
	return out
}

// BillingBackfillDetail 组装回填明细页的只读响应（FR-BILL-038 / FR-UI-031）。
//
//   - 以 BillingOverview 为基（enabled/freshness/generatedAt/pendingByModel/ledger/readTelemetry）；
//   - scopes 在 BillingScope 之上补 billing_tasks 的游标列与 readsInWindow；
//   - reads 是最近 24 小时的页读取遥测（committed + failed），最新在前，固定最多 200 条；
//   - legacy 遥测行的 next_page<=0 → nextPage=null，空时间 → null，不伪造数据。
func (s *Store) BillingBackfillDetail(ctx context.Context, now time.Time, loc *time.Location,
	enabled bool) (domain.BillingBackfillDetail, error) {

	loc = reportLocation(loc)
	out := domain.BillingBackfillDetail{
		Scopes: []domain.BillingBackfillScope{},
		Reads:  []domain.BillingBackfillRead{},
	}
	overview, err := s.BillingOverview(ctx, now, loc, enabled)
	if err != nil {
		return out, err
	}
	out.Enabled = overview.Enabled
	out.Freshness = overview.Freshness
	out.GeneratedAt = overview.GeneratedAt
	out.PendingByModel = overview.PendingByModel
	out.Ledger = overview.Ledger
	out.ReadTelemetry = overview.ReadTelemetry

	resolver, err := s.ModelNameResolver(ctx)
	if err != nil {
		return out, err
	}
	accounts, err := s.reportBillingAccounts(ctx)
	if err != nil {
		return out, err
	}
	byID := make(map[int64]reportAccountRow, len(accounts))
	for _, a := range accounts {
		byID[a.ID] = a
	}
	gates, err := s.reportAccountGates(ctx, accounts, loc)
	if err != nil {
		return out, err
	}
	tasks, err := s.reportBillingTasks(ctx, 0)
	if err != nil {
		return out, err
	}
	if err := s.canonicalizeBillingTasks(ctx, tasks); err != nil {
		return out, err
	}

	// 与 BillingOverview 的遥测窗口保持同一口径：滚动 24 小时（at >= now-24h）。
	since := billingTime(now.Add(-billingOverviewWindow * time.Hour))

	// readsInWindow：完整 24 小时窗口内按 (账号, 原始拼写模型, 业务日) 计数，不受 200 条上限影响。
	counts := make(map[billingBackfillScopeKey]int)
	crows, err := s.db.QueryContext(ctx, `
		SELECT account_id, model, day, COUNT(*) FROM billing_read_telemetry
		WHERE at >= ? GROUP BY account_id, model, day`, since)
	if err != nil {
		return out, wrap("billing backfill detail reads in window", err)
	}
	for crows.Next() {
		var key billingBackfillScopeKey
		var n int
		if err := crows.Scan(&key.AccountID, &key.Model, &key.Day, &n); err != nil {
			crows.Close()
			return out, wrap("scan billing backfill detail reads in window", err)
		}
		counts[key] += n
	}
	if err := crows.Err(); err != nil {
		crows.Close()
		return out, wrap("iterate billing backfill detail reads in window", err)
	}
	crows.Close()
	out.Scopes = buildBillingBackfillScopes(tasks, byID, gates, counts, loc)

	// 最近 24 小时页读取事件：最新在前（at DESC, id DESC），固定最多 200 条。
	rrows, err := s.db.QueryContext(ctx, `
		SELECT t.read_id, t.account_id, COALESCE(a.name,''), t.site_id, COALESCE(s.name,''),
		       t.model, t.day, t.page, t.page_size, t.outcome, t.records, t.total,
		       t.elapsed_ms, t.error_code, t.at, t.next_page, t.scan_count,
		       t.checkpoint_hit, t.approximate, t.checkpoint_id, t.checkpoint_time, t.next_at
		FROM billing_read_telemetry t
		LEFT JOIN accounts a ON a.id = t.account_id
		LEFT JOIN sites s ON s.id = t.site_id
		WHERE t.at >= ?
		ORDER BY t.at DESC, t.id DESC
		LIMIT ?`, since, billingBackfillReadLimit)
	if err != nil {
		return out, wrap("billing backfill detail reads", err)
	}
	for rrows.Next() {
		var read domain.BillingBackfillRead
		var atRaw, checkpointRaw, nextAtRaw string
		var nextPage, checkpointHit, approximate int
		if err := rrows.Scan(&read.ReadID, &read.AccountID, &read.AccountName, &read.SiteID, &read.SiteName,
			&read.Model, &read.Day, &read.Page, &read.PageSize, &read.Outcome, &read.Records, &read.Total,
			&read.ElapsedMs, &read.ErrorCode, &atRaw, &nextPage, &read.ScanCount,
			&checkpointHit, &approximate, &read.CheckpointID, &checkpointRaw, &nextAtRaw); err != nil {
			rrows.Close()
			return out, wrap("scan billing backfill detail read", err)
		}
		// 与 BillingScope.Model 同口径：遥测里的原始上游名按当前映射归一为展示名。
		read.TaskModel = read.Model
		read.Model = resolver.Canonical(read.Model)
		if at := parseBillingTime(atRaw); !at.IsZero() {
			read.At = at.In(loc)
		}
		// 旧行/失败行 next_page=0 → null（不伪造下一页）。
		if nextPage > 0 {
			v := nextPage
			read.NextPage = &v
		}
		read.CheckpointHit = checkpointHit != 0
		read.Approximate = approximate != 0
		read.CheckpointTime = reportTimePtr(checkpointRaw, loc)
		read.NextAt = reportTimePtr(nextAtRaw, loc)
		out.Reads = append(out.Reads, read)
	}
	if err := rrows.Err(); err != nil {
		rrows.Close()
		return out, wrap("iterate billing backfill detail reads", err)
	}
	rrows.Close()
	return out, nil
}
