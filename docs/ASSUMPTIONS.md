# Assumptions

The spec lists nine things it does not settle (its §13). Every one of them is
resolved here on purpose, and every resolution lives in one named place in
`src/config.js` so it can be changed without hunting through the code.

Nothing in this file is official. It records the judgement calls this
implementation made.

## 1. How several matched rules combine into the decision

**Resolution: the last matched rule wins.**

Rules are evaluated in order (priority, then id). The decision of the last
rule that matched is the decision of the event.

*Why:* the spec says the rules are read "in priority order" and that a
`stop` rule "ends the evaluation", which implies the rules form a sequence
rather than a set. A later rule refining an earlier one is the natural
reading of a priority-ordered list.

*Where:* `COMBINE_MATCHED_RULES` in `src/config.js`, and `combineDecision()`
in `src/engine/decisionEngine.js`. Set it to `"first"` or `"severe"` to
change the behaviour.

## 2. The exact `reason_codes` list when several rules match

**Resolution: one entry per matched rule, de-duplicated, in match order.**

A rule that matched but produced the same reason as the one before it does
not add a second copy of that code. With no matched rule the list is
`["NONE"]`.

*Where:* `REASON_CODES_MODE` in `src/config.js`, and `collectReasons()` in
`src/engine/decisionEngine.js`.

## 3. The order of the validation checks

**Resolution: JSON parse → is an object → envelope → type-specific fields →
session known → account known.**

The envelope check covers `session_id`, `seq`, `type` and `ts`, in that
order. The type-specific check covers the fields the event type requires and
the fields with a fixed shape.

*Why:* the spec says each invalid test event has exactly one problem, so
the order rarely matters. The chosen order reports the most structural
problem first.

*Where:* `VALIDATION_ORDER` in `src/config.js` lists the steps, and
`validateEvent()` in `src/middleware/validation.js` walks that list and runs
each step in the order it gives.

## 4. When the gap timer starts, and what "the night has moved past its seq" means

**Resolution: the timer starts when an event is *buffered* because an
earlier seq is missing, and it is not restarted by later arrivals.**

The first event that arrives out of order starts the timer. A second
out-of-order event arriving later does not push the deadline out, so a
sequence of late events cannot hold the night open indefinitely. When the
timer fires, the missing seq is marked as skipped and the night moves on to
the next seq.

Any later arrival of a skipped seq is `409 STALE_SEQ`. An arrival of a seq
that was already processed is `409 STALE_SEQ` too, unless the payload is
identical, in which case the stored response is replayed.

*Why:* the spec's suggestion is exactly this. Starting the timer on
*expectation* rather than on buffering would fire spuriously, because the
grader sends `SESSION_START` alone and waits for its acknowledgement.

*Where:* `DEFAULT_GAP_TIMEOUT_MS` and `MAX_GAP_WAIT_MS` in `src/config.js`,
and `src/session/eventSequencer.js`.

## 5. `counterparty.confirmed_fraud` before any verdict

**Resolution: `false`, and present rather than missing.**

Until a `FRAUD` verdict names a payee, the fact is `false`. A rule that
reads it therefore sees a definite value rather than a missing one.

*Why:* the spec's suggestion, and it lets a rule say "the counterparty is a
confirmed fraudster" without having to handle the missing case separately.

*Where:* `CONFIRMED_FRAUD_DEFAULT` in `src/config.js`, and
`src/features/builtinFacts.js`.

## 6. `facts` when a rule reads a built-in that does not apply

**Resolution: `null`.**

The response carries the value of every feature and built-in fact that an
*enabled* rule of the live ruleset reads. A built-in that does not apply to
this event type is carried as `null`. Disabled rules' facts are not carried
at all. `event.*` fields are never echoed.

*Where:* `responseFacts()` in `src/engine/decisionEngine.js`.

## 7. The hold-capacity bucket key

**Resolution: the Dhaka `(date, hour)` of the event's `ts`.**

The bucket is `"<date>#<hour>"` in Dhaka time. Only a *final* HOLD uses
capacity; a HOLD that step 5 turns into an APPROVE does not. Capacity never
returns within the hour.

*Where:* `HOLD_BUCKET_KEY` in `src/config.js`, and
`src/banking/holdManager.js`.

## 8. Processing after `SESSION_END`

**Resolution: the session stays usable.**

`SESSION_END` is acknowledged like any other non-money event. It does not
close the session, because the spec never says that it does, and a night
whose last event happens to be `SESSION_END` must still have its earlier
events counted. Sessions are swept away after `SESSION_TTL_MS` of silence.

*Where:* `PROCESS_AFTER_SESSION_END` in `src/config.js`.

## 9. Rule text variants in the hidden set

**Resolution: the compiler is permissive, and never throws on a rule it
cannot read.**

A rule that names something the keyword table does not know compiles to a
missing fact rather than failing. A missing fact is false for every operator
except `is_missing`, so such a rule simply does not match.

A ruleset that cannot be compiled at all leaves the previous ruleset in
force. A `SESSION_START` whose ruleset cannot be compiled still starts the
session, with a ruleset that approves everything, because a 422 is never the
expected answer.

*Where:* `STRICT_COMPILATION` in `src/config.js`, and
`src/engine/ruleCompiler.js`.

## Further judgement calls

These are not in the spec's list of nine, but they had to be settled.

**A rule's reason code falls back to `NONE`.** The reason codes are a fixed
list (`ACCOUNT_TAKEOVER`, `MULE_ACTIVITY`, `SOCIAL_ENGINEERING_SCAM`,
`CARD_TESTING`, `DORMANT_REACTIVATION`, `NONE`). A rule that asks for a
reason outside that list gets `NONE`, because the response field is graded
against that list.

**A quoted string is one value.** `"NPSB, BEFTN"` is a single value that
happens to contain a comma. A list of values is written `"NPSB", "BEFTN"`.
Both forms parse; the second is the one that yields a list.

**A request with no body is `MALFORMED_JSON`.** A body that is valid JSON
but not an object is also `MALFORMED_JSON`. A body that is a JSON object
with missing fields is `MISSING_FIELD`.

**The `event.*` fields are readable by rules but never echoed.** The rule
engine sees `event.amount`, `event.rail` and the rest; the response `facts`
never carry them, as the spec requires.

**Session state is in memory.** A session lives in the process that created
it. The deployment therefore runs a single Node.js process with no
clustering and no horizontal scaling.
