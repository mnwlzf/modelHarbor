package persistence

import (
	"context"
	"database/sql"
	"sort"
	"strconv"
	"strings"
	"time"

	"modelharbor/internal/domain"
)

// probe_budget.go 实现 FR-POOL-050/051 的账号预算账、传输失败隔离与观测查询，
// 以及 FR-POOL-052 的近 7 天真实目标使用时间读取。
//
// 预算口径（设计稿 .tmp/probe-v2-design.md §3）：
//   - 账号已用 = model_pool_origin_reads.budget_account_id = 账号 AND state IN ('reserved','sent')
//     的滚动 request_count 之和（自用 + 借给他人）；
//   - 站点用量 = origin='site:<id>' AND kind='probe' AND state <> 'refunded' 的滚动合计，
//     包含旧 account_id=0 的行（只计站点、不计账号）；
//   - 自留 = 到期续期（dueReserved）+ 首探预留（firstReserved，按 firstPending 截断）；
//   - 可借 = max(0, base - usedOwn - dueReserved - firstReserved)（分钟/小时各自计算）。
//
// 所有时间统一 UTC RFC3339Nano，窗口计数用 at_ms 虚拟列按真实时刻比较。

// 预算拒绝原因码（FR-POOL-050/051；登记于 MH-SPEC-10 §5）。
const (
	ProbeBudgetReasonRate     = "budget_rate"     // 站点闸门（或旧规则站点预算）不允许
	ProbeBudgetReasonAccount  = "budget_account"  // 该账号自身基础额度已用尽
	ProbeBudgetReasonReserved = "budget_reserved" // 仍有余量，但须留给到期续期/首探自留
)

// 自动/人工任务类别（work_kind）。
const (
	ProbeWorkKindRenewal    = "renewal"
	ProbeWorkKindRetry      = "retry"
	ProbeWorkKindConversion = "conversion"
	ProbeWorkKindFirst      = "first"
	ProbeWorkKindManual     = "manual"
)

const (
	probeBudgetMinuteWindow  = time.Minute
	probeBudgetHourWindow    = time.Hour
	probeBudgetKind          = "probe"
	probeBudgetStateReserved = "reserved"
	probeBudgetStateSent     = "sent"
	probeBudgetStateRefunded = "refunded"
)

// ProbeBudgetRequest 是一次自动/人工探测任务的预算申请（FR-POOL-050/051）。
type ProbeBudgetRequest struct {
	Token                           domain.UpstreamToken
	Site                            domain.Site
	Account                         domain.Account
	WorkKind                        string
	Model, Protocol, ClientProtocol string
	Now                             time.Time
	Settings                        domain.ProbeSettings
	RoundID                         string
}

// ProbeBudgetReservation 是预算申请结果；OK=false 时 Reason 为 budget_rate/budget_account/budget_reserved。
type ProbeBudgetReservation struct {
	OK              bool
	ID              int64
	SourceAccountID int64
	Borrowed        bool
	Reason          string
	At              time.Time
}

// ProbeBudgetBorrowerView 是账号观测里的借入方汇总。
type ProbeBudgetBorrowerView struct {
	AccountID   int64  `json:"accountId"`
	AccountName string `json:"accountName"`
	Count       int    `json:"count"`
}

// ProbeBudgetAccountView 是 /probe-flow/ledger 的 probeBudget.accounts[] 行（FR-POOL-051 观测）。
// 字段与设计稿 §9 对齐：reservedMinute/Hour 是到期续期自留（dueReserved），
// firstReservedMinute/Hour 是首探自留；lendable = max(0, base-usedOwn-reserved-firstReserved)。
type ProbeBudgetAccountView struct {
	SiteID              int64                     `json:"siteId"`
	SiteName            string                    `json:"siteName"`
	AccountID           int64                     `json:"accountId"`
	AccountName         string                    `json:"accountName"`
	BaseMinute          int                       `json:"baseMinute"`
	BaseHour            int                       `json:"baseHour"`
	SiteCapMinute       int                       `json:"siteCapMinute"`
	SiteCapHour         int                       `json:"siteCapHour"`
	UsedOwnMinute       int                       `json:"usedOwnMinute"`
	UsedOwnHour         int                       `json:"usedOwnHour"`
	SelfUsedMinute      int                       `json:"selfUsedMinute"`
	SelfUsedHour        int                       `json:"selfUsedHour"`
	BorrowedMinute      int                       `json:"borrowedMinute"`
	BorrowedHour        int                       `json:"borrowedHour"`
	LentMinute          int                       `json:"lentMinute"`
	LentHour            int                       `json:"lentHour"`
	ReservedMinute      int                       `json:"reservedMinute"`
	ReservedHour        int                       `json:"reservedHour"`
	FirstReservedMinute int                       `json:"firstReservedMinute"`
	FirstReservedHour   int                       `json:"firstReservedHour"`
	LendableMinute      int                       `json:"lendableMinute"`
	LendableHour        int                       `json:"lendableHour"`
	FirstPending        int                       `json:"firstPending"`
	Borrowers           []ProbeBudgetBorrowerView `json:"borrowers"`
}

// ProbeBudgetEntryView 是 /probe-flow/ledger 的 probeBudget.entries[] 行（最近 1h，最多 200 条，id DESC）。
type ProbeBudgetEntryView struct {
	ID              int64     `json:"id"`
	At              time.Time `json:"at"`
	SiteID          int64     `json:"siteId"`
	AccountID       int64     `json:"accountId"`
	BudgetAccountID int64     `json:"budgetAccountId"`
	TokenID         int64     `json:"tokenId"`
	WorkKind        string    `json:"workKind"`
	Model           string    `json:"model"`
	Protocol        string    `json:"protocol"`
	ClientProtocol  string    `json:"clientProtocol"`
	State           string    `json:"state"`
	Borrowed        bool      `json:"borrowed"`
}

// probeQueryer 让预算/错峰的计算既可在事务内执行（避免单连接下自锁），也可直接走 *sql.DB。
type probeQueryer interface {
	QueryContext(ctx context.Context, query string, args ...any) (*sql.Rows, error)
	QueryRowContext(ctx context.Context, query string, args ...any) *sql.Row
	ExecContext(ctx context.Context, query string, args ...any) (sql.Result, error)
}

// siteOriginKey 与 modelpool 的站点 origin 格式保持一致："site:<id>"。
func siteOriginKey(siteID int64) string {
	return "site:" + strconv.FormatInt(siteID, 10)
}

// normalizeProbeWorkKind 归一任务类别；空值按最保守的 retry 处理（只用自己的额度并留足自留）。
func normalizeProbeWorkKind(kind string) string {
	kind = strings.ToLower(strings.TrimSpace(kind))
	if kind == "" {
		return ProbeWorkKindRetry
	}
	return kind
}

func probeBudgetDenyReason(usedMinute, usedHour, baseMinute, baseHour int) string {
	if usedMinute >= baseMinute || usedHour >= baseHour {
		return ProbeBudgetReasonAccount
	}
	return ProbeBudgetReasonReserved
}

func ceilProbeBudgetPercent(base, percent int) int {
	if base <= 0 || percent <= 0 {
		return 0
	}
	return (base*percent + 99) / 100
}

func clampNonNegative(v int) int {
	if v < 0 {
		return 0
	}
	return v
}

type probeBudgetUsage struct {
	minute int
	hour   int
}

type probeBudgetAccountState struct {
	AccountID      int64
	Name           string
	Enabled        bool
	SiteID         int64
	SiteName       string
	BaseMinute     int
	BaseHour       int
	UsedOwnMinute  int
	UsedOwnHour    int
	SelfUsedMinute int
	SelfUsedHour   int
	BorrowedMinute int
	BorrowedHour   int
	LentMinute     int
	LentHour       int
	// Reserved* 是到期续期自留（dueReserved），不是 state='reserved' 的在途数。
	ReservedMinute      int
	ReservedHour        int
	FirstReservedMinute int
	FirstReservedHour   int
	LendableMinute      int
	LendableHour        int
	FirstPending        int
	Borrowers           []ProbeBudgetBorrowerView
}

type probeBudgetSiteSnapshot struct {
	SiteID         int64
	SiteName       string
	SiteCapMinute  int
	SiteCapHour    int
	SiteUsedMinute int
	SiteUsedHour   int
	Accounts       []*probeBudgetAccountState
	ByID           map[int64]*probeBudgetAccountState
}

// finalizeProbeBudgetAccount 计算自留与可借额度；观测与 Reserve 共用同一函数保证口径一致。
func finalizeProbeBudgetAccount(st *probeBudgetAccountState, policy domain.ProbeAccountBudgetPolicy) {
	st.BaseMinute = policy.PerMinute
	st.BaseHour = policy.PerHour
	percent := policy.FirstReservePercent
	if percent < 0 {
		percent = 0
	}
	firstMinute := ceilProbeBudgetPercent(st.BaseMinute, percent)
	if firstMinute > st.FirstPending {
		firstMinute = st.FirstPending
	}
	firstHour := ceilProbeBudgetPercent(st.BaseHour, percent)
	if firstHour > st.FirstPending {
		firstHour = st.FirstPending
	}
	st.FirstReservedMinute = firstMinute
	st.FirstReservedHour = firstHour
	st.LendableMinute = clampNonNegative(st.BaseMinute - st.UsedOwnMinute - st.ReservedMinute - st.FirstReservedMinute)
	st.LendableHour = clampNonNegative(st.BaseHour - st.UsedOwnHour - st.ReservedHour - st.FirstReservedHour)
	if st.Borrowers == nil {
		st.Borrowers = make([]ProbeBudgetBorrowerView, 0)
	}
}

// loadProbeBudgetSnapshot 读取站点维度的预算快照（所有本站点账号，含停用账号；停用账号只用于
// 计算请求账号自身状态，不能作为借出方）。这是 Reserve 与 ListProbeBudgetAccounts 的共同数据源。
// 调用方必须持有 budgetMu（或接受一次只读快照的轻微竞态）。
func loadProbeBudgetSnapshot(ctx context.Context, q probeQueryer, siteID int64, now time.Time,
	policy domain.ProbeAccountBudgetPolicy) (*probeBudgetSiteSnapshot, error) {
	minuteSince := now.Add(-probeBudgetMinuteWindow)
	hourSince := now.Add(-probeBudgetHourWindow)
	snap := &probeBudgetSiteSnapshot{
		SiteID:   siteID,
		Accounts: make([]*probeBudgetAccountState, 0),
		ByID:     make(map[int64]*probeBudgetAccountState),
	}

	rows, err := q.QueryContext(ctx, `
		SELECT a.id, a.name, a.enabled, s.name
		FROM accounts a JOIN sites s ON s.id = a.site_id
		WHERE a.site_id = ? ORDER BY a.id`, siteID)
	if err != nil {
		return nil, wrap("load probe budget accounts", err)
	}
	for rows.Next() {
		st := &probeBudgetAccountState{
			SiteID:    siteID,
			Borrowers: make([]ProbeBudgetBorrowerView, 0),
		}
		var enabled int
		if err := rows.Scan(&st.AccountID, &st.Name, &enabled, &snap.SiteName); err != nil {
			rows.Close()
			return nil, wrap("scan probe budget account", err)
		}
		st.Enabled = intBool(enabled)
		snap.Accounts = append(snap.Accounts, st)
		snap.ByID[st.AccountID] = st
	}
	if err := rows.Err(); err != nil {
		rows.Close()
		return nil, wrap("iterate probe budget accounts", err)
	}
	rows.Close()

	// 站点总用量：含全部 v2 账与旧 account_id=0 的账；refunded 不计。
	if err := q.QueryRowContext(ctx, `
		SELECT COALESCE(SUM(CASE WHEN at_ms >= ? THEN request_count ELSE 0 END), 0),
		       COALESCE(SUM(request_count), 0)
		FROM model_pool_origin_reads
		WHERE origin = ? AND kind = ? AND state <> ? AND at_ms >= ?`,
		minuteSince.UnixMilli(), siteOriginKey(siteID), probeBudgetKind, probeBudgetStateRefunded,
		hourSince.UnixMilli()).Scan(&snap.SiteUsedMinute, &snap.SiteUsedHour); err != nil {
		return nil, wrap("load probe budget site usage", err)
	}

	usageMap := func(groupCol, extraWhere string) (map[int64]probeBudgetUsage, error) {
		query := `
			SELECT r.` + groupCol + `,
			       COALESCE(SUM(CASE WHEN r.at_ms >= ? THEN r.request_count ELSE 0 END), 0),
			       COALESCE(SUM(r.request_count), 0)
			FROM model_pool_origin_reads r
			JOIN accounts a ON a.id = r.` + groupCol + `
			WHERE a.site_id = ? AND r.kind = ? AND r.state IN (?, ?) AND r.at_ms >= ?` + extraWhere + `
			GROUP BY r.` + groupCol
		rows, err := q.QueryContext(ctx, query, minuteSince.UnixMilli(), siteID, probeBudgetKind,
			probeBudgetStateReserved, probeBudgetStateSent, hourSince.UnixMilli())
		if err != nil {
			return nil, wrap("load probe budget usage", err)
		}
		defer rows.Close()
		out := make(map[int64]probeBudgetUsage)
		for rows.Next() {
			var id int64
			var u probeBudgetUsage
			if err := rows.Scan(&id, &u.minute, &u.hour); err != nil {
				return nil, wrap("scan probe budget usage", err)
			}
			out[id] = u
		}
		return out, wrap("iterate probe budget usage", rows.Err())
	}

	ownUsage, err := usageMap("budget_account_id", "")
	if err != nil {
		return nil, err
	}
	selfUsage, err := usageMap("account_id", "")
	if err != nil {
		return nil, err
	}
	borrowedUsage, err := usageMap("account_id", " AND r.borrowed = 1 AND r.account_id <> r.budget_account_id")
	if err != nil {
		return nil, err
	}
	lentUsage, err := usageMap("budget_account_id", " AND r.borrowed = 1 AND r.account_id <> r.budget_account_id")
	if err != nil {
		return nil, err
	}

	// 到期续期自留：本账号 token 下 owner=active、status=passed 且 due_at 落在窗口内的行数
	// （含已过期）。due_at 为文本时间，统一用 julianday() 比较真实时刻。
	dueMinuteLimit := FormatTime(now.Add(time.Minute))
	dueHourLimit := FormatTime(now.Add(time.Duration(policy.ReserveWindowMinutes) * time.Minute))
	dueMinute := make(map[int64]int)
	dueHour := make(map[int64]int)
	rows, err = q.QueryContext(ctx, `
		SELECT t.account_id,
		       COALESCE(SUM(CASE WHEN julianday(p.due_at) <= julianday(?) THEN 1 ELSE 0 END), 0),
		       COUNT(*)
		FROM model_pool_probes p
		JOIN account_tokens t ON t.id = p.token_id
		JOIN accounts a ON a.id = t.account_id
		WHERE a.site_id = ? AND p.owner = ? AND p.status = ?
		  AND p.due_at IS NOT NULL AND julianday(p.due_at) <= julianday(?)
		GROUP BY t.account_id`,
		dueMinuteLimit, siteID, domain.ProbeOwnerActive, domain.ProbePassed, dueHourLimit)
	if err != nil {
		return nil, wrap("load probe budget due reserved", err)
	}
	for rows.Next() {
		var id int64
		var minute, hour int
		if err := rows.Scan(&id, &minute, &hour); err != nil {
			rows.Close()
			return nil, wrap("scan probe budget due reserved", err)
		}
		dueMinute[id] = minute
		dueHour[id] = hour
	}
	if err := rows.Err(); err != nil {
		rows.Close()
		return nil, wrap("iterate probe budget due reserved", err)
	}
	rows.Close()

	// 首探待办：first_queue status IN ('pending','failed')、expires_at > now 且对应 probe owner=first。
	firstPending := make(map[int64]int)
	rows, err = q.QueryContext(ctx, `
		SELECT t.account_id, COUNT(*)
		FROM model_pool_first_queue f
		JOIN model_pool_probes p ON p.token_id = f.token_id AND p.model = f.model AND p.protocol = f.protocol
		JOIN account_tokens t ON t.id = f.token_id
		JOIN accounts a ON a.id = t.account_id
		WHERE a.site_id = ? AND p.owner = ? AND f.status IN (?, ?)
		  AND f.expires_at IS NOT NULL AND julianday(f.expires_at) > julianday(?)
		GROUP BY t.account_id`,
		siteID, domain.ProbeOwnerFirst, domain.FirstQueuePending, domain.FirstQueueFailed, FormatTime(now))
	if err != nil {
		return nil, wrap("load probe budget first pending", err)
	}
	for rows.Next() {
		var id int64
		var n int
		if err := rows.Scan(&id, &n); err != nil {
			rows.Close()
			return nil, wrap("scan probe budget first pending", err)
		}
		firstPending[id] = n
	}
	if err := rows.Err(); err != nil {
		rows.Close()
		return nil, wrap("iterate probe budget first pending", err)
	}
	rows.Close()

	// 借入方汇总：最近 1h、state IN ('reserved','sent')、borrowed=1 的账，按借出方分组。
	borrowersByLender := make(map[int64][]ProbeBudgetBorrowerView)
	rows, err = q.QueryContext(ctx, `
		SELECT r.budget_account_id, r.account_id, COALESCE(a.name, ''), COALESCE(SUM(r.request_count), 0)
		FROM model_pool_origin_reads r
		JOIN accounts lender ON lender.id = r.budget_account_id AND lender.site_id = ?
		LEFT JOIN accounts a ON a.id = r.account_id
		WHERE r.kind = ? AND r.borrowed = 1 AND r.account_id <> r.budget_account_id
		  AND r.state IN (?, ?) AND r.at_ms >= ?
		GROUP BY r.budget_account_id, r.account_id
		ORDER BY r.budget_account_id, r.account_id`,
		siteID, probeBudgetKind, probeBudgetStateReserved, probeBudgetStateSent, hourSince.UnixMilli())
	if err != nil {
		return nil, wrap("load probe budget borrowers", err)
	}
	for rows.Next() {
		var lenderID int64
		var item ProbeBudgetBorrowerView
		if err := rows.Scan(&lenderID, &item.AccountID, &item.AccountName, &item.Count); err != nil {
			rows.Close()
			return nil, wrap("scan probe budget borrower", err)
		}
		borrowersByLender[lenderID] = append(borrowersByLender[lenderID], item)
	}
	if err := rows.Err(); err != nil {
		rows.Close()
		return nil, wrap("iterate probe budget borrowers", err)
	}
	rows.Close()
	for lenderID, list := range borrowersByLender {
		sort.SliceStable(list, func(i, j int) bool {
			if list[i].Count != list[j].Count {
				return list[i].Count > list[j].Count
			}
			return list[i].AccountID < list[j].AccountID
		})
		borrowersByLender[lenderID] = list
	}

	enabledAccounts := 0
	for _, st := range snap.Accounts {
		if st.Enabled {
			enabledAccounts++
		}
		own := ownUsage[st.AccountID]
		self := selfUsage[st.AccountID]
		borrowed := borrowedUsage[st.AccountID]
		lent := lentUsage[st.AccountID]
		st.UsedOwnMinute, st.UsedOwnHour = own.minute, own.hour
		st.SelfUsedMinute, st.SelfUsedHour = self.minute, self.hour
		st.BorrowedMinute, st.BorrowedHour = borrowed.minute, borrowed.hour
		st.LentMinute, st.LentHour = lent.minute, lent.hour
		st.ReservedMinute, st.ReservedHour = dueMinute[st.AccountID], dueHour[st.AccountID]
		st.FirstPending = firstPending[st.AccountID]
		if list, ok := borrowersByLender[st.AccountID]; ok {
			st.Borrowers = list
		}
		finalizeProbeBudgetAccount(st, policy)
	}

	// 站点保护总闸：0 = 当前启用账号 base 之和；>0 直接用配置值（账号额度仍分别约束）。
	snap.SiteCapMinute = policy.SiteCapPerMinute
	if snap.SiteCapMinute <= 0 {
		snap.SiteCapMinute = enabledAccounts * policy.PerMinute
	}
	snap.SiteCapHour = policy.SiteCapPerHour
	if snap.SiteCapHour <= 0 {
		snap.SiteCapHour = enabledAccounts * policy.PerHour
	}
	return snap, nil
}

// pickProbeBudgetLender 选同站点、启用、非请求账号的借出方：lendableHour 降序、
// lendableMinute 降序、accountId 升序（FR-POOL-051）。
func pickProbeBudgetLender(snap *probeBudgetSiteSnapshot, requesterID int64,
	policy domain.ProbeAccountBudgetPolicy) *probeBudgetAccountState {
	if !policy.LendingEnabled {
		return nil
	}
	var best *probeBudgetAccountState
	for _, st := range snap.Accounts {
		if st.AccountID == requesterID || !st.Enabled {
			continue
		}
		if st.LendableMinute <= 0 || st.LendableHour <= 0 {
			continue
		}
		if best == nil || st.LendableHour > best.LendableHour ||
			(st.LendableHour == best.LendableHour && st.LendableMinute > best.LendableMinute) ||
			(st.LendableHour == best.LendableHour && st.LendableMinute == best.LendableMinute && st.AccountID < best.AccountID) {
			best = st
		}
	}
	return best
}

func insertProbeBudgetReservation(ctx context.Context, q probeQueryer, req ProbeBudgetRequest, now time.Time,
	siteID, accountID, sourceAccountID int64, workKind string, borrowed bool) (int64, error) {
	res, err := q.ExecContext(ctx, `
		INSERT INTO model_pool_origin_reads(
			origin, at, kind, request_count, account_id, budget_account_id, token_id,
			work_kind, model, protocol, client_protocol, state, round_id, borrowed)
		VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
		siteOriginKey(siteID), FormatTime(now), probeBudgetKind, 1,
		accountID, sourceAccountID, req.Token.ID, workKind, req.Model, req.Protocol, req.ClientProtocol,
		probeBudgetStateReserved, req.RoundID, boolInt(borrowed))
	if err != nil {
		return 0, wrap("reserve probe budget", err)
	}
	id, err := res.LastInsertId()
	return id, wrap("reserve probe budget id", err)
}

// ReserveProbeBudget 在进程内互斥下完成"读计数→算自留→选来源→插入 reserved 行"（FR-POOL-050/051）。
//
// 语义：
//   - 先看显式配置的站点总闸（manual 除外）：仅当 SiteCap*=0 之外配置 >0 且 siteUsed+1 超限时
//     拒绝 budget_rate；SiteCap*=0 的自动上限只做观测展示（等于启用账号 base 之和），
//     不前置拒绝，由账号额度/自留/互借逻辑给出 budget_account/budget_reserved。
//   - renewal：自己须 usedOwn+firstReserved < base；不够且 lendingEnabled 时向同站点其他启用账号借。
//   - retry/conversion：只能用自己，且须 usedOwn+dueReserved+firstReserved < base；不借。
//   - first：自己须 usedOwn+dueReserved < base（可用自己的 first 预留）；不够且 lendingEnabled 时可借。
//   - manual：完全不受预算/站点闸门限制，仍记一条 source=own 的账（计入已用与站点闸门）。
//   - 借用成功记 budget_account_id=借出方、borrowed=1。
//
// AccountBudget.Enabled=false 的旧模式不在本方法内做 v2 预算：返回 OK=true、ID=0 的 no-op，
// 由调用方继续使用旧 activeSiteRate*/firstSiteRate* 检查与 AddOriginRead 路径。
func (s *Store) ReserveProbeBudget(ctx context.Context, req ProbeBudgetRequest) (ProbeBudgetReservation, error) {
	now := req.Now
	if now.IsZero() {
		now = time.Now().UTC()
	}
	accountID := req.Account.ID
	if accountID <= 0 {
		accountID = req.Token.AccountID
	}
	siteID := req.Site.ID
	if siteID <= 0 {
		siteID = req.Account.SiteID
	}
	workKind := normalizeProbeWorkKind(req.WorkKind)
	policy := req.Settings.AccountBudget

	s.budgetMu.Lock()
	defer s.budgetMu.Unlock()

	if !policy.Enabled {
		// 旧模式：不写 v2 账号预算行，保持旧路径的 AddOriginRead 与站点预算语义。
		return ProbeBudgetReservation{OK: true, SourceAccountID: accountID, At: now}, nil
	}

	if workKind == ProbeWorkKindManual {
		id, err := insertProbeBudgetReservation(ctx, s.db, req, now, siteID, accountID, accountID, workKind, false)
		if err != nil {
			return ProbeBudgetReservation{At: now}, err
		}
		return ProbeBudgetReservation{OK: true, ID: id, SourceAccountID: accountID, At: now}, nil
	}

	snap, err := loadProbeBudgetSnapshot(ctx, s.db, siteID, now, policy)
	if err != nil {
		return ProbeBudgetReservation{At: now}, err
	}
	state := snap.ByID[accountID]
	if state == nil {
		// 账号行缺失/刚被删除：用请求自带信息合成只读状态；不会成为借出方。
		state = &probeBudgetAccountState{
			AccountID: accountID, Name: req.Account.Name, SiteID: siteID, SiteName: snap.SiteName,
			Borrowers: make([]ProbeBudgetBorrowerView, 0),
		}
		finalizeProbeBudgetAccount(state, policy)
	}

	deny := func(reason string) (ProbeBudgetReservation, error) {
		return ProbeBudgetReservation{OK: false, Reason: reason, At: now}, nil
	}

	// 站点闸门先于账号额度/自留（FR-POOL-050）。
	// SiteCap*=0 是"启用账号 base 之和"的自动保护，只用于观测展示；此时不做站点前置拒绝，
	// 让后面的账号额度/自留/互借逻辑给出准确原因（budget_account / budget_reserved）。
	// 只有显式配置 >0 的站点总闸才在这里返回 budget_rate。
	siteMinuteLimited := policy.SiteCapPerMinute > 0 && snap.SiteUsedMinute+1 > snap.SiteCapMinute
	siteHourLimited := policy.SiteCapPerHour > 0 && snap.SiteUsedHour+1 > snap.SiteCapHour
	if siteMinuteLimited || siteHourLimited {
		return deny(ProbeBudgetReasonRate)
	}

	usedMinute, usedHour := state.UsedOwnMinute, state.UsedOwnHour
	baseMinute, baseHour := state.BaseMinute, state.BaseHour
	reservedMinute, reservedHour := state.ReservedMinute, state.ReservedHour
	firstMinute, firstHour := state.FirstReservedMinute, state.FirstReservedHour
	ownFits := func(holdMinute, holdHour int) bool {
		return usedMinute+holdMinute < baseMinute && usedHour+holdHour < baseHour
	}

	var (
		sourceAccountID = accountID
		borrowed        bool
	)
	switch workKind {
	case ProbeWorkKindRenewal:
		if !ownFits(firstMinute, firstHour) {
			lender := pickProbeBudgetLender(snap, accountID, policy)
			if lender == nil {
				return deny(probeBudgetDenyReason(usedMinute, usedHour, baseMinute, baseHour))
			}
			sourceAccountID = lender.AccountID
			borrowed = true
		}
	case ProbeWorkKindFirst:
		if !ownFits(reservedMinute, reservedHour) {
			lender := pickProbeBudgetLender(snap, accountID, policy)
			if lender == nil {
				return deny(probeBudgetDenyReason(usedMinute, usedHour, baseMinute, baseHour))
			}
			sourceAccountID = lender.AccountID
			borrowed = true
		}
	default:
		// retry / conversion 及未知类别：只能用自己，并留足到期续期与首探自留；不借。
		if !ownFits(reservedMinute+firstMinute, reservedHour+firstHour) {
			return deny(probeBudgetDenyReason(usedMinute, usedHour, baseMinute, baseHour))
		}
	}

	id, err := insertProbeBudgetReservation(ctx, s.db, req, now, siteID, accountID, sourceAccountID, workKind, borrowed)
	if err != nil {
		return ProbeBudgetReservation{At: now}, err
	}
	return ProbeBudgetReservation{OK: true, ID: id, SourceAccountID: sourceAccountID, Borrowed: borrowed, At: now}, nil
}

// transitionProbeBudgetState 原子迁移 reserved→sent/refunded；状态已不在 from 时幂等成功，
// 不存在的 id 返回 ErrNotFound；id<=0 视作旧模式 no-op。
func (s *Store) transitionProbeBudgetState(ctx context.Context, id int64, from, to string) error {
	if id <= 0 {
		return nil
	}
	res, err := s.db.ExecContext(ctx,
		`UPDATE model_pool_origin_reads SET state=? WHERE id=? AND state=?`, to, id, from)
	if err != nil {
		return wrap("transition probe budget state", err)
	}
	n, err := res.RowsAffected()
	if err != nil {
		return wrap("transition probe budget rows", err)
	}
	if n > 0 {
		return nil
	}
	var exists int
	if err := s.db.QueryRowContext(ctx,
		`SELECT COUNT(*) FROM model_pool_origin_reads WHERE id=?`, id).Scan(&exists); err != nil {
		return wrap("check probe budget reservation", err)
	}
	if exists == 0 {
		return ErrNotFound
	}
	return nil
}

// MarkProbeBudgetSent 在拿到凭证且确定发请求前把预占置为 sent（FR-POOL-050）。
// at 为契约保留参数；表结构不存 sent_at，计数窗口仍以预占时刻 at_ms 为准。
func (s *Store) MarkProbeBudgetSent(ctx context.Context, id int64, at time.Time) error {
	return s.transitionProbeBudgetState(ctx, id, probeBudgetStateReserved, probeBudgetStateSent)
}

// RefundProbeBudget 在未真正发请求的退出路径退还预占（reserved→refunded）；已 sent 不退款。
// at 为契约保留参数；退款只改 state，原预占时刻保留用于账目展示。
func (s *Store) RefundProbeBudget(ctx context.Context, id int64, at time.Time) error {
	return s.transitionProbeBudgetState(ctx, id, probeBudgetStateReserved, probeBudgetStateRefunded)
}

// AddTransportFailure 记录一次传输类失败（FR-POOL-050/051 错误隔离）。
// error_code 只写稳定原因码；不记录上游错误原文、请求正文或凭证。
func (s *Store) AddTransportFailure(ctx context.Context, siteID, accountID int64, at time.Time, errorCode string) error {
	_, err := s.db.ExecContext(ctx, `
		INSERT INTO model_pool_transport_failures(site_id, account_id, at, error_code)
		VALUES(?,?,?,?)`, siteID, accountID, FormatTime(at), errorCode)
	return wrap("add transport failure", err)
}

// CountTransportFailureAccounts 返回 since 之后同站点发生传输失败的不同账号数。
// 调用方据"最近 1 分钟 >=2 个不同账号"升级为站点 gate；单个账号只做账号退避。
func (s *Store) CountTransportFailureAccounts(ctx context.Context, siteID int64, since time.Time) (int, error) {
	var n int
	err := s.db.QueryRowContext(ctx, `
		SELECT COUNT(DISTINCT account_id) FROM model_pool_transport_failures
		WHERE site_id = ? AND at_ms >= ?`, siteID, since.UnixMilli()).Scan(&n)
	return n, wrap("count transport failure accounts", err)
}

// ExtendAccountBackoff 把账号退避推进到 next，但只取较晚值：已有更晚的退避时既不缩短 next_at，
// 也不覆盖已有 reason（FR-POOL-050/051；传输类失败用）。
func (s *Store) ExtendAccountBackoff(ctx context.Context, accountID int64, next time.Time, reason string) error {
	_, err := s.db.ExecContext(ctx, `
		INSERT INTO model_pool_account_backoffs(account_id, next_at, reason) VALUES(?,?,?)
		ON CONFLICT(account_id) DO UPDATE SET
			reason = CASE WHEN julianday(excluded.next_at) >= julianday(model_pool_account_backoffs.next_at)
				THEN excluded.reason ELSE model_pool_account_backoffs.reason END,
			next_at = CASE WHEN julianday(excluded.next_at) >= julianday(model_pool_account_backoffs.next_at)
				THEN excluded.next_at ELSE model_pool_account_backoffs.next_at END`,
		accountID, FormatTime(next), reason)
	return wrap("extend account backoff", err)
}

// ListRecentTargetUses 返回 since 之后有真实尝试的目标最近 started_at（FR-POOL-052 优先级用）：
//   - 键为 tokenID\x00model\x00protocol（tokenID 为十进制）；
//   - model 取 proxy_attempts.data.upstreamModel（缺失不算）；
//   - protocol 取 data.upstreamProtocol，缺失时回退 data.clientProtocol（都缺失不算）；
//   - 同一目标取 MAX(proxy_requests.started_at_ms)，只返回窗口内的记录。
//
// 只读本地 proxy_attempts/proxy_requests，不返回请求正文、错误原文或任何凭证。
func (s *Store) ListRecentTargetUses(ctx context.Context, since time.Time) (map[string]time.Time, error) {
	// SQLite 的 bare-column + MAX() 语义：唯一聚合为 MAX(started_at_ms) 时，
	// 其余裸列（started_at）取自该最大值所在的行，因此能保留原始精度。
	rows, err := s.db.QueryContext(ctx, `
		SELECT token_id, model, protocol, MAX(started_at_ms), started_at
		FROM (
			SELECT a.token_id AS token_id,
			       COALESCE(json_extract(a.data, '$.upstreamModel'), '') AS model,
			       COALESCE(NULLIF(json_extract(a.data, '$.upstreamProtocol'), ''),
			                json_extract(a.data, '$.clientProtocol'), '') AS protocol,
			       r.started_at_ms AS started_at_ms,
			       r.started_at AS started_at
			FROM proxy_attempts a
			JOIN proxy_requests r ON r.id = a.request_id
			WHERE r.started_at_ms >= ?
		)
		WHERE model <> '' AND protocol <> ''
		GROUP BY token_id, model, protocol`, since.UnixMilli())
	if err != nil {
		return nil, wrap("list recent target uses", err)
	}
	defer rows.Close()
	out := make(map[string]time.Time)
	for rows.Next() {
		var (
			tokenID         int64
			model, protocol string
			startedAtMS     int64
			startedAt       string
		)
		if err := rows.Scan(&tokenID, &model, &protocol, &startedAtMS, &startedAt); err != nil {
			return nil, wrap("scan recent target use", err)
		}
		at := parseTime(startedAt)
		if at.IsZero() {
			at = time.UnixMilli(startedAtMS).UTC()
		}
		key := strconv.FormatInt(tokenID, 10) + "\x00" + model + "\x00" + protocol
		out[key] = at
	}
	return out, wrap("iterate recent target uses", rows.Err())
}

// ListProbeBudgetAccounts 返回当前所有启用账号的预算/自留/借入借出观测（FR-POOL-051）。
// 与 ReserveProbeBudget 共用 loadProbeBudgetSnapshot，保证计数口径一致。空结果非 nil。
func (s *Store) ListProbeBudgetAccounts(ctx context.Context, now time.Time, settings domain.ProbeSettings) ([]ProbeBudgetAccountView, error) {
	out := make([]ProbeBudgetAccountView, 0)
	s.budgetMu.Lock()
	defer s.budgetMu.Unlock()

	rows, err := s.db.QueryContext(ctx, `
		SELECT DISTINCT a.site_id FROM accounts a WHERE a.enabled = 1 ORDER BY a.site_id`)
	if err != nil {
		return nil, wrap("list probe budget sites", err)
	}
	var siteIDs []int64
	for rows.Next() {
		var id int64
		if err := rows.Scan(&id); err != nil {
			rows.Close()
			return nil, wrap("scan probe budget site", err)
		}
		siteIDs = append(siteIDs, id)
	}
	if err := rows.Err(); err != nil {
		rows.Close()
		return nil, wrap("iterate probe budget sites", err)
	}
	rows.Close()

	policy := settings.AccountBudget
	for _, siteID := range siteIDs {
		snap, err := loadProbeBudgetSnapshot(ctx, s.db, siteID, now, policy)
		if err != nil {
			return nil, err
		}
		for _, st := range snap.Accounts {
			if !st.Enabled {
				continue
			}
			borrowers := st.Borrowers
			if borrowers == nil {
				borrowers = make([]ProbeBudgetBorrowerView, 0)
			}
			out = append(out, ProbeBudgetAccountView{
				SiteID:              snap.SiteID,
				SiteName:            snap.SiteName,
				AccountID:           st.AccountID,
				AccountName:         st.Name,
				BaseMinute:          st.BaseMinute,
				BaseHour:            st.BaseHour,
				SiteCapMinute:       snap.SiteCapMinute,
				SiteCapHour:         snap.SiteCapHour,
				UsedOwnMinute:       st.UsedOwnMinute,
				UsedOwnHour:         st.UsedOwnHour,
				SelfUsedMinute:      st.SelfUsedMinute,
				SelfUsedHour:        st.SelfUsedHour,
				BorrowedMinute:      st.BorrowedMinute,
				BorrowedHour:        st.BorrowedHour,
				LentMinute:          st.LentMinute,
				LentHour:            st.LentHour,
				ReservedMinute:      st.ReservedMinute,
				ReservedHour:        st.ReservedHour,
				FirstReservedMinute: st.FirstReservedMinute,
				FirstReservedHour:   st.FirstReservedHour,
				LendableMinute:      st.LendableMinute,
				LendableHour:        st.LendableHour,
				FirstPending:        st.FirstPending,
				Borrowers:           borrowers,
			})
		}
	}
	return out, nil
}

// ListProbeBudgetEntries 返回 kind='probe' 的预算账条目（最近窗口内、按 id DESC、最多 200 条）。
// 包含 refunded 行（state 字段可见），便于台账展示预占与退还；siteId 由 origin='site:<id>' 解析。
func (s *Store) ListProbeBudgetEntries(ctx context.Context, since time.Time, limit int) ([]ProbeBudgetEntryView, error) {
	if limit <= 0 || limit > 200 {
		limit = 200
	}
	rows, err := s.db.QueryContext(ctx, `
		SELECT id, at,
		       CASE WHEN origin LIKE 'site:%' THEN CAST(substr(origin, 6) AS INTEGER) ELSE 0 END,
		       account_id, budget_account_id, token_id, work_kind, model, protocol,
		       client_protocol, state, borrowed
		FROM model_pool_origin_reads
		WHERE kind = ? AND at_ms >= ?
		ORDER BY id DESC LIMIT ?`, probeBudgetKind, since.UnixMilli(), limit)
	if err != nil {
		return nil, wrap("list probe budget entries", err)
	}
	defer rows.Close()
	out := make([]ProbeBudgetEntryView, 0)
	for rows.Next() {
		var (
			item     ProbeBudgetEntryView
			at       string
			borrowed int
		)
		if err := rows.Scan(&item.ID, &at, &item.SiteID, &item.AccountID, &item.BudgetAccountID,
			&item.TokenID, &item.WorkKind, &item.Model, &item.Protocol, &item.ClientProtocol,
			&item.State, &borrowed); err != nil {
			return nil, wrap("scan probe budget entry", err)
		}
		item.At = parseTime(at)
		item.Borrowed = intBool(borrowed)
		out = append(out, item)
	}
	return out, wrap("iterate probe budget entries", rows.Err())
}
