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
	APIBase    string
	HTTPClient *http.Client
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
	store  *persistence.Store
	clock  *bizclock.Clock
	logger *slog.Logger
	client *Client

	mu    sync.Mutex
	cache tokenCache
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
		store:  store,
		clock:  clock,
		logger: logger,
		client: NewClient(ClientOptions{BaseURL: opts.APIBase, HTTPClient: opts.HTTPClient}),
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

// Send 向已登记目标发送纯文本消息并记录一次尝试；QQ 明确失败或结果未知时仍返回 delivery，
// 由调用方/管理台展示，不自动重放未知结果。
func (s *Service) Send(ctx context.Context, targetID int64, content string) (domain.QQBotDelivery, error) {
	return s.SendAs(ctx, targetID, content, domain.QQBotDeliveryKindManual)
}

// SendAs sends the same bounded plain-text QQ message while tagging the delivery kind
// (manual, notification or notification_test). It preserves the existing result semantics.
func (s *Service) SendAs(ctx context.Context, targetID int64, content, kind string) (domain.QQBotDelivery, error) {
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

	result, sendErr := s.client.SendText(ctx, token, target.Type, target.OpenID, content)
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
			result, sendErr = s.client.SendText(ctx, token, target.Type, target.OpenID, content)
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
		if _, err := s.store.RecordQQBotEvent(ctx, event, target); err != nil {
			return 0, nil, errorf(http.StatusInternalServerError, domain.CodeStorageError, "保存 QQ 回调事件失败")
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
