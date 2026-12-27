#!/bin/bash
# Paystack TEST payment on this Mac, in one run:
#   1. asks for your Paystack TEST secret key (hidden, never saved; a live key sk_live_ is refused)
#   2. starts a throwaway MongoDB (a temporary folder, this computer only) with a test user and plans
#   3. starts this API and the website against it (they never see your .env database or the live API)
#   4. shows each payment as it changes; press Enter to stop
#   5. stops everything it started and deletes the temporary folder
# Run from anywhere:  ./paystack_test_local.sh
set -euo pipefail

SRV="$(cd "$(dirname "$0")" && pwd)"
WEB="$(cd "$SRV/../oddsplug_website" 2>/dev/null && pwd || true)"
MONGO_PORT=27117
API_PORT=4101
WEB_PORT=3101
DB_NAME=oddsplug_paystack_test
DB_URI="mongodb://127.0.0.1:$MONGO_PORT/$DB_NAME"
TEST_EMAIL="paystack-test@example.com"

say() { printf '\n== %s\n' "$*"; }
fail() { printf '\nSTOPPED: %s\n' "$*" >&2; exit 1; }

[ -n "$WEB" ] && [ -f "$WEB/package.json" ] || fail "the website folder was not found next to this project ($SRV/../oddsplug_website)"
for c in mongod node npm npx curl lsof openssl; do command -v "$c" >/dev/null 2>&1 || fail "$c is not installed"; done
for p in $MONGO_PORT $API_PORT $WEB_PORT; do
  if lsof -nP -iTCP:"$p" -sTCP:LISTEN >/dev/null 2>&1; then fail "port $p is already in use (stop what uses it, or change the port at the top of this script)"; fi
done

# ---- the key first: nothing is started before it is checked
KEY=""
printf 'Paystack TEST secret key (sk_test_..., hidden, not saved): '
IFS= read -r -s KEY || true
printf '\n'
KEY="$(printf '%s' "$KEY" | tr -d '[:space:]')"
case "$KEY" in
  sk_live_*) KEY=""; fail "that is a LIVE key (sk_live_). Only a test key is accepted here." ;;
  sk_test_?*) ;;
  *) KEY=""; fail "that is not a Paystack test secret key (it must start with sk_test_)" ;;
esac

# the website opens Paystack's window with the TEST public key (development uses NEXT_PUBLIC_PAYSTACK_TEST_PUBLIC)
PUBLIC_KEY=""
if ! grep -qsE '^NEXT_PUBLIC_PAYSTACK_TEST_PUBLIC=["'"'"']?pk_test_' "$WEB/.env.local" "$WEB/.env.development" "$WEB/.env"; then
  printf 'Paystack TEST public key (pk_test_..., not found in the website .env): '
  IFS= read -r PUBLIC_KEY || true
  PUBLIC_KEY="$(printf '%s' "$PUBLIC_KEY" | tr -d '[:space:]')"
  case "$PUBLIC_KEY" in pk_test_?*) ;; *) KEY=""; fail "the public key must start with pk_test_" ;; esac
fi

WORK="$(mktemp -d "${TMPDIR:-/tmp}/oddsplug-paystack-test.XXXXXX")"
mkdir -p "$WORK/db" "$WORK/api"
API_PID=""; WEB_PID=""; WATCH_PID=""

killtree() {
  local pid="$1" child
  for child in $(pgrep -P "$pid" 2>/dev/null); do killtree "$child"; done
  kill "$pid" 2>/dev/null || true
}
cleanup() {
  set +e
  KEY=""
  say "Stopping and removing everything this test started"
  [ -n "$WATCH_PID" ] && killtree "$WATCH_PID"
  [ -n "$WEB_PID" ] && killtree "$WEB_PID" && echo "website stopped"
  [ -n "$API_PID" ] && killtree "$API_PID" && echo "API stopped"
  if [ -f "$WORK/mongod.pid" ]; then
    local mpid; mpid="$(cat "$WORK/mongod.pid")"
    kill "$mpid" 2>/dev/null
    for _ in $(seq 1 40); do kill -0 "$mpid" 2>/dev/null || break; sleep 0.25; done
    kill -0 "$mpid" 2>/dev/null && kill -9 "$mpid" 2>/dev/null
    echo "MongoDB stopped"
  fi
  rm -rf "$WORK" && echo "temporary folder deleted (database, logs)"
}
trap cleanup EXIT
trap 'exit 130' INT TERM

say "Building the API"
(cd "$SRV" && npm run build >"$WORK/build.log" 2>&1 </dev/null) || { tail -20 "$WORK/build.log"; fail "the API does not build"; }

say "Starting a throwaway MongoDB on 127.0.0.1:$MONGO_PORT"
mongod --dbpath "$WORK/db" --port "$MONGO_PORT" --bind_ip 127.0.0.1 --fork \
  --logpath "$WORK/mongod.log" --pidfilepath "$WORK/mongod.pid" >/dev/null </dev/null || fail "MongoDB did not start (see $WORK/mongod.log)"

say "Starting the API on http://localhost:$API_PORT (test database, test key)"
# A clean environment, started in an empty folder: no .env is read, so nothing points at a live database,
# RabbitMQ or Telegram. The key is passed only in this process's environment.
(
  for v in $(compgen -e); do
    case "$v" in PATH|HOME|TMPDIR|USER|LOGNAME|LANG|SHELL) ;; *) unset "$v" 2>/dev/null || true ;; esac
  done
  export NODE_ENV=development PORT="$API_PORT" DB_TYPE=mongodb MONGO_URI="$DB_URI" \
    ACCESS_TOKEN_SECRET="$(openssl rand -hex 32)" REFRESH_TOKEN_SECRET="$(openssl rand -hex 32)" JWT_SECRET="$(openssl rand -hex 32)" \
    API_PUBLIC_URL="http://localhost:$API_PORT" PAYMENT_CHECK_JOB=on
  export PAYSTACK_SECRET_KEY="$KEY"
  KEY=""
  cd "$WORK/api" && exec node "$SRV/build/app.js"
) >"$WORK/api.log" 2>&1 </dev/null &
API_PID=$!
for _ in $(seq 1 120); do
  kill -0 "$API_PID" 2>/dev/null || { tail -30 "$WORK/api.log"; fail "the API stopped"; }
  curl -sf "http://127.0.0.1:$API_PORT/v1/users/regions" >/dev/null 2>&1 && break
  sleep 0.5
done
curl -sf "http://127.0.0.1:$API_PORT/v1/users/regions" >/dev/null 2>&1 || { tail -30 "$WORK/api.log"; fail "the API did not answer"; }
if grep -q "Payments are refused" "$WORK/api.log"; then grep "Payments are refused" "$WORK/api.log" | head -1; fail "the API refuses payments"; fi
grep -q "Payment re-check job is on" "$WORK/api.log" && echo "payment re-check job: on"

say "Adding the test user and plans"
PASSWORD="Test-$(openssl rand -hex 6)"
curl -sf -X POST "http://127.0.0.1:$API_PORT/v1/auth/register" -H 'Content-Type: application/json' \
  -d "{\"email\":\"$TEST_EMAIL\",\"password\":\"$PASSWORD\",\"region\":\"NG\"}" >"$WORK/register.json" </dev/null \
  || { tail -20 "$WORK/api.log"; fail "could not register the test user"; }
DB_URI="$DB_URI" node -e '
  const { MongoClient } = require(process.argv[1] + "/node_modules/mongodb");
  (async () => {
    const c = await MongoClient.connect(process.env.DB_URI);
    const db = c.db();
    if (!/^mongodb:\/\/127\.0\.0\.1:/.test(process.env.DB_URI)) throw new Error("not the test database");
    await db.collection("authentications").updateMany({}, { $set: { "verifications.$[].verifiedOn": new Date() } });
    const plan = (name, days, amount, description) => ({ name, durationInDays: String(days), description, status: 1,
      cost: [{ amount, currency: "NGN", country: "Nigeria", region: "NG" }], createdAt: new Date(), updatedAt: new Date() });
    await db.collection("plans").insertMany([
      plan("Weekly", 7, 100, "Test plan: 7 days for NGN 100"),
      plan("Monthly", 30, 500, "Test plan: 30 days for NGN 500"),
    ]);
    await c.close();
  })().catch((e) => { console.error(e.message); process.exit(1); });
' "$SRV" </dev/null || fail "could not add the test data"

say "Starting the website on http://localhost:$WEB_PORT (it calls only the local API)"
(
  unset NODE_ENV
  export NEXT_PUBLIC_LOCAL_TEST_API_URL="http://localhost:$API_PORT"
  [ -n "$PUBLIC_KEY" ] && export NEXT_PUBLIC_PAYSTACK_TEST_PUBLIC="$PUBLIC_KEY"
  cd "$WEB" && exec npx next dev -p "$WEB_PORT"
) >"$WORK/web.log" 2>&1 </dev/null &
WEB_PID=$!
for _ in $(seq 1 180); do
  kill -0 "$WEB_PID" 2>/dev/null || { tail -30 "$WORK/web.log"; fail "the website stopped"; }
  curl -s -o /dev/null "http://localhost:$WEB_PORT/" && break
  sleep 0.5
done

# each payment as it changes (from the test database)
DB_URI="$DB_URI" node -e '
  const { MongoClient } = require(process.argv[1] + "/node_modules/mongodb");
  (async () => {
    const c = await MongoClient.connect(process.env.DB_URI);
    const seen = new Map();
    for (;;) {
      for (const p of await c.db().collection("payments").find().toArray()) {
        const line = `${p.status}${p.gatewayStatus ? ` (Paystack: ${p.gatewayStatus})` : ""}${p.subscriptionId ? ", plan given" : ""}`;
        if (seen.get(p._id) !== line) { seen.set(p._id, line); console.log(`  ${new Date().toLocaleTimeString()}  ${p._id}  ${p.currency} ${p.amount}  ${line}`); }
      }
      await new Promise((r) => setTimeout(r, 3000));
    }
  })().catch(() => process.exit(0));
' "$SRV" </dev/null &
WATCH_PID=$!

cat <<EOF

========================================================================
 Ready. Everything runs on this Mac against a throwaway database.

 Website:  http://localhost:$WEB_PORT/login
 Log in:   $TEST_EMAIL
 Password: $PASSWORD

 Then Pricing -> choose a plan (NGN 100 or 500) -> Pay with Paystack,
 and pay with one of Paystack's test cards or test bank accounts
 (https://paystack.com/docs/payments/test-payments/).

 Paystack cannot reach this Mac, so there is no webhook here: the plan is
 given by the page's confirm, or by the re-check job (1, 2, 5 ... minutes).
 Payments appear below as they change.

 Logs: $WORK (deleted at the end)
 Press Enter here to stop and remove everything.
========================================================================

EOF
# only this reads your input (everything started above reads /dev/null). One second at a time, so Ctrl+C
# (or a kill) stops everything at once: the Mac's bash runs the clean-up only after a read returns.
# (bash 3.2 gives the same code for "one second passed" and "end of input": a second passing is told by the clock)
while :; do
  before=$SECONDS
  if read -r -t 1 _; then break; fi        # Enter
  [ "$SECONDS" -ne "$before" ] || break     # returned at once: end of input
done
