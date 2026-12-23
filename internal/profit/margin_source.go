package profit

import (
	"context"
	"database/sql"
	"errors"
	"fmt"
	"strings"
	"time"

	"github.com/jackc/pgx/v5/stdlib"
	"modelharbor/internal/domain"
)

const (
	directoryTimeout = 30 * time.Second
	directoryStmtMS  = 25000
	maxDirectoryRows = 100_000
	// FR-BILL-045: accounts 还包含大量与本站无关的上游账号，整表扫描在真实库上很慢。
	// 目录只预取最近 N 个供映射选择，其他账号按精确 ID 按需查询。
	recentDirectoryAccounts = 120
)

var (
	errDirectoryRead  = errors.New("unable to read downstream directory")
	errDirectoryLimit = errors.New("downstream directory row limit exceeded")
)

// AccountLabel 是下游 Sub2API accounts 表中用于承接映射展示的非敏感字段。
type AccountLabel struct {
	ID       string
	Name     string
	Platform string
	Status   string
	Deleted  bool
}

// RevenueResult 是一致性只读事务返回的归因收入聚合和承接账号标签。
type RevenueResult struct {
	Rows     []domain.ProfitRevenueRow
	Accounts []AccountLabel
}

// FR-BILL-044: 按 业务日 × 承接账号 × 分组 × 用户 × 模型 聚合下游实收。
// 只查询显式映射的下游承接账号；金额仍是十进制字符串，NULL 表示该聚合内有
// actual_cost 缺失的真实请求（收入未知，不补 0）。分组名称只用于展示。
const marginRevenueQuery = `
WITH spend AS (
    SELECT (ul.created_at AT TIME ZONE $3::text)::date AS day,
           ul.account_id, ul.group_id, ul.user_id, COALESCE(ul.model,'') AS model,
           count(*)::bigint AS requests,
           CASE WHEN count(*) = count(ul.actual_cost) THEN sum(ul.actual_cost)::text END AS amount
      FROM public.usage_logs AS ul
     WHERE ul.created_at >= $1::timestamptz AND ul.created_at < $2::timestamptz
       AND ul.account_id = ANY(string_to_array($5::text, ',')::bigint[])
     GROUP BY 1, ul.account_id, ul.group_id, ul.user_id, COALESCE(ul.model,'')
     LIMIT $4::integer
)
SELECT to_char(spend.day, 'YYYY-MM-DD'), spend.account_id::text, COALESCE(a.name,''),
       COALESCE(spend.group_id::text,''), COALESCE(g.name,''), spend.user_id::text,
       spend.model, spend.requests, spend.amount
  FROM spend
  LEFT JOIN public.groups AS g ON g.id = spend.group_id
  LEFT JOIN public.accounts AS a ON a.id = spend.account_id
 ORDER BY 1, 2, 4, 6, 7`

// FR-BILL-045: 下游正常删除分组是软删除，groups 行、名称与倍率仍在，且
// usage_logs.group_id 保持不变。盈亏目录是历史统计口径而不是“当前可用分组”
// 列表，必须保留已删除/停用分组，否则既有规则会失去名称、倍率以及再次选择入口。
const profitDirectoryGroupsQuery = `
SELECT id::text, COALESCE(name,''), COALESCE(status,''), COALESCE(platform,''),
       COALESCE(subscription_type,''), COALESCE(is_exclusive,false), COALESCE(rate_multiplier::text,''),
       created_at, (deleted_at IS NOT NULL)
  FROM public.groups
 ORDER BY id LIMIT $1`

// LoadMarginRevenue 读取显式映射的下游承接账号在窗口内的收入聚合。
// 连接失败、超时与数据库原文都不会越过本函数返回给调用方。
func LoadMarginRevenue(ctx context.Context, dsn string, start, endExclusive time.Time, loc *time.Location, accountIDs []string) (RevenueResult, error) {
	out := RevenueResult{Rows: []domain.ProfitRevenueRow{}, Accounts: []AccountLabel{}}
	if loc == nil || !start.Before(endExclusive) {
		return out, errRevenueRange
	}
	ids := make([]string, 0, len(accountIDs))
	for _, id := range accountIDs {
		id = strings.TrimSpace(id)
		if !positiveInt64(id) {
			return out, errRevenueDSN
		}
		ids = append(ids, id)
	}
	if len(ids) == 0 {
		return out, nil
	}
	config, err := revenueConnConfig(dsn)
	if err != nil {
		return out, err
	}
	ctx, cancel := context.WithTimeout(ctx, revenueTimeout)
	defer cancel()
	db := stdlib.OpenDB(*config)
	defer db.Close()
	db.SetMaxOpenConns(1)
	tx, err := db.BeginTx(ctx, &sql.TxOptions{ReadOnly: true})
	if err != nil {
		return out, errRevenueRead
	}
	defer tx.Rollback()

	rows, err := tx.QueryContext(ctx, marginRevenueQuery, start.UTC(), endExclusive.UTC(), loc.String(), maxRevenueRows+1, strings.Join(ids, ","))
	if err != nil {
		return out, errRevenueRead
	}
	for rows.Next() {
		if len(out.Rows) == maxRevenueRows {
			rows.Close()
			return out, errRevenueLimit
		}
		var r domain.ProfitRevenueRow
		if err := rows.Scan(&r.Day, &r.AccountID, &r.AccountName, &r.GroupID, &r.GroupName, &r.UserID, &r.Model, &r.Requests, &r.AmountUSD); err != nil {
			rows.Close()
			return out, errRevenueRead
		}
		out.Rows = append(out.Rows, r)
	}
	if rows.Err() != nil {
		rows.Close()
		return out, errRevenueRead
	}
	if err := rows.Close(); err != nil {
		return out, errRevenueRead
	}

	labels, err := tx.QueryContext(ctx, `SELECT id::text, COALESCE(name,''), COALESCE(platform,''), COALESCE(status,''), (deleted_at IS NOT NULL)
		FROM public.accounts WHERE id = ANY(string_to_array($1::text, ',')::bigint[]) ORDER BY id`, strings.Join(ids, ","))
	if err != nil {
		return out, errRevenueRead
	}
	for labels.Next() {
		var a AccountLabel
		if err := labels.Scan(&a.ID, &a.Name, &a.Platform, &a.Status, &a.Deleted); err != nil {
			labels.Close()
			return out, errRevenueRead
		}
		out.Accounts = append(out.Accounts, a)
	}
	if labels.Err() != nil {
		labels.Close()
		return out, errRevenueRead
	}
	if err := labels.Close(); err != nil {
		return out, errRevenueRead
	}
	if err := tx.Commit(); err != nil {
		return out, errRevenueRead
	}
	return out, nil
}

func positiveInt64(s string) bool {
	if s == "" || len(s) > 19 {
		return false
	}
	if s[0] == '0' {
		return false
	}
	for i := 0; i < len(s); i++ {
		if s[i] < '0' || s[i] > '9' {
			return false
		}
	}
	// 限制到有符号 int64 最大十进制长度；PostgreSQL bigint 仍会校验实际值。
	return true
}

// LoadDirectory FR-BILL-045: 在一个只读、可重复读事务中读取全量可用分组与用户
// 目录、全部承接账号（含已删除，用于历史映射），以及排序提示用的关联键集合。
// 仅返回显示所需字段，不读取凭证、密码哈希、TOTP 或 API Key 明文。
func LoadDirectory(ctx context.Context, dsn string, loc *time.Location) (domain.ProfitDirectory, error) {
	out := domain.ProfitDirectory{
		Groups: []domain.ProfitDirectoryGroup{}, Users: []domain.ProfitDirectoryUser{}, Accounts: []domain.ProfitDirectoryAccount{},
		ActiveKeyPairs: []string{}, LiveKeyPairs: []string{}, AllowedPairs: []string{}, UsagePairs: []domain.ProfitDirectoryUsage{},
	}
	if loc == nil {
		return out, errRevenueRange
	}
	dirStage := "config"
	config, err := revenueConnConfigWithStatementTimeout(dsn, directoryStmtMS)
	if err != nil {
		return out, fmt.Errorf("%w at %s", err, dirStage)
	}
	ctx, cancel := context.WithTimeout(ctx, directoryTimeout)
	defer cancel()
	db := stdlib.OpenDB(*config)
	defer db.Close()
	db.SetMaxOpenConns(1)
	dirStage = "begin"
	tx, err := db.BeginTx(ctx, &sql.TxOptions{ReadOnly: true, Isolation: sql.LevelRepeatableRead})
	if err != nil {
		return out, fmt.Errorf("%w at %s", errDirectoryRead, dirStage)
	}
	defer tx.Rollback()

	dirStage = "now"
	var now time.Time
	if err := tx.QueryRowContext(ctx, `SELECT now()`).Scan(&now); err != nil {
		return out, fmt.Errorf("%w at %s", errDirectoryRead, dirStage)
	}
	out.CapturedAt = now.In(loc).Format(time.RFC3339Nano)
	dirStage = "groups"
	groups, err := tx.QueryContext(ctx, profitDirectoryGroupsQuery, maxDirectoryRows+1)
	if err != nil {
		return out, fmt.Errorf("%w at %s", errDirectoryRead, dirStage)
	}
	for groups.Next() {
		if len(out.Groups) == maxDirectoryRows {
			groups.Close()
			return out, errDirectoryLimit
		}
		var g domain.ProfitDirectoryGroup
		var created sql.NullTime
		if err := groups.Scan(&g.ID, &g.Name, &g.Status, &g.Platform, &g.SubscriptionType, &g.Exclusive, &g.RateMultiplier, &created, &g.Deleted); err != nil {
			groups.Close()
			return out, fmt.Errorf("%w at %s", errDirectoryRead, dirStage)
		}
		if created.Valid {
			g.CreatedAt = created.Time.In(loc).Format(time.RFC3339Nano)
		}
		out.Groups = append(out.Groups, g)
	}
	if groups.Err() != nil {
		groups.Close()
		return out, fmt.Errorf("%w at %s", errDirectoryRead, dirStage)
	}
	if err := groups.Close(); err != nil {
		return out, fmt.Errorf("%w at %s", errDirectoryRead, dirStage)
	}

	dirStage = "users"
	users, err := tx.QueryContext(ctx, `SELECT id::text, COALESCE(username,''), COALESCE(email,''), COALESCE(status,''), COALESCE(role,''), created_at
		FROM public.users WHERE deleted_at IS NULL AND status='active' ORDER BY id LIMIT $1`, maxDirectoryRows+1)
	if err != nil {
		return out, fmt.Errorf("%w at %s", errDirectoryRead, dirStage)
	}
	for users.Next() {
		if len(out.Users) == maxDirectoryRows {
			users.Close()
			return out, errDirectoryLimit
		}
		var u domain.ProfitDirectoryUser
		var created sql.NullTime
		if err := users.Scan(&u.ID, &u.Username, &u.Email, &u.Status, &u.Role, &created); err != nil {
			users.Close()
			return out, fmt.Errorf("%w at %s", errDirectoryRead, dirStage)
		}
		u.Display = u.Username
		if u.Display == "" {
			u.Display = u.Email
		}
		if created.Valid {
			u.CreatedAt = created.Time.In(loc).Format(time.RFC3339Nano)
		}
		out.Users = append(out.Users, u)
	}
	if users.Err() != nil {
		users.Close()
		return out, fmt.Errorf("%w at %s", errDirectoryRead, dirStage)
	}
	if err := users.Close(); err != nil {
		return out, fmt.Errorf("%w at %s", errDirectoryRead, dirStage)
	}

	dirStage = "accounts"
	accounts, err := tx.QueryContext(ctx, `SELECT id::text, COALESCE(name,''), COALESCE(platform,''), COALESCE(type,''), COALESCE(status,''), (deleted_at IS NOT NULL)
		FROM public.accounts ORDER BY id DESC LIMIT $1`, recentDirectoryAccounts)
	if err != nil {
		return out, fmt.Errorf("%w at %s", errDirectoryRead, dirStage)
	}
	for accounts.Next() {
		var a domain.ProfitDirectoryAccount
		if err := accounts.Scan(&a.ID, &a.Name, &a.Platform, &a.Type, &a.Status, &a.Deleted); err != nil {
			accounts.Close()
			return out, fmt.Errorf("%w at %s", errDirectoryRead, dirStage)
		}
		out.Accounts = append(out.Accounts, a)
	}
	if accounts.Err() != nil {
		accounts.Close()
		return out, fmt.Errorf("%w at %s", errDirectoryRead, dirStage)
	}
	if err := accounts.Close(); err != nil {
		return out, fmt.Errorf("%w at %s", errDirectoryRead, dirStage)
	}

	readPairs := func(query string) ([]string, error) {
		rows, err := tx.QueryContext(ctx, query, maxDirectoryRows+1)
		if err != nil {
			return nil, fmt.Errorf("%w at %s: %v", errDirectoryRead, dirStage, err)
		}
		defer rows.Close()
		list := make([]string, 0)
		for rows.Next() {
			if len(list) == maxDirectoryRows {
				return nil, errDirectoryLimit
			}
			var pair string
			if err := rows.Scan(&pair); err != nil {
				return nil, fmt.Errorf("%w at %s: %v", errDirectoryRead, dirStage, err)
			}
			list = append(list, pair)
		}
		if rows.Err() != nil {
			return nil, fmt.Errorf("%w at %s: %v", errDirectoryRead, dirStage, rows.Err())
		}
		return list, nil
	}
	dirStage = "activePairs"
	if out.ActiveKeyPairs, err = readPairs(`SELECT DISTINCT user_id::text || ':' || group_id::text FROM public.api_keys WHERE deleted_at IS NULL AND status='active' AND user_id IS NOT NULL AND group_id IS NOT NULL ORDER BY 1 LIMIT $1`); err != nil {
		return out, err
	}
	dirStage = "livePairs"
	if out.LiveKeyPairs, err = readPairs(`SELECT DISTINCT user_id::text || ':' || group_id::text FROM public.api_keys WHERE deleted_at IS NULL AND user_id IS NOT NULL AND group_id IS NOT NULL ORDER BY 1 LIMIT $1`); err != nil {
		return out, err
	}
	dirStage = "allowedPairs"
	if out.AllowedPairs, err = readPairs(`SELECT DISTINCT user_id::text || ':' || group_id::text FROM public.user_allowed_groups WHERE user_id IS NOT NULL AND group_id IS NOT NULL ORDER BY 1 LIMIT $1`); err != nil {
		return out, err
	}

	dirStage = "usagePairs"
	usage, err := tx.QueryContext(ctx, `SELECT user_id::text || ':' || group_id::text, count(*)::bigint, max(created_at)
		FROM public.usage_logs WHERE group_id IS NOT NULL AND user_id IS NOT NULL GROUP BY user_id, group_id ORDER BY 1 LIMIT $1`, maxDirectoryRows+1)
	if err != nil {
		return out, fmt.Errorf("%w at %s", errDirectoryRead, dirStage)
	}
	for usage.Next() {
		if len(out.UsagePairs) == maxDirectoryRows {
			usage.Close()
			return out, errDirectoryLimit
		}
		var u domain.ProfitDirectoryUsage
		var last sql.NullTime
		if err := usage.Scan(&u.Key, &u.Requests, &last); err != nil {
			usage.Close()
			return out, fmt.Errorf("%w at %s", errDirectoryRead, dirStage)
		}
		if last.Valid {
			u.LastAt = last.Time.In(loc).Format(time.RFC3339Nano)
		}
		out.UsagePairs = append(out.UsagePairs, u)
	}
	if usage.Err() != nil {
		usage.Close()
		return out, fmt.Errorf("%w at %s", errDirectoryRead, dirStage)
	}
	if err := usage.Close(); err != nil {
		return out, fmt.Errorf("%w at %s", errDirectoryRead, dirStage)
	}
	dirStage = "commit"
	if err := tx.Commit(); err != nil {
		return out, fmt.Errorf("%w at %s: %v", errDirectoryRead, dirStage, err)
	}
	return out, nil
}

// LoadAccount 按精确下游账号 ID 查询一个承接账号的非敏感标签（含已删除历史账号），
// 用于映射选择器查询最近列表之外的账号；不存在时返回 nil, nil。
func LoadAccount(ctx context.Context, dsn string, id string) (*domain.ProfitDirectoryAccount, error) {
	if !positiveInt64(strings.TrimSpace(id)) {
		return nil, errRevenueDSN
	}
	config, err := revenueConnConfig(dsn)
	if err != nil {
		return nil, err
	}
	ctx, cancel := context.WithTimeout(ctx, revenueTimeout)
	defer cancel()
	db := stdlib.OpenDB(*config)
	defer db.Close()
	db.SetMaxOpenConns(1)
	tx, err := db.BeginTx(ctx, &sql.TxOptions{ReadOnly: true})
	if err != nil {
		return nil, errRevenueRead
	}
	defer tx.Rollback()
	row := tx.QueryRowContext(ctx, `SELECT id::text, COALESCE(name,''), COALESCE(platform,''), COALESCE(type,''), COALESCE(status,''), (deleted_at IS NOT NULL)
		FROM public.accounts WHERE id = $1::bigint`, id)
	var account domain.ProfitDirectoryAccount
	if err := row.Scan(&account.ID, &account.Name, &account.Platform, &account.Type, &account.Status, &account.Deleted); err != nil {
		if errors.Is(err, sql.ErrNoRows) {
			return nil, nil
		}
		return nil, errRevenueRead
	}
	if err := tx.Commit(); err != nil {
		return nil, errRevenueRead
	}
	return &account, nil
}
