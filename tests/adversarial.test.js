/**
 * Adversarial cases.
 *
 * The cases here are the ones the spec and the guidance call out by name:
 * bursts of simultaneous requests, duplicates before and after processing,
 * conflicting payloads, missing sequences, late arrivals, midnight rollover,
 * large amounts, unicode memos, time-window boundaries and the rest.
 */

import { describe, it } from 'node:test';
import assert from 'node:assert/strict';

import { makeApp, post, sessionStart, transfer, login, config, ruleset, CUSTOMER } from './helpers.js';

const HOLD_RULE = {
  id: 'R-HOLD',
  priority: 10,
  enabled: true,
  text: 'Hold it for the analysts as an account takeover if the amount is 1000 Taka or more.',
};

const DECLINE_RULE = {
  id: 'R-DECLINE',
  priority: 10,
  enabled: true,
  text: 'Decline it as an account takeover and freeze the account if the amount is 1000 Taka or more.',
};

describe('bursts of simultaneous requests', () => {
  it('answers thirty simultaneous withdrawals in order', async () => {
    const app = makeApp();
    await post(app, sessionStart('S-1'));

    const responses = await Promise.all(
      Array.from({ length: 30 }, (_, index) =>
        post(app, transfer('S-1', index + 2, { amount: 100 }))),
    );

    for (const response of responses) {
      assert.equal(response.status, 200);
      assert.equal(response.body.decision, 'APPROVE');
    }
    // Every one of the thirty was applied exactly once.
    const session = app.locals.manager.get('S-1');
    assert.equal(session.ledger.balance('A-1'), 80000 - 30 * 100);
  });

  it('keeps many simultaneous sessions apart', async () => {
    const app = makeApp();
    const sessionIds = Array.from({ length: 20 }, (_, index) => `S-${index}`);

    await Promise.all(sessionIds.map((id) => post(app, sessionStart(id))));

    const responses = await Promise.all(
      sessionIds.map((id) => post(app, transfer(id, 2, { amount: 1000 }))),
    );

    for (const response of responses) {
      assert.equal(response.status, 200);
      assert.equal(response.body.balance_after, 79000);
    }
  });

  it('answers a duplicate sent before the first one is processed', async () => {
    const app = makeApp();
    await post(app, sessionStart('S-1'));

    const first = post(app, transfer('S-1', 2, { amount: 1000 }));
    const second = post(app, transfer('S-1', 2, { amount: 1000 }));

    const [a, b] = await Promise.all([first, second]);
    assert.equal(a.status, 200);
    assert.equal(b.status, 200);
    assert.deepEqual(a.body, b.body);
    // Applied once.
    assert.equal(app.locals.manager.get('S-1').ledger.balance('A-1'), 79000);
  });
});

describe('duplicate payloads', () => {
  it('reports a conflicting duplicate', async () => {
    const app = makeApp();
    await post(app, sessionStart('S-1'));
    await post(app, transfer('S-1', 2, { amount: 1000 }));
    const conflict = await post(app, transfer('S-1', 2, { amount: 2000 }));
    assert.equal(conflict.status, 409);
    assert.equal(conflict.body.error, 'PAYLOAD_MISMATCH');
  });

  it('reports a conflicting duplicate sent at the same time', async () => {
    const app = makeApp();
    await post(app, sessionStart('S-1'));

    const [a, b] = await Promise.all([
      post(app, transfer('S-1', 2, { amount: 1000 })),
      post(app, transfer('S-1', 2, { amount: 2000 })),
    ]);

    const statuses = [a.status, b.status].sort();
    assert.deepEqual(statuses, [200, 409]);
  });
});

describe('missing sequences', () => {
  it('skips a missing seq and keeps going', async () => {
    const app = makeApp();
    await post(app, sessionStart('S-1', 1, {
      config: config({ gap_timeout_ms: 80 }),
    }));

    // seq 2 never arrives.
    const third = await post(app, transfer('S-1', 3, { amount: 1000 }));
    assert.equal(third.status, 200);
  });

  it('skips consecutive missing seqs', async () => {
    const app = makeApp();
    await post(app, sessionStart('S-1', 1, {
      config: config({ gap_timeout_ms: 80 }),
    }));

    // seqs 2, 3 and 4 never arrive; seq 5 must still be answered.
    const fifth = await post(app, transfer('S-1', 5, { amount: 1000 }));
    assert.equal(fifth.status, 200);
    assert.equal(fifth.body.balance_after, 79000);
  });

  it('answers a late arrival as stale', async () => {
    const app = makeApp();
    await post(app, sessionStart('S-1', 1, {
      config: config({ gap_timeout_ms: 80 }),
    }));

    await post(app, transfer('S-1', 3, { amount: 1000 }));
    const late = await post(app, transfer('S-1', 2, { amount: 1000 }));
    assert.equal(late.status, 409);
    assert.equal(late.body.error, 'STALE_SEQ');
  });

  it('waits for a missing seq that arrives in time', async () => {
    const app = makeApp();
    await post(app, sessionStart('S-1', 1, {
      config: config({ gap_timeout_ms: 2000 }),
    }));

    const later = post(app, transfer('S-1', 3, { amount: 1000 }));
    const missing = post(app, transfer('S-1', 2, { amount: 2000 }));

    const [a, b] = await Promise.all([later, missing]);
    assert.equal(a.status, 200);
    assert.equal(b.status, 200);
    // Both were applied, in seq order.
    assert.equal(a.body.balance_after, 77000);
  });
});

describe('invalid events followed by corrected events', () => {
  it('accepts the corrected event at the same seq', async () => {
    const app = makeApp();
    await post(app, sessionStart('S-1'));

    const bad = await post(app, transfer('S-1', 2, { amount: -5 }));
    assert.equal(bad.status, 400);

    const good = await post(app, transfer('S-1', 2, { amount: 1000 }));
    assert.equal(good.status, 200);
    assert.equal(good.body.balance_after, 79000);
  });
});

describe('frozen accounts and money in', () => {
  it('credits a frozen account', async () => {
    const app = makeApp();
    await post(app, sessionStart('S-1', 1, {
      config: config({ rules: ruleset('R-1', [DECLINE_RULE]) }),
    }));

    const declined = await post(app, transfer('S-1', 2, { amount: 5000 }));
    assert.equal(declined.body.actions.length, 1);

    const credit = await post(app, {
      session_id: 'S-1',
      seq: 3,
      ts: '2026-12-10T23:10:00+06:00',
      received_at: '2026-12-10T23:10:00+06:00',
      type: 'SALARY_CREDIT',
      customer: { ...CUSTOMER },
      account_id: 'A-1',
      amount: 20000,
      source: 'ACME',
    });
    // Money coming in is approved even for a frozen account.
    assert.equal(credit.body.decision, 'APPROVE');
    assert.equal(credit.body.balance_after, 100000);
  });
});

describe('large amounts', () => {
  it('handles an amount beyond 32 bits', async () => {
    const app = makeApp();
    await post(app, sessionStart('S-1', 1, {
      config: config({
        accounts: [{ account_id: 'A-1', customer_id: 'C-1', balance: 9007199254740993 }],
        rules: ruleset('R-1', [{
          id: 'R-BIG',
          priority: 10,
          enabled: true,
          text: 'Decline it as an account takeover if the amount is 9007199254740993 Taka or more.',
        }]),
      }),
    }));

    const response = await post(app, transfer('S-1', 2, { amount: 9007199254740993 }));
    assert.equal(response.body.decision, 'DECLINE');
    assert.equal(response.body.balance_after, 9007199254740993);
  });
});

describe('midnight rollover', () => {
  it('keeps the history across midnight', async () => {
    const app = makeApp();
    await post(app, sessionStart('S-1', 1, {
      config: config({ gap_timeout_ms: 100 }),
    }));

    // A transfer at 23:50 and one at 00:10 are twenty minutes apart, so the
    // ten minute window holds only the later one.
    await post(app, transfer('S-1', 2, {
      amount: 1000,
      ts: '2026-12-10T23:50:00+06:00',
      received_at: '2026-12-10T23:50:00+06:00',
    }));

    const response = await post(app, transfer('S-1', 3, {
      amount: 1000,
      ts: '2026-12-11T00:10:00+06:00',
      received_at: '2026-12-11T00:10:00+06:00',
    }));
    assert.equal(response.status, 200);
    assert.equal(response.body.balance_after, 78000);
  });

  it('gives a new hold bucket after midnight', async () => {
    const app = makeApp();
    await post(app, sessionStart('S-1', 1, {
      config: config({ hold_capacity_per_hour: 1, rules: ruleset('R-1', [HOLD_RULE]) }),
    }));

    const before = await post(app, transfer('S-1', 2, {
      amount: 5000, ts: '2026-12-10T23:50:00+06:00',
    }));
    assert.equal(before.body.decision, 'HOLD');

    const after = await post(app, transfer('S-1', 3, {
      amount: 5000, ts: '2026-12-11T00:10:00+06:00',
    }));
    assert.equal(after.body.decision, 'HOLD');
  });
});

describe('unicode memos', () => {
  it('matches a memo that carries non-ascii text', async () => {
    const app = makeApp();
    await post(app, sessionStart('S-1', 1, {
      config: config({
        rules: ruleset('R-1', [{
          id: 'R-MEMO',
          priority: 10,
          enabled: true,
          text: 'If the memo contains any of these, ignoring case: "café", then decline it as mule activity.',
        }]),
      }),
    }));

    const response = await post(app, transfer('S-1', 2, {
      amount: 5000,
      memo: 'Payment for CAFÉ supplies',
    }));
    assert.equal(response.body.decision, 'DECLINE');
    assert.deepEqual(response.body.reason_codes, ['MULE_ACTIVITY']);
  });

  it('does not match a memo that does not carry the text', async () => {
    const app = makeApp();
    await post(app, sessionStart('S-1', 1, {
      config: config({
        rules: ruleset('R-1', [{
          id: 'R-MEMO',
          priority: 10,
          enabled: true,
          text: 'If the memo contains any of these, ignoring case: "café", then decline it as mule activity.',
        }]),
      }),
    }));

    const response = await post(app, transfer('S-1', 2, {
      amount: 5000,
      memo: 'Payment for tea',
    }));
    assert.equal(response.body.decision, 'APPROVE');
  });
});

describe('time window boundaries', () => {
  it('counts the event exactly on the window edge', async () => {
    const app = makeApp();
    await post(app, sessionStart('S-1', 1, {
      config: config({
        gap_timeout_ms: 100,
        rules: ruleset('R-1', [{
          id: 'R-WINDOW',
          priority: 10,
          enabled: true,
          text: 'If the account has already sent 1 or more outgoing payments in the 10 minutes before this one, then decline it as mule activity.',
        }]),
      }),
    }));

    // The first transfer is at 23:40, the second at 23:50: exactly ten
    // minutes later, so it is inside the window.
    await post(app, transfer('S-1', 2, {
      amount: 1000, ts: '2026-12-10T23:40:00+06:00',
    }));
    const onEdge = await post(app, transfer('S-1', 3, {
      amount: 1000, ts: '2026-12-10T23:50:00+06:00',
    }));
    assert.equal(onEdge.body.decision, 'DECLINE');
  });

  it('does not count the event just outside the window', async () => {
    const app = makeApp();
    await post(app, sessionStart('S-1', 1, {
      config: config({
        gap_timeout_ms: 100,
        rules: ruleset('R-1', [{
          id: 'R-WINDOW',
          priority: 10,
          enabled: true,
          text: 'If the account has already sent 1 or more outgoing payments in the 10 minutes before this one, then decline it as mule activity.',
        }]),
      }),
    }));

    await post(app, transfer('S-1', 2, {
      amount: 1000, ts: '2026-12-10T23:40:00+06:00',
    }));
    const outside = await post(app, transfer('S-1', 3, {
      amount: 1000, ts: '2026-12-10T23:50:01+06:00',
    }));
    assert.equal(outside.body.decision, 'APPROVE');
  });
});

describe('multiple matching rules', () => {
  it('reports every matched rule', async () => {
    const app = makeApp();
    await post(app, sessionStart('S-1', 1, {
      config: config({
        rules: ruleset('R-1', [
          {
            id: 'R-A',
            priority: 10,
            enabled: true,
            text: 'If the amount is 1000 Taka or more, then hold it for the analysts as an account takeover.',
          },
          {
            id: 'R-B',
            priority: 20,
            enabled: true,
            text: 'If the amount is 1000 Taka or more, then decline it as mule activity.',
          },
        ]),
      }),
    }));

    const response = await post(app, transfer('S-1', 2, { amount: 5000 }));
    assert.deepEqual(response.body.matched_rules, ['R-A', 'R-B']);
    // The last matched rule wins.
    assert.equal(response.body.decision, 'DECLINE');
  });

  it('skips a disabled rule', async () => {
    const app = makeApp();
    await post(app, sessionStart('S-1', 1, {
      config: config({
        rules: ruleset('R-1', [
          {
            id: 'R-A',
            priority: 10,
            enabled: false,
            text: 'If the amount is 1000 Taka or more, then decline it as an account takeover.',
          },
        ]),
      }),
    }));

    const response = await post(app, transfer('S-1', 2, { amount: 5000 }));
    assert.equal(response.body.decision, 'APPROVE');
    assert.deepEqual(response.body.matched_rules, []);
  });

  it('stops at a rule that says so', async () => {
    const app = makeApp();
    await post(app, sessionStart('S-1', 1, {
      config: config({
        rules: ruleset('R-1', [
          {
            id: 'R-A',
            priority: 10,
            enabled: true,
            text: "If the amount is 1000 Taka or more, then decline it as an account takeover and don't check any further rules.",
          },
          {
            id: 'R-B',
            priority: 20,
            enabled: true,
            text: 'If the amount is 1000 Taka or more, then decline it as mule activity.',
          },
        ]),
      }),
    }));

    const response = await post(app, transfer('S-1', 2, { amount: 5000 }));
    assert.deepEqual(response.body.matched_rules, ['R-A']);
    assert.deepEqual(response.body.reason_codes, ['ACCOUNT_TAKEOVER']);
  });

  it('breaks a priority tie by the rule id', async () => {
    const app = makeApp();
    await post(app, sessionStart('S-1', 1, {
      config: config({
        rules: ruleset('R-1', [
          {
            id: 'R-B',
            priority: 10,
            enabled: true,
            text: 'If the amount is 1000 Taka or more, then decline it as mule activity.',
          },
          {
            id: 'R-A',
            priority: 10,
            enabled: true,
            text: 'If the amount is 1000 Taka or more, then hold it for the analysts as an account takeover.',
          },
        ]),
      }),
    }));

    const response = await post(app, transfer('S-1', 2, { amount: 5000 }));
    // R-A comes first because the ids are compared by code point.
    assert.deepEqual(response.body.matched_rules, ['R-A', 'R-B']);
  });
});

describe('features across a rules change', () => {
  it('keeps the history when the rules change', async () => {
    const app = makeApp();
    await post(app, sessionStart('S-1'));

    // Two failed logins before the rules change.
    await post(app, login('S-1', 2, {
      success: false, ts: '2026-12-10T22:40:00+06:00',
    }));
    await post(app, login('S-1', 3, {
      success: false, ts: '2026-12-10T23:03:00+06:00',
    }));

    await post(app, {
      session_id: 'S-1',
      seq: 4,
      ts: '2026-12-10T23:10:00+06:00',
      received_at: '2026-12-10T23:10:00+06:00',
      type: 'RULES_UPDATE',
      rules: ruleset('R-2', [{
        id: 'R-FAILED',
        priority: 10,
        enabled: true,
        text: 'If the customer has failed to log in 2 or more times in the 45 minutes before this event, then hold it for the analysts as an account takeover.',
      }]),
    });

    const response = await post(app, transfer('S-1', 5, {
      amount: 1000, ts: '2026-12-10T23:20:00+06:00',
    }));
    assert.equal(response.body.decision, 'HOLD');
    // The failed logins from before the rules change still count.
    assert.equal(response.body.facts['f.failed_logins_45m'], 2);
  });
});

describe('unknown features and missing values', () => {
  it('answers a rule that reads an unknown fact', async () => {
    const app = makeApp();
    await post(app, sessionStart('S-1', 1, {
      config: config({
        rules: ruleset('R-1', [{
          id: 'R-UNKNOWN',
          priority: 10,
          enabled: true,
          text: 'If the moon is in the seventh house, then decline it as mule activity.',
        }]),
      }),
    }));

    const response = await post(app, transfer('S-1', 2, { amount: 5000 }));
    assert.equal(response.status, 200);
    assert.equal(response.body.decision, 'APPROVE');
  });

  it('answers a rule that reads a missing field', async () => {
    const app = makeApp();
    await post(app, sessionStart('S-1', 1, {
      config: config({
        rules: ruleset('R-1', [{
          id: 'R-MEMO',
          priority: 10,
          enabled: true,
          text: 'If the memo is "invest bonus", then decline it as social engineering scam.',
        }]),
      }),
    }));

    // The transfer has no memo, so the condition is false.
    const response = await post(app, transfer('S-1', 2, { amount: 5000 }));
    assert.equal(response.body.decision, 'APPROVE');
  });
});

describe('nested logical expressions', () => {
  it('reads a nested either inside both', async () => {
    const app = makeApp();
    await post(app, sessionStart('S-1', 1, {
      config: config({
        rules: ruleset('R-1', [{
          id: 'R-NESTED',
          priority: 10,
          enabled: true,
          text: 'If both the amount is 1000 Taka or more and either the rail is "NPSB" or the geo is "Dhaka", then decline it as mule activity.',
        }]),
      }),
    }));

    const matched = await post(app, transfer('S-1', 2, { amount: 5000, rail: 'NPSB' }));
    assert.equal(matched.body.decision, 'DECLINE');

    const notMatched = await post(app, transfer('S-1', 3, { amount: 5000, rail: 'RTGS', geo: 'Chittagong' }));
    assert.equal(notMatched.body.decision, 'APPROVE');
  });
});
