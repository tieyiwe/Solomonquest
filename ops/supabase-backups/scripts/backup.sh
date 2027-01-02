#!/usr/bin/env bash
# Daily Supabase backup, in three steps the workflow runs in order:
#
#   backup.sh fetch   bring the dumps already kept (branch "backups") into $BACKUP_DIR
#   backup.sh dump    dump the database, encrypt it, check the encrypted file opens
#                     and holds the dump, then keep the newest $KEEP
#   backup.sh save    put $BACKUP_DIR back on the "backups" branch
#
# The rule all three follow: OLDER BACKUPS ARE NEVER REPLACED BY LESS. If the
# existing dumps can't be fetched, if the new dump can't be decrypted again,
# or if the set about to be saved has lost files it shouldn't have, the run
# stops with an error and the branch is left exactly as it was.
#
# Env:
#   SUPABASE_DB_URL     Postgres connection string (Supabase "Session pooler" URI)   [dump]
#   BACKUP_PASSPHRASE   passphrase for symmetric AES-256 encryption                  [dump]
#   BACKUP_DIR          where encrypted dumps are kept (default: backups)
#   KEEP                how many dumps to keep (default: 30)
#   BACKUP_BRANCH       branch that holds them (default: backups)
#   BACKUP_REMOTE       git remote (default: origin)
#
# Output: $BACKUP_DIR/solomonquest-YYYY-MM-DDTHHMMZ.dump.gpg
# Nothing from the database is ever printed, and the passphrase is never put
# on a command line (other processes on the machine can read those).
set -euo pipefail

BACKUP_DIR="${BACKUP_DIR:-backups}"
KEEP="${KEEP:-30}"
BRANCH="${BACKUP_BRANCH:-backups}"
REMOTE="${BACKUP_REMOTE:-origin}"
STATE=".backup-state" # what "fetch" found, for "save" to check against

count_dumps() { find "$BACKUP_DIR" -maxdepth 1 -name 'solomonquest-*.dump.gpg' -type f 2>/dev/null | wc -l | tr -d ' '; }
list_dumps() { find "$BACKUP_DIR" -maxdepth 1 -name 'solomonquest-*.dump.gpg' -type f -exec basename {} \; 2>/dev/null | sort; }

fetch() {
  mkdir -p "$BACKUP_DIR"
  local rc=0 sha=""
  # Exit 0: the branch exists. Exit 2: the repository answered and has no such
  # branch (the first run). Anything else: it could not be asked.
  sha="$(git ls-remote --exit-code --heads "$REMOTE" "$BRANCH" | cut -f1)" || rc=$?
  if [ "$rc" -eq 2 ]; then
    echo "No \"$BRANCH\" branch yet: this is the first backup."
    printf 'sha=\nfiles=\n' > "$STATE"
    return 0
  fi
  if [ "$rc" -ne 0 ] || [ -z "$sha" ]; then
    echo "Could not ask the repository for the \"$BRANCH\" branch (exit $rc). Stopping: the existing backups are left untouched." >&2
    exit 1
  fi
  # The branch exists, so its files MUST arrive. (This step used to carry on
  # after a failed fetch, and the save step then replaced 30 days of backups
  # with today's single dump.)
  git fetch --quiet --depth=1 "$REMOTE" "+refs/heads/$BRANCH:refs/remotes/$REMOTE/$BRANCH"
  local got
  got="$(git rev-parse "refs/remotes/$REMOTE/$BRANCH")"
  if [ "$got" != "$sha" ]; then
    echo "The \"$BRANCH\" branch changed while it was being fetched. Stopping; run again." >&2
    exit 1
  fi
  if git ls-tree -d --name-only "$got" -- "$BACKUP_DIR" | grep -q .; then
    git --work-tree=. checkout --quiet "$got" -- "$BACKUP_DIR"
    git reset --quiet -- "$BACKUP_DIR" 2>/dev/null || true
  fi
  local expected have
  expected="$(git ls-tree --name-only "$got" -- "$BACKUP_DIR/" | grep -c '\.dump\.gpg$' || true)"
  have="$(count_dumps)"
  if [ "$have" -ne "$expected" ]; then
    echo "The branch holds $expected backups but $have arrived. Stopping: the existing backups are left untouched." >&2
    exit 1
  fi
  { printf 'sha=%s\nfiles=' "$sha"; list_dumps | tr '\n' ' '; printf '\n'; } > "$STATE"
  echo "Existing backups: $have"
}

dump() {
  : "${SUPABASE_DB_URL:?SUPABASE_DB_URL secret is not set}"
  : "${BACKUP_PASSPHRASE:?BACKUP_PASSPHRASE secret is not set}"
  mkdir -p "$BACKUP_DIR"
  local stamp out tmp entries
  stamp="$(date -u +%Y-%m-%dT%H%MZ)"
  out="$BACKUP_DIR/solomonquest-$stamp.dump.gpg"
  tmp="$(mktemp)"
  # shellcheck disable=SC2064  # expand now: the names are local to this function
  trap "rm -f '$tmp' '$out.part'" EXIT

  # public = all app data; auth = user accounts (emails, password hashes);
  # storage = file metadata (the files themselves live in Supabase Storage and
  # are NOT in this dump). Custom format (-Fc) is compressed and restorable
  # table by table with pg_restore.
  pg_dump "$SUPABASE_DB_URL" \
    --format=custom \
    --no-owner --no-privileges \
    --schema=public --schema=auth --schema=storage \
    --file="$tmp"

  # Sanity check: the archive must be readable and contain table data.
  entries="$(pg_restore --list "$tmp" | grep -c 'TABLE DATA' || true)"
  if [ "${entries:-0}" -lt 1 ]; then
    echo "Backup looks empty (no TABLE DATA entries); refusing to keep it." >&2
    exit 1
  fi

  # The passphrase goes to gpg on its own file descriptor, not as an argument.
  gpg --batch --yes --quiet --pinentry-mode loopback \
    --passphrase-fd 3 \
    --symmetric --cipher-algo AES256 \
    --output "$out.part" "$tmp" 3<<<"$BACKUP_PASSPHRASE"

  # Open it again with the same passphrase and compare with the dump: a file
  # that can't be decrypted is not a backup. Nothing older is rotated out
  # before this has passed.
  local want got
  want="$(sha256sum < "$tmp" | cut -d' ' -f1)"
  got="$(gpg --batch --quiet --pinentry-mode loopback --passphrase-fd 3 --decrypt "$out.part" 3<<<"$BACKUP_PASSPHRASE" | sha256sum | cut -d' ' -f1)" || got="unreadable"
  if [ "$want" != "$got" ]; then
    echo "The encrypted backup does not decrypt back to the dump; refusing to keep it. Older backups are untouched." >&2
    exit 1
  fi
  mv "$out.part" "$out"

  echo "Backup written and verified: $(basename "$out") ($(du -h "$out" | cut -f1), $entries tables with data)"

  # Retention: keep the newest $KEEP dumps.
  list_dumps | sort -r | tail -n +"$((KEEP + 1))" | while read -r old; do
    rm -f "$BACKUP_DIR/$old"
    echo "Removed old backup: $old"
  done
}

save() {
  [ -f "$STATE" ] || { echo "Run \"backup.sh fetch\" first." >&2; exit 1; }
  local sha before now missing=0 n_before n_now newest
  sha="$(sed -n 's/^sha=//p' "$STATE")"
  before="$(sed -n 's/^files=//p' "$STATE")"
  now="$(list_dumps)"
  n_now="$(printf '%s\n' "$now" | grep -c . || true)"
  n_before="$(printf '%s\n' $before | grep -c . || true)"
  if [ "$n_now" -lt 1 ]; then
    echo "Nothing to save." >&2
    exit 1
  fi
  # Everything that was there must still be there, except what retention
  # rotated out (only the oldest, and only once more than $KEEP exist).
  newest="$(printf '%s\n' $before $now | grep . | sort -u | sort -r | head -n "$KEEP")"
  for f in $before; do
    if printf '%s\n' "$newest" | grep -qx "$f" && ! printf '%s\n' "$now" | grep -qx "$f"; then
      echo "Backup $f was on the branch and is missing from what would be saved." >&2
      missing=1
    fi
  done
  if [ "$missing" -ne 0 ] || { [ "$n_now" -lt "$n_before" ] && [ "$n_now" -lt "$KEEP" ]; }; then
    echo "Refusing to save: it would lose older backups ($n_before on the branch, $n_now here). The branch is left as it was." >&2
    exit 1
  fi

  git config user.name "backup-bot"
  git config user.email "backup-bot@users.noreply.github.com"
  local tmpdir
  tmpdir="$(mktemp -d)"
  cp "$BACKUP_DIR"/solomonquest-*.dump.gpg "$tmpdir"/
  # One fresh commit each time, so old dumps don't pile up in git history and
  # the repo stays small.
  git checkout --quiet --orphan backups-new
  git rm -rq --cached . 2>/dev/null || true
  rm -rf "$BACKUP_DIR" && mkdir -p "$BACKUP_DIR" && cp "$tmpdir"/*.dump.gpg "$BACKUP_DIR"/
  printf 'Encrypted Supabase backups. See README.md on main for how to restore.\n' > README-backups.txt
  git add "$BACKUP_DIR" README-backups.txt
  git commit -qm "Backup $(date -u +%Y-%m-%dT%H:%MZ)"
  if [ -n "$sha" ]; then
    # Replace the branch only if it is still the one that was fetched.
    git push -q --force-with-lease="refs/heads/$BRANCH:$sha" "$REMOTE" "backups-new:refs/heads/$BRANCH"
  else
    # First backup: create the branch; never overwrite one that appeared meanwhile.
    git push -q "$REMOTE" "backups-new:refs/heads/$BRANCH"
  fi
  echo "Saved $n_now backups to \"$BRANCH\"."
}

case "${1:-}" in
  fetch) fetch ;;
  dump) dump ;;
  save) save ;;
  *) echo "usage: backup.sh fetch|dump|save" >&2; exit 2 ;;
esac
