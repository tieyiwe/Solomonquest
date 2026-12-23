-- program-dates.sql
-- Run in the Supabase SQL editor AFTER every other file (it is the last one in
-- the run order). Safe to run more than once.
--
-- A program has a start date and a finish date. New programs need both (the
-- API asks for them); programs made before this file keep them empty until an
-- admin adds them (Programs > the program > Edit).

alter table public.programs add column if not exists start_date date;
alter table public.programs add column if not exists end_date date;

-- When an admin closed it (made it inactive): the "set next season's dates"
-- reminders count from this day.
alter table public.programs add column if not exists closed_at timestamptz;

comment on column public.programs.start_date is 'First day of the program. Null only for programs created before program-dates.sql.';
comment on column public.programs.end_date is 'Last day of the program (never before start_date).';

do $$
begin
  if not exists (
    select 1 from pg_constraint
    where conname = 'programs_dates_check' and conrelid = 'public.programs'::regclass
  ) then
    alter table public.programs add constraint programs_dates_check
      check ((start_date is null and end_date is null) or (start_date is not null and end_date is not null and end_date >= start_date));
  end if;
end $$;

notify pgrst, 'reload schema';
