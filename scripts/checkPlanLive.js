/**
 * Verify the expectations written in docs/MANUAL_TEST_PLAN.md.
 *
 *   node scripts/checkPlanLive.js https://your-service.onrender.com
 *
 * The plan is what a human runs by hand. If an expectation in it is wrong,
 * the person following it concludes the service is broken when it is not.
 * This script runs the same cases and checks the documented outcomes.
 */

const BASE = (process.argv[2] ?? 'http://127.0.0.1:3000').replace(/\/+$/, '');

let failures = 0;

function check(name, condition, detail) {
  if (condition) {
    console.log(`PASS  ${name}`);
  } else {
    failures += 1;
    console.log(`FAIL  ${name}`);
    if (detail !== undefined) console.log(`      got: ${JSON.stringify(detail)}`);
  }
}

async function post(event, raw = false) {
  const response = await fetch(`${BASE}/decide`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: raw ? event : JSON.stringify(event),
  });
  return { status: response.status, body: await response.json().catch(() => null) };
}

const start = (sessionId, config = {}) => ({
  session_id: sessionId,
  seq: 1,
  ts: '2026-12-10T22:30:00+06:00',
  received_at: '2026-12-10T22:30:00+06:00',
  type: 'SESSION_START',
  config: {
    night_start: '2026-12-10T22:30:00+06:00',
  night_end: '2026-12-11T04:00:00+06:00',
  hold_capacity_per_hour: 50,
  gap_timeout_ms: 1500,
    accounts: [{ account_id: 'A-1', customer_id: 'C-1', balance: 80000 }],
    rules: { version: 'R-1', default: { decision: 'APPROVE', reason: 'NONE' }, rules: [] },
    ...config,
  },
});

const xfer = (sessionId, seq, amount, ts, extra = {}) => ({
  session_id: sessionId, seq, ts, received_at: ts, type: 'TRANSFER',
  account_id: 'A-1', customer: { id: 'C-1', segment: 'SALARIED', age_band: '26-35' }, amount,
  rail: 'NPSB', device_id: 'D-1', geo: 'Dhaka',
  counterparty: { account_id: 'X-1', bank: 'Eastern Bank', name: 'Shop', first_seen: null },
  ...extra,
});

// --- Group 3: the four decisions -------------------------------------------

await post(start('PLAN-DEC'));
const ack = await post({
  session_id: 'PLAN-DEC', seq: 2, ts: '2026-12-10T22:31:00+06:00',
  received_at: '2026-12-10T22:31:00+06:00',
  type: 'LOGIN',
  customer: { id: 'C-1' }, device_id: 'D-1', geo: 'Dhaka', success: true,
});
check('ACK for a non-money event',
  ack.status === 200 && ack.body.decision === 'ACK'
  && JSON.stringify(ack.body.reason_codes) === '["NONE"]',
  ack.body);

const approve = await post(xfer('PLAN-DEC', 3, 5000, '2026-12-10T22:32:00+06:00'));
check('APPROVE debits the sender (balance_after 75000)',
  approve.body.decision === 'APPROVE' && approve.body.balance_after === 75000,
  approve.body);

const salary = await post({
  session_id: 'PLAN-DEC', seq: 4, ts: '2026-12-10T22:33:00+06:00',
  received_at: '2026-12-10T22:33:00+06:00',
  type: 'SALARY_CREDIT',
  account_id: 'A-1', customer: { id: 'C-1' }, amount: 20000, source: 'ACME Corp',
});
check('money in is credited (balance_after 95000)',
  salary.body.decision === 'APPROVE' && salary.body.balance_after === 95000,
  salary.body);

const poor = await post(xfer('PLAN-DEC', 5, 999999, '2026-12-10T22:34:00+06:00'));
check('DECLINE for insufficient funds, balance unchanged',
  poor.body.decision === 'DECLINE'
  && JSON.stringify(poor.body.reason_codes) === '["INSUFFICIENT_FUNDS"]'
  && poor.body.balance_after === 95000,
  poor.body);

// --- Group 4: idempotency --------------------------------------------------

await post(start('PLAN-IDEM'));
const first = await post(xfer('PLAN-IDEM', 2, 5000, '2026-12-10T22:31:00+06:00'));
const second = await post(xfer('PLAN-IDEM', 2, 5000, '2026-12-10T22:31:00+06:00'));
check('a duplicate replays the identical response',
  JSON.stringify(first.body) === JSON.stringify(second.body)
  && first.body.balance_after === 75000,
  { first: first.body, second: second.body });

const conflict = await post(xfer('PLAN-IDEM', 2, 6000, '2026-12-10T22:31:00+06:00'));
check('a conflicting payload is 409 PAYLOAD_MISMATCH',
  conflict.status === 409 && conflict.body.error === 'PAYLOAD_MISMATCH',
  conflict.body);

// --- Group 5: the gap timer -------------------------------------------------

await post(start('PLAN-ORDER', { gap_timeout_ms: 1500 }));
const skipped = await post({
  session_id: 'PLAN-ORDER', seq: 5, ts: '2026-12-10T22:36:00+06:00',
  received_at: '2026-12-10T22:36:00+06:00',
  type: 'SIM_SWAP',
  customer: { id: 'C-1' },
});
check('a missing seq is skipped and the next one is processed',
  skipped.status === 200 && skipped.body.decision === 'ACK',
  skipped.body);

const late = await post({
  session_id: 'PLAN-ORDER', seq: 4, ts: '2026-12-10T22:34:00+06:00',
  received_at: '2026-12-10T22:34:00+06:00',
  type: 'LOGIN',
  customer: { id: 'C-1' }, device_id: 'D-1', geo: 'Dhaka', success: true,
});
check('a late arrival of a skipped seq is 409 STALE_SEQ',
  late.status === 409 && late.body.error === 'STALE_SEQ',
  late.body);

// --- Group 6: the rule engine ----------------------------------------------

const HOLD_RULE = 'If the customer has failed to log in 2 or more times in the 45 minutes '
  + 'before this event, and their SIM was swapped 60 minutes ago or less, hold it for '
  + 'the analysts as an account takeover, and keep checking the rest.';

await post(start('PLAN-RULE', {
  rules: {
    version: 'R-1',
    default: { decision: 'APPROVE', reason: 'NONE' },
    rules: [{ id: 'R-ATO-03', priority: 20, enabled: true, text: HOLD_RULE }],
  },
}));
await post({
  session_id: 'PLAN-RULE', seq: 2, ts: '2026-12-10T22:32:00+06:00',
  received_at: '2026-12-10T22:32:00+06:00',
  type: 'LOGIN',
  customer: { id: 'C-1' }, device_id: 'D-1', geo: 'Dhaka', success: false,
});
await post({
  session_id: 'PLAN-RULE', seq: 3, ts: '2026-12-10T22:33:00+06:00',
  received_at: '2026-12-10T22:33:00+06:00',
  type: 'LOGIN',
  customer: { id: 'C-1' }, device_id: 'D-1', geo: 'Dhaka', success: false,
});
await post({
  session_id: 'PLAN-RULE', seq: 4, ts: '2026-12-10T22:34:00+06:00',
  received_at: '2026-12-10T22:34:00+06:00',
  type: 'SIM_SWAP',
  customer: { id: 'C-1' },
});
const hold = await post(xfer('PLAN-RULE', 5, 15000, '2026-12-10T22:35:00+06:00', {
  customer: {
    id: 'C-1', segment: 'SALARIED', age_band: '26-35',
    avg_monthly_out: 30000, home_geo: 'Rajshahi',
  },
  device_id: 'D-ff02',
  counterparty: {
    account_id: 'X-771', bank: 'Eastern Bank',
    name: 'Rakib Traders', first_seen: null,
  },
  memo: 'invest bonus',
}));
check('the rule fires: HOLD / ACCOUNT_TAKEOVER / R-ATO-03 / balance 65000',
  hold.body.decision === 'HOLD'
  && JSON.stringify(hold.body.reason_codes) === '["ACCOUNT_TAKEOVER"]'
  && JSON.stringify(hold.body.matched_rules) === '["R-ATO-03"]'
  && hold.body.balance_after === 65000,
  hold.body);

check('the facts hold the two features the rule read',
  hold.body.facts?.['f.failed_logins_45m'] === 2
  && hold.body.facts?.['f.mins_since_sim_swap'] === 1,
  hold.body.facts);

// The freeze rule.
await post({
  session_id: 'PLAN-RULE', seq: 6, ts: '2026-12-10T22:36:00+06:00',
  received_at: '2026-12-10T22:36:00+06:00',
  type: 'RULES_UPDATE',
  rules: {
    version: 'R-2',
    default: { decision: 'APPROVE', reason: 'NONE' },
    rules: [{
      id: 'R-FRZ', priority: 5, enabled: true,
      text: 'If the customer SIM was swapped 60 minutes ago or less, then decline it as an account takeover and freeze the account.',
    }],
  },
});
const declined = await post(xfer('PLAN-RULE', 7, 100, '2026-12-10T22:37:00+06:00'));
check('a DECLINE with a freeze reports the FREEZE action',
  declined.body.decision === 'DECLINE'
  && JSON.stringify(declined.body.matched_rules) === '["R-FRZ"]'
  && declined.body.actions?.[0]?.type === 'FREEZE'
  && declined.body.actions?.[0]?.account_id === 'A-1',
  declined.body);

const frozen = await post(xfer('PLAN-RULE', 8, 100, '2026-12-10T22:38:00+06:00'));
check('a frozen account declines money out with ACCOUNT_FROZEN',
  frozen.body.decision === 'DECLINE'
  && JSON.stringify(frozen.body.reason_codes) === '["ACCOUNT_FROZEN"]',
  frozen.body);

const credit = await post({
  session_id: 'PLAN-RULE', seq: 9, ts: '2026-12-10T22:39:00+06:00',
  received_at: '2026-12-10T22:39:00+06:00',
  type: 'SALARY_CREDIT',
  account_id: 'A-1', customer: { id: 'C-1' }, amount: 5000, source: 'ACME Corp',
});
check('money in is still credited into a frozen account',
  credit.body.decision === 'APPROVE' && credit.body.balance_after === 70000,
  credit.body);

// --- Group 7: hold capacity -------------------------------------------------

await post(start('PLAN-CAP', {
  hold_capacity_per_hour: 2,
  rules: {
    version: 'R-1',
    default: { decision: 'APPROVE', reason: 'NONE' },
    rules: [{
      id: 'R-HOLD', priority: 10, enabled: true,
      text: 'If the amount is 1000 Taka or more, then hold it for the analysts as a suspicious payment.',
    }],
  },
}));
const cap1 = await post(xfer('PLAN-CAP', 2, 1000, '2026-12-10T22:32:00+06:00'));
const cap2 = await post(xfer('PLAN-CAP', 3, 1000, '2026-12-10T22:33:00+06:00'));
const cap3 = await post(xfer('PLAN-CAP', 4, 1000, '2026-12-10T22:34:00+06:00'));
check('the first two holds are HOLD',
  cap1.body.decision === 'HOLD' && cap2.body.decision === 'HOLD',
  { cap1: cap1.body.decision, cap2: cap2.body.decision });
check('the third hold runs out of capacity and becomes APPROVE',
  cap3.body.decision === 'APPROVE'
  && JSON.stringify(cap3.body.reason_codes) === '["HOLD_CAPACITY_EXCEEDED"]',
  cap3.body);
check('the balance reflects all three transfers (77000)',
  cap3.body.balance_after === 77000,
  cap3.body.balance_after);

// --- Group 8: analyst verdicts ----------------------------------------------

const SUSPICIOUS = {
  version: 'R-1',
  default: { decision: 'APPROVE', reason: 'NONE' },
  rules: [{
    id: 'R-HOLD', priority: 10, enabled: true,
    text: 'If the amount is 1000 Taka or more, then hold it for the analysts as a suspicious payment.',
  }],
};

await post(start('PLAN-VERD', { rules: SUSPICIOUS }));
await post(xfer('PLAN-VERD', 2, 5000, '2026-12-10T22:31:00+06:00'));
const legit = await post({
  session_id: 'PLAN-VERD', seq: 3, ts: '2026-12-10T22:40:00+06:00',
  received_at: '2026-12-10T22:40:00+06:00',
  type: 'ANALYST_VERDICT', ref_seq: 2, verdict: 'LEGIT',
});
check('a LEGIT verdict is acknowledged', legit.body.decision === 'ACK', legit.body);

await post(start('PLAN-VERD2', { rules: SUSPICIOUS }));
const held = await post(xfer('PLAN-VERD2', 2, 5000, '2026-12-10T22:31:00+06:00'));
check('the held transfer reserved the money (balance 75000)',
  held.body.decision === 'HOLD' && held.body.balance_after === 75000,
  held.body);
await post({
  session_id: 'PLAN-VERD2', seq: 3, ts: '2026-12-10T22:40:00+06:00',
  received_at: '2026-12-10T22:40:00+06:00',
  type: 'ANALYST_VERDICT', ref_seq: 2, verdict: 'FRAUD',
});
const afterFraud = await post(xfer('PLAN-VERD2', 4, 100, '2026-12-10T22:41:00+06:00'));
check('a FRAUD verdict released the reservation (80000 less the 100 just spent)',
  afterFraud.body.balance_after === 79900,
  afterFraud.body.balance_after);

// --- Group 9: isolation ------------------------------------------------------

await post(start('PLAN-ISO-A'));
await post(start('PLAN-ISO-B'));
const fromA = await post(xfer('PLAN-ISO-A', 2, 5000, '2026-12-10T22:31:00+06:00'));
const fromB = await post(xfer('PLAN-ISO-B', 2, 1000, '2026-12-10T22:31:00+06:00'));
check('session A spends 5000 (balance 75000)',
  fromA.body.balance_after === 75000, fromA.body.balance_after);
check('session B spends 1000 and never saw A (balance 79000)',
  fromB.body.balance_after === 79000, fromB.body.balance_after);

await post({
  session_id: 'PLAN-ISO-A', seq: 3, ts: '2026-12-10T22:32:00+06:00',
  received_at: '2026-12-10T22:32:00+06:00',
  type: 'RULES_UPDATE',
  rules: {
    version: 'R-2',
    default: { decision: 'APPROVE', reason: 'NONE' },
    rules: [{
      id: 'R-BIG', priority: 10, enabled: true,
      text: 'If the amount is 5000 Taka or more, then decline it as a suspicious payment.',
    }],
  },
});
const inB = await post(xfer('PLAN-ISO-B', 3, 6000, '2026-12-10T22:32:00+06:00'));
check("A's new rule does not apply in B (APPROVE, balance 73000)",
  inB.body.decision === 'APPROVE' && inB.body.balance_after === 73000,
  inB.body);

// --- Group 10: rules updates ------------------------------------------------

await post(start('PLAN-RU'));
await post({
  session_id: 'PLAN-RU', seq: 2, ts: '2026-12-10T22:31:00+06:00',
  received_at: '2026-12-10T22:31:00+06:00',
  type: 'RULES_UPDATE',
  rules: {
    version: 'R-2',
    default: { decision: 'APPROVE', reason: 'NONE' },
    rules: [{
      id: 'R-NEW', priority: 10, enabled: true,
      text: 'If the amount is 5000 Taka or more, then decline it as a suspicious payment.',
    }],
  },
});
const afterUpdate = await post(xfer('PLAN-RU', 3, 6000, '2026-12-10T22:32:00+06:00'));
check('the new ruleset applies to the events that follow',
  afterUpdate.body.decision === 'DECLINE'
  && JSON.stringify(afterUpdate.body.matched_rules) === '["R-NEW"]',
  afterUpdate.body);

// A rule that names something the keyword table does not define reads a
// missing fact (Rule Language §1.6 item 5). It is a valid rule: it compiles,
// and it simply never matches. The previous ruleset is therefore replaced by
// a ruleset whose only rule cannot match, and the transfer falls through to
// the default.
const missingFact = await post({
  session_id: 'PLAN-RU', seq: 4, ts: '2026-12-10T22:33:00+06:00',
  received_at: '2026-12-10T22:33:00+06:00',
  type: 'RULES_UPDATE',
  rules: {
    version: 'R-MISSING-FACT',
    default: { decision: 'APPROVE', reason: 'NONE' },
    rules: [{
      id: 'R-X', priority: 10, enabled: true,
      text: 'If the flux capacitor is fluxing, then approve it.',
    }],
  },
});
check('a rule that reads a missing fact compiles and is acknowledged',
  missingFact.status === 200 && missingFact.body.decision === 'ACK',
  missingFact.body);

const neverMatches = await post(xfer('PLAN-RU', 5, 6000, '2026-12-10T22:34:00+06:00'));
check('a rule that reads a missing fact never matches',
  neverMatches.body.decision === 'APPROVE'
  && JSON.stringify(neverMatches.body.matched_rules) === '[]',
  neverMatches.body);

// A ruleset whose English cannot be turned into a rule at all is answered
// with 422 (Rule Language §1.8), and the previous ruleset stays in force.
const broken = await post({
  session_id: 'PLAN-RU', seq: 6, ts: '2026-12-10T22:35:00+06:00',
  received_at: '2026-12-10T22:35:00+06:00',
  type: 'RULES_UPDATE',
  rules: {
    version: 'R-BROKEN',
    default: { decision: 'APPROVE', reason: 'NONE' },
    rules: [{
      id: 'R-Y', priority: 10, enabled: true,
      text: 'The desk never says anything like this.',
    }],
  },
});
check('a ruleset that cannot be compiled is 422 COMPILATION_FAILED',
  broken.status === 422
  && JSON.stringify(broken.body) === '{"error":"COMPILATION_FAILED"}',
  broken.body);

const stillInForce = await post(xfer('PLAN-RU', 7, 6000, '2026-12-10T22:36:00+06:00'));
check('the previous ruleset stays in force after a broken update',
  stillInForce.body.decision === 'APPROVE'
  && JSON.stringify(stillInForce.body.matched_rules) === '[]',
  stillInForce.body);

console.log('');
console.log(failures === 0
  ? 'every expectation in the manual test plan holds'
  : `${failures} expectations in the manual test plan do not hold`);
process.exit(failures === 0 ? 0 : 1);
