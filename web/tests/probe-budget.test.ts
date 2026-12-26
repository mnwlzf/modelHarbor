import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  budgetBorrowers,
  budgetCount,
  probeBudgetView,
} from '../src/features/probe-ledger/probe-budget-model.ts';

// FR-POOL-050/051: the ledger's read-only probeBudget observation. Old snapshots
// omit the whole object, so absence must stay "unknown" instead of becoming 0.
const here = dirname(fileURLToPath(import.meta.url));
const srcRoot = join(resolve(here, '..'), 'src');

function locale(language: string, namespace: string): Record<string, any> {
  return JSON.parse(readFileSync(join(srcRoot, 'locales', language, `${namespace}.json`), 'utf8'));
}

function flattenKeys(value: unknown, prefix = '', out = new Set<string>()): Set<string> {
  if (value !== null && typeof value === 'object' && !Array.isArray(value)) {
    for (const [key, item] of Object.entries(value as Record<string, unknown>)) {
      flattenKeys(item, prefix ? `${prefix}.${key}` : key, out);
    }
  } else if (prefix) {
    out.add(prefix);
  }
  return out;
}

const ACCOUNT = {
  siteId: 1,
  siteName: 'alpha',
  accountId: 10,
  accountName: 'acct-a',
  baseMinute: 4,
  baseHour: 60,
  siteCapMinute: 8,
  siteCapHour: 120,
  usedOwnMinute: 2,
  usedOwnHour: 30,
  selfUsedMinute: 3,
  selfUsedHour: 40,
  borrowedMinute: 1,
  borrowedHour: 10,
  lentMinute: 1,
  lentHour: 5,
  reservedMinute: 1,
  reservedHour: 12,
  firstReservedMinute: 0,
  firstReservedHour: 6,
  lendableMinute: 1,
  lendableHour: 9,
  firstPending: 2,
  borrowers: [{ accountId: 11, accountName: 'acct-b', count: 3 }],
};

const ENTRY = {
  id: 5,
  at: '2026-12-27T01:59:00.000Z',
  siteId: 1,
  accountId: 11,
  budgetAccountId: 10,
  tokenId: 101,
  workKind: 'renewal',
  model: 'gpt-4o',
  protocol: 'chat',
  clientProtocol: 'responses',
  state: 'sent',
  borrowed: true,
};

test('missing probeBudget stays unknown instead of an empty zero ledger', () => {
  for (const raw of [undefined, null, 42, 'nope', []]) {
    const view = probeBudgetView(raw);
    assert.equal(view.known, false, `raw=${String(raw)}`);
    assert.equal(view.accountsKnown, false);
    assert.equal(view.entriesKnown, false);
    assert.deepEqual(view.accounts, []);
    assert.deepEqual(view.entries, []);
    assert.equal(view.generatedAt, null);
  }
});

test('a probeBudget shell without accounts/entries arrays keeps those slices unknown, not empty', () => {
  const partial = probeBudgetView({ generatedAt: '2026-12-27T02:00:00.000Z' });
  assert.equal(partial.known, true);
  assert.equal(partial.generatedAt, '2026-12-27T02:00:00.000Z');
  assert.equal(partial.accountsKnown, false);
  assert.equal(partial.entriesKnown, false);
  assert.deepEqual(partial.accounts, []);
  assert.deepEqual(partial.entries, []);

  const empty = probeBudgetView({ accounts: [], entries: [], generatedAt: '' });
  assert.equal(empty.known, true);
  assert.equal(empty.accountsKnown, true, 'a real empty accounts array is a known empty list');
  assert.equal(empty.entriesKnown, true);
  assert.equal(empty.generatedAt, null);
});

test('a complete probeBudget snapshot keeps every account, borrower and entry field', () => {
  const view = probeBudgetView({ accounts: [ACCOUNT, null, 'x'], entries: [ENTRY, 7], generatedAt: '2026-12-27T02:00:00.000Z' });
  assert.equal(view.known, true);
  assert.equal(view.accountsKnown, true);
  assert.equal(view.entriesKnown, true);
  assert.equal(view.accounts.length, 1);
  assert.equal(view.entries.length, 1);
  assert.deepEqual(view.accounts[0], ACCOUNT);
  assert.deepEqual(view.entries[0], ENTRY);
  assert.equal(view.generatedAt, '2026-12-27T02:00:00.000Z');
});

test('budgetCount keeps a real 0 and maps absent/invalid values to null (dash, never 0)', () => {
  assert.equal(budgetCount(0), 0);
  assert.equal(budgetCount(4), 4);
  assert.equal(budgetCount(undefined), null);
  assert.equal(budgetCount(null), null);
  assert.equal(budgetCount('4'), null);
  assert.equal(budgetCount(Number.NaN), null);
  assert.equal(budgetCount(-1), null);
  assert.equal(budgetCount(Number.POSITIVE_INFINITY), null);
});

test('borrowers with a missing accountId are ignored instead of rendered as #undefined', () => {
  const borrowers = budgetBorrowers([
    { accountId: 11, accountName: 'acct-b', count: 3 },
    { accountName: 'broken' },
    null,
    { accountId: 12, accountName: '', count: 0 },
  ]);
  assert.deepEqual(borrowers.map((row) => row.accountId), [11, 12]);
});

test('both languages ship the probeBudget drawer keys and the drawer reads every observation field read-only', () => {
  const zh = locale('zh-CN', 'probeLedger');
  const en = locale('en-US', 'probeLedger');
  assert.deepEqual([...flattenKeys(zh)].sort(), [...flattenKeys(en)].sort(), 'probeLedger key sets must match');
  assert.deepEqual([...flattenKeys(zh.probeBudget)].sort(), [...flattenKeys(en.probeBudget)].sort());

  const required = [
    'open',
    'aria',
    'title',
    'subtitle',
    'generatedAt',
    'generatedUnknown',
    'unknownTitle',
    'unknownDesc',
    'accountsTitle',
    'accountsCount',
    'accountsEmpty',
    'accountsUnknown',
    'entriesTitle',
    'entriesCount',
    'entriesEmpty',
    'entriesUnknown',
    'perMinutePerHour',
    'baseLabel',
    'siteCapLabel',
    'metrics.usedOwn',
    'metrics.selfUsed',
    'metrics.borrowed',
    'metrics.lent',
    'metrics.reserved',
    'metrics.firstReserved',
    'metrics.lendable',
    'metrics.firstPending',
    'borrowersLabel',
    'borrowersNone',
    'entryColumns.at',
    'entryColumns.account',
    'entryColumns.budgetAccount',
    'entryColumns.target',
    'entryColumns.workKind',
    'entryColumns.state',
    'entryColumns.borrowed',
    'workKind.renewal',
    'workKind.retry',
    'workKind.conversion',
    'workKind.first',
    'workKind.manual',
    'state.reserved',
    'state.sent',
    'state.refunded',
    'borrowed',
    'own',
    'footnote',
  ];
  for (const language of ['zh-CN', 'en-US'] as const) {
    const messages = locale(language, 'probeLedger');
    for (const key of required) {
      const value = key.split('.').reduce<any>((node, part) => node?.[part], messages.probeBudget);
      assert.equal(typeof value, 'string', `${language}: probeBudget.${key}`);
      assert.ok(value.trim().length > 0, `${language}: empty probeBudget.${key}`);
    }
  }
  assert.equal(/[\u3400-\u4dbf\u4e00-\u9fff]/.test(JSON.stringify(en.probeBudget)), false, 'en-US probeBudget copy must not contain CJK');

  const drawer = readFileSync(join(srcRoot, 'features/probe-ledger/ProbeBudgetDrawer.tsx'), 'utf8');
  // Every account field the backend observation promises is actually rendered.
  for (const field of [
    'baseMinute', 'baseHour', 'siteCapMinute', 'siteCapHour',
    'usedOwnMinute', 'usedOwnHour', 'selfUsedMinute', 'selfUsedHour',
    'borrowedMinute', 'borrowedHour', 'lentMinute', 'lentHour',
    'reservedMinute', 'reservedHour', 'firstReservedMinute', 'firstReservedHour',
    'lendableMinute', 'lendableHour', 'firstPending', 'borrowers',
  ]) {
    assert.ok(drawer.includes(`account.${field}`), `ProbeBudgetDrawer missing account.${field}`);
  }
  for (const field of ['at', 'accountId', 'budgetAccountId', 'tokenId', 'workKind', 'model', 'protocol', 'clientProtocol', 'state', 'borrowed']) {
    assert.ok(drawer.includes(`entry.${field}`), `ProbeBudgetDrawer missing entry.${field}`);
  }
  // Missing numeric values go through budgetCount and fall back to DASH; the
  // drawer is presentation-only and never issues a request or mutation.
  assert.ok(drawer.includes('budgetCount('));
  assert.ok(drawer.includes('DASH'));
  for (const forbidden of ['useQuery', 'useMutation', 'api.', 'fetch(', 'XMLHttpRequest']) {
    assert.equal(drawer.includes(forbidden), false, `ProbeBudgetDrawer must stay read-only; found ${forbidden}`);
  }

  const page = readFileSync(join(srcRoot, 'features/probe-ledger/ProbeLedgerPage.tsx'), 'utf8');
  assert.ok(page.includes("import { ProbeBudgetDrawer } from './ProbeBudgetDrawer';"));
  assert.ok(page.includes('<ProbeBudgetDrawer'), 'the ledger page must mount the read-only budget drawer');
  assert.ok(page.includes('budget={ledgerQuery.data?.probeBudget}'), 'old snapshots without probeBudget must pass undefined safely');
  assert.ok(page.includes('budget={ledgerQuery.data?.probeBudget}') && page.includes('ledgerQuery.data?.probeBudget'));
  assert.equal(page.includes('api.updateProbeBudget'), false);
});
