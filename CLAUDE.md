# SolomonQuest — rules for every coding session

SolomonQuest is a multi-school LMS: pnpm monorepo, `artifacts/api-server` (Express, service-role Supabase client) and `artifacts/solomonquest` (React/Vite). The API uses the service role, so **every route does its own authorization**; the database does not protect you.

## Standing instructions from the owner

- **Bug hunting is always deep.** When asked to find and fix bugs: trust nothing, test everything, and go deeper than the previous round. Read the code, then prove each finding with a test that fails before the fix and passes after. Cover every role (super admin, platform supervisor, admin, teacher, staff, student, parent, no-school account) and every feature touched.
- **Anything built must be tested, debugged and confirmed** before it is reported as done. Report test numbers honestly, including failures.
- **Always give the owner the commands to run before deploying** (SQL files in order, with links; then `git pull --no-edit origin <branch>`, `pnpm install`, `pnpm run build`, Deploy → Redeploy). Put every command in a fenced ```bash code block so it shows in colour; SQL file names as links, in order.
- **Implementer record:** every commit carries the session's Co-Authored-By trailer, which records the model that wrote it. Never remove or rewrite those trailers. When reporting a bug, check `git log` for the commit that introduced it and tell the owner which trailer it carries.
- Never put secrets, keys or the owner's personal details in the repo.
- **Usage limits: resume automatically.** When a usage limit stops the session or a helper agent, schedule this session to wake at the reset time (`send_later` at the time the error names) and carry on from where the work stopped, resuming helpers with SendMessage. Don't wait to be asked.
- **Full deepsweeps run on Fable, focused rounds on Opus (owner's choice).** Every helper agent started for a full deepsweep uses `model: "fable"` in the Agent tool, every helper of a focused round `model: "opus"`. Either way the sweep holds nothing back: these are real schools and real people.
- **"run deepsweep" (rule 1).** When the owner asks for a deep sweep in any wording or spelling ("run deepsweep", "deepsweep", "deep sweep", "do a deepsweep", "di a deepsweep", `/deepsweep`), optionally followed by an area, follow `.claude/skills/deepsweep/SKILL.md` completely. Save the report in `docs/sweeps/<date>.md`.
- **The sweep checklist grows itself (rule 2).** Whenever you find a bug the deepsweep checklist doesn't already cover, whether during a sweep or while doing something unrelated (a feature, a fix, a deploy), add the kind of bug to the "Lessons learned" list in `.claude/skills/deepsweep/SKILL.md`, in the same commit as the fix. You don't need to ask.
- **Every deepsweep improves deepsweep (rule 4).** Each sweep also looks outside its checklist (never-swept files, untried angles, blind reviewers), hunts the relatives of every new kind of bug, and updates its own method, lessons and `docs/sweeps/ledger.json` (`node scripts/sweep-map.mjs`). It may add and sharpen, never weaken: see section 8 of the skill. After adding a lesson, run `node scripts/sweep-map.mjs sync`.
- **Focused rounds, then a full sweep (rule 5).** After a full deepsweep, do 3 to 5 focused test-and-fix rounds on what it found, what changed and their relatives, then a full sweep that includes every new lesson. A full one is due sooner once 10 changes to the app, or 3 days, have passed since the last full sweep. `node scripts/sweep-map.mjs next` says which is due. At most one full sweep every 24 hours, to save usage, unless the owner asks for one: "full deepsweep" always means a full one, at once.
- **Two lanes (owner's choice, 2026-12-31).** *Fast lane:* a small change that doesn't touch money, permissions or deletion goes live after the tests it affects (run locally) and GitHub's `build-and-checks`. `node scripts/fast-lane.mjs` decides, not you: if it says "full checks", it is the full lane. Put `[fast]` in the last commit's message, push to the test branch, and merge when that job is green. The full set then runs by itself on the deploy branch: read its result, and fix or take back a failure at once and tell the owner. *Full lane:* everything else runs the full set green before it goes live.
- **Ship each finished request by itself.** Don't let it wait for the others; start GitHub's run as soon as it works and write help and SOPs meanwhile (they ship with it).
- **Suggest a deepsweep when one is due (rule 3).** After finishing a complex feature, several features in one go, or anything that touches who can see or change what (roles, memberships, payments, deletion, admissions, new routes or tables), offer the owner a deepsweep of the affected areas if they haven't asked for one. Say "Want me to run deepsweep on <areas>?" in the final message and name the areas. Don't start it without their yes.

## Security rules (learned from the release-candidate audit)

1. **One shared tenant check.** An account can belong to several schools (`school_memberships`). Never decide access from `profiles.school_id` or `profiles.role` alone. Use `artifacts/api-server/src/lib/tenant.ts`: `schoolRoleOf` / `schoolRolesOf` / `otherSchoolsOf` for another person ("is this user a <role> of *this* school?"), `callerHasSchoolRole` / `requireSchoolRole` / `assertSameSchool` for the caller, and scope every query by the school the request is about. `artifacts/api-server/scripts/tenant-check.mjs` flags new code that doesn't (reviewed exceptions: `scripts/tenant-check-allow.txt`, keep it short).
2. **Test with awkward accounts.** Test suites must include a person with several roles across two schools, a parent of a child in another school, a platform supervisor with only default permissions, and an account with a role but no school. A new route is not done until it has been tried by each of these: they live in `tests/realstack/suites/tenant` (`pnpm test:security`, see `tests/README.md`).
3. **A change to who can belong where requires a review of every route it affects**, in the same change (membership, roles, impersonation/View-as, Test Mode, invitations, admissions).
4. **No unused routes.** If the UI doesn't call an endpoint, delete it rather than leaving it reachable. `artifacts/api-server/scripts/unused-routes-check.mjs` enforces it (allow-list only for real non-UI callers: cron, webhooks, health checks, maintenance tools).
5. **Security review before every launch or large feature**, including the "attacker who belongs to two schools" case, rate-limit/lockout abuse, and owner/admin escalation: work through `docs/SECURITY_REVIEW.md`.

## Database migrations

- Root `*.sql` files are run by hand in the Supabase SQL editor. Each must be idempotent (safe to run twice), must add a row to `verify-migrations.sql` and must be listed in `tests/realstack/order.txt`.
- In `verify-migrations.sql` use `to_regclass()` / `to_regprocedure()`, never `'x'::regclass` (it errors when the object is missing).
- `school_memberships` has a composite primary key: never embed `profiles` ↔ `schools` in a PostgREST select (PGRST201); do two queries.
- SECURITY DEFINER functions must `set search_path = public, pg_temp` and be revoked from `anon`/`authenticated` unless clients must call them.

## Checks before pushing

`.github/workflows/checks.yml` runs all of these on every push and pull request; run them locally first.

- `npx tsc -b lib/api-client-react lib/api-zod`, then `node scripts/typecheck-baseline.mjs` (no new errors vs. the baseline: api-server 11, solomonquest 25; lower it when a count drops).
- `pnpm run build`, then `node scripts/web-dist-check.mjs`.
- `node scripts/i18n-check.mjs` in both artifacts, `scripts/help-i18n-check.mjs`, `scripts/video-url-check.mjs`, `scripts/covers-check.mjs`, `scripts/phone-columns-check.mjs`, `scripts/phone-password-check.mjs` `scripts/hooks-check.mjs` and `scripts/saved-answer-check.mjs` (solomonquest; the last two: a hook called only sometimes crashes the page; a refused save must not look saved), `scripts/error-texts-check.mjs` (a new message people are shown needs its line in `src/i18n/errors/{pt,fr,es,sw}.json`), `scripts/sop-check.mjs` and `scripts/app-url-check.mjs` (api-server).
- `node scripts/spanish-register-check.mjs`: Spanish says "tú" in the app, help, SOPs and everyday e-mails, "usted" for payments, accounting and pages and letters about admission or money, never both in one text.
- `node scripts/verify-coverage-check.mjs`, `node scripts/sweep-map.mjs --check`, `node artifacts/api-server/scripts/tenant-check.mjs`, `node artifacts/api-server/scripts/unused-routes-check.mjs`.
- `pnpm test:security` (real Postgres + PostgREST; see `tests/README.md`).
- All user-facing strings in en, pt, fr, es and sw. Routes answer in English (`{ error, code }`); `src/i18n/errors.ts` puts it in the reader's language on the way out, so pages decide on `code`, never on the words.
