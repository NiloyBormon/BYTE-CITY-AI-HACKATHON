/**
 * Sessions, rules updates and isolation (§5.6, §7.8).
 *
 * A session is a night: its own accounts, balances, rules and fraud
 * information. A second SESSION_START for the same session id is a fresh
 * night.
 */

import { describe, it } from 'node:test';
import assert from 'node:assert/strict';

import { makeApp, post, sessionStart, transfer, config, ruleset } from './helpers.js';

const HOLD_RULE = {
  id: 'R-HOLD',
  priority: 10,
  enabled: true,
  text: 'Hold it for the analysts as an account takeover if the amount is 1000 Taka or more.',
};

describe('session lifecycle', () => {
  it('answers a SESSION_END with an ACK', async () => {
    const app = makeApp();
    await post(app, sessionStart('S-1'));
    const response = await post(app, {
      session_id: 'S-1',
      seq: 2,
      ts: '2026-12-11T04:00:00+06:00',
      received_at: '2026-12-11T04:00:00+06:00',
      type: 'SESSION_END',
    });
    assert.equal(response.status, 200);
    assert.equal(response.body.decision, 'ACK');
  });

  it('starts a fresh night when SESSION_START is sent again', async () => {
    const app = makeApp();
    await post(app, sessionStart('S-1'));
    await post(app, transfer('S-1', 2, { amount: 10000 }));
    assert.equal(app.locals.manager.get('S-1').ledger.balance('A-1'), 70000);

    await post(app, sessionStart('S-1'));
    // The balance is back to the configured one.
    assert.equal(app.locals.manager.get('S-1').ledger.balance('A-1'), 80000);
  });

  it('keeps the balances of two sessions apart', async () => {
    const app = makeApp();
    await post(app, sessionStart('S-1'));
    await post(app, sessionStart('S-2'));

    await post(app, transfer('S-1', 2, { amount: 10000 }));
    await post(app, transfer('S-2', 2, { amount: 20000 }));

    assert.equal(app.locals.manager.get('S-1').ledger.balance('A-1'), 70000);
    assert.equal(app.locals.manager.get('S-2').ledger.balance('A-1'), 60000);
  });

  it('keeps the rules of two sessions apart', async () => {
    const app = makeApp();
    await post(app, sessionStart('S-1', 1, {
      config: config({ rules: ruleset('R-1', [HOLD_RULE]) }),
    }));
    await post(app, sessionStart('S-2'));

    const held = await post(app, transfer('S-1', 2, { amount: 5000 }));
    const approved = await post(app, transfer('S-2', 2, { amount: 5000 }));

    assert.equal(held.body.decision, 'HOLD');
    assert.equal(approved.body.decision, 'APPROVE');
  });

  it('keeps the fraud information of two sessions apart', async () => {
    const app = makeApp();
    await post(app, sessionStart('S-1'));
    await post(app, sessionStart('S-2'));

    await post(app, transfer('S-1', 2, { amount: 5000 }));
    await post(app, {
      session_id: 'S-1',
      seq: 3,
      ts: '2026-12-10T23:30:00+06:00',
      received_at: '2026-12-10T23:30:00+06:00',
      type: 'ANALYST_VERDICT',
      ref_seq: 2,
      verdict: 'FRAUD',
    });

    assert.ok(app.locals.manager.get('S-1').fraudsters.has('X-1'));
    assert.equal(app.locals.manager.get('S-2').fraudsters.has('X-1'), false);
  });
});

describe('rules updates', () => {
  it('puts the new rules in force from its own seq onwards', async () => {
    const app = makeApp();
    await post(app, sessionStart('S-1'));

    const before = await post(app, transfer('S-1', 2, { amount: 5000 }));
    assert.equal(before.body.decision, 'APPROVE');

    const update = await post(app, {
      session_id: 'S-1',
      seq: 3,
      ts: '2026-12-10T23:10:00+06:00',
      received_at: '2026-12-10T23:10:00+06:00',
      type: 'RULES_UPDATE',
      rules: ruleset('R-2', [HOLD_RULE]),
    });
    assert.equal(update.status, 200);
    assert.equal(update.body.decision, 'ACK');

    const after = await post(app, transfer('S-1', 4, { amount: 5000 }));
    assert.equal(after.body.decision, 'HOLD');
  });

  it('keeps the previous rules when the new ones do not compile', async () => {
    const app = makeApp();
    await post(app, sessionStart('S-1', 1, {
      config: config({ rules: ruleset('R-1', [HOLD_RULE]) }),
    }));

    // A ruleset with no usable default cannot be compiled.
    const update = await post(app, {
      session_id: 'S-1',
      seq: 2,
      ts: '2026-12-10T23:10:00+06:00',
      received_at: '2026-12-10T23:10:00+06:00',
      type: 'RULES_UPDATE',
      rules: { version: 'R-2', default: null, rules: [] },
    });

    // Rule Language §1.8: a ruleset that cannot be compiled answers 422 with
    // exactly this body, and the event takes its seq's turn.
    assert.equal(update.status, 422);
    assert.deepEqual(update.body, { error: 'COMPILATION_FAILED' });

    // The previous ruleset stays in force.
    const after = await post(app, transfer('S-1', 3, { amount: 5000 }));
    assert.equal(after.body.decision, 'HOLD');
  });

  it('replays the cached 422 for an identical failed rules update', async () => {
    const app = makeApp();
    await post(app, sessionStart('S-1'));

    const event = {
      session_id: 'S-1',
      seq: 2,
      ts: '2026-12-10T23:10:00+06:00',
      received_at: '2026-12-10T23:10:00+06:00',
      type: 'RULES_UPDATE',
      rules: { version: 'R-2', default: null, rules: [] },
    };
    const first = await post(app, event);
    const second = await post(app, event);
    assert.equal(first.status, 422);
    assert.equal(second.status, 422);
    assert.deepEqual(second.body, first.body);
  });

  it('replays the stored response for a repeated rules update', async () => {
    const app = makeApp();
    await post(app, sessionStart('S-1'));

    const event = {
      session_id: 'S-1',
      seq: 2,
      ts: '2026-12-10T23:10:00+06:00',
      received_at: '2026-12-10T23:10:00+06:00',
      type: 'RULES_UPDATE',
      rules: ruleset('R-2', [HOLD_RULE]),
    };
    const first = await post(app, event);
    const second = await post(app, event);
    assert.equal(second.status, 200);
    assert.deepEqual(second.body, first.body);
  });
});
