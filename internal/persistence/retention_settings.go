package persistence

import (
	"context"
	"database/sql"
	"errors"
	"strconv"
	"strings"

	"modelharbor/internal/domain"
)

// FR-UI-037: requestLogRetentionSettingName stores the admin override in the existing KV table.
// When absent, the config/env default is used.
const requestLogRetentionSettingName = "retention.request_log_days"

// GetRequestLogRetentionDays returns the persisted request-log retention override,
// falling back to fallback when no valid override has been saved.
func (s *Store) GetRequestLogRetentionDays(ctx context.Context, fallback int) (int, error) {
	fallback = domain.NormalizeRequestLogRetentionDays(fallback)
	var raw string
	err := s.db.QueryRowContext(ctx,
		`SELECT value FROM gateway_settings WHERE name=?`, requestLogRetentionSettingName).Scan(&raw)
	if errors.Is(err, sql.ErrNoRows) {
		return fallback, nil
	}
	if err != nil {
		return 0, wrap("read request log retention setting", err)
	}
	days, err := strconv.Atoi(strings.TrimSpace(raw))
	if err != nil || days < domain.RequestLogRetentionDaysMin || days > domain.RequestLogRetentionDaysMax {
		return fallback, nil
	}
	return days, nil
}

// SetRequestLogRetentionDays persists the admin override. Callers validate the value
// (the API rejects out-of-range input with invalid_log_retention).
func (s *Store) SetRequestLogRetentionDays(ctx context.Context, days int) error {
	_, err := s.db.ExecContext(ctx, `
		INSERT INTO gateway_settings(name, value) VALUES(?, ?)
		ON CONFLICT(name) DO UPDATE SET value=excluded.value`,
		requestLogRetentionSettingName, strconv.Itoa(days))
	return wrap("write request log retention setting", err)
}
