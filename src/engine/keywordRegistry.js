/**
 * Keyword tables from the Night Watch specification.
 *
 * Every table here is transcribed from NIGHT_WATCH_SPEC.md. Section numbers in
 * the comments refer to that document.
 */

// ---------------------------------------------------------------- §9.1 event types

export const EVENT_TYPES = [
  'LOGIN',
  'DEVICE_CHANGE',
  'SIM_SWAP',
  'PASSWORD_RESET',
  'BENEFICIARY_ADD',
  'TRANSFER',
  'MFS_CASHOUT',
  'CARD_TXN',
  'BILL_PAY',
  'SALARY_CREDIT',
  'REMITTANCE_IN',
  'ANALYST_VERDICT',
];

export const SESSION_START = 'SESSION_START';
export const SESSION_END = 'SESSION_END';
export const RULES_UPDATE = 'RULES_UPDATE';

export const ALL_EVENT_TYPES = [
  ...EVENT_TYPES,
  SESSION_START,
  SESSION_END,
  RULES_UPDATE,
];

// ---------------------------------------------------------------- §7.1 money kinds
// "Every other event type that carries an amount is money-out"
export const MONEY_IN_TYPES = ['SALARY_CREDIT', 'REMITTANCE_IN'];
export const MONEY_OUT_TYPES = ['TRANSFER', 'MFS_CASHOUT', 'CARD_TXN', 'BILL_PAY'];
export const MONEY_EVENT_TYPES = [...MONEY_IN_TYPES, ...MONEY_OUT_TYPES];

// ---------------------------------------------------------------- §9.2 event.* fields

export const EVENT_FIELD_FACTS = [
  'event.type',
  'event.amount',
  'event.account_id',
  'event.customer.id',
  'event.customer.segment',
  'event.customer.age_band',
  'event.customer.account_age_days',
  'event.customer.last_active_days',
  'event.customer.avg_monthly_out',
  'event.customer.home_geo',
  'event.geo',
  'event.device_id',
  'event.rail',
  'event.memo',
  'event.counterparty.account_id',
  'event.counterparty.bank',
  'event.counterparty.name',
  'event.counterparty.first_seen',
  'event.agent_id',
  'event.card_id',
  'event.merchant.id',
  'event.merchant.category',
  'event.merchant.country',
  'event.entry_mode',
  'event.biller_category',
  'event.source',
  'event.source_country',
  'event.success',
  'event.old_device_id',
  'event.new_device_id',
  'event.method',
  'event.beneficiary.account_id',
  'event.beneficiary.bank',
  'event.beneficiary.name',
  'event.ref_seq',
  'event.verdict',
];

// ---------------------------------------------------------------- §8.5 built-in facts

export const BUILTIN_FACTS = [
  'account.balance',
  'txn.hour',
  'txn.geo_is_home',
  'txn.amount_pct_of_monthly_avg',
  'counterparty.is_new',
  'counterparty.first_seen_days',
  'counterparty.confirmed_fraud',
  'counterparty.mins_since_beneficiary_add',
];

// ---------------------------------------------------------------- §6.1 reason codes

export const REASON_CODES = [
  'ACCOUNT_TAKEOVER',
  'MULE_ACTIVITY',
  'SOCIAL_ENGINEERING_SCAM',
  'CARD_TESTING',
  'DORMANT_REACTIVATION',
  'NONE',
];

/** System codes are set by the pipeline, never by rules (§6.1). */
export const SYSTEM_REASON_CODES = [
  'ACCOUNT_FROZEN',
  'INSUFFICIENT_FUNDS',
  'HOLD_CAPACITY_EXCEEDED',
];

export const DECISIONS = ['APPROVE', 'HOLD', 'DECLINE'];

// ---------------------------------------------------------------- §5.3 enums

export const RAILS = ['NPSB', 'BEFTN', 'RTGS', 'INTERNAL'];
export const ENTRY_MODES = ['ONLINE', 'POS'];
export const VERDICTS = ['FRAUD', 'LEGIT'];
export const SEGMENTS = [
  'STUDENT',
  'SALARIED',
  'BUSINESS',
  'ELDERLY',
  'EXPAT_FAMILY',
  'GENERAL',
];
export const AGE_BANDS = ['18-25', '26-35', '36-45', '46-59', '60+'];

// ---------------------------------------------------------------- §5.2 required fields
// "Every listed field is required, except memo, which may be absent or null."

export const REQUIRED_FIELDS = {
  SESSION_START: ['config'],
  SESSION_END: [],
  RULES_UPDATE: ['rules'],
  ANALYST_VERDICT: ['ref_seq', 'verdict'],
  BENEFICIARY_ADD: ['customer', 'beneficiary'],
  LOGIN: ['customer', 'device_id', 'geo', 'success'],
  DEVICE_CHANGE: ['customer', 'old_device_id', 'new_device_id'],
  SIM_SWAP: ['customer'],
  PASSWORD_RESET: ['customer', 'device_id', 'method'],
  TRANSFER: [
    'customer',
    'account_id',
    'amount',
    'rail',
    'device_id',
    'geo',
    'counterparty',
  ],
  MFS_CASHOUT: ['customer', 'account_id', 'amount', 'agent_id', 'geo'],
  CARD_TXN: [
    'customer',
    'account_id',
    'amount',
    'card_id',
    'merchant',
    'entry_mode',
  ],
  BILL_PAY: ['customer', 'account_id', 'amount', 'biller_category'],
  SALARY_CREDIT: ['customer', 'account_id', 'amount', 'source'],
  REMITTANCE_IN: ['customer', 'account_id', 'amount', 'source_country'],
};

// ---------------------------------------------------------------- §6.2 error codes

export const ERROR_STATUS = {
  MALFORMED_JSON: 400,
  MISSING_FIELD: 400,
  INVALID_FIELD: 400,
  UNKNOWN_TYPE: 400,
  UNKNOWN_SESSION: 400,
  UNKNOWN_ACCOUNT: 400,
  PAYLOAD_MISMATCH: 409,
  STALE_SEQ: 409,
  COMPILATION_FAILED: 422,
  // Not a spec code: an unknown route. The spec defines only two endpoints,
  // so any other path is a caller mistake rather than an invalid event.
  NOT_FOUND: 404,
};

/**
 * Raised for a request that must be answered with an error envelope.
 * Carries the spec's error code and the HTTP status it maps to.
 */
export class ValidationError extends Error {
  constructor(code, detail) {
    super(detail ? `${code}: ${detail}` : code);
    this.name = 'ValidationError';
    this.code = code;
    this.status = ERROR_STATUS[code] ?? 400;
    this.detail = detail;
  }
}
