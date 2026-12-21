import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { copyText } from '../src/lib/clipboard.ts';

// FR-UI-014 / DEC-031: copying must also work without the async Clipboard API
// (plain-HTTP deployment, denied permission or a lost user gesture).
const here = dirname(fileURLToPath(import.meta.url));
const srcRoot = join(resolve(here, '..'), 'src');

function fakeDocument(options: { execResult?: boolean } = {}) {
  const calls: string[] = [];
  const area = {
    value: '',
    style: {} as Record<string, string>,
    tabIndex: 0,
    attributes: new Map<string, string>(),
    focused: false,
    selected: false,
    selection: [0, 0] as [number, number],
    removed: false,
    setAttribute(name: string, value: string) {
      this.attributes.set(name, value);
    },
    focus(_options?: FocusOptions) {
      this.focused = true;
    },
    select() {
      this.selected = true;
    },
    setSelectionRange(start: number, end: number) {
      this.selection = [start, end];
    },
    remove() {
      this.removed = true;
    },
  };
  const doc = {
    body: {
      appendChild() {},
      removeChild() {},
    },
    activeElement: null,
    createElement(tag: string) {
      assert.equal(tag, 'textarea');
      return area;
    },
    execCommand(command: string) {
      calls.push(command);
      return options.execResult ?? true;
    },
    getSelection() {
      return null;
    },
  };
  return { doc: doc as unknown as Document, area, calls };
}

test('copyText uses the async Clipboard API when it is available', async () => {
  const written: string[] = [];
  const result = await copyText('sk-async', {
    clipboard: {
      writeText: async (text: string) => {
        written.push(text);
      },
    },
    document: null,
  });
  assert.equal(result, true);
  assert.deepEqual(written, ['sk-async']);
});

test('copyText falls back to a hidden textarea when the Clipboard API rejects', async () => {
  const { doc, area, calls } = fakeDocument();
  const result = await copyText('sk-fallback', {
    clipboard: {
      writeText: async () => {
        throw new Error('NotAllowedError');
      },
    },
    document: doc,
  });
  assert.equal(result, true);
  assert.deepEqual(calls, ['copy']);
  assert.equal(area.value, 'sk-fallback');
  assert.equal(area.attributes.get('readonly'), '');
  assert.equal(area.attributes.get('aria-hidden'), 'true');
  assert.equal(area.style.position, 'fixed');
  assert.equal(area.selected, true);
  assert.deepEqual(area.selection, [0, 'sk-fallback'.length]);
  assert.equal(area.removed, true);
});

test('copyText falls back when navigator.clipboard is missing in an insecure context', async () => {
  const { doc, area, calls } = fakeDocument();
  const result = await copyText('sk-insecure', { clipboard: null, document: doc });
  assert.equal(result, true);
  assert.deepEqual(calls, ['copy']);
  assert.equal(area.value, 'sk-insecure');
  assert.equal(area.removed, true);
});

test('copyText reports failure when both clipboard paths are unusable', async () => {
  assert.equal(await copyText('sk-none', { clipboard: null, document: null }), false);
  const { doc, area } = fakeDocument({ execResult: false });
  const result = await copyText('sk-denied', {
    clipboard: {
      writeText: async () => {
        throw new Error('NotAllowedError');
      },
    },
    document: doc,
  });
  assert.equal(result, false);
  assert.equal(area.removed, true);
});

test('every UI copy action goes through the shared clipboard helper', () => {
  for (const file of [
    'features/keys/KeysPage.tsx',
    'features/keys/KeysModals.tsx',
    'features/upstream/UpstreamPage.tsx',
    'features/upstream/TokensDrawer.tsx',
    'features/upstream/TokenSecretModal.tsx',
    'features/log-probe/LogProbePage.tsx',
  ]) {
    const source = readFileSync(join(srcRoot, file), 'utf8');
    assert.ok(source.includes("from '@/lib/clipboard'"), `${file} must import the clipboard helper`);
    assert.equal(
      source.includes('navigator.clipboard'),
      false,
      `${file} must not call the raw Clipboard API without a fallback`,
    );
  }
});
