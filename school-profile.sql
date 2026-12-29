-- school-profile.sql
-- What a school says about itself, kept from its creation request so the new
-- admin doesn't type it again: a short description, its website and country.
-- The Settings page showed a Description box whose text was thrown away (there
-- was no column for it). Idempotent: safe to run twice.

-- Schools approved before this file: take what their request said. Only when the
-- columns are added: run again, it put back what a school had taken down since.
do $$
declare
  v_first boolean := not exists (select 1 from information_schema.columns where table_schema = 'public' and table_name = 'schools' and column_name = 'website');
begin
  alter table public.schools add column if not exists description text;
  alter table public.schools add column if not exists website text;
  alter table public.schools add column if not exists country text;
  if v_first then
    update public.schools s
       set description = coalesce(s.description, nullif(btrim(r.reason), '')),
           website = coalesce(s.website, case when r.website ~* '^https?://' then r.website end),
           country = coalesce(s.country, nullif(btrim(r.country), ''))
      from public.school_creation_requests r
     where r.school_id = s.id
       and r.status = 'approved'
       and (s.description is null or s.website is null or s.country is null);
  end if;
end $$;

do $$
begin
  if not exists (select 1 from pg_constraint where conname = 'schools_description_len') then
    alter table public.schools add constraint schools_description_len check (description is null or char_length(description) <= 2000);
  end if;
  if not exists (select 1 from pg_constraint where conname = 'schools_website_https') then
    alter table public.schools add constraint schools_website_https check (website is null or website ~* '^https?://');
  end if;
end $$;
