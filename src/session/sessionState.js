/**
 * One session's state.
 *
 * A session is one simulated night: a set of accounts, a ruleset, the history
 * of events seen so far, the decisions made, and the analyst verdicts. Two
 * sessions never share anything (§11: "one night's state must never leak
 * into another").
 */

import { Ledger } from '../banking/ledger.js';
import { HoldManager } from '../banking/holdManager.js';
import { compileRulesetCached } from '../engine/ruleCompiler.js';
import { HOLD_CAPACITY_PER_HOUR } from '../config.js';

export class SessionState {
  /**
   * @param {string} sessionId
   * @param {object} config  the SESSION_START config (§5.6)
   */
  constructor(sessionId, config) {
    this.sessionId = sessionId;
    this.config = config ?? {};

    this.ledger = new Ledger(this.config.accounts ?? []);
    this.holds = new HoldManager(
      this.config.hold_capacity_per_hour ?? HOLD_CAPACITY_PER_HOUR);

    /** The compiled ruleset in force. Replaced by a RULES_UPDATE. */
    this.compiled = null;
    /** The raw ruleset as the grader sent it, for logging. */
    this.rawRuleset = null;

    /** @type {object[]} every event accepted, in processing order */
    this.history = [];
    /** @type {Map<number, object>} seq -> the event stored for that seq */
    this.eventsBySeq = new Map();
    /** @type {Map<number, object>} seq -> the response returned for that seq */
    this.responsesBySeq = new Map();
    /** @type {Map<number, number>} seq -> the HTTP status returned for that seq */
    this.statusesBySeq = new Map();

    /** The seq the night expects next. */
    this.nextSeq = null;
    /** The highest seq seen so far. */
    this.highestSeq = null;

    /** @type {Set<string>} payee account ids analysts marked as fraudsters */
    this.fraudsters = new Set();
    /** @type {Map<string, string>} payee account id -> ts of the last add */
    this.beneficiaryAdds = new Map();

    this.startedAt = Date.now();
    this.endedAt = null;
  }

  /**
   * Compile the ruleset from the config and put it in force.
   *
   * The ruleset is only recorded once it has compiled. A ruleset that fails
   * to compile leaves the session with whatever it had before.
   */
  installRuleset(ruleset) {
    const compiled = compileRulesetCached(ruleset);
    this.rawRuleset = ruleset;
    this.compiled = compiled;
    return compiled;
  }

  /** The events processed so far, oldest first. */
  processedEvents() {
    return this.history;
  }

  /** The response stored for a seq, or undefined. */
  responseFor(seq) {
    return this.responsesBySeq.get(seq);
  }

  /** The HTTP status stored for a seq, or undefined. */
  statusFor(seq) {
    return this.statusesBySeq.get(seq);
  }

  /** The event stored for a seq, or undefined. */
  eventFor(seq) {
    return this.eventsBySeq.get(seq);
  }

  /** Record an accepted event. */
  recordEvent(event) {
    this.history.push(event);
    this.eventsBySeq.set(event.seq, event);
  }

  /** Record the response for a seq. */
  recordResponse(seq, response, status = 200) {
    this.responsesBySeq.set(seq, response);
    this.statusesBySeq.set(seq, status);
  }

  /** The balance of an account before the current event. */
  balanceOf(accountId) {
    return this.ledger.balance(accountId);
  }

  /** Is this session still open? */
  isOpen() {
    return this.endedAt === null;
  }
}
