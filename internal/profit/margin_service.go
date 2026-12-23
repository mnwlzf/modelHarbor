package profit

import (
	"context"
	"fmt"
	"math/big"
	"sort"
	"strconv"
	"strings"
	"time"

	"modelharbor/internal/domain"
	"modelharbor/internal/persistence"
)

// FR-BILL-044 / FR-BILL-048: MarginService 组装 Margin Lens 报表。
//   - LiveMarginReport 始终按当前配置与当前统计口径实时计算（供今日/未存档日与后台封存使用）；
//   - MarginReport 是 /profit/margin 的读取入口：已封存的历史业务日只读每日存档
//     （不访问下游 usage_logs，也不依赖本地请求日志），未封存的业务日实时计算。
//     存档读取不再写入任何存档行，因此 GET 保持只读。
//
// 口径快照（DEC-043 修订）：封存时把分组/用户排除状态固化进每一笔收入行的
// ScopeState 与整份快照的 Totals；读取已封存日不再按当前口径重新分类或重算，
// 当前统计口径的后续修改只影响未封存的实时业务日。
type MarginService struct {
	Store *persistence.Store
	// Now / Loc 可在测试中注入；生产传入业务时钟。
	Now func() time.Time
	Loc *time.Location
}

// NewMarginService 构造报表服务；now 为空时退回系统 UTC 时钟，loc 为空退回 UTC。
func NewMarginService(store *persistence.Store, now func() time.Time, loc *time.Location) *MarginService {
	if now == nil {
		now = time.Now
	}
	if loc == nil {
		loc = time.UTC
	}
	return &MarginService{Store: store, Now: func() time.Time { return now().UTC() }, Loc: loc}
}

func (s *MarginService) now() time.Time {
	if s != nil && s.Now != nil {
		if t := s.Now(); !t.IsZero() {
			return t.UTC()
		}
	}
	return time.Now().UTC()
}

type marginState struct {
	settings domain.ProfitSettings
	cipher   string
	rules    domain.ProfitRules
	keys     []domain.ProfitLedgerKey
}

func (s *MarginService) loadState(ctx context.Context) (marginState, error) {
	var st marginState
	settings, cipher, err := s.Store.ProfitSettings(ctx)
	if err != nil {
		return st, err
	}
	rules, err := s.Store.ProfitRules(ctx)
	if err != nil {
		return st, err
	}
	keys, err := s.Store.ProfitDownstreamKeys(ctx)
	if err != nil {
		return st, err
	}
	st.settings, st.cipher, st.rules, st.keys = settings, cipher, rules, keys
	return st, nil
}

// LiveMarginReport 按当前数据源实时计算一个已规范化窗口的 Margin Lens 报表。
// 状态枚举沿用既有定义：unconfigured / scope_required / mapping_required /
// unavailable / ok；非 ok 状态仍返回本地成本证据，收入与毛利为 null。
func (s *MarginService) LiveMarginReport(ctx context.Context, f persistence.ReportFilter) (domain.ProfitMarginReport, error) {
	st, err := s.loadState(ctx)
	if err != nil {
		return domain.ProfitMarginReport{}, err
	}
	return s.liveFromState(ctx, f, st)
}

func (s *MarginService) liveFromState(ctx context.Context, f persistence.ReportFilter, st marginState) (domain.ProfitMarginReport, error) {
	loc := marginLocation(s.Loc)
	start, err := parseProfitDay(f.Start, loc)
	if err != nil {
		return domain.ProfitMarginReport{}, fmt.Errorf("%w: start 必须是业务时区的 YYYY-MM-DD", persistence.ErrReportInvalidRange)
	}
	endDay, err := parseProfitDay(f.End, loc)
	if err != nil {
		return domain.ProfitMarginReport{}, fmt.Errorf("%w: end 必须是业务时区的 YYYY-MM-DD", persistence.ErrReportInvalidRange)
	}
	endExclusive := endDay.AddDate(0, 0, 1)

	ledger, err := s.Store.ProfitMarginCosts(ctx, f, loc)
	if err != nil {
		return domain.ProfitMarginReport{}, err
	}
	status := "ok"
	result := RevenueResult{Rows: []domain.ProfitRevenueRow{}, Accounts: []AccountLabel{}}
	switch {
	case !st.settings.Configured:
		status = "unconfigured"
	case len(st.rules.GroupIDs) == 0:
		status = "scope_required"
	case len(st.rules.KeyAccounts) == 0:
		status = "mapping_required"
	default:
		status = "unavailable"
		if dsn, decryptErr := s.Store.OpenProfitDSN(st.cipher); decryptErr == nil {
			ids := make([]string, 0, len(st.rules.KeyAccounts))
			seen := map[string]bool{}
			for _, mapping := range st.rules.KeyAccounts {
				if !seen[mapping.AccountID] {
					ids = append(ids, mapping.AccountID)
					seen[mapping.AccountID] = true
				}
			}
			if loaded, loadErr := LoadMarginRevenue(ctx, dsn, start, endExclusive, loc, ids); loadErr == nil {
				result, status = loaded, "ok"
			}
		}
	}
	return BuildMarginReport(status, f, start, loc, st.rules, st.keys, ledger, result), nil
}

// MarginReport 读取 [start,end] 业务日窗口的 Margin Lens 报表。
//   - 已封存的业务日：只读本地 profit_daily_archives 快照（含封存时的口径固化状态），
//     不再访问下游或本地请求日志；
//   - 未封存且仍在实时查询范围内的业务日（含今日）：按当前配置与当前统计口径实时计算；
//   - 未封存且早于实时回看范围的业务日：记入 archive.missingDays，不补 0。
//
// 混合窗口按日各自口径汇总：存档日沿用封存时的分组/用户排除状态，实时日使用当前口径；
// 返回的 scope 始终是当前已保存口径（供前端草稿与实时行使用），历史行的口径由
// scopeState 固化，后续修改口径不会改变已归档业务日。
func (s *MarginService) MarginReport(ctx context.Context, startRaw, endRaw string) (domain.ProfitMarginReport, error) {
	loc := marginLocation(s.Loc)
	now := s.now()
	f, days, err := normalizeMarginRange(startRaw, endRaw, now, loc)
	if err != nil {
		return domain.ProfitMarginReport{}, err
	}
	lookbackStart := now.In(loc).AddDate(0, 0, -persistence.ReportLookbackDays).Format(time.DateOnly)

	st, err := s.loadState(ctx)
	if err != nil {
		return domain.ProfitMarginReport{}, err
	}
	archives, err := s.Store.ProfitArchives(ctx, f.Start, f.End)
	if err != nil {
		return domain.ProfitMarginReport{}, err
	}

	archivedDays, liveDays, missingDays := []string{}, []string{}, []string{}
	for _, day := range days {
		if _, ok := archives[day]; ok {
			archivedDays = append(archivedDays, day)
		} else if day >= lookbackStart {
			liveDays = append(liveDays, day)
		} else {
			missingDays = append(missingDays, day)
		}
	}

	// 未封存业务日只在实时回看范围内，因此 liveDays 至多是一段连续区间。
	liveStatus := ""
	var liveReport *domain.ProfitMarginReport
	if len(liveDays) > 0 {
		rf := persistence.ReportFilter{Start: liveDays[0], End: liveDays[len(liveDays)-1]}
		rep, err := s.liveFromState(ctx, rf, st)
		if err != nil {
			return domain.ProfitMarginReport{}, err
		}
		liveReport = &rep
		if rep.Status != "ok" {
			liveStatus = rep.Status
		}
	}

	// 窗口全部由未封存的实时日组成：原样返回实时报表，保持既有状态语义。
	if len(archivedDays) == 0 && len(missingDays) == 0 && liveReport != nil {
		liveReport.Archive = domain.ProfitArchiveMeta{
			Mode: "live", ArchivedDays: archivedDays, LiveDays: liveDays, MissingDays: missingDays, LiveStatus: liveStatus,
		}
		return *liveReport, nil
	}

	// 合并可用事实：成功的实时段（当前口径）与已封存日的快照（各自固化口径）。
	// 每份来源的 Totals 已在其自身口径下算好且按日可加；这里只做加法，
	// 不再用当前口径对历史行重新分类或重写 Key 归属。
	sources := make([]domain.ProfitMarginReport, 0, len(archivedDays)+1)
	if liveReport != nil && liveReport.Status == "ok" {
		sources = append(sources, *liveReport)
	}
	for _, day := range archivedDays {
		sources = append(sources, archives[day].Report)
	}

	status := "ok"
	if liveStatus != "" || len(missingDays) > 0 {
		switch {
		case len(sources) > 0:
			status = "partial"
		case liveStatus != "":
			status = liveStatus
		default:
			status = "not_archived"
		}
	}

	start, _ := parseProfitDay(f.Start, loc)
	var report domain.ProfitMarginReport
	if len(sources) == 0 {
		// 没有任何可用事实：金额合计全部保持 null，不把缺失/不可用当作 0。
		report = BuildMarginReport(status, f, start, loc, st.rules, st.keys,
			persistence.ProfitLedgerData{Rows: []domain.ProfitCostRow{}, Probes: domain.ProfitProbeCosts{ConfirmedUSD: "0", Sites: []domain.ProfitProbeSite{}}, Evidence: domain.ProfitEvidence{}},
			RevenueResult{Rows: []domain.ProfitRevenueRow{}, Accounts: []AccountLabel{}})
	} else {
		report = mergeMarginReports(status, f, start, loc, st.rules, sources)
	}

	mode := "live"
	switch {
	case len(archivedDays) == 0:
		mode = "live"
	case len(archivedDays) == len(days):
		mode = "archived"
	default:
		mode = "mixed"
	}
	meta := domain.ProfitArchiveMeta{
		Mode: mode, ArchivedDays: archivedDays, LiveDays: liveDays, MissingDays: missingDays, LiveStatus: liveStatus,
	}
	var latest time.Time
	for _, day := range archivedDays {
		if rec := archives[day]; rec.CapturedAt.After(latest) {
			latest = rec.CapturedAt
		}
	}
	if !latest.IsZero() {
		meta.CapturedAt = latest.UTC().Format(time.RFC3339Nano)
	}
	report.Archive = meta
	return report, nil
}

// RefreshArchivedCosts 用本地永久账本刷新最近 windowDays 天内已封存业务日的
// 成本/探测证据（迟到费用回写），口径、收入行与 Key 归属保持封存时状态不变。
func (s *MarginService) RefreshArchivedCosts(ctx context.Context, now time.Time, windowDays int) ([]string, error) {
	loc := marginLocation(s.Loc)
	return RefreshArchivedCosts(ctx, s.Store, now, loc, func(ctx context.Context, day string) (persistence.ProfitLedgerData, error) {
		return s.Store.ProfitMarginCosts(ctx, persistence.ReportFilter{Start: day, End: day}, loc)
	}, windowDays)
}

// mergeMarginReports 合并多份「已按各自口径算好」的单日/实时报表（FR-BILL-048）：
//   - 收入行与成本行按业务日直接拼接：存档行的 ScopeState / KeyID 与成本行原样保留，
//     实时行的 ScopeState 为空，由前端按当前口径（含草稿）判定；
//   - 探测金额（big.Rat）、站点与证据计数精确求和；Key 台账按 keyId 并集合并，账号标签并集；
//   - 各来源的 Totals 按字段精确相加；任一来源该字段为 null（未知）则结果保持 null。
//
// 返回的 Scope 是当前已保存口径，仅服务于前端草稿与未封存的实时行；历史行沿用固化状态。
func mergeMarginReports(status string, f persistence.ReportFilter, start time.Time, loc *time.Location, rules domain.ProfitRules, sources []domain.ProfitMarginReport) domain.ProfitMarginReport {
	loc = marginLocation(loc)
	end := start
	if s, err := time.ParseInLocation(time.DateOnly, f.End, loc); err == nil {
		end = s.AddDate(0, 0, 1)
	}
	report := domain.ProfitMarginReport{
		Status: status, Scope: normalizeMarginRules(rules), Keys: []domain.ProfitLedgerKey{}, Costs: []domain.ProfitCostRow{},
		Probes:  domain.ProfitProbeCosts{ConfirmedUSD: "0", Sites: []domain.ProfitProbeSite{}},
		Revenue: []domain.ProfitRevenueRow{},
		Archive: domain.ProfitArchiveMeta{Mode: "live", ArchivedDays: []string{}, LiveDays: []string{}, MissingDays: []string{}},
	}
	report.Window = domain.ConsumptionWindow{Start: start.Format(time.DateOnly), End: end.AddDate(0, 0, -1).Format(time.DateOnly), Days: marginDayCount(start, end), TimeZone: loc.String()}

	keyIndex := map[string]int{}
	addKey := func(k domain.ProfitLedgerKey) {
		if idx, ok := keyIndex[k.KeyID]; ok {
			existing := &report.Keys[idx]
			if existing.Name == "" {
				existing.Name = k.Name
			}
			if existing.Enabled == false && k.Enabled {
				existing.Enabled = true
			}
			seen := map[string]bool{}
			for _, acct := range existing.Accounts {
				seen[acct.AccountID] = true
			}
			for _, acct := range k.Accounts {
				if acct.AccountID == "" || seen[acct.AccountID] {
					continue
				}
				seen[acct.AccountID] = true
				existing.Accounts = append(existing.Accounts, acct)
			}
			return
		}
		accounts := make([]domain.ProfitLedgerAccount, 0, len(k.Accounts))
		seen := map[string]bool{}
		for _, acct := range k.Accounts {
			if acct.AccountID == "" || seen[acct.AccountID] {
				continue
			}
			seen[acct.AccountID] = true
			accounts = append(accounts, acct)
		}
		keyIndex[k.KeyID] = len(report.Keys)
		report.Keys = append(report.Keys, domain.ProfitLedgerKey{KeyID: k.KeyID, Name: k.Name, Enabled: k.Enabled, Accounts: accounts})
	}
	for _, src := range sources {
		for _, k := range src.Keys {
			addKey(k)
		}
	}
	sort.SliceStable(report.Keys, func(i, j int) bool { return lessDecimalID(report.Keys[i].KeyID, report.Keys[j].KeyID) })

	probeTotal := new(big.Rat)
	siteTotals := map[string]*big.Rat{}
	siteNames := map[string]string{}
	siteCounts := map[string]int{}
	var totals marginTotalsAccumulator
	for _, src := range sources {
		report.Costs = append(report.Costs, src.Costs...)
		report.Revenue = append(report.Revenue, src.Revenue...)

		ev := src.Evidence
		report.Evidence.RequestRows += ev.RequestRows
		report.Evidence.ConfirmedRows += ev.ConfirmedRows
		report.Evidence.PendingRows += ev.PendingRows
		report.Evidence.UnmatchableRows += ev.UnmatchableRows
		report.Evidence.OtherUnknownRows += ev.OtherUnknownRows
		report.Evidence.UnseededRows += ev.UnseededRows
		report.Evidence.NotApplicableRows += ev.NotApplicableRows
		report.Evidence.ProbeConfirmedRows += ev.ProbeConfirmedRows
		report.Evidence.ProbeUnpricedRows += ev.ProbeUnpricedRows

		if v, ok := new(big.Rat).SetString(strings.TrimSpace(src.Probes.ConfirmedUSD)); ok {
			probeTotal.Add(probeTotal, v)
		}
		report.Probes.ConfirmedCount += src.Probes.ConfirmedCount
		report.Probes.UnpricedCount += src.Probes.UnpricedCount
		for _, site := range src.Probes.Sites {
			if siteNames[site.SiteID] == "" {
				siteNames[site.SiteID] = site.SiteName
			}
			siteCounts[site.SiteID] += site.Count
			total := siteTotals[site.SiteID]
			if total == nil {
				total = new(big.Rat)
				siteTotals[site.SiteID] = total
			}
			if v, ok := new(big.Rat).SetString(strings.TrimSpace(site.ConfirmedUSD)); ok {
				total.Add(total, v)
			}
		}
		totals.add(src.Totals)
	}

	report.Probes.ConfirmedUSD = domain.CostText(probeTotal)
	siteIDs := make([]string, 0, len(siteTotals))
	for id := range siteTotals {
		siteIDs = append(siteIDs, id)
	}
	sort.Slice(siteIDs, func(i, j int) bool { return profitLessID(siteIDs[i], siteIDs[j]) })
	for _, id := range siteIDs {
		total := siteTotals[id]
		if total == nil || (total.Sign() == 0 && siteNames[id] == "" && siteCounts[id] == 0) {
			continue
		}
		report.Probes.Sites = append(report.Probes.Sites, domain.ProfitProbeSite{
			SiteID: id, SiteName: siteNames[id], ConfirmedUSD: domain.CostText(total), Count: siteCounts[id],
		})
	}
	report.Totals = totals.value()
	if report.Keys == nil {
		report.Keys = []domain.ProfitLedgerKey{}
	}
	if report.Costs == nil {
		report.Costs = []domain.ProfitCostRow{}
	}
	if report.Revenue == nil {
		report.Revenue = []domain.ProfitRevenueRow{}
	}
	if report.Probes.Sites == nil {
		report.Probes.Sites = []domain.ProfitProbeSite{}
	}
	return report
}

func normalizeMarginRules(r domain.ProfitRules) domain.ProfitRules {
	if r.GroupIDs == nil {
		r.GroupIDs = []string{}
	}
	if r.ExcludedGroupIDs == nil {
		r.ExcludedGroupIDs = []string{}
	}
	if r.ExcludedUsers == nil {
		r.ExcludedUsers = []domain.ProfitGroupUser{}
	}
	if r.KeyAccounts == nil {
		r.KeyAccounts = []domain.ProfitKeyAccount{}
	}
	return r
}

// marginTotalField 是可空十进制合计：只有每个来源都给出合法金额时才输出数值，
// 任一来源为 null（未知/不可用）则结果保持 nil，不补 0。
type marginTotalField struct {
	sum     big.Rat
	seen    bool
	unknown bool
}

func (f *marginTotalField) add(text *string) {
	f.seen = true
	if text == nil {
		f.unknown = true
		return
	}
	v, ok := new(big.Rat).SetString(strings.TrimSpace(*text))
	if !ok {
		f.unknown = true
		return
	}
	f.sum.Add(&f.sum, v)
}

func (f *marginTotalField) text() *string {
	if !f.seen || f.unknown {
		return nil
	}
	return costText(&f.sum)
}

type marginTotalsAccumulator struct {
	attributed, excluded, excludedGroup, excludedUser, requestCost, probeCost, totalCost, margin marginTotalField
}

func (a *marginTotalsAccumulator) add(t domain.ProfitMarginTotals) {
	a.attributed.add(t.AttributedRevenueUSD)
	a.excluded.add(t.ExcludedUSD)
	a.excludedGroup.add(t.ExcludedByGroupUSD)
	a.excludedUser.add(t.ExcludedByUserUSD)
	a.requestCost.add(t.RequestConfirmedCostUSD)
	a.probeCost.add(t.ProbeConfirmedCostUSD)
	a.totalCost.add(t.ConfirmedCostUSD)
	a.margin.add(t.ConfirmedMarginUSD)
}

func (a *marginTotalsAccumulator) value() domain.ProfitMarginTotals {
	return domain.ProfitMarginTotals{
		AttributedRevenueUSD:    a.attributed.text(),
		ExcludedUSD:             a.excluded.text(),
		ExcludedByGroupUSD:      a.excludedGroup.text(),
		ExcludedByUserUSD:       a.excludedUser.text(),
		RequestConfirmedCostUSD: a.requestCost.text(),
		ProbeConfirmedCostUSD:   a.probeCost.text(),
		ConfirmedCostUSD:        a.totalCost.text(),
		ConfirmedMarginUSD:      a.margin.text(),
	}
}

func profitLessID(a, b string) bool {
	ai, aerr := strconv.ParseInt(a, 10, 64)
	bi, berr := strconv.ParseInt(b, 10, 64)
	if aerr == nil && berr == nil {
		return ai < bi
	}
	return a < b
}

// normalizeMarginRange 规范化盈亏分析窗口：业务日 YYYY-MM-DD、start<=end<=业务今日、
// 跨度不超过 31 天。与通用报表不同，起点不限制在最近 30 天：更早的日期可以读取
// 每日存档（未存档则返回 status=not_archived，不伪造 0）。
func normalizeMarginRange(startRaw, endRaw string, now time.Time, loc *time.Location) (persistence.ReportFilter, []string, error) {
	today := now.In(loc).Format(time.DateOnly)
	startRaw = strings.TrimSpace(startRaw)
	endRaw = strings.TrimSpace(endRaw)
	if startRaw == "" {
		startRaw = today
	}
	if endRaw == "" {
		endRaw = startRaw
	}
	start, err := parseProfitDay(startRaw, loc)
	if err != nil {
		return persistence.ReportFilter{}, nil, fmt.Errorf("%w: start 必须是业务时区的 YYYY-MM-DD", persistence.ErrReportInvalidRange)
	}
	end, err := parseProfitDay(endRaw, loc)
	if err != nil {
		return persistence.ReportFilter{}, nil, fmt.Errorf("%w: end 必须是业务时区的 YYYY-MM-DD", persistence.ErrReportInvalidRange)
	}
	if start.After(end) {
		return persistence.ReportFilter{}, nil, fmt.Errorf("%w: start 不能晚于 end", persistence.ErrReportInvalidRange)
	}
	todayDate, _ := parseProfitDay(today, loc)
	if end.After(todayDate) {
		return persistence.ReportFilter{}, nil, fmt.Errorf("%w: end 不能晚于业务今日", persistence.ErrReportInvalidRange)
	}
	days := make([]string, 0, persistence.ReportMaxWindowDays)
	for d := start; !d.After(end); d = d.AddDate(0, 0, 1) {
		days = append(days, d.Format(time.DateOnly))
		if len(days) > persistence.ReportMaxWindowDays {
			return persistence.ReportFilter{}, nil, fmt.Errorf("%w: 窗口不能超过 %d 天", persistence.ErrReportInvalidRange, persistence.ReportMaxWindowDays)
		}
	}
	return persistence.ReportFilter{Start: start.Format(time.DateOnly), End: end.Format(time.DateOnly)}, days, nil
}

func parseProfitDay(raw string, loc *time.Location) (time.Time, error) {
	t, err := time.ParseInLocation(time.DateOnly, raw, loc)
	if err != nil {
		return time.Time{}, err
	}
	if t.Format(time.DateOnly) != raw {
		return time.Time{}, fmt.Errorf("non-canonical day %q", raw)
	}
	return t, nil
}
