/**
 * Per-session event sequencing.
 *
 * Events must be processed in sequence order, not arrival order. A session is
 * single-writer: its events are processed one at a time, in order, by a queue
 * that only the session's own worker touches. Different sessions run
 * independently and concurrently.
 *
 * The gap timer starts when an event is buffered because an earlier seq is
 * missing - not when the missing seq is merely expected. The grader sends
 * SESSION_START alone and waits for its ACK, so a timer started on expectation
 * would fire spuriously (§13.4).
 */

import { DEFAULT_GAP_TIMEOUT_MS, MAX_GAP_WAIT_MS, PAYLOAD_HASH_EXCLUDE } from '../config.js';
import { hashValue } from '../utils/canonicalJson.js';

/** The outcome of offering an event to the sequencer. */
export const OFFER = {
  PROCESSED: 'PROCESSED',   // the event was processed now
  PENDING: 'PENDING',       // the event is buffered, waiting for an earlier seq
  DUPLICATE: 'DUPLICATE',   // the same seq was already processed
  MISMATCH: 'MISMATCH',     // the same seq arrived with a different payload
  STALE: 'STALE',           // the seq was already skipped
  REJECTED: 'REJECTED',     // the same seq was already rejected by validation
};

/**
 * The body of a 400 answer (§8.4).
 *
 * The rejection is answered by the caller, which knows the code; the
 * sequencer only needs a body to replay for a repeated broken event.
 */
const REJECTED_BODY = { error: 'INVALID_FIELD' };

export class EventSequencer {
  /**
   * @param {object} session  the SessionState
   * @param {Function} process (event) => response, the pipeline
   */
  constructor(session, process) {
    this.session = session;
    this.process = process;

    /** @type {Map<number, {event: object, fingerprint: string, resolve: Function, reject: Function}>} */
    this.pending = new Map();
    /** @type {Set<number>} seqs skipped by a gap timeout */
    this.skipped = new Set();
    /** @type {Set<number>} seqs that were rejected by validation (§8.4) */
    this.rejected = new Set();
    /** @type {Map<number, string>} seq -> payload fingerprint of a processed event */
    this.fingerprints = new Map();

    /** The seq the night expects next. */
    this.nextExpectedSeq = null;
    /** The seq the gap timer is waiting for. */
    this.gapSeq = null;
    /** The gap timer handle. */
    this.gapTimer = null;
    /** The queue of work this session's worker is draining. */
    this.queue = [];
    /** True while the worker is running. */
    this.draining = false;
  }

  /** The gap timeout this session uses. */
  get gapTimeoutMs() {
    const configured = this.session.config?.gap_timeout_ms;
    return Number.isInteger(configured) && configured >= 0
      ? configured
      : DEFAULT_GAP_TIMEOUT_MS;
  }

  /**
   * Offer an event to the sequencer.
   *
   * @param {object} event
   * @param {Function} fingerprintOf (event) => string
   * @returns {Promise<object>} resolves with {outcome, response}
   */
  async offer(event, fingerprintOf) {
    const seq = event.seq;
    const fingerprint = fingerprintOf(event);

    // A seq that was skipped by a gap timeout can never come back.
    if (this.skipped.has(seq)) {
      return { outcome: OFFER.STALE, error: 'STALE_SEQ' };
    }

    // Already processed: the same payload replays the stored response.
    const known = this.fingerprints.get(seq);
    if (known !== undefined) {
      if (known !== fingerprint) {
        // §8.4: a rejected seq is not stored, so the grader may still send a
        // corrected event with that seq. That is not a payload mismatch: the
        // night never answered that seq. The corrected event is processed
        // like any other.
        if (this.rejected.has(seq)) {
          // The corrected event takes the slot. The fingerprint is replaced
          // when the worker records the answer, so a second copy of the
          // corrected event replays that answer.
          this.fingerprints.delete(seq);
          return this.buffer(event, seq, fingerprint);
        }
        return { outcome: OFFER.MISMATCH, error: 'PAYLOAD_MISMATCH' };
      }
      // The same broken event again: the same 400 it got the first time.
      if (this.rejected.has(seq)) {
        return { outcome: OFFER.REJECTED, status: 400, response: REJECTED_BODY };
      }
      return {
        outcome: OFFER.DUPLICATE,
        response: this.session.responseFor(seq),
        status: this.session.statusFor(seq),
      };
    }

    // Already pending: the second request waits on the first one's result.
    const buffered = this.pending.get(seq);
    if (buffered !== undefined) {
      if (buffered.fingerprint !== fingerprint) {
        return { outcome: OFFER.MISMATCH, error: 'PAYLOAD_MISMATCH' };
      }
      return { outcome: OFFER.PENDING, promise: buffered.promise };
    }

    // A new event. Buffer it and let the worker drain what it can.
    return this.buffer(event, seq, fingerprint);
  }

  /**
   * Buffer an event for the worker to process in sequence order.
   *
   * @returns {Promise<object>} resolves with {outcome, promise}
   */
  buffer(event, seq, fingerprint) {
    let resolvePending;
    let rejectPending;
    const promise = new Promise((resolve, reject) => {
      resolvePending = resolve;
      rejectPending = reject;
    });
    // The caller of a duplicate awaits this promise; the original request
    // resolves it. Nothing else may settle it.
    promise.catch(() => {});

    this.pending.set(seq, {
      event,
      fingerprint,
      promise,
      resolve: resolvePending,
      reject: rejectPending,
    });

    this.queue.push(seq);
    this.startWorker();

    // If an earlier seq is missing, this event waits for the gap timer.
    if (this.nextExpectedSeq !== null && seq > this.nextExpectedSeq) {
      this.startGapTimer();
    }

    return { outcome: OFFER.PENDING, promise };
  }

  /** Start the worker if it is not already running. */
  startWorker() {
    if (this.draining) return;
    this.draining = true;
    // The worker yields to the event loop between events so other sessions
    // and other requests of this session keep flowing.
    queueMicrotask(() => {
      this.drain();
    });
  }

  /**
   * Note that a seq was rejected before it ever reached the pipeline.
   *
   * §8.4: "An invalid event (400) changes no state, is not stored, and does
   * not take its seq's turn: the grader later sends a valid event with that
   * seq, or never does."
   *
   * A rejected seq is therefore neither processed nor missing. The sequencer
   * must not wait for it - that would park the next event behind the gap
   * timeout - and it must not skip it - that would make the corrected event
   * stale (§6.2 STALE_SEQ). It is simply a seq the night has moved past,
   * which is a slot the corrected event may still fill.
   *
   * The rejected payload's fingerprint is remembered so that a repeat of the
   * same broken event is answered with the same 400 rather than being
   * mistaken for the corrected one.
   */
  noteRejected(seq, fingerprint) {
    if (this.fingerprints.has(seq)) return;
    this.fingerprints.set(seq, fingerprint);
    this.rejected.add(seq);

    // The night moves past the rejected seq, so the next event does not have
    // to wait for it.
    if (this.nextExpectedSeq !== null && seq === this.nextExpectedSeq) {
      this.nextExpectedSeq = seq + 1;
      this.startWorker();
    }
  }

  /** Process buffered events in sequence order. */
  async drain() {
    // True when the worker parked waiting for a missing seq. The gap timer,
    // not the worker, is what restarts it in that case.
    let parked = false;
    try {
      while (this.queue.length > 0) {
        // The queue is in arrival order, not seq order: seq 4 can arrive
        // before seq 3. The worker always looks for the seq it expects, so
        // filling a gap lets the buffered later events run on in order.
        const expected = this.nextExpectedSeq;
        let position = expected === null
          ? 0
          : this.queue.indexOf(expected);

        // A corrected event for a seq that was rejected arrives after the
        // night has moved past that seq. §8.4 says the grader "later sends a
        // valid event with that seq", so the corrected event is processed
        // rather than answered STALE_SEQ.
        if (position === -1) {
          position = this.queue.findIndex((seq) => this.rejected.has(seq));
        }

        if (position === -1) {
          // The expected seq has not arrived. Everything queued is either
          // later than the gap or stale; the gap timer will restart us.
          if (expected !== null) this.startGapTimer();
          parked = true;
          return;
        }

        const seq = this.queue.splice(position, 1)[0];

        const entry = this.pending.get(seq);
        if (entry === undefined) continue;

        // A seq below the expected one has already been dealt with.
        if (expected !== null && seq < expected && !this.rejected.has(seq)) {
          this.pending.delete(seq);
          entry.resolve({ outcome: OFFER.STALE, error: 'STALE_SEQ' });
          continue;
        }

        this.pending.delete(seq);
        this.rejected.delete(seq);
        // A corrected event for an already-moved-past seq does not move the
        // night backwards: the seq it fills was already accounted for.
        if (expected === null || seq >= expected) {
          this.nextExpectedSeq = seq + 1;
        }

        // The gap has been filled: the timer for it is no longer needed.
        if (this.gapSeq !== null && this.gapSeq < seq) this.clearGapTimer();

        let processed;
        try {
          processed = await this.process(entry.event);
        } catch (error) {
          entry.reject(error);
          continue;
        }

        // The pipeline answers with the body and the status beside it, so a
        // 422 is stored under the seq like any other answer and a duplicate
        // replays it.
        const { response, status } = processed;

        this.fingerprints.set(seq, entry.fingerprint);
        entry.resolve({ outcome: OFFER.PROCESSED, response, status });
      }
    } finally {
      this.draining = false;
      if (!parked && this.queue.length > 0) this.startWorker();
    }
  }

  /**
   * Start the gap timer, if it is not already running for this seq.
   *
   * The timer is not restarted when another request arrives: the wait for a
   * missing seq starts once, when the first later event is buffered.
   */
  startGapTimer() {
    if (this.gapSeq !== null) return;
    if (this.nextExpectedSeq === null) return;

    const missing = this.nextExpectedSeq;
    this.gapSeq = missing;

    const timeout = Math.min(this.gapTimeoutMs, MAX_GAP_WAIT_MS);

    this.gapTimer = setTimeout(() => {
      this.gapTimer = null;
      this.gapSeq = null;

      // The seq never arrived: skip it and carry on.
      this.skipped.add(missing);
      this.nextExpectedSeq = missing + 1;

      // A late arrival of a skipped seq is stale.
      const late = this.pending.get(missing);
      if (late !== undefined) {
        this.pending.delete(missing);
        late.resolve({ outcome: OFFER.STALE, error: 'STALE_SEQ' });
      }

      this.startWorker();
    }, timeout);

    // The timer is deliberately not unref'd: it is the only thing that will
    // resolve a request that is waiting for a missing seq, so it has to keep
    // the event loop alive until it fires.
  }

  /** Stop the gap timer. */
  clearGapTimer() {
    if (this.gapTimer !== null) {
      clearTimeout(this.gapTimer);
      this.gapTimer = null;
    }
    this.gapSeq = null;
  }

  /** The fingerprint of an event, ignoring the fields the spec ignores. */
  static fingerprint(event, exclude = PAYLOAD_HASH_EXCLUDE) {
    const copy = {};
    for (const [key, value] of Object.entries(event)) {
      if (exclude.includes(key)) continue;
      copy[key] = value;
    }
    return hashValue(copy);
  }
}
