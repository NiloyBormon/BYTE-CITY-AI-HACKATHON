/**
 * The Night 0 fixture (Appendix A of the spec).
 *
 * The night is replayed exactly as the grader sends it: the seq order for the
 * ordinary deliveries, and the two events of the out-of-order block sent
 * together, so the later seq arrives first.
 */

import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { makeApp, post } from './helpers.js';

const here = path.dirname(fileURLToPath(import.meta.url));
const fixture = JSON.parse(
  readFileSync(path.join(here, 'fixtures', 'night0.json'), 'utf8'),
);

/** The fields of the response the grader checks. */
const GRADED_FIELDS = [
  'decision', 'reason_codes', 'matched_rules', 'actions', 'balance_after', 'facts',
];

/**
 * The delivery groups.
 *
 * Each group is sent together. A group with one delivery is an ordinary seq
 * delivery; a group with several is the out-of-order block, sent in the
 * order the wave lists.
 */
function deliveryGroups() {
  const bySeq = new Map(fixture.deliveries.map((d) => [d.event.seq, d]));
  const oooOrder = [];

  for (const wave of fixture.waves ?? []) {
    if (wave.kind !== 'ooo') continue;
    for (const seq of wave.order ?? []) {
      if (!oooOrder.includes(seq)) oooOrder.push(seq);
    }
  }

  const oooSet = new Set(oooOrder);
  const groups = [];
  const seqs = [...bySeq.keys()].sort((a, b) => a - b);

  for (const seq of seqs) {
    if (!oooSet.has(seq)) {
      groups.push([bySeq.get(seq)]);
      continue;
    }
    if (seq === Math.min(...oooOrder)) {
      groups.push(oooOrder.map((waveSeq) => bySeq.get(waveSeq)));
    }
  }

  return groups;
}

describe('Night 0', () => {
  it('matches every expected delivery', async () => {
    const app = makeApp();
    const results = new Map();

    for (const group of deliveryGroups()) {
      const outcomes = await Promise.all(group.map(async (delivery) => {
        const response = await post(app, delivery.event);
        return { delivery, status: response.status, body: response.body };
      }));
      for (const outcome of outcomes) results.set(outcome.delivery.event.seq, outcome);
    }

    const problems = [];

    for (const delivery of fixture.deliveries) {
      const outcome = results.get(delivery.event.seq);
      if (outcome === undefined) {
        problems.push(`seq ${delivery.event.seq}: never delivered`);
        continue;
      }

      if (outcome.status !== delivery.status) {
        problems.push(
          `seq ${delivery.event.seq}: status ${outcome.status}, expected ${delivery.status}`,
        );
        continue;
      }

      for (const field of GRADED_FIELDS) {
        if (!(field in delivery.body)) continue;
        const expected = delivery.body[field];
        const actual = outcome.body?.[field];
        if (JSON.stringify(expected) !== JSON.stringify(actual)) {
          problems.push(
            `seq ${delivery.event.seq}: ${field} expected ${JSON.stringify(expected)}, `
            + `got ${JSON.stringify(actual)}`,
          );
        }
      }
    }

    assert.deepEqual(problems, []);
  });

  it('decides the transfer as a hold', async () => {
    const app = makeApp();
    const results = new Map();

    for (const group of deliveryGroups()) {
      const outcomes = await Promise.all(group.map(async (delivery) => {
        const response = await post(app, delivery.event);
        return { delivery, body: response.body };
      }));
      for (const outcome of outcomes) results.set(outcome.delivery.event.seq, outcome);
    }

    const transfer = fixture.deliveries.find((d) => d.event.type === 'TRANSFER');
    const outcome = results.get(transfer.event.seq);
    assert.equal(outcome.body.decision, 'HOLD');
    assert.deepEqual(outcome.body.reason_codes, ['ACCOUNT_TAKEOVER']);
    assert.deepEqual(outcome.body.matched_rules, ['R-ATO-03']);
    assert.equal(outcome.body.balance_after, 65000);
  });

  it('answers the out-of-order block with two plain ACKs', async () => {
    const app = makeApp();
    const results = new Map();

    for (const group of deliveryGroups()) {
      const outcomes = await Promise.all(group.map(async (delivery) => {
        const response = await post(app, delivery.event);
        return { delivery, status: response.status, body: response.body };
      }));
      for (const outcome of outcomes) results.set(outcome.delivery.event.seq, outcome);
    }

    for (const seq of [3, 4]) {
      const outcome = results.get(seq);
      assert.equal(outcome.status, 200, `seq ${seq}`);
      assert.equal(outcome.body.decision, 'ACK', `seq ${seq}`);
    }
  });
});
