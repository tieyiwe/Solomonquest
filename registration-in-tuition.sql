-- Run in the Supabase SQL editor. Idempotent: safe to run more than once.
-- Run AFTER fees-and-tuition.sql.
--
-- "Part of the tuition": a program's registration fee can be taken out of its
-- price instead of being added on top. Price 1,000 and fee 100 then bill 100
-- registration + 900 tuition, never 1,100.
--
--   tuition_plans.registration_included    the program's choice (off = on top,
--                                          as before)
--   tuition_payments.part_of_program_id    on a registration charge: the
--                                          program whose price already
--                                          contains it, so that program's
--                                          tuition is billed for the rest
--
-- Nobody already billed is changed.
alter table public.tuition_plans add column if not exists registration_included boolean not null default false;
alter table public.tuition_payments add column if not exists part_of_program_id uuid references public.programs(id) on delete set null;
create index if not exists tuition_payments_part_of_idx on public.tuition_payments (part_of_program_id) where part_of_program_id is not null;
