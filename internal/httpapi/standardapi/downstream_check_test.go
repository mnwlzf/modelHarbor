package standardapi

import (
	"bytes"
	"context"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"io"
	"log/slog"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"sync/atomic"
	"testing"
	"time"

	"modelharbor/internal/bizclock"
	"modelharbor/internal/catalog"
	"modelharbor/internal/domain"
	"modelharbor/internal/downstreamcheck"
	"modelharbor/internal/modelsdev"
	"modelharbor/internal/persistence"
)

// 下游 Key 倒挂只读端点测试（FR-BILL-040）。

type downstreamSeed struct {
	store   *persistence.Store
	mux     *http.ServeMux
	catalog *catalog.Catalog
	clock   *bizclock.Clock
	loc     *time.Location
	dbPath  string
	syncHit *int32
	tokens  []domain.UpstreamToken
	key     domain.KeyPolicy
}

func ptrF(v float64) *float64 { return &v }

// newDownstreamAPI 用真实持久层 + 真实 catalog 快照装配标准价管理面（种子：1 站点/1 账号/3 上游 Key/
// 2 路由/1 下游 Key；没有对账账本行，也没有标准价同步）。
func newDownstreamAPI(t *testing.T) *downstreamSeed {
	t.Helper()
	loc, err := time.LoadLocation("Asia/Shanghai")
	if err != nil {
		t.Fatalf("load location: %v", err)
	}
	dbPath := filepath.Join(t.TempDir(), "downstream.db")
	store, err := persistence.Open(dbPath)
	if err != nil {
		t.Fatalf("open store: %v", err)
	}
	t.Cleanup(func() { _ = store.Close() })
	ctx := context.Background()
	site, err := store.CreateSite(ctx, domain.Site{Name: "star", Platform: domain.PlatformSub2API, BaseURL: "https://up.example.com", Enabled: true})
	if err != nil {
		t.Fatalf("create site: %v", err)
	}
	account, err := store.CreateAccount(ctx, domain.Account{SiteID: site.ID, Name: "lc", Credential: "enc", Enabled: true})
	if err != nil {
		t.Fatalf("create account: %v", err)
	}
	mkToken := func(name string, rate *float64) domain.UpstreamToken {
		t.Helper()
		tok, err := store.CreateToken(ctx, domain.UpstreamToken{AccountID: account.ID, Name: name, Credential: "enc", Enabled: true})
		if err != nil {
			t.Fatalf("create token %s: %v", name, err)
		}
		if err := store.PutTokenSettings(ctx, tok.ID, domain.TokenGatewaySettings{BillingMode: domain.BillingUnknown, SnapshotRate: rate}); err != nil {
			t.Fatalf("put token settings %s: %v", name, err)
		}
		return tok
	}
	t1 := mkToken("福利组", ptrF(0.06))     // 快照倍率 0.06 → rateSource=snapshot，映射到 open-0.14
	t2 := mkToken("unknown-rate", nil)   // 无有效倍率 → rate_unknown
	t3 := mkToken("too-high", ptrF(0.5)) // 0.5 > 0.14 → rate_above_caps

	// 路由 gpt-test 由 t1/t2/t3 服务；路由 claude-x 由 t1 服务（被 k1 的 scope 排除）。
	gptRoute, err := store.CreateRoute(ctx, "gpt-test", domain.StrategyPriority)
	if err != nil {
		t.Fatalf("create route gpt-test: %v", err)
	}
	for _, tok := range []domain.UpstreamToken{t1, t2, t3} {
		if _, err := store.UpsertChannel(ctx, gptRoute.ID, tok.ID, "gpt-test", 0); err != nil {
			t.Fatalf("upsert gpt-test channel: %v", err)
		}
	}
	claudeRoute, err := store.CreateRoute(ctx, "claude-x", domain.StrategyPriority)
	if err != nil {
		t.Fatalf("create route claude-x: %v", err)
	}
	if _, err := store.UpsertChannel(ctx, claudeRoute.ID, t1.ID, "claude-x", 0); err != nil {
		t.Fatalf("upsert claude-x channel: %v", err)
	}
	key, err := store.CreateKey(ctx, domain.KeyPolicy{
		Name: "open-0.14", Prefix: "sk-open", Enabled: true, MaxRate: ptrF(0.14),
		Scope: &domain.ModelScope{Mode: "allow", Allow: []string{"gpt-*"}, Exclude: []string{"gpt-image-*"}},
	}, "key-hash-open", "secret-cipher")
	if err != nil {
		t.Fatalf("create key: %v", err)
	}

	var hits int32
	// 指向计数服务器：任何对 models.dev 的请求都会被计数（GET 不得触发同步）。
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		atomic.AddInt32(&hits, 1)
		_, _ = w.Write([]byte(`{"openai":{"id":"openai","models":{"m":{"id":"m","name":"Model M","canonical_model_id":"openai/m","cost":{"input":2,"output":10}}}}}`))
	}))
	t.Cleanup(srv.Close)

	clock := bizclock.New(loc)
	logger := slog.New(slog.NewTextHandler(io.Discard, nil))
	cat := catalog.New(store, clock)
	mux := http.NewServeMux()
	Mount(mux, Deps{
		Store: store, Clock: clock, Logger: logger, Catalog: cat,
		Worker: modelsdev.NewWorker(store, logger, modelsdev.Options{URL: srv.URL, Timeout: time.Second}),
	})
	return &downstreamSeed{store: store, mux: mux, catalog: cat, clock: clock, loc: loc, dbPath: dbPath, syncHit: &hits, tokens: []domain.UpstreamToken{t1, t2, t3}, key: key}
}

func (s *downstreamSeed) today() string { return s.clock.Now().In(s.loc).Format("2006-01-02") }

func (s *downstreamSeed) day(offset int) string {
	today, _ := time.ParseInLocation("2006-01-02", s.today(), s.loc)
	return today.AddDate(0, 0, offset).Format("2006-01-02")
}

func decodeDownstream(t *testing.T, rec *httptest.ResponseRecorder) downstreamcheck.Report {
	t.Helper()
	var out downstreamcheck.Report
	if err := json.Unmarshal(rec.Body.Bytes(), &out); err != nil {
		t.Fatalf("decode downstream report: %v body=%s", err, rec.Body.String())
	}
	return out
}

// TestDownstreamCheckShape 覆盖 200 响应形状：window/billing/summary/keys/pairs/excluded 精确字段与
// 未知不补 0；裸路径默认业务今日。
func TestDownstreamCheckShape(t *testing.T) {
	s := newDownstreamAPI(t)
	rec := doJSON(t, s.mux, http.MethodGet, "/api/v1/admin/pricing/downstream-check")
	if rec.Code != http.StatusOK {
		t.Fatalf("GET downstream-check status=%d body=%s", rec.Code, rec.Body.String())
	}
	if ct := rec.Header().Get("Content-Type"); !strings.HasPrefix(ct, "application/json") {
		t.Errorf("content-type = %q", ct)
	}
	if cc := rec.Header().Get("Cache-Control"); cc != "no-store" {
		t.Errorf("Cache-Control = %q, want no-store", cc)
	}
	out := decodeDownstream(t, rec)
	// generatedAt 是 RFC3339；window 默认业务今日。
	if _, err := time.Parse(time.RFC3339, out.GeneratedAt); err != nil {
		t.Errorf("generatedAt %q not RFC3339: %v", out.GeneratedAt, err)
	}
	today := s.today()
	if out.Window.Start != today || out.Window.End != today || out.Window.Days != 1 || out.Window.TimeZone != "Asia/Shanghai" {
		t.Errorf("window = %+v, want today %s in Asia/Shanghai", out.Window, today)
	}
	// billing 口径常量。
	b := out.Billing
	if b.Mode != "default_standard" || b.RateSource != "downstream_key_max_rate" || b.Title != "下游计费默认按官方标准价" ||
		!strings.Contains(b.Formula, "r_d") || !strings.Contains(b.Inversion, "E_u > r_d") || !strings.Contains(b.Note, "不是下游真实收入账单") {
		t.Errorf("billing = %+v", b)
	}

	// summary：3 上游 Key / 1 下游 Key / 1 对（t1→k1）/ 0 已核验 / 2 排除。
	sum := out.Summary
	if sum.UpstreamKeysTotal != 3 || sum.DownstreamKeysTotal != 1 || sum.EligibleUpstreamKeys != 1 || sum.Pairs != 1 ||
		sum.VerifiedPairs != 0 || sum.UnverifiedPairs != 1 || sum.InvertedPairs != 0 || sum.WeightedInvertedPairs != 0 ||
		sum.InvertedClasses != 0 || sum.WeightedInvertedClasses != 0 || sum.ComparableClasses != 0 || sum.UnavailableClasses != 0 ||
		sum.ZeroHeadroomPairs != 0 || sum.ZeroHeadroomVerifiedPairs != 0 ||
		sum.AuditRows != 0 || sum.MappedAuditRows != 0 || sum.UnattributedAuditRows != 0 || sum.TrafficRows != 0 ||
		sum.ExcludedUpstreamKeys != 2 {
		t.Errorf("summary counts = %+v", sum)
	}
	if sum.ActualCostUSD != nil || sum.DownstreamRevenueUSD != nil || sum.ModeledMarginUSD != nil || sum.ModeledMarginPct != nil {
		t.Errorf("summary amounts must be null without verified pairs: actual=%v revenue=%v margin=%v pct=%v", sum.ActualCostUSD, sum.DownstreamRevenueUSD, sum.ModeledMarginUSD, sum.ModeledMarginPct)
	}
	if sum.ExcludedByReason["rate_unknown"] != 1 || sum.ExcludedByReason["rate_above_caps"] != 1 || len(sum.ExcludedByReason) != 2 {
		t.Errorf("excludedByReason = %v, want rate_unknown:1 rate_above_caps:1", sum.ExcludedByReason)
	}

	// keys：仅 1 个下游 Key；visible 只有 gpt-test（claude-x 被 allow 名单排除）。
	if len(out.Keys) != 1 {
		t.Fatalf("keys = %d, want 1", len(out.Keys))
	}
	k := out.Keys[0]
	if k.ID != s.key.ID || k.Name != "open-0.14" || k.Prefix != "sk-open" || !k.Enabled {
		t.Errorf("key identity = %+v", k)
	}
	if k.MaxRate == nil || *k.MaxRate != "0.14" || k.MinRate != nil {
		t.Errorf("key rates = max %v min %v", k.MaxRate, k.MinRate)
	}
	if k.BillingRate == nil || *k.BillingRate != "0.14" || k.BillingSource != "default_standard_x_max_rate" || k.BillingLabel != "官方标准价 × 0.14" {
		t.Errorf("key billing = rate %v source %q label %q", k.BillingRate, k.BillingSource, k.BillingLabel)
	}
	if k.Scope.Mode != "allow" || strings.Join(k.Scope.Allow, ",") != "gpt-*" || strings.Join(k.Scope.Exclude, ",") != "gpt-image-*" {
		t.Errorf("key scope = %+v", k.Scope)
	}
	if k.ScopeLabel != "允许 gpt-* · 排除 gpt-image-*" {
		t.Errorf("key scopeLabel = %q", k.ScopeLabel)
	}
	if k.SourcesSummary.Sites != 1 || k.SourcesSummary.Accounts != 1 || k.SourcesSummary.Tokens != 3 {
		t.Errorf("key sourcesSummary = %+v, want 1/1/3", k.SourcesSummary)
	}
	if k.VisibleModelCount != 1 || len(k.VisibleModels) != 1 || k.VisibleModels[0] != "gpt-test" {
		t.Errorf("key visibleModels = %d/%v, want 1/[gpt-test]", k.VisibleModelCount, k.VisibleModels)
	}
	if len(k.EligibleTokenIDs) != 1 || k.EligibleTokenIDs[0] != s.tokens[0].ID {
		t.Errorf("key eligibleTokenIds = %v, want [%d]", k.EligibleTokenIDs, s.tokens[0].ID)
	}
	if got := k.EligibleTokenModels[itoa64(s.tokens[0].ID)]; len(got) != 1 || got[0] != "gpt-test" {
		t.Errorf("key eligibleTokenModels = %v", k.EligibleTokenModels)
	}
	if k.Pairs != 1 || k.VerifiedPairs != 0 || k.UnverifiedPairs != 1 || k.TrafficRows != 0 {
		t.Errorf("key rollup counts = %+v", k)
	}
	if k.ActualCostUSD != nil || k.DownstreamRevenueUSD != nil || k.ModeledMarginUSD != nil || k.ModeledMarginPct != nil {
		t.Errorf("key amounts must be null: %v/%v/%v/%v", k.ActualCostUSD, k.DownstreamRevenueUSD, k.ModeledMarginUSD, k.ModeledMarginPct)
	}

	// pairs：仅 t1→k1；无对账样本 → unverified/none、零可比价类、nominalHeadroom=0.14−0.06=0.08。
	if len(out.Pairs) != 1 {
		t.Fatalf("pairs = %d, want 1", len(out.Pairs))
	}
	p := out.Pairs[0]
	if p.ID != itoa64(s.tokens[0].ID)+"|"+itoa64(s.key.ID) || p.UpstreamTokenID != s.tokens[0].ID || p.DownstreamKeyID != s.key.ID {
		t.Errorf("pair identity = %q/%d/%d", p.ID, p.UpstreamTokenID, p.DownstreamKeyID)
	}
	if p.Status != "unverified" || p.Evidence != "none" || p.Inverted || p.WeightedInverted || p.Classes == nil || len(p.Classes) != 0 {
		t.Errorf("pair status = %s/%s inverted=%v/%v classes=%v", p.Status, p.Evidence, p.Inverted, p.WeightedInverted, p.Classes)
	}
	if strings.Join(p.EligibleModels, ",") != "gpt-test" || len(p.PricedModels) != 0 || strings.Join(p.UnpricedModels, ",") != "gpt-test" {
		t.Errorf("pair models = eligible %v priced %v unpriced %v", p.EligibleModels, p.PricedModels, p.UnpricedModels)
	}
	if p.Upstream.TokenName != "福利组" || p.Upstream.SiteName != "star" || p.Upstream.AccountName != "lc" || p.Upstream.Rate == nil || *p.Upstream.Rate != "0.06" || p.Upstream.RateSource != "snapshot" {
		t.Errorf("pair upstream = %+v", p.Upstream)
	}
	if p.Downstream.KeyID != s.key.ID || p.Downstream.Name != "open-0.14" || p.Downstream.Prefix != "sk-open" || p.Downstream.MaxRate == nil || *p.Downstream.MaxRate != "0.14" || p.Downstream.BillingRate == nil || *p.Downstream.BillingRate != "0.14" || p.Downstream.BillingLabel != "官方标准价 × 0.14" {
		t.Errorf("pair downstream = %+v", p.Downstream)
	}
	if p.NominalHeadroom == nil || *p.NominalHeadroom != "0.08" || p.MinHeadroom != nil || p.WorstEquivalent != nil || p.MaxEquivalent != nil || p.ZeroHeadroom {
		t.Errorf("pair headroom = nominal %v min %v worst %v max %v zero=%v", p.NominalHeadroom, p.MinHeadroom, p.WorstEquivalent, p.MaxEquivalent, p.ZeroHeadroom)
	}
	if p.TrafficRows != 0 || p.RevenueRowsKnown != 0 || p.RevenueRowsUnknown != 0 || p.ActualCostUSD != nil || p.DownstreamRevenueUSD != nil || p.ModeledMarginUSD != nil || p.ModeledMarginPct != nil {
		t.Errorf("pair window amounts must be empty: rows=%d actual=%v revenue=%v margin=%v pct=%v", p.TrafficRows, p.ActualCostUSD, p.DownstreamRevenueUSD, p.ModeledMarginUSD, p.ModeledMarginPct)
	}

	// excluded：按 tokenId 升序；未知 rate=null/source=unknown；超上限 rate 原样输出。
	if len(out.Excluded) != 2 {
		t.Fatalf("excluded = %d, want 2", len(out.Excluded))
	}
	exByID := map[int64]downstreamcheck.Excluded{}
	for _, e := range out.Excluded {
		exByID[e.TokenID] = e
	}
	exUnknown := exByID[s.tokens[1].ID]
	if exUnknown.Reason != "rate_unknown" || exUnknown.Rate != nil || exUnknown.RateSource != "unknown" || !exUnknown.Enabled {
		t.Errorf("excluded unknown-rate = %+v", exUnknown)
	}
	exHigh := exByID[s.tokens[2].ID]
	if exHigh.Reason != "rate_above_caps" || exHigh.Rate == nil || *exHigh.Rate != "0.5" || exHigh.RateSource != "snapshot" || !exHigh.Enabled {
		t.Errorf("excluded too-high = %+v", exHigh)
	}
	if out.Excluded[0].TokenID >= out.Excluded[1].TokenID {
		t.Errorf("excluded not sorted by tokenId: %d, %d", out.Excluded[0].TokenID, out.Excluded[1].TokenID)
	}
}

// TestDownstreamCheckWindowValidation 覆盖只接受 start/end 的窗口校验：非法窗口 400 invalid_range。
func TestDownstreamCheckWindowValidation(t *testing.T) {
	s := newDownstreamAPI(t)
	today := s.today()
	cases := []struct {
		name  string
		query string
		want  int
	}{
		{"bad start format", "start=2026-1-1&end=" + today, http.StatusBadRequest},
		{"bad end format", "start=" + today + "&end=tomorrow", http.StatusBadRequest},
		{"start after end", "start=" + today + "&end=" + s.day(-1), http.StatusBadRequest},
		{"end in future", "start=" + today + "&end=" + s.day(1), http.StatusBadRequest},
		{"start older than lookback", "start=" + s.day(-31) + "&end=" + today, http.StatusBadRequest},
		{"only start given", "start=" + today, http.StatusOK},
		{"last 7 days inclusive", "start=" + s.day(-6) + "&end=" + today, http.StatusOK},
		{"lookback boundary 31 days", "start=" + s.day(-30) + "&end=" + today, http.StatusOK},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			rec := doJSON(t, s.mux, http.MethodGet, "/api/v1/admin/pricing/downstream-check?"+tc.query)
			if rec.Code != tc.want {
				t.Fatalf("status = %d, want %d body=%s", rec.Code, tc.want, rec.Body.String())
			}
			if tc.want == http.StatusBadRequest {
				var env struct {
					Error struct {
						Code    string `json:"code"`
						Message string `json:"message"`
					} `json:"error"`
				}
				if err := json.Unmarshal(rec.Body.Bytes(), &env); err != nil {
					t.Fatalf("decode error envelope: %v body=%s", err, rec.Body.String())
				}
				if env.Error.Code != "invalid_range" || env.Error.Message == "" {
					t.Errorf("error = %+v, want code invalid_range with message", env.Error)
				}
				if cc := rec.Header().Get("Cache-Control"); cc != "no-store" {
					t.Errorf("error Cache-Control = %q, want no-store", cc)
				}
				return
			}
			out := decodeDownstream(t, rec)
			if tc.name == "last 7 days inclusive" {
				if out.Window.Start != s.day(-6) || out.Window.End != today || out.Window.Days != 7 || out.Window.TimeZone != "Asia/Shanghai" {
					t.Errorf("7d window = %+v", out.Window)
				}
			}
			if tc.name == "lookback boundary 31 days" && out.Window.Days != 31 {
				t.Errorf("31d window days = %d, want 31", out.Window.Days)
			}
			if tc.name == "only start given" && (out.Window.Start != today || out.Window.End != today) {
				t.Errorf("only-start window = %+v, want today/today", out.Window)
			}
		})
	}
}

// TestDownstreamCheckIgnoresFiltersAndIsReadOnly 覆盖：
//   - 站点/账号/上游 Key/模型/下游 Key 等筛选参数一律忽略，窗口全量映射不随筛选变化（含非法筛选值）；
//   - GET 只读：不改 DB 文件、不改标准价同步状态、不改下游 Key/报表；
//   - GET 不触发 models.dev（配置了 Worker + 计数服务器，命中数必须为 0）。
func TestDownstreamCheckIgnoresFiltersAndIsReadOnly(t *testing.T) {
	s := newDownstreamAPI(t)
	today := s.today()
	base := "/api/v1/admin/pricing/downstream-check?start=" + s.day(-6) + "&end=" + today

	// 快照：DB 文件哈希 + 同步状态 + 下游 Key 列表 + PricingReport。
	hashDB := func() string {
		t.Helper()
		raw, err := os.ReadFile(s.dbPath)
		if err != nil {
			t.Fatalf("read db: %v", err)
		}
		sum := sha256.Sum256(raw)
		return hex.EncodeToString(sum[:])
	}
	ctx := context.Background()
	stateBefore, err := s.store.GetModelsDevSyncState(ctx)
	if err != nil {
		t.Fatalf("sync state before: %v", err)
	}
	keysBefore, err := s.store.ListKeys(ctx)
	if err != nil {
		t.Fatalf("list keys before: %v", err)
	}
	reportBefore, err := s.store.PricingReport(ctx, persistence.ReportFilter{Start: s.day(-6), End: today}, s.clock.Now(), s.loc)
	if err != nil {
		t.Fatalf("pricing before: %v", err)
	}
	hashBefore := hashDB()

	strip := func(body []byte) map[string]any {
		t.Helper()
		var m map[string]any
		if err := json.Unmarshal(body, &m); err != nil {
			t.Fatalf("decode body: %v body=%s", err, body)
		}
		if _, ok := m["generatedAt"]; !ok {
			t.Fatalf("generatedAt missing: %s", body)
		}
		delete(m, "generatedAt")
		return m
	}

	recBase := doJSON(t, s.mux, http.MethodGet, base)
	if recBase.Code != http.StatusOK {
		t.Fatalf("base status=%d body=%s", recBase.Code, recBase.Body.String())
	}
	baseMap := strip(recBase.Body.Bytes())
	// 显式筛选：命中其它值（siteId=999 等）不得改变窗口全量映射；非法筛选值同样被忽略而不是 400。
	filtered := []string{
		base + "&siteId=999&accountId=999&tokenId=999&keyId=999&model=not-a-model",
		base + "&siteId=1&accountId=1&tokenId=" + itoa64(s.tokens[0].ID) + "&keyId=" + itoa64(s.key.ID) + "&model=gpt-test",
		base + "&siteId=abc&accountId=-1&tokenId=0&keyId=xyz&model=",
		base + "&key=open-0.14&downstreamKeyId=999&enabled=false",
	}
	for i, target := range filtered {
		rec := doJSON(t, s.mux, http.MethodGet, target)
		if rec.Code != http.StatusOK {
			t.Fatalf("filtered[%d] status=%d body=%s", i, rec.Code, rec.Body.String())
		}
		got := strip(rec.Body.Bytes())
		if !mapsEqual(got, baseMap) {
			t.Errorf("filtered[%d] changed the window-wide mapping\nquery=%s", i, target)
		}
	}
	// 对照：窗口本身变化时映射仍在（7 天窗口 == 今日窗口，因为没有账本数据；window 字段随参数变化）。
	recToday := doJSON(t, s.mux, http.MethodGet, "/api/v1/admin/pricing/downstream-check?start="+today+"&end="+today)
	if recToday.Code != http.StatusOK {
		t.Fatalf("today status=%d", recToday.Code)
	}
	if out := decodeDownstream(t, recToday); out.Window.Start != today || len(out.Pairs) != 1 {
		t.Errorf("today window = %+v pairs=%d", out.Window, len(out.Pairs))
	}

	// 只读证据：DB 文件字节不变；同步状态/下游 Key/报表不变；models.dev 请求命中 0。
	if hashAfter := hashDB(); hashAfter != hashBefore {
		t.Errorf("DB file changed by read-only GET: %s -> %s", hashBefore, hashAfter)
	}
	stateAfter, err := s.store.GetModelsDevSyncState(ctx)
	if err != nil {
		t.Fatalf("sync state after: %v", err)
	}
	if stateAfter != stateBefore || stateAfter.LastAttemptAt != "" || stateAfter.LastSuccessAt != "" {
		t.Errorf("sync state changed: before=%+v after=%+v", stateBefore, stateAfter)
	}
	keysAfter, err := s.store.ListKeys(ctx)
	if err != nil {
		t.Fatalf("list keys after: %v", err)
	}
	if len(keysAfter) != len(keysBefore) || keysAfter[0].ID != keysBefore[0].ID || keysAfter[0].Version != keysBefore[0].Version {
		t.Errorf("keys changed: before=%+v after=%+v", keysBefore, keysAfter)
	}
	reportAfter, err := s.store.PricingReport(ctx, persistence.ReportFilter{Start: s.day(-6), End: today}, s.clock.Now(), s.loc)
	if err != nil {
		t.Fatalf("pricing after: %v", err)
	}
	if len(reportAfter.Upstreams) != len(reportBefore.Upstreams) || reportAfter.Totals != reportBefore.Totals {
		t.Errorf("pricing report changed: before=%+v after=%+v", reportBefore.Totals, reportAfter.Totals)
	}
	if hits := atomic.LoadInt32(s.syncHit); hits != 0 {
		t.Errorf("GET downstream-check contacted models.dev: %d requests", hits)
	}
	// GET /pricing/standards 同样不触发拉取（作为对照确认计数服务器未被误触）。
	recState := doJSON(t, s.mux, http.MethodGet, "/api/v1/admin/pricing/standards")
	if recState.Code != http.StatusOK || atomic.LoadInt32(s.syncHit) != 0 {
		t.Errorf("standards GET status=%d hits=%d", recState.Code, atomic.LoadInt32(s.syncHit))
	}
}

// TestDownstreamCheckRequiresCatalog 覆盖未注入 Catalog 时显式 500（不静默返回空映射）。
func TestDownstreamCheckRequiresCatalog(t *testing.T) {
	store, err := persistence.Open(filepath.Join(t.TempDir(), "nocatalog.db"))
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = store.Close() })
	mux := http.NewServeMux()
	Mount(mux, Deps{Store: store, Clock: bizclock.New(time.UTC), Logger: slog.New(slog.NewTextHandler(io.Discard, nil))})
	rec := doJSON(t, mux, http.MethodGet, "/api/v1/admin/pricing/downstream-check")
	if rec.Code != http.StatusInternalServerError {
		t.Fatalf("status = %d, want 500 body=%s", rec.Code, rec.Body.String())
	}
	if !bytes.Contains(rec.Body.Bytes(), []byte("storage_error")) {
		t.Errorf("body = %s, want storage_error", rec.Body.String())
	}
}

func itoa64(v int64) string {
	if v == 0 {
		return "0"
	}
	neg := v < 0
	if neg {
		v = -v
	}
	var buf [24]byte
	i := len(buf)
	for v > 0 {
		i--
		buf[i] = byte('0' + v%10)
		v /= 10
	}
	if neg {
		i--
		buf[i] = '-'
	}
	return string(buf[i:])
}

func mapsEqual(a, b map[string]any) bool {
	ab, _ := json.Marshal(a)
	bb, _ := json.Marshal(b)
	return bytes.Equal(ab, bb)
}
