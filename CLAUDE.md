# SolomonQuest — rules for every coding session

SolomonQuest is a multi-school LMS: pnpm monorepo, `artifacts/api-server` (Express, service-role Supabase client) and `artifacts/solomonquest` (React/Vite). The API uses the service role, so **every route does its own authorization**; the database does not protect you.

## Standing instructions from the owner

- **Bug hunting is always deep.** When asked to find and fix bugs: trust nothing, test everything, and go deeper than the previous round. Read the code, then prove each finding with a test that fails before the fix and passes after. Cover every role (super admin, platform supervisor, admin, teacher, staff, student, parent, no-school account) and every feature touched.
- **Anything built must be tested, debugged and confirmed** before it is reported as done. Report test numbers honestly, including failures.
- **Always give the owner the commands to run before deploying** (SQL files in order, with links; then `git pull --no-edit origin <branch>`, `pnpm install`, `pnpm run build`, Deploy → Redeploy).
- **Implementer record:** every commit carries the session's Co-Authored-By trailer, which records the model that wrote it. Never remove or rewrite those trailers. When reporting a bug, check `git log` for the commit that introduced it and tell the owner which trailer it carries.
- Never put secrets, keys or the owner's personal details in the repo.

## Security rules (learned from the release-candidate audit)

1. **One shared tenant check.** An account can belong to several schools (`school_memberships`). Never decide access from `profiles.school_id` or `profiles.role` alone. Use the shared helpers in `artifacts/api-server/src/lib/` to ask "is this user a <role> of *this* school?", and scope every query by the school the request is about.
2. **Test with awkward accounts.** Test suites must include a person with several roles across two schools, a parent of a child in another school, a platform supervisor with only default permissions, and an account with a role but no school. A new route is not done until it has been tried by each of these.
3. **A change to who can belong where requires a review of every route it affects**, in the same change (membership, roles, impersonation/View-as, Test Mode, invitations, admissions).
4. **No unused routes.** If the UI doesn't call an endpoint, delete it rather than leaving it reachable.
5. **Security review before every launch or large feature**, including the "attacker who belongs to two schools" case, rate-limit/lockout abuse, and owner/admin escalation.

## Database migrations

- Root `*.sql` files are run by hand in the Supabase SQL editor. Each must be idempotent (safe to run twice) and must add a row to `verify-migrations.sql`.
- In `verify-migrations.sql` use `to_regclass()` / `to_regprocedure()`, never `'x'::regclass` (it errors when the object is missing).
- `school_memberships` has a composite primary key: never embed `profiles` ↔ `schools` in a PostgREST select (PGRST201); do two queries.
- SECURITY DEFINER functions must `set search_path = public, pg_temp` and be revoked from `anon`/`authenticated` unless clients must call them.

## Checks before pushing

- `npx tsc -b lib/api-client-react lib/api-zod`, then typecheck both artifacts (no new errors vs. the baseline: api-server 12, solomonquest 26).
- `pnpm run build`.
- `node scripts/i18n-check.mjs` in both artifacts, `scripts/help-i18n-check.mjs` and `scripts/video-url-check.mjs` (solomonquest), `scripts/sop-check.mjs` (api-server).
- All user-facing strings in en, pt, fr, es and sw.
