// FR-NTF-004：通知投递的领取、未知恢复与仅明确失败重试。
package persistence

import (
	"context"
	"database/sql"
	"errors"
	"time"

	"modelharbor/internal/domain"
)

// RecoverInFlightNotifications turns any claimed-but-unfinished delivery into unknown after restart.
// It never returns such work to the claimable pending state.
func (s *Store) RecoverInFlightNotifications(ctx context.Context, now time.Time) error {
	tx, err := s.db.BeginTx(ctx, nil)
	if err != nil {
		return wrap("begin recover notifications", err)
	}
	defer tx.Rollback()
	at := notificationTime(now)
	if _, err := tx.ExecContext(ctx, `
		UPDATE notifications SET status='unknown', error_code='notification_send_unknown',
			updated_at=?
		WHERE status='sending'`, at); err != nil {
		return wrap("recover sending notifications", err)
	}
	if _, err := tx.ExecContext(ctx, `
		UPDATE notification_attempts SET status='unknown', error_code='notification_send_unknown', finished_at=?
		WHERE status='pending'`, at); err != nil {
		return wrap("recover pending notification attempts", err)
	}
	if err := tx.Commit(); err != nil {
		return wrap("commit recover notifications", err)
	}
	return nil
}

// ClaimNextNotification atomically claims one pending item and records the intent before network I/O.
// A crash after this point becomes unknown on restart; the item is never auto-replayed.
func (s *Store) ClaimNextNotification(ctx context.Context, now time.Time) (domain.NotificationDeliveryRow, bool, error) {
	tx, err := s.db.BeginTx(ctx, nil)
	if err != nil {
		return domain.NotificationDeliveryRow{}, false, wrap("begin claim notification", err)
	}
	defer tx.Rollback()
	row, err := scanNotificationDelivery(tx.QueryRowContext(ctx, notificationDeliverySelect+`
		WHERE n.status='pending' ORDER BY n.id LIMIT 1`))
	if errors.Is(err, sql.ErrNoRows) || errors.Is(err, ErrNotFound) {
		return domain.NotificationDeliveryRow{}, false, nil
	}
	if err != nil {
		return domain.NotificationDeliveryRow{}, false, wrap("load pending notification", err)
	}
	at := notificationTime(now)
	attemptNo := row.AttemptCount + 1
	res, err := tx.ExecContext(ctx, `
		UPDATE notifications SET status='sending', attempt_count=?, last_attempt_at=?, updated_at=?
		WHERE id=? AND status='pending'`, attemptNo, at, at, row.ID)
	if err != nil {
		return domain.NotificationDeliveryRow{}, false, wrap("claim notification", err)
	}
	affected, _ := res.RowsAffected()
	if affected != 1 {
		return domain.NotificationDeliveryRow{}, false, nil
	}
	if _, err := tx.ExecContext(ctx, `
		INSERT INTO notification_attempts(notification_id, attempt_no, status, started_at) VALUES(?,?,'pending',?)`,
		row.ID, attemptNo, at); err != nil {
		return domain.NotificationDeliveryRow{}, false, wrap("start notification attempt", err)
	}
	if err := tx.Commit(); err != nil {
		return domain.NotificationDeliveryRow{}, false, wrap("commit claim notification", err)
	}
	row.AttemptCount = attemptNo
	row.LastAttemptAt = at
	row.Status = domain.NotificationDeliverySending
	return row, true, nil
}

// FinishNotificationAttempt records the definitive transport classification without replaying unknown.
func (s *Store) FinishNotificationAttempt(ctx context.Context, id int64, attemptNo int, status, errorCode, upstreamCode, messageID string, qqDeliveryID int64, durationMS int64, finished time.Time) error {
	if status != domain.NotificationDeliverySent && status != domain.NotificationDeliveryFailed && status != domain.NotificationDeliveryUnknown {
		return wrap("finish notification attempt", errors.New("invalid notification attempt status"))
	}
	tx, err := s.db.BeginTx(ctx, nil)
	if err != nil {
		return wrap("begin finish notification attempt", err)
	}
	defer tx.Rollback()
	at := notificationTime(finished)
	res, err := tx.ExecContext(ctx, `
		UPDATE notification_attempts SET status=?, finished_at=?, error_code=?, upstream_code=?, message_id=?,
			duration_ms=?, qq_delivery_id=?
		WHERE notification_id=? AND attempt_no=? AND status='pending'`,
		status, at, errorCode, upstreamCode, messageID, durationMS, qqDeliveryID, id, attemptNo)
	if err != nil {
		return wrap("finish notification attempt row", err)
	}
	if affected, _ := res.RowsAffected(); affected != 1 {
		return wrap("finish notification attempt", ErrNotificationNotRetryable)
	}
	var sentAt any
	if status == domain.NotificationDeliverySent {
		sentAt = at
	}
	if _, err := tx.ExecContext(ctx, `
		UPDATE notifications SET status=?, error_code=?, upstream_code=?, message_id=?,
			updated_at=?, last_attempt_at=?, sent_at=COALESCE(?, sent_at)
		WHERE id=? AND attempt_count=? AND status='sending'`,
		status, errorCode, upstreamCode, messageID, at, at, sentAt, id, attemptNo); err != nil {
		return wrap("finish notification delivery", err)
	}
	if err := tx.Commit(); err != nil {
		return wrap("commit finish notification attempt", err)
	}
	return nil
}

// RetryFailedNotification manually re-queues the same logical notification only after a
// definitive failure. Unknown/sent/pending/cancelled are not retryable.
func (s *Store) RetryFailedNotification(ctx context.Context, id int64, now time.Time) error {
	tx, err := s.db.BeginTx(ctx, nil)
	if err != nil {
		return wrap("begin retry notification", err)
	}
	defer tx.Rollback()
	var status string
	if err := tx.QueryRowContext(ctx, `SELECT status FROM notifications WHERE id=?`, id).Scan(&status); err != nil {
		return wrap("load retry notification", err)
	}
	if status != domain.NotificationDeliveryFailed {
		return ErrNotificationNotRetryable
	}
	at := notificationTime(now)
	res, err := tx.ExecContext(ctx, `
		UPDATE notifications SET status='pending', reason_code='', error_code='', upstream_code='', message_id='', updated_at=?
		WHERE id=? AND status='failed'`, at, id)
	if err != nil {
		return wrap("retry notification", err)
	}
	if affected, _ := res.RowsAffected(); affected != 1 {
		return ErrNotificationNotRetryable
	}
	if err := tx.Commit(); err != nil {
		return wrap("commit retry notification", err)
	}
	return nil
}

// GetNotificationAttempts returns append-only network attempts for one notification.
func (s *Store) GetNotificationAttempts(ctx context.Context, notificationID int64) ([]domain.NotificationAttempt, error) {
	rows, err := s.db.QueryContext(ctx, `
		SELECT id, notification_id, attempt_no, status, started_at, finished_at, error_code, upstream_code, message_id,
		       duration_ms, qq_delivery_id
		FROM notification_attempts WHERE notification_id=? ORDER BY attempt_no`, notificationID)
	if err != nil {
		return nil, wrap("list notification attempts", err)
	}
	defer rows.Close()
	out := make([]domain.NotificationAttempt, 0)
	for rows.Next() {
		var a domain.NotificationAttempt
		if err := rows.Scan(&a.ID, &a.NotificationID, &a.AttemptNo, &a.Status, &a.StartedAt, &a.FinishedAt,
			&a.ErrorCode, &a.UpstreamCode, &a.MessageID, &a.DurationMS, &a.QQDeliveryID); err != nil {
			return nil, wrap("scan notification attempt", err)
		}
		out = append(out, a)
	}
	if err := rows.Err(); err != nil {
		return nil, wrap("iterate notification attempts", err)
	}
	return out, nil
}
