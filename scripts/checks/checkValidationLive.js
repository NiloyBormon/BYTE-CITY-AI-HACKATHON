/**
 * Extra edge cases for the §7 / §8.4 validation rules.
 *
 *   node scripts/checks/checkValidationLive.js http://127.0.0.1:3000
 *
 * These go beyond checkContractLive.js: leap days, month lengths, the
 * nullable exceptions, and the enum and number rules.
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

const CONFIG = {
  night_start: '2026-12-10T22:00:00+06:00',
  night_end: '2026-12-11T06:00:00+06:00',
  hold_capacity_per_hour: 50,
  gap_timeout_ms: 1500,
  accounts: [{ account_id: 'A-1', customer_id: 'C-1', balance: 80000 }],
  rules: { version: 'R-1', default: { decision: 'APPROVE', reason: 'NONE' }, rules: [] },
};

const sessionId = `EDGE-${Date.now()}`;

const start = () => ({
  session_id: sessionId,
  seq: 1,
  ts: '2026-12-10T22:30:00+06:00',
  received_at: '2026-12-10T22:30:00+06:00',
  type: 'SESSION_START',
  config: structuredClone(CONFIG),
});

const transfer = (seq, overrides = {}) => ({
  session_id: sessionId,
  seq,
  ts: '2026-12-10T23:00:00+06:00',
  received_at: '2026-12-10T23:00:00+06:00',
  type: 'TRANSFER',
  account_id: 'A-1',
  amount: 100,
  rail: 'NPSB',
  device_id: 'D-1',
  geo: 'Dhaka',
  customer: { id: 'C-1', segment: 'SALARIED', age_band: '26-35' },
  counterparty: { account_id: 'X-1', bank: 'B', name: 'N', first_seen: null },
  ...overrides,
});

await post(start());

// --- calendar dates ---------------------------------------------------------

const at = (seq, ts) => post({ ...transfer(seq), ts, received_at: ts });

check('leap day 2024-02-29 is accepted', (await at(2, '2024-02-29T12:00:00+06:00')).status === 200);
check('2026-02-29 (not a leap year) is 400 INVALID_FIELD',
  (await at(3, '2026-02-29T12:00:00+06:00')).body?.error === 'INVALID_FIELD');
check('2026-04-31 (April has 30 days) is 400 INVALID_FIELD',
  (await at(4, '2026-04-31T12:00:00+06:00')).body?.error === 'INVALID_FIELD');
check('2026-01-31 (January has 31 days) is accepted',
  (await at(5, '2026-01-31T12:00:00+06:00')).status === 200);
check('hour 25 is 400 INVALID_FIELD',
  (await at(6, '2026-01-31T25:00:00+06:00')).body?.error === 'INVALID_FIELD');
check('minute 60 is 400 INVALID_FIELD',
  (await at(7, '2026-01-31T12:60:00+06:00')).body?.error === 'INVALID_FIELD');
check('a timestamp without the +06:00 offset is 400 INVALID_FIELD',
  (await post({ ...transfer(8), ts: '2026-12-10T23:00:00', received_at: '2026-12-10T23:00:00' })).body?.error === 'INVALID_FIELD');
check('a timestamp with milliseconds is 400 INVALID_FIELD',
  (await post({ ...transfer(9), ts: '2026-12-10T23:00:00.500+06:00', received_at: '2026-12-10T23:00:00.500+06:00' })).body?.error === 'INVALID_FIELD');

// --- counterparty.first_seen ------------------------------------------------

const payee = (firstSeen) => ({ account_id: 'X-1', bank: 'B', name: 'N', first_seen: firstSeen });

check('first_seen 2024-02-29 (a real leap day) is accepted',
  (await post(transfer(10, { counterparty: payee('2024-02-29') }))).status === 200);
check('first_seen 2026-02-29 is 400 INVALID_FIELD',
  (await post(transfer(11, { counterparty: payee('2026-02-29') }))).body?.error === 'INVALID_FIELD');
check('first_seen 2026-13-01 (month 13) is 400 INVALID_FIELD',
  (await post(transfer(12, { counterparty: payee('2026-13-01') }))).body?.error === 'INVALID_FIELD');
check('first_seen 2026-01-32 is 400 INVALID_FIELD',
  (await post(transfer(13, { counterparty: payee('2026-01-32') }))).body?.error === 'INVALID_FIELD');
check('first_seen null is accepted',
  (await post(transfer(14, { counterparty: payee(null) }))).status === 200);

// --- the nullable exceptions ------------------------------------------------

check('memo omitted is accepted', (await post(transfer(15))).status === 200);
check('memo null is accepted', (await post(transfer(16, { memo: null }))).status === 200);
check('memo with text is accepted', (await post(transfer(17, { memo: 'rent' }))).status === 200);

// --- enums and numbers ------------------------------------------------------

check('customer.segment null is 400 MISSING_FIELD',
  (await post(transfer(18, { customer: { id: 'C-1', segment: null, age_band: '26-35' } }))).body?.error === 'MISSING_FIELD');
check('customer.segment garbage is 400 INVALID_FIELD',
  (await post(transfer(19, { customer: { id: 'C-1', segment: 'NOPE', age_band: '26-35' } }))).body?.error === 'INVALID_FIELD');
check('customer.id null is 400 MISSING_FIELD',
  (await post(transfer(20, { customer: { id: null, segment: 'SALARIED' } }))).body?.error === 'MISSING_FIELD');
check('amount 0 is 400 INVALID_FIELD', (await post(transfer(21, { amount: 0 }))).body?.error === 'INVALID_FIELD');
check('amount -5 is 400 INVALID_FIELD', (await post(transfer(22, { amount: -5 }))).body?.error === 'INVALID_FIELD');
check('amount 1500.5 is 400 INVALID_FIELD', (await post(transfer(23, { amount: 1500.5 }))).body?.error === 'INVALID_FIELD');
check('rail BEACON is 400 INVALID_FIELD', (await post(transfer(24, { rail: 'BEACON' }))).body?.error === 'INVALID_FIELD');

// --- a 400 leaves the sequence slot free ------------------------------------

// The seq right after the last accepted one: the 400 above did not consume
// it, so the corrected event can use it. Seven transfers of 100 were
// accepted before this, so the balance is 80000 - 700.
const filler = await post(transfer(25, { amount: 777 }));
check('a seq left free by a 400 can be used by a later event', filler.status === 200);
check('that later event was decided normally', filler.body?.decision === 'APPROVE');
check('that later event was debited once', filler.body?.balance_after === 80000 - 700 - 777);

console.log('');
console.log(failures === 0 ? 'all extra edge cases pass' : `${failures} extra check(s) failed`);
process.exitCode = failures === 0 ? 0 : 1;
