/**
 * A load test against a running Night Watch.
 *
 * Run: node scripts/loadTest.js [url] [requests] [concurrency]
 *
 * The default target is a server started on the usual port. The script
 * reports the latency percentiles the spec asks about: the median, the 95th
 * percentile and the slowest request.
 */

import { createApp } from '../src/app.js';

const TARGET = process.argv[2] && process.argv[2].length > 0
  ? process.argv[2]
  : null;
const TOTAL = Number.parseInt(process.argv[2] ? process.argv[3] : process.argv[2] ?? '500', 10);
const CONCURRENCY = Number.parseInt(
  process.argv[2] ? process.argv[4] : process.argv[3] ?? '50',
  10,
);

const CUSTOMER = {
  id: 'C-1',
  segment: 'SALARIED',
  age_band: '26-35',
  avg_monthly_out: 30000,
  home_geo: 'Rajshahi',
  account_age_days: 1460,
  last_active_days: 1,
};

/** The percentage of the requests that fall at or below this rank. */
function percentile(sorted, rank) {
  if (sorted.length === 0) return 0;
  const index = Math.min(sorted.length - 1, Math.ceil(rank * sorted.length) - 1);
  return sorted[Math.max(0, index)];
}

/** Send one event and time it. */
async function send(base, event) {
  const started = performance.now();
  const response = await fetch(`${base.replace(/\/$/, '')}/decide`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(event),
  });
  await response.json();
  return { status: response.status, ms: performance.now() - started };
}

/** Run the load test against a target url. */
async function run(url) {
  const sessionId = `LOAD-${Date.now()}`;

  // The session has to exist before the events can be decided.
  const start = await send(url, {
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
      accounts: [{ account_id: 'A-1', customer_id: 'C-1', balance: 100000000 }],
      rules: {
        version: 'R-1',
        default: { decision: 'APPROVE', reason: 'NONE' },
        rules: [
          {
            id: 'R-1',
            priority: 10,
            enabled: true,
            text: 'If the amount is 90000000 Taka or more, then decline it as an account takeover.',
          },
        ],
      },
    },
  });
  if (start.status !== 200) {
    console.error(`the session could not be started: ${start.status}`);
    process.exit(1);
  }

  const timings = [];
  const statuses = new Map();
  let nextSeq = 2;

  const worker = async () => {
    while (true) {
      const seq = nextSeq;
      nextSeq += 1;
      if (seq > TOTAL + 1) return;

      const event = {
        session_id: sessionId,
        seq,
        ts: '2026-12-10T23:00:00+06:00',
        received_at: '2026-12-10T23:00:00+06:00',
        type: 'TRANSFER',
        customer: CUSTOMER,
        account_id: 'A-1',
        rail: 'NPSB',
        device_id: 'D-1',
        geo: 'Dhaka',
        counterparty: { account_id: 'X-1', bank: 'EBL', name: 'Payee', first_seen: null },
        amount: 100,
      };

      const result = await send(url, event);
      timings.push(result.ms);
      statuses.set(result.status, (statuses.get(result.status) ?? 0) + 1);
    }
  };

  const started = performance.now();
  await Promise.all(
    Array.from({ length: CONCURRENCY }, () => worker()),
  );
  const wall = performance.now() - started;

  const sorted = timings.slice().sort((a, b) => a - b);
  const total = sorted.length;
  const sum = sorted.reduce((a, b) => a + b, 0);

  console.log(`requests     ${total} in ${wall.toFixed(0)} ms `
    + `(${Math.round(total / (wall / 1000))} req/s)`);
  console.log(`statuses     ${[...statuses].map(([s, n]) => `${s}: ${n}`).join(', ')}`);
  console.log(`mean         ${(sum / total).toFixed(2)} ms`);
  console.log(`median       ${percentile(sorted, 0.5).toFixed(2)} ms`);
  console.log(`p95          ${percentile(sorted, 0.95).toFixed(2)} ms`);
  console.log(`p99          ${percentile(sorted, 0.99).toFixed(2)} ms`);
  console.log(`slowest      ${sorted[total - 1].toFixed(2)} ms`);
}

/** Start a local server when no target is given. */
async function main() {
  if (TARGET !== null) {
    await run(TARGET);
    return;
  }

  const app = createApp();
  const server = await new Promise((resolve) => {
    const listener = app.listen(0, '127.0.0.1', () => {
      app.locals.port = listener.address().port;
      resolve(listener);
    });
  });

  try {
    await run(`http://127.0.0.1:${app.locals.port}`);
  } finally {
    server.close();
  }
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
