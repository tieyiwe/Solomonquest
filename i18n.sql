-- Languages: each person's chosen language (also used for their emails), and
-- each school's default language for people who haven't chosen one.
-- Safe to run more than once.

alter table public.profiles add column if not exists locale text;
alter table public.schools  add column if not exists default_locale text;

do $$
begin
  if not exists (select 1 from pg_constraint where conname = 'profiles_locale_check') then
    alter table public.profiles add constraint profiles_locale_check
      check (locale is null or locale in ('en', 'pt', 'fr', 'es', 'sw'));
  end if;
  if not exists (select 1 from pg_constraint where conname = 'schools_default_locale_check') then
    alter table public.schools add constraint schools_default_locale_check
      check (default_locale is null or default_locale in ('en', 'pt', 'fr', 'es', 'sw'));
  end if;
end $$;
