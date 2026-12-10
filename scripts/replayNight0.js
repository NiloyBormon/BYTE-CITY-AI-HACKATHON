/**
 * Replay a night fixture against the running app.
 *
 * Run: node scripts/replayNight0.js [fixture.json]
 *
 * The fixture is the shape of Appendix A: a list of deliveries, each with the
 * event, the wave it belongs to, the expected status and the expected body.
 * Deliveries in the "ooo" wave are sent out of order, concurrently.
 */

import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

import { createApp } from '../src/app.js';

const here = path.dirname(fileURLToPath(import.meta.url));
const fixturePath = process.argv[2]
  ?? path.join(here, '..', 'tests', 'fixtures', 'night0.json');

/** The fields of the response the grader checks. */
const GRADED_FIELDS = [
  'decision', 'reason_codes', 'matched_rules', 'actions', 'balance_after', 'facts',
];

/** Compare only the graded fields; the explanation is not scored (§6). */
function compareGraded(expected, actual) {
  const problems = [];
  for (const field of GRADED_FIELDS) {
    if (!(field in expected)) continue;
    const expectedValue = expected[field];
    const actualValue = actual?.[field];
    if (JSON.stringify(expectedValue) !== JSON.stringify(actualValue)) {
      problems.push({
        field,
        expected: expectedValue,
        actual: actualValue === undefined ? '(absent)' : actualValue,
      });
    }
  }
  return problems;
}

/** Send one event and return the status and body. */
async function post(app, event) {
  const response = await fetch(`http://127.0.0.1:${app.locals.port}/decide`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(event),
  });
  const body = await response.json();
  return { status: response.status, body };
}

/** Start the app on an ephemeral port. */
function listen(app) {
  return new Promise((resolve) => {
    const server = app.listen(0, '127.0.0.1', () => {
      const { port } = server.address();
      app.locals.port = port;
      resolve(server);
    });
  });
}

/**
 * Work out the delivery order.
 *
 * The night is delivered in seq order, except that a wave marked "ooo" sends
 * its events in the order the wave lists, so a later seq arrives before an
 * earlier one. The earlier seq still has to be sent, and the server holds
 * the later one until the gap is filled or the gap timer fires.
 *
 * The events of one wave are sent concurrently: the whole wave is in flight
 * before any of its responses come back. That is what makes the out-of-order
 * block a real test - seq 4 has to be parked while seq 3 is still on the wire.
 */
function deliveryOrder(fixture) {
  const bySeq = new Map(fixture.deliveries.map((d) => [d.event.seq, d]));
  const oooSeqs = new Set();

  for (const wave of fixture.waves ?? []) {
    if (wave.kind !== 'ooo') continue;
    for (const seq of wave.order ?? []) oooSeqs.add(seq);
  }

  // The seqs of each ooo wave, in the wave's own order.
  const oooOrdered = [];
  for (const wave of fixture.waves ?? []) {
    if (wave.kind !== 'ooo') continue;
    for (const seq of wave.order ?? []) {
      if (oooOrdered.includes(seq)) continue;
      oooOrdered.push(seq);
    }
  }

  // Each entry is a group of deliveries that are sent concurrently.
  const groups = [];
  const seqs = [...bySeq.keys()].sort((a, b) => a - b);

  for (const seq of seqs) {
    if (!oooSeqs.has(seq)) {
      groups.push([bySeq.get(seq)]);
      continue;
    }
    // The ooo wave is sent as one concurrent group, at the position of the
    // earliest seq in the wave.
    if (seq === Math.min(...oooOrdered)) {
      groups.push(oooOrdered.map((waveSeq) => bySeq.get(waveSeq)));
    }
  }

  return groups;
}

async function main() {
  const fixture = JSON.parse(readFileSync(fixturePath, 'utf8'));
  const app = createApp();
  const server = await listen(app);

  let failures = 0;
  let checks = 0;

  try {
    const order = deliveryOrder(fixture);
    const results = new Map();

    for (const group of order) {
      // Every delivery in a group is in flight at the same time. The server
      // parks the out-of-order seq until the missing one arrives.
      const outcomes = await Promise.all(
        group.map(async (delivery) => {
          const outcome = await post(app, delivery.event);
          return { delivery, outcome };
        }),
      );
      for (const entry of outcomes) results.set(entry.delivery.event.seq, entry);
    }

    for (const delivery of fixture.deliveries) {
      const entry = results.get(delivery.event.seq);
      if (entry === undefined) {
        failures += 1;
        console.log(`FAIL seq ${delivery.event.seq} (${delivery.event.type}): never delivered`);
        continue;
      }
      const { outcome } = entry;
      checks += 1;

      if (outcome.status !== delivery.status) {
        failures += 1;
        console.log(`FAIL seq ${delivery.event.seq} (${delivery.event.type}): status ${outcome.status}, expected ${delivery.status}`);
        console.log(`  body: ${JSON.stringify(outcome.body)}`);
        continue;
      }

      const problems = compareGraded(delivery.body, outcome.body);
      if (problems.length > 0) {
        failures += 1;
        console.log(`FAIL seq ${delivery.event.seq} (${delivery.event.type}):`);
        for (const problem of problems) {
          console.log(`  ${problem.field} expected: ${JSON.stringify(problem.expected)}`);
          console.log(`  ${problem.field} actual  : ${JSON.stringify(problem.actual)}`);
        }
        continue;
      }

      console.log(`PASS seq ${delivery.event.seq} (${delivery.event.type}) -> ${outcome.body.decision}`);
    }
  } finally {
    server.close();
  }

  console.log();
  console.log(failures === 0
    ? `all ${checks} deliveries match`
    : `${failures} of ${checks} deliveries differ`);
  process.exit(failures === 0 ? 0 : 1);
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
