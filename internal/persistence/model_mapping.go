package persistence

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"sort"

	"modelharbor/internal/domain"
)

// DEC-042 / FR-POOL-040：全局 model_name_mappings 已退役为只保留历史数据的旧表。
// 运行时的真实路由改写由 Key 级映射（key_model_mapping.go）完成；这里只保留
// 名称的 trim + lower 归一，以及启动时按大小写归一合并存量路由的历史逻辑。

// ModelNameResolver 返回空的展示/路由归一解析器（只做小写裁剪），永不再读取旧全局映射表。
func (s *Store) ModelNameResolver(ctx context.Context) (domain.ModelNameResolver, error) {
	return domain.ModelNameResolver{}, nil
}

// ResolveModelName 把历史原始名归一为规范基础形式；不再有任何全局别名链。
func (s *Store) ResolveModelName(ctx context.Context, name string) (string, error) {
	return domain.NormalizeModelName(name), nil
}

// ReconcileModelNames 在启动时按当前映射/大小写归一存量路由与渠道；幂等。
func (s *Store) ReconcileModelNames(ctx context.Context) error {
	tx, err := s.db.BeginTx(ctx, nil)
	if err != nil {
		return wrap("begin reconcile model names", err)
	}
	defer tx.Rollback()
	changed, err := reconcileModelNamesTx(ctx, tx)
	if err != nil {
		return err
	}
	if err := tx.Commit(); err != nil {
		return wrap("commit reconcile model names", err)
	}
	if changed {
		_, err = s.BumpCatalog(ctx)
	}
	return err
}

type reconcileRoute struct {
	ID        int64
	Name      string
	Strategy  string
	Enabled   bool
	CreatedAt string
}

type reconcileChannel struct {
	ID            int64
	RouteID       int64
	TokenID       int64
	UpstreamModel string
}

// FR-POOL-037 的历史归并逻辑保留为纯大小写/空白归一：不再读取全局映射别名。
// reconcileModelNamesTx 以渠道 upstream_model 为事实源归并路由：
//   - 每个规范名只保留一条路由（优先当前名称已是规范名的路由，其次最小 ID）；
//   - 同规范名但名称不同的路由：幸存者改名，其余路由的渠道迁入；
//   - 同 (route, token, upstream_model) 冲突时保留幸存者已有渠道，人工设置随幸存者保留；
//   - 空路由删除；墓碑按规范名合并、保留最新删除时间；
//   - 新建目标路由时复制来源路由的调度设置，避免映射丢失人工调参。
func reconcileModelNamesTx(ctx context.Context, tx *sql.Tx) (bool, error) {
	// DEC-042：全局旧表已退役；归一只做 trim + lower，Key 级映射不改写目录路由。
	resolver := domain.ModelNameResolver{}

	routeRows, err := tx.QueryContext(ctx, `SELECT id, name, strategy, enabled, created_at FROM routes ORDER BY id`)
	if err != nil {
		return false, wrap("load routes for reconcile", err)
	}
	var routes []reconcileRoute
	for routeRows.Next() {
		var r reconcileRoute
		var enabled int
		if err := routeRows.Scan(&r.ID, &r.Name, &r.Strategy, &enabled, &r.CreatedAt); err != nil {
			routeRows.Close()
			return false, wrap("scan route for reconcile", err)
		}
		r.Enabled = intBool(enabled)
		routes = append(routes, r)
	}
	if err := routeRows.Err(); err != nil {
		routeRows.Close()
		return false, wrap("iterate routes for reconcile", err)
	}
	routeRows.Close()

	channelRows, err := tx.QueryContext(ctx, `
		SELECT id, route_id, token_id, upstream_model FROM route_channels ORDER BY id`)
	if err != nil {
		return false, wrap("load channels for reconcile", err)
	}
	var channels []reconcileChannel
	for channelRows.Next() {
		var ch reconcileChannel
		if err := channelRows.Scan(&ch.ID, &ch.RouteID, &ch.TokenID, &ch.UpstreamModel); err != nil {
			channelRows.Close()
			return false, wrap("scan channel for reconcile", err)
		}
		channels = append(channels, ch)
	}
	if err := channelRows.Err(); err != nil {
		channelRows.Close()
		return false, wrap("iterate channels for reconcile", err)
	}
	channelRows.Close()

	routeByID := make(map[int64]reconcileRoute, len(routes))
	for _, r := range routes {
		routeByID[r.ID] = r
	}
	// 目标规范名集合：来自所有路由名与渠道原始模型名。
	targetSet := make(map[string]bool)
	for _, r := range routes {
		if name := resolver.Canonical(r.Name); name != "" {
			targetSet[name] = true
		}
	}
	channelTargets := make(map[int64]string, len(channels))
	for _, ch := range channels {
		target := resolver.Canonical(ch.UpstreamModel)
		if target == "" {
			if r, ok := routeByID[ch.RouteID]; ok {
				target = resolver.Canonical(r.Name)
			}
		}
		channelTargets[ch.ID] = target
		if target != "" {
			targetSet[target] = true
		}
	}
	targets := make([]string, 0, len(targetSet))
	for target := range targetSet {
		targets = append(targets, target)
	}
	sort.Strings(targets)

	// 1) 精确同名路由优先保留给对应规范名。
	targetRoute := make(map[string]int64, len(targets))
	assignedRoute := make(map[int64]string, len(routes))
	exactByName := make(map[string]int64, len(routes))
	for _, r := range routes {
		exactByName[r.Name] = r.ID
	}
	for _, target := range targets {
		if id, ok := exactByName[target]; ok {
			targetRoute[target] = id
			assignedRoute[id] = target
		}
	}
	// 2) 其余目标：从与目标相关的未分配路由里取最小 ID；没有则新建并复制来源路由设置。
	changed := false
	for _, target := range targets {
		if _, ok := targetRoute[target]; ok {
			continue
		}
		candidateSet := make(map[int64]bool)
		for _, r := range routes {
			if _, used := assignedRoute[r.ID]; used {
				continue
			}
			if resolver.Canonical(r.Name) == target {
				candidateSet[r.ID] = true
			}
		}
		var sourceID int64
		for _, ch := range channels {
			if channelTargets[ch.ID] != target {
				continue
			}
			id := ch.RouteID
			if sourceID == 0 || id < sourceID {
				sourceID = id
			}
			if _, used := assignedRoute[id]; !used {
				candidateSet[id] = true
			}
		}
		var chosen int64
		for id := range candidateSet {
			if chosen == 0 || id < chosen {
				chosen = id
			}
		}
		if chosen == 0 {
			var newID int64
			if sourceID != 0 {
				src := routeByID[sourceID]
				res, err := tx.ExecContext(ctx, `
					INSERT INTO routes(name, strategy, enabled, created_at) VALUES(?,?,?,?)`,
					target, src.Strategy, boolInt(src.Enabled), src.CreatedAt)
				if err != nil {
					return false, wrap("create route for model mapping", err)
				}
				newID, err = res.LastInsertId()
				if err != nil {
					return false, wrap("new mapped route id", err)
				}
				var raw string
				err = tx.QueryRowContext(ctx, `SELECT settings FROM route_gateway_settings WHERE route_id=?`, sourceID).Scan(&raw)
				switch {
				case err == nil:
					if _, err := tx.ExecContext(ctx, `
						INSERT INTO route_gateway_settings(route_id, settings, version) VALUES(?,?,1)`,
						newID, raw); err != nil {
						return false, wrap("copy mapped route settings", err)
					}
				case errors.Is(err, sql.ErrNoRows):
					if err := insertDefaultRouteSettings(ctx, tx, newID, src.Strategy); err != nil {
						return false, err
					}
				default:
					return false, wrap("load mapped route source settings", err)
				}
			} else {
				res, err := tx.ExecContext(ctx, `
					INSERT INTO routes(name, strategy, enabled, created_at) VALUES(?,?,1,?)`,
					target, domain.StrategyPriority, nowString())
				if err != nil {
					return false, wrap("create canonical model route", err)
				}
				newID, err = res.LastInsertId()
				if err != nil {
					return false, wrap("new canonical route id", err)
				}
				if err := insertDefaultRouteSettings(ctx, tx, newID, domain.StrategyPriority); err != nil {
					return false, err
				}
			}
			chosen = newID
			changed = true
		}
		targetRoute[target] = chosen
		assignedRoute[chosen] = target
	}

	// 3) 迁入渠道：目标已有同 (token, upstream_model) 时保留已有渠道。
	lostChannel := make(map[int64]bool)
	for _, ch := range channels {
		target := channelTargets[ch.ID]
		dest := targetRoute[target]
		if dest == 0 || dest == ch.RouteID {
			continue
		}
		var existingID int64
		err := tx.QueryRowContext(ctx, `
			SELECT id FROM route_channels WHERE route_id=? AND token_id=? AND upstream_model=?`,
			dest, ch.TokenID, ch.UpstreamModel).Scan(&existingID)
		switch {
		case err == nil:
			if _, err := tx.ExecContext(ctx, `DELETE FROM route_channels WHERE id=?`, ch.ID); err != nil {
				return false, wrap("drop duplicate mapped channel", err)
			}
		case errors.Is(err, sql.ErrNoRows):
			if _, err := tx.ExecContext(ctx, `UPDATE route_channels SET route_id=? WHERE id=?`, dest, ch.ID); err != nil {
				return false, wrap("move mapped channel", err)
			}
		default:
			return false, wrap("check mapped channel conflict", err)
		}
		lostChannel[ch.RouteID] = true
		changed = true
	}

	// 4) 幸存者使用规范名；被合并或迁空的路由删除（映射目标变更后旧目标不留空路由）。
	routeTargetByID := make(map[int64]string, len(assignedRoute))
	for target, id := range targetRoute {
		routeTargetByID[id] = target
	}
	for _, r := range routes {
		target, kept := routeTargetByID[r.ID]
		if kept && lostChannel[r.ID] {
			var remaining int
			if err := tx.QueryRowContext(ctx, `SELECT COUNT(1) FROM route_channels WHERE route_id=?`, r.ID).Scan(&remaining); err != nil {
				return false, wrap("count mapped route channels", err)
			}
			if remaining == 0 {
				kept = false
			}
		}
		if !kept {
			if _, err := tx.ExecContext(ctx, `DELETE FROM routes WHERE id=?`, r.ID); err != nil {
				return false, wrap("delete merged or emptied route", err)
			}
			changed = true
			continue
		}
		if r.Name != target {
			if _, err := tx.ExecContext(ctx, `UPDATE routes SET name=? WHERE id=?`, target, r.ID); err != nil {
				return false, wrap("rename canonical route", err)
			}
			changed = true
		}
	}

	// 5) 墓碑同时保留小写基础名与当前规范名，保留最新 deleted_at：
	//    映射生效时规范名挡住合并后的路由重建；删除映射后基础名仍挡住原路由复活。
	tombRows, err := tx.QueryContext(ctx, `SELECT name, deleted_at FROM route_tombstones`)
	if err != nil {
		return false, wrap("load tombstones for reconcile", err)
	}
	original := map[string]string{}
	tombstones := map[string]string{}
	for tombRows.Next() {
		var name, deleted string
		if err := tombRows.Scan(&name, &deleted); err != nil {
			tombRows.Close()
			return false, wrap("scan tombstone for reconcile", err)
		}
		original[name] = deleted
		base := domain.NormalizeModelName(name)
		canonical := resolver.Canonical(name)
		for _, key := range []string{base, canonical} {
			if key == "" {
				continue
			}
			if prev, ok := tombstones[key]; !ok || deleted > prev {
				tombstones[key] = deleted
			}
		}
	}
	if err := tombRows.Err(); err != nil {
		tombRows.Close()
		return false, wrap("iterate tombstones for reconcile", err)
	}
	tombRows.Close()
	tombChanged := len(original) != len(tombstones)
	if !tombChanged {
		for name, deleted := range tombstones {
			if original[name] != deleted {
				tombChanged = true
				break
			}
		}
	}
	if tombChanged {
		if _, err := tx.ExecContext(ctx, `DELETE FROM route_tombstones`); err != nil {
			return false, wrap("clear tombstones for reconcile", err)
		}
		keys := make([]string, 0, len(tombstones))
		for name := range tombstones {
			keys = append(keys, name)
		}
		sort.Strings(keys)
		for _, name := range keys {
			if _, err := tx.ExecContext(ctx, `INSERT INTO route_tombstones(name, deleted_at) VALUES(?,?)`,
				name, tombstones[name]); err != nil {
				return false, wrap("rewrite canonical tombstone", err)
			}
		}
		changed = true
	}
	return changed, nil
}

func insertDefaultRouteSettings(ctx context.Context, tx *sql.Tx, routeID int64, strategy string) error {
	if strategy == "" {
		strategy = domain.StrategyPriority
	}
	settings := domain.DefaultRouteSettings()
	settings.Strategy = strategy
	raw, err := json.Marshal(settings)
	if err != nil {
		return wrap("encode default route settings", err)
	}
	if _, err := tx.ExecContext(ctx, `
		INSERT INTO route_gateway_settings(route_id, settings, version) VALUES(?,?,1)`,
		routeID, string(raw)); err != nil {
		return wrap("insert default route settings", err)
	}
	return nil
}
