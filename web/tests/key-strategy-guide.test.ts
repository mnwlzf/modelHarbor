import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

// FR-UI-014 / FR-DK-009: strategy names are shared and never hide what a strategy does.
const here = dirname(fileURLToPath(import.meta.url));
const srcRoot = join(resolve(here, '..'), 'src');
const strategyCodes = ['priority', 'round_robin', 'cost_first', 'stable_first', 'balanced', 'fair_share'];
const languages = ['zh-CN', 'en-US'];

function dictionary(language: string, namespace: string): Record<string, any> {
  return JSON.parse(readFileSync(join(srcRoot, 'locales', language, `${namespace}.json`), 'utf8'));
}

test('dispatch strategies have matching labels and an explanation for every option in both languages', () => {
  for (const language of languages) {
    const status = dictionary(language, 'status');
    const routing = dictionary(language, 'routing');
    assert.deepEqual(
      status.strategy,
      routing.domain.strategy,
      `${language}: the same strategy code must have the same label everywhere`,
    );
    assert.deepEqual(Object.keys(status.strategy).sort(), [...strategyCodes].sort());
    assert.deepEqual(
      Object.keys(status.strategyDescription).sort(),
      ['follow', ...strategyCodes].sort(),
      `${language}: follow + all six strategies must be explained`,
    );

    const labels = Object.values(status.strategy) as string[];
    assert.equal(new Set(labels).size, labels.length, `${language}: strategy labels must be distinct`);
    const descriptions = Object.values(status.strategyDescription) as string[];
    assert.ok(descriptions.every((text) => typeof text === 'string' && text.trim().length > 20));
    assert.equal(
      new Set(descriptions).size,
      descriptions.length,
      `${language}: strategy explanations must be distinct`,
    );
  }

  const zh = dictionary('zh-CN', 'status');
  assert.equal(zh.strategy.priority, '顺序优先');
  assert.equal(zh.strategy.round_robin, '分层轮询');
  assert.equal(zh.strategy.fair_share, '均匀分摊（按请求）');
  assert.equal(zh.strategy.balanced, '智能均衡');
  assert.match(zh.strategyDescription.follow, /沿用该模型路由当前的调度策略/);
  assert.match(zh.strategyDescription.round_robin, /站点 → 账号 → 上游 Key/);
  assert.match(zh.strategyDescription.fair_share, /当前与「分层轮询」的分配规则相同/);
  assert.match(zh.strategyDescription.fair_share, /不按 Token 数量或消费金额均摊/);
  assert.match(zh.strategyDescription.cost_first, /90%/);
  assert.match(zh.strategyDescription.cost_first, /预估费用/);
  assert.match(zh.strategyDescription.stable_first, /19\/20/);
  assert.match(zh.strategyDescription.stable_first, /20 次方/);
  assert.match(zh.strategyDescription.stable_first, /最低保底 50/);
  assert.match(zh.strategyDescription.stable_first, /平滑加权轮转/);
  assert.match(zh.strategyDescription.stable_first, /任何合格候选都有保底流量/);
  assert.match(zh.strategyDescription.balanced, /站点按权重轮换/);
});

test('key creation explains each dropdown option and keeps the selected meaning visible', () => {
  const editor = readFileSync(join(srcRoot, 'features/keys/KeyEditor.tsx'), 'utf8');
  for (const token of [
    "Form.useWatch('strategy', form)",
    'strategyDescription(selectedStrategy)',
    'optionRender={',
    'className="mh-strategy-option"',
    'editor.strategy.hint',
    'listHeight={strategyListHeight}',
    'window.innerHeight - 360',
  ]) {
    assert.ok(editor.includes(token), `KeyEditor is missing ${token}`);
  }
  assert.ok(
    editor.includes("{strategyDescription(String(option.value ?? ''))}"),
    'each dropdown option must render the description for its own strategy code',
  );

  const status = readFileSync(join(srcRoot, 'lib/status.ts'), 'utf8');
  assert.ok(status.includes('export function strategyDescription('));
  assert.ok(status.includes("status:strategyDescription.${value || 'follow'}"));

  const css = readFileSync(join(srcRoot, 'styles.css'), 'utf8');
  assert.ok(css.includes('.mh-strategy-option-description'));
  assert.match(css, /\.mh-strategy-option-description\s*\{[^}]*font-size:\s*12px/s);
  assert.match(css, /\.mh-strategy-option-description\s*\{[^}]*color:\s*var\(--mh-text-secondary\)/s);
});
