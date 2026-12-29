#!/usr/bin/env bash
# (Re)creates the test database: Supabase base (bootstrap.sql), then every
# root *.sql migration in order.txt, then verify-migrations.sql (every row must
# be true). Connection: PGHOST / PGPORT / PGUSER / PGPASSWORD, database RS_DB.
#   tests/realstack/setup-db.sh
set -euo pipefail
HERE=$(cd "$(dirname "$0")" && pwd)
REPO=$(cd "$HERE/../.." && pwd)
DB=${RS_DB:-sq_realstack}
export PGHOST=${PGHOST:-127.0.0.1} PGPORT=${PGPORT:-5432} PGUSER=${PGUSER:-postgres}
PSQL="psql -v ON_ERROR_STOP=1 -q"
mkdir -p "$HERE/logs"
MIGLOG="$HERE/logs/migrations.log"
: > "$MIGLOG"

# Sorted like a real Supabase database (a language's order), whatever this
# machine's default is: text ranges behave differently in the C order.
$PSQL -d postgres -c "drop database if exists $DB with (force)" -c "create database $DB template template0 encoding 'UTF8' locale 'C.UTF-8' locale_provider icu icu_locale 'en-US'"
$PSQL -d postgres -c "alter database $DB set search_path to \"\$user\", public, extensions"
$PSQL -d "$DB" -f "$HERE/bootstrap.sql" >> "$MIGLOG" 2>&1
# RS_NEW_PROJECT=1: a Supabase project made after the change of 2026: new tables
# and functions are open to no API role until a GRANT says so (new-project-check.sh).
if [ -n "${RS_NEW_PROJECT:-}" ]; then
  $PSQL -d "$DB" -c "alter default privileges in schema public revoke all on tables from anon, authenticated, service_role" \
    -c "alter default privileges in schema public revoke all on functions from anon, authenticated, service_role" \
    -c "alter default privileges in schema public revoke all on sequences from anon, authenticated, service_role"
fi

# Every root migration must be listed (a new one that isn't would go untested).
missing=$(cd "$REPO" && for f in *.sql; do [ "$f" = verify-migrations.sql ] && continue; grep -qx "$f" "$HERE/order.txt" || echo "$f"; done)
if [ -n "$missing" ]; then echo "Migrations missing from tests/realstack/order.txt: $missing"; exit 1; fi

while read -r f; do
  [ -z "$f" ] && continue
  if ! $PSQL -d "$DB" -f "$REPO/$f" >> "$MIGLOG" 2>&1; then
    grep -v NOTICE "$MIGLOG" | tail -8
    echo "FAILED: $f"
    exit 1
  fi
done < "$HERE/order.txt"

bad=$($PSQL -d "$DB" -At -F ' | ' -f "$REPO/verify-migrations.sql" | grep -v '| t$' || true)
if [ -n "$bad" ]; then echo "verify-migrations.sql rows that are not true:"; echo "$bad"; exit 1; fi
n=$($PSQL -d "$DB" -At -c "select count(*) from ($(sed 's/;\s*$//' "$REPO/verify-migrations.sql" | grep -v '^--')) v where ok")
echo "database $DB ready: $(grep -c . "$HERE/order.txt") migrations, $n verify rows true"
# PostgREST may have cached the half-built schema while the database was rebuilt.
$PSQL -d "$DB" -c "notify pgrst, 'reload schema'"
