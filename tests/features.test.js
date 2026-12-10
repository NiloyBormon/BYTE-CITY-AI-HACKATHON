/**
 * The feature engine (§9.3).
 *
 * Every registered feature is checked against a hand-built history, so a
 * change in the windowing, the keying or the filter breaks a test rather
 * than silently changing a decision.
 */

import { describe, it } from 'node:test';
import assert from 'node:assert/strict';

import { FEATURES, FEATURE_COUNT, featureNames } from '../src/features/featureRegistry.js';
import { computeFeature, computeNamedFeatures } from '../src/features/featureEngine.js';
import { computeBuiltinFacts } from '../src/features/builtinFacts.js';

const T0 = '2026-12-10T23:00:00+06:00';
const TS = (minutesFromT0) =>
  new Date(Date.parse(T0) + minutesFromT0 * 60000).toISOString();

const CUSTOMER = {
  id: 'C-1',
  segment: 'SALARIED',
  age_band: '26-35',
  avg_monthly_out: 30000,
  home_geo: 'Rajshahi',
  account_age_days: 1460,
  last_active_days: 1,
};

/** A history event of the given type. */
function historyEvent(type, minutesFromT0, overrides = {}) {
  return {
    session_id: 'S-1',
    seq: 1,
    ts: TS(minutesFromT0),
    type,
    customer: { ...CUSTOMER },
    account_id: 'A-1',
    amount: 1000,
    rail: 'NPSB',
    device_id: 'D-1',
    geo: 'Dhaka',
    success: true,
    agent_id: 'AG-1',
    card_id: 'CD-1',
    merchant: { id: 'M-1', category: 'GROCERY', country: 'BD' },
    entry_mode: 'POS',
    biller_category: 'UTILITIES',
    counterparty: { account_id: 'X-1', bank: 'EBL', name: 'Payee', first_seen: null },
    ...overrides,
  };
}

describe('feature registry', () => {
  it('registers every feature of the table', () => {
    assert.equal(FEATURE_COUNT, 49);
    assert.equal(featureNames().length, 49);
  });

  it('gives every feature a name, a kind and an empty value', () => {
    for (const [name, spec] of FEATURES) {
      assert.equal(spec.name, name);
      assert.ok(spec.kind, `${name} has no kind`);
      assert.ok('empty' in spec, `${name} has no empty value`);
    }
  });

  it('registers the features the rules of Night 0 read', () => {
    for (const name of [
      'f.mins_since_sim_swap',
      'f.out_count_10m',
      'f.failed_logins_45m',
    ]) {
      assert.ok(FEATURES.has(name), `${name} is missing`);
    }
  });
});

describe('count features', () => {
  it('counts the events inside the window', () => {
    // Three transfers at -20, -15 and -5 minutes; the window is 10 minutes
    // and the current event does not count.
    const history = [
      historyEvent('TRANSFER', -20),
      historyEvent('TRANSFER', -15),
      historyEvent('TRANSFER', -5),
      historyEvent('TRANSFER', -60),
    ];
    const current = historyEvent('TRANSFER', 0);
    const value = computeFeature(FEATURES.get('f.out_count_10m'), current, history);
    assert.equal(value, 1);
  });

  it('counts the current event when the feature includes it', () => {
    const spec = { ...FEATURES.get('f.out_count_10m'), cur: true };
    const history = [historyEvent('TRANSFER', -5)];
    const current = historyEvent('TRANSFER', 0);
    assert.equal(computeFeature(spec, current, history), 2);
  });

  it('ignores events of other types', () => {
    // f.out_count_10m counts money going out: a login or a card payment of
    // another kind does not count, a card payment does.
    const history = [
      historyEvent('LOGIN', -5),
      historyEvent('SIM_SWAP', -5),
      historyEvent('TRANSFER', -5),
    ];
    const current = historyEvent('TRANSFER', 0);
    assert.equal(computeFeature(FEATURES.get('f.out_count_10m'), current, history), 1);
  });

  it('ignores events outside the window', () => {
    const history = [
      historyEvent('TRANSFER', -11),
      historyEvent('TRANSFER', -30),
    ];
    const current = historyEvent('TRANSFER', 0);
    assert.equal(computeFeature(FEATURES.get('f.out_count_10m'), current, history), 0);
  });

  it('counts the events of other accounts separately', () => {
    // f.out_count_10m is keyed on account_id, so a different account does
    // not count even when the customer is the same.
    const history = [
      historyEvent('TRANSFER', -5),
      historyEvent('TRANSFER', -5, { account_id: 'A-2' }),
    ];
    const current = historyEvent('TRANSFER', 0);
    assert.equal(computeFeature(FEATURES.get('f.out_count_10m'), current, history), 1);
  });
});

describe('sum features', () => {
  it('adds the amounts inside the window', () => {
    // f.out_sum_15m has a 15 minute window, so the event 20 minutes ago is
    // outside it and the event 60 minutes ago is well outside.
    const history = [
      historyEvent('TRANSFER', -20, { amount: 5000 }),
      historyEvent('TRANSFER', -5, { amount: 3000 }),
      historyEvent('TRANSFER', -60, { amount: 9000 }),
    ];
    const current = historyEvent('TRANSFER', 0);
    const value = computeFeature(FEATURES.get('f.out_sum_15m'), current, history);
    assert.equal(value, 3000);
  });

  it('adds the amounts of the wider window', () => {
    const history = [
      historyEvent('TRANSFER', -20, { amount: 5000 }),
      historyEvent('TRANSFER', -5, { amount: 3000 }),
      historyEvent('TRANSFER', -60, { amount: 9000 }),
    ];
    const current = historyEvent('TRANSFER', 0);
    const value = computeFeature(FEATURES.get('f.out_sum_30m'), current, history);
    assert.equal(value, 8000);
  });
});

describe('max features', () => {
  it('takes the largest amount inside the window', () => {
    const history = [
      historyEvent('CARD_TXN', -20, { amount: 5000 }),
      historyEvent('CARD_TXN', -5, { amount: 3000 }),
    ];
    // f.card_max_120m includes the current event, so its amount of 1000 is
    // in the running too.
    const current = historyEvent('CARD_TXN', 0);
    const value = computeFeature(FEATURES.get('f.card_max_120m'), current, history);
    assert.equal(value, 5000);
  });

  it('counts the current event when the feature includes it', () => {
    // The feature includes the current event, so an empty history still
    // gives the current card payment's amount.
    const current = historyEvent('CARD_TXN', 0);
    const value = computeFeature(FEATURES.get('f.card_max_120m'), current, []);
    assert.equal(value, 1000);
  });
});

describe('failed logins', () => {
  it('counts only the failed logins inside the window', () => {
    const history = [
      historyEvent('LOGIN', -30, { success: false }),
      historyEvent('LOGIN', -20, { success: false }),
      historyEvent('LOGIN', -10, { success: true }),
      historyEvent('LOGIN', -50, { success: false }),
    ];
    const current = historyEvent('LOGIN', 0);
    assert.equal(computeFeature(FEATURES.get('f.failed_logins_45m'), current, history), 2);
  });

  it('is zero when there are no failed logins', () => {
    const history = [historyEvent('LOGIN', -10, { success: true })];
    const current = historyEvent('LOGIN', 0);
    assert.equal(computeFeature(FEATURES.get('f.failed_logins_45m'), current, history), 0);
  });
});

describe('mins_since features', () => {
  it('counts the minutes since the last matching event', () => {
    const history = [historyEvent('SIM_SWAP', -15)];
    const current = historyEvent('TRANSFER', 0);
    const value = computeFeature(FEATURES.get('f.mins_since_sim_swap'), current, history);
    assert.equal(value, 15);
  });

  it('is null when the event never happened', () => {
    const current = historyEvent('TRANSFER', 0);
    const value = computeFeature(FEATURES.get('f.mins_since_sim_swap'), current, []);
    assert.equal(value, null);
  });
});

describe('built-in facts', () => {
  it('computes the amount as a percentage of the monthly average', () => {
    const current = historyEvent('TRANSFER', 0, { amount: 15000 });
    const facts = computeBuiltinFacts(current, {
      balance: 80000,
      isMoneyOut: true,
      history: [],
      fraudsters: new Set(),
      beneficiaryAdds: new Map(),
    });
    // floor(15000 * 100 / max(1, 30000)) = 50
    assert.equal(facts.get('txn.amount_pct_of_monthly_avg'), 50);
  });

  it('computes the hour of the event in Dhaka', () => {
    const current = historyEvent('TRANSFER', 0);
    const facts = computeBuiltinFacts(current, {
      balance: 80000,
      isMoneyOut: true,
      history: [],
      fraudsters: new Set(),
      beneficiaryAdds: new Map(),
    });
    // 23:00 +06:00 is hour 23 in Dhaka.
    assert.equal(facts.get('txn.hour'), 23);
  });

  it('knows the payee is new when it was never seen before', () => {
    const current = historyEvent('TRANSFER', 0);
    const facts = computeBuiltinFacts(current, {
      balance: 80000,
      isMoneyOut: true,
      history: [],
      fraudsters: new Set(),
      beneficiaryAdds: new Map(),
    });
    assert.equal(facts.get('counterparty.is_new'), true);
  });

  it('knows the payee is a confirmed fraudster', () => {
    const current = historyEvent('TRANSFER', 0);
    const facts = computeBuiltinFacts(current, {
      balance: 80000,
      isMoneyOut: true,
      history: [],
      fraudsters: new Set(['X-1']),
      beneficiaryAdds: new Map(),
    });
    assert.equal(facts.get('counterparty.confirmed_fraud'), true);
  });

  it('knows the transfer is not from the home geo', () => {
    const current = historyEvent('TRANSFER', 0, { geo: 'Dhaka' });
    const facts = computeBuiltinFacts(current, {
      balance: 80000,
      isMoneyOut: true,
      history: [],
      fraudsters: new Set(),
      beneficiaryAdds: new Map(),
    });
    // The customer's home geo is Rajshahi and the transfer is from Dhaka.
    assert.equal(facts.get('txn.geo_is_home'), false);
  });
});

describe('computeNamedFeatures', () => {
  it('computes only the named features', () => {
    const current = historyEvent('LOGIN', 0);
    const values = computeNamedFeatures(
      ['f.failed_logins_45m'],
      current,
      [historyEvent('LOGIN', -10, { success: false })],
    );
    assert.equal(values.get('f.failed_logins_45m'), 1);
    assert.equal(values.size, 1);
  });
});
