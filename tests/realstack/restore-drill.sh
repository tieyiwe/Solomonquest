#!/usr/bin/env bash
# A backup must bring the platform back whole, and closed.
#
# Builds a database from every root *.sql file, puts a few rows in it, dumps
# it the way ops/supabase-backups/scripts/backup.sh does, restores the dump
# into an empty Supabase-like database the way that README says, and checks:
#   1. every row of every table came back, and no more;
#   2. tables, columns, constraints, indexes, functions (body, SECURITY
#      DEFINER, search_path), triggers and row rules are the same;
#   3. right after pg_restore nobody but the owner can use the schema, and the
#      backup holds no permission at all: the functions that delete schools
#      and accounts would be open to every visitor once the schema is opened
#      (the reason the README's next steps must not be skipped);
#   4. after ops/supabase-backups/scripts/after-restore.sql and every SQL file
#      run again in order, every permission in "public" is exactly as before
#      the backup, and verify-migrations.sql is all true.
#
#   tests/realstack/restore-drill.sh        (databases: ${RS_DB}_drill, ${RS_DB}_drilled)
#
# pg_dump and pg_restore must be on PATH.
set -uo pipefail
HERE=$(cd "$(dirname "$0")" && pwd)
REPO=$(cd "$HERE/../.." && pwd)
export PGHOST=${PGHOST:-127.0.0.1} PGPORT=${PGPORT:-5432} PGUSER=${PGUSER:-postgres}
SRC="${RS_DB:-sq_realstack}_drill"
DST="${RS_DB:-sq_realstack}_drilled"
OUT="$HERE/logs/restore-drill"
rm -rf "$OUT"; mkdir -p "$OUT"
PSQL="psql -q -v ON_ERROR_STOP=1"
bad=0
fail() { bad=1; echo "FAIL $1"; }
pass() { echo "ok   $1"; }
cleanup() { psql -q -d postgres -c "drop database if exists $SRC with (force)" -c "drop database if exists $DST with (force)" > /dev/null 2>&1; }

RS_DB="$SRC" "$HERE/setup-db.sh" > "$OUT/setup.log" 2>&1 || { cat "$OUT/setup.log"; echo "restore-drill: database setup failed"; exit 1; }
# Something in the tables that matter most, and something deleted for good:
# it must not be in the backup's result either.
$PSQL -d "$SRC" > "$OUT/people.log" 2>&1 <<'SQL' || { cat "$OUT/people.log"; echo "restore-drill: seeding failed"; cleanup; exit 1; }
insert into public.schools (id, name, slug) values ('00000000-0000-4000-8000-0000000000a1', 'Drill School', 'drill-school'), ('00000000-0000-4000-8000-0000000000a2', 'Gone School', 'gone-school');
insert into auth.users (id, email) values ('00000000-0000-4000-8000-0000000000e1', 'kept@drill.test'), ('00000000-0000-4000-8000-0000000000e2', 'deleted@drill.test');
update public.profiles set role = 'student', school_id = '00000000-0000-4000-8000-0000000000a1', first_name = 'Kept', last_name = 'Child' where id = '00000000-0000-4000-8000-0000000000e1';
update public.profiles set role = 'student', school_id = '00000000-0000-4000-8000-0000000000a1', first_name = 'Deleted', last_name = 'Child' where id = '00000000-0000-4000-8000-0000000000e2';
insert into public.school_memberships (user_id, school_id, role) values ('00000000-0000-4000-8000-0000000000e1', '00000000-0000-4000-8000-0000000000a1', 'student'), ('00000000-0000-4000-8000-0000000000e2', '00000000-0000-4000-8000-0000000000a1', 'student') on conflict do nothing;
-- What a real school has and an old file's "what existed before" step must leave
-- alone when every file runs again: tuition the school recorded itself (on the
-- charge, and on no charge in particular), a teacher's hidden material, a
-- website the school took down.
insert into public.courses (id, school_id, title) values ('00000000-0000-4000-8000-0000000000c1', '00000000-0000-4000-8000-0000000000a1', 'Drill course');
insert into public.course_resources (course_id, title, resource_type, is_published) values ('00000000-0000-4000-8000-0000000000c1', 'Answer key', 'link', false);
insert into public.tuition_payments (id, school_id, student_id, amount_cents, payment_method, status) select ('00000000-0000-4000-8000-0000000000d' || g)::uuid, '00000000-0000-4000-8000-0000000000a1', '00000000-0000-4000-8000-0000000000e1', 10000, 'full', 'paid' from generate_series(1, 3) g;
insert into public.tuition_installments (payment_id, installment_number, amount_cents, status, paid_at, due_date) select ('00000000-0000-4000-8000-0000000000d' || g)::uuid, 1, 10000, 'paid', now(), current_date from generate_series(1, 2) g;
insert into public.tuition_ledger_entries (school_id, student_id, payment_id, installment_id, amount_cents, kind, method, source, paid_on, receipt_number)
  select '00000000-0000-4000-8000-0000000000a1', '00000000-0000-4000-8000-0000000000e1', case when p.id::text like '%d1' then p.id end, case when p.id::text like '%d1' then i.id end, 10000, 'payment', 'cash', 'manual', current_date, 'R-' || right(p.id::text, 2)
    from public.tuition_payments p left join public.tuition_installments i on i.payment_id = p.id;
insert into public.school_creation_requests (requester_id, requester_name, requester_email, suggested_school_name, status, school_id, reason, website) values ('00000000-0000-4000-8000-0000000000e1', 'Kept Child', 'kept@drill.test', 'Drill School', 'approved', '00000000-0000-4000-8000-0000000000a1', 'Words for the platform only', 'https://old.drill.test');
-- The same, round 2: a feature the school switched off for a role, a quiz with
-- no limit on tries (the old column beside it says 1), an invitation that ran
-- out and can be sent again.
insert into public.role_permissions (school_id, role, feature, is_enabled) values ('00000000-0000-4000-8000-0000000000a1', 'student', 'chat', false);
insert into public.quizzes (course_id, title, attempt_limit) values ('00000000-0000-4000-8000-0000000000c1', 'As often as you like', null);
insert into public.invitations (email, role, school_id, expires_at, status) values ('late@drill.test', 'teacher', '00000000-0000-4000-8000-0000000000a1', now() - interval '10 days', 'pending');
select public.purge_user('00000000-0000-4000-8000-0000000000e2');
select public.purge_school('00000000-0000-4000-8000-0000000000a2');
SQL

# The inventory both databases are compared by. Permissions are listed apart.
cat > "$OUT/inventory.sql" <<'SQL'
\pset tuples_only on
\pset format unaligned
select 'table '||n.nspname||'.'||c.relname||' kind='||c.relkind::text||' rls='||c.relrowsecurity||' force='||c.relforcerowsecurity from pg_class c join pg_namespace n on n.oid=c.relnamespace where n.nspname='public' and c.relkind in ('r','v','m','S') order by 1;
select 'column '||table_name||'.'||column_name||' '||data_type||' null='||is_nullable||' default='||coalesce(column_default,'') from information_schema.columns where table_schema='public' order by 1;
select 'constraint '||conrelid::regclass||' '||conname||' '||regexp_replace(pg_get_constraintdef(oid), '[()]', '', 'g') from pg_constraint where connamespace='public'::regnamespace order by 1;
select 'index '||indexdef from pg_indexes where schemaname='public' order by 1;
select 'function '||p.oid::regprocedure||' definer='||p.prosecdef||' settings='||coalesce(array_to_string(p.proconfig,','),'')||' body='||md5(p.prosrc) from pg_proc p where p.pronamespace='public'::regnamespace order by 1;
select 'policy '||schemaname||'.'||tablename||' '||policyname||' '||cmd||' '||array_to_string(roles,',')||' using='||md5(coalesce(qual,''))||' check='||md5(coalesce(with_check,'')) from pg_policies order by 1;
select 'trigger '||tgrelid::regclass||' '||tgname||' '||tgenabled::text||' '||md5(pg_get_triggerdef(oid)) from pg_trigger where not tgisinternal order by 1;
select 'live '||pubname||' '||schemaname||'.'||tablename from pg_publication_tables order by 1;
SQL
cat > "$OUT/permissions.sql" <<'SQL'
\pset tuples_only on
\pset format unaligned
select 'may call '||p.oid::regprocedure||': '||coalesce((select string_agg(r, ',' order by r) from unnest(array['anon','authenticated','service_role']) r where has_function_privilege(r, p.oid, 'execute')), 'nobody') from pg_proc p where p.pronamespace='public'::regnamespace order by 1;
select 'may '||priv||' '||c.relname||': '||coalesce((select string_agg(r, ',' order by r) from unnest(array['anon','authenticated','service_role']) r where has_table_privilege(r, c.oid, priv)), 'nobody') from pg_class c cross join unnest(array['select','insert','update','delete']) priv where c.relnamespace='public'::regnamespace and c.relkind in ('r','v','m') order by 1;
select 'may use schema public: '||coalesce((select string_agg(r, ',' order by r) from unnest(array['anon','authenticated','service_role']) r where has_schema_privilege(r, 'public', 'usage')), 'nobody');
SQL
cat > "$OUT/rows.sql" <<'SQL'
\pset tuples_only on
\pset format unaligned
select format('select %L || count(*) || %L || coalesce(md5(string_agg(md5(t::text), %L order by md5(t::text))), %L) from %I.%I t;', n.nspname||'.'||c.relname||' ', ' ', '', 'empty', n.nspname, c.relname)
  from pg_class c join pg_namespace n on n.oid=c.relnamespace where n.nspname in ('public') and c.relkind='r' order by 1
\gexec
SQL
inv() { psql -q -d "$1" -f "$OUT/inventory.sql" > "$OUT/$2.inventory" 2>&1; psql -q -d "$1" -f "$OUT/permissions.sql" > "$OUT/$2.permissions" 2>&1; psql -q -d "$1" -f "$OUT/rows.sql" > "$OUT/$2.rows" 2>&1; }
inv "$SRC" before
grep -q ERROR "$OUT"/before.* && { grep -h ERROR "$OUT"/before.* | head -3; echo "restore-drill: the inventory failed"; cleanup; exit 1; }

# The dump: the flags of backup.sh, read from it so the two can't drift apart.
FLAGS=$(sed -n '/^  pg_dump "\$SUPABASE_DB_URL"/,/--file=/p' "$REPO/ops/supabase-backups/scripts/backup.sh" | grep -o -e '--[a-z-]*\(=[a-z]*\)\?' | grep -v -e '--file' | tr '\n' ' ')
case "$FLAGS" in *--format=custom*--schema=public*) ;; *) echo "restore-drill: couldn't read pg_dump's flags from backup.sh ($FLAGS)"; cleanup; exit 1 ;; esac
# shellcheck disable=SC2086
pg_dump -d "$SRC" $FLAGS --file="$OUT/backup.dump" 2> "$OUT/pg_dump.err" || { cat "$OUT/pg_dump.err"; echo "restore-drill: pg_dump failed"; cleanup; exit 1; }

# An empty Supabase-like database, then the README's restore command.
psql -q -d postgres -c "drop database if exists $DST with (force)" -c "create database $DST template template0 encoding 'UTF8' locale 'C.UTF-8' locale_provider icu icu_locale 'en-US'" > /dev/null
psql -q -d postgres -c "alter database $DST set search_path to \"\$user\", public, extensions" > /dev/null
$PSQL -d "$DST" -f "$HERE/bootstrap.sql" > "$OUT/bootstrap.log" 2>&1 || { tail -5 "$OUT/bootstrap.log"; echo "restore-drill: bootstrap failed"; cleanup; exit 1; }
RESTORE=$(grep -m1 -o 'pg_restore --no-owner --no-privileges --clean --if-exists' "$REPO/ops/supabase-backups/README.md")
[ -n "$RESTORE" ] || { echo "restore-drill: the README's restore command changed: change this drill with it"; cleanup; exit 1; }
$RESTORE -d "$DST" "$OUT/backup.dump" > "$OUT/restore.log" 2>&1
# A pg_restore newer than the server (17 and up onto 16) sets a time limit the
# server doesn't know. That one setting changes nothing; any other error counts.
grep -i error "$OUT/restore.log" | grep -vE 'unrecognized configuration parameter "transaction_timeout"$' > "$OUT/restore.errors"
grep -q 'parameter "transaction_timeout"$' "$OUT/restore.log" && sed -i '/^pg_restore: warning: errors ignored on restore: 1$/d' "$OUT/restore.errors"
if [ -s "$OUT/restore.errors" ]; then fail "pg_restore reported errors"; cat "$OUT/restore.errors" | head -5 | sed 's/^/     /'; else pass "pg_restore ran without an error"; fi

inv "$DST" restored
if diff "$OUT/before.rows" "$OUT/restored.rows" > "$OUT/rows.diff"; then pass "every row of every table is back, and nothing else ($(grep -c . "$OUT/before.rows") tables)"; else fail "rows differ after the restore (< before, > restored)"; head -10 "$OUT/rows.diff" | cut -c1-200 | sed 's/^/     /'; fi
n=$(psql -At -d "$DST" -c "select (select count(*) from public.profiles where id = '00000000-0000-4000-8000-0000000000e2') + (select count(*) from auth.users where id = '00000000-0000-4000-8000-0000000000e2') + (select count(*) from public.schools where id = '00000000-0000-4000-8000-0000000000a2')")
if [ "$n" = "0" ]; then pass "an account and a school deleted for good before the backup are not in it"; else fail "something deleted for good came back ($n rows)"; fi
# The typing rules live in Supabase's own "realtime" schema and the list of live tables in a publication: neither is in the backup.
if diff <(grep -v -e '^policy realtime\.' -e '^live ' "$OUT/before.inventory") <(grep -v -e '^policy realtime\.' -e '^live ' "$OUT/restored.inventory") > "$OUT/inventory.diff"; then pass "tables, columns, constraints, indexes, functions, triggers and row rules are the same"; else fail "the schema differs after the restore (< before, > restored)"; head -12 "$OUT/inventory.diff" | cut -c1-220 | sed 's/^/     /'; fi
if grep -q '^may use schema public: nobody$' "$OUT/restored.permissions"; then pass "right after the restore nobody but the owner can use the database (it is closed, not open)"; else fail "right after the restore the schema is usable: $(grep '^may use schema' "$OUT/restored.permissions")"; fi
# What the first "make it work" grant would open, were the next steps skipped.
psql -q -d "$DST" -c "grant usage on schema public to anon" > /dev/null
open=$(psql -At -d "$DST" -c "select count(*) from pg_proc p where p.pronamespace='public'::regnamespace and p.prosecdef and has_function_privilege('anon', p.oid, 'execute')")
psql -q -d "$DST" -c "revoke usage on schema public from anon" > /dev/null
echo "     (the backup holds no permissions: $open privileged functions would be open to visitors if the README's next steps were skipped)"

# The README's next steps.
if $PSQL -d "$DST" -f "$REPO/ops/supabase-backups/scripts/after-restore.sql" > "$OUT/after-restore.log" 2>&1; then pass "after-restore.sql runs"; else fail "after-restore.sql failed"; tail -3 "$OUT/after-restore.log" | sed 's/^/     /'; fi
$PSQL -d "$DST" -f "$REPO/ops/supabase-backups/scripts/after-restore.sql" > "$OUT/after-restore-2.log" 2>&1 || fail "after-restore.sql fails when run twice"
while read -r f; do
  [ -z "$f" ] && continue
  $PSQL -d "$DST" -f "$REPO/$f" >> "$OUT/files.log" 2>&1 || { fail "$f fails on a restored database"; grep -v NOTICE "$OUT/files.log" | tail -3 | cut -c1-300 | sed 's/^/     /'; }
done < "$HERE/order.txt"
inv "$DST" after
if diff "$OUT/before.permissions" "$OUT/after.permissions" > "$OUT/permissions.diff"; then pass "after after-restore.sql and every SQL file again, every permission is as before the backup ($(grep -c . "$OUT/before.permissions") checked)"; else fail "permissions differ from before the backup (< before, > after the README's steps)"; head -12 "$OUT/permissions.diff" | cut -c1-220 | sed 's/^/     /'; fi
if diff "$OUT/before.inventory" "$OUT/after.inventory" > "$OUT/inventory-after.diff"; then pass "the schema is as before the backup, live updates and typing rules included"; else fail "the schema differs from before the backup (< before, > after the README's steps)"; head -12 "$OUT/inventory-after.diff" | cut -c1-220 | sed 's/^/     /'; fi
if diff "$OUT/before.rows" <(psql -q -d "$DST" -f "$OUT/rows.sql" 2>&1) > "$OUT/rows-after.diff"; then pass "running the SQL files again changed no row"; else fail "running the SQL files again changed rows (< before, > after)"; head -10 "$OUT/rows-after.diff" | cut -c1-200 | sed 's/^/     /'; fi
notTrue=$(psql -At -F ' | ' -d "$DST" -f "$REPO/verify-migrations.sql" 2>&1 | grep -v '| t$' || true)
if [ -z "$notTrue" ]; then pass "verify-migrations.sql is all true"; else fail "verify-migrations.sql rows that are not true:"; echo "$notTrue" | head -8 | cut -c1-200 | sed 's/^/     /'; fi
anon=$(psql -At -d "$DST" -c "select count(*) from pg_proc p where p.pronamespace='public'::regnamespace and has_function_privilege('anon', p.oid, 'execute')")
api=$(psql -At -d "$DST" -c "select count(*) from pg_class c where c.relnamespace='public'::regnamespace and c.relkind='r' and not has_table_privilege('service_role', c.oid, 'select')")
if [ "$anon" = "0" ] && [ "$api" = "0" ]; then pass "no function is open to visitors, and the API can read every table"; else fail "$anon functions open to visitors, $api tables the API cannot read"; fi

cleanup
if [ $bad -ne 0 ]; then echo "restore-drill FAILED (logs: tests/realstack/logs/restore-drill)"; exit 1; fi
echo "restore-drill OK"
