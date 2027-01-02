package persistence

import (
	"context"
	"database/sql"
	"errors"
	"strings"
	"time"

	"modelharbor/internal/domain"
)

// FR-LOTTERY-001~008 / DEC-060：抽奖配置、绑定、验证码、投递任务、发奖记录的持久化。
func defaultLotterySettings() domain.LotterySettings {
	return domain.LotterySettings{
		SMTPPort: domain.LotteryDefaultSMTPServerPort, SMTPUseTLS: true,
		MinUsageDaily: "10.0000000000", PayoutRatioPercent: "3.0000",
		MultiplierMin: "0.8000", MultiplierMax: "1.2000", MaxReward: "5.0000", DailyBudget: "50.0000",
		PayoutRatio: "0.03000000",
	}
}

func scanLotterySettings(scanner interface{ Scan(...any) error }) (domain.LotterySettings, string, string, error) {
	out := defaultLotterySettings()
	var enabled, smtpEnabled, smtpTLS bool
	var adminCipher, smtpCipher string
	var updated string
	err := scanner.Scan(&enabled, &out.Sub2APIBaseURL, &adminCipher, &smtpEnabled, &out.SMTPHost,
		&out.SMTPPort, &out.SMTPUsername, &smtpCipher, &out.SMTPFrom, &out.SMTPFromName, &smtpTLS,
		&out.MinUsageDaily, &out.PayoutRatio, &out.PayoutRatioPercent, &out.MultiplierMin, &out.MultiplierMax, &out.MaxReward, &out.DailyBudget, &updated)
	if errors.Is(err, sql.ErrNoRows) {
		return out, "", "", nil
	}
	if err != nil {
		return out, "", "", wrap("read lottery settings", err)
	}
	out.Enabled, out.SMTPEnabled, out.SMTPUseTLS = enabled, smtpEnabled, smtpTLS
	out.HasSub2APIAdminKey, out.HasSMTPPassword = adminCipher != "", smtpCipher != ""
	out.UpdatedAt = updated
	return out, adminCipher, smtpCipher, nil
}

const lotterySettingsColumns = `enabled, sub2api_base_url, sub2api_admin_key, smtp_enabled, smtp_host,
	smtp_port, smtp_username, smtp_password, smtp_from, smtp_from_name, smtp_use_tls,
	min_usage_daily, payout_ratio, payout_ratio_percent, multiplier_min, multiplier_max, max_reward, daily_budget, updated_at`

// GetLotterySettings 返回非敏感配置（secret 只以 has* 表示）。
func (s *Store) GetLotterySettings(ctx context.Context) (domain.LotterySettings, error) {
	out, _, _, err := scanLotterySettings(s.db.QueryRowContext(ctx, `SELECT `+lotterySettingsColumns+` FROM lottery_settings WHERE id=1`))
	if err != nil {
		return out, err
	}
	return out, nil
}

// GetLotteryCredentials 返回解密后的内部配置；仅服务进程使用，不得返回/记录。
func (s *Store) GetLotteryCredentials(ctx context.Context) (domain.LotteryInternalSettings, error) {
	display, adminCipher, smtpCipher, err := scanLotterySettings(s.db.QueryRowContext(ctx, `SELECT `+lotterySettingsColumns+` FROM lottery_settings WHERE id=1`))
	if err != nil {
		return domain.LotteryInternalSettings{}, err
	}
	out := domain.LotteryInternalSettings{LotterySettings: display}
	if adminCipher != "" {
		plain, err := s.decrypt(adminCipher)
		if err != nil {
			return out, wrap("decrypt lottery sub2api admin key", err)
		}
		out.Sub2APIAdminKey = plain
	}
	if smtpCipher != "" {
		plain, err := s.decrypt(smtpCipher)
		if err != nil {
			return out, wrap("decrypt lottery smtp password", err)
		}
		out.SMTPPassword = plain
	}
	return out, nil
}

// PutLotterySettings 保存配置；secret 指针 nil 保留旧密文，空串清除。
func (s *Store) PutLotterySettings(ctx context.Context, in domain.LotterySettings, adminKey, smtpPassword *string, now time.Time) (domain.LotterySettings, error) {
	tx, err := s.db.BeginTx(ctx, nil)
	if err != nil {
		return domain.LotterySettings{}, wrap("begin put lottery settings", err)
	}
	defer tx.Rollback()
	var currentAdmin, currentSMTP string
	err = tx.QueryRowContext(ctx, `SELECT sub2api_admin_key, smtp_password FROM lottery_settings WHERE id=1`).Scan(&currentAdmin, &currentSMTP)
	if err != nil && !errors.Is(err, sql.ErrNoRows) {
		return domain.LotterySettings{}, wrap("read lottery secrets", err)
	}
	adminCipher, smtpCipher := currentAdmin, currentSMTP
	if adminKey != nil {
		sealed, err := s.encrypt(*adminKey)
		if err != nil {
			return domain.LotterySettings{}, wrap("encrypt lottery sub2api admin key", err)
		}
		adminCipher = sealed
	}
	if smtpPassword != nil {
		sealed, err := s.encrypt(*smtpPassword)
		if err != nil {
			return domain.LotterySettings{}, wrap("encrypt lottery smtp password", err)
		}
		smtpCipher = sealed
	}
	if _, err := tx.ExecContext(ctx, `
		INSERT INTO lottery_settings(id, enabled, sub2api_base_url, sub2api_admin_key, smtp_enabled, smtp_host,
			smtp_port, smtp_username, smtp_password, smtp_from, smtp_from_name, smtp_use_tls,
			min_usage_daily, payout_ratio, payout_ratio_percent, multiplier_min, multiplier_max, max_reward, daily_budget, updated_at)
		VALUES(1,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)
		ON CONFLICT(id) DO UPDATE SET enabled=excluded.enabled, sub2api_base_url=excluded.sub2api_base_url,
			sub2api_admin_key=excluded.sub2api_admin_key, smtp_enabled=excluded.smtp_enabled,
			smtp_host=excluded.smtp_host, smtp_port=excluded.smtp_port, smtp_username=excluded.smtp_username,
			smtp_password=excluded.smtp_password, smtp_from=excluded.smtp_from, smtp_from_name=excluded.smtp_from_name,
			smtp_use_tls=excluded.smtp_use_tls, min_usage_daily=excluded.min_usage_daily, payout_ratio=excluded.payout_ratio, payout_ratio_percent=excluded.payout_ratio_percent,
			multiplier_min=excluded.multiplier_min, multiplier_max=excluded.multiplier_max,
			max_reward=excluded.max_reward, daily_budget=excluded.daily_budget, updated_at=excluded.updated_at`,
		in.Enabled, in.Sub2APIBaseURL, adminCipher, in.SMTPEnabled, in.SMTPHost, in.SMTPPort, in.SMTPUsername,
		smtpCipher, in.SMTPFrom, in.SMTPFromName, in.SMTPUseTLS, in.MinUsageDaily, in.PayoutRatio,
		in.PayoutRatioPercent, in.MultiplierMin, in.MultiplierMax, in.MaxReward, in.DailyBudget, notificationTime(now)); err != nil {
		return domain.LotterySettings{}, wrap("put lottery settings", err)
	}
	if err := tx.Commit(); err != nil {
		return domain.LotterySettings{}, wrap("commit lottery settings", err)
	}
	return s.GetLotterySettings(ctx)
}

func (s *Store) GetLotteryBindingByUser(ctx context.Context, channel, externalUser string) (domain.LotteryBinding, error) {
	var out domain.LotteryBinding
	err := s.db.QueryRowContext(ctx, `SELECT id, channel, external_user_id, email, verified_at, created_at, updated_at
		FROM lottery_email_bindings WHERE channel=? AND external_user_id=?`, channel, externalUser).
		Scan(&out.ID, &out.Channel, &out.ExternalUserID, &out.Email, &out.VerifiedAt, &out.CreatedAt, &out.UpdatedAt)
	return out, wrap("get lottery binding", err)
}

func (s *Store) GetLotteryBindingByEmail(ctx context.Context, channel, email string) (domain.LotteryBinding, error) {
	var out domain.LotteryBinding
	err := s.db.QueryRowContext(ctx, `SELECT id, channel, external_user_id, email, verified_at, created_at, updated_at
		FROM lottery_email_bindings WHERE channel=? AND lower(email)=lower(?)`, channel, email).
		Scan(&out.ID, &out.Channel, &out.ExternalUserID, &out.Email, &out.VerifiedAt, &out.CreatedAt, &out.UpdatedAt)
	return out, wrap("get lottery binding by email", err)
}

func (s *Store) UpsertLotteryBinding(ctx context.Context, channel, externalUser, email string, now time.Time) (domain.LotteryBinding, error) {
	at := notificationTime(now)
	tx, err := s.db.BeginTx(ctx, nil)
	if err != nil {
		return domain.LotteryBinding{}, wrap("begin lottery binding", err)
	}
	defer tx.Rollback()
	var existingID int64
	err = tx.QueryRowContext(ctx, `SELECT id FROM lottery_email_bindings WHERE channel=? AND lower(email)=lower(?)`, channel, email).Scan(&existingID)
	if err == nil {
		var existingUser string
		if err := tx.QueryRowContext(ctx, `SELECT external_user_id FROM lottery_email_bindings WHERE id=?`, existingID).Scan(&existingUser); err != nil {
			return domain.LotteryBinding{}, wrap("read bound user", err)
		}
		if existingUser != externalUser {
			return domain.LotteryBinding{}, ErrDuplicate
		}
	} else if !errors.Is(err, sql.ErrNoRows) {
		return domain.LotteryBinding{}, wrap("check bound email", err)
	}
	if _, err := tx.ExecContext(ctx, `
		INSERT INTO lottery_email_bindings(channel, external_user_id, email, verified_at, created_at, updated_at)
		VALUES(?,?,?,?,?,?)
		ON CONFLICT(channel, external_user_id) DO UPDATE SET email=excluded.email, verified_at=excluded.verified_at, updated_at=excluded.updated_at`,
		channel, externalUser, email, at, at, at); err != nil {
		return domain.LotteryBinding{}, wrap("save lottery binding", err)
	}
	if err := tx.Commit(); err != nil {
		return domain.LotteryBinding{}, wrap("commit lottery binding", err)
	}
	return s.GetLotteryBindingByUser(ctx, channel, externalUser)
}

func (s *Store) ListLotteryBindings(ctx context.Context, limit int) ([]domain.LotteryBinding, error) {
	rows, err := s.db.QueryContext(ctx, `SELECT id, channel, external_user_id, email, verified_at, created_at, updated_at
		FROM lottery_email_bindings ORDER BY updated_at DESC, id DESC LIMIT ?`, limit)
	if err != nil {
		return nil, wrap("list lottery bindings", err)
	}
	defer rows.Close()
	out := make([]domain.LotteryBinding, 0)
	for rows.Next() {
		var b domain.LotteryBinding
		if err := rows.Scan(&b.ID, &b.Channel, &b.ExternalUserID, &b.Email, &b.VerifiedAt, &b.CreatedAt, &b.UpdatedAt); err != nil {
			return nil, wrap("scan lottery binding", err)
		}
		out = append(out, b)
	}
	return out, wrap("iterate lottery bindings", rows.Err())
}

func (s *Store) GetLotteryVerification(ctx context.Context, channel, externalUser string) (domain.LotteryVerification, error) {
	var v domain.LotteryVerification
	err := s.db.QueryRowContext(ctx, `SELECT id, channel, external_user_id, email, code_salt, code_hash, attempts, expires_at, created_at, updated_at
		FROM lottery_email_verifications WHERE channel=? AND external_user_id=?`, channel, externalUser).
		Scan(&v.ID, &v.Channel, &v.ExternalUserID, &v.Email, &v.CodeSalt, &v.CodeHash, &v.Attempts, &v.ExpiresAt, &v.CreatedAt, &v.UpdatedAt)
	return v, wrap("get lottery verification", err)
}

func (s *Store) PutLotteryVerification(ctx context.Context, channel, externalUser, email, salt, hash string, expiresAt time.Time, now time.Time) error {
	at := notificationTime(now)
	_, err := s.db.ExecContext(ctx, `
		INSERT INTO lottery_email_verifications(channel, external_user_id, email, code_salt, code_hash, attempts, expires_at, created_at, updated_at)
		VALUES(?,?,?,?,?,?,?,?,?)
		ON CONFLICT(channel, external_user_id) DO UPDATE SET email=excluded.email, code_salt=excluded.code_salt,
			code_hash=excluded.code_hash, attempts=0, expires_at=excluded.expires_at, created_at=excluded.created_at, updated_at=excluded.updated_at`,
		channel, externalUser, email, salt, hash, 0, notificationTime(expiresAt), at, at)
	return wrap("put lottery verification", err)
}

func (s *Store) IncrementLotteryVerificationAttempts(ctx context.Context, id int64, attempts int, now time.Time) error {
	_, err := s.db.ExecContext(ctx, `UPDATE lottery_email_verifications SET attempts=?, updated_at=? WHERE id=?`,
		attempts, notificationTime(now), id)
	return wrap("increment lottery verification attempts", err)
}

func (s *Store) DeleteLotteryVerification(ctx context.Context, id int64) error {
	_, err := s.db.ExecContext(ctx, `DELETE FROM lottery_email_verifications WHERE id=?`, id)
	return wrap("delete lottery verification", err)
}

func (s *Store) LastLotteryVerificationSend(ctx context.Context, channel, externalUser string) (time.Time, bool, error) {
	var raw string
	err := s.db.QueryRowContext(ctx, `SELECT sent_at FROM lottery_verification_sends WHERE channel=? AND external_user_id=? ORDER BY id DESC LIMIT 1`, channel, externalUser).Scan(&raw)
	if errors.Is(err, sql.ErrNoRows) {
		return time.Time{}, false, nil
	}
	if err != nil {
		return time.Time{}, false, wrap("read last verification send", err)
	}
	t, ok := parseNotificationTime(raw)
	return t, ok, nil
}

// ReserveLotteryVerificationSend atomically enforces the 60s cooldown and 5/hour buckets
// before any SMTP request is opened. A provider failure consumes the quota, making retry
// behavior conservative rather than allowing a mail storm.
func (s *Store) ReserveLotteryVerificationSend(ctx context.Context, channel, externalUser, email string, now time.Time) (int, error) {
	tx, err := s.db.BeginTx(ctx, nil)
	if err != nil {
		return 0, wrap("begin reserve verification send", err)
	}
	defer tx.Rollback()
	var recent string
	err = tx.QueryRowContext(ctx, `SELECT sent_at FROM lottery_verification_sends WHERE channel=? AND external_user_id=? ORDER BY id DESC LIMIT 1`, channel, externalUser).Scan(&recent)
	if err != nil && !errors.Is(err, sql.ErrNoRows) {
		return 0, wrap("check verification cooldown", err)
	}
	if recent != "" {
		if last, ok := parseNotificationTime(recent); ok && now.Before(last.Add(time.Duration(domain.LotteryResendCooldownSeconds)*time.Second)) {
			wait := int(last.Add(time.Duration(domain.LotteryResendCooldownSeconds)*time.Second).Sub(now).Seconds()) + 1
			if wait < 1 {
				wait = 1
			}
			return wait, ErrRateLimited
		}
	}
	var userCount, emailCount int
	rows, err := tx.QueryContext(ctx, `SELECT external_user_id, email, sent_at FROM lottery_verification_sends WHERE channel=? AND (external_user_id=? OR lower(email)=lower(?))`, channel, externalUser, email)
	if err != nil {
		return 0, wrap("list verification sends", err)
	}
	cutoff := now.Add(-time.Hour)
	for rows.Next() {
		var user, rowEmail, raw string
		if err := rows.Scan(&user, &rowEmail, &raw); err != nil {
			rows.Close()
			return 0, wrap("scan verification send", err)
		}
		if raw < cutoff.Format(time.RFC3339Nano) {
			continue
		}
		if user == externalUser {
			userCount++
		}
		if strings.EqualFold(rowEmail, email) {
			emailCount++
		}
	}
	if err := rows.Err(); err != nil {
		rows.Close()
		return 0, wrap("iterate verification sends", err)
	}
	rows.Close()
	if userCount >= domain.LotteryMaxSendsPerHour || emailCount >= domain.LotteryMaxSendsPerHour {
		return 0, ErrRateLimited
	}
	if _, err := tx.ExecContext(ctx, `INSERT INTO lottery_verification_sends(channel, external_user_id, email, sent_at) VALUES(?,?,?,?)`,
		channel, externalUser, email, notificationTime(now)); err != nil {
		return 0, wrap("reserve verification send", err)
	}
	if err := tx.Commit(); err != nil {
		return 0, wrap("commit reserve verification send", err)
	}
	return 0, nil
}

func (s *Store) CountLotteryVerificationSendsSince(ctx context.Context, channel, externalUser, email string, since time.Time) (int, int, error) {
	var userCount, emailCount int
	at := notificationTime(since)
	if err := s.db.QueryRowContext(ctx, `SELECT COUNT(*) FROM lottery_verification_sends WHERE channel=? AND external_user_id=? AND sent_at>=?`, channel, externalUser, at).Scan(&userCount); err != nil {
		return 0, 0, wrap("count user verification sends", err)
	}
	if err := s.db.QueryRowContext(ctx, `SELECT COUNT(*) FROM lottery_verification_sends WHERE channel=? AND lower(email)=lower(?) AND sent_at>=?`, channel, email, at).Scan(&emailCount); err != nil {
		return 0, 0, wrap("count email verification sends", err)
	}
	return userCount, emailCount, nil
}

func (s *Store) RecordLotteryVerificationSend(ctx context.Context, channel, externalUser, email string, now time.Time) error {
	_, err := s.db.ExecContext(ctx, `INSERT INTO lottery_verification_sends(channel, external_user_id, email, sent_at) VALUES(?,?,?,?)`,
		channel, externalUser, email, notificationTime(now))
	return wrap("record lottery verification send", err)
}

func (s *Store) GetLotteryDrawByUserDate(ctx context.Context, channel, externalUser, drawDate string) (domain.LotteryDraw, error) {
	return s.scanLotteryDraw(s.db.QueryRowContext(ctx, `SELECT `+lotteryDrawColumns+` FROM lottery_draws WHERE channel=? AND external_user_id=? AND draw_date=?`,
		channel, externalUser, drawDate))
}

const lotteryDrawColumns = `id, channel, external_user_id, email, platform_user_id, draw_date, usage_window_start, usage_window_end,
	eligible_usage, payout_ratio, multiplier, reward_amount, status, idempotency_key, failure_reason, created_at, credited_at, updated_at`

func (s *Store) scanLotteryDraw(scanner interface{ Scan(...any) error }) (domain.LotteryDraw, error) {
	var d domain.LotteryDraw
	err := scanner.Scan(&d.ID, &d.Channel, &d.ExternalUserID, &d.Email, &d.PlatformUserID, &d.DrawDate,
		&d.UsageWindowStart, &d.UsageWindowEnd, &d.EligibleUsage, &d.PayoutRatio, &d.Multiplier,
		&d.RewardAmount, &d.Status, &d.IdempotencyKey, &d.FailureReason, &d.CreatedAt, &d.CreditedAt, &d.UpdatedAt)
	return d, wrap("scan lottery draw", err)
}

func (s *Store) InsertLotteryDraw(ctx context.Context, d domain.LotteryDraw) (domain.LotteryDraw, error) {
	res, err := s.db.ExecContext(ctx, `
		INSERT INTO lottery_draws(channel, external_user_id, email, platform_user_id, draw_date, usage_window_start,
			usage_window_end, eligible_usage, payout_ratio, multiplier, reward_amount, status, idempotency_key,
			failure_reason, created_at, credited_at, updated_at)
		VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
		d.Channel, d.ExternalUserID, d.Email, d.PlatformUserID, d.DrawDate, d.UsageWindowStart, d.UsageWindowEnd,
		d.EligibleUsage, d.PayoutRatio, d.Multiplier, d.RewardAmount, d.Status, d.IdempotencyKey, d.FailureReason,
		d.CreatedAt, d.CreditedAt, d.UpdatedAt)
	if err != nil {
		return domain.LotteryDraw{}, wrap("insert lottery draw", err)
	}
	d.ID, err = res.LastInsertId()
	return d, wrap("lottery draw id", err)
}

func (s *Store) UpdateLotteryDrawStatus(ctx context.Context, id int64, status, reason, creditedAt string, now time.Time) error {
	_, err := s.db.ExecContext(ctx, `UPDATE lottery_draws SET status=?, failure_reason=?, credited_at=?, updated_at=? WHERE id=?`,
		status, reason, creditedAt, notificationTime(now), id)
	return wrap("update lottery draw", err)
}

func (s *Store) ListLotteryDraws(ctx context.Context, limit int) ([]domain.LotteryDraw, error) {
	rows, err := s.db.QueryContext(ctx, `SELECT `+lotteryDrawColumns+` FROM lottery_draws ORDER BY created_at DESC, id DESC LIMIT ?`, limit)
	if err != nil {
		return nil, wrap("list lottery draws", err)
	}
	defer rows.Close()
	out := make([]domain.LotteryDraw, 0)
	for rows.Next() {
		d, err := s.scanLotteryDraw(rows)
		if err != nil {
			return nil, err
		}
		out = append(out, d)
	}
	return out, wrap("iterate lottery draws", rows.Err())
}

func (s *Store) ListLotteryDrawsByUser(ctx context.Context, channel, externalUser string, limit int) ([]domain.LotteryDraw, error) {
	rows, err := s.db.QueryContext(ctx, `SELECT `+lotteryDrawColumns+` FROM lottery_draws WHERE channel=? AND external_user_id=? ORDER BY draw_date DESC, id DESC LIMIT ?`, channel, externalUser, limit)
	if err != nil {
		return nil, wrap("list user lottery draws", err)
	}
	defer rows.Close()
	out := make([]domain.LotteryDraw, 0)
	for rows.Next() {
		d, err := s.scanLotteryDraw(rows)
		if err != nil {
			return nil, err
		}
		out = append(out, d)
	}
	return out, wrap("iterate user lottery draws", rows.Err())
}

func (s *Store) LotteryCommittedRewards(ctx context.Context, drawDate string) ([]string, error) {
	rows, err := s.db.QueryContext(ctx, `SELECT reward_amount FROM lottery_draws WHERE draw_date=? AND status IN ('credited','pending','failed','unknown')`, drawDate)
	if err != nil {
		return nil, wrap("load lottery committed rewards", err)
	}
	defer rows.Close()
	out := make([]string, 0)
	for rows.Next() {
		var reward string
		if err := rows.Scan(&reward); err != nil {
			return nil, wrap("scan lottery committed reward", err)
		}
		out = append(out, reward)
	}
	return out, wrap("iterate lottery committed rewards", rows.Err())
}

// ClaimQQBotCommand 以 pending→sending 原子领取一条命令；崩溃遗留不会重新领取。
func (s *Store) ClaimQQBotCommand(ctx context.Context, now time.Time) (domain.QQBotCommandJob, bool, error) {
	tx, err := s.db.BeginTx(ctx, nil)
	if err != nil {
		return domain.QQBotCommandJob{}, false, wrap("begin claim command", err)
	}
	defer tx.Rollback()
	var j domain.QQBotCommandJob
	err = tx.QueryRowContext(ctx, `SELECT id, event_id, target_type, openid, inbound_message_id, user_openid, content, status, response_text, result_code, error_message, created_at, finished_at
		FROM qqbot_command_jobs WHERE status='pending' ORDER BY id LIMIT 1`).
		Scan(&j.ID, &j.EventID, &j.TargetType, &j.OpenID, &j.InboundMessageID, &j.UserOpenID, &j.Content, &j.Status, &j.ResponseText, &j.ResultCode, &j.ErrorMessage, &j.CreatedAt, &j.FinishedAt)
	if errors.Is(err, sql.ErrNoRows) {
		return j, false, nil
	}
	if err != nil {
		return j, false, wrap("load pending command", err)
	}
	if _, err := tx.ExecContext(ctx, `UPDATE qqbot_command_jobs SET status='sending', updated_at=? WHERE id=? AND status='pending'`, notificationTime(now), j.ID); err != nil {
		return j, false, wrap("claim command", err)
	}
	if err := tx.Commit(); err != nil {
		return j, false, wrap("commit claim command", err)
	}
	j.Status = domain.LotteryCommandSending
	return j, true, nil
}

func (s *Store) FinishQQBotCommand(ctx context.Context, id int64, status, response, resultCode, errorMessage string, now time.Time) error {
	at := notificationTime(now)
	_, err := s.db.ExecContext(ctx, `UPDATE qqbot_command_jobs SET status=?, response_text=?, result_code=?, error_message=?, finished_at=?, updated_at=? WHERE id=? AND status='sending'`,
		status, response, resultCode, errorMessage, at, at, id)
	return wrap("finish qqbot command", err)
}

// RecoverQQBotCommandsSending 将崩溃遗留改为 unknown；不重新执行奖励相关命令。
func (s *Store) RecoverQQBotCommandsSending(ctx context.Context, now time.Time) error {
	_, err := s.db.ExecContext(ctx, `UPDATE qqbot_command_jobs SET status='unknown', error_message='command_result_unrecorded', updated_at=? WHERE status='sending'`, notificationTime(now))
	return wrap("recover qqbot commands", err)
}

func (s *Store) ListQQBotCommands(ctx context.Context, limit int) ([]domain.QQBotCommandJob, error) {
	rows, err := s.db.QueryContext(ctx, `SELECT id, event_id, target_type, openid, inbound_message_id, user_openid, content, status, response_text, result_code, error_message, created_at, finished_at
		FROM qqbot_command_jobs ORDER BY id DESC LIMIT ?`, limit)
	if err != nil {
		return nil, wrap("list qqbot commands", err)
	}
	defer rows.Close()
	out := make([]domain.QQBotCommandJob, 0)
	for rows.Next() {
		var j domain.QQBotCommandJob
		if err := rows.Scan(&j.ID, &j.EventID, &j.TargetType, &j.OpenID, &j.InboundMessageID, &j.UserOpenID, &j.Content, &j.Status, &j.ResponseText, &j.ResultCode, &j.ErrorMessage, &j.CreatedAt, &j.FinishedAt); err != nil {
			return nil, wrap("scan qqbot command", err)
		}
		out = append(out, j)
	}
	return out, wrap("iterate qqbot commands", rows.Err())
}
