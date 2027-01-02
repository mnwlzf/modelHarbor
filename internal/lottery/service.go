// Package lottery implements daily consumption lottery, verified QQ email bindings,
// SMTP OTP delivery, and Sub2API admin reward credit (FR-LOTTERY-001~008 / DEC-060).
package lottery

import (
	"context"
	"crypto/rand"
	"crypto/sha256"
	"crypto/subtle"
	"encoding/hex"
	"errors"
	"fmt"
	"log/slog"
	"math/big"
	"net/http"
	"net/mail"
	"regexp"
	"strings"
	"sync"
	"time"
	"unicode/utf8"

	"modelharbor/internal/domain"
	"modelharbor/internal/persistence"
)

const sub2APIRequiredReason = "抽奖需要配置 Sub2API Admin Key 与 Base URL"

var payoutPercentPattern = regexp.MustCompile(`^[0-9]{1,3}(\.[0-9]{1,4})?$`)
var emailPattern = regexp.MustCompile(`^[A-Za-z0-9.!#$%&'*+/=?^_` + "`" + `{|}~-]+@[A-Za-z0-9](?:[A-Za-z0-9.-]{0,252}[A-Za-z0-9])?$`)

// Store methods used here are concrete; keeping the dependency narrow makes persistence
// behavior explicit and easy to audit in SQL.
type Service struct {
	store  *persistence.Store
	nowFn  func() time.Time
	loc    *time.Location
	logger *slog.Logger
	smtp   SMTPMailer
	sub2   Sub2APIClient
	mu     sync.Mutex
}

// NewService creates the module with UTC business days; app wiring sets the configured timezone.
func NewService(store *persistence.Store, bizLocation *time.Location, logger *slog.Logger) *Service {
	if bizLocation == nil {
		bizLocation = time.UTC
	}
	if logger == nil {
		logger = slog.Default()
	}
	return &Service{store: store, nowFn: func() time.Time { return time.Now().UTC() }, loc: bizLocation, logger: logger}
}

func (s *Service) now() time.Time {
	if s.nowFn != nil {
		return s.nowFn().UTC()
	}
	return time.Now().UTC()
}

func (s *Service) clockDay(t time.Time) string { return t.In(s.loc).Format("2006-01-02") }

// ---------- settings ----------

func normalizeEmail(raw string) (string, error) {
	email := strings.ToLower(strings.TrimSpace(raw))
	if email == "" || utf8.RuneCountInString(email) > domain.LotteryMaxEmailRunes || !emailPattern.MatchString(email) {
		return "", errors.New("邮箱格式不正确")
	}
	parsed, err := mail.ParseAddress(email)
	if err != nil || parsed.Address != email {
		return "", errors.New("邮箱格式不正确")
	}
	return email, nil
}

func validPlain(value string, maxRunes int) bool {
	value = strings.TrimSpace(value)
	if utf8.RuneCountInString(value) > maxRunes {
		return false
	}
	for _, r := range value {
		if r < 0x20 && r != '\t' || r == 0x7f {
			return false
		}
	}
	return true
}

func normalizeDecimal(raw string, scale int) (string, error) {
	raw = strings.TrimSpace(raw)
	if raw == "" {
		return "", errors.New("金额不能为空")
	}
	if strings.HasPrefix(raw, "-") || strings.HasPrefix(raw, "+") {
		return "", errors.New("金额必须是非负数")
	}
	if strings.Count(raw, ".") > 1 {
		return "", errors.New("金额格式错误")
	}
	if i := strings.IndexByte(raw, '.'); i >= 0 && len(raw)-i-1 > scale {
		return "", fmt.Errorf("金额最多 %d 位小数", scale)
	}
	r, ok := new(big.Rat).SetString(raw)
	if !ok {
		return "", errors.New("金额格式错误")
	}
	return r.FloatString(scale), nil
}

func positiveDecimal(value string) bool {
	r, ok := new(big.Rat).SetString(value)
	return ok && r.Sign() > 0
}

// ValidateSettings normalizes and validates all input, keeping secrets only for internal use.
func (s *Service) ValidateSettings(ctx context.Context, in domain.LotterySettingsInput) (domain.LotterySettings, error) {
	bad := func(msg string) error {
		return &domain.ValidationError{Code: domain.CodeInvalidLotterySettings, Message: msg}
	}
	settings := defaultSettings()
	settings.Enabled = in.Enabled
	settings.Sub2APIBaseURL = strings.TrimSpace(in.Sub2APIBaseURL)
	if u, err := normalizeSub2APIBaseURL(settings.Sub2APIBaseURL); err != nil {
		return domain.LotterySettings{}, bad("Sub2API Base URL 必须是 http/https 地址")
	} else {
		settings.Sub2APIBaseURL = u
	}
	if in.Sub2APIAdminKey != nil && !in.ClearSub2APIAdminKey {
		key := strings.TrimSpace(*in.Sub2APIAdminKey)
		if key == "" || !validPlain(key, domain.LotteryMaxConfigTextRunes) {
			return domain.LotterySettings{}, bad("Sub2API Admin Key 不能为空或格式非法")
		}
		if !in.ClearSub2APIAdminKey {
			// Presence is enough; the service writes it through its dedicated secret method.
		}
	}
	settings.SMTPEnabled = in.SMTPEnabled
	settings.SMTPHost = strings.TrimSpace(in.SMTPHost)
	settings.SMTPPort = in.SMTPPort
	if settings.SMTPPort == 0 {
		settings.SMTPPort = domain.LotteryDefaultSMTPServerPort
	}
	settings.SMTPUsername = strings.TrimSpace(in.SMTPUsername)
	settings.SMTPFrom = strings.TrimSpace(in.SMTPFrom)
	settings.SMTPFromName = strings.TrimSpace(in.SMTPFromName)
	settings.SMTPUseTLS = in.SMTPUseTLS
	if !validPlain(settings.SMTPHost, domain.LotteryMaxConfigTextRunes) || !validPlain(settings.SMTPUsername, domain.LotteryMaxUsernameRunes) ||
		!validPlain(settings.SMTPFromName, domain.LotteryMaxFromNameRunes) || settings.SMTPPort < 1 || settings.SMTPPort > 65535 {
		return domain.LotterySettings{}, bad("SMTP 配置格式或端口非法")
	}
	if settings.SMTPFrom != "" {
		from, err := mail.ParseAddress(settings.SMTPFrom)
		if err != nil || from.Address != settings.SMTPFrom || len(settings.SMTPFrom) > 320 {
			return domain.LotterySettings{}, bad("SMTP 发件人地址非法")
		}
	}
	if in.SMTPPassword != nil && !in.ClearSMTPPassword {
		password := *in.SMTPPassword
		if !in.ClearSMTPPassword && (strings.TrimSpace(password) == "" || !validPlain(password, domain.LotteryMaxPasswordRunes)) {
			return domain.LotterySettings{}, bad("SMTP 密码不能为空或格式非法")
		}
	}
	if in.ClearSMTPPassword {
		if in.SMTPEnabled {
			return domain.LotterySettings{}, bad("清除 SMTP 密码前请关闭邮件发送")
		}
	}
	if in.SMTPEnabled && (settings.SMTPHost == "" || settings.SMTPFrom == "") {
		return domain.LotterySettings{}, bad("启用 SMTP 时需要主机和发件地址")
	}
	if in.Enabled && !in.SMTPEnabled {
		return domain.LotterySettings{}, bad("启用抽奖时需要启用 SMTP 以完成邮箱验证")
	}
	if err := validateSMTPAddressHost(settings.SMTPHost, settings.SMTPUsername); err != nil {
		return domain.LotterySettings{}, bad(err.Error())
	}
	var err error
	settings.MinUsageDaily, err = normalizeDecimal(in.MinUsageDaily, 10)
	if err != nil || !nonNegative(settings.MinUsageDaily) {
		return domain.LotterySettings{}, bad("前一日最低消费必须是非负十进制金额")
	}
	if !payoutPercentPattern.MatchString(strings.TrimSpace(in.PayoutRatioPercent)) {
		return domain.LotterySettings{}, bad("中奖比例格式错误，最多 4 位小数")
	}
	settings.PayoutRatioPercent, err = normalizeDecimal(in.PayoutRatioPercent, 4)
	if err != nil {
		return domain.LotterySettings{}, bad("中奖比例格式错误")
	}
	ratio, _ := new(big.Rat).SetString(settings.PayoutRatioPercent)
	if ratio.Sign() <= 0 || ratio.Cmp(big.NewRat(100, 1)) > 0 {
		return domain.LotterySettings{}, bad("中奖比例必须大于 0 且不超过 100%")
	}
	ratio.Quo(ratio, big.NewRat(100, 1))
	settings.PayoutRatio = ratio.FloatString(8)
	settings.MultiplierMin, err = normalizeDecimal(in.MultiplierMin, 4)
	if err != nil || !positiveDecimal(settings.MultiplierMin) {
		return domain.LotterySettings{}, bad("随机系数下限必须大于 0")
	}
	settings.MultiplierMax, err = normalizeDecimal(in.MultiplierMax, 4)
	if err != nil || !positiveDecimal(settings.MultiplierMax) || decimalCompare(settings.MultiplierMax, settings.MultiplierMin) < 0 {
		return domain.LotterySettings{}, bad("随机系数上限不能小于下限")
	}
	settings.MaxReward, err = normalizeDecimal(in.MaxReward, 4)
	if err != nil || !positiveDecimal(settings.MaxReward) {
		return domain.LotterySettings{}, bad("单人单次最高奖励必须大于 0")
	}
	settings.DailyBudget, err = normalizeDecimal(in.DailyBudget, 4)
	if err != nil || !positiveDecimal(settings.DailyBudget) {
		return domain.LotterySettings{}, bad("每日总预算必须大于 0")
	}
	_ = ctx
	return settings, nil
}

func defaultSettings() domain.LotterySettings {
	return domain.LotterySettings{
		SMTPPort: domain.LotteryDefaultSMTPServerPort, SMTPUseTLS: true,
		MinUsageDaily: "10.0000000000", PayoutRatioPercent: "3.0000",
		MultiplierMin: "0.8000", MultiplierMax: "1.2000", MaxReward: "5.0000", DailyBudget: "50.0000",
		PayoutRatio: "0.03000000",
	}
}

func validateSMTPAddressHost(host, username string) error {
	if host == "" {
		return nil
	}
	if strings.ContainsAny(host, " /:?#@") {
		return errors.New("SMTP 主机格式非法")
	}
	if username != "" && strings.Contains(username, "@") {
		return nil
	}
	return nil
}

func nonNegative(value string) bool {
	r, ok := new(big.Rat).SetString(value)
	return ok && r.Sign() >= 0
}

func decimalCompare(a, b string) int {
	ar, _ := new(big.Rat).SetString(a)
	br, _ := new(big.Rat).SetString(b)
	return ar.Cmp(br)
}

// SaveSettings persists the validated config and secrets; admin key/password stay Vault-encrypted.
func (s *Service) SaveSettings(ctx context.Context, in domain.LotterySettingsInput) (domain.LotterySettings, error) {
	settings, err := s.ValidateSettings(ctx, in)
	if err != nil {
		return domain.LotterySettings{}, err
	}
	current, err := s.store.GetLotterySettings(ctx)
	if err != nil {
		return domain.LotterySettings{}, err
	}
	var adminSecret, smtpSecret *string
	if in.ClearSub2APIAdminKey {
		empty := ""
		adminSecret = &empty
	} else if in.Sub2APIAdminKey != nil {
		key := strings.TrimSpace(*in.Sub2APIAdminKey)
		adminSecret = &key
	}
	if in.ClearSMTPPassword {
		empty := ""
		smtpSecret = &empty
		settings.SMTPEnabled = false
	} else if in.SMTPPassword != nil {
		password := *in.SMTPPassword
		smtpSecret = &password
	}
	// Need to know if secret is already saved before deciding Enable requires one.
	if settings.Enabled && adminSecret == nil && !current.HasSub2APIAdminKey {
		return domain.LotterySettings{}, &domain.ValidationError{Code: domain.CodeLotteryNotConfigured, Message: "抽奖启用需要 Sub2API Admin Key"}
	}
	if settings.SMTPEnabled && smtpSecret == nil && !current.HasSMTPPassword {
		return domain.LotterySettings{}, &domain.ValidationError{Code: domain.CodeInvalidLotterySettings, Message: "启用 SMTP 需要密码"}
	}
	// Clearing the Sub2API credentials intentionally also disables sweepstakes.
	if in.ClearSub2APIAdminKey && settings.Enabled {
		return domain.LotterySettings{}, &domain.ValidationError{Code: domain.CodeLotteryNotConfigured, Message: "清除子管理员密钥前请关闭抽奖"}
	}
	current, err = s.store.GetLotterySettings(ctx)
	if err != nil {
		return domain.LotterySettings{}, err
	}
	if settings.Enabled && (settings.Sub2APIBaseURL == "" || (adminSecret == nil && !current.HasSub2APIAdminKey)) {
		return domain.LotterySettings{}, &domain.ValidationError{Code: domain.CodeLotteryNotConfigured, Message: "抽奖启用需要 Sub2API Base URL 与 Admin Key"}
	}
	if settings.Enabled && smtpSecret == nil && !current.HasSMTPPassword {
		return domain.LotterySettings{}, &domain.ValidationError{Code: domain.CodeInvalidLotterySettings, Message: "启用抽奖需要已保存 SMTP 密码"}
	}
	saved, err := s.store.PutLotterySettings(ctx, settings, adminSecret, smtpSecret, s.now())
	if err != nil {
		return domain.LotterySettings{}, err
	}
	saved.PayoutRatioPercent = settings.PayoutRatioPercent
	return saved, nil
}

func (s *Service) Settings(ctx context.Context) (domain.LotterySettings, error) {
	return s.store.GetLotterySettings(ctx)
}

// ---------- email binding ----------

func generateSixDigits() (string, error) {
	n, err := rand.Int(rand.Reader, big.NewInt(1_000_000))
	if err != nil {
		return "", err
	}
	return fmt.Sprintf("%06d", n.Int64()), nil
}

func hashCode(email, code, salt string) string {
	sum := sha256.Sum256([]byte(salt + "\x00" + email + "\x00" + code))
	return hex.EncodeToString(sum[:])
}

func generateSalt() (string, error) {
	b := make([]byte, 16)
	if _, err := rand.Read(b); err != nil {
		return "", err
	}
	return hex.EncodeToString(b), nil
}

// RequestBinding 先确认邮箱属于目标 Sub2API 平台，再通过 SMTP 发 6 位码（5 分钟有效）。
func (s *Service) RequestBinding(ctx context.Context, externalUser, rawEmail string) (string, error) {
	externalUser = strings.TrimSpace(externalUser)
	email, err := normalizeEmail(rawEmail)
	if err != nil {
		return "", err
	}
	if externalUser == "" {
		return "", errors.New("无法识别当前 QQ，暂时不能绑定邮箱。")
	}
	creds, err := s.store.GetLotteryCredentials(ctx)
	if err != nil {
		return "", errors.New("读取抽奖配置失败")
	}
	if creds.Sub2APIBaseURL == "" || creds.Sub2APIAdminKey == "" {
		return "", errors.New("Sub2API 未配置，暂时不能绑定邮箱。")
	}
	if existing, err := s.store.GetLotteryBindingByUser(ctx, domain.LotteryChannelQQ, externalUser); err == nil && strings.EqualFold(existing.Email, email) {
		return "你已经绑定了该邮箱，无需重复验证。", nil
	}
	if _, err := s.store.GetLotteryBindingByEmail(ctx, domain.LotteryChannelQQ, email); err == nil {
		return "该邮箱已经绑定了其他 QQ，不能重复绑定。", nil
	} else if !errors.Is(err, persistence.ErrNotFound) {
		return "", errors.New("读取邮箱绑定失败")
	}
	if _, found, err := s.sub2.FindUserByEmail(ctx, creds.Sub2APIBaseURL, creds.Sub2APIAdminKey, email); err != nil {
		return "", errors.New("无法确认该邮箱是否为平台注册用户，请稍后再试。")
	} else if !found {
		return "该邮箱不是本平台注册用户，请先注册或联系管理员。", nil
	}
	if !creds.SMTPEnabled {
		return "", errors.New("SMTP 邮件服务未启用，无法发送验证码。")
	}
	wait, err := s.store.ReserveLotteryVerificationSend(ctx, domain.LotteryChannelQQ, externalUser, email, s.now())
	if errors.Is(err, persistence.ErrRateLimited) {
		if wait > 0 {
			return fmt.Sprintf("发送太频繁，请 %d 秒后再试。", wait), nil
		}
		return "验证码发送次数已达上限，请稍后再试。", nil
	}
	if err != nil {
		return "", errors.New("验证码请求暂时不可用，请稍后再试。")
	}
	code, err := generateSixDigits()
	if err != nil {
		return "", err
	}
	salt, err := generateSalt()
	if err != nil {
		return "", err
	}
	expires := s.now().Add(domain.LotteryCodeTTLMinutes * time.Minute)
	if err := s.smtp.Send(ctx, creds, email, "[ModelHarbor] 邮箱绑定验证码",
		"ModelHarbor 邮箱绑定验证码："+code+"\n\n验证码 5 分钟内有效。\n如果这不是你本人操作，请忽略此邮件。\n"); err != nil {
		// Do not expose SMTP raw details or secrets to the caller.
		s.logger.Warn("lottery.verification_mail_failed", "error_class", "smtp")
		return "", errors.New("验证码邮件发送失败，请稍后重试。")
	}
	if err := s.store.PutLotteryVerification(ctx, domain.LotteryChannelQQ, externalUser, email, salt, hashCode(email, code, salt), expires, s.now()); err != nil {
		return "", errors.New("保存验证码失败，请稍后重试。")
	}
	return "验证码已发送至 " + MaskEmail(email) + "，5 分钟内有效。\n请发送「/验证 <验证码>」。", nil
}

func MaskEmail(email string) string {
	parts := strings.SplitN(strings.TrimSpace(email), "@", 2)
	if len(parts) != 2 || parts[0] == "" {
		return "***"
	}
	local := []rune(parts[0])
	if len(local) <= 3 {
		return string(local[:1]) + "***@" + parts[1]
	}
	return string(local[:3]) + "***@" + parts[1]
}

// VerifyBinding consumes the OTP on success, enforces 5-minute expiry and max 5 attempts.
func (s *Service) VerifyBinding(ctx context.Context, externalUser, rawCode string) (string, error) {
	code := strings.TrimSpace(rawCode)
	if !regexp.MustCompile(`^\d{6}$`).MatchString(code) {
		return "请输入 6 位数字验证码。", nil
	}
	pending, err := s.store.GetLotteryVerification(ctx, domain.LotteryChannelQQ, externalUser)
	if errors.Is(err, persistence.ErrNotFound) {
		return "没有待验证的邮箱，请先发送「/绑定 <邮箱>」。", nil
	}
	if err != nil {
		return "", errors.New("读取验证码失败")
	}
	expires, ok := parseTime(pending.ExpiresAt)
	if !ok || !s.now().Before(expires) {
		_ = s.store.DeleteLotteryVerification(ctx, pending.ID)
		return "验证码已过期，请发送「/绑定 <邮箱>」获取新验证码。", nil
	}
	if pending.Attempts >= domain.LotteryMaxVerifyAttempts {
		_ = s.store.DeleteLotteryVerification(ctx, pending.ID)
		return "验证码错误次数过多，请重新发送「/绑定 <邮箱>」获取新验证码。", nil
	}
	expected := hashCode(pending.Email, code, pending.CodeSalt)
	if subtle.ConstantTimeCompare([]byte(expected), []byte(pending.CodeHash)) != 1 {
		attempts := pending.Attempts + 1
		if attempts >= domain.LotteryMaxVerifyAttempts {
			_ = s.store.DeleteLotteryVerification(ctx, pending.ID)
			return "验证码错误次数过多，本次验证码已失效，请重新获取。", nil
		}
		_ = s.store.IncrementLotteryVerificationAttempts(ctx, pending.ID, attempts, s.now())
		return fmt.Sprintf("验证码不正确，还可尝试 %d 次。", domain.LotteryMaxVerifyAttempts-attempts), nil
	}
	creds, err := s.store.GetLotteryCredentials(ctx)
	if err != nil {
		return "", errors.New("读取抽奖配置失败")
	}
	if creds.Sub2APIBaseURL == "" || creds.Sub2APIAdminKey == "" {
		return "", errors.New("Sub2API 未配置")
	}
	if _, found, err := s.sub2.FindUserByEmail(ctx, creds.Sub2APIBaseURL, creds.Sub2APIAdminKey, pending.Email); err != nil {
		return "", errors.New("无法确认平台账号，请稍后再试")
	} else if !found {
		_ = s.store.DeleteLotteryVerification(ctx, pending.ID)
		return "该邮箱已经不是平台注册用户，绑定已取消。", nil
	}
	if _, err := s.store.UpsertLotteryBinding(ctx, domain.LotteryChannelQQ, externalUser, pending.Email, s.now()); err != nil {
		if errors.Is(err, persistence.ErrDuplicate) {
			return "该邮箱已经绑定了其他 QQ，不能重复绑定。", nil
		}
		return "", errors.New("保存邮箱绑定失败")
	}
	_ = s.store.DeleteLotteryVerification(ctx, pending.ID)
	return "绑定成功，当前邮箱：" + MaskEmail(pending.Email) + "。", nil
}

func parseTime(raw string) (time.Time, bool) {
	t, err := time.Parse(time.RFC3339Nano, raw)
	if err != nil {
		return time.Time{}, false
	}
	return t.UTC(), true
}

// ---------- draw and reward ----------

type UsageWindow struct {
	Start time.Time
	End   time.Time
}

// UsageWindowFor returns the complete prior business day [start,end) in UTC.
func UsageWindowFor(day time.Time, loc *time.Location) UsageWindow {
	local := day.In(loc)
	endLocal := time.Date(local.Year(), local.Month(), local.Day(), 0, 0, 0, 0, loc)
	startLocal := endLocal.AddDate(0, 0, -1)
	return UsageWindow{Start: startLocal.UTC(), End: endLocal.UTC()}
}

// CalculateReward implements usage × ratio × multiplier, cap, DOWN to $0.01, no floor.
func CalculateReward(usageUSD, ratio, multiplierUSD, maxRewardUSD string) (string, error) {
	usage, ok := new(big.Rat).SetString(usageUSD)
	if !ok {
		return "", errors.New("usage 无效")
	}
	ratioRat, ok := new(big.Rat).SetString(ratio)
	if !ok {
		return "", errors.New("payout ratio 无效")
	}
	mult, ok := new(big.Rat).SetString(multiplierUSD)
	if !ok {
		return "", errors.New("multiplier 无效")
	}
	capRat, ok := new(big.Rat).SetString(maxRewardUSD)
	if !ok {
		return "", errors.New("max reward 无效")
	}
	value := new(big.Rat).Mul(usage, ratioRat)
	value.Mul(value, mult)
	if value.Cmp(capRat) > 0 {
		value = new(big.Rat).Set(capRat)
	}
	// Integer cents computed with exact rational math; floor and never negative.
	cents := new(big.Rat).Mul(value, big.NewRat(100, 1))
	centsInt := new(big.Int).Quo(cents.Num(), cents.Denom())
	if centsInt.Sign() < 0 {
		centsInt.SetInt64(0)
	}
	dollars := new(big.Int).Quo(new(big.Int).Set(centsInt), big.NewInt(100))
	fraction := new(big.Int).Mod(new(big.Int).Set(centsInt), big.NewInt(100))
	return fmt.Sprintf("%d.%02d", dollars, fraction), nil
}

func randomMultiplier(min, max string) (string, error) {
	lo, ok := new(big.Rat).SetString(min)
	if !ok {
		return "", errors.New("multiplier min 无效")
	}
	hi, ok := new(big.Rat).SetString(max)
	if !ok {
		return "", errors.New("multiplier max 无效")
	}
	span := new(big.Rat).Sub(hi, lo)
	if span.Sign() < 0 {
		return "", errors.New("multiplier max < min")
	}
	b := make([]byte, 16)
	if _, err := rand.Read(b); err != nil {
		return "", err
	}
	// Uniform random rational in [0,1) with 128 bits of entropy.
	num := new(big.Int).SetBytes(b)
	den := new(big.Int).Lsh(big.NewInt(1), uint(len(b)*8))
	fraction := new(big.Rat).SetFrac(num, den)
	value := new(big.Rat).Add(lo, new(big.Rat).Mul(span, fraction))
	s := value.FloatString(4)
	return s, nil
}

func (s *Service) budgetRemaining(ctx context.Context, settings domain.LotteryInternalSettings, drawDate string) (string, error) {
	draws, err := s.store.LotteryCommittedRewards(ctx, drawDate)
	if err != nil {
		return "", err
	}
	used := new(big.Rat)
	for _, reward := range draws {
		r, ok := new(big.Rat).SetString(reward)
		if !ok {
			return "", errors.New("已占用奖池金额格式异常")
		}
		used.Add(used, r)
	}
	budget, ok := new(big.Rat).SetString(settings.DailyBudget)
	if !ok {
		return "", errors.New("奖池金额格式异常")
	}
	remaining := new(big.Rat).Sub(budget, used)
	return remaining.FloatString(4), nil
}

// Draw executes one idempotent daily draw/user; reward is added only as Sub2API reward balance.
func (s *Service) Draw(ctx context.Context, externalUser string) (string, error) {
	externalUser = strings.TrimSpace(externalUser)
	if externalUser == "" {
		return "无法识别当前 QQ。", nil
	}
	creds, err := s.store.GetLotteryCredentials(ctx)
	if err != nil {
		return "", errors.New("读取抽奖配置失败")
	}
	if !creds.Enabled {
		return "抽奖活动暂未开启。", nil
	}
	if creds.Sub2APIBaseURL == "" || creds.Sub2APIAdminKey == "" {
		return sub2APIRequiredReason, nil
	}
	binding, err := s.store.GetLotteryBindingByUser(ctx, domain.LotteryChannelQQ, externalUser)
	if errors.Is(err, persistence.ErrNotFound) {
		return "尚未绑定邮箱。请先发送「/绑定 <邮箱>」并完成验证。", nil
	}
	if err != nil {
		return "", errors.New("读取邮箱绑定失败")
	}
	drawDate := s.clockDay(s.now())
	if existing, err := s.store.GetLotteryDrawByUserDate(ctx, domain.LotteryChannelQQ, externalUser, drawDate); err == nil {
		return s.existingDraw(ctx, existing, creds)
	} else if !errors.Is(err, persistence.ErrNotFound) {
		return "", errors.New("读取今日抽奖记录失败")
	}
	user, found, err := s.sub2.FindUserByEmail(ctx, creds.Sub2APIBaseURL, creds.Sub2APIAdminKey, binding.Email)
	if err != nil {
		return "无法查询平台账号，请稍后再试。", nil
	}
	if !found {
		return "没有找到你的平台账号，请联系管理员。", nil
	}
	window := UsageWindowFor(s.now(), s.loc)
	usageDate := window.Start.In(s.loc).Format("2006-01-02")
	usage, err := s.sub2.ActualWalletUsage(ctx, creds.Sub2APIBaseURL, creds.Sub2APIAdminKey, user.ID, usageDate, s.loc.String())
	if err != nil {
		return "无法查询昨日余额消耗，请稍后再试。", nil
	}
	if decimalCompare(usage, creds.MinUsageDaily) < 0 {
		missing := new(big.Rat).Sub(mustRat(creds.MinUsageDaily), mustRat(usage))
		return fmt.Sprintf("前一日实际消费 %s，还差 %s 才能抽奖。", money(usage), money(missing.FloatString(10))), nil
	}
	multiplier, err := randomMultiplier(creds.MultiplierMin, creds.MultiplierMax)
	if err != nil {
		return "", err
	}
	reward, err := CalculateReward(usage, creds.PayoutRatio, multiplier, creds.MaxReward)
	if err != nil {
		return "", err
	}
	now := s.now()
	draw := domain.LotteryDraw{
		Channel: domain.LotteryChannelQQ, ExternalUserID: externalUser, Email: binding.Email,
		PlatformUserID: user.ID, DrawDate: drawDate,
		UsageWindowStart: window.Start.UTC().Format(time.RFC3339Nano), UsageWindowEnd: window.End.UTC().Format(time.RFC3339Nano),
		EligibleUsage: usage, PayoutRatio: creds.PayoutRatio, Multiplier: multiplier,
		RewardAmount: reward, IdempotencyKey: "qq-lottery-" + drawDate + "-" + externalUser,
		Status: domain.LotteryDrawPending, CreatedAt: now.Format(time.RFC3339Nano), UpdatedAt: now.Format(time.RFC3339Nano),
	}
	if !positiveDecimal(reward) {
		draw.Status = domain.LotteryDrawNoPrize
		draw.RewardAmount = "0.00"
	}
	s.mu.Lock()
	if existing, err := s.store.GetLotteryDrawByUserDate(ctx, domain.LotteryChannelQQ, externalUser, drawDate); err == nil {
		s.mu.Unlock()
		return s.existingDraw(ctx, existing, creds)
	}
	if draw.Status == domain.LotteryDrawPending {
		remaining, rerr := s.budgetRemaining(ctx, creds, drawDate)
		if rerr != nil {
			s.mu.Unlock()
			return "", rerr
		}
		if decimalCompare(remaining, draw.RewardAmount) < 0 {
			// Do not consume the daily chance for a temporary budget shortage.
			s.mu.Unlock()
			return "今日奖池预算暂时不足，本次未消耗抽奖机会，请稍后再试。", nil
		}
	}
	inserted, err := s.store.InsertLotteryDraw(ctx, draw)
	s.mu.Unlock()
	if err != nil {
		if errors.Is(err, persistence.ErrDuplicate) {
			if existing, getErr := s.store.GetLotteryDrawByUserDate(ctx, domain.LotteryChannelQQ, externalUser, drawDate); getErr == nil {
				return s.existingDraw(ctx, existing, creds)
			}
		}
		return "", errors.New("保存抽奖记录失败")
	}
	if inserted.Status == domain.LotteryDrawNoPrize {
		return "前一日实际消费 " + money(usage) + "。\n本次未获得余额奖励。", nil
	}
	return s.creditReward(ctx, inserted, creds)
}

func mustRat(value string) *big.Rat {
	r, _ := new(big.Rat).SetString(value)
	return r
}

func money(value string) string {
	r, ok := new(big.Rat).SetString(value)
	if !ok {
		return "$0"
	}
	s := r.FloatString(4)
	s = strings.TrimRight(strings.TrimRight(s, "0"), ".")
	return "$" + s
}

func (s *Service) existingDraw(ctx context.Context, draw domain.LotteryDraw, creds domain.LotteryInternalSettings) (string, error) {
	switch draw.Status {
	case domain.LotteryDrawCredited:
		return "今天已经抽过奖了。\n前一日消费 " + money(draw.EligibleUsage) + "，奖励 " + money(draw.RewardAmount) + " 已到账。", nil
	case domain.LotteryDrawNoPrize:
		return "今天已经抽过奖了。\n前一日消费 " + money(draw.EligibleUsage) + "，本次未获得余额奖励。", nil
	case domain.LotteryDrawUnknown:
		return "抽奖奖励发放结果未知，系统不会自动重复发放，请联系管理员核对。", nil
	case domain.LotteryDrawFailed:
		remaining, err := s.budgetRemaining(ctx, creds, draw.DrawDate)
		if err != nil {
			return "", err
		}
		// The failed row itself is already reserved in the daily budget. Retrying it
		// costs no extra slot, so it is allowed whenever all committed rows still fit.
		if decimalCompare(remaining, "0") < 0 {
			return "今日奖池预算已用完，暂时无法补发本次奖励，请联系管理员。", nil
		}
		return s.creditReward(ctx, draw, creds)
	default:
		return "抽奖记录正在处理中，请稍后再试。", nil
	}
}

func (s *Service) creditReward(ctx context.Context, draw domain.LotteryDraw, creds domain.LotteryInternalSettings) (string, error) {
	notes := "QQ机器人每日抽奖奖励 " + draw.DrawDate
	err := s.sub2.AddLotteryReward(ctx, creds.Sub2APIBaseURL, creds.Sub2APIAdminKey, draw.PlatformUserID, draw.RewardAmount, notes, draw.IdempotencyKey)
	if err == nil {
		at := s.now()
		if updateErr := s.store.UpdateLotteryDrawStatus(ctx, draw.ID, domain.LotteryDrawCredited, "", at.Format(time.RFC3339Nano), at); updateErr != nil {
			s.logger.Warn("lottery.reward_status_update_failed", "draw_id", draw.ID, "error_class", "storage")
			return "奖励已发放到 Sub2API 奖励余额，但本地记录更新失败，请联系管理员核对，请勿重复操作。", nil
		}
		return "前一日实际消费 " + money(draw.EligibleUsage) + "。\n抽奖结果：" + money(draw.RewardAmount) + "\n奖励已发放到 Sub2API 奖励余额。", nil
	}
	var apiErr *Sub2APIError
	unknown := false
	status := domain.LotteryDrawFailed
	reason := "sub2api_upstream_error"
	// Only API-key authentication failures prove no adjustment was applied. Other 4xx
	// responses (some routes in Sub2API are not wrapped in an envelope), malformed
	// responses, and 409 idempotency conflicts can occur after a partial write:
	// those remain unknown and are never automatically replayed.
	if !(errors.As(err, &apiErr) && (apiErr.Status == http.StatusUnauthorized || apiErr.Status == http.StatusForbidden)) {
		status = domain.LotteryDrawUnknown
		reason = "sub2api_reward_unknown"
		unknown = true
	}
	if updateErr := s.store.UpdateLotteryDrawStatus(ctx, draw.ID, status, reason, "", s.now()); updateErr != nil {
		s.logger.Error("lottery.reward_status_update_failed", "draw_id", draw.ID, "error_class", "storage", "error", updateErr.Error())
		// If even local status persistence failed, leave the row untouched (pending)
		// and direct the user to an administrator rather than encouraging a retry.
		return "抽奖结果待确认，请联系管理员核对。", nil
	}
	s.logger.Warn("lottery.reward_failed", "draw_id", draw.ID, "status", status)
	if unknown {
		return "抽奖结果未知，奖励可能已发放；系统不会自动重复发放，请联系管理员核对。", nil
	}
	return "抽中 " + money(draw.RewardAmount) + "，但奖励发放失败，请稍后重试（不会重复发放）。", nil
}

// Rules returns the configured user-facing lottery rules.
func (s *Service) Rules(ctx context.Context) (string, error) {
	settings, err := s.store.GetLotterySettings(ctx)
	if err != nil {
		return "", err
	}
	window := UsageWindowFor(s.now(), s.loc)
	date := window.Start.In(s.loc).Format("2006-01-02")
	return fmt.Sprintf("ModelHarbor 每日消费抽奖\n- 资格：%s（%s）%s 的余额实际消耗（actual_cost）\n- 最低消费：%s\n- 中奖比例：%s%%\n- 随机系数：%s ~ %s\n- 单人单次最高奖励：%s\n- 每日总预算：%s\n- 每人每天：1 次\n\n发送「/抽奖」参与。", date, s.loc.String(), " 00:00–24:00", money(settings.MinUsageDaily), settings.PayoutRatioPercent, settings.MultiplierMin, settings.MultiplierMax, money(settings.MaxReward), money(settings.DailyBudget)), nil
}

func (s *Service) Recent(ctx context.Context, externalUser string) (string, error) {
	rows, err := s.store.ListLotteryDrawsByUser(ctx, domain.LotteryChannelQQ, externalUser, 10)
	if err != nil {
		return "", err
	}
	if len(rows) == 0 {
		return "还没有抽奖记录。发送「/抽奖」参与。", nil
	}
	var b strings.Builder
	b.WriteString("最近抽奖记录：")
	for _, r := range rows {
		b.WriteString("\n" + r.DrawDate + " 消费 " + money(r.EligibleUsage) + "，奖励 " + money(r.RewardAmount) + "（" + drawStatusText(r.Status) + "）")
	}
	return b.String(), nil
}

func drawStatusText(status string) string {
	switch status {
	case domain.LotteryDrawCredited:
		return "已发放"
	case domain.LotteryDrawFailed:
		return "发放失败"
	case domain.LotteryDrawPending:
		return "处理中"
	case domain.LotteryDrawUnknown:
		return "结果未知"
	case domain.LotteryDrawNoPrize:
		return "未中奖"
	default:
		return status
	}
}

func (s *Service) ListDraws(ctx context.Context, limit int) ([]domain.LotteryDraw, error) {
	if limit <= 0 {
		limit = domain.LotteryDrawsDefaultLimit
	}
	if limit > domain.LotteryDrawsMaxLimit {
		limit = domain.LotteryDrawsMaxLimit
	}
	return s.store.ListLotteryDraws(ctx, limit)
}

func (s *Service) ListBindings(ctx context.Context, limit int) ([]domain.LotteryBinding, error) {
	if limit <= 0 {
		limit = domain.LotteryDrawsDefaultLimit
	}
	if limit > domain.LotteryDrawsMaxLimit {
		limit = domain.LotteryDrawsMaxLimit
	}
	return s.store.ListLotteryBindings(ctx, limit)
}

func (s *Service) ListCommands(ctx context.Context, limit int) ([]domain.QQBotCommandJob, error) {
	if limit <= 0 {
		limit = domain.LotteryDrawsDefaultLimit
	}
	if limit > domain.LotteryDrawsMaxLimit {
		limit = domain.LotteryDrawsMaxLimit
	}
	return s.store.ListQQBotCommands(ctx, limit)
}

// TestSMTP sends one explicit test mail to the configured sender address; caller must be admin.
func (s *Service) TestSMTP(ctx context.Context) error {
	cfg, err := s.store.GetLotteryCredentials(ctx)
	if err != nil {
		return &domain.ValidationError{Code: domain.CodeLotteryNotConfigured, Message: "读取 SMTP 配置失败"}
	}
	to := strings.TrimSpace(cfg.SMTPFrom)
	if to == "" {
		to = strings.TrimSpace(cfg.SMTPUsername)
	}
	if to == "" {
		return &domain.ValidationError{Code: domain.CodeLotteryNotConfigured, Message: "未配置 SMTP 发件地址或用户名"}
	}
	if err := s.smtp.Send(ctx, cfg, to, "[ModelHarbor] SMTP 测试邮件", "这是一封 ModelHarbor SMTP 测试邮件。\n"); err != nil {
		return &domain.ValidationError{Code: domain.CodeLotteryNotConfigured, Message: "SMTP 测试发送失败"}
	}
	return nil
}

// ---------- async QQ command worker ----------

// HandleMessage runs a recognized command and returns the user-facing Markdown response.
func (s *Service) HandleMessage(ctx context.Context, event domain.QQBotEvent) (string, error) {
	cmd, ok := domain.ParseQQBotCommand(event.Content)
	if !ok {
		return "", nil
	}
	switch cmd.Kind {
	case domain.LotteryCommandKindBind:
		return s.RequestBinding(ctx, event.UserOpenID, cmd.Argument)
	case domain.LotteryCommandKindVerify:
		return s.VerifyBinding(ctx, event.UserOpenID, cmd.Argument)
	case domain.LotteryCommandKindDraw:
		return s.Draw(ctx, event.UserOpenID)
	case domain.LotteryCommandKindRules:
		return s.Rules(ctx)
	case domain.LotteryCommandKindRecords:
		return s.Recent(ctx, event.UserOpenID)
	default:
		return "", nil
	}
}
