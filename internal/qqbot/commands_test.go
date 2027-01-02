package qqbot

import (
	"context"
	"encoding/json"
	"net/http"
	"reflect"
	"strings"
	"testing"

	"modelharbor/internal/domain"
)

type recordingCommandHandler struct {
	events []domain.QQBotEvent
	reply  string
	err    error
}

func (h *recordingCommandHandler) HandleMessage(_ context.Context, event domain.QQBotEvent) (string, error) {
	h.events = append(h.events, event)
	return h.reply, h.err
}

func commandCallback(t *testing.T, svc *Service, eventID, content string) {
	t.Helper()
	raw, _ := json.Marshal(map[string]any{
		"id": eventID, "op": 0, "t": "C2C_MESSAGE_CREATE",
		"d": map[string]any{
			"id":      "msg-" + eventID,
			"author":  map[string]any{"user_openid": "user-1", "username": "Alice"},
			"content": content, "timestamp": "2027-01-02T10:00:00+08:00",
		},
	})
	status, _, err := svc.HandleCallback(context.Background(), signEvent(t, "secret-1", raw, "1725442341"), raw)
	if err != nil || status != http.StatusOK {
		t.Fatalf("callback %s: status=%d err=%v", content, status, err)
	}
}

func TestCommandCallbacksEnqueueWithoutAIAndWorkerRepliesMarkdown(t *testing.T) {
	svc, store, fakeQQ, fakeLLM, _ := newAIEnv(t)
	ctx := context.Background()
	commandCallback(t, svc, "evt-bind", "/绑定 user@example.com")
	// Recognized commands are persisted for the command worker and must not also get
	// an AI reply (which might duplicate or contradict the deterministic response).
	if _, err := store.GetQQBotAIReplyByEventID(ctx, "evt-bind"); err == nil {
		t.Fatal("command event must not enqueue an AI reply")
	}
	jobs, err := store.ListQQBotCommands(ctx, 20)
	if err != nil || len(jobs) != 1 || jobs[0].Status != domain.LotteryCommandPending ||
		jobs[0].Content != "/绑定 user@example.com" || jobs[0].UserOpenID != "user-1" || jobs[0].InboundMessageID != "msg-evt-bind" {
		t.Fatalf("command jobs=%+v err=%v", jobs, err)
	}
	// A duplicate callback is ACKed but never enqueues a second command or sends again.
	commandCallback(t, svc, "evt-bind", "/绑定 user@example.com")
	handler := &recordingCommandHandler{reply: "验证码已发送，请查收。"}
	svc.SetCommandHandler(handler)
	processed, err := svc.ProcessNextCommand(ctx)
	if err != nil || !processed {
		t.Fatalf("process first = %v %v", processed, err)
	}
	if len(handler.events) != 1 || handler.events[0].EventID != "evt-bind" || handler.events[0].UserOpenID != "user-1" {
		t.Fatalf("handler events = %+v", handler.events)
	}
	var body map[string]any
	if err := json.Unmarshal([]byte(fakeQQ.lastBody), &body); err != nil {
		t.Fatalf("sent body %q: %v", fakeQQ.lastBody, err)
	}
	markdown, _ := body["markdown"].(map[string]any)
	if body["msg_type"] != float64(2) || markdown["content"] != "验证码已发送，请查收。" ||
		body["msg_id"] != "msg-evt-bind" || body["msg_seq"] != float64(1) {
		t.Fatalf("command passive reply = %#v", body)
	}
	if fakeLLM.calls != 0 || fakeQQ.tokenCalls != 1 || fakeQQ.sendCalls != 1 {
		t.Fatalf("unexpected calls: llm=%d token=%d send=%d", fakeLLM.calls, fakeQQ.tokenCalls, fakeQQ.sendCalls)
	}
	deliveries, err := store.ListQQBotDeliveries(ctx, 20)
	if err != nil || len(deliveries) != 1 || deliveries[0].Kind != domain.QQBotDeliveryKindLottery {
		t.Fatalf("command delivery = %+v err=%v", deliveries, err)
	}
	jobs, _ = store.ListQQBotCommands(ctx, 20)
	if jobs[0].Status != domain.LotteryCommandDone || jobs[0].ResultCode != "ok" || jobs[0].ResponseText == "" || jobs[0].FinishedAt == "" {
		t.Fatalf("finished job = %+v", jobs[0])
	}
	// No pending job remains: repeated processing is a no-op, never a replay.
	if processed, err := svc.ProcessNextCommand(ctx); err != nil || processed {
		t.Fatalf("second process = %v %v", processed, err)
	}
	if len(handler.events) != 1 || fakeQQ.sendCalls != 1 {
		t.Fatalf("command replayed: handler=%d send=%d", len(handler.events), fakeQQ.sendCalls)
	}
}

func TestCommandHandlerFailureStillRepliesGenericAndPlainChatStillAI(t *testing.T) {
	svc, store, fakeQQ, _, _ := newAIEnv(t)
	ctx := context.Background()
	handler := &recordingCommandHandler{reply: "部分结果", err: context.DeadlineExceeded}
	svc.SetCommandHandler(handler)
	commandCallback(t, svc, "evt-fail", "/抽奖")
	if processed, err := svc.ProcessNextCommand(ctx); err != nil || !processed {
		t.Fatalf("process = %v %v", processed, err)
	}
	var body map[string]any
	if err := json.Unmarshal([]byte(fakeQQ.lastBody), &body); err != nil {
		t.Fatal(err)
	}
	if md, _ := body["markdown"].(map[string]any); md["content"] != "操作失败，请稍后重试。" {
		t.Fatalf("failure reply = %#v", body)
	}
	jobs, _ := store.ListQQBotCommands(ctx, 20)
	if jobs[0].Status != domain.LotteryCommandFailed || jobs[0].ResultCode != "command_failed" || jobs[0].ResponseText == "" {
		t.Fatalf("failed command job = %+v", jobs[0])
	}
	// A normal question with no recognized command is still eligible for an AI reply.
	commandCallback(t, svc, "evt-chat", "今天模型服务正常吗？")
	if ai, err := store.GetQQBotAIReplyByEventID(ctx, "evt-chat"); err != nil || ai.Status != domain.QQBotAIReplyPending {
		t.Fatalf("plain chat AI job = %+v err=%v", ai, err)
	}
	jobs, _ = store.ListQQBotCommands(ctx, 20)
	if len(jobs) != 1 {
		t.Fatalf("plain chat must not enqueue command: %+v", jobs)
	}
}

func TestCommandUnknownReplyIsNotReplayedAndBareCodeEnqueuesVerify(t *testing.T) {
	svc, store, fakeQQ, _, _ := newAIEnv(t)
	ctx := context.Background()
	handler := &recordingCommandHandler{reply: "验证码已过期。"}
	svc.SetCommandHandler(handler)
	commandCallback(t, svc, "evt-code", "123456")
	jobs, _ := store.ListQQBotCommands(ctx, 20)
	if len(jobs) != 1 || !strings.HasPrefix(jobs[0].Content, "123456") {
		t.Fatalf("bare OTP command missing: %+v", jobs)
	}
	fakeQQ.sendStatus = []int{http.StatusBadGateway}
	if processed, err := svc.ProcessNextCommand(ctx); err != nil || !processed {
		t.Fatalf("first command = %v %v", processed, err)
	}
	jobs, _ = store.ListQQBotCommands(ctx, 20)
	if jobs[0].Status != domain.LotteryCommandUnknown || jobs[0].ResultCode != "ok" {
		t.Fatalf("unknown delivery must preserve reply status: %+v", jobs[0])
	}
	// The handler ran and the ambiguous send was recorded; future processing cannot replay.
	if len(handler.events) != 1 || fakeQQ.sendCalls != 1 {
		t.Fatalf("unknown handling calls: handler=%d send=%d", len(handler.events), fakeQQ.sendCalls)
	}
	if processed, err := svc.ProcessNextCommand(ctx); err != nil || processed {
		t.Fatalf("unknown command re-claimed: %v %v", processed, err)
	}
	deliveries, _ := store.ListQQBotDeliveries(ctx, 20)
	if len(deliveries) != 1 || deliveries[0].Status != domain.QQBotDeliveryUnknown {
		t.Fatalf("delivery unknown = %+v", deliveries)
	}
	if got := reflect.ValueOf(jobs[0].FinishedAt).String(); got == "" {
		t.Fatal("unknown command should be finalized (failed/unknown are terminal)")
	}
}
