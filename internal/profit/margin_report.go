package profit

import (
	"math/big"
	"regexp"
	"sort"
	"strings"
	"time"

	"modelharbor/internal/domain"
	"modelharbor/internal/persistence"
)

// FR-BILL-044 / FR-BILL-048: BuildMarginReport 是 Margin Lens 的纯计算入口。
// 它把已归因的下游收入行与本地成本证据（请求实扣、探测实计、未知计数）
// 按当前已保存口径组装成完整报表；HTTP 实时读取与每日存档读取共用本函数，
// 保证存档日与实时日的金额、未知语义完全一致。
//
// 金额沿用 big.Rat 精确十进制，未知保持 nil（不补 0）；排除只影响收入。
func BuildMarginReport(status string, f persistence.ReportFilter, start time.Time, loc *time.Location, rules domain.ProfitRules,
	keys []domain.ProfitLedgerKey, ledger persistence.ProfitLedgerData, revenue RevenueResult) domain.ProfitMarginReport {
	loc = marginLocation(loc)
	end := start
	if s, err := time.ParseInLocation(time.DateOnly, f.End, loc); err == nil {
		end = s.AddDate(0, 0, 1)
	}
	report := domain.ProfitMarginReport{
		Status: status, Scope: rules, Keys: []domain.ProfitLedgerKey{}, Costs: ledger.Rows, Probes: ledger.Probes,
		Revenue: []domain.ProfitRevenueRow{}, Evidence: ledger.Evidence,
		// FR-BILL-048: archive 元数据始终存在；直接调用纯函数时按实时口径给出空集合。
		Archive: domain.ProfitArchiveMeta{Mode: "live", ArchivedDays: []string{}, LiveDays: []string{}, MissingDays: []string{}},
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

	labels := make(map[string]AccountLabel, len(revenue.Accounts))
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

	// FR-BILL-048: 既没有存档又超出实时回看范围的历史业务日没有任何可信事实，
	// 成本/收入/毛利全部保持未知（nil），不得把“没有存档”表现成 0 成本。
	if status == "not_archived" {
		return report
	}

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

	// FR-BILL-048: partial 表示部分业务日来自每日存档、其余业务日因不可用/未存档缺失；
	// 已到手的存档事实仍按当前口径给出确认金额。
	if status != "ok" && status != "partial" {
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
	var totalRevenue, excluded, excludedGroup, excludedUser marginSum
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
		report.Totals.AttributedRevenueUSD = marginTextOrNil(&totalRevenue)
		report.Totals.ConfirmedMarginUSD = costText(new(big.Rat).Sub(&totalRevenue.sum, totalCost))
	}
	report.Totals.ExcludedUSD = marginTextOrNil(&excluded)
	report.Totals.ExcludedByGroupUSD = marginTextOrNil(&excludedGroup)
	report.Totals.ExcludedByUserUSD = marginTextOrNil(&excludedUser)
	return report
}

func marginLocation(loc *time.Location) *time.Location {
	if loc == nil {
		return time.UTC
	}
	return loc
}

// FR-BILL-048: FreezeArchivedMarginReport 在封存前把每一笔归因收入按归档时刻的
// 分组/用户排除状态固化为行级 ScopeState。之后读取存档只使用这份固化状态，
// 当前或未来的统计口径修改不会改写已归档业务日的历史归类。
func FreezeArchivedMarginReport(report domain.ProfitMarginReport) domain.ProfitMarginReport {
	rules := report.Scope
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
	rows := make([]domain.ProfitRevenueRow, len(report.Revenue))
	copy(rows, report.Revenue)
	for i := range rows {
		row := &rows[i]
		switch {
		case !groupSet[row.GroupID] || whole[row.GroupID]:
			// 未计入或整组排除统一归为 excluded_group（两者都计入 excludedByGroup）。
			row.ScopeState = domain.ProfitScopeExcludedGroup
		case pairs[domain.ProfitGroupUser{GroupID: row.GroupID, UserID: row.UserID}]:
			row.ScopeState = domain.ProfitScopeExcludedUser
		default:
			row.ScopeState = domain.ProfitScopeIncluded
		}
	}
	report.Revenue = rows
	return report
}

func costText(v *big.Rat) *string {
	text := domain.CostText(v)
	return &text
}

func marginTextOrNil(s *marginSum) *string {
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

var profitMoney = regexp.MustCompile(`^[0-9]+(?:\.[0-9]+)?$`)

type marginSum struct {
	sum     big.Rat
	scale   int
	unknown bool
}

func (s *marginSum) add(text *string) {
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

func (s *marginSum) text() *string {
	if s.unknown {
		return nil
	}
	return profitText(&s.sum, s.scale)
}
