// Package qqbotapi 提供 QQ 官方机器人能力的管理面接口。
// 全部挂在 /api/v1/admin 下，由外层 AdminAuth 鉴权；回调入口在 internal/qqbot 的独立监听。
// 需求编号：FR-QQ-001~008 / DEC-055。
package qqbotapi

import (
	"errors"
	"log/slog"
	"net/http"
	"net/url"
	"strconv"
	"strings"
	"unicode"
	"unicode/utf8"

	"modelharbor/internal/domain"
	"modelharbor/internal/httpapi/httpx"
	"modelharbor/internal/persistence"
	"modelharbor/internal/qqbot"
)

const (
	prefix              = "/api/v1/admin"
	maxRequestBodyBytes = 1 << 20
)

// Deps 是 QQ 机器人管理面依赖。
type Deps struct {
	Store           *persistence.Store
	Service         *qqbot.Service
	Logger          *slog.Logger
	ListenerEnabled bool
}

// Mount 注册 QQ 机器人管理端点。
func Mount(mux *http.ServeMux, deps Deps) {
	h := &handler{deps: deps}
	if h.deps.Logger == nil {
		h.deps.Logger = slog.Default()
	}
	mux.HandleFunc("GET "+prefix+"/qqbot/overview", h.overview)
	mux.HandleFunc("GET "+prefix+"/qqbot/settings", h.getSettings)
	mux.HandleFunc("PUT "+prefix+"/qqbot/settings", h.putSettings)
	mux.HandleFunc("POST "+prefix+"/qqbot/verify", h.verify)
	mux.HandleFunc("POST "+prefix+"/qqbot/llm/models", h.listLLMModels)
	mux.HandleFunc("GET "+prefix+"/qqbot/targets", h.listTargets)
	mux.HandleFunc("POST "+prefix+"/qqbot/targets", h.createTarget)
	mux.HandleFunc("PATCH "+prefix+"/qqbot/targets/{id}", h.updateTarget)
	mux.HandleFunc("DELETE "+prefix+"/qqbot/targets/{id}", h.deleteTarget)
	mux.HandleFunc("POST "+prefix+"/qqbot/send", h.send)
	mux.HandleFunc("GET "+prefix+"/qqbot/events", h.listEvents)
	mux.HandleFunc("GET "+prefix+"/qqbot/events/{id}", h.getEvent)
	mux.HandleFunc("GET "+prefix+"/qqbot/deliveries", h.listDeliveries)
}

type handler struct {
	deps Deps
}

func (h *handler) noStore(w http.ResponseWriter) { httpx.NoStore(w) }

func (h *handler) readJSON(w http.ResponseWriter, r *http.Request, dst any) bool {
	if err := httpx.Decode(w, r, dst, maxRequestBodyBytes); err != nil {
		httpx.WriteError(w, http.StatusBadRequest, domain.CodeInvalidJSON, "请求体非法")
		return false
	}
	return true
}

func (h *handler) pathID(w http.ResponseWriter, r *http.Request) (int64, bool) {
	id, err := httpx.PathID(r, "id")
	if err != nil {
		httpx.WriteError(w, http.StatusBadRequest, domain.CodeInvalidID, "路径 ID 非法")
		return 0, false
	}
	return id, true
}

func (h *handler) serviceError(w http.ResponseWriter, err error) {
	var svcErr *qqbot.Error
	if errors.As(err, &svcErr) {
		httpx.WriteError(w, svcErr.Status, svcErr.Code, svcErr.Message)
		return
	}
	h.deps.Logger.Error("qqbot.service_failed", "error_class", "internal")
	httpx.WriteError(w, http.StatusInternalServerError, domain.CodeInternalError, "QQ 机器人操作失败")
}

func (h *handler) storeError(w http.ResponseWriter, err error, notFoundCode string) {
	switch {
	case errors.Is(err, persistence.ErrNotFound):
		httpx.WriteError(w, http.StatusNotFound, notFoundCode, "记录不存在")
	case errors.Is(err, persistence.ErrDuplicate):
		httpx.WriteError(w, http.StatusConflict, domain.CodeDuplicateRecord, "目标已存在")
	default:
		h.deps.Logger.Error("qqbot.store_failed", "error_class", "storage")
		httpx.WriteError(w, http.StatusInternalServerError, domain.CodeStorageError, "读取或保存 QQ 机器人数据失败")
	}
}

func validText(value string, maxRunes int) bool {
	if utf8.RuneCountInString(value) > maxRunes {
		return false
	}
	for _, r := range value {
		if unicode.IsControl(r) {
			return false
		}
	}
	return true
}

// ----------------------------- overview / settings -----------------------------

func (h *handler) overview(w http.ResponseWriter, r *http.Request) {
	h.noStore(w)
	if h.deps.Service == nil {
		httpx.WriteError(w, http.StatusInternalServerError, domain.CodeInternalError, "QQ 机器人服务未初始化")
		return
	}
	out, err := h.deps.Service.Overview(r.Context(), h.deps.ListenerEnabled)
	if err != nil {
		h.serviceError(w, err)
		return
	}
	httpx.WriteJSON(w, http.StatusOK, out)
}

func (h *handler) getSettings(w http.ResponseWriter, r *http.Request) {
	h.noStore(w)
	if h.deps.Store == nil {
		httpx.WriteError(w, http.StatusInternalServerError, domain.CodeInternalError, "存储未初始化")
		return
	}
	settings, err := h.deps.Store.GetQQBotSettings(r.Context())
	if err != nil {
		h.storeError(w, err, domain.CodeNotFound)
		return
	}
	httpx.WriteJSON(w, http.StatusOK, settings)
}

type settingsInput struct {
	Enabled     *bool   `json:"enabled"`
	AppID       *string `json:"appId"`
	AppSecret   *string `json:"appSecret"`
	CallbackURL *string `json:"callbackUrl"`
	// FR-QQ-009：大模型被动回复设置；llmApiKey 为只写字段。
	LLMEnabled         *bool   `json:"llmEnabled"`
	LLMBaseURL         *string `json:"llmBaseUrl"`
	LLMKeySource       *string `json:"llmKeySource"`
	LLMDownstreamKeyID *int64  `json:"llmDownstreamKeyId"`
	LLMApiKey          *string `json:"llmApiKey"`
	LLMDefaultModel    *string `json:"llmDefaultModel"`
	LLMHistoryTurns    *int    `json:"llmHistoryTurns"`
}

func (h *handler) putSettings(w http.ResponseWriter, r *http.Request) {
	h.noStore(w)
	if h.deps.Store == nil {
		httpx.WriteError(w, http.StatusInternalServerError, domain.CodeInternalError, "存储未初始化")
		return
	}
	var in settingsInput
	if !h.readJSON(w, r, &in) {
		return
	}
	if in.Enabled == nil && in.AppID == nil && in.AppSecret == nil && in.CallbackURL == nil &&
		in.LLMEnabled == nil && in.LLMBaseURL == nil && in.LLMKeySource == nil &&
		in.LLMDownstreamKeyID == nil && in.LLMApiKey == nil && in.LLMDefaultModel == nil &&
		in.LLMHistoryTurns == nil {
		httpx.WriteError(w, http.StatusBadRequest, domain.CodeInvalidJSON, "没有可更新的字段")
		return
	}
	current, err := h.deps.Store.GetQQBotSettings(r.Context())
	if err != nil {
		h.storeError(w, err, domain.CodeNotFound)
		return
	}
	enabled := current.Enabled
	if in.Enabled != nil {
		enabled = *in.Enabled
	}
	appID := current.AppID
	if in.AppID != nil {
		appID = strings.TrimSpace(*in.AppID)
		if appID == "" || !validText(appID, domain.QQBotMaxAppIDRunes) {
			httpx.WriteError(w, http.StatusBadRequest, domain.CodeInvalidQQBotSettings, "AppID 不能为空、不能包含控制字符，且不超过 128 字符")
			return
		}
	}
	callbackURL := current.CallbackURL
	if in.CallbackURL != nil {
		callbackURL = strings.TrimSpace(*in.CallbackURL)
		if callbackURL != "" {
			if len([]rune(callbackURL)) > domain.QQBotMaxCallbackURLRunes || !validText(callbackURL, domain.QQBotMaxCallbackURLRunes) {
				httpx.WriteError(w, http.StatusBadRequest, domain.CodeInvalidQQBotSettings, "回调地址过长或包含非法字符")
				return
			}
			parsed, err := url.ParseRequestURI(callbackURL)
			if err != nil || parsed.Scheme != "https" || parsed.Host == "" {
				httpx.WriteError(w, http.StatusBadRequest, domain.CodeInvalidQQBotSettings, "回调地址必须是 https 绝对地址")
				return
			}
		}
	}
	var secretPtr *string
	hasSecret := current.HasAppSecret
	if in.AppSecret != nil {
		secret := *in.AppSecret
		if strings.TrimSpace(secret) == "" {
			httpx.WriteError(w, http.StatusBadRequest, domain.CodeInvalidQQBotSettings, "AppSecret 不能为空；留空请省略该字段")
			return
		}
		if !validText(secret, domain.QQBotMaxAppSecretRunes) {
			httpx.WriteError(w, http.StatusBadRequest, domain.CodeInvalidQQBotSettings, "AppSecret 过长或包含控制字符")
			return
		}
		secretPtr = &secret
		hasSecret = true
	}
	if enabled && (appID == "" || !hasSecret) {
		httpx.WriteError(w, http.StatusBadRequest, domain.CodeInvalidQQBotSettings, "启用前必须配置 AppID 和 AppSecret")
		return
	}

	llmEnabled := current.LLMEnabled
	if in.LLMEnabled != nil {
		llmEnabled = *in.LLMEnabled
	}
	llmBaseURL := current.LLMBaseURL
	if in.LLMBaseURL != nil {
		llmBaseURL = strings.TrimSpace(*in.LLMBaseURL)
		if llmBaseURL != "" && !validText(llmBaseURL, domain.QQBotLLMMaxBaseURLRunes) {
			httpx.WriteError(w, http.StatusBadRequest, domain.CodeInvalidQQBotLLMSettings, "Base URL 过长或包含控制字符")
			return
		}
	}
	llmKeySource := current.LLMKeySource
	if llmKeySource == "" {
		llmKeySource = domain.QQBotLLMKeySourceDownstream
	}
	if in.LLMKeySource != nil {
		llmKeySource = strings.TrimSpace(*in.LLMKeySource)
	}
	llmDownstreamID := current.LLMDownstreamKeyID
	if in.LLMDownstreamKeyID != nil {
		llmDownstreamID = *in.LLMDownstreamKeyID
	}
	llmDefaultModel := current.LLMDefaultModel
	if in.LLMDefaultModel != nil {
		llmDefaultModel = strings.TrimSpace(*in.LLMDefaultModel)
		if llmDefaultModel != "" && !validText(llmDefaultModel, domain.QQBotLLMMaxModelRunes) {
			httpx.WriteError(w, http.StatusBadRequest, domain.CodeInvalidQQBotLLMSettings, "默认模型过长或包含控制字符")
			return
		}
	}
	llmHistoryTurns := current.LLMHistoryTurns
	if llmHistoryTurns == 0 {
		llmHistoryTurns = domain.QQBotLLMHistoryDefault
	}
	if in.LLMHistoryTurns != nil {
		llmHistoryTurns = *in.LLMHistoryTurns
	}
	var llmKeyPtr *string
	hasCustomKey := current.HasLLMApiKey
	effectiveCustomKey := ""
	if in.LLMApiKey != nil {
		key := strings.TrimSpace(*in.LLMApiKey)
		if key != "" && !validText(key, domain.QQBotLLMMaxAPIKeyRunes) {
			httpx.WriteError(w, http.StatusBadRequest, domain.CodeInvalidQQBotLLMSettings, "自定义 Key 过长或包含控制字符")
			return
		}
		llmKeyPtr = &key
		hasCustomKey = key != ""
		effectiveCustomKey = key
	}
	proposed := domain.QQBotSettings{
		Enabled: enabled, AppID: appID, CallbackURL: callbackURL,
		LLMEnabled: llmEnabled, LLMBaseURL: llmBaseURL, LLMKeySource: llmKeySource,
		LLMDownstreamKeyID: llmDownstreamID, LLMDefaultModel: llmDefaultModel,
		LLMHistoryTurns: llmHistoryTurns,
	}
	if h.deps.Service == nil {
		httpx.WriteError(w, http.StatusInternalServerError, domain.CodeInternalError, "QQ 机器人服务未初始化")
		return
	}
	if svcErr := h.deps.Service.ValidateLLMSettings(r.Context(), proposed, effectiveCustomKey, hasCustomKey); svcErr != nil {
		h.serviceError(w, svcErr)
		return
	}
	saved, err := h.deps.Store.PutQQBotSettingsWithLLM(r.Context(), proposed, secretPtr, llmKeyPtr)
	if err != nil {
		h.storeError(w, err, domain.CodeNotFound)
		return
	}
	httpx.WriteJSON(w, http.StatusOK, saved)
}

func (h *handler) verify(w http.ResponseWriter, r *http.Request) {
	h.noStore(w)
	if h.deps.Service == nil {
		httpx.WriteError(w, http.StatusInternalServerError, domain.CodeInternalError, "QQ 机器人服务未初始化")
		return
	}
	result, err := h.deps.Service.Verify(r.Context())
	if err != nil {
		h.serviceError(w, err)
		return
	}
	httpx.WriteJSON(w, http.StatusOK, result)
}

func (h *handler) listLLMModels(w http.ResponseWriter, r *http.Request) {
	h.noStore(w)
	if h.deps.Service == nil {
		httpx.WriteError(w, http.StatusInternalServerError, domain.CodeInternalError, "QQ 机器人服务未初始化")
		return
	}
	var in domain.QQBotLLMModelsInput
	if !h.readJSON(w, r, &in) {
		return
	}
	models, err := h.deps.Service.ListLLMModels(r.Context(), in)
	if err != nil {
		h.serviceError(w, err)
		return
	}
	httpx.WriteJSON(w, http.StatusOK, map[string]any{"models": models, "total": len(models)})
}

// ----------------------------- targets -----------------------------

func (h *handler) listTargets(w http.ResponseWriter, r *http.Request) {
	h.noStore(w)
	if h.deps.Store == nil {
		httpx.WriteError(w, http.StatusInternalServerError, domain.CodeInternalError, "存储未初始化")
		return
	}
	targets, err := h.deps.Store.ListQQBotTargets(r.Context())
	if err != nil {
		h.storeError(w, err, domain.CodeQQBotTargetNotFound)
		return
	}
	httpx.WriteJSON(w, http.StatusOK, map[string]any{"targets": targets, "total": len(targets)})
}

type createTargetInput struct {
	Type    string  `json:"type"`
	OpenID  string  `json:"openid"`
	Name    *string `json:"name"`
	Enabled *bool   `json:"enabled"`
}

func (h *handler) createTarget(w http.ResponseWriter, r *http.Request) {
	h.noStore(w)
	if h.deps.Store == nil {
		httpx.WriteError(w, http.StatusInternalServerError, domain.CodeInternalError, "存储未初始化")
		return
	}
	var in createTargetInput
	if !h.readJSON(w, r, &in) {
		return
	}
	targetType := strings.TrimSpace(in.Type)
	if targetType != domain.QQBotTargetC2C && targetType != domain.QQBotTargetGroup {
		httpx.WriteError(w, http.StatusBadRequest, domain.CodeInvalidQQBotTarget, "目标类型只能是 c2c 或 group")
		return
	}
	openID := strings.TrimSpace(in.OpenID)
	if openID == "" || !validText(openID, domain.QQBotMaxOpenIDRunes) {
		httpx.WriteError(w, http.StatusBadRequest, domain.CodeInvalidQQBotTarget, "OpenID 不能为空、不能包含控制字符，且不超过 256 字符")
		return
	}
	name := ""
	if in.Name != nil {
		name = strings.TrimSpace(*in.Name)
		if !validText(name, domain.QQBotMaxTargetNameRunes) {
			httpx.WriteError(w, http.StatusBadRequest, domain.CodeInvalidQQBotTarget, "名称不能包含控制字符，且不超过 200 字符")
			return
		}
	}
	enabled := true
	if in.Enabled != nil {
		enabled = *in.Enabled
	}
	target, err := h.deps.Store.CreateQQBotTarget(r.Context(), domain.QQBotTarget{
		Type: targetType, OpenID: openID, Name: name, Enabled: enabled,
		Source: domain.QQBotTargetSourceManual,
	})
	if err != nil {
		h.storeError(w, err, domain.CodeQQBotTargetNotFound)
		return
	}
	httpx.WriteJSON(w, http.StatusCreated, map[string]any{"target": target})
}

type updateTargetInput struct {
	Name    *string `json:"name"`
	Enabled *bool   `json:"enabled"`
}

func (h *handler) updateTarget(w http.ResponseWriter, r *http.Request) {
	h.noStore(w)
	if h.deps.Store == nil {
		httpx.WriteError(w, http.StatusInternalServerError, domain.CodeInternalError, "存储未初始化")
		return
	}
	id, ok := h.pathID(w, r)
	if !ok {
		return
	}
	var in updateTargetInput
	if !h.readJSON(w, r, &in) {
		return
	}
	if in.Name == nil && in.Enabled == nil {
		httpx.WriteError(w, http.StatusBadRequest, domain.CodeInvalidJSON, "没有可更新的字段")
		return
	}
	current, err := h.deps.Store.GetQQBotTarget(r.Context(), id)
	if err != nil {
		h.storeError(w, err, domain.CodeQQBotTargetNotFound)
		return
	}
	name := current.Name
	if in.Name != nil {
		name = strings.TrimSpace(*in.Name)
		if !validText(name, domain.QQBotMaxTargetNameRunes) {
			httpx.WriteError(w, http.StatusBadRequest, domain.CodeInvalidQQBotTarget, "名称不能包含控制字符，且不超过 200 字符")
			return
		}
	}
	enabled := current.Enabled
	if in.Enabled != nil {
		enabled = *in.Enabled
	}
	target, err := h.deps.Store.UpdateQQBotTarget(r.Context(), id, name, enabled)
	if err != nil {
		h.storeError(w, err, domain.CodeQQBotTargetNotFound)
		return
	}
	httpx.WriteJSON(w, http.StatusOK, map[string]any{"target": target})
}

func (h *handler) deleteTarget(w http.ResponseWriter, r *http.Request) {
	h.noStore(w)
	if h.deps.Store == nil {
		httpx.WriteError(w, http.StatusInternalServerError, domain.CodeInternalError, "存储未初始化")
		return
	}
	id, ok := h.pathID(w, r)
	if !ok {
		return
	}
	if err := h.deps.Store.DeleteQQBotTarget(r.Context(), id); err != nil {
		h.storeError(w, err, domain.CodeQQBotTargetNotFound)
		return
	}
	httpx.WriteJSON(w, http.StatusOK, map[string]any{"deleted": true})
}

// ----------------------------- send -----------------------------

type sendInput struct {
	TargetID int64  `json:"targetId"`
	Content  string `json:"content"`
}

func (h *handler) send(w http.ResponseWriter, r *http.Request) {
	h.noStore(w)
	if h.deps.Service == nil {
		httpx.WriteError(w, http.StatusInternalServerError, domain.CodeInternalError, "QQ 机器人服务未初始化")
		return
	}
	var in sendInput
	if !h.readJSON(w, r, &in) {
		return
	}
	delivery, err := h.deps.Service.Send(r.Context(), in.TargetID, in.Content)
	if err != nil {
		h.serviceError(w, err)
		return
	}
	httpx.WriteJSON(w, http.StatusOK, map[string]any{"delivery": delivery})
}

// ----------------------------- events / deliveries -----------------------------

func parseLimit(r *http.Request) (int, bool) {
	limit := domain.QQBotDefaultListLimit
	if raw := strings.TrimSpace(r.URL.Query().Get("limit")); raw != "" {
		v, err := strconv.Atoi(raw)
		if err != nil || v < 1 || v > domain.QQBotMaxListLimit {
			return 0, false
		}
		limit = v
	}
	return limit, true
}

func (h *handler) listEvents(w http.ResponseWriter, r *http.Request) {
	h.noStore(w)
	if h.deps.Store == nil {
		httpx.WriteError(w, http.StatusInternalServerError, domain.CodeInternalError, "存储未初始化")
		return
	}
	limit, ok := parseLimit(r)
	if !ok {
		httpx.WriteError(w, http.StatusBadRequest, domain.CodeInvalidLimit, "limit 必须在 1–200 之间")
		return
	}
	events, err := h.deps.Store.ListQQBotEvents(r.Context(), limit)
	if err != nil {
		h.storeError(w, err, domain.CodeQQBotEventNotFound)
		return
	}
	stats, err := h.deps.Store.QQBotStats(r.Context())
	if err != nil {
		h.storeError(w, err, domain.CodeQQBotEventNotFound)
		return
	}
	httpx.WriteJSON(w, http.StatusOK, map[string]any{"events": events, "total": stats.EventCount})
}

func (h *handler) getEvent(w http.ResponseWriter, r *http.Request) {
	h.noStore(w)
	if h.deps.Store == nil {
		httpx.WriteError(w, http.StatusInternalServerError, domain.CodeInternalError, "存储未初始化")
		return
	}
	id, ok := h.pathID(w, r)
	if !ok {
		return
	}
	event, err := h.deps.Store.GetQQBotEvent(r.Context(), id)
	if err != nil {
		h.storeError(w, err, domain.CodeQQBotEventNotFound)
		return
	}
	httpx.WriteJSON(w, http.StatusOK, map[string]any{"event": event})
}

func (h *handler) listDeliveries(w http.ResponseWriter, r *http.Request) {
	h.noStore(w)
	if h.deps.Store == nil {
		httpx.WriteError(w, http.StatusInternalServerError, domain.CodeInternalError, "存储未初始化")
		return
	}
	limit, ok := parseLimit(r)
	if !ok {
		httpx.WriteError(w, http.StatusBadRequest, domain.CodeInvalidLimit, "limit 必须在 1–200 之间")
		return
	}
	deliveries, err := h.deps.Store.ListQQBotDeliveries(r.Context(), limit)
	if err != nil {
		h.storeError(w, err, domain.CodeNotFound)
		return
	}
	stats, err := h.deps.Store.QQBotStats(r.Context())
	if err != nil {
		h.storeError(w, err, domain.CodeNotFound)
		return
	}
	httpx.WriteJSON(w, http.StatusOK, map[string]any{"deliveries": deliveries, "total": stats.DeliveryCount})
}
