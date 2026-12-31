package qqbot

import (
	"crypto/ed25519"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"fmt"
	"strings"
	"time"

	"modelharbor/internal/domain"
)

const (
	// MaxCallbackBodyBytes 限制回调请求体，防止未验签的大包占用内存/数据库。
	MaxCallbackBodyBytes = 1 << 20
	CallbackPath         = "/qqbot/callback"
)

// CallbackEnvelope 是 QQ Webhook 的通用 payload（FR-QQ-002）。
type CallbackEnvelope struct {
	ID string          `json:"id"`
	Op int             `json:"op"`
	T  string          `json:"t"`
	D  json.RawMessage `json:"d"`
}

// ValidationPayload 是回调地址验证（op 13）的 d。
type ValidationPayload struct {
	PlainToken string `json:"plain_token"`
	EventTs    string `json:"event_ts"`
}

// ValidationResponse 是回调地址验证的返回体。
type ValidationResponse struct {
	PlainToken string `json:"plain_token"`
	Signature  string `json:"signature"`
}

// CallbackAck 是普通事件的 HTTP 回调 ACK。
type CallbackAck struct {
	Op int `json:"op"`
	D  int `json:"d"`
}

// deriveKey 按 QQ 官方文档由 AppSecret 重复/截断得到 32 字节 seed，再生成 Ed25519 密钥。
func deriveKey(appSecret string) (ed25519.PublicKey, ed25519.PrivateKey, error) {
	if appSecret == "" {
		return nil, nil, fmt.Errorf("app secret is empty")
	}
	seed := appSecret
	for len(seed) < ed25519.SeedSize {
		seed = strings.Repeat(seed, 2)
	}
	seed = seed[:ed25519.SeedSize]
	private := ed25519.NewKeyFromSeed([]byte(seed))
	public := private.Public().(ed25519.PublicKey)
	return public, private, nil
}

// VerifyCallbackSignature 校验 X-Signature-Ed25519 与 X-Signature-Timestamp。
func VerifyCallbackSignature(appSecret, timestamp, signatureHex string, body []byte) error {
	if appSecret == "" {
		return fmt.Errorf("app secret is empty")
	}
	if strings.TrimSpace(timestamp) == "" || strings.TrimSpace(signatureHex) == "" {
		return fmt.Errorf("missing signature headers")
	}
	signature, err := hex.DecodeString(strings.TrimSpace(signatureHex))
	if err != nil || len(signature) != ed25519.SignatureSize {
		return fmt.Errorf("invalid signature")
	}
	public, _, err := deriveKey(appSecret)
	if err != nil {
		return err
	}
	msg := make([]byte, 0, len(timestamp)+len(body))
	msg = append(msg, timestamp...)
	msg = append(msg, body...)
	if !ed25519.Verify(public, msg, signature) {
		return fmt.Errorf("signature mismatch")
	}
	return nil
}

// SignValidation 生成回调地址验证响应中的签名。
func SignValidation(appSecret, eventTs, plainToken string) (string, error) {
	_, private, err := deriveKey(appSecret)
	if err != nil {
		return "", err
	}
	msg := []byte(eventTs + plainToken)
	return hex.EncodeToString(ed25519.Sign(private, msg)), nil
}

// ParseEnvelope 解析通用回调 payload；调用方先按 op 决定是否验签。
func ParseEnvelope(body []byte) (CallbackEnvelope, error) {
	var env CallbackEnvelope
	if err := json.Unmarshal(body, &env); err != nil {
		return env, fmt.Errorf("invalid callback payload")
	}
	return env, nil
}

// ParseValidation 解析 op 13 的 d。
func ParseValidation(env CallbackEnvelope) (ValidationPayload, error) {
	var p ValidationPayload
	if err := json.Unmarshal(env.D, &p); err != nil || p.PlainToken == "" || p.EventTs == "" {
		return p, fmt.Errorf("invalid validation payload")
	}
	return p, nil
}

type eventData struct {
	ID          string          `json:"id"`
	Content     string          `json:"content"`
	GroupOpenID string          `json:"group_openid"`
	OpenID      string          `json:"openid"`
	Timestamp   json.RawMessage `json:"timestamp"`
	Author      struct {
		UserOpenID     string `json:"user_openid"`
		MemberOpenID   string `json:"member_openid"`
		Username       string `json:"username"`
		MemberNickname string `json:"member_nickname"`
	} `json:"author"`
}

// ParseDispatch 从 op 0 回调解析事件、目标候选与原始 payload。
func ParseDispatch(env CallbackEnvelope, body []byte, receivedAt time.Time) (domain.QQBotEvent, *domain.QQBotTargetCandidate, error) {
	receivedAt = receivedAt.UTC()
	eventID := strings.TrimSpace(env.ID)
	if eventID == "" {
		sum := sha256.Sum256(body)
		eventID = "sha256:" + hex.EncodeToString(sum[:])
	}
	eventType := strings.TrimSpace(env.T)
	if eventType == "" {
		eventType = "UNKNOWN"
	}
	var data eventData
	if len(env.D) > 0 {
		if err := json.Unmarshal(env.D, &data); err != nil {
			return domain.QQBotEvent{}, nil, fmt.Errorf("invalid event data")
		}
	}
	occurred := receivedAt
	if t, ok := parseEventTimestamp(data.Timestamp); ok {
		occurred = t.UTC()
	}
	userOpenID := data.Author.UserOpenID
	if userOpenID == "" {
		userOpenID = data.Author.MemberOpenID
	}
	if userOpenID == "" {
		userOpenID = data.OpenID
	}
	event := domain.QQBotEvent{
		EventID:     eventID,
		EventType:   eventType,
		MessageID:   strings.TrimSpace(data.ID),
		UserOpenID:  userOpenID,
		GroupOpenID: data.GroupOpenID,
		Content:     data.Content,
		OccurredAt:  occurred.Format(time.RFC3339Nano),
		ReceivedAt:  receivedAt.Format(time.RFC3339Nano),
		Payload:     append(json.RawMessage(nil), body...),
	}
	var target *domain.QQBotTargetCandidate
	switch eventType {
	case "C2C_MESSAGE_CREATE":
		if userOpenID != "" {
			target = &domain.QQBotTargetCandidate{Type: domain.QQBotTargetC2C, OpenID: userOpenID, Name: strings.TrimSpace(data.Author.Username)}
		}
	case "GROUP_AT_MESSAGE_CREATE", "GROUP_MESSAGE_CREATE":
		if data.GroupOpenID != "" {
			target = &domain.QQBotTargetCandidate{Type: domain.QQBotTargetGroup, OpenID: data.GroupOpenID}
		}
	case "GROUP_ADD_ROBOT":
		if data.GroupOpenID != "" {
			target = &domain.QQBotTargetCandidate{Type: domain.QQBotTargetGroup, OpenID: data.GroupOpenID}
		}
	case "FRIEND_ADD":
		if data.OpenID != "" {
			target = &domain.QQBotTargetCandidate{Type: domain.QQBotTargetC2C, OpenID: data.OpenID}
		}
	}
	return event, target, nil
}

func parseEventTimestamp(raw json.RawMessage) (time.Time, bool) {
	if len(raw) == 0 || string(raw) == "null" {
		return time.Time{}, false
	}
	if raw[0] == '"' {
		var s string
		if err := json.Unmarshal(raw, &s); err != nil {
			return time.Time{}, false
		}
		for _, layout := range []string{time.RFC3339Nano, time.RFC3339} {
			if t, err := time.Parse(layout, s); err == nil {
				return t, true
			}
		}
		return time.Time{}, false
	}
	var seconds int64
	if err := json.Unmarshal(raw, &seconds); err == nil {
		return time.Unix(seconds, 0), true
	}
	return time.Time{}, false
}
