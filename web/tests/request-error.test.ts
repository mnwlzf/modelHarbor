import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  ERROR_DETAIL_SOURCES,
  attemptCardShowsErrorDetail,
  attemptIdentity,
  candidateIdentity,
  entityIdentity,
  errorDetailCopyText,
  errorDetailIsTruncated,
  errorDetailSource,
  errorDetailSourceLabel,
  errorDetailText,
  failedAttempts,
  formatIdentity,
  formatIdentityParts,
  formatIdentityPath,
  identityHasEvidence,
  isFailedAttempt,
  missingErrorDetailKind,
  requestLastAttempt,
  shouldShowErrorPanel,
  unlistedRequestErrorCode,
  type ErrorDetailSource,
  type IdentityTemplates,
} from '../src/features/requests/request-error.ts';

// FR-RT-047 / FR-UI-015: request-detail error panel, raw upstream error text and named
// upstream identities (site / account / upstream key names plus their numeric IDs).
const here = dirname(fileURLToPath(import.meta.url));
const webRoot = resolve(here, '..');
const srcRoot = join(webRoot, 'src');

function readTraffic(language: 'zh-CN' | 'en-US'): Record<string, any> {
  return JSON.parse(readFileSync(join(srcRoot, 'locales', language, 'traffic.json'), 'utf8'));
}

function identityTemplates(language: 'zh-CN' | 'en-US'): IdentityTemplates {
  const identity = readTraffic(language).requests.detail.identity;
  return {
    named: identity.named,
    site: identity.siteId,
    account: identity.accountId,
    token: identity.tokenId,
    missing: '—',
  };
}

function readSource(relative: string): string {
  return readFileSync(join(srcRoot, relative), 'utf8');
}

function stripComments(content: string): string {
  return content.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:])\/\/.*$/gm, '$1');
}

function flattenKeys(value: unknown, prefix = '', out = new Set<string>()): Set<string> {
  if (value && typeof value === 'object' && !Array.isArray(value)) {
    for (const [key, item] of Object.entries(value as Record<string, unknown>)) {
      flattenKeys(item, prefix ? `${prefix}.${key}` : key, out);
    }
  } else if (prefix) {
    out.add(prefix);
  }
  return out;
}

// ---------------------------------------------------------------------------
// Named upstream identity: real name + numeric ID, per-item ID fallback.
// ---------------------------------------------------------------------------

test('identity formatting shows the real name together with its numeric ID', () => {
  const zh = identityTemplates('zh-CN');
  const en = identityTemplates('en-US');

  assert.equal(formatIdentity(entityIdentity('site', '  主站  ', 12), zh), '主站 #12');
  assert.equal(formatIdentity(entityIdentity('account', '默认账号', 7), zh), '默认账号 #7');
  assert.equal(formatIdentity(entityIdentity('token', '主力 Key', 9), zh), '主力 Key #9');

  assert.equal(formatIdentity(entityIdentity('site', 'Main', 12), en), 'Main #12');
  assert.equal(formatIdentity(entityIdentity('account', 'Default', 7), en), 'Default #7');
  assert.equal(formatIdentity(entityIdentity('token', 'Primary', 9), en), 'Primary #9');
});

test('identity falls back to the ID-only label only when that name is missing', () => {
  const zh = identityTemplates('zh-CN');
  const en = identityTemplates('en-US');

  assert.equal(formatIdentity(entityIdentity('site', undefined, 12), zh), '站点 #12');
  assert.equal(formatIdentity(entityIdentity('account', '   ', 7), zh), '账号 #7');
  assert.equal(formatIdentity(entityIdentity('token', '', 9), zh), '上游 Key #9');
  assert.equal(formatIdentity(entityIdentity('site', undefined, 12), en), 'Site #12');
  assert.equal(formatIdentity(entityIdentity('token', undefined, 9), en), 'Upstream key #9');

  // No ID: keep the real name instead of printing "#null"; no name and no ID is "—".
  assert.equal(formatIdentity(entityIdentity('site', '主站', undefined), zh), '主站');
  assert.equal(formatIdentity(entityIdentity('site', '主站', 0), zh), '主站');
  assert.equal(formatIdentity(entityIdentity('site', undefined, 0), zh), '—');
  assert.equal(formatIdentity(entityIdentity('account', undefined, Number.NaN), zh), '—');
  assert.equal(formatIdentity(entityIdentity('account', undefined, -4), en), '—');
});

test('request log upstream column uses the last actual attempt, never a candidate', () => {
  const first = {
    tokenId: 1,
    data: {
      siteId: 1,
      siteName: '第一站点',
      accountId: 1,
      accountName: '第一账号',
      tokenName: '第一 Key',
    },
  };
  const last = {
    tokenId: 2,
    data: {
      siteId: 2,
      siteName: '最后站点',
      accountId: 2,
      accountName: '最后账号',
      tokenName: '最后 Key',
    },
  };
  const record = {
    data: {
      attempts: [first, last],
      decision: {
        candidates: [
          { tokenId: 3, siteName: '仅候选站点', accountName: '仅候选账号', tokenName: '仅候选 Key' },
        ],
      },
    },
  };
  const attempt = requestLastAttempt(record);
  assert.equal(attempt, last);
  assert.deepEqual(formatIdentityParts(attemptIdentity(attempt), identityTemplates('zh-CN')), {
    site: '最后站点 #2',
    account: '最后账号 #2',
    token: '最后 Key #2',
  });
  assert.equal(requestLastAttempt({ data: { attempts: [] } }), null);
  assert.equal(identityHasEvidence(attemptIdentity(attempt)), true);
  assert.equal(identityHasEvidence(attemptIdentity(null)), false);
});

test('candidate identity keeps each real name beside its own ID and falls back per item', () => {
  const zh = identityTemplates('zh-CN');
  const full = candidateIdentity({
    siteId: 1,
    siteName: '主站',
    accountId: 2,
    accountName: '账号甲',
    tokenId: 3,
    tokenName: 'Key甲',
  });
  assert.deepEqual(formatIdentityParts(full, zh), {
    site: '主站 #1',
    account: '账号甲 #2',
    token: 'Key甲 #3',
  });
  assert.equal(formatIdentityPath(full, zh), '主站 #1 · 账号甲 #2 · Key甲 #3');

  const fallback = candidateIdentity({
    siteId: 11,
    siteName: '',
    accountId: 22,
    accountName: '账号乙',
    tokenId: 33,
    tokenName: '   ',
  });
  assert.deepEqual(formatIdentityParts(fallback, zh), {
    site: '站点 #11',
    account: '账号乙 #22',
    token: '上游 Key #33',
  });

  // Account ID and upstream-key ID must never be swapped.
  const idsOnly = candidateIdentity({ siteId: 5, accountId: 6, tokenId: 7 });
  assert.deepEqual(formatIdentityParts(idsOnly, zh), {
    site: '站点 #5',
    account: '账号 #6',
    token: '上游 Key #7',
  });
  assert.equal(idsOnly.site.id, 5);
  assert.equal(idsOnly.account.id, 6);
  assert.equal(idsOnly.token.id, 7);
});

test('attempt identity reads the upstream-key ID from the attempt and names from attempt.data', () => {
  const zh = identityTemplates('zh-CN');
  const identity = attemptIdentity({
    tokenId: 8,
    status: 'failed',
    data: {
      siteId: 1,
      siteName: '主站',
      accountId: 2,
      accountName: '账号甲',
      tokenName: 'Key甲',
    },
  });
  assert.deepEqual(formatIdentityParts(identity, zh), {
    site: '主站 #1',
    account: '账号甲 #2',
    token: 'Key甲 #8',
  });

  // Without names, the upstream key falls back to its own attempt-level tokenId, not accountId.
  const fallback = attemptIdentity({ tokenId: 8, data: { siteId: 1, accountId: 2 } });
  assert.equal(formatIdentity(fallback.token, zh), '上游 Key #8');
  assert.equal(formatIdentity(fallback.account, zh), '账号 #2');
  assert.equal(formatIdentity(fallback.site, zh), '站点 #1');
  assert.equal(fallback.token.id, 8);
  assert.equal(fallback.account.id, 2);
});

// ---------------------------------------------------------------------------
// Failed-attempt selection and top error panel visibility.
// ---------------------------------------------------------------------------

test('failed attempts list non-successful attempts in order and never list succeeded ones', () => {
  const attempts = [
    { id: 1, sequence: 1, status: 'succeeded', data: {} },
    { id: 2, sequence: 2, status: 'failed', data: { errorCode: 'upstream_error' } },
    { id: 3, sequence: 3, status: 'outcome_unknown', data: {} },
    { id: 4, sequence: 4, status: 'cancelled', data: { errorCode: 'request_cancelled' } },
    { id: 5, sequence: 5, status: 'running', data: {} },
  ];
  assert.deepEqual(
    failedAttempts(attempts).map((attempt) => attempt.sequence),
    [2, 3, 4],
  );
  assert.equal(isFailedAttempt(attempts[0]), false);
  assert.equal(isFailedAttempt(attempts[1]), true);
  assert.equal(isFailedAttempt(attempts[2]), true);
  assert.equal(isFailedAttempt(attempts[3]), true);
  assert.equal(isFailedAttempt(attempts[4]), false);
  assert.deepEqual(failedAttempts(undefined), []);
  assert.deepEqual(failedAttempts([]), []);
});

test('a succeeded request never shows the top error panel, even after a switched-away failure', () => {
  const failedAttempt = {
    sequence: 1,
    status: 'failed',
    data: { errorCode: 'upstream_error', errorDetail: 'bad gateway' },
  };
  assert.equal(
    shouldShowErrorPanel({
      status: 'succeeded',
      attempts: [failedAttempt],
      data: { errorCode: 'upstream_error' },
    }),
    false,
  );
  assert.equal(shouldShowErrorPanel({ status: 'succeeded', attempts: [], data: {} }), false);
});

test('failed, unknown and cancelled requests show the top error panel without needing attempts', () => {
  for (const status of ['failed', 'outcome_unknown', 'cancelled']) {
    assert.equal(shouldShowErrorPanel({ status, attempts: [], data: {} }), true, status);
    assert.equal(shouldShowErrorPanel({ status, data: { attempts: [] } }), true, status);
  }
});

test('a running request only shows the panel when failure evidence was already recorded', () => {
  assert.equal(shouldShowErrorPanel({ status: 'running', attempts: [], data: {} }), false);
  assert.equal(
    shouldShowErrorPanel({
      status: 'running',
      attempts: [{ sequence: 1, status: 'failed', data: {} }],
      data: {},
    }),
    true,
  );
  assert.equal(
    shouldShowErrorPanel({ status: 'running', attempts: [], data: { errorCode: 'cancelled' } }),
    true,
  );
});

test('request-level error code is only surfaced when no failed attempt already lists it', () => {
  const record = { status: 'failed', data: { errorCode: 'upstream_timeout' } };
  assert.equal(unlistedRequestErrorCode(record, []), 'upstream_timeout');
  assert.equal(
    unlistedRequestErrorCode(record, [
      { sequence: 1, status: 'failed', data: { errorCode: 'upstream_timeout' } },
    ]),
    null,
  );
  assert.equal(
    unlistedRequestErrorCode(record, [
      { sequence: 1, status: 'failed', data: { errorCode: 'upstream_error' } },
    ]),
    'upstream_timeout',
  );
  assert.equal(unlistedRequestErrorCode({ status: 'failed', data: {} }, []), null);
});

test('raw error detail is shown once: top panel for failed requests, attempt card only when the panel is hidden', () => {
  const failed = { sequence: 1, status: 'failed', data: { errorDetail: 'raw' } };
  const succeeded = { sequence: 2, status: 'succeeded', data: {} };

  // Failed request: the top panel lists the failed attempt and its raw text, so the
  // attempt cards keep only the error code / identity and do not repeat up to 64 KiB.
  assert.equal(attemptCardShowsErrorDetail(true, failed), false);
  // Switched-away failure inside a succeeded request: the top panel is hidden, so the
  // failed attempt's card carries the raw text (including source, truncation and copy).
  assert.equal(attemptCardShowsErrorDetail(false, failed), true);
  assert.equal(attemptCardShowsErrorDetail(false, succeeded), false);
  // Cancelled / unknown attempts inside a hidden-panel request still surface their details.
  assert.equal(attemptCardShowsErrorDetail(false, { status: 'cancelled', data: {} }), true);
  assert.equal(attemptCardShowsErrorDetail(false, { status: 'outcome_unknown', data: {} }), true);
  assert.equal(attemptCardShowsErrorDetail(false, null), false);
});

// ---------------------------------------------------------------------------
// Raw error text: verbatim rendering, full copy, truncation and source mapping.
// ---------------------------------------------------------------------------

test('errorDetailText preserves the raw whitespace and multiline layout byte-for-byte', () => {
  const raw = '  {\n\t"error": {\n    "message": "upstream said no"\n  }\n}\n\n';
  assert.equal(errorDetailText({ errorDetail: raw }), raw);
  assert.equal(errorDetailText({ errorDetail: '<b>not html</b>\n  & more' }), '<b>not html</b>\n  & more');
  assert.equal(errorDetailText({ errorDetail: '' }), null);
  assert.equal(errorDetailText({ errorDetail: '  \n\t ' }), null);
  assert.equal(errorDetailText({}), null);
  assert.equal(errorDetailText(null), null);
});

test('errorDetailCopyText returns the complete stored raw text, never a preview', () => {
  const raw = `prefix\n${'x'.repeat(70_000)}\n\tsuffix  `;
  const data = { errorDetail: raw, errorDetailTruncated: true };
  assert.equal(errorDetailCopyText(data), raw);
  assert.equal(errorDetailCopyText(data)?.length, raw.length);
  assert.equal(errorDetailCopyText({}), null);
  assert.equal(errorDetailCopyText({ errorDetail: 'line 1\n  line 2' }), 'line 1\n  line 2');
});

test('only an explicit errorDetailTruncated=true marks the stored raw text as truncated', () => {
  assert.equal(errorDetailIsTruncated({ errorDetail: 'abc', errorDetailTruncated: true }), true);
  assert.equal(errorDetailIsTruncated({ errorDetail: 'abc', errorDetailTruncated: false }), false);
  assert.equal(errorDetailIsTruncated({ errorDetail: 'abc' }), false);
  assert.equal(errorDetailIsTruncated({ errorDetailTruncated: null }), false);
  assert.equal(errorDetailIsTruncated(null), false);
});

test('error detail sources map to labels and unknown or missing sources are never guessed', () => {
  const labels: Record<ErrorDetailSource, string> = {
    upstream_http_body: 'HTTP body',
    upstream_body_read_error: 'Body read error',
    upstream_stream_event: 'Stream event',
    transport_error: 'Transport error',
  };
  assert.deepEqual([...ERROR_DETAIL_SOURCES], [
    'upstream_http_body',
    'upstream_body_read_error',
    'upstream_stream_event',
    'transport_error',
  ]);
  for (const source of ERROR_DETAIL_SOURCES) {
    assert.equal(errorDetailSource(source), source);
    assert.equal(errorDetailSourceLabel(source, labels), labels[source]);
  }
  assert.equal(errorDetailSource(''), null);
  assert.equal(errorDetailSource('made_up'), null);
  assert.equal(errorDetailSource(undefined), null);
  assert.equal(errorDetailSourceLabel('made_up', labels), null);
  assert.equal(errorDetailSourceLabel(undefined, labels), null);
});

test('old records without captured raw text are never given a fabricated body', () => {
  const legacy = { errorCode: 'upstream_error' };
  assert.equal(errorDetailText(legacy), null);
  assert.equal(errorDetailCopyText(legacy), null);
  assert.equal(errorDetailIsTruncated(legacy), false);
  assert.equal(missingErrorDetailKind(legacy), 'not_captured');
  assert.equal(missingErrorDetailKind({ errorDetailSource: 'transport_error' }), 'not_captured');
  assert.equal(missingErrorDetailKind({}), 'not_captured');
  assert.equal(missingErrorDetailKind(null), 'not_captured');
});

test('an upstream HTTP body with no readable text is distinguished from an uncaptured legacy failure', () => {
  assert.equal(missingErrorDetailKind({ errorDetailSource: 'upstream_http_body' }), 'upstream_empty_body');
  assert.equal(
    missingErrorDetailKind({ errorDetailSource: 'upstream_http_body', errorDetail: '' }),
    'upstream_empty_body',
  );
  assert.equal(
    missingErrorDetailKind({ errorDetailSource: 'upstream_http_body', errorDetail: ' \n ' }),
    'upstream_empty_body',
  );
  // A readable raw body is rendered as-is, not classified as missing.
  assert.equal(
    errorDetailText({ errorDetailSource: 'upstream_http_body', errorDetail: '{"error":"bad"}' }),
    '{"error":"bad"}',
  );
});

// ---------------------------------------------------------------------------
// Static guards: localized keys in both languages, plain-text <pre>, named IDs.
// ---------------------------------------------------------------------------

test('traffic locale keeps all identity and error detail keys in both languages', () => {
  const zh = readTraffic('zh-CN');
  const en = readTraffic('en-US');
  const zhKeys = flattenKeys(zh.requests.detail);
  const enKeys = flattenKeys(en.requests.detail);
  assert.deepEqual([...zhKeys].sort(), [...enKeys].sort());

  const required = [
    'identity.named',
    'identity.siteId',
    'identity.accountId',
    'identity.tokenId',
    'error.title',
    'error.failedCount',
    'error.requestCode',
    'error.sourceLabel',
    'error.source.upstream_http_body',
    'error.source.upstream_body_read_error',
    'error.source.upstream_stream_event',
    'error.source.transport_error',
    'error.sourceUnknown',
    'error.copy',
    'error.copied',
    'error.copyFailed',
    'error.sensitive',
    'error.truncated',
    'error.rawLabel',
    'error.emptyUpstreamBody',
    'error.emptyUpstreamBodyHint',
    'error.missingDetail',
    'error.missingDetailHint',
    'error.noAttemptsTitle',
    'error.noAttemptsWithCodeHint',
    'error.noAttempts',
    'error.noFailedAttempts',
  ];
  for (const key of required) {
    assert.ok(zhKeys.has(key), `zh-CN missing requests.detail.${key}`);
    assert.ok(enKeys.has(key), `en-US missing requests.detail.${key}`);
  }

  // The raw diagnostic text is user-facing data; the other static copy stays localized.
  assert.equal(zh.requests.detail.error.title, '错误详情');
  assert.equal(en.requests.detail.error.title, 'Error details');
  assert.match(zh.requests.detail.error.sensitive, /管理员/);
  assert.match(zh.requests.detail.error.truncated, /不是完整/);
  assert.match(en.requests.detail.error.truncated, /not complete/i);
  assert.match(en.requests.detail.error.sensitive, /Admins only/i);

  // The localized source labels match the FR-UI-015 wording exactly.
  assert.deepEqual(zh.requests.detail.error.source, {
    upstream_http_body: '上游 HTTP 响应正文',
    upstream_body_read_error: '读取上游响应正文失败',
    upstream_stream_event: '上游流式事件原文',
    transport_error: '传输错误',
  });
  assert.equal(zh.requests.detail.error.sourceUnknown, '来源未记录');
});

test('candidate path and attempt identity labels are name+ID copy in both languages', () => {
  for (const language of ['zh-CN', 'en-US'] as const) {
    const detail = readTraffic(language).requests.detail;
    assert.equal(detail.candidate.pathValue, '{{site}} · {{account}} · {{token}}', language);
    assert.equal(/\{\{site\}\}/.test(detail.candidate.pathValue), true, language);
    assert.equal(/\{\{account\}\}/.test(detail.candidate.pathValue), true, language);
    assert.equal(/\{\{token\}\}/.test(detail.candidate.pathValue), true, language);
    // The old ID-only sentence (in either language) must not survive.
    assert.equal(/站点 #\{\{site\}\}|Site #\{\{site\}\}/.test(detail.candidate.pathValue), false);
    assert.equal(detail.attempt.siteId.includes(' ID'), false);
    assert.equal(detail.attempt.accountId.includes(' ID'), false);
    assert.equal(detail.attempt.tokenId.includes(' ID'), false);
    assert.equal(detail.attempt.siteId.length > 0, true);
  }
});

test('request detail places the error panel after the stream warning and before the summary', () => {
  const source = readSource('features/requests/RequestDetailDrawer.tsx');
  const warningIndex = source.indexOf('streamHttpWarning &&');
  const panelIndex = source.indexOf('<RequestErrorPanel');
  const summaryIndex = source.indexOf('className="mh-log-detail-summary"');
  assert.ok(warningIndex >= 0, 'stream warning marker not found');
  assert.ok(panelIndex >= 0, 'RequestErrorPanel not rendered');
  assert.ok(summaryIndex >= 0, 'summary marker not found');
  assert.ok(warningIndex < panelIndex, 'the error panel must come after the stream warning');
  assert.ok(panelIndex < summaryIndex, 'the error panel must come before the summary metrics');
  assert.match(source, /showErrorPanel\s*&&\s*\(/);
  assert.ok(source.includes('shouldShowErrorPanel(record)'));
});

test('request detail uses the name+ID helpers for candidates and attempts, not bare IDs', () => {
  const source = stripComments(readSource('features/requests/RequestDetailDrawer.tsx'));
  assert.ok(source.includes('candidateIdentity(candidate)'));
  assert.ok(source.includes('attemptIdentity(attempt)'));
  assert.ok(source.includes('formatIdentity(identity.site, identityTemplates)'));
  assert.ok(source.includes('formatIdentity(identity.account, identityTemplates)'));
  assert.ok(source.includes('formatIdentity(identity.token, identityTemplates)'));
  assert.equal(/site:\s*idText\(candidate\.siteId\)/.test(source), false);
  assert.equal(/account:\s*idText\(candidate\.accountId\)/.test(source), false);
  assert.equal(/token:\s*idText\(candidate\.tokenId\)/.test(source), false);
  assert.equal(/children:\s*idText\(attempt\.data\.siteId\)/.test(source), false);
  assert.equal(/children:\s*idText\(attempt\.data\.accountId\)/.test(source), false);
  assert.equal(/children:\s*idText\(attempt\.tokenId\)/.test(source), false);
});

test('switched-away failures inside a succeeded request keep their raw detail in the attempt card', () => {
  const source = stripComments(readSource('features/requests/RequestDetailDrawer.tsx'));
  assert.ok(source.includes('attemptCardShowsErrorDetail(showErrorPanel, attempt)'));
  assert.ok(source.includes('<RequestErrorDetail data={attempt.data} showMissing />'));
  // Failed requests show the raw text once in the top panel; no second raw-text condition
  // may re-render the same body inside their attempt cards.
  assert.equal(source.includes('errorDetailText(attempt.data)'), false);
});

test('attempt timeline uses AntD items children so every attempt card actually renders', () => {
  const source = stripComments(readSource('features/requests/RequestDetailDrawer.tsx'));
  const start = source.indexOf('<Timeline');
  assert.ok(start >= 0, 'attempt Timeline missing');
  const timelineEnd = source.indexOf('<details', start);
  assert.ok(timelineEnd > start, 'attempt Timeline end marker missing');
  const timeline = source.slice(start, timelineEnd);
  // AntD TimelineItemProps only reads `children`; `content` is silently ignored and would
  // drop all attempt cards, including raw detail for a switched-away failure.
  assert.match(timeline, /children:\s*\(/);
  assert.equal(/\bcontent:\s*\(/.test(timeline), false);
  assert.ok(timeline.includes('className="mh-log-attempt-card"'));
  assert.ok(timeline.includes('attemptCardShowsErrorDetail(showErrorPanel, attempt)'));
});

test('raw error text is rendered as escaped text in a pre element, never as HTML', () => {
  const detail = stripComments(readSource('features/requests/RequestErrorDetail.tsx'));
  assert.ok(detail.includes('<pre'));
  assert.ok(detail.includes('className="mh-log-error-pre"'));
  assert.match(detail, /\{\s*detail\s*\}/, 'raw text must be a React text child');
  assert.ok(detail.includes('errorDetailText(data)'));
  assert.ok(detail.includes('errorDetailCopyText(data)'));
  assert.ok(detail.includes('copyText(raw)'));
  assert.ok(detail.includes('errorDetailIsTruncated(data)'));
  assert.ok(detail.includes('missingErrorDetailKind(data)'));
  assert.ok(detail.includes('message.success('));
  assert.ok(detail.includes('message.error('));

  const panel = stripComments(readSource('features/requests/RequestErrorPanel.tsx'));
  assert.ok(panel.includes('<RequestErrorDetail'));
  assert.ok(panel.includes('failedAttempts(attempts)'));
  assert.ok(panel.includes('formatIdentityParts('));
  assert.ok(panel.includes('businessLabel(businessState)'));
  assert.ok(panel.includes('enumLabel('));

  for (const file of [
    'features/requests/request-error.ts',
    'features/requests/RequestDetailDrawer.tsx',
    'features/requests/RequestErrorPanel.tsx',
    'features/requests/RequestErrorDetail.tsx',
  ]) {
    const content = stripComments(readSource(file));
    assert.equal(content.includes('dangerouslySetInnerHTML'), false, `${file}: HTML injection is forbidden`);
    assert.equal(/[\u3400-\u4dbf\u4e00-\u9fff]/.test(content), false, `${file}: hardcoded CJK outside locales/comments`);
  }
});

test('the raw-error block always shows the sensitive notice, including no-detail states', () => {
  const detail = stripComments(readSource('features/requests/RequestErrorDetail.tsx'));
  // One render in the missing-text branch, one next to a captured raw body.
  assert.equal((detail.match(/requests\.detail\.error\.sensitive/g) ?? []).length, 2);
  assert.ok(detail.includes("requests.detail.error.sourceLabel"));
  assert.ok(detail.includes("requests.detail.error.sourceUnknown"));
  // The fixed notice text matches the spec wording in both languages.
  assert.equal(readTraffic('zh-CN').requests.detail.error.sensitive, '仅管理员可见，请勿公开粘贴');
  assert.equal(
    readTraffic('zh-CN').requests.detail.error.truncated,
    '原文过长，仅保留开头部分（最多 64 KiB），以下不是完整原文。',
  );
  assert.equal(readTraffic('zh-CN').requests.detail.error.emptyUpstreamBody, '上游未返回可读的错误正文。');
  assert.equal(
    readTraffic('zh-CN').requests.detail.error.missingDetail,
    '历史记录或网关本地失败未捕获错误原文。',
  );
});

test('error panel styles are dedicated, semantic-token based and responsive', () => {
  const css = readFileSync(join(srcRoot, 'styles.css'), 'utf8');
  for (const cls of [
    '.mh-log-error-panel',
    '.mh-log-error-head',
    '.mh-log-error-list',
    '.mh-log-error-item',
    '.mh-log-error-identity',
    '.mh-log-error-sensitive',
    '.mh-log-error-meta',
    '.mh-log-error-pre',
  ]) {
    assert.ok(css.includes(`${cls} {`), `styles.css missing ${cls}`);
  }
  const preRule = css.match(/\.mh-log-error-pre \{[\s\S]*?\n\}/)?.[0] ?? '';
  assert.ok(preRule.includes('white-space: pre-wrap'));
  assert.ok(preRule.includes('overflow-wrap: anywhere'));
  assert.ok(preRule.includes('overflow: auto'));
  assert.ok(/max-height:\s*\d/.test(preRule));
  assert.ok(preRule.includes('var(--mh-bg-sunken)'));
  assert.ok(preRule.includes('var(--mh-text)'));
  assert.ok(css.includes('var(--mh-status-error)'));
  assert.match(css, /@media \(max-width: 700px\)[\s\S]*?\.mh-log-error-pre\s*\{/);
});
