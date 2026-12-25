# Deep sweep reports

One file per sweep: `YYYY-MM-DD.md` (add `-<area>` for a focused sweep), written by
`.claude/skills/deepsweep/SKILL.md` ("run deepsweep"). Each report ends with what
was **not** covered; the next sweep starts there.

`ledger.json` is the sweep's memory: which files were swept, when, how deeply and with what
evidence; which ways of looking were tried; every lesson; and each sweep's scores. Read it with
`node scripts/sweep-map.mjs`, and change it only through that script. It starts empty on files:
the 2026-12-23 sweep reported by area, so what it covered file by file isn't known.

## Before the first sweep report: release-candidate rounds (Dec 2026)

- RC security round: 16 security bugs (View-as/Test Mode escalation, unused set-password route, owner demotion, cross-school grade leaks, lockout/rate-limit abuse, held quiz scores in averages, ...).
- RC functionality round: 13 bugs (notifications page, admissions answers, deleting students erased payments, quiz order, ...).
- Prevention round: 6 more cross-school bugs, 24 unused routes removed, shared tenant check, in-repo security suites + CI.
- Since then: user delete hidden behind "run purge-tools.sql", verify row hiding a missing function, SQL re-runs undoing fixes, stats counting archived schools, slideshow banner never returned, course "standalone" not saved on edit, Replit firewall blocking vite.
