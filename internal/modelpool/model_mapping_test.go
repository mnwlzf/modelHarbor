package modelpool

import (
	"context"
	"testing"
)

// FR-POOL-036/037：探测通过后的路由按大小写归一，渠道保留各 Key 的原始上游模型名。
// DEC-042：别名不再全局合并；Key 级映射在网关请求时按 Key 解析。
func TestOnPassedCanonicalRouteKeepsRawUpstreamChannels(t *testing.T) {
	h := newHarness(t, "http://127.0.0.1:1", Options{})
	ctx := context.Background()
	if err := h.worker.OnPassed(ctx, h.token, "DeepSeek-V4.1-Flash", "chat"); err != nil {
		t.Fatalf("OnPassed upper-case raw: %v", err)
	}
	if err := h.worker.OnPassed(ctx, h.token, "deepseek-v4.1-flash", "chat"); err != nil {
		t.Fatalf("OnPassed lower-case raw: %v", err)
	}
	if err := h.worker.OnPassed(ctx, h.token, "Vendor-Flash", "chat"); err != nil {
		t.Fatalf("OnPassed separate raw model: %v", err)
	}

	routes, err := h.store.ListRoutes(ctx)
	if err != nil {
		t.Fatalf("list routes: %v", err)
	}
	if len(routes) != 2 || routes[0].Name != "deepseek-v4.1-flash" || routes[1].Name != "vendor-flash" {
		t.Fatalf("routes = %+v, want base-normalized routes without global alias merge", routes)
	}
	if len(routes[0].Channels) != 2 {
		t.Fatalf("channels = %+v, want 2 raw upstream variants on one case-normalized route", routes[0].Channels)
	}
	raw := map[string]bool{}
	for _, ch := range routes[0].Channels {
		raw[ch.UpstreamModel] = true
	}
	for _, want := range []string{"DeepSeek-V4.1-Flash", "deepseek-v4.1-flash"} {
		if !raw[want] {
			t.Fatalf("raw upstream channel %q missing: %+v", want, routes[0].Channels)
		}
	}
}
