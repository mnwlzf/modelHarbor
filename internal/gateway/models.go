package gateway

import (
	"net/http"
	"sort"

	"modelharbor/internal/domain"
	"modelharbor/internal/protocol"
	"modelharbor/internal/requestauth"
)

// modelListEntry 是 OpenAI 形状的模型项（FR-PROTO-004）。
type modelListEntry struct {
	ID      string `json:"id"`
	Object  string `json:"object"`
	OwnedBy string `json:"owned_by"`
}

type modelListPayload struct {
	Object string           `json:"object"`
	Data   []modelListEntry `json:"data"`
}

// geminiModelEntry 是 Gemini 形状的模型项（MH-SPEC-06 §2）。
type geminiModelEntry struct {
	Name                       string   `json:"name"`
	DisplayName                string   `json:"displayName"`
	SupportedGenerationMethods []string `json:"supportedGenerationMethods"`
}

type geminiModelListPayload struct {
	Models []geminiModelEntry `json:"models"`
}

// handleModels 处理 GET /v1/models：只返回该 Key 有权使用且静态条件成立的模型
// （FR-PROTO-004；可见性不含冷却/探测失败，FR-DK-031）。
func (g *Gateway) handleModels(w http.ResponseWriter, r *http.Request) {
	key, err := requestauth.Authenticate(g.store, r)
	if err != nil {
		g.writeAuthError(w, protocol.KindChat, err)
		return
	}
	models, ok := g.visibleModels(w, r, key, protocol.KindChat)
	if !ok {
		return
	}
	payload := modelListPayload{Object: "list", Data: make([]modelListEntry, 0, len(models))}
	for _, model := range models {
		payload.Data = append(payload.Data, modelListEntry{ID: model, Object: "model", OwnedBy: "modelharbor"})
	}
	writeJSON(w, http.StatusOK, payload)
}

// handleGeminiModels 处理 GET /v1beta/models（Gemini 形状）。
func (g *Gateway) handleGeminiModels(w http.ResponseWriter, r *http.Request) {
	key, err := requestauth.Authenticate(g.store, r)
	if err != nil {
		g.writeAuthError(w, protocol.KindGemini, err)
		return
	}
	models, ok := g.visibleModels(w, r, key, protocol.KindGemini)
	if !ok {
		return
	}
	payload := geminiModelListPayload{Models: make([]geminiModelEntry, 0, len(models))}
	for _, model := range models {
		payload.Models = append(payload.Models, geminiModelEntry{
			Name:                       "models/" + model,
			DisplayName:                model,
			SupportedGenerationMethods: []string{"generateContent"},
		})
	}
	writeJSON(w, http.StatusOK, payload)
}

// visibleModels 取可见模型列表（已按字典序排序）；失败时已写出错误响应。
func (g *Gateway) visibleModels(w http.ResponseWriter, r *http.Request, key domain.KeyPolicy, kind protocol.Kind) ([]string, bool) {
	if g.catalog == nil {
		g.writeProtocolError(w, kind, http.StatusServiceUnavailable, domain.CodeStorageError, "模型目录暂不可用")
		return nil, false
	}
	models, err := requestauth.VisibleModels(g.catalog, key, g.clock.Now())
	if err != nil {
		g.log.Error("gateway.models_visibility_failed", "keyId", key.ID, "error", err)
		g.writeProtocolError(w, kind, http.StatusServiceUnavailable, domain.CodeStorageError, "模型目录暂不可用")
		return nil, false
	}
	// FR-POOL-040 / DEC-041：该 Key 的显式映射源名也属于它对外暴露的模型名。
	// 只有源名仍在准入范围、且目标路由已通过既有静态可见性判定（不含冷却/探测失败）时才列出；
	// 这里只读本地库和内存目录快照，不访问上游。
	mappings, err := g.store.ListKeyModelMappingsByKey(r.Context(), key.ID)
	if err != nil {
		g.log.Error("gateway.models_mappings_failed", "keyId", key.ID, "error", err)
		g.writeProtocolError(w, kind, http.StatusServiceUnavailable, domain.CodeStorageError, "模型目录暂不可用")
		return nil, false
	}
	if len(mappings) > 0 {
		visible := make(map[string]bool, len(models))
		for _, name := range models {
			visible[name] = true
		}
		for _, m := range mappings {
			if allowed, _, _ := key.ModelsAllow(m.SourceModel); allowed && visible[m.TargetModel] {
				visible[m.SourceModel] = true
			}
		}
		models = make([]string, 0, len(visible))
		for name := range visible {
			models = append(models, name)
		}
		sort.Strings(models)
	}
	return models, true
}
