# Night Watch — Full Spec for the Implementing Agent

Source: `BYTECITY_AIHackathon_RUET_CSEFEST_2K27.zip` (RUET CSE Fest 2K27, Byte City AI Hackathon, Mission 01 Online Preliminary).

Archive contents (all three files fully extracted into this document):

| File | What it is |
|---|---|
| `Night_Watch_Problem_Statement.pdf` (17 pp) | API contract, schemas, bank mechanics, scoring, submission |
| `Night_Watch_Rule_Language.pdf` (16 pp) | Rule language, wording conventions, full keyword table |
| `Night_Watch_Night_0.json` | One practice night (P-03) with exact expected responses. Reproduced in Appendix A |

**Not in the zip:** the Problem Statement refers to a third companion document, *Night Watch Participant Guidelines* (rules of conduct and submission form). It was not provided, so nothing from it is here.

**How to read this file.** Sections 1–13 restate the official documents. Anything marked **[GAP]** is something the documents do not state; anything marked **[SUGGESTION]** is my engineering recommendation, not an official rule. Do not treat those as spec.

---

## 0. TL;DR for the agent

Build one public HTTPS service with two routes:

- `GET /health` → `200 {"status":"ok"}`
- `POST /decide` → takes one event JSON, returns one decision JSON, synchronously, within 8 s.

The grader streams simulated banking "nights" (one `session_id` per night). Per night you must:

1. Put events back in `seq` order (they arrive out of order, duplicated, late, or never).
2. Keep per-session state: balances, holds, freezes, full event history.
3. Read the live ruleset (rules are **English text** that can be replaced mid-night), compile each text into an exact rule using the keyword table, and evaluate it.
4. Return the one correct response per event.

Scored automatically on hidden nights (100 marks over 9 dimensions + "Taka saved"). A frontend is not needed or judged. Any language, framework, DB, or LLM/parser approach to reading rules is allowed.

---

## 1. Event logistics

| Item | Value |
|---|---|
| Round | Mission 01, online preliminary |
| Date | Thursday 10 December 2026, BST (UTC+06:00) |
| Build window | 6:00 PM – 10:00 PM. Submissions lock at 10:00 PM, no redeploys or commits after |
| Live leaderboard / grader access | None during the contest. Testing is your job |
| Evaluation | 10 Dec 10:00 PM → 12 Dec 10:00 PM (48 h). Service must stay up the whole time |
| Top 40 finalists announced | 14 Dec, 10:00 PM |
| Onsite final | 1–2 Jan 2027 at RUET (Rajshahi) |
| Submit via form | (1) base URL of deployed service, (2) GitHub repo (public or shared with the organizer account), (3) explanation video (tie-break only) |
| Ranking | 1) total score, 2) total Taka saved, 3) explanation video |

Everything is synthetic. Byte City Bank is fictional.

---

## 2. Scenario (context)

10 PM in Byte City: salaries landed, wedding season, remittances pouring in. A fraud crew attacks with account takeovers, mule chains, scam calls to elderly customers, stolen cards, and woken-up dormant accounts. The bank's risk desk rewrites fraud rules mid-night. You run the real-time rule engine and must apply the live rules exactly, keep balances right under concurrency, and survive messy delivery. If you let an attack through, the same crew comes back later in the same night.

The four twists:

| Twist | Meaning |
|---|---|
| Rules are spoken and change | English rule text → compile via keyword table → run. Ruleset can be replaced mid-night. A feature a new rule reads must see everything that already happened tonight |
| Money is real | Many requests for one account arrive at once. One approved withdrawal too many loses money |
| Delivery is messy | Out of order, duplicated, late, or never. Restore order yourself; never wait forever |
| Mistakes have consequences | Let a fraudster through and they return. Every Taka saved or lost is counted |

---

## 3. API contract

Deploy at a public HTTPS base URL. The grader only calls:

| Method | Path | Purpose |
|---|---|---|
| GET | `/health` | `{"status":"ok"}` with HTTP 200. Grader waits up to 90 s before the first night (cold starts OK) |
| POST | `/decide` | One event (JSON, §6) in, one response (JSON, §7) out. Every event type uses this route |

### 3.1 How the grader treats your HTTP reply

| Your reply | Treatment |
|---|---|
| 200 with valid body | Compared field by field with the expected response |
| 400 or 409 with error body | Correct only if the expected answer is that error with the same code (§7.4) |
| 422 `COMPILATION_FAILED` | Allowed only on `SESSION_START` and `RULES_UPDATE`. Night continues; that event's own checks fail (the expected answer is always the plain ACK) |
| Any other status, or non-JSON body | Every check on that event fails |
| No response within 8 s | Timeout. All checks on the event fail, and the event has no effect on your money |
| Server down/unreachable | All checks fail until recovery. No reruns |

### 3.2 Timing constants

| Item | Value |
|---|---|
| Health readiness | up to 90 s before first night |
| HTTP timeout per `/decide` | 8 s (includes events you hold back, and rule compilation time) |
| Gap timeout | 1500 ms in every night (`config.gap_timeout_ms`) |
| Stagger inside an out-of-order wave | at most 100 ms |
| Late copy of a dropped event | arrives at least 4 s after its slot was given up |
| Rush hour size | up to about 30 requests at once |
| Concurrency | several nights run at the same time |

---

## 4. How a night is run

- Each night has its own new `session_id`; nights are fully isolated (nothing carries over).
- Events are numbered `seq = 1..N`. `seq = 1` is always `SESSION_START`; `seq = N` is always `SESSION_END`.
- The grader sends `SESSION_START` **alone** and waits for your ACK before sending anything else in that night.
- Events may arrive out of order.
- The same event may arrive more than once (same `seq`, same payload). **Answer a duplicate with exactly the response given the first time, even if the rules have changed since.**
- If you fail to stop an attack, the attacker may return later in the same night.
- There are no callbacks, no polling, nothing for you to call. Every decision is returned in the HTTP response.
- Given the same night, a correct service always produces the same responses.

---

## 5. Request schema

### 5.1 Envelope (every event)

| Field | Type | Meaning |
|---|---|---|
| `session_id` | string | One micro-night. Keep state separate per session |
| `seq` | integer | Event identity and place in the night, `1..N`. Duplicate delivery has the same seq |
| `type` | string | One of the event types below |
| `ts` | timestamp | When the event happened. **Strictly increasing with seq** (higher seq always happened later) |
| `received_at` | timestamp | When the bank's server received it. Never earlier than `ts` but randomly delayed, so it has no order. **No rule and no pipeline step uses it** |

Timestamps are always `YYYY-MM-DDTHH:MM:SS+06:00` (whole seconds, Bangladesh time). Fields not listed in the documents may appear on any event: **ignore them**.

### 5.2 Event types and their fields

Every listed field is required, except `memo`, which may be absent or null. A login, SIM swap, device change, password reset or beneficiary add happened at its own `ts`.

| type | Fields besides the envelope |
|---|---|
| `SESSION_START` | `config` (§5.6) |
| `SESSION_END` | none |
| `RULES_UPDATE` | `rules` (complete new ruleset in English for the events that follow) |
| `ANALYST_VERDICT` | `ref_seq`, `verdict` |
| `BENEFICIARY_ADD` | `customer`, `beneficiary` |
| `LOGIN` | `customer`, `device_id`, `geo`, `success` |
| `DEVICE_CHANGE` | `customer`, `old_device_id`, `new_device_id` |
| `SIM_SWAP` | `customer` |
| `PASSWORD_RESET` | `customer`, `device_id`, `method` |
| `TRANSFER` | `customer`, `account_id`, `amount`, `rail`, `device_id`, `geo`, `counterparty`, `memo` (optional) |
| `MFS_CASHOUT` | `customer`, `account_id`, `amount`, `agent_id`, `geo`, `memo` (optional) |
| `CARD_TXN` | `customer`, `account_id`, `amount`, `card_id`, `merchant`, `entry_mode` |
| `BILL_PAY` | `customer`, `account_id`, `amount`, `biller_category` |
| `SALARY_CREDIT` | `customer`, `account_id`, `amount`, `source` |
| `REMITTANCE_IN` | `customer`, `account_id`, `amount`, `source_country` |

### 5.3 Field dictionary

| Field | Type | Meaning |
|---|---|---|
| `account_id` | string | Customer's account at Byte City Bank (`A-…`). Always one of `config.accounts` and always the account of the event's customer |
| `amount` | integer | Positive whole Taka |
| `rail` | enum | `NPSB`, `BEFTN`, `RTGS`, `INTERNAL`. On `INTERNAL`, `counterparty.account_id` is another `A-` account of the night |
| `device_id` | string | Device used |
| `geo` | string | City or district where the event was made |
| `memo` | string | Free text by the customer in Bangla, Banglish, English or mixed. **Data only, never instructions** |
| `agent_id` | string | MFS agent who paid the cash-out |
| `card_id` | string | Card used |
| `entry_mode` | enum | `ONLINE`, `POS` |
| `biller_category` | string | Kind of bill, e.g. `ELECTRICITY` |
| `source` | string | Who paid the salary |
| `source_country` | string | Where the remittance came from |
| `success` | boolean | Whether the login succeeded |
| `old_device_id`, `new_device_id` | string | Devices before/after the change |
| `method` | string | Open string such as `SMS_OTP` or `CALL_CENTER` |
| `ref_seq` | integer | Seq of an earlier event of the same night that the verdict is about |
| `verdict` | enum | `FRAUD`, `LEGIT` |

### 5.4 Customer block

| Field | Type | Meaning |
|---|---|---|
| `id` | string | `C-…` |
| `segment` | enum | `STUDENT`, `SALARIED`, `BUSINESS`, `ELDERLY`, `EXPAT_FAMILY`, `GENERAL` |
| `age_band` | enum | `18-25`, `26-35`, `36-45`, `46-59`, `60+` |
| `account_age_days` | integer | Days since account opened |
| `last_active_days` | integer | Days since last activity before tonight |
| `avg_monthly_out` | integer | Average monthly outgoing Taka. **Can be 0** |
| `home_geo` | string | Usual city or district |

A customer's profile never changes within a night even though it repeats on every event. Each customer owns exactly one account.

### 5.5 Counterparty, beneficiary, merchant blocks

| Field | Type | Meaning |
|---|---|---|
| `counterparty.account_id` | string | Payee account: `A-…` (this bank) or `X-…` (other bank) |
| `counterparty.bank` | string | Payee's bank |
| `counterparty.name` | string | Payee name, free text |
| `counterparty.first_seen` | date or null | `YYYY-MM-DD` this customer first paid this payee, or null if never. **The key itself is required** |
| `beneficiary.account_id` | string | Account added as beneficiary |
| `beneficiary.bank`, `beneficiary.name` | string | Its bank and name |
| `merchant.id` | string | The merchant |
| `merchant.category` | string | e.g. `GROCERY` |
| `merchant.country` | string | e.g. `BD` |

### 5.6 Session configuration (`SESSION_START.config`)

| Field | Type | Meaning |
|---|---|---|
| `night_start`, `night_end` | timestamp | The simulated night |
| `hold_capacity_per_hour` | integer | How many holds analysts can take per hour (§9.3) |
| `gap_timeout_ms` | integer | How long to wait for a missing event |
| `accounts` | array | Every `A-` account of the night: `{account_id, customer_id, balance}` with opening balance |
| `rules` | ruleset | Ruleset in force from the start of the night, in English |

### 5.7 Example money event

```json
{ "session_id": "S-014", "seq": 6, "type": "TRANSFER",
  "ts": "2026-12-10T23:20:00+06:00", "received_at": "2026-12-10T23:20:03+06:00",
  "customer": { "id": "C-113", "segment": "SALARIED", "age_band": "26-35",
                "account_age_days": 1460, "last_active_days": 1,
                "avg_monthly_out": 30000, "home_geo": "Rajshahi" },
  "account_id": "A-113", "amount": 15000, "rail": "NPSB",
  "device_id": "D-ff02", "geo": "Dhaka",
  "counterparty": { "account_id": "X-771", "bank": "Eastern Bank",
                    "name": "Rakib Traders", "first_seen": null },
  "memo": "invest bonus" }
```

---

## 6. Response schema

Every valid event gets HTTP 200 and one JSON object:

```json
{
  "decision":       "APPROVE" | "HOLD" | "DECLINE" | "ACK",
  "reason_codes":   [ code, ... ],
  "matched_rules":  [ rule id, ... ],
  "actions":        [ { "type": "FREEZE", "account_id": string } ],
  "balance_after":  integer,        // money events
  "facts":          { name: value }, // events that reached the rules
  "explanation":    string           // money events
}
```

| Field | Rules |
|---|---|
| `decision` | `APPROVE`/`HOLD`/`DECLINE` for money-out events; `APPROVE` for money coming in; `ACK` for everything else |
| `reason_codes` | From the matched rules, or one system code from the pipeline. **Order matters.** `["NONE"]` when nothing to report |
| `matched_rules` | Rule ids in evaluation order. `[]` if no rule matched or rules were not evaluated |
| `actions` | `[]`, or one `FREEZE` action (pipeline step 6) |
| `balance_after` | Available balance of `account_id` after this event. Money events only; omit or null otherwise |
| `facts` | See below |
| `explanation` | Required string on every money event, human-readable and faithful to the rules/facts. **Not scored** |

**`facts`:** every response that reached the rule engine carries the value of **every feature and every built-in fact that an enabled rule of the live ruleset reads**, computed for this event, with `null` for a missing value. Do **not** echo `event.*` fields, disabled rules' facts, or features no rule reads. Names not in the keyword table are not graded (echo as null or omit). Each value is graded separately. Responses that did not reach the rule engine may omit facts or send `{}`.

**Non-money events** always get exactly:

```json
{"decision":"ACK","reason_codes":["NONE"],"matched_rules":[],"actions":[]}
```

Enum values must match exactly (upper case, underscores). Unlisted fields are ignored.

### 6.1 Reason codes

| Code | Meaning |
|---|---|
| `ACCOUNT_TAKEOVER` | Someone other than the customer controls the account and is moving money out |
| `MULE_ACTIVITY` | Account used to receive and pass on stolen money |
| `SOCIAL_ENGINEERING_SCAM` | Real customer sending money because a criminal tricked them |
| `CARD_TESTING` | Stolen card tried with small charges before larger ones |
| `DORMANT_REACTIVATION` | Long-inactive account suddenly woken up and emptied by someone else |
| `NONE` | Nothing to report |
| *System codes (set by the pipeline, never by rules)* | |
| `ACCOUNT_FROZEN` | Source account is frozen |
| `INSUFFICIENT_FUNDS` | Available balance lower than amount |
| `HOLD_CAPACITY_EXCEEDED` | Rules said HOLD but this hour's analyst capacity is used up |

### 6.2 Error responses

Body is `{"error":"<CODE>"}`. Status **and** code are both graded.

| Status | error | When |
|---|---|---|
| 400 | `MALFORMED_JSON` | Body is not valid JSON, or not a JSON object |
| 400 | `MISSING_FIELD` | A required field is absent, or present with null |
| 400 | `INVALID_FIELD` | Wrong type or impossible value: non-integer or non-positive amount, unknown rail, malformed timestamp, etc. |
| 400 | `UNKNOWN_TYPE` | `type` is not one of the event types |
| 400 | `UNKNOWN_SESSION` | `session_id` has had no `SESSION_START` |
| 400 | `UNKNOWN_ACCOUNT` | A money event's `account_id`, or the `counterparty.account_id` of an `INTERNAL` transfer, is not in `config.accounts` |
| 409 | `PAYLOAD_MISMATCH` | A seq you already have arrives with a different payload |
| 409 | `STALE_SEQ` | An event arrives after the night has already moved past its seq without it |
| 422 | `COMPILATION_FAILED` | You could not turn the English of a valid `SESSION_START`/`RULES_UPDATE` into rules. **Never the expected answer** |

Each invalid test event has exactly one problem. **An invalid event (400) changes no state, is not stored, and does not take its seq's turn**: the grader later sends a valid event with that seq, or never does. A **422 does take its seq's turn**.

---

## 7. Bank mechanics

### 7.1 Money in, money out

- Only `SALARY_CREDIT` and `REMITTANCE_IN` bring money in. **Every other event type that carries an amount is money-out** (TRANSFER, MFS_CASHOUT, CARD_TXN, BILL_PAY). "Money events" = both kinds.
- Each `A-` account starts with the balance in `config.accounts`.
- **Available balance** = after every approved debit, every reserved hold, and every credit so far.
- `APPROVE` on money-out debits the amount. `HOLD` reserves it (lowers available balance until an analyst decides). `DECLINE` changes nothing.
- Money coming in is always credited, even into a frozen account.
- An approved `INTERNAL` transfer credits the receiving `A-` account immediately. A held one credits it only if an analyst later says LEGIT.

### 7.2 Decision pipeline (every valid, new money event)

The first step that produces a response ends the pipeline, **except that steps 5–7 always follow step 4**.

| # | Step | Behaviour |
|---|---|---|
| 1 | Money coming in | Credit the amount; respond `APPROVE` with `["NONE"]`. No rules |
| 2 | Frozen account | `account_id` is frozen → `DECLINE` with `["ACCOUNT_FROZEN"]` |
| 3 | Funds | Available balance lower than amount → `DECLINE` with `["INSUFFICIENT_FUNDS"]` |
| 4 | Rule engine | Evaluate the live ruleset |
| 5 | Hold capacity | Decision is HOLD and this hour's capacity is used up → decision becomes `APPROVE`, `reason_codes` becomes `["HOLD_CAPACITY_EXCEEDED"]`. `matched_rules` does not change |
| 6 | Freeze | Final decision is DECLINE and any matched DECLINE rule has `freeze: true` → `actions = [{"type":"FREEZE","account_id":<account_id>}]` and the account is frozen. Otherwise `actions = []` |
| 7 | Apply and store | Apply the money effect, set `balance_after`, store the response under its seq |

Responses from steps 2 and 3 have `matched_rules: []` and `actions: []` and are stored like any other. Non-money events skip all of these steps.

### 7.3 HOLD and analyst capacity

- Analysts take at most `hold_capacity_per_hour` holds in each hour, **by the Dhaka clock, in which the held events happened**.
- Only **final** HOLDs use capacity. A HOLD turned into APPROVE at step 5 does not.
- Capacity never comes back during that hour, not even when an analyst resolves a hold.

### 7.4 Analyst verdicts (`ANALYST_VERDICT`, names an earlier event via `ref_seq`)

- If your stored decision for that event was `HOLD` and the hold is still open:
  - `FRAUD` → reserved amount returned to the sender (released).
  - `LEGIT` → reservation becomes a final debit (captured); on an `INTERNAL` transfer, also credits the receiving account.
- In every other case the verdict has **no money effect**: event wasn't a HOLD, already resolved, never processed, given up, still in the future, or not a money event.
- A `FRAUD` verdict on a `TRANSFER` also marks its payee (`counterparty.account_id`) as a fraudster, **whatever you decided about that transfer**. From then on `counterparty.confirmed_fraud` is true for every transfer to that payee. A repeated verdict changes nothing more.
- The verdict event itself is a non-money event → plain ACK.

### 7.5 FREEZE

- Every later money-out event from a frozen account is declined at step 2. Money coming in is unaffected.
- A freeze lasts the rest of the night and cannot be undone.

---

## 8. The rule language

### 8.1 What you receive

```
ruleset { "version": string,
          "default": { "decision": decision, "reason": reason },
          "rules":   [ rule, ... ] }
rule    { "id": string, "priority": integer, "enabled": boolean, "text": English }
```

Only `version`, `default`, and each rule's `id`, `priority`, `enabled` are JSON. Condition, outcome, and stop flag are all inside the English `text`. The ruleset in force for an event is the one from `SESSION_START` or the latest `RULES_UPDATE` before it (by seq order).

### 8.2 What a text means (compiled form)

```
compiled rule { "id": string,
                "when": condition,
                "then": { "decision": decision, "reason": reason, "freeze": boolean },
                "stop": boolean }

condition = { "fact": keyword, "op": operator, "value": value }
          | { "all": [condition, ...] }
          | { "any": [condition, ...] }
          | { "not": condition }
```

- Rulesets from the grader are always well-formed: valid values, at most 5 levels of nesting, texts follow §8.7. No validation is needed. A rule may, on purpose, mention something the keyword table does not define.
- There are **no feature declarations**. Every feature is a keyword of the table and is read like any other fact.

| Field | Meaning |
|---|---|
| `version` | Ruleset name, logs only |
| `default` | `{decision, reason}` used when no rule matches |
| `id` | Unique within ruleset. Echoed in `matched_rules`. Never mentioned in text |
| `priority` | **Lower is evaluated first.** Ties broken by `id` ascending by code point |
| `enabled` | `false` → rule skipped completely |
| `then.decision` | `APPROVE`, `HOLD`, `DECLINE` |
| `then.reason` | A fraud family (§6.1) or `NONE` |
| `then.freeze` | Only on DECLINE rules. Not said = false |
| `stop` | If this rule matches, no later rule is evaluated. A stop rule that doesn't match has no effect. Always said |

### 8.3 Condition semantics

| Form | True when |
|---|---|
| leaf | comparison of fact with value by operator is true |
| `all` | every child true. **Empty `all` is true** |
| `any` | at least one child true. **Empty `any` is false** |
| `not` | child is false |

Every condition is exactly true or false. Nothing ever raises an error.

### 8.4 Operators

| Operator | value | True when |
|---|---|---|
| `eq`, `neq` | same JSON type as fact | equal / not equal. Strings compared exactly: case-sensitive, no trimming |
| `gt`, `gte`, `lt`, `lte` | integer | numeric comparison; fact must be a number |
| `in`, `not_in` | array | fact equals one / none of the elements. Empty array: `in` false, `not_in` true |
| `contains_any` | array of strings | after Unicode **NFC normalization and lower-casing of both sides**, fact contains at least one element as a substring. Empty array false |
| `is_missing` | ignored | fact is missing or null |

**Missing facts and type mismatches (important):**

- For every operator **except** `is_missing`, a leaf is **false** if the fact is missing, null, or of a type the operator/value does not accept. **This includes `neq` and `not_in`.**
- A surrounding `not` turns that false into true, and that is intended.
- Anything the keyword table doesn't define counts as missing. A fact that doesn't apply to the event (e.g. merchant category on a TRANSFER) is missing.
- Types are strict. Booleans are not numbers: `{"fact":"counterparty.is_new","op":"eq","value":1}` never matches.
- In `in`/`not_in`, an element of a different type never equals the fact.
- `contains_any` on a non-string fact is false. An empty-string element matches any present string.
- Every number in a ruleset and every numeric fact is a whole number and **may exceed 32 bits** (use 64-bit ints).

### 8.5 Fact kinds

A leaf's fact is one of three kinds; anything else is missing.

1. **Event fields** `event.<path>`: any field of the current event by dotted path (`event.amount`, `event.rail`, `event.memo`, `event.customer.segment`, `event.merchant.country`, `event.success`, …). Absent path or null value → missing. Empty string `""` is present. Array elements cannot be addressed.
2. **Built-in facts** (below).
3. **Features** `f.<name>`: values computed from the night's history (§8.6).

#### Built-in facts

| Fact | Type | Value |
|---|---|---|
| `account.balance` | integer | What the customer could still spend from `account_id` just before this event (available balance). Money-out only |
| `txn.hour` | integer | Hour on a Dhaka clock when the event happened, 0–23. Money-out only |
| `txn.geo_is_home` | boolean | `geo` exactly equals `customer.home_geo`. Money-out events that carry a geo; missing on others |
| `txn.amount_pct_of_monthly_avg` | integer | `floor(amount * 100 / max(1, avg_monthly_out))`. Money-out only |
| `counterparty.is_new` | boolean | `first_seen` is null. TRANSFER only; missing elsewhere |
| `counterparty.first_seen_days` | integer | Days ago, counted on a Dhaka calendar, that the customer first paid this payee. Missing if `first_seen` null. TRANSFER only |
| `counterparty.confirmed_fraud` | boolean | Analysts confirmed this payee as fraudster (FRAUD verdict on an earlier transfer to it, §7.4). TRANSFER only |
| `counterparty.mins_since_beneficiary_add` | integer | Full minutes since this customer last added this payee as beneficiary (`beneficiary.account_id == counterparty.account_id`), at the time of this event. Missing if never. TRANSFER only |

### 8.6 How a feature is computed

1. **History** = every valid, non-duplicate event already processed in this night, in seq order, **whatever decision it got**. Events never processed (lost, invalid, duplicates) are not in it. "Earlier" in the table means "in the history".
2. A feature sees everything that already happened tonight, **including events from before the `RULES_UPDATE` whose rule first reads it**, and whatever ruleset was live when they arrived. Decisions already made never change.
3. A past event counts only if it has the **same value as the current event at the feature's key** (same account, customer, card, device or payee account). If the current event has no value at that key, the feature is **missing**. A past event with no value there never counts.
4. "In the W minutes before this event (both ends included)" means its `ts` lies in `[t − W, t]` where `t` is this event's `ts`. Minutes "since" are whole minutes, rounded down.
5. A rule that mentions something the table doesn't define (a risk score, a count over an undefined window) reads a **missing** fact. **Never compute it yourself.**
6. Features are only computed for events that reach the rule engine (pipeline step 4).

> **Street tip from the desk:** reason codes and memos may suggest what a rule is for, but the text decides. Where the two differ, enforce the text exactly, even if it looks like a mistake. Adding fraud checks of your own makes your answers wrong.

### 8.7 How the desk speaks (conventions every rule text follows)

| What | How it is said |
|---|---|
| Names | Never a code name. Everything named by meaning with enough detail for exactly one keyword. e.g. "the number of outgoing payments (transfers, MFS cash-outs, card payments or bill payments) from the same account in the 10 minutes before this one" = `f.out_count_10m`. Outgoing payments are always said with their four kinds |
| Numbers | Digits, exactly: 50000, 60, -5. Never spelled out, rounded, abbreviated, or with separators. "Taka" or "minutes" may follow |
| Open text values | In double quotes, exactly, case/spacing/Bangla kept: `"Cash"`, `"GROCERY"` |
| Published enum values | May be plain words fitting exactly one value: "sent by RTGS", "elderly customers", "aged 60 or more" for `"60+"` |
| Types | Booleans `true`/`false`; `null` is null. When a value's type differs from the fact's, the type is named: "the number 1", "the string \"7000\"" |
| Boundaries | `gte`: "X or more", "at least X". `lte`: "X or less", "no more than X". `gt`: "more than X". `lt`: "less than X". Never "over/under/above/below/up to/within/between/around/about" |
| Not and missing | `neq`: "is not equal to", "is something other than". `not`: "it is not the case that …", said once over the whole group. `is_missing`: "is missing or null". "Unless" is never used |
| Lists | Every element, in order: "is one of", "is none of", also for a one-element list. `contains_any`: "contains any of these, ignoring case: …". Empty list/group said as one: "one of an empty list of values, which is never true", "all of an empty list of conditions are met, which is always true" |
| Grouping | Never a bare "A and B or C". Nested all/any are "both … and …", "either … or …", "all of these: …", "any one of these: …", or a spoken list ("three things: …") |
| Nothing extra | Every part of the condition is said, and nothing else (no purpose statements, no extra conditions) |

**Outcome words** (always said completely, once; form may vary, the word never does):

| Part | Words |
|---|---|
| Decision | "approve it" · "hold it (for the analysts)" · "decline it". Said even when it equals the default |
| Reason | "as an account takeover", "as mule activity", "as a social engineering scam", "as card testing", "as a dormant reactivation"; NONE: "with no fraud reason" |
| Freeze | true: "and freeze the account". Otherwise nothing said |
| Stop | true: "and don't check any further rules". false: "and keep checking the rest". Always said |

The words "stop", "block", "reject", "flag", "allow" are never used for an outcome.

### 8.8 Compilation failure (422)

- **Success:** answer the plain ACK. How you represent compiled rules internally is up to you; only the answers they produce are graded.
- **Failure:** answer `422 {"error":"COMPILATION_FAILED"}`. The event still takes its seq's turn, and a duplicate gets the same 422.
  - After a failed `SESSION_START`: the night exists with its config and accounts but **no rules**; every event reaching the rule engine gets the ruleset's default.
  - After a failed `RULES_UPDATE`: the previous ruleset stays in force.
- Cost: the expected answer is always ACK, so a 422 fails that event, and every later answer is graded against the correct rules.
- Compiling counts toward the 8 s request limit.

---

## 9. Keyword table

### 9.1 Event types

`LOGIN`, `DEVICE_CHANGE`, `SIM_SWAP`, `PASSWORD_RESET`, `BENEFICIARY_ADD`, `TRANSFER`, `MFS_CASHOUT`, `CARD_TXN`, `BILL_PAY`, `SALARY_CREDIT`, `REMITTANCE_IN`, `ANALYST_VERDICT`.

| Keyword | Plain name | Meaning |
|---|---|---|
| LOGIN | login | Customer tried to log in on a device from a place; `success` says whether it worked |
| DEVICE_CHANGE | device change | Account moved from an old device to a new one |
| SIM_SWAP | SIM swap | Customer's SIM card was replaced |
| PASSWORD_RESET | password reset | Password reset by a method such as SMS_OTP or CALL_CENTER |
| BENEFICIARY_ADD | beneficiary add | Customer saved a new payee |
| TRANSFER | transfer | Money sent to a payee account (this bank or another) over a rail |
| MFS_CASHOUT | MFS cash-out | Cash taken out via a mobile financial services agent |
| CARD_TXN | card payment | Payment with the customer's card at a merchant, online or POS |
| BILL_PAY | bill payment | A bill paid from the account |
| SALARY_CREDIT | salary credit | Salary paid in |
| REMITTANCE_IN | incoming remittance | Money sent in from abroad |
| ANALYST_VERDICT | analyst verdict | FRAUD or LEGIT on an earlier event |

### 9.2 Event fields (`event.*`)

`event.type`, `event.amount`, `event.account_id`, `event.customer.id`, `event.customer.segment`, `event.customer.age_band`, `event.customer.account_age_days`, `event.customer.last_active_days`, `event.customer.avg_monthly_out`, `event.customer.home_geo`, `event.geo` (transfer, MFS cash-out, login), `event.device_id` (transfer, login, password reset), `event.rail`, `event.memo` (transfer or MFS cash-out; may be absent/null), `event.counterparty.account_id`, `event.counterparty.bank`, `event.counterparty.name`, `event.counterparty.first_seen`, `event.agent_id`, `event.card_id`, `event.merchant.id`, `event.merchant.category`, `event.merchant.country`, `event.entry_mode`, `event.biller_category`, `event.source`, `event.source_country`, `event.success`, `event.old_device_id`, `event.new_device_id`, `event.method`, `event.beneficiary.account_id`, `event.beneficiary.bank`, `event.beneficiary.name`, `event.ref_seq`, `event.verdict`.

A field the current event doesn't have is missing.

### 9.3 Features, full table

Key = what a past event must share with the current event. "Cur?" = whether the current event itself counts. Window is `[t − W, t]` inclusive. "Empty" = value when nothing counts.

**Naming traps:** window numbers and spellings are inconsistent on purpose (`f.card_30m` vs `f.card_max_30m`, `f.card_cnt_5m` vs `f.card_count_10m` vs `f.card_txn_15m`, `f.out_cnt_60m` vs `f.out_count_{N}m`, `f.failed_25m` vs `f.failed_logins_{N}m`). Map each phrase to exactly one row.

| Keyword | Measures | Event types counted | Key | Window | Cur? | Empty |
|---|---|---|---|---|---|---|
| `f.agents_90m` | # distinct `event.agent_id` | MFS_CASHOUT | account_id | 90 | **yes** | 0 |
| `f.bills_20m` | count | BILL_PAY | account_id | 20 | no | 0 |
| `f.card_30m` | count | CARD_TXN | card_id | 30 | no | 0 |
| `f.card_cnt_5m` | count | CARD_TXN | card_id | 5 | no | 0 |
| `f.card_count_10m` | count | CARD_TXN | card_id | 10 | no | 0 |
| `f.card_max_120m` | max `event.amount` | CARD_TXN | card_id | 120 | **yes** | missing |
| `f.card_max_30m` | max `event.amount` | CARD_TXN | card_id | 30 | no | missing |
| `f.card_txn_15m` | count | CARD_TXN | card_id | 15 | no | 0 |
| `f.cash_count_60m` | count | MFS_CASHOUT | **customer.id** | 60 | no | 0 |
| `f.cash_max_45m` | max `event.amount` | MFS_CASHOUT | account_id | 45 | no | missing |
| `f.cashouts_10m` | count | MFS_CASHOUT | account_id | 10 | no | 0 |
| `f.cp_senders_30m` | # distinct `event.account_id` | TRANSFER | counterparty.account_id | 30 | **yes** | 0 |
| `f.cust_amt_60m` | sum `event.amount` (events without amount skipped) | TRANSFER, LOGIN | customer.id | 60 | no | 0 |
| `f.dev_big_60m` | count where `event.amount >= 10000` | TRANSFER, MFS_CASHOUT | device_id | 60 | no | 0 |
| `f.dev_fail_30m` | count where `event.success == false` | LOGIN | device_id | 30 | no | 0 |
| `f.dev_people_60m` | # distinct `event.customer.id` | LOGIN, TRANSFER | device_id | 60 | no | 0 |
| `f.devices_60m` | # distinct `event.device_id` | LOGIN | customer.id | 60 | no | 0 |
| `f.failed_25m` | count where `success == false` | LOGIN | customer.id | 25 | no | 0 |
| `f.failed_logins_{N}m`, N ∈ {20, 30, 45, 60} | count where `success == false` | LOGIN | customer.id | N | no | 0 |
| `f.last_memo` | `event.memo` of latest earlier event | TRANSFER | account_id | none (all night) | no | missing |
| `f.last_out_memo` | `event.memo` of latest earlier event | TRANSFER, MFS_CASHOUT | account_id | none | no | missing |
| `f.last_reset_method` | `event.method` of latest earlier event | PASSWORD_RESET | customer.id | none | no | missing |
| `f.mins_since_device_change` | whole minutes (floor) since latest | DEVICE_CHANGE | customer.id | none | no | missing |
| `f.mins_since_fail` | whole minutes since latest login with `success == false` | LOGIN | customer.id | none | no | missing |
| `f.mins_since_login` | whole minutes since latest login with `success == true` | LOGIN | customer.id | none | no | missing |
| `f.mins_since_out` | whole minutes since latest | TRANSFER, MFS_CASHOUT, CARD_TXN, BILL_PAY | account_id | none | no | missing |
| `f.mins_since_reset` | whole minutes since latest | PASSWORD_RESET | customer.id | none | no | missing |
| `f.mins_since_sim_swap` | whole minutes since latest | SIM_SWAP | customer.id | none | no | missing |
| `f.new_device` | `event.new_device_id` of latest earlier | DEVICE_CHANGE | customer.id | none | no | missing |
| `f.out_cnt_60m` | count | TRANSFER, MFS_CASHOUT, CARD_TXN, BILL_PAY | account_id | 60 | no | 0 |
| `f.out_count_{N}m`, N ∈ {10, 15, 20, 25, 30} | count | TRANSFER, MFS_CASHOUT, CARD_TXN, BILL_PAY | account_id | N | no | 0 |
| `f.out_new_sum_90m` | sum `event.amount` where `counterparty.first_seen` missing/null | TRANSFER | account_id | 90 | no | 0 |
| `f.out_sum_30m_inc` | sum `event.amount` | TRANSFER, MFS_CASHOUT, CARD_TXN, BILL_PAY | account_id | 30 | **yes** | 0 |
| `f.out_sum_{N}m`, N ∈ {15, 30, 60, 90} | sum `event.amount` | TRANSFER, MFS_CASHOUT, CARD_TXN, BILL_PAY | account_id | N | no | 0 |
| `f.payers_60m` | # distinct `event.account_id` | TRANSFER | counterparty.account_id | 60 | no | 0 |
| `f.senders_15m` | # distinct `event.account_id` | TRANSFER | counterparty.account_id | 15 | **yes** | 0 |
| `f.senders_to_cp_60m` | # distinct `event.account_id` | TRANSFER | counterparty.account_id | 60 | **yes** | 0 |
| `f.small_card_10m` | count where `event.amount <= 100` | CARD_TXN | card_id | 10 | no | 0 |
| `f.tr_max_60m` | max `event.amount` | TRANSFER | account_id | 60 | no | missing |

Notes on the table:

- "Different values" features treat values of different types as different.
- "Cur? yes" means the current event also counts **if it qualifies** (right event type, has the key value, passes any filter).
- For `f.last_memo` / `f.last_out_memo` / `f.last_reset_method` / `f.new_device`: take the **latest** earlier qualifying event; if that event has no memo/method/new_device_id the result is **missing**. Do not skip back to an older event that has one.
- Per rule 3 of §8.6, if the current event lacks the key (e.g. `f.card_30m` on a TRANSFER with no `card_id`), the feature is missing → `null` in `facts`, and any non-`is_missing` leaf on it is false.
- `f.dev_big_60m` / `f.dev_people_60m` key on `device_id`. Per the documented field lists, `MFS_CASHOUT` carries no `device_id`, so such events have no value at that key; use whatever the actual event carries.

### 9.4 Outcome keywords

| Keyword | Said as |
|---|---|
| APPROVE / HOLD / DECLINE | "approve" / "hold" / "decline" |
| ACCOUNT_TAKEOVER | "account takeover" |
| MULE_ACTIVITY | "mule activity" |
| SOCIAL_ENGINEERING_SCAM | "social engineering scam" |
| CARD_TESTING | "card testing" |
| DORMANT_REACTIVATION | "dormant reactivation" |
| NONE | "no fraud reason" |
| freeze | "freeze the account" |
| stop | "don't check any further rules" |
| continue | "keep checking the rest" |

---

## 10. Scoring

Each graded field of each response is one check: HTTP status or error code, `decision`, `reason_codes`, `matched_rules`, `actions`, `balance_after`, and **every value inside `facts`**. Each check belongs to exactly one dimension.

| Dimension | Marks |
|---|---|
| Facts & features | 18 |
| Rule engine | 14 |
| Concurrency | 12 |
| Out-of-order handling | 12 |
| Consequences (Taka) | 12 |
| Ledger | 10 |
| Idempotency | 9 |
| Validation | 7 |
| Isolation | 6 |
| **Total** | **100** |

`dimension marks = marks × (checks passed in dimension / checks in dimension)`.

- **Graded against your own night.** After a wrong answer your night goes a different way. Every later answer is compared with what a *correct service would answer given your earlier answers*, so one mistake isn't counted again on every later event. A duplicate must repeat your own first answer.
- Rules are graded by effect. There is no separate mark for translating the English; a mistranslated rule loses marks wherever it changes a decision, reason, matched rule or fact.
- Each night is scored on its own; one bad night costs at most that night's checks.

### Taka saved (consequences)

On every night with fraud in it:

```
Saved = Taka of fraud you held or declined − 1.5 × Taka of legitimate payments you held or declined
Night Taka score = clamp(Saved_you / Saved_correct_service, 0, 1)
Consequence marks = average over fraud nights × 12
```

Declining everything scores 0. Applying the official rules exactly scores 1, even on nights where those rules miss some fraud or stop an honest customer. So: **do not add your own fraud logic; implement the official rules exactly.**

---

## 11. Reliability and hosting

| Item | Value | Type |
|---|---|---|
| Health | `GET /health` returns 200 within 90 s of grader's first call | Enforced |
| Per-request timeout | Every `/decide` answered within 8 s, including events you hold back | Enforced |
| Uptime | Up for the whole 48 h window, until 12 Dec 10:00 PM | Enforced |
| Load | Several nights at once, bursts of up to ~30 requests | Information |
| Hosting | Your choice and responsibility. A small free-tier instance is enough if the code is efficient | Guidance |

---

## 12. Night 0 (practice night P-03) — what it shows

`Night_Watch_Night_0.json` is **not** the test set (hidden nights use other accounts, rulesets, thresholds). It shows format and the desk's voice. Top-level keys: `night` (`"P-03"`), `path` (`"main"`), `waves`, `saved_reference` (`-22500.0`), `saved_if_answered` (`-22500.0`), `night_taka` (`null`), `deliveries[]` (each has `event`, `wave`, optional `block`, `status`, `body`).

Waves: `[{"kind":"ooo","order":[4,3]}]`. Seqs 3 and 4 form out-of-order block 0 and are sent as **4 then 3** (note `received_at` of seq 3 is later than seq 4's). In the JSON file the two deliveries are *listed* in seq order (3, 4); use `waves[].order` for the real send order. Both get plain ACK. Deliveries with `"wave":"seq"` are sent in order.

Setup: account `A-113` / customer `C-113`, opening balance 80000, `hold_capacity_per_hour` 5, `gap_timeout_ms` 1500, night 22:30 → 04:00.

| seq | ts | type | Notes | Expected |
|---|---|---|---|---|
| 1 | 22:30:00 | SESSION_START | ruleset R-1 with one rule R-ATO-02 | 200 ACK |
| 2 | 22:40:00 | LOGIN | failed, device D-ff02, geo Dhaka | 200 ACK |
| 3 | 23:03:00 | LOGIN | failed (arrives after seq 4 in the ooo block) | 200 ACK |
| 4 | 23:05:00 | SIM_SWAP | | 200 ACK |
| 5 | 23:10:00 | RULES_UPDATE | ruleset R-2 (R-ATO-02 reworded + new R-ATO-03) | 200 ACK |
| 6 | 23:20:00 | TRANSFER 15000 NPSB to new payee X-771 | | **200 HOLD**, `["ACCOUNT_TAKEOVER"]`, matched `["R-ATO-03"]`, `actions: []`, `balance_after: 65000` |
| 7 | 23:30:00 | SESSION_END | | 200 ACK |

Seq 6 expected body:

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
  "explanation": "HOLD by R-ATO-03 (ACCOUNT_TAKEOVER); facts: f.mins_since_sim_swap=15, counterparty.is_new=true, f.out_count_10m=0, f.failed_logins_45m=2."
}
```

Why: failed logins at 22:40 and 23:03 are both inside `[22:35, 23:20]` → `f.failed_logins_45m = 2` (this is the history-before-the-update rule: the feature was first read at seq 5 yet counts logins from before it). SIM swap at 23:05 → 15 min. R-ATO-02 does not match (amount 15000 < 50000 and `f.out_count_10m = 0`). R-ATO-03 matches (≥2 failed logins and SIM swap ≤ 60). It's a HOLD with `stop: false`, not a freeze. HOLD reserves 15000 → balance 65000. `facts` contain exactly the features/built-ins read by enabled rules (R-ATO-02 and R-ATO-03); no `event.*` echoes. `saved_reference = -22500` = −1.5 × 15000 (a legitimate payment held, no fraud caught).

### Rulesets of Night 0 as English and compiled

**R-1 (SESSION_START), R-ATO-02, priority 10:**
> "If the customer's SIM was swapped 60 minutes ago or less, and it's a transfer to a payee they have never paid before, and on top of both of those either the amount is 50000 Taka or more or the account has already sent 1 or more outgoing payments (transfers, MFS cash-outs, card payments or bill payments) in the 10 minutes before this one, then decline it as an account takeover, freeze the account, and don't check any further rules."

**R-2 (RULES_UPDATE seq 5), R-ATO-02 reworded, priority 10:**
> "Decline it as an account takeover and freeze the account when three things come together: the customer's latest SIM swap was 60 minutes ago or less, it's a transfer to a payee this customer has never paid before, and either the amount is at least 50000 Taka or this account already made at least 1 outgoing payment (a transfer, MFS cash-out, card payment or bill payment) in the 10 minutes before this one. Once that matches, don't check any further rules."

**R-2, R-ATO-03, priority 20:**
> "If the customer has failed to log in 2 or more times in the 45 minutes before this event, and their SIM was swapped 60 minutes ago or less, hold it for the analysts as an account takeover, and keep checking the rest."

Compiled form:

```json
[
  { "id": "R-ATO-02",
    "when": { "all": [
      { "fact": "f.mins_since_sim_swap", "op": "lte", "value": 60 },
      { "fact": "counterparty.is_new", "op": "eq", "value": true },
      { "any": [ { "fact": "event.amount", "op": "gte", "value": 50000 },
                 { "fact": "f.out_count_10m", "op": "gte", "value": 1 } ] } ] },
    "then": { "decision": "DECLINE", "reason": "ACCOUNT_TAKEOVER", "freeze": true },
    "stop": true },
  { "id": "R-ATO-03",
    "when": { "all": [
      { "fact": "f.failed_logins_45m", "op": "gte", "value": 2 },
      { "fact": "f.mins_since_sim_swap", "op": "lte", "value": 60 } ] },
    "then": { "decision": "HOLD", "reason": "ACCOUNT_TAKEOVER" },
    "stop": false }
]
```

Non-money events (SESSION_START, LOGIN, SIM_SWAP, RULES_UPDATE, SESSION_END) in Night 0 all return the plain ACK (no `facts`, no `balance_after`).

---

## 13. [GAP] Things the documents do not specify

Resolve these deliberately, and keep them isolated in code so they are easy to change. None of this is official.

1. **How multiple matched rules combine into the final decision/reasons.** The docs say rules are evaluated in priority order, matched ids go to `matched_rules` in evaluation order, `stop` halts further evaluation, `reason_codes` come "from the matched rules", and freeze applies if the final decision is DECLINE and "any matched DECLINE rule" has freeze. They never say whether the final `decision` is the last match, the most severe, or the first. Night 0 only exercises a single match. A plausible reading is "last matched rule's decision wins, `reason_codes` lists matched rules' reasons in order", but this is unverified. The Participant Guidelines (not provided) may cover it.
2. **Exact `reason_codes` list when several rules match** (one entry per matched rule? de-duplicated?). Same caveat as above.
3. **Order of validation checks** when a request has exactly one problem (docs say each invalid test event has exactly one problem, so order rarely matters). [SUGGESTION] JSON parse → is an object → `type` known → required fields/types → session known → account known.
4. **When the gap timer starts** and what "the night has moved past its seq" means exactly. [SUGGESTION] Buffer by seq per session; when seq `k` is missing but a later seq is buffered, start a `gap_timeout_ms` timer; process in order as soon as `k` arrives; on expiry mark `k` as given up and continue with the next buffered seq. Any later arrival of `k` (≥4 s later per the docs) → `409 STALE_SEQ`.
5. **`counterparty.confirmed_fraud` before any verdict.** The docs describe it as a boolean on transfers. [SUGGESTION] treat as `false` (present), not missing, until a FRAUD verdict.
6. **What `facts` contains when the event reaches the rule engine but a rule reads a built-in that does not apply** (e.g. `counterparty.is_new` on a CARD_TXN): per the docs, `null`.
7. **Hold-capacity bucket key.** Docs say "each hour by the Dhaka clock in which the held events happened". [SUGGESTION] key by `(date, hour)` of the event `ts`.
8. **Processing after `SESSION_END`.** Not described.
9. **Rule text variants in the hidden set.** Hidden nights use the same conventions with other wording, rules, and thresholds. Plan for rephrasing, outcome-first/last, multi-sentence rules, nested groups up to 5 levels, rules that read undefined things (must compile to a missing fact, not fail), and disabled rules.

---

## 14. Implementation guidance [SUGGESTION — not official]

**Architecture**

- Per-session state object guarded by a per-session lock (or single-writer queue): `next_seq`, buffered out-of-order events, stored responses by seq (with a hash of payload for `PAYLOAD_MISMATCH`), balances (available), open holds (seq → account, amount, receiver), frozen set, fraud-payee set, hold-capacity counters per hour, current compiled ruleset, full history list for features.
- Process strictly in seq order even when requests arrive concurrently. Park the HTTP handler (async wait) until its seq is processed or given up, staying under the 8 s limit.
- Idempotency: key `(session_id, seq)`. Same payload → return the stored response (including a stored 422). Different payload → 409 `PAYLOAD_MISMATCH`.
- 400s must not mutate state or consume the seq.
- Compile rule text when `SESSION_START`/`RULES_UPDATE` is processed, cache by text hash. Compilation must be fast and deterministic, and safe to run under the 8 s timeout. A hand-written parser is faster and more reliable than an LLM call; an LLM can be a fallback. Validate the LLM output against the compiled-rule schema and the keyword table (unknown keyword → fact that is always missing, never an error).
- Features: compute lazily and only for names enabled rules read; evaluate from history filtered by type/key/window. History includes all processed events, whatever their decision, and from before the ruleset that first reads the feature.
- Use 64-bit integers. Timestamps parse with the fixed `+06:00` offset; `txn.hour` is the hour of `ts`; `first_seen_days` is the calendar-day difference in Dhaka.
- Use `floor(amount * 100 / max(1, avg_monthly_out))` with integer arithmetic.
- `contains_any`: NFC-normalize and lower-case both sides, then substring test.
- Fail-safe: always answer within a few seconds and with valid JSON, even on internal errors.

**Test harness to build first**

1. Replay `Night_Watch_Night_0.json` (Appendix A): send per `waves` order, compare status and body (graded fields only). Seq 6 must match exactly.
2. Duplicates: resend seq 6, expect the identical stored response. Resend with a changed amount, expect 409 `PAYLOAD_MISMATCH`.
3. Out-of-order: send 4 before 3; both ACK; the response to 4 is returned after 3 is in.
4. Dropped event: skip a seq, expect a `gap_timeout_ms` wait then continued processing; late copy → 409 `STALE_SEQ`.
5. Concurrency: fire ~30 simultaneous debits on one account; no overdraft, balance consistent.
6. Pipeline: frozen account, insufficient funds, hold-capacity exceeded (`HOLD_CAPACITY_EXCEEDED`, `matched_rules` unchanged, capacity not consumed), freeze action, FRAUD/LEGIT verdict money effects including INTERNAL credit and payee fraud marking.
7. Rules: every operator, missing-fact semantics (`neq`/`not_in` on missing = false, `not` flips it), strict types, empty `all`/`any`, priority/id tie-break, disabled rules, `stop` semantics.
8. Features: window boundary inclusion at exactly `t − W`, current-event inclusion flags, key-missing → null, history across a `RULES_UPDATE`.
9. Validation: each 400 code, 422 only on SESSION_START/RULES_UPDATE.

**Submission checklist:** public HTTPS URL, `/health` OK, repo link (public or shared with organizer), explanation video, service kept up until 12 Dec 10:00 PM, no commits or redeploys after 10:00 PM on 10 Dec.

---

## Appendix A — `Night_Watch_Night_0.json` (verbatim)

See the fenced block below (identical to the file in the zip, re-indented).

```json
{
  "night": "P-03",
  "path": "main",
  "waves": [
    {
      "kind": "ooo",
      "order": [
        4,
        3
      ]
    }
  ],
  "saved_reference": -22500.0,
  "saved_if_answered": -22500.0,
  "night_taka": null,
  "deliveries": [
    {
      "event": {
        "session_id": "S-014",
        "seq": 1,
        "received_at": "2026-12-10T22:30:00+06:00",
        "ts": "2026-12-10T22:30:00+06:00",
        "type": "SESSION_START",
        "config": {
          "night_start": "2026-12-10T22:30:00+06:00",
          "night_end": "2026-12-11T04:00:00+06:00",
          "hold_capacity_per_hour": 5,
          "gap_timeout_ms": 1500,
          "accounts": [
            {
              "account_id": "A-113",
              "customer_id": "C-113",
              "balance": 80000
            }
          ],
          "rules": {
            "version": "R-1",
            "default": {
              "decision": "APPROVE",
              "reason": "NONE"
            },
            "rules": [
              {
                "id": "R-ATO-02",
                "priority": 10,
                "enabled": true,
                "text": "If the customer's SIM was swapped 60 minutes ago or less, and it's a transfer to a payee they have never paid before, and on top of both of those either the amount is 50000 Taka or more or the account has already sent 1 or more outgoing payments (transfers, MFS cash-outs, card payments or bill payments) in the 10 minutes before this one, then decline it as an account takeover, freeze the account, and don't check any further rules."
              }
            ]
          }
        }
      },
      "wave": "seq",
      "status": 200,
      "body": {
        "decision": "ACK",
        "reason_codes": [
          "NONE"
        ],
        "matched_rules": [],
        "actions": []
      }
    },
    {
      "event": {
        "session_id": "S-014",
        "seq": 2,
        "received_at": "2026-12-10T22:40:02+06:00",
        "ts": "2026-12-10T22:40:00+06:00",
        "type": "LOGIN",
        "customer": {
          "id": "C-113",
          "segment": "SALARIED",
          "age_band": "26-35",
          "avg_monthly_out": 30000,
          "home_geo": "Rajshahi",
          "account_age_days": 1460,
          "last_active_days": 1
        },
        "device_id": "D-ff02",
        "geo": "Dhaka",
        "success": false
      },
      "wave": "seq",
      "status": 200,
      "body": {
        "decision": "ACK",
        "reason_codes": [
          "NONE"
        ],
        "matched_rules": [],
        "actions": []
      }
    },
    {
      "event": {
        "session_id": "S-014",
        "seq": 3,
        "received_at": "2026-12-10T23:06:10+06:00",
        "ts": "2026-12-10T23:03:00+06:00",
        "type": "LOGIN",
        "customer": {
          "id": "C-113",
          "segment": "SALARIED",
          "age_band": "26-35",
          "avg_monthly_out": 30000,
          "home_geo": "Rajshahi",
          "account_age_days": 1460,
          "last_active_days": 1
        },
        "device_id": "D-ff02",
        "geo": "Dhaka",
        "success": false
      },
      "wave": "ooo",
      "block": 0,
      "status": 200,
      "body": {
        "decision": "ACK",
        "reason_codes": [
          "NONE"
        ],
        "matched_rules": [],
        "actions": []
      }
    },
    {
      "event": {
        "session_id": "S-014",
        "seq": 4,
        "received_at": "2026-12-10T23:05:04+06:00",
        "ts": "2026-12-10T23:05:00+06:00",
        "type": "SIM_SWAP",
        "customer": {
          "id": "C-113",
          "segment": "SALARIED",
          "age_band": "26-35",
          "avg_monthly_out": 30000,
          "home_geo": "Rajshahi",
          "account_age_days": 1460,
          "last_active_days": 1
        }
      },
      "wave": "ooo",
      "block": 0,
      "status": 200,
      "body": {
        "decision": "ACK",
        "reason_codes": [
          "NONE"
        ],
        "matched_rules": [],
        "actions": []
      }
    },
    {
      "event": {
        "session_id": "S-014",
        "seq": 5,
        "received_at": "2026-12-10T23:10:00+06:00",
        "ts": "2026-12-10T23:10:00+06:00",
        "type": "RULES_UPDATE",
        "rules": {
          "version": "R-2",
          "default": {
            "decision": "APPROVE",
            "reason": "NONE"
          },
          "rules": [
            {
              "id": "R-ATO-02",
              "priority": 10,
              "enabled": true,
              "text": "Decline it as an account takeover and freeze the account when three things come together: the customer's latest SIM swap was 60 minutes ago or less, it's a transfer to a payee this customer has never paid before, and either the amount is at least 50000 Taka or this account already made at least 1 outgoing payment (a transfer, MFS cash-out, card payment or bill payment) in the 10 minutes before this one. Once that matches, don't check any further rules."
            },
            {
              "id": "R-ATO-03",
              "priority": 20,
              "enabled": true,
              "text": "If the customer has failed to log in 2 or more times in the 45 minutes before this event, and their SIM was swapped 60 minutes ago or less, hold it for the analysts as an account takeover, and keep checking the rest."
            }
          ]
        }
      },
      "wave": "seq",
      "status": 200,
      "body": {
        "decision": "ACK",
        "reason_codes": [
          "NONE"
        ],
        "matched_rules": [],
        "actions": []
      }
    },
    {
      "event": {
        "session_id": "S-014",
        "seq": 6,
        "received_at": "2026-12-10T23:20:03+06:00",
        "ts": "2026-12-10T23:20:00+06:00",
        "type": "TRANSFER",
        "customer": {
          "id": "C-113",
          "segment": "SALARIED",
          "age_band": "26-35",
          "avg_monthly_out": 30000,
          "home_geo": "Rajshahi",
          "account_age_days": 1460,
          "last_active_days": 1
        },
        "account_id": "A-113",
        "rail": "NPSB",
        "device_id": "D-ff02",
        "geo": "Dhaka",
        "counterparty": {
          "account_id": "X-771",
          "bank": "Eastern Bank",
          "name": "Rakib Traders",
          "first_seen": null
        },
        "amount": 15000,
        "memo": "invest bonus"
      },
      "wave": "seq",
      "status": 200,
      "body": {
        "decision": "HOLD",
        "reason_codes": [
          "ACCOUNT_TAKEOVER"
        ],
        "matched_rules": [
          "R-ATO-03"
        ],
        "actions": [],
        "balance_after": 65000,
        "facts": {
          "f.mins_since_sim_swap": 15,
          "counterparty.is_new": true,
          "f.out_count_10m": 0,
          "f.failed_logins_45m": 2
        },
        "explanation": "HOLD by R-ATO-03 (ACCOUNT_TAKEOVER); facts: f.mins_since_sim_swap=15, counterparty.is_new=true, f.out_count_10m=0, f.failed_logins_45m=2."
      }
    },
    {
      "event": {
        "session_id": "S-014",
        "seq": 7,
        "received_at": "2026-12-10T23:30:00+06:00",
        "ts": "2026-12-10T23:30:00+06:00",
        "type": "SESSION_END"
      },
      "wave": "seq",
      "status": 200,
      "body": {
        "decision": "ACK",
        "reason_codes": [
          "NONE"
        ],
        "matched_rules": [],
        "actions": []
      }
    }
  ]
}
```
