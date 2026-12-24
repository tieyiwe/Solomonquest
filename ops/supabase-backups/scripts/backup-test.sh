#!/usr/bin/env bash
# Tests scripts/backup.sh against a throwaway git remote and a local database.
# Nothing outside a temporary directory is touched.
#
#   TEST_DB_URL=postgresql://postgres@127.0.0.1:5432/some_test_db bash scripts/backup-test.sh
#
# Needs git, gpg, pg_dump and pg_restore. Prints one line per check and exits
# 1 if any failed.
set -uo pipefail
: "${TEST_DB_URL:?set TEST_DB_URL to a local test database}"
HERE="$(cd "$(dirname "$0")" && pwd)"
T="$(mktemp -d)"
trap 'rm -rf "$T"' EXIT
export GIT_CONFIG_GLOBAL="$T/gitconfig" GNUPGHOME="$T/gnupg"
mkdir -p "$GNUPGHOME" && chmod 700 "$GNUPGHOME"
git config --global user.name t && git config --global user.email t@example.invalid && git config --global init.defaultBranch main
PASS="correct horse battery staple $$"
fails=0
ok() { echo "ok    $1"; }
bad() { echo "FAIL  $1"; fails=$((fails + 1)); }
check() { if eval "$2"; then ok "$1"; else bad "$1"; fi; }

git init -q --bare "$T/remote.git"
# A fresh checkout, as the workflow gets one each night.
work() { rm -rf "$T/w"; git clone -q "$T/remote.git" "$T/w" 2>/dev/null; mkdir -p "$T/w/scripts"; cp "$HERE/backup.sh" "$T/w/scripts/"; cd "$T/w"; }
on_branch() { git --git-dir="$T/remote.git" ls-tree --name-only backups backups/ 2>/dev/null | grep -c '\.dump\.gpg$' || true; }
run() { ( cd "$T/w" && SUPABASE_DB_URL="$TEST_DB_URL" BACKUP_PASSPHRASE="$PASS" KEEP="${KEEP:-30}" bash scripts/backup.sh "$1" ) > "$T/out.log" 2>&1; }

work; git commit -q --allow-empty -m init; git push -q origin HEAD:main

# 1. First run: no branch yet.
work
run fetch && run dump && run save
check "first run creates the branch with one backup" '[ "$(on_branch)" = 1 ]'
first="$(git --git-dir="$T/remote.git" ls-tree --name-only backups backups/ | head -1)"
git --git-dir="$T/remote.git" show "backups:$first" > "$T/first.gpg"
gpg --batch --quiet --pinentry-mode loopback --passphrase-fd 3 --decrypt "$T/first.gpg" 3<<<"$PASS" > "$T/first.dump" 2>/dev/null
check "the saved backup opens with the passphrase and lists table data" '[ "$(pg_restore --list "$T/first.dump" 2>/dev/null | grep -c "TABLE DATA")" -gt 10 ]'
check "it does not open with another passphrase" '! gpg --batch --quiet --pinentry-mode loopback --passphrase-fd 3 --decrypt "$T/first.gpg" 3<<<"wrong" >/dev/null 2>&1'

# Five older backups on the branch (their content doesn't matter here).
work
git fetch -q origin backups && git checkout -q -b seed FETCH_HEAD
for d in 01 02 03 04 05; do cp "$T/first.gpg" "backups/solomonquest-2026-01-${d}T0241Z.dump.gpg"; done
git add backups && git commit -qm seed && git push -q -f origin seed:backups
check "six backups on the branch to start with" '[ "$(on_branch)" = 6 ]'

# 2. An ordinary night keeps them all.
work
run fetch && run dump && run save
check "an ordinary run keeps every older backup" '[ "$(on_branch)" = 6 ]'

# 3. The fetch fails (the branch is there, its files don't arrive).
work
mkdir -p "$T/shim" && printf '#!/bin/sh\nif [ "$1" = fetch ]; then echo "fatal: unable to access (simulated)" >&2; exit 128; fi\nexec %s "$@"\n' "$(command -v git)" > "$T/shim/git" && chmod +x "$T/shim/git"
( cd "$T/w" && PATH="$T/shim:$PATH" bash scripts/backup.sh fetch ) > "$T/out.log" 2>&1; rc=$?
check "a failed fetch stops the run" '[ "$rc" -ne 0 ]'
run dump; run save; rc=$?
check "and even if the later steps ran, nothing is saved" '[ "$rc" -ne 0 ] && [ "$(on_branch)" = 6 ]'

# 4. The repository can't be asked at all.
work
( cd "$T/w" && BACKUP_REMOTE="$T/nowhere.git" bash scripts/backup.sh fetch ) > "$T/out.log" 2>&1; rc=$?
check "an unreachable repository stops the run" '[ "$rc" -ne 0 ] && [ "$(on_branch)" = 6 ]'

# 5. The encrypted file doesn't decrypt back to the dump.
work
run fetch
printf '#!/bin/sh\ncase " $* " in *" --symmetric "*) out=""; while [ $# -gt 0 ]; do [ "$1" = --output ] && out="$2"; shift; done; echo garbage > "$out"; exit 0;; esac\nexec %s "$@"\n' "$(command -v gpg)" > "$T/shim/gpg" && chmod +x "$T/shim/gpg"
( cd "$T/w" && PATH="$T/shim:$PATH" SUPABASE_DB_URL="$TEST_DB_URL" BACKUP_PASSPHRASE="$PASS" KEEP=3 bash scripts/backup.sh dump ) > "$T/out.log" 2>&1; rc=$?
rm -f "$T/shim/gpg"
check "a backup that can't be decrypted is refused, and nothing older is rotated out" '[ "$rc" -ne 0 ] && [ "$(ls "$T/w/backups" | grep -c "\.dump\.gpg$")" = 6 ] && ! ls "$T/w/backups" | grep -q part'

# 6. A file went missing between fetch and save.
work
run fetch && run dump
rm -f "$T/w/backups/solomonquest-2026-01-03T0241Z.dump.gpg"
run save; rc=$?
check "a set that lost a backup is not saved" '[ "$rc" -ne 0 ] && [ "$(on_branch)" = 6 ]'

# 7. Someone else changed the branch between fetch and save.
work
run fetch && run dump
( rm -rf "$T/o" && git clone -q "$T/remote.git" "$T/o" && cd "$T/o" && git fetch -q origin backups && git checkout -q -b b FETCH_HEAD && cp "$T/first.gpg" backups/solomonquest-2026-02-01T0241Z.dump.gpg && git add backups && git commit -qm other && git push -q origin b:backups )
run save; rc=$?
check "a branch that changed meanwhile is not overwritten" '[ "$rc" -ne 0 ] && [ "$(on_branch)" = 7 ]'

# 8. Retention: with KEEP=3 the three newest stay, and that is allowed.
work
KEEP=3 run fetch && KEEP=3 run dump && KEEP=3 run save; rc=$?
newest="$(git --git-dir="$T/remote.git" ls-tree --name-only backups backups/ | sort | tr '\n' ' ')"
check "retention keeps the newest three (and only retention removes anything)" '[ "$rc" -eq 0 ] && [ "$(on_branch)" = 3 ] && ! echo "$newest" | grep -q "2026-01-0[1-4]"'

# 9. The passphrase is never on a command line.
check "the passphrase is passed on a file descriptor, never as an argument" '! grep -nE -- "--passphrase[ =]+\"?\\$" "$HERE/backup.sh" && grep -q -- "--passphrase-fd 3" "$HERE/backup.sh"'

echo
[ "$fails" -eq 0 ] && echo "all backup checks passed" || echo "$fails backup check(s) FAILED (last output: $(tail -3 "$T/out.log" | tr '\n' ' '))"
exit $((fails > 0))
