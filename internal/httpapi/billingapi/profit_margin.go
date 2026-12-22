package billingapi

import (
	"context"
	"math/big"
	"net/http"
	"sort"
	"time"

	"modelharbor/internal/domain"
	"modelharbor/internal/httpapi/httpx"
	"modelharbor/internal/persistence"
	"modelharbor/internal/profit"
)

// FR-BILL-045: 下游目录只读；未配置连接时不访问网络，直接返回明确冲突。
func (h *handlers) handleProfitDirectory(w http.ResponseWriter, r *http.Request) {
	if !h.storageReady(w) {
		return
	}
	settings, cipher, err := h.store.ProfitSettings(r.Context())
	if err != nil {
		h.writeFailure(w, r, "management.profit_settings_failed", err)
		return
	}
	if !settings.Configured {
		httpx.WriteError(w, http.StatusConflict, domain.CodeInvalidFilter, "请先配置下游数据库连接")
		return
	}
	dsn, err := h.store.OpenProfitDSN(cipher)
	if err != nil {
		h.writeFailure(w, r, "management.profit_failed", err)
		return
	}
	directory, err := profit.LoadDirectory(r.Context(), dsn, h.clock.Location)
	if err != nil {
		h.writeFailure(w, r, "management.profit_failed", err)
		return
	}
	h.writeJSON(w, directory)
}

// FR-BILL-045: 承接账号映射选择器的按需精确查询（最近列表之外的账号）。
func (h *handlers) handleProfitAccount(w http.ResponseWriter, r *http.Request) {
	if !h.storageReady(w) {
		return
	}
	id := r.PathValue("id")
	if id == "" || len(id) > 19 || id[0] == '0' {
		httpx.WriteError(w, http.StatusBadRequest, domain.CodeInvalidFilter, "下游账号 ID 无效")
		return
	}
	for _, c := range id {
		if c < '0' || c > '9' {
			httpx.WriteError(w, http.StatusBadRequest, domain.CodeInvalidFilter, "下游账号 ID 无效")
			return
		}
	}
	settings, cipher, err := h.store.ProfitSettings(r.Context())
	if err != nil {
		h.writeFailure(w, r, "management.profit_settings_failed", err)
		return
	}
	if !settings.Configured {
		httpx.WriteError(w, http.StatusConflict, domain.CodeInvalidFilter, "请先配置下游数据库连接")
		return
	}
	dsn, err := h.store.OpenProfitDSN(cipher)
	if err != nil {
		h.writeFailure(w, r, "management.profit_failed", err)
		return
	}
	account, err := profit.LoadAccount(r.Context(), dsn, id)
	if err != nil {
		h.writeFailure(w, r, "management.profit_failed", err)
		return
	}
	h.writeJSON(w, account)
}

// FR-BILL-044/045: Margin Lens 报告。收入来自显式映射的下游承接账号；
// 本地成本按 Key/模型/站点/证据状态聚合，探测实计单独列示、不摊派给任何 Key。
func (h *handlers) handleProfitMargin(w http.ResponseWriter, r *http.Request) {
	if !h.storageReady(w) {
		return
	}
	loc := h.clock.Location
	f, err := (persistence.ReportFilter{Start: r.URL.Query().Get("start"), End: r.URL.Query().Get("end")}).Normalize(h.clock.Now(), loc)
	if err != nil {
		h.writeReportError(w, r, "management.profit_failed", err)
		return
	}
	ctx, cancel := context.WithTimeout(r.Context(), 15*time.Second)
	defer cancel()
	settings, cipher, err := h.store.ProfitSettings(ctx)
	if err != nil {
		h.writeFailure(w, r, "management.profit_failed", err)
		return
	}
	rules, err := h.store.ProfitRules(ctx)
	if err != nil {
		h.writeFailure(w, r, "management.profit_failed", err)
		return
	}
	keys, err := h.store.ProfitDownstreamKeys(ctx)
	if err != nil {
		h.writeFailure(w, r, "management.profit_failed", err)
		return
	}
	ledger, err := h.store.ProfitMarginCosts(ctx, f, loc)
	if err != nil {
		h.writeFailure(w, r, "management.profit_costs_failed", err)
		return
	}
	start, _ := time.ParseInLocation(time.DateOnly, f.Start, loc)
	end, _ := time.ParseInLocation(time.DateOnly, f.End, loc)
	end = end.AddDate(0, 0, 1)
	status := "ok"
	result := profit.RevenueResult{Rows: []domain.ProfitRevenueRow{}, Accounts: []profit.AccountLabel{}}
	switch {
	case !settings.Configured:
		status = "unconfigured"
	case len(rules.GroupIDs) == 0:
		status = "scope_required"
	case len(rules.KeyAccounts) == 0:
		status = "mapping_required"
	default:
		status = "unavailable"
		if dsn, decryptErr := h.store.OpenProfitDSN(cipher); decryptErr == nil {
			ids := make([]string, 0, len(rules.KeyAccounts))
			seen := map[string]bool{}
			for _, mapping := range rules.KeyAccounts {
				if !seen[mapping.AccountID] {
					ids = append(ids, mapping.AccountID)
					seen[mapping.AccountID] = true
				}
			}
			if loaded, loadErr := profit.LoadMarginRevenue(ctx, dsn, start, end, loc, ids); loadErr == nil {
				result, status = loaded, "ok"
			}
		}
	}
	report := buildProfitMarginReport(status, f, start, loc, rules, keys, ledger, result)
	h.writeJSON(w, report)
}

// buildProfitMarginReport 是纯函数，便于对精确十进制、未知收入、排除优先级与
// 成本证据做可复现契约测试。
func buildProfitMarginReport(status string, f persistence.ReportFilter, start time.Time, loc *time.Location, rules domain.ProfitRules,
	keys []domain.ProfitLedgerKey, ledger persistence.ProfitLedgerData, revenue profit.RevenueResult) domain.ProfitMarginReport {
	loc = reportLocation(loc)
	end := start
	if s, err := time.ParseInLocation(time.DateOnly, f.End, loc); err == nil {
		end = s.AddDate(0, 0, 1)
	}
	report := domain.ProfitMarginReport{
		Status: status, Scope: rules, Keys: []domain.ProfitLedgerKey{}, Costs: ledger.Rows, Probes: ledger.Probes,
		Revenue: []domain.ProfitRevenueRow{}, Evidence: ledger.Evidence,
	}
	report.Window = domain.ConsumptionWindow{Start: start.Format(time.DateOnly), End: end.AddDate(0, 0, -1).Format(time.DateOnly), Days: marginDayCount(start, end), TimeZone: loc.String()}
	if report.Costs == nil {
		report.Costs = []domain.ProfitCostRow{}
	}
	if report.Probes.Sites == nil {
		report.Probes.Sites = []domain.ProfitProbeSite{}
	}
	if report.Scope.GroupIDs == nil {
		report.Scope.GroupIDs = []string{}
	}
	if report.Scope.ExcludedGroupIDs == nil {
		report.Scope.ExcludedGroupIDs = []string{}
	}
	if report.Scope.ExcludedUsers == nil {
		report.Scope.ExcludedUsers = []domain.ProfitGroupUser{}
	}
	if report.Scope.KeyAccounts == nil {
		report.Scope.KeyAccounts = []domain.ProfitKeyAccount{}
	}

	labels := make(map[string]profit.AccountLabel, len(revenue.Accounts))
	for _, label := range revenue.Accounts {
		labels[label.ID] = label
	}
	accountOwner := map[string]string{}
	byKey := map[string][]domain.ProfitLedgerAccount{}
	for _, m := range rules.KeyAccounts {
		accountOwner[m.AccountID] = m.KeyID
		entry := domain.ProfitLedgerAccount{AccountID: m.AccountID}
		if label, ok := labels[m.AccountID]; ok {
			entry.AccountName, entry.Platform, entry.Status, entry.Deleted = label.Name, label.Platform, label.Status, label.Deleted
		}
		byKey[m.KeyID] = append(byKey[m.KeyID], entry)
	}
	seenKeys := map[string]bool{}
	for _, k := range keys {
		k.Accounts = []domain.ProfitLedgerAccount{}
		if list, ok := byKey[k.KeyID]; ok {
			k.Accounts = list
		}
		seenKeys[k.KeyID] = true
		report.Keys = append(report.Keys, k)
	}
	for keyID := range byKey {
		if !seenKeys[keyID] {
			report.Keys = append(report.Keys, domain.ProfitLedgerKey{KeyID: keyID, Name: "Key #" + keyID, Enabled: false, Accounts: byKey[keyID]})
		}
	}
	sort.SliceStable(report.Keys, func(i, j int) bool {
		return lessDecimalID(report.Keys[i].KeyID, report.Keys[j].KeyID)
	})

	// 本地已确认请求成本：来自账单中 status=matched 且 costSource=actual 的实扣。
	requestCost := new(big.Rat)
	for _, row := range report.Costs {
		if row.Status != domain.ProfitCostConfirmed || row.ConfirmedUSD == nil {
			continue
		}
		if v, ok := new(big.Rat).SetString(*row.ConfirmedUSD); ok {
			requestCost.Add(requestCost, v)
		}
	}
	probeCost := new(big.Rat)
	if v, ok := new(big.Rat).SetString(report.Probes.ConfirmedUSD); ok {
		probeCost.Add(probeCost, v)
	}
	totalCost := new(big.Rat).Add(new(big.Rat).Set(requestCost), probeCost)
	report.Totals.RequestConfirmedCostUSD = costText(requestCost)
	report.Totals.ProbeConfirmedCostUSD = costText(probeCost)
	report.Totals.ConfirmedCostUSD = costText(totalCost)

	if status != "ok" {
		return report
	}
	groupSet, whole := map[string]bool{}, map[string]bool{}
	for _, id := range rules.GroupIDs {
		groupSet[id] = true
	}
	for _, id := range rules.ExcludedGroupIDs {
		whole[id] = true
	}
	pairs := map[domain.ProfitGroupUser]bool{}
	for _, p := range rules.ExcludedUsers {
		pairs[p] = true
	}
	var totalRevenue, excluded, excludedGroup, excludedUser profitSum
	for _, row := range revenue.Rows {
		row.KeyID = accountOwner[row.AccountID]
		report.Revenue = append(report.Revenue, row)
		switch {
		case !groupSet[row.GroupID] || whole[row.GroupID]:
			// FR-BILL-044: 归因账号的全部实收都进入视图；整组未计入（未选或显式
			// 排除）、组内用户排除与计入三类互斥，不会重复扣减或静默消失。
			excludedGroup.add(row.AmountUSD)
			excluded.add(row.AmountUSD)
		case pairs[domain.ProfitGroupUser{GroupID: row.GroupID, UserID: row.UserID}]:
			excludedUser.add(row.AmountUSD)
			excluded.add(row.AmountUSD)
		default:
			totalRevenue.add(row.AmountUSD)
		}
	}
	if totalRevenue.text() != nil {
		report.Totals.AttributedRevenueUSD = profitTextOrNil(&totalRevenue)
		report.Totals.ConfirmedMarginUSD = costText(new(big.Rat).Sub(&totalRevenue.sum, totalCost))
	}
	report.Totals.ExcludedUSD = profitTextOrNil(&excluded)
	report.Totals.ExcludedByGroupUSD = profitTextOrNil(&excludedGroup)
	report.Totals.ExcludedByUserUSD = profitTextOrNil(&excludedUser)
	return report
}

func reportLocation(loc *time.Location) *time.Location {
	if loc == nil {
		return time.UTC
	}
	return loc
}

func costText(v *big.Rat) *string {
	text := domain.CostText(v)
	return &text
}

func profitTextOrNil(s *profitSum) *string {
	if s.unknown {
		return nil
	}
	text := domain.CostText(&s.sum)
	return &text
}

func lessDecimalID(a, b string) bool {
	if len(a) != len(b) {
		return len(a) < len(b)
	}
	return a < b
}

func marginDayCount(start, end time.Time) int {
	n := 0
	for d := start; d.Before(end); d = d.AddDate(0, 0, 1) {
		n++
	}
	return n
}
