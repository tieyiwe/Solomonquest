# Tests

## Real-stack security suites (`tests/realstack`)

The API uses Supabase's service role, so every route does its own
authorization and the database does not protect it. These suites run the
**real** API (built from this checkout, real supabase-js, real token
checks) against a **real** Postgres 16 database with every migration applied
and real PostgREST in front of it, through a small Supabase-shaped gateway.
Only outgoing e-mail, PDF parsing and the logger are stubbed.

```bash
pnpm install
pnpm test:security                 # every suite (CI runs exactly this)
tests/realstack/run.sh rc tenant   # some suites
RS_SKIP_SETUP=1 tests/realstack/run.sh join   # reuse the database from the last run
node tests/realstack/suites/tenant/run.mjs "teacher card"   # one check (after a run built the app)
```

### What you need

| | default | |
|---|---|---|
| Postgres 16 | `PGHOST=127.0.0.1 PGPORT=5432 PGUSER=postgres` (+ `PGPASSWORD`) | a socket directory works for `PGHOST` |
| test database | `RS_DB=sq_realstack` | dropped and re-created by every run |
| PostgREST 12.2.3 | `POSTGREST_BIN=postgrest` (on `PATH`) | listens on `RS_PGRST_PORT=54721` |
| in-process gateways | a free port chosen by the system | |
| `psql`, `curl`, Node 22 | | |

Use your own `RS_DB` and ports when several people (or sessions) share one
Postgres cluster: a run truncates every table of its database before each check.

### Suites

| suite | checks |
|---|---|
| `rc` | the release-candidate audit findings (each failed before its fix), the platform-supervisor sweep (every route as a supervisor with only the default permission), supervisor revoke/suspend timing, the multi-school member sweep and the orphan sweep (accounts with a role but no school) over every GET route, account states, races |
| `join` | apply-first join: codes, guest applications, status links, approval, invitations, open sign-up, multi-school apply; school requests confirm the sign-in email with a code (school-request-email-codes.sql: no / wrong / expired / used / another account's code refused, twenty at once, resend limits, a stranger can't lock the address); requests made before codes can't be approved until confirmed (console Send code, /verify-email); unverified owners and admins get one automatic code (twenty sign-ins at once), the banner, and the super admin's bulk send (unverified only, once each, super admin only) |
| `delete-users`, `delete-errors` | who may delete whom; the real cause of a failed delete reaches the admin |
| `course-delete` | a removed teacher's or student's leftovers never block deleting a course; a course with records says what's in it and an admin can delete it with their password (grades kept on transcripts); removing someone from a school drops their enrollments; re-adding re-activates |
| `courses` | a course is in one of its own school's programs or standalone; switching to standalone clears the program |
| `schools` | super admin deletes schools (empty: permanent; with people: archived); the list, dashboard stats and billing agree afterwards; lifecycle: archived keeps programs/courses/enrollments, restore brings them all back, after the 30 days the school is purged with its programs and courses |
| `rls` | direct PostgREST with the anon key and user JWTs: table reads/writes per role, privilege escalation, rpc reachability, forged JWT |
| `attacks` | attack simulation: forged tokens, IDOR, injection, SSRF, XSS in e-mails, rate limits, headers |
| `tenant` | the shared tenant check with the **awkward accounts**: a person with several roles across two schools, a parent of a child in another school, a platform supervisor with only default permissions, an account with a role but no school; a write sweep and a cross-tenant GET sweep |
| `tuition-flex` | flexible installments (flexible-installments.sql): the plan and its database constraints, one charge per student, partial payments by admin record, Zelle and card (the real Stripe SDK against a local stand-in, signed webhooks), overpayment and concurrency, fixed plans unchanged, switching fixed/flexible never bills twice, a course inside a program is never charged its own price, reminders, exports, and the awkward accounts |
| `student-isolation` | what a student in ONE course (standalone, or one course of a program) and their parent can read or change, plus a dropped student, a student whose program was deleted and a student of two schools: every GET route and every write route with another course's, a program sibling's, a classmate's, school B's, a deleted program's and draft ids (path, query and body), the database compared before/after each write, e-mails sent, direct PostgREST reads; one check per finding. The world (`world.mjs`) marks every piece of content `QX_<scope>_...` so a leak names where it came from; `sFlow` is a guest who enrolled in a standalone course from the school's page (through the same sweeps), and a self-enrolment check covers who may enroll in which course |
| `viewonly` | "View school (read only)" for platform staff and the platform analytics: a viewing session gets every GET the school's own admin gets, in that school only (no other school's data, no credentials, no e-mail), and every non-GET route is refused while viewing with the database compared before/after (so are the GETs that write); forged, malformed, empty, expired, ended and another account's view tokens are refused and never fall back to the account's own access; supervisors need `schools.view_inside` (revoking it ends the session); school roles and the awkward accounts can't start one; archived and suspended schools are viewed read-only; start/end audit rows; analytics per school and in total equal seeded values and the schools' own balances, P&L and at-risk report, archived schools left out, access only with `analytics.view` |
| `multi-owner` | one account that owns and runs several schools, and people with different roles in different schools (admin here / teacher there, parent here / staff there, student here / staff there, teacher, student and parent in two schools): switching (the right home per role, archived schools never offered, leaving a suspended one), the "All my schools" overview (only schools they run, figures per school, totals), every GET route and every write route as each of them in each of their schools with the other schools' ids (path, query, body; database compared before/after; e-mails), dashboards counted by membership, notifications per account but named and linked to their school, `/me/schools/locate`, Test Mode one-school only, and two tabs (a request from a tab still showing the previous school is refused, 409 `school_changed`). The world (`world.mjs`) marks content `QX_<school>_...` |
| `notifications` | every in-app notification and notification e-mail (`lib/notifications.ts`): exact recipients for resources, announcements (course and school-wide), grades (also a child at another school), forum, chat, internal messages, role changes and removals, staff invitations accepted, transcripts, teacher reminders and "due soon" (the scheduled runner); each recipient's language, the school's name, logo and a link that opens in that school; preferences and the in-app switch; nobody outside the school or who left it (the multi-school admin, teacher and student, a parent of a child elsewhere, the supervisor, the orphan); no duplicates when the same event fires twice; the bell's count, list and read routes; every stored link is a page of the app (`Router.tsx`) |
| `standalone` | standalone-course enrollment from the school page (standalone-enrollment.sql): the public list, the creator's pricing (free, one price, fee + fixed or flexible rest), guest code → enrolled → set-password link, signed-in and existing accounts, card (local Stripe stand-in, signed webhooks, card unavailable) and Zelle (pending → admin marks received → enrolled), decline, charging exactly once (double clicks, two tabs, webhook + admin at once), the awkward accounts, the admissions/enrollment alerts to the school's admins and owner (right school, language, deduplicated, working link), the money fixes: a second card payment of a fixed installment is recorded, two flexible checkouts can't overshoot, `/tuition-payments/me` is scoped to the active school; and the 2026-12-21 sweep (`sweep:` checks): no signed-in application to a closed school or a draft course, approval never lowers a role the person has in the school (the owner working elsewhere as a student), card-paid application fees alert every admin and the owner, declined / rejected rows can't be paid (open checkout closed), the enrollment fee is charged once with two requests pending, invitations to deleted or suspended schools refused, parent invitations and "Copy account link" by membership, applicant notices through `deliver()`, and twenty-at-once races; then the owner's decisions (`decision:` checks): a rejected application is re-opened before it can be approved, email-code limits per address and requester (a stranger can't lock someone else's address out; floods still stop), staff / teachers / parents of another school admitted here as students, enrollment fees of 0 or at least 0.50 |
| `money` | the payments sweep (Dec 2026): a card payment that settles later (bank debit, `async_payment_succeeded`) is recorded once and a failed one never; a parent linked by another school can't open this school's receipts and isn't e-mailed its receipts or balance reminders; two clicks on "Connect Stripe" make one Stripe account; a double click on Mark paid never over-records; two tabs starting the same tuition payment get one charge; amounts beyond the money columns and impossible dates are refused cleanly (plans, ledger, Zelle, expenses); an application fee confirmed on the way back from Stripe is recorded like the webhook's and tells every admin once; payment notices name their school; and the probes that found nothing, kept as regression checks: ledger = statement = receipts = balances = exports = P&L, formulas in every export, twenty confirms / undos / voids / refunds at once, the webhook refusing unsigned, forged and misconfigured calls |
| `settings-grading` | the school Settings page and grading: what the public school pages give away (no owner id, submission-copy staff or domain request), role-permission switches read back and only known ones stored, every application-form question type saves (application-form-types.sql), reminders scoped to the active school and a teacher's to their own students, a rename to another school's name refused with a reason, web addresses bounded, pending work of a two-school student, submission copies collapse while unread (no flooding) and open the assignment, uploads limited per student, a resubmission racing a grade never changes graded work, no student e-mails in teachers' grade lists, a dropped student's transcript closed to the teacher, the AI assistant's prompt (a local stand-in for the model API: counts by membership, this school's courses only, staff text kept as data, who may use it), a school request decided once when approve and reject race, custom CSS images limited to the school's own uploads (older saved CSS stripped on the public page), the AI broadcast e-mail reaching people with e-mail switched off (by design), and the admin's submission-copy link opening the course's Assignments tab |
| `role-permissions` | Settings → Role Permissions (`lib/roleFeatures.ts`): every switch, off then on, for each role it is offered to (route refused with `feature_off`, `/permissions/my`, other roles and admins untouched), writes too, path spelling, defaults all on, admins/parents/platform staff/no-school accounts never blocked, switches only for the roles they apply to, the active school decides (a teacher at Alpha with it off and at Beta with it on, a teacher at Alpha who studies at Beta), marks hidden from a student's assignment lists with Grades off, module items, calendar and search filtered, the bell's message count |
| `public` | what signed-out routes return (school lookups, the public course list, the school page's other reads): branding only, no owner/account ids, e-mails, unverified custom domains, internal settings or staff course fields; unknown and archived schools answer the same 404; CORS (ALLOWED_ORIGINS and a school's verified custom domain allowed, anything else refused, never reflected); the cron and Stripe webhook secrets fail closed without saying why; security headers |
| `member-ids` | a member number per school (member-numbers.sql): a teacher of Alpha who is a student of Beta switching back and forth keeps each school's number; every route that shows an ID (user list, cards, search, global search, progress report, attendance roll and export, transcript shares, parent view, past-grades export, the platform console) answers this school's number and never another's, also while the person works in the other school; search and bulk import (students, past grades) match by this school's number only, any case or T-/S- prefix; the backfill keeps single-school IDs exactly and puts a multi-school person's old ID in the school its letters belong to (run twice: no change); 20 people with the same name signing up and joining at once each get a unique number; a role change changes only the prefix; "Your schools" lists only the person's own schools with their role and number there; the table is closed to direct PostgREST reads |
| `ui` (opt-in: `pnpm test:ui`) | the built web app in real Chromium (`tests/ui/run.mjs`): every public page on iPhone SE (320), iPhone 13 (390), Pixel 7 (412) and desktop, in English and French (no sideways scroll, raw keys, `undefined`/`NaN`, controls hidden under fixed bars, tap targets under 24px); the home slideshow (no flick or swipe changes slides) and the Join/Create bar; the install card never covers that bar; the service worker registers on the first visit without reloading it; offline reload from the cache; a shared computer (the next student never sees the previous one's draft); the public page's Live badge; the console's `?section=` link for a supervisor with the default permission; the profile's "Your schools" card (a person in two schools: both schools with their role and number there, at 390px and 1280px in all five languages). Needs `pnpm run build` and Playwright (`npm i -g playwright@1.63.0 && npx playwright install chromium`); CI job `ui-phones` |
| `ui` (opt-in: `pnpm test:ui`) | the built web app in real Chromium (`tests/ui/run.mjs`): every public page on iPhone SE (320), iPhone 13 (390), Pixel 7 (412) and desktop, in English and French (no sideways scroll, raw keys, `undefined`/`NaN`, controls hidden under fixed bars, tap targets under 24px); the home slideshow (no flick or swipe changes slides) and the Join/Create bar; the install card never covers that bar; the service worker registers on the first visit without reloading it; offline reload from the cache; a shared computer (the next student never sees the previous one's draft); the public page's Live badge; the console's `?section=` link for a supervisor with the default permission. Needs `pnpm run build` and Playwright (`npm i -g playwright@1.63.0 && npx playwright install chromium`); CI job `ui-phones`; Role Permissions in the browser (every feature shown by default, all switched off per role: gone from menus, top bar and course tabs, direct links say the school turned it off, back on; one switch for a teacher of two schools; the Settings page's 6 groups and 21 switches), Help Center layers (console guides for super admins only, a school's people only their own, visitors only visitor guides) and the admin's submission-copy link |

`suites/seed-core.mjs` is the common world: schools Alpha (`sA`) and Beta
(`sB`), their admins, teachers, students and parents, courses and enrolments.
A check seeds it afresh; alias ids (`"sA"`, `"s1"`) become fresh uuids, and
`call(method, path, "s1", body)` signs a real JWT for that user.

### Pieces

| file | what |
|---|---|
| `config.mjs` | every connection setting, from the environment |
| `setup-db.sh` | fresh database: `bootstrap.sql`, then the root migrations in `order.txt`, then `verify-migrations.sql` (all rows true). Fails when a root `*.sql` file is missing from `order.txt`. |
| `bootstrap.sql` | the Supabase base: roles, `auth.users`, `auth.uid()`, `storage`, `realtime`, default grants |
| `run.sh` | the entry point: database, PostgREST, routes list, app bundle, suites, summary (exit 1 on any failure) |
| `gateway.mjs` | `/rest/v1` → PostgREST, a small GoTrue on `auth.users` (`/auth/v1`), metadata-only `/storage/v1` |
| `build-app.mjs`, `stubs/` | bundles `artifacts/api-server/src/app.ts` with e-mail/PDF/logger stubbed |
| `harness.mjs`, `realctx.mjs` | seeding, `db.<table>` access, `call()`, `check()` |
| `gen-routes.mjs` | `routes.txt`, the route list the sweeps walk |

Logs: `tests/realstack/logs/<suite>.out` (and `<suite>.app.log` for the API's own log).

### Adding to it

* A new route is not done until the awkward accounts in `suites/tenant` have tried it.
* A new root migration goes into `order.txt` (setup fails otherwise) and gets a row in `verify-migrations.sql`.
* Keep checks independent: each one starts from the seed.

## Static checks (run in CI)

* `node artifacts/api-server/scripts/tenant-check.mjs` — a person's school or role must come from `src/lib/tenant.ts`, not their profile row.
* `node artifacts/api-server/scripts/unused-routes-check.mjs` — no API route the web app never calls (allow-list for webhooks, cron, health), and no web app call to a route that doesn't exist.
* `node scripts/typecheck-baseline.mjs`, `node scripts/verify-coverage-check.mjs`, the i18n / help / SOP / video-link checks.
* `node scripts/web-dist-check.mjs` (after `pnpm run build`) — the web build serves no source maps and no key with more power than the anon key.

`.github/workflows/checks.yml` runs all of it on every push and pull request.
