#!/usr/bin/env bash
# Re-running an older migration must never undo a newer one.
#
# Builds a database from every root *.sql file in order.txt, takes a snapshot
# of the whole schema (tables, constraints, functions with their bodies and
# settings, triggers, policies, and every GRANT), then runs each file again ON
# ITS OWN and compares. Any difference is a file that, run again on the live
# database, silently changes it back: a function to its old body, a table to
# "anyone may read", a function open to every signed-in user.
#
#   tests/realstack/rerun-check.sh            (database: ${RS_DB}_rerun)
#
# Also fails when a file errors on its second run. pg_dump must be on PATH.
set -uo pipefail
HERE=$(cd "$(dirname "$0")" && pwd)
REPO=$(cd "$HERE/../.." && pwd)
export PGHOST=${PGHOST:-127.0.0.1} PGPORT=${PGPORT:-5432} PGUSER=${PGUSER:-postgres}
DB="${RS_DB:-sq_realstack}_rerun"
mkdir -p "$HERE/logs"
OUT="$HERE/logs/rerun"
rm -rf "$OUT"; mkdir -p "$OUT"
snapshot() { pg_dump -s --no-owner -d "$DB" 2>"$OUT/pg_dump.err" | grep -v -e '^--' -e '^$' -e '^\\restrict' -e '^\\unrestrict' > "$1"; [ -s "$1" ] || { echo "pg_dump failed: $(head -3 "$OUT/pg_dump.err")"; exit 1; }; }

RS_DB="$DB" "$HERE/setup-db.sh" > "$OUT/setup.log" 2>&1 || { cat "$OUT/setup.log"; echo "rerun-check: database setup failed"; exit 1; }
# People the live platform has and an empty one doesn't: a file that narrows
# a rule fails on them (parent-portal.sql did, on a platform supervisor).
psql -q -v ON_ERROR_STOP=1 -d "$DB" > "$OUT/people.log" 2>&1 <<'SQL' || { cat "$OUT/people.log"; echo "rerun-check: seeding failed"; exit 1; }
insert into auth.users (id, email) values
  ('00000000-0000-4000-8000-0000000000e1', 'supervisor@rerun.test'),
  ('00000000-0000-4000-8000-0000000000e2', 'parent@rerun.test'),
  ('00000000-0000-4000-8000-0000000000e3', 'staff@rerun.test');
update public.profiles set role = 'platform_supervisor' where id = '00000000-0000-4000-8000-0000000000e1';
update public.profiles set role = 'parent' where id = '00000000-0000-4000-8000-0000000000e2';
update public.profiles set role = 'staff' where id = '00000000-0000-4000-8000-0000000000e3';
SQL
snapshot "$OUT/base.sql"

bad=0
while read -r f; do
  [ -z "$f" ] && continue
  if ! psql -q -v ON_ERROR_STOP=1 -d "$DB" -f "$REPO/$f" > "$OUT/$f.log" 2>&1; then
    bad=1
    echo "FAILS when run again: $f"
    grep -v NOTICE "$OUT/$f.log" | grep -m3 -e ERROR -e DETAIL | cut -c1-300 | sed 's/^/    /'
  fi
  snapshot "$OUT/after.sql"
  if ! diff "$OUT/base.sql" "$OUT/after.sql" > "$OUT/$f.diff"; then
    bad=1
    echo "UNDOES later files when run again: $f   (< as built in order, > after running it again)"
    head -30 "$OUT/$f.diff" | cut -c1-220 | sed 's/^/    /'
    # Carry on from the changed state, so each file is judged on its own.
    cp "$OUT/after.sql" "$OUT/base.sql"
  else
    rm -f "$OUT/$f.diff" "$OUT/$f.log"
  fi
done < "$HERE/order.txt"

psql -q -d postgres -c "drop database if exists $DB with (force)" > /dev/null 2>&1
if [ $bad -ne 0 ]; then
  echo "rerun-check FAILED: fix the older file (make it create only what is missing, or the same as the newest definition), don't rely on running another file afterwards."
  exit 1
fi
echo "rerun-check OK: $(grep -c . "$HERE/order.txt") files, each run again on its own, changed nothing"
