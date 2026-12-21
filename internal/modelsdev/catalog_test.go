package modelsdev

import (
	"testing"

	"modelharbor/internal/persistence"
)

func catalogFixture() []byte {
	return []byte(`{
	  "openai": {"id":"openai","name":"OpenAI","models":{
	    "gpt-x": {"id":"gpt-x","name":"GPT X","canonical_model_id":"openai/gpt-x","cost":{"input":8,"output":40,"cache_read":0.4,"cache_write":10,"tiers":[{"input":16,"output":60}]}},
	    "gpt-x-legacy": {"id":"gpt-x-legacy","name":"GPT X Legacy","canonical_model_id":"openai/gpt-x","cost":{"input":9,"output":45}}
	  }},
	  "reseller": {"id":"reseller","name":"Reseller","models":{
	    "openai/gpt-x": {"id":"openai/gpt-x","name":"GPT X","canonical_model_id":"openai/gpt-x","cost":{"input":0.1,"output":0.2}},
	    "cheap-gpt-x": {"id":"cheap-gpt-x","name":"Cheap GPT X","canonical_model_id":"openai/gpt-x","cost":{"input":0.1,"output":0.2}}
	  }},
	  "deepseek": {"id":"deepseek","name":"DeepSeek","models":{
	    "flash-alias":{"id":"flash-alias","name":"Flash Alias","canonical_model_id":"deepseek/flash-1214","cost":{"input":0.15,"output":0.6,"cache_read":0.003}},
	    "flash-other":{"id":"flash-other","name":"Flash Other","canonical_model_id":"deepseek/flash-1214","cost":{"input":0.15,"output":0.6,"cache_read":0.003}}
	  }},
	  "thirdparty": {"id":"thirdparty","models":{
	    "my-flash":{"id":"my-flash","name":"My Flash","canonical_model_id":"deepseek/flash-1214","cost":{"input":0.01,"output":0.02}}
	  }},
	  "acme": {"id":"acme","name":"Acme","models":{
	    "conflict-a":{"id":"conflict-a","name":"Conflict A","canonical_model_id":"acme/ambiguous","cost":{"input":1,"output":2}},
	    "conflict-b":{"id":"conflict-b","name":"Conflict B","canonical_model_id":"acme/ambiguous","cost":{"input":3,"output":4}},
	    "free-model":{"id":"free-model","name":"Free","canonical_model_id":"acme/free","cost":{"input":0,"output":0,"cache_read":null}}
	  }},
	  "nofirstparty": {"id":"other","models":{
	    "unofficial":{"id":"unofficial","name":"Unofficial","canonical_model_id":"lab/no-official","cost":{"input":1,"output":2}}
	  }}
	}`)
}

func TestBuildCatalog_OfficialPriceAliasesAndAmbiguity(t *testing.T) {
	rows, aliases, stats, err := BuildCatalog(catalogFixture())
	if err != nil {
		t.Fatal(err)
	}
	if stats.Offers != 11 || stats.CanonicalModels != 5 {
		t.Fatalf("stats = %+v, want 11 offers and 5 canonical models", stats)
	}
	if stats.StandardPrices != 3 || stats.StandardMissing != 1 {
		t.Fatalf("standard counts = %+v", stats)
	}
	if stats.Ambiguous != 1 {
		t.Fatalf("ambiguous = %d, want 1", stats.Ambiguous)
	}
	byID := map[string]persistence.ModelStandardPrice{}
	for _, r := range rows {
		byID[r.CanonicalID] = r
	}
	gpt, ok := byID["openai/gpt-x"]
	if !ok {
		t.Fatalf("missing gpt standard: %+v", rows)
	}
	if gpt.OfficialProvider != "openai" || gpt.OfficialModelID != "gpt-x" || gpt.InputUSD == nil || *gpt.InputUSD != "8" || *gpt.CacheWriteUSD != "10" {
		t.Fatalf("must choose exact official base tier, got %+v", gpt)
	}
	deepseek, ok := byID["deepseek/flash-1214"]
	if !ok || deepseek.OfficialProvider != "deepseek" || *deepseek.InputUSD != "0.15" || deepseek.CacheWriteUSD != nil {
		t.Fatalf("deepseek official alias should win; third-party 0.01 ignored: %+v", deepseek)
	}
	free, ok := byID["acme/free"]
	if !ok || free.InputUSD == nil || *free.InputUSD != "0" || free.CacheReadUSD != nil {
		t.Fatalf("real zero must stay pointer to 0; absent cache stays nil: %+v", free)
	}
	if _, exists := byID["acme/ambiguous"]; exists {
		t.Fatal("conflicting official prices without exact canonical match must be skipped")
	}
	gotAliases := map[string]bool{}
	for _, a := range aliases {
		gotAliases[a.CanonicalID+"|"+a.Alias] = true
	}
	for _, want := range []string{
		"openai/gpt-x|gpt-x", "openai/gpt-x|gpt-x-legacy", "openai/gpt-x|cheap-gpt-x", "openai/gpt-x|openai/gpt-x",
		"deepseek/flash-1214|flash-alias", "deepseek/flash-1214|flash-other", "deepseek/flash-1214|my-flash", "deepseek/flash-1214|flash-1214",
	} {
		if !gotAliases[want] {
			t.Errorf("missing alias %q; got %v", want, gotAliases)
		}
	}
	if stats.Aliases != len(aliases) {
		t.Fatalf("alias stats = %d, actual %d", stats.Aliases, len(aliases))
	}
}

func TestBuildCatalog_RejectsInvalidPayloadWithoutRows(t *testing.T) {
	for _, raw := range []string{"", "not json", "{}", `{"openai":{"id":"openai","models":{"m":{"canonical_model_id":"openai/m","cost":{"input":-1}}}}}`} {
		rows, aliases, _, err := BuildCatalog([]byte(raw))
		if err == nil {
			t.Errorf("payload %q unexpectedly succeeded", raw)
		}
		if len(rows) != 0 || len(aliases) != 0 {
			t.Errorf("failed parse must not leak partial rows")
		}
	}
}

func TestNormalizeModelID(t *testing.T) {
	if got := NormalizeModelID("  GPT-6.3-Astra "); got != "gpt-6.3-astra" {
		t.Fatalf("normalize = %q", got)
	}
}
