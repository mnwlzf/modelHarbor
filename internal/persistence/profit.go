package persistence

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"fmt"
	"math/big"
	"time"

	"modelharbor/internal/domain"
)

const profitRulesKey = "profit.rules"
const profitDSNKey = "profit.dsn"

// FR-BILL-036/045: 凭证读写与统计口径分开持久化。读取设置不解密凭证；
// 保存数据库连接不再改写分组/排除规则。
func (s *Store) ProfitSettings(ctx context.Context) (domain.ProfitSettings, string, error) {
	settings := domain.ProfitSettings{}
	var cipher string
	err := s.db.QueryRowContext(ctx, `SELECT COALESCE((SELECT value FROM gateway_settings WHERE name=?), '')`, profitDSNKey).Scan(&cipher)
	if err != nil {
		return settings, "", err
	}
	settings.Configured = cipher != ""
	return settings, cipher, nil
}

func (s *Store) OpenProfitDSN(cipher string) (string, error) { return s.decrypt(cipher) }

// ProfitRules 读取盈亏统计口径；旧记录没有 keyAccounts 时返回空数组。
func (s *Store) ProfitRules(ctx context.Context) (domain.ProfitRules, error) {
	rules := domain.ProfitRules{
		GroupIDs: []string{}, ExcludedGroupIDs: []string{}, ExcludedUsers: []domain.ProfitGroupUser{}, KeyAccounts: []domain.ProfitKeyAccount{},
	}
	var raw string
	err := s.db.QueryRowContext(ctx, `SELECT COALESCE((SELECT value FROM gateway_settings WHERE name=?), '')`, profitRulesKey).Scan(&raw)
	if err != nil {
		return rules, err
	}
	if raw != "" {
		if err := json.Unmarshal([]byte(raw), &rules); err != nil {
			return domain.ProfitRules{}, err
		}
	}
	if rules.GroupIDs == nil {
		rules.GroupIDs = []string{}
	}
	if rules.ExcludedGroupIDs == nil {
		rules.ExcludedGroupIDs = []string{}
	}
	if rules.ExcludedUsers == nil {
		rules.ExcludedUsers = []domain.ProfitGroupUser{}
	}
	if rules.KeyAccounts == nil {
		rules.KeyAccounts = []domain.ProfitKeyAccount{}
	}
	return rules, nil
}

// PutProfitRules 只更新盈亏统计口径，不触碰加密保存的数据库连接。
func (s *Store) PutProfitRules(ctx context.Context, rules domain.ProfitRules) error {
	raw, err := json.Marshal(rules)
	if err != nil {
		return err
	}
	_, err = s.db.ExecContext(ctx, `INSERT INTO gateway_settings(name,value) VALUES(?,?) ON CONFLICT(name) DO UPDATE SET value=excluded.value`, profitRulesKey, string(raw))
	return err
}

// PutProfitDSN 只更新数据库连接（nil 表示不改动）；读取设置不解密凭证。
func (s *Store) PutProfitDSN(ctx context.Context, dsn *string) (domain.ProfitSettings, error) {
	var view domain.ProfitSettings
	var cipher string
	if dsn != nil {
		var err error
		cipher, err = s.encrypt(*dsn)
		if err != nil {
			return view, err
		}
	}
	tx, err := s.db.BeginTx(ctx, nil)
	if err != nil {
		return view, err
	}
	defer tx.Rollback()
	const upsert = `INSERT INTO gateway_settings(name,value) VALUES(?,?) ON CONFLICT(name) DO UPDATE SET value=excluded.value`
	if dsn != nil {
		if _, err = tx.ExecContext(ctx, upsert, profitDSNKey, cipher); err != nil {
			return view, err
		}
	} else if err = tx.QueryRowContext(ctx, `SELECT value FROM gateway_settings WHERE name=?`, profitDSNKey).Scan(&cipher); err != nil && !errors.Is(err, sql.ErrNoRows) {
		return view, err
	}
	return domain.ProfitSettings{Configured: cipher != ""}, tx.Commit()
}

// ProfitDownstreamKeys 列出本站全部分发 Key（只含名称/启停，不含密钥与哈希）。
// Margin Lens 的 Key 台账以它为全集，保证没有流量的 Key 也可见。
func (s *Store) ProfitDownstreamKeys(ctx context.Context) ([]domain.ProfitLedgerKey, error) {
	rows, err := s.db.QueryContext(ctx, `SELECT id, policy FROM downstream_keys ORDER BY id`)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := make([]domain.ProfitLedgerKey, 0)
	for rows.Next() {
		var id int64
		var raw string
		if err := rows.Scan(&id, &raw); err != nil {
			return nil, err
		}
		var policy domain.KeyPolicy
		if err := json.Unmarshal([]byte(raw), &policy); err != nil {
			return nil, err
		}
		name := policy.Name
		if name == "" {
			name = fmt.Sprintf("#%d", id)
		}
		out = append(out, domain.ProfitLedgerKey{
			KeyID: fmt.Sprintf("%d", id), Name: name,
			Enabled: policy.Enabled && !policy.Revoked, Accounts: []domain.ProfitLedgerAccount{},
		})
	}
	return out, rows.Err()
}

// ProfitCosts includes unseeded and unsupported attempts instead of silently omitting them.
// Cost observations are attributed by attempt time (request start is the legacy fallback).
func (s *Store) ProfitCosts(ctx context.Context, f ReportFilter, loc *time.Location) (map[string]*string, error) {
	start, end, err := reportWindowRange(f, loc)
	if err != nil {
		return nil, err
	}
	days, err := reportDayList(f, loc)
	if err != nil {
		return nil, err
	}
	probe, err := s.reportProbeConsumption(ctx, f, loc, start, end)
	if err != nil {
		return nil, err
	}
	totals := make(map[string]*big.Rat, len(days))
	unknown := make(map[string]bool)
	for _, day := range days {
		totals[day] = new(big.Rat)
		if p := probe.days[day]; p != nil {
			if p.actualOf() != nil {
				totals[day].Set(p.actualOf())
			}
			unknown[day] = p.view().Unpriced > 0
		}
	}
	// Request starts give the indexed upper bound; attempts from a prior request
	// can still start inside this window, including across a business-day boundary.
	rows, err := s.db.QueryContext(ctx, `SELECT r.started_at, a.status, a.data, COALESCE(p.status,''), COALESCE(p.billing,'{}')
		FROM proxy_requests r JOIN proxy_attempts a ON a.request_id=r.id
		LEFT JOIN billing_pending p ON p.request_id=a.request_id AND p.sequence=a.sequence
		WHERE r.started_at < ? AND (p.day BETWEEN ? AND ? OR
		COALESCE(json_extract(a.data,'$.startedAt'), r.started_at) >= ?)
		AND (p.request_id IS NOT NULL OR a.status='running' OR json_extract(a.data,'$.upstreamSent')=1)`,
		end.Format("2006-01-02T15:04:05"), f.Start, f.End, start.Format("2006-01-02T15:04:05"))
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	for rows.Next() {
		var requestStart, attemptStatus, attemptJSON, status, billingJSON string
		if err := rows.Scan(&requestStart, &attemptStatus, &attemptJSON, &status, &billingJSON); err != nil {
			return nil, err
		}
		var data domain.AttemptData
		if err := json.Unmarshal([]byte(attemptJSON), &data); err != nil {
			return nil, err
		}
		at := reportParseTime(requestStart)
		if data.StartedAt != nil && !data.StartedAt.IsZero() {
			at = *data.StartedAt
		}
		if at.Before(start) || !at.Before(end) {
			continue
		}
		day := at.In(loc).Format("2006-01-02")
		if status == domain.BillingStatusNotApplicable || (status == "" && attemptStatus != "running" && data.HTTPStatus >= 400 && data.HTTPStatus < 500) {
			continue
		}
		var billing domain.UpstreamBilling
		if err := json.Unmarshal([]byte(billingJSON), &billing); err != nil {
			return nil, err
		}
		amount := reportAmount(billing.ActualCostUSD)
		if attemptStatus == "running" || status != domain.BillingStatusMatched || billing.CostSource != domain.CostSourceActual || amount == nil {
			unknown[day] = true
			continue
		}
		totals[day].Add(totals[day], amount)
	}
	if err := rows.Err(); err != nil {
		return nil, err
	}
	if err := rows.Close(); err != nil {
		return nil, err
	}
	// FR-UI-028: request logs may be cleared while billing rows remain. Orphaned
	// billing rows still determine known cost or unknown days exactly as before.
	orphans, err := s.db.QueryContext(ctx, `
		SELECT p.day, p.status, p.billing
		FROM billing_pending p
		WHERE p.day >= ? AND p.day <= ?
		  AND NOT EXISTS (SELECT 1 FROM proxy_requests r WHERE r.id = p.request_id)`,
		f.Start, f.End)
	if err != nil {
		return nil, err
	}
	defer orphans.Close()
	for orphans.Next() {
		var day, status, billingJSON string
		if err := orphans.Scan(&day, &status, &billingJSON); err != nil {
			return nil, err
		}
		if _, ok := totals[day]; !ok || status == domain.BillingStatusNotApplicable {
			continue
		}
		var billing domain.UpstreamBilling
		if err := json.Unmarshal([]byte(billingJSON), &billing); err != nil {
			return nil, err
		}
		amount := reportAmount(billing.ActualCostUSD)
		if status != domain.BillingStatusMatched || billing.CostSource != domain.CostSourceActual || amount == nil {
			unknown[day] = true
			continue
		}
		totals[day].Add(totals[day], amount)
	}
	if err := orphans.Err(); err != nil {
		return nil, err
	}
	out := make(map[string]*string, len(days))
	for _, day := range days {
		if !unknown[day] {
			out[day] = reportRatText(totals[day])
		}
	}
	return out, nil
}
