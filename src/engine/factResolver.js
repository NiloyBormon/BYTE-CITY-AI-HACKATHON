/**
 * Resolve an English fact phrase to one keyword.
 *
 * Two layers, tried in order:
 *
 * 1. **Direct patterns.** Each keyword gets explicit surface patterns, written
 *    the way the desk actually says it (§8.7). These carry the window and the
 *    current-event flag inline, so the naming traps (§9.3: f.card_30m vs
 *    f.card_cnt_5m vs f.card_count_10m vs f.card_txn_15m) resolve exactly.
 * 2. **Dimension resolution.** For phrasings the patterns miss, read the
 *    family, scope key, window, current-event flag and aggregate off the
 *    phrase and look the keyword up in the §9.3 table.
 *
 * §8.6.5: a phrase the table does not define reads a MISSING fact. When
 * resolution fails we return a name that is guaranteed to be missing at runtime
 * rather than raising.
 */

import { FEATURES, getPath } from '../features/featureRegistry.js';
import {
  AGG_CUES,
  BUILTIN_PHRASES,
  CUR_NO_CUES,
  CUR_YES_CUES,
  FAMILY_CUES,
} from './ruleParser.js';

export const MISSING_PREFIX = 'f.undefined.';

export class Unresolved extends Error {
  constructor(phrase) {
    super(`unresolved fact phrase: ${phrase}`);
    this.name = 'Unresolved';
    this.phrase = phrase;
  }
}

const normalise = (text) =>
  String(text)
    .toLowerCase()
    .trim()
    .replace(/[^a-z0-9%_+"'.\- ]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();

/**
 * The words of a phrase, with the possessives flattened.
 *
 * The desk says "the customer's age band", "the customer age band" and "the
 * customer's own age band" for the same keyword, so the phrase is reduced to
 * its words before it is compared. The apostrophe and the word after it are
 * dropped: "the customer's age band" and "the customer age band" then have
 * the same words.
 */
const wordsOf = (text) =>
  normalise(text)
    .replace(/[’']s\b/g, ' ')
    .replace(/[’']/g, '')
    .split(/[^a-z0-9%_+."-]+/)
    .filter((word) => word.length > 0);

const slug = (text) => {
  const out = String(text)
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '_')
    .replace(/^_+|_+$/g, '');
  return out || 'unknown';
};

/** Pull a window in minutes out of a phrase, if it carries one. */
function minutes(text, pattern) {
  const match = pattern.exec(text);
  if (!match) return null;
  let value = Number.parseInt(match[1], 10);
  if (!Number.isFinite(value)) return null;
  if (/hour/i.test(match[0])) value *= 60;
  return value;
}

// ---------------------------------------------------------------- direct patterns
// Each entry maps a keyword to surface patterns. The resolver returns the
// first pattern that matches, so the traps are ordered deliberately.

export const DIRECT_PATTERNS = {
  // --- mins_since family ---------------------------------------------------
  'f.mins_since_sim_swap': [
    /sim\s+(?:card\s+)?(?:was\s+)?swapped/,
    /sim\s+swap/,
    /latest\s+sim\s+swap/,
    /sim\s+was\s+replaced/,
  ],
  'f.mins_since_device_change': [
    /device\s+(?:was\s+)?changed/,
    /device\s+change/,
    /changed\s+(?:their\s+|the\s+)?device/,
    /new\s+device\s+was\s+set/,
    /moved\s+to\s+a\s+new\s+device/,
  ],
  'f.mins_since_reset': [
    /password\s+(?:was\s+)?reset/,
    /password\s+reset/,
    /last\s+password\s+reset/,
  ],
  'f.mins_since_login': [
    /(?:successful(?:ly)?\s+)?(?:last\s+)?log\s*in\s+that\s+succeeded/,
    /successful\s+log\s*in/,
    /logged\s+in\s+successfully/,
    /last\s+successful\s+login/,
  ],
  'f.mins_since_fail': [
    /(?:last\s+)?(?:failed|unsuccessful)\s+log\s*in/,
    /failed\s+to\s+log\s+in/,
    /most\s+recent\s+failed\s+log\s*in/,
  ],
  'f.mins_since_out': [
    /since\s+(?:the\s+)?(?:last|latest|previous)\s+outgoing/,
    /last\s+outgoing\s+payment/,
    /since\s+the\s+last\s+payment/,
    /sent\s+money\s+(?:last|ago)/,
  ],

  // --- failed logins -------------------------------------------------------
  'f.failed_logins_45m': [
    /failed\s+to\s+log\s+in[^,]*45\s+minutes?/,
    /45\s+minutes?[^,]*failed\s+to\s+log\s+in/,
    /failed\s+log\s*ins?[^,]*45\s+minutes?/,
    /45\s+minutes?[^,]*failed\s+log\s*ins?/,
  ],
  'f.failed_logins_30m': [
    /failed\s+to\s+log\s+in[^,]*30\s+minutes?/,
    /30\s+minutes?[^,]*failed\s+to\s+log\s+in/,
    /failed\s+log\s*ins?[^,]*30\s+minutes?/,
    /30\s+minutes?[^,]*failed\s+log\s*ins?/,
  ],
  'f.failed_logins_60m': [
    /failed\s+to\s+log\s+in[^,]*60\s+minutes?/,
    /60\s+minutes?[^,]*failed\s+to\s+log\s+in/,
    /failed\s+log\s*ins?[^,]*60\s+minutes?/,
    /60\s+minutes?[^,]*failed\s+log\s*ins?/,
  ],
  'f.failed_logins_20m': [
    /failed\s+to\s+log\s+in[^,]*20\s+minutes?/,
    /20\s+minutes?[^,]*failed\s+to\s+log\s+in/,
    /failed\s+log\s*ins?[^,]*20\s+minutes?/,
    /20\s+minutes?[^,]*failed\s+log\s*ins?/,
  ],
  'f.failed_25m': [
    /failed\s+to\s+log\s+in[^,]*25\s+minutes?/,
    /25\s+minutes?[^,]*failed\s+to\s+log\s+in/,
    /failed\s+log\s*ins?[^,]*25\s+minutes?/,
    /25\s+minutes?[^,]*failed\s+log\s*ins?/,
  ],

  // --- outgoing counts -----------------------------------------------------
  'f.out_count_10m': [
    /outgoing\s+payments?[^.]*?10\s+minutes?/,
    /10\s+minutes?[^.]*?outgoing\s+payments?/,
    /already\s+sent[^.]*?outgoing\s+payment[^.]*?10\s+minutes?/,
  ],
  'f.out_count_15m': [
    /outgoing\s+payments?[^,]*15\s+minutes?/,
    /15\s+minutes?[^,]*outgoing\s+payments?/,
  ],
  'f.out_count_20m': [
    /outgoing\s+payments?[^,]*20\s+minutes?/,
    /20\s+minutes?[^,]*outgoing\s+payments?/,
  ],
  'f.out_count_25m': [
    /outgoing\s+payments?[^,]*25\s+minutes?/,
    /25\s+minutes?[^,]*outgoing\s+payments?/,
  ],
  'f.out_count_30m': [
    /outgoing\s+payments?[^,]*30\s+minutes?/,
    /30\s+minutes?[^,]*outgoing\s+payments?/,
  ],
  'f.out_cnt_60m': [
    /outgoing\s+payments?[^,]*60\s+minutes?/,
    /60\s+minutes?[^,]*outgoing\s+payments?/,
    /outgoing\s+payments?[^,]*(?:last|past)\s+hour/,
  ],

  // --- outgoing sums -------------------------------------------------------
  'f.out_sum_30m_inc': [
    /outgoing\s+payments?[^,]*30\s+minutes?[^,]*including\s+this/,
    /30\s+minutes?[^,]*including\s+this\s+one[^,]*outgoing/,
    /including\s+this\s+one[^,]*30\s+minutes?/,
  ],
  'f.out_sum_15m': [
    /(?:total|sum)\s+of\s+(?:the\s+)?(?:outgoing|amount)[^,]*15\s+minutes?/,
    /15\s+minutes?[^,]*(?:total|sum)\s+of/,
  ],
  'f.out_sum_30m': [
    /(?:total|sum)\s+of\s+(?:the\s+)?(?:outgoing|amount)[^,]*30\s+minutes?/,
    /30\s+minutes?[^,]*(?:total|sum)\s+of/,
  ],
  'f.out_sum_60m': [
    /(?:total|sum)\s+of\s+(?:the\s+)?(?:outgoing|amount)[^,]*60\s+minutes?/,
    /60\s+minutes?[^,]*(?:total|sum)\s+of/,
  ],
  'f.out_sum_90m': [
    /(?:total|sum)\s+of\s+(?:the\s+)?(?:outgoing|amount)[^,]*90\s+minutes?/,
    /90\s+minutes?[^,]*(?:total|sum)\s+of/,
  ],
  'f.out_new_sum_90m': [
    /(?:total|sum)[^,]*new\s+payees?[^,]*90\s+minutes?/,
    /90\s+minutes?[^,]*(?:total|sum)[^,]*new\s+payee/,
    /outgoing[^,]*new\s+payee[^,]*90\s+minutes?/,
  ],

  // --- card family ---------------------------------------------------------
  'f.card_30m': [
    /card\s+payments?[^,]*30\s+minutes?/,
    /30\s+minutes?[^,]*card\s+payments?/,
  ],
  'f.card_cnt_5m': [
    /card\s+payments?[^,]*5\s+minutes?/,
    /5\s+minutes?[^,]*card\s+payments?/,
  ],
  'f.card_count_10m': [
    /card\s+payments?[^,]*10\s+minutes?/,
    /10\s+minutes?[^,]*card\s+payments?/,
  ],
  'f.card_txn_15m': [
    /card\s+(?:payments?|transactions?)[^,]*15\s+minutes?/,
    /15\s+minutes?[^,]*card\s+(?:payments?|transactions?)/,
  ],
  'f.card_max_120m': [
    /(?:highest|largest|maximum)[^,]*card\s+payment[^,]*120\s+minutes?/,
    /120\s+minutes?[^,]*(?:highest|largest|maximum)[^,]*card/,
  ],
  'f.card_max_30m': [
    /(?:highest|largest|maximum)[^,]*card\s+payment[^,]*30\s+minutes?/,
    /30\s+minutes?[^,]*(?:highest|largest|maximum)[^,]*card/,
  ],
  'f.small_card_10m': [
    /small\s+card\s+payments?[^,]*10\s+minutes?/,
    /10\s+minutes?[^,]*small\s+card\s+payments?/,
    // "the number of card payments of the same card of at most 100 Taka in
    // the 10 minutes before this one": the amount filter is what makes them
    // small.
    /card\s+payments?[^,]*at\s+most\s+100[^,]*10\s+minutes?/,
    /at\s+most\s+100[^,]*10\s+minutes?[^,]*card/,
    /card\s+payments?[^,]*100\s+taka[^,]*10\s+minutes?/,
  ],

  // --- cash family ---------------------------------------------------------
  'f.cash_count_60m': [
    /cash-?outs?[^,]*60\s+minutes?/,
    /60\s+minutes?[^,]*cash-?outs?/,
  ],
  'f.cash_max_45m': [
    /(?:highest|largest|maximum)[^,]*cash-?out[^,]*45\s+minutes?/,
    /45\s+minutes?[^,]*(?:highest|largest|maximum)[^,]*cash/,
  ],
  'f.cashouts_10m': [
    /cash-?outs?[^,]*10\s+minutes?/,
    /10\s+minutes?[^,]*cash-?outs?/,
  ],

  // --- agents and bills ----------------------------------------------------
  'f.agents_90m': [
    /agents?[^,]*90\s+minutes?/,
    /90\s+minutes?[^,]*agents?/,
  ],
  'f.bills_20m': [
    /bill\s+payments?[^,]*20\s+minutes?/,
    /20\s+minutes?[^,]*bill\s+payments?/,
  ],

  // --- senders / payers ----------------------------------------------------
  'f.cp_senders_30m': [
    /(?:distinct\s+)?senders?[^,]*30\s+minutes?/,
    /30\s+minutes?[^,]*(?:distinct\s+)?senders?/,
    /other\s+accounts?[^,]*30\s+minutes?/,
    // "the number of different accounts that sent money to the same payee
    // account in the 30 minutes before this one"
    /different\s+accounts?[^,]*sent\s+money[^,]*30\s+minutes?/,
    /30\s+minutes?[^,]*different\s+accounts?[^,]*sent\s+money/,
    /different\s+accounts?[^,]*sent\s+money\s+to\s+the\s+same\s+payee/,
    /different\s+senders?[^,]*30\s+minutes?/,
  ],
  'f.payers_60m': [
    /payers?[^,]*60\s+minutes?/,
    /60\s+minutes?[^,]*payers?/,
  ],
  'f.senders_15m': [
    /(?:distinct\s+)?senders?[^,]*15\s+minutes?/,
    /15\s+minutes?[^,]*(?:distinct\s+)?senders?/,
  ],
  'f.senders_to_cp_60m': [
    /(?:distinct\s+)?(?:other\s+)?accounts?[^,]*sent[^,]*60\s+minutes?/,
    /60\s+minutes?[^,]*(?:distinct\s+)?(?:other\s+)?accounts?[^,]*sent/,
  ],

  // --- device family -------------------------------------------------------
  'f.dev_big_60m': [
    /(?:large|big)\s+payments?[^,]*60\s+minutes?/,
    /60\s+minutes?[^,]*(?:large|big)\s+payments?/,
    /payments?[^,]*of\s+10000\s+or\s+more[^,]*60\s+minutes?/,
  ],
  'f.dev_fail_30m': [
    /failed\s+log\s*ins?[^,]*30\s+minutes?[^,]*device/,
    /device[^,]*failed\s+log\s*ins?[^,]*30\s+minutes?/,
  ],
  'f.dev_people_60m': [
    /(?:distinct\s+)?(?:customers?|people)[^,]*60\s+minutes?[^,]*device/,
    /device[^,]*(?:distinct\s+)?(?:customers?|people)[^,]*60\s+minutes?/,
  ],
  'f.devices_60m': [
    /(?:distinct\s+)?devices?[^,]*60\s+minutes?/,
    /60\s+minutes?[^,]*(?:distinct\s+)?devices?/,
  ],

  // --- customer amount -----------------------------------------------------
  'f.cust_amt_60m': [
    /(?:total|sum)\s+of\s+the\s+amounts?[^,]*60\s+minutes?/,
    /60\s+minutes?[^,]*(?:total|sum)\s+of\s+the\s+amounts?/,
  ],

  // --- transfer max --------------------------------------------------------
  'f.tr_max_60m': [
    /(?:highest|largest|maximum)[^,]*transfer[^,]*60\s+minutes?/,
    /60\s+minutes?[^,]*(?:highest|largest|maximum)[^,]*transfer/,
  ],

  // --- last values ---------------------------------------------------------
  'f.last_memo': [
    /last\s+memo/,
    /memo\s+of\s+the\s+last\s+transfer/,
    /previous\s+transfer'?s?\s+memo/,
  ],
  'f.last_out_memo': [
    /last\s+outgoing\s+memo/,
    /last\s+memo\s+of\s+(?:an?\s+)?(?:outgoing|transfer|cash)/,
    /previous\s+(?:payment|transfer|cash-?out)'?s?\s+memo/,
  ],
  'f.last_reset_method': [
    /last\s+(?:password\s+)?reset\s+method/,
    /method\s+of\s+the\s+last\s+(?:password\s+)?reset/,
    /previous\s+reset\s+method/,
  ],
  'f.new_device': [
    // The feature is the new device of the latest device change, so the
    // phrase must carry device-change wording. A bare "new device" is the
    // event field event.new_device_id instead.
    /the\s+new\s+device\s+(?:of\s+the\s+latest\s+)?device\s+change/,
    /the\s+newest\s+device/,
    /device\s+it\s+moved\s+to/,
    /new\s+device\s+it\s+moved\s+to/,
    /device\s+(?:the\s+account\s+)?moved\s+to/,
    /latest\s+device\s+change/,
  ],
};

/** Event field phrases (§9.2). */
export const EVENT_FIELD_PHRASES = {
  'event.amount': ['the amount', 'amount', 'the transaction amount',
    'the value of the transaction', 'how much was sent', 'the taka amount'],
  'event.rail': ['the rail', 'rail', 'the payment rail', 'sent by', 'the transfer rail', 'sent over'],
  'event.account_id': ['the account', 'the account id', 'this account', 'the source account'],
  'event.geo': ['the geo', 'the city', 'the district', 'the location',
    'where it happened', 'the place', 'the city or district'],
  'event.device_id': ['the device', 'the device id', 'this device', 'the device used'],
  'event.memo': ['the memo', 'memo', 'the message', 'the note'],
  'event.customer.id': ["the customer id", "the customer's id"],
  'event.customer.segment': ['the customer segment', 'the segment',
    "the customer's segment", 'the customer type'],
  'event.customer.age_band': ['the age band', 'the age group', 'the age range',
    'the customer age band'],
  'event.customer.account_age_days': ['the account age', 'the account age in days',
    'how old the account is', 'the days since the account was opened',
    'the customer account age'],
  'event.customer.last_active_days': ['the days since the customer was last active',
    'the last activity', 'days since last activity', 'the customer last active days',
    'the days since the customer was active', 'the customer has been inactive',
    'the customer was inactive', 'the customer has not been active',
    'the days the customer has been inactive'],
  'event.customer.avg_monthly_out': ['the average monthly outgoing',
    'the average monthly spend', 'the monthly average',
    'the average monthly outgoing amount'],
  'event.customer.home_geo': ['the home city', 'the home district',
    "the customer's home city", 'the usual city', 'the usual district'],
  'event.counterparty.account_id': ['the payee account', 'the counterparty account',
    'the recipient account', 'the payee id', 'the payee account id'],
  'event.counterparty.bank': ["the payee's bank", 'the payee bank', 'the bank'],
  'event.counterparty.name': ["the payee's name", 'the payee name'],
  'event.counterparty.first_seen': ['the first seen date',
    'when the customer first paid this payee', 'the first seen'],
  'event.agent_id': ['the agent', 'the agent id', 'the mfs agent'],
  'event.card_id': ['the card', 'the card id', 'this card'],
  'event.merchant.id': ['the merchant', 'the merchant id'],
  'event.merchant.category': ['the merchant category', "the merchant's category"],
  'event.merchant.country': ['the merchant country', "the merchant's country"],
  'event.entry_mode': ['the entry mode', 'how it was entered'],
  'event.biller_category': ['the biller category', 'the bill category', 'the kind of bill'],
  'event.source': ['the source', 'the payer of the salary', 'the salary source'],
  'event.source_country': ['the source country', 'the country it came from'],
  'event.success': ['the login succeeded', 'the login was successful',
    'whether the login succeeded', 'the login success'],
  'event.old_device_id': ['the old device', 'the previous device'],
  'event.new_device_id': ['the new device', 'the replacement device'],
  'event.method': ['the method', 'the reset method'],
  'event.beneficiary.account_id': ['the beneficiary account', 'the beneficiary'],
  'event.beneficiary.bank': ["the beneficiary's bank", 'the beneficiary bank'],
  'event.beneficiary.name': ["the beneficiary's name", 'the beneficiary name'],
  'event.ref_seq': ['the referenced sequence', 'the referenced seq'],
  'event.verdict': ['the verdict'],
  'event.type': ['the event type', 'the type of event'],
};

// Keywords whose direct patterns are ordered so that the more specific wins.
//
// The sort key is pattern specificity (longer literal content first), but a
// keyword whose name carries a window is more specific than one that does
// not: "the customer has failed to log in 2 or more times in the 45 minutes
// before this event" reads f.failed_logins_45m, not f.mins_since_fail.
const carriesWindow = (name) => /_\d+m$/.test(name) || /^f\.\w+_\d+m$/.test(name);

const ORDERED_DIRECT = Object.entries(DIRECT_PATTERNS).sort((a, b) => {
  const aWindowed = carriesWindow(a[0]) ? 1 : 0;
  const bWindowed = carriesWindow(b[0]) ? 1 : 0;
  if (aWindowed !== bWindowed) return bWindowed - aWindowed;
  return (
    Math.max(...b[1].map((p) => p.source.length)) -
    Math.max(...a[1].map((p) => p.source.length))
  );
});

function matchDirect(phrase) {
  for (const [keyword, patterns] of ORDERED_DIRECT) {
    for (const pattern of patterns) {
      if (pattern.test(phrase)) return keyword;
    }
  }
  return null;
}

/**
 * Match a phrase against the event-field surfaces.
 *
 * A surface matches when its words appear in the phrase in order, with any
 * words allowed in between ("the customer age band" matches the surface "the
 * age band"). The longest surface wins, so "the payee account" beats "the
 * payee".
 */
function matchEventField(phrase) {
  const words = wordsOf(phrase);
  if (words.length === 0) return null;

  let best = null;
  let bestLen = 0;
  for (const [keyword, surfaces] of Object.entries(EVENT_FIELD_PHRASES)) {
    for (const surface of surfaces) {
      const surfaceWords = wordsOf(surface);
      if (surfaceWords.length === 0) continue;
      if (!containsInOrder(words, surfaceWords)) continue;
      if (surfaceWords.length > bestLen) {
        best = keyword;
        bestLen = surfaceWords.length;
      }
    }
  }
  return best;
}

/** True when the needle's words appear in the haystack in order. */
function containsInOrder(haystack, needle) {
  let index = 0;
  for (const word of haystack) {
    if (word === needle[index]) index += 1;
    if (index === needle.length) return true;
  }
  return false;
}

function matchBuiltin(phrase) {
  const p = normalise(phrase);
  for (const [keyword, patterns] of Object.entries(BUILTIN_PHRASES)) {
    for (const pattern of patterns) {
      if (pattern.test(p)) return keyword;
    }
  }
  return null;
}

// ---------------------------------------------------------------- dimensions

function detectFamily(text) {
  const p = text.toLowerCase();
  for (const [family, cues] of FAMILY_CUES) {
    for (const cue of cues) {
      if (p.includes(cue)) return family;
    }
  }
  return null;
}

function detectAggregate(text) {
  const p = text.toLowerCase();
  for (const [agg, cues] of AGG_CUES) {
    for (const cue of cues) {
      if (p.includes(cue)) return agg;
    }
  }
  return null;
}

function detectScope(text) {
  const p = text.toLowerCase();
  if (p.includes('card')) return 'card_id';
  if (p.includes('device')) return 'device_id';
  if (p.includes('payee') || p.includes('recipient') || p.includes('counterparty')) {
    return 'counterparty.account_id';
  }
  if (p.includes('account')) return 'account_id';
  if (p.includes('customer') || p.includes('they') || p.includes('their')) return 'customer.id';
  return null;
}

function detectCur(text) {
  const p = text.toLowerCase();
  for (const cue of CUR_YES_CUES) if (p.includes(cue)) return true;
  for (const cue of CUR_NO_CUES) if (p.includes(cue)) return false;
  return null;
}

function familyMatches(family, spec) {
  const types = new Set(spec.types);
  switch (family) {
    case 'agents':
      return spec.distinctField === 'agent_id';
    case 'bills':
      return types.has('BILL_PAY');
    case 'card':
      return types.has('CARD_TXN');
    case 'cash':
      return spec.types.length === 1 && spec.types[0] === 'MFS_CASHOUT';
    case 'failed_logins':
      return types.has('LOGIN') && spec.filter === isSuccessFalseFilter;
    case 'senders':
    case 'payers':
      return spec.distinctField === 'account_id' && types.has('TRANSFER');
    case 'devices':
      return spec.distinctField === 'device_id';
    case 'people':
      return spec.distinctField === 'customer.id';
    case 'out':
      return (
        types.size === 4 &&
        types.has('TRANSFER') && types.has('MFS_CASHOUT') &&
        types.has('CARD_TXN') && types.has('BILL_PAY')
      );
    default:
      return true;
  }
}

// The registry stores the filter function; keep a stable reference so the
// family matcher can identify it.
const isSuccessFalseFilter = (event) => event.success === false;

function matchByDimensions(phrase) {
  const p = normalise(phrase);
  if (!p) throw new Unresolved(phrase);

  if (FEATURES.has(p)) return FEATURES.get(p).name;

  let window = minutes(p, /\bin\s+the\s+(?:last|past|previous)\s+(\d+)\s+minutes?\b/);
  if (window === null) {
    window = minutes(p, /\b(\d+)\s+minutes?\s+before\s+(?:this|the)\b/);
  }
  if (window === null) {
    window = minutes(p, /\bin\s+the\s+(?:last|past|previous)\s+(\d+)\s+hours?\b/);
  }

  const cur = detectCur(p);
  const family = detectFamily(p);
  const aggregate = detectAggregate(p);
  const scope = detectScope(p);

  if (aggregate === null && family === null) throw new Unresolved(phrase);

  let candidates = [];
  for (const spec of FEATURES.values()) {
    if (family !== null && !familyMatches(family, spec)) continue;
    if (aggregate !== null && aggregate !== spec.kind) {
      // "count" also describes a distinct count ("# distinct X").
      if (!(aggregate === 'count' && spec.kind === 'distinct')) continue;
    }
    if (scope !== null && scope !== spec.key) continue;
    if (window !== null && spec.window !== window) continue;
    candidates.push(spec);
  }

  if (candidates.length === 0) throw new Unresolved(phrase);
  if (candidates.length === 1) return candidates[0].name;

  if (cur !== null) {
    const narrowed = candidates.filter((c) => c.cur === cur);
    if (narrowed.length > 0) candidates = narrowed;
  }
  if (candidates.length === 1) return candidates[0].name;

  candidates = candidates.slice().sort((a, b) => {
    const aw = a.window === null ? 1 : 0;
    const bw = b.window === null ? 1 : 0;
    if (aw !== bw) return aw - bw;
    return (a.window ?? 0) - (b.window ?? 0);
  });
  return candidates[0].name;
}

// ---------------------------------------------------------------- public API

/** Resolve a fact phrase to a keyword. Throws Unresolved when nothing fits. */
export function resolveFact(phrase) {
  const p = normalise(phrase);
  if (!p) throw new Unresolved(phrase);

  const builtin = matchBuiltin(p);
  if (builtin) return builtin;

  const direct = matchDirect(p);
  if (direct) return direct;

  const eventField = matchEventField(p);
  if (eventField) return eventField;

  return matchByDimensions(p);
}

/** Resolve a phrase, or return a name that is always missing at runtime. */
export function resolveOrMissing(phrase) {
  try {
    return resolveFact(phrase);
  } catch {
    return MISSING_PREFIX + slug(phrase);
  }
}

/** True when the name is one of the §9.3 feature keywords. */
export const isFeatureKeyword = (name) => FEATURES.has(name);

/** Read a dotted path from an event, used by the fact engine. */
export { getPath };
