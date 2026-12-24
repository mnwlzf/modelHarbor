package keyapi

import (
	"net/http"
	"strings"
	"unicode"

	"modelharbor/internal/domain"
)

// inversionBlockRequest 是手动临时禁用/解除倒挂保护的输入（FR-DK-038）。
type inversionBlockRequest struct {
	TokenID int64  `json:"tokenId"`
	Model   string `json:"model"`
}

func (a *api) inversionBlockInput(w http.ResponseWriter, r *http.Request) (int64, int64, string, bool) {
	keyID, ok := a.pathID(w, r)
	if !ok {
		return 0, 0, "", false
	}
	var req inversionBlockRequest
	if !a.decodeJSON(w, r, &req) {
		return 0, 0, "", false
	}
	model := domain.NormalizeModelName(req.Model)
	if req.TokenID <= 0 || model == "" || len([]rune(model)) > 200 || containsControl(model) {
		a.fail(w, "inversion_block", domain.Invalid(domain.CodeInvalidInversionBlock, "禁用项需要有效的上游 Key 与模型名"))
		return 0, 0, "", false
	}
	facts, err := a.snapshot(r.Context())
	if err != nil {
		a.fail(w, "inversion_block", err)
		return 0, 0, "", false
	}
	if _, ok := facts.Token(req.TokenID); !ok {
		a.fail(w, "inversion_block", domain.Invalid(domain.CodeInvalidInversionBlock, "上游 Key 不存在"))
		return 0, 0, "", false
	}
	if _, ok := facts.Route(model); !ok {
		a.fail(w, "inversion_block", domain.Invalid(domain.CodeInvalidInversionBlock, "模型不是现有路由"))
		return 0, 0, "", false
	}
	return keyID, req.TokenID, model, true
}

func containsControl(value string) bool {
	return strings.IndexFunc(value, func(r rune) bool { return unicode.IsControl(r) }) >= 0
}

// disableInversionBlock 手动禁用（本下游 Key、上游 Key、模型）30 分钟；已有自动/手动
// 记录会被替换为手动 blocked；仍会被自动巡检按倒挂结论续期/恢复（FR-DK-038）。
func (a *api) disableInversionBlock(w http.ResponseWriter, r *http.Request) {
	keyID, tokenID, model, ok := a.inversionBlockInput(w, r)
	if !ok {
		return
	}
	key, err := a.deps.Store.DisableKeyInversionBlock(r.Context(), keyID, tokenID, model, a.now())
	if err != nil {
		a.fail(w, "disable_inversion_block", err)
		return
	}
	write(w, http.StatusOK, keyResponse{Key: key})
}

// releaseInversionBlock 手动解除并放行 30 分钟；窗口内自动巡检不重新禁用，
// 窗口结束后若仍倒挂，下一次巡检会再次自动禁用（FR-DK-038）。
func (a *api) releaseInversionBlock(w http.ResponseWriter, r *http.Request) {
	keyID, tokenID, model, ok := a.inversionBlockInput(w, r)
	if !ok {
		return
	}
	key, err := a.deps.Store.ReleaseKeyInversionBlock(r.Context(), keyID, tokenID, model, a.now())
	if err != nil {
		a.fail(w, "release_inversion_block", err)
		return
	}
	write(w, http.StatusOK, keyResponse{Key: key})
}
