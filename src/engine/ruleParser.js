/**
 * Phrase tables that turn the desk's English into keywords and operators.
 *
 * §8.7 fixes the conventions every rule text follows. These tables encode them.
 */

// ---------------------------------------------------------------- §8.4 operators
// Each entry is [compiled operator, regex matching the operator phrase, number
// group index or null].
//
// Two shapes appear in the desk's English:
//   "is at least 50000"      the operator word comes first, the value follows
//   "60 minutes ago or less" the value comes first, the operator word trails it
//
// Both shapes are handled by two entries for the same operator. The regexes
// are tried in order, so the trailing-number forms are listed first.
//
// Each entry is (operator, regex, number_group_index or None, bare_flag).
//
// The bare flag marks the plain "is", which is the weakest operator: it
// appears inside fact phrases ("the payee is new"), so it must lose to every
// other operator and to the explicit "is equal to", wherever they sit.
export const OPERATOR_PATTERNS = [
  // "is one of" / "is none of" take a list on the value side.
  ['not_in', /\bis\s+none\s+of\b/i, null],
  ['in', /\bis\s+one\s+of\b/i, null],
  ['contains_any', /\bcontains\s+any\s+of\s+these\b/i, null],
  ['neq', /\b(?:is\s+not\s+equal\s+to|is\s+something\s+other\s+than)\b/i, null],
  ['is_missing', /\bis\s+missing\s+or\s+null\b/i, null],
  // Trailing-number boundaries: "60 minutes ago or less", "50000 Taka or more".
  // The unit may be a compound such as "minutes ago".
  //
  // The number may be negative ("-5 Taka or more"). A word boundary cannot
  // sit in front of the minus sign, because "-" is not a word character and
  // there is no boundary between a space and "-". The digit is therefore
  // anchored on the left by a lookbehind instead.
  ['lte', /(?<![\d])(-?\d[\d,]*)\s*(?:taka|tk)?\s*(?:(?:minutes?|min|hours?|hr)\s+ago|ago|minutes?|min|hours?|hr|taka)?\s+or\s+less\b/i, 1],
  ['gte', /(?<![\d])(-?\d[\d,]*)\s*(?:taka|tk)?\s*(?:(?:minutes?|min|hours?|hr)\s+ago|ago|minutes?|min|hours?|hr|taka)?\s+or\s+more\b/i, 1],
  // Leading-word boundaries: "is at least 50000".
  ['gte', /\b(?:is\s+at\s+least|at\s+least|is\s+no\s+less\s+than|no\s+less\s+than)\s+(-?\d[\d,]*)/i, 1],
  ['lte', /\b(?:is\s+at\s+most|at\s+most|is\s+no\s+more\s+than|no\s+more\s+than)\s+(-?\d[\d,]*)/i, 1],
  ['gt', /\b(?:is\s+more\s+than|more\s+than)\s+(-?\d[\d,]*)/i, 1],
  ['lt', /\b(?:is\s+less\s+than|less\s+than)\s+(-?\d[\d,]*)/i, 1],
  // A bare "is" is eq. It must come last so longer phrases win.
  //
  // The explicit form and the bare form are two entries, not one
  // alternation: a single regex would only ever report the first match, and
  // in "the payee is new is equal to the number 1" that is the bare "is",
  // which is not the comparison operator. With two entries the explicit
  // "is equal to" is found on its own and the bare "is" can be skipped.
  ['eq', /\b(?:is\s+equal\s+to|equals)\b/i, null, false],
  ['eq', /\bis\b(?!\s+equal\b)/i, null, true],
];

/** A bare boolean fact: "the counterparty is new" -> eq true. */
export const BARE_BOOLEAN =
  /\b(?:is|was)\s+(a\s+)?(new|unknown|missing|fraudulent|fraudster|known\s+fraudster)\b/i;

// ---------------------------------------------------------------- §8.7 connectives
// Group markers and the structure they introduce.
export const GROUP_MARKERS = [
  [/^both\s+/i, 'all'],
  [/^either\s+/i, 'any'],
  [/^(?:all\s+of\s+these|all\s+of\s+the\s+following)\s*:?/i, 'all'],
  [/^(?:any\s+one\s+of\s+these|any\s+of\s+these|one\s+of\s+these)\s*:?/i, 'any'],
  [/^(?:two|three|four|five)\s+things\b[^:]*:?/i, 'all'],
  [/^(?:all\s+of\s+the\s+following\s+conditions)\b[^:]*:?/i, 'all'],
];

export const NEGATION =
  /^(?:it\s+is\s+not\s+the\s+case\s+that|it\s+is\s+not\s+true\s+that|it\s+is\s+not\s+the\s+case\s+when)\s+/i;

// ---------------------------------------------------------------- feature families
// How the desk describes each family of counted events, and the event types it
// covers. Used to pick the right keyword for a feature phrase.
export const FAMILY_CUES = [
  ['agents', ['agent']],
  ['bills', ['bill payment', 'bill payments', 'bill pay', 'bills']],
  ['card', ['card payment', 'card payments', 'card transaction', 'card transactions']],
  ['cash', ['cash-out', 'cash out', 'cashouts', 'mfs cash']],
  ['failed_logins', [
    'failed login', 'failed logins', 'login failure', 'login failures',
    'unsuccessful login', 'unsuccessful logins', 'failed to log in',
    'failures to log in',
  ]],
  ['senders', ['sender', 'senders', 'other account', 'other accounts']],
  ['payers', ['payer', 'payers']],
  ['devices', ['device', 'devices']],
  ['people', ['customer', 'customers', 'person', 'people']],
  ['out', [
    'outgoing payment', 'outgoing payments', 'money sent out',
    'outgoing transaction', 'outgoing transactions', 'outward payment',
    'outward payments', 'payment', 'payments', 'spend', 'spent',
  ]],
];

// Aggregates and the words that signal them.
export const AGG_CUES = [
  ['last', ['last', 'latest', 'previous', 'most recent']],
  ['mins_since', ['ago', 'since']],
  ['max', ['highest', 'largest', 'maximum', 'biggest']],
  ['sum', ['total', 'sum', 'combined', 'altogether']],
  ['distinct', ['distinct', 'different', 'unique']],
  ['count', ['number of', 'count', 'how many', 'times']],
];

// Current-event inclusion. §9.3 marks "Cur?" per row.
export const CUR_YES_CUES = [
  'including this one', 'including this payment', 'including this transaction',
  'including this event', 'including the current one', 'including it',
  'counting this one', 'including this', 'inclusive of this one',
];
export const CUR_NO_CUES = [
  'before this one', 'before this event', 'before this transaction',
  'before this payment', 'before the current one', 'leading up to',
  'up to this one', 'in the last', 'in the past', 'previously', 'earlier',
  'prior to',
];

// §8.7: "Never over/under/above/below/up to/within/between/around/about".
export const FORBIDDEN_BOUNDARY_WORDS = [
  'over', 'under', 'above', 'below', 'up to', 'within', 'between', 'around', 'about',
];

// ---------------------------------------------------------------- §8.5 built-ins

export const BUILTIN_PHRASES = {
  'account.balance': [
    /available\s+balance/,
    /the\s+(?:account\s+)?balance/,
    /balance\s+(?:of\s+the\s+account|left)/,
  ],
  'txn.hour': [
    /the\s+hour\s+(?:of\s+day|it\s+happened)/,
    /hour\s+of\s+the\s+(?:day|night)/,
    /the\s+hour\s+it\s+happened/,
  ],
  'txn.geo_is_home': [
    /in\s+(?:their\s+)?home\s+(?:city|district|geo)/,
    /geo\s+is\s+home/,
    /(?:happened|occurred|made)\s+in\s+(?:the\s+)?home\s+(?:city|district)/,
    /(?:the\s+)?home\s+(?:city|district|geo)\s+is\s+(?:the\s+)?geo/,
    /geo\s+is\s+(?:the\s+)?home\s+(?:city|district)/,
    /(?:the\s+)?geo\s+is\s+the\s+home\s+(?:city|district)/,
    // "the geo is not equal to the home city" is the negation of
    // txn.geo_is_home: the fact says whether the geo is the home geo, so
    // the desk states the same thing by negating it.
    /(?:the\s+)?geo\s+is\s+not\s+(?:equal\s+to\s+)?(?:the\s+)?home\s+(?:city|district|geo)/,
  ],
  'txn.amount_pct_of_monthly_avg': [
    /percentage\s+of\s+(?:the\s+)?monthly\s+average/,
    /percent\s+of\s+(?:the\s+)?monthly\s+average/,
    /amount\s+as\s+a\s+(?:percentage|percent)\s+of\s+(?:the\s+)?monthly\s+average/,
    /(?:the\s+)?amount\s+(?:is\s+)?a\s+(?:percentage|percent)\s+of\s+(?:the\s+)?monthly\s+average/,
    /percentage\s+of\s+(?:the\s+)?customer'?s?\s+monthly\s+average/,
  ],
  'counterparty.is_new': [
    /(?:it'?s|this\s+is)\s+a\s+transfer\s+to\s+a\s+payee\s+(?:they|this\s+customer|the\s+customer|he|she)\s+(?:has|have|had)\s+never\s+paid\s+before/,
    /a\s+payee\s+(?:they|this\s+customer|the\s+customer)\s+(?:has|have|had)\s+never\s+paid\s+before/,
    /never\s+paid\s+(?:this\s+)?payee\s+before/,
    /payee\s+(?:they|this\s+customer|the\s+customer)\s+(?:has|have|had)\s+never\s+paid\s+before/,
    /the\s+payee\s+is\s+new/,
    /a\s+new\s+payee/,
    /new\s+payee/,
  ],
  'counterparty.first_seen_days': [
    /days\s+since\s+(?:the\s+customer\s+)?first\s+paid\s+(?:this\s+)?payee/,
    /days\s+ago.*first\s+paid/,
    /how\s+many\s+days\s+ago.*first\s+paid/,
  ],
  'counterparty.confirmed_fraud': [
    /the\s+payee\s+(?:is|was)\s+(?:a\s+)?(?:confirmed\s+)?fraudster/,
    /confirmed\s+fraud/,
    /payee\s+is\s+known\s+to\s+be\s+fraud/,
    /known\s+fraudster/,
  ],
  'counterparty.mins_since_beneficiary_add': [
    /minutes\s+since\s+(?:the\s+customer\s+)?(?:last\s+)?added\s+(?:this\s+)?payee\s+as\s+(?:a\s+)?beneficiary/,
    /minutes\s+since\s+(?:the\s+)?beneficiary\s+was\s+added/,
    /minutes\s+since\s+(?:the\s+)?(?:customer\s+)?(?:last\s+)?(?:added|adding)\s+(?:this\s+)?payee/,
    /minutes\s+since\s+(?:the\s+)?payee\s+was\s+added\s+as\s+(?:a\s+)?beneficiary/,
  ],
};

// ---------------------------------------------------------------- §5.4 enums

export const SEGMENT_ALIASES = {
  student: 'STUDENT', students: 'STUDENT',
  salaried: 'SALARIED', 'salaried customer': 'SALARIED',
  'salaried customers': 'SALARIED',
  business: 'BUSINESS', 'business customer': 'BUSINESS',
  'business customers': 'BUSINESS',
  elderly: 'ELDERLY', 'elderly customer': 'ELDERLY', 'elderly customers': 'ELDERLY',
  'expat family': 'EXPAT_FAMILY', 'expatriate family': 'EXPAT_FAMILY',
  'expatriate families': 'EXPAT_FAMILY',
  general: 'GENERAL', 'general customers': 'GENERAL',
};

export const AGE_BAND_ALIASES = {
  '18 to 25': '18-25', 'aged 18 to 25': '18-25', '18-25': '18-25',
  '26 to 35': '26-35', 'aged 26 to 35': '26-35', '26-35': '26-35',
  '36 to 45': '36-45', 'aged 36 to 45': '36-45', '36-45': '36-45',
  '46 to 59': '46-59', 'aged 46 to 59': '46-59', '46-59': '46-59',
  '60 or more': '60+', 'aged 60 or more': '60+', '60 plus': '60+', '60+': '60+',
};

/**
 * The age band spoken as an enum, not as a number.
 *
 * "aged 60 or more" is the published value "60+", not a comparison of the
 * age band with 60. The numeric boundary operators must not fire on it, so
 * the phrase is recognised before they are tried.
 */
export const AGE_BAND_PHRASES = [
  /\b(?:aged\s+)?18\s*(?:to|-|–)\s*25\b/i,
  /\b(?:aged\s+)?26\s*(?:to|-|–)\s*35\b/i,
  /\b(?:aged\s+)?36\s*(?:to|-|–)\s*45\b/i,
  /\b(?:aged\s+)?46\s*(?:to|-|–)\s*59\b/i,
  /\b(?:aged\s+)?60\s*(?:\+|or\s+more|plus)\b/i,
];

export const RAIL_ALIASES = {
  npsb: 'NPSB', beftn: 'BEFTN', rtgs: 'RTGS', internal: 'INTERNAL',
};

export const ENTRY_MODE_ALIASES = {
  online: 'ONLINE', pos: 'POS', 'point of sale': 'POS',
  'at a point of sale': 'POS', 'in person': 'POS',
  'card present': 'POS', 'card not present': 'ONLINE',
};

// ---------------------------------------------------------------- §8.7 values

export const QUOTED_VALUE = /^"([^"]*)"$/;
export const NUMBER_VALUE = /^-?\d[\d,]*/;
export const TYPED_NUMBER = /^the\s+number\s+(-?\d[\d,]*)$/i;
export const TYPED_STRING = /^the\s+string\s+"([^"]*)"$/i;

// Window extraction: the window belongs to a feature phrase.
export const WINDOW_PATTERNS = [
  /\b(?:in|over)\s+the\s+(?:last|past|previous)\s+(\d+)\s+minutes?\b/i,
  /\b(?:in|over)\s+the\s+(?:last|past|previous)\s+(\d+)\s+hours?\b/i,
  /\b(?:in|over|within|during)\s+the\s+(\d+)\s+minutes?\s+before\b/i,
  /\b(\d+)\s+minutes?\s+before\s+(?:this|the)\b/i,
  /\b(\d+)\s+hours?\s+before\s+(?:this|the)\b/i,
];

// "N minutes ago" states an upper bound on a "since" feature.
export const MINUTES_AGO_WINDOW = /\b(\d+)\s+minutes?\s+ago\b/i;

/** Strip surrounding quotes from a value. */
export function stripQuotes(text) {
  const trimmed = text.trim();
  const match = QUOTED_VALUE.exec(trimmed);
  return match ? match[1] : trimmed;
}

/** Parse a numeric literal, tolerating thousands separators. */
export function parseNumber(text) {
  const cleaned = String(text).trim().replace(/,/g, '');
  if (!/^-?\d+$/.test(cleaned)) return null;
  return Number.parseInt(cleaned, 10);
}
