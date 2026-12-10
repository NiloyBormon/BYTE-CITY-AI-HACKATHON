/**
 * Analyst verdicts (§7.4).
 *
 * An ANALYST_VERDICT names an earlier event via ref_seq.
 *
 *   - If the stored decision for that event was HOLD and the hold is still
 *     open:
 *       FRAUD -> the reserved amount returns to the sender (released).
 *       LEGIT -> the reservation becomes a final debit (captured); on an
 *                 INTERNAL transfer, also credits the receiving account.
 *   - In every other case the verdict has no money effect.
 *   - A FRAUD verdict on a TRANSFER also marks its payee
 *     (counterparty.account_id) as a fraudster, whatever you decided about
 *     that transfer. From then on counterparty.confirmed_fraud is true for
 *     every transfer to that payee. A repeated verdict changes nothing more.
 *   - The verdict event itself is a non-money event, so it gets a plain ACK.
 */

import { ackResponse } from '../engine/decisionEngine.js';

/**
 * Apply an analyst verdict to the session.
 *
 * @param {object} event   the ANALYST_VERDICT event
 * @param {object} session
 * @returns {object} the response body (always a plain ACK)
 */
export function applyAnalystVerdict(event, session) {
  const refSeq = event.ref_seq;
  const verdict = event.verdict;

  const hold = session.holds.get(refSeq);
  const stored = session.responseFor(refSeq);

  // The hold must exist and still be open.
  const wasHold = stored !== undefined && stored.decision === 'HOLD';
  if (wasHold && hold !== undefined) {
    if (verdict === 'FRAUD') {
      // The reserved amount returns to the sender.
      session.ledger.release(hold.account_id, hold.amount, 'VERDICT_FRAUD');
    } else if (verdict === 'LEGIT') {
      // The reservation becomes a final debit.
      session.ledger.capture(hold.account_id, hold.amount, 'VERDICT_LEGIT');
      if (hold.internalPayee) {
        session.ledger.credit(hold.internalPayee, hold.amount, 'INTERNAL_TRANSFER');
      }
    }
    session.holds.close(refSeq);
  }

  // A FRAUD verdict on a TRANSFER marks the payee, whatever was decided.
  if (verdict === 'FRAUD') {
    const referenced = session.eventFor(refSeq);
    if (referenced && referenced.type === 'TRANSFER') {
      const payee = referenced.counterparty?.account_id;
      if (typeof payee === 'string' && payee.length > 0) {
        session.fraudsters.add(payee);
      }
    }
  }

  return ackResponse();
}
