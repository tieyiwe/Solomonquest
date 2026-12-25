# SolomonQuest LMS

A multi-school learning management system: admissions, programs and courses, assignments and quizzes, grading, attendance, tuition, chat and a parent portal.

## Run & Operate

- `pnpm --filter @workspace/api-server run dev` — run the API server
- `pnpm --filter @workspace/solomonquest run dev` — run the web app (Vite)
- `pnpm run typecheck` — typecheck all packages
- `pnpm run build` — typecheck libs + build all packages
- `pnpm --filter @workspace/api-spec run codegen` — regenerate API hooks and Zod schemas from the OpenAPI spec
- Database: Supabase (Postgres + Auth + Storage). Migrations are the `.sql` files at the repo root, run by hand in the Supabase SQL editor; `verify-migrations.sql` checks them.

## Stack

- pnpm workspaces, Node.js, TypeScript 5.9
- API: Express 5, bundled by esbuild into `artifacts/api-server/dist/index.mjs`
- Web: React + Vite + Tailwind, static build in `artifacts/solomonquest/dist/public`
- Data: Supabase via `@supabase/supabase-js` (no ORM)

## Where things live

- `artifacts/api-server` — API (routes in `src/routes`, shared logic in `src/lib`)
- `artifacts/solomonquest` — web app (routes in `src/Router.tsx`)
- `lib/` — OpenAPI spec and generated client/Zod packages
- `scripts/slim-deploy.sh` — deployment post-build step that trims the image
- `ops/supabase-backups` — backup / scheduled-jobs GitHub Action copy
- `docs/PLATFORM_HANDOFF.md` — full handoff documentation

## Gotchas

- The deployment runs `scripts/slim-deploy.sh` after the build (CI=true only): it replaces node_modules with the API's few runtime externals and removes sources from the deployment image. A package the API bundle leaves external must be added to `RUNTIME_PKGS` there.
- The Supabase service role key is read from `SUPABASE_SVC_KEY` (falls back to `SUPABASE_SERVICE_ROLE_KEY`); see `.agents/memory/supabase-keys.md`.
