package gateway

import (
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	"modelharbor/internal/domain"
	"modelharbor/internal/mockupstream"
	"modelharbor/internal/secure"
)

// FR-POOL-040 / DEC-042：Key 级映射端到端。
// 同名请求在 K1 命中显式映射走目标路由，K2 无规则仍直通；上游仍由通道原名发送；
// 请求快照同时保留 requestedModel 与 routed model；目标停用时不回退原模型。
func TestGatewayKeyScopedModelMappingEndToEnd(t *testing.T) {
	env, upstream := newMockEnv(t, mockupstream.Options{})
	ctx := env.ctx
	now := env.clock.Now()
	const targetModel = "target-model"
	targetRoute, err := env.store.CreateRoute(ctx, targetModel, domain.StrategyPriority)
	if err != nil {
		t.Fatalf("create target route: %v", err)
	}
	token := env.tokens[0]
	targetChannelID, err := env.store.UpsertChannel(ctx, targetRoute.ID, token.ID, testUpstreamModel, 0)
	if err != nil {
		t.Fatalf("create target channel: %v", err)
	}
	if err := env.store.UpdateChannelSettings(ctx, targetChannelID, domain.ChannelGatewaySettings{
		ChannelID: targetChannelID, InputPriceMicro: microPtr(testInputPriceMicro),
		OutputPriceMicro: microPtr(testOutputPriceMicro), PriceSource: "manual",
	}); err != nil {
		t.Fatalf("update target channel: %v", err)
	}
	const secondSecret = "sk-test-second-downstream-key-0002"
	cipher, err := env.vault.Encrypt(secondSecret)
	if err != nil {
		t.Fatalf("encrypt second key: %v", err)
	}
	key2, err := env.store.CreateKey(ctx, domain.KeyPolicy{Name: "other-key", Enabled: true}, secure.Hash(secondSecret), cipher)
	if err != nil {
		t.Fatalf("create second key: %v", err)
	}
	aliasRule, err := env.store.CreateKeyModelMapping(ctx, env.keyID, "Alias-Public", targetModel, now)
	if err != nil {
		t.Fatalf("create alias mapping: %v", err)
	}
	if aliasRule.SourceModel != "alias-public" || aliasRule.TargetModel != targetModel {
		t.Fatalf("normalized mapping = %+v", aliasRule)
	}
	publicRule, err := env.store.CreateKeyModelMapping(ctx, env.keyID, testPublicModel, targetModel, now)
	if err != nil {
		t.Fatalf("create public mapping: %v", err)
	}
	// 同一请求名在另一把 Key 下可以独立配置（这里无需配置，直接直通）。
	secondHeaders := map[string]string{"Authorization": "Bearer " + secondSecret}

	// 1) K1 用不在路由目录中的别名请求 → 单跳到 target-model；上游仍收到通道原始名 upstream-model。
	rec := env.post(t, "/v1/chat/completions", `{"model":"alias-public","messages":[{"role":"user","content":"hi"}]}`)
	if rec.Code != http.StatusOK {
		t.Fatalf("mapped alias status = %d body=%s", rec.Code, rec.Body.String())
	}
	payload := decodeChatSuccess(t, rec)
	if payload["model"] != targetModel {
		t.Fatalf("mapped response model = %v, want %v", payload["model"], targetModel)
	}
	if sent := upstream.LastRequest(); !strings.Contains(string(sent.Body), `"model":"`+testUpstreamModel+`"`) {
		t.Fatalf("upstream did not keep raw channel model: %s", sent.Body)
	}
	records := env.requests(t)
	if len(records) != 1 {
		t.Fatalf("requests = %d, want 1", len(records))
	}
	first := records[0]
	if first.KeyID != env.keyID || first.Data.RequestedModel != "alias-public" || first.Data.Model != targetModel ||
		first.Data.AppliedModelMapping == nil || first.Data.AppliedModelMapping.ID != aliasRule.ID ||
		first.Data.AppliedModelMapping.SourceModel != "alias-public" || first.Data.AppliedModelMapping.TargetModel != targetModel {
		t.Fatalf("mapped request snapshot = key %d data %+v applied %+v", first.KeyID, first.Data, first.Data.AppliedModelMapping)
	}

	// 2) K2 没有规则：大小写归一只做基础规范，响应/记录仍为 public-model，不命中 K1 的规则。
	rec = env.postWithHeaders(t, "/v1/chat/completions",
		`{"model":"Public-Model","messages":[{"role":"user","content":"hi"}]}`, secondHeaders)
	if rec.Code != http.StatusOK {
		t.Fatalf("second key direct status = %d body=%s", rec.Code, rec.Body.String())
	}
	payload = decodeChatSuccess(t, rec)
	if payload["model"] != testPublicModel {
		t.Fatalf("second key response model = %v, want %v", payload["model"], testPublicModel)
	}
	records = env.requests(t)
	var second domain.RequestRecord
	for _, r := range records {
		if r.KeyID == key2.ID {
			second = r
		}
	}
	if second.ID == 0 || second.Data.Model != testPublicModel || second.Data.RequestedModel != testPublicModel || second.Data.AppliedModelMapping != nil {
		t.Fatalf("second key record = %+v, want direct public-model without applied mapping", second)
	}
	if sent := upstream.LastRequest(); !strings.Contains(string(sent.Body), `"model":"`+testUpstreamModel+`"`) {
		t.Fatalf("direct upstream raw channel model changed: %s", sent.Body)
	}

	// 3) /v1/models：K1 暴露显式映射源名，K2 不暴露。
	k1Models := env.get(t, "/v1/models").Body.String()
	if !strings.Contains(k1Models, `"id":"alias-public"`) || !strings.Contains(k1Models, `"id":"target-model"`) {
		t.Fatalf("K1 models missing mapped alias/target: %s", k1Models)
	}
	req := httptest.NewRequest(http.MethodGet, "/v1/models", nil)
	req.Header.Set("Authorization", secondHeaders["Authorization"])
	modelsRec := httptest.NewRecorder()
	env.mux.ServeHTTP(modelsRec, req)
	secondModels := modelsRec.Body.String()
	if strings.Contains(secondModels, `"id":"alias-public"`) {
		t.Fatalf("K2 models leaked K1-only alias: %s", secondModels)
	}
	if !strings.Contains(secondModels, `"id":"public-model"`) {
		t.Fatalf("K2 models missing its own visible route: %s", secondModels)
	}

	// 4) 目标路由停用：K1 的 public-model 显式映射必须失败，不得回退到仍然健康的原路由 public-model。
	if err := env.store.SetRouteEnabled(ctx, targetRoute.ID, false); err != nil {
		t.Fatalf("disable target route: %v", err)
	}
	countBefore := len(env.requests(t))
	rec = env.post(t, "/v1/chat/completions", `{"model":"public-model","messages":[{"role":"user","content":"hi"}]}`)
	if rec.Code == http.StatusOK {
		t.Fatalf("mapped request to disabled target must not succeed via fallback: %s", rec.Body.String())
	}
	if len(env.requests(t)) != countBefore {
		t.Fatalf("planning failure unexpectedly created a request record")
	}
	// K2 仍可直通原路由，证明隔离不依赖目标路由健康。
	rec = env.postWithHeaders(t, "/v1/chat/completions",
		`{"model":"public-model","messages":[{"role":"user","content":"hi"}]}`, secondHeaders)
	if rec.Code != http.StatusOK {
		t.Fatalf("second key should remain healthy while K1 target disabled: %d %s", rec.Code, rec.Body.String())
	}

	// 5) 恢复目标并删除 K1 的 public-model 规则 → 立即恢复直通；历史命中快照仍保留。
	if err := env.store.SetRouteEnabled(ctx, targetRoute.ID, true); err != nil {
		t.Fatalf("enable target route: %v", err)
	}
	if err := env.store.DeleteKeyModelMapping(ctx, publicRule.ID); err != nil {
		t.Fatalf("delete mapping: %v", err)
	}
	rec = env.post(t, "/v1/chat/completions", `{"model":"public-model","messages":[{"role":"user","content":"hi"}]}`)
	if rec.Code != http.StatusOK {
		t.Fatalf("passthrough after delete = %d %s", rec.Code, rec.Body.String())
	}
	if payload = decodeChatSuccess(t, rec); payload["model"] != testPublicModel {
		t.Fatalf("response after delete = %v, want direct %v", payload["model"], testPublicModel)
	}
	all := env.requests(t)
	var latest domain.RequestRecord
	for _, r := range all {
		if r.ID > latest.ID {
			latest = r
		}
	}
	if latest.KeyID != env.keyID || latest.Data.Model != testPublicModel || latest.Data.RequestedModel != testPublicModel || latest.Data.AppliedModelMapping != nil {
		t.Fatalf("direct record after delete = %+v", latest.Data)
	}
	// alias-public 规则仍在，K1 继续有效；这验证只删除了一条独立规则。
	rec = env.post(t, "/v1/chat/completions", `{"model":"alias-public","messages":[{"role":"user","content":"hi"}]}`)
	if rec.Code != http.StatusOK {
		t.Fatalf("remaining alias mapping should still work: %d %s", rec.Code, rec.Body.String())
	}
}
