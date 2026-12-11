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
# This replaces node_modules with just the API's runtime externals
# (~60 MB). It is fail-safe: if anything goes wrong, the original
# node_modules is kept and the deploy carries on unchanged.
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

# Pin the exact versions the build was tested with.
DEPS_JSON=$(cd artifacts/api-server && node -e '
  const fs = require("fs");
  const out = {};
  for (const p of process.argv.slice(1)) {
    out[p] = JSON.parse(fs.readFileSync("node_modules/" + p + "/package.json", "utf8")).version;
  }
  console.log(JSON.stringify(out));
' "${RUNTIME_PKGS[@]}") || { log "could not read versions; skipping"; exit 0; }

TMP=$(mktemp -d)
cat > "$TMP/package.json" <<EOF
{ "name": "solomonquest-api-runtime", "private": true, "dependencies": $DEPS_JSON }
EOF
log "installing runtime deps: $DEPS_JSON"
if ! (cd "$TMP" && npm install --omit=dev --no-audit --no-fund --no-package-lock --loglevel=error >/dev/null); then
  log "runtime install failed; keeping full node_modules"
  rm -rf "$TMP"; pnpm store prune >/dev/null 2>&1 || true; exit 0
fi

BEFORE=$(du -sh node_modules 2>/dev/null | cut -f1)
mv node_modules .node_modules.full
mv "$TMP/node_modules" node_modules
rm -rf "$TMP"

# Check the server can load everything it needs before throwing the old tree away.
if node -e '
  Promise.all(process.argv.slice(1).map((p) => import(p))).then(
    () => process.exit(0),
    (e) => { console.error(e); process.exit(1); });
' "${RUNTIME_PKGS[@]}"; then
  # Workspace packages' own node_modules are symlinks into the old tree.
  rm -rf .node_modules.full artifacts/*/node_modules lib/*/node_modules
  pnpm store prune >/dev/null 2>&1 || true
  log "node_modules: $BEFORE -> $(du -sh node_modules | cut -f1)"
else
  log "runtime check failed; restoring full node_modules"
  rm -rf node_modules
  mv .node_modules.full node_modules
fi
exit 0
