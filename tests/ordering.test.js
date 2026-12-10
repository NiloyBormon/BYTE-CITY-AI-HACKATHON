/**
 * Event ordering, idempotency and concurrency.
 *
 * §6.2: a duplicate seq with the same payload replays the stored response; a
 * duplicate seq with a different payload is PAYLOAD_MISMATCH. §13.4: events
 * are processed in seq order, not arrival order.
 */

import { describe, it } from 'node:test';
import assert from 'node:assert/strict';

import { makeApp, post, sessionStart, transfer, login, CUSTOMER } from './helpers.js';

describe('idempotency', () => {
  it('replays the stored response for a repeated seq', async () => {
    const app = makeApp();
    await post(app, sessionStart('S-1'));
    const first = await post(app, transfer('S-1', 2));
    const second = await post(app, transfer('S-1', 2));

    assert.equal(second.status, 200);
    assert.deepEqual(second.body, first.body);
  });

  it('does not apply the money twice for a repeated seq', async () => {
    const app = makeApp();
    await post(app, sessionStart('S-1'));
    const first = await post(app, transfer('S-1', 2, { amount: 10000 }));
    assert.equal(first.body.balance_after, 70000);

    const second = await post(app, transfer('S-1', 2, { amount: 10000 }));
    assert.equal(second.body.balance_after, 70000);

    // The balance only moved once.
    const third = await post(app, transfer('S-1', 3, { amount: 1000 }));
    assert.equal(third.body.balance_after, 69000);
  });

  it('reports PAYLOAD_MISMATCH when the same seq carries a different payload', async () => {
    const app = makeApp();
    await post(app, sessionStart('S-1'));
    await post(app, transfer('S-1', 2, { amount: 10000 }));
    const response = await post(app, transfer('S-1', 2, { amount: 20000 }));
    assert.equal(response.status, 409);
    assert.equal(response.body.error, 'PAYLOAD_MISMATCH');
  });

  it('ignores received_at when comparing payloads', async () => {
    const app = makeApp();
    await post(app, sessionStart('S-1'));
    const first = await post(app, transfer('S-1', 2, { received_at: '2026-12-10T23:00:00+06:00' }));
    const second = await post(app, transfer('S-1', 2, { received_at: '2026-12-10T23:59:59+06:00' }));
    assert.equal(second.status, 200);
    assert.deepEqual(second.body, first.body);
  });

  it('keeps different sessions independent', async () => {
    const app = makeApp();
    await post(app, sessionStart('S-1'));
    await post(app, sessionStart('S-2'));

    const a = await post(app, transfer('S-1', 2, { amount: 10000 }));
    const b = await post(app, transfer('S-2', 2, { amount: 10000 }));

    assert.equal(a.body.balance_after, 70000);
    assert.equal(b.body.balance_after, 70000);

    // The same seq in two sessions is two different events.
    const aAgain = await post(app, transfer('S-1', 2, { amount: 10000 }));
    assert.equal(aAgain.body.balance_after, 70000);
  });
});

describe('out-of-order delivery', () => {
  it('processes a later seq only after the missing one arrives', async () => {
    const app = makeApp();
    await post(app, sessionStart('S-1'));

    // seq 3 goes out first and has to wait for seq 2.
    const late = post(app, transfer('S-1', 3, { amount: 1000 }));
    const early = post(app, transfer('S-1', 2, { amount: 2000 }));

    const [lateResponse, earlyResponse] = await Promise.all([late, early]);
    assert.equal(earlyResponse.status, 200);
    assert.equal(lateResponse.status, 200);
    // The balance shows both debits, in seq order.
    assert.equal(lateResponse.body.balance_after, 77000);
  });

  it('keeps the arrival order of two events that are sent together', async () => {
    const app = makeApp();
    await post(app, sessionStart('S-1'));

    const three = post(app, transfer('S-1', 3, { amount: 1000 }));
    const two = post(app, transfer('S-1', 2, { amount: 2000 }));
    const [threeResponse, twoResponse] = await Promise.all([three, two]);

    assert.equal(twoResponse.body.balance_after, 78000);
    assert.equal(threeResponse.body.balance_after, 77000);
  });

  it('gives up on a seq that never arrives and skips it', async () => {
    const app = makeApp();
    // A short gap timeout so the test does not wait the full 1500 ms.
    await post(app, sessionStart('S-1', 1, {
      config: { ...sessionStart('S-1').config, gap_timeout_ms: 100 },
    }));

    // seq 2 never arrives; seq 3 must still be answered.
    const response = await post(app, transfer('S-1', 3, { amount: 1000 }));
    assert.equal(response.status, 200);
    assert.equal(response.body.balance_after, 79000);
  });

  it('reports STALE_SEQ for a seq that arrives after its gap was skipped', async () => {
    const app = makeApp();
    await post(app, sessionStart('S-1', 1, {
      config: { ...sessionStart('S-1').config, gap_timeout_ms: 100 },
    }));

    // seq 3 skips over the missing seq 2.
    const third = await post(app, transfer('S-1', 3, { amount: 1000 }));
    assert.equal(third.status, 200);

    // seq 2 arrives too late.
    const second = await post(app, transfer('S-1', 2, { amount: 2000 }));
    assert.equal(second.status, 409);
    assert.equal(second.body.error, 'STALE_SEQ');
  });

  it('processes a burst of concurrent events in seq order', async () => {
    const app = makeApp();
    await post(app, sessionStart('S-1'));

    const seqs = [5, 2, 4, 3, 6];
    const responses = await Promise.all(
      seqs.map((seq) => post(app, transfer('S-1', seq, { amount: 1000 }))),
    );

    for (const response of responses) {
      assert.equal(response.status, 200);
      assert.equal(response.body.decision, 'APPROVE');
    }
    // Five transfers of 1000 each.
    assert.equal(responses[responses.length - 1].body.balance_after, 75000);
  });
});

describe('concurrency across sessions', () => {
  it('keeps two nights completely independent', async () => {
    const app = makeApp();
    await post(app, sessionStart('S-1'));
    await post(app, sessionStart('S-2'));

    const [a, b] = await Promise.all([
      post(app, transfer('S-1', 2, { amount: 10000 })),
      post(app, transfer('S-2', 2, { amount: 20000 })),
    ]);

    assert.equal(a.body.balance_after, 70000);
    assert.equal(b.body.balance_after, 60000);
  });
});
