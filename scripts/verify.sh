#!/usr/bin/env bash
# The full verification pass. Run it from the project root:
#   bash scripts/verify.sh
#
# Every step exits non-zero on failure, so this doubles as a CI gate.

set -uo pipefail
cd "$(dirname "$0")/.."

FAILED=0

step() {
  echo ""
  echo "=============================================================="
  echo "== $1"
  echo "=============================================================="
}

step "1/5  Test suite"
if npm test; then
  echo "OK  tests passed"
else
  echo "FAIL  tests failed"
  FAILED=1
fi

step "2/5  Compiler vs the spec's expected ASTs"
if npm run check:compiler; then
  echo "OK  compiler checks passed"
else
  echo "FAIL  compiler checks failed"
  FAILED=1
fi

step "3/5  Night 0 fixture replay"
if npm run replay; then
  echo "OK  replay matched"
else
  echo "FAIL  replay did not match"
  FAILED=1
fi

step "4/5  Load test"
if node scripts/loadTest.js; then
  echo "OK  load test ran"
else
  echo "FAIL  load test failed"
  FAILED=1
fi

step "5/5  Live server smoke test"
PORT=3999 NODE_ENV=production node src/server.js > /tmp/nightwatch-verify.log 2>&1 &
SERVER_PID=$!
sleep 2

smoke() {
  local name="$1" expected="$2" body="$3"
  local got
  got=$(curl -s -m 5 -X POST http://127.0.0.1:3999/decide \
        -H 'content-type: application/json' -d "$body")
  if [[ "$got" == *"$expected"* ]]; then
    echo "OK    $name"
  else
    echo "FAIL  $name"
    echo "        expected to contain: $expected"
    echo "        got: $got"
    FAILED=1
  fi
}

health=$(curl -s -m 5 http://127.0.0.1:3999/health)
if [[ "$health" == *'"ok"'* ]]; then
  echo "OK    GET /health"
else
  echo "FAIL  GET /health -> $health"
  FAILED=1
fi

START='{"session_id":"VERIFY","seq":1,"ts":"2026-12-10T22:30:00+06:00","received_at":"2026-12-10T22:30:00+06:00","type":"SESSION_START","config":{"night_start":"2026-12-10T22:30:00+06:00","night_end":"2026-12-11T04:00:00+06:00","hold_capacity_per_hour":5,"gap_timeout_ms":1500,"accounts":[{"account_id":"A-113","customer_id":"C-113","balance":80000},{"account_id":"A-200","customer_id":"C-200","balance":5000}],"rules":{"version":"R-1","default":{"decision":"APPROVE","reason":"NONE"},"rules":[]}}}'
smoke "SESSION_START returns ACK" '"decision":"ACK"' "$START"

XFER='{"session_id":"VERIFY","seq":2,"ts":"2026-12-10T22:35:00+06:00","received_at":"2026-12-10T22:35:00+06:00","type":"TRANSFER","account_id":"A-113","customer":{"id":"C-113","segment":"SALARIED","age_band":"26-35"},"amount":50000,"rail":"INTERNAL","device_id":"D-1","geo":"BD","counterparty":{"account_id":"A-200","bank":"Byte City Bank","name":"Other","first_seen":null}}'
smoke "approved transfer debits the sender" '"balance_after":30000' "$XFER"
smoke "duplicate seq replays the stored response" '"balance_after":30000' "$XFER"
smoke "conflicting payload is a 409" 'PAYLOAD_MISMATCH' "${XFER/50000/60000}"
smoke "unknown session is a 400" 'UNKNOWN_SESSION' '{"session_id":"NOPE","seq":1,"ts":"2026-12-10T22:30:00+06:00","received_at":"2026-12-10T22:30:00+06:00","type":"SESSION_END"}'
smoke "unknown account is a 400" 'UNKNOWN_ACCOUNT' '{"session_id":"VERIFY","seq":9,"ts":"2026-12-10T22:40:00+06:00","received_at":"2026-12-10T22:40:00+06:00","type":"TRANSFER","account_id":"A-999","customer":{"id":"C-113","segment":"SALARIED","age_band":"26-35"},"amount":100,"rail":"INTERNAL","device_id":"D-1","geo":"BD","counterparty":{"account_id":"A-200","bank":"Byte City Bank","name":"Other","first_seen":null}}'
smoke "missing required field is a 400" 'MISSING_FIELD' '{"session_id":"VERIFY","seq":3,"ts":"2026-12-10T22:41:00+06:00","received_at":"2026-12-10T22:41:00+06:00","type":"TRANSFER","account_id":"A-113","customer":{"id":"C-113","segment":"SALARIED","age_band":"26-35"},"amount":100,"rail":"INTERNAL","device_id":"D-1","geo":"BD","counterparty":{"account_id":"A-200","bank":"Byte City Bank","name":"Other"}}'
smoke "malformed JSON is a 400" 'MALFORMED_JSON' 'not json at all'

# Stop the server. `kill` works on Linux and macOS; on Windows the shell
# cannot signal a Windows process, so the port is looked up and the owning
# PID is killed instead.
kill "$SERVER_PID" > /dev/null 2>&1 || true
if command -v netstat > /dev/null 2>&1; then
  PID=$(netstat -ano 2>/dev/null | grep ':3999 ' | grep LISTENING | awk '{print $5}' | head -1)
  if [[ -n "${PID:-}" ]] && command -v taskkill > /dev/null 2>&1; then
    taskkill //F //PID "$PID" > /dev/null 2>&1 || true
  fi
fi
# Give it a moment to release the port.
for _ in 1 2 3 4 5; do
  if ! curl -s -m 1 -o /dev/null http://127.0.0.1:3999/health 2>/dev/null; then
    break
  fi
  sleep 1
done

echo ""
echo "=============================================================="
if [[ "$FAILED" -eq 0 ]]; then
  echo "== ALL CHECKS PASSED"
else
  echo "== SOME CHECKS FAILED"
fi
echo "=============================================================="
exit "$FAILED"
