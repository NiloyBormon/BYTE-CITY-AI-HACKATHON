/**
 * The §8.5 built-in facts.
 *
 * Each fact reads the current event, the session's account balances and the
 * night's history. A fact that does not apply to this event type is missing.
 */

import { CONFIRMED_FRAUD_DEFAULT } from '../config.js';
import { DHAKA_OFFSET_HOURS } from '../config.js';

/**
 * The hour on a Dhaka clock (UTC+06:00) when the event happened, 0-23.
 */
export function dhakaHour(ts) {
  const parsed = Date.parse(ts);
  if (!Number.isFinite(parsed)) return null;
  return new Date(parsed + DHAKA_OFFSET_HOURS * 3600000).getUTCHours();
}

/**
 * The Dhaka calendar date (YYYY-MM-DD) of a timestamp.
 */
export function dhakaDate(ts) {
  const parsed = Date.parse(ts);
  if (!Number.isFinite(parsed)) return null;
  return new Date(parsed + DHAKA_OFFSET_HOURS * 3600000).toISOString().slice(0, 10);
}

/**
 * Whole days between two timestamps on the Dhaka calendar.
 *
 * The count is of calendar days, not of 24-hour spans, so a first_seen late
 * yesterday is 1 day ago even at 01:00.
 */
export function dhakaDaysBetween(fromTs, toTs) {
  const from = dhakaDate(fromTs);
  const to = dhakaDate(toTs);
  if (from === null || to === null) return null;
  const fromMs = Date.parse(`${from}T00:00:00Z`);
  const toMs = Date.parse(`${to}T00:00:00Z`);
  if (!Number.isFinite(fromMs) || !Number.isFinite(toMs)) return null;
  return Math.round((toMs - fromMs) / 86400000);
}

/**
 * Compute the built-in facts for one event.
 *
 * @param {object} event     the event being decided
 * @param {object} context   {
 *   balance:       the account's available balance before this event,
 *   isMoneyOut:    whether the event moves money out,
 *   history:       past events, oldest first,
 *   fraudsters:    a Set of payee account ids analysts marked as fraudsters,
 *   beneficiaryAdds: a Map of payee account id -> ts of the last add,
 * }
 * @returns {Map<string, *>} fact name -> value
 */
export function computeBuiltinFacts(event, context) {
  const facts = new Map();
  const { balance, isMoneyOut, history, fraudsters, beneficiaryAdds } = context;

  const isTransfer = event.type === 'TRANSFER';

  // account.balance - the available balance just before this event.
  facts.set('account.balance', isMoneyOut ? balance : null);

  // txn.hour - the Dhaka-clock hour of the event.
  facts.set('txn.hour', isMoneyOut ? dhakaHour(event.ts) : null);

  // txn.geo_is_home - geo exactly equals customer.home_geo. Money-out events
  // that carry a geo; missing on others.
  const geo = event.geo;
  const homeGeo = event.customer?.home_geo;
  if (isMoneyOut && geo !== undefined && geo !== null && homeGeo !== undefined && homeGeo !== null) {
    facts.set('txn.geo_is_home', geo === homeGeo);
  } else {
    facts.set('txn.geo_is_home', null);
  }

  // txn.amount_pct_of_monthly_avg - floor(amount * 100 / max(1, avg)).
  if (isMoneyOut && Number.isInteger(event.amount)) {
    const avg = event.customer?.avg_monthly_out;
    const divisor = Number.isInteger(avg) && avg > 1 ? avg : 1;
    facts.set('txn.amount_pct_of_monthly_avg', Math.floor((event.amount * 100) / divisor));
  } else {
    facts.set('txn.amount_pct_of_monthly_avg', null);
  }

  // counterparty.is_new - first_seen is null. TRANSFER only.
  if (isTransfer) {
    const firstSeen = event.counterparty?.first_seen;
    facts.set('counterparty.is_new', firstSeen === null || firstSeen === undefined);
  } else {
    facts.set('counterparty.is_new', null);
  }

  // counterparty.first_seen_days - days ago on the Dhaka calendar.
  if (isTransfer) {
    const firstSeen = event.counterparty?.first_seen;
    if (firstSeen === null || firstSeen === undefined) {
      facts.set('counterparty.first_seen_days', null);
    } else {
      facts.set('counterparty.first_seen_days', dhakaDaysBetween(firstSeen, event.ts));
    }
  } else {
    facts.set('counterparty.first_seen_days', null);
  }

  // counterparty.confirmed_fraud - analysts marked this payee. TRANSFER only.
  if (isTransfer) {
    const payee = event.counterparty?.account_id;
    const known = payee !== undefined && payee !== null && fraudsters?.has(payee);
    facts.set('counterparty.confirmed_fraud', known ? true : CONFIRMED_FRAUD_DEFAULT);
  } else {
    facts.set('counterparty.confirmed_fraud', null);
  }

  // counterparty.mins_since_beneficiary_add - full minutes since this customer
  // last added this payee as beneficiary. TRANSFER only.
  if (isTransfer) {
    const payee = event.counterparty?.account_id;
    const customerId = event.customer?.id;
    let addedAt = null;
    if (payee !== undefined && payee !== null) {
      // The map is keyed by "<customer id>::<payee account id>" so one
      // customer's add never answers for another's.
      addedAt = beneficiaryAdds?.get(`${customerId}::${payee}`) ?? null;
    }
    if (addedAt === undefined || addedAt === null) {
      facts.set('counterparty.mins_since_beneficiary_add', null);
    } else {
      const delta = Date.parse(event.ts) - Date.parse(addedAt);
      facts.set('counterparty.mins_since_beneficiary_add', Number.isFinite(delta) ? Math.floor(delta / 60000) : null);
    }
  } else {
    facts.set('counterparty.mins_since_beneficiary_add', null);
  }

  return facts;
}

/** The names of the built-in facts, in the order §8.5 lists them. */
export const BUILTIN_FACT_NAMES = [
  'account.balance',
  'txn.hour',
  'txn.geo_is_home',
  'txn.amount_pct_of_monthly_avg',
  'counterparty.is_new',
  'counterparty.first_seen_days',
  'counterparty.confirmed_fraud',
  'counterparty.mins_since_beneficiary_add',
];
