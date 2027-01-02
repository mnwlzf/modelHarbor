import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

// FR-POOL-039 / FR-POOL-049 / FR-POOL-050..053: copy locks for the probe v2 UI.
// Plan 13.4: traffic delay only postpones failed retries of the same Key + model
// + call protocol; hot text is display-only and no longer skips due reviews.
const here = dirname(fileURLToPath(import.meta.url));
const srcRoot = join(resolve(here, '..'), 'src');

function locale(language: string, namespace: string): Record<string, any> {
  return JSON.parse(readFileSync(join(srcRoot, 'locales', language, `${namespace}.json`), 'utf8'));
}
function source(relative: string): string {
  return readFileSync(join(srcRoot, relative), 'utf8');
}

test('30-minute traffic delay copy says failed-retry-only and same Key + model + call protocol in both languages', () => {
  for (const language of ['zh-CN', 'en-US'] as const) {
    const settings = locale(language, 'settings');
    const traffic = settings.probe.fields.trafficDelayMinutes;
    const imageTraffic = settings.probe.fields.imagePolicyTrafficDelayMinutes;
    const strategy = settings.probe.active.description;
    if (language === 'zh-CN') {
      assert.equal(traffic.label, '真实用户请求成功后，暂缓失败检查的重试（分钟）');
      assert.equal(imageTraffic.label, '图像类：真实用户请求成功后，暂缓失败检查的重试（分钟）');
      for (const phrase of [
        '只影响之前主动检查失败、正在等待再次尝试的记录，不影响到期续期',
        '同一 Key、同一模型、同一种调用方式',
        '同模型其它调用方式、同 Key 其它模型不受影响',
        '人工定向复测和首探不受此设置影响',
        '范围 0–1440',
      ]) {
        assert.ok(traffic.help.includes(phrase), `zh trafficDelayMinutes.help missing: ${phrase}`);
      }
      for (const phrase of ['不影响到期续期', '同一 Key、同一模型、同一种调用方式', '人工定向复测和首探不受此设置影响']) {
        assert.ok(imageTraffic.help.includes(phrase), `zh image traffic help missing: ${phrase}`);
      }
      assert.ok(strategy.startsWith('流量延迟只暂缓失败后的重试；到期续期不延后，真实成功流量对已通过记录的续期照常进行。'));
      assert.equal(strategy.includes('按 (Key, 模型) 粒度判断流量延迟'), false, 'old model-level strategy copy must be gone');
    } else {
      assert.equal(traffic.label, 'Postpone retries of failed checks after real user successes (minutes)');
      assert.ok(imageTraffic.label.startsWith('Image class: postpone retries of failed checks'));
      for (const phrase of [
        'Only affects records whose earlier active check failed and that are waiting to retry; due renewals are unaffected.',
        'same Key, model and call protocol',
        'other protocols of the same model and other models on the same Key are unaffected',
        'Manual targeted retests and first probes are not affected',
        'range 0–1440',
      ]) {
        assert.ok(traffic.help.includes(phrase), `en trafficDelayMinutes.help missing: ${phrase}`);
      }
      for (const phrase of ['due renewals are unaffected', 'same Key, model and call protocol', 'Manual targeted retests and first probes are not affected']) {
        assert.ok(imageTraffic.help.includes(phrase), `en image traffic help missing: ${phrase}`);
      }
      assert.ok(strategy.startsWith('Traffic delay only postpones retries of failed checks; due renewals are not postponed and real successful traffic still renews passed evidence as usual.'));
    }
  }
});

test('textHot copy is display/statistics only and never claims due reviews are skipped', () => {
  const zh = locale('zh-CN', 'settings');
  const en = locale('en-US', 'settings');
  for (const text of [zh.probe.sections.mediaTextDesc, zh.probe.fields.textHotEnabled.help]) {
    assert.ok(text.includes('不再跳过到期复核'), 'zh hot-text copy must say due reviews are no longer skipped');
    assert.ok(text.includes('仅用于展示与观测') || text.includes('仅展示'), 'zh hot-text copy must say display-only');
    assert.equal(text.includes('跳过到期复验'), false);
    assert.equal(text.includes('暂缓定时复验'), false);
    assert.equal(text.includes('跳过到期复验'), false);
  }
  assert.ok(zh.probe.sections.mediaText.includes('仅展示'));
  for (const text of [en.probe.sections.mediaTextDesc, en.probe.fields.textHotEnabled.help]) {
    assert.ok(text.includes('display'), 'en hot-text copy must say display-only');
    assert.ok(text.includes('no longer skip due reviews') || text.includes('no longer skips due reviews') || text.includes('due reviews are no longer skipped'));
    assert.equal(text.includes('due revalidation is skipped'), false);
    assert.equal(text.includes('skip timed revalidation'), false);
  }
  assert.ok(en.probe.sections.mediaText.toLowerCase().includes('display'));

  const simulation = source('features/settings/probe-simulation.ts');
  assert.equal(simulation.includes('isTextHotByDraft'), false, 'textHot must not block the what-if projection');
  assert.equal(simulation.includes("policy.class === 'text'"), false, 'text targets are never policy-blocked by the draft');
  const ledgerModel = source('features/probe-ledger/probe-ledger-model.ts');
  assert.equal(ledgerModel.includes('policy-text-hot'), false, 'textHot must not produce a blocking ledger reason');
  assert.equal(ledgerModel.includes("case 'text_traffic_hot'"), false, 'stale text_traffic_hot is not a blocker');
  assert.match(ledgerModel, /target\.status !== 'failed' && target\.status !== 'retry'/, 'traffic delay only applies to failed/retry rows');
  assert.ok(
    ledgerModel.includes('trafficWindowFor(model, target.tokenId, target.model, target.protocol, at)'),
    'the traffic key must include the target call protocol',
  );
});

test('probeWorkspace traffic drawer and node legends carry the corrected failure-retry wording', () => {
  const zh = locale('zh-CN', 'probeWorkspace');
  const en = locale('en-US', 'probeWorkspace');
  assert.equal(zh.params.trafficTitle, '有流量时的失败检查重试延迟');
  for (const phrase of ['同一 Key、同一模型、同一种调用方式', '暂缓这条失败检查的重试', '不会跳过已通过记录的到期续期', '人工定向复测与首探']) {
    assert.ok(zh.params.trafficEffect.includes(phrase), `zh params.trafficEffect missing: ${phrase}`);
  }
  assert.ok(/retry delay/i.test(en.params.trafficTitle));
  for (const phrase of ['same Key, model and call protocol', 'this failed check waits before retrying', 'due renewals of passed records are never skipped', 'first probes are unaffected']) {
    assert.ok(en.params.trafficEffect.includes(phrase), `en params.trafficEffect missing: ${phrase}`);
  }
  for (const state of ['traffic', 'traffic_fresh']) {
    assert.ok(zh.canvas.state[state].label.includes('失败重试'), `zh canvas.state.${state}.label must not call it renewal`);
    assert.ok(zh.canvas.state[state].description.includes('不影响到期续期'));
    assert.ok(en.canvas.state[state].label.toLowerCase().includes('failed retry'));
    assert.ok(en.canvas.state[state].description.includes('due renewals'));
  }
  assert.equal(zh.canvas.state.waiting.description.includes('续期'), false, 'waiting legend must not say traffic renewed evidence');
  assert.equal(en.canvas.state.waiting.description.includes('renewed'), false);
  assert.ok(zh.canvas.state.policy_blocked.description.includes('热门文本仅展示、不再阻断'));
  assert.ok(en.canvas.state.policy_blocked.description.includes('hot text is display-only and no longer blocks'));
  for (const language of ['zh-CN', 'en-US'] as const) {
    const messages = locale(language, 'probeWorkspace');
    assert.ok(messages.params.rateEffect.includes('accountBudget.enabled=false'), `${language}: drawer rate card must mark the legacy fallback`);
    assert.ok(messages.params.siteEffect.includes('accountBudget.enabled=false'), `${language}: drawer site card must mark the legacy fallback`);
  }
});

test('probeLedger boundary, traffic window and reason copy no longer claim passed reviews are skipped', () => {
  const zh = locale('zh-CN', 'probeLedger');
  const en = locale('en-US', 'probeLedger');
  assert.equal(
    zh.inspector.boundaryActive,
    '真实流量只让同一条记录的失败重试暂缓 {{minutes}} 分钟；不影响其他调用方式，也不影响到期续期，人工复测不受影响。',
  );
  for (const phrase of [
    'only postpones retries of the same failed record by {{minutes}} min',
    'other call protocols are unaffected',
    'due renewals are unaffected',
    'manual retests are exempt',
  ]) {
    assert.ok(en.inspector.boundaryActive.includes(phrase), `en boundaryActive missing: ${phrase}`);
  }
  assert.ok(zh.inspector.boundaryFirst.includes('共用账号预算、同站点互借、账号退避与站点门'));
  assert.equal(zh.inspector.boundaryFirst.includes('不共享后续探测的账号退避'), false);
  assert.ok(en.inspector.boundaryFirst.includes('share the account budget, same-site lending, account backoff and site gate'));
  assert.equal(en.inspector.boundaryFirst.includes('does not share the follow-up account backoff'), false);

  assert.ok(zh.window.matchMode.includes('调用方式'));
  assert.ok(en.window.matchMode.includes('call protocol'));
  assert.ok(zh.window.offBody.includes('之前主动检查失败、正在等待再次尝试'));
  assert.ok(zh.window.offBody.includes('同一 Key、同一模型、同一种调用方式'));
  assert.ok(en.window.offBody.includes('earlier active check failed'));
  assert.ok(en.window.offBody.includes('same Key, model and call protocol'));
  assert.ok(zh.reason.traffic.title.includes('失败重试'));
  assert.ok(en.reason.traffic.title.toLowerCase().includes('failed retry'));
  assert.ok(zh.reason['traffic-upcoming'].title.includes('失败重试'));
  assert.ok(en.reason['traffic-upcoming'].title.toLowerCase().includes('failed retry'));
  assert.equal(zh.reason.traffic.titleReview, undefined);
  assert.equal(zh.reason['policy-text-hot'], undefined);
  assert.equal(en.reason['policy-text-hot'], undefined);
  assert.equal(zh.window.protocolMismatch, undefined);
  assert.equal(en.window.protocolSame, undefined);

  assert.ok(zh.reasons.text_traffic_hot.includes('仅展示'));
  assert.equal(zh.reasons.text_traffic_hot.includes('跳过'), false);
  assert.ok(en.reasons.text_traffic_hot.includes('display only'));
  assert.equal(en.reasons.text_traffic_hot.includes('skipped'), false);
  for (const language of ['zh-CN', 'en-US'] as const) {
    const messages = locale(language, 'probeLedger');
    const errors = locale(language, 'errors');
    const status = locale(language, 'status');
    for (const code of ['budget_account', 'budget_reserved', 'retry_paused']) {
      assert.equal(typeof messages.reasons[code], 'string', `${language}: probeLedger.reasons.${code}`);
      assert.ok(messages.reasons[code].trim().length > 0);
      assert.equal(typeof errors[code], 'string', `${language}: errors.${code}`);
      assert.ok(errors[code].trim().length > 0);
      assert.equal(typeof status.probeReason[code], 'string', `${language}: status.probeReason.${code}`);
      assert.ok(status.probeReason[code].trim().length > 0);
    }
  }
  assert.equal(/[\u3400-\u4dbf\u4e00-\u9fff]/.test(JSON.stringify(en.reasons)), false, 'en-US reasons must not contain CJK');

  const page = source('features/probe-ledger/ProbeLedgerPage.tsx');
  for (const code of ['budget_account', 'budget_reserved', 'retry_paused']) {
    assert.ok(page.includes(`${code}: 'reasons.${code}'`), `ledger decision reason mapping missing ${code}`);
  }
  assert.equal(page.includes('policy-text-hot'), false, 'stale hot-text reason removed from the ledger page tables');
});

test('v2 first probes share account backoff/site gate and firstSiteRate* is marked as legacy-only', () => {
  const zh = locale('zh-CN', 'probeLedger');
  const en = locale('en-US', 'probeLedger');
  assert.ok(zh.reason.backoff.detail.includes('含首探'), 'account backoff copy must include first probes');
  assert.ok(zh.reason.backoff.detail.includes('不写站点门'));
  assert.ok(en.reason.backoff.detail.includes('including first probes'));
  assert.ok(zh.reason.gate.detail.includes('不同账号'));
  assert.ok(en.reason.gate.detail.includes('2 different accounts'));
  assert.ok(zh.reason['first-backoff'].detail.includes('也会写账号退避并参与站点门判定'));
  assert.ok(en.reason['first-backoff'].detail.includes('write account backoff'));
  assert.ok(zh.reason['first-retry-ready'].detail.includes('账号退避'));
  assert.ok(en.reason['first-retry-ready'].detail.includes('account backoff'));
  for (const language of ['zh-CN', 'en-US'] as const) {
    const firstRate = locale(language, 'probeLedger').reason['first-rate'];
    assert.ok(firstRate.detailMinute.includes('accountBudget.enabled=false'), `${language}: first-rate minute copy must mark legacy-only`);
    assert.ok(firstRate.detailHour.includes('accountBudget.enabled=false'), `${language}: first-rate hour copy must mark legacy-only`);
  }
  assert.equal(zh.strip.firstRetry.includes('独立'), false, 'first retry no longer claims independence from shared gates');
  assert.ok(zh.causal.checkGate.includes('首探'));
  assert.ok(en.causal.checkGate.includes('shared by first'));
  const zhWs = locale('zh-CN', 'probeWorkspace');
  const enWs = locale('en-US', 'probeWorkspace');
  assert.ok(zhWs.canvas.state.site_gate.description.includes('多账号传输失败'));
  assert.ok(enWs.canvas.state.site_gate.description.includes('multiple accounts'));

  const model = source('features/probe-ledger/probe-ledger-model.ts');
  assert.ok(
    model.includes('model.settings?.accountBudget?.enabled === false'),
    'only an explicit accountBudget.enabled=false may activate firstSiteRate*',
  );
  assert.ok(model.includes('firstSharedGateReason(model, target, at)'), 'first whyOf must check shared backoff/gate');
  assert.ok(model.includes('const rate = firstLegacySiteRateReason(model, target);'));
});

test('autoRetryPaused rows get a paused reason (not ordinary backoff) and stagger offset is shown read-only in the inspector', () => {
  for (const language of ['zh-CN', 'en-US'] as const) {
    const messages = locale(language, 'probeLedger');
    for (const key of [
      'reason.retry-paused.title',
      'reason.retry-paused.detail',
      'causal.checkPaused',
      'causal.timePausedTitle',
      'causal.timePausedDesc',
      'rowNext.paused',
      'rowNext.pausedHint',
      'inspector.nextPaused',
      'inspector.labelAutoRetry',
      'inspector.autoRetryPaused',
      'inspector.labelStagger',
      'inspector.staggerValue',
    ]) {
      const value = key.split('.').reduce<any>((node, part) => node?.[part], messages);
      assert.equal(typeof value, 'string', `${language}: missing probeLedger.${key}`);
      assert.ok(value.trim().length > 0, `${language}: empty probeLedger.${key}`);
    }
    assert.ok(messages.reason['retry-paused'].title.toLowerCase().includes('paused') || messages.reason['retry-paused'].title.includes('暂停'));
    assert.ok(messages.inspector.autoRetryPaused.toLowerCase().includes('paused') || messages.inspector.autoRetryPaused.includes('暂停'));
  }
  assert.ok(locale('zh-CN', 'probeLedger').inspector.nextPaused.includes('人工'));
  assert.ok(locale('zh-CN', 'probeLedger').inspector.nextPaused.includes('真实成功'));
  assert.ok(locale('en-US', 'probeLedger').inspector.nextPaused.includes('manual'));
  assert.ok(locale('en-US', 'probeLedger').inspector.nextPaused.includes('real-success'));

  const page = source('features/probe-ledger/ProbeLedgerPage.tsx');
  assert.ok(page.includes("'retry-paused': 'reason.retry-paused.title'"));
  assert.ok(page.includes("'retry-paused': 'reason.retry-paused.detail'"));
  assert.ok(page.includes("t('rowNext.paused')"));
  assert.ok(page.includes("t('inspector.labelAutoRetry')"));
  assert.ok(page.includes("t('inspector.autoRetryPaused')"));
  assert.ok(page.includes("t('inspector.labelStagger')"));
  assert.ok(page.includes("t('inspector.staggerValue'"));
  assert.ok(page.includes("target.autoRetryPaused ?"));
  assert.ok(page.includes("target.staggerOffsetSeconds !== null ?"));

  const model = source('features/probe-ledger/probe-ledger-model.ts');
  assert.ok(model.includes('export function staggerEnabledFor(model: LedgerModel): boolean'));
  assert.ok(model.includes('if (staggerEnabledFor(model)) return false;'));
  assert.ok(model.includes('if (target.autoRetryPaused) return null;'), 'paused retries do not inherit the traffic window');
  assert.ok(model.includes("if (target.status !== 'passed' && target.autoRetryPaused)"));
  assert.ok(model.includes("code: 'retry-paused'"));

  for (const language of ['zh-CN', 'en-US'] as const) {
    const settings = locale(language, 'settings');
    assert.ok(
      settings.probe.simulation.active.notes.validity.includes('staggerEnabled=false'),
      `${language}: simulation validity note must say the near-expiry rule is legacy-only`,
    );
  }
});
