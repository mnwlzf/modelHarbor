import test from 'node:test';
import assert from 'node:assert/strict';
import {
  buildProfitConnection, parseProfitIds, parseProfitUserExclusions, PROFIT_CONNECTION_DEFAULTS,
} from '../src/features/profit/profit-utils.ts';
import { DASH, formatExactUsd } from '../src/lib/format.ts';

test('profit scopes preserve signed bigint IDs and deduplicate equivalent entries', () => {
  assert.deepEqual(parseProfitIds('7，0007, 9007199254740993\r\n9223372036854775807,'), [
    '7', '9007199254740993', '9223372036854775807',
  ]);
  assert.deepEqual(parseProfitIds(''), []);
  assert.throws(() => parseProfitIds('9223372036854775808'));
  assert.throws(() => parseProfitIds('7,0'));
});

test('a user exclusion preserves its group and does not exclude the same user globally', () => {
  assert.deepEqual(parseProfitUserExclusions('7:9007199254740993\r\n8 : 9007199254740993\n007:9007199254740993'), [
    { groupId: '7', userId: '9007199254740993' },
    { groupId: '8', userId: '9007199254740993' },
  ]);
  assert.throws(() => parseProfitUserExclusions('7:8:9'));
  assert.throws(() => parseProfitUserExclusions('7:0'));
});

test('profit formatting distinguishes unknown, zero, and tiny negative amounts without losing precision', () => {
  assert.equal(formatExactUsd(null, 'en-US'), DASH);
  assert.equal(formatExactUsd('0', 'zh-CN'), '$0.00');
  assert.equal(formatExactUsd('-0.000000000012345678901', 'en-US'), '-$0.000000000012345678901');
  assert.equal(formatExactUsd('9007199254740993.12345678901', 'en-US'), '$9,007,199,254,740,993.12345678901');
});

test('profit connection input collects key fields and never sends an empty password', () => {
  assert.equal(buildProfitConnection({}), undefined);
  assert.deepEqual(buildProfitConnection({
    host: ' db.example ', database: ' sub2api ', username: ' read ', password: '',
  }), {
    host: 'db.example', database: 'sub2api', username: 'read',
    port: PROFIT_CONNECTION_DEFAULTS.port,
    sslMode: PROFIT_CONNECTION_DEFAULTS.sslMode,
    connectTimeoutSeconds: PROFIT_CONNECTION_DEFAULTS.connectTimeoutSeconds,
  });
  const edited = buildProfitConnection({
    host: 'db.example', port: 5433, database: 'sub2api', username: 'read',
    password: 'p@ss word', sslMode: 'require', connectTimeoutSeconds: 2,
  });
  assert.deepEqual(edited, {
    host: 'db.example', port: 5433, database: 'sub2api', username: 'read',
    password: 'p@ss word', sslMode: 'require', connectTimeoutSeconds: 2,
  });
  const kept = buildProfitConnection({ host: 'db.example', database: 'sub2api', username: 'read' });
  assert.equal(kept !== undefined && 'password' in kept, false, 'blank password must keep the saved one');
});
