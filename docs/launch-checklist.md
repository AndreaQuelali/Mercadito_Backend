# Launch checklist (SPEC 23)

Each line needs a name and a date when it is confirmed. "Done in code" means a test or a build
proves it; "To confirm" means a person has to check it outside the repository.

| # | Item | State | Confirmed by / date |
|---|---|---|---|
| 1 | axe finds no serious or critical violation on the main screens | Done in code (`e2e/tests/quality.spec.ts`) | |
| 2 | Status badges reach 4.5:1 (dark text on maize and turquesa, light-red theme text) | Done in code | |
| 3 | `text-base` no longer used as a size | Done in code | |
| 4 | No sideways scroll at 375 px on the main screens | Done in code (same spec) | |
| 5 | Production build within the 500 kB budget | Done in code (460.78 kB) | |
| 6 | Lighthouse mobile 90+ (performance, accessibility, SEO) on the public pages | To confirm | |
| 7 | Security headers (helmet), per-IP limits, login lockout | Done in code | |
| 8 | `npm audit`: no critical, no high except the Prisma CLI chain (see `baseline.md`) | Accepted risk, written down | |
| 9 | Every protected route answers 401/403 to who does not belong | Done in code (`hardening.test.ts`) | |
| 10 | Assistant daily token cap and `ASSISTANT_ENABLED` switch | Done in code | |
| 11 | k6 run meets the targets in `load/catalog.js` | To confirm (script written, not run) | |
| 12 | Backup restore rehearsed with the time measured | Restore proven locally (SPEC 16); time on the real server to confirm | |
| 13 | Production database starts empty with migrations applied | Done in code (no seed; the stack applied the migrations to an empty database) | |
| 14 | Legal review of terms and privacy (SPEC 21) | To confirm: needs a lawyer | |
| 15 | SMTP provider with SPF/DKIM, Sentry, branch protection (SPEC 16) | To confirm | |
