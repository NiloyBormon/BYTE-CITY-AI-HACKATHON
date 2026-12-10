/**
 * Evaluate the §9.3 features against the night history.
 *
 * Each feature counts, sums, maxes or takes the last of the past events that
 * share the current event's key value and fall inside the feature's window.
 *
 * The window is [t - W, t] inclusive on both ends. "Cur?" says whether the
 * current event itself counts, if it qualifies.
 */

import { FEATURES, getPath } from './featureRegistry.js';

/** Minutes between two ISO timestamps, floored. */
export const minutesBetween = (fromTs, toTs) => {
  const from = Date.parse(fromTs);
  const to = Date.parse(toTs);
  if (!Number.isFinite(from) || !Number.isFinite(to)) return null;
  return Math.floor((to - from) / 60000);
};

/**
 * Does a past event share the current event's key value?
 *
 * A missing key on either side means the event does not qualify: §9.3 says a
 * feature whose key the current event lacks is missing.
 */
function sharesKey(spec, event, current, keyValue) {
  if (keyValue === undefined || keyValue === null) return false;
  const eventKey = getPath(event, spec.key);
  if (eventKey === undefined || eventKey === null) return false;
  return eventKey === keyValue;
}

/**
 * Compute one feature's value.
 *
 * @param {object} spec    the FeatureSpec
 * @param {object} current the event being decided
 * @param {object[]} history past events, oldest first
 * @returns {*} the feature's value, or null when the key is missing
 */
export function computeFeature(spec, current, history) {
  const keyValue = getPath(current, spec.key);
  if (keyValue === undefined || keyValue === null) {
    // §9.3: "if the current event lacks the key ... the feature is missing".
    return null;
  }

  const currentTs = Date.parse(current.ts);
  const windowStart = spec.window === null
    ? null
    : currentTs - spec.window * 60000;

  const candidates = [];
  for (const event of history) {
    if (!spec.types.includes(event.type)) continue;
    if (!sharesKey(spec, event, current, keyValue)) continue;

    const eventTs = Date.parse(event.ts);
    if (!Number.isFinite(eventTs)) continue;

    if (windowStart !== null) {
      if (eventTs < windowStart || eventTs > currentTs) continue;
    } else {
      // No window: the whole night, but never a future event.
      if (eventTs > currentTs) continue;
    }

    if (spec.filter && !spec.filter(event)) continue;

    candidates.push(event);
  }

  if (spec.cur) {
    const currentQualifies =
      spec.types.includes(current.type) &&
      sharesKey(spec, current, current, keyValue) &&
      (!spec.filter || spec.filter(current));
    if (currentQualifies) candidates.push(current);
  }

  return aggregate(spec, candidates, current);
}

/** Apply the feature's kind to the qualifying events. */
function aggregate(spec, events, current) {
  switch (spec.kind) {
    case 'count':
      return events.length;

    case 'sum': {
      let total = 0;
      for (const event of events) {
        const amount = getPath(event, spec.field);
        // "events without amount skipped" (§9.3, f.cust_amt_60m).
        if (!Number.isInteger(amount)) continue;
        total += amount;
      }
      return total;
    }

    case 'max': {
      let best = null;
      for (const event of events) {
        const amount = getPath(event, spec.field);
        if (!Number.isInteger(amount)) continue;
        if (best === null || amount > best) best = amount;
      }
      return best === null ? spec.empty : best;
    }

    case 'distinct': {
      // "Different values" features treat values of different types as
      // different, so a Set on the raw value is correct.
      const seen = new Set();
      for (const event of events) {
        const value = getPath(event, spec.distinctField);
        if (value === undefined || value === null) continue;
        seen.add(typeof value === 'object' ? JSON.stringify(value) : value);
      }
      return seen.size;
    }

    case 'last': {
      // The latest earlier qualifying event. If that event has no memo (or
      // method, or new_device_id) the result is missing: do not skip back to
      // an older event that has one.
      let latest = null;
      let latestTs = null;
      for (const event of events) {
        const eventTs = Date.parse(event.ts);
        if (latest === null || eventTs >= latestTs) {
          latest = event;
          latestTs = eventTs;
        }
      }
      if (latest === null) return spec.empty;
      const value = getPath(latest, spec.field);
      return value === undefined ? spec.empty : value;
    }

    case 'mins_since': {
      // Whole minutes (floor) since the latest qualifying event.
      let latestTs = null;
      for (const event of events) {
        const eventTs = Date.parse(event.ts);
        if (latestTs === null || eventTs > latestTs) latestTs = eventTs;
      }
      if (latestTs === null) return spec.empty;
      const currentTs = Date.parse(current.ts);
      return Math.floor((currentTs - latestTs) / 60000);
    }

    default:
      return spec.empty;
  }
}

/**
 * Compute every feature in the registry for one event.
 *
 * @returns {Map<string, *>} feature name -> value
 */
export function computeAllFeatures(current, history) {
  const values = new Map();
  for (const spec of FEATURES.values()) {
    values.set(spec.name, computeFeature(spec, current, history));
  }
  return values;
}

/**
 * Compute only the named features.
 *
 * @param {string[]} names
 */
export function computeNamedFeatures(names, current, history) {
  const values = new Map();
  for (const name of names) {
    const spec = FEATURES.get(name);
    if (!spec) {
      values.set(name, null);
      continue;
    }
    values.set(name, computeFeature(spec, current, history));
  }
  return values;
}
