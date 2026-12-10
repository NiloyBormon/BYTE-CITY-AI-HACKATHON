/**
 * Open holds and the analysts' hourly capacity.
 *
 * §7.3:
 *   - Analysts take at most hold_capacity_per_hour holds in each hour, by the
 *     Dhaka clock, in which the held events happened.
 *   - Only final HOLDs use capacity. A HOLD turned into APPROVE at step 5 does
 *     not.
 *   - Capacity never comes back during that hour, not even when an analyst
 *     resolves a hold.
 *
 * §13.7 fixes the bucket key as the Dhaka (date, hour) of the event ts.
 */

import { dhakaDate, dhakaHour } from '../features/builtinFacts.js';
import { HOLD_BUCKET_KEY, HOLD_CAPACITY_PER_HOUR } from '../config.js';

/** The capacity bucket a held event belongs to. */
export const holdBucketKey = (ts) => {
  const date = dhakaDate(ts);
  const hour = dhakaHour(ts);
  if (date === null || hour === null) return null;
  if (HOLD_BUCKET_KEY === 'dhaka_date') return date;
  if (HOLD_BUCKET_KEY === 'dhaka_hour') return String(hour);
  return `${date}#${hour}`;
};

export class HoldManager {
  constructor(capacityPerHour = HOLD_CAPACITY_PER_HOUR) {
    this.capacityPerHour = capacityPerHour;
    /** @type {Map<string, number>} bucket key -> holds taken */
    this.used = new Map();
    /** @type {Map<number, object>} session seq -> the open hold */
    this.openHolds = new Map();
  }

  /** Set the capacity from a session's config. */
  setCapacity(capacityPerHour) {
    if (Number.isInteger(capacityPerHour) && capacityPerHour >= 0) {
      this.capacityPerHour = capacityPerHour;
    }
  }

  /**
   * Is there capacity left in this event's hour?
   *
   * §7.3: capacity never comes back during the hour, so a released hold does
   * not free a slot.
   */
  hasCapacity(ts) {
    const key = holdBucketKey(ts);
    if (key === null) return true;
    const used = this.used.get(key) ?? 0;
    return used < this.capacityPerHour;
  }

  /** Take one slot of capacity for a final hold. */
  consume(ts) {
    const key = holdBucketKey(ts);
    if (key === null) return;
    this.used.set(key, (this.used.get(key) ?? 0) + 1);
  }

  /** Record an open hold so an analyst verdict can find it. */
  open(seq, hold) {
    this.openHolds.set(seq, hold);
  }

  /** The open hold for a seq, or undefined. */
  get(seq) {
    return this.openHolds.get(seq);
  }

  /** Close a hold. It never frees capacity. */
  close(seq) {
    return this.openHolds.delete(seq);
  }

  /** Is a hold still open for this seq? */
  isOpen(seq) {
    return this.openHolds.has(seq);
  }
}
