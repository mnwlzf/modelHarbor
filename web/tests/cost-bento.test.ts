import assert from 'node:assert/strict';
import test from 'node:test';
import { averageMoney, subtractMoney, sumMoney, unitPrice } from '../src/features/cost/cost-bento-utils.ts';

test('bento money helpers keep decimal precision and never turn unknown into zero', () => {
  assert.equal(subtractMoney('359.432428159', '20.3754735474'), '339.0569546116');
  assert.equal(subtractMoney('1.00', null), null);
  assert.equal(subtractMoney('0.0393225019', '0.0367819654'), '0.0025405365');
  assert.equal(sumMoney(['1.1', '2.20', null]), '3.3');
  assert.equal(sumMoney([null, undefined]), null);
  assert.equal(averageMoney('10', 4), '2.5');
  assert.equal(averageMoney(null, 4), null);
});

test('bento unit price is derived from decimal strings and integer tokens', () => {
  assert.equal(unitPrice('231.4122089', 31784732, 'zh-CN'), '$7.28');
  assert.equal(unitPrice('98.996123859', 358790555, 'en-US'), '$0.275');
  assert.equal(unitPrice('27.5523854', 1057763, 'zh-CN'), '$26.047');
  assert.equal(unitPrice('1.47171', 147171, 'zh-CN'), '$10.00');
  assert.equal(unitPrice('1', 0, 'zh-CN'), '—');
  assert.equal(unitPrice(null, 100, 'zh-CN'), '—');
});
