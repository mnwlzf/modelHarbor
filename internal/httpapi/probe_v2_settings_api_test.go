package httpapi

import (
	"encoding/json"
	"net/http"
	"strings"
	"testing"

	"modelharbor/internal/domain"
)

// FR-POOL-050/051/052/053：账号预算/错峰自适应设置的校验与完整读回。

func TestProbeSettingsV2GetDefaultsAndRawKeys(t *testing.T) {
	env := newTestEnv(t)
	rec := env.do(t, env.root(), http.MethodGet, "/api/v1/admin/settings/probe", requestOptions{auth: true})
	if rec.Code != http.StatusOK {
		t.Fatalf("GET = %d (body=%s)", rec.Code, rec.Body.String())
	}
	got := decode[domain.ProbeSettings](t, rec)
	want := domain.DefaultProbeSettings()
	if got != want {
		t.Fatalf("defaults = %+v, want %+v", got, want)
	}
	if !got.AccountBudget.Enabled || got.AccountBudget.PerMinute != 4 || got.AccountBudget.PerHour != 60 ||
		!got.AccountBudget.LendingEnabled || !got.Scheduling.StaggerEnabled ||
		got.Scheduling.RevisitSafetyMinutes != 120 || got.Scheduling.LookaheadHours != 6 ||
		!got.Scheduling.AdaptiveRetryEnabled || got.Scheduling.FirstOnboardingBatch != 1 {
		t.Fatalf("v2 defaults = %+v", got)
	}
	var raw map[string]json.RawMessage
	if err := json.Unmarshal(rec.Body.Bytes(), &raw); err != nil {
		t.Fatalf("decode raw: %v", err)
	}
	for _, key := range []string{"accountBudget", "scheduling"} {
		if _, ok := raw[key]; !ok {
			t.Fatalf("GET missing %s: %s", key, rec.Body.String())
		}
	}
	if !strings.Contains(string(raw["accountBudget"]), `"perMinute":4`) ||
		!strings.Contains(string(raw["scheduling"]), `"adaptiveRetryEnabled":true`) {
		t.Fatalf("raw v2 settings = %s / %s", raw["accountBudget"], raw["scheduling"])
	}
}

func TestProbeSettingsV2PutPartialAndReadBack(t *testing.T) {
	env := newTestEnv(t)
	body := `{"accountBudget":{"perMinute":6,"siteCapPerHour":120,"lendingEnabled":false},` +
		`"scheduling":{"staggerEnabled":false,"priorityTargets":" 2|gpt-test|chat\n\n2|gpt-test|chat\n3|qwen-max|messages "}}`
	rec := env.do(t, env.root(), http.MethodPut, "/api/v1/admin/settings/probe", requestOptions{auth: true, body: body})
	if rec.Code != http.StatusOK {
		t.Fatalf("PUT = %d (body=%s)", rec.Code, rec.Body.String())
	}
	got := decode[domain.ProbeSettings](t, rec)
	defaults := domain.DefaultProbeSettings()
	if got.AccountBudget.PerMinute != 6 || got.AccountBudget.PerHour != defaults.AccountBudget.PerHour ||
		got.AccountBudget.SiteCapPerHour != 120 || got.AccountBudget.LendingEnabled ||
		got.AccountBudget.ReserveWindowMinutes != defaults.AccountBudget.ReserveWindowMinutes ||
		got.AccountBudget.FirstReservePercent != defaults.AccountBudget.FirstReservePercent {
		t.Fatalf("accountBudget partial result = %+v", got.AccountBudget)
	}
	if got.Scheduling.StaggerEnabled || got.Scheduling.RevisitSafetyMinutes != defaults.Scheduling.RevisitSafetyMinutes ||
		got.Scheduling.LookaheadHours != defaults.Scheduling.LookaheadHours ||
		!got.Scheduling.AdaptiveRetryEnabled ||
		got.Scheduling.PriorityTargets != "2|gpt-test|chat\n3|qwen-max|messages" {
		t.Fatalf("scheduling partial result = %+v", got.Scheduling)
	}
	rec = env.do(t, env.root(), http.MethodGet, "/api/v1/admin/settings/probe", requestOptions{auth: true})
	again := decode[domain.ProbeSettings](t, rec)
	if again != got {
		t.Fatalf("readback = %+v, want %+v", again, got)
	}
}

func TestProbeSettingsV2RejectsInvalidValues(t *testing.T) {
	env := newTestEnv(t)
	cases := []struct {
		name string
		body string
	}{
		{"perMinute zero", `{"accountBudget":{"perMinute":0}}`},
		{"perMinute too high", `{"accountBudget":{"perMinute":61}}`},
		{"perHour below perMinute", `{"accountBudget":{"perMinute":30,"perHour":10}}`},
		{"site cap minute too high", `{"accountBudget":{"siteCapPerMinute":601}}`},
		{"site cap hour too high", `{"accountBudget":{"siteCapPerHour":10001}}`},
		{"site cap hour below minute", `{"accountBudget":{"siteCapPerMinute":10,"siteCapPerHour":5}}`},
		{"reserve window zero", `{"accountBudget":{"reserveWindowMinutes":0}}`},
		{"first reserve negative", `{"accountBudget":{"firstReservePercent":-1}}`},
		{"first reserve too high", `{"accountBudget":{"firstReservePercent":101}}`},
		{"safety negative", `{"scheduling":{"revisitSafetyMinutes":-1}}`},
		{"safety too high", `{"scheduling":{"revisitSafetyMinutes":1441}}`},
		{"lookahead negative", `{"scheduling":{"lookaheadHours":-1}}`},
		{"lookahead too high", `{"scheduling":{"lookaheadHours":73}}`},
		{"recent use negative", `{"scheduling":{"priorityRecentUseDays":-1}}`},
		{"recent use too high", `{"scheduling":{"priorityRecentUseDays":91}}`},
		{"onboarding batch negative", `{"scheduling":{"firstOnboardingBatch":-1}}`},
		{"onboarding batch too high", `{"scheduling":{"firstOnboardingBatch":51}}`},
		{"priority target missing protocol", `{"scheduling":{"priorityTargets":"1|gpt-test"}}`},
		{"priority target zero id", `{"scheduling":{"priorityTargets":"0|gpt-test|chat"}}`},
		{"priority target empty model", `{"scheduling":{"priorityTargets":"1||chat"}}`},
		{"priority target malformed second line", `{"scheduling":{"priorityTargets":"1|gpt-test|chat\nbad"}}`},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			rec := env.do(t, env.root(), http.MethodPut, "/api/v1/admin/settings/probe", requestOptions{auth: true, body: tc.body})
			if rec.Code != http.StatusBadRequest {
				t.Fatalf("PUT = %d, want 400 (body=%s)", rec.Code, rec.Body.String())
			}
			if code := errorCode(t, rec); code != "invalid_probe_settings" {
				t.Fatalf("code = %q, want invalid_probe_settings", code)
			}
		})
	}
	// 拒绝的请求不得落库。
	rec := env.do(t, env.root(), http.MethodGet, "/api/v1/admin/settings/probe", requestOptions{auth: true})
	if got := decode[domain.ProbeSettings](t, rec); got != domain.DefaultProbeSettings() {
		t.Fatalf("invalid updates changed settings: %+v", got)
	}
}
