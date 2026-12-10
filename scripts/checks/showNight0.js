/**
 * Show the live answer for every official Night 0 delivery.
 *
 *   node scripts/checks/showNight0.js
 *
 * The deliveries are sent in the official wave order, so the out-of-order
 * wave is exercised, and the full body of every answer is printed so the
 * graded fields and the explanation can be read.
 */

import { readFileSync } from 'node:fs';

import { createApp } from '../../src/app.js';

const fixture = JSON.parse(
  readFileSync('hackathon guide/Night_Watch_Night_0.json', 'utf8'));

const app = createApp();
const server = await new Promise((resolve) => {
  const listening = app.listen(0, '127.0.0.1', () => resolve(listening));
});
const { port } = server.address();

async function post(event) {
  const response = await fetch(`http://127.0.0.1:${port}/decide`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(event),
  });
  return { status: response.status, body: await response.json() };
}

const bySeq = new Map(fixture.deliveries.map((d) => [d.event.seq, d]));

// The official wave order: the "ooo" wave sends seq 4 before seq 3.
const groups = [[1], [2], [4, 3], [5], [6], [7]];

const results = new Map();
for (const group of groups) {
  const outcomes = await Promise.all(group.map(async (seq) => ({
    seq,
    outcome: await post(bySeq.get(seq).event),
  })));
  for (const entry of outcomes) results.set(entry.seq, entry.outcome);
}

let problems = 0;

for (const delivery of fixture.deliveries) {
  const outcome = results.get(delivery.event.seq);
  const expected = delivery.body;

  console.log(`seq ${delivery.event.seq} (${delivery.event.type}) -> ${outcome.status}`);
  console.log(`  actual  : ${JSON.stringify(outcome.body)}`);
  console.log(`  expected: ${JSON.stringify(expected)}`);

  if (outcome.status !== delivery.status) {
    problems += 1;
    console.log(`  STATUS DIFFERS: ${outcome.status} vs ${delivery.status}`);
  }

  for (const field of ['decision', 'reason_codes', 'matched_rules', 'actions',
    'balance_after', 'facts']) {
    if (!(field in expected)) continue;
    if (JSON.stringify(expected[field]) !== JSON.stringify(outcome.body?.[field])) {
      problems += 1;
      console.log(`  FIELD DIFFERS: ${field}`);
    }
  }

  // §8.2: the explanation is required on every money event. It is not
  // scored, so only its presence is checked.
  const isMoney = ['TRANSFER', 'MFS_CASHOUT', 'CARD_TXN', 'BILL_PAY',
    'SALARY_CREDIT', 'REMITTANCE_IN'].includes(delivery.event.type);
  if (isMoney) {
    const explanation = outcome.body?.explanation;
    const present = typeof explanation === 'string' && explanation.length > 0;
    console.log(`  explanation present: ${present}`);
    if (!present) problems += 1;
  }

  console.log('');
}

console.log(problems === 0 ? 'every graded field matches' : `${problems} problem(s)`);
server.close();
process.exitCode = problems === 0 ? 0 : 1;
