package persistence

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"fmt"
	"strings"
	"time"

	"modelharbor/internal/domain"
)

// FR-QQ-001~008 / DEC-055：QQ 官方机器人持久层。
// 凭证密文由 Vault 加解密；事件/发送记录保留原文供管理员排查，运行日志不打印。

// GetQQBotSettings 读取设置（不回显 AppSecret）；未保存过时返回关闭状态。
func (s *Store) GetQQBotSettings(ctx context.Context) (domain.QQBotSettings, error) {
	var out domain.QQBotSettings
	var enabled, llmEnabled, llmHistory int
	var secret, llmKey string
	err := s.db.QueryRowContext(ctx, `
		SELECT enabled, app_id, app_secret, callback_url, updated_at,
		       llm_enabled, llm_base_url, llm_key_source, llm_downstream_key_id,
		       llm_api_key, llm_default_model, llm_history_turns
		FROM qqbot_settings WHERE id=1`).Scan(
		&enabled, &out.AppID, &secret, &out.CallbackURL, &out.UpdatedAt,
		&llmEnabled, &out.LLMBaseURL, &out.LLMKeySource, &out.LLMDownstreamKeyID,
		&llmKey, &out.LLMDefaultModel, &llmHistory)
	if errors.Is(err, sql.ErrNoRows) {
		out.LLMKeySource = domain.QQBotLLMKeySourceDownstream
		out.LLMHistoryTurns = domain.QQBotLLMHistoryDefault
		return out, nil
	}
	if err != nil {
		return out, wrap("get qqbot settings", err)
	}
	out.Enabled = intBool(enabled)
	out.HasAppSecret = secret != ""
	out.LLMEnabled = intBool(llmEnabled)
	out.HasLLMApiKey = llmKey != ""
	if out.LLMKeySource == "" {
		out.LLMKeySource = domain.QQBotLLMKeySourceDownstream
	}
	out.LLMHistoryTurns = llmHistory
	if out.LLMHistoryTurns == 0 {
		out.LLMHistoryTurns = domain.QQBotLLMHistoryDefault
	}
	return out, nil
}

// GetQQBotCredentials 读取内部凭证（含解密后的 AppSecret）；调用方不得写日志或返回前端。
func (s *Store) GetQQBotCredentials(ctx context.Context) (domain.QQBotCredentials, error) {
	var out domain.QQBotCredentials
	var enabled, llmEnabled, llmHistory int
	var secretCipher string
	err := s.db.QueryRowContext(ctx, `
		SELECT enabled, app_id, app_secret, callback_url,
		       llm_enabled, llm_base_url, llm_key_source, llm_downstream_key_id,
		       llm_default_model, llm_history_turns
		FROM qqbot_settings WHERE id=1`).Scan(
		&enabled, &out.AppID, &secretCipher, &out.CallbackURL,
		&llmEnabled, &out.LLMBaseURL, &out.LLMKeySource, &out.LLMDownstreamKeyID,
		&out.LLMDefaultModel, &llmHistory)
	if errors.Is(err, sql.ErrNoRows) {
		out.LLMKeySource = domain.QQBotLLMKeySourceDownstream
		out.LLMHistoryTurns = domain.QQBotLLMHistoryDefault
		return out, nil
	}
	if err != nil {
		return out, wrap("get qqbot credentials", err)
	}
	out.Enabled = intBool(enabled)
	out.LLMEnabled = intBool(llmEnabled)
	out.LLMHistoryTurns = llmHistory
	if out.LLMKeySource == "" {
		out.LLMKeySource = domain.QQBotLLMKeySourceDownstream
	}
	if out.LLMHistoryTurns == 0 {
		out.LLMHistoryTurns = domain.QQBotLLMHistoryDefault
	}
	if secretCipher != "" {
		secret, err := s.decrypt(secretCipher)
		if err != nil {
			return out, fmt.Errorf("decrypt qqbot app secret: %w", err)
		}
		out.AppSecret = secret
	}
	return out, nil
}

// GetQQBotLLMApiKey 按需读取并解密自定义 LLM Key；缺失/未保存返回 ErrSecretUnavailable。
// 与 GetQQBotCredentials 分开，避免自定义 Key 损坏影响 QQ 回调或主动消息。
func (s *Store) GetQQBotLLMApiKey(ctx context.Context) (string, error) {
	var cipher sql.NullString
	err := s.db.QueryRowContext(ctx, `SELECT llm_api_key FROM qqbot_settings WHERE id=1`).Scan(&cipher)
	if errors.Is(err, sql.ErrNoRows) {
		return "", ErrSecretUnavailable
	}
	if err != nil {
		return "", wrap("get qqbot llm api key", err)
	}
	if !cipher.Valid || cipher.String == "" {
		return "", ErrSecretUnavailable
	}
	plain, err := s.decrypt(cipher.String)
	if err != nil {
		return "", fmt.Errorf("decrypt qqbot llm api key: %w", err)
	}
	return plain, nil
}

// PutQQBotSettings 保存设置；appSecret 为 nil 时保留已有密文，非 nil 时更新（空串表示清除）。
func (s *Store) PutQQBotSettings(ctx context.Context, in domain.QQBotSettings, appSecret *string) (domain.QQBotSettings, error) {
	return s.PutQQBotSettingsWithLLM(ctx, in, appSecret, nil)
}

// PutQQBotSettingsWithLLM 保存 QQ 机器人设置与可选的 LLM 自定义 Key。
// appSecret/llmAPIKey 为 nil 时保留已有密文；非 nil 时空串表示清除。
func (s *Store) PutQQBotSettingsWithLLM(ctx context.Context, in domain.QQBotSettings, appSecret, llmAPIKey *string) (domain.QQBotSettings, error) {
	var secretCipher, llmKeyCipher string
	if appSecret != nil {
		sealed, err := s.encrypt(*appSecret)
		if err != nil {
			return domain.QQBotSettings{}, fmt.Errorf("encrypt qqbot app secret: %w", err)
		}
		secretCipher = sealed
	}
	if llmAPIKey != nil {
		sealed, err := s.encrypt(*llmAPIKey)
		if err != nil {
			return domain.QQBotSettings{}, fmt.Errorf("encrypt qqbot llm api key: %w", err)
		}
		llmKeyCipher = sealed
	}
	if appSecret == nil || llmAPIKey == nil {
		var currentSecret, currentLLMKey string
		err := s.db.QueryRowContext(ctx, `SELECT app_secret, llm_api_key FROM qqbot_settings WHERE id=1`).Scan(&currentSecret, &currentLLMKey)
		if err != nil && !errors.Is(err, sql.ErrNoRows) {
			return domain.QQBotSettings{}, wrap("read qqbot secrets", err)
		}
		if appSecret == nil {
			secretCipher = currentSecret
		}
		if llmAPIKey == nil {
			llmKeyCipher = currentLLMKey
		}
	}
	now := nowString()
	keySource := in.LLMKeySource
	if keySource == "" {
		keySource = domain.QQBotLLMKeySourceDownstream
	}
	historyTurns := in.LLMHistoryTurns
	if historyTurns == 0 {
		historyTurns = domain.QQBotLLMHistoryDefault
	}
	if _, err := s.db.ExecContext(ctx, `
		INSERT INTO qqbot_settings(id, enabled, app_id, app_secret, callback_url, updated_at,
			llm_enabled, llm_base_url, llm_key_source, llm_downstream_key_id, llm_api_key,
			llm_default_model, llm_history_turns)
		VALUES(1, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
		ON CONFLICT(id) DO UPDATE SET
			enabled=excluded.enabled, app_id=excluded.app_id, app_secret=excluded.app_secret,
			callback_url=excluded.callback_url, updated_at=excluded.updated_at,
			llm_enabled=excluded.llm_enabled, llm_base_url=excluded.llm_base_url,
			llm_key_source=excluded.llm_key_source, llm_downstream_key_id=excluded.llm_downstream_key_id,
			llm_api_key=excluded.llm_api_key, llm_default_model=excluded.llm_default_model,
			llm_history_turns=excluded.llm_history_turns`,
		boolInt(in.Enabled), in.AppID, secretCipher, in.CallbackURL, now,
		boolInt(in.LLMEnabled), in.LLMBaseURL, keySource, in.LLMDownstreamKeyID, llmKeyCipher,
		in.LLMDefaultModel, historyTurns); err != nil {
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

// GetQQBotTargetByTypeOpenID 按 (type, openid) 读取目标；用于被动回复前确认目标仍存在。
func (s *Store) GetQQBotTargetByTypeOpenID(ctx context.Context, targetType, openID string) (domain.QQBotTarget, error) {
	row := s.db.QueryRowContext(ctx, `
		SELECT id, type, openid, name, enabled, source, last_event_at, created_at, updated_at
		FROM qqbot_targets WHERE type=? AND openid=?`, targetType, openID)
	out, err := scanQQBotTarget(row)
	if err != nil {
		return out, wrap("get qqbot target by openid", err)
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

// DeleteQQBotTarget 删除目标及其 AI 对话历史；发送记录与回复任务不设外键，历史保留。
func (s *Store) DeleteQQBotTarget(ctx context.Context, id int64) error {
	target, err := s.GetQQBotTarget(ctx, id)
	if err != nil {
		return err
	}
	tx, err := s.db.BeginTx(ctx, nil)
	if err != nil {
		return wrap("begin delete qqbot target", err)
	}
	defer tx.Rollback()
	if _, err := tx.ExecContext(ctx, `DELETE FROM qqbot_ai_messages WHERE target_type=? AND openid=?`, target.Type, target.OpenID); err != nil {
		return wrap("delete qqbot ai messages", err)
	}
	res, err := tx.ExecContext(ctx, `DELETE FROM qqbot_targets WHERE id=?`, id)
	if err := execAffected(res, err); err != nil {
		return wrap("delete qqbot target", err)
	}
	if err := tx.Commit(); err != nil {
		return wrap("commit delete qqbot target", err)
	}
	return nil
}

// RecordQQBotEvent 原子写入事件并按需自动登记目标；重复 event_id 返回 inserted=false。
func (s *Store) RecordQQBotEvent(ctx context.Context, event domain.QQBotEvent, target *domain.QQBotTargetCandidate) (bool, error) {
	return s.RecordQQBotEventWithAIReply(ctx, event, target, false)
}

// RecordQQBotEventWithAIReply 在事件首次落库的同一事务内，按需创建被动 AI 回复任务。
// 重复事件仍返回 inserted=false，不重复入队；任务 event_id 唯一作为第二道去重。
func (s *Store) RecordQQBotEventWithAIReply(ctx context.Context, event domain.QQBotEvent, target *domain.QQBotTargetCandidate, aiReply bool) (bool, error) {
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
	if aiReply && aiReplyEligible(event, target) {
		createdAt := event.ReceivedAt
		if createdAt == "" {
			createdAt = nowString()
		}
		if _, err := tx.ExecContext(ctx, `
			INSERT INTO qqbot_ai_replies(event_id, target_type, openid, inbound_message_id, content, status, created_at)
			VALUES(?, ?, ?, ?, ?, ?, ?)
			ON CONFLICT(event_id) DO NOTHING`,
			event.EventID, target.Type, target.OpenID, event.MessageID, event.Content,
			domain.QQBotAIReplyPending, createdAt); err != nil {
			return false, wrap("enqueue qqbot ai reply", err)
		}
	}
	if err := enqueueQQBotCommandTx(ctx, tx, event, target); err != nil {
		return false, err
	}
	if err := tx.Commit(); err != nil {
		return false, wrap("commit qqbot event", err)
	}
	return true, nil
}

func aiReplyEligible(event domain.QQBotEvent, target *domain.QQBotTargetCandidate) bool {
	if target == nil || target.OpenID == "" {
		return false
	}
	if target.Type != domain.QQBotTargetC2C && target.Type != domain.QQBotTargetGroup {
		return false
	}
	if strings.TrimSpace(event.MessageID) == "" || strings.TrimSpace(event.Content) == "" {
		return false
	}
	return event.EventType == "C2C_MESSAGE_CREATE" || event.EventType == "GROUP_AT_MESSAGE_CREATE"
}

// enqueueQQBotCommandTx records a parsed email/lottery command in the same transaction
// as the authenticated event. Callback never performs SMTP/Sub2API work synchronously.
func enqueueQQBotCommandTx(ctx context.Context, tx *sql.Tx, event domain.QQBotEvent, target *domain.QQBotTargetCandidate) error {
	if target == nil || target.OpenID == "" || strings.TrimSpace(event.MessageID) == "" || strings.TrimSpace(event.UserOpenID) == "" {
		return nil
	}
	if target.Type != domain.QQBotTargetC2C && target.Type != domain.QQBotTargetGroup {
		return nil
	}
	if event.EventType != "C2C_MESSAGE_CREATE" && event.EventType != "GROUP_AT_MESSAGE_CREATE" {
		return nil
	}
	if _, ok := domain.ParseQQBotCommand(event.Content); !ok {
		return nil
	}
	at := event.ReceivedAt
	if at == "" {
		at = nowString()
	}
	_, err := tx.ExecContext(ctx, `
		INSERT INTO qqbot_command_jobs(event_id, target_type, openid, inbound_message_id, user_openid, content, status, created_at, updated_at)
		VALUES(?,?,?,?,?,?,?,?,?)
		ON CONFLICT(event_id) DO NOTHING`,
		event.EventID, target.Type, target.OpenID, event.MessageID, event.UserOpenID, event.Content,
		domain.LotteryCommandPending, at, at)
	return wrap("enqueue qqbot command", err)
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

func scanQQBotAIReply(row rowScanner) (domain.QQBotAIReply, error) {
	var out domain.QQBotAIReply
	var fallback int
	if err := row.Scan(&out.ID, &out.EventID, &out.TargetType, &out.OpenID, &out.InboundMessageID,
		&out.Content, &out.Status, &out.ErrorCode, &out.ErrorMessage, &fallback,
		&out.CreatedAt, &out.SentAt, &out.DurationMS); err != nil {
		return out, err
	}
	out.FallbackUsed = intBool(fallback)
	return out, nil
}

// ClaimQQBotAIReply 领取最早的一条 pending 任务并先写 sending；没有任务返回 ok=false。
func (s *Store) ClaimQQBotAIReply(ctx context.Context) (domain.QQBotAIReply, bool, error) {
	tx, err := s.db.BeginTx(ctx, nil)
	if err != nil {
		return domain.QQBotAIReply{}, false, wrap("begin claim qqbot ai reply", err)
	}
	defer tx.Rollback()
	row := tx.QueryRowContext(ctx, `
		SELECT id, event_id, target_type, openid, inbound_message_id, content, status,
		       error_code, error_message, fallback_used, created_at, sent_at, duration_ms
		FROM qqbot_ai_replies WHERE status='pending' ORDER BY id ASC LIMIT 1`)
	job, err := scanQQBotAIReply(row)
	if errors.Is(err, sql.ErrNoRows) {
		return domain.QQBotAIReply{}, false, nil
	}
	if err != nil {
		return domain.QQBotAIReply{}, false, wrap("select qqbot ai reply", err)
	}
	res, err := tx.ExecContext(ctx, `UPDATE qqbot_ai_replies SET status=? WHERE id=? AND status=?`,
		domain.QQBotAIReplySending, job.ID, domain.QQBotAIReplyPending)
	if err != nil {
		return domain.QQBotAIReply{}, false, wrap("claim qqbot ai reply", err)
	}
	affected, err := res.RowsAffected()
	if err != nil {
		return domain.QQBotAIReply{}, false, wrap("claim qqbot ai reply affected", err)
	}
	if affected == 0 {
		return domain.QQBotAIReply{}, false, nil
	}
	if err := tx.Commit(); err != nil {
		return domain.QQBotAIReply{}, false, wrap("commit claim qqbot ai reply", err)
	}
	job.Status = domain.QQBotAIReplySending
	return job, true, nil
}

// RecoverQQBotAIReplySending 把启动前遗留的 sending 任务标记为 unknown；不可知结果不重放。
func (s *Store) RecoverQQBotAIReplySending(ctx context.Context) error {
	_, err := s.db.ExecContext(ctx, `
		UPDATE qqbot_ai_replies
		SET status=?, error_code=?, error_message=?
		WHERE status=?`,
		domain.QQBotAIReplyUnknown, domain.CodeQQBotLLMReplyFailed, "进程中断，回复结果未知", domain.QQBotAIReplySending)
	if err != nil {
		return wrap("recover qqbot ai reply sending", err)
	}
	return nil
}

// FinishQQBotAIReply 更新任务终态；仅终态写入，不提供把 unknown 改回 pending 的路径。
func (s *Store) FinishQQBotAIReply(ctx context.Context, id int64, status, errorCode, errorMessage string, fallbackUsed bool, sentAt string, durationMS int64) error {
	res, err := s.db.ExecContext(ctx, `
		UPDATE qqbot_ai_replies
		SET status=?, error_code=?, error_message=?, fallback_used=?, sent_at=?, duration_ms=?
		WHERE id=?`,
		status, errorCode, errorMessage, boolInt(fallbackUsed), sentAt, durationMS, id)
	if err != nil {
		return wrap("finish qqbot ai reply", err)
	}
	if _, err := res.RowsAffected(); err != nil {
		return wrap("finish qqbot ai reply affected", err)
	}
	return nil
}

// GetQQBotAIReplyByEventID 读取一条回复任务（测试/排查用；不返回给管理 API）。
func (s *Store) GetQQBotAIReplyByEventID(ctx context.Context, eventID string) (domain.QQBotAIReply, error) {
	row := s.db.QueryRowContext(ctx, `
		SELECT id, event_id, target_type, openid, inbound_message_id, content, status,
		       error_code, error_message, fallback_used, created_at, sent_at, duration_ms
		FROM qqbot_ai_replies WHERE event_id=?`, eventID)
	out, err := scanQQBotAIReply(row)
	if err != nil {
		return out, wrap("get qqbot ai reply", err)
	}
	return out, nil
}

// ListQQBotAIMessages 返回某目标最近 limit 条历史，按时间从旧到新排列。
func (s *Store) ListQQBotAIMessages(ctx context.Context, targetType, openID string, limit int) ([]domain.QQBotAIMessage, error) {
	if limit <= 0 {
		return []domain.QQBotAIMessage{}, nil
	}
	rows, err := s.db.QueryContext(ctx, `
		SELECT id, target_type, openid, role, content, created_at
		FROM qqbot_ai_messages
		WHERE target_type=? AND openid=?
		ORDER BY id DESC LIMIT ?`, targetType, openID, limit)
	if err != nil {
		return nil, wrap("list qqbot ai messages", err)
	}
	defer rows.Close()
	out := make([]domain.QQBotAIMessage, 0, limit)
	for rows.Next() {
		var m domain.QQBotAIMessage
		if err := rows.Scan(&m.ID, &m.TargetType, &m.OpenID, &m.Role, &m.Content, &m.CreatedAt); err != nil {
			return nil, wrap("scan qqbot ai message", err)
		}
		out = append(out, m)
	}
	if err := rows.Err(); err != nil {
		return nil, wrap("list qqbot ai messages", err)
	}
	for i, j := 0, len(out)-1; i < j; i, j = i+1, j-1 {
		out[i], out[j] = out[j], out[i]
	}
	return out, nil
}

// SaveQQBotAITurn 原子写入一轮成功送达的 user/assistant 历史，并按目标裁剪到最近 maxMessages 条。
func (s *Store) SaveQQBotAITurn(ctx context.Context, targetType, openID, userContent, assistantContent string, maxMessages int) error {
	if maxMessages < 2 {
		maxMessages = 2
	}
	tx, err := s.db.BeginTx(ctx, nil)
	if err != nil {
		return wrap("begin save qqbot ai turn", err)
	}
	defer tx.Rollback()
	now := nowString()
	if _, err := tx.ExecContext(ctx, `
		INSERT INTO qqbot_ai_messages(target_type, openid, role, content, created_at)
		VALUES(?, ?, 'user', ?, ?)`, targetType, openID, userContent, now); err != nil {
		return wrap("insert qqbot ai user message", err)
	}
	if _, err := tx.ExecContext(ctx, `
		INSERT INTO qqbot_ai_messages(target_type, openid, role, content, created_at)
		VALUES(?, ?, 'assistant', ?, ?)`, targetType, openID, assistantContent, now); err != nil {
		return wrap("insert qqbot ai assistant message", err)
	}
	if _, err := tx.ExecContext(ctx, `
		DELETE FROM qqbot_ai_messages
		WHERE target_type=? AND openid=? AND id NOT IN (
			SELECT id FROM qqbot_ai_messages WHERE target_type=? AND openid=? ORDER BY id DESC LIMIT ?
		)`, targetType, openID, targetType, openID, maxMessages); err != nil {
		return wrap("prune qqbot ai messages", err)
	}
	if err := tx.Commit(); err != nil {
		return wrap("commit save qqbot ai turn", err)
	}
	return nil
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
	if _, err := s.db.ExecContext(ctx, `
		DELETE FROM qqbot_ai_replies
		WHERE status IN ('sent','failed','unknown') AND julianday(created_at) < julianday(?)`, at); err != nil {
		return events, deliveries, wrap("prune qqbot ai replies", err)
	}
	return events, deliveries, nil
}
