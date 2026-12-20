package modelpool

import (
	"context"
	"testing"
	"time"

	"modelharbor/internal/domain"
	"modelharbor/internal/persistence"
)

// FR-UP-006：本地停用的 Key 不参与模型池维护（补探、转换排期、旧证据维护渠道、目录对账）。
func TestMaintainSkipsDisabledToken(t *testing.T) {
	h := newHarness(t, "http://127.0.0.1:1", Options{})
	h.setPoolConfig(t, func(cfg *domain.ModelPoolConfig) { cfg.Protocols = []string{domain.ProtocolChat} })
	h.setModels(t, "m1")
	ctx := context.Background()
	now := h.clock.Now()
	tested := now.Add(-time.Hour)
	valid := now.Add(24 * time.Hour)
	h.seedActiveProbe(t, domain.Probe{
		Model: "m1", Protocol: domain.ProtocolChat, Status: domain.ProbePassed,
		TestedAt: &tested, ValidUntil: &valid,
	})

	if err := h.store.SetTokenEnabled(ctx, h.token.ID, false); err != nil {
		t.Fatalf("disable token: %v", err)
	}
	if err := h.worker.Maintain(ctx, now); err != nil {
		t.Fatalf("maintain disabled token: %v", err)
	}
	routes, err := h.store.ListRoutes(ctx)
	if err != nil {
		t.Fatalf("list routes: %v", err)
	}
	if len(routes) != 0 {
		t.Fatalf("disabled token maintained routes/channels from old evidence: %+v", routes)
	}
	if h.adapter.callCount() != 0 {
		t.Fatalf("maintain made %d upstream calls for disabled token", h.adapter.callCount())
	}

	// 重新启用后下一轮维护恢复，能由有效证据补建路由/渠道。
	if err := h.store.SetTokenEnabled(ctx, h.token.ID, true); err != nil {
		t.Fatalf("enable token: %v", err)
	}
	if err := h.worker.Maintain(ctx, now); err != nil {
		t.Fatalf("maintain enabled token: %v", err)
	}
	routes, err = h.store.ListRoutes(ctx)
	if err != nil {
		t.Fatalf("list routes after enable: %v", err)
	}
	if len(routes) != 1 || len(routes[0].Channels) != 1 || routes[0].Channels[0].TokenID != h.token.ID {
		t.Fatalf("routes after enable = %+v, want one channel for the key", routes)
	}
}

// FR-UP-006：计划与发包之间被停用的 Key 也必须在出网前被丢弃（主动探测与首探两条队列）。
func TestDisabledTokenIsRecheckedBeforeProbe(t *testing.T) {
	h := newHarness(t, "http://127.0.0.1:1", Options{})
	ctx := context.Background()
	if err := h.store.SetTokenEnabled(ctx, h.token.ID, false); err != nil {
		t.Fatalf("disable token: %v", err)
	}

	// task.token 仍是计划时的启用快照；执行前必须重读数据库。
	activeTask := probeTask{
		token: h.token, site: h.site, cfg: domain.DefaultModelPoolConfig(),
		probe: domain.Probe{
			TokenID: h.token.ID, Model: "m1", Protocol: domain.ProtocolChat,
			Owner: domain.ProbeOwnerActive, Status: domain.ProbePending,
		},
		tier: TierManual,
	}
	if err := h.worker.runProbe(ctx, activeTask); err != nil {
		t.Fatalf("runProbe disabled: %v", err)
	}
	firstWork := firstTask{
		token: h.token, site: h.site,
		item: persistence.FirstQueueItem{
			TokenID: h.token.ID, Model: "m1", Protocol: domain.ProtocolChat,
			Status: domain.FirstQueuePending,
		},
		settings: domain.DefaultProbeSettings(),
	}
	if err := h.first.runFirstProbe(ctx, firstWork); err != nil {
		t.Fatalf("runFirstProbe disabled: %v", err)
	}
	if h.adapter.callCount() != 0 {
		t.Fatalf("disabled token sent %d probe requests", h.adapter.callCount())
	}
	probes, err := h.store.ListProbesByToken(ctx, h.token.ID)
	if err != nil {
		t.Fatalf("list probes: %v", err)
	}
	if len(probes) != 0 {
		t.Fatalf("disabled probe wrote evidence rows: %+v", probes)
	}
}
