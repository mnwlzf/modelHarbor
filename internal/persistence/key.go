package persistence

import (
	"context"
	"database/sql"
	"time"

	"modelharbor/internal/domain"
)

// ----------------------------- 分发 Key -----------------------------

func (s *Store) CreateKey(ctx context.Context, policy domain.KeyPolicy, keyHash, secretCipher string) (domain.KeyPolicy, error) {
	policy.Version = 1
	policy.Revoked = false
	policy.ID = 0
	policy.CreatedAt = time.Now()
	// 倒挂保护记录是服务端运行时状态，签发/客户端回传一律不采用（FR-DK-038）。
	policy.InversionBlocks = nil
	res, err := s.db.ExecContext(ctx, `
		INSERT INTO downstream_keys(key_hash, policy, secret, created_at) VALUES(?,?,?,?)`,
		keyHash, jsonString(policy), secretCipher, FormatTime(policy.CreatedAt))
	if err != nil {
		return policy, wrap("create key", err)
	}
	id, err := res.LastInsertId()
	if err != nil {
		return policy, wrap("create key id", err)
	}
	policy.ID = id
	if _, err := s.BumpCatalog(ctx); err != nil {
		return policy, err
	}
	return policy, nil
}

func (s *Store) ListKeys(ctx context.Context) ([]domain.KeyPolicy, error) {
	rows, err := s.db.QueryContext(ctx, `
		SELECT k.id, k.policy, k.created_at,
		       (SELECT r.started_at FROM proxy_requests r WHERE r.key_id = k.id ORDER BY r.started_at_ms DESC, r.id DESC LIMIT 1),
		       k.last_used_at
		FROM downstream_keys k ORDER BY k.id`)
	if err != nil {
		return nil, wrap("list keys", err)
	}
	defer rows.Close()
	var out []domain.KeyPolicy
	for rows.Next() {
		var (
			id      int64
			raw     string
			created string
			live    sql.NullString
			stored  string
		)
		if err := rows.Scan(&id, &raw, &created, &live, &stored); err != nil {
			return nil, wrap("scan key", err)
		}
		var p domain.KeyPolicy
		if err := decodeJSON(raw, &p); err != nil {
			return nil, wrap("decode key", err)
		}
		p.ID = id
		p.CreatedAt = parseTime(created)
		p.LastUsedAt = parseTimePtr(latestKeyUsage(live, stored))
		out = append(out, p)
	}
	return out, wrap("list keys", rows.Err())
}

func (s *Store) GetKey(ctx context.Context, id int64) (domain.KeyPolicy, error) {
	var raw, created string
	var live sql.NullString
	var stored string
	err := s.db.QueryRowContext(ctx, `
		SELECT k.id, k.policy, k.created_at,
		       (SELECT r.started_at FROM proxy_requests r WHERE r.key_id = k.id ORDER BY r.started_at_ms DESC, r.id DESC LIMIT 1),
		       k.last_used_at
		FROM downstream_keys k WHERE k.id = ?`, id).Scan(&id, &raw, &created, &live, &stored)
	if err != nil {
		return domain.KeyPolicy{}, wrap("get key", err)
	}
	var p domain.KeyPolicy
	if err := decodeJSON(raw, &p); err != nil {
		return p, wrap("decode key", err)
	}
	p.ID = id
	p.CreatedAt = parseTime(created)
	p.LastUsedAt = parseTimePtr(latestKeyUsage(live, stored))
	return p, nil
}

func (s *Store) GetKeyByHash(ctx context.Context, keyHash string) (domain.KeyPolicy, error) {
	var (
		id      int64
		raw     string
		created string
		live    sql.NullString
		stored  string
	)
	err := s.db.QueryRowContext(ctx, `
		SELECT k.id, k.policy, k.created_at,
		       (SELECT r.started_at FROM proxy_requests r WHERE r.key_id = k.id ORDER BY r.started_at_ms DESC, r.id DESC LIMIT 1),
		       k.last_used_at
		FROM downstream_keys k WHERE k.key_hash = ?`, keyHash).Scan(&id, &raw, &created, &live, &stored)
	if err != nil {
		return domain.KeyPolicy{}, wrap("get key by hash", err)
	}
	var p domain.KeyPolicy
	if err := decodeJSON(raw, &p); err != nil {
		return p, wrap("decode key", err)
	}
	p.ID = id
	p.CreatedAt = parseTime(created)
	p.LastUsedAt = parseTimePtr(latestKeyUsage(live, stored))
	return p, nil
}

// GetKeyAuthByHash 是下游鉴权专用轻量读取：不计算实时 lastUsedAt（管理页才需要），
// 避免每个请求都去 proxy_requests 找该 Key 最近一条。只返回存储的清理后兜底值。
func (s *Store) GetKeyAuthByHash(ctx context.Context, keyHash string) (domain.KeyPolicy, error) {
	var raw, created, stored string
	var id int64
	err := s.db.QueryRowContext(ctx, `
		SELECT k.id, k.policy, k.created_at, k.last_used_at
		FROM downstream_keys k WHERE k.key_hash = ?`, keyHash).Scan(&id, &raw, &created, &stored)
	if err != nil {
		return domain.KeyPolicy{}, wrap("get key for auth", err)
	}
	var p domain.KeyPolicy
	if err := decodeJSON(raw, &p); err != nil {
		return p, wrap("decode key for auth", err)
	}
	p.ID = id
	p.CreatedAt = parseTime(created)
	if stored != "" {
		p.LastUsedAt = parseTimePtr(sql.NullString{String: stored, Valid: true})
	}
	return p, nil
}

// GetKeyState 返回运行中请求复查 Key 启停/吊销/到期所需字段，不做 lastUsedAt 子查询。
func (s *Store) GetKeyState(ctx context.Context, id int64) (domain.KeyPolicy, error) {
	var raw, created string
	err := s.db.QueryRowContext(ctx, `
		SELECT k.id, k.policy, k.created_at FROM downstream_keys k WHERE k.id = ?`, id).
		Scan(&id, &raw, &created)
	if err != nil {
		return domain.KeyPolicy{}, wrap("get key state", err)
	}
	var p domain.KeyPolicy
	if err := decodeJSON(raw, &p); err != nil {
		return p, wrap("decode key state", err)
	}
	p.ID = id
	p.CreatedAt = parseTime(created)
	return p, nil
}

// latestKeyUsage returns the later of the newest remaining request log and the
// timestamp retained by FR-UI-028 when older logs were cleared.
func latestKeyUsage(live sql.NullString, stored string) sql.NullString {
	var best sql.NullString
	var bestTime time.Time
	consider := func(raw string) {
		if raw == "" {
			return
		}
		parsed, err := time.Parse(time.RFC3339Nano, raw)
		if err != nil {
			if !best.Valid {
				best = sql.NullString{String: raw, Valid: true}
			}
			return
		}
		if !best.Valid || parsed.After(bestTime) {
			best = sql.NullString{String: raw, Valid: true}
			bestTime = parsed
		}
	}
	consider(stored)
	if live.Valid {
		consider(live.String)
	}
	return best
}

// UpdateKeyPolicy 保留生命周期字段，按 version 做乐观锁（FR-DK-003）。
// incoming.Version=0 表示 last-write-wins（兼容旧客户端）。
func (s *Store) UpdateKeyPolicy(ctx context.Context, id int64, incoming domain.KeyPolicy) (domain.KeyPolicy, error) {
	tx, err := s.db.BeginTx(ctx, nil)
	if err != nil {
		return incoming, wrap("begin update key", err)
	}
	defer tx.Rollback()

	var raw, created string
	if err := tx.QueryRowContext(ctx, `SELECT policy, created_at FROM downstream_keys WHERE id=?`, id).
		Scan(&raw, &created); err != nil {
		return incoming, wrap("load key", err)
	}
	var current domain.KeyPolicy
	if err := decodeJSON(raw, &current); err != nil {
		return incoming, wrap("decode key", err)
	}
	if incoming.Version != 0 && incoming.Version != current.Version {
		return incoming, ErrVersionConflict
	}
	next := incoming
	next.ID = id
	next.Prefix = current.Prefix
	next.Revoked = current.Revoked
	next.CreatedAt = parseTime(created)
	next.Version = current.Version + 1
	// FR-DK-038：倒挂保护记录只由服务端维护，PUT 整对象替换不得清空或改写。
	next.InversionBlocks = append([]domain.InversionBlock(nil), current.InversionBlocks...)
	if _, err := tx.ExecContext(ctx, `UPDATE downstream_keys SET policy=? WHERE id=?`, jsonString(next), id); err != nil {
		return incoming, wrap("update key", err)
	}
	if err := tx.Commit(); err != nil {
		return incoming, wrap("commit update key", err)
	}
	if _, err := s.BumpCatalog(ctx); err != nil {
		return next, err
	}
	return next, nil
}

// SetKeyState 处理启停/吊销：吊销不可恢复（FR-DK-004）。
func (s *Store) SetKeyState(ctx context.Context, id int64, enabled *bool, revoke *bool) (domain.KeyPolicy, error) {
	tx, err := s.db.BeginTx(ctx, nil)
	if err != nil {
		return domain.KeyPolicy{}, wrap("begin key state", err)
	}
	defer tx.Rollback()

	var raw, created string
	if err := tx.QueryRowContext(ctx, `SELECT policy, created_at FROM downstream_keys WHERE id=?`, id).
		Scan(&raw, &created); err != nil {
		return domain.KeyPolicy{}, wrap("load key", err)
	}
	var p domain.KeyPolicy
	if err := decodeJSON(raw, &p); err != nil {
		return p, wrap("decode key", err)
	}
	if revoke != nil && *revoke {
		p.Revoked = true
	}
	if enabled != nil {
		if p.Revoked && *enabled {
			return p, ErrKeyStateConflict
		}
		p.Enabled = *enabled
	}
	p.ID = id
	p.CreatedAt = parseTime(created)
	p.Version++
	if _, err := tx.ExecContext(ctx, `UPDATE downstream_keys SET policy=? WHERE id=?`, jsonString(p), id); err != nil {
		return p, wrap("update key state", err)
	}
	if err := tx.Commit(); err != nil {
		return p, wrap("commit key state", err)
	}
	if _, err := s.BumpCatalog(ctx); err != nil {
		return p, err
	}
	return p, nil
}

func (s *Store) RotateKey(ctx context.Context, id int64, keyHash, secretCipher string) error {
	res, err := s.db.ExecContext(ctx, `UPDATE downstream_keys SET key_hash=?, secret=? WHERE id=?`, keyHash, secretCipher, id)
	if err := execAffected(res, err); err != nil {
		return err
	}
	_, err = s.BumpCatalog(ctx)
	return err
}

func (s *Store) DeleteKey(ctx context.Context, id int64) error {
	tx, err := s.db.BeginTx(ctx, nil)
	if err != nil {
		return wrap("begin delete key", err)
	}
	defer tx.Rollback()
	// FR-BILL-051：删除下游 Key 会让运行时倒挂保护记录一起消失，归档里的活跃事件
	// 必须在同一事务内关闭，避免历史长期停在“禁用中”；归档快照本身保持不变、不删除。
	active, err := loadActiveArchivedIncidentsTx(ctx, tx, id)
	if err != nil {
		return wrap("load active inversion incidents for delete key", err)
	}
	now := time.Now().UTC()
	for _, inc := range active {
		if err := closeArchivedIncidentTx(ctx, tx, inc.id, now, now, domain.InversionReleaseKeyDeleted, time.Time{}, "system"); err != nil {
			return wrap("close inversion incident for delete key", err)
		}
	}
	if err := execAffected(tx.ExecContext(ctx, `DELETE FROM downstream_keys WHERE id=?`, id)); err != nil {
		return err
	}
	if err := tx.Commit(); err != nil {
		return wrap("commit delete key", err)
	}
	_, err = s.BumpCatalog(ctx)
	return err
}

func (s *Store) GetKeySecret(ctx context.Context, id int64) (string, error) {
	var secret sql.NullString
	if err := s.db.QueryRowContext(ctx, `SELECT secret FROM downstream_keys WHERE id=?`, id).Scan(&secret); err != nil {
		return "", wrap("get key secret", err)
	}
	if !secret.Valid || secret.String == "" {
		return "", ErrSecretUnavailable
	}
	return secret.String, nil
}

// SumKeyCommittedMicro 计算"已结算 + 所有预留"（FR-DK-025 / FR-RT-034）。
// settled_micro 非空按结算值；为空表示结果未知，按 reserved_micro 计入。
func (s *Store) SumKeyCommittedMicro(ctx context.Context, keyID int64) (int64, error) {
	var sum sql.NullInt64
	err := s.db.QueryRowContext(ctx, `
		SELECT COALESCE((SELECT committed_offset_micro FROM downstream_keys WHERE id = ?), 0)
		     + COALESCE((SELECT SUM(COALESCE(settled_micro, reserved_micro, 0)) FROM proxy_requests WHERE key_id = ?), 0)`,
		keyID, keyID).Scan(&sum)
	if err != nil {
		return 0, wrap("sum key committed", err)
	}
	return sum.Int64, nil
}

// FindKeyByPrefix 仅用于诊断（不返回密钥）。
func (s *Store) FindKeyByPrefix(ctx context.Context, prefix string) (domain.KeyPolicy, error) {
	keys, err := s.ListKeys(ctx)
	if err != nil {
		return domain.KeyPolicy{}, err
	}
	for _, k := range keys {
		if k.Prefix == prefix {
			return k, nil
		}
	}
	return domain.KeyPolicy{}, ErrNotFound
}
