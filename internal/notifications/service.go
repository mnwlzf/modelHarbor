// Package notifications 实现通用通知规则、接收人渠道与可重试投递编排（FR-NTF-001~006 / PROP-003 / DEC-056）。
// 评估只读本地快照；只有投递 worker 会访问 QQ，且绝不进入模型网关请求路径。
package notifications

import (
	"context"
	"errors"
	"fmt"
	"log/slog"
	"net/http"
	"sort"
	"strings"
	"sync"
	"time"
	"unicode"
	"unicode/utf8"

	"modelharbor/internal/bizclock"
	"modelharbor/internal/domain"
	"modelharbor/internal/persistence"
	"modelharbor/internal/qqbot"
)

const DefaultPollInterval = 10 * time.Second

type QQSender interface {
	SendAs(ctx context.Context, targetID int64, content, kind string) (domain.QQBotDelivery, error)
}

type Error struct {
	Code    string
	Message string
	Status  int
}

func (e *Error) Error() string { return e.Message }

func errorf(status int, code, format string, args ...any) *Error {
	return &Error{Code: code, Message: fmt.Sprintf(format, args...), Status: status}
}

type Service struct {
	store  *persistence.Store
	qq     QQSender
	clock  *bizclock.Clock
	logger *slog.Logger
	wake   chan struct{}
	mu     sync.Mutex
}

func NewService(store *persistence.Store, qq QQSender, clock *bizclock.Clock, logger *slog.Logger) *Service {
	if clock == nil {
		clock = bizclock.New(nil)
	}
	if logger == nil {
		logger = slog.Default()
	}
	return &Service{store: store, qq: qq, clock: clock, logger: logger, wake: make(chan struct{}, 1)}
}

// Wake only wakes the worker; it never starts another sender or blocks the API request.
func (s *Service) Wake() {
	select {
	case s.wake <- struct{}{}:
	default:
	}
}

// Run recovers in-flight claims conservatively, then evaluates local rules and drains pending work.
func (s *Service) Run(ctx context.Context) {
	if err := s.store.RecoverInFlightNotifications(ctx, s.clock.Now()); err != nil {
		s.logger.Error("notifications.recover_failed", "error_class", "storage")
	}
	s.Tick(ctx)
	ticker := time.NewTicker(DefaultPollInterval)
	defer ticker.Stop()
	for {
		select {
		case <-ctx.Done():
			return
		case <-ticker.C:
			s.Tick(ctx)
		case <-s.wake:
			s.Tick(ctx)
		}
	}
}

// Tick reconciles then drains, serialized so an API wake and the ticker cannot double-claim.
func (s *Service) Tick(ctx context.Context) {
	s.mu.Lock()
	defer s.mu.Unlock()
	if err := s.store.ReconcileNotifications(ctx, s.clock.Now()); err != nil {
		s.logger.Error("notifications.reconcile_failed", "error_class", "storage")
		return
	}
	for {
		if ctx.Err() != nil {
			return
		}
		row, ok, err := s.store.ClaimNextNotification(ctx, s.clock.Now())
		if err != nil {
			s.logger.Error("notifications.claim_failed", "error_class", "storage")
			return
		}
		if !ok {
			return
		}
		s.deliver(ctx, row)
	}
}

func (s *Service) deliver(ctx context.Context, row domain.NotificationDeliveryRow) {
	start := s.clock.Now()
	status, errorCode, upstreamCode, messageID := domain.NotificationDeliveryUnknown, "notification_send_unknown", "", ""
	var qqID int64
	if s.qq == nil {
		errorCode = domain.NotifyReasonQQBotNotConfigured
		status = domain.NotificationDeliveryFailed
	} else {
		delivery, err := s.qq.SendAs(ctx, row.TargetID, row.Content, "notification")
		if err == nil {
			qqID = delivery.ID
			status, errorCode = delivery.Status, delivery.ErrorCode
			upstreamCode, messageID = delivery.UpstreamCode, delivery.MessageID
		} else {
			var svcErr *qqbot.Error
			if errors.As(err, &svcErr) {
				switch svcErr.Code {
				case domain.CodeQQBotNotConfigured, domain.CodeQQBotTargetDisabled, domain.CodeQQBotTargetNotFound, domain.CodeInvalidQQBotMessage:
					status = domain.NotificationDeliveryFailed
					errorCode = svcErr.Code
				default:
					status = domain.NotificationDeliveryUnknown
					errorCode = "notification_send_unknown"
				}
			} else {
				status = domain.NotificationDeliveryUnknown
				errorCode = "notification_send_unknown"
			}
		}
	}
	finished := s.clock.Now()
	// Persist the classification with a context not canceled by process shutdown.
	persistCtx, cancel := context.WithTimeout(context.Background(), 10*time.Second)
	defer cancel()
	if err := s.store.FinishNotificationAttempt(persistCtx, row.ID, row.AttemptCount, status, errorCode, upstreamCode, messageID, qqID, finished.Sub(start).Milliseconds(), finished); err != nil {
		s.logger.Error("notifications.finish_failed", "notification_id", row.ID, "error_class", "storage")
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

func normalizedName(raw string, max int) (string, error) {
	name := strings.TrimSpace(raw)
	if name == "" || !validText(name, max) {
		return "", errors.New("名称不合法")
	}
	return name, nil
}

func validateRecipientNotes(notes string) (string, error) {
	notes = strings.TrimSpace(notes)
	if utf8.RuneCountInString(notes) > domain.NotificationMaxNotes || !validText(notes, domain.NotificationMaxNotes) {
		return "", errors.New("备注不合法")
	}
	return notes, nil
}

func (s *Service) validateQQTarget(ctx context.Context, targetID int64) error {
	if targetID <= 0 {
		return errorf(http.StatusBadRequest, domain.CodeInvalidNotificationRecipient, "QQ 目标 ID 必须为正整数")
	}
	target, err := s.store.GetQQBotTarget(ctx, targetID)
	if err != nil {
		if errors.Is(err, persistence.ErrNotFound) {
			return errorf(http.StatusBadRequest, domain.CodeInvalidNotificationRecipient, "QQ 目标不存在")
		}
		return errorf(http.StatusInternalServerError, domain.CodeStorageError, "读取 QQ 目标失败")
	}
	if target.Type != domain.QQBotTargetC2C {
		return errorf(http.StatusBadRequest, domain.CodeInvalidNotificationRecipient, "通知接收人只能绑定 QQ 单聊目标")
	}
	return nil
}

func (s *Service) CreateRecipient(ctx context.Context, rawName, rawNotes string, enabled bool, qqTargetID *int64) (domain.NotificationRecipient, error) {
	name, err := normalizedName(rawName, domain.NotificationMaxRecipient)
	if err != nil {
		return domain.NotificationRecipient{}, errorf(http.StatusBadRequest, domain.CodeInvalidNotificationRecipient, "接收人名称不能为空或含控制字符，最多 %d 字符", domain.NotificationMaxRecipient)
	}
	notes, err := validateRecipientNotes(rawNotes)
	if err != nil {
		return domain.NotificationRecipient{}, errorf(http.StatusBadRequest, domain.CodeInvalidNotificationRecipient, "接收人备注不合法")
	}
	if qqTargetID != nil && *qqTargetID > 0 {
		if err := s.validateQQTarget(ctx, *qqTargetID); err != nil {
			return domain.NotificationRecipient{}, err
		}
	}
	recipient, err := s.store.CreateNotificationRecipient(ctx, name, notes, enabled, qqTargetID, s.clock.Now())
	if err != nil {
		if errors.Is(err, persistence.ErrDuplicate) {
			return domain.NotificationRecipient{}, errorf(http.StatusConflict, domain.CodeDuplicateRecord, "接收人名称已存在")
		}
		return domain.NotificationRecipient{}, errorf(http.StatusInternalServerError, domain.CodeStorageError, "创建通知接收人失败")
	}
	s.reconcileAfterRecipientChange(ctx)
	return recipient, nil
}

func (s *Service) UpdateRecipient(ctx context.Context, id int64, patch domain.NotificationRecipientPatch) (domain.NotificationRecipient, error) {
	if id <= 0 {
		return domain.NotificationRecipient{}, errorf(http.StatusBadRequest, domain.CodeInvalidID, "接收人 ID 非法")
	}
	if patch.Name != nil {
		name, err := normalizedName(*patch.Name, domain.NotificationMaxRecipient)
		if err != nil {
			return domain.NotificationRecipient{}, errorf(http.StatusBadRequest, domain.CodeInvalidNotificationRecipient, "接收人名称不合法")
		}
		patch.Name = &name
	}
	if patch.Notes != nil {
		notes, err := validateRecipientNotes(*patch.Notes)
		if err != nil {
			return domain.NotificationRecipient{}, errorf(http.StatusBadRequest, domain.CodeInvalidNotificationRecipient, "接收人备注不合法")
		}
		patch.Notes = &notes
	}
	if patch.QQTargetID != nil && *patch.QQTargetID > 0 {
		if err := s.validateQQTarget(ctx, *patch.QQTargetID); err != nil {
			return domain.NotificationRecipient{}, err
		}
	}
	if patch.Name == nil && patch.Notes == nil && patch.Enabled == nil && patch.QQTargetID == nil {
		return domain.NotificationRecipient{}, errorf(http.StatusBadRequest, domain.CodeInvalidJSON, "没有可更新字段")
	}
	recipient, err := s.store.UpdateNotificationRecipient(ctx, id, patch, s.clock.Now())
	if err != nil {
		if errors.Is(err, persistence.ErrNotFound) {
			return domain.NotificationRecipient{}, errorf(http.StatusNotFound, domain.CodeNotificationRecipientNotFound, "通知接收人不存在")
		}
		if errors.Is(err, persistence.ErrDuplicate) {
			return domain.NotificationRecipient{}, errorf(http.StatusConflict, domain.CodeDuplicateRecord, "接收人名称已存在")
		}
		return domain.NotificationRecipient{}, errorf(http.StatusInternalServerError, domain.CodeStorageError, "更新通知接收人失败")
	}
	s.reconcileAfterRecipientChange(ctx)
	return recipient, nil
}

func (s *Service) reconcileAfterRecipientChange(ctx context.Context) {
	if err := s.store.ReconcileNotifications(ctx, s.clock.Now()); err != nil {
		s.logger.Error("notifications.reconcile_failed", "error_class", "storage")
		return
	}
	s.Wake()
}

func (s *Service) TestRecipient(ctx context.Context, id int64) (domain.NotificationTestResult, error) {
	if id <= 0 {
		return domain.NotificationTestResult{}, errorf(http.StatusBadRequest, domain.CodeInvalidID, "接收人 ID 非法")
	}
	recipient, err := s.store.GetNotificationRecipient(ctx, id)
	if err != nil {
		if errors.Is(err, persistence.ErrNotFound) {
			return domain.NotificationTestResult{}, errorf(http.StatusNotFound, domain.CodeNotificationRecipientNotFound, "通知接收人不存在")
		}
		return domain.NotificationTestResult{}, errorf(http.StatusInternalServerError, domain.CodeStorageError, "读取通知接收人失败")
	}
	if !recipient.Enabled {
		return domain.NotificationTestResult{OK: false, Status: domain.NotificationDeliveryFailed, ErrorCode: domain.NotifyReasonRecipientInactiveAtSend}, nil
	}
	if s.qq == nil {
		return domain.NotificationTestResult{OK: false, Status: domain.NotificationDeliveryFailed, ErrorCode: domain.NotifyReasonQQBotNotConfigured}, nil
	}
	for _, binding := range recipient.Bindings {
		if binding.Channel != domain.NotificationChannelQQ || !binding.Enabled {
			continue
		}
		content := "**[ModelHarbor] 测试通知**\n\n接收人：" + domain.EscapeMarkdownText(recipient.Name) + " 的 QQ 通知渠道可用。"
		delivery, err := s.qq.SendAs(ctx, binding.TargetID, content, "notification_test")
		if err != nil {
			var svcErr *qqbot.Error
			if errors.As(err, &svcErr) {
				return domain.NotificationTestResult{OK: false, Status: domain.NotificationDeliveryFailed, ErrorCode: svcErr.Code}, nil
			}
			return domain.NotificationTestResult{OK: false, Status: domain.NotificationDeliveryUnknown, ErrorCode: "notification_send_unknown"}, nil
		}
		return domain.NotificationTestResult{OK: delivery.Status == domain.QQBotDeliverySent, Status: delivery.Status, ErrorCode: delivery.ErrorCode}, nil
	}
	return domain.NotificationTestResult{OK: false, Status: domain.NotificationDeliveryFailed, ErrorCode: domain.NotifyReasonMissingDestination}, nil
}

func (s *Service) ListRecipients(ctx context.Context) ([]domain.NotificationRecipient, error) {
	out, err := s.store.ListNotificationRecipients(ctx)
	if err != nil {
		return nil, errorf(http.StatusInternalServerError, domain.CodeStorageError, "读取通知接收人失败")
	}
	return out, nil
}

func validateRuleInput(ctx context.Context, store *persistence.Store, in domain.NotificationRuleInput) (domain.NotificationRuleInput, error) {
	bad := func(message string) error {
		return errorf(http.StatusBadRequest, domain.CodeInvalidNotificationRule, "%s", message)
	}
	name, err := normalizedName(in.Name, domain.NotificationMaxRuleName)
	if err != nil {
		return in, bad("规则名称不能为空或含控制字符")
	}
	in.Name = name
	if in.Kind != domain.NotificationKindBalanceLow || in.TypeVersion != 1 {
		return in, bad("仅支持 model.balance_low 的第 1 版事件类型")
	}
	threshold, err := domain.NormalizeUSDThreshold(in.ThresholdUSD)
	if err != nil {
		return in, bad("低余额阈值不合法：" + err.Error())
	}
	recovery, err := domain.NormalizeUSDThreshold(in.RecoveryThresholdUSD)
	if err != nil {
		return in, bad("恢复阈值不合法：" + err.Error())
	}
	if cmp, _ := domain.CompareUSD(recovery, threshold); cmp < 0 {
		return in, bad("恢复阈值不能低于低余额阈值")
	}
	in.ThresholdUSD, in.RecoveryThresholdUSD = threshold, recovery
	if in.MaxSnapshotAgeSeconds != 0 && (in.MaxSnapshotAgeSeconds < domain.NotificationMinSnapshotAge || in.MaxSnapshotAgeSeconds > domain.NotificationMaxSnapshotAge) {
		return in, bad("快照最大年龄须为 0（沿用默认有效期）或 60–86400 秒")
	}
	models := make([]string, 0, len(in.ModelNames))
	seenModels := map[string]bool{}
	for _, raw := range in.ModelNames {
		name := strings.ToLower(strings.TrimSpace(raw))
		if name == "" {
			continue
		}
		if !validText(name, domain.NotificationMaxModelRunes) {
			return in, bad("模型名称不合法或过长")
		}
		if !seenModels[name] {
			seenModels[name] = true
			models = append(models, name)
		}
	}
	if len(models) > domain.NotificationMaxModels {
		return in, bad("规则最多选择 100 个模型")
	}
	in.ModelNames = models
	recipients := make([]int64, 0, len(in.RecipientIDs))
	seenRecipients := map[int64]bool{}
	for _, id := range in.RecipientIDs {
		if id <= 0 || seenRecipients[id] {
			return in, bad("接收人 ID 不合法或重复")
		}
		seenRecipients[id] = true
		recipients = append(recipients, id)
	}
	if len(recipients) > domain.NotificationMaxRecipients {
		return in, bad("一条规则最多选择 100 个接收人")
	}
	if len(recipients) > 0 {
		existing, err := store.ListNotificationRecipients(ctx)
		if err != nil {
			return in, errorf(http.StatusInternalServerError, domain.CodeStorageError, "读取通知接收人失败")
		}
		valid := map[int64]bool{}
		for _, r := range existing {
			valid[r.ID] = true
		}
		for _, id := range recipients {
			if !valid[id] {
				return in, bad("规则引用了不存在的接收人")
			}
		}
	}
	in.RecipientIDs = recipients
	validRepeat := func(mode string, interval int) (string, int, error) {
		if mode != domain.NotificationRepeatNever && mode != domain.NotificationRepeatFixed {
			return "", 0, bad("重复模式须为 never 或 fixed")
		}
		if mode == domain.NotificationRepeatNever {
			return mode, 0, nil
		}
		if interval < domain.NotificationMinRepeatSecs || interval > domain.NotificationMaxRepeatSecs {
			return "", 0, bad("重复间隔须为 60–31536000 秒")
		}
		return mode, interval, nil
	}
	in.RepeatMode, in.RepeatIntervalSeconds, err = validRepeat(in.RepeatMode, in.RepeatIntervalSeconds)
	if err != nil {
		return in, err
	}
	in.RecoveryRepeatMode, in.RecoveryRepeatIntervalSeconds, err = validRepeat(in.RecoveryRepeatMode, in.RecoveryRepeatIntervalSeconds)
	if err != nil {
		return in, err
	}
	if in.RecoveryRepeatMode == domain.NotificationRepeatFixed && in.RecoveryRepeatIntervalSeconds == 0 {
		// The API uses 0 only as "inherit" when omitted; explicit fixed mode still requires a valid interval.
		return in, bad("恢复提醒的固定间隔不能为空")
	}
	return in, nil
}

func (s *Service) PreviewRule(ctx context.Context, in domain.NotificationRuleInput) (domain.NotificationPreview, error) {
	in, err := validateRuleInput(ctx, s.store, in)
	if err != nil {
		return domain.NotificationPreview{}, err
	}
	now := s.clock.Now()
	items, err := s.store.PreviewNotificationRule(ctx, in, now)
	if err != nil {
		return domain.NotificationPreview{}, errorf(http.StatusInternalServerError, domain.CodeStorageError, "生成通知规则预览失败")
	}
	return domain.NotificationPreview{Items: items, EvaluatedAt: now.UTC().Format(time.RFC3339Nano)}, nil
}

func (s *Service) CreateRule(ctx context.Context, in domain.NotificationRuleInput) (domain.NotificationRule, error) {
	in, err := validateRuleInput(ctx, s.store, in)
	if err != nil {
		return domain.NotificationRule{}, err
	}
	rule, err := s.store.CreateNotificationRule(ctx, in, s.clock.Now())
	if err != nil {
		return domain.NotificationRule{}, errorf(http.StatusInternalServerError, domain.CodeStorageError, "保存通知规则失败")
	}
	s.Wake()
	return rule, nil
}

func (s *Service) UpdateRule(ctx context.Context, id int64, in domain.NotificationRuleInput) (domain.NotificationRule, error) {
	if id <= 0 {
		return domain.NotificationRule{}, errorf(http.StatusBadRequest, domain.CodeInvalidID, "规则 ID 非法")
	}
	in, err := validateRuleInput(ctx, s.store, in)
	if err != nil {
		return domain.NotificationRule{}, err
	}
	rule, err := s.store.UpdateNotificationRule(ctx, id, in, s.clock.Now())
	if err != nil {
		if errors.Is(err, persistence.ErrNotFound) {
			return domain.NotificationRule{}, errorf(http.StatusNotFound, domain.CodeNotificationRuleNotFound, "通知规则不存在")
		}
		return domain.NotificationRule{}, errorf(http.StatusInternalServerError, domain.CodeStorageError, "更新通知规则失败")
	}
	s.Wake()
	return rule, nil
}

func (s *Service) ListRules(ctx context.Context) ([]domain.NotificationRule, error) {
	out, err := s.store.ListNotificationRules(ctx)
	if err != nil {
		return nil, errorf(http.StatusInternalServerError, domain.CodeStorageError, "读取通知规则失败")
	}
	return out, nil
}

func (s *Service) ListIssues(ctx context.Context, limit int) ([]domain.NotificationIssue, int, error) {
	if limit <= 0 || limit > domain.NotificationMaxLimit {
		return nil, 0, errorf(http.StatusBadRequest, domain.CodeInvalidLimit, "limit 须为 1–%d", domain.NotificationMaxLimit)
	}
	out, total, err := s.store.ListNotificationIssues(ctx, limit)
	if err != nil {
		return nil, 0, errorf(http.StatusInternalServerError, domain.CodeStorageError, "读取通知事件失败")
	}
	return out, total, nil
}

func (s *Service) ListDeliveries(ctx context.Context, limit int) ([]domain.NotificationDelivery, int, error) {
	if limit <= 0 || limit > domain.NotificationMaxLimit {
		return nil, 0, errorf(http.StatusBadRequest, domain.CodeInvalidLimit, "limit 须为 1–%d", domain.NotificationMaxLimit)
	}
	out, total, err := s.store.ListNotificationDeliveries(ctx, limit)
	if err != nil {
		return nil, 0, errorf(http.StatusInternalServerError, domain.CodeStorageError, "读取通知投递失败")
	}
	return out, total, nil
}

func (s *Service) RetryDelivery(ctx context.Context, id int64) (domain.NotificationDelivery, error) {
	if id <= 0 {
		return domain.NotificationDelivery{}, errorf(http.StatusBadRequest, domain.CodeInvalidID, "通知 ID 非法")
	}
	if err := s.store.RetryFailedNotification(ctx, id, s.clock.Now()); err != nil {
		if errors.Is(err, persistence.ErrNotFound) {
			return domain.NotificationDelivery{}, errorf(http.StatusNotFound, domain.CodeNotificationNotFound, "通知不存在")
		}
		if errors.Is(err, persistence.ErrNotificationNotRetryable) {
			return domain.NotificationDelivery{}, errorf(http.StatusConflict, domain.CodeNotificationNotRetryable, "仅明确失败且未送达的通知可人工重试；未知结果不会重放")
		}
		return domain.NotificationDelivery{}, errorf(http.StatusInternalServerError, domain.CodeStorageError, "重试通知失败")
	}
	s.Wake()
	row, err := s.store.GetNotificationDeliveryRow(ctx, id)
	if err != nil {
		return domain.NotificationDelivery{}, errorf(http.StatusInternalServerError, domain.CodeStorageError, "读取通知失败")
	}
	return row.NotificationDelivery, nil
}

func (s *Service) Overview(ctx context.Context) (domain.NotificationOverview, error) {
	out, err := s.store.NotificationOverview(ctx)
	if err != nil {
		return out, errorf(http.StatusInternalServerError, domain.CodeStorageError, "读取通知概览失败")
	}
	return out, nil
}

func (s *Service) ListFacts(ctx context.Context, limit int) ([]domain.NotificationFact, int, error) {
	if limit <= 0 || limit > domain.NotificationMaxLimit {
		return nil, 0, errorf(http.StatusBadRequest, domain.CodeInvalidLimit, "limit 须为 1–%d", domain.NotificationMaxLimit)
	}
	out, total, err := s.store.ListNotificationFacts(ctx, limit)
	if err != nil {
		return nil, 0, errorf(http.StatusInternalServerError, domain.CodeStorageError, "读取通知事实失败")
	}
	return out, total, nil
}

func SortedIDs(ids []int64) []int64 {
	out := append([]int64(nil), ids...)
	sort.Slice(out, func(i, j int) bool { return out[i] < out[j] })
	return out
}
