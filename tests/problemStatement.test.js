/**
 * The bank mechanics of the official Night Watch Problem Statement.
 *
 * Everything here is taken from the problem statement itself: §10.1 (money in
 * and money out), §10.2 (the decision pipeline), §10.3 (hold capacity),
 * §10.4 (analyst verdicts), §10.5 (freeze) and §8 (the response schema).
 */

import { describe, it } from 'node:test';
import assert from 'node:assert/strict';

import { makeApp, post, sessionStart, transfer, login, CUSTOMER, config, ruleset } from './helpers.js';

const ACK = ['NONE'];

// --- §10.2 the decision pipeline -------------------------------------------

describe('the decision pipeline, step by step', () => {
  it('step 1: money coming in is credited and approves, with no rules', async () => {
    const app = makeApp();
    await post(app, sessionStart('S-1'));
    const response = await post(app, {
      session_id: 'S-1', seq: 2, ts: '2026-12-10T23:00:00+06:00', received_at: '2026-12-10T23:00:00+06:00', type: 'REMITTANCE_IN',
      customer: { ...CUSTOMER }, account_id: 'A-1', amount: 20000, source_country: 'AE',
    });

    assert.equal(response.body.decision, 'APPROVE');
    assert.deepEqual(response.body.reason_codes, ACK);
    assert.equal(response.body.balance_after, 100000);
  });

  it('step 2: a frozen account declines money out with ACCOUNT_FROZEN', async () => {
    const app = makeApp();
    await post(app, sessionStart('S-1', 1, {
      config: config({
        rules: ruleset('R-1', [{
          id: 'R-FRZ', priority: 10, enabled: true,
          text: 'If the amount is 1000 Taka or more, then decline it as an account takeover and freeze the account.',
        }]),
      }),
    }));
    await post(app, transfer('S-1', 2, { amount: 5000 }));
    const frozen = await post(app, transfer('S-1', 3, { amount: 100 }));

    assert.equal(frozen.body.decision, 'DECLINE');
    assert.deepEqual(frozen.body.reason_codes, ['ACCOUNT_FROZEN']);
    assert.deepEqual(frozen.body.matched_rules, []);
    assert.deepEqual(frozen.body.actions, []);
  });

  it('step 3: insufficient funds declines and changes nothing', async () => {
    const app = makeApp();
    await post(app, sessionStart('S-1'));
    const response = await post(app, transfer('S-1', 2, { amount: 999999 }));

    assert.equal(response.body.decision, 'DECLINE');
    assert.deepEqual(response.body.reason_codes, ['INSUFFICIENT_FUNDS']);
    assert.equal(response.body.balance_after, 80000);
  });

  it('step 6: a DECLINE with freeze reports the FREEZE action', async () => {
    const app = makeApp();
    await post(app, sessionStart('S-1', 1, {
      config: config({
        rules: ruleset('R-1', [{
          id: 'R-FRZ', priority: 10, enabled: true,
          text: 'If the amount is 1000 Taka or more, then decline it as an account takeover and freeze the account.',
        }]),
      }),
    }));
    const response = await post(app, transfer('S-1', 2, { amount: 5000 }));

    assert.equal(response.body.decision, 'DECLINE');
    assert.deepEqual(response.body.actions, [{ type: 'FREEZE', account_id: 'A-1' }]);
  });

  it('a non-money event gets the plain ACK', async () => {
    const app = makeApp();
    await post(app, sessionStart('S-1'));
    const response = await post(app, login('S-1', 2));

    assert.deepEqual(response.body, {
      decision: 'ACK',
      reason_codes: ['NONE'],
      matched_rules: [],
      actions: [],
    });
  });
});

// --- §10.1 money in and money out ------------------------------------------

describe('money in and money out', () => {
  it('money coming in is always credited, even into a frozen account', async () => {
    const app = makeApp();
    await post(app, sessionStart('S-1', 1, {
      config: config({
        rules: ruleset('R-1', [{
          id: 'R-FRZ', priority: 10, enabled: true,
          text: 'If the amount is 1000 Taka or more, then decline it as an account takeover and freeze the account.',
        }]),
      }),
    }));
    await post(app, transfer('S-1', 2, { amount: 5000 }));
    const credit = await post(app, {
      session_id: 'S-1', seq: 3, ts: '2026-12-10T23:05:00+06:00', received_at: '2026-12-10T23:05:00+06:00', type: 'SALARY_CREDIT',
      customer: { ...CUSTOMER }, account_id: 'A-1', amount: 30000, source: 'ACME',
    });

    assert.equal(credit.body.decision, 'APPROVE');
    assert.equal(credit.body.balance_after, 110000);
  });

  it('an approved INTERNAL transfer credits the receiving account immediately', async () => {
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
      amount: 10000,
      rail: 'INTERNAL',
      counterparty: { account_id: 'A-2', bank: 'Byte City Bank', name: 'Other', first_seen: null },
    }));

    assert.equal(response.body.decision, 'APPROVE');
    assert.equal(response.body.balance_after, 70000);
  });

  it('a held INTERNAL transfer credits the receiver only when the analyst says LEGIT', async () => {
    const app = makeApp();
    await post(app, sessionStart('S-1', 1, {
      config: config({
        accounts: [
          { account_id: 'A-1', customer_id: 'C-1', balance: 80000 },
          { account_id: 'A-2', customer_id: 'C-2', balance: 0 },
        ],
        rules: ruleset('R-1', [{
          id: 'R-H', priority: 10, enabled: true,
          text: 'If the amount is 1000 Taka or more, then hold it for the analysts as a suspicious payment.',
        }]),
      }),
    }));
    const held = await post(app, transfer('S-1', 2, {
      amount: 10000,
      rail: 'INTERNAL',
      counterparty: { account_id: 'A-2', bank: 'Byte City Bank', name: 'Other', first_seen: null },
    }));
    assert.equal(held.body.decision, 'HOLD');
    assert.equal(held.body.balance_after, 70000);

    // The receiver has not been credited yet.
    const before = await post(app, transfer('S-1', 3, {
      amount: 100, rail: 'INTERNAL',
      counterparty: { account_id: 'A-2', bank: 'Byte City Bank', name: 'Other', first_seen: null },
    }));
    assert.equal(before.body.balance_after, 69900);

    await post(app, {
      session_id: 'S-1', seq: 4, ts: '2026-12-10T23:10:00+06:00',
      received_at: '2026-12-10T23:10:00+06:00',
      type: 'ANALYST_VERDICT', ref_seq: 2, verdict: 'LEGIT',
    });

    // The reservation became a final debit; the receiver was credited.
    const after = await post(app, transfer('S-1', 5, {
      amount: 100, rail: 'INTERNAL',
      counterparty: { account_id: 'A-2', bank: 'Byte City Bank', name: 'Other', first_seen: null },
    }));
    assert.equal(after.body.balance_after, 69800);
  });
});

// --- §10.3 hold capacity ---------------------------------------------------

describe('hold capacity', () => {
  it('only final HOLDs use capacity, and the capacity never comes back', async () => {
    const app = makeApp();
    await post(app, sessionStart('S-1', 1, {
      config: config({
        hold_capacity_per_hour: 1,
        rules: ruleset('R-1', [{
          id: 'R-H', priority: 10, enabled: true,
          text: 'If the amount is 1000 Taka or more, then hold it for the analysts as a suspicious payment.',
        }]),
      }),
    }));

    const first = await post(app, transfer('S-1', 2, { amount: 1000 }));
    assert.equal(first.body.decision, 'HOLD');

    const second = await post(app, transfer('S-1', 3, { amount: 1000 }));
    assert.equal(second.body.decision, 'APPROVE');
    assert.deepEqual(second.body.reason_codes, ['HOLD_CAPACITY_EXCEEDED']);
    // The matched rule does not change.
    assert.deepEqual(second.body.matched_rules, ['R-H']);

    // Resolving the first hold does not give the capacity back.
    await post(app, {
      session_id: 'S-1', seq: 4, ts: '2026-12-10T23:10:00+06:00',
      received_at: '2026-12-10T23:10:00+06:00',
      type: 'ANALYST_VERDICT', ref_seq: 2, verdict: 'FRAUD',
    });
    const third = await post(app, transfer('S-1', 5, { amount: 1000 }));
    assert.equal(third.body.decision, 'APPROVE');
    assert.deepEqual(third.body.reason_codes, ['HOLD_CAPACITY_EXCEEDED']);
  });

  it('the capacity is counted by the Dhaka clock hour', async () => {
    const app = makeApp();
    await post(app, sessionStart('S-1', 1, {
      config: config({
        hold_capacity_per_hour: 1,
        rules: ruleset('R-1', [{
          id: 'R-H', priority: 10, enabled: true,
          text: 'If the amount is 1000 Taka or more, then hold it for the analysts as a suspicious payment.',
        }]),
      }),
    }));

    const first = await post(app, transfer('S-1', 2, {
      amount: 1000, ts: '2026-12-10T23:10:00+06:00',
    }));
    assert.equal(first.body.decision, 'HOLD');

    // The next hour has its own capacity.
    const nextHour = await post(app, transfer('S-1', 3, {
      amount: 1000, ts: '2026-12-11T00:10:00+06:00',
    }));
    assert.equal(nextHour.body.decision, 'HOLD');
  });
});

// --- §10.4 analyst verdicts ------------------------------------------------

describe('analyst verdicts', () => {
  it('FRAUD releases the reservation', async () => {
    const app = makeApp();
    await post(app, sessionStart('S-1', 1, {
      config: config({
        rules: ruleset('R-1', [{
          id: 'R-H', priority: 10, enabled: true,
          text: 'If the amount is 1000 Taka or more, then hold it for the analysts as a suspicious payment.',
        }]),
      }),
    }));
    await post(app, transfer('S-1', 2, { amount: 5000 }));
    const verdict = await post(app, {
      session_id: 'S-1', seq: 3, ts: '2026-12-10T23:10:00+06:00',
      received_at: '2026-12-10T23:10:00+06:00',
      type: 'ANALYST_VERDICT', ref_seq: 2, verdict: 'FRAUD',
    });
    assert.equal(verdict.body.decision, 'ACK');

    const after = await post(app, transfer('S-1', 4, { amount: 100 }));
    // The 5000 came back, the 100 did not.
    assert.equal(after.body.balance_after, 79900);
  });

  it('a FRAUD verdict marks the payee, so confirmed_fraud is true afterwards', async () => {
    const app = makeApp();
    await post(app, sessionStart('S-1', 1, {
      config: config({
        rules: ruleset('R-1', [{
          id: 'R-H', priority: 10, enabled: true,
          text: 'If the amount is 1000 Taka or more, then hold it for the analysts as a suspicious payment.',
        }]),
      }),
    }));
    await post(app, transfer('S-1', 2, { amount: 5000 }));
    await post(app, {
      session_id: 'S-1', seq: 3, ts: '2026-12-10T23:10:00+06:00',
      received_at: '2026-12-10T23:10:00+06:00',
      type: 'ANALYST_VERDICT', ref_seq: 2, verdict: 'FRAUD',
    });

    // A rule that reads confirmed_fraud now matches.
    await post(app, {
      session_id: 'S-1', seq: 4, ts: '2026-12-10T23:11:00+06:00', received_at: '2026-12-10T23:11:00+06:00', type: 'RULES_UPDATE',
      rules: ruleset('R-2', [{
        id: 'R-FRAUD', priority: 10, enabled: true,
        text: 'If the payee is a confirmed fraudster, then decline it as mule activity.',
      }]),
    });
    const response = await post(app, transfer('S-1', 5, { amount: 100 }));
    assert.equal(response.body.decision, 'DECLINE');
    assert.deepEqual(response.body.matched_rules, ['R-FRAUD']);
  });

  it('a verdict about an event that was not a HOLD has no money effect', async () => {
    const app = makeApp();
    await post(app, sessionStart('S-1'));
    await post(app, transfer('S-1', 2, { amount: 5000 }));
    await post(app, {
      session_id: 'S-1', seq: 3, ts: '2026-12-10T23:10:00+06:00',
      received_at: '2026-12-10T23:10:00+06:00',
      type: 'ANALYST_VERDICT', ref_seq: 2, verdict: 'FRAUD',
    });
    const after = await post(app, transfer('S-1', 4, { amount: 100 }));
    // The 5000 was approved and stays spent.
    assert.equal(after.body.balance_after, 74900);
  });

  it('a repeated verdict changes nothing more', async () => {
    const app = makeApp();
    await post(app, sessionStart('S-1', 1, {
      config: config({
        rules: ruleset('R-1', [{
          id: 'R-H', priority: 10, enabled: true,
          text: 'If the amount is 1000 Taka or more, then hold it for the analysts as a suspicious payment.',
        }]),
      }),
    }));
    await post(app, transfer('S-1', 2, { amount: 5000 }));
    await post(app, {
      session_id: 'S-1', seq: 3, ts: '2026-12-10T23:10:00+06:00',
      received_at: '2026-12-10T23:10:00+06:00',
      type: 'ANALYST_VERDICT', ref_seq: 2, verdict: 'FRAUD',
    });
    await post(app, {
      session_id: 'S-1', seq: 4, ts: '2026-12-10T23:11:00+06:00',
      received_at: '2026-12-10T23:11:00+06:00',
      type: 'ANALYST_VERDICT', ref_seq: 2, verdict: 'FRAUD',
    });
    const after = await post(app, transfer('S-1', 5, { amount: 100 }));
    assert.equal(after.body.balance_after, 79900);
  });
});

// --- §8 the response schema -------------------------------------------------

describe('the response schema', () => {
  it('a money event carries balance_after and an explanation', async () => {
    const app = makeApp();
    await post(app, sessionStart('S-1'));
    const response = await post(app, transfer('S-1', 2, { amount: 5000 }));

    assert.equal(response.body.balance_after, 75000);
    assert.equal(typeof response.body.explanation, 'string');
    assert.ok(response.body.explanation.length > 0);
  });

  it('the facts carry every feature an enabled rule reads, and nothing else', async () => {
    const app = makeApp();
    await post(app, sessionStart('S-1', 1, {
      config: config({
        rules: ruleset('R-1', [{
          id: 'R-1', priority: 10, enabled: true,
          text: 'If the customer has failed to log in 2 or more times in the 45 minutes before this event, then hold it for the analysts as an account takeover, and keep checking the rest.',
        }]),
      }),
    }));
    const response = await post(app, transfer('S-1', 2, { amount: 100 }));

    // Only the fact the rule reads, and no event.* fields.
    assert.deepEqual(Object.keys(response.body.facts), ['f.failed_logins_45m']);
    assert.equal(response.body.facts['f.failed_logins_45m'], 0);
  });

  it('a disabled rule contributes no facts', async () => {
    const app = makeApp();
    await post(app, sessionStart('S-1', 1, {
      config: config({
        rules: ruleset('R-1', [{
          id: 'R-OFF', priority: 10, enabled: false,
          text: 'If the customer has failed to log in 2 or more times in the 45 minutes before this event, then hold it for the analysts as an account takeover, and keep checking the rest.',
        }]),
      }),
    }));
    const response = await post(app, transfer('S-1', 2, { amount: 100 }));
    assert.deepEqual(response.body.facts, {});
  });
});
