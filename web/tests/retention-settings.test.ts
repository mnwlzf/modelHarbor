import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

// NFR-REL-009 / FR-UI-028: the default 30-day request-log retention setting is
// editable on the settings page; it must not expose financial tables as cleanup targets.
const here = dirname(fileURLToPath(import.meta.url));
const srcRoot = join(resolve(here, '..'), 'src');
function read(rel: string): string {
  return readFileSync(join(srcRoot, rel), 'utf8');
}
function locale(language: string): Record<string, any> {
  return JSON.parse(read(`locales/${language}/settings.json`));
}

test('retention setting has both locales with the same keys', () => {
  const zh = locale('zh-CN').retention;
  const en = locale('en-US').retention;
  assert.ok(zh && en);
  assert.deepEqual(Object.keys(zh).sort(), Object.keys(en).sort());
  for (const key of [
    'title',
    'description',
    'scopeTitle',
    'scope',
    'requestLogRetentionDays',
    'help',
    'irreversible',
    'saveSuccess',
    'saveFailed',
  ]) {
    assert.equal(typeof zh[key], 'string');
    assert.ok(zh[key].trim().length > 0, `zh: empty retention.${key}`);
    assert.equal(typeof en[key], 'string');
    assert.ok(en[key].trim().length > 0, `en: empty retention.${key}`);
  }
});

test('frontend wires the retention settings API and the settings card', () => {
  assert.match(read('api/types.ts'), /export interface RetentionSettings \{\s*requestLogRetentionDays: number;/);
  const endpoints = read('api/endpoints.ts');
  assert.ok(endpoints.includes('retentionSettings:'));
  assert.ok(endpoints.includes('updateRetentionSettings:'));
  assert.ok(endpoints.includes('/settings/retention'));

  const page = read('features/settings/SettingsPage.tsx');
  assert.match(page, /import \{ RetentionSettingsPanel \} from '\.\/RetentionSettingsCard';/);
  assert.ok(page.includes('<RetentionSettingsPanel />'));

  const card = read('features/settings/RetentionSettingsCard.tsx');
  assert.ok(card.includes('api.retentionSettings'));
  assert.ok(card.includes('api.updateRetentionSettings'));
  assert.ok(card.includes('min={1}'));
  assert.ok(card.includes('max={3650}'));
  assert.ok(card.includes('requestLogRetentionDays'));
  assert.ok(card.includes('SettingsSaveDock'));
  assert.ok(card.includes("useSettingsDirtyReporter('retention'"));
});
