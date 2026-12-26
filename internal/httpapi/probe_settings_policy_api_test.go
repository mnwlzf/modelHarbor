package httpapi

import (
	"net/http"
	"testing"

	"modelharbor/internal/domain"
)

// FR-POOL-048/049：图像类参数与文本热门策略可独立保存；PUT 的嵌套子集合并
// 不覆盖未提供的字段，越界仍统一 400 invalid_probe_settings 且不落库。
func TestProbeSettingsPolicyNestedPartialAndValidation(t *testing.T) {
	env := newTestEnv(t)
	rec := env.do(t, env.root(), http.MethodPut, "/api/v1/admin/settings/probe", requestOptions{
		auth: true,
		body: `{
			"imagePolicy":{"enabled":false,"validityHours":72,"firstValidityHours":96,
			  "trafficDelayMinutes":0,"maxRecoveryAttempts":5,"coverageK":2},
			"textHot":{"enabled":true,"min24hSuccess":7,"min7dSuccess":14,"freshHours":12}
		}`,
	})
	if rec.Code != http.StatusOK {
		t.Fatalf("PUT nested policy = %d, body=%s", rec.Code, rec.Body.String())
	}
	got := decode[domain.ProbeSettings](t, rec)
	if got.ImagePolicy.Enabled || got.ImagePolicy.ValidityHours != 72 ||
		got.ImagePolicy.FirstValidityHours != 96 || got.ImagePolicy.TrafficDelayMinutes != 0 ||
		got.ImagePolicy.MaxRecoveryAttempts != 5 || got.ImagePolicy.CoverageK != 2 {
		t.Fatalf("imagePolicy = %+v", got.ImagePolicy)
	}
	if !got.TextHot.Enabled || got.TextHot.Min24hSuccess != 7 || got.TextHot.Min7dSuccess != 14 ||
		got.TextHot.FreshHours != 12 {
		t.Fatalf("textHot = %+v", got.TextHot)
	}
	// 未提供的旧平铺字段保持默认；文本类不受图像类字段影响。
	if got.ActiveValidityHours != 24 || got.TrafficDelayMinutes != 10 {
		t.Fatalf("text/legacy settings changed by image policy: %+v", got)
	}

	// 只提交嵌套图像子集：其余图像字段保持；文本热门也保持。
	rec = env.do(t, env.root(), http.MethodPut, "/api/v1/admin/settings/probe", requestOptions{
		auth: true, body: `{"imagePolicy":{"coverageK":3}}`,
	})
	if rec.Code != http.StatusOK {
		t.Fatalf("PUT nested subset = %d, body=%s", rec.Code, rec.Body.String())
	}
	got = decode[domain.ProbeSettings](t, rec)
	if got.ImagePolicy.CoverageK != 3 || got.ImagePolicy.ValidityHours != 72 ||
		got.ImagePolicy.Enabled || got.TextHot.Min24hSuccess != 7 {
		t.Fatalf("nested partial did not preserve siblings: %+v", got)
	}

	invalid := []string{
		`{"imagePolicy":{"validityHours":0}}`,
		`{"imagePolicy":{"firstValidityHours":0}}`,
		`{"imagePolicy":{"trafficDelayMinutes":-1}}`,
		`{"imagePolicy":{"maxRecoveryAttempts":-1}}`,
		`{"imagePolicy":{"coverageK":-1}}`,
		`{"imagePolicy":{"coverageK":101}}`,
		`{"textHot":{"min24hSuccess":20,"min7dSuccess":10}}`,
		`{"textHot":{"freshHours":0}}`,
	}
	for _, body := range invalid {
		rec = env.do(t, env.root(), http.MethodPut, "/api/v1/admin/settings/probe", requestOptions{
			auth: true, body: body,
		})
		if rec.Code != http.StatusBadRequest || errorCode(t, rec) != "invalid_probe_settings" {
			t.Fatalf("invalid body %s => %d %s", body, rec.Code, rec.Body.String())
		}
	}
}
