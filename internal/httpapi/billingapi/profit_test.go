package billingapi

import (
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"strconv"
	"strings"
	"testing"
	"time"

	"modelharbor/internal/domain"
	"modelharbor/internal/persistence"
	"modelharbor/internal/profit"
	"modelharbor/internal/secure"
)

func TestProfitExclusionsAndExactArithmetic(t *testing.T) {
	start := time.Date(2026, 12, 1, 0, 0, 0, 0, time.UTC)
	day := start.Format(time.DateOnly)
	text := func(s string) *string { return &s }
	rules := domain.ProfitRules{
		GroupIDs: []string{"1", "2"}, ExcludedGroupIDs: []string{"1"},
		ExcludedUsers: []domain.ProfitGroupUser{{GroupID: "1", UserID: "7"}, {GroupID: "2", UserID: "8"}},
	}
	rows := []profit.RevenueRow{
		{Day: day, GroupID: "1", UserID: "7", Amount: text("4.10")},
		{Day: day, GroupID: "2", UserID: "7", Amount: text("0.30000000000000000001")},
		{Day: day, GroupID: "2", UserID: "8", Amount: text("1.25")},
		{Day: day, GroupID: "3", UserID: "7", Amount: nil},
	}
	costs := map[string]*string{day: text("0.1")}
	got := buildProfitReport(rules, "ok", start, start.AddDate(0, 0, 1), costs, rows)
	assertMoney(t, got.RevenueUSD, "0.30000000000000000001")
	assertMoney(t, got.ExcludedByGroupUSD, "4.1")
	assertMoney(t, got.ExcludedByUserUSD, "1.25")
	assertMoney(t, got.ProfitUSD, "0.20000000000000000001")
	if len(got.Groups) != 2 || !got.Groups[0].Excluded || got.Groups[1].Excluded {
		t.Fatalf("groups: %+v", got.Groups)
	}
	rows[1].Amount = nil
	got = buildProfitReport(rules, "ok", start, start.AddDate(0, 0, 1), costs, rows)
	if got.RevenueUSD != nil || got.ProfitUSD != nil || got.Groups[1].RevenueUSD != nil {
		t.Fatal("unknown revenue was replaced by zero")
	}
	assertMoney(t, got.CostUSD, "0.1")
}

func TestProfitUnconfiguredCostAndSettings(t *testing.T) {
	f := newAPIFixture(t)
	vault, err := secure.Open(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	f.store.SetVault(vault)
	for _, id := range []int64{f.matchedReqID, f.pendingReqID} {
		f.exec(`INSERT INTO proxy_attempts(request_id,sequence,status,data) VALUES(?,1,'succeeded','{"upstreamSent":true}')`, id)
	}
	mux := f.mount(true)
	decode := func(rec *httptest.ResponseRecorder, dst any) {
		t.Helper()
		if rec.Code != 200 {
			t.Fatalf("status %d: %s", rec.Code, rec.Body)
		}
		if err := json.Unmarshal(rec.Body.Bytes(), dst); err != nil {
			t.Fatal(err)
		}
	}
	const path = "/api/v1/admin/profit"
	var report domain.ProfitReport
	decode(f.do(mux, "GET", path+"?start="+f.yesterday+"&end="+f.today, ""), &report)
	if report.Status != "unconfigured" || report.RevenueUSD != nil || report.ProfitUSD != nil || report.CostUSD != nil || len(report.Days) != 2 || report.Days[1].CostUSD != nil {
		t.Fatalf("unconfigured/unknown contract: %+v", report)
	}
	assertMoney(t, report.Days[0].CostUSD, "0.0102")
	// A sent attempt waiting for seeding makes an otherwise known day incomplete.
	id := f.exec(`INSERT INTO proxy_requests(started_at,status,data) VALUES(?,'succeeded','{}')`, f.matchedQueuedAt.UTC().Format(time.RFC3339Nano))
	f.exec(`INSERT INTO proxy_attempts(request_id,sequence,status,data) VALUES(?,1,'succeeded','{"upstreamSent":true}')`, id)
	decode(f.do(mux, "GET", path+"?start="+f.yesterday+"&end="+f.yesterday, ""), &report)
	if report.CostUSD != nil {
		t.Fatal("unseeded attempt omitted from completeness check")
	}

	var settings domain.ProfitSettings
	decode(f.do(mux, "GET", path+"/settings", ""), &settings)
	if settings.Configured || settings.Connection != nil {
		t.Fatalf("empty settings: %+v", settings)
	}
	// FR-BILL-045: 系统设置只写数据库连接；旧的混写规则请求被明确拒绝。
	if mixed := f.do(mux, "PUT", path+"/settings", `{"connection":{"host":"127.0.0.1","database":"sub2api","username":"read"},"excludedGroupIds":["2"]}`); mixed.Code != http.StatusBadRequest {
		t.Fatalf("rules must not be saved through settings: %d %s", mixed.Code, mixed.Body)
	}
	put := f.do(mux, "PUT", path+"/settings", `{"connection":{"host":"127.0.0.1","database":"sub2api","username":"read","password":"example-secret"}}`)
	if strings.Contains(put.Body.String(), "example-secret") {
		t.Fatal("password exposed in response")
	}
	decode(put, &settings)
	if !settings.Configured || settings.Connection == nil || settings.Connection.Host != "127.0.0.1" ||
		settings.Connection.Port != 5432 || settings.Connection.Database != "sub2api" ||
		settings.Connection.Username != "read" || settings.Connection.SSLMode != "verify-full" ||
		settings.Connection.ConnectTimeoutSeconds != 5 || !settings.Connection.PasswordSet {
		t.Fatalf("saved: %+v", settings)
	}
	if got := f.do(mux, "GET", path+"/settings", ""); strings.Contains(got.Body.String(), "example-secret") {
		t.Fatal("password exposed by settings read")
	}
	var stored string
	if err := f.raw.QueryRow(`SELECT value FROM gateway_settings WHERE name='profit.dsn'`).Scan(&stored); err != nil || stored == "" || strings.Contains(stored, "example-secret") {
		t.Fatal("DSN not encrypted")
	}
	decode(f.do(mux, "GET", path, ""), &report)
	if report.Status != "scope_required" {
		t.Fatalf("status = %q", report.Status)
	}
	var scope domain.ProfitRules
	putScope := f.do(mux, "PUT", path+"/scope", `{"groupIds":["2"],"excludedGroupIds":["02","2"],"excludedUsers":[{"groupId":"2","userId":"9007199254740993"}],"keyAccounts":[{"keyId":"1","accountId":"31752"},{"keyId":"2","accountId":"31751"}]}`)
	decode(putScope, &scope)
	if len(scope.GroupIDs) != 1 || scope.GroupIDs[0] != "2" || len(scope.ExcludedGroupIDs) != 1 || scope.ExcludedGroupIDs[0] != "2" ||
		len(scope.ExcludedUsers) != 1 || scope.ExcludedUsers[0].UserID != "9007199254740993" || len(scope.KeyAccounts) != 2 {
		t.Fatalf("saved scope: %+v", scope)
	}
	// 一个下游承接账号不能同时映射到两条 Key，避免重复归因。
	if bad := f.do(mux, "PUT", path+"/scope", `{"groupIds":["2"],"keyAccounts":[{"keyId":"1","accountId":"31752"},{"keyId":"2","accountId":"31752"}]}`); bad.Code != http.StatusBadRequest {
		t.Fatalf("duplicate account mapping accepted: %d %s", bad.Code, bad.Body)
	}
	// Editing key fields without a password keeps the saved password.
	decode(f.do(mux, "PUT", path+"/settings", `{"connection":{"host":"db.example","port":5433,"database":"sub2api","username":"read","sslMode":"require","connectTimeoutSeconds":3}}`), &settings)
	if settings.Connection == nil || settings.Connection.Host != "db.example" || settings.Connection.Port != 5433 ||
		settings.Connection.SSLMode != "require" || settings.Connection.ConnectTimeoutSeconds != 3 ||
		!settings.Connection.PasswordSet || strings.Contains(settings.Connection.Host, "example-secret") {
		t.Fatalf("connection edit: %+v", settings)
	}
	_, cipher, err := f.store.ProfitSettings(t.Context())
	if err != nil {
		t.Fatal(err)
	}
	dsn, err := f.store.OpenProfitDSN(cipher)
	if err != nil {
		t.Fatal(err)
	}
	parts, ok := profit.ConnectionPartsFromDSN(dsn)
	if !ok || parts.Password != "example-secret" || parts.Host != "db.example" || parts.Port != 5433 {
		t.Fatalf("password was not retained: %+v", parts)
	}
	if bad := f.do(mux, "PUT", path+"/settings", `{"connection":{"host":"db.example","port":0,"database":"sub2api","username":"read"}}`); bad.Code != 400 {
		t.Fatalf("invalid connection was saved: %d %s", bad.Code, bad.Body)
	}
	// The legacy raw DSN remains accepted for existing scripts and old clients.
	decode(f.do(mux, "PUT", path+"/settings", `{"dsn":"postgres://read:example-secret@127.0.0.1/sub2api"}`), &settings)
	if !settings.Configured || settings.Connection == nil || settings.Connection.PasswordSet != true {
		t.Fatalf("legacy DSN not accepted: %+v", settings)
	}
	decode(f.do(mux, "PUT", path+"/settings", `{"dsn":""}`), &settings)
	if settings.Configured {
		t.Fatal("clear did not remove configuration")
	}
	decode(f.do(mux, "PUT", path+"/settings", `{"connection":{"host":"db.example","database":"sub2api","username":"read","password":"again"}}`), &settings)
	if !settings.Configured || settings.Connection == nil {
		t.Fatal("structured connection was not restored")
	}
	// 保存连接不影响统计口径。
	var afterScope domain.ProfitRules
	decode(f.do(mux, "GET", path+"/scope", ""), &afterScope)
	if len(afterScope.GroupIDs) != 1 || len(afterScope.KeyAccounts) != 2 || len(afterScope.ExcludedUsers) != 1 {
		t.Fatalf("saving connection changed scope: %+v", afterScope)
	}
	decode(f.do(mux, "PUT", path+"/settings", `{"clearConnection":true}`), &settings)
	if settings.Configured || settings.Connection != nil {
		t.Fatalf("clearConnection did not remove configuration: %+v", settings)
	}
}

func assertMoney(t *testing.T, got *string, want string) {
	t.Helper()
	if got == nil {
		t.Fatalf("got null, want %s", want)
	}
	if *got != want {
		t.Fatalf("got %s, want %s", *got, want)
	}
}

// FR-BILL-044: 已确认毛利 = 归因实收 −（请求实扣 + 实计探测）；未知成本单列，
// 不进入金额也不把已确认部分抹成未知；排除只影响收入，不减少成本。
func TestProfitMarginConfirmedArithmeticAndEvidence(t *testing.T) {
	loc := time.FixedZone("CST", 8*3600)
	start := time.Date(2026, 12, 21, 0, 0, 0, 0, loc)
	day := start.Format(time.DateOnly)
	text := func(s string) *string { return &s }
	rules := domain.ProfitRules{
		GroupIDs: []string{"12", "52"}, ExcludedGroupIDs: []string{"52"},
		ExcludedUsers: []domain.ProfitGroupUser{{GroupID: "12", UserID: "8"}},
		KeyAccounts:   []domain.ProfitKeyAccount{{KeyID: "1", AccountID: "31752"}, {KeyID: "2", AccountID: "31751"}},
	}
	keys := []domain.ProfitLedgerKey{{KeyID: "1", Name: "openai-0.14", Enabled: true}, {KeyID: "2", Name: "deepseek-0.1", Enabled: true}}
	ledger := persistence.ProfitLedgerData{
		Rows: []domain.ProfitCostRow{
			{Day: day, KeyID: "1", Model: "gpt-6.2-sol", SiteID: "3", SiteName: "star", AccountID: "3", AccountName: "star-lc", Status: domain.ProfitCostConfirmed, ConfirmedUSD: text("0.12"), Count: 3},
			{Day: day, KeyID: "2", Model: "deepseek-v4.1-flash", SiteID: "1", SiteName: "agent2api", AccountID: "1", AccountName: "agent2api", Status: domain.ProfitCostConfirmed, ConfirmedUSD: text("0.30"), Count: 5},
			{Day: day, KeyID: "1", Model: "gpt-6.2-sol", SiteID: "3", SiteName: "star", AccountID: "3", AccountName: "star-lc", Status: domain.ProfitCostPending, Count: 2},
			{Day: day, KeyID: "1", Model: "gpt-6.2-sol", SiteID: "3", SiteName: "star", AccountID: "3", AccountName: "star-lc", Status: domain.ProfitCostUnmatchable, Count: 1},
			{Day: day, KeyID: "1", Model: "gpt-6.2-sol", SiteID: "3", SiteName: "star", AccountID: "3", AccountName: "star-lc", Status: domain.ProfitCostNotApplicable, Count: 1},
		},
		Probes: domain.ProfitProbeCosts{ConfirmedUSD: "0.05", ConfirmedCount: 2, UnpricedCount: 1,
			Sites: []domain.ProfitProbeSite{{SiteID: "1", SiteName: "agent2api", ConfirmedUSD: "0.05", Count: 2}}},
		Evidence: domain.ProfitEvidence{ConfirmedRows: 2, PendingRows: 2, UnmatchableRows: 1, NotApplicableRows: 1, ProbeConfirmedRows: 2, ProbeUnpricedRows: 1},
	}
	revenue := profit.RevenueResult{
		Rows: []domain.ProfitRevenueRow{
			{Day: day, AccountID: "31752", AccountName: "openai-0.14", GroupID: "12", GroupName: "稳定分组", UserID: "7", Model: "gpt-6.2-sol", Requests: 2, AmountUSD: text("0.30")},
			{Day: day, AccountID: "31752", AccountName: "openai-0.14", GroupID: "12", GroupName: "稳定分组", UserID: "8", Model: "gpt-6.2-sol", Requests: 1, AmountUSD: text("1.25")},
			{Day: day, AccountID: "31751", AccountName: "ds-0.1", GroupID: "12", GroupName: "稳定分组", UserID: "7", Model: "deepseek-v4.1-flash", Requests: 4, AmountUSD: text("0.50")},
			{Day: day, AccountID: "31751", AccountName: "ds-0.1", GroupID: "52", GroupName: "学生专享", UserID: "7", Model: "deepseek-v4.1-flash", Requests: 1, AmountUSD: text("4.10")},
			{Day: day, AccountID: "31751", AccountName: "ds-0.1", GroupID: "99", GroupName: "未计入分组", UserID: "7", Model: "deepseek-v4.1-flash", Requests: 1, AmountUSD: text("9")},
		},
		Accounts: []profit.AccountLabel{{ID: "31751", Name: "ds-0.1", Platform: "deepseek", Status: "active"}, {ID: "31752", Name: "openai-0.14", Platform: "openai", Status: "active"}},
	}
	f := persistence.ReportFilter{Start: day, End: day}
	got := profit.BuildMarginReport("ok", f, start, loc, rules, keys, ledger, revenue)
	if got.Status != "ok" || got.Window.Days != 1 || got.Window.TimeZone != "CST" || len(got.Revenue) != 5 {
		t.Fatalf("report shape: %+v", got.Window)
	}
	if len(got.Keys) != 2 || len(got.Keys[0].Accounts) != 1 || got.Keys[0].Accounts[0].AccountName != "openai-0.14" {
		t.Fatalf("key mappings: %+v", got.Keys)
	}
	for _, row := range got.Revenue {
		if row.KeyID == "" {
			t.Fatalf("revenue row lost key attribution: %+v", row)
		}
	}
	assertMoney(t, got.Totals.AttributedRevenueUSD, "0.8")
	assertMoney(t, got.Totals.ExcludedByGroupUSD, "13.1")
	assertMoney(t, got.Totals.ExcludedByUserUSD, "1.25")
	assertMoney(t, got.Totals.ExcludedUSD, "14.35")
	assertMoney(t, got.Totals.RequestConfirmedCostUSD, "0.42")
	assertMoney(t, got.Totals.ProbeConfirmedCostUSD, "0.05")
	assertMoney(t, got.Totals.ConfirmedCostUSD, "0.47")
	assertMoney(t, got.Totals.ConfirmedMarginUSD, "0.33")
	if got.Evidence.UnknownRows() != 4 || got.Evidence.ConfirmedRows != 2 {
		t.Fatalf("evidence: %+v", got.Evidence)
	}

	// 未知成本不影响已确认部分的金额，但证据计数必须保留。
	ledger.Rows = append(ledger.Rows, domain.ProfitCostRow{Day: day, KeyID: "1", Model: "gpt-6.2-sol", Status: domain.ProfitCostUnseeded, Count: 1})
	ledger.Evidence.UnseededRows = 1
	got = profit.BuildMarginReport("ok", f, start, loc, rules, keys, ledger, revenue)
	assertMoney(t, got.Totals.ConfirmedMarginUSD, "0.33")
	if got.Evidence.UnknownRows() != 5 {
		t.Fatalf("unseeded unknown lost: %+v", got.Evidence)
	}

	// 只有包含在口径内且有未知收入的用户会让收入/毛利保持未知；成本仍已知。
	revenue.Rows = append(revenue.Rows, domain.ProfitRevenueRow{Day: day, AccountID: "31752", GroupID: "12", UserID: "9", Model: "gpt-6.2-sol", Requests: 2, AmountUSD: nil})
	got = profit.BuildMarginReport("ok", f, start, loc, rules, keys, ledger, revenue)
	if got.Totals.AttributedRevenueUSD != nil || got.Totals.ConfirmedMarginUSD != nil {
		t.Fatalf("unknown revenue was replaced: %+v", got.Totals)
	}
	assertMoney(t, got.Totals.ConfirmedCostUSD, "0.47")

	// 被整组排除的未知收入只让排除金额未知，不影响已计入收入。
	revenue.Rows = revenue.Rows[:len(revenue.Rows)-1]
	revenue.Rows = append(revenue.Rows, domain.ProfitRevenueRow{Day: day, AccountID: "31751", GroupID: "52", UserID: "9", Model: "deepseek-v4.1-flash", Requests: 1, AmountUSD: nil})
	got = profit.BuildMarginReport("ok", f, start, loc, rules, keys, ledger, revenue)
	assertMoney(t, got.Totals.AttributedRevenueUSD, "0.8")
	assertMoney(t, got.Totals.ConfirmedMarginUSD, "0.33")
	if got.Totals.ExcludedByGroupUSD != nil || got.Totals.ExcludedUSD != nil {
		t.Fatalf("unknown excluded revenue was replaced: %+v", got.Totals)
	}
	assertMoney(t, got.Totals.ExcludedByUserUSD, "1.25")
}

func TestProfitMarginEndpointStatuses(t *testing.T) {
	f := newAPIFixture(t)
	vault, err := secure.Open(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	f.store.SetVault(vault)
	for _, id := range []int64{f.matchedReqID, f.pendingReqID} {
		f.exec(`INSERT INTO proxy_attempts(request_id,sequence,status,data) VALUES(?,1,'succeeded','{"upstreamSent":true}')`, id)
	}
	mux := f.mount(true)
	path := "/api/v1/admin/profit/margin?start=" + f.yesterday + "&end=" + f.yesterday
	load := func() domain.ProfitMarginReport {
		t.Helper()
		rec := f.do(mux, "GET", path, "")
		if rec.Code != 200 {
			t.Fatalf("margin status %d: %s", rec.Code, rec.Body)
		}
		var out domain.ProfitMarginReport
		if err := json.Unmarshal(rec.Body.Bytes(), &out); err != nil {
			t.Fatal(err)
		}
		return out
	}
	got := load()
	if got.Status != "unconfigured" || got.Totals.AttributedRevenueUSD != nil || got.Totals.ConfirmedMarginUSD != nil {
		t.Fatalf("unconfigured margin: %+v", got)
	}
	assertMoney(t, got.Totals.RequestConfirmedCostUSD, "0.0002")
	assertMoney(t, got.Totals.ProbeConfirmedCostUSD, "0.01")
	assertMoney(t, got.Totals.ConfirmedCostUSD, "0.0102")
	if len(got.Costs) == 0 || got.Revenue == nil || len(got.Revenue) != 0 {
		t.Fatalf("array contract: %+v", got)
	}
	// 设置连接后仍缺口径；配置口径但未映射 Key 需要承接关系。
	if rec := f.do(mux, "PUT", "/api/v1/admin/profit/settings", `{"connection":{"host":"127.0.0.1","database":"sub2api","username":"read","password":"secret"}}`); rec.Code != 200 {
		t.Fatalf("save connection: %d %s", rec.Code, rec.Body)
	}
	if got = load(); got.Status != "scope_required" {
		t.Fatalf("status after connection = %q", got.Status)
	}
	if rec := f.do(mux, "PUT", "/api/v1/admin/profit/scope", `{"groupIds":["12"]}`); rec.Code != 200 {
		t.Fatalf("save scope: %d %s", rec.Code, rec.Body)
	}
	if got = load(); got.Status != "mapping_required" || got.Scope.GroupIDs[0] != "12" {
		t.Fatalf("status after scope = %q %+v", got.Status, got.Scope)
	}
}

// FR-BILL-048: /profit/margin 对已封存业务日只读本地每日存档（即使超过实时 30 天回看、
// 没有任何下游连接与本地日志行）；未存档的旧业务日返回 200 + not_archived，不伪造零；
// GET 不写存档。未来日期仍 400 invalid_range。
func TestProfitMarginArchivedDayHTTP(t *testing.T) {
	f := newAPIFixture(t)
	vault, err := secure.Open(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	f.store.SetVault(vault)
	mux := f.mount(true)

	rules := domain.ProfitRules{
		GroupIDs: []string{"12"}, ExcludedGroupIDs: []string{}, ExcludedUsers: []domain.ProfitGroupUser{},
		KeyAccounts: []domain.ProfitKeyAccount{{KeyID: strconv.FormatInt(f.keyID, 10), AccountID: "31752"}},
	}
	if err := f.store.PutProfitRules(t.Context(), rules); err != nil {
		t.Fatal(err)
	}
	todayDate, _ := time.ParseInLocation(time.DateOnly, f.today, f.loc)
	oldDay := todayDate.AddDate(0, 0, -45).Format(time.DateOnly)
	text := func(s string) *string { return &s }
	archived := domain.ProfitMarginReport{
		Status: "ok",
		Window: domain.ConsumptionWindow{Start: oldDay, End: oldDay, Days: 1, TimeZone: f.loc.String()},
		Scope:  rules,
		Keys: []domain.ProfitLedgerKey{{KeyID: strconv.FormatInt(f.keyID, 10), Name: "demo-key", Enabled: true, Accounts: []domain.ProfitLedgerAccount{{
			AccountID: "31752", AccountName: "acct", Platform: "openai", Status: "active",
		}}}},
		Costs: []domain.ProfitCostRow{{Day: oldDay, KeyID: strconv.FormatInt(f.keyID, 10), Model: "model-a", SiteID: "1", SiteName: "site-1",
			Status: domain.ProfitCostConfirmed, ConfirmedUSD: text("0.25"), Count: 1}},
		Probes:   domain.ProfitProbeCosts{ConfirmedUSD: "0.1", ConfirmedCount: 1, UnpricedCount: 0, Sites: []domain.ProfitProbeSite{{SiteID: "1", SiteName: "site-1", ConfirmedUSD: "0.1", Count: 1}}},
		Revenue:  []domain.ProfitRevenueRow{{Day: oldDay, KeyID: strconv.FormatInt(f.keyID, 10), AccountID: "31752", AccountName: "acct", GroupID: "12", GroupName: "g", UserID: "5", Model: "model-a", Requests: 2, AmountUSD: text("1.5")}},
		Evidence: domain.ProfitEvidence{RequestRows: 1, ConfirmedRows: 1, ProbeConfirmedRows: 1},
	}
	oldDate, _ := time.ParseInLocation(time.DateOnly, oldDay, f.loc)
	archived = profit.BuildMarginReport("ok", persistence.ReportFilter{Start: oldDay, End: oldDay}, oldDate, f.loc, rules, archived.Keys,
		persistence.ProfitLedgerData{Rows: archived.Costs, Probes: archived.Probes, Evidence: archived.Evidence},
		profit.RevenueResult{Rows: archived.Revenue, Accounts: []profit.AccountLabel{{ID: "31752", Name: "acct", Platform: "openai", Status: "active"}}})
	archived = profit.FreezeArchivedMarginReport(archived)
	if inserted, err := f.store.PutProfitArchiveIfAbsent(t.Context(), persistence.ProfitArchiveRecord{
		Day: oldDay, TimeZone: f.loc.String(), CapturedAt: f.now.Add(-40 * 24 * time.Hour), Report: archived,
	}); err != nil || !inserted {
		t.Fatalf("put archive: %v %v", inserted, err)
	}

	load := func(day string) domain.ProfitMarginReport {
		t.Helper()
		rec := f.do(mux, "GET", "/api/v1/admin/profit/margin?start="+day+"&end="+day, "")
		if rec.Code != http.StatusOK {
			t.Fatalf("margin %s: %d %s", day, rec.Code, rec.Body)
		}
		var out domain.ProfitMarginReport
		if err := json.Unmarshal(rec.Body.Bytes(), &out); err != nil {
			t.Fatal(err)
		}
		return out
	}
	got := load(oldDay)
	if got.Status != "ok" || got.Archive.Mode != "archived" || len(got.Archive.ArchivedDays) != 1 || got.Archive.ArchivedDays[0] != oldDay {
		t.Fatalf("archived day response: %+v", got)
	}
	assertMoney(t, got.Totals.AttributedRevenueUSD, "1.5")
	assertMoney(t, got.Totals.RequestConfirmedCostUSD, "0.25")
	assertMoney(t, got.Totals.ProbeConfirmedCostUSD, "0.1")
	assertMoney(t, got.Totals.ConfirmedCostUSD, "0.35")
	assertMoney(t, got.Totals.ConfirmedMarginUSD, "1.15")
	if got.Archive.CapturedAt == "" || len(got.Revenue) != 1 || len(got.Costs) != 1 {
		t.Fatalf("archived facts lost: %+v", got.Archive)
	}
	// 归档之后修改当前分组/用户排除口径，不得改写已存档日的金额与固化归类；
	// 返回的 scope 仍是当前已保存口径（供实时日与草稿使用）。
	keyID := strconv.FormatInt(f.keyID, 10)
	scopeBody := `{"groupIds":["12"],"excludedUsers":[{"groupId":"12","userId":"5"}],"keyAccounts":[{"keyId":"` + keyID + `","accountId":"31752"}]}`
	if rec := f.do(mux, "PUT", "/api/v1/admin/profit/scope", scopeBody); rec.Code != http.StatusOK {
		t.Fatalf("update scope: %d %s", rec.Code, rec.Body)
	}
	after := load(oldDay)
	assertMoney(t, after.Totals.AttributedRevenueUSD, "1.5")
	assertMoney(t, after.Totals.ExcludedByUserUSD, "0")
	assertMoney(t, after.Totals.ConfirmedMarginUSD, "1.15")
	if len(after.Scope.ExcludedUsers) != 1 || len(after.Revenue) != 1 || after.Revenue[0].ScopeState != domain.ProfitScopeIncluded {
		t.Fatalf("scope change altered archived day: scope=%+v rows=%+v", after.Scope, after.Revenue)
	}

	missingDay := todayDate.AddDate(0, 0, -46).Format(time.DateOnly)
	missing := load(missingDay)
	if missing.Status != "not_archived" || missing.Totals.AttributedRevenueUSD != nil || missing.Totals.ConfirmedMarginUSD != nil ||
		len(missing.Archive.MissingDays) != 1 || missing.Archive.MissingDays[0] != missingDay {
		t.Fatalf("missing archive day: %+v", missing)
	}

	// GET 实时日/未存档日不得顺手写存档。
	_ = load(f.yesterday)
	_ = load(f.today)
	var count int
	if err := f.raw.QueryRow(`SELECT COUNT(*) FROM profit_daily_archives`).Scan(&count); err != nil || count != 1 {
		t.Fatalf("archive rows after GETs = %d, err=%v", count, err)
	}

	future := todayDate.AddDate(0, 0, 1).Format(time.DateOnly)
	rec := f.do(mux, "GET", "/api/v1/admin/profit/margin?start="+future+"&end="+future, "")
	if rec.Code != http.StatusBadRequest || !strings.Contains(rec.Body.String(), "invalid_range") {
		t.Fatalf("future date: %d %s", rec.Code, rec.Body)
	}
}
