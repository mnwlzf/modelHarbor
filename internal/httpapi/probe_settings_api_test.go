package httpapi

import (
	"encoding/json"
	"net/http"
	"strings"
	"testing"

	"modelharbor/internal/domain"
)

// 全局探测策略端点（FR-POOL-038/039；DEC-014）：GET 返回默认值、PUT 接受子集、
// 非法值明确拒绝（invalid_probe_settings），不静默夹紧。

func TestProbeSettingsGetDefaults(t *testing.T) {
	env := newTestEnv(t)
	rec := env.do(t, env.root(), http.MethodGet, "/api/v1/admin/settings/probe", requestOptions{auth: true})
	if rec.Code != http.StatusOK {
		t.Fatalf("GET /settings/probe = %d，期望 200（body=%s）", rec.Code, rec.Body.String())
	}
	got := decode[domain.ProbeSettings](t, rec)
	if got != domain.DefaultProbeSettings() {
		t.Fatalf("未保存过设置时必须返回默认值：%+v", got)
	}
	// 新字段必须按契约的 camelCase JSON 名返回，且默认值与旧常量一致。
	var raw map[string]json.RawMessage
	if err := json.Unmarshal(rec.Body.Bytes(), &raw); err != nil {
		t.Fatalf("响应不是合法 JSON：%v", err)
	}
	defaults := domain.DefaultProbeSettings()
	if defaults.ActiveEnabled != true || defaults.ActiveIntervalSeconds != 15 ||
		defaults.ActiveConcurrency != 3 || defaults.ActiveTimeoutSeconds != 45 ||
		defaults.ActiveSiteRatePerMinute != 2 || defaults.ActiveSiteRatePerHour != 30 ||
		defaults.ActiveValidityHours != 24 {
		t.Fatalf("主动探测默认值不符合契约：%+v", defaults)
	}
	wantRaw := map[string]string{
		"activeEnabled": "true", "activeIntervalSeconds": "15", "activeConcurrency": "3",
		"activeTimeoutSeconds": "45", "activeSiteRatePerMinute": "2",
		"activeSiteRatePerHour": "30", "activeValidityHours": "24",
	}
	for key, want := range wantRaw {
		value, ok := raw[key]
		if !ok {
			t.Fatalf("GET 响应缺少字段 %q：%s", key, rec.Body.String())
		}
		if got := strings.TrimSpace(string(value)); got != want {
			t.Fatalf("GET 响应 %s = %s，期望 %s", key, got, want)
		}
	}
}

func TestProbeSettingsPutPartialKeepsOtherFields(t *testing.T) {
	env := newTestEnv(t)
	rec := env.do(t, env.root(), http.MethodPut, "/api/v1/admin/settings/probe", requestOptions{
		auth: true,
		body: `{"trafficDelayMinutes":0,"firstConcurrency":5,"firstEnabled":false}`,
	})
	if rec.Code != http.StatusOK {
		t.Fatalf("PUT /settings/probe = %d，期望 200（body=%s）", rec.Code, rec.Body.String())
	}
	got := decode[domain.ProbeSettings](t, rec)
	if got.TrafficDelayMinutes != 0 || got.FirstConcurrency != 5 || got.FirstEnabled {
		t.Fatalf("PUT 未按请求生效：%+v", got)
	}
	if got.FirstSiteRatePerMinute != domain.DefaultProbeSettings().FirstSiteRatePerMinute {
		t.Fatalf("未提供的字段必须保持原值：%+v", got)
	}
	// 旧客户端只提交旧字段时，新字段保持默认值并完整返回。
	if !got.ActiveEnabled || got.ActiveIntervalSeconds != 15 || got.ActiveConcurrency != 3 ||
		got.ActiveTimeoutSeconds != 45 || got.ActiveSiteRatePerMinute != 2 ||
		got.ActiveSiteRatePerHour != 30 || got.ActiveValidityHours != 24 {
		t.Fatalf("未提供的 active* 字段必须保持默认值：%+v", got)
	}

	// 只更新部分 active 字段：其余 active 字段与首探字段都不变。
	rec = env.do(t, env.root(), http.MethodPut, "/api/v1/admin/settings/probe", requestOptions{
		auth: true,
		body: `{"activeEnabled":false,"activeConcurrency":5}`,
	})
	if rec.Code != http.StatusOK {
		t.Fatalf("PUT active 子集 = %d，期望 200（body=%s）", rec.Code, rec.Body.String())
	}
	got = decode[domain.ProbeSettings](t, rec)
	if got.ActiveEnabled || got.ActiveConcurrency != 5 {
		t.Fatalf("PUT active 子集未生效：%+v", got)
	}
	if got.ActiveIntervalSeconds != 15 || got.ActiveTimeoutSeconds != 45 ||
		got.ActiveSiteRatePerMinute != 2 || got.ActiveSiteRatePerHour != 30 ||
		got.ActiveValidityHours != 24 {
		t.Fatalf("未提供的 active 字段必须保持原值：%+v", got)
	}
	if got.TrafficDelayMinutes != 0 || got.FirstConcurrency != 5 || got.FirstEnabled ||
		got.FirstSiteRatePerMinute != domain.DefaultProbeSettings().FirstSiteRatePerMinute {
		t.Fatalf("更新 active 字段不得改动首探/延迟字段：%+v", got)
	}

	// 显式 0 必须能保存并读回（0 = 关闭延迟），不能被当成"未提供"。
	rec = env.do(t, env.root(), http.MethodGet, "/api/v1/admin/settings/probe", requestOptions{auth: true})
	if rec.Code != http.StatusOK {
		t.Fatalf("GET = %d", rec.Code)
	}
	again := decode[domain.ProbeSettings](t, rec)
	if again.TrafficDelayMinutes != 0 || again.FirstEnabled || again.ActiveEnabled ||
		again.ActiveConcurrency != 5 {
		t.Fatalf("读回与保存不一致：%+v", again)
	}
}

// 新 active* 字段：PUT 完整对象保存并回读；边界值（最小值与最大值）都合法。
func TestProbeSettingsActiveFieldsSaveAndReadBack(t *testing.T) {
	env := newTestEnv(t)
	cases := []struct {
		name string
		body string
		want func(domain.ProbeSettings) bool
	}{
		{
			name: "最大值",
			body: `{"activeEnabled":false,"activeIntervalSeconds":300,"activeConcurrency":16,` +
				`"activeTimeoutSeconds":120,"activeSiteRatePerMinute":60,"activeSiteRatePerHour":1000,` +
				`"activeValidityHours":720}`,
			want: func(s domain.ProbeSettings) bool {
				return !s.ActiveEnabled && s.ActiveIntervalSeconds == 300 && s.ActiveConcurrency == 16 &&
					s.ActiveTimeoutSeconds == 120 && s.ActiveSiteRatePerMinute == 60 &&
					s.ActiveSiteRatePerHour == 1000 && s.ActiveValidityHours == 720
			},
		},
		{
			name: "最小值与相等速率",
			body: `{"activeEnabled":true,"activeIntervalSeconds":1,"activeConcurrency":1,` +
				`"activeTimeoutSeconds":5,"activeSiteRatePerMinute":1,"activeSiteRatePerHour":1,` +
				`"activeValidityHours":1}`,
			want: func(s domain.ProbeSettings) bool {
				return s.ActiveEnabled && s.ActiveIntervalSeconds == 1 && s.ActiveConcurrency == 1 &&
					s.ActiveTimeoutSeconds == 5 && s.ActiveSiteRatePerMinute == 1 &&
					s.ActiveSiteRatePerHour == 1 && s.ActiveValidityHours == 1
			},
		},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			rec := env.do(t, env.root(), http.MethodPut, "/api/v1/admin/settings/probe", requestOptions{
				auth: true, body: tc.body,
			})
			if rec.Code != http.StatusOK {
				t.Fatalf("PUT = %d，期望 200（body=%s）", rec.Code, rec.Body.String())
			}
			got := decode[domain.ProbeSettings](t, rec)
			if !tc.want(got) {
				t.Fatalf("PUT 返回与请求不一致：%+v", got)
			}
			// GET 读回必须与 PUT 返回完全一致，且其它字段仍为默认值。
			rec = env.do(t, env.root(), http.MethodGet, "/api/v1/admin/settings/probe", requestOptions{auth: true})
			if rec.Code != http.StatusOK {
				t.Fatalf("GET = %d，期望 200（body=%s）", rec.Code, rec.Body.String())
			}
			again := decode[domain.ProbeSettings](t, rec)
			if again != got {
				t.Fatalf("GET 读回 = %+v，PUT 返回 = %+v", again, got)
			}
			// 本次只提交 active*，首探/延迟字段必须保持默认值。
			defaults := domain.DefaultProbeSettings()
			if again.TrafficDelayMinutes != defaults.TrafficDelayMinutes ||
				again.FirstEnabled != defaults.FirstEnabled ||
				again.FirstIntervalSeconds != defaults.FirstIntervalSeconds ||
				again.FirstConcurrency != defaults.FirstConcurrency ||
				again.FirstTimeoutSeconds != defaults.FirstTimeoutSeconds ||
				again.FirstSiteRatePerMinute != defaults.FirstSiteRatePerMinute ||
				again.FirstSiteRatePerHour != defaults.FirstSiteRatePerHour ||
				again.FirstValidityHours != defaults.FirstValidityHours {
				t.Fatalf("PUT active* 不应改动首探/延迟字段：%+v", again)
			}
		})
	}
}

func TestProbeSettingsRejectsInvalidValues(t *testing.T) {
	env := newTestEnv(t)
	cases := []struct {
		name string
		body string
		code string
	}{
		{"越界", `{"firstConcurrency":99}`, "invalid_probe_settings"},
		{"负数", `{"trafficDelayMinutes":-1}`, "invalid_probe_settings"},
		{"每小时小于每分钟", `{"firstSiteRatePerMinute":30,"firstSiteRatePerHour":10}`, "invalid_probe_settings"},
		{"主动探测每小时间隔下界", `{"activeIntervalSeconds":0}`, "invalid_probe_settings"},
		{"主动探测每小时间隔上界", `{"activeIntervalSeconds":301}`, "invalid_probe_settings"},
		{"主动探测并发下界", `{"activeConcurrency":0}`, "invalid_probe_settings"},
		{"主动探测并发上界", `{"activeConcurrency":17}`, "invalid_probe_settings"},
		{"主动探测超时下界", `{"activeTimeoutSeconds":4}`, "invalid_probe_settings"},
		{"主动探测超时上界", `{"activeTimeoutSeconds":121}`, "invalid_probe_settings"},
		{"主动探测每分钟下界", `{"activeSiteRatePerMinute":0}`, "invalid_probe_settings"},
		{"主动探测每分钟上界", `{"activeSiteRatePerMinute":61}`, "invalid_probe_settings"},
		{"主动探测每小时下界", `{"activeSiteRatePerHour":0}`, "invalid_probe_settings"},
		{"主动探测每小时上界", `{"activeSiteRatePerHour":1001}`, "invalid_probe_settings"},
		{"主动探测有效期下界", `{"activeValidityHours":0}`, "invalid_probe_settings"},
		{"主动探测有效期上界", `{"activeValidityHours":721}`, "invalid_probe_settings"},
		{"主动探测每小时小于每分钟", `{"activeSiteRatePerMinute":30,"activeSiteRatePerHour":10}`, "invalid_probe_settings"},
		{"没有可更新字段", `{}`, "invalid_json"},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			rec := env.do(t, env.root(), http.MethodPut, "/api/v1/admin/settings/probe", requestOptions{
				auth: true, body: tc.body,
			})
			if rec.Code != http.StatusBadRequest {
				t.Fatalf("PUT = %d，期望 400（body=%s）", rec.Code, rec.Body.String())
			}
			if code := errorCode(t, rec); code != tc.code {
				t.Fatalf("错误码 = %q，期望 %q", code, tc.code)
			}
		})
	}

	// 被拒绝的请求不得落库。
	rec := env.do(t, env.root(), http.MethodGet, "/api/v1/admin/settings/probe", requestOptions{auth: true})
	got := decode[domain.ProbeSettings](t, rec)
	if got != domain.DefaultProbeSettings() {
		t.Fatalf("非法请求不应改变设置：%+v", got)
	}
}

func TestProbeSettingsRequiresAdmin(t *testing.T) {
	env := newTestEnv(t)
	rec := env.do(t, env.root(), http.MethodGet, "/api/v1/admin/settings/probe", requestOptions{})
	if rec.Code != http.StatusUnauthorized {
		t.Fatalf("无令牌 GET = %d，期望 401", rec.Code)
	}
}
