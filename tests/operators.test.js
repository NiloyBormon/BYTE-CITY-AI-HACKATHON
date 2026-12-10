/**
 * The condition semantics (§8.3).
 *
 * "Every condition is exactly true or false; nothing ever raises an error."
 * A missing fact is false for every operator except is_missing, booleans are
 * not numbers, and nothing is coerced.
 */

import { describe, it } from 'node:test';
import assert from 'node:assert/strict';

import { applyOperator } from '../src/engine/operators.js';
import { evaluateCondition } from '../src/engine/ruleEvaluator.js';

const facts = (map) => new Map(Object.entries(map));

describe('operators', () => {
  it('compares numbers', () => {
    assert.equal(applyOperator(5, 'eq', 5), true);
    assert.equal(applyOperator(5, 'neq', 4), true);
    assert.equal(applyOperator(5, 'gt', 4), true);
    assert.equal(applyOperator(5, 'gte', 5), true);
    assert.equal(applyOperator(5, 'lt', 6), true);
    assert.equal(applyOperator(5, 'lte', 5), true);
  });

  it('does not coerce a number to a string', () => {
    assert.equal(applyOperator(5, 'eq', '5'), false);
    assert.equal(applyOperator('5', 'eq', 5), false);
  });

  it('does not treat a boolean as a number', () => {
    assert.equal(applyOperator(true, 'eq', 1), false);
    assert.equal(applyOperator(true, 'gte', 0), false);
    assert.equal(applyOperator(false, 'eq', 0), false);
  });

  it('reads a missing value as false for every operator but is_missing', () => {
    for (const op of ['eq', 'neq', 'gt', 'gte', 'lt', 'lte', 'in', 'not_in', 'contains_any']) {
      assert.equal(applyOperator(undefined, op, 'x'), false, `${op} on a missing value`);
      assert.equal(applyOperator(null, op, 'x'), false, `${op} on a null value`);
    }
    assert.equal(applyOperator(undefined, 'is_missing', null), true);
    assert.equal(applyOperator(null, 'is_missing', null), true);
    assert.equal(applyOperator('x', 'is_missing', null), false);
  });

  it('reads a present value as not missing', () => {
    assert.equal(applyOperator(0, 'is_missing', null), false);
    assert.equal(applyOperator('', 'is_missing', null), false);
    assert.equal(applyOperator(false, 'is_missing', null), false);
  });

  it('reads a list membership', () => {
    assert.equal(applyOperator('NPSB', 'in', ['NPSB', 'BEFTN']), true);
    assert.equal(applyOperator('RTGS', 'in', ['NPSB', 'BEFTN']), false);
    assert.equal(applyOperator('NPSB', 'not_in', ['RTGS']), true);
  });

  it('folds case for contains_any', () => {
    assert.equal(applyOperator('Invest Bonus', 'contains_any', ['bonus']), true);
    assert.equal(applyOperator('invest bonus', 'contains_any', ['BONUS']), true);
    assert.equal(applyOperator('nothing here', 'contains_any', ['bonus']), false);
  });

  it('handles numbers beyond 32 bits', () => {
    const big = 9007199254740993;
    assert.equal(applyOperator(big, 'eq', big), true);
    assert.equal(applyOperator(big, 'gte', big - 1), true);
    assert.equal(applyOperator(big, 'gt', big + 1), false);
  });
});

describe('condition trees', () => {
  it('reads an empty all as true', () => {
    assert.equal(evaluateCondition({ all: [] }, facts({})), true);
  });

  it('reads an empty any as false', () => {
    assert.equal(evaluateCondition({ any: [] }, facts({})), false);
  });

  it('reads a nested tree', () => {
    const node = {
      all: [
        { fact: 'a', op: 'gte', value: 1 },
        {
          any: [
            { fact: 'b', op: 'eq', value: 'x' },
            { fact: 'c', op: 'eq', value: 'y' },
          ],
        },
      ],
    };
    assert.equal(evaluateCondition(node, facts({ a: 2, b: 'x', c: 'z' })), true);
    assert.equal(evaluateCondition(node, facts({ a: 2, b: 'p', c: 'z' })), false);
    assert.equal(evaluateCondition(node, facts({ a: 0, b: 'x', c: 'z' })), false);
  });

  it('reads a negation', () => {
    const node = { not: { fact: 'a', op: 'eq', value: 'x' } };
    assert.equal(evaluateCondition(node, facts({ a: 'y' })), true);
    assert.equal(evaluateCondition(node, facts({ a: 'x' })), false);
    // The inner fact is missing, so the inner condition is false and the
    // negation is true.
    assert.equal(evaluateCondition(node, facts({})), true);
  });

  it('is false for a condition it does not understand', () => {
    assert.equal(evaluateCondition(null, facts({})), false);
    assert.equal(evaluateCondition({}, facts({})), false);
  });
});
