/**
 * Compile the three Night 0 rules and compare with the spec's expected forms.
 *
 * Run: node tools/check-compiler.js
 */

import { compileRule } from '../src/engine/ruleCompiler.js';

const R1_ATO02 =
  "If the customer's SIM was swapped 60 minutes ago or less, and it's a transfer " +
  "to a payee they have never paid before, and on top of both of those either the " +
  "amount is 50000 Taka or more or the account has already sent 1 or more outgoing " +
  "payments (transfers, MFS cash-outs, card payments or bill payments) in the 10 " +
  "minutes before this one, then decline it as an account takeover, freeze the " +
  "account, and don't check any further rules.";

const R2_ATO02 =
  "Decline it as an account takeover and freeze the account when three things come " +
  "together: the customer's latest SIM swap was 60 minutes ago or less, it's a " +
  "transfer to a payee this customer has never paid before, and either the amount is " +
  "at least 50000 Taka or this account already made at least 1 outgoing payment (a " +
  "transfer, MFS cash-out, card payment or bill payment) in the 10 minutes before " +
  "this one. Once that matches, don't check any further rules.";

const R2_ATO03 =
  "If the customer has failed to log in 2 or more times in the 45 minutes before this " +
  "event, and their SIM was swapped 60 minutes ago or less, hold it for the analysts " +
  "as an account takeover, and keep checking the rest.";

// The compiled forms printed in NIGHT_WATCH_SPEC.md §12.
const EXPECTED = {
  'R1-ATO-02': {
    id: 'R1-ATO-02',
    priority: 10,
    enabled: true,
    when: {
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
    },
    then: { decision: 'DECLINE', reason: 'ACCOUNT_TAKEOVER', freeze: true },
    stop: true,
  },
  'R2-ATO-02': {
    id: 'R2-ATO-02',
    priority: 10,
    enabled: true,
    when: {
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
    },
    then: { decision: 'DECLINE', reason: 'ACCOUNT_TAKEOVER', freeze: true },
    stop: true,
  },
  'R2-ATO-03': {
    id: 'R2-ATO-03',
    priority: 20,
    enabled: true,
    when: {
      all: [
        { fact: 'f.failed_logins_45m', op: 'gte', value: 2 },
        { fact: 'f.mins_since_sim_swap', op: 'lte', value: 60 },
      ],
    },
    then: { decision: 'HOLD', reason: 'ACCOUNT_TAKEOVER' },
    stop: false,
  },
};

const TEXTS = {
  'R1-ATO-02': R1_ATO02,
  'R2-ATO-02': R2_ATO02,
  'R2-ATO-03': R2_ATO03,
};

const show = (value) => JSON.stringify(value);

// The compiled rule carries two bookkeeping fields the spec's AST does not:
// "readable" and "matchable". Only the AST fields are compared, so the
// check still describes exactly the form §12 prints.
const AST_FIELDS = ['id', 'priority', 'enabled', 'when', 'then', 'stop'];

const astOf = (rule) => {
  const out = {};
  for (const field of AST_FIELDS) out[field] = rule[field];
  return out;
};

let failures = 0;

for (const [ruleId, expected] of Object.entries(EXPECTED)) {
  const actual = compileRule({
    id: ruleId,
    priority: expected.priority,
    enabled: true,
    text: TEXTS[ruleId],
  });

  if (JSON.stringify(astOf(actual)) === JSON.stringify(expected)) {
    console.log(`PASS  ${ruleId}`);
    continue;
  }

  failures += 1;
  console.log(`FAIL  ${ruleId}`);
  for (const key of ['when', 'then', 'stop']) {
    if (JSON.stringify(actual[key]) !== JSON.stringify(expected[key])) {
      console.log(`  ${key} expected: ${show(expected[key])}`);
      console.log(`  ${key} actual  : ${show(actual[key])}`);
    }
  }
}

console.log();
console.log(failures === 0 ? 'all compiler checks passed' : `${failures} rule(s) differ`);
process.exit(failures === 0 ? 0 : 1);
