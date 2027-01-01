package persistence

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"time"

	"modelharbor/internal/domain"
)

var ErrNotificationNotRetryable = errors.New("notification not retryable")

// ReconcileNotifications evaluates all active rules against local data. It never calls upstream.
func (s *Store) ReconcileNotifications(ctx context.Context, now time.Time) error {
	tx, err := s.db.BeginTx(ctx, nil)
	if err != nil {
		return wrap("begin notification reconciliation", err)
	}
	defer tx.Rollback()
	if err := s.reconcileNotificationsTx(ctx, tx, now, nil); err != nil {
		return err
	}
	if err := tx.Commit(); err != nil {
		return wrap("commit notification reconciliation", err)
	}
	return nil
}

// PreviewNotificationRule evaluates a draft against local snapshots without saving or sending.
func (s *Store) PreviewNotificationRule(ctx context.Context, in domain.NotificationRuleInput, now time.Time) ([]domain.NotificationPreviewItem, error) {
	tx, err := s.db.BeginTx(ctx, &sql.TxOptions{ReadOnly: true})
	if err != nil {
		return nil, wrap("begin notification preview", err)
	}
	defer tx.Rollback()
	accounts, err := loadNotificationAccountsTx(ctx, tx, nil)
	if err != nil {
		return nil, err
	}
	recipients, err := loadNotificationRecipientsTx(ctx, tx)
	if err != nil {
		return nil, err
	}
	rule := domain.NotificationRule{NotificationRuleInput: in}
	rule.Enabled = true // A preview is what would happen if this draft were enabled.
	out := make([]domain.NotificationPreviewItem, 0, len(accounts))
	for i := range accounts {
		a := &accounts[i]
		e := evaluateNotificationAccount(a, rule, now)
		item := domain.NotificationPreviewItem{
			AccountID: a.id, SiteID: a.siteID, SiteName: a.siteName, AccountName: a.name,
			Models: e.models, BalanceUSD: e.balance, SnapshotAt: e.snapshotAt, ReasonCode: e.reason,
			Matched: e.matched, EligibleRecipientCount: notificationEligibleCount(in.NotificationRuleConfig, recipients),
		}
		if e.fresh && e.balance != nil {
			parseAt, _ := parseNotificationTime(e.snapshotAt)
			ttl := domain.SnapshotTTLForInterval(a.interval)
			if in.MaxSnapshotAgeSeconds > 0 {
				custom := time.Duration(in.MaxSnapshotAgeSeconds) * time.Second
				if custom < ttl {
					ttl = custom
				}
			}
			item.SnapshotExpiresAt = notificationTime(parseAt.Add(ttl))
		}
		// Historical reconciliation is durable, so the stored issue state is meaningful even if
		// the current snapshot is stale; a preview without an issue shows normal.
		item.IssueState = "normal"
		out = append(out, item)
	}
	return out, nil
}

// ListNotificationIssues returns durable low/recovered facts with their latest evaluation reason.
func (s *Store) ListNotificationIssues(ctx context.Context, limit int) ([]domain.NotificationIssue, int, error) {
	var total int
	if err := s.db.QueryRowContext(ctx, `SELECT COUNT(*) FROM notification_issues`).Scan(&total); err != nil {
		return nil, 0, wrap("count notification issues", err)
	}
	rows, err := s.db.QueryContext(ctx, `
		SELECT i.id, i.rule_id, COALESCE(r.name,''), COALESCE(r.current_version, 0), i.account_id,
		       COALESCE(a.site_id, 0), COALESCE(s.name, ''), COALESCE(a.name, '账号 #' || i.account_id),
		       i.model_names, i.status, i.opened_at, i.resolved_at, i.opened_snapshot_at, i.resolved_snapshot_at,
		       i.last_balance_usd, i.last_snapshot_at, i.last_evaluated_at, i.last_reason_code, i.notify_reason_code
		FROM notification_issues i
		LEFT JOIN notification_rules r ON r.id=i.rule_id
		LEFT JOIN accounts a ON a.id=i.account_id
		LEFT JOIN sites s ON s.id=a.site_id
		ORDER BY i.id DESC LIMIT ?`, limit)
	if err != nil {
		return nil, 0, wrap("list notification issues", err)
	}
	defer rows.Close()
	out := make([]domain.NotificationIssue, 0)
	for rows.Next() {
		var issue domain.NotificationIssue
		var modelsRaw string
		var balance sql.NullString
		if err := rows.Scan(&issue.ID, &issue.RuleID, &issue.RuleName, &issue.RuleVersion, &issue.AccountID,
			&issue.SiteID, &issue.SiteName, &issue.AccountName, &modelsRaw, &issue.State, &issue.OpenedAt,
			&issue.ResolvedAt, &issue.OpenedSnapshotAt, &issue.ResolvedSnapshotAt, &balance,
			&issue.LastSnapshotAt, &issue.LastEvalAt, &issue.LastReasonCode, &issue.NotifyReasonCode); err != nil {
			return nil, 0, wrap("scan notification issue", err)
		}
		if balance.Valid {
			v := balance.String
			issue.LastBalanceUSD = &v
		}
		if issue.ModelNames == nil {
			issue.ModelNames = []string{}
		}
		_ = json.Unmarshal([]byte(modelsRaw), &issue.ModelNames)
		out = append(out, issue)
	}
	if err := rows.Err(); err != nil {
		return nil, 0, wrap("iterate notification issues", err)
	}
	return out, total, nil
}

const notificationDeliverySelect = `
	SELECT n.id, n.rule_id, COALESCE(r.name,''), n.rule_version, n.recipient_id, n.recipient_name,
	       n.channel, n.target_id, n.target_name, n.issue_id, n.account_id,
	       COALESCE(a.name, '账号 #' || n.account_id), n.kind, n.cycle, n.status, n.reason_code,
	       n.error_code, n.upstream_code, n.message_id, n.content, n.created_at, n.sent_at,
	       n.last_attempt_at, n.attempt_count, n.binding_id, n.onboarding_id
	FROM notifications n
	LEFT JOIN notification_rules r ON r.id=n.rule_id
	LEFT JOIN accounts a ON a.id=n.account_id`

func scanNotificationDelivery(scanner interface{ Scan(...any) error }) (domain.NotificationDeliveryRow, error) {
	var d domain.NotificationDeliveryRow
	err := scanner.Scan(&d.ID, &d.RuleID, &d.RuleName, &d.RuleVersion, &d.RecipientID, &d.RecipientName,
		&d.Channel, &d.TargetID, &d.TargetName, &d.IssueID, &d.AccountID, &d.AccountName, &d.Kind,
		&d.Cycle, &d.Status, &d.ReasonCode, &d.ErrorCode, &d.UpstreamCode, &d.MessageID, &d.Content,
		&d.CreatedAt, &d.SentAt, &d.LastAttemptAt, &d.AttemptCount, &d.BindingID, &d.OnboardingID)
	if d.Status == domain.NotificationDeliverySending {
		d.Status = domain.NotificationDeliveryPending
	}
	return d, err
}

func (s *Store) ListNotificationDeliveries(ctx context.Context, limit int) ([]domain.NotificationDelivery, int, error) {
	var total int
	if err := s.db.QueryRowContext(ctx, `SELECT COUNT(*) FROM notifications`).Scan(&total); err != nil {
		return nil, 0, wrap("count notifications", err)
	}
	rows, err := s.db.QueryContext(ctx, notificationDeliverySelect+` ORDER BY n.created_at DESC, n.id DESC LIMIT ?`, limit)
	if err != nil {
		return nil, 0, wrap("list notifications", err)
	}
	defer rows.Close()
	out := make([]domain.NotificationDelivery, 0)
	for rows.Next() {
		row, err := scanNotificationDelivery(rows)
		if err != nil {
			return nil, 0, wrap("scan notification", err)
		}
		out = append(out, row.NotificationDelivery)
	}
	if err := rows.Err(); err != nil {
		return nil, 0, wrap("iterate notifications", err)
	}
	return out, total, nil
}

func (s *Store) GetNotificationDeliveryRow(ctx context.Context, id int64) (domain.NotificationDeliveryRow, error) {
	row, err := scanNotificationDelivery(s.db.QueryRowContext(ctx, notificationDeliverySelect+` WHERE n.id=?`, id))
	return row, wrap("get notification", err)
}

func (s *Store) NotificationOverview(ctx context.Context) (domain.NotificationOverview, error) {
	var out domain.NotificationOverview
	queries := []struct {
		q   string
		dst *int
	}{
		{`SELECT COUNT(*) FROM notification_rules`, &out.RuleCount},
		{`SELECT COUNT(*) FROM notification_rules WHERE enabled=1`, &out.EnabledRuleCount},
		{`SELECT COUNT(*) FROM notification_topics WHERE enabled=1`, &out.RecipientCount},
		{`SELECT COUNT(*) FROM notification_issues WHERE status='low'`, &out.ActiveIssueCount},
		{`SELECT COUNT(*) FROM notifications WHERE status IN ('pending','sending')`, &out.PendingCount},
		{`SELECT COUNT(*) FROM notifications WHERE status='failed'`, &out.FailedCount},
		{`SELECT COUNT(*) FROM notifications WHERE status='unknown'`, &out.UnknownCount},
	}
	for _, item := range queries {
		if err := s.db.QueryRowContext(ctx, item.q).Scan(item.dst); err != nil {
			return out, wrap("notification overview", err)
		}
	}
	var ready int
	if err := s.db.QueryRowContext(ctx, `SELECT CASE WHEN enabled=1 AND app_id<>'' AND app_secret<>'' THEN 1 ELSE 0 END FROM qqbot_settings WHERE id=1`).Scan(&ready); err != nil && !errors.Is(err, sql.ErrNoRows) {
		return out, wrap("notification qq readiness", err)
	}
	out.QQReady = ready == 1
	return out, nil
}

// ListNotificationFacts returns immutable transition facts in reverse creation order.
func (s *Store) ListNotificationFacts(ctx context.Context, limit int) ([]domain.NotificationFact, int, error) {
	var total int
	if err := s.db.QueryRowContext(ctx, `SELECT COUNT(*) FROM notification_facts`).Scan(&total); err != nil {
		return nil, 0, wrap("count notification facts", err)
	}
	rows, err := s.db.QueryContext(ctx, `
		SELECT id, type, type_version, rule_id, onboarding_id, issue_id, account_id, snapshot_at, recorded_at, payload
		FROM notification_facts ORDER BY id DESC LIMIT ?`, limit)
	if err != nil {
		return nil, 0, wrap("list notification facts", err)
	}
	defer rows.Close()
	out := make([]domain.NotificationFact, 0)
	for rows.Next() {
		var f domain.NotificationFact
		var raw string
		if err := rows.Scan(&f.ID, &f.Type, &f.TypeVersion, &f.RuleID, &f.OnboardingID, &f.IssueID, &f.AccountID, &f.SnapshotAt, &f.RecordedAt, &raw); err != nil {
			return nil, 0, wrap("scan notification fact", err)
		}
		f.Payload = []byte(raw)
		out = append(out, f)
	}
	if err := rows.Err(); err != nil {
		return nil, 0, wrap("iterate notification facts", err)
	}
	return out, total, nil
}
