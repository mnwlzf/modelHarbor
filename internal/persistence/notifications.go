// FR-NTF-001/005：通知接收人、规则版本与不可变配置的持久化入口。
package persistence

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"strings"
	"time"

	"modelharbor/internal/domain"
)

func notificationTime(t time.Time) string { return t.UTC().Format(time.RFC3339Nano) }

func parseNotificationTime(raw string) (time.Time, bool) {
	raw = strings.TrimSpace(raw)
	for _, layout := range []string{time.RFC3339Nano, time.RFC3339} {
		if t, err := time.Parse(layout, raw); err == nil {
			return t.UTC(), true
		}
	}
	return time.Time{}, false
}

// CreateNotificationRecipient saves a recipient and optionally its first active QQ binding.
func (s *Store) CreateNotificationRecipient(ctx context.Context, name, notes string, enabled bool, qqTargetID *int64, now time.Time) (domain.NotificationRecipient, error) {
	tx, err := s.db.BeginTx(ctx, nil)
	if err != nil {
		return domain.NotificationRecipient{}, wrap("begin notification recipient", err)
	}
	defer tx.Rollback()
	at := notificationTime(now)
	res, err := tx.ExecContext(ctx, `INSERT INTO notification_topics(name, notes, enabled, created_at, updated_at) VALUES(?,?,?,?,?)`,
		name, notes, enabled, at, at)
	if err != nil {
		return domain.NotificationRecipient{}, wrap("insert notification recipient", err)
	}
	id, err := res.LastInsertId()
	if err != nil {
		return domain.NotificationRecipient{}, wrap("notification recipient id", err)
	}
	if qqTargetID != nil && *qqTargetID > 0 {
		if _, err := replaceNotificationBindingTx(ctx, tx, id, *qqTargetID, now); err != nil {
			return domain.NotificationRecipient{}, err
		}
	}
	if err := tx.Commit(); err != nil {
		return domain.NotificationRecipient{}, wrap("commit notification recipient", err)
	}
	return s.GetNotificationRecipient(ctx, id)
}

// UpdateNotificationRecipient patches the recipient and optionally replaces its active QQ channel.
func (s *Store) UpdateNotificationRecipient(ctx context.Context, id int64, in domain.NotificationRecipientPatch, now time.Time) (domain.NotificationRecipient, error) {
	tx, err := s.db.BeginTx(ctx, nil)
	if err != nil {
		return domain.NotificationRecipient{}, wrap("begin update notification recipient", err)
	}
	defer tx.Rollback()
	var name, notes string
	var enabled bool
	if err := tx.QueryRowContext(ctx, `SELECT name, notes, enabled FROM notification_topics WHERE id=?`, id).
		Scan(&name, &notes, &enabled); err != nil {
		return domain.NotificationRecipient{}, wrap("load notification recipient", err)
	}
	if in.Name != nil {
		name = *in.Name
	}
	if in.Notes != nil {
		notes = *in.Notes
	}
	if in.Enabled != nil {
		enabled = *in.Enabled
	}
	at := notificationTime(now)
	if _, err := tx.ExecContext(ctx, `UPDATE notification_topics SET name=?, notes=?, enabled=?, updated_at=? WHERE id=?`,
		name, notes, enabled, at, id); err != nil {
		return domain.NotificationRecipient{}, wrap("update notification recipient", err)
	}
	if in.QQTargetID != nil {
		if *in.QQTargetID > 0 {
			if _, err := replaceNotificationBindingTx(ctx, tx, id, *in.QQTargetID, now); err != nil {
				return domain.NotificationRecipient{}, err
			}
		} else {
			if _, err := tx.ExecContext(ctx, `UPDATE notification_bindings SET enabled=0, updated_at=? WHERE recipient_id=? AND channel='qq' AND enabled=1`,
				at, id); err != nil {
				return domain.NotificationRecipient{}, wrap("disable notification binding", err)
			}
		}
	}
	if err := tx.Commit(); err != nil {
		return domain.NotificationRecipient{}, wrap("commit update notification recipient", err)
	}
	return s.GetNotificationRecipient(ctx, id)
}

func replaceNotificationBindingTx(ctx context.Context, tx *sql.Tx, recipientID, targetID int64, now time.Time) (int64, error) {
	at := notificationTime(now)
	var existing int64
	err := tx.QueryRowContext(ctx, `SELECT id FROM notification_bindings WHERE recipient_id=? AND channel='qq' AND enabled=1`, recipientID).Scan(&existing)
	if err != nil && !errors.Is(err, sql.ErrNoRows) {
		return 0, wrap("load active notification binding", err)
	}
	var currentTarget int64
	if existing > 0 {
		if err := tx.QueryRowContext(ctx, `SELECT target_id FROM notification_bindings WHERE id=?`, existing).Scan(&currentTarget); err != nil {
			return 0, wrap("load active notification target", err)
		}
		if currentTarget == targetID {
			return existing, nil
		}
		if _, err := tx.ExecContext(ctx, `UPDATE notification_bindings SET enabled=0, updated_at=? WHERE id=?`, at, existing); err != nil {
			return 0, wrap("replace notification binding", err)
		}
	}
	res, err := tx.ExecContext(ctx, `INSERT INTO notification_bindings(recipient_id, channel, target_id, enabled, created_at, updated_at) VALUES(?,?,?,?,?,?)`,
		recipientID, domain.NotificationChannelQQ, targetID, true, at, at)
	if err != nil {
		return 0, wrap("insert notification binding", err)
	}
	id, err := res.LastInsertId()
	if err != nil {
		return 0, wrap("notification binding id", err)
	}
	return id, nil
}

// GetNotificationRecipient returns one recipient with only its active channel.
func (s *Store) GetNotificationRecipient(ctx context.Context, id int64) (domain.NotificationRecipient, error) {
	var out domain.NotificationRecipient
	if err := s.db.QueryRowContext(ctx, `SELECT id, name, notes, enabled, created_at, updated_at FROM notification_topics WHERE id=?`, id).
		Scan(&out.ID, &out.Name, &out.Notes, &out.Enabled, &out.CreatedAt, &out.UpdatedAt); err != nil {
		return out, wrap("get notification recipient", err)
	}
	bindings, err := s.notificationBindings(ctx, id)
	if err != nil {
		return out, err
	}
	out.Bindings = bindings
	return out, nil
}

func (s *Store) notificationBindings(ctx context.Context, recipientID int64) ([]domain.NotificationBinding, error) {
	rows, err := s.db.QueryContext(ctx, `
		SELECT b.id, b.channel, b.target_id, COALESCE(t.name,''), COALESCE(t.enabled,0), b.enabled, b.created_at
		FROM notification_bindings b LEFT JOIN qqbot_targets t ON t.id=b.target_id
		WHERE b.recipient_id=? AND b.enabled=1 ORDER BY b.id DESC`, recipientID)
	if err != nil {
		return nil, wrap("list notification bindings", err)
	}
	defer rows.Close()
	out := make([]domain.NotificationBinding, 0, 1)
	for rows.Next() {
		var b domain.NotificationBinding
		if err := rows.Scan(&b.ID, &b.Channel, &b.TargetID, &b.TargetName, &b.TargetEnabled, &b.Enabled, &b.CreatedAt); err != nil {
			return nil, wrap("scan notification binding", err)
		}
		out = append(out, b)
	}
	if err := rows.Err(); err != nil {
		return nil, wrap("iterate notification bindings", err)
	}
	return out, nil
}

func (s *Store) ListNotificationRecipients(ctx context.Context) ([]domain.NotificationRecipient, error) {
	rows, err := s.db.QueryContext(ctx, `SELECT id, name, notes, enabled, created_at, updated_at FROM notification_topics ORDER BY id`)
	if err != nil {
		return nil, wrap("list notification recipients", err)
	}
	out := make([]domain.NotificationRecipient, 0)
	for rows.Next() {
		var r domain.NotificationRecipient
		if err := rows.Scan(&r.ID, &r.Name, &r.Notes, &r.Enabled, &r.CreatedAt, &r.UpdatedAt); err != nil {
			rows.Close()
			return nil, wrap("scan notification recipient", err)
		}
		out = append(out, r)
	}
	if err := rows.Err(); err != nil {
		rows.Close()
		return nil, wrap("iterate notification recipients", err)
	}
	rows.Close()
	for i := range out {
		bindings, err := s.notificationBindings(ctx, out[i].ID)
		if err != nil {
			return nil, err
		}
		out[i].Bindings = bindings
	}
	return out, nil
}

func decodeNotificationConfig(raw string) (domain.NotificationRuleConfig, error) {
	var cfg domain.NotificationRuleConfig
	if err := json.Unmarshal([]byte(raw), &cfg); err != nil {
		return cfg, wrap("decode notification rule", err)
	}
	if cfg.ModelNames == nil {
		cfg.ModelNames = []string{}
	}
	if cfg.RecipientIDs == nil {
		cfg.RecipientIDs = []int64{}
	}
	return cfg, nil
}

func encodeNotificationConfig(cfg domain.NotificationRuleConfig) (string, error) {
	if cfg.ModelNames == nil {
		cfg.ModelNames = []string{}
	}
	if cfg.RecipientIDs == nil {
		cfg.RecipientIDs = []int64{}
	}
	raw, err := json.Marshal(cfg)
	if err != nil {
		return "", wrap("encode notification rule", err)
	}
	return string(raw), nil
}

func scanNotificationRuleScanner(scanner interface{ Scan(...any) error }) (domain.NotificationRule, error) {
	var r domain.NotificationRule
	var raw string
	var enabled bool
	if err := scanner.Scan(&r.ID, &r.Name, &r.Kind, &r.TypeVersion, &enabled, &r.CurrentVersion, &r.CreatedAt, &r.UpdatedAt, &raw); err != nil {
		return r, wrap("scan notification rule", err)
	}
	cfg, err := decodeNotificationConfig(raw)
	if err != nil {
		return r, err
	}
	r.Enabled = enabled
	r.NotificationRuleConfig = cfg
	return r, nil
}

const notificationRuleSelect = `
	SELECT r.id, r.name, r.kind, r.type_version, r.enabled, r.current_version, r.created_at, r.updated_at, v.config
	FROM notification_rules r JOIN notification_rule_versions v ON v.rule_id=r.id AND v.version=r.current_version`

// ListNotificationRules returns logical rules with their current immutable versions.
func (s *Store) ListNotificationRules(ctx context.Context) ([]domain.NotificationRule, error) {
	rows, err := s.db.QueryContext(ctx, notificationRuleSelect+` ORDER BY r.id`)
	if err != nil {
		return nil, wrap("list notification rules", err)
	}
	defer rows.Close()
	out := make([]domain.NotificationRule, 0)
	for rows.Next() {
		r, err := scanNotificationRuleScanner(rows)
		if err != nil {
			return nil, err
		}
		out = append(out, r)
	}
	if err := rows.Err(); err != nil {
		return nil, wrap("iterate notification rules", err)
	}
	return out, nil
}

func (s *Store) GetNotificationRule(ctx context.Context, id int64) (domain.NotificationRule, error) {
	return scanNotificationRuleScanner(s.db.QueryRowContext(ctx, notificationRuleSelect+` WHERE r.id=?`, id))
}

// CreateNotificationRule saves version 1 and evaluates all local accounts in the same transaction.
func (s *Store) CreateNotificationRule(ctx context.Context, in domain.NotificationRuleInput, now time.Time) (domain.NotificationRule, error) {
	tx, err := s.db.BeginTx(ctx, nil)
	if err != nil {
		return domain.NotificationRule{}, wrap("begin create notification rule", err)
	}
	defer tx.Rollback()
	at := notificationTime(now)
	config, err := encodeNotificationConfig(in.NotificationRuleConfig)
	if err != nil {
		return domain.NotificationRule{}, err
	}
	res, err := tx.ExecContext(ctx, `INSERT INTO notification_rules(name, kind, type_version, enabled, current_version, created_at, updated_at) VALUES(?,?,?,?,1,?,?)`,
		in.Name, in.Kind, in.TypeVersion, in.Enabled, at, at)
	if err != nil {
		return domain.NotificationRule{}, wrap("insert notification rule", err)
	}
	id, err := res.LastInsertId()
	if err != nil {
		return domain.NotificationRule{}, wrap("notification rule id", err)
	}
	if _, err := tx.ExecContext(ctx, `INSERT INTO notification_rule_versions(rule_id, version, config, created_at) VALUES(?,1,?,?)`, id, config, at); err != nil {
		return domain.NotificationRule{}, wrap("insert notification rule version", err)
	}
	if err := s.reconcileNotificationsTx(ctx, tx, now, nil); err != nil {
		return domain.NotificationRule{}, err
	}
	if err := tx.Commit(); err != nil {
		return domain.NotificationRule{}, wrap("commit notification rule", err)
	}
	return s.GetNotificationRule(ctx, id)
}

// UpdateNotificationRule always appends an immutable version and reconciles atomically.
func (s *Store) UpdateNotificationRule(ctx context.Context, id int64, in domain.NotificationRuleInput, now time.Time) (domain.NotificationRule, error) {
	tx, err := s.db.BeginTx(ctx, nil)
	if err != nil {
		return domain.NotificationRule{}, wrap("begin update notification rule", err)
	}
	defer tx.Rollback()
	var current int
	if err := tx.QueryRowContext(ctx, `SELECT current_version FROM notification_rules WHERE id=?`, id).Scan(&current); err != nil {
		return domain.NotificationRule{}, wrap("load notification rule", err)
	}
	next := current + 1
	config, err := encodeNotificationConfig(in.NotificationRuleConfig)
	if err != nil {
		return domain.NotificationRule{}, err
	}
	at := notificationTime(now)
	if _, err := tx.ExecContext(ctx, `INSERT INTO notification_rule_versions(rule_id, version, config, created_at) VALUES(?,?,?,?)`, id, next, config, at); err != nil {
		return domain.NotificationRule{}, wrap("insert notification rule version", err)
	}
	if _, err := tx.ExecContext(ctx, `UPDATE notification_rules SET name=?, enabled=?, current_version=?, updated_at=? WHERE id=?`,
		in.Name, in.Enabled, next, at, id); err != nil {
		return domain.NotificationRule{}, wrap("update notification rule", err)
	}
	if err := s.reconcileNotificationsTx(ctx, tx, now, nil); err != nil {
		return domain.NotificationRule{}, err
	}
	if err := tx.Commit(); err != nil {
		return domain.NotificationRule{}, wrap("commit notification rule", err)
	}
	return s.GetNotificationRule(ctx, id)
}
