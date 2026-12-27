-- Run in the Supabase SQL editor. Safe to run again (it only adds what is missing).
--
-- Every foreign key column gets an index.
--
-- When a row is deleted, Postgres looks in every table that points at it:
-- "does anything still refer to this row?" (and for ON DELETE SET NULL /
-- CASCADE: "which rows?"). Without an index on the pointing column that look
-- reads the WHOLE pointing table, once per deleted row. foreign-key-indexes.sql
-- covered the columns the API filters on; these were left:
--
--   chat_messages.thread_parent_id   deleting one chat message read every chat
--                                    message of every school. Deleting a course
--                                    with 5,000 messages (in a database holding
--                                    50,000) took 17 seconds, and deleting a
--                                    school of 1,300 students two minutes, most
--                                    of it here. Supabase stops an API call after
--                                    8 seconds, so such a course or school could
--                                    not be deleted at all.
--   forum_comments.parent_id, internal_messages.parent_id   the same, for forum
--                                    topics and messages.
--   submissions.graded_by, platform_audit_log.actor_id, chat_messages.deleted_by,
--   tuition_ledger_entries.student_id / recorded_by / voided_by, ... (about 95
--   columns pointing at profiles, courses, programs and schools): deleting one
--   account read each of those tables from end to end.
--
-- The indexes hold only the rows where the column is filled in, so the many
-- "done by" columns that are mostly empty cost next to nothing.
--
-- A column that already leads an index (of any kind) is left alone.
do $$
declare
  r record;
  v_name text;
begin
  for r in
    select c.conrelid::regclass as tbl, cl.relname as tbl_name, a.attname as col
    from pg_constraint c
    join pg_class cl on cl.oid = c.conrelid
    join pg_attribute a on a.attrelid = c.conrelid and a.attnum = c.conkey[1]
    where c.contype = 'f'
      and c.connamespace = 'public'::regnamespace
      and array_length(c.conkey, 1) = 1
      and cl.relkind = 'r'
      and not exists (select 1 from pg_index i where i.indrelid = c.conrelid and i.indkey[0] = c.conkey[1])
    group by c.conrelid, cl.relname, a.attname
    order by cl.relname, a.attname
  loop
    v_name := r.tbl_name || '_' || r.col || '_fk_idx';
    if length(v_name) > 63 then
      v_name := left(r.tbl_name || '_' || r.col, 50) || '_' || left(md5(r.tbl_name || '.' || r.col), 8) || '_fk';
    end if;
    execute format('create index if not exists %I on %s (%I) where %I is not null', v_name, r.tbl, r.col, r.col);
  end loop;
end $$;
