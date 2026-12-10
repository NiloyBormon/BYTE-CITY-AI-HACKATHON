/**
 * The bank mechanics (§7.1 - §7.4).
 *
 * Money in, money out, frozen accounts, insufficient funds, hold capacity,
 * freezes and analyst verdicts.
 */

import { describe, it } from 'node:test';
import assert from 'node:assert/strict';

import { makeApp, post, sessionStart, transfer, config, ruleset } from './helpers.js';

/** A rule that holds every transfer out of A-1. */
const HOLD_RULE = {
  id: 'R-HOLD',
  priority: 10,
  enabled: true,
  text: 'Hold it for the analysts as an account takeover if the amount is 1000 Taka or more.',
};

/** A rule that declines and freezes. */
const DECLINE_FREEZE_RULE = {
  id: 'R-FREEZE',
  priority: 10,
  enabled: true,
  text: 'Decline it as an account takeover and freeze the account if the amount is 1000 Taka or more.',
};

describe('money in', () => {
  it('credits the account and approves', async () => {
    const app = makeApp();
    await post(app, sessionStart('S-1'));
    const response = await post(app, {
      session_id: 'S-1',
      seq: 2,
      ts: '2026-12-10T23:00:00+06:00',
      received_at: '2026-12-10T23:00:00+06:00',
      type: 'SALARY_CREDIT',
      customer: { id: 'C-1', segment: 'SALARIED', age_band: '26-35', avg_monthly_out: 30000,
        home_geo: 'Rajshahi', account_age_days: 1460, last_active_days: 1 },
      account_id: 'A-1',
      amount: 50000,
      source: 'ACME_PAYROLL',
    });

    assert.equal(response.status, 200);
    assert.equal(response.body.decision, 'APPROVE');
    assert.deepEqual(response.body.reason_codes, ['NONE']);
    assert.equal(response.body.balance_after, 130000);
  });
});

describe('money out', () => {
  it('debits the account on approval', async () => {
    const app = makeApp();
    await post(app, sessionStart('S-1'));
    const response = await post(app, transfer('S-1', 2, { amount: 15000 }));
    assert.equal(response.body.decision, 'APPROVE');
    assert.equal(response.body.balance_after, 65000);
  });

  it('declines with INSUFFICIENT_FUNDS', async () => {
    const app = makeApp();
    await post(app, sessionStart('S-1'));
    const response = await post(app, transfer('S-1', 2, { amount: 90000 }));
    assert.equal(response.body.decision, 'DECLINE');
    assert.deepEqual(response.body.reason_codes, ['INSUFFICIENT_FUNDS']);
    assert.equal(response.body.balance_after, 80000);
  });

  it('credits the payee of an approved INTERNAL transfer', async () => {
    const app = makeApp();
    await post(app, sessionStart('S-1', 1, {
      config: config({
        accounts: [
          { account_id: 'A-1', customer_id: 'C-1', balance: 80000 },
          { account_id: 'A-2', customer_id: 'C-2', balance: 0 },
        ],
      }),
    }));

    const response = await post(app, transfer('S-1', 2, {
      rail: 'INTERNAL',
      amount: 10000,
      counterparty: { account_id: 'A-2', bank: 'Internal', name: 'Self', first_seen: null },
    }));

    assert.equal(response.body.decision, 'APPROVE');
    assert.equal(response.body.balance_after, 70000);

    // The receiving account was credited.
    const manager = app.locals.manager;
    const session = manager.get('S-1');
    assert.equal(session.ledger.balance('A-2'), 10000);
  });
});

describe('frozen accounts', () => {
  it('declines money out of a frozen account', async () => {
    const app = makeApp();
    await post(app, sessionStart('S-1', 1, {
      config: config({ rules: ruleset('R-1', [DECLINE_FREEZE_RULE]) }),
    }));

    const declined = await post(app, transfer('S-1', 2, { amount: 5000 }));
    assert.equal(declined.body.decision, 'DECLINE');
    assert.deepEqual(declined.body.reason_codes, ['ACCOUNT_TAKEOVER']);
    assert.deepEqual(declined.body.actions, [{ type: 'FREEZE', account_id: 'A-1' }]);

    // The next money out is declined because the account is frozen.
    const second = await post(app, transfer('S-1', 3, { amount: 1000 }));
    assert.equal(second.body.decision, 'DECLINE');
    assert.deepEqual(second.body.reason_codes, ['ACCOUNT_FROZEN']);
    assert.equal(second.body.balance_after, 80000);
  });
});

describe('hold capacity', () => {
  it('turns a HOLD into an APPROVE when the hour is full', async () => {
    const app = makeApp();
    await post(app, sessionStart('S-1', 1, {
      config: config({
        hold_capacity_per_hour: 1,
        rules: ruleset('R-1', [HOLD_RULE]),
      }),
    }));

    const first = await post(app, transfer('S-1', 2, { amount: 5000, ts: '2026-12-10T23:10:00+06:00' }));
    assert.equal(first.body.decision, 'HOLD');

    const second = await post(app, transfer('S-1', 3, { amount: 5000, ts: '2026-12-10T23:20:00+06:00' }));
    assert.equal(second.body.decision, 'APPROVE');
    assert.deepEqual(second.body.reason_codes, ['HOLD_CAPACITY_EXCEEDED']);
  });

  it('gives a fresh bucket in the next hour', async () => {
    const app = makeApp();
    await post(app, sessionStart('S-1', 1, {
      config: config({
        hold_capacity_per_hour: 1,
        rules: ruleset('R-1', [HOLD_RULE]),
      }),
    }));

    const first = await post(app, transfer('S-1', 2, { amount: 5000, ts: '2026-12-10T23:10:00+06:00' }));
    assert.equal(first.body.decision, 'HOLD');

    // Still the same hour, so the bucket is still full.
    const sameHour = await post(app, transfer('S-1', 3, { amount: 5000, ts: '2026-12-10T23:59:00+06:00' }));
    assert.equal(sameHour.body.decision, 'APPROVE');
    assert.deepEqual(sameHour.body.reason_codes, ['HOLD_CAPACITY_EXCEEDED']);

    // The next hour has a fresh bucket.
    const nextHour = await post(app, transfer('S-1', 4, { amount: 5000, ts: '2026-12-11T00:05:00+06:00' }));
    assert.equal(nextHour.body.decision, 'HOLD');
  });

  it('reserves the amount while a hold is open', async () => {
    const app = makeApp();
    await post(app, sessionStart('S-1', 1, {
      config: config({ rules: ruleset('R-1', [HOLD_RULE]) }),
    }));

    const response = await post(app, transfer('S-1', 2, { amount: 5000 }));
    assert.equal(response.body.decision, 'HOLD');
    // The money is reserved, so the balance has gone down but the transfer
    // has not been finalised.
    assert.equal(response.body.balance_after, 75000);
  });
});

describe('analyst verdicts', () => {
  it('releases the reservation on a FRAUD verdict', async () => {
    const app = makeApp();
    await post(app, sessionStart('S-1', 1, {
      config: config({ rules: ruleset('R-1', [HOLD_RULE]) }),
    }));

    const held = await post(app, transfer('S-1', 2, { amount: 5000 }));
    assert.equal(held.body.decision, 'HOLD');
    assert.equal(held.body.balance_after, 75000);

    const verdict = await post(app, {
      session_id: 'S-1',
      seq: 3,
      ts: '2026-12-10T23:30:00+06:00',
      received_at: '2026-12-10T23:30:00+06:00',
      type: 'ANALYST_VERDICT',
      ref_seq: 2,
      verdict: 'FRAUD',
    });
    assert.equal(verdict.status, 200);
    assert.equal(verdict.body.decision, 'ACK');

    const session = app.locals.manager.get('S-1');
    assert.equal(session.ledger.balance('A-1'), 80000);
  });

  it('captures the reservation on a LEGIT verdict', async () => {
    const app = makeApp();
    await post(app, sessionStart('S-1', 1, {
      config: config({ rules: ruleset('R-1', [HOLD_RULE]) }),
    }));

    await post(app, transfer('S-1', 2, { amount: 5000 }));
    await post(app, {
      session_id: 'S-1',
      seq: 3,
      ts: '2026-12-10T23:30:00+06:00',
      received_at: '2026-12-10T23:30:00+06:00',
      type: 'ANALYST_VERDICT',
      ref_seq: 2,
      verdict: 'LEGIT',
    });

    const session = app.locals.manager.get('S-1');
    assert.equal(session.ledger.balance('A-1'), 75000);
  });

  it('marks the payee as a fraudster on a FRAUD verdict', async () => {
    const app = makeApp();
    await post(app, sessionStart('S-1'));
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

    const session = app.locals.manager.get('S-1');
    assert.ok(session.fraudsters.has('X-1'));
  });

  it('changes nothing on a repeated verdict', async () => {
    const app = makeApp();
    await post(app, sessionStart('S-1', 1, {
      config: config({ rules: ruleset('R-1', [HOLD_RULE]) }),
    }));

    await post(app, transfer('S-1', 2, { amount: 5000 }));
    const verdictEvent = {
      session_id: 'S-1',
      seq: 3,
      ts: '2026-12-10T23:30:00+06:00',
      received_at: '2026-12-10T23:30:00+06:00',
      type: 'ANALYST_VERDICT',
      ref_seq: 2,
      verdict: 'FRAUD',
    };
    await post(app, verdictEvent);
    const balanceAfterFirst = app.locals.manager.get('S-1').ledger.balance('A-1');

    const again = await post(app, { ...verdictEvent, seq: 4 });
    assert.equal(again.status, 200);
    assert.equal(app.locals.manager.get('S-1').ledger.balance('A-1'), balanceAfterFirst);
  });
});
