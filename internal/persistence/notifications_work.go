package persistence

import (
	"context"
	"database/sql"
	"errors"
	"time"

	"modelharbor/internal/domain"
)

type pendingNotificationRow struct {
	id, recipientID, bindingID, onboardingID, issueID, accountID int64
	kind                                                         string
	cycle                                                        int
}

func recipientContainsBinding(r notificationRecipientState, bindingID int64) (notificationBindingState, bool) {
	for _, b := range r.bindings {
		if b.id == bindingID {
			return b, true
		}
	}
	return notificationBindingState{}, false
}

// cancelInvalidNotificationsTx retires only provably unsent/pending work. Sent, failed and unknown
// records are never recoded here; unknown remains a lock on the logical notification.
func (s *Store) cancelInvalidNotificationsTx(ctx context.Context, tx *sql.Tx, rule domain.NotificationRule, recipients map[int64]notificationRecipientState, now time.Time) error {
	rows, err := tx.QueryContext(ctx, `
		SELECT id, recipient_id, binding_id, onboarding_id, issue_id, account_id, kind, cycle
		FROM notifications WHERE rule_id=? AND status='pending' ORDER BY id`, rule.ID)
	if err != nil {
		return wrap("load pending notifications", err)
	}
	pending := make([]pendingNotificationRow, 0)
	for rows.Next() {
		var p pendingNotificationRow
		if err := rows.Scan(&p.id, &p.recipientID, &p.bindingID, &p.onboardingID, &p.issueID, &p.accountID, &p.kind, &p.cycle); err != nil {
			rows.Close()
			return wrap("scan pending notification", err)
		}
		pending = append(pending, p)
	}
	if err := rows.Err(); err != nil {
		rows.Close()
		return wrap("iterate pending notifications", err)
	}
	rows.Close()
	cfg := rule.NotificationRuleConfig
	allowedRecipients := map[int64]bool{}
	for _, id := range cfg.RecipientIDs {
		allowedRecipients[id] = true
	}
	for _, p := range pending {
		reason := ""
		if !rule.Enabled {
			reason = domain.NotifyReasonRuleDisabled
		} else if !allowedRecipients[p.recipientID] {
			reason = domain.NotifyReasonRecipientRemoved
		} else if r, ok := recipients[p.recipientID]; !ok {
			reason = domain.NotifyReasonRecipientRemoved
		} else if !r.enabled {
			reason = domain.NotifyReasonRecipientInactiveAtSend
		} else if b, ok := recipientContainsBinding(r, p.bindingID); !ok {
			reason = domain.NotifyReasonChannelDisabledAtSend
		} else if !b.targetExists || b.targetType != domain.QQBotTargetC2C || !b.targetEnabled {
			reason = domain.NotifyReasonTargetDisabledAtSend
		} else {
			latest, ok, err := latestNotificationIssueTx(ctx, tx, p.onboardingID)
			if err != nil {
				return err
			}
			if !ok || latest.ID != p.issueID {
				reason = domain.NotifyReasonIssueSuperseded
			} else if p.kind == domain.NotificationNoticeLow {
				if latest.Status != domain.NotificationIssueLow {
					reason = domain.NotifyReasonIssueSuperseded
				} else if !notificationConditionStillHoldsTx(ctx, tx, rule, p.accountID, p.kind) {
					reason = notificationEvalReasonTx(ctx, tx, rule, p.accountID)
					if reason == "" {
						reason = domain.NotifyReasonIssueSuperseded
					}
				} else if p.cycle == 0 && !cfg.InitialEnabled {
					reason = domain.NotifyReasonOnInitialDisabled
				} else if p.cycle > 0 && !cfg.InitialEnabled {
					reason = domain.NotifyReasonOnInitialDisabled
				} else if p.cycle > 0 && cfg.RepeatMode != domain.NotificationRepeatFixed {
					reason = domain.NotifyReasonRepeatNever
				} else if p.cycle > 0 && !notificationRepeatDueTx(ctx, tx, p, cfg.RepeatIntervalSeconds, now) {
					reason = domain.NotifyReasonAwaitingRepeat
				}
			} else {
				if latest.Status != domain.NotificationIssueResolved {
					reason = domain.NotifyReasonIssueSuperseded
				} else if !notificationConditionStillHoldsTx(ctx, tx, rule, p.accountID, p.kind) {
					reason = notificationEvalReasonTx(ctx, tx, rule, p.accountID)
					if reason == "" {
						reason = domain.NotifyReasonIssueSuperseded
					}
				} else if p.cycle == 0 && !cfg.RecoveryInitialEnabled {
					reason = domain.NotifyReasonOnRecoveryDisabled
				} else if p.cycle > 0 && !cfg.RecoveryInitialEnabled {
					reason = domain.NotifyReasonOnRecoveryDisabled
				} else if p.cycle > 0 && cfg.RecoveryRepeatMode != domain.NotificationRepeatFixed {
					reason = domain.NotifyReasonRepeatNever
				} else if p.cycle > 0 && !notificationRepeatDueTx(ctx, tx, p, cfg.RecoveryRepeatIntervalSeconds, now) {
					reason = domain.NotifyReasonAwaitingRepeat
				}
			}
		}
		if reason == "" {
			continue
		}
		if _, err := tx.ExecContext(ctx, `UPDATE notifications SET status='cancelled', reason_code=?, updated_at=? WHERE id=? AND status='pending'`,
			reason, notificationTime(now), p.id); err != nil {
			return wrap("cancel notification", err)
		}
	}
	return nil
}

// notificationRepeatDueTx retracts a queued reminder whose schedule moved later after an edit.
// It only reads the successful anchor; unknown/failed outcomes are handled by the caller's status checks.
func notificationRepeatDueTx(ctx context.Context, tx *sql.Tx, p pendingNotificationRow, interval int, now time.Time) bool {
	if interval <= 0 {
		return false
	}
	var sentAt string
	err := tx.QueryRowContext(ctx, `
		SELECT sent_at FROM notifications
		WHERE rule_id=(SELECT rule_id FROM notifications WHERE id=?) AND binding_id=? AND issue_id=? AND kind=? AND status='sent'
		ORDER BY cycle DESC LIMIT 1`, p.id, p.bindingID, p.issueID, p.kind).Scan(&sentAt)
	if err != nil {
		return false
	}
	at, ok := parseNotificationTime(sentAt)
	if !ok {
		return false
	}
	return !now.Before(at.Add(time.Duration(interval) * time.Second))
}

func notificationConditionStillHoldsTx(ctx context.Context, tx *sql.Tx, rule domain.NotificationRule, accountID int64, kind string) bool {
	var matched int
	var issueState, reason string
	err := tx.QueryRowContext(ctx, `
		SELECT matched, issue_state, reason_code FROM notification_evaluations
		WHERE rule_id=? AND rule_version=? AND account_id=?`, rule.ID, rule.CurrentVersion, accountID).
		Scan(&matched, &issueState, &reason)
	if err != nil {
		return false
	}
	if kind == domain.NotificationNoticeRecovery {
		return issueState == domain.NotificationIssueResolved && reason == domain.NotifyReasonNotBelowThreshold
	}
	return matched == 1 && issueState == domain.NotificationIssueLow && reason == domain.NotifyReasonMatched
}

func notificationEvalReasonTx(ctx context.Context, tx *sql.Tx, rule domain.NotificationRule, accountID int64) string {
	var reason string
	if err := tx.QueryRowContext(ctx, `
		SELECT reason_code FROM notification_evaluations WHERE rule_id=? AND rule_version=? AND account_id=?`,
		rule.ID, rule.CurrentVersion, accountID).Scan(&reason); err != nil {
		return ""
	}
	return reason
}

func (s *Store) generateNotificationsTx(ctx context.Context, tx *sql.Tx, rule domain.NotificationRule, recipients map[int64]notificationRecipientState, evals map[int64]notificationEval, accounts map[int64]*notificationAccount, now time.Time) error {
	if !rule.Enabled {
		return nil
	}
	cfg := rule.NotificationRuleConfig
	rows, err := tx.QueryContext(ctx, `SELECT id, account_id FROM notification_subjects WHERE rule_id=? AND active=1 ORDER BY id`, rule.ID)
	if err != nil {
		return wrap("load active notification subjects", err)
	}
	type subject struct{ id, accountID int64 }
	subjects := make([]subject, 0)
	for rows.Next() {
		var s subject
		if err := rows.Scan(&s.id, &s.accountID); err != nil {
			rows.Close()
			return wrap("scan active notification subject", err)
		}
		subjects = append(subjects, s)
	}
	if err := rows.Err(); err != nil {
		rows.Close()
		return wrap("iterate active notification subjects", err)
	}
	rows.Close()
	selected, anyExists, anyEnabled := selectedNotificationRecipients(cfg, recipients)
	for _, sub := range subjects {
		issue, ok, err := latestNotificationIssueTx(ctx, tx, sub.id)
		if err != nil {
			return err
		}
		if !ok {
			continue
		}
		account := accounts[sub.accountID]
		if account == nil {
			continue
		}
		e := evals[sub.accountID]
		kind := domain.NotificationNoticeLow
		if issue.Status == domain.NotificationIssueResolved {
			kind = domain.NotificationNoticeRecovery
		}
		freshCondition := false
		if kind == domain.NotificationNoticeLow {
			freshCondition = issue.Status == domain.NotificationIssueLow && e.fresh && e.matched
		} else {
			freshCondition = issue.Status == domain.NotificationIssueResolved && e.fresh && e.reason == domain.NotifyReasonNotBelowThreshold
		}
		policyEnabled := cfg.InitialEnabled
		repeatMode := cfg.RepeatMode
		interval := cfg.RepeatIntervalSeconds
		if kind == domain.NotificationNoticeRecovery {
			policyEnabled = cfg.RecoveryInitialEnabled
			repeatMode = cfg.RecoveryRepeatMode
			interval = cfg.RecoveryRepeatIntervalSeconds
		}
		for _, r := range selected {
			if !r.enabled {
				continue
			}
			for _, b := range r.bindings {
				if !b.targetExists || !b.targetEnabled || b.targetType != domain.QQBotTargetC2C {
					continue
				}
				if freshCondition && policyEnabled {
					if err := s.scheduleNotificationTx(ctx, tx, rule, issue, *account, r, b, kind, repeatMode, interval, now, policyEnabled); err != nil {
						return err
					}
				}
			}
		}
		reason := ""
		if !policyEnabled {
			if kind == domain.NotificationNoticeLow {
				reason = domain.NotifyReasonOnInitialDisabled
			} else {
				reason = domain.NotifyReasonOnRecoveryDisabled
			}
		} else if len(cfg.RecipientIDs) == 0 || !anyExists {
			reason = domain.NotifyReasonNoRecipient
		} else if !anyEnabled {
			reason = domain.NotifyReasonRecipientDisabled
		} else {
			hasBinding := false
			hasUsable := false
			for _, r := range selected {
				if !r.enabled {
					continue
				}
				for _, b := range r.bindings {
					hasBinding = true
					if b.targetExists && b.targetEnabled && b.targetType == domain.QQBotTargetC2C {
						hasUsable = true
					}
				}
			}
			if !hasBinding {
				reason = domain.NotifyReasonMissingDestination
			} else if !hasUsable {
				reason = domain.NotifyReasonTargetDisabled
			}
		}
		if _, err := tx.ExecContext(ctx, `UPDATE notification_issues SET notify_reason_code=? WHERE id=? AND notify_reason_code<>?`,
			reason, issue.ID, reason); err != nil {
			return wrap("record notification eligibility reason", err)
		}
	}
	return nil
}

func notificationTargetPolicy(kind, repeatMode string, interval int) (bool, string, int) {
	if kind == domain.NotificationNoticeRecovery {
		return true, repeatMode, interval
	}
	return true, repeatMode, interval
}

func (s *Store) scheduleNotificationTx(ctx context.Context, tx *sql.Tx, rule domain.NotificationRule, issue notificationIssueRow, account notificationAccount, recipient notificationRecipientState, binding notificationBindingState, kind, repeatMode string, interval int, now time.Time, policyEnabled bool) error {
	content := buildNotificationContent(rule, issue, account, kind, s.businessLoc())
	at := notificationTime(now)
	// Initial notification: one stable cycle 0 for this rule/binding/issue/kind.
	var existingID int64
	var existingStatus, existingReason string
	err := tx.QueryRowContext(ctx, `
		SELECT id, status, reason_code FROM notifications
		WHERE rule_id=? AND binding_id=? AND issue_id=? AND kind=? AND cycle=0`,
		rule.ID, binding.id, issue.ID, kind).Scan(&existingID, &existingStatus, &existingReason)
	if err != nil && !errors.Is(err, sql.ErrNoRows) {
		return wrap("load initial notification", err)
	}
	if existingID == 0 {
		if _, err := tx.ExecContext(ctx, `
			INSERT INTO notifications(rule_id, rule_version, recipient_id, binding_id, onboarding_id, issue_id, kind, cycle,
				account_id, recipient_name, channel, target_id, target_name, content, status, created_at, updated_at)
			VALUES(?,?,?,?,?,?,?,0,?,?,?,?,?,?,'pending',?,?)`,
			rule.ID, rule.CurrentVersion, recipient.id, binding.id, issue.OnboardingID, issue.ID, kind,
			account.id, recipient.name, domain.NotificationChannelQQ, binding.targetID, binding.targetName, content, at, at); err != nil {
			return wrap("create initial notification", err)
		}
	} else if existingStatus == domain.NotificationDeliveryCancelled && existingReason != domain.NotifyReasonIssueSuperseded &&
		existingReason != domain.NotifyReasonOutOfScope && existingReason != domain.NotifyReasonRecipientRemoved {
		// Explicitly re-enabled target/rule may revive this never-sent notification without changing identity.
		if _, err := tx.ExecContext(ctx, `
			UPDATE notifications SET status='pending', reason_code='', rule_version=?, content=?, recipient_name=?, target_name=?, updated_at=?
			WHERE id=? AND status='cancelled'`,
			rule.CurrentVersion, content, recipient.name, binding.targetName, at, existingID); err != nil {
			return wrap("reactivate notification", err)
		}
	}
	if repeatMode != domain.NotificationRepeatFixed || interval <= 0 || !policyEnabled {
		return nil
	}
	// Repeats anchor only on an actually accepted notification for this binding and issue.
	var anchorCycle int
	var sentAt string
	err = tx.QueryRowContext(ctx, `
		SELECT cycle, sent_at FROM notifications
		WHERE rule_id=? AND binding_id=? AND issue_id=? AND kind=? AND status='sent'
		ORDER BY cycle DESC LIMIT 1`, rule.ID, binding.id, issue.ID, kind).Scan(&anchorCycle, &sentAt)
	if errors.Is(err, sql.ErrNoRows) {
		return nil
	}
	if err != nil {
		return wrap("load notification repeat anchor", err)
	}
	var blocking int
	if err := tx.QueryRowContext(ctx, `
		SELECT COUNT(*) FROM notifications
		WHERE rule_id=? AND binding_id=? AND issue_id=? AND kind=? AND cycle>? AND status IN ('pending','sending','failed','unknown')`,
		rule.ID, binding.id, issue.ID, kind, anchorCycle).Scan(&blocking); err != nil {
		return wrap("check blocking notifications", err)
	}
	if blocking > 0 {
		return nil
	}
	sentTime, ok := parseNotificationTime(sentAt)
	if !ok {
		return nil
	}
	for {
		nextDue := sentTime.Add(time.Duration(interval) * time.Second)
		if now.Before(nextDue) {
			return nil
		}
		var maxCycle int
		if err := tx.QueryRowContext(ctx, `SELECT COALESCE(MAX(cycle),0) FROM notifications WHERE rule_id=? AND binding_id=? AND issue_id=? AND kind=?`,
			rule.ID, binding.id, issue.ID, kind).Scan(&maxCycle); err != nil {
			return wrap("load notification cycle", err)
		}
		nextCycle := maxCycle + 1
		if nextCycle <= anchorCycle {
			nextCycle = anchorCycle + 1
		}
		res, err := tx.ExecContext(ctx, `
			INSERT OR IGNORE INTO notifications(rule_id, rule_version, recipient_id, binding_id, onboarding_id, issue_id, kind, cycle,
				account_id, recipient_name, channel, target_id, target_name, content, status, created_at, updated_at)
			VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,'pending',?,?)`,
			rule.ID, rule.CurrentVersion, recipient.id, binding.id, issue.OnboardingID, issue.ID, kind, nextCycle,
			account.id, recipient.name, domain.NotificationChannelQQ, binding.targetID, binding.targetName, content, at, at)
		if err != nil {
			return wrap("create repeat notification", err)
		}
		affected, _ := res.RowsAffected()
		if affected == 0 {
			return nil
		}
		return nil
	}
}

// Count of eligible targets is also used by read-only preview.
func notificationEligibleCount(cfg domain.NotificationRuleConfig, recipients map[int64]notificationRecipientState) int {
	selected, _, _ := selectedNotificationRecipients(cfg, recipients)
	count := 0
	for _, r := range selected {
		for _, b := range r.bindings {
			if r.enabled && b.targetExists && b.targetEnabled && b.targetType == domain.QQBotTargetC2C {
				count++
				break
			}
		}
	}
	return count
}
