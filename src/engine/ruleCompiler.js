/**
 * Compile a ruleset from English into evaluable rules.
 *
 * A compiled rule looks like:
 *
 *     { id, when: condition,
 *       then: { decision, reason, freeze? },
 *       stop: bool }
 *
 * The compiler also records which facts the ruleset reads. §6 says a response
 * that reached the rule engine carries the value of every feature and every
 * built-in fact that an enabled rule of the live ruleset reads. Night 0
 * confirms this: the non-matching rule R-ATO-02 contributes f.out_count_10m to
 * the expected facts.
 */

import { STRICT_COMPILATION } from '../config.js';
import { DECISIONS, REASON_CODES } from './keywordRegistry.js';
import { MISSING_PREFIX } from './factResolver.js';
import { parseCondition, ParseError } from './conditionParser.js';
import { segment } from './outcomeParser.js';
import { hashValue } from '../utils/canonicalJson.js';

export class CompilationFailed extends Error {
  constructor(message) {
    super(message);
    this.name = 'CompilationFailed';
  }
}

/**
 * Walk a condition tree left to right, collecting the facts it reads.
 *
 * The order matters: §6 lists the facts in the order they are read, so a rule
 * that reads three facts lists them in tree order.
 */
export function collectFacts(node, into) {
  if (node === null || typeof node !== 'object') return;
  if (Array.isArray(node.all)) {
    for (const child of node.all) collectFacts(child, into);
  } else if (Array.isArray(node.any)) {
    for (const child of node.any) collectFacts(child, into);
  } else if (node.not !== undefined) {
    collectFacts(node.not, into);
  } else if (typeof node.fact === 'string' && !into.includes(node.fact)) {
    into.push(node.fact);
  }
}

/**
 * Can this condition ever be true?
 *
 * A rule that reads only facts the keyword table does not know names a fact
 * that is always missing, and a missing fact is false for every operator
 * except is_missing. Such a rule never matches, so a ruleset made only of
 * them would approve everything without saying so.
 */
function canEverMatch(node) {
  if (node === null || typeof node !== 'object') return false;
  if (Array.isArray(node.all)) {
    // Every branch must be able to be true.
    return node.all.length === 0 || node.all.every(canEverMatch);
  }
  if (Array.isArray(node.any)) {
    // One branch that can be true is enough.
    return node.any.some(canEverMatch);
  }
  if (node.not !== undefined) {
    // "it is not the case that X" is true when X is false, which is the
    // normal case, so a negation of an unreadable fact can still match.
    return true;
  }
  if (typeof node.fact !== 'string') return false;
  if (node.op === 'is_missing') return true;
  return !node.fact.startsWith(MISSING_PREFIX);
}

/** Compile one rule's English text. */
export function compileRule(rule) {
  const text = rule.text ?? '';
  const segmentation = segment(text);

  if (segmentation.unrecognisedOutcome && STRICT_COMPILATION) {
    throw new CompilationFailed(`no outcome wording in rule ${JSON.stringify(rule.id)}`);
  }

  let when;
  let readable = true;
  try {
    when = parseCondition(segmentation.conditionText);
  } catch (error) {
    if (STRICT_COMPILATION) {
      throw new CompilationFailed(error.message);
    }
    // Permissive: an unreadable condition reads a missing fact (§8.6.5).
    when = { fact: `${MISSING_PREFIX}unreadable`, op: 'is_missing', value: null };
    readable = false;
  }

  const outcome = segmentation.outcome;
  const then = { decision: outcome.decision, reason: outcome.reason };
  if (outcome.freeze) then.freeze = true;

  return {
    id: rule.id,
    priority: rule.priority ?? 0,
    enabled: rule.enabled ?? true,
    when,
    then,
    stop: outcome.stop,
    // Whether the condition could be read. A ruleset where no rule could be
    // read is not usable, and the caller keeps the previous ruleset.
    readable,
    // Whether the rule can ever be true.
    matchable: canEverMatch(when),
  };
}

/** Check that a ruleset has the shape §5.6 describes. */
function validateRulesetShape(ruleset) {
  if (ruleset === null || typeof ruleset !== 'object' || Array.isArray(ruleset)) return false;
  const fallback = ruleset.default;
  if (fallback === null || typeof fallback !== 'object') return false;
  if (!DECISIONS.includes(fallback.decision)) return false;
  if (!REASON_CODES.includes(fallback.reason)) return false;
  if (!Array.isArray(ruleset.rules)) return false;
  return true;
}

/**
 * Compile a whole ruleset.
 *
 * Returns:
 *   rules       the compiled rules in evaluation order
 *   fact_names  the facts the enabled rules read, in response order
 *   default     the ruleset default decision and reason
 *   version     the ruleset name
 */
export function compileRuleset(ruleset) {
  if (!validateRulesetShape(ruleset)) {
    throw new CompilationFailed('malformed ruleset');
  }

  const compiled = [];
  let usableRules = 0;
  for (const rule of ruleset.rules) {
    if (rule === null || typeof rule !== 'object') {
      throw new CompilationFailed('malformed rule');
    }
    try {
      const compiledRule = compileRule(rule);
      if (compiledRule.readable && compiledRule.matchable) usableRules += 1;
      compiled.push(compiledRule);
    } catch (error) {
      if (error instanceof CompilationFailed) throw error;
      if (STRICT_COMPILATION) throw new CompilationFailed(error.message);
      // A rule must never crash a night.
      compiled.push({
        id: rule.id,
        priority: rule.priority ?? 0,
        enabled: rule.enabled ?? true,
        when: { fact: `${MISSING_PREFIX}unreadable`, op: 'is_missing', value: null },
        then: {
          decision: ruleset.default.decision,
          reason: ruleset.default.reason,
        },
        stop: false,
        readable: false,
        matchable: false,
      });
    }
  }

  // A ruleset whose rules can never match is not usable: it would approve
  // everything without saying so. §8.8 says a ruleset that cannot be
  // compiled leaves the previous ruleset in force, and this is the case
  // where it cannot be compiled. The session keeps what it had.
  if (ruleset.rules.length > 0 && usableRules === 0) {
    throw new CompilationFailed('no rule in the ruleset could ever match');
  }

  // §8.2: lower priority is evaluated first; ties broken by id ascending by
  // code point.
  compiled.sort((a, b) => {
    if (a.priority !== b.priority) return a.priority - b.priority;
    const left = String(a.id);
    const right = String(b.id);
    return left < right ? -1 : left > right ? 1 : 0;
  });

  // The facts the response must carry: every feature and built-in fact that
  // an enabled rule of the live ruleset reads. event.* facts are not echoed.
  const factNames = [];
  for (const rule of compiled) {
    if (!rule.enabled) continue;
    collectFacts(rule.when, factNames);
  }

  return {
    version: ruleset.version ?? null,
    default: {
      decision: ruleset.default.decision,
      reason: ruleset.default.reason,
    },
    rules: compiled,
    factNames,
  };
}

// ---------------------------------------------------------------- caching

const CACHE = new Map();

/**
 * Compile a ruleset, reusing the result for an identical ruleset.
 *
 * Compilation counts toward the 8 s request budget (§3.2), so the cache keeps
 * a repeated ruleset cheap.
 */
export function compileRulesetCached(ruleset) {
  let key;
  try {
    key = hashValue(ruleset);
  } catch {
    return compileRuleset(ruleset);
  }
  if (!CACHE.has(key)) {
    CACHE.set(key, compileRuleset(ruleset));
  }
  return CACHE.get(key);
}

/** Drop the compiled-ruleset cache. Used by tests. */
export const clearCompilerCache = () => CACHE.clear();
