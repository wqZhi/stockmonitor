# Opportunity Radar Price-Only Trend Shadow — TDD Evidence

Date: 2026-08-25  
Scope: fixed-universe, end-of-day, local-only Price Trend feasibility and descriptive validation slice  
Status: engineering verification and 913-session descriptive report passed; statistical/product validation remains open

## Product boundary

- Shadow research only; no notifications, ranking, position sizing, order entry, or cloud dependency.
- Fixed 20-symbol semiconductor candidate manifest plus `SPY` and `SMH` benchmarks.
- The UI permanently identifies this as price/volume evidence. It does not claim industry supply, inventory, earnings-revision, or causal evidence.
- This slice does not complete the roadmap's full Phase 5 sector-fact template and does not waive Phase 1's deferred 10-session reliability gate.

## RED → GREEN evidence

| Area | RED contract | GREEN implementation |
|---|---|---|
| Rule engine | 65 aligned completed sessions, no future leakage, frozen A–D evidence, deterministic hashes, legal lifecycle only | `server/trend/domain.ts`, `rules.ts`, `evaluator.ts` |
| State safety | An `EXTENDED` episode must never regress to `CONFIRMED` while evidence still holds | State transition fixed after the first historical replay exposed three invalid regressions |
| Persistence | Independent append-only tables, idempotent claims, immutable observations/transitions, one-way outcomes | v18 migration and `SqliteTrendRepository` |
| Retry audit | A failed run retry must count all rows preserved from earlier attempts | Completion now derives observation/transition totals from the ledger instead of only the final retry delta |
| Runner | One bounded daily batch for the frozen universe, delayed-SIP margin, safe provider failures, no partial publish | `server/trend/runner.ts`, store adapter, CLI |
| Replay | Progressive point-in-time evaluation, isolated database path, future-poison protection, repeat-run idempotency | `server/trend/replay.ts`, soak CLI/script |
| Read API | Feature-gated GET-only status/list/detail, bounded/keyset inputs, same-origin checks, sanitized failures | `server/trend/http-plugin.ts`, `read-service.ts` |
| UI | Real Catalyst/Trend discriminated records, honest loading/empty/degraded/stale states, evidence Drawer, active/closed filters | Trend API/hook and Opportunity Radar workspace/model |
| Header | Enabling Trend must not leave the global Radar boundary saying “仅 SEC” | Header now shows “SEC 临床 + 收盘后价格趋势” when both channels are enabled |
| Scheduler | One post-close Trend task, no third permanent worker, failure does not stop Web | unified dev supervisor integration |
| Forward outcomes | Exact 5/20/60 future SPY sessions, close-to-close stock/SPY/excess returns, missing exact bars remain pending | pure resolver plus daily/replay maturation pass |
| Naive baselines | Frozen `close > SMA20` and positive 20D relative-SPY edge-triggered episodes, identical fixed universe and point-in-time cutoff | baseline evaluator and historical replay |
| Validation ledger/report | Baseline evidence must not contaminate product v18; runs/reports append-only and resolved outcomes one-way | additive v19 ledger, repository and deterministic three-cohort report |
| Local report command | Only isolated `*trend-soak*.sqlite`; no live DB, notification or UI performance claim | `npm run opportunity:trend-report` |

## Automated verification

- Full suite: `npm test` — **672 passed, 0 failed**.
- Type check: `npx tsc --noEmit` — passed.
- Production build: `npm run build` — passed.
- Dependency audit: `npm audit --audit-level=high` — 0 vulnerabilities.
- New validation-focused suite with coverage: **44 passed, 0 failed**.
- Validation-focused aggregate coverage: **90.77% lines, 78.74% branches, 94.08% functions**; all newly added production files meet the 80% line gate.
- Core new modules include 100% line coverage for the domain, rules, soak CLI, and v18 migration; evaluator 94.92%, repository 96.57%, runner 95.38%, read service 95.49%, HTTP plugin 96.36%, and workspace component 95.92%.
- Vite flag boundary test: disabled Trend API service does not open or create the configured SQLite database.

## Historical replay and live proof

Isolated historical database: `data/opportunity-trend-soak.sqlite`.

1. A 77-session Alpaca replay initially completed 74 sessions and failed 3 because the first state graph allowed an `EXTENDED → CONFIRMED` regression.
2. A regression test was added and the transition logic was corrected.
3. Retry completed the remaining 3 sessions with 74 safely skipped and 0 failures.
4. A third identical replay completed 0, skipped all 77, failed 0, and created 0 observations/state changes, proving run-level idempotency.

The real local one-shot for 2026-08-20 completed against `data/opportunity-radar-live.sqlite`. The read API reported `READY`, one active Trend episode, and an NVDA `FORMING` record whose A/B evidence passed while C/D failed. The UI did not overstate that record as confirmed.

### 2026-08-25 long-sample descriptive report

Command:

```bash
npm run opportunity:trend-report -- \
  --db=data/opportunity-trend-soak-validation.sqlite \
  --from=2023-01-03 \
  --to=2026-08-24
```

- Isolated replay: **913 sessions seen/completed, 0 failed**, 18,021 observations and 483 matured Trend outcomes.
- Report gate: `READY_FOR_REVIEW` because 913 complete SPY sessions exceed the frozen 504-session review threshold.
- Cohorts: Trend **164 episodes**; SMA20 baseline **1,087**; relative-SPY baseline **912**.
- Baseline outcomes resolved: **5,802**; expected tail outcomes remain pending rather than being backfilled.
- Deterministic report content hash: `00bee30e9954c60e1c7bcf8d8995654824abce9c0ef26483b54cfcfad664113b`.
- The report contains descriptive median/P25/P75 stock, SPY and excess returns for 5D/20D/60D. It does not calculate or display a win rate, recommendation, ranking, statistical significance or automatic parameter change.

## Browser verification

The real local API/database was exercised in Chrome at 1440px, 1180px, and 375px.

- No horizontal overflow at any viewport.
- No console errors and no failed network requests.
- Trend filter, real Trend card, detail Drawer, Escape close, and focus return passed.
- The card and detail retained the permanent market-only evidence boundary.

Evidence screenshots were captured locally at:

- `/private/tmp/opportunity-trend-desktop.png`
- `/private/tmp/opportunity-trend-laptop.png`
- `/private/tmp/opportunity-trend-mobile.png`

## Remaining validation work (not represented as complete)

- Historical 5D/20D/60D maturation and naive comparison now exist, but the results are retrospective, overlapping, descriptive observations rather than independent trials.
- The fixed current 20-symbol semiconductor cohort has survivorship and selection bias; newer listings such as ARM have shorter history.
- The `READY_FOR_REVIEW` label means only that the frozen sample-length gate was reached. No stable precision, false-alert, causal, statistical-significance or out-of-sample claim has been established.
- Live forward Shadow outcomes should continue to accumulate without tuning `price-trend-shadow-v1` from this report.
- Industry supply, inventory, pricing, earnings-revision, IR/FDA/news, and full-market discovery sources are not connected.
- The current fixed universe is a feasibility cohort, not proof that the selected symbols or thresholds generalize.

These are the next evidence gates. Their absence does not block local page use, but it blocks performance claims, notifications, and declaring full Phase 5 complete.
