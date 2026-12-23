import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { requestModelView } from '../src/features/requests/request-model.ts';

// FR-POOL-040: dual-name visibility in the request detail drawer. `data.model` stays the
// routed target; new rows also record `requestedModel` and, only when an explicit key
// mapping was hit, `appliedModelMapping`. The request list API/columns are not changed.
const here = dirname(fileURLToPath(import.meta.url));
const srcRoot = join(resolve(here, '..'), 'src');

function read(relative: string): string {
  return readFileSync(join(srcRoot, relative), 'utf8');
}

function stripComments(content: string): string {
  return content.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:])\/\/.*$/gm, '$1');
}

function locale(language: string, namespace: string): any {
  return JSON.parse(readFileSync(join(srcRoot, 'locales', language, `${namespace}.json`), 'utf8'));
}

const APPLIED = {
  id: 9,
  sourceModel: 'gpt-6.2-sol',
  targetModel: 'gpt-6.3-astra',
  updatedAt: '2026-12-23T05:00:00Z',
};

test('passthrough and legacy rows keep the single model row', () => {
  const passthrough = requestModelView({ model: 'gpt-6.2-sol', requestedModel: 'gpt-6.2-sol' });
  assert.equal(passthrough.showDual, false);
  assert.equal(passthrough.requested, 'gpt-6.2-sol');
  assert.equal(passthrough.routed, 'gpt-6.2-sol');
  assert.equal(passthrough.applied, null);

  const legacy = requestModelView({ model: 'gpt-6.2-sol' });
  assert.equal(legacy.showDual, false);
  assert.equal(legacy.requested, null);
  assert.equal(legacy.routed, 'gpt-6.2-sol');

  const empty = requestModelView({});
  assert.equal(empty.showDual, false);
  assert.equal(empty.requested, null);
  assert.equal(empty.routed, null);

  // The backend stores normalized lowercase names; trimming keeps a stray space from
  // creating a fake "requested !== routed" pair.
  const whitespace = requestModelView({ model: 'gpt-6.2-sol', requestedModel: ' gpt-6.2-sol ' });
  assert.equal(whitespace.showDual, false);
});

test('a mapped request shows requested name, routed target and the matched mapping snapshot', () => {
  const view = requestModelView({
    model: 'gpt-6.3-astra',
    requestedModel: 'gpt-6.2-sol',
    appliedModelMapping: APPLIED,
  });
  assert.equal(view.showDual, true);
  assert.equal(view.requested, 'gpt-6.2-sol');
  assert.equal(view.routed, 'gpt-6.3-astra');
  assert.deepEqual(view.applied, APPLIED);
});

test('a differing requested name is shown even without a mapping snapshot', () => {
  // e.g. a rule that was later deleted, or a legacy row with only the normalized request
  // name recorded: still show both names instead of hiding the requested one.
  const view = requestModelView({ model: 'gpt-6.3-astra', requestedModel: 'gpt-6.2-sol' });
  assert.equal(view.showDual, true);
  assert.equal(view.requested, 'gpt-6.2-sol');
  assert.equal(view.routed, 'gpt-6.3-astra');
  assert.equal(view.applied, null);

  // An applied snapshot always wins, even when requestedModel is absent.
  const snapshotOnly = requestModelView({ model: 'gpt-6.3-astra', appliedModelMapping: APPLIED });
  assert.equal(snapshotOnly.showDual, true);
  assert.equal(snapshotOnly.requested, null);
  assert.equal(snapshotOnly.applied?.id, 9);
});

test('types declare requestedModel and the optional applied mapping snapshot only on the detail data', () => {
  const types = read('api/types.ts');
  const mapping = types.match(/export interface AppliedModelMapping \{[\s\S]*?\n\}/)?.[0] ?? '';
  assert.ok(mapping, 'AppliedModelMapping type missing');
  for (const field of ['id: number;', 'sourceModel: string;', 'targetModel: string;', 'updatedAt?: string;']) {
    assert.ok(mapping.includes(field), `AppliedModelMapping missing ${field}`);
  }
  const data = types.match(/export interface RequestData \{[\s\S]*?\n\}/)?.[0] ?? '';
  assert.ok(data, 'RequestData type missing');
  assert.ok(data.includes('model?: string;'), 'data.model remains the routed target');
  assert.ok(data.includes('requestedModel?: string;'));
  assert.ok(data.includes('appliedModelMapping?: AppliedModelMapping;'));
  assert.equal(/requestedModel[^;]*;/.test(types.slice(types.indexOf('export interface RequestListResponse'))), false);
});

test('only the request detail drawer renders dual names; the list API and list page are untouched', () => {
  const drawer = stripComments(read('features/requests/RequestDetailDrawer.tsx'));
  assert.ok(drawer.includes('requestModelView(data)'));
  assert.ok(drawer.includes('modelView.showDual'));
  assert.ok(drawer.includes('...modelOverviewItems'));
  assert.ok(drawer.includes("t('requests.detail.requestedModel')"));
  assert.ok(drawer.includes("t('requests.detail.routedModel')"));
  assert.ok(drawer.includes("t('requests.detail.appliedModelMapping')"));
  assert.ok(drawer.includes("t('requests.detail.appliedMappingHint')"));
  assert.ok(drawer.includes("t('requests.detail.appliedMappingAt'"));
  assert.ok(drawer.includes('${appliedMapping.sourceModel} → ${appliedMapping.targetModel}'));
  assert.ok(drawer.includes('appliedMapping.id'));
  assert.ok(drawer.includes('timeText(appliedMapping.updatedAt)'));
  // Ordinary rows still use the original "model" label.
  assert.ok(drawer.includes("label: t('common:field.model'), children: data.model || DASH"));
  // The overview must stay the only new rendering: candidates, attempts, usage untouched.
  assert.ok(drawer.includes('attemptIdentity(attempt)'));
  assert.ok(drawer.includes('candidateIdentity(candidate)'));
  assert.equal(/dangerouslySetInnerHTML/.test(drawer), false);
  assert.equal(/[\u3400-\u4dbf\u4e00-\u9fff]/.test(drawer), false, 'drawer must not hardcode CJK');

  // The model view helper is pure; nothing else in the requests feature reads the fields.
  const listPage = stripComments(read('features/requests/RequestsPage.tsx'));
  assert.equal(listPage.includes('requestedModel'), false, 'request list must not change for this');
  assert.equal(listPage.includes('appliedModelMapping'), false, 'request list must not change for this');

  const endpoints = stripComments(read('api/endpoints.ts'));
  assert.ok(endpoints.includes('listRequests: (filters: RequestFilters = {}) =>'));
  assert.ok(endpoints.includes('get<RequestListResponse>(withQuery(`${ADMIN}/requests`, filters))'));
  assert.ok(endpoints.includes('requestDetail: (id: number) => get<RequestRecord>(`${ADMIN}/requests/${id}`)'));
});

test('dual-name copy exists in both languages with the shared time placeholder', () => {
  for (const language of ['zh-CN', 'en-US']) {
    const detail = locale(language, 'traffic').requests.detail;
    for (const key of [
      'requestedModel',
      'routedModel',
      'appliedModelMapping',
      'appliedMappingHint',
      'appliedMappingAt',
    ]) {
      assert.equal(typeof detail[key], 'string', `${language}: traffic.requests.detail.${key}`);
      assert.ok(detail[key].trim().length > 0, `${language}: empty traffic.requests.detail.${key}`);
    }
    assert.match(detail.appliedMappingAt, /\{\{time\}\}/, `${language}: appliedMappingAt must interpolate time`);
  }
  assert.equal(locale('zh-CN', 'traffic').requests.detail.requestedModel, '原请求名');
  assert.equal(locale('zh-CN', 'traffic').requests.detail.routedModel, '实际路由目标');
  assert.equal(locale('zh-CN', 'traffic').requests.detail.appliedModelMapping, '命中 Key 映射');
});
