package persistence

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"math"
	"sort"
	"strconv"
	"strings"
	"time"
	"unicode/utf8"

	"modelharbor/internal/domain"
)

// FR-NTF-002/003：本地余额事实、观察问题与通知入队/取消在同一事务中推进。

type notificationAccount struct {
	id          int64
	siteID      int64
	name        string
	siteName    string
	enabled     bool
	siteEnabled bool
	snapshot    *domain.ManagementSnapshot
	interval    int
	models      []string
}

type notificationBindingState struct {
	id            int64
	recipientID   int64
	targetID      int64
	targetName    string
	targetEnabled bool
	targetExists  bool
	targetType    string
}

type notificationRecipientState struct {
	id       int64
	name     string
	enabled  bool
	bindings []notificationBindingState
}

type notificationEval struct {
	accountID  int64
	models     []string
	balance    *string
	snapshotAt string
	expiresAt  string
	inScope    bool
	disabled   bool
	matched    bool
	fresh      bool
	reason     string
}

func (e notificationEval) known() bool { return e.balance != nil && e.fresh }

func loadNotificationAccountsTx(ctx context.Context, tx *sql.Tx, accountID *int64) ([]notificationAccount, error) {
	query := `
		SELECT a.id, a.site_id, a.name, a.enabled, s.name, s.enabled, COALESCE(m.snapshot,''), COALESCE(m.settings,'')
		FROM accounts a
		JOIN sites s ON s.id=a.site_id
		LEFT JOIN account_management m ON m.account_id=a.id`
	var rows *sql.Rows
	var err error
	if accountID != nil {
		query += ` WHERE a.id=? ORDER BY a.id`
		rows, err = tx.QueryContext(ctx, query, *accountID)
	} else {
		query += ` ORDER BY a.id`
		rows, err = tx.QueryContext(ctx, query)
	}
	if err != nil {
		return nil, wrap("load notification accounts", err)
	}
	out := make([]notificationAccount, 0)
	for rows.Next() {
		var a notificationAccount
		var snapshotRaw, settingsRaw string
		if err := rows.Scan(&a.id, &a.siteID, &a.name, &a.enabled, &a.siteName, &a.siteEnabled, &snapshotRaw, &settingsRaw); err != nil {
			rows.Close()
			return nil, wrap("scan notification account", err)
		}
		a.interval = domain.DefaultManagementIntervalMinutes
		if raw := strings.TrimSpace(settingsRaw); raw != "" && raw != "{}" {
			var settings domain.ManagementSettings
			if json.Unmarshal([]byte(raw), &settings) == nil {
				a.interval = settings.Normalize().IntervalMinutes
			}
		}
		if raw := strings.TrimSpace(snapshotRaw); raw != "" && raw != "{}" {
			var snapshot domain.ManagementSnapshot
			if json.Unmarshal([]byte(raw), &snapshot) == nil {
				a.snapshot = &snapshot
			}
		}
		out = append(out, a)
	}
	if err := rows.Err(); err != nil {
		rows.Close()
		return nil, wrap("iterate notification accounts", err)
	}
	rows.Close()
	for i := range out {
		mrows, err := tx.QueryContext(ctx, `
			SELECT DISTINCT tm.name FROM token_models tm JOIN account_tokens t ON t.id=tm.token_id
			WHERE t.account_id=? ORDER BY tm.name`, out[i].id)
		if err != nil {
			return nil, wrap("load notification account models", err)
		}
		seen := map[string]bool{}
		for mrows.Next() {
			var name string
			if err := mrows.Scan(&name); err != nil {
				mrows.Close()
				return nil, wrap("scan notification account model", err)
			}
			name = strings.ToLower(strings.TrimSpace(name))
			if name != "" && !seen[name] {
				seen[name] = true
				out[i].models = append(out[i].models, name)
			}
		}
		if err := mrows.Err(); err != nil {
			mrows.Close()
			return nil, wrap("iterate notification account models", err)
		}
		mrows.Close()
		sort.Strings(out[i].models)
	}
	return out, nil
}

func loadNotificationRecipientsTx(ctx context.Context, tx *sql.Tx) (map[int64]notificationRecipientState, error) {
	out := map[int64]notificationRecipientState{}
	rows, err := tx.QueryContext(ctx, `SELECT id, name, enabled FROM notification_topics ORDER BY id`)
	if err != nil {
		return nil, wrap("load notification recipients", err)
	}
	for rows.Next() {
		var r notificationRecipientState
		if err := rows.Scan(&r.id, &r.name, &r.enabled); err != nil {
			rows.Close()
			return nil, wrap("scan notification recipient", err)
		}
		out[r.id] = r
	}
	if err := rows.Err(); err != nil {
		rows.Close()
		return nil, wrap("iterate notification recipients", err)
	}
	rows.Close()
	brows, err := tx.QueryContext(ctx, `
		SELECT b.id, b.recipient_id, b.target_id, COALESCE(t.name,''), COALESCE(t.enabled,0),
		       CASE WHEN t.id IS NULL THEN 0 ELSE 1 END, COALESCE(t.type,'')
		FROM notification_bindings b LEFT JOIN qqbot_targets t ON t.id=b.target_id
		WHERE b.enabled=1 ORDER BY b.id`)
	if err != nil {
		return nil, wrap("load notification bindings", err)
	}
	for brows.Next() {
		var b notificationBindingState
		if err := brows.Scan(&b.id, &b.recipientID, &b.targetID, &b.targetName, &b.targetEnabled, &b.targetExists, &b.targetType); err != nil {
			brows.Close()
			return nil, wrap("scan notification binding", err)
		}
		r := out[b.recipientID]
		r.bindings = append(r.bindings, b)
		out[b.recipientID] = r
	}
	if err := brows.Err(); err != nil {
		brows.Close()
		return nil, wrap("iterate notification bindings", err)
	}
	brows.Close()
	return out, nil
}

func listNotificationRulesTx(ctx context.Context, tx *sql.Tx) ([]domain.NotificationRule, error) {
	rows, err := tx.QueryContext(ctx, notificationRuleSelect+` ORDER BY r.id`)
	if err != nil {
		return nil, wrap("load notification rules", err)
	}
	defer rows.Close()
	out := make([]domain.NotificationRule, 0)
	for rows.Next() {
		rule, err := scanNotificationRuleScanner(rows)
		if err != nil {
			return nil, err
		}
		out = append(out, rule)
	}
	if err := rows.Err(); err != nil {
		return nil, wrap("iterate notification rules", err)
	}
	return out, nil
}

func scopedModels(accountModels, configured []string) ([]string, bool) {
	if len(configured) == 0 {
		models := append([]string{}, accountModels...)
		return models, true
	}
	wanted := map[string]bool{}
	for _, name := range configured {
		name = strings.ToLower(strings.TrimSpace(name))
		if name != "" {
			wanted[name] = true
		}
	}
	models := make([]string, 0)
	for _, name := range accountModels {
		if wanted[name] {
			models = append(models, name)
		}
	}
	return models, len(models) > 0
}

func evaluateNotificationAccount(account *notificationAccount, rule domain.NotificationRule, now time.Time) notificationEval {
	cfg := rule.NotificationRuleConfig
	scopeModels, inScope := scopedModels(account.models, cfg.ModelNames)
	e := notificationEval{accountID: account.id, models: scopeModels, inScope: inScope, disabled: !account.enabled || !account.siteEnabled}
	if !inScope {
		e.reason = domain.NotifyReasonOutOfScope
		return e
	}
	if !rule.Enabled {
		e.reason = domain.NotifyReasonRuleDisabled
		return e
	}
	if e.disabled && !cfg.IncludeDisabledAccounts {
		e.reason = domain.NotifyReasonAccountDisabled
		return e
	}
	if account.snapshot == nil || account.snapshot.Profile.Balance == nil ||
		math.IsNaN(*account.snapshot.Profile.Balance) || math.IsInf(*account.snapshot.Profile.Balance, 0) {
		e.reason = domain.NotifyReasonBalanceUnknown
		return e
	}
	e.balance = domain.FormatSnapshotBalanceUSD(account.snapshot.Profile.Balance)
	e.snapshotAt = strings.TrimSpace(account.snapshot.SyncedAt)
	snapshotAt, ok := parseNotificationTime(e.snapshotAt)
	if !ok {
		e.snapshotAt = ""
		e.reason = domain.NotifyReasonBalanceUnknown
		return e
	}
	ttl := domain.SnapshotTTLForInterval(account.interval)
	if cfg.MaxSnapshotAgeSeconds > 0 {
		upper := time.Duration(cfg.MaxSnapshotAgeSeconds) * time.Second
		if upper < ttl {
			ttl = upper
		}
	}
	expiresAt := snapshotAt.Add(ttl)
	e.expiresAt = notificationTime(expiresAt)
	if now.After(expiresAt) || snapshotAt.After(now.Add(5*time.Minute)) {
		e.reason = domain.NotifyReasonSnapshotStale
		return e
	}
	e.fresh = true
	cmp, err := domain.CompareUSD(*e.balance, cfg.ThresholdUSD)
	if err != nil {
		e.reason = domain.NotifyReasonBalanceUnknown
		e.fresh = false
		return e
	}
	if cmp < 0 {
		e.matched = true
		e.reason = domain.NotifyReasonMatched
	} else {
		e.reason = domain.NotifyReasonNotBelowThreshold
	}
	return e
}

type notificationIssueRow struct {
	ID                 int64
	OnboardingID       int64
	RuleID             int64
	SubjectID          string
	AccountID          int64
	Status             string
	ModelNames         []string
	OpenedAt           string
	OpenedSnapshotAt   string
	ResolvedAt         string
	ResolvedSnapshotAt string
	LastBalanceUSD     *string
	LastSnapshotAt     string
	LastEvaluatedAt    string
	LastReasonCode     string
	NotifyReasonCode   string
}

const notificationIssueColumns = `id, onboarding_id, rule_id, subject_id, account_id, status, model_names,
	opened_at, opened_snapshot_at, resolved_at, resolved_snapshot_at, last_balance_usd, last_snapshot_at,
	last_evaluated_at, last_reason_code, notify_reason_code`

func scanNotificationIssue(scanner interface{ Scan(...any) error }) (notificationIssueRow, error) {
	var issue notificationIssueRow
	var modelsRaw string
	var balance sql.NullString
	err := scanner.Scan(&issue.ID, &issue.OnboardingID, &issue.RuleID, &issue.SubjectID, &issue.AccountID,
		&issue.Status, &modelsRaw, &issue.OpenedAt, &issue.OpenedSnapshotAt, &issue.ResolvedAt,
		&issue.ResolvedSnapshotAt, &balance, &issue.LastSnapshotAt, &issue.LastEvaluatedAt,
		&issue.LastReasonCode, &issue.NotifyReasonCode)
	if err != nil {
		return issue, err
	}
	if balance.Valid {
		v := balance.String
		issue.LastBalanceUSD = &v
	}
	_ = json.Unmarshal([]byte(modelsRaw), &issue.ModelNames)
	if issue.ModelNames == nil {
		issue.ModelNames = []string{}
	}
	return issue, nil
}

func latestNotificationIssueTx(ctx context.Context, tx *sql.Tx, onboardingID int64) (notificationIssueRow, bool, error) {
	row := tx.QueryRowContext(ctx, `SELECT `+notificationIssueColumns+` FROM notification_issues WHERE onboarding_id=? ORDER BY id DESC LIMIT 1`, onboardingID)
	issue, err := scanNotificationIssue(row)
	if errors.Is(err, sql.ErrNoRows) {
		return issue, false, nil
	}
	if err != nil {
		return issue, false, wrap("load notification issue", err)
	}
	return issue, true, nil
}

func openNotificationIssueTx(ctx context.Context, tx *sql.Tx, onboardingID, ruleID, accountID int64, subjectID, snapshotAt, balance string, models []string, now time.Time) (int64, error) {
	modelsJSON, _ := json.Marshal(models)
	at := notificationTime(now)
	res, err := tx.ExecContext(ctx, `
		INSERT INTO notification_issues(onboarding_id, rule_id, subject_id, account_id, status, model_names,
			opened_at, opened_snapshot_at, last_balance_usd, last_snapshot_at, last_evaluated_at, last_reason_code)
		VALUES(?,?,?,?,?,?,?,?,?,?,?,?)`,
		onboardingID, ruleID, subjectID, accountID, domain.NotificationIssueLow, string(modelsJSON),
		at, snapshotAt, balance, snapshotAt, at, domain.NotifyReasonMatched)
	if err != nil {
		return 0, wrap("open notification issue", err)
	}
	id, err := res.LastInsertId()
	if err != nil {
		return 0, wrap("notification issue id", err)
	}
	return id, nil
}

func insertNotificationFactTx(ctx context.Context, tx *sql.Tx, rule domain.NotificationRule, onboardingID, issueID, accountID int64, factType, snapshotAt, dedupe string, payload any, now time.Time) error {
	raw, err := json.Marshal(payload)
	if err != nil {
		return wrap("encode notification fact", err)
	}
	_, err = tx.ExecContext(ctx, `
		INSERT OR IGNORE INTO notification_facts(type, type_version, rule_id, onboarding_id, issue_id, account_id, snapshot_at, recorded_at, payload, dedupe_key)
		VALUES(?,?,?,?,?,?,?,?,?,?)`,
		factType, rule.TypeVersion, rule.ID, onboardingID, issueID, accountID, snapshotAt, notificationTime(now), string(raw), dedupe)
	if err != nil {
		return wrap("insert notification fact", err)
	}
	return nil
}

func upsertNotificationEvaluationTx(ctx context.Context, tx *sql.Tx, rule domain.NotificationRule, e notificationEval, now time.Time, issueID int64, issueState string) error {
	models, _ := json.Marshal(e.models)
	var balance any
	if e.balance != nil {
		balance = *e.balance
	}
	_, err := tx.ExecContext(ctx, `
		INSERT INTO notification_evaluations(rule_id, rule_version, account_id, models, balance_usd, snapshot_at, evaluated_at, in_scope, account_disabled, matched, reason_code, issue_id, issue_state)
		VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?)
		ON CONFLICT(rule_id, rule_version, account_id) DO UPDATE SET
			models=excluded.models, balance_usd=excluded.balance_usd, snapshot_at=excluded.snapshot_at,
			evaluated_at=excluded.evaluated_at, in_scope=excluded.in_scope, account_disabled=excluded.account_disabled,
			matched=excluded.matched, reason_code=excluded.reason_code, issue_id=excluded.issue_id, issue_state=excluded.issue_state`,
		rule.ID, rule.CurrentVersion, e.accountID, string(models), balance, e.snapshotAt, notificationTime(now),
		e.inScope, e.disabled, e.matched, e.reason, issueID, issueState)
	if err != nil {
		return wrap("upsert notification evaluation", err)
	}
	return nil
}

func deactivateNotificationSubjectTx(ctx context.Context, tx *sql.Tx, onboardingID int64, now time.Time) error {
	if _, err := tx.ExecContext(ctx, `UPDATE notification_subjects SET active=0, ended_at=? WHERE id=? AND active=1`, notificationTime(now), onboardingID); err != nil {
		return wrap("deactivate notification subject", err)
	}
	_, err := tx.ExecContext(ctx, `UPDATE notifications SET status='cancelled', reason_code='out_of_scope', updated_at=? WHERE onboarding_id=? AND status='pending'`, notificationTime(now), onboardingID)
	if err != nil {
		return wrap("cancel notification subject", err)
	}
	return nil
}

// reconcileNotificationsTx is the single transition point for balance facts and notification work.
// It only reads local snapshots/models/recipients. accountID nil evaluates every account; a non-nil
// value is used by SaveManagementSnapshot inside the same transaction.
func (s *Store) reconcileNotificationsTx(ctx context.Context, tx *sql.Tx, now time.Time, accountID *int64) error {
	rules, err := listNotificationRulesTx(ctx, tx)
	if err != nil {
		return err
	}
	if len(rules) == 0 {
		return nil
	}
	accounts, err := loadNotificationAccountsTx(ctx, tx, accountID)
	if err != nil {
		return err
	}
	recipients, err := loadNotificationRecipientsTx(ctx, tx)
	if err != nil {
		return err
	}
	accountByID := map[int64]*notificationAccount{}
	for i := range accounts {
		accountByID[accounts[i].id] = &accounts[i]
	}
	for _, rule := range rules {
		evals := map[int64]notificationEval{}
		for i := range accounts {
			account := &accounts[i]
			e := evaluateNotificationAccount(account, rule, now)
			evals[account.id] = e
			subjectID := "account:" + strconv.FormatInt(account.id, 10)
			var onboardingID int64
			err := tx.QueryRowContext(ctx, `SELECT id FROM notification_subjects WHERE rule_id=? AND subject_id=? AND active=1`, rule.ID, subjectID).Scan(&onboardingID)
			if err != nil && !errors.Is(err, sql.ErrNoRows) {
				return wrap("load notification subject", err)
			}
			if !e.inScope {
				if onboardingID > 0 {
					if err := deactivateNotificationSubjectTx(ctx, tx, onboardingID, now); err != nil {
						return err
					}
				}
				if err := upsertNotificationEvaluationTx(ctx, tx, rule, e, now, 0, "normal"); err != nil {
					return err
				}
				continue
			}
			if onboardingID == 0 {
				res, err := tx.ExecContext(ctx, `INSERT INTO notification_subjects(rule_id, subject_id, account_id, active, created_at) VALUES(?,?,?,1,?)`,
					rule.ID, subjectID, account.id, notificationTime(now))
				if err != nil {
					return wrap("create notification subject", err)
				}
				onboardingID, err = res.LastInsertId()
				if err != nil {
					return wrap("notification subject id", err)
				}
			}
			latest, hasIssue, err := latestNotificationIssueTx(ctx, tx, onboardingID)
			if err != nil {
				return err
			}
			issueID := int64(0)
			issueState := "normal"
			if hasIssue {
				issueID = latest.ID
				issueState = latest.Status
			}
			evalAt := notificationTime(now)
			if !rule.Enabled {
				if hasIssue && latest.Status == domain.NotificationIssueLow {
					if _, err := tx.ExecContext(ctx, `UPDATE notification_issues SET last_evaluated_at=?, last_reason_code=? WHERE id=?`, evalAt, e.reason, latest.ID); err != nil {
						return wrap("record disabled rule evaluation", err)
					}
				}
				if err := upsertNotificationEvaluationTx(ctx, tx, rule, e, now, issueID, issueState); err != nil {
					return err
				}
				continue
			}
			if !e.fresh {
				if hasIssue && latest.Status == domain.NotificationIssueLow {
					if _, err := tx.ExecContext(ctx, `UPDATE notification_issues SET last_evaluated_at=?, last_reason_code=? WHERE id=?`, evalAt, e.reason, latest.ID); err != nil {
						return wrap("record unknown balance evaluation", err)
					}
				}
				if err := upsertNotificationEvaluationTx(ctx, tx, rule, e, now, issueID, issueState); err != nil {
					return err
				}
				continue
			}
			modelsRaw, _ := json.Marshal(e.models)
			balance := *e.balance
			thresholdCmp, err := domain.CompareUSD(balance, rule.RecoveryThresholdUSD)
			if err != nil {
				return wrap("compare recovery threshold", err)
			}
			if e.matched {
				if hasIssue && latest.Status == domain.NotificationIssueLow {
					if _, err := tx.ExecContext(ctx, `
						UPDATE notification_issues SET model_names=?, last_balance_usd=?, last_snapshot_at=?, last_evaluated_at=?, last_reason_code=?
						WHERE id=?`, string(modelsRaw), balance, e.snapshotAt, evalAt, e.reason, latest.ID); err != nil {
						return wrap("update low notification issue", err)
					}
				} else {
					newID, err := openNotificationIssueTx(ctx, tx, onboardingID, rule.ID, account.id, subjectID, e.snapshotAt, balance, e.models, now)
					if err != nil {
						return err
					}
					issueID = newID
					issueState = domain.NotificationIssueLow
					payload := map[string]any{
						"kind": "model.balance_low", "version": rule.TypeVersion, "ruleId": rule.ID, "issueId": newID,
						"accountId": account.id, "siteId": account.siteID, "accountName": account.name, "siteName": account.siteName,
						"models": e.models, "balanceUsd": balance, "thresholdUsd": rule.ThresholdUSD, "snapshotAt": e.snapshotAt,
					}
					if err := insertNotificationFactTx(ctx, tx, rule, onboardingID, newID, account.id, "model.balance_low", e.snapshotAt, "low:"+strconv.FormatInt(newID, 10), payload, now); err != nil {
						return err
					}
				}
			} else if thresholdCmp >= 0 {
				if hasIssue && latest.Status == domain.NotificationIssueLow {
					if _, err := tx.ExecContext(ctx, `
						UPDATE notification_issues SET status='resolved', model_names=?, last_balance_usd=?, last_snapshot_at=?,
							last_evaluated_at=?, last_reason_code=?, resolved_at=?, resolved_snapshot_at=?
						WHERE id=?`, string(modelsRaw), balance, e.snapshotAt, evalAt, domain.NotifyReasonRecovered, evalAt, e.snapshotAt, latest.ID); err != nil {
						return wrap("resolve notification issue", err)
					}
					issueState = domain.NotificationIssueResolved
					payload := map[string]any{
						"kind": "model.balance_recovered", "version": rule.TypeVersion, "ruleId": rule.ID, "issueId": latest.ID,
						"accountId": account.id, "siteId": account.siteID, "accountName": account.name, "siteName": account.siteName,
						"models": e.models, "balanceUsd": balance, "recoveryThresholdUsd": rule.RecoveryThresholdUSD, "snapshotAt": e.snapshotAt,
					}
					if err := insertNotificationFactTx(ctx, tx, rule, onboardingID, latest.ID, account.id, "model.balance_recovered", e.snapshotAt, "recovered:"+strconv.FormatInt(latest.ID, 10), payload, now); err != nil {
						return err
					}
				} else if hasIssue && latest.Status == domain.NotificationIssueLow {
					// unreachable: kept explicit so a low issue never disappears without a recovery fact.
					return errors.New("inconsistent notification issue state")
				} else {
					if _, err := tx.ExecContext(ctx, `UPDATE notification_issues SET last_evaluated_at=?, last_balance_usd=?, last_snapshot_at=?, last_reason_code=? WHERE id=? AND status='resolved'`,
						evalAt, balance, e.snapshotAt, e.reason, issueID); err != nil {
						return wrap("update normal notification evaluation", err)
					}
				}
			} else if hasIssue && latest.Status == domain.NotificationIssueLow {
				// Hysteresis: still the same low issue, but do not repeat until recovery threshold is reached.
				if _, err := tx.ExecContext(ctx, `UPDATE notification_issues SET model_names=?, last_balance_usd=?, last_snapshot_at=?, last_evaluated_at=?, last_reason_code=? WHERE id=?`,
					string(modelsRaw), balance, e.snapshotAt, evalAt, e.reason, latest.ID); err != nil {
					return wrap("update hysteresis notification issue", err)
				}
			} else {
				if _, err := tx.ExecContext(ctx, `UPDATE notification_issues SET last_evaluated_at=?, last_balance_usd=?, last_snapshot_at=?, last_reason_code=? WHERE id=? AND status='resolved'`,
					evalAt, balance, e.snapshotAt, e.reason, issueID); err != nil {
					return wrap("update normal hysteresis evaluation", err)
				}
			}
			if err := upsertNotificationEvaluationTx(ctx, tx, rule, e, now, issueID, issueState); err != nil {
				return err
			}
		}
		if accountID == nil {
			if _, err := tx.ExecContext(ctx, `
				UPDATE notification_subjects SET active=0, ended_at=?
				WHERE rule_id=? AND active=1 AND account_id NOT IN (SELECT id FROM accounts)`, notificationTime(now), rule.ID); err != nil {
				return wrap("deactivate missing notification subjects", err)
			}
		}
		if err := s.cancelInvalidNotificationsTx(ctx, tx, rule, recipients, now); err != nil {
			return err
		}
		if err := s.generateNotificationsTx(ctx, tx, rule, recipients, evals, accountByID, now); err != nil {
			return err
		}
	}
	return nil
}

func parseNotificationTimeOrZero(raw string) time.Time {
	t, _ := parseNotificationTime(raw)
	return t
}

func notificationRecipientEligible(r notificationRecipientState) bool {
	if !r.enabled {
		return false
	}
	for _, b := range r.bindings {
		if b.targetExists && b.targetEnabled && b.targetType == domain.QQBotTargetC2C {
			return true
		}
	}
	return false
}

func selectedNotificationRecipients(cfg domain.NotificationRuleConfig, recipients map[int64]notificationRecipientState) ([]notificationRecipientState, bool, bool) {
	seen := map[int64]bool{}
	out := make([]notificationRecipientState, 0, len(cfg.RecipientIDs))
	anyExists, anyEnabled := false, false
	for _, id := range cfg.RecipientIDs {
		if seen[id] {
			continue
		}
		seen[id] = true
		r, ok := recipients[id]
		if !ok {
			continue
		}
		anyExists = true
		if r.enabled {
			anyEnabled = true
		}
		out = append(out, r)
	}
	return out, anyExists, anyEnabled
}

func issueByOnboardingTx(ctx context.Context, tx *sql.Tx, onboardingID int64) (notificationIssueRow, bool, error) {
	return latestNotificationIssueTx(ctx, tx, onboardingID)
}

// buildNotificationContent snapshots a QQ Markdown message when the notification is created.
// Dynamic labels are escaped so a site/account name cannot change the Markdown structure;
// if the rich layout would exceed the transport bound, fall back to one plain (still Markdown) line.
// DEC-061：余额是账号级事实，消息不展示匹配模型；快照时间按业务时区展示（存储仍为 UTC）。
func buildNotificationContent(rule domain.NotificationRule, issue notificationIssueRow, account notificationAccount, kind string, loc *time.Location) string {
	site := domain.EscapeMarkdownText(account.siteName)
	accountName := domain.EscapeMarkdownText(account.name)
	accountRef := "（#" + strconv.FormatInt(account.id, 10) + "）"
	snapshotAt := notificationDisplayTime(issue.LastSnapshotAt, loc)
	balance := "—"
	if issue.LastBalanceUSD != nil && *issue.LastBalanceUSD != "" {
		balance = *issue.LastBalanceUSD
	}
	title := "**[ModelHarbor] 上游账号余额不足**"
	statusWord := "不足"
	thresholdLabel := "告警阈值"
	threshold := rule.ThresholdUSD
	tail := "请及时处理。"
	if kind == domain.NotificationNoticeRecovery {
		title = "**[ModelHarbor] 上游账号余额已恢复**"
		statusWord = "已恢复"
		thresholdLabel = "恢复阈值"
		threshold = rule.RecoveryThresholdUSD
		tail = ""
	}
	rich := title + "\n\n" +
		"- 站点：" + site + "\n" +
		"- 账号：" + accountName + accountRef + "\n" +
		"- 当前余额：$" + balance + "\n" +
		"- " + thresholdLabel + "：$" + threshold + "\n" +
		"- 快照时间：" + snapshotAt + "\n\n" + tail
	if utf8.RuneCountInString(rich) <= domain.NotificationMaxTextRunes {
		return rich
	}
	// Compact fallback still contains the same facts and remains valid Markdown text.
	base := "[ModelHarbor] 上游账号余额" + statusWord +
		"：" + site + " / " + accountName + accountRef + "；当前余额 $" + balance +
		"；" + thresholdLabel + " $" + threshold + "；快照时间 " + snapshotAt + "。" + tail
	if utf8.RuneCountInString(base) <= domain.NotificationMaxTextRunes {
		return base
	}
	// Keep the bounded transport contract. Do not truncate a half rune or invent facts.
	runes := []rune(base)
	return string(runes[:domain.NotificationMaxTextRunes-1]) + "…"
}

// notificationDisplayTime renders the stored UTC snapshot time in the business timezone
// (NFR-COMPAT-001). Unparseable or empty values are shown as stored instead of inventing a time.
func notificationDisplayTime(raw string, loc *time.Location) string {
	raw = strings.TrimSpace(raw)
	t, ok := parseNotificationTime(raw)
	if !ok {
		return raw
	}
	if loc == nil {
		loc = time.UTC
	}
	return t.In(loc).Format("2006/01/02 15:04:05 (UTC-07:00)")
}
