package keyapi

import (
	"fmt"
	"net/http"
	"testing"
	"time"

	"modelharbor/internal/domain"
)

func TestInversionBlockEndpointsPolicyEditAndPreview(t *testing.T) {
	f := newFixture(t)
	src := f.seed(t)

	createRec := f.do(t, http.MethodPost, "/api/v1/admin/downstream-keys", map[string]any{
		"name": "agent", "enabled": true, "maxRpm": 0, "maxInflight": 0,
		"scope": map[string]any{"mode": "all"},
	})
	if createRec.Code != http.StatusCreated {
		t.Fatalf("create status=%d body=%s", createRec.Code, createRec.Body.String())
	}
	created := decodeJSON[createResponse](t, createRec).Key
	base := fmt.Sprintf("/api/v1/admin/downstream-keys/%d", created.ID)
	now := f.clock.Now()

	disableRec := f.do(t, http.MethodPost, base+"/inversion-blocks/disable", map[string]any{
		"tokenId": src.token.ID, "model": " Alpha ",
	})
	if disableRec.Code != http.StatusOK {
		t.Fatalf("disable status=%d body=%s", disableRec.Code, disableRec.Body.String())
	}
	disabled := decodeJSON[keyResponse](t, disableRec).Key
	if disabled.Version != created.Version {
		t.Fatalf("runtime block changed policy version %d -> %d", created.Version, disabled.Version)
	}
	if len(disabled.InversionBlocks) != 1 {
		t.Fatalf("blocks = %+v", disabled.InversionBlocks)
	}
	block := disabled.InversionBlocks[0]
	if block.TokenID != src.token.ID || block.Model != "alpha" || block.State != domain.InversionBlockStateBlocked ||
		block.Source != domain.InversionBlockSourceManual || block.Until.Before(now.Add(29*time.Minute)) ||
		block.Until.After(now.Add(31*time.Minute)) {
		t.Fatalf("unexpected manual block: %+v", block)
	}

	// 关键回归：旧前端/外部脚本 PUT 整份策略（不回传 inversionBlocks）不得清空服务端记录。
	updateBody := map[string]any{
		"name": "agent-renamed", "enabled": true, "maxRpm": 0, "maxInflight": 0,
		"scope": map[string]any{"mode": "all"}, "version": created.Version,
		"inversionBlocks": []any{},
	}
	putRec := f.do(t, http.MethodPut, base, updateBody)
	if putRec.Code != http.StatusOK {
		t.Fatalf("put status=%d body=%s", putRec.Code, putRec.Body.String())
	}
	updated := decodeJSON[keyResponse](t, putRec).Key
	if updated.Name != "agent-renamed" || len(updated.InversionBlocks) != 1 ||
		updated.InversionBlocks[0].TokenID != src.token.ID || updated.Version != created.Version+1 {
		t.Fatalf("policy update lost or forged blocks: %+v", updated)
	}
	getRec := f.do(t, http.MethodGet, base, nil)
	if got := decodeJSON[keyResponse](t, getRec).Key; len(got.InversionBlocks) != 1 {
		t.Fatalf("GET missing inversion blocks: %+v", got.InversionBlocks)
	}

	// 编辑页草稿预览带上已有 Key 的服务端倒挂保护：alpha 隐藏、beta 仍可见。
	previewRec := f.do(t, http.MethodPost, "/api/v1/admin/downstream-keys/preview", map[string]any{
		"id": created.ID, "name": "agent-renamed", "enabled": true, "maxRpm": 0, "maxInflight": 0,
		"scope": map[string]any{"mode": "all"},
	})
	if previewRec.Code != http.StatusOK {
		t.Fatalf("preview status=%d body=%s", previewRec.Code, previewRec.Body.String())
	}
	preview := decodeJSON[previewResponse](t, previewRec)
	if len(preview.Visible) != 1 || preview.Visible[0] != "beta" {
		t.Fatalf("preview visible = %v, want [beta]", preview.Visible)
	}
	hiddenReason := ""
	for _, item := range preview.Hidden {
		if item.Model == "alpha" {
			hiddenReason = item.Reason
		}
	}
	if hiddenReason != "inversion_blocked" {
		t.Fatalf("preview hidden alpha reason = %q, want inversion_blocked (%+v)", hiddenReason, preview.Hidden)
	}

	// 手动解除：进入放行窗口，记录仍可见为 released。
	releaseRec := f.do(t, http.MethodPost, base+"/inversion-blocks/release", map[string]any{
		"tokenId": src.token.ID, "model": "alpha",
	})
	if releaseRec.Code != http.StatusOK {
		t.Fatalf("release status=%d body=%s", releaseRec.Code, releaseRec.Body.String())
	}
	released := decodeJSON[keyResponse](t, releaseRec).Key
	if len(released.InversionBlocks) != 1 || released.InversionBlocks[0].State != domain.InversionBlockStateReleased {
		t.Fatalf("released blocks = %+v", released.InversionBlocks)
	}
	if released.ActiveInversionBlock(src.token.ID, "alpha", now) {
		t.Fatal("released snooze must not block routing")
	}

	// 非法输入：不存在的上游 Key / 模型 -> 400 invalid_inversion_block。
	badBody := map[string]any{"tokenId": 999999, "model": "alpha"}
	badRec := f.do(t, http.MethodPost, base+"/inversion-blocks/disable", badBody)
	if badRec.Code != http.StatusBadRequest {
		t.Fatalf("invalid token status=%d body=%s", badRec.Code, badRec.Body.String())
	}
	errBody := decodeJSON[httpx_errorBody](t, badRec)
	if errBody.Error.Code != domain.CodeInvalidInversionBlock {
		t.Fatalf("invalid token code = %q, want %q", errBody.Error.Code, domain.CodeInvalidInversionBlock)
	}
	badModelRec := f.do(t, http.MethodPost, base+"/inversion-blocks/disable", map[string]any{
		"tokenId": src.token.ID, "model": "no-such-model",
	})
	if badModelRec.Code != http.StatusBadRequest {
		t.Fatalf("invalid model status=%d body=%s", badModelRec.Code, badModelRec.Body.String())
	}
}

type httpx_errorBody struct {
	Error struct {
		Code    string `json:"code"`
		Message string `json:"message"`
	} `json:"error"`
}
