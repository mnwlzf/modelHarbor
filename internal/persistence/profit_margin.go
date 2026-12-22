package persistence

import (
	"context"
	"encoding/json"
	"math/big"
	"sort"
	"strconv"
	"time"

	"modelharbor/internal/domain"
)

// ProfitLedgerData 是 Margin Lens 的本地成本证据（FR-BILL-044）。
// 与旧 ProfitCosts 的“有未知即整日未知”不同，这里保留已确认实扣的精确合计，
// 同时把每一类未知单独计数；未知从不进入金额，也不被当作 0。
type ProfitLedgerData struct {
	Rows     []domain.ProfitCostRow
	Probes   domain.ProfitProbeCosts
	Evidence domain.ProfitEvidence
}

type profitCostAggregate struct {
	day, keyID, model, siteID, siteName, accountID, accountName, status string
}

// ProfitMarginCosts 聚合业务窗口内的本地成本证据：
//   - proxy 尝试对应的 billing_pending（含日志清理后仍保留的孤儿账本行）；
//   - 尚未播种但已发送/运行中的尝试记为未知；不是 0；
//   - 探测消耗只计 cost_source=actual 的实计金额；未计价探测记为未知。
//
// 金额来自上游实扣十进制字符串，全程 big.Rat，不经过 float。
func (s *Store) ProfitMarginCosts(ctx context.Context, f ReportFilter, loc *time.Location) (ProfitLedgerData, error) {
	out := ProfitLedgerData{Rows: []domain.ProfitCostRow{}}
	loc = reportLocation(loc)
	start, end, err := reportWindowRange(f, loc)
	if err != nil {
		return out, err
	}
	probe, err := s.reportProbeConsumption(ctx, f, loc, start, end)
	if err != nil {
		return out, err
	}
	agg := map[profitCostAggregate]*big.Rat{}
	counts := map[profitCostAggregate]int{}
	addRow := func(day, keyID, model, siteID, siteName, accountID, accountName, status string, amount *big.Rat) {
		if day == "" {
			day = f.Start
		}
		k := profitCostAggregate{day: day, keyID: keyID, model: model, siteID: siteID, siteName: siteName, accountID: accountID, accountName: accountName, status: status}
		v := agg[k]
		if v == nil {
			v = new(big.Rat)
			agg[k] = v
		}
		if amount != nil {
			v.Add(v, amount)
		}
		counts[k]++
	}
	classify := func(day, keyID, model, siteID, siteName, accountID, accountName, status, billingJSON string) {
		var billing domain.UpstreamBilling
		_ = json.Unmarshal([]byte(billingJSON), &billing)
		switch status {
		case domain.BillingStatusNotApplicable:
			addRow(day, keyID, model, siteID, siteName, accountID, accountName, domain.ProfitCostNotApplicable, nil)
			out.Evidence.NotApplicableRows++
		case domain.BillingStatusMatched:
			amount := reportAmount(billing.ActualCostUSD)
			if billing.CostSource == domain.CostSourceActual && amount != nil {
				addRow(day, keyID, model, siteID, siteName, accountID, accountName, domain.ProfitCostConfirmed, amount)
				out.Evidence.ConfirmedRows++
				return
			}
			addRow(day, keyID, model, siteID, siteName, accountID, accountName, domain.ProfitCostOtherUnknown, nil)
			out.Evidence.OtherUnknownRows++
		case domain.BillingStatusPending:
			addRow(day, keyID, model, siteID, siteName, accountID, accountName, domain.ProfitCostPending, nil)
			out.Evidence.PendingRows++
		case domain.BillingStatusUnmatchable:
			addRow(day, keyID, model, siteID, siteName, accountID, accountName, domain.ProfitCostUnmatchable, nil)
			out.Evidence.UnmatchableRows++
		default:
			addRow(day, keyID, model, siteID, siteName, accountID, accountName, domain.ProfitCostOtherUnknown, nil)
			out.Evidence.OtherUnknownRows++
		}
	}

	rows, err := s.db.QueryContext(ctx, `SELECT r.started_at, a.status, a.data, COALESCE(p.status,''), COALESCE(p.billing,'{}'),
		COALESCE(NULLIF(p.key_id,0), r.key_id, 0), COALESCE(NULLIF(p.model,''), r.model_norm, ''),
		COALESCE(p.account_id,0), COALESCE(p.site_id, ac.site_id, 0),
		COALESCE(st.name,''), COALESCE(ac.name,'')
		FROM proxy_requests r JOIN proxy_attempts a ON a.request_id=r.id
		LEFT JOIN billing_pending p ON p.request_id=a.request_id AND p.sequence=a.sequence
		LEFT JOIN accounts ac ON ac.id=p.account_id
		LEFT JOIN sites st ON st.id=COALESCE(NULLIF(p.site_id,0),ac.site_id)
		WHERE r.started_at < ? AND (p.day BETWEEN ? AND ? OR
		COALESCE(json_extract(a.data,'$.startedAt'), r.started_at) >= ?)
		AND (p.request_id IS NOT NULL OR a.status='running' OR json_extract(a.data,'$.upstreamSent')=1)`,
		end.Format("2006-01-02T15:04:05"), f.Start, f.End, start.Format("2006-01-02T15:04:05"))
	if err != nil {
		return out, err
	}
	for rows.Next() {
		var requestStart, attemptStatus, attemptJSON, status, billingJSON, model, siteName, accountName string
		var keyID, accountID, siteID int64
		if err := rows.Scan(&requestStart, &attemptStatus, &attemptJSON, &status, &billingJSON,
			&keyID, &model, &accountID, &siteID, &siteName, &accountName); err != nil {
			rows.Close()
			return out, err
		}
		var data domain.AttemptData
		if err := json.Unmarshal([]byte(attemptJSON), &data); err != nil {
			rows.Close()
			return out, err
		}
		at := reportParseTime(requestStart)
		if data.StartedAt != nil && !data.StartedAt.IsZero() {
			at = *data.StartedAt
		}
		if at.Before(start) || !at.Before(end) {
			continue
		}
		day := at.In(loc).Format("2006-01-02")
		if status == "" {
			// 已发送/运行中但尚未播种，缺少可核实的账单证据。
			addRow(day, strconv.FormatInt(keyID, 10), model, "", "", "", "", domain.ProfitCostUnseeded, nil)
			out.Evidence.UnseededRows++
			continue
		}
		// 非匹配成功或非 actual 实扣的尝试不产生成本：not_applicable 显式零；
		// 其余状态一律进入未知。这里不再用 attemptStatus 猜测金额。
		_ = attemptStatus
		classify(day, strconv.FormatInt(keyID, 10), model, strconv.FormatInt(siteID, 10), siteName, strconv.FormatInt(accountID, 10), accountName, status, billingJSON)
	}
	if err := rows.Err(); err != nil {
		rows.Close()
		return out, err
	}
	if err := rows.Close(); err != nil {
		return out, err
	}

	// FR-UI-028 / DEC-025：请求日志清理后保留的孤儿账本行仍决定金额与未知。
	orphans, err := s.db.QueryContext(ctx, `
		SELECT p.day, p.status, p.billing, COALESCE(p.key_id,0), COALESCE(p.model,''), COALESCE(p.account_id,0),
		       COALESCE(p.site_id, ac.site_id, 0), COALESCE(st.name,''), COALESCE(ac.name,'')
		FROM billing_pending p
		LEFT JOIN accounts ac ON ac.id=p.account_id
		LEFT JOIN sites st ON st.id=COALESCE(NULLIF(p.site_id,0),ac.site_id)
		WHERE p.day >= ? AND p.day <= ?
		  AND NOT EXISTS (SELECT 1 FROM proxy_requests r WHERE r.id = p.request_id)`,
		f.Start, f.End)
	if err != nil {
		return out, err
	}
	for orphans.Next() {
		var day, status, billingJSON, model, siteName, accountName string
		var keyID, accountID, siteID int64
		if err := orphans.Scan(&day, &status, &billingJSON, &keyID, &model, &accountID, &siteID, &siteName, &accountName); err != nil {
			orphans.Close()
			return out, err
		}
		classify(day, strconv.FormatInt(keyID, 10), model, strconv.FormatInt(siteID, 10), siteName, strconv.FormatInt(accountID, 10), accountName, status, billingJSON)
	}
	if err := orphans.Err(); err != nil {
		orphans.Close()
		return out, err
	}
	if err := orphans.Close(); err != nil {
		return out, err
	}

	for k, amount := range agg {
		row := domain.ProfitCostRow{Day: k.day, KeyID: k.keyID, Model: k.model, SiteID: k.siteID, SiteName: k.siteName,
			AccountID: k.accountID, AccountName: k.accountName, Status: k.status, Count: counts[k]}
		if k.status == domain.ProfitCostConfirmed {
			row.ConfirmedUSD = reportRatText(amount)
		}
		out.Rows = append(out.Rows, row)
	}
	sort.Slice(out.Rows, func(i, j int) bool {
		a, b := out.Rows[i], out.Rows[j]
		if a.Day != b.Day {
			return a.Day < b.Day
		}
		if a.KeyID != b.KeyID {
			return profitLessID(a.KeyID, b.KeyID)
		}
		if a.Model != b.Model {
			return a.Model < b.Model
		}
		if a.SiteID != b.SiteID {
			return profitLessID(a.SiteID, b.SiteID)
		}
		if a.AccountID != b.AccountID {
			return profitLessID(a.AccountID, b.AccountID)
		}
		return a.Status < b.Status
	})

	probeActual := probe.totals.actualOf()
	out.Probes = domain.ProfitProbeCosts{ConfirmedUSD: "0", Sites: []domain.ProfitProbeSite{}}
	if probeActual != nil {
		out.Probes.ConfirmedUSD = *reportRatText(probeActual)
	}
	out.Probes.ConfirmedCount = probe.totals.calls - probe.totals.unpriced
	out.Probes.UnpricedCount = probe.totals.unpriced
	out.Evidence.ProbeConfirmedRows = out.Probes.ConfirmedCount
	out.Evidence.ProbeUnpricedRows = out.Probes.UnpricedCount
	out.Evidence.RequestRows = out.Evidence.ConfirmedRows + out.Evidence.PendingRows + out.Evidence.UnmatchableRows +
		out.Evidence.OtherUnknownRows + out.Evidence.UnseededRows + out.Evidence.NotApplicableRows

	siteKeys := make([]int64, 0, len(probe.sites))
	for id := range probe.sites {
		siteKeys = append(siteKeys, id)
	}
	sort.Slice(siteKeys, func(i, j int) bool { return siteKeys[i] < siteKeys[j] })
	for _, id := range siteKeys {
		g := probe.sites[id]
		if g == nil || g.spend == nil || g.spend.actual == nil {
			continue
		}
		out.Probes.Sites = append(out.Probes.Sites, domain.ProfitProbeSite{
			SiteID: strconv.FormatInt(id, 10), SiteName: g.name, ConfirmedUSD: *reportRatText(g.spend.actual),
			Count: g.spend.calls - g.spend.unpriced,
		})
	}
	return out, nil
}

func profitLessID(a, b string) bool {
	ai, aerr := strconv.ParseInt(a, 10, 64)
	bi, berr := strconv.ParseInt(b, 10, 64)
	if aerr == nil && berr == nil {
		return ai < bi
	}
	return a < b
}
