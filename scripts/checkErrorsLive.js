/**
 * Check the error surface and idempotency against a live deployed service.
 *
 *   node scripts/checkErrorsLive.js https://your-service.onrender.com
 *
 * Every check states what it expects, so a failure says what is wrong rather
 * than just what failed.
 */

const BASE = (process.argv[2] ?? 'http://127.0.0.1:3000').replace(/\/+$/, '');
const SESSION = `LIVE-ERR-${Date.now()}`;

async function post(event, raw = false) {
  const response = await fetch(`${BASE}/decide`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: raw ? event : JSON.stringify(event),
  });
  return { status: response.status, body: await response.json().catch(() => null) };
}

let failures = 0;

function check(name, condition, detail) {
  if (condition) {
    console.log(`PASS  ${name}`);
  } else {
    failures += 1;
    console.log(`FAIL  ${name}`);
    if (detail) console.log(`      ${detail}`);
  }
}

const start = {
  session_id: SESSION,
  seq: 1,
  ts: '2026-12-10T22:30:00+06:00',
  received_at: '2026-12-10T22:30:00+06:00',
  type: 'SESSION_START',
  config: {
    night_start: '2026-12-10T22:30:00+06:00',
  night_end: '2026-12-11T04:00:00+06:00',
  hold_capacity_per_hour: 50,
  gap_timeout_ms: 1500,
    accounts: [{ account_id: 'A-113', customer_id: 'C-113', balance: 80000 }],
    rules: { version: 'R-1', default: { decision: 'APPROVE', reason: 'NONE' }, rules: [] },
  },
};

const startOutcome = await post(start);
check('SESSION_START is 200 ACK',
  startOutcome.status === 200 && startOutcome.body.decision === 'ACK',
  JSON.stringify(startOutcome));

const xfer = {
  session_id: SESSION, seq: 2, ts: '2026-12-10T22:35:00+06:00',
  received_at: '2026-12-10T22:35:00+06:00',
  type: 'TRANSFER',
  account_id: 'A-113', customer: { id: 'C-113' }, amount: 50000, rail: 'NPSB',
  device_id: 'D-1', geo: 'Dhaka',
  counterparty: { account_id: 'X-771', bank: 'Eastern Bank', name: 'Rakib Traders', first_seen: null },
};

const first = await post(xfer);
check('a money event answers with the full schema',
  first.status === 200
  && typeof first.body.decision === 'string'
  && Array.isArray(first.body.reason_codes)
  && Array.isArray(first.body.matched_rules)
  && Array.isArray(first.body.actions)
  && typeof first.body.balance_after === 'number'
  && typeof first.body.facts === 'object'
  && typeof first.body.explanation === 'string',
  JSON.stringify(first.body));

const duplicate = await post(xfer);
check('a duplicate seq replays the stored response',
  duplicate.status === 200
  && JSON.stringify(duplicate.body) === JSON.stringify(first.body),
  JSON.stringify(duplicate.body));

const conflict = await post({ ...xfer, amount: 60000 });
check('a conflicting payload is 409 PAYLOAD_MISMATCH',
  conflict.status === 409 && conflict.body.error === 'PAYLOAD_MISMATCH',
  JSON.stringify(conflict));

const malformed = await post('not json at all', true);
check('a body that is not JSON is 400 MALFORMED_JSON',
  malformed.status === 400 && malformed.body.error === 'MALFORMED_JSON',
  JSON.stringify(malformed));

const missing = await post({
  session_id: SESSION, seq: 3, ts: '2026-12-10T22:36:00+06:00',
  received_at: '2026-12-10T22:36:00+06:00',
  type: 'TRANSFER',
});
check('a missing field is 400 MISSING_FIELD',
  missing.status === 400 && missing.body.error === 'MISSING_FIELD',
  JSON.stringify(missing));

const unknownType = await post({
  session_id: SESSION, seq: 3, ts: '2026-12-10T22:36:00+06:00',
  received_at: '2026-12-10T22:36:00+06:00',
  type: 'NOT_A_TYPE',
});
check('an unknown type is 400 UNKNOWN_TYPE',
  unknownType.status === 400 && unknownType.body.error === 'UNKNOWN_TYPE',
  JSON.stringify(unknownType));

const unknownSession = await post({
  session_id: 'NO-SUCH-SESSION', seq: 1, ts: '2026-12-10T22:36:00+06:00',
  received_at: '2026-12-10T22:36:00+06:00',
  type: 'SESSION_END',
});
check('an unknown session is 400 UNKNOWN_SESSION',
  unknownSession.status === 400 && unknownSession.body.error === 'UNKNOWN_SESSION',
  JSON.stringify(unknownSession));

const unknownAccount = await post({
  session_id: SESSION, seq: 3, ts: '2026-12-10T22:36:00+06:00',
  received_at: '2026-12-10T22:36:00+06:00',
  type: 'TRANSFER',
  account_id: 'A-NOPE', customer: { id: 'C-113' }, amount: 100, rail: 'NPSB',
  device_id: 'D-1', geo: 'Dhaka',
  counterparty: { account_id: 'X-771', bank: 'Eastern Bank', name: 'Rakib Traders', first_seen: null },
});
check('an unknown account is 400 UNKNOWN_ACCOUNT',
  unknownAccount.status === 400 && unknownAccount.body.error === 'UNKNOWN_ACCOUNT',
  JSON.stringify(unknownAccount));

const health = await fetch(`${BASE}/health`);
const healthBody = await health.json();
check('GET /health is 200 {"status":"ok"}',
  health.status === 200 && healthBody.status === 'ok',
  JSON.stringify(healthBody));

const notFound = await fetch(`${BASE}/nope`);
const notFoundBody = await notFound.json().catch(() => null);
check('an unknown route is 404 NOT_FOUND',
  notFound.status === 404 && notFoundBody?.error === 'NOT_FOUND',
  `${notFound.status} ${JSON.stringify(notFoundBody)}`);

console.log('');
console.log(failures === 0 ? 'all live checks passed' : `${failures} live checks failed`);
process.exit(failures === 0 ? 0 : 1);
