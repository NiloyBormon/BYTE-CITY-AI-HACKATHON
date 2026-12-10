# Night Watch

A real-time banking fraud rule engine. It reads a night of banking events,
compiles the night's fraud rules from plain English, and answers each event
with one decision: **APPROVE**, **HOLD** or **DECLINE**.

Built for the RUET CSE Fest 2K27 / Byte City AI Hackathon, Mission 01.

- Node.js 20+ and Express. One runtime, no database, no LLM in the request
  path.
- The rules arrive as English text and are compiled to a condition tree, so
  a rule set can be replaced in the middle of a night.
- Events are restored to `seq` order before they are decided, so the
  decision never depends on the order the requests happened to arrive in.

---

## Quick start

```bash
npm install
npm start
```

The service listens on `http://0.0.0.0:3000` by default.

```bash
curl http://127.0.0.1:3000/health
# {"status":"ok"}
```

Run the tests:

```bash
npm test                # 148 tests
npm run check:compiler  # the compiler against the spec's expected ASTs
npm run replay          # replay the Night 0 fixture against a fresh app
npm run load            # 500 requests, 50 at a time
```

Or run every check in one go — tests, compiler, fixture replay, load test and
a live-server smoke test. It exits non-zero if anything fails, so it works as
a CI gate:

```bash
npm run verify
```

Expected output ends with `== ALL CHECKS PASSED`.

### Checking a deployed service

Five scripts talk to a running server over HTTP, so they check the
deployment and not just the code — the build, the start command, the port
handling and the TLS termination in front of it:

```bash
node scripts/replayLive.js https://your-service.onrender.com
# replays the Night 0 fixture, out-of-order wave included, and compares
# every field of every response against the fixture's expected output

node scripts/checkHoldLive.js https://your-service.onrender.com
# builds a night where a rule fires, and prints the full HOLD response

node scripts/checkErrorsLive.js https://your-service.onrender.com
# the error surface: all nine codes, idempotency, and the health endpoint

node scripts/checkPlanLive.js https://your-service.onrender.com
# every expectation written in the manual test plan

node scripts/checkWordingLive.js https://your-service.onrender.com
# the rule wordings of Rule Language §1.7: each case is a rule that an
# earlier build of the compiler misread, so it never fired or fired on
# the wrong fact
```

All five exit non-zero when something does not match, so they can be pointed
at a deployed URL in CI as well.

### Checking it by hand

`docs/MANUAL_TEST_PLAN.md` has copy-pasteable cases for every endpoint and
every error code, each with the expected response written out. It is meant
to be run in a terminal, one case at a time, against a live service.

## The API

### `GET /health`

```json
{ "status": "ok" }
```

### `POST /decide`

One event in, one decision out.

```bash
curl -X POST http://127.0.0.1:3000/decide \
  -H 'content-type: application/json' \
  -d '{
    "session_id": "S-014",
    "seq": 1,
    "ts": "2026-12-10T22:30:00+06:00",
    "received_at": "2026-12-10T22:30:00+06:00",
    "type": "SESSION_START",
    "config": {
      "night_start": "2026-12-10T22:30:00+06:00",
      "night_end": "2026-12-11T04:00:00+06:00",
      "hold_capacity_per_hour": 5,
      "gap_timeout_ms": 1500,
      "accounts": [{ "account_id": "A-113", "customer_id": "C-113", "balance": 80000 }],
      "rules": {
        "version": "R-1",
        "default": { "decision": "APPROVE", "reason": "NONE" },
        "rules": [{
          "id": "R-ATO-02",
          "priority": 10,
          "enabled": true,
          "text": "If the customer SIM was swapped 60 minutes ago or less, then decline it as an account takeover and freeze the account."
        }]
      }
    }
  }'
```

The answer:

```json
{
  "decision": "ACK",
  "reason_codes": ["NONE"],
  "matched_rules": [],
  "actions": []
}
```

A money event answers with more:

```json
{
  "decision": "HOLD",
  "reason_codes": ["ACCOUNT_TAKEOVER"],
  "matched_rules": ["R-ATO-03"],
  "actions": [],
  "balance_after": 65000,
  "facts": {
    "f.mins_since_sim_swap": 15,
    "counterparty.is_new": true,
    "f.out_count_10m": 0,
    "f.failed_logins_45m": 2
  },
  "explanation": "HOLD by R-ATO-03 (ACCOUNT_TAKEOVER); facts: ..."
}
```

### Errors

The body is always `{"error": "<CODE>"}`.

| Status | Codes |
| --- | --- |
| 400 | `MALFORMED_JSON`, `MISSING_FIELD`, `INVALID_FIELD`, `UNKNOWN_TYPE`, `UNKNOWN_SESSION`, `UNKNOWN_ACCOUNT` |
| 409 | `PAYLOAD_MISMATCH`, `STALE_SEQ` |
| 422 | `COMPILATION_FAILED` |

An invalid event (400) changes no state, is not stored, and does not take
its `seq`'s turn: the grader later sends a valid event with that `seq`, or
never does. The night therefore does not wait for a rejected `seq`, and the
corrected event that arrives later is accepted rather than answered
`STALE_SEQ`.

A ruleset whose English cannot be turned into a rule is answered 422
`{"error":"COMPILATION_FAILED"}`. The event takes its `seq`'s turn and a
duplicate of it gets the same 422. After a failed `SESSION_START` the night
exists with its config and accounts but no rules; after a failed
`RULES_UPDATE` the previous ruleset stays in force. A rule that names a fact
the keyword table does not define is **not** a failure: it reads a missing
fact, so it compiles and simply never matches (Rule Language §1.6 item 5).

## The folder structure

```
night-watch/
├── src/
│   ├── app.js                    the Express app: /health and /decide
│   ├── server.js                 the entry point: PORT, HOST, shutdown
│   ├── config.js                 every judgement call the spec leaves open
│   ├── engine/
│   │   ├── keywordRegistry.js    the keyword tables and the error codes
│   │   ├── ruleParser.js         the lexicon: operators, phrases, aliases
│   │   ├── conditionParser.js    the condition tree parser
│   │   ├── outcomeParser.js      the outcome: decision, reason, freeze, stop
│   │   ├── ruleCompiler.js       rule text -> the compiled AST
│   │   ├── ruleEvaluator.js      the AST against the facts
│   │   ├── factResolver.js       a phrase -> the fact it names
│   │   ├── operators.js          the twelve operators
│   │   └── decisionEngine.js     the eight-step pipeline of §7.2
│   ├── features/
│   │   ├── featureRegistry.js    all 49 rows of the §9.3 table
│   │   ├── featureEngine.js      the windowed history features
│   │   └── builtinFacts.js       the eight built-in facts of §8.5
│   ├── banking/
│   │   ├── ledger.js             balances, reservations, freezes
│   │   ├── holdManager.js        the analyst capacity buckets
│   │   └── analystVerdict.js     what a FRAUD or LEGIT verdict does
│   ├── session/
│   │   ├── sessionManager.js     the sessions and the request path
│   │   ├── sessionState.js       one night's state
│   │   └── eventSequencer.js     ordering, idempotency, the gap timer
│   ├── middleware/
│   │   ├── validation.js         the nine error codes, in order
│   │   └── errorHandler.js       the error body
│   └── utils/
│       └── canonicalJson.js      the payload hash
├── tests/
│   ├── api.test.js               the endpoints and the response shape
│   ├── validation.test.js        all nine error codes
│   ├── ordering.test.js          idempotency, out-of-order, concurrency
│   ├── banking.test.js           the ledger, the freeze, the verdicts
│   ├── compiler.test.js          the rule language
│   ├── features.test.js          every feature against hand-built history
│   ├── operators.test.js         the condition semantics of §8.3
│   ├── sessions.test.js          the rules update and the isolation
│   ├── adversarial.test.js       the hostile cases
│   ├── night0.test.js            the Night 0 fixture
│   └── fixtures/night0.json      the fixture, taken from Appendix A
├── scripts/
│   ├── replayNight0.js           the replay harness
│   └── loadTest.js               the latency harness
├── tools/
│   └── check-compiler.js         the compiler against the spec's ASTs
├── docs/
│   ├── ASSUMPTIONS.md            the nine gaps, and how they were settled
│   └── IMPLEMENTATION_STATUS.md  what is done, what is not
├── render.yaml                the Render blueprint
├── .env.example
└── package.json
```

## How a night works

1. `SESSION_START` creates the night. Its ruleset is compiled and cached.
2. Every later event is validated, then offered to the session's queue.
3. The queue holds the event until its `seq` comes up. Events that arrive
   early wait; events that arrive late wait for the gap timer.
4. The event is decided by the eight-step pipeline: money in, frozen
   account, insufficient funds, the rule engine, hold capacity, freeze, the
   money effect, and the stored response.
5. The response is stored under its `seq`, so a duplicate replays it.

### The rule language

A rule is a line of English:

> If the customer's SIM was swapped 60 minutes ago or less, and it's a
> transfer to a payee they have never paid before, and on top of both of
> those either the amount is 50000 Taka or more or the account has already
> sent 1 or more outgoing payments in the 10 minutes before this one, then
> decline it as an account takeover, freeze the account, and don't check any
> further rules.

It compiles to:

```json
{
  "id": "R-ATO-02",
  "priority": 10,
  "enabled": true,
  "when": { "all": [ "..." ] },
  "then": { "decision": "DECLINE", "reason": "ACCOUNT_TAKEOVER", "freeze": true },
  "stop": true
}
```

The full grammar is in the spec's §8, and every judgement call it leaves
open is recorded in `docs/ASSUMPTIONS.md`.

## Deployment

### Render (the native Node.js runtime)

Push the repository to GitHub, then in Render:

1. **New → Web Service**, connect the repository.
2. Render reads the settings from `render.yaml` automatically. If you set
   them by hand instead:
   - Runtime: **Node**
   - Build command: `npm ci --omit=dev`
   - Start command: `npm start`
   - Health check path: `/health`
3. Set `HOST=0.0.0.0` in the environment variables. Render sets `PORT`
   itself and expects the service to bind it.
4. Deploy.

`render.yaml` in the repository root holds the same configuration, so
`render blueprint apply` sets it up without touching the dashboard.

The service runs a single Node.js process. The session state is in memory, so
it must not be scaled horizontally: two instances would each hold half the
sessions and neither would know about the other's.

### Keeping it awake

The free tier spins the instance down after 15 idle minutes. A ping against
`/health` every few minutes keeps it warm and resets the idle timer. The
first request after a spin-down still takes a few seconds to answer, because
the container has to start again.

The state is in memory, so a restart wipes every open session. A `starter`
plan (`plan: starter` in `render.yaml`) avoids both problems for $7/month.

### Configuration

| Variable | Default | What it does |
| --- | --- | --- |
| `PORT` | `3000` | the port to listen on |
| `HOST` | `0.0.0.0` | the address to bind to |
| `SESSION_TTL_MS` | `1800000` | how long an idle session is kept |
| `REQUEST_TIMEOUT_MS` | `7500` | how long a request may take |
| `MAX_BODY_BYTES` | `1048576` | the largest request body |
| `DEFAULT_GAP_TIMEOUT_MS` | `1500` | the wait for a missing seq |
| `HOLD_CAPACITY_PER_HOUR` | `50` | the default analyst capacity |

The nine decisions the spec leaves open are deliberately **not**
environment variables: they are documented guesses, not deployment knobs.
They live in `src/config.js`.

## The tests

| File | What it covers |
| --- | --- |
| `api.test.js` | the two endpoints, the body shape, malformed JSON |
| `validation.test.js` | all nine error codes, and that an invalid event changes nothing |
| `ordering.test.js` | duplicates, payload conflicts, out-of-order, stale seqs, parallel sessions |
| `banking.test.js` | money in and out, freezes, hold capacity, analyst verdicts |
| `compiler.test.js` | the rule language, including the three Night 0 rules |
| `features.test.js` | every feature against a hand-built history |
| `operators.test.js` | the condition semantics of §8.3 |
| `sessions.test.js` | rules updates, isolation between nights |
| `adversarial.test.js` | bursts, missing sequences, midnight, unicode, large amounts, nesting |
| `night0.test.js` | the Night 0 fixture, delivered the way the grader delivers it |

## License

MIT
