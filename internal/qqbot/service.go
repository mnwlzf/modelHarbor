package qqbot

import (
	"context"
	"errors"
	"fmt"
	"log/slog"
	"net/http"
	"strings"
	"sync"
	"time"
	"unicode/utf8"

	"modelharbor/internal/bizclock"
	"modelharbor/internal/domain"
	"modelharbor/internal/persistence"
	"modelharbor/internal/secure"
)

// Options 用于注入 QQ API 地址与 HTTP 客户端（测试/代理）；生产默认官方地址。
type Options struct {
	APIBase       string
	HTTPClient    *http.Client
	Vault         *secure.Vault
	LLMHTTPClient *http.Client
}

// Error 是 QQ 机器人服务的稳定错误；Code 写入 docs/10 §5.1，Status 用于管理 API。
type Error struct {
	Code    string
	Message string
	Status  int
}

func (e *Error) Error() string { return e.Message }

func errorf(status int, code, format string, args ...any) *Error {
	return &Error{Code: code, Message: fmt.Sprintf(format, args...), Status: status}
}

// VerifyResult 是管理台凭证校验结果；不包含 token。
type VerifyResult struct {
	OK        bool `json:"ok"`
	ExpiresIn int  `json:"expiresIn"`
}

// Service 管理 token 缓存、回调处理与发送记录；所有 QQ 网络调用都在管理操作/回调中，
// 不进入模型网关请求路径。
type Service struct {
	store   *persistence.Store
	clock   *bizclock.Clock
	logger  *slog.Logger
	client  *Client
	vault   *secure.Vault
	llmHTTP *http.Client

	mu    sync.Mutex
	cache tokenCache

	aiWake chan struct{}
	// commandHandler is injected by app wiring; qqbot owns transport, business module owns state.
	commandHandler CommandHandler
}

type tokenCache struct {
	appID      string
	secretHash string
	token      string
	expiresAt  time.Time
}

// NewService 构造 QQ 机器人服务。
func NewService(store *persistence.Store, clock *bizclock.Clock, logger *slog.Logger, opts Options) *Service {
	if clock == nil {
		clock = bizclock.New(nil)
	}
	if logger == nil {
		logger = slog.Default()
	}
	return &Service{
		store:   store,
		clock:   clock,
		logger:  logger,
		client:  NewClient(ClientOptions{BaseURL: opts.APIBase, HTTPClient: opts.HTTPClient}),
		vault:   opts.Vault,
		llmHTTP: opts.LLMHTTPClient,
		aiWake:  make(chan struct{}, 1),
	}
}

func (s *Service) now() time.Time { return s.clock.Now().UTC() }

func (s *Service) credentials(ctx context.Context) (domain.QQBotCredentials, error) {
	if s.store == nil {
		return domain.QQBotCredentials{}, errorf(http.StatusInternalServerError, domain.CodeStorageError, "存储未初始化")
	}
	creds, err := s.store.GetQQBotCredentials(ctx)
	if err != nil {
		return creds, errorf(http.StatusInternalServerError, domain.CodeStorageError, "读取 QQ 机器人配置失败")
	}
	return creds, nil
}

func configured(creds domain.QQBotCredentials) bool {
	return creds.Enabled && strings.TrimSpace(creds.AppID) != "" && creds.AppSecret != ""
}

// Verify 强制向 QQ 获取一次 token，验证 AppID/AppSecret；不返回 token。
func (s *Service) Verify(ctx context.Context) (VerifyResult, error) {
	creds, err := s.credentials(ctx)
	if err != nil {
		return VerifyResult{}, err
	}
	if strings.TrimSpace(creds.AppID) == "" || creds.AppSecret == "" {
		return VerifyResult{}, errorf(http.StatusConflict, domain.CodeQQBotNotConfigured, "尚未配置 AppID/AppSecret")
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	info, err := s.client.FetchToken(ctx, creds.AppID, creds.AppSecret)
	if err != nil {
		return VerifyResult{}, mapTokenError(err)
	}
	s.cache = tokenCache{
		appID:      creds.AppID,
		secretHash: secure.Hash(creds.AppID + "\x00" + creds.AppSecret),
		token:      info.AccessToken,
		expiresAt:  s.now().Add(time.Duration(info.ExpiresIn) * time.Second),
	}
	return VerifyResult{OK: true, ExpiresIn: info.ExpiresIn}, nil
}

func mapTokenError(err error) error {
	var apiErr *APIError
	if errors.As(err, &apiErr) {
		switch apiErr.Kind {
		case KindCredentialsInvalid:
			return errorf(http.StatusBadRequest, domain.CodeQQBotCredentialsInvalid, "QQ 拒绝了 AppID/AppSecret，请检查凭证")
		case KindUpstreamUnavailable:
			return errorf(http.StatusBadGateway, domain.CodeQQBotUpstreamUnavailable, "访问 QQ 接口失败，请检查网络后重试")
		}
	}
	return errorf(http.StatusBadGateway, domain.CodeQQBotUpstreamUnavailable, "访问 QQ 接口失败，请检查网络后重试")
}

// token 返回缓存 token；过期前 60 秒刷新；凭证变更会自动失效旧缓存。
func (s *Service) token(ctx context.Context) (string, error) {
	creds, err := s.credentials(ctx)
	if err != nil {
		return "", err
	}
	if !configured(creds) {
		return "", errorf(http.StatusConflict, domain.CodeQQBotNotConfigured, "QQ 机器人未启用或未配置 AppID/AppSecret")
	}
	hash := secure.Hash(creds.AppID + "\x00" + creds.AppSecret)
	s.mu.Lock()
	defer s.mu.Unlock()
	now := s.now()
	if s.cache.token != "" && s.cache.appID == creds.AppID && s.cache.secretHash == hash &&
		now.Add(60*time.Second).Before(s.cache.expiresAt) {
		return s.cache.token, nil
	}
	info, err := s.client.FetchToken(ctx, creds.AppID, creds.AppSecret)
	if err != nil {
		return "", mapTokenError(err)
	}
	s.cache = tokenCache{
		appID:      creds.AppID,
		secretHash: hash,
		token:      info.AccessToken,
		expiresAt:  now.Add(time.Duration(info.ExpiresIn) * time.Second),
	}
	return info.AccessToken, nil
}

func (s *Service) invalidateToken() {
	s.mu.Lock()
	s.cache = tokenCache{}
	s.mu.Unlock()
}

// wakeAIReply 非阻塞唤醒后台回复 worker；队列为空时不会阻塞回调。
func (s *Service) wakeAIReply() {
	select {
	case s.aiWake <- struct{}{}:
	default:
	}
}

// Send 向已登记目标发送 QQ Markdown 消息并记录一次尝试；QQ 明确失败或结果未知时仍返回 delivery，
// 由调用方/管理台展示，不自动重放未知结果。
func (s *Service) Send(ctx context.Context, targetID int64, content string) (domain.QQBotDelivery, error) {
	return s.SendAs(ctx, targetID, content, domain.QQBotDeliveryKindManual)
}

// SendAs sends the same bounded QQ Markdown message while tagging the delivery kind
// (manual, notification, notification_test, ai_reply or ai_fallback). It preserves the existing result semantics.
func (s *Service) SendAs(ctx context.Context, targetID int64, content, kind string) (domain.QQBotDelivery, error) {
	return s.send(ctx, targetID, content, kind, SendOptions{})
}

// SendPassiveAs 用入站 msg_id 发送 QQ 被动回复并记录一次尝试；msg_seq 默认 1。
// 结果分类与主动发送一致：明确失败 failed，超时/5xx/无消息 id unknown，均不自动重放。
func (s *Service) SendPassiveAs(ctx context.Context, targetID int64, content, kind, msgID string, msgSeq int) (domain.QQBotDelivery, error) {
	if strings.TrimSpace(msgID) == "" {
		return domain.QQBotDelivery{}, errorf(http.StatusBadRequest, domain.CodeInvalidQQBotMessage, "被动回复缺少消息 ID")
	}
	if msgSeq <= 0 {
		msgSeq = 1
	}
	return s.send(ctx, targetID, content, kind, SendOptions{MsgID: msgID, MsgSeq: msgSeq})
}

func (s *Service) send(ctx context.Context, targetID int64, content, kind string, opts SendOptions) (domain.QQBotDelivery, error) {
	content = strings.TrimSpace(content)
	if targetID <= 0 {
		return domain.QQBotDelivery{}, errorf(http.StatusBadRequest, domain.CodeInvalidQQBotMessage, "目标 ID 非法")
	}
	if content == "" {
		return domain.QQBotDelivery{}, errorf(http.StatusBadRequest, domain.CodeInvalidQQBotMessage, "消息内容不能为空")
	}
	if utf8.RuneCountInString(content) > domain.QQBotMaxMessageRunes {
		return domain.QQBotDelivery{}, errorf(http.StatusBadRequest, domain.CodeInvalidQQBotMessage, "消息内容不能超过 %d 个字符", domain.QQBotMaxMessageRunes)
	}
	if s.store == nil {
		return domain.QQBotDelivery{}, errorf(http.StatusInternalServerError, domain.CodeStorageError, "存储未初始化")
	}
	target, err := s.store.GetQQBotTarget(ctx, targetID)
	if err != nil {
		if errors.Is(err, persistence.ErrNotFound) {
			return domain.QQBotDelivery{}, errorf(http.StatusNotFound, domain.CodeQQBotTargetNotFound, "QQ 目标不存在")
		}
		return domain.QQBotDelivery{}, errorf(http.StatusInternalServerError, domain.CodeStorageError, "读取 QQ 目标失败")
	}
	if !target.Enabled {
		return domain.QQBotDelivery{}, errorf(http.StatusConflict, domain.CodeQQBotTargetDisabled, "QQ 目标已停用")
	}
	creds, err := s.credentials(ctx)
	if err != nil {
		return domain.QQBotDelivery{}, err
	}
	if !configured(creds) {
		return domain.QQBotDelivery{}, errorf(http.StatusConflict, domain.CodeQQBotNotConfigured, "QQ 机器人未启用或未配置 AppID/AppSecret")
	}

	start := s.now()
	delivery := domain.QQBotDelivery{
		TargetID: target.ID, TargetType: target.Type, OpenID: target.OpenID, TargetName: target.Name,
		Kind: kind, Content: content, CreatedAt: start.Format(time.RFC3339Nano),
	}
	finish := func(status, code, upstreamCode, message, messageID string, sentAt time.Time) (domain.QQBotDelivery, error) {
		delivery.Status = status
		delivery.ErrorCode = code
		delivery.UpstreamCode = upstreamCode
		delivery.ErrorMessage = message
		delivery.MessageID = messageID
		delivery.DurationMS = s.now().Sub(start).Milliseconds()
		if !sentAt.IsZero() {
			delivery.SentAt = sentAt.UTC().Format(time.RFC3339Nano)
		}
		saved, err := s.store.InsertQQBotDelivery(ctx, delivery)
		if err != nil {
			return domain.QQBotDelivery{}, errorf(http.StatusInternalServerError, domain.CodeStorageError, "写入 QQ 发送记录失败")
		}
		return saved, nil
	}

	token, err := s.token(ctx)
	if err != nil {
		var svcErr *Error
		if errors.As(err, &svcErr) && svcErr.Code == domain.CodeQQBotNotConfigured {
			return domain.QQBotDelivery{}, svcErr
		}
		code := domain.CodeQQBotSendFailed
		if errors.As(err, &svcErr) && svcErr.Code != "" {
			code = svcErr.Code
		}
		return finish(domain.QQBotDeliveryFailed, code, "", err.Error(), "", time.Time{})
	}

	result, sendErr := s.client.SendMarkdownWithOptions(ctx, token, target.Type, target.OpenID, content, opts)
	if sendErr != nil {
		var apiErr *APIError
		if errors.As(sendErr, &apiErr) && apiErr.Kind == KindUnauthorized {
			// 401 表示未发送；失效缓存后只重试一次。
			s.invalidateToken()
			token, tokenErr := s.token(ctx)
			if tokenErr != nil {
				code := domain.CodeQQBotSendFailed
				var svcErr *Error
				if errors.As(tokenErr, &svcErr) && svcErr.Code != "" {
					code = svcErr.Code
				}
				return finish(domain.QQBotDeliveryFailed, code, apiErr.Code, tokenErr.Error(), "", time.Time{})
			}
			result, sendErr = s.client.SendMarkdownWithOptions(ctx, token, target.Type, target.OpenID, content, opts)
		}
		if sendErr != nil {
			var finalErr *APIError
			_ = errors.As(sendErr, &finalErr)
			status := domain.QQBotDeliveryFailed
			code := domain.CodeQQBotSendFailed
			upstreamCode := ""
			if finalErr != nil {
				upstreamCode = finalErr.Code
				if finalErr.Kind == KindSendUnknown {
					status = domain.QQBotDeliveryUnknown
					code = domain.CodeQQBotSendUnknown
				} else if finalErr.Kind == KindUnauthorized {
					code = domain.CodeQQBotCredentialsInvalid
				}
			}
			return finish(status, code, upstreamCode, sendErr.Error(), "", time.Time{})
		}
	}
	now := s.now()
	return finish(domain.QQBotDeliverySent, "", "", "", result.MessageID, now)
}

// HandleCallback 处理 Webhook：op 13 返回验证签名；op 0 验签、落库并返回 ACK。
// 返回值可直接写入 HTTP 响应；error 为 *Error 时调用方应按其 Status 输出错误信封。
func (s *Service) HandleCallback(ctx context.Context, headers http.Header, body []byte) (int, any, error) {
	if len(body) > MaxCallbackBodyBytes {
		return 0, nil, errorf(http.StatusRequestEntityTooLarge, domain.CodeInvalidJSON, "回调请求体过大")
	}
	creds, err := s.credentials(ctx)
	if err != nil {
		return 0, nil, err
	}
	if !configured(creds) {
		return 0, nil, errorf(http.StatusServiceUnavailable, domain.CodeQQBotNotConfigured, "QQ 机器人未启用或未配置 AppID/AppSecret")
	}
	if appID := strings.TrimSpace(headers.Get("X-Bot-Appid")); appID != "" && appID != creds.AppID {
		return 0, nil, errorf(http.StatusUnauthorized, domain.CodeQQBotCallbackVerificationFail, "回调 AppID 不匹配")
	}
	env, err := ParseEnvelope(body)
	if err != nil {
		return 0, nil, errorf(http.StatusBadRequest, domain.CodeInvalidJSON, "回调请求体非法")
	}
	switch env.Op {
	case 13:
		validation, err := ParseValidation(env)
		if err != nil {
			return 0, nil, errorf(http.StatusBadRequest, domain.CodeInvalidJSON, "回调地址验证参数非法")
		}
		signature, err := SignValidation(creds.AppSecret, validation.EventTs, validation.PlainToken)
		if err != nil {
			return 0, nil, errorf(http.StatusInternalServerError, domain.CodeInternalError, "生成回调验证签名失败")
		}
		return http.StatusOK, ValidationResponse{PlainToken: validation.PlainToken, Signature: signature}, nil
	case 0:
		if err := VerifyCallbackSignature(creds.AppSecret, headers.Get("X-Signature-Timestamp"), headers.Get("X-Signature-Ed25519"), body); err != nil {
			return 0, nil, errorf(http.StatusUnauthorized, domain.CodeQQBotCallbackVerificationFail, "回调签名校验失败")
		}
		event, target, err := ParseDispatch(env, body, s.now())
		if err != nil {
			return 0, nil, errorf(http.StatusBadRequest, domain.CodeInvalidJSON, "回调事件数据非法")
		}
		_, isCommand := domain.ParseQQBotCommand(event.Content)
		inserted, err := s.store.RecordQQBotEventWithAIReply(ctx, event, target, creds.LLMEnabled && !isCommand)
		if err != nil {
			return 0, nil, errorf(http.StatusInternalServerError, domain.CodeStorageError, "保存 QQ 回调事件失败")
		}
		if inserted {
			s.wakeAIReply()
		}
		return http.StatusOK, CallbackAck{Op: 12, D: 0}, nil
	default:
		// 其他 op 不属于 Webhook 事件；ACK 避免平台重试。
		return http.StatusOK, CallbackAck{Op: 12, D: 0}, nil
	}
}

// Overview 读取本地设置/计数并补充回调监听状态；不访问 QQ。
func (s *Service) Overview(ctx context.Context, listenerEnabled bool) (domain.QQBotOverview, error) {
	if s.store == nil {
		return domain.QQBotOverview{}, errorf(http.StatusInternalServerError, domain.CodeStorageError, "存储未初始化")
	}
	settings, err := s.store.GetQQBotSettings(ctx)
	if err != nil {
		return domain.QQBotOverview{}, errorf(http.StatusInternalServerError, domain.CodeStorageError, "读取 QQ 机器人设置失败")
	}
	stats, err := s.store.QQBotStats(ctx)
	if err != nil {
		return domain.QQBotOverview{}, errorf(http.StatusInternalServerError, domain.CodeStorageError, "读取 QQ 机器人统计失败")
	}
	return domain.QQBotOverview{
		Configured:              settings.AppID != "" && settings.HasAppSecret,
		Enabled:                 settings.Enabled,
		AppID:                   settings.AppID,
		HasAppSecret:            settings.HasAppSecret,
		CallbackURL:             settings.CallbackURL,
		CallbackListenerEnabled: listenerEnabled,
		CallbackPath:            CallbackPath,
		TargetCount:             stats.TargetCount,
		EventCount:              stats.EventCount,
		DeliveryCount:           stats.DeliveryCount,
		FailedDeliveryCount:     stats.FailedDeliveryCount,
		UnknownDeliveryCount:    stats.UnknownDeliveryCount,
		LastEventAt:             stats.LastEventAt,
		LastDeliveryAt:          stats.LastDeliveryAt,
		LastDeliveryStatus:      stats.LastDeliveryStatus,
		LastDeliveryErrorCode:   stats.LastDeliveryErrorCode,
	}, nil
}

// ValidateLLMSettings 校验拟保存的 LLM 设置；启用时必须具备 Base URL、Key 与默认模型。
// customKey 是本次提交后的有效自定义 Key（新输入优先，否则为已保存值）；hasCustomKey
// 表示保存后是否存在自定义 Key。下游 Key 只在此处做本地只读校验，不访问网络。
func (s *Service) ValidateLLMSettings(ctx context.Context, settings domain.QQBotSettings, customKey string, hasCustomKey bool) *Error {
	source := settings.LLMKeySource
	if source == "" {
		source = domain.QQBotLLMKeySourceDownstream
	}
	if source != domain.QQBotLLMKeySourceDownstream && source != domain.QQBotLLMKeySourceCustom {
		return errorf(http.StatusBadRequest, domain.CodeInvalidQQBotLLMSettings, "Key 来源只能是 downstream 或 custom")
	}
	if settings.LLMDownstreamKeyID < 0 {
		return errorf(http.StatusBadRequest, domain.CodeInvalidQQBotLLMSettings, "下游 Key ID 非法")
	}
	if strings.TrimSpace(settings.LLMBaseURL) != "" {
		if _, err := normalizeLLMBaseURL(settings.LLMBaseURL); err != nil {
			return errorf(http.StatusBadRequest, domain.CodeInvalidQQBotLLMSettings, "Base URL 必须是合法的 http/https 绝对地址")
		}
	}
	if strings.TrimSpace(settings.LLMDefaultModel) != "" {
		if utf8.RuneCountInString(settings.LLMDefaultModel) > domain.QQBotLLMMaxModelRunes || hasControl(settings.LLMDefaultModel) {
			return errorf(http.StatusBadRequest, domain.CodeInvalidQQBotLLMSettings, "默认模型过长或包含控制字符")
		}
	}
	if settings.LLMHistoryTurns < domain.QQBotLLMHistoryMin || settings.LLMHistoryTurns > domain.QQBotLLMHistoryMax {
		return errorf(http.StatusBadRequest, domain.CodeInvalidQQBotLLMSettings, "历史轮数必须在 1–20 之间")
	}
	if customKey != "" {
		if utf8.RuneCountInString(customKey) > domain.QQBotLLMMaxAPIKeyRunes || hasControl(customKey) {
			return errorf(http.StatusBadRequest, domain.CodeInvalidQQBotLLMSettings, "自定义 Key 过长或包含控制字符")
		}
	}
	if !settings.LLMEnabled {
		return nil
	}
	if strings.TrimSpace(settings.LLMBaseURL) == "" {
		return errorf(http.StatusBadRequest, domain.CodeInvalidQQBotLLMSettings, "启用大模型回复前必须填写 Base URL")
	}
	if strings.TrimSpace(settings.LLMDefaultModel) == "" {
		return errorf(http.StatusBadRequest, domain.CodeInvalidQQBotLLMSettings, "启用大模型回复前必须指定默认模型")
	}
	if source == domain.QQBotLLMKeySourceDownstream {
		if settings.LLMDownstreamKeyID <= 0 {
			return errorf(http.StatusBadRequest, domain.CodeInvalidQQBotLLMSettings, "启用大模型回复前必须选择下游 Key")
		}
		if _, err := s.resolveLLMKey(ctx, source, settings.LLMDownstreamKeyID, ""); err != nil {
			return err
		}
		return nil
	}
	if !hasCustomKey {
		return errorf(http.StatusConflict, domain.CodeQQBotLLMNotConfigured, "启用大模型回复前必须填写自定义 Key")
	}
	return nil
}

// resolveLLMKey 解析下游 Key（内部解密）或自定义 Key；绝不把结果写入响应或日志。
func (s *Service) resolveLLMKey(ctx context.Context, source string, downstreamID int64, customKey string) (string, *Error) {
	if s.store == nil {
		return "", errorf(http.StatusInternalServerError, domain.CodeStorageError, "存储未初始化")
	}
	switch source {
	case domain.QQBotLLMKeySourceDownstream:
		if downstreamID <= 0 {
			return "", errorf(http.StatusBadRequest, domain.CodeInvalidQQBotLLMSettings, "下游 Key ID 非法")
		}
		key, err := s.store.GetKey(ctx, downstreamID)
		if err != nil {
			if errors.Is(err, persistence.ErrNotFound) {
				return "", errorf(http.StatusBadRequest, domain.CodeInvalidQQBotLLMSettings, "下游 Key 不存在")
			}
			return "", errorf(http.StatusInternalServerError, domain.CodeStorageError, "读取下游 Key 失败")
		}
		if ok, _ := key.KeyStateProblem(s.now()); !ok {
			return "", errorf(http.StatusBadRequest, domain.CodeInvalidQQBotLLMSettings, "下游 Key 已停用、吊销或过期")
		}
		cipher, err := s.store.GetKeySecret(ctx, downstreamID)
		if err != nil {
			if errors.Is(err, persistence.ErrSecretUnavailable) {
				return "", errorf(http.StatusBadRequest, domain.CodeInvalidQQBotLLMSettings, "该下游 Key 没有可用的明文副本，请轮换后再选择")
			}
			return "", errorf(http.StatusInternalServerError, domain.CodeStorageError, "读取下游 Key 凭据失败")
		}
		if s.vault == nil {
			return "", errorf(http.StatusInternalServerError, domain.CodeStorageError, "主密钥未配置，无法读取下游 Key")
		}
		plain, err := s.vault.Decrypt(cipher)
		if err != nil || strings.TrimSpace(plain) == "" {
			return "", errorf(http.StatusInternalServerError, domain.CodeStorageError, "解密下游 Key 失败")
		}
		return plain, nil
	case domain.QQBotLLMKeySourceCustom:
		customKey = strings.TrimSpace(customKey)
		if customKey == "" {
			return "", errorf(http.StatusConflict, domain.CodeQQBotLLMNotConfigured, "尚未填写自定义 Key")
		}
		if utf8.RuneCountInString(customKey) > domain.QQBotLLMMaxAPIKeyRunes || hasControl(customKey) {
			return "", errorf(http.StatusBadRequest, domain.CodeInvalidQQBotLLMSettings, "自定义 Key 过长或包含控制字符")
		}
		return customKey, nil
	default:
		return "", errorf(http.StatusBadRequest, domain.CodeInvalidQQBotLLMSettings, "Key 来源只能是 downstream 或 custom")
	}
}

func mapLLMError(err error) *Error {
	var llmErr *LLMError
	if errors.As(err, &llmErr) {
		switch llmErr.Kind {
		case LLMKindCredentialsInvalid:
			return errorf(http.StatusBadRequest, domain.CodeQQBotLLMCredentialsInvalid, "大模型凭证无效")
		case LLMKindInvalidResponse:
			return errorf(http.StatusBadGateway, domain.CodeQQBotLLMUpstreamUnavailable, "大模型响应格式异常")
		default:
			return errorf(http.StatusBadGateway, domain.CodeQQBotLLMUpstreamUnavailable, "访问大模型接口失败")
		}
	}
	return errorf(http.StatusBadGateway, domain.CodeQQBotLLMUpstreamUnavailable, "访问大模型接口失败")
}

// ListLLMModels 按草稿或已保存设置拉取 OpenAI 兼容 /models；不落库、不返回 Key。
func (s *Service) ListLLMModels(ctx context.Context, in domain.QQBotLLMModelsInput) ([]string, error) {
	if s.store == nil {
		return nil, errorf(http.StatusInternalServerError, domain.CodeStorageError, "存储未初始化")
	}
	creds, err := s.store.GetQQBotCredentials(ctx)
	if err != nil {
		return nil, errorf(http.StatusInternalServerError, domain.CodeStorageError, "读取大模型设置失败")
	}
	baseURL := creds.LLMBaseURL
	if in.BaseURL != nil {
		baseURL = strings.TrimSpace(*in.BaseURL)
	}
	source := creds.LLMKeySource
	if source == "" {
		source = domain.QQBotLLMKeySourceDownstream
	}
	if in.KeySource != nil {
		source = strings.TrimSpace(*in.KeySource)
	}
	downstreamID := creds.LLMDownstreamKeyID
	if in.DownstreamKeyID != nil {
		downstreamID = *in.DownstreamKeyID
	}
	customKey := ""
	if source == domain.QQBotLLMKeySourceCustom {
		if in.APIKey != nil {
			customKey = strings.TrimSpace(*in.APIKey)
		} else {
			customKey, _ = s.store.GetQQBotLLMApiKey(ctx)
		}
	}
	if strings.TrimSpace(baseURL) == "" {
		return nil, errorf(http.StatusBadRequest, domain.CodeInvalidQQBotLLMSettings, "Base URL 不能为空")
	}
	normalized, err := normalizeLLMBaseURL(baseURL)
	if err != nil {
		return nil, errorf(http.StatusBadRequest, domain.CodeInvalidQQBotLLMSettings, "Base URL 必须是合法的 http/https 绝对地址")
	}
	secret, svcErr := s.resolveLLMKey(ctx, source, downstreamID, customKey)
	if svcErr != nil {
		return nil, svcErr
	}
	listCtx, cancel := context.WithTimeout(ctx, 20*time.Second)
	defer cancel()
	models, err := NewLLMClient(normalized, secret, s.llmHTTP).ListModels(listCtx)
	if err != nil {
		return nil, mapLLMError(err)
	}
	return models, nil
}

// RunAIReply 是后台被动回复 worker；启动先恢复遗留 sending 为 unknown，之后每秒/唤醒处理。
// MODELHARBOR_DISABLE_WORKERS 时不启动，pending 任务保留在库中等待下次启动。
func (s *Service) RunAIReply(ctx context.Context) {
	if s.store == nil {
		return
	}
	if err := s.store.RecoverQQBotAIReplySending(ctx); err != nil {
		s.logger.Warn("qqbot.ai_reply_recover_failed", "error_class", "storage")
	}
	ticker := time.NewTicker(time.Second)
	defer ticker.Stop()
	for {
		select {
		case <-ctx.Done():
			return
		case <-s.aiWake:
		case <-ticker.C:
		}
		for {
			processed, err := s.ProcessNextAIReply(ctx)
			if err != nil {
				s.logger.Warn("qqbot.ai_reply_worker_failed", "error_class", "internal")
				break
			}
			if !processed {
				break
			}
		}
	}
}

// ProcessNextAIReply 领取并处理一条 pending 任务；没有任务返回 false。供 worker 与测试调用。
func (s *Service) ProcessNextAIReply(ctx context.Context) (bool, error) {
	if s.store == nil {
		return false, nil
	}
	job, ok, err := s.store.ClaimQQBotAIReply(ctx)
	if err != nil {
		return false, err
	}
	if !ok {
		return false, nil
	}
	s.processAIReply(ctx, job)
	return true, nil
}

func (s *Service) processAIReply(parent context.Context, job domain.QQBotAIReply) {
	ctx, cancel := context.WithTimeout(parent, 90*time.Second)
	defer cancel()
	start := s.now()
	finish := func(status, code, message string, fallbackUsed bool, sentAt time.Time) {
		at := ""
		if !sentAt.IsZero() {
			at = sentAt.UTC().Format(time.RFC3339Nano)
		}
		if err := s.store.FinishQQBotAIReply(ctx, job.ID, status, code, message, fallbackUsed, at, s.now().Sub(start).Milliseconds()); err != nil {
			s.logger.Warn("qqbot.ai_reply_finish_failed", "error_class", "storage")
		}
	}
	creds, err := s.credentials(ctx)
	if err != nil {
		finish(domain.QQBotAIReplyFailed, domain.CodeStorageError, "读取大模型设置失败", false, time.Time{})
		return
	}
	if !creds.LLMEnabled {
		finish(domain.QQBotAIReplyFailed, domain.CodeQQBotLLMDisabled, "大模型回复已关闭", false, time.Time{})
		return
	}
	target, err := s.store.GetQQBotTargetByTypeOpenID(ctx, job.TargetType, job.OpenID)
	if err != nil {
		finish(domain.QQBotAIReplyFailed, domain.CodeQQBotTargetNotFound, "QQ 目标不存在", false, time.Time{})
		return
	}
	if !target.Enabled {
		finish(domain.QQBotAIReplyFailed, domain.CodeQQBotTargetDisabled, "QQ 目标已停用", false, time.Time{})
		return
	}
	baseURL, apiKey, model, turns, cfgErr := s.resolveWorkerLLMConfig(ctx, creds)
	if cfgErr != nil {
		s.finishWithFallback(ctx, job, target.ID, domain.QQBotAIReplyFailed, cfgErr, finish)
		return
	}
	history, err := s.store.ListQQBotAIMessages(ctx, job.TargetType, job.OpenID, turns*2)
	if err != nil {
		s.finishWithFallback(ctx, job, target.ID, domain.QQBotAIReplyFailed,
			errorf(http.StatusInternalServerError, domain.CodeQQBotLLMReplyFailed, "读取对话历史失败"), finish)
		return
	}
	messages := buildLLMMessages(history, job.Content)
	reply, err := NewLLMClient(baseURL, apiKey, s.llmHTTP).Chat(ctx, model, messages)
	if err != nil {
		finishCode := mapLLMError(err).Code
		s.finishWithFallback(ctx, job, target.ID, domain.QQBotAIReplyFailed,
			errorf(http.StatusBadGateway, finishCode, "大模型生成失败"), finish)
		return
	}
	reply = truncateQQReply(reply, domain.QQBotMaxMessageRunes)
	if reply == "" {
		s.finishWithFallback(ctx, job, target.ID, domain.QQBotAIReplyFailed,
			errorf(http.StatusBadGateway, domain.CodeQQBotLLMReplyFailed, "大模型回复为空"), finish)
		return
	}
	delivery, sendErr := s.SendPassiveAs(ctx, target.ID, reply, domain.QQBotDeliveryKindAIReply, job.InboundMessageID, 1)
	if sendErr != nil {
		finish(domain.QQBotAIReplyFailed, errorCodeOf(sendErr, domain.CodeQQBotLLMReplyFailed), "发送被动回复失败", false, time.Time{})
		return
	}
	if delivery.Status != domain.QQBotDeliverySent {
		finish(delivery.Status, delivery.ErrorCode, "发送被动回复失败", false, time.Time{})
		return
	}
	if err := s.store.SaveQQBotAITurn(ctx, job.TargetType, job.OpenID, job.Content, reply, turns*2); err != nil {
		s.logger.Warn("qqbot.ai_reply_history_failed", "error_class", "storage")
	}
	finish(domain.QQBotAIReplySent, "", "", false, parseDeliveryTime(delivery.SentAt, s.now()))
}

func (s *Service) resolveWorkerLLMConfig(ctx context.Context, creds domain.QQBotCredentials) (baseURL, apiKey, model string, turns int, svcErr *Error) {
	baseURL = strings.TrimSpace(creds.LLMBaseURL)
	model = strings.TrimSpace(creds.LLMDefaultModel)
	turns = creds.LLMHistoryTurns
	if turns == 0 {
		turns = domain.QQBotLLMHistoryDefault
	}
	if baseURL == "" || model == "" || turns < domain.QQBotLLMHistoryMin || turns > domain.QQBotLLMHistoryMax {
		return "", "", "", 0, errorf(http.StatusConflict, domain.CodeQQBotLLMNotConfigured, "大模型回复配置不完整")
	}
	normalized, err := normalizeLLMBaseURL(baseURL)
	if err != nil {
		return "", "", "", 0, errorf(http.StatusConflict, domain.CodeQQBotLLMNotConfigured, "大模型 Base URL 非法")
	}
	source := creds.LLMKeySource
	if source == "" {
		source = domain.QQBotLLMKeySourceDownstream
	}
	customKey := ""
	if source == domain.QQBotLLMKeySourceCustom {
		var err error
		customKey, err = s.store.GetQQBotLLMApiKey(ctx)
		if err != nil {
			return "", "", "", 0, errorf(http.StatusConflict, domain.CodeQQBotLLMNotConfigured, "自定义 Key 不可用")
		}
	}
	secret, keyErr := s.resolveLLMKey(ctx, source, creds.LLMDownstreamKeyID, customKey)
	if keyErr != nil {
		return "", "", "", 0, keyErr
	}
	return normalized, secret, model, turns, nil
}

func (s *Service) finishWithFallback(ctx context.Context, job domain.QQBotAIReply, targetID int64, failureStatus string, cause *Error, finish func(status, code, message string, fallbackUsed bool, sentAt time.Time)) {
	delivery, err := s.SendPassiveAs(ctx, targetID, domain.QQBotLLMFallbackMessage, domain.QQBotDeliveryKindAIFallback, job.InboundMessageID, 1)
	if err != nil {
		finish(failureStatus, errorCodeOf(err, domain.CodeQQBotLLMReplyFailed), "发送失败提示失败", true, time.Time{})
		return
	}
	if delivery.Status == domain.QQBotDeliverySent {
		finish(domain.QQBotAIReplySent, cause.Code, "大模型失败，已发送固定提示", true, parseDeliveryTime(delivery.SentAt, s.now()))
		return
	}
	finish(delivery.Status, delivery.ErrorCode, "发送失败提示失败", true, time.Time{})
}

func errorCodeOf(err error, fallback string) string {
	var svcErr *Error
	if errors.As(err, &svcErr) && svcErr.Code != "" {
		return svcErr.Code
	}
	return fallback
}

func parseDeliveryTime(value string, fallback time.Time) time.Time {
	if strings.TrimSpace(value) == "" {
		return fallback
	}
	if t, err := time.Parse(time.RFC3339Nano, value); err == nil {
		return t
	}
	return fallback
}

// buildLLMMessages 由固定系统提示、最近历史与当前用户消息组成请求；历史总字符数封顶，
// 从最新往旧取，避免超长上下文。当前用户消息始终保留。
func buildLLMMessages(history []domain.QQBotAIMessage, userContent string) []LLMMessage {
	selected := make([]LLMMessage, 0, len(history)+2)
	used := utf8.RuneCountInString(domain.QQBotLLMSystemPrompt)
	for i := len(history) - 1; i >= 0; i-- {
		content := strings.TrimSpace(history[i].Content)
		if content == "" {
			continue
		}
		size := utf8.RuneCountInString(content)
		if used+size > domain.QQBotLLMMaxHistoryChars && len(selected) > 0 {
			break
		}
		selected = append(selected, LLMMessage{Role: history[i].Role, Content: content})
		used += size
	}
	out := make([]LLMMessage, 0, len(selected)+2)
	out = append(out, LLMMessage{Role: "system", Content: domain.QQBotLLMSystemPrompt})
	for i := len(selected) - 1; i >= 0; i-- {
		out = append(out, selected[i])
	}
	out = append(out, LLMMessage{Role: "user", Content: strings.TrimSpace(userContent)})
	return out
}

func truncateQQReply(content string, maxRunes int) string {
	content = strings.TrimSpace(content)
	if maxRunes <= 0 || content == "" {
		return ""
	}
	if utf8.RuneCountInString(content) <= maxRunes {
		return content
	}
	runes := []rune(content)
	if maxRunes == 1 {
		return "…"
	}
	return string(runes[:maxRunes-1]) + "…"
}
