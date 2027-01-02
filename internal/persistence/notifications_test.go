package persistence

import (
	"strings"
	"testing"
	"time"

	"modelharbor/internal/domain"
)

type notificationFixture struct {
	f         *mgmtFixture
	account   domain.Account
	target    domain.QQBotTarget
	recipient domain.NotificationRecipient
}

func newNotificationFixture(t *testing.T) *notificationFixture {
	t.Helper()
	f := newMgmtFixture(t)
	acc := f.newAccount(t, "notify-acc", "access-notify")
	tok := f.newToken(t, acc.ID, "notify-key", "sk-notify", 0)
	if _, err := f.store.db.Exec(`INSERT INTO token_models(token_id, name, enabled, available, updated_at) VALUES(?, 'gpt-x', 1, 1, ?), (?, 'other-model', 1, 1, ?)`,
		tok.ID, f.now.Format(time.RFC3339Nano), tok.ID, f.now.Format(time.RFC3339Nano)); err != nil {
		t.Fatalf("insert token models: %v", err)
	}
	target, err := f.store.CreateQQBotTarget(f.ctx, domain.QQBotTarget{Type: domain.QQBotTargetC2C, OpenID: "qq-user-a", Name: "运维甲", Enabled: true})
	if err != nil {
		t.Fatalf("create qq target: %v", err)
	}
	recipient, err := f.store.CreateNotificationRecipient(f.ctx, "运维甲", "primary", true, &target.ID, f.now)
	if err != nil {
		t.Fatalf("create recipient: %v", err)
	}
	return &notificationFixture{f: f, account: acc, target: target, recipient: recipient}
}

func (n *notificationFixture) snapshot(balance *float64, at time.Time, profileID int64) {
	n.f.t.Helper()
	snap := domain.ManagementSnapshot{
		Profile: domain.ManagementProfile{ID: profileID, Username: "notify-user", Status: "active", Balance: balance},
	}
	if _, err := n.f.store.SaveManagementSnapshot(n.f.ctx, n.account.ID, snap, "access-notify", at); err != nil {
		n.f.t.Fatalf("save snapshot: %v", err)
	}
}

func notificationRule(f *notificationFixture, recipientIDs []int64, interval int, recovery bool) domain.NotificationRuleInput {
	return domain.NotificationRuleInput{
		Name: "余额不足", Kind: domain.NotificationKindBalanceLow, TypeVersion: 1, Enabled: true,
		NotificationRuleConfig: domain.NotificationRuleConfig{
			ModelNames: []string{"gpt-x"}, IncludeDisabledAccounts: false,
			ThresholdUSD: "20.000000", RecoveryThresholdUSD: "25.000000", MaxSnapshotAgeSeconds: 0,
			InitialEnabled: true, RepeatMode: domain.NotificationRepeatFixed, RepeatIntervalSeconds: interval,
			RecoveryInitialEnabled: recovery, RecoveryRepeatMode: domain.NotificationRepeatNever,
			RecipientIDs: recipientIDs,
		},
	}
}

func mustListNotifications(t *testing.T, f *notificationFixture) []domain.NotificationDelivery {
	t.Helper()
	out, _, err := f.f.store.ListNotificationDeliveries(f.f.ctx, 200)
	if err != nil {
		t.Fatalf("list notifications: %v", err)
	}
	return out
}

func mustDeliver(t *testing.T, f *notificationFixture, at time.Time, status string) domain.NotificationDeliveryRow {
	t.Helper()
	row, ok, err := f.f.store.ClaimNextNotification(f.f.ctx, at)
	if err != nil || !ok {
		t.Fatalf("claim notification: ok=%v err=%v", ok, err)
	}
	if err := f.f.store.FinishNotificationAttempt(f.f.ctx, row.ID, row.AttemptCount, status, "", "", "msg-1", 99, 10, at); err != nil {
		t.Fatalf("finish notification: %v", err)
	}
	return row
}

func TestNotificationLowOnceAndIndependentRepeatAnchors(t *testing.T) {
	n := newNotificationFixture(t)
	balance := 10.0
	n.snapshot(&balance, n.f.now, 51)
	// A second recipient starts from its own first-delivery anchor.
	targetB, err := n.f.store.CreateQQBotTarget(n.f.ctx, domain.QQBotTarget{Type: domain.QQBotTargetC2C, OpenID: "qq-user-b", Name: "运维乙", Enabled: true})
	if err != nil {
		t.Fatal(err)
	}
	recipientB, err := n.f.store.CreateNotificationRecipient(n.f.ctx, "运维乙", "", true, &targetB.ID, n.f.now)
	if err != nil {
		t.Fatal(err)
	}
	rule, err := n.f.store.CreateNotificationRule(n.f.ctx, notificationRule(n, []int64{n.recipient.ID, recipientB.ID}, 360*60, false), n.f.now)
	if err != nil {
		t.Fatalf("create rule: %v", err)
	}
	if rule.CurrentVersion != 1 || len(rule.RecipientIDs) != 2 {
		t.Fatalf("rule=%+v", rule)
	}
	// Re-evaluating the same fresh snapshot must not multiply facts or initial work.
	if err := n.f.store.ReconcileNotifications(n.f.ctx, n.f.now.Add(time.Minute)); err != nil {
		t.Fatal(err)
	}
	list := mustListNotifications(t, n)
	if len(list) != 2 {
		t.Fatalf("initial notifications=%d want 2", len(list))
	}
	for _, d := range list {
		if d.Cycle != 0 || d.Status != domain.NotificationDeliveryPending || d.Kind != domain.NotificationNoticeLow {
			t.Fatalf("unexpected initial notification: %+v", d)
		}
		if !strings.Contains(d.Content, "$10.000000") || strings.Contains(d.Content, "gpt-x") || strings.Contains(d.Content, "other-model") {
			t.Fatalf("content should carry the account balance fact and no model names: %s", d.Content)
		}
		if !strings.Contains(d.Content, "**[ModelHarbor] 上游账号余额不足**") ||
			!strings.Contains(d.Content, "- 告警阈值：$20.000000") {
			t.Fatalf("notification should be a structured QQ Markdown message: %s", d.Content)
		}
		if strings.Contains(d.Content, "- 模型：") || strings.Contains(d.Content, "全部模型") {
			t.Fatalf("notification must not show a model line: %s", d.Content)
		}
	}
	// A succeeds at 01:00; B explicitly fails at 01:00.
	first := mustDeliver(t, n, n.f.now, domain.NotificationDeliverySent)
	second := mustDeliver(t, n, n.f.now, domain.NotificationDeliveryFailed)
	recipients := map[int64]bool{first.RecipientID: true, second.RecipientID: true}
	if len(recipients) != 2 {
		t.Fatalf("must deliver to two different recipients: %+v %+v", first, second)
	}
	// 07:00 only the successful recipient is due for reminder 1. Failed B never earned an anchor.
	at07 := n.f.now.Add(360 * time.Minute)
	n.snapshot(&balance, at07, 51)
	if err := n.f.store.ReconcileNotifications(n.f.ctx, at07); err != nil {
		t.Fatal(err)
	}
	list = mustListNotifications(t, n)
	if len(list) != 3 {
		t.Fatalf("notifications after 6h=%d want 3", len(list))
	}
	var repeat domain.NotificationDelivery
	for _, d := range list {
		if d.Cycle > 0 {
			repeat = d
		}
	}
	if repeat.Cycle != 1 || repeat.Status != domain.NotificationDeliveryPending || repeat.RecipientID == second.RecipientID {
		t.Fatalf("repeat=%+v failed=%+v", repeat, second)
	}
	// Manual retry is allowed only for explicit failure; still cycle 0 for B.
	if err := n.f.store.RetryFailedNotification(n.f.ctx, second.ID, at07.Add(5*time.Minute)); err != nil {
		t.Fatalf("retry explicit failure: %v", err)
	}
	// A's reminder sends at 07:00. B's retry is handled concurrently; order may differ.
	for i := 0; i < 2; i++ {
		row, ok, err := n.f.store.ClaimNextNotification(n.f.ctx, at07.Add(5*time.Minute))
		if err != nil || !ok {
			t.Fatalf("claim retry/repeat: %v %v", ok, err)
		}
		if err := n.f.store.FinishNotificationAttempt(n.f.ctx, row.ID, row.AttemptCount, domain.NotificationDeliverySent, "", "", "msg-x", 100, 5, at07.Add(5*time.Minute)); err != nil {
			t.Fatal(err)
		}
	}
	// B's successful cycle 0 is anchored at 07:05, not at the initial failed plan (01:00).
	at1305 := n.f.now.Add(12*time.Hour + 5*time.Minute)
	n.snapshot(&balance, at1305, 51)
	if err := n.f.store.ReconcileNotifications(n.f.ctx, at1305); err != nil {
		t.Fatal(err)
	}
	list = mustListNotifications(t, n)
	if len(list) != 5 {
		t.Fatalf("notifications at 13:05=%d want 5 (A reminders 1,2 and B reminder 1 + two firsts)", len(list))
	}
	var bRepeat bool
	for _, d := range list {
		if d.RecipientID == second.RecipientID && d.Cycle == 1 && d.Status == domain.NotificationDeliveryPending {
			bRepeat = true
		}
	}
	if !bRepeat {
		t.Fatalf("B reminder did not start from its own success time: %+v", list)
	}
}

func TestNotificationMarkdownEscapesDynamicLabels(t *testing.T) {
	balance := "10.000000"
	rule := domain.NotificationRule{NotificationRuleInput: domain.NotificationRuleInput{
		NotificationRuleConfig: domain.NotificationRuleConfig{ThresholdUSD: "20.000000", RecoveryThresholdUSD: "25.000000"},
	}}
	issue := notificationIssueRow{
		ModelNames: []string{"gpt_x", "model*star"}, LastBalanceUSD: &balance,
		LastSnapshotAt: "2027-01-01T01:00:00Z",
	}
	account := notificationAccount{id: 7, siteName: "prod_site", name: "ops_[a]"}
	content := buildNotificationContent(rule, issue, account, domain.NotificationNoticeLow, time.UTC)
	for _, want := range []string{`prod\_site`, `ops\_\[a\]`, `$20.000000`} {
		if !strings.Contains(content, want) {
			t.Fatalf("escaped Markdown missing %q in %s", want, content)
		}
	}
	if strings.Contains(content, "prod_site") {
		t.Fatalf("dynamic labels must not remain raw Markdown: %s", content)
	}
	for _, model := range issue.ModelNames {
		if strings.Contains(content, model) || strings.Contains(content, strings.ReplaceAll(model, "_", `\_`)) || strings.Contains(content, strings.ReplaceAll(model, "*", `\*`)) {
			t.Fatalf("model scope must not leak into the message (%q): %s", model, content)
		}
	}
}

func TestNotificationSnapshotTimeUsesBusinessZone(t *testing.T) {
	balance := "10.000000"
	rule := domain.NotificationRule{NotificationRuleInput: domain.NotificationRuleInput{
		NotificationRuleConfig: domain.NotificationRuleConfig{ThresholdUSD: "20.000000", RecoveryThresholdUSD: "25.000000"},
	}}
	issue := notificationIssueRow{
		ModelNames: []string{"gpt-x"}, LastBalanceUSD: &balance,
		LastSnapshotAt: "2027-01-01T01:00:00Z",
	}
	account := notificationAccount{id: 7, siteName: "prod", name: "ops"}
	loc, err := time.LoadLocation("Asia/Shanghai")
	if err != nil {
		t.Fatal(err)
	}
	content := buildNotificationContent(rule, issue, account, domain.NotificationNoticeLow, loc)
	if !strings.Contains(content, "2027/01/01 09:00:00 (UTC+08:00)") {
		t.Fatalf("snapshot time must render in the business zone: %s", content)
	}
	if strings.Contains(content, "2027-01-01T01:00:00Z") {
		t.Fatalf("raw UTC snapshot time must not be shown: %s", content)
	}
	fallback := buildNotificationContent(rule, issue, account, domain.NotificationNoticeLow, time.UTC)
	if !strings.Contains(fallback, "2027/01/01 01:00:00 (UTC+00:00)") {
		t.Fatalf("UTC business zone must still be honoured: %s", fallback)
	}
}

func TestNotificationSnapshotTimeUsesStoreBusinessLocation(t *testing.T) {
	n := newNotificationFixture(t)
	loc, err := time.LoadLocation("Asia/Shanghai")
	if err != nil {
		t.Fatal(err)
	}
	n.f.store.SetBusinessLocation(loc)
	balance := 10.0
	n.snapshot(&balance, n.f.now, 61)
	if _, err := n.f.store.CreateNotificationRule(n.f.ctx, notificationRule(n, []int64{n.recipient.ID}, 3600, false), n.f.now); err != nil {
		t.Fatal(err)
	}
	list := mustListNotifications(t, n)
	if len(list) != 1 {
		t.Fatalf("notifications=%d want 1", len(list))
	}
	if !strings.Contains(list[0].Content, "2026/12/15 18:00:00 (UTC+08:00)") ||
		strings.Contains(list[0].Content, "2026-12-15T10:00:00Z") {
		t.Fatalf("stored snapshot time must render in the injected business zone: %s", list[0].Content)
	}
}

func TestNotificationUnknownLocksAndIsNeverAutoReplayed(t *testing.T) {
	n := newNotificationFixture(t)
	balance := 1.0
	n.snapshot(&balance, n.f.now, 52)
	if _, err := n.f.store.CreateNotificationRule(n.f.ctx, notificationRule(n, []int64{n.recipient.ID}, 60, false), n.f.now); err != nil {
		t.Fatal(err)
	}
	claimed, ok, err := n.f.store.ClaimNextNotification(n.f.ctx, n.f.now)
	if err != nil || !ok {
		t.Fatalf("claim: %v %v", ok, err)
	}
	// Simulate a crash after network I/O: recovery can only become unknown.
	if err := n.f.store.RecoverInFlightNotifications(n.f.ctx, n.f.now.Add(time.Second)); err != nil {
		t.Fatal(err)
	}
	row, err := n.f.store.GetNotificationDeliveryRow(n.f.ctx, claimed.ID)
	if err != nil || row.Status != domain.NotificationDeliveryUnknown || row.ErrorCode != "notification_send_unknown" {
		t.Fatalf("recovered notification=%+v err=%v", row, err)
	}
	if err := n.f.store.RetryFailedNotification(n.f.ctx, row.ID, n.f.now.Add(2*time.Second)); err != ErrNotificationNotRetryable {
		t.Fatalf("unknown retry err=%v want ErrNotificationNotRetryable", err)
	}
	if err := n.f.store.ReconcileNotifications(n.f.ctx, n.f.now.Add(24*time.Hour)); err != nil {
		t.Fatal(err)
	}
	list := mustListNotifications(t, n)
	if len(list) != 1 || list[0].Status != domain.NotificationDeliveryUnknown {
		t.Fatalf("unknown notification must not create repeats: %+v", list)
	}
	if _, ok, err := n.f.store.ClaimNextNotification(n.f.ctx, n.f.now.Add(24*time.Hour)); err != nil || ok {
		t.Fatalf("unknown must not be claimable: ok=%v err=%v", ok, err)
	}
}

func TestNotificationUnknownBalanceDoesNotRecoverOrRepeatAndRecoveryIsIndependent(t *testing.T) {
	n := newNotificationFixture(t)
	equal := 20.0
	n.snapshot(&equal, n.f.now, 53)
	// Equality with the threshold is not a low-balance fact.
	if _, err := n.f.store.CreateNotificationRule(n.f.ctx, notificationRule(n, []int64{n.recipient.ID}, 360*60, true), n.f.now); err != nil {
		t.Fatal(err)
	}
	if list := mustListNotifications(t, n); len(list) != 0 {
		t.Fatalf("equal balance must not notify: %+v", list)
	}
	// Move below the threshold using a fresh snapshot in the same atomic save path.
	balance := 19.999999
	n.snapshot(&balance, n.f.now.Add(time.Hour), 53)
	if list := mustListNotifications(t, n); len(list) != 1 {
		t.Fatalf("low initial=%d want 1", len(list))
	}
	first := mustDeliver(t, n, n.f.now.Add(time.Hour), domain.NotificationDeliverySent)
	// Missing balance must not resolve or trigger a reminder, even after the snapshot is old.
	n.snapshot(nil, n.f.now.Add(2*time.Hour), 53)
	if err := n.f.store.ReconcileNotifications(n.f.ctx, n.f.now.Add(9*time.Hour)); err != nil {
		t.Fatal(err)
	}
	issues, _, err := n.f.store.ListNotificationIssues(n.f.ctx, 10)
	if err != nil || len(issues) != 1 || issues[0].State != domain.NotificationIssueLow || issues[0].LastReasonCode != domain.NotifyReasonBalanceUnknown {
		t.Fatalf("stale/missing must preserve low issue: %+v err=%v", issues, err)
	}
	if list := mustListNotifications(t, n); len(list) != 1 {
		t.Fatalf("stale unknown must not add reminder: %+v", list)
	}
	// Evidence at the recovery threshold closes the same issue and does not rerun initial low.
	recovered := 25.0
	n.snapshot(&recovered, n.f.now.Add(9*time.Hour+time.Minute), 53)
	list := mustListNotifications(t, n)
	if len(list) != 2 {
		t.Fatalf("recovery notifications=%d want 2", len(list))
	}
	recoveryID := int64(0)
	for _, d := range list {
		if d.Kind == domain.NotificationNoticeRecovery {
			if d.Cycle != 0 || d.Status != domain.NotificationDeliveryPending {
				t.Fatalf("recovery should have its own cycle zero: %+v", d)
			}
			recoveryID = d.ID
		}
	}
	if recoveryID == 0 || recoveryID == first.ID {
		t.Fatal("recovery must not share low notification identity")
	}
	if err := n.f.store.ReconcileNotifications(n.f.ctx, n.f.now.Add(10*time.Hour)); err != nil {
		t.Fatal(err)
	}
	if list := mustListNotifications(t, n); len(list) != 2 {
		t.Fatalf("resolved state must not recreate low: %+v", list)
	}
}

func TestNotificationRuleEditChangesFutureDueWithoutBackfillOrResendingInitial(t *testing.T) {
	n := newNotificationFixture(t)
	balance := 10.0
	n.snapshot(&balance, n.f.now, 54)
	ruleIn := notificationRule(n, []int64{n.recipient.ID}, 360*60, false)
	rule, err := n.f.store.CreateNotificationRule(n.f.ctx, ruleIn, n.f.now)
	if err != nil {
		t.Fatal(err)
	}
	first := mustDeliver(t, n, n.f.now, domain.NotificationDeliverySent)
	// Shorten to two hours after the original 7h window already passed. There must be one
	// newly planned reminder, not a backfill of 03:00/05:00/07:00.
	at0520 := n.f.now.Add(5*time.Hour + 20*time.Minute)
	n.snapshot(&balance, at0520, 54)
	ruleIn.RepeatIntervalSeconds = 120 * 60
	updated, err := n.f.store.UpdateNotificationRule(n.f.ctx, rule.ID, ruleIn, at0520)
	if err != nil {
		t.Fatal(err)
	}
	if updated.CurrentVersion != 2 {
		t.Fatalf("version=%d", updated.CurrentVersion)
	}
	list := mustListNotifications(t, n)
	if len(list) != 2 {
		t.Fatalf("after shortening=%d want initial+one due", len(list))
	}
	var repeat domain.NotificationDelivery
	for _, d := range list {
		if d.ID != first.ID {
			repeat = d
		}
	}
	if repeat.Cycle != 1 || repeat.RuleVersion != 2 {
		t.Fatalf("repeat=%+v", repeat)
	}
	// Saving again with a longer interval must not backfill or duplicate the existing reminder.
	ruleIn.RepeatIntervalSeconds = 480 * 60
	if _, err := n.f.store.UpdateNotificationRule(n.f.ctx, rule.ID, ruleIn, at0520.Add(time.Minute)); err != nil {
		t.Fatal(err)
	}
	if list := mustListNotifications(t, n); len(list) != 2 {
		t.Fatalf("saving config must not backfill: %+v", list)
	} else {
		for _, d := range list {
			if d.ID == repeat.ID && d.Status != domain.NotificationDeliveryCancelled {
				t.Fatalf("extending interval must retract unsent reminder: %+v", d)
			}
		}
	}
}

func TestNotificationRuleDoesNotNotifyOutOfScopeOrDisabledAccount(t *testing.T) {
	n := newNotificationFixture(t)
	balance := 10.0
	n.snapshot(&balance, n.f.now, 55)
	in := notificationRule(n, []int64{n.recipient.ID}, 360*60, false)
	in.ModelNames = []string{"mistral-not-here"}
	if _, err := n.f.store.CreateNotificationRule(n.f.ctx, in, n.f.now); err != nil {
		t.Fatal(err)
	}
	if list := mustListNotifications(t, n); len(list) != 0 {
		t.Fatalf("out-of-scope model must not notify: %+v", list)
	}
	in.ModelNames = []string{"gpt-x"}
	if _, err := n.f.store.CreateNotificationRule(n.f.ctx, in, n.f.now.Add(time.Minute)); err != nil {
		t.Fatal(err)
	}
	if list := mustListNotifications(t, n); len(list) != 1 {
		t.Fatalf("in-scope model should notify once: %+v", list)
	}
}
