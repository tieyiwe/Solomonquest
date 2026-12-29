#!/bin/bash
# Runs after the production build (see [deployment.postBuild] in .replit).
#
# The API is bundled into artifacts/api-server/dist by esbuild; at runtime it
# only needs the few packages the bundle leaves external. The frontend is
# served as static files from artifacts/solomonquest/dist/public. So the full
# development install (~550 MB of node_modules: Vite, TypeScript, React,
# test tools...) is dead weight in the deployment image, which Replit stores
# and loads on every cold start.
#
# This replaces node_modules with just the API's runtime externals, trims
# files inside them that nothing loads at runtime (source maps, type
# declarations, browser/CommonJS copies of pdf-parse and pdfjs-dist), and
# then deletes the TypeScript sources, which the deployed app never reads
# (the API runs dist/index.mjs, the site is served from dist/public).
# It is fail-safe: the slim tree must load every runtime package AND parse a
# real PDF (scripts/deploy-runtime-check.mjs) before anything is deleted; if
# anything goes wrong, the original node_modules and sources are kept and the
# deploy carries on unchanged.
set -u
cd "$(dirname "$0")/.."

API_DIST="artifacts/api-server/dist/index.mjs"
WEB_DIST="artifacts/solomonquest/dist/public/index.html"
# Keep in sync with what esbuild leaves external and the code imports
# (check with: grep -ohE 'from "[^".][^"]*"' artifacts/api-server/dist/*.mjs).
RUNTIME_PKGS=(pdf-parse nodemailer helmet express-rate-limit)

log() { echo "[slim-deploy] $*"; }

# Only in the deployment build (.replit sets CI=true for postBuild), never in
# the editor workspace, where the full install is needed for development.
if [ "${CI:-}" != "true" ] && [ "${SLIM_DEPLOY_FORCE:-}" != "1" ]; then
  log "not a deployment build (CI!=true); nothing to do"
  exit 0
fi

if [ ! -f "$API_DIST" ] || [ ! -f "$WEB_DIST" ]; then
  log "build output missing; skipping (keeping full node_modules)"
  pnpm store prune >/dev/null 2>&1 || true
  exit 0
fi

# The exact versions the build was tested with, of these packages and of
# everything they bring (scripts/runtime-deps.mjs).
TMP=$(mktemp -d)
if ! node scripts/runtime-deps.mjs "${RUNTIME_PKGS[@]}" > "$TMP/package.json"; then
  log "could not read versions; keeping full node_modules"; rm -rf "$TMP"; exit 0
fi
log "installing runtime deps: $(cat "$TMP/package.json")"
# --legacy-peer-deps: express-rate-limit's "peer" Express is already inside the
# bundle; npm would otherwise install the newest one, 60 packages nobody uses.
# --ignore-scripts: no package here needs to run anything to be installed.
if ! (cd "$TMP" && npm install --omit=dev --legacy-peer-deps --ignore-scripts --no-audit --no-fund --no-package-lock --loglevel=error >/dev/null); then
  log "runtime install failed; keeping full node_modules"
  rm -rf "$TMP"; pnpm store prune >/dev/null 2>&1 || true; exit 0
fi

# Trim what nothing loads at runtime. Only exact, known paths and file
# types: the runtime check below proves the result still works.
(
  cd "$TMP/node_modules" || exit 0
  find . -type f \( -name '*.map' -o -name '*.d.ts' -o -name '*.d.mts' -o -name '*.d.cts' \
    -o -name '*.md' -o -name '*.markdown' \) ! -iname 'license*' -delete 2>/dev/null
  # pdf-parse: the bundle imports its ESM build ("import" condition), which
  # imports pdfjs-dist/legacy/build/pdf.mjs, which loads ./pdf.worker.mjs.
  rm -rf pdf-parse/dist/pdf-parse/cjs pdf-parse/dist/pdf-parse/web pdf-parse/dist/worker pdf-parse/bin
  rm -rf pdfjs-dist/build pdfjs-dist/web pdfjs-dist/types pdfjs-dist/image_decoders \
    pdfjs-dist/legacy/web pdfjs-dist/legacy/image_decoders
  rm -f pdfjs-dist/legacy/build/*.min.mjs
) || true

BEFORE=$(du -sh node_modules 2>/dev/null | cut -f1)
mv node_modules .node_modules.full
mv "$TMP/node_modules" node_modules
rm -rf "$TMP"

# Check the server can load everything it needs before throwing the old tree away.
if node scripts/deploy-runtime-check.mjs "${RUNTIME_PKGS[@]}"; then
  # Workspace packages' own node_modules are symlinks into the old tree.
  rm -rf .node_modules.full artifacts/*/node_modules lib/*/node_modules
  pnpm store prune >/dev/null 2>&1 || true
  log "node_modules: $BEFORE -> $(du -sh node_modules | cut -f1)"
  # Sources and build-only files: the deployed services only run
  # artifacts/api-server/dist/index.mjs and serve artifacts/solomonquest/dist/public
  # (see artifacts/*/.replit-artifact/artifact.toml). The editor workspace
  # keeps them: this only runs in the deployment build (CI=true).
  rm -rf artifacts/api-server/src artifacts/solomonquest/src artifacts/solomonquest/public \
    lib/*/src lib/api-spec/openapi.yaml node_modules/.cache
  log "deployment size: $(du -sh --exclude=.git . | cut -f1)"
else
  log "runtime check failed; restoring full node_modules"
  rm -rf node_modules
  mv .node_modules.full node_modules
fi
exit 0
