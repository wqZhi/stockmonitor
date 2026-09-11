import assert from 'node:assert/strict'
import test from 'node:test'

import { migrateDatabase, openSignalDatabase } from './database.ts'
import {
  countActionableSignals,
  getLatestSignalState,
  getRuleCohortStartedAt,
  listBuyChartSignals,
  recordSignalTransition,
  resolvePendingOutcomes,
  backfillOutcomeBenchmarks,
  listSignalHistory,
} from './signal-log.ts'

const VOTES = [{ sector: 'price' as const, direction: 'BUY' as const, strength: 'WATCH' as const, label: 'RSI 观察' }]

function baseInput(overrides: Partial<Parameters<typeof recordSignalTransition>[1]> = {}) {
  return {
    asset: 'SMH' as const,
    loggedAt: '2026-07-20T18:00:00.000Z',
    marketSession: '交易中' as const,
    direction: 'BUY' as const,
    stage: 'WATCH' as const,
    buyEvidence: 2,
    sellEvidence: 0,
    price: 100,
    ruleVersion: 'v0.2-mvp',
    votes: VOTES,
    ...overrides,
  }
}

test('first observation for an asset is always recorded with pending outcome rows', () => {
  const db = openSignalDatabase(':memory:')
  const id = recordSignalTransition(db, baseInput())

  assert.ok(typeof id === 'number')
  const history = listSignalHistory(db)
  assert.equal(history.length, 1)
  assert.equal(history[0].direction, 'BUY')
  assert.equal(history[0].stage, 'WATCH')
  assert.deepEqual(Object.keys(history[0].outcomes).sort(), ['1d', '3d', '5d'])
  assert.equal(history[0].outcomes['1d'].resolvedAt, undefined)
})

test('identical direction and stage is not logged twice', () => {
  const db = openSignalDatabase(':memory:')
  recordSignalTransition(db, baseInput())
  const second = recordSignalTransition(db, baseInput({ loggedAt: '2026-07-20T18:05:00.000Z' }))

  assert.equal(second, undefined)
  assert.equal(listSignalHistory(db).length, 1)
})

test('rule cohorts keep independent latest state and deduplication', () => {
  const db = openSignalDatabase(':memory:')
  recordSignalTransition(db, baseInput({ ruleVersion: 'rules-a' }))
  const secondCohort = recordSignalTransition(db, baseInput({
    loggedAt: '2026-07-20T18:05:00.000Z',
    ruleVersion: 'rules-b',
  }))

  assert.ok(typeof secondCohort === 'number')
  assert.equal(getLatestSignalState(db, 'SMH', 'rules-a')?.loggedAt, '2026-07-20T18:00:00.000Z')
  assert.equal(getLatestSignalState(db, 'SMH', 'rules-b')?.loggedAt, '2026-07-20T18:05:00.000Z')
})

test('latest signal state retains the market watermark and raw votes for post-Setup confirmation', () => {
  const db = openSignalDatabase(':memory:')
  const votes = [{
    sector: 'breadth' as const,
    direction: 'BUY' as const,
    strength: 'WATCH' as const,
    label: '宽度偏弱',
    value: -1.46,
  }]
  recordSignalTransition(db, baseInput({
    marketDataAt: '2026-07-20T17:45:00.000Z',
    votes,
  }))

  const latest = getLatestSignalState(db, 'SMH', 'v0.2-mvp')
  assert.equal(latest?.marketDataAt, '2026-07-20T17:45:00.000Z')
  assert.deepEqual(latest?.votes, votes)
})

test('rolls back the signal and all outcome rows when outcome creation fails', () => {
  const db = openSignalDatabase(':memory:')
  db.exec(`
    CREATE TRIGGER reject_three_day_outcome
    BEFORE INSERT ON signal_outcomes
    WHEN NEW.horizon = '3d'
    BEGIN
      SELECT RAISE(ABORT, 'injected outcome failure');
    END;
  `)

  assert.throws(() => recordSignalTransition(db, baseInput()), /injected outcome failure/)
  assert.equal((db.prepare('SELECT COUNT(*) AS count FROM signals').get() as { count: number }).count, 0)
  assert.equal((db.prepare('SELECT COUNT(*) AS count FROM signal_outcomes').get() as { count: number }).count, 0)
})

test('migration preserves legacy outcome values and labels their old calculation method', () => {
  const db = openSignalDatabase(':memory:')
  const signalId = recordSignalTransition(db, baseInput())
  assert.ok(signalId)
  db.exec('DROP TABLE signal_outcomes')
  db.exec(`
    CREATE TABLE signal_outcomes (
      signal_id INTEGER NOT NULL,
      horizon TEXT NOT NULL,
      resolved_at TEXT,
      price REAL,
      return_pct REAL,
      mfe_pct REAL,
      mae_pct REAL,
      PRIMARY KEY (signal_id, horizon)
    );
  `)
  db.prepare(`
    INSERT INTO signal_outcomes
      (signal_id, horizon, resolved_at, price, return_pct, mfe_pct, mae_pct)
    VALUES (?, '5d', ?, 110, 10, 12, -3)
  `).run(signalId, '2026-07-28T20:00:00.000Z')

  migrateDatabase(db)

  const migrated = db.prepare(`
    SELECT resolved_at as resolvedAt, price, return_pct as returnPct,
      mfe_pct as mfePct, mae_pct as maePct, method_version as methodVersion
    FROM signal_outcomes WHERE signal_id = ? AND horizon = '5d'
  `).get(signalId) as {
    resolvedAt: string
    price: number
    returnPct: number
    mfePct: number
    maePct: number
    methodVersion: string
  }
  assert.deepEqual({ ...migrated }, {
    resolvedAt: '2026-07-28T20:00:00.000Z',
    price: 110,
    returnPct: 10,
    mfePct: 12,
    maePct: -3,
    methodVersion: 'legacy-close-v0',
  })
})

test('a changed stage is appended as a new row, most recent first', () => {
  const db = openSignalDatabase(':memory:')
  recordSignalTransition(db, baseInput())
  recordSignalTransition(db, baseInput({ stage: 'SETUP', buyEvidence: 3, loggedAt: '2026-07-20T19:00:00.000Z' }))

  const history = listSignalHistory(db)
  assert.equal(history.length, 2)
  assert.equal(history[0].stage, 'SETUP')
  assert.equal(history[1].stage, 'WATCH')
})

test('resolves from the next executable open and computes BUY MFE/MAE from high/low', () => {
  const db = openSignalDatabase(':memory:')
  recordSignalTransition(db, baseInput())

  const dailyBars = {
    SMH: [
      { timestamp: '2026-07-20T20:00:00.000Z', open: 99, high: 101, low: 98, close: 100, volume: 1 },
      { timestamp: '2026-07-21T20:00:00.000Z', open: 100, high: 103, low: 99, close: 102, volume: 1 },
      { timestamp: '2026-07-22T20:00:00.000Z', open: 102, high: 102, low: 100, close: 101, volume: 1 },
      { timestamp: '2026-07-23T20:00:00.000Z', open: 101, high: 106, low: 101, close: 105, volume: 1 },
      { timestamp: '2026-07-24T20:00:00.000Z', open: 105, high: 105, low: 102, close: 103, volume: 1 },
      { timestamp: '2026-07-27T20:00:00.000Z', open: 103, high: 109, low: 103, close: 108, volume: 1 },
    ],
  }

  resolvePendingOutcomes(db, dailyBars, new Date('2026-07-28T00:00:00.000Z'))

  const [entry] = listSignalHistory(db)
  assert.equal(entry.outcomes['1d'].executedAt, '2026-07-21T13:30:00.000Z')
  assert.equal(entry.outcomes['1d'].executionPrice, 100.05)
  assert.equal(entry.outcomes['1d'].returnPct, 1.95)
  assert.equal(entry.outcomes['1d'].mfePct, 2.95)
  assert.equal(entry.outcomes['1d'].maePct, -1.05)

  assert.equal(entry.outcomes['3d'].returnPct, 4.95)
  assert.equal(entry.outcomes['3d'].mfePct, 5.95)
  assert.equal(entry.outcomes['3d'].maePct, -1.05)

  assert.equal(entry.outcomes['5d'].returnPct, 7.95)
  assert.equal(entry.outcomes['5d'].mfePct, 8.95)
  assert.equal(entry.outcomes['5d'].maePct, -1.05)
  assert.ok(entry.outcomes['5d'].resolvedAt)
})

test('uses directional returns and high/low excursions for SELL outcomes', () => {
  const db = openSignalDatabase(':memory:')
  recordSignalTransition(db, baseInput({ direction: 'SELL', price: 999 }))
  resolvePendingOutcomes(db, {
    SMH: [
      { timestamp: '2026-07-20T20:00:00.000Z', open: 100, high: 101, low: 99, close: 100, volume: 1 },
      { timestamp: '2026-07-21T20:00:00.000Z', open: 100, high: 104, low: 94, close: 96, volume: 1 },
    ],
  }, new Date('2026-07-21T20:01:00.000Z'))

  const outcome = listSignalHistory(db)[0].outcomes['1d']
  assert.equal(outcome.executionPrice, 99.95)
  assert.equal(outcome.returnPct, 3.95)
  assert.equal(outcome.mfePct, 5.95)
  assert.equal(outcome.maePct, -4.05)
})

test('never backfills execution to marketDataAt before the decision was logged and observable', () => {
  const db = openSignalDatabase(':memory:')
  recordSignalTransition(db, baseInput({
    loggedAt: '2026-08-03T19:55:00.000Z',
    marketDataAt: '2026-07-31T19:45:00.000Z',
  }))
  resolvePendingOutcomes(db, {
    SMH: [
      { timestamp: '2026-07-31T20:00:00.000Z', open: 90, high: 91, low: 89, close: 90, volume: 1 },
      { timestamp: '2026-08-03T20:00:00.000Z', open: 95, high: 96, low: 94, close: 95, volume: 1 },
      { timestamp: '2026-08-04T20:00:00.000Z', open: 100, high: 102, low: 99, close: 101, volume: 1 },
    ],
  }, new Date('2026-08-04T20:01:00.000Z'))

  const outcome = listSignalHistory(db)[0].outcomes['1d']
  assert.equal(outcome.executedAt, '2026-08-04T13:30:00.000Z')
  assert.equal(outcome.executionPrice, 100.05)
})

test('a premarket decision executes at the same-day regular open', () => {
  const db = openSignalDatabase(':memory:')
  recordSignalTransition(db, baseInput({ loggedAt: '2026-08-03T12:00:00.000Z' }))
  resolvePendingOutcomes(db, {
    SMH: [
      { timestamp: '2026-08-03T20:00:00.000Z', open: 100, high: 103, low: 99, close: 102, volume: 1 },
      { timestamp: '2026-08-04T20:00:00.000Z', open: 105, high: 106, low: 104, close: 105, volume: 1 },
    ],
  }, new Date('2026-08-03T20:01:00.000Z'))

  const outcome = listSignalHistory(db)[0].outcomes['1d']
  assert.equal(outcome.executedAt, '2026-08-03T13:30:00.000Z')
  assert.equal(outcome.executionPrice, 100.05)
})

test('does not rewrite preserved legacy outcomes with the current method', () => {
  const db = openSignalDatabase(':memory:')
  const signalId = recordSignalTransition(db, baseInput())
  assert.ok(signalId)
  db.prepare(`
    UPDATE signal_outcomes
    SET method_version = 'legacy-close-v0', resolved_at = ?, return_pct = 77
    WHERE signal_id = ? AND horizon = '1d'
  `).run('2026-07-21T20:00:00.000Z', signalId)

  resolvePendingOutcomes(db, {
    SMH: [
      { timestamp: '2026-07-20T20:00:00.000Z', open: 100, high: 101, low: 99, close: 100, volume: 1 },
      { timestamp: '2026-07-21T20:00:00.000Z', open: 100, high: 103, low: 99, close: 102, volume: 1 },
    ],
  }, new Date('2026-07-21T20:01:00.000Z'))

  const outcome = listSignalHistory(db)[0].outcomes['1d']
  assert.equal(outcome.methodVersion, 'legacy-close-v0')
  assert.equal(outcome.returnPct, 77)
  assert.equal(outcome.executionPrice, undefined)
})

test('leaves a horizon pending when not enough trading days have elapsed yet', () => {
  const db = openSignalDatabase(':memory:')
  recordSignalTransition(db, baseInput())

  const dailyBars = {
    SMH: [
      { timestamp: '2026-07-20T20:00:00.000Z', open: 99, high: 101, low: 98, close: 100, volume: 1 },
      { timestamp: '2026-07-21T20:00:00.000Z', open: 100, high: 103, low: 99, close: 102, volume: 1 },
    ],
  }

  resolvePendingOutcomes(db, dailyBars, new Date('2026-07-22T00:00:00.000Z'))

  const [entry] = listSignalHistory(db)
  assert.equal(entry.outcomes['1d'].returnPct, 1.95)
  assert.equal(entry.outcomes['3d'].resolvedAt, undefined)
  assert.equal(entry.outcomes['5d'].resolvedAt, undefined)
})

test('does not resolve an outcome from a daily bar until that NYSE session has officially closed', () => {
  const db = openSignalDatabase(':memory:')
  recordSignalTransition(db, baseInput())
  const dailyBars = {
    SMH: [
      { timestamp: '2026-07-20T20:00:00.000Z', open: 99, high: 101, low: 98, close: 100, volume: 1 },
      { timestamp: '2026-07-21T20:00:00.000Z', open: 100, high: 103, low: 99, close: 102, volume: 1 },
    ],
  }

  resolvePendingOutcomes(db, dailyBars, new Date('2026-07-21T18:00:00.000Z'))
  assert.equal(listSignalHistory(db)[0].outcomes['1d'].resolvedAt, undefined)

  resolvePendingOutcomes(db, dailyBars, new Date('2026-07-21T20:01:00.000Z'))
  assert.equal(listSignalHistory(db)[0].outcomes['1d'].returnPct, 1.95)
})

test('waits for the delayed provider watermark to pass the close before resolving an outcome', () => {
  const db = openSignalDatabase(':memory:')
  recordSignalTransition(db, baseInput())
  const dailyBars = {
    SMH: [
      { timestamp: '2026-07-20T20:00:00.000Z', open: 99, high: 101, low: 98, close: 100, volume: 1 },
      { timestamp: '2026-07-21T20:00:00.000Z', open: 100, high: 103, low: 99, close: 102, volume: 1 },
    ],
  }

  resolvePendingOutcomes(
    db,
    dailyBars,
    new Date('2026-07-21T20:05:00.000Z'),
    new Date('2026-07-21T19:49:00.000Z'),
  )
  assert.equal(listSignalHistory(db)[0].outcomes['1d'].resolvedAt, undefined)

  resolvePendingOutcomes(
    db,
    dailyBars,
    new Date('2026-07-21T20:17:00.000Z'),
    new Date('2026-07-21T20:01:00.000Z'),
  )
  assert.equal(listSignalHistory(db)[0].outcomes['1d'].returnPct, 1.95)
})

test('counts only independent episodes with a resolved 5d outcome under the matching rule version', () => {
  const db = openSignalDatabase(':memory:')
  recordSignalTransition(db, baseInput({ stage: 'WATCH' }))
  recordSignalTransition(db, baseInput({ stage: 'SETUP', loggedAt: '2026-07-20T19:00:00.000Z' }))
  recordSignalTransition(db, baseInput({ stage: 'CONFIRMED', loggedAt: '2026-07-20T20:00:00.000Z' }))
  recordSignalTransition(db, baseInput({ stage: 'SETUP', ruleVersion: 'v0.3-mvp', loggedAt: '2026-07-20T21:00:00.000Z' }))

  const confirmed = listSignalHistory(db).find((entry) => entry.ruleVersion === 'v0.2-mvp' && entry.stage === 'CONFIRMED')
  assert.ok(confirmed)
  db.prepare("UPDATE signal_outcomes SET resolved_at = ?, return_pct = 1 WHERE signal_id = ? AND horizon = '5d'")
    .run('2026-07-28T20:00:00.000Z', confirmed.id)

  assert.equal(countActionableSignals(db, 'SMH', 'v0.2-mvp'), 1)
  assert.equal(countActionableSignals(db, 'SMH', 'v0.3-mvp'), 0)
  assert.equal(countActionableSignals(db, 'QQQ', 'v0.2-mvp'), 0)
})

test('finds a fixed inception timestamp for each immutable rule cohort', () => {
  const db = openSignalDatabase(':memory:')
  recordSignalTransition(db, baseInput({ loggedAt: '2026-07-20T18:00:00.000Z', ruleVersion: 'rules-a' }))
  recordSignalTransition(db, baseInput({ loggedAt: '2026-07-20T19:00:00.000Z', stage: 'SETUP', ruleVersion: 'rules-a' }))
  recordSignalTransition(db, baseInput({ loggedAt: '2026-07-20T20:00:00.000Z', stage: 'CONFIRMED', ruleVersion: 'rules-b' }))

  assert.equal(getRuleCohortStartedAt(db, 'rules-a'), '2026-07-20T18:00:00.000Z')
  assert.equal(getRuleCohortStartedAt(db, 'rules-b'), '2026-07-20T20:00:00.000Z')
  assert.equal(getRuleCohortStartedAt(db, 'rules-c'), undefined)
})

test('lists only buy-side actionable transitions for chart markers, oldest first', () => {
  const db = openSignalDatabase(':memory:')
  recordSignalTransition(db, baseInput({ stage: 'WATCH' }))
  recordSignalTransition(db, baseInput({ stage: 'SETUP', loggedAt: '2026-07-20T19:00:00.000Z' }))
  recordSignalTransition(db, baseInput({ stage: 'CONFIRMED', loggedAt: '2026-07-20T20:00:00.000Z' }))
  recordSignalTransition(db, baseInput({ stage: 'INVALIDATED', loggedAt: '2026-07-20T21:00:00.000Z' }))
  recordSignalTransition(db, baseInput({
    direction: 'SELL',
    stage: 'SETUP',
    loggedAt: '2026-07-20T22:00:00.000Z',
  }))

  const markers = listBuyChartSignals(db, '2026-07-01T00:00:00.000Z')

  assert.deepEqual(markers.map(({ stage }) => stage), ['SETUP', 'CONFIRMED', 'INVALIDATED'])
  assert.ok(markers.every(({ direction }) => direction === 'BUY'))
  assert.ok(markers.every(({ stage }) => stage !== 'WATCH'))
  assert.equal(markers[0].marketDataAt, markers[0].loggedAt)
  assert.deepEqual(Object.keys(markers[0].outcomes).sort(), ['1d', '3d', '5d'])
})

const SMH_PATH = [
  { timestamp: '2026-07-20T20:00:00.000Z', open: 99, high: 101, low: 98, close: 100, volume: 1 },
  { timestamp: '2026-07-21T20:00:00.000Z', open: 100, high: 103, low: 99, close: 102, volume: 1 },
  { timestamp: '2026-07-22T20:00:00.000Z', open: 102, high: 102, low: 100, close: 101, volume: 1 },
  { timestamp: '2026-07-23T20:00:00.000Z', open: 101, high: 106, low: 101, close: 105, volume: 1 },
]

/** SPY rises 1.0% over the identical 1d window: open 400 -> close 404. */
const SPY_PATH = [
  { timestamp: '2026-07-20T20:00:00.000Z', open: 396, high: 401, low: 395, close: 400, volume: 1 },
  { timestamp: '2026-07-21T20:00:00.000Z', open: 400, high: 405, low: 399, close: 404, volume: 1 },
  { timestamp: '2026-07-22T20:00:00.000Z', open: 404, high: 406, low: 402, close: 405, volume: 1 },
]

function readBenchmark(db: ReturnType<typeof openSignalDatabase>, horizon = '1d') {
  return db.prepare(`SELECT return_pct, spy_execution_price, spy_close, spy_return_pct, excess_return_pct
    FROM signal_outcomes WHERE horizon = ?`).get(horizon) as unknown as {
      return_pct: number | null
      spy_execution_price: number | null
      spy_close: number | null
      spy_return_pct: number | null
      excess_return_pct: number | null
    }
}

test('a resolved BUY outcome records passive SPY over the identical window as excess return', () => {
  const db = openSignalDatabase(':memory:')
  recordSignalTransition(db, baseInput())

  resolvePendingOutcomes(db, { SMH: SMH_PATH, SPY: SPY_PATH }, new Date('2026-07-23T00:00:00.000Z'))

  const row = readBenchmark(db)
  assert.equal(row.return_pct, 1.95)
  assert.equal(row.spy_execution_price, 400, '基准是被动持有，不施加滑点')
  assert.equal(row.spy_close, 404)
  assert.equal(row.spy_return_pct, 1)
  assert.equal(row.excess_return_pct, 0.95, '超额 = 信号收益 - 同窗口持有 SPY')
})

test('a SELL outcome is still measured against holding SPY, not against an inverted benchmark', () => {
  const db = openSignalDatabase(':memory:')
  recordSignalTransition(db, baseInput({ direction: 'SELL', price: 999 }))

  resolvePendingOutcomes(db, { SMH: SMH_PATH, SPY: SPY_PATH }, new Date('2026-07-23T00:00:00.000Z'))

  const row = readBenchmark(db)
  assert.equal(row.return_pct, -2.05, 'SELL 的方向性收益仍然取反')
  assert.equal(row.spy_return_pct, 1, '基准永远是做多 SPY')
  assert.equal(row.excess_return_pct, -3.05, '做空在上涨窗口里明显跑输不作为')
})

test('a missing SPY series leaves every benchmark column null instead of guessing', () => {
  const db = openSignalDatabase(':memory:')
  recordSignalTransition(db, baseInput())

  resolvePendingOutcomes(db, { SMH: SMH_PATH }, new Date('2026-07-23T00:00:00.000Z'))

  const row = readBenchmark(db)
  assert.equal(row.return_pct, 1.95, '标的结果照常解析')
  assert.equal(row.spy_execution_price, null)
  assert.equal(row.spy_close, null)
  assert.equal(row.spy_return_pct, null)
  assert.equal(row.excess_return_pct, null)
})

test('a SPY series too short for the horizon does not borrow a shorter window', () => {
  const db = openSignalDatabase(':memory:')
  recordSignalTransition(db, baseInput())

  resolvePendingOutcomes(db, { SMH: SMH_PATH, SPY: SPY_PATH.slice(0, 2) }, new Date('2026-07-24T00:00:00.000Z'))

  assert.equal(readBenchmark(db, '1d').spy_return_pct, 1, '1d 窗口 SPY 数据足够')
  const threeDay = readBenchmark(db, '3d')
  assert.notEqual(threeDay.return_pct, null, '标的自身的 3d 结果照常解析')
  assert.equal(threeDay.spy_return_pct, null, 'SPY 3d 窗口不足则整体留空，不借用更短窗口')
  assert.equal(threeDay.excess_return_pct, null)
})

test('backfill adds the benchmark to rows resolved before v20 without touching their returns', () => {
  const db = openSignalDatabase(':memory:')
  recordSignalTransition(db, baseInput())
  resolvePendingOutcomes(db, { SMH: SMH_PATH }, new Date('2026-07-23T00:00:00.000Z'))
  const before = readBenchmark(db)
  assert.equal(before.return_pct, 1.95)
  assert.equal(before.spy_return_pct, null, '前置条件：这一行还没有基准')

  const summary = backfillOutcomeBenchmarks(db, { SPY: SPY_PATH }, new Date('2026-07-23T00:00:00.000Z'))

  assert.equal(summary.filled, 1)
  const after = readBenchmark(db)
  assert.equal(after.return_pct, 1.95, '既有收益不得被改写')
  assert.equal(after.spy_return_pct, 1)
  assert.equal(after.excess_return_pct, 0.95)
})

test('backfill is idempotent and reports rows it could not benchmark', () => {
  const db = openSignalDatabase(':memory:')
  recordSignalTransition(db, baseInput())
  resolvePendingOutcomes(db, { SMH: SMH_PATH }, new Date('2026-07-23T00:00:00.000Z'))

  const first = backfillOutcomeBenchmarks(db, { SPY: SPY_PATH }, new Date('2026-07-23T00:00:00.000Z'))
  const second = backfillOutcomeBenchmarks(db, { SPY: SPY_PATH }, new Date('2026-07-23T00:00:00.000Z'))
  assert.equal(second.examined, first.examined - first.filled, '已填充的行不会被重复检视')

  const noSpy = openSignalDatabase(':memory:')
  recordSignalTransition(noSpy, baseInput())
  resolvePendingOutcomes(noSpy, { SMH: SMH_PATH }, new Date('2026-07-23T00:00:00.000Z'))
  const missing = backfillOutcomeBenchmarks(noSpy, {}, new Date('2026-07-23T00:00:00.000Z'))
  assert.equal(missing.filled, 0)
  assert.equal(missing.skipped, missing.examined, '缺 SPY 数据时如实报告跳过，不猜')
  assert.equal(readBenchmark(noSpy).spy_return_pct, null)
})
