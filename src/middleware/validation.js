/**
 * Request validation.
 *
 * §6.2 lists the nine error codes. §13.3 fixes the order the checks run in,
 * so the same event always produces the same error.
 *
 * "Each invalid test event has exactly one problem." (An invalid event (400)
 * changes no state, is not stored, and does not take its seq's turn; a 422
 * does take its seq's turn.)
 *
 * §7.2 to §7.7 say which fields each event carries and which of them are
 * required. A field that is absent, or present with the value null, is a
 * MISSING_FIELD; a field that carries the wrong type, an unknown enum, an
 * impossible date or a malformed timestamp is an INVALID_FIELD.
 */

import {
  ALL_EVENT_TYPES,
  AGE_BANDS,
  ENTRY_MODES,
  MONEY_EVENT_TYPES,
  RAILS,
  REQUIRED_FIELDS,
  SEGMENTS,
  ValidationError,
  VERDICTS,
} from '../engine/keywordRegistry.js';
import { VALIDATION_ORDER } from '../config.js';
import { isValidDate, isValidTimestamp } from '../utils/temporal.js';

const isPlainObject = (value) =>
  value !== null && typeof value === 'object' && !Array.isArray(value);

const isPositiveInteger = (value) => Number.isInteger(value) && value > 0;

const isNonNegativeInteger = (value) => Number.isInteger(value) && value >= 0;

const has = (object, key) => Object.prototype.hasOwnProperty.call(object, key);

/**
 * Check the envelope: session_id, seq, type, ts, received_at.
 *
 * §7.2 lists all five, and none of them may be null.
 */
function validateEnvelope(event) {
  if (!has(event, 'session_id')
      || event.session_id === null || event.session_id === undefined) {
    throw new ValidationError('MISSING_FIELD', 'session_id');
  }
  if (typeof event.session_id !== 'string') {
    throw new ValidationError('INVALID_FIELD', 'session_id');
  }

  if (!has(event, 'seq')
      || event.seq === null || event.seq === undefined) {
    throw new ValidationError('MISSING_FIELD', 'seq');
  }
  if (!Number.isInteger(event.seq)) {
    throw new ValidationError('INVALID_FIELD', 'seq');
  }

  if (!has(event, 'type')
      || event.type === null || event.type === undefined) {
    throw new ValidationError('MISSING_FIELD', 'type');
  }
  if (!ALL_EVENT_TYPES.includes(event.type)) {
    throw new ValidationError('UNKNOWN_TYPE', String(event.type));
  }

  if (!has(event, 'ts')
      || event.ts === null || event.ts === undefined) {
    throw new ValidationError('MISSING_FIELD', 'ts');
  }
  if (!isValidTimestamp(event.ts)) {
    throw new ValidationError('INVALID_FIELD', 'ts');
  }

  // received_at is part of the envelope of every event (§7.1, §7.2). No rule
  // and no pipeline step reads it, but it is still a required field.
  if (!has(event, 'received_at')
      || event.received_at === null || event.received_at === undefined) {
    throw new ValidationError('MISSING_FIELD', 'received_at');
  }
  if (!isValidTimestamp(event.received_at)) {
    throw new ValidationError('INVALID_FIELD', 'received_at');
  }
}

/**
 * Check the fields a given event type requires, and the values of the
 * fields with a fixed shape.
 */
function validateTypeSpecific(event) {
  const type = event.type;

  for (const field of REQUIRED_FIELDS[type] ?? []) {
    const value = event[field];
    if (value === undefined || value === null) {
      throw new ValidationError('MISSING_FIELD', field);
    }
  }

  if (type === 'SESSION_START') {
    validateSessionConfig(event.config);
    return;
  }

  if (type === 'RULES_UPDATE') {
    if (!isPlainObject(event.rules)) {
      throw new ValidationError('INVALID_FIELD', 'rules');
    }
    return;
  }

  if (type === 'ANALYST_VERDICT') {
    if (!Number.isInteger(event.ref_seq)) {
      throw new ValidationError('INVALID_FIELD', 'ref_seq');
    }
    if (!VERDICTS.includes(event.verdict)) {
      throw new ValidationError('INVALID_FIELD', 'verdict');
    }
    return;
  }

  // The customer block.
  if (event.customer !== undefined && event.customer !== null) {
    if (!isPlainObject(event.customer)) {
      throw new ValidationError('INVALID_FIELD', 'customer');
    }
    validateCustomer(event.customer);
  }

  if (event.amount !== undefined && event.amount !== null && !isPositiveInteger(event.amount)) {
    throw new ValidationError('INVALID_FIELD', 'amount');
  }

  if (event.rail !== undefined && event.rail !== null && !RAILS.includes(event.rail)) {
    throw new ValidationError('INVALID_FIELD', 'rail');
  }

  if (event.entry_mode !== undefined && event.entry_mode !== null
      && !ENTRY_MODES.includes(event.entry_mode)) {
    throw new ValidationError('INVALID_FIELD', 'entry_mode');
  }

  if (event.success !== undefined && event.success !== null
      && typeof event.success !== 'boolean') {
    throw new ValidationError('INVALID_FIELD', 'success');
  }

  if (event.counterparty !== undefined && event.counterparty !== null) {
    if (!isPlainObject(event.counterparty)) {
      throw new ValidationError('INVALID_FIELD', 'counterparty');
    }
    validateCounterparty(event.counterparty);
  }

  if (event.beneficiary !== undefined && event.beneficiary !== null) {
    if (!isPlainObject(event.beneficiary)) {
      throw new ValidationError('INVALID_FIELD', 'beneficiary');
    }
    validateBeneficiary(event.beneficiary);
  }

  if (event.merchant !== undefined && event.merchant !== null) {
    if (!isPlainObject(event.merchant)) {
      throw new ValidationError('INVALID_FIELD', 'merchant');
    }
  }
}

/**
 * Check the customer block of §7.5.
 *
 * id is required. The rest of the profile is optional, but when it is there
 * it must carry a value the spec defines: an enum member, a whole number of
 * days, or a string.
 */
function validateCustomer(customer) {
  if (!has(customer, 'id')
      || customer.id === null || customer.id === undefined) {
    throw new ValidationError('MISSING_FIELD', 'customer.id');
  }
  if (typeof customer.id !== 'string') {
    throw new ValidationError('INVALID_FIELD', 'customer.id');
  }

  // segment is one of the six published values. A null segment is not one of
  // them: §8.4 says a field present with the value null is a MISSING_FIELD.
  if (has(customer, 'segment')) {
    if (customer.segment === null || customer.segment === undefined) {
      throw new ValidationError('MISSING_FIELD', 'customer.segment');
    }
    if (!SEGMENTS.includes(customer.segment)) {
      throw new ValidationError('INVALID_FIELD', 'customer.segment');
    }
  }

  if (has(customer, 'age_band')) {
    if (customer.age_band === null || customer.age_band === undefined) {
      throw new ValidationError('MISSING_FIELD', 'customer.age_band');
    }
    if (!AGE_BANDS.includes(customer.age_band)) {
      throw new ValidationError('INVALID_FIELD', 'customer.age_band');
    }
  }

  for (const field of ['account_age_days', 'last_active_days', 'avg_monthly_out']) {
    if (!has(customer, field)) continue;
    const value = customer[field];
    if (value === null || value === undefined) {
      throw new ValidationError('MISSING_FIELD', `customer.${field}`);
    }
    if (!isNonNegativeInteger(value)) {
      throw new ValidationError('INVALID_FIELD', `customer.${field}`);
    }
  }

  if (has(customer, 'home_geo')) {
    if (customer.home_geo === null || customer.home_geo === undefined) {
      throw new ValidationError('MISSING_FIELD', 'customer.home_geo');
    }
    if (typeof customer.home_geo !== 'string') {
      throw new ValidationError('INVALID_FIELD', 'customer.home_geo');
    }
  }
}

/**
 * Check the counterparty block of §7.6.
 *
 * first_seen is "a date or null", and "the key itself is required": a
 * transfer without the key is a MISSING_FIELD, while a transfer whose
 * first_seen is null is perfectly valid.
 */
function validateCounterparty(counterparty) {
  if (!has(counterparty, 'first_seen')) {
    throw new ValidationError('MISSING_FIELD', 'counterparty.first_seen');
  }

  const value = counterparty.first_seen;
  // null is the one allowed value: it means the customer never paid this
  // payee before.
  if (value !== null && !isValidDate(value)) {
    throw new ValidationError('INVALID_FIELD', 'counterparty.first_seen');
  }

  for (const field of ['account_id', 'bank', 'name']) {
    if (!has(counterparty, field)) continue;
    const value = counterparty[field];
    if (value === null || value === undefined) {
      throw new ValidationError('MISSING_FIELD', `counterparty.${field}`);
    }
    if (typeof value !== 'string') {
      throw new ValidationError('INVALID_FIELD', `counterparty.${field}`);
    }
  }
}

/** Check the beneficiary block of §7.6. */
function validateBeneficiary(beneficiary) {
  if (has(beneficiary, 'account_id')) {
    const value = beneficiary.account_id;
    if (value === null || value === undefined) {
      throw new ValidationError('MISSING_FIELD', 'beneficiary.account_id');
    }
    if (typeof value !== 'string') {
      throw new ValidationError('INVALID_FIELD', 'beneficiary.account_id');
    }
  }
}

/**
 * Check the session config of §7.7.
 *
 * night_start, night_end, hold_capacity_per_hour, gap_timeout_ms, accounts
 * and rules are all required. The night is described by its two timestamps,
 * the analysts' capacity and the gap timeout, so none of them may be
 * missing.
 */
function validateSessionConfig(config) {
  if (config === undefined || config === null) {
    throw new ValidationError('MISSING_FIELD', 'config');
  }
  if (!isPlainObject(config)) {
    throw new ValidationError('INVALID_FIELD', 'config');
  }

  for (const field of ['night_start', 'night_end', 'hold_capacity_per_hour',
    'gap_timeout_ms', 'accounts', 'rules']) {
    if (!has(config, field)
        || config[field] === null || config[field] === undefined) {
      throw new ValidationError('MISSING_FIELD', `config.${field}`);
    }
  }

  if (!isValidTimestamp(config.night_start)) {
    throw new ValidationError('INVALID_FIELD', 'config.night_start');
  }
  if (!isValidTimestamp(config.night_end)) {
    throw new ValidationError('INVALID_FIELD', 'config.night_end');
  }

  if (!isNonNegativeInteger(config.hold_capacity_per_hour)) {
    throw new ValidationError('INVALID_FIELD', 'config.hold_capacity_per_hour');
  }
  if (!isNonNegativeInteger(config.gap_timeout_ms)) {
    throw new ValidationError('INVALID_FIELD', 'config.gap_timeout_ms');
  }

  if (!Array.isArray(config.accounts)) {
    throw new ValidationError('INVALID_FIELD', 'config.accounts');
  }
  for (const account of config.accounts) {
    if (!isPlainObject(account)) {
      throw new ValidationError('INVALID_FIELD', 'config.accounts[]');
    }
    for (const field of ['account_id', 'customer_id', 'balance']) {
      if (!has(account, field)
          || account[field] === null || account[field] === undefined) {
        throw new ValidationError('MISSING_FIELD', `config.accounts[].${field}`);
      }
    }
    if (typeof account.account_id !== 'string'
        || typeof account.customer_id !== 'string') {
      throw new ValidationError('INVALID_FIELD', 'config.accounts[]');
    }
    if (!isNonNegativeInteger(account.balance)) {
      throw new ValidationError('INVALID_FIELD', 'config.accounts[].balance');
    }
  }

  if (!isPlainObject(config.rules)) {
    throw new ValidationError('INVALID_FIELD', 'config.rules');
  }
}

/**
 * Check that the event's account is one the night knows about.
 *
 * §6.2: UNKNOWN_SESSION when session_id has had no SESSION_START;
 * UNKNOWN_ACCOUNT when a money event's account_id, or the
 * counterparty.account_id of an INTERNAL transfer, is not in config.accounts.
 */
function validateAccount(event, session) {
  if (event.type === 'SESSION_START' || event.type === 'SESSION_END'
      || event.type === 'RULES_UPDATE' || event.type === 'ANALYST_VERDICT') {
    return;
  }

  if (MONEY_EVENT_TYPES.includes(event.type)) {
    if (!session.ledger.has(event.account_id)) {
      throw new ValidationError('UNKNOWN_ACCOUNT', String(event.account_id));
    }
  }

  if (event.type === 'TRANSFER' && event.rail === 'INTERNAL') {
    const payee = event.counterparty?.account_id;
    if (payee !== undefined && payee !== null && !session.ledger.has(payee)) {
      throw new ValidationError('UNKNOWN_ACCOUNT', String(payee));
    }
  }
}

/**
 * The check behind each step of VALIDATION_ORDER.
 *
 * The steps run in the order the list gives, so the same event always
 * produces the same error.
 */
const VALIDATION_STEPS = {
  object: (event) => {
    if (!isPlainObject(event)) {
      throw new ValidationError('MALFORMED_JSON', 'body is not a JSON object');
    }
  },
  envelope: (event) => validateEnvelope(event),
  type_specific: (event) => validateTypeSpecific(event),
  session: (event, session) => {
    // §6.2: UNKNOWN_SESSION when the session has had no SESSION_START.
    if (event.type !== 'SESSION_START' && session === null) {
      throw new ValidationError('UNKNOWN_SESSION', String(event.session_id));
    }
  },
  account: (event, session) => {
    if (session !== null) validateAccount(event, session);
  },
};

/**
 * Validate one event against the §13.3 order.
 *
 * @param {object} event   the parsed body
 * @param {object} session the session, or null when it does not exist yet
 * @returns {void} throws a ValidationError on the first problem
 */
export function validateEvent(event, session) {
  for (const step of VALIDATION_ORDER) {
    const run = VALIDATION_STEPS[step];
    if (run === undefined) continue;
    run(event, session);
  }
}
