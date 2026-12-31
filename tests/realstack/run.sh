#!/usr/bin/env bash
# Real-stack security suites: a fresh Postgres database with every migration,
# real PostgREST, and the real API (built from this checkout) in-process.
#
#   pnpm test:security                       everything (from the repo root)
#   tests/realstack/run.sh rc tenant         some suites
#   RS_SKIP_SETUP=1 tests/realstack/run.sh   reuse the database from the last run
#
# Needs: psql, a Postgres 16 cluster (PGHOST/PGPORT/PGUSER/PGPASSWORD), the
# PostgREST binary (POSTGREST_BIN, default `postgrest` on PATH; CI downloads
# a pinned release), `pnpm install` done. See tests/README.md.
set -u
HERE=$(cd "$(dirname "$0")" && pwd)
REPO=$(cd "$HERE/../.." && pwd)
cd "$HERE"
export PGHOST=${PGHOST:-127.0.0.1} PGPORT=${PGPORT:-5432} PGUSER=${PGUSER:-postgres}
export RS_DB=${RS_DB:-sq_realstack} RS_PGRST_PORT=${RS_PGRST_PORT:-15721}
export API_ROOT="$REPO/artifacts/api-server"
POSTGREST_BIN=${POSTGREST_BIN:-postgrest}
ALL="rc join giving admission-payments books help delete-users delete-errors schools courses quizzes records attendance-roll scale course-delete data-lifecycle rls attacks tenant teacher-invites tuition-flex student-isolation viewonly assist multi-owner notifications standalone prerequisites waitlist school-day money settings-grading public member-ids role-permissions chat-start privilege role-sweep several-roles people-counts owner-powers lifecycle isolation isolation-writes isolation-db isolation-shapes ownership-transfer gates safety acting acting-diff agreed-rules grades classwork platform fuzz assumptions db-down db-down-money db-down-people db-down-content cuts repairs"
SUITES=${*:-$ALL}
mkdir -p logs out

if ! command -v psql >/dev/null; then echo "psql not found"; exit 1; fi
if ! command -v "$POSTGREST_BIN" >/dev/null && [ ! -x "$POSTGREST_BIN" ]; then echo "PostgREST not found (set POSTGREST_BIN)"; exit 1; fi

if [ -z "${RS_SKIP_SETUP:-}" ]; then
  ./setup-db.sh || { echo "database setup failed (logs/migrations.log)"; exit 1; }
fi

# PostgREST for this database, stopped when the run ends.
if [[ "$PGHOST" == /* ]]; then DB_URI="postgres://authenticator:authpw@/$RS_DB?host=$PGHOST&port=$PGPORT"; else DB_URI="postgres://authenticator:authpw@$PGHOST:$PGPORT/$RS_DB"; fi
cat > out/pgrst.conf <<EOF
db-uri = "$DB_URI"
db-schemas = "public"
db-anon-role = "anon"
db-max-rows = 1000
db-pool = 20
db-extra-search-path = "public, extensions"
jwt-secret = "$(node -e 'import("./config.mjs").then((c) => console.log(c.JWT_SECRET))')"
server-port = $RS_PGRST_PORT
server-host = "127.0.0.1"
log-level = "error"
EOF
# Another PostgREST already on this port (a parallel run) would answer for a
# different database and every suite would fail for no reason: refuse.
if curl -s -o /dev/null "http://127.0.0.1:$RS_PGRST_PORT/"; then echo "Port $RS_PGRST_PORT is already in use: set RS_PGRST_PORT to a free port"; exit 1; fi
"$POSTGREST_BIN" out/pgrst.conf > logs/postgrest.log 2>&1 &
PGRST_PID=$!
trap 'kill $PGRST_PID 2>/dev/null; wait $PGRST_PID 2>/dev/null' EXIT
for _ in $(seq 1 60); do curl -sf -o /dev/null "http://127.0.0.1:$RS_PGRST_PORT/" && break; sleep 0.5; done
if ! kill -0 $PGRST_PID 2>/dev/null || ! curl -sf -o /dev/null "http://127.0.0.1:$RS_PGRST_PORT/"; then echo "PostgREST did not start:"; tail -20 logs/postgrest.log; exit 1; fi

node gen-routes.mjs "$REPO" > /dev/null || exit 1
node build-app.mjs "$REPO" > logs/build.log 2>&1 || { echo "API build failed:"; tail -20 logs/build.log; exit 1; }

failed=0
for s in $SUITES; do
  case $s in
    rc)            cmd=(timeout 1800 node suites/rc/run.mjs) ;;
    join)          cmd=(timeout 900 node suites/join/run.mjs) ;;
    admission-payments) cmd=(env POST_SETTLE_MS=30 timeout 1200 node suites/admission-payments/run.mjs "${RS_ONLY:-}") ;;
    giving)        cmd=(env POST_SETTLE_MS=30 timeout 1200 node suites/giving/run.mjs) ;;
    books)         cmd=(env POST_SETTLE_MS=30 timeout 2700 node suites/books/run.mjs) ;;
    help)          cmd=(env POST_SETTLE_MS=30 timeout 900 node suites/help/run.mjs) ;;
    delete-users)  cmd=(env NODE_ENV=production timeout 600 node suites/delete/users.mjs) ;;
    delete-errors) cmd=(env NODE_ENV=production timeout 600 node suites/delete/errors.mjs) ;;
    schools)       cmd=(bash -c "timeout 600 node suites/schools/run.mjs && timeout 600 node suites/schools/lifecycle.mjs && timeout 600 node suites/schools/no-school.mjs && timeout 600 node suites/schools/owner-delete.mjs && timeout 900 node suites/schools/doors.mjs") ;;
    courses)       cmd=(timeout 600 node suites/courses/run.mjs "${RS_ONLY:-}") ;;
    quizzes)       cmd=(timeout 900 node suites/quizzes/run.mjs "${RS_ONLY:-}") ;;
    attendance-roll) cmd=(timeout 600 node suites/attendance-roll/run.mjs) ;;
    scale)         cmd=(env POST_SETTLE_MS=30 DIGEST_EMAIL_DELAY_MS=0 timeout 900 node suites/scale/run.mjs "${SCALE_FILTER:-}") ;;
    course-delete) cmd=(timeout 600 node suites/course-delete/run.mjs) ;;
    data-lifecycle) cmd=(env POST_SETTLE_MS=30 timeout 900 node suites/data-lifecycle/run.mjs) ;;
    rls)           cmd=(timeout 600 node suites/rls/run.mjs) ;;
    attacks)       cmd=(timeout 1200 node suites/attacks/run.mjs) ;;
    tenant)        cmd=(timeout 1800 node suites/tenant/run.mjs) ;;
    teacher-invites) cmd=(env POST_SETTLE_MS=25 timeout 600 node suites/teacher-invites/run.mjs "${RS_ONLY:-}") ;;
    tuition-flex)  cmd=(timeout 1200 node suites/tuition-flex/run.mjs) ;;
    student-isolation) cmd=(env POST_SETTLE_MS=30 timeout 2400 node suites/student-isolation/run.mjs) ;;
    viewonly)      cmd=(env POST_SETTLE_MS=20 timeout 1800 node suites/viewonly/run.mjs) ;;
    assist)        cmd=(env POST_SETTLE_MS=20 timeout 1800 node suites/assist/run.mjs) ;;
    multi-owner)   cmd=(env POST_SETTLE_MS=30 timeout 3600 node suites/multi-owner/run.mjs "${RS_ONLY:-}") ;;
    notifications) cmd=(timeout 900 node suites/notifications/run.mjs "${RS_ONLY:-}") ;;
    waitlist)      cmd=(timeout 600 node suites/waitlist/run.mjs) ;;
    school-day)    cmd=(env POST_SETTLE_MS=30 timeout 900 node suites/school-day/run.mjs) ;;
    prerequisites) cmd=(timeout 600 node suites/prerequisites/run.mjs) ;;
    standalone)    cmd=(timeout 1200 node suites/standalone/run.mjs "${RS_ONLY:-}") ;;
    money)         cmd=(timeout 1200 node suites/money/run.mjs) ;;
    records)       cmd=(timeout 900 node suites/records/run.mjs) ;;
    settings-grading) cmd=(timeout 900 node suites/settings-grading/run.mjs) ;;
    role-permissions) cmd=(timeout 1500 node suites/role-permissions/run.mjs "${RS_ONLY:-}") ;;
    chat-start)    cmd=(timeout 900 node suites/chat-start/run.mjs) ;;
    privilege)     cmd=(timeout 1200 node suites/privilege/run.mjs) ;;
    owner-powers)  cmd=(env POST_SETTLE_MS=30 timeout 1800 node suites/owner-powers/run.mjs) ;;
    role-sweep)    cmd=(env POST_SETTLE_MS=30 timeout 2400 node suites/role-sweep/run.mjs) ;;
    several-roles) cmd=(env POST_SETTLE_MS=25 timeout 2400 node suites/several-roles/run.mjs "${RS_ONLY:-}") ;;
    people-counts) cmd=(env POST_SETTLE_MS=25 timeout 1800 node suites/people-counts/run.mjs "${RS_ONLY:-}") ;;
    public)        cmd=(timeout 600 node suites/public/run.mjs) ;;
    member-ids)    cmd=(env POST_SETTLE_MS=30 timeout 1200 node suites/member-ids/run.mjs) ;;
    lifecycle)     cmd=(env POST_SETTLE_MS=30 timeout 1800 node suites/lifecycle/run.mjs) ;;
    isolation)        cmd=(env POST_SETTLE_MS=30 ISO_NAME=isolation timeout 3000 node suites/isolation/run.mjs) ;;
    isolation-writes) cmd=(env POST_SETTLE_MS=30 ISO_NAME=isolation-writes ISO_MIN_ACCEPTED=130 timeout 3000 node suites/isolation/writes.mjs) ;;
    isolation-db)     cmd=(env POST_SETTLE_MS=30 ISO_NAME=isolation-db timeout 900 node suites/isolation/db.mjs) ;;
    isolation-shapes) cmd=(env POST_SETTLE_MS=10 ISO_NAME=isolation-shapes timeout 600 node suites/isolation/shapes.mjs) ;;
    ownership-transfer) cmd=(env POST_SETTLE_MS=30 timeout 1200 node suites/ownership-transfer/run.mjs) ;;
    safety)        cmd=(env POST_SETTLE_MS=30 timeout 1200 node suites/safety/run.mjs) ;;
    acting)        cmd=(env POST_SETTLE_MS=30 timeout 900 node suites/acting/run.mjs "${RS_ONLY:-}") ;;
    acting-diff)   cmd=(env RS_WRITE="${RS_WRITE:-}" POST_SETTLE_MS=5 timeout 900 node suites/acting/diff.mjs) ;;
    gates)         cmd=(env POST_SETTLE_MS=30 timeout 900 node suites/gates/run.mjs) ;;
    agreed-rules)  cmd=(env POST_SETTLE_MS=30 timeout 1200 node suites/agreed-rules/run.mjs "${RS_ONLY:-}") ;;
    classwork)     cmd=(env POST_SETTLE_MS=30 timeout 900 node suites/classwork/run.mjs "${RS_ONLY:-}") ;;
    grades)        cmd=(env POST_SETTLE_MS=30 timeout 900 node suites/grades/run.mjs "${RS_ONLY:-}") ;;
    platform)      cmd=(env POST_SETTLE_MS=30 timeout 900 node suites/platform/run.mjs) ;;
    assumptions)   cmd=(env POST_SETTLE_MS=30 timeout 900 node suites/assumptions/run.mjs "${RS_ONLY:-}") ;;
    repairs)       cmd=(env POST_SETTLE_MS=10 NODE_OPTIONS=--max-old-space-size=4096 timeout 600 node suites/cuts/repairs.mjs "${RS_ONLY:-}") ;;
    cuts)          cmd=(env POST_SETTLE_MS=10 NODE_OPTIONS=--max-old-space-size=4096 timeout 1200 node suites/cuts/run.mjs "${RS_ONLY:-}") ;;
    fuzz)          cmd=(env POST_SETTLE_MS=20 ISO_NAME=fuzz timeout 3600 node suites/fuzz/run.mjs) ;;
    db-down)       cmd=(env POST_SETTLE_MS=30 timeout 1800 node suites/db-down/run.mjs) ;;
    db-down-money) cmd=(env POST_SETTLE_MS=30 timeout 1800 node suites/db-down/money.mjs) ;;
    db-down-people) cmd=(env POST_SETTLE_MS=30 timeout 1800 node suites/db-down/people.mjs) ;;
    db-down-content) cmd=(env POST_SETTLE_MS=30 timeout 1800 node suites/db-down/content.mjs) ;;
    # Opt-in (not in ALL): needs Playwright and `pnpm run build` (tests/ui/run.mjs).
    ui)            cmd=(timeout 5400 node ../ui/run.mjs "${UI_FILTER:-}") ;;
    ui-ownership)  cmd=(timeout 1200 node ../ui/ownership.mjs "${UI_FILTER:-}") ;;
    *) echo "unknown suite: $s (known: $ALL ui ui-ownership)"; failed=1; continue ;;
  esac
  "${cmd[@]}" > "logs/$s.out" 2>&1
  code=$?
  summary=$(grep -E "[0-9]+/[0-9]+ .*passed" "logs/$s.out" | tail -1)
  if [ $code -ne 0 ] || [ -z "$summary" ]; then
    failed=1
    echo "== $s: FAILED (exit $code) ${summary}"
    # A failure's details are the indented lines under it: they name the culprit.
    awk '/^FAIL/{p=1; n=0} !/^(FAIL|   )/{p=0} p && n++<25' "logs/$s.out" | cut -c1-600
    [ -z "$summary" ] && tail -15 "logs/$s.out"
  else
    echo "== $s: $summary"
  fi
done
exit $failed
