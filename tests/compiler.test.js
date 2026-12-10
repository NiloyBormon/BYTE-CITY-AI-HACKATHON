/**
 * The rule compiler (§8).
 *
 * The rule texts here are the desk's voice from §8.7 and §12. The hidden
 * nights use other accounts, rulesets and thresholds, but the same language,
 * so these tests are about the language, not about Night 0.
 */

import { describe, it } from 'node:test';
import assert from 'node:assert/strict';

import { compileRule, compileRuleset } from '../src/engine/ruleCompiler.js';

/** Compile one rule text and return the compiled rule. */
function compile(text, overrides = {}) {
  return compileRule({
    id: 'R-1',
    priority: 10,
    enabled: true,
    text,
    ...overrides,
  });
}

/** The compiled condition of one rule text. */
function when(text) {
  return compile(text).when;
}

describe('rule compilation', () => {
  it('compiles a plain comparison', () => {
    assert.deepEqual(when('If the amount is 50000 Taka or more, then decline it.'), {
      fact: 'event.amount',
      op: 'gte',
      value: 50000,
    });
  });

  it('compiles "or less" as lte', () => {
    assert.deepEqual(when('If the amount is 100 Taka or less, then approve it.'), {
      fact: 'event.amount',
      op: 'lte',
      value: 100,
    });
  });

  it('compiles "more than" as gt', () => {
    assert.deepEqual(when('If the amount is more than 100 Taka, then decline it.'), {
      fact: 'event.amount',
      op: 'gt',
      value: 100,
    });
  });

  it('compiles "less than" as lt', () => {
    assert.deepEqual(when('If the amount is less than 100 Taka, then decline it.'), {
      fact: 'event.amount',
      op: 'lt',
      value: 100,
    });
  });

  it('compiles "is one of" as in', () => {
    assert.deepEqual(when('If the rail is one of "NPSB", "BEFTN", then decline it.'), {
      fact: 'event.rail',
      op: 'in',
      value: ['NPSB', 'BEFTN'],
    });
  });

  it('compiles "is none of" as not_in', () => {
    assert.deepEqual(when('If the rail is none of "NPSB", "BEFTN", then decline it.'), {
      fact: 'event.rail',
      op: 'not_in',
      value: ['NPSB', 'BEFTN'],
    });
  });

  it('compiles a one-element list', () => {
    assert.deepEqual(when('If the rail is one of "NPSB", then decline it.'), {
      fact: 'event.rail',
      op: 'in',
      value: ['NPSB'],
    });
  });

  it('compiles "is not equal to" as neq', () => {
    assert.deepEqual(when('If the rail is not equal to "NPSB", then decline it.'), {
      fact: 'event.rail',
      op: 'neq',
      value: 'NPSB',
    });
  });

  it('compiles a conjunction', () => {
    assert.deepEqual(
      when('If the amount is 50000 Taka or more and the rail is "NPSB", then decline it.'),
      {
        all: [
          { fact: 'event.amount', op: 'gte', value: 50000 },
          { fact: 'event.rail', op: 'eq', value: 'NPSB' },
        ],
      },
    );
  });

  it('compiles a disjunction', () => {
    assert.deepEqual(
      when('If the amount is 50000 Taka or more or the rail is "NPSB", then decline it.'),
      {
        any: [
          { fact: 'event.amount', op: 'gte', value: 50000 },
          { fact: 'event.rail', op: 'eq', value: 'NPSB' },
        ],
      },
    );
  });

  it('compiles a negation', () => {
    assert.deepEqual(
      when('If it is not the case that the amount is 50000 Taka or more, then approve it.'),
      { not: { fact: 'event.amount', op: 'gte', value: 50000 } },
    );
  });

  it('compiles "is missing or null" as is_missing', () => {
    assert.deepEqual(when('If the memo is missing or null, then decline it.'), {
      fact: 'event.memo',
      op: 'is_missing',
      value: null,
    });
  });

  it('compiles "contains any of these, ignoring case" as contains_any', () => {
    assert.deepEqual(
      when('If the memo contains any of these, ignoring case: "bonus", "cash", then decline it.'),
      {
        fact: 'event.memo',
        op: 'contains_any',
        value: ['bonus', 'cash'],
      },
    );
  });

  it('compiles a group of three things', () => {
    const compiled = when(
      'Decline it when three things come together: the amount is 50000 Taka or more, '
      + 'the rail is "NPSB", and the geo is "Dhaka".',
    );
    assert.equal(compiled.all.length, 3);
    assert.deepEqual(compiled.all[0], { fact: 'event.amount', op: 'gte', value: 50000 });
    assert.deepEqual(compiled.all[1], { fact: 'event.rail', op: 'eq', value: 'NPSB' });
    assert.deepEqual(compiled.all[2], { fact: 'event.geo', op: 'eq', value: 'Dhaka' });
  });

  it('compiles a feature fact', () => {
    assert.deepEqual(
      when('If the customer has failed to log in 2 or more times in the 45 minutes before this event, then decline it.'),
      { fact: 'f.failed_logins_45m', op: 'gte', value: 2 },
    );
  });

  it('compiles a built-in fact', () => {
    assert.deepEqual(
      when("If the customer's SIM was swapped 60 minutes ago or less, then decline it."),
      { fact: 'f.mins_since_sim_swap', op: 'lte', value: 60 },
    );
  });

  it('compiles "is a transfer to a payee they have never paid before" as is_new', () => {
    assert.deepEqual(
      when("If it's a transfer to a payee they have never paid before, then decline it."),
      { fact: 'counterparty.is_new', op: 'eq', value: true },
    );
  });
});

describe('rule outcomes', () => {
  it('reads the decision', () => {
    assert.equal(compile('If the amount is 500 Taka or more, then decline it.').then.decision, 'DECLINE');
    assert.equal(compile('If the amount is 500 Taka or more, then approve it.').then.decision, 'APPROVE');
    assert.equal(
      compile('If the amount is 500 Taka or more, then hold it for the analysts.').then.decision,
      'HOLD',
    );
  });

  it('reads the reason code', () => {
    assert.equal(
      compile('If the amount is 500 Taka or more, then decline it as an account takeover.').then.reason,
      'ACCOUNT_TAKEOVER',
    );
    assert.equal(
      compile('If the amount is 500 Taka or more, then decline it as mule activity.').then.reason,
      'MULE_ACTIVITY',
    );
  });

  it('reads the freeze flag', () => {
    const compiled = compile(
      'If the amount is 500 Taka or more, then decline it as an account takeover and freeze the account.',
    );
    assert.equal(compiled.then.freeze, true);
  });

  it('has no freeze flag when the rule does not ask for one', () => {
    const compiled = compile('If the amount is 500 Taka or more, then decline it as an account takeover.');
    assert.notEqual(compiled.then.freeze, true);
  });

  it('reads the stop flag', () => {
    assert.equal(
      compile("If the amount is 500 Taka or more, then decline it and don't check any further rules.").stop,
      true,
    );
    assert.equal(
      compile('If the amount is 500 Taka or more, then decline it and keep checking the rest.').stop,
      false,
    );
  });

  it('reads the priority and the enabled flag from the rule', () => {
    const compiled = compile('If the amount is 500 Taka or more, then decline it.', {
      priority: 42,
      enabled: false,
    });
    assert.equal(compiled.priority, 42);
    assert.equal(compiled.enabled, false);
  });
});

describe('rule sets', () => {
  it('sorts by priority and then by id', () => {
    const compiled = compileRuleset({
      version: 'R-1',
      default: { decision: 'APPROVE', reason: 'NONE' },
      rules: [
        { id: 'R-B', priority: 10, enabled: true, text: 'If the amount is 1 Taka or more, then decline it.' },
        { id: 'R-C', priority: 5, enabled: true, text: 'If the amount is 2 Taka or more, then decline it.' },
        { id: 'R-A', priority: 10, enabled: true, text: 'If the amount is 3 Taka or more, then decline it.' },
      ],
    });
    assert.deepEqual(compiled.rules.map((r) => r.id), ['R-C', 'R-A', 'R-B']);
  });

  it('keeps the default decision', () => {
    const compiled = compileRuleset({
      version: 'R-1',
      default: { decision: 'DECLINE', reason: 'MULE_ACTIVITY' },
      rules: [],
    });
    assert.equal(compiled.default.decision, 'DECLINE');
    assert.equal(compiled.default.reason, 'MULE_ACTIVITY');
  });

  it('collects the facts the enabled rules read', () => {
    const compiled = compileRuleset({
      version: 'R-1',
      default: { decision: 'APPROVE', reason: 'NONE' },
      rules: [
        {
          id: 'R-A',
          priority: 10,
          enabled: true,
          text: 'If the amount is 50000 Taka or more and the customer has failed to log in 2 or more times in the 45 minutes before this event, then decline it.',
        },
      ],
    });
    assert.ok(compiled.factNames.includes('event.amount'));
    assert.ok(compiled.factNames.includes('f.failed_logins_45m'));
  });

  it('does not collect the facts of a disabled rule', () => {
    const compiled = compileRuleset({
      version: 'R-1',
      default: { decision: 'APPROVE', reason: 'NONE' },
      rules: [
        {
          id: 'R-A',
          priority: 10,
          enabled: false,
          text: 'If the customer has failed to log in 2 or more times in the 45 minutes before this event, then decline it.',
        },
      ],
    });
    assert.equal(compiled.factNames.includes('f.failed_logins_45m'), false);
  });
});

describe('the rules of Night 0', () => {
  it('compiles R-ATO-02 of R-1', () => {
    const compiled = compile(
      "If the customer's SIM was swapped 60 minutes ago or less, and it's a transfer to a payee they have never paid before, and on top of both of those either the amount is 50000 Taka or more or the account has already sent 1 or more outgoing payments (transfers, MFS cash-outs, card payments or bill payments) in the 10 minutes before this one, then decline it as an account takeover, freeze the account, and don't check any further rules.",
    );

    assert.equal(compiled.then.decision, 'DECLINE');
    assert.equal(compiled.then.reason, 'ACCOUNT_TAKEOVER');
    assert.equal(compiled.then.freeze, true);
    assert.equal(compiled.stop, true);
  });

  it('compiles R-ATO-02 of R-2', () => {
    const compiled = compile(
      "Decline it as an account takeover and freeze the account when three things come together: the customer's latest SIM swap was 60 minutes ago or less, it's a transfer to a payee this customer has never paid before, and either the amount is at least 50000 Taka or this account already made at least 1 outgoing payment (a transfer, MFS cash-out, card payment or bill payment) in the 10 minutes before this one. Once that matches, don't check any further rules.",
    );

    assert.equal(compiled.then.decision, 'DECLINE');
    assert.equal(compiled.then.reason, 'ACCOUNT_TAKEOVER');
    assert.equal(compiled.then.freeze, true);
    assert.equal(compiled.stop, true);
  });

  it('compiles R-ATO-03 of R-2', () => {
    const compiled = compile(
      'If the customer has failed to log in 2 or more times in the 45 minutes before this event, and their SIM was swapped 60 minutes ago or less, hold it for the analysts as an account takeover, and keep checking the rest.',
    );

    assert.equal(compiled.then.decision, 'HOLD');
    assert.equal(compiled.then.reason, 'ACCOUNT_TAKEOVER');
    assert.equal(compiled.then.freeze, undefined);
    assert.equal(compiled.stop, false);
  });
});

describe('the outcome clause does not leak into the condition', () => {
  // Regression: the outcome span was removed from the rule text but the
  // words around it were left behind, and the leftover became a second
  // condition. The rule then never matched.
  it('drops the reason that trails the decision', () => {
    assert.deepEqual(
      when('If the amount is 1000 Taka or more, then hold it for the analysts as a suspicious payment.'),
      { fact: 'event.amount', op: 'gte', value: 1000 },
    );
  });

  it('drops the reason that trails the decision without a "then"', () => {
    assert.deepEqual(
      when('If the amount is 1000 Taka or more, decline it as a suspicious payment.'),
      { fact: 'event.amount', op: 'gte', value: 1000 },
    );
  });

  it('drops the connective that introduces the outcome', () => {
    assert.deepEqual(
      when('If the amount is 1000 Taka or more, then hold it for the analysts.'),
      { fact: 'event.amount', op: 'gte', value: 1000 },
    );
  });

  it('still reads the reason code of a known reason', () => {
    const compiled = compile(
      'If the amount is 1000 Taka or more, then decline it as an account takeover and freeze the account.',
    );
    assert.deepEqual(compiled.when, { fact: 'event.amount', op: 'gte', value: 1000 });
    assert.equal(compiled.then.decision, 'DECLINE');
    assert.equal(compiled.then.reason, 'ACCOUNT_TAKEOVER');
    assert.equal(compiled.then.freeze, true);
  });

  it('reads exactly one fact from a one-clause rule', () => {
    const compiled = compileRuleset({
      version: 'R-1',
      default: { decision: 'APPROVE', reason: 'NONE' },
      rules: [{
        id: 'R-1',
        priority: 10,
        enabled: true,
        text: 'If the amount is 1000 Taka or more, then hold it for the analysts as a suspicious payment.',
      }],
    });
    assert.deepEqual(compiled.factNames, ['event.amount']);
  });
});

describe('a rule that names a fact the table does not define', () => {
  // Rule Language §1.6 item 5: "A rule that mentions something the table
  // does not define ... reads a missing fact. Never compute it yourself."
  // Such a rule is VALID. It compiles, and it simply never matches. Only a
  // rule whose English cannot be turned into a rule at all fails to
  // compile (§1.8).
  it('compiles a ruleset whose only rule names an unknown fact', () => {
    const compiled = compileRuleset({
      version: 'R-1',
      default: { decision: 'APPROVE', reason: 'NONE' },
      rules: [{
        id: 'R-1',
        priority: 10,
        enabled: true,
        text: 'If the flux capacitor is fluxing, then approve it.',
      }],
    });
    assert.equal(compiled.rules.length, 1);
    assert.equal(compiled.rules[0].id, 'R-1');
  });

  it('accepts a ruleset with one readable rule and one that is not', () => {
    const compiled = compileRuleset({
      version: 'R-1',
      default: { decision: 'APPROVE', reason: 'NONE' },
      rules: [
        {
          id: 'R-GOOD',
          priority: 10,
          enabled: true,
          text: 'If the amount is 1000 Taka or more, then decline it as a suspicious payment.',
        },
        {
          id: 'R-BAD',
          priority: 20,
          enabled: true,
          text: 'If the flux capacitor is fluxing, then approve it.',
        },
      ],
    });
    assert.equal(compiled.rules.length, 2);
  });

  it('accepts an empty ruleset', () => {
    const compiled = compileRuleset({
      version: 'R-1',
      default: { decision: 'APPROVE', reason: 'NONE' },
      rules: [],
    });
    assert.equal(compiled.rules.length, 0);
  });
});
