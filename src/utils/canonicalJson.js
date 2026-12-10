/**
 * Canonical JSON: a stable string form of a value.
 *
 * Object keys are sorted, so two payloads that differ only in property order
 * produce the same string. The idempotency check (§6.2 PAYLOAD_MISMATCH) uses
 * this, so a legitimate duplicate never looks like a conflicting one.
 */

const canonicalise = (value) => {
  if (value === null || typeof value !== 'object') {
    return JSON.stringify(value);
  }
  if (Array.isArray(value)) {
    return `[${value.map(canonicalise).join(',')}]`;
  }
  const keys = Object.keys(value).sort();
  const parts = [];
  for (const key of keys) {
    const entry = value[key];
    if (entry === undefined) continue;
    parts.push(`${JSON.stringify(key)}:${canonicalise(entry)}`);
  }
  return `{${parts.join(',')}}`;
};

/** Canonical JSON string for a value. */
export const canonicalJson = canonicalise;

/** A short, stable hash of a value, used as a cache key. */
export const hashValue = (value) => {
  const text = canonicalise(value);
  // FNV-1a, 64-bit as two 32-bit halves. Fast and dependency-free; this is a
  // cache key, not a security boundary.
  let h1 = 0x811c9dc5;
  let h2 = 0x01000193;
  for (let i = 0; i < text.length; i += 1) {
    const code = text.charCodeAt(i);
    h1 ^= code;
    h1 = Math.imul(h1, 0x01000193) >>> 0;
    h2 = (h2 + code) >>> 0;
    h2 = Math.imul(h2, 0x85ebca6b) >>> 0;
  }
  return `${h1.toString(16).padStart(8, '0')}${h2.toString(16).padStart(8, '0')}`;
};
