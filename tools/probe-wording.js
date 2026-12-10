/**
 * Probe the rule compiler with the wordings the desk might use.
 *
 * This is a development harness, not a test. It prints what each rule text
 * compiles to, so the result can be read and checked against the keyword
 * table in Rule Language §2. Anything that fails to resolve is called out,
 * because an unresolved fact silently reads as missing at runtime and the
 * rule never fires.
 *
 *   node tools/probe-wording.js          the full wording list
 *   node tools/probe-wording.js --facts  also print the resolved keyword
 */

import { compileRule } from '../src/engine/ruleCompiler.js';
import { parseCondition } from '../src/engine/conditionParser.js';
import { resolveFact } from '../src/engine/factResolver.js';

const RULES = [
  // Card testing: small card payments, then a big one.
  'If the number of card payments of the same card of at most 100 Taka in the 10 minutes before this one is 3 or more, then decline it as card testing, and keep checking the rest.',
  'If the account has made at least 3 small card payments (of at most 100 Taka each) in the 10 minutes before this one, then decline it as card testing.',

  // Mule activity: many senders to one payee.
  'If the number of different accounts that sent money to the same payee account in the 30 minutes before this one is 3 or more, then hold it for the analysts as mule activity, and keep checking the rest.',
  'If there have been at least 5 distinct senders to this payee account in the last 30 minutes, then hold it for the analysts as mule activity.',

  // Dormant reactivation.
  'If the customer has been inactive for at least 300 days and the amount is 20000 Taka or more, then decline it as a dormant reactivation, and freeze the account.',
  'If the customer last active days is 400 or more, then hold it for the analysts as a dormant reactivation.',

  // Social engineering scam: a large memo.
  'If the memo contains any of these, ignoring case: prize, winner, lottery, then decline it as a social engineering scam, and keep checking the rest.',
  'If the transfer memo is exactly "Congratulations you won", then decline it as a social engineering scam.',

  // Beneficiary added, then paid.
  'If the minutes since the customer last added this payee as a beneficiary is 10 or less, then decline it as an account takeover, and keep checking the rest.',

  // A device shared by many people.
  'If the number of different customers who used the same device in the 60 minutes before this one is 3 or more, then hold it for the analysts as mule activity, and keep checking the rest.',

  // Enumerations.
  'If the rail is one of NPSB, BEFTN, RTGS, then decline it as a suspicious payment, and keep checking the rest.',
  'If the entry mode is not equal to ONLINE, then hold it for the analysts as card testing, and keep checking the rest.',
  'If the customer segment is one of STUDENT, SALARIED, then hold it for the analysts as a suspicious payment, and keep checking the rest.',

  // The amount against the average.
  'If the amount as a percentage of the monthly average is 200 or more, then hold it for the analysts as a suspicious payment, and keep checking the rest.',
  'If the available balance is less than 1000 Taka, then decline it as an insufficient balance, and keep checking the rest.',

  // Home geo.
  'If it happened in the home city, then approve it with no fraud reason, and keep checking the rest.',
  'If the geo is not equal to the home city, then hold it for the analysts as an account takeover, and keep checking the rest.',

  // The hour.
  'If the hour of the day it happened is 2 or more, then hold it for the analysts as a suspicious payment, and keep checking the rest.',

  // Deep nesting.
  'If both the amount is 10000 Taka or more and either the customer segment is STUDENT or the customer segment is ELDERLY, then hold it for the analysts as a social engineering scam, and keep checking the rest.',

  // A negation over a group.
  'If it is not the case that both the customer segment is STUDENT and the amount is 50000 Taka or more, then hold it for the analysts as a suspicious payment, and keep checking the rest.',

  // An empty group, said as the desk says it.
  'If all of an empty list of conditions are met, which is always true, then approve it with no fraud reason, and keep checking the rest.',
  'If one of an empty list of values, which is never true, then approve it with no fraud reason, and keep checking the rest.',

  // A missing fact.
  'If the risk score is missing or null, then hold it for the analysts as a suspicious payment, and keep checking the rest.',

  // Two rules, outcome first.
  'Hold it for the analysts as mule activity when three things come together: the number of senders to the payee account in the 30 minutes before this one is 3 or more, the amount is 25000 Taka or more, and the customer segment is BUSINESS. Once that matches, keep checking the rest.',
];

const PHRASES = [
  'the amount is -5 Taka or more',
  'the customer age band is aged 60 or more',
  'the payee is new',
  'the customer id is C-113',
  'the customer age band is 26-35',
  'the customer segment is elderly customers',
  'the rail is sent by RTGS',
  'the entry mode is at a point of sale',
  'the payee is new is equal to the number 1',
  'the login succeeded is true',
  'the customer last active days is 1',
  'the customer account age is 1460',
];

const showFacts = process.argv.includes('--facts');

let problems = 0;

for (const text of RULES) {
  console.log('---');
  console.log(text.length > 110 ? `${text.slice(0, 110)}...` : text);
  try {
    const rule = compileRule({ id: 'R-X', priority: 10, enabled: true, text });
    console.log('   when :', JSON.stringify(rule.when));
    console.log('   then :', JSON.stringify(rule.then), 'stop:', rule.stop);
    if (rule.when.fact && rule.when.fact.startsWith('f.undefined.')) {
      problems += 1;
      console.log('   >>> UNRESOLVED FACT');
    }
  } catch (error) {
    problems += 1;
    console.log('   >>> FAILED:', error.message);
  }
}

console.log('');

if (showFacts) {
  for (const phrase of PHRASES) {
    let resolved = null;
    let error = null;
    try {
      resolved = resolveFact(phrase);
    } catch (thrown) {
      error = thrown.message;
    }
    let tree = null;
    try {
      tree = parseCondition(`if ${phrase}`);
    } catch (thrown) {
      tree = `ERR ${thrown.message}`;
    }
    console.log(`--- ${phrase}`);
    console.log('    resolved:', resolved ?? `THROW ${error}`);
    console.log('    tree    :', JSON.stringify(tree));
  }
  console.log('');
}

console.log(problems === 0 ? 'every wording compiled' : `${problems} wording(s) did not resolve`);
