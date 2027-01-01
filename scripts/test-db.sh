#!/usr/bin/env bash
# Run the Supabase migrations and SQL tests against a throwaway local
# PostgreSQL (15+) cluster. Requires initdb, pg_ctl, psql, createdb, pg_dump and pg_restore on PATH or in
# /usr/lib/postgresql/<version>/bin. Leaves nothing behind.
set -euo pipefail
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
PGBIN="${PGBIN:-$(dirname "$(command -v initdb 2>/dev/null || ls -d /usr/lib/postgresql/*/bin/initdb | sort -V | tail -1)")}"
PORT="${PGPORT_TEST:-54329}"
WORK="$(mktemp -d)"
RUN_AS=()
if [ "$(id -u)" = "0" ]; then
  chown postgres "$WORK"
  RUN_AS=(runuser -u postgres --)
fi
cleanup() { "${RUN_AS[@]}" "$PGBIN/pg_ctl" -D "$WORK/data" -m immediate stop >/dev/null 2>&1 || true; rm -rf "$WORK"; }
trap cleanup EXIT

"${RUN_AS[@]}" "$PGBIN/initdb" -D "$WORK/data" -U postgres --auth=trust >/dev/null
"${RUN_AS[@]}" "$PGBIN/pg_ctl" -D "$WORK/data" -o "-p $PORT -k $WORK -c listen_addresses=''" -l "$WORK/log" -w start >/dev/null
PSQL=("${RUN_AS[@]}" "$PGBIN/psql" -h "$WORK" -p "$PORT" -U postgres -d postgres -X -q -v ON_ERROR_STOP=1)

"${PSQL[@]}" -f "$ROOT/supabase/tests/local_auth_shim.sql"
# Reject duplicate Supabase migration prefixes before applying.
duplicates="$(for f in "$ROOT"/supabase/migrations/*.sql; do basename "$f" | cut -d_ -f1; done | sort | uniq -d)"
test -z "$duplicates" || { printf 'duplicate migration versions: %s\n' "$duplicates"; exit 1; }
# Capture the accepted P1.5 baseline before arithmetic extraction and compare
# in the identical disposable cluster after applying the new migration.
capture_p15() {
  local stage="$1" fixture file
  for fixture in p1_1_cutoff p1_3_monthly p1_3_cutoff_leave p1_3_weekly_replay p1_4_maternity_integration; do
    file="$WORK/$stage-$fixture"
    "${PSQL[@]}" -A -t -v p15_capture=1 -f "$ROOT/supabase/tests/$fixture.test.sql" >"$file.raw" 2>"$file.log" || { cat "$file.log"; return 1; }
    grep '^P15_GOLDEN|' "$file.raw" >"$file"
    test "$(wc -l < "$file")" -eq 1
  done
}
for f in "$ROOT"/supabase/migrations/*.sql; do
  if [[ "$(basename "$f")" == 20261221000000_p1_5_equivalent_arithmetic.sql ]]; then
    capture_p15 baseline
  fi
  echo "applying $(basename "$f")"
  "${PSQL[@]}" -f "$f"
done
capture_p15 candidate
for fixture in p1_1_cutoff p1_3_monthly p1_3_cutoff_leave p1_3_weekly_replay p1_4_maternity_integration; do
  diff -u "$WORK/baseline-$fixture" "$WORK/candidate-$fixture"
  echo "P15 differential exact match: $fixture"
done
for f in "$ROOT"/supabase/tests/*.test.sql; do
  echo "running $(basename "$f")"
  "${PSQL[@]}" -f "$f" 2>&1 | sed -n 's/.*NOTICE:  //p; /ERROR/p'
done

# Exercise the provider contract on a private copy before any committed fixtures.
echo "running isolated provider round trip"
"${RUN_AS[@]}" "$PGBIN/createdb" -h "$WORK" -p "$PORT" -U postgres -T postgres nforce_provider_fixture
"${RUN_AS[@]}" "$PGBIN/psql" -h "$WORK" -p "$PORT" -U postgres -d nforce_provider_fixture -X -q -v ON_ERROR_STOP=1 \
  -f "$ROOT/supabase/tests/provider_race_seed.sql" >/dev/null
node "$ROOT/scripts/provider-roundtrip.mjs" "$PGBIN/psql" "$WORK" "$PORT"

# P0.3 two-connection contention test. Same throwaway socket only; no remote URL.
echo "running P0.3 independent-connection contention"
"${PSQL[@]}" -f "$ROOT/supabase/tests/p0_3_fixture.sql" >/dev/null
"${PSQL[@]}" -f "$ROOT/supabase/tests/p0_3_race.sql" >"$WORK/race-a.log" 2>&1 & A=$!
"${PSQL[@]}" -f "$ROOT/supabase/tests/p0_3_race.sql" >"$WORK/race-b.log" 2>&1 & B=$!
FAIL=0
wait "$A" || FAIL=1
wait "$B" || FAIL=1
cat "$WORK/race-a.log" "$WORK/race-b.log"
test "$FAIL" -eq 0
test "$(grep -h -c 'P03_RACE_WIN' "$WORK"/race-*.log | awk '{n+=$1} END{print n}')" -eq 1
test "$(grep -h -c 'P03_RACE_ALREADY_LOCKED' "$WORK"/race-*.log | awk '{n+=$1} END{print n}')" -eq 1
"${PSQL[@]}" -f "$ROOT/supabase/tests/p0_3_race_verify.sql"


# P0.4 independent tenant regression.
"${PSQL[@]}" -f "$ROOT/supabase/tests/p0_4_hold.sql" >"$WORK/p04-hold.log" 2>&1 & H=$!
READY=0
for i in $(seq 1 40); do
  if grep -q P04_LOCK_HELD "$WORK/p04-hold.log"; then READY=1; break; fi
  sleep 0.1
done
test "$READY" -eq 1
"${PSQL[@]}" -f "$ROOT/supabase/tests/p0_4_tenant_race.sql"
wait "$H"
# Concurrent distinct benefit events must share a monthly exemption bucket.
"${PSQL[@]}" -f "$ROOT/supabase/tests/ph_benefit_race_seed.sql" >/dev/null
"${PSQL[@]}" -v benefit_key=benefit-race-a -f "$ROOT/supabase/tests/ph_benefit_race.sql" >"$WORK/benefit-a.log" 2>&1 & A=$!
"${PSQL[@]}" -v benefit_key=benefit-race-b -f "$ROOT/supabase/tests/ph_benefit_race.sql" >"$WORK/benefit-b.log" 2>&1 & B=$!
FAIL=0
wait "$A" || FAIL=1
wait "$B" || FAIL=1
cat "$WORK/benefit-a.log" "$WORK/benefit-b.log"
test "$FAIL" -eq 0
# Replay the identical event key without consuming the exemption again.
"${PSQL[@]}" -v benefit_key=benefit-race-a -f "$ROOT/supabase/tests/ph_benefit_race.sql" >/dev/null
"${PSQL[@]}" -f "$ROOT/supabase/tests/ph_benefit_race_verify.sql"

# P1.2 concurrent retry, same throwaway database, existing fictional auth users.
"${PSQL[@]}" -f "$ROOT/supabase/tests/p1_2_replay_race_seed.sql" >/dev/null
"${PSQL[@]}" -f "$ROOT/supabase/tests/p1_2_replay_race.sql" >"$WORK/p12-a.log" 2>&1 & A=$!
"${PSQL[@]}" -f "$ROOT/supabase/tests/p1_2_replay_race.sql" >"$WORK/p12-b.log" 2>&1 & B=$!
FAIL=0
wait "$A" || FAIL=1
wait "$B" || FAIL=1
cat "$WORK/p12-a.log" "$WORK/p12-b.log"
test "$FAIL" -eq 0
test "$(grep -h -c 'P12_REPLAY_OK' "$WORK"/p12-*.log | awk '{n+=$1} END{print n}')" -eq 2
"${PSQL[@]}" -f "$ROOT/supabase/tests/p1_2_replay_race_verify.sql"
# P1.4 same-receipt concurrency in disposable DB.
"${PSQL[@]}" -f "$ROOT/supabase/tests/p1_4_receipt_race_seed.sql" >/dev/null
"${PSQL[@]}" -f "$ROOT/supabase/tests/p1_4_receipt_race.sql" >"$WORK/p14-a.log" 2>&1 & A=$!
"${PSQL[@]}" -f "$ROOT/supabase/tests/p1_4_receipt_race.sql" >"$WORK/p14-b.log" 2>&1 & B=$!
FAIL=0
wait "$A" || FAIL=1
wait "$B" || FAIL=1
cat "$WORK/p14-a.log" "$WORK/p14-b.log"
test "$FAIL" -eq 0
test "$(grep -h -c P14_RECEIPT_OK "$WORK"/p14-*.log | awk '{n+=$1} END{print n}')" -eq 2
"${PSQL[@]}" -f "$ROOT/supabase/tests/p1_4_receipt_race_verify.sql"
# P1.4 same-maternity contribution contention on throwaway cluster.
"${PSQL[@]}" -f "$ROOT/supabase/tests/p1_4_maternity_race_seed.sql" >/dev/null
"${PSQL[@]}" -f "$ROOT/supabase/tests/p1_4_maternity_race.sql" >"$WORK/maternity-a.log" 2>&1 & A=$!
"${PSQL[@]}" -f "$ROOT/supabase/tests/p1_4_maternity_race.sql" >"$WORK/maternity-b.log" 2>&1 & B=$!
FAIL=0
wait "$A" || FAIL=1
wait "$B" || FAIL=1
cat "$WORK/maternity-a.log" "$WORK/maternity-b.log"
test "$FAIL" -eq 0
test "$(grep -h -c P14_MATERNITY_OK "$WORK"/maternity-*.log | awk '{n+=$1} END{print n}')" -eq 2
"${PSQL[@]}" -f "$ROOT/supabase/tests/p1_4_maternity_race_verify.sql"
# Local-only recovery rehearsal. Source and destination use the same throwaway
# socket and role catalog. Never read environment-supplied database URLs.
echo "running synthetic backup and restore"
echo "closing a corrected overnight shift through private payroll release"
"${PSQL[@]}" -f "$ROOT/supabase/tests/close_seed.sql" >/dev/null
"${PSQL[@]}" -f "$ROOT/supabase/tests/recovery_seed.sql" >/dev/null
"${PSQL[@]}" -At -f "$ROOT/supabase/tests/recovery_inventory.sql" >"$WORK/source.inventory"
LOCAL_DB=(-h "$WORK" -p "$PORT" -U postgres)
"${RUN_AS[@]}" "$PGBIN/pg_dump" "${LOCAL_DB[@]}" --format=custom --file="$WORK/sample.dump" postgres
"${RUN_AS[@]}" "$PGBIN/createdb" "${LOCAL_DB[@]}" -T template0 recovery_copy
"${RUN_AS[@]}" "$PGBIN/pg_restore" "${LOCAL_DB[@]}" --exit-on-error --single-transaction -d recovery_copy "$WORK/sample.dump"
RESTORED=("${RUN_AS[@]}" "$PGBIN/psql" "${LOCAL_DB[@]}" -d recovery_copy -X -q -v ON_ERROR_STOP=1)
"${RESTORED[@]}" -At -f "$ROOT/supabase/tests/recovery_inventory.sql" >"$WORK/restored.inventory"
cmp "$WORK/source.inventory" "$WORK/restored.inventory"
"${RESTORED[@]}" -f "$ROOT/supabase/tests/recovery_verify.sql" >/dev/null
"${RESTORED[@]}" -f "$ROOT/supabase/tests/close_verify.sql" >/dev/null
echo "database tests passed"
