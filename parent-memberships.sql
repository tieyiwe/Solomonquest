-- parent-memberships.sql
-- Run by hand in the Supabase SQL editor, before (or right after) deploying.
-- Safe to run twice.
--
-- Progress e-mails, grade notices and announcements about a child now go only
-- to parents who belong to the child's school (owner's decision, 2026-12-26).
-- A parent link has no "confirmed" mark: it is only ever made when a parent
-- accepts the school's invitation, when the school links a parent it already
-- has, or by a sponsorship, so the link itself is the confirmation.
--
-- What can be missing is the MEMBERSHIP of an older parent.
-- school_memberships (2026-12-19) was filled from the ONE school an account
-- had at the time. A parent with children in two schools who accepted the
-- second school's invitation before that had only the second one kept: the
-- first would now silently stop writing to them.
--
-- This gives such a parent their place back, only where all of this is true:
--   * they are linked to a child who is a student of that school;
--   * they accepted that school's parent invitation (their own address), for
--     that child or for no child in particular;
--   * they have no role in that school today;
--   * the school hasn't removed them since (the audit log).
-- Nobody else is touched, and nobody's active school changes.

insert into public.school_memberships (user_id, school_id, role)
select distinct p.id, i.school_id, 'parent'
  from public.parent_student_links l
  join public.profiles p on p.id = l.parent_id
  join public.invitations i
    on lower(i.email) = lower(p.email)
   and i.role = 'parent'
   and i.status = 'accepted'
   and (i.student_id is null or i.student_id = l.student_id)
  join public.school_member_roles child
    on child.user_id = l.student_id and child.school_id = i.school_id and child.role = 'student'
 where coalesce(p.role, '') not in ('super_admin', 'platform_supervisor')
   and not exists (
     select 1 from public.school_memberships m where m.user_id = p.id and m.school_id = i.school_id)
   and not exists (
     select 1 from public.platform_audit_log a
      where a.action = 'user.removed_from_school'
        and a.target_id::text = p.id::text
        and a.metadata ->> 'schoolId' = i.school_id::text
        and a.created_at >= coalesce(i.accepted_at, i.created_at))
on conflict (user_id, school_id) do nothing;

-- What is left, per school: parents linked to one of its students who are not
-- members of it and for whom no accepted invitation was found. They get
-- nothing from that school (normal for a parent linked by the child's OTHER
-- school). A school that expects one of them invites them again as a parent.
select s.name as school, count(distinct l.parent_id) as linked_parents_who_are_not_members
  from public.parent_student_links l
  join public.school_member_roles child on child.user_id = l.student_id and child.role = 'student'
  join public.schools s on s.id = child.school_id
 where not exists (
   select 1 from public.school_memberships m where m.user_id = l.parent_id and m.school_id = child.school_id)
 group by s.name
 order by s.name;
