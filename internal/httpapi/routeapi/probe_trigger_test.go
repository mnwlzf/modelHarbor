package routeapi

import (
	"context"
	"net/http"
	"testing"
	"time"

	"modelharbor/internal/domain"
)

// TestProbeTriggerEndpointTargetsOneRow 覆盖 FR-POOL-044 的定向复测接口：
// 只接受明确原生/转换目标，成功返回 1 分钟有效；未知目标与首探 pending 行明确拒绝。
func TestProbeTriggerEndpointTargetsOneRow(t *testing.T) {
	f := newAPIFixture(t, 1)
	path := "/api/v1/admin/tokens/" + strconvI(int(f.token.ID)) + "/probes/trigger"

	rec := f.do(t, http.MethodPost, path, map[string]any{"model": "GPT-TEST", "protocol": domain.ProtocolChat})
	if rec.Code != http.StatusOK {
		t.Fatalf("trigger native status = %d body=%s, want 200", rec.Code, rec.Body.String())
	}
	body := decodeEnvelope(t, rec)
	if body["triggered"] != true || body["model"] != f.model || body["protocol"] != domain.ProtocolChat ||
		body["expiresInSeconds"] != float64(60) {
		t.Fatalf("trigger native body = %v", body)
	}

	cases := []struct {
		name string
		body map[string]any
		code int
		err  string
	}{
		{"missing model", map[string]any{"protocol": domain.ProtocolChat}, http.StatusBadRequest, domain.CodeInvalidProbeTarget},
		{"bad protocol", map[string]any{"model": f.model, "protocol": "bogus"}, http.StatusBadRequest, domain.CodeInvalidProbeTarget},
		{"partial conversion", map[string]any{"model": f.model, "clientProtocol": domain.ProtocolMessages}, http.StatusBadRequest, domain.CodeInvalidProbeTarget},
		{"same conversion protocols", map[string]any{"model": f.model, "clientProtocol": domain.ProtocolChat, "upstreamProtocol": domain.ProtocolChat}, http.StatusBadRequest, domain.CodeInvalidProbeTarget},
		{"unknown native target", map[string]any{"model": "missing-model", "protocol": domain.ProtocolChat}, http.StatusNotFound, domain.CodeProbeTargetNotFound},
		{"unknown conversion target", map[string]any{"model": f.model, "clientProtocol": domain.ProtocolMessages, "upstreamProtocol": domain.ProtocolChat}, http.StatusNotFound, domain.CodeProbeTargetNotFound},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			rec := f.do(t, http.MethodPost, path, tc.body)
			if rec.Code != tc.code {
				t.Fatalf("status = %d body=%s, want %d", rec.Code, rec.Body.String(), tc.code)
			}
			env := decodeEnvelope(t, rec)
			if env["errorCode"] != tc.err && env["code"] != tc.err {
				// 兼容 httpx 错误信封字段名；只看稳定码，不依赖文案。
				if errObj, ok := env["error"].(map[string]any); !ok || (errObj["code"] != tc.err && errObj["errorCode"] != tc.err) {
					t.Fatalf("error code in %s, want %s", rec.Body.String(), tc.err)
				}
			}
		})
	}

	// 首探队列拥有的 pending 行不能被定向人工接口抢走；首个验证仍走独立首探队列。
	ctx := context.Background()
	now := time.Now().UTC()
	due := now.Add(time.Hour)
	if err := f.store.UpsertProbe(ctx, domain.Probe{
		TokenID: f.token.ID, Model: "gpt-pending", Protocol: domain.ProtocolChat,
		Status: domain.ProbePending, Owner: domain.ProbeOwnerFirst, NextAt: &due,
	}); err != nil {
		t.Fatalf("seed pending first probe: %v", err)
	}
	rec = f.do(t, http.MethodPost, path, map[string]any{"model": "gpt-pending", "protocol": domain.ProtocolChat})
	if rec.Code != http.StatusConflict {
		t.Fatalf("pending first-owned target status = %d body=%s, want 409", rec.Code, rec.Body.String())
	}
}
