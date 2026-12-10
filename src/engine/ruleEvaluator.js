/**
 * Evaluate a compiled ruleset against an event's facts.
 *
 * §8.3: every condition is exactly true or false; nothing ever raises an
 * error. §8.2: lower priority is evaluated first, ties broken by id ascending
 * by code point, and a matching rule with stop:true ends the evaluation.
 */

import { applyOperator } from './operators.js';

/**
 * Evaluate one condition node.
 *
 * @param {object} node  a compiled condition
 * @param {Map}    facts fact name -> value
 * @returns {boolean}
 */
export function evaluateCondition(node, facts) {
  if (node === null || typeof node !== 'object') return false;

  if (Array.isArray(node.all)) {
    // An empty "all" is true.
    return node.all.every((child) => evaluateCondition(child, facts));
  }

  if (Array.isArray(node.any)) {
    // An empty "any" is false.
    return node.any.some((child) => evaluateCondition(child, facts));
  }

  if (node.not !== undefined) {
    return !evaluateCondition(node.not, facts);
  }

  if (typeof node.fact === 'string') {
    const value = facts.get(node.fact);
    return applyOperator(value, node.op, node.value);
  }

  return false;
}

/**
 * Evaluate a compiled ruleset.
 *
 * @param {object} compiled  the result of compileRuleset
 * @param {Map}    facts     fact name -> value
 * @returns {object} {
 *   matchedRules: string[],   rule ids in evaluation order
 *   decisions:    string[],   each matched rule's decision, in the same order
 *   reasons:      string[],   each matched rule's reason, in the same order
 *   freezes:      boolean[],  each matched rule's freeze flag
 *   stopped:      boolean,    whether a stop rule ended the evaluation
 * }
 */
export function evaluateRuleset(compiled, facts) {
  const matchedRules = [];
  const decisions = [];
  const reasons = [];
  const freezes = [];
  let stopped = false;

  for (const rule of compiled.rules) {
    if (!rule.enabled) continue;
    if (stopped) break;

    if (!evaluateCondition(rule.when, facts)) continue;

    matchedRules.push(rule.id);
    decisions.push(rule.then.decision);
    reasons.push(rule.then.reason ?? 'NONE');
    freezes.push(rule.then.freeze === true);

    if (rule.stop) stopped = true;
  }

  return { matchedRules, decisions, reasons, freezes, stopped };
}
