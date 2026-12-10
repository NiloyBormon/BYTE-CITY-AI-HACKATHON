# Manual test plan

Copy-paste cases for checking the deployed service by hand.

Set the base URL once, then run the cases in order:

```bash
URL=https://byte-city-ai-hackathon-b5p7.onrender.com
```

Use a **fresh `session_id` per case group** — sessions are independent, and a
session id you reuse will collide with an earlier case.

| Group | What it covers | Session id |
| --- | --- | --- |
| 1 | Health and the landing page | — |
| 2 | The nine error codes | `T-ERR` |
| 3 | The four decisions | `T-DEC` |
| 4 | Idempotency and conflicts | `T-IDEM` |
| 5 | Ordering and the gap timer | `T-ORDER` |
| 6 | The rule engine | `T-RULE` |
| 7 | The ledger, freeze and hold capacity | `T-BANK` |
| 8 | Analyst verdicts | `T-VERD` |
| 9 | Session isolation | `T-ISO-A` / `T-ISO-B` |
| 10 | Rules updates | `T-RU` |

---

## 1. Health and the landing page

```bash
curl -s $URL/health
```
**Expect** `{"status":"ok"}`

```bash
curl -s -o /dev/null -w "%{http_code} %{content_type}\n" $URL/
```
**Expect** `200 text/html; charset=utf-8` — the landing page

```bash
curl -s $URL/nope
```
**Expect** `{"error":"NOT_FOUND"}`

---

## 2. The nine error codes

Start a session first (seq 1), then send the invalid events. Each invalid
event changes no state and does not take its seq's turn.

```bash
curl -s -X POST $URL/decide -H 'content-type: application/json' -d '{
  "session_id":"T-ERR","seq":1,"ts":"2026-12-10T22:30:00+06:00","type":"SESSION_START",
  "config":{"accounts":[{"account_id":"A-1","customer_id":"C-1","balance":80000}],
  "rules":{"version":"R-1","default":{"decision":"APPROVE","reason":"NONE"},"rules":[]}}}'
```
**Expect** `{"decision":"ACK",...}`

### MALFORMED_JSON — the body is not JSON
```bash
curl -s -X POST $URL/decide -H 'content-type: application/json' -d 'this is not json'
```
**Expect** `{"error":"MALFORMED_JSON"}`

### MISSING_FIELD — a required field is absent
```bash
curl -s -X POST $URL/decide -H 'content-type: application/json' -d '{
  "session_id":"T-ERR","seq":2,"ts":"2026-12-10T22:31:00+06:00","type":"TRANSFER",
  "account_id":"A-1","customer":{"id":"C-1"}}'
```
**Expect** `{"error":"MISSING_FIELD"}` — the transfer is missing `amount`, `rail`, `device_id`, `geo` and `counterparty`

### INVALID_FIELD — a field has the wrong type or an unknown value
```bash
curl -s -X POST $URL/decide -H 'content-type: application/json' -d '{
  "session_id":"T-ERR","seq":2,"ts":"2026-12-10T22:31:00+06:00","type":"TRANSFER",
  "account_id":"A-1","customer":{"id":"C-1"},"amount":100,"rail":"NOT_A_RAIL",
  "device_id":"D-1","geo":"Dhaka","counterparty":{"account_id":"X-1"}}'
```
**Expect** `{"error":"INVALID_FIELD"}` — `rail` must be NPSB, BEFTN, RTGS or INTERNAL

### UNKNOWN_TYPE — the event type does not exist
```bash
curl -s -X POST $URL/decide -H 'content-type: application/json' -d '{
  "session_id":"T-ERR","seq":2,"ts":"2026-12-10T22:31:00+06:00","type":"TELEPORT"}'
```
**Expect** `{"error":"UNKNOWN_TYPE"}`

### UNKNOWN_SESSION — no SESSION_START for this session id
```bash
curl -s -X POST $URL/decide -H 'content-type: application/json' -d '{
  "session_id":"NO-SUCH-SESSION","seq":1,"ts":"2026-12-10T22:31:00+06:00","type":"SESSION_END"}'
```
**Expect** `{"error":"UNKNOWN_SESSION"}`

### UNKNOWN_ACCOUNT — the account is not in config.accounts
```bash
curl -s -X POST $URL/decide -H 'content-type: application/json' -d '{
  "session_id":"T-ERR","seq":2,"ts":"2026-12-10T22:31:00+06:00","type":"TRANSFER",
  "account_id":"A-NOT-MINE","customer":{"id":"C-1"},"amount":100,"rail":"NPSB",
  "device_id":"D-1","geo":"Dhaka","counterparty":{"account_id":"X-1"}}'
```
**Expect** `{"error":"UNKNOWN_ACCOUNT"}`

### PAYLOAD_MISMATCH — same seq, different body (409)
See group 4.

### STALE_SEQ — a seq that was already passed (409)
See group 5.

### COMPILATION_FAILED (422)
The spec says this is **never** the expected answer. The compiler is
permissive: an unrecognised phrase becomes a missing fact, not an error.
Skip this one.

---

## 3. The four decisions

Start a session with a balance of 80000 and one rule set.

```bash
curl -s -X POST $URL/decide -H 'content-type: application/json' -d '{
  "session_id":"T-DEC","seq":1,"ts":"2026-12-10T22:30:00+06:00","type":"SESSION_START",
  "config":{"accounts":[{"account_id":"A-1","customer_id":"C-1","balance":80000}],
  "rules":{"version":"R-1","default":{"decision":"APPROVE","reason":"NONE"},"rules":[]}}}'
```
**Expect** `{"decision":"ACK","reason_codes":["NONE"],"matched_rules":[],"actions":[]}`

### ACK — a non-money event
```bash
curl -s -X POST $URL/decide -H 'content-type: application/json' -d '{
  "session_id":"T-DEC","seq":2,"ts":"2026-12-10T22:31:00+06:00","type":"LOGIN",
  "customer":{"id":"C-1"},"device_id":"D-1","geo":"Dhaka","success":true}'
```
**Expect** `{"decision":"ACK",...}`

### APPROVE — money out, no rule matches
```bash
curl -s -X POST $URL/decide -H 'content-type: application/json' -d '{
  "session_id":"T-DEC","seq":3,"ts":"2026-12-10T22:32:00+06:00","type":"TRANSFER",
  "account_id":"A-1","customer":{"id":"C-1"},"amount":5000,"rail":"NPSB",
  "device_id":"D-1","geo":"Dhaka","counterparty":{"account_id":"X-1","name":"Shop"}}'
```
**Expect** `{"decision":"APPROVE",...,"balance_after":75000,...}`

### APPROVE — money in is credited
```bash
curl -s -X POST $URL/decide -H 'content-type: application/json' -d '{
  "session_id":"T-DEC","seq":4,"ts":"2026-12-10T22:33:00+06:00","type":"SALARY_CREDIT",
  "account_id":"A-1","customer":{"id":"C-1"},"amount":20000,"source":"ACME Corp"}'
```
**Expect** `{"decision":"APPROVE",...,"balance_after":95000,...}`

### DECLINE — insufficient funds
```bash
curl -s -X POST $URL/decide -H 'content-type: application/json' -d '{
  "session_id":"T-DEC","seq":5,"ts":"2026-12-10T22:34:00+06:00","type":"TRANSFER",
  "account_id":"A-1","customer":{"id":"C-1"},"amount":999999,"rail":"NPSB",
  "device_id":"D-1","geo":"Dhaka","counterparty":{"account_id":"X-1","name":"Shop"}}'
```
**Expect** `{"decision":"DECLINE","reason_codes":["INSUFFICIENT_FUNDS"],...}` and `balance_after` unchanged

### HOLD — see group 6

---

## 4. Idempotency and conflicts

```bash
curl -s -X POST $URL/decide -H 'content-type: application/json' -d '{
  "session_id":"T-IDEM","seq":1,"ts":"2026-12-10T22:30:00+06:00","type":"SESSION_START",
  "config":{"accounts":[{"account_id":"A-1","customer_id":"C-1","balance":80000}],
  "rules":{"version":"R-1","default":{"decision":"APPROVE","reason":"NONE"},"rules":[]}}}'
```

Send the same transfer twice — the second must be byte-identical and must not
move money again:

```bash
XFER='{"session_id":"T-IDEM","seq":2,"ts":"2026-12-10T22:31:00+06:00","type":"TRANSFER","account_id":"A-1","customer":{"id":"C-1"},"amount":5000,"rail":"NPSB","device_id":"D-1","geo":"Dhaka","counterparty":{"account_id":"X-1","name":"Shop"}}'

curl -s -X POST $URL/decide -H 'content-type: application/json' -d "$XFER"; echo
curl -s -X POST $URL/decide -H 'content-type: application/json' -d "$XFER"; echo
```
**Expect** two identical responses, both with `balance_after: 75000`

Now the same seq with a different amount:

```bash
curl -s -X POST $URL/decide -H 'content-type: application/json' -d "${XFER/5000/6000}"
```
**Expect** `{"error":"PAYLOAD_MISMATCH"}`

---

## 5. Ordering and the gap timer

### Out-of-order delivery — send seq 3 before seq 2

Start a session, then send these two **in parallel** (run them in two
terminals, or with `&`):

```bash
curl -s -X POST $URL/decide -H 'content-type: application/json' -d '{
  "session_id":"T-ORDER","seq":1,"ts":"2026-12-10T22:30:00+06:00","type":"SESSION_START",
  "config":{"accounts":[{"account_id":"A-1","customer_id":"C-1","balance":80000}],
  "rules":{"version":"R-1","default":{"decision":"APPROVE","reason":"NONE"},"rules":[]},
  "gap_timeout_ms":1500}}'
```

```bash
# seq 3 first
curl -s -X POST $URL/decide -H 'content-type: application/json' -d '{
  "session_id":"T-ORDER","seq":3,"ts":"2026-12-10T22:33:00+06:00","type":"SIM_SWAP",
  "customer":{"id":"C-1"}}' &

# seq 2 immediately after
curl -s -X POST $URL/decide -H 'content-type: application/json' -d '{
  "session_id":"T-ORDER","seq":2,"ts":"2026-12-10T22:32:00+06:00","type":"LOGIN",
  "customer":{"id":"C-1"},"device_id":"D-1","geo":"Dhaka","success":true}' &

wait
```
**Expect** both answer `200` with `{"decision":"ACK",...}`. The seq 3 request
waits for seq 2, then is processed in order. Neither should time out.

### The gap timer — a seq that never arrives

```bash
curl -s -X POST $URL/decide -H 'content-type: application/json' -d '{
  "session_id":"T-ORDER","seq":5,"ts":"2026-12-10T22:36:00+06:00","type":"SIM_SWAP",
  "customer":{"id":"C-1"}}'
```
**Expect** `200` after about 1.5 seconds (the gap timeout), with the missing
seq 4 skipped.

Sending seq 4 afterwards is now stale:

```bash
curl -s -X POST $URL/decide -H 'content-type: application/json' -d '{
  "session_id":"T-ORDER","seq":4,"ts":"2026-12-10T22:34:00+06:00","type":"LOGIN",
  "customer":{"id":"C-1"},"device_id":"D-1","geo":"Dhaka","success":true}'
```
**Expect** `{"error":"STALE_SEQ"}`

---

## 6. The rule engine

Two failed logins, a SIM swap, then a transfer. The rule reads the failed
login count and the minutes since the swap.

```bash
curl -s -X POST $URL/decide -H 'content-type: application/json' -d '{
  "session_id":"T-RULE","seq":1,"ts":"2026-12-10T22:30:00+06:00","type":"SESSION_START",
  "config":{"accounts":[{"account_id":"A-1","customer_id":"C-1","balance":80000}],
  "rules":{"version":"R-1","default":{"decision":"APPROVE","reason":"NONE"},"rules":[
   {"id":"R-ATO-03","priority":20,"enabled":true,"text":"If the customer has failed to log in 2 or more times in the 45 minutes before this event, and their SIM was swapped 60 minutes ago or less, hold it for the analysts as an account takeover, and keep checking the rest."}]}}}'
```
**Expect** `{"decision":"ACK",...}`

```bash
curl -s -X POST $URL/decide -H 'content-type: application/json' -d '{
  "session_id":"T-RULE","seq":2,"ts":"2026-12-10T22:32:00+06:00","type":"LOGIN",
  "customer":{"id":"C-1"},"device_id":"D-1","geo":"Dhaka","success":false}'
```
**Expect** `{"decision":"ACK",...}`

```bash
curl -s -X POST $URL/decide -H 'content-type: application/json' -d '{
  "session_id":"T-RULE","seq":3,"ts":"2026-12-10T22:33:00+06:00","type":"LOGIN",
  "customer":{"id":"C-1"},"device_id":"D-1","geo":"Dhaka","success":false}'
```
**Expect** `{"decision":"ACK",...}`

```bash
curl -s -X POST $URL/decide -H 'content-type: application/json' -d '{
  "session_id":"T-RULE","seq":4,"ts":"2026-12-10T22:34:00+06:00","type":"SIM_SWAP",
  "customer":{"id":"C-1"}}'
```
**Expect** `{"decision":"ACK",...}`

Now the transfer that should trip the rule:

```bash
curl -s -X POST $URL/decide -H 'content-type: application/json' -d '{
  "session_id":"T-RULE","seq":5,"ts":"2026-12-10T22:35:00+06:00","type":"TRANSFER",
  "account_id":"A-1","customer":{"id":"C-1","segment":"SALARIED","age_band":"26-35","avg_monthly_out":30000,"home_geo":"Rajshahi"},
  "amount":15000,"rail":"NPSB","device_id":"D-ff02","geo":"Dhaka",
  "counterparty":{"account_id":"X-771","bank":"Eastern Bank","name":"Rakib Traders","first_seen":null},
  "memo":"invest bonus"}'
```
**Expect**
```json
{
  "decision": "HOLD",
  "reason_codes": ["ACCOUNT_TAKEOVER"],
  "matched_rules": ["R-ATO-03"],
  "actions": [],
  "balance_after": 65000,
  "facts": { "f.failed_logins_45m": 2, "f.mins_since_sim_swap": 1 }
}
```
`balance_after` is 65000, not 55000 — the amount is **reserved**, not debited.

### A DECLINE with a freeze

```bash
curl -s -X POST $URL/decide -H 'content-type: application/json' -d '{
  "session_id":"T-RULE","seq":6,"ts":"2026-12-10T22:36:00+06:00","type":"RULES_UPDATE",
  "rules":{"version":"R-2","default":{"decision":"APPROVE","reason":"NONE"},"rules":[
   {"id":"R-FRZ","priority":5,"enabled":true,"text":"If the customer SIM was swapped 60 minutes ago or less, then decline it as an account takeover and freeze the account."}]}}'
```
**Expect** `{"decision":"ACK",...}`

```bash
curl -s -X POST $URL/decide -H 'content-type: application/json' -d '{
  "session_id":"T-RULE","seq":7,"ts":"2026-12-10T22:37:00+06:00","type":"TRANSFER",
  "account_id":"A-1","customer":{"id":"C-1"},"amount":100,"rail":"NPSB",
  "device_id":"D-1","geo":"Dhaka","counterparty":{"account_id":"X-1","name":"Shop"}}'
```
**Expect**
```json
{
  "decision": "DECLINE",
  "reason_codes": ["ACCOUNT_TAKEOVER"],
  "matched_rules": ["R-FRZ"],
  "actions": [{ "type": "FREEZE", "account_id": "A-1" }]
}
```

Now the account is frozen, so any money out is declined:

```bash
curl -s -X POST $URL/decide -H 'content-type: application/json' -d '{
  "session_id":"T-RULE","seq":8,"ts":"2026-12-10T22:38:00+06:00","type":"TRANSFER",
  "account_id":"A-1","customer":{"id":"C-1"},"amount":100,"rail":"NPSB",
  "device_id":"D-1","geo":"Dhaka","counterparty":{"account_id":"X-1","name":"Shop"}}'
```
**Expect** `{"decision":"DECLINE","reason_codes":["ACCOUNT_FROZEN"],...}`

Money **in** is still credited into a frozen account:

```bash
curl -s -X POST $URL/decide -H 'content-type: application/json' -d '{
  "session_id":"T-RULE","seq":9,"ts":"2026-12-10T22:39:00+06:00","type":"SALARY_CREDIT",
  "account_id":"A-1","customer":{"id":"C-1"},"amount":5000,"source":"ACME Corp"}'
```
**Expect** `{"decision":"APPROVE",...,"balance_after":70000,...}` — the balance
was 65000 after the hold, and the credit added 5000

---

## 7. The ledger and hold capacity

Start a session with `hold_capacity_per_hour: 2` so the third hold in the
same hour runs out of capacity.

```bash
curl -s -X POST $URL/decide -H 'content-type: application/json' -d '{
  "session_id":"T-BANK","seq":1,"ts":"2026-12-10T22:30:00+06:00","type":"SESSION_START",
  "config":{"hold_capacity_per_hour":2,"accounts":[{"account_id":"A-1","customer_id":"C-1","balance":80000}],
  "rules":{"version":"R-1","default":{"decision":"APPROVE","reason":"NONE"},"rules":[
   {"id":"R-HOLD","priority":10,"enabled":true,"text":"If the amount is 1000 Taka or more, then hold it for the analysts as a suspicious payment."}]}}}'
```

Send three transfers of 1000 or more, one after another:

```bash
for i in 2 3 4; do
curl -s -X POST $URL/decide -H 'content-type: application/json' -d "{
  \"session_id\":\"T-BANK\",\"seq\":$i,\"ts\":\"2026-12-10T22:3$i:00+06:00\",\"type\":\"TRANSFER\",
  \"account_id\":\"A-1\",\"customer\":{\"id\":\"C-1\"},\"amount\":1000,\"rail\":\"NPSB\",
  \"device_id\":\"D-1\",\"geo\":\"Dhaka\",\"counterparty\":{\"account_id\":\"X-1\",\"name\":\"Shop\"}}"
echo
done
```
**Expect** the first two are `HOLD`, the third is
`{"decision":"APPROVE","reason_codes":["HOLD_CAPACITY_EXCEEDED"],...}`

The balance reflects all three: 80000 − 1000 − 1000 − 1000 = **77000**. The
first two were reserved and the third was debited, so all three left the
available balance.

---

## 8. Analyst verdicts

Start a session, make a hold, then resolve it.

```bash
curl -s -X POST $URL/decide -H 'content-type: application/json' -d '{
  "session_id":"T-VERD","seq":1,"ts":"2026-12-10T22:30:00+06:00","type":"SESSION_START",
  "config":{"accounts":[{"account_id":"A-1","customer_id":"C-1","balance":80000}],
  "rules":{"version":"R-1","default":{"decision":"APPROVE","reason":"NONE"},"rules":[
   {"id":"R-HOLD","priority":10,"enabled":true,"text":"If the amount is 1000 Taka or more, then hold it for the analysts as a suspicious payment."}]}}}'
```

```bash
curl -s -X POST $URL/decide -H 'content-type: application/json' -d '{
  "session_id":"T-VERD","seq":2,"ts":"2026-12-10T22:31:00+06:00","type":"TRANSFER",
  "account_id":"A-1","customer":{"id":"C-1"},"amount":5000,"rail":"NPSB",
  "device_id":"D-1","geo":"Dhaka","counterparty":{"account_id":"X-771","name":"Rakib Traders"}}'
```
**Expect** `HOLD`, `balance_after: 75000` (reserved, not debited)

### LEGIT — the reserved money becomes a final debit
```bash
curl -s -X POST $URL/decide -H 'content-type: application/json' -d '{
  "session_id":"T-VERD","seq":3,"ts":"2026-12-10T22:40:00+06:00","type":"ANALYST_VERDICT",
  "ref_seq":2,"verdict":"LEGIT"}'
```
**Expect** `{"decision":"ACK",...}`. The balance stays 75000 — the money already
left the available balance at the hold, and LEGIT makes it final.

### FRAUD — the reservation is released
Use a new session for this one, because the hold above is already resolved.

```bash
curl -s -X POST $URL/decide -H 'content-type: application/json' -d '{
  "session_id":"T-VERD2","seq":1,"ts":"2026-12-10T22:30:00+06:00","type":"SESSION_START",
  "config":{"accounts":[{"account_id":"A-1","customer_id":"C-1","balance":80000}],
  "rules":{"version":"R-1","default":{"decision":"APPROVE","reason":"NONE"},"rules":[
   {"id":"R-HOLD","priority":10,"enabled":true,"text":"If the amount is 1000 Taka or more, then hold it for the analysts as a suspicious payment."}]}}}'

curl -s -X POST $URL/decide -H 'content-type: application/json' -d '{
  "session_id":"T-VERD2","seq":2,"ts":"2026-12-10T22:31:00+06:00","type":"TRANSFER",
  "account_id":"A-1","customer":{"id":"C-1"},"amount":5000,"rail":"NPSB",
  "device_id":"D-1","geo":"Dhaka","counterparty":{"account_id":"X-771","name":"Rakib Traders"}}'

curl -s -X POST $URL/decide -H 'content-type: application/json' -d '{
  "session_id":"T-VERD2","seq":3,"ts":"2026-12-10T22:40:00+06:00","type":"ANALYST_VERDICT",
  "ref_seq":2,"verdict":"FRAUD"}'
```
**Expect** the transfer is `HOLD` with `balance_after: 75000`, and after the
FRAUD verdict the reservation is released, so the balance is back at **80000**.
A later transfer of 100 then shows **79900**, because that transfer of its own
was debited.

---

## 9. Session isolation

Two sessions must not see each other. Start both, give them different
balances, then spend from each.

```bash
for S in T-ISO-A T-ISO-B; do
curl -s -X POST $URL/decide -H 'content-type: application/json' -d "{
  \"session_id\":\"$S\",\"seq\":1,\"ts\":\"2026-12-10T22:30:00+06:00\",\"type\":\"SESSION_START\",
  \"config\":{\"accounts\":[{\"account_id\":\"A-1\",\"customer_id\":\"C-1\",\"balance\":80000}],
  \"rules\":{\"version\":\"R-1\",\"default\":{\"decision\":\"APPROVE\",\"reason\":\"NONE\"},\"rules\":[]}}}"
done
```

```bash
# spend 5000 from A only
curl -s -X POST $URL/decide -H 'content-type: application/json' -d '{
  "session_id":"T-ISO-A","seq":2,"ts":"2026-12-10T22:31:00+06:00","type":"TRANSFER",
  "account_id":"A-1","customer":{"id":"C-1"},"amount":5000,"rail":"NPSB",
  "device_id":"D-1","geo":"Dhaka","counterparty":{"account_id":"X-1","name":"Shop"}}'
```
**Expect** `balance_after: 75000`

```bash
# spend 1000 from B
curl -s -X POST $URL/decide -H 'content-type: application/json' -d '{
  "session_id":"T-ISO-B","seq":2,"ts":"2026-12-10T22:31:00+06:00","type":"TRANSFER",
  "account_id":"A-1","customer":{"id":"C-1"},"amount":1000,"rail":"NPSB",
  "device_id":"D-1","geo":"Dhaka","counterparty":{"account_id":"X-1","name":"Shop"}}'
```
**Expect** `balance_after: 79000` — B never saw A's 5000

A rule set in A must not affect B:

```bash
curl -s -X POST $URL/decide -H 'content-type: application/json' -d '{
  "session_id":"T-ISO-A","seq":3,"ts":"2026-12-10T22:32:00+06:00","type":"RULES_UPDATE",
  "rules":{"version":"R-2","default":{"decision":"APPROVE","reason":"NONE"},"rules":[
   {"id":"R-BIG","priority":10,"enabled":true,"text":"If the amount is 5000 Taka or more, then decline it as a suspicious payment."}]}}'
```
**Expect** `{"decision":"ACK",...}`

```bash
# 6000 in session B: A's new rule must not apply
curl -s -X POST $URL/decide -H 'content-type: application/json' -d '{
  "session_id":"T-ISO-B","seq":3,"ts":"2026-12-10T22:32:00+06:00","type":"TRANSFER",
  "account_id":"A-1","customer":{"id":"C-1"},"amount":6000,"rail":"NPSB",
  "device_id":"D-1","geo":"Dhaka","counterparty":{"account_id":"X-1","name":"Shop"}}'
```
**Expect** `{"decision":"APPROVE",...,"balance_after":73000,...}` — approved,
because B still has the empty ruleset

---

## 10. Rules updates

```bash
curl -s -X POST $URL/decide -H 'content-type: application/json' -d '{
  "session_id":"T-RU","seq":1,"ts":"2026-12-10T22:30:00+06:00","type":"SESSION_START",
  "config":{"accounts":[{"account_id":"A-1","customer_id":"C-1","balance":80000}],
  "rules":{"version":"R-1","default":{"decision":"APPROVE","reason":"NONE"},"rules":[]}}}'
```

```bash
curl -s -X POST $URL/decide -H 'content-type: application/json' -d '{
  "session_id":"T-RU","seq":2,"ts":"2026-12-10T22:31:00+06:00","type":"RULES_UPDATE",
  "rules":{"version":"R-2","default":{"decision":"APPROVE","reason":"NONE"},"rules":[
   {"id":"R-NEW","priority":10,"enabled":true,"text":"If the amount is 5000 Taka or more, then decline it as a suspicious payment."}]}}'
```
**Expect** `{"decision":"ACK",...}`

```bash
curl -s -X POST $URL/decide -H 'content-type: application/json' -d '{
  "session_id":"T-RU","seq":3,"ts":"2026-12-10T22:32:00+06:00","type":"TRANSFER",
  "account_id":"A-1","customer":{"id":"C-1"},"amount":6000,"rail":"NPSB",
  "device_id":"D-1","geo":"Dhaka","counterparty":{"account_id":"X-1","name":"Shop"}}'
```
**Expect** `{"decision":"DECLINE","reason_codes":["SUSPICIOUS_PAYMENT"],"matched_rules":["R-NEW"],...}`

A rule that cannot be compiled leaves the previous ruleset in force — the
service keeps working rather than failing:

```bash
curl -s -X POST $URL/decide -H 'content-type: application/json' -d '{
  "session_id":"T-RU","seq":4,"ts":"2026-12-10T22:33:00+06:00","type":"RULES_UPDATE",
  "rules":{"version":"R-BROKEN","default":{"decision":"APPROVE","reason":"NONE"},"rules":[
   {"id":"R-X","priority":10,"enabled":true,"text":"If the flux capacitor is fluxing, then approve it."}]}}'
```
**Expect** `{"decision":"ACK",...}` — the compiler is permissive and the old
ruleset stays in force

```bash
# 6000 again: the previous rule (R-NEW) still applies
curl -s -X POST $URL/decide -H 'content-type: application/json' -d '{
  "session_id":"T-RU","seq":5,"ts":"2026-12-10T22:34:00+06:00","type":"TRANSFER",
  "account_id":"A-1","customer":{"id":"C-1"},"amount":6000,"rail":"NPSB",
  "device_id":"D-1","geo":"Dhaka","counterparty":{"account_id":"X-1","name":"Shop"}}'
```
**Expect** `{"decision":"DECLINE","reason_codes":["SUSPICIOUS_PAYMENT"],"matched_rules":["R-NEW"],...}`

---

## Quick regression

If you want one command that checks the whole service:

```bash
node scripts/replayLive.js $URL
node scripts/checkErrorsLive.js $URL
node scripts/checkPlanLive.js $URL
node scripts/checkWordingLive.js $URL
```

All four print `PASS` per check and exit non-zero on any mismatch.

`checkWordingLive.js` covers the rule wordings of Rule Language §1.7. Each
of its cases is a rule that an earlier build of the compiler misread, so
the rule never fired or fired on the wrong fact. It is the fastest way to
tell whether a deploy picked up a compiler change.
