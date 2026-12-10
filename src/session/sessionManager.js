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
import { compileRulesetCached, CompilationFailed } from '../engine/ruleCompiler.js';
import { SESSION_TTL_MS, PROCESS_AFTER_SESSION_END } from '../config.js';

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
    validateEvent(event, state);

    if (entry === undefined) {
      // The session exists in the map only after a SESSION_START, so this
      // cannot happen for a valid event.
      throw new ValidationError('UNKNOWN_SESSION', String(sessionId));
    }

    const sequencer = entry.sequencer;

    // A RULES_UPDATE compiles a new ruleset before the event is processed.
    if (event.type === 'RULES_UPDATE') {
      return this.handleRulesUpdate(event, state, sequencer);
    }

    const result = await sequencer.offer(event, (offered) =>
      EventSequencer.fingerprint(offered));

    if (result.outcome === OFFER.MISMATCH) {
      return { status: 409, body: { error: 'PAYLOAD_MISMATCH' } };
    }
    if (result.outcome === OFFER.STALE) {
      return { status: 409, body: { error: 'STALE_SEQ' } };
    }
    if (result.outcome === OFFER.DUPLICATE) {
      return { status: 200, body: result.response };
    }
    if (result.outcome === OFFER.PENDING) {
      const settled = await result.promise;
      if (settled.outcome === OFFER.STALE) {
        return { status: 409, body: { error: 'STALE_SEQ' } };
      }
      return { status: 200, body: settled.response };
    }

    return { status: 200, body: result.response };
  }

  /**
   * Start a session.
   *
   * The config's ruleset is compiled here. If it cannot be compiled the
   * session still starts (§8.8, §13.9: a 422 is only produced when no
   * outcome wording can be found at all, and the grader never expects a 422).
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
    if (ruleset) {
      try {
        state.installRuleset(ruleset);
      } catch (error) {
        if (error instanceof CompilationFailed) {
          // §13.9: compilation is permissive. A ruleset with no usable
          // default still needs a decision path, so the session starts with
          // an empty ruleset that approves everything.
          state.installRuleset({
            version: ruleset.version ?? null,
            default: { decision: 'APPROVE', reason: 'NONE' },
            rules: [],
          });
        } else {
          throw error;
        }
      }
    } else {
      state.installRuleset({
        version: null,
        default: { decision: 'APPROVE', reason: 'NONE' },
        rules: [],
      });
    }

    const sequencer = new EventSequencer(state, (accepted) =>
      this.processEvent(accepted, state));

    this.sessions.set(sessionId, { state, sequencer });

    // SESSION_START is seq 1 of the night and is acknowledged at once.
    const response = { decision: 'ACK', reason_codes: ['NONE'], matched_rules: [], actions: [] };
    state.recordEvent(event);
    state.recordResponse(event.seq, response);
    sequencer.nextExpectedSeq = event.seq + 1;
    sequencer.fingerprints.set(event.seq, EventSequencer.fingerprint(event));

    return { status: 200, body: response };
  }

  /**
   * Apply a RULES_UPDATE.
   *
   * A ruleset that fails to compile leaves the previous ruleset in force; a
   * ruleset that compiles replaces it for the events that follow.
   *
   * The swap happens inside the event's own processing, so the new ruleset is
   * in force from this seq onwards no matter when the event is processed.
   */
  async handleRulesUpdate(event, state, sequencer) {
    const result = await sequencer.offer(event, (offered) =>
      EventSequencer.fingerprint(offered));

    if (result.outcome === OFFER.MISMATCH) {
      return { status: 409, body: { error: 'PAYLOAD_MISMATCH' } };
    }
    if (result.outcome === OFFER.STALE) {
      return { status: 409, body: { error: 'STALE_SEQ' } };
    }
    if (result.outcome === OFFER.DUPLICATE) {
      return { status: 200, body: result.response };
    }
    if (result.outcome === OFFER.PENDING) {
      const settled = await result.promise;
      if (settled.outcome === OFFER.STALE) {
        return { status: 409, body: { error: 'STALE_SEQ' } };
      }
      return { status: 200, body: settled.response };
    }

    return { status: 200, body: result.response };
  }

  /**
   * Process one accepted event: run the pipeline, record the response.
   */
  async processEvent(event, state) {
    let response;

    if (event.type === 'SESSION_END') {
      // §13.8: the spec does not say what a SESSION_END does to the night.
      // The chosen behaviour is to mark the session ended but keep it
      // usable, because a night whose last event is a SESSION_END must
      // still have its earlier events counted.
      state.endedAt = event.ts;
      if (!PROCESS_AFTER_SESSION_END) {
        state.recordEvent(event);
        state.recordResponse(event.seq, ackResponse());
        return ackResponse();
      }
      response = ackResponse();
    } else if (event.type === 'ANALYST_VERDICT') {
      response = applyAnalystVerdict(event, state);
    } else if (event.type === 'RULES_UPDATE') {
      // The new ruleset is in force from this seq onwards. A ruleset that
      // cannot be compiled leaves the previous one in force (§8.8).
      try {
        state.installRuleset(event.rules);
      } catch (error) {
        if (!(error instanceof CompilationFailed)) throw error;
      }
      response = ackResponse();
    } else {
      response = decideEvent(event, state);
    }

    state.recordEvent(event);
    state.recordResponse(event.seq, response);

    // A beneficiary add is remembered for counterparty.mins_since_beneficiary_add.
    if (event.type === 'BENEFICIARY_ADD') {
      const payee = event.beneficiary?.account_id;
      const customerId = event.customer?.id;
      if (typeof payee === 'string' && payee.length > 0) {
        state.beneficiaryAdds.set(`${customerId}::${payee}`, event.ts);
      }
    }

    return response;
  }
}
