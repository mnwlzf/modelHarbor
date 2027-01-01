import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { ROUTE_KITS } from '../src/app/ui-kit.ts';
import { FLUSH_ROUTES, isFlushRoute } from '../src/app/page-layout.ts';
import {
  buildQqbotLLMModelsInput,
  buildQqbotSettingsInput,
  isExternalLLMBaseUrl,
  isHttpBaseUrl,
  isHttpsCallbackUrl,
  isUsableDownstreamKey,
  llmBaseUrlHost,
  mergeQqbotModelOptions,
  normalizeQqbotLLMKeySource,
  parseQqbotTab,
  platformLLMBaseUrl,
  QQBOT_LLM_HISTORY_DEFAULT,
  QQBOT_LLM_HISTORY_MAX,
  QQBOT_LLM_HISTORY_MIN,
  QQBOT_MESSAGE_MAX,
  QQBOT_TABS,
  qqbotSettingsDraft,
  qqbotSettingsHref,
} from '../src/features/qqbot/qqbot-model.ts';

// FR-QQ-001~011: the QQ bot platform page is a padded antd page with three
// operation tabs plus a link to the shared global robot settings. These static
// contracts pin the route/nav/API/i18n surface and the pure helpers that keep a
// blank AppSecret / LLM custom key out of the request body.
const here = dirname(fileURLToPath(import.meta.url));
const srcRoot = join(resolve(here, '..'), 'src');
const CJK = /[\u3400-\u4dbf\u4e00-\u9fff]/;

const FEATURE_FILES = [
  'features/qqbot/QqbotPage.tsx',
  'features/qqbot/QqbotSettingsTab.tsx',
  'features/qqbot/QqbotLLMSettings.tsx',
  'features/qqbot/QqbotTargetsTab.tsx',
  'features/qqbot/QqbotEventsTab.tsx',
  'features/qqbot/QqbotDeliveriesTab.tsx',
  'features/qqbot/QqbotTabHeader.tsx',
  'features/qqbot/qqbot-model.ts',
];

const QQ_BOT_ERROR_CODES = [
  'invalid_qqbot_settings',
  'qqbot_not_configured',
  'qqbot_credentials_invalid',
  'qqbot_upstream_unavailable',
  'invalid_qqbot_target',
  'qqbot_target_not_found',
  'qqbot_target_disabled',
  'invalid_qqbot_message',
  'qqbot_send_failed',
  'qqbot_send_unknown',
  'qqbot_callback_verification_failed',
  'qqbot_event_not_found',
  'invalid_qqbot_llm_settings',
  'qqbot_llm_not_configured',
  'qqbot_llm_credentials_invalid',
  'qqbot_llm_upstream_unavailable',
];

function source(relative: string): string {
  return readFileSync(join(srcRoot, relative), 'utf8');
}

function stripComments(content: string): string {
  return content.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:])\/\/.*$/gm, '$1');
}

function dictionary(language: string, namespace: string): Record<string, any> {
  return JSON.parse(readFileSync(join(srcRoot, 'locales', language, `${namespace}.json`), 'utf8'));
}

function leafKeys(value: any, prefix = '', out: string[] = []): string[] {
  if (value && typeof value === 'object' && !Array.isArray(value)) {
    for (const [key, item] of Object.entries(value)) {
      leafKeys(item, prefix ? `${prefix}.${key}` : key, out);
    }
  } else if (prefix) {
    out.push(prefix);
  }
  return out;
}

function leafValue(value: any, path: string): any {
  return path
    .split('.')
    .reduce((current, part) => (current == null ? undefined : current[part]), value);
}

function placeholders(text: string): string[] {
  return [...text.matchAll(/\{\{(\w+)\}\}/g)].map((match) => match[1]).sort();
}

test('the QQ bot route, lazy chunk, navigation group and antd kit entry are registered', () => {
  const routes = source('app/routes.ts');
  assert.ok(
    routes.includes("'/qqbot': () => import('@/features/qqbot/QqbotPage')"),
    'the route chunk table must lazy-load the QQ bot page',
  );

  const app = source('app/App.tsx');
  assert.ok(app.includes("const QqbotPage = lazy(routeChunks['/qqbot']);"));
  assert.ok(app.includes('<Route path="/qqbot" element={<QqbotPage />} />'));

  const entries = ROUTE_KITS.filter((entry) => entry.route === '/qqbot');
  assert.equal(entries.length, 1, 'ui-kit registers /qqbot exactly once');
  assert.equal(entries[0].file, 'features/qqbot/QqbotPage');
  assert.equal(entries[0].kit, 'antd');
  assert.ok(existsSync(join(srcRoot, 'features/qqbot/QqbotPage.tsx')));
  assert.equal(
    ROUTE_KITS.filter((entry) => entry.file === 'features/qqbot/QqbotPage').length,
    1,
    'no duplicate file registrations',
  );

  // It is a padded page, not a flush table route.
  assert.equal(FLUSH_ROUTES.includes('/qqbot'), false);
  assert.equal(isFlushRoute('/qqbot'), false);

  const shell = source('app/AppShell.tsx');
  assert.ok(shell.includes('RobotOutlined'), 'the menu icon uses RobotOutlined');
  assert.ok(shell.includes("'/qqbot': 'nav.qqbot'"), 'breadcrumb/page label is registered');
  assert.ok(shell.includes("t('nav.group.qqbot')"), 'the QQ bot group label is used');
  assert.ok(shell.includes("t('nav.qqbot')"), 'the QQ bot item label is used');
  assert.ok(shell.includes("key: '/qqbot'"), 'the QQ bot menu item points at /qqbot');

  const operations = shell.indexOf("t('nav.group.operations')");
  const qqbotGroup = shell.indexOf("t('nav.group.qqbot')");
  const settingsGroup = shell.indexOf("t('nav.group.settings')");
  assert.ok(
    operations > -1 && qqbotGroup > operations && settingsGroup > qqbotGroup,
    'QQ bot is its own first-level group between Operations and Settings',
  );

  const zh = dictionary('zh-CN', 'common');
  const en = dictionary('en-US', 'common');
  assert.equal(zh.nav.group.qqbot, 'QQ 机器人');
  assert.equal(zh.nav.qqbot, 'QQ 机器人');
  assert.equal(en.nav.group.qqbot, 'QQ bot');
  assert.equal(en.nav.qqbot, 'QQ bot');
});

test('the qqbot namespace ships identical keys and placeholders in both languages', () => {
  for (const language of ['zh-CN', 'en-US']) {
    assert.ok(existsSync(join(srcRoot, 'locales', language, 'qqbot.json')));
  }
  const zh = dictionary('zh-CN', 'qqbot');
  const en = dictionary('en-US', 'qqbot');
  const zhKeys = leafKeys(zh).sort();
  const enKeys = leafKeys(en).sort();
  assert.deepEqual(enKeys, zhKeys, 'zh-CN and en-US must ship the same qqbot keys');
  assert.ok(zhKeys.length > 80, 'the namespace covers all four tabs');

  for (const key of zhKeys) {
    const zhValue = leafValue(zh, key);
    const enValue = leafValue(en, key);
    assert.equal(typeof zhValue, 'string', `zh-CN qqbot:${key} must be a string`);
    assert.equal(typeof enValue, 'string', `en-US qqbot:${key} must be a string`);
    assert.ok(zhValue.trim().length > 0, `zh-CN qqbot:${key} is empty`);
    assert.ok(enValue.trim().length > 0, `en-US qqbot:${key} is empty`);
    assert.equal(CJK.test(enValue), false, `en-US qqbot:${key} contains CJK text`);
    assert.deepEqual(
      placeholders(enValue),
      placeholders(zhValue),
      `qqbot:${key} placeholders differ between languages`,
    );
  }
});

test('all new QQ bot error codes are localized in both languages', () => {
  for (const language of ['zh-CN', 'en-US']) {
    const errors = dictionary(language, 'errors');
    for (const code of QQ_BOT_ERROR_CODES) {
      assert.equal(typeof errors[code], 'string', `${language}/errors: missing ${code}`);
      assert.ok(errors[code].trim().length > 0, `${language}/errors: ${code} is empty`);
    }
  }
});

test('the QQ bot feature stays antd-only, localized and free of raw browser calls', () => {
  for (const relative of FEATURE_FILES) {
    const content = stripComments(source(relative));
    assert.equal(CJK.test(content), false, `${relative} hardcodes CJK text`);
    assert.equal(content.includes('@heroui/react'), false, `${relative} imports the second UI kit`);
    assert.equal(/\bfetch\s*\(/.test(content), false, `${relative} uses raw fetch`);
    assert.equal(/\bwindow\.(?:alert|confirm|prompt)\s*\(/.test(content), false, `${relative} uses browser dialogs`);
  }
  for (const relative of FEATURE_FILES.filter((file) => file.endsWith('.tsx'))) {
    const content = source(relative);
    assert.ok(/from 'antd'/.test(content), `${relative} should compose antd components`);
  }
  const page = source('features/qqbot/QqbotPage.tsx');
  assert.ok(page.includes("from 'antd'"));
  assert.equal(page.includes('FLUSH_ROUTES'), false);
});

test('blank AppSecret is omitted, non-blank secrets are trimmed and callback URLs require https', () => {
  const base = {
    enabled: true,
    appId: '  1024  ',
    appSecret: '',
    callbackUrl: ' https://bot.example.com/qqbot/callback ',
  };
  const blank = buildQqbotSettingsInput(base);
  assert.deepEqual(blank, {
    enabled: true,
    appId: '1024',
    callbackUrl: 'https://bot.example.com/qqbot/callback',
  });
  assert.equal('appSecret' in blank, false, 'a blank AppSecret must not be sent as an empty string');

  const whitespace = buildQqbotSettingsInput({ ...base, appSecret: '   \t  ' });
  assert.equal('appSecret' in whitespace, false, 'whitespace-only AppSecret is treated as blank');

  const saved = buildQqbotSettingsInput({ ...base, appSecret: '  s3cret  ' });
  assert.equal(saved.appSecret, 's3cret');
  assert.equal(saved.appId, '1024');
  assert.equal(saved.callbackUrl, 'https://bot.example.com/qqbot/callback');

  assert.equal(isHttpsCallbackUrl(''), true, 'an empty callback display URL is allowed');
  assert.equal(isHttpsCallbackUrl('   '), true);
  assert.equal(isHttpsCallbackUrl('https://bot.example.com'), true);
  assert.equal(isHttpsCallbackUrl('  https://bot.example.com/qqbot/callback  '), true);
  assert.equal(isHttpsCallbackUrl('http://bot.example.com/qqbot/callback'), false);
  assert.equal(isHttpsCallbackUrl('https://'), false);
  assert.equal(isHttpsCallbackUrl('https:///qqbot/callback'), false);
  assert.equal(isHttpsCallbackUrl('https://bot example.com/callback'), false);
  assert.equal(isHttpsCallbackUrl('javascript:alert(1)'), false);
});

test('tab parsing accepts the three operation tabs and falls back to targets', () => {
  assert.deepEqual([...QQBOT_TABS], ['targets', 'events', 'deliveries']);
  for (const tab of QQBOT_TABS) assert.equal(parseQqbotTab(tab), tab);
  for (const value of [null, undefined, '', 'mystery', 'SETTINGS', 'settings', 'target', 'events/1']) {
    assert.equal(parseQqbotTab(value), 'targets', `unexpected tab value ${String(value)}`);
  }
  assert.equal(QQBOT_MESSAGE_MAX, 2000);
  assert.equal(qqbotSettingsHref(), '/settings?tab=robot');
});

test('LLM settings drafts keep both secrets write-only and default the history window', () => {
  const saved = {
    enabled: true,
    appId: '1024',
    hasAppSecret: true,
    callbackUrl: '',
    updatedAt: '2027-01-01T00:00:00Z',
    llmEnabled: true,
    llmBaseUrl: 'https://llm.example.com/v1',
    llmKeySource: 'custom',
    llmDownstreamKeyId: 7,
    hasLLMApiKey: true,
    llmDefaultModel: 'm1',
    llmHistoryTurns: 4,
  };
  assert.deepEqual(qqbotSettingsDraft(saved), {
    enabled: true,
    appId: '1024',
    appSecret: '',
    callbackUrl: '',
    llmEnabled: true,
    llmBaseUrl: 'https://llm.example.com/v1',
    llmKeySource: 'custom',
    llmDownstreamKeyId: 7,
    llmApiKey: '',
    llmClearApiKey: false,
    llmDefaultModel: 'm1',
    llmHistoryTurns: 4,
  });
  assert.equal(QQBOT_LLM_HISTORY_DEFAULT, 6);
  assert.equal(QQBOT_LLM_HISTORY_MIN, 1);
  assert.equal(QQBOT_LLM_HISTORY_MAX, 20);
  assert.equal(qqbotSettingsDraft({ ...saved, llmHistoryTurns: 0 }).llmHistoryTurns, 6);
  assert.equal(qqbotSettingsDraft({ ...saved, llmHistoryTurns: 21 }).llmHistoryTurns, 6);
  assert.equal(qqbotSettingsDraft({ ...saved, llmHistoryTurns: 1 }).llmHistoryTurns, 1);
  assert.equal(qqbotSettingsDraft({ ...saved, llmHistoryTurns: 20 }).llmHistoryTurns, 20);
  assert.equal(qqbotSettingsDraft({ ...saved, llmKeySource: 'mystery' }).llmKeySource, 'downstream');
  assert.equal(qqbotSettingsDraft({ ...saved, llmDownstreamKeyId: 0 }).llmDownstreamKeyId, undefined);
  assert.equal(normalizeQqbotLLMKeySource('custom'), 'custom');
  assert.equal(normalizeQqbotLLMKeySource('downstream'), 'downstream');
  assert.equal(normalizeQqbotLLMKeySource('mystery'), 'downstream');
  assert.equal(normalizeQqbotLLMKeySource(null), 'downstream');

  const draft = qqbotSettingsDraft(saved);
  const input = buildQqbotSettingsInput({
    ...draft,
    llmBaseUrl: '  https://llm.example.com/v1  ',
    llmDefaultModel: '  m1  ',
    llmApiKey: '  sk-custom  ',
    llmKeySource: 'custom',
    llmDownstreamKeyId: 7,
    llmHistoryTurns: 4,
  });
  assert.deepEqual(input, {
    enabled: true,
    appId: '1024',
    callbackUrl: '',
    llmEnabled: true,
    llmBaseUrl: 'https://llm.example.com/v1',
    llmKeySource: 'custom',
    llmDownstreamKeyId: 7,
    llmDefaultModel: 'm1',
    llmHistoryTurns: 4,
    llmApiKey: 'sk-custom',
  });

  const kept = buildQqbotSettingsInput({ ...draft, llmApiKey: '   ' });
  assert.equal('llmApiKey' in kept, false, 'a blank LLM key must not overwrite the saved key');
  const clearedKey = buildQqbotSettingsInput({
    ...draft,
    llmApiKey: 'sk-ignored',
    llmClearApiKey: true,
  });
  assert.equal(
    clearedKey.llmApiKey,
    '',
    'an explicit clear sends the empty string so the server removes the saved key',
  );
  const cleared = buildQqbotSettingsInput({
    ...draft,
    llmKeySource: 'downstream',
    llmDownstreamKeyId: undefined,
  });
  assert.equal(cleared.llmDownstreamKeyId, 0, 'clearing the selector resets the saved key id');
  assert.equal(cleared.llmKeySource, 'downstream');

  const botOnly = buildQqbotSettingsInput({
    enabled: false,
    appId: ' 42 ',
    appSecret: '',
    callbackUrl: '',
  });
  assert.deepEqual(botOnly, { enabled: false, appId: '42', callbackUrl: '' });
});

test('model discovery sends the LLM draft and omits blank secrets and empty URLs', () => {
  assert.deepEqual(buildQqbotLLMModelsInput({}), { keySource: 'downstream' });
  assert.deepEqual(
    buildQqbotLLMModelsInput({
      baseUrl: '  https://llm.example.com/v1  ',
      keySource: 'custom',
      apiKey: '  sk-draft  ',
    }),
    {
      keySource: 'custom',
      baseUrl: 'https://llm.example.com/v1',
      apiKey: 'sk-draft',
    },
  );
  const downstream = buildQqbotLLMModelsInput({
    baseUrl: '   ',
    keySource: 'downstream',
    downstreamKeyId: 12,
    apiKey: '   ',
  });
  assert.deepEqual(downstream, { keySource: 'downstream', downstreamKeyId: 12 });
  assert.equal('apiKey' in downstream, false);
  assert.equal('baseUrl' in downstream, false, 'a blank base URL falls back to the saved one');
  assert.equal('downstreamKeyId' in buildQqbotLLMModelsInput({ downstreamKeyId: 0 }), false);
  assert.equal('apiKey' in buildQqbotLLMModelsInput({ keySource: 'custom', apiKey: '  ' }), false);
});

test('the platform base URL, HTTP validation, model options and key usability stay deterministic', () => {
  assert.equal(platformLLMBaseUrl('http://127.0.0.1:53741'), 'http://127.0.0.1:53741/v1');
  assert.equal(platformLLMBaseUrl('https://console.example.com/'), 'https://console.example.com/v1');
  assert.equal(platformLLMBaseUrl('  https://console.example.com//  '), 'https://console.example.com/v1');

  assert.equal(isHttpBaseUrl(''), true, 'a blank base URL is allowed while LLM replies are off');
  assert.equal(isHttpBaseUrl('   '), true);
  assert.equal(isHttpBaseUrl('https://api.example.com/v1'), true);
  assert.equal(isHttpBaseUrl('  http://127.0.0.1:8080/v1  '), true);
  assert.equal(isHttpBaseUrl('http://localhost:8080'), true);
  assert.equal(isHttpBaseUrl('ftp://api.example.com/v1'), false);
  assert.equal(isHttpBaseUrl('javascript:alert(1)'), false);
  assert.equal(isHttpBaseUrl('https://'), false);
  assert.equal(isHttpBaseUrl('/v1'), false);
  assert.equal(isHttpBaseUrl('api.example.com/v1'), false);
  // Same guards as the server normalize: no userinfo, query, fragment, whitespace,
  // control characters, malformed escapes or over-long URLs.
  assert.equal(isHttpBaseUrl('https://user:pass@api.example.com/v1'), false);
  assert.equal(isHttpBaseUrl('https://user@api.example.com/v1'), false);
  assert.equal(isHttpBaseUrl('https://@api.example.com/v1'), false);
  assert.equal(isHttpBaseUrl('https://api.example.com/v1?key=1'), false);
  assert.equal(isHttpBaseUrl('https://api.example.com/v1?'), false);
  assert.equal(isHttpBaseUrl('https://api.example.com/v1#frag'), false);
  assert.equal(isHttpBaseUrl('https://api.example.com/v1#'), false);
  assert.equal(isHttpBaseUrl('https://api.example.com/a b'), false);
  assert.equal(isHttpBaseUrl('https://api.example.com/v1\n'), false);
  assert.equal(isHttpBaseUrl('\thttps://api.example.com/v1'), false);
  assert.equal(isHttpBaseUrl('https://api.example.com/%zz'), false);
  assert.equal(isHttpBaseUrl('https://api.example.com/%FF'), true);
  assert.equal(isHttpBaseUrl(`https://api.example.com/${'a'.repeat(600)}`), false);
  assert.equal(isHttpBaseUrl(`https://api.example.com/${'a'.repeat(400)}`), true);

  assert.equal(llmBaseUrlHost('  https://api.example.com:8443/v1  '), 'api.example.com:8443');
  assert.equal(llmBaseUrlHost('http://127.0.0.1:53741/v1'), '127.0.0.1:53741');
  assert.equal(llmBaseUrlHost(''), null);
  assert.equal(llmBaseUrlHost('not a url'), null);
  assert.equal(isExternalLLMBaseUrl('http://127.0.0.1:53741/v1', '127.0.0.1:53741'), false);
  assert.equal(isExternalLLMBaseUrl('https://api.example.com/v1', '127.0.0.1:53741'), true);
  assert.equal(isExternalLLMBaseUrl('', '127.0.0.1:53741'), false);
  assert.equal(isExternalLLMBaseUrl('not a url', '127.0.0.1:53741'), false);

  assert.deepEqual(mergeQqbotModelOptions(['m2', ' m1 ', 'm2', ''], 'm1'), ['m1', 'm2']);
  assert.deepEqual(mergeQqbotModelOptions([], 'saved-model'), ['saved-model']);
  assert.deepEqual(mergeQqbotModelOptions([], ''), []);
  assert.deepEqual(mergeQqbotModelOptions(['m1'], null), ['m1']);

  const now = Date.parse('2027-01-01T00:00:00Z');
  assert.equal(isUsableDownstreamKey({ enabled: true, revoked: false }, now), true);
  assert.equal(isUsableDownstreamKey({ enabled: false, revoked: false }, now), false);
  assert.equal(isUsableDownstreamKey({ enabled: true, revoked: true }, now), false);
  assert.equal(
    isUsableDownstreamKey({ enabled: true, revoked: false, expiresAt: '2026-12-31T23:59:59Z' }, now),
    false,
  );
  assert.equal(
    isUsableDownstreamKey({ enabled: true, revoked: false, expiresAt: '2027-01-02T00:00:00Z' }, now),
    true,
  );
});

test('the page owns three URL-backed tabs and links credentials to global settings', () => {
  const page = source('features/qqbot/QqbotPage.tsx');
  for (const token of [
    "const TAB_PARAM = 'tab';",
    'parseQqbotTab(searchParams.get(TAB_PARAM))',
    'next.set(TAB_PARAM, parseQqbotTab(key))',
    '<Tabs',
    'activeKey={activeTab}',
    'onChange={changeTab}',
    "key: 'targets'",
    "key: 'events'",
    "key: 'deliveries'",
    'qqbotSettingsHref()',
    'navigate(qqbotSettingsHref())',
    'page.settingsAction',
    '<QqbotTargetsTab />',
    '<QqbotEventsTab />',
    '<QqbotDeliveriesTab />',
    'useRuntime()',
    'useQuery',
    'api.qqbotOverview',
    "queryKey: ['qqbot', 'overview']",
    'formatShortTime(lastEventAt, locale, timeZone)',
    'formatDateTime(lastEventAt, locale, timeZone)',
    'formatNumber(value, locale)',
    'DASH',
    '<Alert',
    'overviewQuery.isError',
    'overviewQuery.refetch()',
    'RobotOutlined',
  ]) {
    assert.ok(page.includes(token), `QqbotPage missing ${token}`);
  }
});

test('the settings tab handles write-only credentials, callback status and verification', () => {
  const settings = source('features/qqbot/QqbotSettingsTab.tsx');
  for (const token of [
    'Input.Password',
    'api.qqbotSettings',
    'api.updateQqbotSettings',
    'api.verifyQqbot',
    'buildQqbotSettingsInput(draft)',
    'appSecretSavedPlaceholder',
    'hasAppSecret',
    'callbackListenerEnabled',
    'callbackPath',
    'callbackUrlInvalid',
    'isHttpsCallbackUrl',
    'settings.verifySuccess',
    'settings.verifyRejected',
    'settings.verifyFailed',
    'verify.mutate()',
    'App.useApp()',
    'message.success',
    "invalidateQueries({ queryKey: ['qqbot', 'settings'] })",
    "invalidateQueries({ queryKey: ['qqbot', 'overview'] })",
    '<Skeleton',
    '<Alert',
    '<Empty',
    '<Descriptions',
    '<Switch',
  ]) {
    assert.ok(settings.includes(token), `QqbotSettingsTab missing ${token}`);
  }
});

test('the settings tab embeds the LLM section and saves it with the bot settings', () => {
  const settings = source('features/qqbot/QqbotSettingsTab.tsx');
  for (const token of [
    "import { QqbotLLMSettings } from './QqbotLLMSettings';",
    '<QqbotLLMSettings form={form} settings={settings} />',
    'form.setFieldsValue(qqbotSettingsDraft(settings))',
    'form.setFieldsValue(qqbotSettingsDraft(data))',
    'queryClient.setQueryData([\'qqbot\', \'settings\'], data)',
    'QQBOT_LLM_HISTORY_DEFAULT',
    "llmKeySource: 'downstream'",
    'llmHistoryTurns: QQBOT_LLM_HISTORY_DEFAULT',
    "llmEnabled: false",
    "llmApiKey: ''",
    'llmClearApiKey: false',
    'llm.hasApiKey',
    'llm.hasApiKeyYes',
    'llm.hasApiKeyNo',
    'hasLLMApiKey',
  ]) {
    assert.ok(settings.includes(token), `QqbotSettingsTab missing ${token}`);
  }
  // The LLM section lives inside the same Form and before the shared save button.
  assert.ok(
    settings.indexOf('<QqbotLLMSettings') < settings.indexOf("t('common:action.save')"),
    'the LLM section must be inside the settings form before the save button',
  );
});

test('the LLM section exposes every field, key source, model discovery and write-only handling', () => {
  const llm = source('features/qqbot/QqbotLLMSettings.tsx');
  for (const token of [
    'Form.useWatch',
    'api.listKeys',
    "queryKey: ['keys', 'list']",
    'api.qqbotLLMModels(input)',
    'buildQqbotLLMModelsInput',
    'apiKey: values.llmApiKey',
    'Input.Password',
    '<Checkbox',
    'InputNumber',
    'Radio.Group',
    '<Switch',
    '<Select',
    '<Alert',
    'errorText(error)',
    'errorText(keysQuery.error)',
    'name="llmEnabled"',
    'name="llmBaseUrl"',
    'name="llmKeySource"',
    'name="llmDownstreamKeyId"',
    'name="llmApiKey"',
    'name="llmClearApiKey"',
    'name="llmDefaultModel"',
    'name="llmHistoryTurns"',
    'settings.hasLLMApiKey',
    'llm.apiKeySavedPlaceholder',
    'llm.apiKeyPlaceholder',
    'llm.apiKeyRequired',
    'llm.clearApiKey',
    'llm.clearApiKeyHelp',
    'llm.clearApiKeyDisabledHelp',
    'disabled={clearApiKey}',
    'llm.downstreamKeyRequired',
    'llm.defaultModelRequired',
    'llm.baseUrlRequired',
    'llm.baseUrlInvalid',
    'llm.historyTurnsRequired',
    'llm.fetchModels',
    'llm.modelsLoaded',
    'llm.modelsEmpty',
    'llm.modelsFailed',
    'llm.fillPlatform',
    'llm.downstreamKeyFallback',
    'llm.downstreamKeyUnavailable',
    'llm.downstreamKeyMissing',
    'llm.downstreamKeysFailed',
    'normalizeQqbotLLMKeySource',
    'isExternalLLMBaseUrl',
    'isUsableDownstreamKey',
    'mergeQqbotModelOptions',
    'platformLLMBaseUrl(window.location.origin)',
    'window.location.origin',
    'window.location.host',
    "keySource === 'downstream' && isExternalLLMBaseUrl(baseUrl, window.location.host)",
    "llmBaseUrlHost(baseUrl) ?? ''",
    'llm.externalBaseUrlTitle',
    'llm.externalBaseUrlDescription',
    'min={QQBOT_LLM_HISTORY_MIN}',
    'max={QQBOT_LLM_HISTORY_MAX}',
    'precision={0}',
    'QQBOT_LLM_HISTORY_DEFAULT',
    'setModelsResult(null)',
    'onClick={runFetchModels}',
    'onClick={fillPlatformBaseUrl}',
  ]) {
    assert.ok(llm.includes(token), `QqbotLLMSettings missing ${token}`);
  }

  const form = source('features/qqbot/QqbotSettingsTab.tsx');
  assert.ok(
    form.indexOf('<QqbotLLMSettings') < form.indexOf("t('common:action.save')"),
    'the LLM section sits inside the shared settings form',
  );
  assert.ok(
    form.includes("llmDownstreamKeyId: undefined"),
    'the form starts without a selected downstream key',
  );
});

test('the targets tab supports create, edit, delete confirmation, copy and manual send outcomes', () => {
  const targets = source('features/qqbot/QqbotTargetsTab.tsx');
  for (const token of [
    'api.qqbotTargets',
    'api.createQqbotTarget',
    'api.updateQqbotTarget',
    'api.deleteQqbotTarget',
    'api.sendQqbotMessage({ targetId: target.id, content: text })',
    'copyText',
    'modal.confirm',
    'QQBOT_MESSAGE_MAX',
    'Input.TextArea',
    'showCount',
    'maxLength={QQBOT_MESSAGE_MAX}',
    'targets.sendRemaining',
    "data.delivery.status === 'sent'",
    'DELIVERY_STATUS_KEYS',
    'sendFailedHint',
    'sendUnknownHint',
    'TargetEditorModal',
    'SendMessageModal',
    '<Table',
    'useQuery',
    'useMutation',
    '<Skeleton',
    '<Alert',
    '<Empty',
    'App.useApp()',
    "invalidateQueries({ queryKey: ['qqbot', 'deliveries'] })",
    "invalidateQueries({ queryKey: ['qqbot', 'overview'] })",
  ]) {
    assert.ok(targets.includes(token), `QqbotTargetsTab missing ${token}`);
  }
});

test('the events tab lists events, opens the detail modal and renders the raw payload read-only', () => {
  const events = source('features/qqbot/QqbotEventsTab.tsx');
  for (const token of [
    'api.qqbotEvents(QQBOT_EVENTS_LIMIT)',
    'api.qqbotEvent(detailId as number)',
    "queryKey: ['qqbot', 'event', detailId]",
    'eventsQuery.refetch()',
    'detailQuery.refetch()',
    'onRow',
    'setDetailId(event.id)',
    '<pre',
    'JSON.stringify(event.payload, null, 2)',
    'events.noPayload',
    'events.detailLoadFailed',
    'DASH',
    'formatDateTime',
    '<Skeleton',
    '<Alert',
    '<Empty',
    '<Modal',
  ]) {
    assert.ok(events.includes(token), `QqbotEventsTab missing ${token}`);
  }
});

test('the deliveries tab tags every status and localizes errors through stable codes', () => {
  const deliveries = source('features/qqbot/QqbotDeliveriesTab.tsx');
  for (const token of [
    'api.qqbotDeliveries(QQBOT_DELIVERIES_LIMIT)',
    "queryKey: ['qqbot', 'deliveries', QQBOT_DELIVERIES_LIMIT]",
    'deliveriesQuery.refetch()',
    'codeText(delivery.errorCode)',
    'errorText(deliveriesQuery.error)',
    'delivery.upstreamCode',
    'DELIVERY_STATUS_KEYS',
    'DELIVERY_STATUS_COLORS',
    '<Tag',
    'formatDateTime',
    'DASH',
    '<Skeleton',
    '<Alert',
    '<Empty',
  ]) {
    assert.ok(deliveries.includes(token), `QqbotDeliveriesTab missing ${token}`);
  }
  // Raw server prose must never be the final error copy.
  assert.equal(deliveries.includes('delivery.errorMessage'), false);
});

test('the API client exposes every locked QQ bot admin endpoint with the right verb', () => {
  const endpoints = source('api/endpoints.ts');
  for (const token of [
    'qqbotOverview: () => get<QQBotOverview>(`${ADMIN}/qqbot/overview`)',
    'qqbotSettings: () => get<QQBotSettings>(`${ADMIN}/qqbot/settings`)',
    'put<QQBotSettings>(`${ADMIN}/qqbot/settings`, input)',
    'verifyQqbot: () => post<QQBotVerifyResult>(`${ADMIN}/qqbot/verify`)',
    'qqbotLLMModels: (input: QQBotLLMModelsInput) =>',
    'post<QQBotLLMModelsResponse>(`${ADMIN}/qqbot/llm/models`, input)',
    'qqbotTargets: () => get<QQBotTargetListResponse>(`${ADMIN}/qqbot/targets`)',
    'post<{ target: QQBotTarget }>(`${ADMIN}/qqbot/targets`, input)',
    'patch<{ target: QQBotTarget }>(`${ADMIN}/qqbot/targets/${id}`, input)',
    'del<{ deleted: boolean }>(`${ADMIN}/qqbot/targets/${id}`)',
    'post<{ delivery: QQBotDelivery }>(`${ADMIN}/qqbot/send`, input)',
    'get<QQBotEventListResponse>(withQuery(`${ADMIN}/qqbot/events`, { limit }))',
    'get<QQBotEventDetailResponse>(`${ADMIN}/qqbot/events/${encodeURIComponent(String(id))}`)',
    'get<QQBotDeliveryListResponse>(withQuery(`${ADMIN}/qqbot/deliveries`, { limit }))',
    'qqbotEvents: (limit = 100) =>',
    'qqbotDeliveries: (limit = 100) =>',
    'sendQqbotMessage: (input: { targetId: number; content: string }) =>',
  ]) {
    assert.ok(endpoints.includes(token), `api/endpoints.ts missing ${token}`);
  }

  const types = source('api/types.ts');
  for (const token of [
    'export interface QQBotOverview',
    'export type QQBotLLMKeySource',
    'export interface QQBotLLMModelsInput',
    'export interface QQBotLLMModelsResponse',
    'export interface QQBotSettings {',
    'export interface QQBotSettingsInput',
    'export interface QQBotTarget {',
    'export interface QQBotDelivery {',
    'export interface QQBotEvent {',
    'callbackListenerEnabled: boolean',
    'targetCount: number',
    'failedDeliveryCount: number',
    'unknownDeliveryCount: number',
    'errorCode?: string',
    'upstreamCode?: string',
    'payload?: unknown',
    'status: \'sent\' | \'failed\' | \'unknown\'',
    'llmEnabled: boolean',
    'llmBaseUrl: string',
    'llmKeySource: QQBotLLMKeySource',
    'llmDownstreamKeyId: number',
    'hasLLMApiKey: boolean',
    'llmDefaultModel: string',
    'llmHistoryTurns: number',
    'llmApiKey?: string',
    'llmHistoryTurns?: number',
    'models: string[]',
    'total: number',
  ]) {
    assert.ok(types.includes(token), `api/types.ts missing ${token}`);
  }
  // The settings response must never expose a saved secret.
  const settingsBlock = types.slice(
    types.indexOf('export interface QQBotSettings {'),
    types.indexOf('export interface QQBotSettingsInput'),
  );
  assert.equal(settingsBlock.includes('appSecret'), false, 'QQBotSettings must not return appSecret');
  assert.equal(
    settingsBlock.includes('llmApiKey'),
    false,
    'QQBotSettings must not return the custom LLM key; only hasLLMApiKey',
  );
  assert.ok(
    settingsBlock.includes('hasLLMApiKey: boolean'),
    'QQBotSettings reports only whether a custom LLM key is saved',
  );
});

test('manual QQ send explains Markdown input in both languages', () => {
  const targets = source('features/qqbot/QqbotTargetsTab.tsx');
  assert.ok(targets.includes("targets.sendFormatHint"));
  assert.ok(targets.includes('Input.TextArea'));
  for (const language of ['zh-CN', 'en-US']) {
    const dict = dictionary(language, 'qqbot');
    assert.match(dict.targets.sendContent, /Markdown/i);
    assert.match(dict.targets.sendPlaceholder, /Markdown/i);
    assert.ok(dict.targets.sendFormatHint.trim().length > 0);
  }
});
