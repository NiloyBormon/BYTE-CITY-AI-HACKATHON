/**
 * Check that the deployed service reads the desk's wordings correctly.
 *
 *   node scripts/checkWordingLive.js https://your-service.onrender.com
 *
 * Each rule here was misread by an earlier build of the compiler. A rule
 * that is misread never fires, or fires on the wrong fact, so each case
 * states the decision and the fact the rule should have read.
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

const start = (sessionId, text, extra = {}) => ({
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
    rules: {
      version: 'R-1',
      default: { decision: 'APPROVE', reason: 'NONE' },
      rules: [{ id: 'R-X', priority: 10, enabled: true, text }],
    },
    ...extra,
  },
});

const xfer = (sessionId, seq, amount, ts, extra = {}) => ({
  session_id: sessionId, seq, ts, received_at: ts, type: 'TRANSFER',
  account_id: 'A-1', customer: { id: 'C-1', segment: 'SALARIED', age_band: '26-35' }, amount,
  rail: 'NPSB', device_id: 'D-1', geo: 'Dhaka',
  counterparty: { account_id: 'X-1', bank: 'Eastern Bank', name: 'Shop', first_seen: null },
  ...extra,
});

// --- "the geo is not equal to the home city" --------------------------------
// The keyword table has one fact for the pair, txn.geo_is_home. An earlier
// build resolved the phrase to the home geo itself, so the comparison was
// lost and the rule never matched.

const GEO = 'GEO-WORDING';
await post(start(GEO,
  'If the geo is not equal to the home city, then hold it for the analysts as an account takeover.'));

const geoHit = await post(xfer(GEO, 2, 1000, '2026-12-10T22:31:00+06:00', {
  customer: { id: 'C-1', segment: 'SALARIED', age_band: '26-35', home_geo: 'Rajshahi' },
}));
check('the geo against the home city holds the transfer',
  geoHit.body.decision === 'HOLD'
  && JSON.stringify(geoHit.body.reason_codes) === '["ACCOUNT_TAKEOVER"]',
  geoHit.body);

const geoFact = Object.keys(geoHit.body.facts ?? {});
check('the fact read is the one the keyword table names',
  geoFact.includes('txn.geo_is_home'),
  geoFact);

// --- "the amount as a percentage of the monthly average" -------------------
// The reason tail of the outcome used to be swallowed as part of the
// condition, so the amount phrase never reached the fact it names.

const PCT = 'PCT-WORDING';
await post(start(PCT,
  'If the amount as a percentage of the monthly average is 200 or more, then hold it for the analysts as a suspicious payment.'));

const pctHit = await post(xfer(PCT, 2, 40000, '2026-12-10T22:31:00+06:00', {
  customer: { id: 'C-1', segment: 'SALARIED', age_band: '26-35', avg_monthly_out: 10000 },
}));
check('the amount against the monthly average holds the transfer',
  pctHit.body.decision === 'HOLD',
  pctHit.body);

check('the fact read is the one the keyword table names',
  Object.keys(pctHit.body.facts ?? {}).includes('txn.amount_pct_of_monthly_avg'),
  Object.keys(pctHit.body.facts ?? {}));

// --- "aged 60 or more" ------------------------------------------------------
// The age band is a published enum, so "aged 60 or more" is the value "60+"
// and not a comparison with 60.

const AGE = 'AGE-WORDING';
await post(start(AGE,
  'If the customer age band is aged 60 or more, then hold it for the analysts as a social engineering scam.'));

const ageHit = await post(xfer(AGE, 2, 1000, '2026-12-10T22:31:00+06:00', {
  customer: { id: 'C-1', segment: 'ELDERLY', age_band: '60+', avg_monthly_out: 30000 },
}));
check('the age band enum holds the transfer',
  ageHit.body.decision === 'HOLD',
  ageHit.body);

const ageMiss = await post(xfer(AGE, 3, 1000, '2026-12-10T22:32:00+06:00', {
  customer: { id: 'C-1', segment: 'STUDENT', age_band: '18-25', avg_monthly_out: 30000 },
}));
check('a younger age band does not hold the transfer',
  ageMiss.body.decision === 'APPROVE',
  ageMiss.body);

// --- "the payee is new" -----------------------------------------------------
// The bare "is" inside the phrase is not the comparison operator.

const NEW = 'NEW-WORDING';
await post(start(NEW,
  'If the payee is new, then hold it for the analysts as an account takeover.'));

const newHit = await post(xfer(NEW, 2, 1000, '2026-12-10T22:31:00+06:00', {
  counterparty: { account_id: 'X-NEW', name: 'New Shop', first_seen: null },
}));
check('a new payee holds the transfer',
  newHit.body.decision === 'HOLD',
  newHit.body);

const newMiss = await post(xfer(NEW, 3, 1000, '2026-12-10T22:32:00+06:00', {
  counterparty: { account_id: 'X-1', name: 'Shop', first_seen: '2026-01-01' },
}));
check('a known payee does not hold the transfer',
  newMiss.body.decision === 'APPROVE',
  newMiss.body);

// --- "the memo is exactly ..." ----------------------------------------------

const MEMO = 'MEMO-WORDING';
await post(start(MEMO,
  'If the transfer memo is exactly "Congratulations you won", then decline it as a social engineering scam.'));

const memoHit = await post(xfer(MEMO, 2, 1000, '2026-12-10T22:31:00+06:00', {
  memo: 'Congratulations you won',
}));
check('the exact memo declines the transfer',
  memoHit.body.decision === 'DECLINE'
  && JSON.stringify(memoHit.body.reason_codes) === '["SOCIAL_ENGINEERING_SCAM"]',
  memoHit.body);

const memoMiss = await post(xfer(MEMO, 3, 1000, '2026-12-10T22:32:00+06:00', {
  memo: 'rent',
}));
check('another memo does not decline the transfer',
  memoMiss.body.decision === 'APPROVE',
  memoMiss.body);

// --- "the customer last active days" ---------------------------------------

const ACTIVE = 'ACTIVE-WORDING';
await post(start(ACTIVE,
  'If the customer last active days is 400 or more, then hold it for the analysts as a dormant reactivation.'));

const activeHit = await post(xfer(ACTIVE, 2, 1000, '2026-12-10T22:31:00+06:00', {
  customer: { id: 'C-1', segment: 'SALARIED', age_band: '26-35', last_active_days: 500 },
}));
check('a long inactive spell holds the transfer',
  activeHit.body.decision === 'HOLD'
  && JSON.stringify(activeHit.body.reason_codes) === '["DORMANT_REACTIVATION"]',
  activeHit.body);

console.log('');
if (failures === 0) {
  console.log('every wording check passed');
} else {
  console.log(`${failures} wording check(s) failed`);
  process.exitCode = 1;
}
