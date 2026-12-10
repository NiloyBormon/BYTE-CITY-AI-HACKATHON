/**
 * Replay the Night 0 fixture against a LIVE deployed service.
 *
 *   node scripts/replayLive.js https://your-service.onrender.com
 *
 * Unlike scripts/replayNight0.js, which starts the app in-process, this one
 * talks to a running server over HTTP. That is the path the grader takes, so
 * it checks the deployment, not just the code: the build, the start command,
 * the PORT and HOST handling, and the TLS termination in front of it.
 *
 * The fixture's expected response is compared field by field. The out-of-order
 * wave (seq 3 and 4) is sent concurrently, the way the grader sends it.
 */

import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

const BASE = (process.argv[2] ?? 'http://127.0.0.1:3000').replace(/\/+$/, '');
const HERE = dirname(fileURLToPath(import.meta.url));
const FIXTURE = join(HERE, '..', 'tests', 'fixtures', 'night0.json');

const GREEN = '[32m';
const RED = '[31m';
const DIM = '[2m';
const OFF = '[0m';

async function post(event) {
  const response = await fetch(`${BASE}/decide`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(event),
  });
  return { status: response.status, body: await response.json() };
}

/** Compare the fields the grader grades. */
function compare(expected, actual) {
  const problems = [];
  for (const key of ['decision', 'reason_codes', 'matched_rules', 'actions']) {
    if (key in expected) {
      const want = JSON.stringify(expected[key]);
      const got = JSON.stringify(actual[key]);
      if (want !== got) problems.push(`${key}: expected ${want}, got ${got}`);
    }
  }
  if ('balance_after' in expected && expected.balance_after !== actual.balance_after) {
    problems.push(`balance_after: expected ${expected.balance_after}, got ${actual.balance_after}`);
  }
  if ('facts' in expected) {
    const wantKeys = Object.keys(expected.facts);
    const gotKeys = Object.keys(actual.facts ?? {});
    if (wantKeys.join(',') !== gotKeys.join(',')) {
      problems.push(`facts keys: expected [${wantKeys}], got [${gotKeys}]`);
    } else {
      for (const key of wantKeys) {
        if (JSON.stringify(expected.facts[key]) !== JSON.stringify(actual.facts[key])) {
          problems.push(`facts.${key}: expected ${JSON.stringify(expected.facts[key])}, got ${JSON.stringify(actual.facts[key])}`);
        }
      }
    }
  }
  return problems;
}

const fixture = JSON.parse(await readFile(FIXTURE, 'utf8'));
const deliveries = fixture.deliveries ?? [];

// The order the grader uses: the out-of-order wave goes out together.
const bySeq = new Map(deliveries.map((d) => [d.event.seq, d]));
const blocked = new Set(
  deliveries.filter((d) => d.block).map((d) => d.event.seq),
);

const groups = [];
for (const delivery of deliveries) {
  const seq = delivery.event.seq;
  if (!blocked.has(seq)) {
    groups.push([delivery]);
    continue;
  }
  // The first blocked seq opens the wave; every blocked seq joins it.
  const wave = deliveries.filter((d) => d.block);
  if (seq === Math.min(...wave.map((d) => d.event.seq))) {
    groups.push(wave);
  }
}

console.log(`replaying ${deliveries.length} deliveries against ${BASE}`);
console.log('');

let failures = 0;
for (const group of groups) {
  const outcomes = await Promise.all(group.map(async (delivery) => ({
    delivery,
    outcome: await post(delivery.event),
  })));

  for (const { delivery, outcome } of outcomes) {
    const seq = delivery.event.seq;
    const expected = delivery.body ?? {};
    const problems = compare(expected, outcome.body);

    if (problems.length === 0) {
      console.log(`${GREEN}PASS${OFF} seq ${seq} (${delivery.event.type}) -> ${outcome.body.decision} ${DIM}[${outcome.status}]${OFF}`);
    } else {
      failures += 1;
      console.log(`${RED}FAIL${OFF} seq ${seq} (${delivery.event.type})`);
      for (const problem of problems) console.log(`       ${problem}`);
    }
  }
}

console.log('');
if (failures === 0) {
  console.log(`${GREEN}all ${deliveries.length} deliveries match the live service${OFF}`);
} else {
  console.log(`${RED}${failures} of ${deliveries.length} deliveries did not match${OFF}`);
}
process.exit(failures === 0 ? 0 : 1);
