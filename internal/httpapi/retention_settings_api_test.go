package httpapi

import (
	"net/http"
	"testing"

	"modelharbor/internal/domain"
)

func TestRetentionSettingsDefaultsAndPut(t *testing.T) {
	env := newTestEnv(t)
	rec := env.do(t, env.root(), http.MethodGet, "/api/v1/admin/settings/retention", requestOptions{auth: true})
	if rec.Code != http.StatusOK {
		t.Fatalf("GET /settings/retention = %d, want 200 (body=%s)", rec.Code, rec.Body.String())
	}
	got := decode[domain.RequestLogRetentionSettings](t, rec)
	if got.RequestLogRetentionDays != domain.RequestLogRetentionDaysDefault {
		t.Fatalf("default retention = %+v, want %d", got, domain.RequestLogRetentionDaysDefault)
	}

	rec = env.do(t, env.root(), http.MethodPut, "/api/v1/admin/settings/retention", requestOptions{
		auth: true, body: `{"requestLogRetentionDays":12}`,
	})
	if rec.Code != http.StatusOK {
		t.Fatalf("PUT /settings/retention = %d, want 200 (body=%s)", rec.Code, rec.Body.String())
	}
	got = decode[domain.RequestLogRetentionSettings](t, rec)
	if got.RequestLogRetentionDays != 12 {
		t.Fatalf("PUT retention = %+v, want 12", got)
	}

	rec = env.do(t, env.root(), http.MethodGet, "/api/v1/admin/settings/retention", requestOptions{auth: true})
	got = decode[domain.RequestLogRetentionSettings](t, rec)
	if rec.Code != http.StatusOK || got.RequestLogRetentionDays != 12 {
		t.Fatalf("GET retention after PUT = %d %+v, want 12", rec.Code, got)
	}
}

func TestRetentionSettingsRejectsInvalidValues(t *testing.T) {
	env := newTestEnv(t)
	cases := []struct {
		name string
		body string
		code string
	}{
		{"zero", `{"requestLogRetentionDays":0}`, "invalid_log_retention"},
		{"negative", `{"requestLogRetentionDays":-1}`, "invalid_log_retention"},
		{"too large", `{"requestLogRetentionDays":3651}`, "invalid_log_retention"},
		{"missing field", `{}`, "invalid_json"},
		{"wrong type", `{"requestLogRetentionDays":"30"}`, "invalid_json"},
		{"unknown field", `{"requestLogRetentionDays":30,"other":1}`, "invalid_json"},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			rec := env.do(t, env.root(), http.MethodPut, "/api/v1/admin/settings/retention", requestOptions{
				auth: true, body: tc.body,
			})
			if rec.Code != http.StatusBadRequest {
				t.Fatalf("PUT = %d, want 400 (body=%s)", rec.Code, rec.Body.String())
			}
			if code := errorCode(t, rec); code != tc.code {
				t.Fatalf("error code = %q, want %q", code, tc.code)
			}
		})
	}
	rec := env.do(t, env.root(), http.MethodGet, "/api/v1/admin/settings/retention", requestOptions{auth: true})
	got := decode[domain.RequestLogRetentionSettings](t, rec)
	if got.RequestLogRetentionDays != domain.RequestLogRetentionDaysDefault {
		t.Fatalf("invalid requests must not change setting: %+v", got)
	}
}

func TestRetentionSettingsRequiresAdmin(t *testing.T) {
	env := newTestEnv(t)
	rec := env.do(t, env.root(), http.MethodGet, "/api/v1/admin/settings/retention", requestOptions{})
	if rec.Code != http.StatusUnauthorized {
		t.Fatalf("unauthenticated GET = %d, want 401", rec.Code)
	}
}
