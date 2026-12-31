package qqbot

import (
	"crypto/ed25519"
	"encoding/hex"
	"encoding/json"
	"testing"
	"time"
)

// 用官方签名文档的 secret/body/timestamp 生成签名并验证；再验证改 body/时间戳会失败。
// 官方示例里的 event signature 与示例 body 不自洽，故不把它作为固定期望值；
// 下方 SignValidation 使用官方 op 13 固定向量作为算法锚点。
func TestVerifyCallbackSignatureRoundTrip(t *testing.T) {
	secret := "naOC0ocQE3shWLAfffVLB1rhYPG7"
	body := []byte(`{ "op": 0,"d": {}, "t": "GATEWAY_EVENT_NAME"}`)
	timestamp := "1725442341"
	_, private, err := deriveKey(secret)
	if err != nil {
		t.Fatalf("deriveKey: %v", err)
	}
	signature := hex.EncodeToString(ed25519.Sign(private, []byte(timestamp+string(body))))
	if err := VerifyCallbackSignature(secret, timestamp, signature, body); err != nil {
		t.Fatalf("signature round trip rejected: %v", err)
	}
	if err := VerifyCallbackSignature(secret, timestamp, signature, []byte(`{"op":0}`)); err == nil {
		t.Fatal("changed body must fail signature verification")
	}
	if err := VerifyCallbackSignature(secret, "1725442342", signature, body); err == nil {
		t.Fatal("changed timestamp must fail signature verification")
	}
	if err := VerifyCallbackSignature("", timestamp, signature, body); err == nil {
		t.Fatal("empty secret must fail")
	}
}

// 官方 Webhook 文档示例：op 13 的 plain_token/event_ts → signature。
func TestSignValidationOfficialVector(t *testing.T) {
	secret := "DG5g3B4j9X2KOErG"
	got, err := SignValidation(secret, "1725442341", "Arq0D5A61EgUu4OxUvOp")
	if err != nil {
		t.Fatalf("SignValidation: %v", err)
	}
	want := "87befc99c42c651b3aac0278e71ada338433ae26fcb24307bdc5ad38c1adc2d01bcfcadc0842edac85e85205028a1132afe09280305f13aa6909ffc2d652c706"
	if got != want {
		t.Fatalf("signature = %s, want %s", got, want)
	}
}

func TestParseDispatchC2CAndTarget(t *testing.T) {
	body := []byte(`{"id":"evt-1","op":0,"t":"C2C_MESSAGE_CREATE","d":{"id":"msg-1","author":{"user_openid":"user-1","username":"Alice"},"content":"hello","timestamp":"2026-07-21T10:00:00+08:00"}}`)
	env, err := ParseEnvelope(body)
	if err != nil {
		t.Fatal(err)
	}
	received := time.Date(2026, 12, 31, 10, 0, 0, 0, time.UTC)
	event, target, err := ParseDispatch(env, body, received)
	if err != nil {
		t.Fatalf("ParseDispatch: %v", err)
	}
	if event.EventID != "evt-1" || event.EventType != "C2C_MESSAGE_CREATE" || event.MessageID != "msg-1" {
		t.Fatalf("event identity = %+v", event)
	}
	if event.UserOpenID != "user-1" || event.Content != "hello" || event.GroupOpenID != "" {
		t.Fatalf("event fields = %+v", event)
	}
	if target == nil || target.Type != "c2c" || target.OpenID != "user-1" || target.Name != "Alice" {
		t.Fatalf("target = %+v", target)
	}
	if len(event.Payload) == 0 || event.OccurredAt != "2026-07-21T02:00:00Z" {
		t.Fatalf("payload/occurred = %s / %s", event.Payload, event.OccurredAt)
	}
}

func TestParseDispatchGroupAndGroupAdd(t *testing.T) {
	body := []byte(`{"id":"evt-2","op":0,"t":"GROUP_AT_MESSAGE_CREATE","d":{"id":"msg-2","author":{"member_openid":"member-1","username":"Bob"},"group_openid":"group-1","content":"hi","timestamp":"2026-07-21T10:05:00+08:00"}}`)
	env, err := ParseEnvelope(body)
	if err != nil {
		t.Fatal(err)
	}
	event, target, err := ParseDispatch(env, body, time.Now())
	if err != nil {
		t.Fatalf("ParseDispatch group: %v", err)
	}
	if event.UserOpenID != "member-1" || event.GroupOpenID != "group-1" {
		t.Fatalf("group event fields = %+v", event)
	}
	if target == nil || target.Type != "group" || target.OpenID != "group-1" {
		t.Fatalf("group target = %+v", target)
	}

	addBody := []byte(`{"id":"evt-3","op":0,"t":"GROUP_ADD_ROBOT","d":{"group_openid":"group-2","op_member_openid":"member-2","timestamp":1784570534}}`)
	addEnv, err := ParseEnvelope(addBody)
	if err != nil {
		t.Fatal(err)
	}
	addEvent, addTarget, err := ParseDispatch(addEnv, addBody, time.Now())
	if err != nil {
		t.Fatalf("ParseDispatch group add: %v", err)
	}
	if addEvent.OccurredAt != "2026-07-20T18:02:14Z" {
		t.Fatalf("group add occurredAt = %s", addEvent.OccurredAt)
	}
	if addTarget == nil || addTarget.Type != "group" || addTarget.OpenID != "group-2" {
		t.Fatalf("group add target = %+v", addTarget)
	}
}

func TestParseDispatchFriendAddAndMissingID(t *testing.T) {
	body := []byte(`{"op":0,"t":"FRIEND_ADD","d":{"openid":"user-9","timestamp":1784570523}}`)
	env, err := ParseEnvelope(body)
	if err != nil {
		t.Fatal(err)
	}
	event, target, err := ParseDispatch(env, body, time.Now())
	if err != nil {
		t.Fatalf("ParseDispatch friend add: %v", err)
	}
	if event.EventID == "" || event.EventType != "FRIEND_ADD" || event.UserOpenID != "user-9" {
		t.Fatalf("friend add event = %+v", event)
	}
	if target == nil || target.Type != "c2c" || target.OpenID != "user-9" {
		t.Fatalf("friend add target = %+v", target)
	}
}

func TestParseDispatchPreservesRawPayload(t *testing.T) {
	body := []byte(`{"id":"evt-4","op":0,"t":"GROUP_DEL_ROBOT","d":{"group_openid":"group-3"}}`)
	env, err := ParseEnvelope(body)
	if err != nil {
		t.Fatal(err)
	}
	event, target, err := ParseDispatch(env, body, time.Now())
	if err != nil {
		t.Fatal(err)
	}
	var raw map[string]any
	if err := json.Unmarshal(event.Payload, &raw); err != nil || raw["t"] != "GROUP_DEL_ROBOT" {
		t.Fatalf("payload = %s, err=%v", event.Payload, err)
	}
	if target != nil {
		t.Fatalf("GROUP_DEL_ROBOT must not auto-register a target, got %+v", target)
	}
}

func TestParseDispatchGroupAllMessages(t *testing.T) {
	body := []byte(`{"id":"evt-5","op":0,"t":"GROUP_MESSAGE_CREATE","d":{"id":"msg-5","author":{"member_openid":"member-5"},"group_openid":"group-5","content":"all"}}`)
	env, err := ParseEnvelope(body)
	if err != nil {
		t.Fatal(err)
	}
	event, target, err := ParseDispatch(env, body, time.Now())
	if err != nil {
		t.Fatalf("ParseDispatch: %v", err)
	}
	if event.UserOpenID != "member-5" || event.GroupOpenID != "group-5" || event.Content != "all" {
		t.Fatalf("event = %+v", event)
	}
	if target == nil || target.Type != "group" || target.OpenID != "group-5" {
		t.Fatalf("target = %+v", target)
	}
}
