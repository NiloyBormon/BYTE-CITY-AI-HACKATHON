/**
 * Parse a condition phrase into a condition tree.
 *
 * The tree shape is the one from §8.2:
 *
 *     condition = { "fact": keyword, "op": operator, "value": value }
 *               | { "all": [condition, ...] }
 *               | { "any": [condition, ...] }
 *               | { "not": condition }
 *
 * §8.7 fixes the conventions: grouping is never a bare "A and B or C". It uses
 * "both ... and ...", "either ... or ...", "all of these: ...", "any one of
 * these: ..." or a spoken list ("three things: ...").
 *
 * The hard part is splitting a clause at "and"/"or" without cutting inside an
 * operator phrase such as "50000 Taka or more" or "60 minutes ago or less".
 * The strategy here is:
 *
 *   1. Mask every operator phrase with a placeholder that contains no
 *      separator word. The original text is kept in a table local to the
 *      call, so nothing leaks between parses.
 *   2. Split the masked text on top-level separators, honouring nesting
 *      depth and quotes.
 *   3. Restore the operator phrases in each part.
 */

import { MISSING_PREFIX, resolveOrMissing } from './factResolver.js';
import {
  BARE_BOOLEAN,
  ENTRY_MODE_ALIASES,
  GROUP_MARKERS,
  NEGATION,
  NUMBER_VALUE,
  OPERATOR_PATTERNS,
  QUOTED_VALUE,
  RAIL_ALIASES,
  SEGMENT_ALIASES,
  AGE_BAND_ALIASES,
  TYPED_NUMBER,
  TYPED_STRING,
  parseNumber,
} from './ruleParser.js';

// A guard against pathological inputs; the spec caps nesting at 5 levels.
const MAX_DEPTH = 12;

/**
 * Facts whose value is a boolean, so a phrase that states them as a bare
 * predicate ("... has never paid before") reads as an equality against true.
 */
const BOOLEAN_FACTS = new Set(['counterparty.is_new', 'counterparty.confirmed_fraud']);

export class ParseError extends Error {
  constructor(message) {
    super(message);
    this.name = 'ParseError';
  }
}

const normalise = (text) => text.replace(/\s+/g, ' ').trim();

// ---------------------------------------------------------------- masking

/**
 * Phrases whose internal "or"/"and" is part of the operator, not a separator.
 * Ordered so the longer, more specific phrases are masked first.
 */
const OPERATOR_PHRASES = [
  // "60 minutes ago or less", "50000 Taka or more", "2 or more times".
  // The unit may be a compound such as "minutes ago".
  /\b(?:-?\d[\d,]*)\s*(?:taka|tk)?\s*(?:(?:minutes?|min|hours?|hr)\s+ago|ago|minutes?|min|hours?|hr|taka)?\s+or\s+(?:more|less)\b/i,
  /\b(?:is\s+at\s+least|at\s+least|is\s+no\s+less\s+than|no\s+less\s+than)\b/i,
  /\b(?:is\s+at\s+most|at\s+most|is\s+no\s+more\s+than|no\s+more\s+than)\b/i,
  /\b(?:is\s+more\s+than|more\s+than|is\s+less\s+than|less\s+than)\b/i,
  /\bis\s+one\s+of\b/i,
  /\bis\s+none\s+of\b/i,
  /\b(?:is\s+not\s+equal\s+to|is\s+something\s+other\s+than)\b/i,
  /\bcontains\s+any\s+of\s+these\b/i,
  /\bis\s+missing\s+or\s+null\b/i,
];

/**
 * Replace operator phrases with placeholders that contain no separators.
 *
 * The matched text is kept in a table owned by this call, so the placeholder
 * can be restored exactly and nothing leaks between parses.
 */
function maskOperatorPhrases(text) {
  const table = [];
  let masked = text;

  // The lists are hidden first: they contain the operator phrases, so
  // masking those first would leave nothing for the list pass to find.
  masked = maskLists(masked, table);

  OPERATOR_PHRASES.forEach((pattern, index) => {
    // The global flag matters: a rule may hold more than one operator
    // phrase ("... 50000 Taka or more or ... 1 or more ..."), and every one
    // of them must be hidden before the clause is split.
    const global = new RegExp(pattern.source, `${pattern.flags}g`);
    masked = masked.replace(global, (match) => {
      const id = table.length;
      table.push(match);
      // The placeholder holds no word characters, so a separator scan can
      // never mistake it for a separator.
      return `\x00${index}.${id}\x01`;
    });
  });
  return { masked, table };
}

/**
 * Hide the list that follows a list operator.
 *
 * "is one of NPSB, BEFTN" and "contains any of these, ignoring case: bonus,
 * cash" name a list of values. The commas and the words inside that list
 * belong to the list, not to the clause around it, so the whole list is
 * hidden as one unit before the clause is split. Otherwise the clause
 * splitter cuts the list apart and each half becomes its own condition.
 *
 * The operator itself is masked separately, so the list is found by looking
 * at the raw text before the operator phrases were replaced.
 */
function maskLists(masked, table) {
  // The list operators, in the order they appear in OPERATOR_PHRASES.
  const LIST_OPERATOR_PATTERN =
    /\b(?:is\s+one\s+of|is\s+none\s+of|contains\s+any\s+of\s+these)\b/gi;

  const out = [];
  let index = 0;

  LIST_OPERATOR_PATTERN.lastIndex = 0;
  let match = LIST_OPERATOR_PATTERN.exec(masked);

  while (match !== null) {
    out.push(masked.slice(index, match.index));

    const tail = masked.slice(match.index + match[0].length);
    const listLength = listLengthOf(tail);

    // The operator and its list become one table entry.
    const id = table.length;
    table.push(masked.slice(match.index, match.index + match[0].length + listLength));
    out.push(`\x009.${id}\x01`);

    index = match.index + match[0].length + listLength;
    match = LIST_OPERATOR_PATTERN.exec(masked);
  }

  out.push(masked.slice(index));
  return out.join('');
}

/**
 * The length of the list that starts at the head of the text.
 *
 * The list ends at the next separator that ends the clause, or at the end of
 * the text. A quoted string is one value, so a comma inside quotes does not
 * end the list.
 */
function listLengthOf(text) {
  let depth = 0;
  let inQuotes = false;

  for (let index = 0; index < text.length; index += 1) {
    const char = text[index];

    if (char === '"') {
      inQuotes = !inQuotes;
      continue;
    }

    if (inQuotes) continue;

    if (char === '(') {
      depth += 1;
      continue;
    }
    if (char === ')') {
      depth -= 1;
      continue;
    }

    if (depth === 0) {
      // " and " / " or " end the list.
      if (text.startsWith(' and ', index) || text.startsWith(' or ', index)) return index;
      // A comma followed by a space separates two list values.
      if (char === ',' && /\s/.test(text[index + 1] ?? '')) {
        // The list continues when another value follows.
        const rest = text.slice(index + 1).trim();
        if (rest.length > 0 && !/^(and|or)\b/i.test(rest)) continue;
        return index;
      }
    }
  }

  return text.length;
}

function unmask(text, table) {
  return text.replace(/\x00(\d+)\.(\d+)\x01/g, (whole, _index, id) => table[Number(id)] ?? whole);
}

/**
 * Split masked text on separators that are outside parentheses and quotes.
 */
function splitMasked(masked, separators) {
  const parts = [];
  let depth = 0;
  let inQuotes = false;
  let current = [];
  let index = 0;

  while (index < masked.length) {
    const char = masked[index];

    if (char === '"') {
      inQuotes = !inQuotes;
      current.push(char);
      index += 1;
      continue;
    }

    if (char === '(' && !inQuotes) {
      depth += 1;
      current.push(char);
      index += 1;
      continue;
    }

    if (char === ')' && !inQuotes) {
      depth -= 1;
      current.push(char);
      index += 1;
      continue;
    }

    if (!inQuotes && depth === 0) {
      let matched = null;
      for (const separator of separators) {
        if (masked.startsWith(separator, index)) {
          matched = separator;
          break;
        }
      }
      if (matched !== null) {
        parts.push(current.join(''));
        current = [];
        index += matched.length;
        continue;
      }
    }

    current.push(char);
    index += 1;
  }

  parts.push(current.join(''));
  return parts.map((part) => part.trim()).filter((part) => part.length > 0);
}

/** Split on separators that are not inside parentheses or quotes. */
function splitTopLevel(text, separators) {
  const { masked, table } = maskOperatorPhrases(text);
  return splitMasked(masked, separators).map((part) => unmask(part, table).trim());
}

const stripTrailingConjunction = (text) =>
  text.replace(/\s*,?\s*\band\s*$/i, '').replace(/\s*,?\s*\bor\s*$/i, '').trim();

/**
 * Split a clause into its conjuncts at the top level.
 *
 * Returns [parts, kind] where kind is "all", "any" or null.
 *
 * The kind is decided by the FIRST top-level separator, so "A and B or C"
 * never happens by construction (§8.7 forbids it) and "A and B and C" is all.
 * Operator phrases are masked first so their internal "or" is not mistaken
 * for a separator.
 *
 * A comma is a separator too: the desk writes its condition lists as
 * "A, and B, and C", and each comma-separated item is one conjunct. A clause
 * that opens with "either" never reaches here, so its "or" stays internal.
 */
function splitConjunction(text) {
  const { masked, table } = maskOperatorPhrases(text);
  let depth = 0;
  let inQuotes = false;

  for (let index = 0; index < masked.length; index += 1) {
    const char = masked[index];
    if (char === '"') {
      inQuotes = !inQuotes;
    } else if (char === '(' && !inQuotes) {
      depth += 1;
    } else if (char === ')' && !inQuotes) {
      depth -= 1;
    } else if (!inQuotes && depth === 0) {
      if (masked.startsWith(' or ', index)) {
        return [splitMasked(masked, [' or ']).map((p) => unmask(p, table)), 'any'];
      }
      if (masked.startsWith(' and ', index) || masked.startsWith(', ', index)) {
        const parts = splitMasked(masked, [', ', ' and ']).map((p) => unmask(p, table));
        return [parts, 'all'];
      }
    }
  }

  return [[text.trim()], null];
}

/** Return [structure, remainder] when the text opens with a group marker. */
function detectGroup(text) {
  for (const [pattern, structure] of GROUP_MARKERS) {
    const match = pattern.exec(text);
    if (match) {
      const remainder = text.slice(match[0].length).trim().replace(/^:+\s*/, '').trim();
      return [structure, remainder];
    }
  }
  return [null, text];
}

/**
 * "on top of both of those" adds a condition to the ones already listed; it
 * opens no group of its own. The words carry no condition, so they are
 * dropped and whatever follows is parsed on its own.
 */
const CONTINUATION_PREFIX =
  /^on\s+top\s+of\s+(?:both\s+of\s+)?(?:those|both|them)\b[\s,]*:?/i;

/** True when the text opens with a continuation marker rather than a group. */
const isContinuation = (text) => CONTINUATION_PREFIX.test(text.trim());

/** Parse the children of a group whose marker has already been consumed. */
function parseGroup(text, structure, depth) {
  const lower = text.toLowerCase();

  if (structure === 'all' && lower.startsWith('both ')) {
    const parts = splitTopLevel(text.slice(5), [' and ']);
    return { all: parts.map((part) => parseClause(part, depth + 1)) };
  }
  if (structure === 'any' && lower.startsWith('either ')) {
    const parts = splitTopLevel(text.slice(7), [' or ']);
    return { any: parts.map((part) => parseClause(part, depth + 1)) };
  }

  // Colon list or spoken list: split on commas and conjunctions.
  //
  // The split does not cut on " or ": a part that opens with "either" carries
  // its own disjunction, and that marker is handled when the part is parsed.
  // A dangling "or" left by an Oxford comma ("a, b, or c") is rejoined with
  // the part before it.
  const parts = splitTopLevel(text, [', ', ' and ']);
  const items = [];
  for (const part of parts) {
    if (/^or\s+/i.test(part) && items.length > 0) {
      items[items.length - 1] = `${items[items.length - 1]} ${part}`;
      continue;
    }
    items.push(part);
  }

  if (items.length === 1) {
    // A single item in a group is just that item.
    return parseClause(items[0], depth + 1);
  }
  return { [structure]: items.map((part) => parseClause(part, depth + 1)) };
}

/** Parse one clause: a negation, a group, or a leaf. */
function parseClause(text, depth) {
  let normalised = normalise(text);
  if (!normalised) throw new ParseError('empty clause');
  if (depth > MAX_DEPTH) throw new ParseError('too deep');

  // A clause that arrives after a separator may still carry its separator,
  // as in "A, and either B or C". The connector belongs to the list, not to
  // the condition.
  normalised = normalised.replace(/^(?:and|or)\s+/i, '').trim();
  if (!normalised) throw new ParseError('empty clause');

  const negation = NEGATION.exec(normalised);
  if (negation) {
    const inner = parseClause(normalised.slice(negation[0].length), depth + 1);
    return { not: inner };
  }

  // "on top of both of those ..." continues the parent conjunction.
  if (isContinuation(normalised)) {
    const rest = normalised.replace(CONTINUATION_PREFIX, '').trim();
    if (!rest) throw new ParseError('empty clause');
    return parseClause(rest, depth + 1);
  }

  const [structure, remainder] = detectGroup(normalised);
  if (structure !== null) {
    return parseGroup(remainder, structure, depth);
  }

  // A leaf, possibly a conjunction of leaves.
  const [parts, kind] = splitConjunction(normalised);
  if (kind === 'all' && parts.length > 1) {
    return { all: parts.map((part) => parseClause(part, depth + 1)) };
  }
  if (kind === 'any' && parts.length > 1) {
    return { any: parts.map((part) => parseClause(part, depth + 1)) };
  }

  return parseLeaf(normalised);
}

// ---------------------------------------------------------------- leaves

/**
 * Locate the operator phrase and split the clause around it.
 *
 * Returns [operator, factPhrase, valuePhrase] or null.
 *
 * The operator must be the FIRST operator phrase in the clause: the fact
 * phrase may itself contain the word "is" ("the payee is new"). When the
 * operator phrase carries the number itself ("60 minutes ago or less"), the
 * number is moved out of the fact phrase and becomes the value.
 *
 * Matching prefers the EARLIEST operator, but a trailing-number form such as
 * "60 minutes ago or less" must beat the bare "is" that may sit earlier in the
 * clause, so the number form is tried first and wins on an equal start.
 */
function findOperator(text) {
  let best = null;

  for (const [op, pattern, numGroup] of OPERATOR_PATTERNS) {
    const match = pattern.exec(text);
    if (match === null) continue;

    if (best === null) {
      best = { op, match, numGroup };
      continue;
    }
    // A bare "is" is the weakest signal: it appears inside fact phrases
    // ("the payee is new"), so any other operator beats it wherever it sits.
    if (op === 'eq' && best.op !== 'eq') continue;
    if (best.op === 'eq' && op !== 'eq') {
      best = { op, match, numGroup };
      continue;
    }
    if (match.index < best.match.index) {
      best = { op, match, numGroup };
    } else if (match.index === best.match.index && numGroup !== null && best.numGroup === null) {
      best = { op, match, numGroup };
    }
  }

  if (best === null) return null;

  const { op, match, numGroup } = best;
  let factPhrase = text.slice(0, match.index).trim();
  let valuePhrase = text.slice(match.index + match[0].length).trim();

  // The trailing-number forms put the value inside the operator match.
  if (numGroup !== null) {
    const number = match[1];
    if (number !== undefined) {
      valuePhrase = number;
      // The fact phrase keeps only the words before the number. The unit may
      // be a compound such as "60 minutes ago", so the whole numeric span is
      // removed, not just the digits.
      factPhrase = factPhrase
        .replace(
          /\s*-?\d[\d,]*\s*(?:(?:taka|tk)\b)?\s*(?:(?:minutes?|min|hours?|hr)\s+ago\b|ago\b|minutes?\b|min\b|hours?\b|hr\b|taka\b)?\s*$/i,
          '',
        )
        .trim();
    }
  }

  // What follows the operator phrase. For "at least 1 outgoing payment ... in
  // the 10 minutes" this carries the rest of the feature description.
  const restPhrase = text.slice(match.index + match[0].length).trim();

  return [op, factPhrase, valuePhrase, restPhrase];
}

/** Parse "<fact phrase> <operator phrase> <value>". */
function parseLeaf(text) {
  const trimmed = normalise(text).replace(/[.,]+$/, '').trim();

  const found = findOperator(trimmed);
  if (found === null) {
    // No operator: a bare boolean fact, or an unrecognised phrase.
    return parseBareFact(trimmed);
  }

  const [op, factPhrase, valuePhrase, restPhrase] = found;
  if (!factPhrase && !restPhrase) throw new ParseError('no fact phrase');

  // "is one of" / "is none of" take their list from the value side.
  if (op === 'in' || op === 'not_in' || op === 'contains_any') {
    const values = parseList(valuePhrase);
    return { fact: resolveFactPhrase(factPhrase, restPhrase), op, value: values };
  }

  if (op === 'is_missing') {
    return { fact: resolveFactPhrase(factPhrase, restPhrase), op, value: null };
  }

  return {
    fact: resolveFactPhrase(factPhrase, restPhrase),
    op,
    value: parseValue(valuePhrase),
  };
}

/**
 * Resolve the fact of a clause.
 *
 * A feature phrase often wraps its operator around the description: "this
 * account already made at least 1 outgoing payment ... in the 10 minutes
 * before this one". The operator words are removed and the description that
 * remains is what names the feature. When that whole description does not
 * resolve, the text before the operator is tried on its own.
 */
function resolveFactPhrase(factPhrase, restPhrase) {
  const whole = [factPhrase, restPhrase].filter(Boolean).join(' ').trim();
  if (whole) {
    const resolved = resolveOrMissing(whole);
    if (!resolved.startsWith(MISSING_PREFIX)) return resolved;
  }
  return resolveOrMissing(factPhrase);
}

/** A clause with no operator phrase: a boolean fact or a missing fact. */
function parseBareFact(text) {
  const boolean = BARE_BOOLEAN.exec(text);
  if (boolean) {
    const factPhrase = text.slice(0, boolean.index).trim();
    const word = boolean[2].toLowerCase();
    const keyword = resolveOrMissing(factPhrase);

    if (word === 'new') {
      // "the payee is new" is counterparty.is_new; resolveFact handles the
      // longer phrases, so trust the resolved keyword here.
      return { fact: keyword, op: 'eq', value: true };
    }
    if (word === 'unknown' || word === 'missing') {
      return { fact: keyword, op: 'is_missing', value: null };
    }
    if (word === 'fraudulent' || word === 'fraudster' || word === 'known fraudster') {
      return { fact: keyword, op: 'eq', value: true };
    }
  }

  // A boolean-valued built-in fact can be stated as a bare predicate: "it's a
  // transfer to a payee this customer has never paid before" means
  // counterparty.is_new, with no operator to read.
  const keyword = resolveOrMissing(text);
  if (BOOLEAN_FACTS.has(keyword)) {
    return { fact: keyword, op: 'eq', value: true };
  }

  // No operator and not a bare boolean: read it as a missing fact.
  return { fact: keyword, op: 'eq', value: null };
}

/** Parse a list of values for in / not_in / contains_any. */
function parseList(text) {
  let body = text.trim();
  // "contains any of these, ignoring case: a, b, c"
  const colon = body.indexOf(':');
  if (colon !== -1) body = body.slice(colon + 1);
  body = body.replace(/\bignoring\s+case\b/gi, '');

  const parts = splitTopLevel(body, [',', ' and ', ' or ']);
  const values = [];
  for (const part of parts) {
    const cleaned = stripTrailingConjunction(part);
    if (!cleaned) continue;
    values.push(parseValue(cleaned));
  }
  return values;
}

/**
 * Parse a single value: typed number, typed string, quoted string, number,
 * enum word, or plain text.
 */
function parseValue(text) {
  let body = text.trim().replace(/,+$/, '').trim();
  if (!body) return null;

  const typedNumber = TYPED_NUMBER.exec(body);
  if (typedNumber) return parseNumber(typedNumber[1]);

  const typedString = TYPED_STRING.exec(body);
  if (typedString) return typedString[1];

  const quoted = QUOTED_VALUE.exec(body);
  if (quoted) return quoted[1];

  // A number may be followed by a unit word ("50000 Taka", "60 minutes").
  const number = NUMBER_VALUE.exec(body);
  if (number) {
    const rest = body.slice(number[0].length).trim();
    if (!rest || /^(?:taka|tk|minutes?|min|hours?|hr)\.?$/i.test(rest)) {
      return parseNumber(number[0]);
    }
  }

  const lowered = body.toLowerCase();
  if (lowered === 'true' || lowered === 'false') return lowered === 'true';

  if (SEGMENT_ALIASES[lowered] !== undefined) return SEGMENT_ALIASES[lowered];
  if (AGE_BAND_ALIASES[lowered] !== undefined) return AGE_BAND_ALIASES[lowered];
  if (RAIL_ALIASES[lowered] !== undefined) return RAIL_ALIASES[lowered];
  if (ENTRY_MODE_ALIASES[lowered] !== undefined) return ENTRY_MODE_ALIASES[lowered];

  // "sent by RTGS" and friends.
  for (const [alias, value] of Object.entries(RAIL_ALIASES)) {
    if (lowered.endsWith(`by ${alias}`) || lowered.endsWith(`over ${alias}`)) return value;
  }

  // Free text such as an open-string country or a merchant category.
  return body;
}

/** Parse a condition phrase into a condition tree. */
export function parseCondition(text) {
  const normalised = normalise(text);
  if (!normalised) throw new ParseError('empty condition');
  return parseClause(normalised, 0);
}
