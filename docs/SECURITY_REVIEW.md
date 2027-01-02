# Security review checklist

Run through this before every launch and every large feature (CLAUDE.md,
security rule 5). Write the answer to each line in the pull request or the
report; "n/a" needs a reason. Prove findings with a failing test first.

## 1. The attacker who belongs to two schools

An account can be a student at Alpha and an admin at Beta, a teacher in
both, or a parent linked by one school to a child at another.

- [ ] Every check on **another person** ("is this a student of my school?")
      uses `schoolRoleOf` / `schoolRolesOf` / `otherSchoolsOf`
      (`artifacts/api-server/src/lib/tenant.ts`), never `profiles.school_id`
      or `profiles.role`. `node artifacts/api-server/scripts/tenant-check.mjs` passes.
- [ ] Every check on **the caller** acts in their active school only
      (`callerHasSchoolRole` / `requireSchoolRole` / `assertSameSchool`); a
      school id sent in the request is compared with the caller's.
- [ ] What a school reads about a person is scoped to **that school**:
      courses, grades, attendance, payments, parents, shares, reports. A
      student of two schools must not show one school's records to the other.
- [ ] Anything that hands out a session or a credential (View as, Test Mode,
      set-up links, password resets) refuses someone who also belongs to
      another school, and the school owner.
- [ ] Removing or demoting someone takes away everything they had in that
      school (memberships, course teacher of record, test mode).
- [ ] The awkward accounts in `tests/realstack/suites/tenant` tried every
      new route (`pnpm test:security`).
- [ ] An object reached through a personal tie (teacher of record, own
      enrolment, parent link, own note or message) is also in the caller's
      ACTIVE school (`courseHere`, `assertSameSchool`): someone working in
      Beta never sees or changes Alpha's, and lists, counts and recipients
      come from memberships, not `profiles.school_id`.
      `tests/realstack/suites/multi-owner` sweeps every route as people with
      roles in several schools; a request from a tab still showing another
      school is refused (409 `school_changed`).
- [ ] A person's role in a school, their active school and their removal
      change through `setMemberRole`, `setActiveSchool` and `removeMembership`
      (`lib/memberships.ts`; one step each in the database,
      membership-lifecycle.sql), never by writing `profiles.role` /
      `profiles.school_id` after reading them: a switch or a role change in
      between must not land on the person's other school, or put an old role
      back. Any path that lowers a role (invitation, approval, import) also
      takes away teacher of record. `tests/realstack/suites/lifecycle` races
      them and checks the database-wide invariants.
- [ ] Anything decided from a per-server cache (the 30-second profile cache)
      holds on a second instance too: test with a second copy of the app.
- [ ] A student or parent reaches a course's content only through an active
      enrolment (theirs or their child's, `lib/courseAccess.ts`): not another
      course of the school, not a program sibling, not after being dropped,
      not while the program is in Deleted programs, and the RLS helpers agree.
      `tests/realstack/suites/student-isolation` sweeps every route.

## 2. Owner / admin escalation

- [ ] Nobody but a super admin grants super admin or platform supervisor, or
      acts on one.
- [ ] Another admin can't demote, delete, view as, or reset the school owner,
      nor edit their profile or set Test Mode on them (`refuseIfOwnerAccount`,
      lib/tenant.ts): every route that takes a user id. a supervisor never
      demotes a live school's owner.
- [ ] Ownership only moves by the owner's transfer (routes/ownership-transfer.ts:
      the owner's password and confirmed email, the new owner's own password,
      confirmed email and the school's transfer code; or a super admin's
      audited override). The `ownership-transfer` suite covers it.
- [ ] A change to where the school's money goes (Zelle recipient, Stripe
      account) by anyone but the owner tells the owner (`lib/payoutNotice.ts`).
- [ ] The owner's powers (payment details, web address and domain, school
      deletion) go through `requireOwnerPower` (`lib/ownerPowers.ts`) on every
      route that touches them, including new ones; no admin holds one by
      default; a grant ends with the admin role, a suspension or a new owner
      and never comes back; a school with no owner is the super admin's only
      (`tests/realstack/suites/owner-powers`).
- [ ] A demotion takes the person off the school's courses on every path
      (single, bulk, console); a parent account never gets another role.
- [ ] A role the API lets into a route has a screen that calls it for that
      role; `suites/role-sweep` pins what staff and another teacher can
      change, `suites/privilege` what each console permission opens.
- [ ] Changing where money goes (Stripe Connect, its dashboard, Zelle) and
      moving ownership wait for a confirmed email (lib/emailGate.ts).
- [ ] A platform supervisor with only the default permission gets no 2xx
      outside it (the `rc` supervisor sweep).
- [ ] Test Mode and View as never reach a higher role than allowed, or
      another school.
- [ ] "View school (read only)" (`lib/viewSession.ts`) stays read-only and
      in one school: every non-GET route, and every GET that writes, is
      refused while the X-View-Session header is present; a bad, expired,
      ended or another account's token is refused, never ignored; a GET with
      an incidental write (mark read, self-heal, cache refresh) skips it when
      `isViewOnly(req)`. The `viewonly` suite compares the database before
      and after every route.
- [ ] Help sessions (`lib/helpSessions.ts`): one school, one helper, one
      single-use code; paused when the helped person isn't watching; a new
      route is placed in `lib/helpAreas.ts` (unknown writes are refused);
      passwords, roles, owner powers, payouts, paying and handing in work are
      never reachable; every change is logged under the helper's name. The
      `help` suite covers it.
- [ ] School assist (same file, mode `assist`, X-Assist-Session header) is
      super admin only, in one school: a read-only token is refused in it and
      an assist token in the read-only header; every change re-reads the
      session and the account; writes on the super admin's own account are
      refused (`assistGuard`, `assistOnOwnAccount`: add any new route that
      acts on "me"); every change has a `school_assist_change` audit row. The
      `assist` suite tries every write route against another school.

## 3. Rate limits and lockouts

- [ ] New write routes that send e-mail, take public submissions or do heavy
      work are in the matching limiter list in `app.ts`.
- [ ] Limits are keyed so that an attacker can't use up someone else's budget
      (a forged token naming a victim's id must not lock the victim out).
- [ ] Password re-checks and codes are limited per account across IPs, and
      concurrent attempts can't exceed the limit.

## 4. No raw database errors to the browser

- [ ] Error responses say what to do, never `error.message` from Postgres /
      PostgREST (table names, constraint names, SQL). Log the detail with
      `req.log` / `logger` instead.
- [ ] No stack traces in responses (the `attacks` suite checks error bodies).

## 5. RLS and grants

- [ ] New tables: RLS on, no grants to `anon` / `authenticated` unless the
      browser must read them (rls-lockdown.sql convention); the `rls` suite
      covers them.
- [ ] Storage buckets and realtime publications only expose what the
      browser needs.
- [ ] A rule the API enforces on rows the browser also reads directly (chat,
      internal messages, forum comments, notifications) is in the RLS policy
      too: the Role Permissions switches are (`role_feature_on`,
      role-permission-rls.sql). A new switch or lock: check both doors.

### Several roles in one school (several-roles.sql)

- [ ] The caller's rights come only from the role they are USING
      (`req.userRole`), never from the ones they hold. Questions about another
      person ("is this one of our students?") use the roles that person HOLDS.
- [ ] A new table that hangs on a role (privileges, powers, codes) ends when
      that role is taken away, and only then.
- [ ] Nobody gives themselves a role or a privilege, grades, marks, pays or
      certifies themselves in their other role (the owner may).
- [ ] A new permission is in `lib/roleFeatures.ts` (area or action, for which
      roles, on or extra), in the web copy `lib/featureGroups.ts`, and tried on
      and off by `suites/role-permissions`; `suites/several-roles` stays green.

## 6. SECURITY DEFINER functions

- [ ] `set search_path = public, pg_temp`.
- [ ] `revoke execute ... from public, anon, authenticated` unless clients
      must call them.
- [ ] They check who is asking when clients can call them.

## 7. Migrations and verify coverage

- [ ] Every new root `*.sql` is idempotent, listed in
      `tests/realstack/order.txt`, and has rows in `verify-migrations.sql`
      (`to_regclass()` / `to_regprocedure()`).
- [ ] `node scripts/verify-coverage-check.mjs` passes.

## 8. No unused routes

- [ ] `node artifacts/api-server/scripts/unused-routes-check.mjs` passes: a
      route the web app doesn't call is deleted, or allow-listed with its real
      caller (cron, webhook, health check, e-mail link, maintenance tool).

## 9. Before deploying

- [ ] `.github/workflows/checks.yml` is green (build, typecheck baseline,
      i18n/help/SOP/video checks, verify coverage, tenant check, unused
      routes, real-stack security suites).
- [ ] The owner has the SQL files to run, in order, and the deploy commands.
