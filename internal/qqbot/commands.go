package qqbot

import (
	"context"
	"time"

	"modelharbor/internal/domain"
)

// CommandHandler executes a verified QQ email/lottery command and returns user-facing Markdown.
// Handlers must persist their own business state/idempotency before returning a response.
type CommandHandler interface {
	HandleMessage(ctx context.Context, event domain.QQBotEvent) (string, error)
}

// SetCommandHandler wires the lottery module into the asynchronous command worker without
// creating a package cycle: qqbot owns QQ transport, lottery owns business state.
func (s *Service) SetCommandHandler(handler CommandHandler) { s.commandHandler = handler }

// RunCommands is the background worker for qqbot_command_jobs. A command that was already
// claimed when the process died becomes unknown and is never re-executed automatically.
func (s *Service) RunCommands(ctx context.Context) {
	if s.store == nil || s.commandHandler == nil {
		return
	}
	if err := s.store.RecoverQQBotCommandsSending(ctx, s.now()); err != nil {
		s.logger.Warn("qqbot.command_recover_failed", "error_class", "storage")
	}
	ticker := time.NewTicker(time.Second)
	defer ticker.Stop()
	for {
		select {
		case <-ctx.Done():
			return
		case <-ticker.C:
		}
		for {
			processed, err := s.ProcessNextCommand(ctx)
			if err != nil {
				s.logger.Warn("qqbot.command_worker_failed", "error_class", "internal")
				break
			}
			if !processed {
				break
			}
		}
	}
}

// ProcessNextCommand claims and handles one pending command. Tests call it directly.
func (s *Service) ProcessNextCommand(ctx context.Context) (bool, error) {
	if s.store == nil || s.commandHandler == nil {
		return false, nil
	}
	job, ok, err := s.store.ClaimQQBotCommand(ctx, s.now())
	if err != nil || !ok {
		return ok, err
	}
	finish := func(status, resultCode, message, reply string) {
		if err := s.store.FinishQQBotCommand(ctx, job.ID, status, reply, resultCode, message, s.now()); err != nil {
			s.logger.Warn("qqbot.command_finish_failed", "error_class", "storage")
		}
	}
	// Verify the target before running any business command (SMTP/Sub2API). A disabled
	// target must not cause an email or reward side effect with no way to reply.
	target, err := s.store.GetQQBotTargetByTypeOpenID(ctx, job.TargetType, job.OpenID)
	if err != nil || !target.Enabled {
		const text = "目标不存在或已停用，未处理本次指令。"
		finish(domain.LotteryCommandFailed, domain.CodeQQBotTargetNotFound, text, text)
		return true, nil
	}
	event := domain.QQBotEvent{EventID: job.EventID, MessageID: job.InboundMessageID, UserOpenID: job.UserOpenID, Content: job.Content}
	reply, handleErr := s.commandHandler.HandleMessage(ctx, event)
	if handleErr != nil {
		reply = "操作失败，请稍后重试。"
	}
	reply = truncateQQReply(reply, domain.QQBotMaxMessageRunes)
	if reply == "" {
		reply = "收到指令。"
	}
	resultCode := "ok"
	if handleErr != nil {
		resultCode = "command_failed"
	}
	delivery, sendErr := s.SendPassiveAs(ctx, target.ID, reply, domain.QQBotDeliveryKindLottery, job.InboundMessageID, 1)
	if sendErr != nil {
		code := errorCodeOf(sendErr, domain.CodeQQBotSendFailed)
		finish(domain.LotteryCommandFailed, resultCode, "发送命令回复失败:"+code, reply)
		return true, nil
	}
	switch delivery.Status {
	case domain.QQBotDeliverySent:
		if handleErr != nil {
			finish(domain.LotteryCommandFailed, resultCode, "命令处理失败，已回复提示", reply)
		} else {
			finish(domain.LotteryCommandDone, resultCode, "", reply)
		}
	case domain.QQBotDeliveryUnknown:
		finish(domain.LotteryCommandUnknown, resultCode, "命令回复结果未知", reply)
	default:
		finish(domain.LotteryCommandFailed, resultCode, "命令回复失败", reply)
	}
	return true, nil
}
