import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

// FR-DK-038 / FR-UI-041 / FR-BILL-049: inversion protection UI and API contract.
const here = dirname(fileURLToPath(import.meta.url));
const webRoot = resolve(here, '..');
const srcRoot = join(webRoot, 'src');
const read = (relative: string) => readFileSync(join(webRoot, relative), 'utf8');
const languages = ['zh-CN', 'en-US'];

function dictionary(language: string, namespace: string): Record<string, any> {
  return JSON.parse(readFileSync(join(srcRoot, 'locales', language, `${namespace}.json`), 'utf8'));
}

test('key strategy types and endpoints expose server-managed inversion blocks and manual actions', () => {
  const types = read('src/api/types.ts');
  assert.match(types, /export interface InversionBlock \{[\s\S]*tokenId: number;[\s\S]*until: string;/);
  assert.match(types, /inversionBlocks\?: InversionBlock\[\];/);
  assert.match(types, /blockedModels\?: string\[\];/);
  const endpoints = read('src/api/endpoints.ts');
  assert.match(endpoints, /disableKeyInversionBlock: \(id: number, input: \{ tokenId: number; model: string \}\)/);
  assert.match(endpoints, /inversion-blocks\/disable/);
  assert.match(endpoints, /releaseKeyInversionBlock: \(id: number, input: \{ tokenId: number; model: string \}\)/);
  assert.match(endpoints, /inversion-blocks\/release/);
});

test('key editor preview carries the existing key id but never submits server-managed blocks', () => {
  const helpers = read('src/features/keys/helpers.ts');
  const preview = helpers.slice(helpers.indexOf('export function previewDraft'), helpers.indexOf('FR-DK-033 / FR-UI-007'));
  assert.match(preview, /draft\.id = policy\.id/);
  assert.doesNotMatch(preview, /draft\.inversionBlocks\s*=|inversionBlocks\s*:/);
  const editor = read('src/features/keys/KeyEditor.tsx');
  const build = editor.slice(editor.indexOf('const buildDraft'), editor.indexOf('const handleSubmit'));
  assert.doesNotMatch(build, /draft\.inversionBlocks\s*=|inversionBlocks\s*:/);
});

test('key detail and editor both mount the inversion guard section with real actions', () => {
  const detail = read('src/features/keys/KeyDetail.tsx');
  const editor = read('src/features/keys/KeyEditor.tsx');
  const guard = read('src/features/keys/KeyInversionGuard.tsx');
  assert.match(detail, /import KeyInversionGuard from '\.\/KeyInversionGuard'/);
  assert.match(detail, /label: t\('detail\.tabs\.guard'\)/);
  assert.match(detail, /<KeyInversionGuard policy=\{row\} sources=\{sources\} catalog=\{catalog\} \/>/);
  assert.match(editor, /import KeyInversionGuard from '\.\/KeyInversionGuard'/);
  assert.match(editor, /t\('editor\.sections\.inversionGuard'\)/);
  assert.match(editor, /<KeyInversionGuard policy=\{initial\} sources=\{sources\} catalog=\{catalog\} \/>/);
  assert.match(guard, /api\.disableKeyInversionBlock/);
  assert.match(guard, /api\.releaseKeyInversionBlock/);
  assert.match(guard, /block\.state === 'released'/);
  assert.match(guard, /inversionBlocks/);
  assert.match(guard, /Date\.parse\(block\.until\) > Date\.now\(\)/);
});

test('inversion protection copy exists in both languages with the required report marker', () => {
  for (const language of languages) {
    const keys = dictionary(language, 'keys');
    const guard = keys.guard;
    assert.ok(guard.title && guard.hint && guard.empty);
    assert.ok(guard.col.model && guard.col.upstream && guard.col.state && guard.col.until && guard.col.action);
    assert.ok(guard.state.blocked && guard.state.released);
    assert.ok(guard.source.auto && guard.source.manual);
    assert.ok(guard.action.disable && guard.action.release);
    assert.ok(guard.manual.token && guard.manual.model && guard.manual.submit && guard.manual.note);
    assert.ok(guard.messages.disabled && guard.messages.released && guard.messages.failed);
    const status = dictionary(language, 'status');
    assert.ok(status.reason.inversion_blocked);
    assert.ok(status.previewReason.inversion_blocked);
    assert.ok(status.errorClass.policy);
    assert.ok(dictionary(language, 'routing').domain.reason.inversion_blocked);
    assert.ok(dictionary(language, 'errors').invalid_inversion_block);
    assert.ok(dictionary(language, 'pricing').downstream.blockedTag);
  }
  assert.equal(dictionary('zh-CN', 'pricing').downstream.blockedTag, '已禁用该上游 Key');
  assert.match(dictionary('zh-CN', 'keys').guard.hint, /30 分钟/);
  assert.match(dictionary('zh-CN', 'keys').guard.hint, /到期无条件恢复放行/);
  assert.match(dictionary('zh-CN', 'keys').guard.hint, /新流量产生的已对账报价/);
  assert.match(dictionary('zh-CN', 'keys').guard.hint, /暂无新证据时继续放行/);
  assert.match(dictionary('zh-CN', 'keys').guard.manual.note, /放行期间的新对账证据/);
  assert.match(dictionary('zh-CN', 'keys').guard.hint, /其他模型、上游 Key 与下游 Key 不受影响/);
});

test('downstream inversion page keeps blocked pairs and marks them instead of filtering out', () => {
  const page = read('src/features/pricing/PricingDownstream.tsx');
  assert.match(page, /pair\.blockedModels \?\? \[\]\)\.includes\(item\.model\)/);
  assert.match(page, /pair\.blocked \? \(/);
  assert.match(page, /downstream\.blockedTag/);
  assert.match(page, /downstream\.blockedModelsNote/);
  const drawer = read('src/features/pricing/PricingLaneDownstreamDrawer.tsx');
  assert.match(drawer, /pair\.blockedModels \?\? \[\]\)\.includes\(model\)/);
  assert.match(drawer, /downstream\.blockedTag/);
  const utils = read('src/features/pricing/pricing-utils.ts');
  const filters = utils.slice(utils.indexOf('export function filterDownstreamPairs'));
  assert.doesNotMatch(filters.slice(0, filters.indexOf('export function downstreamFilterCounts')), /blockedModels|pair\.blocked/);
});
