import test from 'node:test';
import assert from 'node:assert/strict';
import {
  DEFAULT_PURGE_CUTOFF_PRESET,
  PURGE_CONFIRM_PHRASE,
  isPurgeConfirmPhrase,
  resolvePurgeBefore,
} from '../src/features/requests/purge-cutoff.ts';

// FR-UI-028: safe cleanup defaults to a bounded window, sends one exact cutoff to
// preview and execute, and never turns a missing custom date into "clear everything".
const anchor = Date.UTC(2026, 11, 20, 6, 0, 0);

test('purge cutoff defaults to 24 hours and resolves fixed windows from the anchor', () => {
  assert.equal(DEFAULT_PURGE_CUTOFF_PRESET, '24h');
  assert.deepEqual(resolvePurgeBefore('1h', anchor, 'Asia/Shanghai'), {
    valid: true,
    before: '2026-12-20T05:00:00.000Z',
  });
  assert.deepEqual(resolvePurgeBefore('24h', anchor, 'Asia/Shanghai'), {
    valid: true,
    before: '2026-12-19T06:00:00.000Z',
  });
  assert.deepEqual(resolvePurgeBefore('7d', anchor, 'Asia/Shanghai'), {
    valid: true,
    before: '2026-12-13T06:00:00.000Z',
  });
});

test('all eligible has no cutoff, while custom requires a valid date in the business zone', () => {
  assert.deepEqual(resolvePurgeBefore('all', anchor, 'Asia/Shanghai'), { valid: true });
  assert.deepEqual(resolvePurgeBefore('custom', anchor, 'Asia/Shanghai'), { valid: false });
  assert.deepEqual(resolvePurgeBefore('custom', anchor, 'Asia/Shanghai', ''), { valid: false });
  assert.deepEqual(resolvePurgeBefore('custom', anchor, 'Asia/Shanghai', '2026-02-30'), {
    valid: false,
  });
  assert.deepEqual(resolvePurgeBefore('custom', anchor, 'Asia/Shanghai', '2026-12-20'), {
    valid: true,
    before: '2026-12-19T16:00:00.000Z',
  });
  assert.deepEqual(resolvePurgeBefore('custom', anchor, 'UTC', '2026-12-19'), {
    valid: true,
    before: '2026-12-19T00:00:00.000Z',
  });
});

test('confirmation phrase is exact and case-sensitive', () => {
  assert.equal(PURGE_CONFIRM_PHRASE, 'PURGE REQUEST LOGS');
  assert.equal(isPurgeConfirmPhrase('PURGE REQUEST LOGS'), true);
  assert.equal(isPurgeConfirmPhrase('purge request logs'), false);
  assert.equal(isPurgeConfirmPhrase(' PURGE REQUEST LOGS'), false);
  assert.equal(isPurgeConfirmPhrase(''), false);
});
