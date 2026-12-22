package persistence

import (
	"context"
	"database/sql"
	"encoding/json"
	"sort"
	"strconv"
	"strings"
	"time"

	"modelharbor/internal/domain"
)

// ----------------------------- 请求与尝试 -----------------------------

func (s *Store) CreateRequest(ctx context.Context, rec domain.RequestRecord) (int64, error) {
	status := rec.Status
	if status == "" {
		status = domain.RequestRunning
	}
	if rec.StartedAt.IsZero() {
		rec.StartedAt = time.Now()
	}
	res, err := s.db.ExecContext(ctx, `
		INSERT INTO proxy_requests(key_id, route_id, started_at, status, reserved_micro, settled_micro, data)
		VALUES(?,?,?,?,?,?,?)`,
		nullableID(rec.KeyID), nullableID(rec.RouteID), FormatTime(rec.StartedAt), status,
		nullInt64(rec.ReservedMicro), nullInt64(rec.SettledMicro), jsonString(rec.Data))
	if err != nil {
		return 0, wrap("create request", err)
	}
	return res.LastInsertId()
}

func nullableID(id int64) any {
	if id <= 0 {
		return nil
	}
	return id
}

func (s *Store) FinishRequest(ctx context.Context, id int64, status string, settled *int64, data domain.RequestData) error {
	res, err := s.db.ExecContext(ctx, `
		UPDATE proxy_requests SET status=?, settled_micro=?, data=? WHERE id=?`,
		status, nullInt64(settled), jsonString(data), id)
	return execAffected(res, err)
}

func (s *Store) AddAttempt(ctx context.Context, a domain.Attempt) error {
	_, err := s.db.ExecContext(ctx, `
		INSERT INTO proxy_attempts(request_id, sequence, token_id, channel_id, status, data)
		VALUES(?,?,?,?,?,?)`,
		a.RequestID, a.Sequence, a.TokenID, a.ChannelID, a.Status, jsonString(a.Data))
	return wrap("add attempt", err)
}

func ceilUnixMilli(t time.Time) int64 {
	ms := t.UnixMilli()
	if t.After(time.UnixMilli(ms)) {
		ms++
	}
	return ms
}

// requestPredicate 把可 SQL 化的请求筛选全部下推；模型筛选先把当前映射下
// 规范名相同的原始值收集为 model_norm 候选集，保持既有“读取时规范化再筛选”
// 的语义，同时让查询只解码真正命中的页。alias 只来自本文件的常量。
func (s *Store) requestPredicate(ctx context.Context, f domain.RequestFilter,
	resolver domain.ModelNameResolver, alias string) (string, []any, error) {
	where := " WHERE 1=1"
	var args []any
	col := func(name string) string { return alias + "." + name }
	if f.KeyID > 0 {
		where += " AND " + col("key_id") + " = ?"
		args = append(args, f.KeyID)
	}
	if f.Status != "" {
		where += " AND " + col("status") + " = ?"
		args = append(args, f.Status)
	}
	if f.From != nil {
		where += " AND " + col("started_at_ms") + " >= ?"
		args = append(args, ceilUnixMilli(*f.From))
	}
	if f.To != nil {
		where += " AND " + col("started_at_ms") + " < ?"
		args = append(args, ceilUnixMilli(*f.To))
	}
	if strings.TrimSpace(f.Model) != "" {
		canonical := resolver.Canonical(f.Model)
		if canonical != "" {
			set := map[string]struct{}{canonical: {}}
			for aliasName := range resolver {
				if resolver.Canonical(aliasName) == canonical {
					set[aliasName] = struct{}{}
				}
			}
			names := make([]string, 0, len(set))
			for name := range set {
				names = append(names, name)
			}
			sort.Strings(names)
			placeholders := make([]string, len(names))
			for i, name := range names {
				placeholders[i] = "?"
				args = append(args, name)
			}
			where += " AND " + col("model_norm") + " IN (" + strings.Join(placeholders, ",") + ")"
		}
	}
	if f.Platform != "" {
		// 平台由规范模型名推导，先把当前库出现过的原始模型归入平台候选集。
		rows, err := s.db.QueryContext(ctx, `SELECT DISTINCT model_norm FROM proxy_requests WHERE model_norm <> ''`)
		if err != nil {
			return "", nil, wrap("list request model platforms", err)
		}
		names := make([]string, 0)
		for rows.Next() {
			var raw string
			if err := rows.Scan(&raw); err != nil {
				rows.Close()
				return "", nil, wrap("scan request model platform", err)
			}
			if domain.ModelPlatformFor(resolver.Canonical(raw)) == f.Platform {
				names = append(names, raw)
			}
		}
		if err := rows.Err(); err != nil {
			rows.Close()
			return "", nil, wrap("iterate request model platforms", err)
		}
		rows.Close()
		sort.Strings(names)
		if len(names) == 0 {
			where += " AND 0"
		} else {
			placeholders := make([]string, len(names))
			for i, name := range names {
				placeholders[i] = "?"
				args = append(args, name)
			}
			where += " AND " + col("model_norm") + " IN (" + strings.Join(placeholders, ",") + ")"
		}
	}
	if f.Switched {
		where += " AND " + col("switched") + " = 1"
	}
	return where, args, nil
}

func (s *Store) ListRequests(ctx context.Context, f domain.RequestFilter) ([]domain.RequestRecord, error) {
	// FR-BILL-035: include upstream actual costs after reconciliation.
	f = f.Normalize()
	resolver, err := s.ModelNameResolver(ctx)
	if err != nil {
		return nil, err
	}
	where, args, err := s.requestPredicate(ctx, f, resolver, "r")
	if err != nil {
		return nil, err
	}
	query := `
		SELECT r.id, COALESCE(r.key_id,0), COALESCE(r.route_id,0), r.started_at, r.status,
		       r.reserved_micro, r.settled_micro, r.data
		FROM proxy_requests r` + where + ` ORDER BY r.id DESC LIMIT ? OFFSET ?`
	args = append(args, f.PageSize, (f.Page-1)*f.PageSize)
	rows, err := s.db.QueryContext(ctx, query, args...)
	if err != nil {
		return nil, wrap("list requests", err)
	}
	out := make([]domain.RequestRecord, 0, f.PageSize)
	for rows.Next() {
		var rec domain.RequestRecord
		var started, raw string
		var reserved, settled sql.NullInt64
		if err := rows.Scan(&rec.ID, &rec.KeyID, &rec.RouteID, &started, &rec.Status, &reserved, &settled, &raw); err != nil {
			rows.Close()
			return nil, wrap("scan request", err)
		}
		rec.StartedAt = parseTime(started)
		rec.ReservedMicro = ptrIfValid(reserved)
		rec.SettledMicro = ptrIfValid(settled)
		if err := decodeJSON(raw, &rec.Data); err != nil {
			rows.Close()
			return nil, wrap("decode request", err)
		}
		normalizeRequestModels(&rec.Data, resolver)
		out = append(out, rec)
	}
	if err := rows.Err(); err != nil {
		rows.Close()
		return nil, wrap("list requests", err)
	}
	rows.Close()
	page := make([]*domain.RequestRecord, len(out))
	for i := range out {
		page[i] = &out[i]
	}
	if err := s.attachUpstreamActualCosts(ctx, page); err != nil {
		return nil, err
	}
	// FR-RT-047 / NFR-SEC-016：诊断原文只在管理员请求详情（GetRequest）返回。
	// 列表只保留既有 attempts 语义（数量/状态/错误码/usage/名称等），在响应副本上剔除
	// errorDetail*；不写库、不影响详情与计数/概览。
	for _, record := range page {
		stripAttemptErrorDetails(record)
	}
	return out, nil
}

// stripAttemptErrorDetails 清除列表响应副本中的失败诊断原文
// （data.attempts[].data.errorDetail/errorDetailSource/errorDetailTruncated，及
// 可能存在的顶层 attempts 同名字段）。名称与其他尝试字段保持不变。
func stripAttemptErrorDetails(record *domain.RequestRecord) {
	if record == nil {
		return
	}
	for i := range record.Data.Attempts {
		a := &record.Data.Attempts[i]
		a.Data.ErrorDetail = ""
		a.Data.ErrorDetailSource = ""
		a.Data.ErrorDetailTruncated = false
	}
	for i := range record.Attempts {
		a := &record.Attempts[i]
		a.Data.ErrorDetail = ""
		a.Data.ErrorDetailSource = ""
		a.Data.ErrorDetailTruncated = false
	}
}

// FR-BILL-035: attachUpstreamActualCosts adds exact upstream actual_cost totals only when every
// billed attempt for a request has been reconciled and has an actual amount.
func (s *Store) attachUpstreamActualCosts(ctx context.Context, records []*domain.RequestRecord) error {
	if len(records) == 0 {
		return nil
	}
	ids := make([]any, len(records))
	placeholders := make([]string, len(records))
	byID := make(map[int64]int, len(records))
	for i, record := range records {
		ids[i] = record.ID
		placeholders[i] = "?"
		byID[record.ID] = i
	}
	query := `SELECT p.request_id,
		CASE
			WHEN COUNT(*) = SUM(CASE WHEN p.status='matched' AND json_extract(p.billing, '$.costSource')='actual' AND json_type(p.billing, '$.actualCostUsd')='text' THEN 1 ELSE 0 END)
			THEN json_group_array(json_extract(p.billing, '$.actualCostUsd'))
			ELSE NULL
		END
		FROM billing_pending p WHERE p.request_id IN (` + strings.Join(placeholders, ",") + `)
		GROUP BY p.request_id`
	rows, err := s.db.QueryContext(ctx, query, ids...)
	if err != nil {
		return wrap("read request upstream actual cost", err)
	}
	defer rows.Close()
	for rows.Next() {
		var id int64
		var raw sql.NullString
		if err := rows.Scan(&id, &raw); err != nil {
			return wrap("scan request upstream actual cost", err)
		}
		if !raw.Valid || raw.String == "" {
			continue
		}
		var parts []*string
		if err := json.Unmarshal([]byte(raw.String), &parts); err != nil {
			return wrap("decode request upstream actual cost", err)
		}
		if total, ok := domain.SumCosts(parts...); ok {
			records[byID[id]].UpstreamActualCostUSD = total
		}
	}
	return wrap("read request upstream actual cost", rows.Err())
}

func (s *Store) CountRequests(ctx context.Context, f domain.RequestFilter) (int, error) {
	f = f.Normalize()
	resolver, err := s.ModelNameResolver(ctx)
	if err != nil {
		return 0, err
	}
	where, args, err := s.requestPredicate(ctx, f, resolver, "r")
	if err != nil {
		return 0, err
	}
	var n int
	err = s.db.QueryRowContext(ctx, `SELECT COUNT(*) FROM proxy_requests r`+where, args...).Scan(&n)
	return n, wrap("count requests", err)
}

func (s *Store) GetRequest(ctx context.Context, id int64) (domain.RequestRecord, error) {
	var rec domain.RequestRecord
	var started, raw string
	var reserved, settled sql.NullInt64
	err := s.db.QueryRowContext(ctx, `
		SELECT id, COALESCE(key_id,0), COALESCE(route_id,0), started_at, status, reserved_micro, settled_micro, data
		FROM proxy_requests WHERE id=?`, id).
		Scan(&rec.ID, &rec.KeyID, &rec.RouteID, &started, &rec.Status, &reserved, &settled, &raw)
	if err != nil {
		return rec, wrap("get request", err)
	}
	rec.StartedAt = parseTime(started)
	rec.ReservedMicro = ptrIfValid(reserved)
	rec.SettledMicro = ptrIfValid(settled)
	if err := decodeJSON(raw, &rec.Data); err != nil {
		return rec, wrap("decode request", err)
	}
	if err := s.attachUpstreamActualCosts(ctx, []*domain.RequestRecord{&rec}); err != nil {
		return rec, err
	}
	if resolver, err := s.ModelNameResolver(ctx); err != nil {
		return rec, err
	} else {
		normalizeRequestModels(&rec.Data, resolver)
	}
	attempts, err := s.ListAttempts(ctx, id)
	if err != nil {
		return rec, err
	}
	rec.Attempts = attempts
	rec.Data.Attempts = attempts
	// FR-RT-047：旧记录没有名称快照/诊断原文时，只按当前库 best-effort 回填名称；
	// 已保存名称优先，查不到实体时名称保持空串（由前端按语言回退 ID 占位），errorDetail 不补造。
	s.backfillRequestIdentityNames(ctx, &rec)
	return rec, nil
}

// ----------------------------- 名称回填（FR-RT-047） -----------------------------

// requestTokenIdentity 是回填尝试/候选身份时从当前库读到的上游 Key 链路事实。
type requestTokenIdentity struct {
	name      string
	accountID int64
	siteID    int64
}

// requestIdentityResolver 在一次请求详情读取内按 ID 缓存名称查询（同一 ID 只查一次）。
type requestIdentityResolver struct {
	store    *Store
	ctx      context.Context
	sites    map[int64]string
	accounts map[int64]string
	tokens   map[int64]requestTokenIdentity
}

func newRequestIdentityResolver(ctx context.Context, store *Store) *requestIdentityResolver {
	return &requestIdentityResolver{
		store:    store,
		ctx:      ctx,
		sites:    make(map[int64]string),
		accounts: make(map[int64]string),
		tokens:   make(map[int64]requestTokenIdentity),
	}
}

// siteName 按 ID 查当前站点名称；实体已删/查询失败返回空串（不写占位，前端本地化回退）。
func (r *requestIdentityResolver) siteName(id int64) string {
	if id <= 0 {
		return ""
	}
	if name, ok := r.sites[id]; ok {
		return name
	}
	name := ""
	if site, err := r.store.GetSite(r.ctx, id); err == nil {
		name = site.Name
	}
	r.sites[id] = name
	return name
}

// accountName 按 ID 查当前账号名称；实体已删/查询失败返回空串（不写占位）。
func (r *requestIdentityResolver) accountName(id int64) string {
	if id <= 0 {
		return ""
	}
	if name, ok := r.accounts[id]; ok {
		return name
	}
	name := ""
	if account, err := r.store.GetAccount(r.ctx, id); err == nil {
		name = account.Name
	}
	r.accounts[id] = name
	return name
}

// token 按 ID 查当前上游 Key（名称 + 所属账号/站点），用于 ID 缺失时沿 token 链路回填。
func (r *requestIdentityResolver) token(id int64) requestTokenIdentity {
	if id <= 0 {
		return requestTokenIdentity{}
	}
	if tok, ok := r.tokens[id]; ok {
		return tok
	}
	tok := requestTokenIdentity{}
	if token, err := r.store.GetToken(r.ctx, id); err == nil {
		tok = requestTokenIdentity{name: token.Name, accountID: token.AccountID, siteID: token.SiteID}
	}
	r.tokens[id] = tok
	return tok
}

// backfillRequestIdentityNames 为旧记录回填候选与尝试的站点/账号/上游 Key 名称快照：
//   - 仅当记录缺少名称时，才按 ID 用当前库名称回填（已保存快照优先，不被改名覆盖）；
//   - 尝试缺少站点/账号 ID 时，沿 tokenId 的当前账号/站点链路取 ID 再查名称；
//   - 只有查到真实名称才写入；实体缺失/已删除/查询失败/ID 缺失时保持空串（omitempty），
//     由管理台按当前语言本地化回退成 "站点 #id / 账号 #id / 上游 Key #id"；
//     后端不写中文占位，避免与前端名称+ID 拼装重复或被英文界面误用；
//   - 不触碰 errorDetail：旧记录没有原文就保持缺失，不补造、不回填原文。
//
// 只读、无表列/迁移。
func (s *Store) backfillRequestIdentityNames(ctx context.Context, rec *domain.RequestRecord) {
	if rec == nil {
		return
	}
	r := newRequestIdentityResolver(ctx, s)
	for i := range rec.Data.Decision.Candidates {
		c := &rec.Data.Decision.Candidates[i]
		var tok requestTokenIdentity
		if c.TokenID > 0 && (c.SiteName == "" || c.AccountName == "" || c.TokenName == "" || c.SiteID <= 0 || c.AccountID <= 0) {
			tok = r.token(c.TokenID)
		}
		siteID, accountID := c.SiteID, c.AccountID
		if siteID <= 0 {
			siteID = tok.siteID
		}
		if accountID <= 0 {
			accountID = tok.accountID
		}
		if c.SiteName == "" {
			c.SiteName = r.siteName(siteID)
		}
		if c.AccountName == "" {
			c.AccountName = r.accountName(accountID)
		}
		if c.TokenName == "" {
			c.TokenName = tok.name
		}
	}
	// GetRequest 把同一 attempts 切片同时挂到 rec.Attempts 与 rec.Data.Attempts，
	// 回填 rec.Attempts 即同时生效。
	for i := range rec.Attempts {
		a := &rec.Attempts[i]
		var tok requestTokenIdentity
		if a.TokenID > 0 && (a.Data.SiteName == "" || a.Data.AccountName == "" || a.Data.TokenName == "" || a.Data.SiteID <= 0 || a.Data.AccountID <= 0) {
			tok = r.token(a.TokenID)
		}
		siteID, accountID := a.Data.SiteID, a.Data.AccountID
		if siteID <= 0 {
			siteID = tok.siteID
		}
		if accountID <= 0 {
			accountID = tok.accountID
		}
		if a.Data.SiteName == "" {
			a.Data.SiteName = r.siteName(siteID)
		}
		if a.Data.AccountName == "" {
			a.Data.AccountName = r.accountName(accountID)
		}
		if a.Data.TokenName == "" {
			a.Data.TokenName = tok.name
		}
	}
}

// normalizeRequestModels 统一请求公开维度模型名；attempts.upstreamModel 保留原始上游名不在此处改写。
func normalizeRequestModels(data *domain.RequestData, resolver domain.ModelNameResolver) {
	data.Model = resolver.Canonical(data.Model)
	data.Platform = ""
	if data.Model != "" {
		data.Platform = domain.ModelPlatformFor(data.Model)
	}
	for i := range data.Decision.Candidates {
		data.Decision.Candidates[i].PublicModel = resolver.Canonical(data.Decision.Candidates[i].PublicModel)
	}
}

func (s *Store) ListAttempts(ctx context.Context, requestID int64) ([]domain.Attempt, error) {
	rows, err := s.db.QueryContext(ctx, `
		SELECT id, request_id, sequence, token_id, channel_id, status, data
		FROM proxy_attempts WHERE request_id=? ORDER BY sequence`, requestID)
	if err != nil {
		return nil, wrap("list attempts", err)
	}
	defer rows.Close()
	var out []domain.Attempt
	for rows.Next() {
		var a domain.Attempt
		var raw string
		if err := rows.Scan(&a.ID, &a.RequestID, &a.Sequence, &a.TokenID, &a.ChannelID, &a.Status, &raw); err != nil {
			return nil, wrap("scan attempt", err)
		}
		if err := decodeJSON(raw, &a.Data); err != nil {
			return nil, wrap("decode attempt", err)
		}
		out = append(out, a)
	}
	return out, wrap("list attempts", rows.Err())
}

func ptrIfValid(v sql.NullInt64) *int64 {
	if !v.Valid {
		return nil
	}
	x := v.Int64
	return &x
}

// RequestSummary 是 GET /requests/summary 的本地聚合（FR-RT-032 / MH-SPEC-10 §3.4）。
type RequestSummary struct {
	Total        int            `json:"total"`
	Switched     int            `json:"switched"`
	ByStatus     map[string]int `json:"byStatus"`
	Reasons      map[string]int `json:"reasons"`
	Models       map[string]int `json:"models"`
	InputTokens  int64          `json:"inputTokens"`
	OutputTokens int64          `json:"outputTokens"`
	UsageKnown   int            `json:"usageKnown"`
	AverageMS    int64          `json:"durationMs"`
}

func (s *Store) SummarizeRequests(ctx context.Context, f domain.RequestFilter) (RequestSummary, error) {
	f = f.Normalize()
	resolver, err := s.ModelNameResolver(ctx)
	if err != nil {
		return RequestSummary{}, err
	}
	where, args, err := s.requestPredicate(ctx, f, resolver, "r")
	if err != nil {
		return RequestSummary{}, err
	}
	out := RequestSummary{
		ByStatus: map[string]int{}, Reasons: map[string]int{}, Models: map[string]int{},
	}
	var totalMS int64
	if err := s.db.QueryRowContext(ctx, `
		SELECT COUNT(*), COALESCE(SUM(r.switched),0),
		       COALESCE(SUM(CASE WHEN r.usage_known=1 THEN r.prompt_tokens ELSE 0 END),0),
		       COALESCE(SUM(CASE WHEN r.usage_known=1 THEN r.completion_tokens ELSE 0 END),0),
		       COALESCE(SUM(r.usage_known),0), COALESCE(SUM(r.duration_ms),0)
		FROM proxy_requests r`+where, args...).
		Scan(&out.Total, &out.Switched, &out.InputTokens, &out.OutputTokens, &out.UsageKnown, &totalMS); err != nil {
		return RequestSummary{}, wrap("summarize requests totals", err)
	}
	if out.Total > 0 {
		out.AverageMS = totalMS / int64(out.Total)
	}

	rows, err := s.db.QueryContext(ctx, `
		SELECT r.status, COUNT(*) FROM proxy_requests r`+where+` GROUP BY r.status`, args...)
	if err != nil {
		return RequestSummary{}, wrap("summarize request statuses", err)
	}
	for rows.Next() {
		var status string
		var n int
		if err := rows.Scan(&status, &n); err != nil {
			rows.Close()
			return RequestSummary{}, wrap("scan request status summary", err)
		}
		out.ByStatus[status] = n
	}
	if err := rows.Err(); err != nil {
		rows.Close()
		return RequestSummary{}, wrap("iterate request status summary", err)
	}
	rows.Close()

	rows, err = s.db.QueryContext(ctx, `
		SELECT r.model_norm, COUNT(*) FROM proxy_requests r`+where+` GROUP BY r.model_norm`, args...)
	if err != nil {
		return RequestSummary{}, wrap("summarize request models", err)
	}
	for rows.Next() {
		var raw string
		var n int
		if err := rows.Scan(&raw, &n); err != nil {
			rows.Close()
			return RequestSummary{}, wrap("scan request model summary", err)
		}
		out.Models[resolver.Canonical(raw)] += n
	}
	if err := rows.Err(); err != nil {
		rows.Close()
		return RequestSummary{}, wrap("iterate request model summary", err)
	}
	rows.Close()

	// 选路快照的候选原因仍在 data JSON 中；只对已经由 SQL 过滤后的请求做 JSON1 聚合，
	// 不再把完整 data 读入 Go。原因码口径与旧实现一致：非 eligible 的候选逐条计数。
	reasonArgs := append(append([]any(nil), args...), domain.ReasonEligible)
	rows, err = s.db.QueryContext(ctx, `
		SELECT COALESCE(json_extract(c.value, '$.reason'), ''), COUNT(*)
		FROM proxy_requests r, json_each(r.data, '$.decision.candidates') c`+
		where+` AND COALESCE(json_extract(c.value, '$.reason'), '') <> ? GROUP BY 1`, reasonArgs...)
	if err != nil {
		return RequestSummary{}, wrap("summarize request reasons", err)
	}
	for rows.Next() {
		var reason string
		var n int
		if err := rows.Scan(&reason, &n); err != nil {
			rows.Close()
			return RequestSummary{}, wrap("scan request reason summary", err)
		}
		out.Reasons[reason] = n
	}
	if err := rows.Err(); err != nil {
		rows.Close()
		return RequestSummary{}, wrap("iterate request reason summary", err)
	}
	rows.Close()
	return out, nil
}

// ----------------------------- 冷却与全局设置 -----------------------------

func (s *Store) ListActiveCooldowns(ctx context.Context, now time.Time) ([]domain.Cooldown, error) {
	rows, err := s.db.QueryContext(ctx, `
		SELECT scope, until_at, reason FROM gateway_cooldowns
		WHERE until_at > ? ORDER BY scope`, FormatTime(now))
	if err != nil {
		return nil, wrap("list cooldowns", err)
	}
	defer rows.Close()
	var out []domain.Cooldown
	for rows.Next() {
		var c domain.Cooldown
		var until string
		var reason sql.NullString
		if err := rows.Scan(&c.Scope, &until, &reason); err != nil {
			return nil, wrap("scan cooldown", err)
		}
		c.UntilAt = parseTime(until)
		c.Reason = reason.String
		out = append(out, c)
	}
	return out, wrap("list cooldowns", rows.Err())
}

// PurgeExpiredCooldowns 由后台维护循环调用；读路径只做 SELECT，避免每个请求都
// 在唯一写连接上开启一次 DELETE 事务（FR-RT-025 / NFR-PERF-002）。
func (s *Store) PurgeExpiredCooldowns(ctx context.Context, now time.Time) error {
	_, err := s.db.ExecContext(ctx, `DELETE FROM gateway_cooldowns WHERE until_at <= ?`, FormatTime(now))
	return wrap("purge cooldowns", err)
}

func (s *Store) SetCooldown(ctx context.Context, scope string, until time.Time, reason string) error {
	_, err := s.db.ExecContext(ctx, `
		INSERT INTO gateway_cooldowns(scope, until_at, reason) VALUES(?,?,?)
		ON CONFLICT(scope) DO UPDATE SET until_at=excluded.until_at, reason=excluded.reason`,
		scope, FormatTime(until), nullString(reason))
	return wrap("set cooldown", err)
}

// ResetCooldown 记录人工解除（写入 gateway_cooldown_resets 供审计），并删除冷却。
func (s *Store) ResetCooldown(ctx context.Context, scope string) error {
	tx, err := s.db.BeginTx(ctx, nil)
	if err != nil {
		return wrap("begin reset cooldown", err)
	}
	defer tx.Rollback()
	if _, err := tx.ExecContext(ctx, `DELETE FROM gateway_cooldowns WHERE scope=?`, scope); err != nil {
		return wrap("delete cooldown", err)
	}
	if _, err := tx.ExecContext(ctx, `
		INSERT INTO gateway_cooldown_resets(scope, at) VALUES(?,?)
		ON CONFLICT(scope) DO UPDATE SET at=excluded.at`, scope, nowString()); err != nil {
		return wrap("record cooldown reset", err)
	}
	return wrap("commit reset cooldown", tx.Commit())
}

func (s *Store) GetGatewaySettings(ctx context.Context) (domain.GatewaySettings, error) {
	out := domain.DefaultGatewaySettings()
	rows, err := s.db.QueryContext(ctx, `SELECT name, value FROM gateway_settings`)
	if err != nil {
		return out, wrap("get gateway settings", err)
	}
	defer rows.Close()
	for rows.Next() {
		var name, value string
		if err := rows.Scan(&name, &value); err != nil {
			return out, wrap("scan gateway settings", err)
		}
		switch name {
		case "gate.policy":
			if value != "" {
				out.GatePolicy = value
			}
		case "capability.softTtl":
			seconds, err := strconv.Atoi(value)
			if err == nil && seconds > 0 {
				out.CapabilitySoftTTL = seconds
			}
		}
	}
	return out, wrap("get gateway settings", rows.Err())
}

func (s *Store) PutGatewaySettings(ctx context.Context, settings domain.GatewaySettings) error {
	tx, err := s.db.BeginTx(ctx, nil)
	if err != nil {
		return wrap("begin gateway settings", err)
	}
	defer tx.Rollback()
	for name, value := range map[string]string{
		"gate.policy":        settings.GatePolicy,
		"capability.softTtl": strconv.Itoa(settings.CapabilitySoftTTL),
	} {
		if _, err := tx.ExecContext(ctx, `
			INSERT INTO gateway_settings(name, value) VALUES(?,?)
			ON CONFLICT(name) DO UPDATE SET value=excluded.value`, name, value); err != nil {
			return wrap("put gateway settings", err)
		}
	}
	return wrap("commit gateway settings", tx.Commit())
}
