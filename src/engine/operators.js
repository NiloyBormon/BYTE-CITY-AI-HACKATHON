/**
 * The §8.4 operators.
 *
 * The evaluator's semantics are fixed by §8.6:
 *
 *   - A missing or null fact is false for every operator except is_missing.
 *     That includes neq and not_in: "the payee is not equal to X" is false
 *     when the payee is unknown, not true.
 *   - Booleans are not numbers. True is not 1 and false is not 0.
 *   - No implicit coercion happens. A string "5" is not the number 5.
 *   - An empty "all" is true; an empty "any" is false.
 *   - contains_any compares Unicode NFC, lowercased.
 */

/** True when a fact value is present (not null and not undefined). */
export const isPresent = (value) => value !== null && value !== undefined;

/** True when the value is a number (not a boolean). */
export const isNumber = (value) => typeof value === 'number' && Number.isFinite(value);

/** True when the value is a string. */
export const isString = (value) => typeof value === 'string';

/** Unicode NFC normalisation, lowercased, for case-insensitive comparison. */
export const foldText = (value) => {
  if (!isString(value)) return null;
  return value.normalize('NFC').toLowerCase();
};

/**
 * Apply one operator.
 *
 * @param {*} value    the fact's value, possibly null/undefined
 * @param {string} op  the operator
 * @param {*} expected the value the leaf compares against
 * @returns {boolean}
 */
export function applyOperator(value, op, expected) {
  if (op === 'is_missing') {
    return !isPresent(value);
  }

  // A missing fact is false for every other operator.
  if (!isPresent(value)) return false;

  switch (op) {
    case 'eq':
      return strictEquals(value, expected);

    case 'neq':
      return !strictEquals(value, expected);

    case 'gt':
      return isNumber(value) && isNumber(expected) && value > expected;

    case 'gte':
      return isNumber(value) && isNumber(expected) && value >= expected;

    case 'lt':
      return isNumber(value) && isNumber(expected) && value < expected;

    case 'lte':
      return isNumber(value) && isNumber(expected) && value <= expected;

    case 'in':
      return Array.isArray(expected)
        && expected.some((candidate) => strictEquals(value, candidate));

    case 'not_in':
      return Array.isArray(expected)
        && !expected.some((candidate) => strictEquals(value, candidate));

    case 'contains_any':
      return containsAny(value, expected);

    default:
      // An operator the engine does not know cannot be satisfied.
      return false;
  }
}

/**
 * Equality with no coercion.
 *
 * Booleans never equal numbers, and strings never equal numbers.
 */
function strictEquals(value, expected) {
  if (isNumber(value) && isNumber(expected)) return value === expected;
  if (typeof value === 'boolean' && typeof expected === 'boolean') return value === expected;
  if (isString(value) && isString(expected)) return value === expected;
  if (value === null && expected === null) return true;
  return false;
}

/**
 * contains_any: the value contains one of the listed strings, ignoring case.
 *
 * The comparison uses Unicode NFC and lowercases both sides. A non-string
 * value never contains anything.
 */
function containsAny(value, expected) {
  if (!isString(value)) return false;
  if (!Array.isArray(expected)) return false;
  const haystack = foldText(value);
  return expected.some((candidate) => {
    const needle = foldText(candidate);
    if (needle === null) return false;
    return haystack.includes(needle);
  });
}

/** Every operator the engine knows. */
export const OPERATORS = [
  'eq', 'neq', 'gt', 'gte', 'lt', 'lte', 'in', 'not_in', 'contains_any', 'is_missing',
];
