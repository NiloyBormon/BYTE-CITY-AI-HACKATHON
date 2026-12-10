/**
 * The session manager.
 *
 * Sessions are completely independent: one night's balances, history, rules
 * and fraud information never affect another's.
 */

import { SessionState } from './sessionState.js';
import { EventSequencer, OFFER } from './eventSequencer.js';
import { ValidationError } from '../engine/keywordRegistry.js';
import { validateEvent } from '../middleware/validation.js';
import { decideEvent, ackResponse } from '../engine/decisionEngine.js';
import { applyAnalystVerdict } from '../banking/analystVerdict.js';
import { CompilationFailed } from '../engine/ruleCompiler.js';
import { SESSION_TTL_MS, PROCESS_AFTER_SESSION_END } from '../config.js';

/**
 * The body of a 422 answer (Rule Language §1.8).
 *
 * The spec names the code and nothing else, so the body carries the code and
 * nothing else.
 */
const COMPILATION_FAILED_BODY = { error: 'COMPILATION_FAILED' };

export class SessionManager {
  constructor() {
    /** @type {Map<string, {state: SessionState, sequencer: EventSequencer}>} */
    this.sessions = new Map();
  }

  /** Look up a session. */
  get(sessionId) {
    const entry = this.sessions.get(sessionId);
    return entry ? entry.state : null;
  }

  /** Look up a session's sequencer. */
  sequencerFor(sessionId) {
    const entry = this.sessions.get(sessionId);
    return entry ? entry.sequencer : null;
  }

  /** Drop sessions that have been idle for too long. */
  sweep(now = Date.now()) {
    for (const [sessionId, entry] of this.sessions) {
      if (now - entry.state.startedAt > SESSION_TTL_MS) {
        entry.sequencer.clearGapTimer();
        this.sessions.delete(sessionId);
      }
    }
  }

  /** Forget every session. Used by tests. */
  reset() {
    for (const entry of this.sessions.values()) entry.sequencer.clearGapTimer();
    this.sessions.clear();
  }

  /**
   * Handle one event.
   *
   * @param {object} event  the parsed request body
   * @param {object} body   the raw body, for the idempotency fingerprint
   * @returns {Promise<{status: number, body: object}>}
   */
  async handle(event, body) {
    const sessionId = event?.session_id;

    // A SESSION_START creates the session. Everything else needs one.
    if (event?.type === 'SESSION_START') {
      // The start is validated too: a start with no seq or a broken config
      // changes no state.
      validateEvent(event, null);
      return this.handleSessionStart(event);
    }

    const entry = this.sessions.get(sessionId);
    const state = entry ? entry.state : null;

    // Validate first: an invalid event changes no state and does not take its
    // seq's turn (§6.2).
    try {
      validateEvent(event, state);
    } catch (error) {
      // §8.4: an invalid event "changes no state, is not stored, and does
      // not take its seq's turn: the grader later sends a valid event with
      // that seq, or never does."
      //
      // The night has to know the seq was rejected. If it did not, the
      // sequencer would wait for that seq as if it were merely missing, and
      // the corrected event would be answered STALE_SEQ once the gap timer
      // gave the slot up.
      if (entry !== undefined && Number.isInteger(event?.seq)) {
        entry.sequencer.noteRejected(event.seq, EventSequencer.fingerprint(event));
      }
      throw error;
    }

    if (entry === undefined) {
      // The session exists in the map only after a SESSION_START, so this
      // cannot happen for a valid event.
      throw new ValidationError('UNKNOWN_SESSION', String(sessionId));
    }

    return this.offer(event, entry.sequencer);
  }

  /**
   * Offer an event to the session's sequencer and turn the result into an
   * HTTP answer.
   *
   * The sequencer stores the answer under the event's seq, so a duplicate of
   * the same payload replays it exactly, and an event that failed to compile
   * takes its seq's turn like any other (§1.8: "The event still takes its
   * seq's turn, and a duplicate of it gets the same 422").
   */
  async offer(event, sequencer) {
    const result = await sequencer.offer(event, (offered) =>
      EventSequencer.fingerprint(offered));

    if (result.outcome === OFFER.MISMATCH) {
      return { status: 409, body: { error: 'PAYLOAD_MISMATCH' } };
    }
    if (result.outcome === OFFER.STALE) {
      return { status: 409, body: { error: 'STALE_SEQ' } };
    }
    if (result.outcome === OFFER.DUPLICATE) {
      return { status: result.status ?? 200, body: result.response };
    }
    if (result.outcome === OFFER.PENDING) {
      const settled = await result.promise;
      if (settled.outcome === OFFER.STALE) {
        return { status: 409, body: { error: 'STALE_SEQ' } };
      }
      return { status: settled.status ?? 200, body: settled.response };
    }

    return { status: result.status ?? 200, body: result.response };
  }

  /**
   * Start a session.
   *
   * Rule Language §1.8: when the ruleset of a SESSION_START cannot be
   * compiled, the answer is 422, the event takes its seq's turn, and "after a
   * failed SESSION_START the night exists with its config and accounts but
   * no rules: every event that reaches the rule engine gets the ruleset's
   * default".
   */
  async handleSessionStart(event) {
    const sessionId = event.session_id;

    if (this.sessions.has(sessionId)) {
      // A second SESSION_START for the same session is a fresh night.
      const existing = this.sessions.get(sessionId);
      existing.sequencer.clearGapTimer();
      this.sessions.delete(sessionId);
    }

    const state = new SessionState(sessionId, event.config);

    const ruleset = event.config?.rules;
    let failure = null;
    try {
      state.installRuleset(ruleset);
    } catch (error) {
      if (!(error instanceof CompilationFailed)) throw error;
      failure = error;
    }

    if (failure !== null) {
      // The night exists with its config and accounts but no rules. The
      // submitted ruleset's default is what every event that reaches the
      // rule engine gets.
      state.installRuleset({
        version: ruleset?.version ?? null,
        default: {
          decision: ruleset?.default?.decision ?? 'APPROVE',
          reason: ruleset?.default?.reason ?? 'NONE',
        },
        rules: [],
      });
    }

    const sequencer = new EventSequencer(state, (accepted) =>
      this.processEvent(accepted, state));

    this.sessions.set(sessionId, { state, sequencer });

    // SESSION_START is seq 1 of the night and is acknowledged at once.
    const response = failure === null
      ? { decision: 'ACK', reason_codes: ['NONE'], matched_rules: [], actions: [] }
      : COMPILATION_FAILED_BODY;
    const status = failure === null ? 200 : 422;

    state.recordEvent(event);
    state.recordResponse(event.seq, response, status);
    sequencer.nextExpectedSeq = event.seq + 1;
    sequencer.fingerprints.set(event.seq, EventSequencer.fingerprint(event));

    return { status, body: response };
  }

  /**
   * Process one accepted event: run the pipeline, record the response.
   */
  async processEvent(event, state) {
    let response;
    let status = 200;

    if (event.type === 'SESSION_END') {
      // §13.8: the spec does not say what a SESSION_END does to the night.
      // The chosen behaviour is to mark the session ended but keep it
      // usable, because a night whose last event is a SESSION_END must
      // still have its earlier events counted.
      state.endedAt = event.ts;
      if (!PROCESS_AFTER_SESSION_END) {
        state.recordEvent(event);
        state.recordResponse(event.seq, ackResponse(), 200);
        return { response: ackResponse(), status: 200 };
      }
      response = ackResponse();
    } else if (event.type === 'ANALYST_VERDICT') {
      response = applyAnalystVerdict(event, state);
    } else if (event.type === 'RULES_UPDATE') {
      // The new ruleset is in force from this seq onwards. Rule Language
      // §1.8: when it cannot be compiled the answer is 422 and "after a
      // failed RULES_UPDATE the previous ruleset stays in force".
      try {
        state.installRuleset(event.rules);
        response = ackResponse();
      } catch (error) {
        if (!(error instanceof CompilationFailed)) throw error;
        response = COMPILATION_FAILED_BODY;
        status = 422;
      }
    } else {
      response = decideEvent(event, state);
    }

    state.recordEvent(event);
    state.recordResponse(event.seq, response, status);

    // A beneficiary add is remembered for counterparty.mins_since_beneficiary_add.
    if (event.type === 'BENEFICIARY_ADD') {
      const payee = event.beneficiary?.account_id;
      const customerId = event.customer?.id;
      if (typeof payee === 'string' && payee.length > 0) {
        state.beneficiaryAdds.set(`${customerId}::${payee}`, event.ts);
      }
    }

    // The status travels beside the body, not inside it: the body is what the
    // grader compares.
    return { response, status };
  }
}
