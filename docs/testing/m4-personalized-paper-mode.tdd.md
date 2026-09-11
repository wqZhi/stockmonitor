# M4 Personalized Paper Mode TDD Evidence

Date: 2026-08-14 America/New_York

## Scope

- Added the third dashboard mode: personalized paper-mode decisions.
- Added local-only personalization defaults and recommendation APIs.
- Added SQLite v11 tables for local profiles, asset preferences, and append-only action recommendations.
- Kept dynamic watchlist ETFs quote-only; only core FULL ETFs can render a paper recommendation form.
- No broker integration, no order execution, no Git commit.

## Red-Green Coverage

- Decision table tests cover UNVALIDATED caps, LONG_TERM_ADD blocking, PRELIMINARY 1.25x, discrete tiers, target-gap limits, cash limits, single-purchase limits, stale-data degradation, and non-official source rejection.
- API tests cover GET defaults, serialized idempotent POST responses, same-origin checks, JSON-only mutations, request size limits, UUID validation, exact fields, integer-only input, and M4 business bounds.
- Repository tests cover v11 additive tables, immutable duplicate request replay, and atomic rollback across profile/preference/recommendation writes.
- UI/hook tests cover the third mode, accessible paper-mode form, non-trading copy, UNVALIDATED lock, dynamic ETF rejection, historical snapshot warning, request fencing, and double-submit locking.
- Security-review regressions cover exact BigInt cents/bps arithmetic near the maximum supported portfolio value and prevent ineligible symbols from reading the local financial profile or recommendation history.

## Verification

- `npm test`: 347/347 passing.
- `node --import tsx --test --experimental-test-coverage src/*.test.ts src/**/*.test.ts server/*.test.ts server/**/*.test.ts`: 347/347 passing; all files line 90.92%, branch 82.33%, function 85.82%.
- `npm run build`: TypeScript and Vite production build passing.
- `npm audit --offline --audit-level=moderate`: 0 vulnerabilities.
- Node `DatabaseSync` read-only checks against `data/signals.sqlite`: `PRAGMA integrity_check = ok`, max migration `11`.
- Real Chrome QA against `http://127.0.0.1:5173/`: personalized tab, an isolated intercepted Paper recommendation, UNVALIDATED lock, form controls, dynamic ETF unavailable state, and 1440px overflow check passed. The POST was fulfilled inside the browser harness, so the QA run did not write sample financial inputs to the local database.
- Browser evidence: `/Users/wqz/.codex/visualizations/2026/08/15/01a002d1-cdab-7051-9a95-5ff2f7c0e9c6/m4-personalized-paper-mode.png` and `/Users/wqz/.codex/visualizations/2026/08/15/01a002d1-cdab-7051-9a95-5ff2f7c0e9c6/m4-dynamic-etf-unavailable.png`.

## Local Recovery Point

- SQLite backup before M4: `data/signals.sqlite.pre-m4-backup`.
