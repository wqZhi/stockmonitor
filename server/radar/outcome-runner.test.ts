import assert from 'node:assert/strict'
import test from 'node:test'

import { openSignalDatabase } from '../db/database.ts'
import { openCandidateOutcomes, recordRankingRun } from '../db/radar-ranking-repository.ts'
import type { BarsBySymbol, MarketBar, ProviderResult } from '../providers/types.ts'
import { createOutcomeRunner, type GetBars } from './outcome-runner.ts'

const NOW = new Date('2026-09-15T20:30:00.000Z')
/** Sessions are consecutive calendar days here so the fixtures stay legible. */
const EASTERN = (instant: Date) => instant.toISOString().slice(0, 10)

function bars(closes: readonly number[], from = '2026-01-05'): readonly MarketBar[] {
  return closes.map((close, index) => ({
    timestamp: new Date(Date.parse(`${from}T20:00:00.000Z`) + index * 86_400_000).toISOString(),
    open: close, high: close, low: close, close, volume: 1_000_000,
  }))
}

function provider(map: Readonly<Record<string, readonly MarketBar[]>>) {
  const getBars: GetBars = async (symbols) => {
    const data: BarsBySymbol = {}
    for (const symbol of symbols) if (map[symbol]) data[symbol] = map[symbol]
    return { status: { id: 'alpaca', label: 'Alpaca', ok: true, cadence: 'delayed-15m' }, data } as ProviderResult<BarsBySymbol>
  }
  return getBars
}

/** Opens pendings for a session without needing a full ranking run. */
function seed(db: ReturnType<typeof openSignalDatabase>, sessionDate: string, symbols: readonly string[]) {
  recordRankingRun(db, {
    sessionDate, ruleVersion: 'rank-v1', rulesHash: 'a'.repeat(64),
    universeSize: 100, liquidSize: 50, exclusionCounts: {},
    marketDataAt: `${sessionDate}T20:00:00.000Z`, completedAt: `${sessionDate}T20:20:00.000Z`,
    candidates: symbols.map((symbol, index) => ({
      symbol, score: 10 - index, momentum12_1: 1, return63: 0, annualVolatility: 0.5,
      distanceToSma: 0.05, returnExTopDays: 0.5, advUsd: 1e9, closePrice: 100,
    })),
  })
  openCandidateOutcomes(db, sessionDate,
    symbols.map((symbol, index) => ({ symbol, rank: index + 1 })), `${sessionDate}T20:20:00.000Z`)
}

test('到期的结算、未到期的保持 PENDING', async () => {
  const db = openSignalDatabase(':memory:')
  seed(db, '2026-01-05', ['AAA'])
  const summary = await createOutcomeRunner({
    database: db, now: () => NOW, easternDate: EASTERN,
    getBars: provider({ AAA: bars(Array.from({ length: 30 }, (_, i) => 100 + i)) }),
  }).run()

  assert.equal(summary.resolved, 2, '5D 与 20D 到期；60D 与 120D 还没到')
  assert.equal(summary.stillPending, 2)
  const rows = db.prepare(`SELECT horizon, status, round(return_pct,4) AS ret
    FROM radar_candidate_outcomes ORDER BY horizon`).all() as { horizon: string; status: string; ret: number | null }[]
  assert.deepEqual(rows.map((r) => [r.horizon, r.status]),
    [['120D', 'PENDING'], ['20D', 'RESOLVED'], ['5D', 'RESOLVED'], ['60D', 'PENDING']])
  assert.equal(rows.find((r) => r.horizon === '5D')?.ret, 5, '100 → 105')
})

test('provider 取不到某只时保持 PENDING，不写成 UNRESOLVABLE', async () => {
  const db = openSignalDatabase(':memory:')
  seed(db, '2026-01-05', ['AAA', 'GONE'])
  const summary = await createOutcomeRunner({
    database: db, now: () => NOW, easternDate: EASTERN,
    getBars: provider({ AAA: bars(Array.from({ length: 30 }, (_, i) => 100 + i)) }),
  }).run()

  assert.equal(summary.unresolvable, 0,
    '今天取不到数不代表结果不可测，而 UNRESOLVABLE 写下去就回不来了')
  const gone = db.prepare(`SELECT count(*) AS n FROM radar_candidate_outcomes
    WHERE symbol = 'GONE' AND status = 'PENDING'`).get() as { n: number }
  assert.equal(Number(gone.n), 4)
  assert.equal(summary.stillPending, 8, '同批的 AAA 也一起等')
})

test('池内中位数与该批一同写入，不存在二次更新', async () => {
  const db = openSignalDatabase(':memory:')
  seed(db, '2026-01-05', ['UP', 'FLAT', 'DOWN'])
  await createOutcomeRunner({
    database: db, now: () => NOW, easternDate: EASTERN,
    getBars: provider({
      UP: bars(Array.from({ length: 30 }, (_, i) => 100 * 1.02 ** i)),
      FLAT: bars(Array.from({ length: 30 }, () => 100)),
      DOWN: bars(Array.from({ length: 30 }, (_, i) => 100 * 0.98 ** i)),
    }),
  }).run()

  const rows = db.prepare(`SELECT symbol, round(pool_median_return_pct,4) AS pool,
      round(excess_vs_pool_pct,4) AS excess
    FROM radar_candidate_outcomes WHERE horizon = '5D' ORDER BY symbol`)
    .all() as { symbol: string; pool: number | null; excess: number | null }[]
  assert.equal(rows.length, 3)
  assert.equal(rows.every((r) => r.pool === 0), true, 'FLAT 是中位数，基准为 0')
  assert.ok((rows.find((r) => r.symbol === 'UP')?.excess ?? 0) > 0)
  assert.ok((rows.find((r) => r.symbol === 'DOWN')?.excess ?? 0) < 0)
})

test('有一只还没就绪时整批一起等——部分池子的中位数会随后续结算漂移', async () => {
  const db = openSignalDatabase(':memory:')
  seed(db, '2026-01-05', ['AAA', 'GONE'])
  const summary = await createOutcomeRunner({
    database: db, now: () => NOW, easternDate: EASTERN,
    getBars: provider({ AAA: bars(Array.from({ length: 30 }, (_, i) => 100 + i)) }),
  }).run()

  assert.equal(summary.resolved, 0, 'AAA 本可结算，但同批的 GONE 未就绪，整批等下一轮')
  assert.equal(summary.cohortsSettled, 0)
  const settled = db.prepare(`SELECT count(*) AS n FROM radar_candidate_outcomes
    WHERE status <> 'PENDING'`).get() as { n: number }
  assert.equal(Number(settled.n), 0)
})

test('结算后不可改写——结果不好不能事后换一套算法重算', async () => {
  const db = openSignalDatabase(':memory:')
  seed(db, '2026-01-05', ['AAA'])
  await createOutcomeRunner({
    database: db, now: () => NOW, easternDate: EASTERN,
    getBars: provider({ AAA: bars(Array.from({ length: 30 }, (_, i) => 100 + i)) }),
  }).run()

  assert.throws(() => db.exec(`UPDATE radar_candidate_outcomes SET return_pct = 999
    WHERE horizon = '5D'`), /immutable/)
  assert.throws(() => db.exec('DELETE FROM radar_candidate_outcomes'), /append-only/)
})

test('没有待结算时不请求行情', async () => {
  const db = openSignalDatabase(':memory:')
  let calls = 0
  const summary = await createOutcomeRunner({
    database: db, now: () => NOW, easternDate: EASTERN,
    getBars: async (...args) => { calls += 1; return provider({})(...args) },
  }).run()
  assert.deepEqual({ pending: summary.pending, calls }, { pending: 0, calls: 0 })
})

test('SPY 同期收益随结算一起存下来', async () => {
  const db = openSignalDatabase(':memory:')
  seed(db, '2026-01-05', ['AAA'])
  await createOutcomeRunner({
    database: db, now: () => NOW, easternDate: EASTERN,
    getBars: provider({
      AAA: bars(Array.from({ length: 30 }, (_, i) => 100 + i)),
      SPY: bars(Array.from({ length: 30 }, (_, i) => 500 + i)),
    }),
  }).run()
  const row = db.prepare(`SELECT round(spy_return_pct,4) AS spy FROM radar_candidate_outcomes
    WHERE horizon = '5D'`).get() as { spy: number | null }
  assert.equal(row.spy, 1, 'SPY 500 → 505')
})
