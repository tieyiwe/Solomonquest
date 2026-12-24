-- platform-feature-analytics.sql
-- CONSOLE ANALYTICS FOR THE NEWER FEATURES: help sessions, platform support
-- visits (School assist, View school), sponsorships, donations, admission
-- payments, card disputes, and people a school suspended.
-- (GET /api/super-admin/analytics/schools, next to platform-analytics.sql.)
--
-- One row per school with its figures as JSON. Everything counted here is an
-- event or a sum of one school, so the API adds the schools up. Money is per
-- currency, never mixed: [{"currency": "usd", "cents": 1500, "count": 2}].
--
-- Run in the Supabase SQL editor AFTER help-sessions.sql. Idempotent: safe to
-- run twice. Server only (revoked from anon/authenticated). Until it has run,
-- the Analytics page shows everything but this part.

create or replace function public.platform_feature_figures(p_school_ids uuid[], p_from date, p_to date)
returns table(school_id uuid, figures jsonb)
language sql
stable
security definer
set search_path = public, pg_temp
as $$
  with ids as (select distinct x as id from unnest(p_school_ids) as x),
  -- UTC days, as in platform_school_figures().
  span as (select (p_from::timestamp at time zone 'UTC') as a, ((p_to + 1)::timestamp at time zone 'UTC') as b)
  select ids.id, jsonb_build_object(
    'help', (
      select jsonb_build_object(
        'requests', count(*) filter (where h.kind = 'request'),
        'offers', count(*) filter (where h.kind = 'offer'),
        'held', count(*) filter (where h.started_at is not null),
        'solved', count(*) filter (where h.outcome = 'solved'),
        'pending', count(*) filter (where h.outcome = 'pending'),
        'minutes', coalesce(round(sum(extract(epoch from h.ended_at - h.started_at)) filter (where h.started_at is not null and h.ended_at is not null) / 60), 0))
      from public.help_sessions h, span where h.school_id = ids.id and h.created_at >= span.a and h.created_at < span.b),
    'helpCategories', coalesce((
      select jsonb_object_agg(c.category, c.n) from (
        select h.category, count(*) as n from public.help_sessions h, span
        where h.school_id = ids.id and h.category is not null and h.created_at >= span.a and h.created_at < span.b group by 1) c), '{}'::jsonb),
    'support', (
      select jsonb_build_object('assists', count(*) filter (where v.mode = 'assist'), 'views', count(*) filter (where v.mode = 'view'))
      from public.platform_view_sessions v, span where v.school_id = ids.id and v.created_at >= span.a and v.created_at < span.b),
    'sponsorships', (
      select jsonb_build_object(
        'new', count(*) filter (where s.created_at >= span.a and s.created_at < span.b),
        'active', count(*) filter (where s.sponsor_id is not null and s.ended_at is null))
      from public.application_sponsors s, span where s.school_id = ids.id),
    'donations', coalesce((
      select jsonb_agg(jsonb_build_object('currency', d.currency, 'cents', d.cents, 'count', d.n) order by d.currency) from (
        select lower(g.currency) as currency, sum(g.amount_cents - g.refunded_cents) as cents, count(*) as n from public.donations g, span
        where g.school_id = ids.id and g.status in ('received', 'refunded') and g.received_at >= span.a and g.received_at < span.b group by 1) d), '[]'::jsonb),
    'admissionPayments', coalesce((
      select jsonb_agg(jsonb_build_object('currency', d.currency, 'cents', d.cents, 'count', d.n) order by d.currency) from (
        select lower(p.currency) as currency, sum(p.registration_cents + p.tuition_cents - p.refunded_cents) as cents, count(*) as n from public.admission_payments p, span
        where p.school_id = ids.id and p.paid_at >= span.a and p.paid_at < span.b group by 1) d), '[]'::jsonb),
    'refundsOwed', (select count(*) from public.admission_payments p where p.school_id = ids.id and p.status in ('refunding', 'refund_owed')),
    'disputes', (
      select jsonb_build_object(
        'opened', count(*) filter (where d.opened_at >= span.a and d.opened_at < span.b),
        'open', count(*) filter (where d.closed_at is null))
      from public.payment_disputes d, span where d.school_id = ids.id),
    'suspended', (select count(*) from public.school_member_suspensions m where m.school_id = ids.id))
  from ids;
$$;
revoke all on function public.platform_feature_figures(uuid[], date, date) from public, anon, authenticated;
grant execute on function public.platform_feature_figures(uuid[], date, date) to service_role;

notify pgrst, 'reload schema';
