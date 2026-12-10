/**
 * Check a full HOLD response against a live deployed service.
 *
 *   node scripts/checkHoldLive.js https://your-service.onrender.com
 *
 * Builds a night where a rule fires: two failed logins, a SIM swap, then a
 * transfer. The transfer should come back HOLD with the reason code, the
 * matched rule, the facts the rule read, and the reserved balance.
 */

const BASE = (process.argv[2] ?? 'http://127.0.0.1:3000').replace(/\/+$/, '');
const SESSION = `LIVE-HOLD-${Date.now()}`;

const RULE = 'If the customer has failed to log in 2 or more times in the 45 minutes '
  + 'before this event, and their SIM was swapped 60 minutes ago or less, hold it for '
  + 'the analysts as an account takeover, and keep checking the rest.';

async function post(event) {
  const response = await fetch(`${BASE}/decide`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(event),
  });
  return { status: response.status, body: await response.json() };
}

const steps = [
  {
    label: 'SESSION_START',
    event: {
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
        rules: {
          version: 'R-2',
          default: { decision: 'APPROVE', reason: 'NONE' },
          rules: [{ id: 'R-ATO-03', priority: 20, enabled: true, text: RULE }],
        },
      },
    },
  },
  {
    label: 'LOGIN (failed)',
    event: {
      session_id: SESSION, seq: 2, ts: '2026-12-10T22:32:00+06:00',
      received_at: '2026-12-10T22:32:00+06:00',
      type: 'LOGIN',
      customer: { id: 'C-113' }, device_id: 'D-1', geo: 'Dhaka', success: false,
    },
  },
  {
    label: 'LOGIN (failed)',
    event: {
      session_id: SESSION, seq: 3, ts: '2026-12-10T22:33:00+06:00',
      received_at: '2026-12-10T22:33:00+06:00',
      type: 'LOGIN',
      customer: { id: 'C-113' }, device_id: 'D-1', geo: 'Dhaka', success: false,
    },
  },
  {
    label: 'SIM_SWAP',
    event: {
      session_id: SESSION, seq: 4, ts: '2026-12-10T22:34:00+06:00',
      received_at: '2026-12-10T22:34:00+06:00',
      type: 'SIM_SWAP',
      customer: { id: 'C-113' },
    },
  },
  {
    label: 'TRANSFER',
    event: {
      session_id: SESSION, seq: 5, ts: '2026-12-10T22:35:00+06:00',
      received_at: '2026-12-10T22:35:00+06:00',
      type: 'TRANSFER',
      account_id: 'A-113',
      customer: {
        id: 'C-113', segment: 'SALARIED', age_band: '26-35',
        avg_monthly_out: 30000, home_geo: 'Rajshahi',
      },
      amount: 15000,
      rail: 'NPSB',
      device_id: 'D-ff02',
      geo: 'Dhaka',
      counterparty: {
        account_id: 'X-771', bank: 'Eastern Bank',
        name: 'Rakib Traders', first_seen: null,
      },
      memo: 'invest bonus',
    },
  },
];

for (const step of steps.slice(0, -1)) {
  const outcome = await post(step.event);
  console.log(`${step.label.padEnd(16)} -> ${outcome.status} ${outcome.body.decision ?? outcome.body.error}`);
}

const last = steps[steps.length - 1];
const outcome = await post(last.event);
console.log('');
console.log(`${last.label.padEnd(16)} -> ${outcome.status}`);
console.log(JSON.stringify(outcome.body, null, 2));
