/**
 * The §7.2 decision pipeline.
 *
 * The first step that produces a response ends the pipeline, except that
 * steps 5-7 always follow step 4.
 *
 *   1. Money coming in    -> credit, APPROVE, ["NONE"], no rules
 *   2. Frozen account     -> DECLINE, ["ACCOUNT_FROZEN"]
 *   3. Insufficient funds -> DECLINE, ["INSUFFICIENT_FUNDS"]
 *   4. Rule engine        -> evaluate the live ruleset
 *   5. Hold capacity      -> HOLD with no capacity becomes APPROVE
 *   6. Freeze             -> DECLINE with freeze:true freezes the account
 *   7. Apply and store    -> apply the money effect, set balance_after
 *
 * Non-money events skip all of these steps and get a plain ACK.
 */

import { COMBINE_MATCHED_RULES, REASON_CODES_MODE } from '../config.js';
import { MONEY_IN_TYPES, MONEY_OUT_TYPES, EVENT_FIELD_FACTS } from './keywordRegistry.js';
import { evaluateRuleset } from './ruleEvaluator.js';
import { computeAllFeatures, computeNamedFeatures } from '../features/featureEngine.js';
import { computeBuiltinFacts } from '../features/builtinFacts.js';
import { FEATURES, getPath } from '../features/featureRegistry.js';

/** The plain ACK a non-money event gets (§6). */
export const ackResponse = () => ({
  decision: 'ACK',
  reason_codes: ['NONE'],
  matched_rules: [],
  actions: [],
});

/** Is this event money coming in? */
export const isMoneyIn = (event) => MONEY_IN_TYPES.includes(event.type);

/** Is this event money going out? */
export const isMoneyOut = (event) => MONEY_OUT_TYPES.includes(event.type);

/** Is this event a money event at all? */
export const isMoneyEvent = (event) => isMoneyIn(event) || isMoneyOut(event);

/**
 * Combine the matched rules into one decision.
 *
 * §13.1 fixes the behaviour: "last" means the last matched rule's decision
 * wins.
 */
function combineDecision(decisions) {
  if (decisions.length === 0) return null;
  if (COMBINE_MATCHED_RULES === 'first') return decisions[0];
  if (COMBINE_MATCHED_RULES === 'severe') {
    const rank = { DECLINE: 3, HOLD: 2, APPROVE: 1 };
    return decisions.reduce((best, current) =>
      (rank[current] ?? 0) > (rank[best] ?? 0) ? current : best);
  }
  return decisions[decisions.length - 1];
}

/**
 * The reason codes of the response.
 *
 * §13.2 fixes the behaviour: "all" means one entry per matched rule's
 * reason, de-duplicated, in match order.
 */
function collectReasons(reasons) {
  if (reasons.length === 0) return ['NONE'];
  if (REASON_CODES_MODE === 'last') return [reasons[reasons.length - 1]];
  const seen = new Set();
  const codes = [];
  for (const reason of reasons) {
    const code = reason ?? 'NONE';
    if (seen.has(code)) continue;
    seen.add(code);
    codes.push(code);
  }
  return codes.length > 0 ? codes : ['NONE'];
}

/**
 * Build the facts map the rule engine reads.
 *
 * §6: a response that reached the rule engine carries the value of every
 * feature and every built-in fact that an enabled rule of the live ruleset
 * reads, computed for this event, with null for a missing value. event.*
 * fields are not echoed.
 */
export function buildFacts(compiled, event, session, context) {
  const facts = new Map();

  // The event's own fields. Rules read them (event.amount, event.geo, ...),
  // but §6 says they are not echoed in the response.
  for (const name of EVENT_FIELD_FACTS) {
    facts.set(name, getPath(event, name.slice('event.'.length)));
  }

  const featureValues = computeAllFeatures(event, session.history);
  for (const [name, value] of featureValues) facts.set(name, value);

  const builtinValues = computeBuiltinFacts(event, context);
  for (const [name, value] of builtinValues) facts.set(name, value);

  return facts;
}

/**
 * Run the pipeline for one money event.
 *
 * @param {object} event
 * @param {object} session
 * @returns {object} the response body
 */
export function decideMoneyEvent(event, session) {
  const accountId = event.account_id;

  // Step 1: money coming in.
  if (isMoneyIn(event)) {
    session.ledger.credit(accountId, event.amount, event.type);
    return {
      decision: 'APPROVE',
      reason_codes: ['NONE'],
      matched_rules: [],
      actions: [],
      balance_after: session.ledger.balance(accountId),
      facts: {},
      explanation: `Credited ${event.amount} Taka into ${accountId}.`,
    };
  }

  // Step 2: frozen account.
  if (session.ledger.isFrozen(accountId)) {
    return {
      decision: 'DECLINE',
      reason_codes: ['ACCOUNT_FROZEN'],
      matched_rules: [],
      actions: [],
      balance_after: session.ledger.balance(accountId),
      facts: {},
      explanation: `Account ${accountId} is frozen, so the money out is declined.`,
    };
  }

  // Step 3: insufficient funds.
  if (session.ledger.balance(accountId) < event.amount) {
    return {
      decision: 'DECLINE',
      reason_codes: ['INSUFFICIENT_FUNDS'],
      matched_rules: [],
      actions: [],
      balance_after: session.ledger.balance(accountId),
      facts: {},
      explanation:
        `Available balance ${session.ledger.balance(accountId)} Taka is below the ${event.amount} Taka requested.`,
    };
  }

  // Step 4: the rule engine.
  const compiled = session.compiled;
  const context = {
    balance: session.ledger.balance(accountId),
    isMoneyOut: true,
    history: session.history,
    fraudsters: session.fraudsters,
    beneficiaryAdds: session.beneficiaryAdds,
  };
  const facts = buildFacts(compiled, event, session, context);
  const evaluation = evaluateRuleset(compiled, facts);

  let decision = combineDecision(evaluation.decisions)
    ?? compiled.default.decision;
  let reasonCodes = collectReasons(evaluation.reasons);

  // Step 5: hold capacity. Only a final HOLD uses capacity.
  if (decision === 'HOLD' && !session.holds.hasCapacity(event.ts)) {
    decision = 'APPROVE';
    reasonCodes = ['HOLD_CAPACITY_EXCEEDED'];
  }

  // Step 6: freeze.
  const actions = [];
  const matchedFreeze = evaluation.freezes.some((freeze, index) =>
    freeze && evaluation.decisions[index] === 'DECLINE');
  if (decision === 'DECLINE' && matchedFreeze) {
    session.ledger.freeze(accountId);
    actions.push({ type: 'FREEZE', account_id: accountId });
  }

  // Step 7: apply the money effect and set balance_after.
  let internalPayee = null;
  if (decision === 'APPROVE') {
    session.ledger.debit(accountId, event.amount, event.type);
    internalPayee = creditInternalPayee(event, session);
  } else if (decision === 'HOLD') {
    session.ledger.reserve(accountId, event.amount, event.type);
    session.holds.consume(event.ts);
    session.holds.open(event.seq, {
      seq: event.seq,
      account_id: accountId,
      amount: event.amount,
      event,
      internalPayee: creditableInternalPayee(event),
    });
  }

  return {
    decision,
    reason_codes: reasonCodes,
    matched_rules: evaluation.matchedRules,
    actions,
    balance_after: session.ledger.balance(accountId),
    facts: responseFacts(compiled, facts),
    explanation: explain(decision, reasonCodes, evaluation, event),
  };
}

/**
 * The payee of an INTERNAL transfer that can be credited, or null.
 */
function creditableInternalPayee(event) {
  if (event.type !== 'TRANSFER' || event.rail !== 'INTERNAL') return null;
  const payee = event.counterparty?.account_id;
  return typeof payee === 'string' && payee.length > 0 ? payee : null;
}

/**
 * Credit the receiving account of an approved INTERNAL transfer.
 *
 * §7.1: "An approved INTERNAL transfer credits the receiving A- account
 * immediately."
 */
function creditInternalPayee(event, session) {
  const payee = creditableInternalPayee(event);
  if (payee === null) return null;
  session.ledger.credit(payee, event.amount, 'INTERNAL_TRANSFER');
  return payee;
}

/**
 * The facts the response carries.
 *
 * §6: every feature and built-in fact that an enabled rule of the live
 * ruleset reads, with null for a missing value, and no event.* fields.
 */
export function responseFacts(compiled, facts) {
  const output = {};
  for (const name of compiled.factNames) {
    if (name.startsWith('event.')) continue;
    if (!FEATURES.has(name) && !name.startsWith('account.') && !name.startsWith('txn.')
        && !name.startsWith('counterparty.')) {
      // A fact the keyword table does not define reads as missing.
      output[name] = null;
      continue;
    }
    const value = facts.get(name);
    output[name] = value === undefined ? null : value;
  }
  return output;
}

/**
 * A human-readable explanation of the decision. Not scored, but §6 requires
 * one on every money event.
 */
function explain(decision, reasonCodes, evaluation, event) {
  if (evaluation.matchedRules.length === 0) {
    return `No rule matched, so the ${event.type} of ${event.amount} Taka was ${decision.toLowerCase()}.`;
  }
  const names = evaluation.matchedRules.join(', ');
  return `Rule ${names} matched, so the ${event.type} of ${event.amount} Taka was ${decision.toLowerCase()} (${reasonCodes.join(', ')}).`;
}

/**
 * Run the pipeline for one event of any type.
 *
 * @param {object} event
 * @param {object} session
 * @returns {object} the response body
 */
export function decideEvent(event, session) {
  if (!isMoneyEvent(event)) {
    return ackResponse();
  }
  return decideMoneyEvent(event, session);
}
