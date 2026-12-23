package persistence

import (
	"context"
	"database/sql"
	"errors"
	"fmt"
	"sort"
	"strings"
	"time"

	"modelharbor/internal/domain"
)

// FR-POOL-040 / DEC-041：按分发 Key 生效的模型映射持久化与静态预检。
// 全局 model_name_mappings 已退役；本文件只读写 downstream_key_model_mappings。

// ----------------------------- CRUD -----------------------------

func scanKeyModelMapping(scanner interface{ Scan(...any) error }) (domain.KeyModelMapping, error) {
	var m domain.KeyModelMapping
	var created, updated string
	if err := scanner.Scan(&m.ID, &m.KeyID, &m.SourceModel, &m.TargetModel, &created, &updated); err != nil {
		return m, err
	}
	m.CreatedAt = parseTime(created)
	m.UpdatedAt = parseTime(updated)
	return m, nil
}

func (s *Store) ListKeyModelMappingsByKey(ctx context.Context, keyID int64) ([]domain.KeyModelMapping, error) {
	rows, err := s.db.QueryContext(ctx, `
		SELECT id, key_id, source_model, target_model, created_at, updated_at
		FROM downstream_key_model_mappings WHERE key_id=? ORDER BY source_model, id`, keyID)
	if err != nil {
		return nil, wrap("list key model mappings", err)
	}
	defer rows.Close()
	out := make([]domain.KeyModelMapping, 0)
	for rows.Next() {
		m, err := scanKeyModelMapping(rows)
		if err != nil {
			return nil, wrap("scan key model mapping", err)
		}
		out = append(out, m)
	}
	return out, wrap("iterate key model mappings", rows.Err())
}

func (s *Store) GetKeyModelMapping(ctx context.Context, id int64) (domain.KeyModelMapping, error) {
	row := s.db.QueryRowContext(ctx, `
		SELECT id, key_id, source_model, target_model, created_at, updated_at
		FROM downstream_key_model_mappings WHERE id=?`, id)
	m, err := scanKeyModelMapping(row)
	if err != nil {
		return m, wrap("get key model mapping", err)
	}
	return m, nil
}

// ResolveKeyModelMapping 是请求热路径的单次索引查询：只取 (key_id, source_model) 的显式规则。
// 没命中不是错误（返回 nil,nil），由调用方直通；数据库故障必须向上传播，不能静默当直通。
func (s *Store) ResolveKeyModelMapping(ctx context.Context, keyID int64, source string) (*domain.KeyModelMapping, error) {
	row := s.db.QueryRowContext(ctx, `
		SELECT id, key_id, source_model, target_model, created_at, updated_at
		FROM downstream_key_model_mappings WHERE key_id=? AND source_model=?`, keyID, source)
	m, err := scanKeyModelMapping(row)
	if errors.Is(err, sql.ErrNoRows) || errors.Is(err, ErrNotFound) {
		return nil, nil
	}
	if err != nil {
		return nil, wrap("resolve key model mapping", err)
	}
	return &m, nil
}

// KeyMappingValidationError 保留领域错误（可直接映射 4xx），同时区分 Key 不存在等仓储错误。
func (s *Store) validateKeyModelMapping(ctx context.Context, keyID int64, rawSource, rawTarget string, now time.Time) (domain.KeyPolicy, domain.KeyModelMapping, error) {
	source, target, invalid := domain.ValidateKeyModelMappingShape(rawSource, rawTarget)
	if invalid != nil {
		return domain.KeyPolicy{}, domain.KeyModelMapping{}, invalid
	}
	key, err := s.GetKey(ctx, keyID)
	if err != nil {
		return domain.KeyPolicy{}, domain.KeyModelMapping{}, err
	}
	if !domain.KeyModelMappingAllowedSource(key, source) {
		return key, domain.KeyModelMapping{}, domain.Invalid(domain.CodeModelMappingSourceDenied,
			"请求名 %s 不在本 Key 的准入范围内", source)
	}
	inspector := NewKeyMappingInspector(s, now)
	info, err := inspector.TargetInfo(ctx, key, target)
	if err != nil {
		return key, domain.KeyModelMapping{}, err
	}
	if !info.Eligible {
		return key, domain.KeyModelMapping{}, domain.Invalid(domain.CodeModelMappingTargetUnavailable,
			"目标 %s 当前不可用：%s", target, info.ReasonMessage)
	}
	return key, domain.KeyModelMapping{KeyID: key.ID, SourceModel: source, TargetModel: target}, nil
}

// CreateKeyModelMapping 新增 Key 级显式映射；同 Key 同名重复返回 ErrDuplicate。
// 只写映射表，不改写路由目录或历史账本。
func (s *Store) CreateKeyModelMapping(ctx context.Context, keyID int64, rawSource, rawTarget string, now time.Time) (domain.KeyModelMapping, error) {
	_, item, err := s.validateKeyModelMapping(ctx, keyID, rawSource, rawTarget, now)
	if err != nil {
		return domain.KeyModelMapping{}, err
	}
	stamp := now.UTC().Format(time.RFC3339Nano)
	res, err := s.db.ExecContext(ctx, `
		INSERT INTO downstream_key_model_mappings(key_id, source_model, target_model, created_at, updated_at)
		VALUES(?,?,?,?,?)`, item.KeyID, item.SourceModel, item.TargetModel, stamp, stamp)
	if err != nil {
		return domain.KeyModelMapping{}, wrap("create key model mapping", err)
	}
	id, err := res.LastInsertId()
	if err != nil {
		return domain.KeyModelMapping{}, wrap("key model mapping id", err)
	}
	return s.GetKeyModelMapping(ctx, id)
}

// UpdateKeyModelMapping 原地修改某条映射的请求名/目标；Key 归属不可改。
func (s *Store) UpdateKeyModelMapping(ctx context.Context, id int64, rawSource, rawTarget string, now time.Time) (domain.KeyModelMapping, error) {
	current, err := s.GetKeyModelMapping(ctx, id)
	if err != nil {
		return domain.KeyModelMapping{}, err
	}
	_, next, err := s.validateKeyModelMapping(ctx, current.KeyID, rawSource, rawTarget, now)
	if err != nil {
		return domain.KeyModelMapping{}, err
	}
	_, err = s.db.ExecContext(ctx, `
		UPDATE downstream_key_model_mappings SET source_model=?, target_model=?, updated_at=? WHERE id=?`,
		next.SourceModel, next.TargetModel, now.UTC().Format(time.RFC3339Nano), id)
	if err != nil {
		return domain.KeyModelMapping{}, wrap("update key model mapping", err)
	}
	return s.GetKeyModelMapping(ctx, id)
}

// DeleteKeyModelMapping 删除后该 Key 对该请求名立即恢复直通；不影响其他 Key。
func (s *Store) DeleteKeyModelMapping(ctx context.Context, id int64) error {
	res, err := s.db.ExecContext(ctx, `DELETE FROM downstream_key_model_mappings WHERE id=?`, id)
	if err != nil {
		return wrap("delete key model mapping", err)
	}
	n, err := res.RowsAffected()
	if err != nil {
		return wrap("delete key model mapping rows", err)
	}
	if n == 0 {
		return ErrNotFound
	}
	return nil
}

// ----------------------------- 静态目标预检 -----------------------------

// KeyMappingInspector 在一次管理台请求内缓存上游 Key 的静态状态与倍率窗口计算结果。
// 它只用于管理台预检；不参与网关真实选路，也不代表健康/冷却/协议证据成立。
type KeyMappingInspector struct {
	store  *Store
	now    time.Time
	tokens map[int64]*mappingTokenFacts
}

type mappingTokenFacts struct {
	tokenEnabled   bool
	accountEnabled bool
	siteEnabled    bool
	rate           *float64
}

func NewKeyMappingInspector(store *Store, now time.Time) *KeyMappingInspector {
	return &KeyMappingInspector{store: store, now: now, tokens: map[int64]*mappingTokenFacts{}}
}

func (i *KeyMappingInspector) tokenFacts(ctx context.Context, tokenID int64) (*mappingTokenFacts, error) {
	if f, ok := i.tokens[tokenID]; ok {
		return f, nil
	}
	f := &mappingTokenFacts{}
	token, err := i.store.GetToken(ctx, tokenID)
	if err != nil {
		return nil, err
	}
	f.tokenEnabled = token.Enabled
	account, err := i.store.GetAccount(ctx, token.AccountID)
	if err != nil {
		return nil, err
	}
	f.accountEnabled = account.Enabled
	site, err := i.store.GetSite(ctx, account.SiteID)
	if err != nil {
		return nil, err
	}
	f.siteEnabled = site.Enabled
	settings, err := i.store.GetTokenSettings(ctx, tokenID)
	if err != nil {
		return nil, err
	}
	rate, _ := settings.WindowRate(i.now)
	f.rate = rate
	i.tokens[tokenID] = f
	return f, nil
}

type mappingChannelStatic struct {
	tokenID int64
	active  bool
}

func (i *KeyMappingInspector) routeChannels(ctx context.Context, routeID int64) ([]mappingChannelStatic, error) {
	rows, err := i.store.db.QueryContext(ctx, `
		SELECT c.token_id, c.enabled, t.enabled, a.enabled, s.enabled
		FROM route_channels c
		JOIN account_tokens t ON t.id=c.token_id
		JOIN accounts a ON a.id=t.account_id
		JOIN sites s ON s.id=a.site_id
		WHERE c.route_id=? ORDER BY c.id`, routeID)
	if err != nil {
		return nil, wrap("load mapping target channels", err)
	}
	defer rows.Close()
	var out []mappingChannelStatic
	for rows.Next() {
		var tokenID int64
		var c, t, a, s int
		if err := rows.Scan(&tokenID, &c, &t, &a, &s); err != nil {
			return nil, wrap("scan mapping target channel", err)
		}
		out = append(out, mappingChannelStatic{tokenID: tokenID, active: c != 0 && t != 0 && a != 0 && s != 0})
	}
	return out, wrap("iterate mapping target channels", rows.Err())
}

func (i *KeyMappingInspector) infoForRoute(ctx context.Context, key domain.KeyPolicy, route domain.Route) (domain.KeyModelTargetInfo, error) {
	id := route.ID
	info := domain.KeyModelTargetInfo{
		RouteID: &id, Enabled: route.Enabled, UpstreamNames: []string{}, RateMin: nil, RateMax: nil,
	}
	seenName := map[string]bool{}
	for _, ch := range route.Channels {
		if !seenName[ch.UpstreamModel] {
			seenName[ch.UpstreamModel] = true
			info.UpstreamNames = append(info.UpstreamNames, ch.UpstreamModel)
		}
	}
	sort.Strings(info.UpstreamNames)
	channels, err := i.routeChannels(ctx, route.ID)
	if err != nil {
		return info, err
	}
	var rateMin, rateMax float64
	rateSeen := false
	for _, ch := range channels {
		if !ch.active {
			continue
		}
		f, err := i.tokenFacts(ctx, ch.tokenID)
		if err != nil {
			return info, err
		}
		if !f.tokenEnabled || !f.accountEnabled || !f.siteEnabled {
			continue
		}
		info.ActiveChannels++
		if f.rate != nil {
			if !rateSeen || *f.rate < rateMin {
				rateMin = *f.rate
			}
			if !rateSeen || *f.rate > rateMax {
				rateMax = *f.rate
			}
			rateSeen = true
		}
		if ok, _ := key.RateWithin(f.rate); ok {
			info.RatePassChannels++
		}
	}
	if rateSeen {
		minCopy, maxCopy := rateMin, rateMax
		info.RateMin, info.RateMax = &minCopy, &maxCopy
	}
	// 原因优先级：准入范围 → 路由启停 → 可用通道 → 倍率窗口。
	switch {
	case !domain.KeyModelMappingAllowedSource(key, route.Name):
		info.ReasonCode, info.ReasonMessage = domain.ModelMappingTargetNotAllowed, "目标不在本 Key 的准入范围"
	case !route.Enabled:
		info.ReasonCode, info.ReasonMessage = domain.ModelMappingRouteDisabled, "目标路由已停用"
	case info.ActiveChannels == 0:
		info.ReasonCode, info.ReasonMessage = domain.ModelMappingNoActiveChannel, "目标路由没有已启用的通道"
	case info.RatePassChannels == 0:
		info.ReasonCode, info.ReasonMessage = domain.ModelMappingNoRateMatch, "目标通道的生效倍率全部超出本 Key 的允许范围"
	default:
		info.Eligible = true
	}
	return info, nil
}

// TargetInfo 对单个规范目标名做静态预检；目标不存在不返回错误，而是 eligible=false。
func (i *KeyMappingInspector) TargetInfo(ctx context.Context, key domain.KeyPolicy, target string) (domain.KeyModelTargetInfo, error) {
	route, err := i.store.GetRouteByName(ctx, target)
	if errors.Is(err, ErrNotFound) {
		return domain.KeyModelTargetInfo{RouteID: nil, UpstreamNames: []string{}, ReasonCode: domain.ModelMappingTargetNotFound, ReasonMessage: "目标路由不存在"}, nil
	}
	if err != nil {
		return domain.KeyModelTargetInfo{}, err
	}
	return i.infoForRoute(ctx, key, route)
}

// ListKeyModelTargetOptions 返回真实路由目录（含不可用项与原因），服务端搜索/分页。
func (s *Store) ListKeyModelTargetOptions(ctx context.Context, keyID int64, q string, page, pageSize int, now time.Time) ([]domain.KeyModelTargetOption, int, error) {
	key, err := s.GetKey(ctx, keyID)
	if err != nil {
		return nil, 0, err
	}
	routes, err := s.ListRoutes(ctx)
	if err != nil {
		return nil, 0, err
	}
	inspector := NewKeyMappingInspector(s, now)
	needle := strings.ToLower(strings.TrimSpace(q))
	items := make([]domain.KeyModelTargetOption, 0, len(routes))
	for _, route := range routes {
		info, err := inspector.infoForRoute(ctx, key, route)
		if err != nil {
			return nil, 0, err
		}
		if needle != "" {
			matched := strings.Contains(route.Name, needle) || strings.Contains(fmt.Sprintf("#%d", route.ID), needle)
			if !matched {
				for _, upstream := range info.UpstreamNames {
					if strings.Contains(strings.ToLower(upstream), needle) {
						matched = true
						break
					}
				}
			}
			if !matched {
				continue
			}
		}
		items = append(items, domain.KeyModelTargetOption{Name: route.Name, KeyModelTargetInfo: info})
	}
	// 可用项优先，其次倍率匹配通道多者优先，再按路由 ID；稳定分页。
	sort.SliceStable(items, func(a, b int) bool {
		if items[a].Eligible != items[b].Eligible {
			return items[a].Eligible
		}
		if items[a].Eligible && items[a].RatePassChannels != items[b].RatePassChannels {
			return items[a].RatePassChannels > items[b].RatePassChannels
		}
		aid, bid := int64(0), int64(0)
		if items[a].RouteID != nil {
			aid = *items[a].RouteID
		}
		if items[b].RouteID != nil {
			bid = *items[b].RouteID
		}
		return aid < bid
	})
	total := len(items)
	page, pageSize, totalPages, start, end := clampPage(total, page, pageSize)
	_ = totalPages
	if start >= total {
		return []domain.KeyModelTargetOption{}, total, nil
	}
	out := make([]domain.KeyModelTargetOption, 0, end-start)
	out = append(out, items[start:end]...)
	_ = page
	return out, total, nil
}

// ----------------------------- 管理台分页视图 -----------------------------

func clampPage(total, page, pageSize int) (int, int, int, int, int) {
	if page < 1 {
		page = 1
	}
	if pageSize <= 0 {
		pageSize = 10
	}
	totalPages := (total + pageSize - 1) / pageSize
	if totalPages < 1 {
		totalPages = 1
	}
	if page > totalPages {
		page = totalPages
	}
	start := (page - 1) * pageSize
	if start > total {
		start = total
	}
	end := start + pageSize
	if end > total {
		end = total
	}
	return page, pageSize, totalPages, start, end
}

// keyTrafficAgg 按 (key, requested model) 聚合历史请求状态计数；用于列表页与 Key 统计。
func (s *Store) keyTrafficAgg(ctx context.Context, keyIDs []int64) (map[int64]map[string]*domain.KeyModelTraffic, error) {
	out := map[int64]map[string]*domain.KeyModelTraffic{}
	if len(keyIDs) == 0 {
		return out, nil
	}
	placeholders := make([]string, len(keyIDs))
	args := make([]any, len(keyIDs))
	for idx, id := range keyIDs {
		placeholders[idx] = "?"
		args[idx] = id
	}
	rows, err := s.db.QueryContext(ctx, `
		SELECT key_id, model_norm, COALESCE(json_extract(data,'$.protocol'),''), status, COUNT(*)
		FROM proxy_requests
		WHERE key_id IN (`+strings.Join(placeholders, ",")+`) AND model_norm <> ''
		GROUP BY key_id, model_norm, COALESCE(json_extract(data,'$.protocol'),''), status
		ORDER BY key_id, model_norm, COALESCE(json_extract(data,'$.protocol'),''), status`, args...)
	if err != nil {
		return nil, wrap("aggregate key model traffic", err)
	}
	defer rows.Close()
	for rows.Next() {
		var keyID int64
		var model, protocol, status string
		var n int
		if err := rows.Scan(&keyID, &model, &protocol, &status, &n); err != nil {
			return nil, wrap("scan key model traffic", err)
		}
		perKey := out[keyID]
		if perKey == nil {
			perKey = map[string]*domain.KeyModelTraffic{}
			out[keyID] = perKey
		}
		tr := perKey[model]
		if tr == nil {
			tr = &domain.KeyModelTraffic{Protocols: []string{}}
			perKey[model] = tr
		}
		tr.Total += n
		switch status {
		case domain.RequestSucceeded:
			tr.Succeeded += n
		case domain.RequestFailed:
			tr.Failed += n
		case domain.RequestUnknown:
			tr.OutcomeUnknown += n
		case domain.RequestCancelled:
			tr.Cancelled += n
		case domain.RequestRunning:
			tr.Running += n
		}
		if protocol != "" {
			found := false
			for _, p := range tr.Protocols {
				if p == protocol {
					found = true
					break
				}
			}
			if !found {
				tr.Protocols = append(tr.Protocols, protocol)
			}
		}
	}
	return out, wrap("iterate key model traffic", rows.Err())
}

func (s *Store) mappingCounts(ctx context.Context, keyIDs []int64) (map[int64]int, error) {
	out := map[int64]int{}
	if len(keyIDs) == 0 {
		return out, nil
	}
	placeholders := make([]string, len(keyIDs))
	args := make([]any, len(keyIDs))
	for idx, id := range keyIDs {
		placeholders[idx] = "?"
		args[idx] = id
	}
	rows, err := s.db.QueryContext(ctx, `
		SELECT key_id, COUNT(*) FROM downstream_key_model_mappings
		WHERE key_id IN (`+strings.Join(placeholders, ",")+`) GROUP BY key_id`, args...)
	if err != nil {
		return nil, wrap("count key model mappings", err)
	}
	defer rows.Close()
	for rows.Next() {
		var id int64
		var n int
		if err := rows.Scan(&id, &n); err != nil {
			return nil, wrap("scan key model mapping count", err)
		}
		out[id] = n
	}
	return out, wrap("iterate key model mapping counts", rows.Err())
}

func displayScope(p domain.KeyPolicy) domain.ModelScope {
	if p.Scope != nil {
		s := p.Scope.Normalize()
		if s.Allow == nil {
			s.Allow = []string{}
		}
		if s.Exclude == nil {
			s.Exclude = []string{}
		}
		return s
	}
	// 兼容旧版 models 精确名单：空名单=all；非空=allow 精确名单。
	if len(p.Models) == 0 {
		return domain.ModelScope{Mode: "all", Allow: []string{}, Exclude: []string{}}
	}
	return domain.ModelScope{Mode: "allow", Allow: append([]string(nil), p.Models...), Exclude: []string{}}
}

func buildKeyScopeKey(p domain.KeyPolicy, traffic map[string]*domain.KeyModelTraffic, mappingCount int) domain.KeyScopeKey {
	stats := domain.KeyScopeStats{ModelCount: len(traffic), MappingCount: mappingCount}
	for _, tr := range traffic {
		stats.RequestCount += tr.Total
		stats.Succeeded += tr.Succeeded
		stats.Failed += tr.Failed
		stats.OutcomeUnknown += tr.OutcomeUnknown
		stats.Cancelled += tr.Cancelled
		stats.Running += tr.Running
	}
	return domain.KeyScopeKey{
		ID: p.ID, Name: p.Name, Prefix: p.Prefix, Enabled: p.Enabled, Revoked: p.Revoked,
		MinRate: p.MinRate, MaxRate: p.MaxRate, Strategy: p.Strategy, Version: p.Version,
		Scope: displayScope(p), CreatedAt: p.CreatedAt, Stats: stats,
	}
}

// ListKeyModelMappingKeys 服务端搜索并分页分发 Key 卡片；只对当前页计算真实流量统计。
func (s *Store) ListKeyModelMappingKeys(ctx context.Context, q string, page, pageSize int) ([]domain.KeyScopeKey, int, int, int, int, error) {
	all, err := s.ListKeys(ctx)
	if err != nil {
		return nil, 0, 0, 0, 0, err
	}
	needle := strings.ToLower(strings.TrimSpace(q))
	filtered := make([]domain.KeyPolicy, 0, len(all))
	for _, p := range all {
		if needle == "" || strings.Contains(strings.ToLower(p.Name), needle) || strings.Contains(strings.ToLower(p.Prefix), needle) || strings.Contains(fmt.Sprintf("%d", p.ID), needle) {
			filtered = append(filtered, p)
		}
	}
	total := len(filtered)
	page, pageSize, totalPages, start, end := clampPage(total, page, pageSize)
	if start >= total {
		return []domain.KeyScopeKey{}, total, page, pageSize, totalPages, nil
	}
	pageKeys := filtered[start:end]
	ids := make([]int64, len(pageKeys))
	for idx, p := range pageKeys {
		ids[idx] = p.ID
	}
	traffic, err := s.keyTrafficAgg(ctx, ids)
	if err != nil {
		return nil, 0, 0, 0, 0, err
	}
	counts, err := s.mappingCounts(ctx, ids)
	if err != nil {
		return nil, 0, 0, 0, 0, err
	}
	items := make([]domain.KeyScopeKey, 0, len(pageKeys))
	for _, p := range pageKeys {
		perModel := traffic[p.ID]
		if perModel == nil {
			perModel = map[string]*domain.KeyModelTraffic{}
		}
		items = append(items, buildKeyScopeKey(p, perModel, counts[p.ID]))
	}
	return items, total, page, pageSize, totalPages, nil
}

// GetKeyModelMappingRows 返回某把 Key 的「有流量请求名 ∪ 显式映射源名」分页行。
// 搜索、排序、分页都在服务端完成；不返回整库数据让浏览器切片。
func (s *Store) GetKeyModelMappingRows(ctx context.Context, keyID int64, q string, page, pageSize int, now time.Time) (domain.KeyScopeKey, []domain.KeyModelRow, int, int, int, int, domain.KeyModelMappingSummary, error) {
	var summary domain.KeyModelMappingSummary
	key, err := s.GetKey(ctx, keyID)
	if err != nil {
		return domain.KeyScopeKey{}, nil, 0, 0, 0, 0, summary, err
	}
	agg, err := s.keyTrafficAgg(ctx, []int64{keyID})
	if err != nil {
		return domain.KeyScopeKey{}, nil, 0, 0, 0, 0, summary, err
	}
	traffic := agg[keyID]
	if traffic == nil {
		traffic = map[string]*domain.KeyModelTraffic{}
	}
	mappings, err := s.ListKeyModelMappingsByKey(ctx, keyID)
	if err != nil {
		return domain.KeyScopeKey{}, nil, 0, 0, 0, 0, summary, err
	}
	bySource := make(map[string]domain.KeyModelMapping, len(mappings))
	for _, m := range mappings {
		bySource[m.SourceModel] = m
	}
	scopeKey := buildKeyScopeKey(key, traffic, len(mappings))
	summary.ObservedModelCount = len(traffic)
	summary.ExplicitMappingCount = len(mappings)
	sourceSet := map[string]bool{}
	for src := range traffic {
		sourceSet[src] = true
	}
	for src := range bySource {
		sourceSet[src] = true
	}
	summary.RowCount = len(sourceSet)
	inspector := NewKeyMappingInspector(s, now)
	infoCache := map[string]domain.KeyModelTargetInfo{}
	targetInfo := func(name string) (domain.KeyModelTargetInfo, error) {
		if info, ok := infoCache[name]; ok {
			return info, nil
		}
		info, err := inspector.TargetInfo(ctx, key, name)
		if err != nil {
			return info, err
		}
		infoCache[name] = info
		return info, nil
	}
	needle := strings.ToLower(strings.TrimSpace(q))
	rows := make([]domain.KeyModelRow, 0, len(sourceSet))
	for src := range sourceSet {
		m, mapped := bySource[src]
		tr := domain.KeyModelTraffic{Protocols: []string{}}
		if observed, ok := traffic[src]; ok && observed != nil {
			tr = *observed
			if tr.Protocols == nil {
				tr.Protocols = []string{}
			}
		}
		row := domain.KeyModelRow{SourceModel: src, Mapped: mapped, SourceAllowed: domain.KeyModelMappingAllowedSource(key, src), Traffic: tr}
		if mapped {
			id := m.ID
			created, updated := m.CreatedAt, m.UpdatedAt
			row.MappingID = &id
			row.TargetModel = m.TargetModel
			row.CreatedAt, row.UpdatedAt = &created, &updated
		} else {
			row.TargetModel = src
		}
		if needle != "" && !strings.Contains(src, needle) && !strings.Contains(row.TargetModel, needle) {
			continue
		}
		info, err := targetInfo(row.TargetModel)
		if err != nil {
			return domain.KeyScopeKey{}, nil, 0, 0, 0, 0, summary, err
		}
		row.Target = info
		rows = append(rows, row)
	}
	sort.SliceStable(rows, func(a, b int) bool {
		ta, tb := rows[a].Traffic.Total, rows[b].Traffic.Total
		if ta != tb {
			return ta > tb
		}
		return rows[a].SourceModel < rows[b].SourceModel
	})
	total := len(rows)
	page, pageSize, totalPages, start, end := clampPage(total, page, pageSize)
	if start >= total {
		return scopeKey, []domain.KeyModelRow{}, total, page, pageSize, totalPages, summary, nil
	}
	items := make([]domain.KeyModelRow, 0, end-start)
	items = append(items, rows[start:end]...)
	return scopeKey, items, total, page, pageSize, totalPages, summary, nil
}
