/**
 * The desk's spoken conventions, from the official Night Watch Rule Language
 * §1.7, exercised against the compiler.
 *
 * The hidden nights use other wording, other thresholds and other rulesets, so
 * the compiler has to hold every convention the desk follows. Each case here
 * is taken from the wording table in §1.7 and from the keyword table in §2.
 */

import test from 'node:test';
import assert from 'node:assert/strict';

import { compileRule } from '../src/engine/ruleCompiler.js';
import { parseCondition } from '../src/engine/conditionParser.js';

const compile = (text) => compileRule({ id: 'R-1', priority: 10, enabled: true, text });

/** Compile and return just the condition tree. */
const when = (text) => compile(text).when;

/** Compile and return just the outcome. */
const then = (text) => compile(text).then;

// --- boundaries: gte, lte, gt, lt -----------------------------------------

test('gte: "X or more" and "at least X"', () => {
  assert.deepEqual(when('If the amount is 50000 Taka or more, then approve it.'), {
    fact: 'event.amount', op: 'gte', value: 50000,
  });
  assert.deepEqual(when('If the amount is at least 50000 Taka, then approve it.'), {
    fact: 'event.amount', op: 'gte', value: 50000,
  });
});

test('lte: "X or less", "at most X" and "no more than X"', () => {
  for (const text of [
    'If the customer\'s SIM was swapped 60 minutes ago or less, then approve it.',
    'If the customer\'s SIM was swapped at most 60 minutes ago, then approve it.',
    'If the customer\'s SIM was swapped no more than 60 minutes ago, then approve it.',
  ]) {
    assert.deepEqual(when(text), { fact: 'f.mins_since_sim_swap', op: 'lte', value: 60 }, text);
  }
});

test('gt and lt: "more than X" and "less than X"', () => {
  assert.deepEqual(when('If the amount is more than 5000 Taka, then approve it.'), {
    fact: 'event.amount', op: 'gt', value: 5000,
  });
  assert.deepEqual(when('If the amount is less than 5000 Taka, then approve it.'), {
    fact: 'event.amount', op: 'lt', value: 5000,
  });
});

// --- not and missing -------------------------------------------------------

test('neq: "is not equal to" and "is something other than"', () => {
  assert.deepEqual(when('If the rail is not equal to "NPSB", then approve it.'), {
    fact: 'event.rail', op: 'neq', value: 'NPSB',
  });
  assert.deepEqual(when('If the rail is something other than "NPSB", then approve it.'), {
    fact: 'event.rail', op: 'neq', value: 'NPSB',
  });
});

test('is_missing: "is missing or null"', () => {
  assert.deepEqual(when('If the memo is missing or null, then approve it.'), {
    fact: 'event.memo', op: 'is_missing', value: null,
  });
});

test('not: "it is not the case that ...", said once over the whole group', () => {
  assert.deepEqual(
    when('If it is not the case that the amount is 5000 Taka or more, then approve it.'),
    { not: { fact: 'event.amount', op: 'gte', value: 5000 } },
  );
});

// --- lists -----------------------------------------------------------------

test('in: "is one of"', () => {
  assert.deepEqual(when('If the rail is one of NPSB, BEFTN, then approve it.'), {
    fact: 'event.rail', op: 'in', value: ['NPSB', 'BEFTN'],
  });
});

test('not_in: "is none of"', () => {
  assert.deepEqual(when('If the rail is none of NPSB, BEFTN, then approve it.'), {
    fact: 'event.rail', op: 'not_in', value: ['NPSB', 'BEFTN'],
  });
});

test('contains_any: "contains any of these, ignoring case: ..."', () => {
  assert.deepEqual(
    when('If the memo contains any of these, ignoring case: bonus, cash, then approve it.'),
    { fact: 'event.memo', op: 'contains_any', value: ['bonus', 'cash'] },
  );
});

// --- grouping --------------------------------------------------------------

test('all: "both ... and ..."', () => {
  const tree = when(
    'If both the amount is 5000 Taka or more and the customer segment is SALARIED, then approve it.',
  );
  assert.equal(tree.all.length, 2);
  assert.deepEqual(tree.all[0], { fact: 'event.amount', op: 'gte', value: 5000 });
  assert.deepEqual(tree.all[1], { fact: 'event.customer.segment', op: 'eq', value: 'SALARIED' });
});

test('any: "either ... or ..."', () => {
  const tree = when(
    'If either the amount is 5000 Taka or more or the amount is 9000 Taka or more, then approve it.',
  );
  assert.equal(tree.any.length, 2);
});

test('all: "all of these: ..."', () => {
  const tree = when(
    'If all of these: the amount is 5000 Taka or more, and the customer segment is SALARIED, then approve it.',
  );
  assert.equal(tree.all.length, 2);
});

test('any: "any one of these: ..."', () => {
  const tree = when(
    'If any one of these: the amount is 5000 Taka or more, or the amount is 9000 Taka or more, then approve it.',
  );
  assert.equal(tree.any.length, 2);
});

test('a spoken list: "three things: ..."', () => {
  const tree = when(
    'If three things come together: the amount is 5000 Taka or more, the customer segment is '
    + 'SALARIED, and the customer is a student, then approve it.',
  );
  assert.equal(tree.all.length, 3);
});

// --- values ----------------------------------------------------------------

test('numbers are in digits, exactly as written', () => {
  assert.deepEqual(when('If the amount is 50000 Taka or more, then approve it.'), {
    fact: 'event.amount', op: 'gte', value: 50000,
  });
  assert.deepEqual(when('If the amount is -5 Taka or more, then approve it.'), {
    fact: 'event.amount', op: 'gte', value: -5,
  });
});

test('open text values are quoted, exactly', () => {
  assert.deepEqual(when('If the merchant category is "GROCERY", then approve it.'), {
    fact: 'event.merchant.category', op: 'eq', value: 'GROCERY',
  });
  assert.deepEqual(when('If the source country is "AE", then approve it.'), {
    fact: 'event.source_country', op: 'eq', value: 'AE',
  });
});

test('published enum values may be said in plain words', () => {
  assert.deepEqual(when('If the customer segment is elderly customers, then approve it.'), {
    fact: 'event.customer.segment', op: 'eq', value: 'ELDERLY',
  });
  assert.deepEqual(when('If the customer age band is aged 60 or more, then approve it.'), {
    fact: 'event.customer.age_band', op: 'eq', value: '60+',
  });
  assert.deepEqual(when('If the rail is sent by RTGS, then approve it.'), {
    fact: 'event.rail', op: 'eq', value: 'RTGS',
  });
  assert.deepEqual(when('If the entry mode is at a point of sale, then approve it.'), {
    fact: 'event.entry_mode', op: 'eq', value: 'POS',
  });
});

test('booleans are true and false, null is null', () => {
  assert.deepEqual(when('If the login succeeded is true, then approve it.'), {
    fact: 'event.success', op: 'eq', value: true,
  });
  assert.deepEqual(when('If the login succeeded is false, then approve it.'), {
    fact: 'event.success', op: 'eq', value: false,
  });
});

test('a type is named when it differs: "the number 1"', () => {
  assert.deepEqual(
    when('If the payee is new is equal to the number 1, then approve it.'),
    { fact: 'counterparty.is_new', op: 'eq', value: 1 },
  );
});

// --- outcomes --------------------------------------------------------------

test('the decision words: approve, hold it for the analysts, decline it', () => {
  assert.equal(then('If the amount is 5000 Taka or more, then approve it.').decision, 'APPROVE');
  assert.equal(
    then('If the amount is 5000 Taka or more, then hold it for the analysts.').decision, 'HOLD',
  );
  assert.equal(then('If the amount is 5000 Taka or more, then decline it.').decision, 'DECLINE');
});

test('the reason words: as an account takeover, with no fraud reason', () => {
  assert.equal(
    then('If the amount is 5000 Taka or more, then decline it as an account takeover.').reason,
    'ACCOUNT_TAKEOVER',
  );
  assert.equal(
    then('If the amount is 5000 Taka or more, then decline it as mule activity.').reason,
    'MULE_ACTIVITY',
  );
  assert.equal(
    then('If the amount is 5000 Taka or more, then decline it as a social engineering scam.').reason,
    'SOCIAL_ENGINEERING_SCAM',
  );
  assert.equal(
    then('If the amount is 5000 Taka or more, then decline it as card testing.').reason,
    'CARD_TESTING',
  );
  assert.equal(
    then('If the amount is 5000 Taka or more, then decline it as a dormant reactivation.').reason,
    'DORMANT_REACTIVATION',
  );
  assert.equal(
    then('If the amount is 5000 Taka or more, then approve it with no fraud reason.').reason,
    'NONE',
  );
});

test('freeze: "and freeze the account"', () => {
  const frozen = then(
    'If the amount is 5000 Taka or more, then decline it as an account takeover and freeze the account.',
  );
  assert.equal(frozen.freeze, true);

  const plain = then('If the amount is 5000 Taka or more, then decline it as an account takeover.');
  assert.equal(plain.freeze, undefined);
});

test('stop: "don\'t check any further rules" and "keep checking the rest"', () => {
  assert.equal(
    compile('If the amount is 5000 Taka or more, then decline it and don\'t check any further rules.').stop,
    true,
  );
  assert.equal(
    compile('If the amount is 5000 Taka or more, then decline it and keep checking the rest.').stop,
    false,
  );
});

// --- the outcome may come first --------------------------------------------

test('the outcome may be said before the condition', () => {
  const rule = compile(
    'Decline it as an account takeover and freeze the account when three things come together: '
    + 'the customer\'s latest SIM swap was 60 minutes ago or less, it\'s a transfer to a payee this '
    + 'customer has never paid before, and either the amount is at least 50000 Taka or this account '
    + 'already made at least 1 outgoing payment (a transfer, MFS cash-out, card payment or bill '
    + 'payment) in the 10 minutes before this one. Once that matches, don\'t check any further rules.',
  );

  assert.deepEqual(rule.then, {
    decision: 'DECLINE', reason: 'ACCOUNT_TAKEOVER', freeze: true,
  });
  assert.equal(rule.stop, true);
  assert.deepEqual(rule.when, {
    all: [
      { fact: 'f.mins_since_sim_swap', op: 'lte', value: 60 },
      { fact: 'counterparty.is_new', op: 'eq', value: true },
      {
        any: [
          { fact: 'event.amount', op: 'gte', value: 50000 },
          { fact: 'f.out_count_10m', op: 'gte', value: 1 },
        ],
      },
    ],
  });
});

// --- the keyword table ------------------------------------------------------

test('every event field keyword is reachable by its meaning', () => {
  const cases = [
    ['the event type is TRANSFER', 'event.type'],
    ['the amount is 100 Taka', 'event.amount'],
    ['the account is A-113', 'event.account_id'],
    ['the customer id is C-113', 'event.customer.id'],
    ['the customer segment is SALARIED', 'event.customer.segment'],
    ['the customer age band is 26-35', 'event.customer.age_band'],
    ['the customer account age is 1460', 'event.customer.account_age_days'],
    ['the customer last active days is 1', 'event.customer.last_active_days'],
    ['the customer average monthly outgoing is 30000', 'event.customer.avg_monthly_out'],
    ['the customer home city is Rajshahi', 'event.customer.home_geo'],
    ['the geo is Dhaka', 'event.geo'],
    ['the device is D-ff02', 'event.device_id'],
    ['the rail is NPSB', 'event.rail'],
    ['the memo is "invest bonus"', 'event.memo'],
    ['the payee account is X-771', 'event.counterparty.account_id'],
    ["the payee's bank is Eastern Bank", 'event.counterparty.bank'],
    ["the payee's name is Rakib Traders", 'event.counterparty.name'],
    ['the agent is AG-1', 'event.agent_id'],
    ['the card is CD-1', 'event.card_id'],
    ['the merchant is M-1', 'event.merchant.id'],
    ['the merchant category is GROCERY', 'event.merchant.category'],
    ['the merchant country is BD', 'event.merchant.country'],
    ['the entry mode is ONLINE', 'event.entry_mode'],
    ['the biller category is ELECTRICITY', 'event.biller_category'],
    ['the source is ACME Corp', 'event.source'],
    ['the source country is AE', 'event.source_country'],
    ['the old device is D-1', 'event.old_device_id'],
    ['the new device is D-2', 'event.new_device_id'],
    ['the method is SMS_OTP', 'event.method'],
    ['the beneficiary account is X-9', 'event.beneficiary.account_id'],
    ['the referenced seq is 2', 'event.ref_seq'],
    ['the verdict is FRAUD', 'event.verdict'],
  ];

  for (const [phrase, expected] of cases) {
    const tree = parseCondition(`if ${phrase}`);
    assert.equal(tree.fact, expected, phrase);
  }
});

test('every built-in fact is reachable by its meaning', () => {
  const cases = [
    ['the available balance is 80000', 'account.balance'],
    ['the hour of the day it happened is 23', 'txn.hour'],
    ['it happened in the home city', 'txn.geo_is_home'],
    ['the percentage of the monthly average is 50', 'txn.amount_pct_of_monthly_avg'],
    ['the payee is new', 'counterparty.is_new'],
    ['days since the customer first paid this payee is 3', 'counterparty.first_seen_days'],
    ['the payee is a confirmed fraudster', 'counterparty.confirmed_fraud'],
    [
      'the minutes since the customer last added this payee as a beneficiary is 10',
      'counterparty.mins_since_beneficiary_add',
    ],
  ];

  for (const [phrase, expected] of cases) {
    const tree = parseCondition(`if ${phrase}`);
    assert.equal(tree.fact, expected, phrase);
  }
});

test('a phrase the table does not define reads a missing fact', () => {
  const tree = when('If the risk score is 7000, then decline it.');
  assert.ok(tree.fact.startsWith('f.undefined.'), tree.fact);
  assert.equal(tree.op, 'eq');
  assert.equal(tree.value, 7000);
});

test('the geo compared against the home geo folds into the one boolean', () => {
  const negated = when('If the geo is not equal to the home city, then decline it.');
  assert.equal(negated.fact, 'txn.geo_is_home');
  assert.equal(negated.op, 'eq');
  assert.equal(negated.value, false);

  const affirmed = when('If the geo is equal to the home district, then decline it.');
  assert.equal(affirmed.fact, 'txn.geo_is_home');
  assert.equal(affirmed.op, 'eq');
  assert.equal(affirmed.value, true);
});

test('a filter inside the fact description does not beat the comparison', () => {
  // "at most 100 Taka" filters the payments that count; "is 3 or more" is the
  // comparison the rule makes.
  const tree = when(
    'If the number of card payments of the same card of at most 100 Taka in the '
    + '10 minutes before this one is 3 or more, then decline it.',
  );
  assert.equal(tree.fact, 'f.small_card_10m');
  assert.equal(tree.op, 'gte');
  assert.equal(tree.value, 3);
});
