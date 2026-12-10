# Implementation status

Where the implementation stands against the spec, and what is still missing.

## Test results

```
$ npm test
ℹ tests 206
ℹ suites 50
ℹ pass 206
ℹ fail 0
```

```
$ npm run check:compiler
PASS  R1-ATO-02
PASS  R2-ATO-02
PASS  R2-ATO-03

all compiler checks passed
```

```
$ npm run replay
PASS seq 1 (SESSION_START) -> ACK
PASS seq 2 (LOGIN) -> ACK
PASS seq 3 (LOGIN) -> ACK
PASS seq 4 (SIM_SWAP) -> ACK
PASS seq 5 (RULES_UPDATE) -> ACK
PASS seq 6 (TRANSFER) -> HOLD
PASS seq 7 (SESSION_END) -> ACK

all 7 deliveries match
```

```
$ node scripts/loadTest.js
requests     500 in 1215 ms (412 req/s)
statuses     200: 500
mean         120.53 ms
median       110.21 ms
p95          179.02 ms
p99          180.88 ms
slowest      181.68 ms
```

The suite covers the two official documents. `tests/deskConventions.test.js`
holds every wording convention of Rule Language §1.7 — the boundary words,
the list phrases, the grouping phrases, the enums, the typed values, the
outcome wording, and the reachability of every keyword of the §2 table by
its meaning. `tests/problemStatement.test.js` holds the pipeline of
Problem Statement §10.2, the hold capacity of §10.3, the verdicts of §10.4,
the freeze of §10.5, and the response schema.

## Scoring dimensions

| Dimension | Marks | Status |
| --- | --- | --- |
| Facts and features | 18 | Done. All 49 features of the §9.3 table, all 8 built-in facts. |
| Rule engine | 14 | Done. The English rule language compiles to the §8.2 AST and evaluates deterministically. |
| Concurrency | 12 | Done. One single-writer queue per session; sessions run in parallel. |
| Out-of-order | 12 | Done. Buffered by seq, restored in order, gap timer skips what never arrives. |
| Fraud consequences | 12 | Done. Freeze, hold capacity, analyst verdicts, fraudster marking. |
| Ledger | 10 | Done. Credit, debit, reserve, release, capture, freeze, `balance_after`. |
| Idempotency | 9 | Done. Keyed on `(session_id, seq)`, the whole response is cached, `received_at` excluded from the hash. |
| Validation | 7 | Done. All nine error codes of §6.2, in a deterministic order. |
| Isolation | 6 | Done. Balances, rules, holds, fraudsters and history are per session. |

## What is implemented

### The API

- `GET /health` answers `200 {"status": "ok"}`.
- `POST /decide` takes one event and answers one decision, inside the 8 s
  budget. A request that runs long is answered at `REQUEST_TIMEOUT_MS`
  (7.5 s by default) rather than left hanging.
- `MALFORMED_JSON` for a body that is not JSON, or is JSON but not an
  object, or is empty.

### The rule compiler

The English rule language of §8, in the desk's voice of §8.7:

- Comparisons: `eq`, `neq`, `gt`, `gte`, `lt`, `lte`.
- Lists: `in`, `not_in`, `contains_any`.
- `is_missing`.
- Grouping: `all`, `any`, `not`, nested up to 12 levels.
- Boundary words: "or more", "or less", "at least", "at most", "more than",
  "less than", "no more than", "no less than".
- Grouping phrases: "both … and …", "either … or …", "all of these: …",
  "any one of these: …", spoken lists ("three things: …"),
  "on top of both of those …".
- Outcomes: "approve it", "hold it for the analysts", "decline it", each
  with its reason code, "and freeze the account", "and don't check any
  further rules", "and keep checking the rest".
- Rules are evaluated by priority, ties broken by id ascending by code
  point. A `stop` rule ends the evaluation.

### The facts and features

All 49 rows of the §9.3 table are registered and computed, including the
rows the old Python reference was missing (`failed_logins_*`, `out_count_*`,
`out_sum_*`). Each feature is keyed the way the table says, windows are
`[t - W, t]` inclusive on both ends, and `cur` decides whether the current
event counts.

The eight built-in facts of §8.5 are computed: `account.balance`,
`txn.hour`, `txn.geo_is_home`, `txn.amount_pct_of_monthly_avg`,
`counterparty.is_new`, `counterparty.first_seen_days`,
`counterparty.confirmed_fraud`, `counterparty.mins_since_beneficiary_add`.

### The bank mechanics

- Money in is credited and approved, even for a frozen account.
- A frozen account declines every money-out with `ACCOUNT_FROZEN`.
- Insufficient funds decline with `INSUFFICIENT_FUNDS`.
- An approved INTERNAL transfer credits the receiving account.
- A HOLD reserves the amount; a FRAUD verdict releases it, a LEGIT verdict
  captures it.
- A HOLD with no capacity left becomes an APPROVE with
  `HOLD_CAPACITY_EXCEEDED`, and does not use capacity.
- A DECLINE with a matching freeze rule freezes the account and reports the
  freeze in `actions`.

### Ordering, idempotency and concurrency

- One single-writer queue per session. Events are processed in seq order,
  not arrival order.
- The gap timer starts when an event is buffered because an earlier seq is
  missing, and is not restarted by later arrivals.
- A duplicate seq with the same payload replays the stored response and
  changes nothing.
- A duplicate seq with a different payload is `409 PAYLOAD_MISMATCH`.
- A seq that was skipped or already passed is `409 STALE_SEQ`.
- An invalid event changes no state, is not stored, and does not take its
  seq's turn.

### The response

`decision`, `reason_codes`, `matched_rules`, `actions`, `balance_after`,
`facts` and `explanation`. The `facts` map holds the value of every feature
and built-in fact that an enabled rule of the live ruleset reads, in
priority order, and never echoes `event.*` fields.

## What is not implemented

Nothing in the spec's scope is missing. These are the things that were
deliberately left out, and why.

**No persistence.** The session state lives in memory. A restart loses every
session. The spec does not ask for persistence, and the deployment runs a
single process, so the state never has to be shared. Adding a database would
mean giving up the in-order guarantee unless the ordering were pushed into
the database, which is a much larger change than the task calls for.

**No authentication.** The spec does not describe any. The service answers
any request for any session id.

**No horizontal scaling.** Two processes would each hold half the sessions.
The deployment guidance says to run a single process for exactly this
reason, and the Render blueprint pins the service to one instance.

**`/decide` answers a long request with `INVALID_FIELD`.** When a request
runs past `REQUEST_TIMEOUT_MS`, the service answers `400` rather than
inventing a decision. The spec says never to invent an APPROVE, DECLINE or
HOLD to avoid a timeout, and it does not name a code for "too slow". This
should not happen in practice: the only slow path is the gap timer, which is
capped at 6 s.

**The compiler is permissive about unknown facts.** A rule that names a fact
the keyword table does not know compiles to a missing fact rather than
failing. This is the spec's own suggestion (§8.6.5), and it is safer than
refusing to compile: an unreadable rule simply never matches.

It is not permissive about a ruleset that cannot work. If no rule of a
ruleset can ever match, the ruleset is refused with `422 COMPILATION_FAILED`
and the previous one stays in force. A ruleset that could never match
would otherwise replace the working ruleset and approve everything without
saying so.

**Every judgement call is a live switch.** The nine §13 decisions and the
operational defaults all live in `src/config.js`, and each one is read by the
code it governs. Flipping any of them is a one-line change in that file and
nothing else — there are no constants left behind that only document a
behaviour the code does not implement.

## Known limits

**The rule language is a parser, not a language model.** It handles the
shapes the spec describes and the phrasings of §1.7. A hidden night that
phrases a rule in a way the spec does not describe could fail to compile to
the intended condition. The grammar is the thing to extend first if that
happens.

`tools/probe-wording.js` prints what a rule text compiles to, so a wording
that goes wrong can be found by hand. `scripts/checkWordingLive.js` checks
the same wordings against a running service.

**The rule text of a `RULES_UPDATE` is compiled once and cached by hash.**
The cache is per process and unbounded. It is not a problem at the scale of
a night, but a long-lived process with many distinct rulesets would grow it.

**Feature history is kept in full.** Every event of a session is retained so
that the windowed features can be computed. A very long night uses more
memory than it needs to.
