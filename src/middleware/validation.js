/**
 * Request validation.
 *
 * §6.2 lists the nine error codes. §13.3 fixes the order the checks run in,
 * so the same event always produces the same error.
 *
 * "Each invalid test event has exactly one problem." (An invalid event (400)
 * changes no state, is not stored, and does not take its seq's turn; a 422
 * does take its seq's turn.)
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

const isPlainObject = (value) =>
  value !== null && typeof value === 'object' && !Array.isArray(value);

const isPositiveInteger = (value) => Number.isInteger(value) && value > 0;

const isNonNegativeInteger = (value) => Number.isInteger(value) && value >= 0;

const isTimestamp = (value) =>
  typeof value === 'string' && Number.isFinite(Date.parse(value));

/**
 * Check the envelope: session_id, seq, type, ts.
 */
function validateEnvelope(event) {
  if (!Object.prototype.hasOwnProperty.call(event, 'session_id')
      || event.session_id === null || event.session_id === undefined) {
    throw new ValidationError('MISSING_FIELD', 'session_id');
  }
  if (typeof event.session_id !== 'string') {
    throw new ValidationError('INVALID_FIELD', 'session_id');
  }

  if (!Object.prototype.hasOwnProperty.call(event, 'seq')
      || event.seq === null || event.seq === undefined) {
    throw new ValidationError('MISSING_FIELD', 'seq');
  }
  if (!Number.isInteger(event.seq)) {
    throw new ValidationError('INVALID_FIELD', 'seq');
  }

  if (!Object.prototype.hasOwnProperty.call(event, 'type')
      || event.type === null || event.type === undefined) {
    throw new ValidationError('MISSING_FIELD', 'type');
  }
  if (!ALL_EVENT_TYPES.includes(event.type)) {
    throw new ValidationError('UNKNOWN_TYPE', String(event.type));
  }

  if (!Object.prototype.hasOwnProperty.call(event, 'ts')
      || event.ts === null || event.ts === undefined) {
    throw new ValidationError('MISSING_FIELD', 'ts');
  }
  if (!isTimestamp(event.ts)) {
    throw new ValidationError('INVALID_FIELD', 'ts');
  }
}

/**
 * Check the fields a given event type requires, and the values of the
 * fields with a fixed shape.
 */
function validateTypeSpecific(event) {
  const type = event.type;

  if (Object.prototype.hasOwnProperty.call(event, 'received_at')
      && event.received_at !== null && event.received_at !== undefined
      && !isTimestamp(event.received_at)) {
    throw new ValidationError('INVALID_FIELD', 'received_at');
  }

  for (const field of REQUIRED_FIELDS[type] ?? []) {
    const value = event[field];
    if (value === undefined || value === null) {
      throw new ValidationError('MISSING_FIELD', field);
    }
  }

  if (type === 'SESSION_START') {
    const config = event.config;
    if (!isPlainObject(config)) {
      throw new ValidationError('INVALID_FIELD', 'config');
    }
    if (config.accounts !== undefined && !Array.isArray(config.accounts)) {
      throw new ValidationError('INVALID_FIELD', 'config.accounts');
    }
    if (config.hold_capacity_per_hour !== undefined
        && !isNonNegativeInteger(config.hold_capacity_per_hour)) {
      throw new ValidationError('INVALID_FIELD', 'hold_capacity_per_hour');
    }
    if (config.gap_timeout_ms !== undefined && !isNonNegativeInteger(config.gap_timeout_ms)) {
      throw new ValidationError('INVALID_FIELD', 'gap_timeout_ms');
    }
    if (config.rules !== undefined && !isPlainObject(config.rules)) {
      throw new ValidationError('INVALID_FIELD', 'config.rules');
    }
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
    const customer = event.customer;
    if (customer.segment !== undefined && customer.segment !== null
        && !SEGMENTS.includes(customer.segment)) {
      throw new ValidationError('INVALID_FIELD', 'customer.segment');
    }
    if (customer.age_band !== undefined && customer.age_band !== null
        && !AGE_BANDS.includes(customer.age_band)) {
      throw new ValidationError('INVALID_FIELD', 'customer.age_band');
    }
    if (customer.account_age_days !== undefined && customer.account_age_days !== null
        && !isNonNegativeInteger(customer.account_age_days)) {
      throw new ValidationError('INVALID_FIELD', 'customer.account_age_days');
    }
    if (customer.last_active_days !== undefined && customer.last_active_days !== null
        && !isNonNegativeInteger(customer.last_active_days)) {
      throw new ValidationError('INVALID_FIELD', 'customer.last_active_days');
    }
    if (customer.avg_monthly_out !== undefined && customer.avg_monthly_out !== null
        && !isNonNegativeInteger(customer.avg_monthly_out)) {
      throw new ValidationError('INVALID_FIELD', 'customer.avg_monthly_out');
    }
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

  if (event.counterparty !== undefined && event.counterparty !== null
      && !isPlainObject(event.counterparty)) {
    throw new ValidationError('INVALID_FIELD', 'counterparty');
  }

  if (event.beneficiary !== undefined && event.beneficiary !== null
      && !isPlainObject(event.beneficiary)) {
    throw new ValidationError('INVALID_FIELD', 'beneficiary');
  }

  if (event.merchant !== undefined && event.merchant !== null
      && !isPlainObject(event.merchant)) {
    throw new ValidationError('INVALID_FIELD', 'merchant');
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
