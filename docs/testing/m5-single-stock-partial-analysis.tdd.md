# M5 Single Stock Partial Analysis TDD

Date: 2026-08-15

## Scope

- Allow active US dollar common stocks verified by provider metadata to enter the default watchlist.
- Store single stocks as `SINGLE_STOCK` with `PARTIAL + UNVALIDATED` assessment.
- Keep single stocks out of full six-sector conclusions and personalized paper recommendations.
- Preserve ETF-only dynamic behavior for non-core ETFs.
- Add a read-only, observation-only single-stock analysis endpoint backed by completed Alpaca daily bars and one SPY benchmark.
- Persist verified Massive profile metadata in the additive SQLite v12 schema.

## Red

- Added a failing symbol-validation test for `AAPL` with Massive metadata `type: CS`.
- Added client/rendering tests for `SINGLE_STOCK` watchlist DTOs, partial-analysis summary copy, manager copy, and Paper Mode lockout.
- Added failing tests for the v12 profile repository, atomic watchlist/profile writes, 21-session metrics, NYSE completion rules, API cache/security boundaries, strict client parsing, request fencing, and all three UI modes.

## Green

- `server/market/symbol-validation.ts` now accepts provider-confirmed active US/USD common stocks and classifies them as `SINGLE_STOCK`.
- Single-stock assessment reasons explicitly state missing company-level fundamentals, earnings expectations, and company-specific event data.
- `src/api/watchlist.ts` now accepts `SINGLE_STOCK` and `QUOTE_ONLY` asset types in the watchlist client contract.
- `server/single-stock/analysis.ts` computes 20-session return, relative volume, realized volatility, SPY return and relative strength from 21 aligned completed NYSE sessions.
- `server/single-stock/service.ts` exposes only `PARTIAL` or honest `QUOTE_ONLY` observations; it never produces direction, stage, votes, actions, amounts or personalized recommendations.
- `GET /api/single-stock-analyses/:symbol` requires a watchlisted `SINGLE_STOCK`, validates same-origin before service/cache/provider access, coalesces concurrent requests, and uses a bounded 60-second cache.
- SQLite v12 stores nullable Massive exchange/SIC profile metadata in `single_stock_profiles`; adding the watchlist item and its profile is one transaction with rollback coverage.
- `src/api/singleStockAnalysis.ts` strictly validates the discriminated response contract, timestamps, finite metrics, symbol identity, and exact missing-capability set.
- `src/hooks/useSingleStockAnalysis.ts` fences overlapping requests and never carries retained data across symbols.
- `src/components/SingleStockPartialAnalysis.tsx` provides compact and expanded observation modes; Paper Mode is explicitly locked and spends no provider request.
- `src/components/DynamicEtfSummary.tsx` retains the stock-specific capability boundary while the full single-stock component loads.
- `src/components/WatchlistManager.tsx` now supports stock-or-ETF wording and labels validated single stocks as stocks.

## Verification

- M5 focused backend/frontend tests passed, including analysis, service, profile repository, API, hook and component coverage.
- `npm test`
  - 378/378 passed.
- `node --import tsx --test --experimental-test-coverage ...`
  - 378/378 passed; 91.31% lines, 82.43% branches, 86.74% functions.
- `npm run build`
  - Passed.
- `npm audit --offline --audit-level=moderate`
  - 0 vulnerabilities.
- SQLite production file (read-only verification)
  - `PRAGMA integrity_check` returned `ok`; highest migration is 12; test single-stock profile/watchlist counts remain 0.
- Isolated real-Chrome QA at 1440×1000
  - Quick, advanced, and personalized-lock modes passed with 0 console/page errors, keyboard focus present, and no horizontal overflow.
  - Personalized mode issued no additional single-stock request and rendered no amount inputs.
  - Browser routes were intercepted with synthetic AAPL data, so no real watchlist mutation or provider quota was used.
  - Screenshot: `/Users/wqz/.codex/visualizations/2026/08/15/01a002d1-cdab-7051-9a95-5ff2f7c0e9c6/m5-single-stock-partial.png`.

## Explicit Non-Goals

- No complete single-stock buy/sell template.
- No new company fundamentals, earnings, or company-event provider.
- No persisted analysis history or recommendation table. M5 stores verified profile metadata only and computes read-only observations on demand.
- No sector benchmark mapping, fundamentals/valuation, earnings expectations, or company news/events.
- No elevation from `PARTIAL` / `UNVALIDATED` to a complete decision template.
