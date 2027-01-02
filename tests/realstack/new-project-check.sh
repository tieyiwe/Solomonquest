#!/usr/bin/env bash
# The platform must be the same on a Supabase project where new tables are
# closed by default (every project since 2026-10-30) as on an older one.
#
# Builds the database both ways from every root *.sql file and compares what
# each API role (anon, authenticated, service_role) may do with every table,
# column, sequence and function. A difference is a GRANT a file forgot (the
# app breaks on a new project) or a REVOKE it forgot (open on an old one).
#
#   tests/realstack/new-project-check.sh     (databases: ${RS_DB}_oldp, ${RS_DB}_newp)
set -uo pipefail
HERE=$(cd "$(dirname "$0")" && pwd)
export PGHOST=${PGHOST:-127.0.0.1} PGPORT=${PGPORT:-5432} PGUSER=${PGUSER:-postgres}
OLD="${RS_DB:-sq_realstack}_oldp"; NEW="${RS_DB:-sq_realstack}_newp"
OUT="$HERE/logs/new-project"; rm -rf "$OUT"; mkdir -p "$OUT"
cleanup() { psql -q -d postgres -c "drop database if exists $OLD with (force)" -c "drop database if exists $NEW with (force)" > /dev/null 2>&1; }
trap cleanup EXIT
Q="
with r(role) as (values ('anon'), ('authenticated'), ('service_role'))
select role||' '||p||' '||c.relname from r, pg_class c, unnest(array['select','insert','update','delete','truncate','references','trigger']) p
  where c.relnamespace = 'public'::regnamespace and c.relkind in ('r','p','v','m') and has_table_privilege(role, c.oid, p)
union all select role||' some column '||p||' '||c.relname from r, pg_class c, unnest(array['select','insert','update']) p
  where c.relnamespace = 'public'::regnamespace and c.relkind in ('r','p','v') and has_any_column_privilege(role, c.oid, p)
union all select role||' sequence '||c.relname from r, pg_class c where c.relnamespace = 'public'::regnamespace and c.relkind = 'S' and has_sequence_privilege(role, c.oid, 'usage')
union all select role||' execute '||f.oid::regprocedure from r, pg_proc f where f.pronamespace = 'public'::regnamespace and has_function_privilege(role, f.oid, 'execute')
order by 1"
RS_DB="$OLD" "$HERE/setup-db.sh" > "$OUT/old.log" 2>&1 || { cat "$OUT/old.log"; echo "new-project-check: setup failed"; exit 1; }
RS_DB="$NEW" RS_NEW_PROJECT=1 "$HERE/setup-db.sh" > "$OUT/new.log" 2>&1 || { cat "$OUT/new.log"; echo "new-project-check FAILED: the SQL files don't give a working database on a new project"; exit 1; }
psql -d "$OLD" -Atc "$Q" > "$OUT/old.txt" && psql -d "$NEW" -Atc "$Q" > "$OUT/new.txt" || exit 1
[ "$(wc -l < "$OUT/old.txt")" -gt 500 ] || { echo "new-project-check: the list of permissions is too short to mean anything"; exit 1; }
if ! diff "$OUT/old.txt" "$OUT/new.txt" > "$OUT/diff.txt"; then
  echo "new-project-check FAILED: permissions differ (< older project, > new project):"; head -40 "$OUT/diff.txt"; exit 1
fi
echo "new-project-check OK: $(wc -l < "$OUT/old.txt") permissions, the same on an older and on a new project"
