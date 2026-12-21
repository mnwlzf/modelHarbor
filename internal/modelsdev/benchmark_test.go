package modelsdev

import (
	"context"
	"strings"
	"testing"
	"time"

	"modelharbor/internal/domain"
	"modelharbor/internal/persistence"
)

type fakeResolver map[string][]persistence.ModelStandardPrice

func (f fakeResolver) FindModelStandardsByAlias(_ context.Context, alias string) ([]persistence.ModelStandardPrice, error) {
	return f[alias], nil
}

func sp(s string) *string { return &s }

func standardFixture() persistence.ModelStandardPrice {
	return persistence.ModelStandardPrice{
		CanonicalID: "openai/gpt-x", Name: "GPT X", OfficialProvider: "openai", OfficialModelID: "gpt-x",
		InputUSD: sp("8"), OutputUSD: sp("40"), CacheReadUSD: sp("0.4"), CacheWriteUSD: sp("10"), FetchedAt: "2026-12-21T00:00:00Z",
	}
}

func upstreamFixture(model, rate string) domain.PricingUpstream {
	u := domain.PricingUpstream{Model: model, SiteID: 5, SiteName: "magic", AccountID: 5, AccountName: "账号 #586", TokenID: 18, TokenName: "限时特价"}
	if rate != "" {
		r := rate
		u.Rate.Current = &r
	}
	u.Input = domain.PricingClass{Current: sp("16"), Weighted: sp("9.512178162476002684")}
	u.Output = domain.PricingClass{Current: sp("60"), Weighted: sp("41.022510905979610036")}
	u.CacheRead = domain.PricingClass{Current: sp("0.8"), Weighted: sp("0.461733283446623845")}
	u.CacheCreation = domain.PricingClass{Current: sp("10"), Weighted: sp("10")}
	return u
}

func reportFixture(ups ...domain.PricingUpstream) domain.PricingReport {
	return domain.PricingReport{
		Window:    domain.PricingWindow{Start: "2026-12-14", End: "2026-12-20", Days: 7, TimeZone: "Asia/Shanghai"},
		Upstreams: ups,
	}
}

func classByName(t *testing.T, row BenchmarkRow, name string) BenchmarkClass {
	t.Helper()
	for _, c := range row.Classes {
		if c.Class == name {
			return c
		}
	}
	t.Fatalf("class %q not found", name)
	return BenchmarkClass{}
}

func TestCheckStandardPrices_RealEquivalentMultiplierBelow(t *testing.T) {
	resolver := fakeResolver{"gpt-6.3-astra": {standardFixture()}}
	report := reportFixture(upstreamFixture("gpt-6.3-astra", "0.05"))
	state := persistence.ModelsDevSyncState{SourceURL: DefaultURL, LastSuccessAt: "2026-12-21T01:20:32Z", LastHTTPStatus: 200}
	now := time.Date(2026, 12, 21, 1, 30, 0, 0, time.UTC)
	got, err := CheckStandardPrices(context.Background(), report, resolver, state, now)
	if err != nil {
		t.Fatal(err)
	}
	if got.Source.URL != DefaultURL || !got.Source.Synced || got.Window.Start != "2026-12-14" || got.Basis.Provider != "models.dev" {
		t.Fatalf("header/basis wrong: %+v", got)
	}
	if len(got.Rows) != 1 {
		t.Fatalf("rows=%d", len(got.Rows))
	}
	row := got.Rows[0]
	if row.MatchStatus != "matched" || row.Standard == nil || row.Standard.CanonicalID != "openai/gpt-x" || !row.Comparable || row.Inverted || row.WeightedInverted {
		t.Fatalf("row status wrong: %+v", row)
	}
	in := classByName(t, row, "input")
	if in.Status != StatusBelow || in.Reason != "" || in.StandardPrice == nil || *in.StandardPrice != "8" || in.DiscountedCurrent == nil || *in.DiscountedCurrent != "0.8" || in.EquivalentMultiplier == nil || *in.EquivalentMultiplier != "0.1" {
		t.Fatalf("input calculation wrong: %+v", in)
	}
	if in.WeightedEquivalentMultiplier == nil || !strings.HasPrefix(*in.WeightedEquivalentMultiplier, "0.059451") || in.WeightedStatus != StatusBelow {
		t.Fatalf("weighted input equivalent wrong: %+v", in)
	}
	out := classByName(t, row, "output")
	if out.DiscountedCurrent == nil || *out.DiscountedCurrent != "3" || out.EquivalentMultiplier == nil || *out.EquivalentMultiplier != "0.075" {
		t.Fatalf("output equivalent should be 3/40=0.075: %+v", out)
	}
	read := classByName(t, row, "cacheRead")
	if read.DiscountedCurrent == nil || *read.DiscountedCurrent != "0.04" || read.EquivalentMultiplier == nil || *read.EquivalentMultiplier != "0.1" {
		t.Fatalf("cache read equivalent wrong: %+v", read)
	}
	write := classByName(t, row, "cacheCreation")
	if write.DiscountedCurrent == nil || *write.DiscountedCurrent != "0.5" || write.EquivalentMultiplier == nil || *write.EquivalentMultiplier != "0.05" {
		t.Fatalf("cache write equivalent wrong: %+v", write)
	}
	if row.MaxEquivalentMultiplier == nil || *row.MaxEquivalentMultiplier != "0.1" || row.MaxEquivalentClass != "input" {
		t.Fatalf("max eq wrong: %+v", row)
	}
	if got.Summary.Rows != 1 || got.Summary.MatchedRows != 1 || got.Summary.ComparableRows != 1 || got.Summary.ComparableClasses != 4 || got.Summary.InvertedClasses != 0 || got.Summary.UnavailableClasses != 0 {
		t.Fatalf("summary wrong: %+v", got.Summary)
	}
}

func TestCheckStandardPrices_InvertedEqualAndWeighted(t *testing.T) {
	std := standardFixture()
	std.CanonicalID = "lab/eq"
	std.InputUSD, std.OutputUSD, std.CacheReadUSD, std.CacheWriteUSD = sp("10"), sp("40"), nil, nil
	u := domain.PricingUpstream{Model: "eq", Rate: domain.PricingRate{Current: sp("0.5")}}
	u.Input = domain.PricingClass{Current: sp("20"), Weighted: sp("24")}   // discounted 10 == standard 10; weighted 12 > 10
	u.Output = domain.PricingClass{Current: sp("100"), Weighted: sp("80")} // discounted 50 > standard 40
	u.CacheRead = domain.PricingClass{Current: sp("1"), Weighted: sp("1")}
	u.CacheCreation = domain.PricingClass{Current: sp("1"), Weighted: nil}
	resolver := fakeResolver{"eq": {std}}
	got, err := CheckStandardPrices(context.Background(), reportFixture(u), resolver, persistence.ModelsDevSyncState{}, time.Now())
	if err != nil {
		t.Fatal(err)
	}
	row := got.Rows[0]
	in := classByName(t, row, "input")
	if in.Status != StatusEqual || *in.EquivalentMultiplier != "1" || in.WeightedStatus != StatusInverted || *in.WeightedEquivalentMultiplier != "1.2" {
		t.Fatalf("input eq/weighted wrong: %+v", in)
	}
	out := classByName(t, row, "output")
	if out.Status != StatusInverted || *out.EquivalentMultiplier != "1.25" || *out.DiscountedCurrent != "50" {
		t.Fatalf("output inversion wrong: %+v", out)
	}
	read := classByName(t, row, "cacheRead")
	if read.Status != StatusUnavailable || read.Reason != ReasonStandardPriceMissing || read.WeightedStatus != StatusUnavailable || read.WeightedReason != ReasonStandardPriceMissing || read.DiscountedCurrent != nil {
		t.Fatalf("nil standard must stay unavailable, not zero: %+v", read)
	}
	if !row.Inverted || !row.WeightedInverted || row.MaxEquivalentClass != "output" || *row.MaxEquivalentMultiplier != "1.25" || *row.MaxWeightedEquivalentMultiplier != "1.2" {
		t.Fatalf("row aggregation wrong: %+v", row)
	}
	if got.Summary.InvertedRows != 1 || got.Summary.WeightedInvertedRows != 1 || got.Summary.InvertedClasses != 1 || got.Summary.WeightedInvertedClasses != 1 || got.Summary.UnavailableClasses != 2 {
		t.Fatalf("summary wrong: %+v", got.Summary)
	}
}

func TestCheckStandardPrices_UnavailableReasons(t *testing.T) {
	base := standardFixture()
	zero := standardFixture()
	zero.OutputUSD = sp("0")
	noWrite := standardFixture()
	noWrite.CacheWriteUSD = nil
	ambiguous := []persistence.ModelStandardPrice{standardFixture(), func() persistence.ModelStandardPrice {
		x := standardFixture()
		x.CanonicalID = "openai/gpt-x-other"
		return x
	}()}
	resolver := fakeResolver{
		"rate-missing": {base}, "zero": {zero}, "nowrite": {noWrite}, "ambiguous": ambiguous,
		"upstream-missing": {base}, "notfound": nil, "zero-rate": {zero},
	}
	noRate := upstreamFixture("rate-missing", "")
	zeroRow := upstreamFixture("zero", "0.05")
	noWriteRow := upstreamFixture("nowrite", "0.05")
	ambRow := upstreamFixture("ambiguous", "0.05")
	missingUp := upstreamFixture("upstream-missing", "0.05")
	missingUp.Input.Current = nil
	zeroRate := upstreamFixture("zero-rate", "0.05")
	zeroRate.Rate.Current = sp("0")
	nf := upstreamFixture("notfound", "0.05")
	report := reportFixture(noRate, zeroRow, noWriteRow, ambRow, missingUp, zeroRate, nf)
	got, err := CheckStandardPrices(context.Background(), report, resolver, persistence.ModelsDevSyncState{}, time.Now())
	if err != nil {
		t.Fatal(err)
	}
	if got.Source.Synced || got.Source.LastSuccessAt != "" {
		t.Fatalf("never synced should mark unsynced: %+v", got.Source)
	}
	byModel := map[string]BenchmarkRow{}
	for _, r := range got.Rows {
		byModel[r.Model] = r
	}
	for _, c := range byModel["rate-missing"].Classes {
		if c.Status != StatusUnavailable || c.Reason != ReasonRateMissing || c.EquivalentMultiplier != nil {
			t.Fatalf("rate missing class wrong: %+v", c)
		}
	}
	zeroOut := classByName(t, byModel["zero"], "output")
	if zeroOut.Status != StatusUnavailable || zeroOut.Reason != ReasonStandardPriceZero || zeroOut.EquivalentMultiplier != nil || zeroOut.DiscountedCurrent == nil || *zeroOut.DiscountedCurrent != "3" {
		t.Fatalf("zero standard must be unavailable with discounted value kept: %+v", zeroOut)
	}
	if in := classByName(t, byModel["zero"], "input"); in.Status != StatusBelow {
		t.Fatalf("other classes should still compute: %+v", in)
	}
	nw := classByName(t, byModel["nowrite"], "cacheCreation")
	if nw.Reason != ReasonStandardPriceMissing || nw.DiscountedCurrent != nil {
		t.Fatalf("missing standard cache_write should be unknown: %+v", nw)
	}
	amb := byModel["ambiguous"]
	if amb.MatchStatus != "ambiguous" || len(amb.CandidateCanonicalIDs) != 2 || amb.Standard != nil || amb.Comparable {
		t.Fatalf("ambiguous match must not guess: %+v", amb)
	}
	for _, c := range amb.Classes {
		if c.Reason != ReasonStandardAmbiguous || c.WeightedReason != ReasonStandardAmbiguous {
			t.Fatalf("ambiguous reason wrong: %+v", c)
		}
	}
	mu := byModel["upstream-missing"]
	if in := classByName(t, mu, "input"); in.Reason != ReasonUpstreamPriceMissing || in.Status != StatusUnavailable {
		t.Fatalf("missing upstream current wrong: %+v", in)
	}
	if out := classByName(t, byModel["zero-rate"], "output"); out.Reason != ReasonRateMissing {
		t.Fatalf("zero multiplier must not be treated as free: %+v", out)
	}
	nfRow := byModel["notfound"]
	if nfRow.MatchStatus != "not_found" || nfRow.Standard != nil || nfRow.Comparable || nfRow.Classes[0].Reason != ReasonStandardNotFound {
		t.Fatalf("not found wrong: %+v", nfRow)
	}
	if got.Summary.AmbiguousRows != 1 || got.Summary.UnmatchedRows != 1 || got.Summary.InvertedRows != 0 || got.Summary.MatchedRows != 5 {
		t.Fatalf("summary counts wrong: %+v", got.Summary)
	}
}
