package persistence

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"fmt"
	"time"

	"modelharbor/internal/domain"
)

// FR-QQ-001~008 / DEC-055：QQ 官方机器人持久层。
// 凭证密文由 Vault 加解密；事件/发送记录保留原文供管理员排查，运行日志不打印。

// GetQQBotSettings 读取设置（不回显 AppSecret）；未保存过时返回关闭状态。
func (s *Store) GetQQBotSettings(ctx context.Context) (domain.QQBotSettings, error) {
	var out domain.QQBotSettings
	var enabled int
	var secret string
	err := s.db.QueryRowContext(ctx, `
		SELECT enabled, app_id, app_secret, callback_url, updated_at
		FROM qqbot_settings WHERE id=1`).Scan(&enabled, &out.AppID, &secret, &out.CallbackURL, &out.UpdatedAt)
	if errors.Is(err, sql.ErrNoRows) {
		return out, nil
	}
	if err != nil {
		return out, wrap("get qqbot settings", err)
	}
	out.Enabled = intBool(enabled)
	out.HasAppSecret = secret != ""
	return out, nil
}

// GetQQBotCredentials 读取内部凭证（含解密后的 AppSecret）；调用方不得写日志或返回前端。
func (s *Store) GetQQBotCredentials(ctx context.Context) (domain.QQBotCredentials, error) {
	var out domain.QQBotCredentials
	var enabled int
	var secretCipher string
	err := s.db.QueryRowContext(ctx, `
		SELECT enabled, app_id, app_secret, callback_url
		FROM qqbot_settings WHERE id=1`).Scan(&enabled, &out.AppID, &secretCipher, &out.CallbackURL)
	if errors.Is(err, sql.ErrNoRows) {
		return out, nil
	}
	if err != nil {
		return out, wrap("get qqbot credentials", err)
	}
	out.Enabled = intBool(enabled)
	if secretCipher != "" {
		secret, err := s.decrypt(secretCipher)
		if err != nil {
			return out, fmt.Errorf("decrypt qqbot app secret: %w", err)
		}
		out.AppSecret = secret
	}
	return out, nil
}

// PutQQBotSettings 保存设置；appSecret 为 nil 时保留已有密文，非 nil 时更新（空串表示清除）。
func (s *Store) PutQQBotSettings(ctx context.Context, in domain.QQBotSettings, appSecret *string) (domain.QQBotSettings, error) {
	var secretCipher string
	if appSecret != nil {
		sealed, err := s.encrypt(*appSecret)
		if err != nil {
			return domain.QQBotSettings{}, fmt.Errorf("encrypt qqbot app secret: %w", err)
		}
		secretCipher = sealed
	} else {
		var current string
		err := s.db.QueryRowContext(ctx, `SELECT app_secret FROM qqbot_settings WHERE id=1`).Scan(&current)
		if err != nil && !errors.Is(err, sql.ErrNoRows) {
			return domain.QQBotSettings{}, wrap("read qqbot app secret", err)
		}
		secretCipher = current
	}
	now := nowString()
	if _, err := s.db.ExecContext(ctx, `
		INSERT INTO qqbot_settings(id, enabled, app_id, app_secret, callback_url, updated_at)
		VALUES(1, ?, ?, ?, ?, ?)
		ON CONFLICT(id) DO UPDATE SET
			enabled=excluded.enabled, app_id=excluded.app_id, app_secret=excluded.app_secret,
			callback_url=excluded.callback_url, updated_at=excluded.updated_at`,
		boolInt(in.Enabled), in.AppID, secretCipher, in.CallbackURL, now); err != nil {
		return domain.QQBotSettings{}, wrap("put qqbot settings", err)
	}
	return s.GetQQBotSettings(ctx)
}

// ListQQBotTargets 按最近更新倒序返回全部目标。
func (s *Store) ListQQBotTargets(ctx context.Context) ([]domain.QQBotTarget, error) {
	rows, err := s.db.QueryContext(ctx, `
		SELECT id, type, openid, name, enabled, source, last_event_at, created_at, updated_at
		FROM qqbot_targets ORDER BY updated_at DESC, id DESC`)
	if err != nil {
		return nil, wrap("list qqbot targets", err)
	}
	defer rows.Close()
	out := make([]domain.QQBotTarget, 0)
	for rows.Next() {
		target, err := scanQQBotTarget(rows)
		if err != nil {
			return nil, wrap("scan qqbot target", err)
		}
		out = append(out, target)
	}
	if err := rows.Err(); err != nil {
		return nil, wrap("list qqbot targets", err)
	}
	return out, nil
}

func scanQQBotTarget(row rowScanner) (domain.QQBotTarget, error) {
	var out domain.QQBotTarget
	var enabled int
	if err := row.Scan(&out.ID, &out.Type, &out.OpenID, &out.Name, &enabled, &out.Source,
		&out.LastEventAt, &out.CreatedAt, &out.UpdatedAt); err != nil {
		return out, err
	}
	out.Enabled = intBool(enabled)
	return out, nil
}

// GetQQBotTarget 读取单个目标；不存在返回 ErrNotFound。
func (s *Store) GetQQBotTarget(ctx context.Context, id int64) (domain.QQBotTarget, error) {
	row := s.db.QueryRowContext(ctx, `
		SELECT id, type, openid, name, enabled, source, last_event_at, created_at, updated_at
		FROM qqbot_targets WHERE id=?`, id)
	out, err := scanQQBotTarget(row)
	if err != nil {
		return out, wrap("get qqbot target", err)
	}
	return out, nil
}

// CreateQQBotTarget 创建手动目标；同 (type, openid) 重复返回 ErrDuplicate。
func (s *Store) CreateQQBotTarget(ctx context.Context, in domain.QQBotTarget) (domain.QQBotTarget, error) {
	if in.Source == "" {
		in.Source = domain.QQBotTargetSourceManual
	}
	now := nowString()
	if in.CreatedAt == "" {
		in.CreatedAt = now
	}
	if in.UpdatedAt == "" {
		in.UpdatedAt = now
	}
	res, err := s.db.ExecContext(ctx, `
		INSERT INTO qqbot_targets(type, openid, name, enabled, source, last_event_at, created_at, updated_at)
		VALUES(?, ?, ?, ?, ?, ?, ?, ?)`,
		in.Type, in.OpenID, in.Name, boolInt(in.Enabled), in.Source, in.LastEventAt, in.CreatedAt, in.UpdatedAt)
	if err != nil {
		return domain.QQBotTarget{}, wrap("create qqbot target", err)
	}
	id, err := res.LastInsertId()
	if err != nil {
		return domain.QQBotTarget{}, wrap("qqbot target id", err)
	}
	return s.GetQQBotTarget(ctx, id)
}

// UpdateQQBotTarget 更新名称/启停；不存在返回 ErrNotFound。
func (s *Store) UpdateQQBotTarget(ctx context.Context, id int64, name string, enabled bool) (domain.QQBotTarget, error) {
	res, err := s.db.ExecContext(ctx, `
		UPDATE qqbot_targets SET name=?, enabled=?, updated_at=? WHERE id=?`,
		name, boolInt(enabled), nowString(), id)
	if err := execAffected(res, err); err != nil {
		return domain.QQBotTarget{}, wrap("update qqbot target", err)
	}
	return s.GetQQBotTarget(ctx, id)
}

// DeleteQQBotTarget 删除目标；发送记录不设外键，历史保留。
func (s *Store) DeleteQQBotTarget(ctx context.Context, id int64) error {
	res, err := s.db.ExecContext(ctx, `DELETE FROM qqbot_targets WHERE id=?`, id)
	return execAffected(res, err)
}

// RecordQQBotEvent 原子写入事件并按需自动登记目标；重复 event_id 返回 inserted=false。
func (s *Store) RecordQQBotEvent(ctx context.Context, event domain.QQBotEvent, target *domain.QQBotTargetCandidate) (bool, error) {
	payload := string(event.Payload)
	if payload == "" {
		payload = "{}"
	}
	tx, err := s.db.BeginTx(ctx, nil)
	if err != nil {
		return false, wrap("begin qqbot event", err)
	}
	defer tx.Rollback()
	res, err := tx.ExecContext(ctx, `
		INSERT INTO qqbot_events(event_id, event_type, message_id, user_openid, group_openid, content, occurred_at, received_at, payload)
		VALUES(?, ?, ?, ?, ?, ?, ?, ?, ?)
		ON CONFLICT(event_id) DO NOTHING`,
		event.EventID, event.EventType, event.MessageID, event.UserOpenID, event.GroupOpenID,
		event.Content, event.OccurredAt, event.ReceivedAt, payload)
	if err != nil {
		return false, wrap("insert qqbot event", err)
	}
	affected, err := res.RowsAffected()
	if err != nil {
		return false, wrap("qqbot event affected", err)
	}
	if affected == 0 {
		return false, nil
	}
	if target != nil && target.OpenID != "" && (target.Type == domain.QQBotTargetC2C || target.Type == domain.QQBotTargetGroup) {
		at := event.OccurredAt
		if at == "" {
			at = event.ReceivedAt
		}
		now := nowString()
		if _, err := tx.ExecContext(ctx, `
			INSERT INTO qqbot_targets(type, openid, name, enabled, source, last_event_at, created_at, updated_at)
			VALUES(?, ?, ?, 1, 'event', ?, ?, ?)
			ON CONFLICT(type, openid) DO UPDATE SET
				name=CASE WHEN qqbot_targets.name='' THEN excluded.name ELSE qqbot_targets.name END,
				last_event_at=excluded.last_event_at,
				updated_at=excluded.updated_at`,
			target.Type, target.OpenID, target.Name, at, now, now); err != nil {
			return false, wrap("upsert qqbot target", err)
		}
	}
	if err := tx.Commit(); err != nil {
		return false, wrap("commit qqbot event", err)
	}
	return true, nil
}

// ListQQBotEvents 返回最近事件元数据（不含 payload），按 id 倒序。
func (s *Store) ListQQBotEvents(ctx context.Context, limit int) ([]domain.QQBotEvent, error) {
	rows, err := s.db.QueryContext(ctx, `
		SELECT id, event_id, event_type, message_id, user_openid, group_openid, content, occurred_at, received_at
		FROM qqbot_events ORDER BY received_at DESC, id DESC LIMIT ?`, limit)
	if err != nil {
		return nil, wrap("list qqbot events", err)
	}
	defer rows.Close()
	out := make([]domain.QQBotEvent, 0)
	for rows.Next() {
		var e domain.QQBotEvent
		if err := rows.Scan(&e.ID, &e.EventID, &e.EventType, &e.MessageID, &e.UserOpenID,
			&e.GroupOpenID, &e.Content, &e.OccurredAt, &e.ReceivedAt); err != nil {
			return nil, wrap("scan qqbot event", err)
		}
		out = append(out, e)
	}
	if err := rows.Err(); err != nil {
		return nil, wrap("list qqbot events", err)
	}
	return out, nil
}

// GetQQBotEvent 返回事件详情（含 payload 原始 JSON）；不存在返回 ErrNotFound。
func (s *Store) GetQQBotEvent(ctx context.Context, id int64) (domain.QQBotEvent, error) {
	var e domain.QQBotEvent
	var payload string
	err := s.db.QueryRowContext(ctx, `
		SELECT id, event_id, event_type, message_id, user_openid, group_openid, content, occurred_at, received_at, payload
		FROM qqbot_events WHERE id=?`, id).Scan(&e.ID, &e.EventID, &e.EventType, &e.MessageID,
		&e.UserOpenID, &e.GroupOpenID, &e.Content, &e.OccurredAt, &e.ReceivedAt, &payload)
	if err != nil {
		return e, wrap("get qqbot event", err)
	}
	if payload != "" {
		e.Payload = json.RawMessage(payload)
	}
	return e, nil
}

// InsertQQBotDelivery 写入一次发送尝试记录。
func (s *Store) InsertQQBotDelivery(ctx context.Context, in domain.QQBotDelivery) (domain.QQBotDelivery, error) {
	if in.CreatedAt == "" {
		in.CreatedAt = nowString()
	}
	res, err := s.db.ExecContext(ctx, `
		INSERT INTO qqbot_deliveries(target_id, target_type, openid, target_name, kind, content, status,
			error_code, upstream_code, error_message, message_id, created_at, sent_at, duration_ms)
		VALUES(?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
		in.TargetID, in.TargetType, in.OpenID, in.TargetName, in.Kind, in.Content, in.Status,
		in.ErrorCode, in.UpstreamCode, in.ErrorMessage, in.MessageID, in.CreatedAt, in.SentAt, in.DurationMS)
	if err != nil {
		return domain.QQBotDelivery{}, wrap("insert qqbot delivery", err)
	}
	id, err := res.LastInsertId()
	if err != nil {
		return domain.QQBotDelivery{}, wrap("qqbot delivery id", err)
	}
	in.ID = id
	return in, nil
}

// ListQQBotDeliveries 返回最近发送记录，按 id 倒序。
func (s *Store) ListQQBotDeliveries(ctx context.Context, limit int) ([]domain.QQBotDelivery, error) {
	rows, err := s.db.QueryContext(ctx, `
		SELECT id, target_id, target_type, openid, target_name, kind, content, status,
			error_code, upstream_code, error_message, message_id, created_at, sent_at, duration_ms
		FROM qqbot_deliveries ORDER BY created_at DESC, id DESC LIMIT ?`, limit)
	if err != nil {
		return nil, wrap("list qqbot deliveries", err)
	}
	defer rows.Close()
	out := make([]domain.QQBotDelivery, 0)
	for rows.Next() {
		var d domain.QQBotDelivery
		if err := rows.Scan(&d.ID, &d.TargetID, &d.TargetType, &d.OpenID, &d.TargetName, &d.Kind,
			&d.Content, &d.Status, &d.ErrorCode, &d.UpstreamCode, &d.ErrorMessage, &d.MessageID,
			&d.CreatedAt, &d.SentAt, &d.DurationMS); err != nil {
			return nil, wrap("scan qqbot delivery", err)
		}
		out = append(out, d)
	}
	if err := rows.Err(); err != nil {
		return nil, wrap("list qqbot deliveries", err)
	}
	return out, nil
}

// QQBotStats 聚合管理台概览所需的本地计数与最近记录；不访问 QQ。
func (s *Store) QQBotStats(ctx context.Context) (domain.QQBotStats, error) {
	var out domain.QQBotStats
	for _, q := range []struct {
		query string
		dst   *int
	}{
		{`SELECT COUNT(*) FROM qqbot_targets`, &out.TargetCount},
		{`SELECT COUNT(*) FROM qqbot_events`, &out.EventCount},
		{`SELECT COUNT(*) FROM qqbot_deliveries`, &out.DeliveryCount},
		{`SELECT COUNT(*) FROM qqbot_deliveries WHERE status='failed'`, &out.FailedDeliveryCount},
		{`SELECT COUNT(*) FROM qqbot_deliveries WHERE status='unknown'`, &out.UnknownDeliveryCount},
	} {
		if err := s.db.QueryRowContext(ctx, q.query).Scan(q.dst); err != nil {
			return out, wrap("qqbot stats", err)
		}
	}
	err := s.db.QueryRowContext(ctx, `SELECT received_at FROM qqbot_events ORDER BY received_at DESC, id DESC LIMIT 1`).Scan(&out.LastEventAt)
	if err != nil && !errors.Is(err, sql.ErrNoRows) {
		return out, wrap("qqbot last event", err)
	}
	err = s.db.QueryRowContext(ctx, `
		SELECT created_at, status, error_code FROM qqbot_deliveries ORDER BY created_at DESC, id DESC LIMIT 1`).
		Scan(&out.LastDeliveryAt, &out.LastDeliveryStatus, &out.LastDeliveryErrorCode)
	if err != nil && !errors.Is(err, sql.ErrNoRows) {
		return out, wrap("qqbot last delivery", err)
	}
	return out, nil
}

// DeleteQQBotDataBefore 清理超过保留期的事件与发送记录；返回删除行数。目标/设置不清理。
func (s *Store) DeleteQQBotDataBefore(ctx context.Context, cutoff time.Time) (int64, int64, error) {
	at := FormatTime(cutoff)
	res, err := s.db.ExecContext(ctx, `DELETE FROM qqbot_events WHERE julianday(received_at) < julianday(?)`, at)
	if err != nil {
		return 0, 0, wrap("prune qqbot events", err)
	}
	events, _ := res.RowsAffected()
	res, err = s.db.ExecContext(ctx, `DELETE FROM qqbot_deliveries WHERE julianday(created_at) < julianday(?)`, at)
	if err != nil {
		return events, 0, wrap("prune qqbot deliveries", err)
	}
	deliveries, _ := res.RowsAffected()
	return events, deliveries, nil
}
