/**
 * Check the §7 and §8.4 contract against the running service.
 *
 *   node scripts/checks/checkContractLive.js http://127.0.0.1:3000
 *
 * Each case states what the spec says the answer must be, so a wrong answer
 * says what is wrong rather than only that something is wrong.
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

async function post(event) {
  const response = await fetch(`${BASE}/decide`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(event),
  });
  return { status: response.status, body: await response.json().catch(() => null) };
}

const FULL_CONFIG = {
  night_start: '2026-12-10T22:00:00+06:00',
  night_end: '2026-12-11T06:00:00+06:00',
  hold_capacity_per_hour: 50,
  gap_timeout_ms: 1500,
  accounts: [{ account_id: 'A-1', customer_id: 'C-1', balance: 80000 }],
  rules: {
    version: 'R-1',
    default: { decision: 'APPROVE', reason: 'NONE' },
    rules: [],
  },
};

const start = (sessionId, config = FULL_CONFIG, extra = {}) => ({
  session_id: sessionId,
  seq: 1,
  ts: '2026-12-10T22:30:00+06:00',
  received_at: '2026-12-10T22:30:00+06:00',
  type: 'SESSION_START',
  config: structuredClone(config),
  ...extra,
});

// --- 1. every required SESSION_START field ---------------------------------

const CONFIG_CASES = [
  ['received_at', (s) => { delete s.received_at; }],
  ['config.night_start', (s) => { delete s.config.night_start; }],
  ['config.night_end', (s) => { delete s.config.night_end; }],
  ['config.hold_capacity_per_hour', (s) => { delete s.config.hold_capacity_per_hour; }],
  ['config.gap_timeout_ms', (s) => { delete s.config.gap_timeout_ms; }],
];

for (const [field, strip] of CONFIG_CASES) {
  const sessionId = `BUG-CFG-${field.replace(/\W/g, '-')}-${Date.now()}`;
  const event = start(sessionId);
  strip(event);
  const result = await post(event);
  check(`SESSION_START without ${field} is 400 MISSING_FIELD`,
    result.status === 400 && result.body?.error === 'MISSING_FIELD',
    result);
}

// --- 2. every required TRANSFER field ---------------------------------------

const TRANSFER_CASES = [
  ['received_at', (e) => { delete e.received_at; }],
  ['counterparty.first_seen', (e) => { delete e.counterparty.first_seen; }],
  ['customer.segment', (e) => { e.customer.segment = null; }],
];

for (const [field, strip] of TRANSFER_CASES) {
  const sessionId = `BUG-XFER-${field.replace(/\W/g, '-')}-${Date.now()}`;
  await post(start(sessionId));
  const event = {
    session_id: sessionId, seq: 2, ts: '2026-12-10T22:35:00+06:00',
    received_at: '2026-12-10T22:35:00+06:00',
    type: 'TRANSFER', account_id: 'A-1', amount: 15000, rail: 'NPSB',
    device_id: 'D-1', geo: 'Dhaka',
    customer: { id: 'C-1', segment: 'SALARIED', age_band: '26-35' },
    counterparty: { account_id: 'X-1', bank: 'Bank', name: 'Shop', first_seen: null },
  };
  strip(event);
  const result = await post(event);
  check(`TRANSFER without ${field} is 400 MISSING_FIELD`,
    result.status === 400 && result.body?.error === 'MISSING_FIELD',
    result);
}

// --- 3. the ledger bug ------------------------------------------------------

const LEDGER = `BUG-LEDGER-${Date.now()}`;
await post(start(LEDGER));

const noFirstSeen = {
  session_id: LEDGER, seq: 2, ts: '2026-12-10T22:35:00+06:00',
  received_at: '2026-12-10T22:35:00+06:00',
  type: 'TRANSFER', account_id: 'A-1', amount: 15000, rail: 'NPSB',
  device_id: 'D-1', geo: 'Dhaka',
  customer: { id: 'C-1', segment: 'SALARIED', age_band: '26-35' },
  counterparty: { account_id: 'X-1', bank: 'Bank', name: 'Shop' },
};
const rejected = await post(noFirstSeen);
check('a transfer without first_seen is 400 MISSING_FIELD',
  rejected.status === 400 && rejected.body?.error === 'MISSING_FIELD',
  rejected);

const corrected = { ...noFirstSeen, counterparty: { ...noFirstSeen.counterparty, first_seen: null } };
const approved = await post(corrected);
check('the corrected transfer at the same seq is 200 APPROVE with balance 65000',
  approved.status === 200
  && approved.body?.decision === 'APPROVE'
  && approved.body?.balance_after === 65000,
  approved);

const duplicate = await post(corrected);
check('the duplicate replays the identical response and does not debit again',
  duplicate.status === 200
  && JSON.stringify(duplicate.body) === JSON.stringify(approved.body)
  && duplicate.body?.balance_after === 65000,
  duplicate);

// --- 4. impossible values ---------------------------------------------------

const BAD = `BUG-BAD-${Date.now()}`;
await post(start(BAD));

const badDate = {
  session_id: BAD, seq: 2, ts: '2026-12-10T22:35:00+06:00',
  received_at: '2026-12-10T22:35:00+06:00',
  type: 'TRANSFER', account_id: 'A-1', amount: 100, rail: 'NPSB',
  device_id: 'D-1', geo: 'Dhaka',
  customer: { id: 'C-1', segment: 'SALARIED', age_band: '26-35' },
  counterparty: { account_id: 'X-1', bank: 'Bank', name: 'Shop', first_seen: 'bad-date' },
};
const badDateResult = await post(badDate);
check('first_seen "bad-date" is 400 INVALID_FIELD',
  badDateResult.status === 400 && badDateResult.body?.error === 'INVALID_FIELD',
  badDateResult);

const impossibleTs = {
  ...badDate, seq: 3, ts: '2026-11-31T00:01:00+06:00', counterparty: { ...badDate.counterparty, first_seen: null },
};
const impossibleTsResult = await post(impossibleTs);
check('ts 2026-11-31T00:01:00+06:00 is 400 INVALID_FIELD',
  impossibleTsResult.status === 400 && impossibleTsResult.body?.error === 'INVALID_FIELD',
  impossibleTsResult);

// --- 5. the 422 paths --------------------------------------------------------

const BAD_RULES = 'this is not a rule at all, the desk never says that';

const start422 = `BUG-422-START-${Date.now()}`;
const startResult = await post(start(BAD_RULES ? start422 : start422, {
  ...FULL_CONFIG,
  rules: {
    version: 'R-1',
    default: { decision: 'APPROVE', reason: 'NONE' },
    rules: [{ id: 'R-X', priority: 10, enabled: true, text: BAD_RULES }],
  },
}));
check('a SESSION_START whose rules cannot be compiled is 422 COMPILATION_FAILED',
  start422 && startResult.status === 422
  && JSON.stringify(startResult.body) === '{"error":"COMPILATION_FAILED"}',
  startResult);

const start422Dup = await post(start(start422, {
  ...FULL_CONFIG,
  rules: {
    version: 'R-1',
    default: { decision: 'APPROVE', reason: 'NONE' },
    rules: [{ id: 'R-X', priority: 10, enabled: true, text: BAD_RULES }],
  },
}));
check('the identical duplicate gets the same cached 422',
  start422Dup.status === 422
  && JSON.stringify(start422Dup.body) === '{"error":"COMPILATION_FAILED"}',
  start422Dup);

const afterStart422 = await post({
  session_id: start422, seq: 2, ts: '2026-12-10T22:35:00+06:00',
  received_at: '2026-12-10T22:35:00+06:00',
  type: 'TRANSFER', account_id: 'A-1', amount: 1000, rail: 'NPSB',
  device_id: 'D-1', geo: 'Dhaka',
  customer: { id: 'C-1', segment: 'SALARIED', age_band: '26-35' },
  counterparty: { account_id: 'X-1', bank: 'Bank', name: 'Shop', first_seen: null },
});
check('after a failed SESSION_START the night uses the ruleset default',
  afterStart422.status === 200 && afterStart422.body?.decision === 'APPROVE',
  afterStart422);

const update422 = `BUG-422-UPDATE-${Date.now()}`;
await post(start(update422));
const updateResult = await post({
  session_id: update422, seq: 2, ts: '2026-12-10T22:35:00+06:00',
  received_at: '2026-12-10T22:35:00+06:00',
  type: 'RULES_UPDATE',
  rules: {
    version: 'R-2',
    default: { decision: 'APPROVE', reason: 'NONE' },
    rules: [{ id: 'R-X', priority: 10, enabled: true, text: BAD_RULES }],
  },
});
check('a RULES_UPDATE whose rules cannot be compiled is 422 COMPILATION_FAILED',
  updateResult.status === 422
  && JSON.stringify(updateResult.body) === '{"error":"COMPILATION_FAILED"}',
  updateResult);

const update422Dup = await post({
  session_id: update422, seq: 2, ts: '2026-12-10T22:35:00+06:00',
  received_at: '2026-12-10T22:35:00+06:00',
  type: 'RULES_UPDATE',
  rules: {
    version: 'R-2',
    default: { decision: 'APPROVE', reason: 'NONE' },
    rules: [{ id: 'R-X', priority: 10, enabled: true, text: BAD_RULES }],
  },
});
check('the identical duplicate of a failed update gets the same cached 422',
  update422Dup.status === 422
  && JSON.stringify(update422Dup.body) === '{"error":"COMPILATION_FAILED"}',
  update422Dup);

const afterUpdate422 = await post({
  session_id: update422, seq: 3, ts: '2026-12-10T22:36:00+06:00',
  received_at: '2026-12-10T22:36:00+06:00',
  type: 'TRANSFER', account_id: 'A-1', amount: 1000, rail: 'NPSB',
  device_id: 'D-1', geo: 'Dhaka',
  customer: { id: 'C-1', segment: 'SALARIED', age_band: '26-35' },
  counterparty: { account_id: 'X-1', bank: 'Bank', name: 'Shop', first_seen: null },
});
check('after a failed RULES_UPDATE the previous ruleset stays in force',
  afterUpdate422.status === 200 && afterUpdate422.body?.decision === 'APPROVE',
  afterUpdate422);

console.log('');
console.log(failures === 0 ? 'every reported bug is fixed' : `${failures} check(s) still fail`);
process.exitCode = failures === 0 ? 0 : 1;
