# Pre-launch baseline (SPEC 23)

Numbers measured on 2026-12-08 so later changes can be compared. Repeat them before launch.

| Item | Before | After | Target |
|---|---|---|---|
| Frontend initial bundle (production build) | 531.56 kB | 460.78 kB (122.57 kB transferred) | under 500 kB, no warning |
| `npm audit` (backend, runtime + dev) | 17 (1 critical, 13 high, 3 moderate) | 4 high | no high or critical |
| Backend tests | 550 | 655 | all pass |
| Frontend unit tests | 270 | 270 | all pass |
| axe (serious/critical) on 8 public screens, buyer screens, seller dashboard | not measured | 0 violations (e2e `quality.spec.ts`) | 0 |
| Horizontal overflow at 375 px on the same screens | not measured | none | none |

## What moved the bundle

The assistant panel (28.8 kB) loads the first time it opens, and the landing page is a lazy route.

## Remaining audit findings (4 high)

`prisma`, `@prisma/config`, `effect` and `deepmerge-ts`: the Prisma CLI toolchain. The only fix is
the Prisma 7 major upgrade, which changes the client and the schema configuration and needs its own
change with a migration rehearsal. They are not reachable from a request: `effect` and `deepmerge-ts`
are used by the CLI when it reads its configuration. Accepted for launch, to be removed with the Prisma 7 upgrade.

## Not measured here

Lighthouse (mobile) on the public pages and the k6 load run (`load/catalog.js`) need a deployed
environment with realistic data; their numbers go in this file when taken.
