package billingapi

import (
	"context"
	"math/big"
	"net/http"
	"regexp"
	"sort"
	"strconv"
	"strings"
	"time"

	"modelharbor/internal/domain"
	"modelharbor/internal/httpapi/httpx"
	"modelharbor/internal/persistence"
	"modelharbor/internal/profit"
)

func (h *handlers) handleProfitSettings(w http.ResponseWriter, r *http.Request) {
	if !h.storageReady(w) {
		return
	}
	view, err := h.readProfitSettings(r.Context())
	if err != nil {
		h.writeFailure(w, r, "management.profit_settings_failed", err)
		return
	}
	h.writeJSON(w, view)
}

type profitConnectionInput struct {
	Host                  string  `json:"host"`
	Port                  *int    `json:"port"`
	Database              string  `json:"database"`
	Username              string  `json:"username"`
	Password              *string `json:"password"`
	SSLMode               *string `json:"sslMode"`
	ConnectTimeoutSeconds *int    `json:"connectTimeoutSeconds"`
}

// FR-BILL-036: split the saved DSN into the non-secret fields the settings
// form edits. The password is never part of this view.
func profitConnectionView(store *persistence.Store, cipher string) *domain.ProfitConnection {
	if cipher == "" {
		return nil
	}
	dsn, err := store.OpenProfitDSN(cipher)
	if err != nil {
		return nil
	}
	parts, ok := profit.ConnectionPartsFromDSN(dsn)
	if !ok {
		return nil
	}
	return &domain.ProfitConnection{
		Host:                  parts.Host,
		Port:                  parts.Port,
		Database:              parts.Database,
		Username:              parts.Username,
		SSLMode:               parts.SSLMode,
		ConnectTimeoutSeconds: parts.ConnectTimeoutSeconds,
		PasswordSet:           parts.Password != "",
	}
}

func (h *handlers) readProfitSettings(ctx context.Context) (domain.ProfitSettings, error) {
	view, cipher, err := h.store.ProfitSettings(ctx)
	if err != nil {
		return view, err
	}
	view.Connection = profitConnectionView(h.store, cipher)
	return view, nil
}

// buildProfitConnection assembles the DSN from the form fields. An omitted
// password keeps the saved one, so editing the host or database does not force
// the admin to retype (or resubmit) the secret.
func (h *handlers) buildProfitConnection(ctx context.Context, in profitConnectionInput) (string, bool) {
	parts := profit.ConnectionParts{
		Host:                  in.Host,
		Port:                  profit.DefaultConnectionPort,
		Database:              in.Database,
		Username:              in.Username,
		SSLMode:               profit.DefaultConnectionSSLMode,
		ConnectTimeoutSeconds: profit.DefaultConnectionTimeout,
	}
	if in.Port != nil {
		if *in.Port < 1 || *in.Port > 65535 {
			return "", false
		}
		parts.Port = *in.Port
	}
	if in.SSLMode != nil {
		parts.SSLMode = *in.SSLMode
	}
	if in.ConnectTimeoutSeconds != nil {
		if *in.ConnectTimeoutSeconds < 1 || *in.ConnectTimeoutSeconds > 10 {
			return "", false
		}
		parts.ConnectTimeoutSeconds = *in.ConnectTimeoutSeconds
	}
	if in.Password != nil {
		parts.Password = *in.Password
	} else {
		_, cipher, err := h.store.ProfitSettings(ctx)
		if err != nil {
			return "", false
		}
		if cipher != "" {
			dsn, err := h.store.OpenProfitDSN(cipher)
			if err != nil {
				return "", false
			}
			old, ok := profit.ConnectionPartsFromDSN(dsn)
			if !ok {
				return "", false
			}
			parts.Password = old.Password
		}
	}
	dsn, err := profit.BuildDSN(parts)
	if err != nil {
		return "", false
	}
	return dsn, true
}

func (h *handlers) handlePutProfitSettings(w http.ResponseWriter, r *http.Request) {
	if !h.storageReady(w) {
		return
	}
	var in struct {
		DSN             *string                `json:"dsn"`
		Connection      *profitConnectionInput `json:"connection"`
		ClearConnection bool                   `json:"clearConnection"`
	}
	if err := httpx.Decode(w, r, &in, 128<<10); err != nil {
		httpx.WriteError(w, http.StatusBadRequest, domain.CodeInvalidFilter, "盈亏设置格式无效")
		return
	}
	ok := true
	var dsn *string
	switch {
	case in.ClearConnection && (in.Connection != nil || in.DSN != nil):
		ok = false
	case in.ClearConnection:
		empty := ""
		dsn = &empty
	case in.Connection != nil && in.DSN != nil:
		ok = false
	case in.Connection != nil:
		if built, valid := h.buildProfitConnection(r.Context(), *in.Connection); valid {
			dsn = &built
		} else {
			ok = false
		}
	case in.DSN != nil:
		trimmed := strings.TrimSpace(*in.DSN)
		if trimmed != "" && !profit.ValidateDSN(trimmed) {
			ok = false
		} else {
			dsn = &trimmed
		}
	}
	if !ok {
		httpx.WriteError(w, http.StatusBadRequest, domain.CodeInvalidFilter, "下游数据库连接无效")
		return
	}
	if _, err := h.store.PutProfitDSN(r.Context(), dsn); err != nil {
		h.writeFailure(w, r, "management.profit_settings_write_failed", err)
		return
	}
	view, err := h.readProfitSettings(r.Context())
	if err != nil {
		h.writeFailure(w, r, "management.profit_settings_failed", err)
		return
	}
	h.writeJSON(w, view)
}

func normalizeProfitRules(in domain.ProfitRules) (domain.ProfitRules, bool) {
	const limit = 1000
	if len(in.GroupIDs) > limit || len(in.ExcludedGroupIDs) > limit || len(in.ExcludedUsers) > limit || len(in.KeyAccounts) > limit {
		return domain.ProfitRules{}, false
	}
	id := func(raw string) string {
		n, err := strconv.ParseInt(strings.TrimSpace(raw), 10, 64)
		if err != nil || n <= 0 {
			return ""
		}
		return strconv.FormatInt(n, 10)
	}
	ids := func(values []string) ([]string, bool) {
		out := make([]string, 0, len(values))
		seen := make(map[string]bool)
		for _, raw := range values {
			v := id(raw)
			if v == "" {
				return nil, false
			}
			if !seen[v] {
				out = append(out, v)
				seen[v] = true
			}
		}
		return out, true
	}
	groups, ok := ids(in.GroupIDs)
	if !ok {
		return domain.ProfitRules{}, false
	}
	excluded, ok := ids(in.ExcludedGroupIDs)
	if !ok {
		return domain.ProfitRules{}, false
	}
	out := domain.ProfitRules{GroupIDs: groups, ExcludedGroupIDs: excluded, ExcludedUsers: []domain.ProfitGroupUser{}, KeyAccounts: []domain.ProfitKeyAccount{}}
	seen := make(map[domain.ProfitGroupUser]bool)
	for _, row := range in.ExcludedUsers {
		key := domain.ProfitGroupUser{GroupID: id(row.GroupID), UserID: id(row.UserID)}
		if key.GroupID == "" || key.UserID == "" {
			return domain.ProfitRules{}, false
		}
		if !seen[key] {
			out.ExcludedUsers = append(out.ExcludedUsers, key)
			seen[key] = true
		}
	}
	// FR-BILL-045: 一个下游承接账号只能映射到一条本站分发 Key；同 Key 可承接多个
	// 下游账号（含历史账号），保证同一笔下游实收不会被重复计入多条 Key。
	accountOwner := map[string]string{}
	seenMapping := map[domain.ProfitKeyAccount]bool{}
	for _, row := range in.KeyAccounts {
		keyID, accountID := id(row.KeyID), id(row.AccountID)
		if keyID == "" || accountID == "" {
			return domain.ProfitRules{}, false
		}
		if owner, exists := accountOwner[accountID]; exists && owner != keyID {
			return domain.ProfitRules{}, false
		}
		accountOwner[accountID] = keyID
		key := domain.ProfitKeyAccount{KeyID: keyID, AccountID: accountID}
		if !seenMapping[key] {
			out.KeyAccounts = append(out.KeyAccounts, key)
			seenMapping[key] = true
		}
	}
	sort.SliceStable(out.KeyAccounts, func(i, j int) bool {
		if out.KeyAccounts[i].KeyID != out.KeyAccounts[j].KeyID {
			return len(out.KeyAccounts[i].KeyID) < len(out.KeyAccounts[j].KeyID) ||
				(len(out.KeyAccounts[i].KeyID) == len(out.KeyAccounts[j].KeyID) && out.KeyAccounts[i].KeyID < out.KeyAccounts[j].KeyID)
		}
		return len(out.KeyAccounts[i].AccountID) < len(out.KeyAccounts[j].AccountID) ||
			(len(out.KeyAccounts[i].AccountID) == len(out.KeyAccounts[j].AccountID) && out.KeyAccounts[i].AccountID < out.KeyAccounts[j].AccountID)
	})
	return out, true
}

// FR-BILL-045: 盈亏统计口径独立于系统设置，供盈亏分析页的「统计口径」弹窗读写。
func (h *handlers) handleProfitScope(w http.ResponseWriter, r *http.Request) {
	if !h.storageReady(w) {
		return
	}
	rules, err := h.store.ProfitRules(r.Context())
	if err != nil {
		h.writeFailure(w, r, "management.profit_settings_failed", err)
		return
	}
	h.writeJSON(w, rules)
}

func (h *handlers) handlePutProfitScope(w http.ResponseWriter, r *http.Request) {
	if !h.storageReady(w) {
		return
	}
	var in domain.ProfitRules
	if err := httpx.Decode(w, r, &in, 256<<10); err != nil {
		httpx.WriteError(w, http.StatusBadRequest, domain.CodeInvalidFilter, "统计口径格式无效")
		return
	}
	rules, ok := normalizeProfitRules(in)
	if !ok {
		httpx.WriteError(w, http.StatusBadRequest, domain.CodeInvalidFilter, "分组、用户或 Key 承接账号 ID 无效")
		return
	}
	if err := h.store.PutProfitRules(r.Context(), rules); err != nil {
		h.writeFailure(w, r, "management.profit_settings_write_failed", err)
		return
	}
	h.writeJSON(w, rules)
}

func (h *handlers) handleProfit(w http.ResponseWriter, r *http.Request) {
	if !h.storageReady(w) {
		return
	}
	loc := h.clock.Location
	f, err := (persistence.ReportFilter{Start: r.URL.Query().Get("start"), End: r.URL.Query().Get("end")}).Normalize(h.clock.Now(), loc)
	if err != nil {
		h.writeReportError(w, r, "management.profit_failed", err)
		return
	}
	ctx, cancel := context.WithTimeout(r.Context(), queryTimeout)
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
	costs, err := h.store.ProfitCosts(ctx, f, loc)
	if err != nil {
		h.writeFailure(w, r, "management.profit_costs_failed", err)
		return
	}
	start, _ := time.ParseInLocation(time.DateOnly, f.Start, loc)
	end, _ := time.ParseInLocation(time.DateOnly, f.End, loc)
	end = end.AddDate(0, 0, 1)
	var rows []profit.RevenueRow
	status := "unconfigured"
	if settings.Configured && len(rules.GroupIDs) == 0 {
		status = "scope_required"
	} else if settings.Configured {
		status = "unavailable"
		if dsn, err := h.store.OpenProfitDSN(cipher); err == nil {
			if result, err := profit.LoadRevenue(ctx, dsn, start, end, loc); err == nil {
				rows, status = result, "ok"
			}
		}
	}
	report := buildProfitReport(rules, status, start, end, costs, rows)
	h.writeJSON(w, report)
}

var profitMoney = regexp.MustCompile(`^[0-9]+(?:\.[0-9]+)?$`)

type profitSum struct {
	sum     big.Rat
	scale   int
	unknown bool
}

func (s *profitSum) add(text *string) {
	if text == nil || len(*text) > 256 || !profitMoney.MatchString(*text) {
		s.unknown = true
		return
	}
	v, ok := new(big.Rat).SetString(*text)
	if !ok {
		s.unknown = true
		return
	}
	s.sum.Add(&s.sum, v)
	if _, frac, ok := strings.Cut(*text, "."); ok {
		s.scale = max(s.scale, len(frac))
	}
}

func profitText(value *big.Rat, scale int) *string {
	text := value.FloatString(scale)
	if scale > 0 {
		text = strings.TrimRight(strings.TrimRight(text, "0"), ".")
	}
	return &text
}

func (s *profitSum) text() *string {
	if s.unknown {
		return nil
	}
	return profitText(&s.sum, s.scale)
}

func profitAmounts(revenue, cost *profitSum) domain.ProfitAmounts {
	view := domain.ProfitAmounts{RevenueUSD: revenue.text(), CostUSD: cost.text()}
	if !revenue.unknown && !cost.unknown {
		view.ProfitUSD = profitText(new(big.Rat).Sub(&revenue.sum, &cost.sum), max(revenue.scale, cost.scale))
	}
	return view
}

// FR-BILL-036: 整组排除优先；两类排除金额不重复计入，不会改变成本。
func buildProfitReport(rules domain.ProfitRules, status string, start, end time.Time, costs map[string]*string, rows []profit.RevenueRow) domain.ProfitReport {
	report := domain.ProfitReport{Status: status, Days: []domain.ProfitDay{}, Groups: []domain.ProfitGroup{}}
	report.Window = domain.ConsumptionWindow{Start: start.Format(time.DateOnly), End: end.AddDate(0, 0, -1).Format(time.DateOnly), TimeZone: start.Location().String()}
	byDay := map[string]*profitSum{}
	for day := start; day.Before(end); day = day.AddDate(0, 0, 1) {
		key := day.Format(time.DateOnly)
		report.Days = append(report.Days, domain.ProfitDay{Day: key})
		byDay[key] = &profitSum{unknown: status != "ok"}
	}
	report.Window.Days = len(report.Days)
	totalRevenue := profitSum{unknown: status != "ok"}
	var totalCost, excludedGroup, excludedUser profitSum
	if status == "ok" {
		type group struct {
			view domain.ProfitGroup
			sum  profitSum
		}
		groups := map[string]*group{}
		whole := map[string]bool{}
		pairs := map[domain.ProfitGroupUser]bool{}
		for _, id := range rules.ExcludedGroupIDs {
			whole[id] = true
		}
		for _, pair := range rules.ExcludedUsers {
			pairs[pair] = true
		}
		ids := append([]string{}, rules.GroupIDs...)
		sort.Slice(ids, func(i, j int) bool {
			if len(ids[i]) != len(ids[j]) {
				return len(ids[i]) < len(ids[j])
			}
			return ids[i] < ids[j]
		})
		for _, id := range ids {
			groups[id] = &group{view: domain.ProfitGroup{GroupID: id, Excluded: whole[id]}}
		}
		for _, row := range rows {
			entry, day := groups[row.GroupID], byDay[row.Day]
			if entry == nil || day == nil {
				continue
			}
			if row.GroupName != "" {
				entry.view.GroupName = row.GroupName
			}
			switch {
			case whole[row.GroupID]:
				excludedGroup.add(row.Amount)
			case pairs[domain.ProfitGroupUser{GroupID: row.GroupID, UserID: row.UserID}]:
				excludedUser.add(row.Amount)
			default:
				entry.sum.add(row.Amount)
				day.add(row.Amount)
				totalRevenue.add(row.Amount)
			}
		}
		for _, id := range ids {
			entry := groups[id]
			entry.view.RevenueUSD = entry.sum.text()
			report.Groups = append(report.Groups, entry.view)
		}
		report.ExcludedByGroupUSD, report.ExcludedByUserUSD = excludedGroup.text(), excludedUser.text()
	}
	for i := range report.Days {
		day := &report.Days[i]
		var cost profitSum
		cost.add(costs[day.Day])
		totalCost.add(costs[day.Day])
		day.ProfitAmounts = profitAmounts(byDay[day.Day], &cost)
	}
	report.ProfitAmounts = profitAmounts(&totalRevenue, &totalCost)
	return report
}
