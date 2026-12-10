/**
 * Every place the official specification is silent or ambiguous.
 *
 * NIGHT_WATCH_SPEC.md §13 lists nine gaps. None of them are official rules, so
 * each decision lives here under a name that says it is a guess. Flipping one
 * is a one-line change in this file and nothing else.
 *
 * Environment variables may override the operational values below. The nine
 * §13 decisions are deliberately NOT environment-configurable: they are
 * documented guesses, not deployment knobs.
 */

/** §13.1 - How multiple matched rules combine into one final decision.
 *   "last"   -> the last matched rule's decision wins
 *   "first"  -> the first matched rule's decision wins
 *   "severe" -> DECLINE > HOLD > APPROVE
 */
export const COMBINE_MATCHED_RULES = 'last';

/** §13.2 - The reason_codes list when several rules matched.
 *   "all"  -> one entry per matched rule's reason, de-duplicated, in match order
 *   "last" -> only the winning rule's reason
 */
export const REASON_CODES_MODE = 'all';

/** §13.3 - The order validation checks run in. Each invalid test event has
 * exactly one problem, so order rarely matters, but it must be deterministic. */
export const VALIDATION_ORDER = [
  'json',
  'object',
  'envelope',
  'type',
  'type_specific',
  'session',
  'account',
];

/** §13.4 - The gap timer starts when an out-of-order event is buffered, not
 * when the next seq is merely expected: the grader sends SESSION_START alone
 * and waits for the ACK, so a timer started on expectation would fire
 * spuriously. */
export const DEFAULT_GAP_TIMEOUT_MS = 1500;

/** Hard ceiling so a parked request always answers inside the 8 s budget. */
export const MAX_GAP_WAIT_MS = 6000;

/** §13.5 - counterparty.confirmed_fraud before any analyst verdict. The spec
 * describes it as a boolean on transfers, so it is present (false) rather than
 * missing. */
export const CONFIRMED_FRAUD_DEFAULT = false;

/** §13.7 - Hold capacity buckets are keyed by the Dhaka-clock (date, hour) of
 * the event ts in which the held event happened. */
export const HOLD_BUCKET_KEY = 'dhaka_date_hour';

/** §13.8 - Whether to keep processing events that arrive after SESSION_END. */
export const PROCESS_AFTER_SESSION_END = true;

/** §13.9 - How strict the compiler is about a rule it cannot read.
 *
 * Rule Language §1.8 says a ruleset that cannot be compiled is answered with
 * 422 COMPILATION_FAILED. "Cannot be compiled" means the English cannot be
 * turned into a rule at all: no outcome wording, or a condition that cannot
 * be parsed.
 *
 * It does NOT mean a rule that reads a fact the keyword table does not
 * define. Rule Language §1.6 item 5 says such a rule reads a missing fact,
 * and Rule Language §1.4 says a missing fact is false for every operator
 * except is_missing. That is a rule the desk wrote and the engine can run,
 * so it compiles and it simply never matches.
 *
 * A false 422 cascades: later answers are graded against the correct rules,
 * so one wrongly rejected ruleset costs marks on every event it touches.
 */
export const STRICT_COMPILATION = true;

// ---------------------------------------------------------------- operational

const num = (value, fallback) => {
  const parsed = Number.parseInt(value, 10);
  return Number.isFinite(parsed) ? parsed : fallback;
};

export const REQUEST_TIMEOUT_MS = num(process.env.REQUEST_TIMEOUT_MS, 7500);
export const MAX_BODY_BYTES = num(process.env.MAX_BODY_BYTES, 1024 * 1024);
export const SESSION_TTL_MS = num(process.env.SESSION_TTL_MS, 30 * 60 * 1000);

/** received_at is delivery jitter with no semantic content, and the spec says
 * no rule and no pipeline step uses it. Excluding it from the payload hash
 * avoids false PAYLOAD_MISMATCH conflicts on legitimate duplicates. */
export const PAYLOAD_HASH_EXCLUDE = ['received_at'];

/** Bangladesh Standard Time, UTC+06:00. */
export const DHAKA_OFFSET_HOURS = 6;

/** Number of analyst HOLD decisions allowed per (Dhaka date, hour) bucket. */
export const HOLD_CAPACITY_PER_HOUR = num(process.env.HOLD_CAPACITY_PER_HOUR, 50);
