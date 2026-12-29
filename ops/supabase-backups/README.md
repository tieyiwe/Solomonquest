# SolomonQuest: Supabase backups, keep-alive and scheduled jobs

These files go into a separate **private** GitHub repository (for example
`solomonquest-backups`). They don't belong in the public app repo: backups
hold student records, and a public repo's Action logs are public too.

| Job | When | What it does |
|---|---|---|
| `Supabase backup` | Daily, 02:41 UTC | `pg_dump` of the `public`, `auth` and `storage` schemas, encrypted with AES-256, kept on the `backups` branch (newest 30) |
| `Supabase keep-alive` | Every 6 days | Writes one timestamp so the free plan never hits its 7-day pause |
| `Scheduled jobs` | Hourly, at :17 | Does the daily database cleanup itself, then checks the database for due reminders, parent digests and assignment/quiz "now open" notices and wakes the (autoscale, billed-while-awake) API server with `POST /api/internal/run-scheduled` **only when something is due** |

Not included: uploaded files themselves (avatars, logos, submissions). Those
live in Supabase Storage, and the dump only holds their metadata.

## One-time setup

1. **Run `supabase-keepalive.sql`** (in the app repo root) in the Supabase SQL editor.
2. **Create a private repo** on GitHub: New repository, visibility **Private**, tick "Add a README".
3. **Copy these files into it**, keeping the folders:
   - `.github/workflows/backup.yml`
   - `.github/workflows/keepalive.yml`
   - `.github/workflows/scheduled-jobs.yml`
   - `scripts/backup.sh`
   - `scripts/after-restore.sql` (needed on the day you restore)
   - `README.md` (this file)

   On github.com: "Add file", then "Create new file". Type the full path, such as
   `.github/workflows/backup.yml`, paste the contents, and commit.
4. **Get the database connection string:** Supabase dashboard, **Connect**, then
   **Session pooler**, URI. It looks like
   `postgresql://postgres.<ref>:[YOUR-PASSWORD]@aws-0-<region>.pooler.supabase.com:5432/postgres`.
   Put your database password in place of `[YOUR-PASSWORD]`; if you don't know it,
   reset it under Project Settings, Database. Use the *Session pooler*, not
   "Direct connection": the direct one needs IPv6, which GitHub's runners
   don't have.
5. **Add two secrets** in the private repo: Settings, Secrets and variables,
   Actions, New repository secret:
   - `SUPABASE_DB_URL`: the connection string from step 4
   - `BACKUP_PASSPHRASE`: a long passphrase you invent. **Store it in your
     password manager. Without it the backups cannot be opened.**
6. **Scheduled jobs: two more secrets.**
   - Invent a long random value, for example the output of `openssl rand -hex 32`.
   - In **Replit**, add it to the API deployment's secrets as `CRON_SECRET`, then
     redeploy. (Until `CRON_SECRET` is set, the endpoint answers 404 and does
     nothing.)
   - In this private repo, add two repository secrets:
     - `APP_API_URL`: the app's public URL, e.g. `https://your-app.replit.app`
       (no trailing `/api`).
     - `CRON_SECRET`: the same value you put in Replit.
   - Also run `retention.sql`, then `scheduled-work.sql` (app repo root) in the
     Supabase SQL editor. `scheduled-work.sql` lets the job check the database
     first, so it wakes the paid API only when a reminder or digest is due.
     `retention.sql`
     enables the daily cleanup of read notifications older than 90 days and
     usage events older than 13 months. Without it, reminders and digests
     still run and the cleanup is skipped.
7. **Test all three:** Actions tab, choose each workflow, then **Run workflow**.
   All should turn green, and a `backups` branch with one `.dump.gpg` file
   appears. The scheduled-jobs log prints the counts, e.g.
   `{"ok":true,"reminders":0,"digests":0,"retention":"not_due",...}`.

The scheduled-jobs workflow runs hourly. It only wakes the paid API server
when a reminder or digest is actually due (it uses the `SUPABASE_DB_URL`
secret to check), so most runs cost nothing on Replit. Hourly is how late a
scheduled reminder may go out while nobody is using the app. Change the
`cron:` line in `scheduled-jobs.yml` to run it more or less often; the
comments there show examples.

GitHub emails you if a run fails.

## What the backup job refuses to do

The job never leaves the `backups` branch with fewer backups than it had:

- if the existing backups can't be fetched (GitHub had a bad moment), it stops
  instead of saving tonight's dump alone over the other 29;
- every new dump is decrypted again with the passphrase and compared with the
  original before anything older is rotated out; one that doesn't open is refused;
- it saves only if every backup that was on the branch is still there (apart
  from what the 30-day rotation removes), and only if the branch hasn't
  changed since it was read.

A stopped run shows red in the Actions tab and GitHub emails you; the branch
is as it was. "Run workflow" tries again.

`scripts/backup-test.sh` (app repo only; no need to copy it) tests all of this
against a throwaway git remote and a local test database.

## Restoring

```bash
# 1. Download a file from the backups branch, then decrypt it:
gpg --decrypt solomonquest-2026-01-01T0241Z.dump.gpg > backup.dump

# 2a. See what's inside:
pg_restore --list backup.dump | less

# 2b. Restore everything into an EMPTY database (e.g. a new Supabase project):
pg_restore --no-owner --no-privileges --clean --if-exists -d "<new database URL>" backup.dump

# 2c. Or restore a single table:
pg_restore --no-owner --data-only --table=submissions -d "<database URL>" backup.dump
```

Restoring over a live database overwrites data. Restore into a new project
first, check it, then switch the app over. Restoring the `auth` schema into a
fresh Supabase project can clash with Supabase's own setup; if it does,
restore `public` first (`--schema=public`) and ask for help with accounts.

### After every restore, before the app uses the database

The backup holds the tables, the data, the functions and the row rules, but
**no permissions**, and restoring it recreates the `public` schema without
the ones a Supabase project starts with. Straight after `pg_restore` the app
can read nothing; and the moment the schema is opened by hand, the functions
that delete a school or an account are open to any visitor. So, in this order:

1. Run `scripts/after-restore.sql` (in the app repo: `ops/supabase-backups/scripts/after-restore.sql`) in the SQL editor.
2. Run **every** SQL file of the app repo again, in the order of
   `tests/realstack/order.txt`. They are safe to run again, and they close
   what step 1 opened.
3. Run `verify-migrations.sql`: every row must say `true`.
4. Only then put the new database's URL and keys into the app.

`tests/realstack/restore-drill.sh` (app repo) does exactly this on a test
database on every push, and compares every permission with the original.

Also know that a restore **brings back what was deleted after that backup**
was taken (accounts, students' work, schools), and loses the log that said so.
If someone asked for their data to be deleted since then, delete it again.
The same goes for what happened after it: payments recorded since are missing
from the books (Stripe still lists the card payments, the bank the others:
record them again), and people told since then (the waiting list, reminders)
are told a second time.
The 30 daily backups themselves still hold deleted data until they rotate out
(30 days). Uploaded files are not in the backup: after a restore, the files
table lists files the new project does not have.

## When you move to Supabase Pro

Pro has its own daily backups. You can keep this as an extra off-site copy,
or delete the keep-alive workflow (Pro never pauses).
