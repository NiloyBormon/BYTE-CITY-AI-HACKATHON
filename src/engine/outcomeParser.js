/**
 * Split a rule text into its condition part and its outcome part.
 *
 * §8.7 says the outcome is always said completely, once: a decision, a reason,
 * an optional freeze, and always a stop. It may come first ("Decline it as an
 * account takeover and freeze the account when three things come together:
 * ...") or last ("... then decline it as an account takeover, freeze the
 * account, and don't check any further rules.").
 *
 * So instead of matching one big cluster we locate each outcome component on
 * its own and delete the spans. Whatever text is left is the condition.
 */

const DECISION_MAP = { approve: 'APPROVE', hold: 'HOLD', decline: 'DECLINE' };

export const REASON_MAP = {
  'as an account takeover': 'ACCOUNT_TAKEOVER',
  'as account takeover': 'ACCOUNT_TAKEOVER',
  'as a account takeover': 'ACCOUNT_TAKEOVER',
  'as mule activity': 'MULE_ACTIVITY',
  'as a mule activity': 'MULE_ACTIVITY',
  'as an account used for mule activity': 'MULE_ACTIVITY',
  'as a social engineering scam': 'SOCIAL_ENGINEERING_SCAM',
  'as social engineering scam': 'SOCIAL_ENGINEERING_SCAM',
  'as card testing': 'CARD_TESTING',
  'as a card testing': 'CARD_TESTING',
  'as a dormant reactivation': 'DORMANT_REACTIVATION',
  'as dormant reactivation': 'DORMANT_REACTIVATION',
  'with no fraud reason': 'NONE',
};

const RE_DECISION =
  /\b(approve|hold|decline)\s+(?:it|this|that|the\s+(?:payment|transaction|transfer|payout|case|money|transaction))(?:\s+(?:for\s+the\s+analysts|by\s+the\s+analysts|for\s+analysts?|for\s+review))?/gi;

const RE_REASON =
  /\b(?:as\s+(?:an?\s+)?(?:account\s+takeover|mule\s+activity|social\s+engineering\s+scam|card\s+testing|dormant\s+reactivation)|with\s+no\s+fraud\s+reason)\b/gi;

const RE_FREEZE =
  /(?:and\s+|,\s*)?\bfreeze\s+(?:the|that|their)\s+account\b/gi;

const RE_STOP_TRUE =
  /\b(?:once\s+(?:that|this)\s+matches\s*,?\s*)?(?:,\s*)?(?:and\s+)?(?:don't|do\s+not|dont|never)\s+check\s+any\s+further\s+rules\b/gi;

const RE_STOP_FALSE =
  /(?:,\s*)?(?:and\s+)?\bkeep\s+checking\s+the\s+rest\b/gi;

const LEADING_FILLER =
  /^(?:if|when|whenever|in\s+case\s+that|in\s+the\s+event\s+that|should|when\s+it\s+comes\s+to\s+that)\s+/i;

/** Fold the punctuation variants the desk might use into one shape. */
export function normalise(text) {
  return String(text)
    .replace(/[‘’]/g, "'")
    .replace(/[“”]/g, '"')
    .replace(/ /g, ' ')
    .replace(/[–—]/g, '-')
    .replace(/\s+/g, ' ')
    .trim();
}

const allMatches = (regex, text) => [...text.matchAll(regex)];

/** Pick the match closest to an anchor position. */
function nearest(matches, anchor) {
  if (matches.length === 0) return null;
  if (anchor === null || anchor === undefined) return matches[0];
  return matches.reduce((best, candidate) =>
    Math.abs(candidate.index - anchor) < Math.abs(best.index - anchor) ? candidate : best);
}

/**
 * @typedef {object} Outcome
 * @property {string} decision
 * @property {string} reason
 * @property {boolean} freeze
 * @property {boolean} stop
 */

/**
 * @typedef {object} Segmentation
 * @property {string} conditionText
 * @property {Outcome} outcome
 * @property {boolean} unrecognisedOutcome  true when no outcome wording was found
 */

/** Split rule text into condition text and outcome. */
export function segment(text) {
  const original = normalise(text);
  // Pad so index arithmetic never needs a boundary check.
  let work = ` ${original} `;

  const stopTrue = allMatches(RE_STOP_TRUE, work);
  const stopFalse = allMatches(RE_STOP_FALSE, work);

  // The stop clause closes the rule, so prefer the last one in the text.
  let stopMatch = null;
  let stopValue = false;
  if (stopTrue.length > 0 || stopFalse.length > 0) {
    const candidates = [
      ...stopTrue.map((match) => ({ match, value: true })),
      ...stopFalse.map((match) => ({ match, value: false })),
    ];
    const winner = candidates.reduce((best, candidate) =>
      candidate.match.index > best.match.index ? candidate : best);
    stopMatch = winner.match;
    stopValue = winner.value;
  }

  const decisionMatches = allMatches(RE_DECISION, work);
  const reasonMatches = allMatches(RE_REASON, work);
  const freezeMatches = allMatches(RE_FREEZE, work);

  const decisionMatch = decisionMatches.length > 0 ? decisionMatches[0] : null;
  const reasonMatch = nearest(reasonMatches, decisionMatch ? decisionMatch.index : null);
  const anchor = decisionMatch
    ? decisionMatch.index
    : (reasonMatch ? reasonMatch.index : null);
  const freezeMatch = nearest(freezeMatches, anchor);

  // Delete the located spans right to left so earlier offsets stay valid.
  const cuts = [stopMatch, reasonMatch, freezeMatch, decisionMatch].filter(Boolean);
  cuts.sort((a, b) => b.index - a.index);
  for (const cut of cuts) {
    work = `${work.slice(0, cut.index)} ${work.slice(cut.index + cut[0].length)}`;
  }
  const conditionText = cleanCondition(work);

  let reason = null;
  if (reasonMatch) {
    reason = REASON_MAP[normalise(reasonMatch[0]).toLowerCase()] ?? null;
  }

  const outcome = {
    decision: decisionMatch ? DECISION_MAP[decisionMatch[1].toLowerCase()] : 'APPROVE',
    reason: reason ?? 'NONE',
    freeze: freezeMatch !== null,
    stop: stopValue,
  };

  const unrecognised = decisionMatch === null && reasonMatch === null;
  return { conditionText, outcome, unrecognisedOutcome: unrecognised };
}

/**
 * Tidy the leftover text after the outcome spans were removed.
 *
 * Removing the decision span ("hold it for the analysts") leaves the words
 * that surrounded it. Two kinds of leftover are removed here:
 *
 *   1. The connective that introduced the outcome: "then", "and then".
 *   2. The reason tail that followed the decision: "as a suspicious payment".
 *      The reason words of the known codes are matched and removed as spans,
 *      but an unknown reason word is not, so it would otherwise be left in
 *      the condition and become a spurious second clause.
 *
 * A "then" that introduces the outcome is always a boundary: everything from
 * it to the end of the text belongs to the outcome, not to the condition.
 */
export function cleanCondition(text) {
  let body = normalise(text);

  // Everything from "then" onwards is the outcome clause. The stop and
  // freeze spans were already removed, so what is left of the tail is
  // connective and reason wording.
  const thenAt = body.search(/\bthen\b/i);
  if (thenAt !== -1) {
    body = body.slice(0, thenAt);
  }

  body = body.replace(/\s*,\s*,+/g, ', ');
  body = body.replace(/^[\s,;.:]+/, '');
  body = body.replace(/\s*\bthen\b\s*[,;.:]*\s*$/i, '');
  body = body.replace(/[\s,;.:]+$/, '');
  body = body.replace(LEADING_FILLER, '');
  body = body.replace(/[\s,;.:]+$/, '');
  body = body.replace(/,+\s*$/, '');

  // A trailing reason tail with no "then" to mark the boundary: the
  // condition ends where the outcome began, so the words after the removed
  // decision span are dropped.
  body = stripReasonTail(body);

  return normalise(body);
}

/**
 * Drop the words that trailed the decision span.
 *
 * "decline it as a suspicious payment" leaves "as a suspicious payment"
 * behind once the decision is removed. A reason phrase always starts with
 * "as", "with" or "for", and runs to the end of the clause.
 */
function stripReasonTail(body) {
  const match = body.match(/\s[,;:]?\s*\b(?:as|with|for)\b\s+\S.*$/i);
  if (match === null) return body;
  // Only strip it when it is at the end: a condition that legitimately
  // mentions "as" mid-sentence must survive.
  const index = match.index + match[0].length;
  if (index !== body.length) return body;
  return body.slice(0, match.index);
}
