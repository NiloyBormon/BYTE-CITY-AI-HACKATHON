/**
 * The §9.3 feature table.
 *
 * Each row of the spec's table becomes one entry in FEATURES. The evaluator
 * (featureEngine.js) walks the night history filtered by type, key, window and
 * any per-row filter.
 *
 * Column meanings, straight from §9.3:
 *   types          event types counted by this feature
 *   key            the field a past event must share with the current event
 *   window         minutes; the window is [t - W, t] inclusive on both ends
 *   cur            whether the current event itself counts (if it qualifies)
 *   empty          the value when nothing counts
 */

const OUT_TYPES = ['TRANSFER', 'MFS_CASHOUT', 'CARD_TXN', 'BILL_PAY'];

/** Read a dotted path from an event, returning undefined when absent. */
export function getPath(event, path) {
  let current = event;
  for (const part of path.split('.')) {
    if (current === null || typeof current !== 'object') return undefined;
    if (!Object.prototype.hasOwnProperty.call(current, part)) return undefined;
    current = current[part];
  }
  return current;
}

const isAmountAtLeast10000 = (event) =>
  Number.isInteger(event.amount) && event.amount >= 10000;

const isAmountAtMost100 = (event) =>
  Number.isInteger(event.amount) && event.amount <= 100;

const isFirstSeenMissing = (event) => {
  const cp = event.counterparty;
  if (cp === null || typeof cp !== 'object') return false;
  return cp.first_seen === null || cp.first_seen === undefined;
};

const isSuccessFalse = (event) => event.success === false;

const isSuccessTrue = (event) => event.success === true;

/**
 * @typedef {object} FeatureSpec
 * @property {string} name
 * @property {string[]} types
 * @property {string} key             field name on the event, or dotted path
 * @property {number|null} window      minutes; null means "whole night"
 * @property {boolean} cur             does the current event count?
 * @property {*} empty                value when nothing counts; null = missing
 * @property {string} kind             count|sum|max|distinct|last|mins_since
 * @property {string|null} [field]    field aggregated for sum/max/last
 * @property {Function|null} [filter]
 * @property {string|null} [distinctField]
 */

/** @type {Map<string, FeatureSpec>} */
export const FEATURES = new Map();

const add = (spec) => {
  FEATURES.set(spec.name, spec);
};

// --- counts -----------------------------------------------------------------
add({ name: 'f.agents_90m', types: ['MFS_CASHOUT'], key: 'account_id', window: 90, cur: true, empty: 0, kind: 'distinct', distinctField: 'agent_id' });
add({ name: 'f.bills_20m', types: ['BILL_PAY'], key: 'account_id', window: 20, cur: false, empty: 0, kind: 'count' });
add({ name: 'f.card_30m', types: ['CARD_TXN'], key: 'card_id', window: 30, cur: false, empty: 0, kind: 'count' });
add({ name: 'f.card_cnt_5m', types: ['CARD_TXN'], key: 'card_id', window: 5, cur: false, empty: 0, kind: 'count' });
add({ name: 'f.card_count_10m', types: ['CARD_TXN'], key: 'card_id', window: 10, cur: false, empty: 0, kind: 'count' });
add({ name: 'f.card_txn_15m', types: ['CARD_TXN'], key: 'card_id', window: 15, cur: false, empty: 0, kind: 'count' });
add({ name: 'f.cash_count_60m', types: ['MFS_CASHOUT'], key: 'customer.id', window: 60, cur: false, empty: 0, kind: 'count' });
add({ name: 'f.cashouts_10m', types: ['MFS_CASHOUT'], key: 'account_id', window: 10, cur: false, empty: 0, kind: 'count' });
add({ name: 'f.dev_big_60m', types: ['TRANSFER', 'MFS_CASHOUT'], key: 'device_id', window: 60, cur: false, empty: 0, kind: 'count', filter: isAmountAtLeast10000 });
add({ name: 'f.dev_fail_30m', types: ['LOGIN'], key: 'device_id', window: 30, cur: false, empty: 0, kind: 'count', filter: isSuccessFalse });
add({ name: 'f.devices_60m', types: ['LOGIN'], key: 'customer.id', window: 60, cur: false, empty: 0, kind: 'distinct', distinctField: 'device_id' });
add({ name: 'f.failed_25m', types: ['LOGIN'], key: 'customer.id', window: 25, cur: false, empty: 0, kind: 'count', filter: isSuccessFalse });
for (const n of [20, 30, 45, 60]) {
  add({ name: `f.failed_logins_${n}m`, types: ['LOGIN'], key: 'customer.id', window: n, cur: false, empty: 0, kind: 'count', filter: isSuccessFalse });
}
add({ name: 'f.out_cnt_60m', types: OUT_TYPES, key: 'account_id', window: 60, cur: false, empty: 0, kind: 'count' });
for (const n of [10, 15, 20, 25, 30]) {
  add({ name: `f.out_count_${n}m`, types: OUT_TYPES, key: 'account_id', window: n, cur: false, empty: 0, kind: 'count' });
}
add({ name: 'f.small_card_10m', types: ['CARD_TXN'], key: 'card_id', window: 10, cur: false, empty: 0, kind: 'count', filter: isAmountAtMost100 });

// --- distinct counts --------------------------------------------------------
add({ name: 'f.cp_senders_30m', types: ['TRANSFER'], key: 'counterparty.account_id', window: 30, cur: true, empty: 0, kind: 'distinct', distinctField: 'account_id' });
add({ name: 'f.dev_people_60m', types: ['LOGIN', 'TRANSFER'], key: 'device_id', window: 60, cur: false, empty: 0, kind: 'distinct', distinctField: 'customer.id' });
add({ name: 'f.payers_60m', types: ['TRANSFER'], key: 'counterparty.account_id', window: 60, cur: false, empty: 0, kind: 'distinct', distinctField: 'account_id' });
add({ name: 'f.senders_15m', types: ['TRANSFER'], key: 'counterparty.account_id', window: 15, cur: true, empty: 0, kind: 'distinct', distinctField: 'account_id' });
add({ name: 'f.senders_to_cp_60m', types: ['TRANSFER'], key: 'counterparty.account_id', window: 60, cur: true, empty: 0, kind: 'distinct', distinctField: 'account_id' });

// --- sums -------------------------------------------------------------------
add({ name: 'f.cust_amt_60m', types: ['TRANSFER', 'LOGIN'], key: 'customer.id', window: 60, cur: false, empty: 0, kind: 'sum', field: 'amount' });
add({ name: 'f.out_new_sum_90m', types: ['TRANSFER'], key: 'account_id', window: 90, cur: false, empty: 0, kind: 'sum', field: 'amount', filter: isFirstSeenMissing });
add({ name: 'f.out_sum_30m_inc', types: OUT_TYPES, key: 'account_id', window: 30, cur: true, empty: 0, kind: 'sum', field: 'amount' });
for (const n of [15, 30, 60, 90]) {
  add({ name: `f.out_sum_${n}m`, types: OUT_TYPES, key: 'account_id', window: n, cur: false, empty: 0, kind: 'sum', field: 'amount' });
}

// --- maxes ------------------------------------------------------------------
add({ name: 'f.card_max_120m', types: ['CARD_TXN'], key: 'card_id', window: 120, cur: true, empty: null, kind: 'max', field: 'amount' });
add({ name: 'f.card_max_30m', types: ['CARD_TXN'], key: 'card_id', window: 30, cur: false, empty: null, kind: 'max', field: 'amount' });
add({ name: 'f.cash_max_45m', types: ['MFS_CASHOUT'], key: 'account_id', window: 45, cur: false, empty: null, kind: 'max', field: 'amount' });
add({ name: 'f.tr_max_60m', types: ['TRANSFER'], key: 'account_id', window: 60, cur: false, empty: null, kind: 'max', field: 'amount' });

// --- last value (whole night, no window) ------------------------------------
add({ name: 'f.last_memo', types: ['TRANSFER'], key: 'account_id', window: null, cur: false, empty: null, kind: 'last', field: 'memo' });
add({ name: 'f.last_out_memo', types: ['TRANSFER', 'MFS_CASHOUT'], key: 'account_id', window: null, cur: false, empty: null, kind: 'last', field: 'memo' });
add({ name: 'f.last_reset_method', types: ['PASSWORD_RESET'], key: 'customer.id', window: null, cur: false, empty: null, kind: 'last', field: 'method' });
add({ name: 'f.new_device', types: ['DEVICE_CHANGE'], key: 'customer.id', window: null, cur: false, empty: null, kind: 'last', field: 'new_device_id' });

// --- minutes since (whole night, no window) ---------------------------------
add({ name: 'f.mins_since_device_change', types: ['DEVICE_CHANGE'], key: 'customer.id', window: null, cur: false, empty: null, kind: 'mins_since', field: 'ts' });
add({ name: 'f.mins_since_fail', types: ['LOGIN'], key: 'customer.id', window: null, cur: false, empty: null, kind: 'mins_since', field: 'ts', filter: isSuccessFalse });
add({ name: 'f.mins_since_login', types: ['LOGIN'], key: 'customer.id', window: null, cur: false, empty: null, kind: 'mins_since', field: 'ts', filter: isSuccessTrue });
add({ name: 'f.mins_since_out', types: OUT_TYPES, key: 'account_id', window: null, cur: false, empty: null, kind: 'mins_since', field: 'ts' });
add({ name: 'f.mins_since_reset', types: ['PASSWORD_RESET'], key: 'customer.id', window: null, cur: false, empty: null, kind: 'mins_since', field: 'ts' });
add({ name: 'f.mins_since_sim_swap', types: ['SIM_SWAP'], key: 'customer.id', window: null, cur: false, empty: null, kind: 'mins_since', field: 'ts' });

/** Every known feature keyword, sorted. */
export const featureNames = () => [...FEATURES.keys()].sort();

/** The spec's §9.3 table has 49 rows. */
export const FEATURE_COUNT = FEATURES.size;
