# M3 ETF Watchlist TDD Evidence

Date: 2026-08-14

## Source Plan

Derived from `docs/MIGRATION-market-signal-radar-v1.1.md` M3 acceptance criteria and the user's approval to start M3 after M2 review.

## User Journeys

1. As the owner, I can keep SPY, QQQ, and SMH always available as the core ETF baseline.
2. As the owner, I can validate and add only supported ETFs to a local default watchlist.
3. As the owner, I can delete and reorder non-core ETF symbols without damaging core symbols.
4. As the owner, I can select a dynamic ETF and see honest quote/capability status instead of a fabricated six-sector decision.
5. As the owner, I can see explicit degradation when provider data or realtime quote capacity is unavailable.

## Task Report

| Behavior | Validation command | Result | Evidence |
|---|---|---|---|
| SQLite v10 creates default watchlist and pinned core ETF rows | `npm test` | PASS | `server/db/watchlist-repository.test.ts` |
| Watchlist repository adds, removes, and atomically reorders non-core ETF rows | `npm test` | PASS | `server/db/watchlist-repository.test.ts` |
| Watchlist service serializes concurrent mutations, protects core rows, and plans capacity with core priority | `npm test` | PASS | `server/market/watchlist-service.test.ts` |
| Symbol validation fails closed for malformed symbols, unsupported stocks, foreign/non-USD/inactive assets, and provider failures | `npm test` | PASS | `server/market/symbol-validation.test.ts` |
| REST API exposes the plural contract and rejects bad path/query/body/origin/content-type inputs | `npm test` | PASS | `server/api-plugin.test.ts` |
| Symbol validation rejects cross-site quota consumption and coalesces bounded short-lived cache entries | `npm test` | PASS | `server/api-plugin.test.ts` |
| DELETE rejects query strings and request bodies before mutation | `npm test` | PASS | `server/api-plugin.test.ts` |
| Frontend client normalizes symbols, preserves structured errors, and sends JSON mutations | `npm test` | PASS | `src/api/watchlist.test.ts` |
| Watchlist UI exposes manager controls, core protection, validation status, and selected-symbol state | `npm test` | PASS | `src/components/WatchlistBar.test.ts`, `src/components/WatchlistManager.test.ts` |
| Dynamic ETF selection renders quote/capability limits without a full buy/sell conclusion | `npm test` | PASS | `src/components/DynamicEtfSummary.test.ts` |
| Production build compiles the integrated single-page UI | `npm run build` | PASS | Vite built 43 modules and emitted `dist/` assets |
| Dependency security is clean after indirect `nanoid` update | `npm audit --audit-level=moderate` | PASS | `found 0 vulnerabilities` |
| Real Chrome renders the watchlist, preserves core order, opens/closes the modal, normalizes input and serves the approved API contract | local Playwright + installed Chrome | PASS | `m3-watchlist.png` |

## Coverage And Browser Evidence

The full test suite completed with 317 passing tests and no skipped tests. Node's built-in coverage report measured 91.22% lines, 82.39% branches, and 86.69% functions. A real installed Chrome run at 1440×1000 verified the watchlist bar, pinned SPY/QQQ/SMH order, management dialog, uppercase symbol normalization, Escape close behavior, and the `GET /api/watchlists/default` envelope. Provider-backed mutation remains covered by isolated API/service tests so browser acceptance does not alter the user's persisted watchlist.

## Merge Evidence

This workspace is not a Git repository, so TDD checkpoint commits could not be created. RED evidence is preserved in the M3 test files already present in the project: they assert previously missing M3 guarantees across migration, API, validation, concurrency, and UI boundaries. GREEN evidence from this run:

- `npm test`: 317/317 passing.
- `npm run build`: passing.
- `npm audit --audit-level=moderate`: 0 vulnerabilities after lockfile security fix.
- Coverage: lines 91.22%, branches 82.39%, functions 86.69%.
- Browser acceptance: passing.
