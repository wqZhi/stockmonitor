import assert from 'node:assert/strict'
import test from 'node:test'

import type { BarsBySymbol, MarketBar } from '../providers/types.ts'
import { TREND_RULE_VERSION, TREND_UNIVERSE_V1 } from './rules.ts'
import {
  createTrendRunner,
  parseTrendRunDate,
  runTrendCli,
  type TrendRunStore,
} from './runner.ts'

function bars(symbol: string, sessions = 80): readonly MarketBar[] {
  const offset = symbol === 'SPY' ? 0 : symbol === 'SMH' ? 8 : 16
  return Object.freeze(Array.from({ length: sessions }, (_, index) => Object.freeze({
    timestamp: new Date(Date.UTC(2026, 3, 1 + index)).toISOString(),
    open: 100 + offset + index,
    high: 101 + offset + index,
    low: 99 + offset + index,
    close: 100.5 + offset + index,
    volume: index >= sessions - 5 ? 1_300_000 : 1_000_000,
  })))
}

function createStore(claim: 'CLAIMED' | 'COMPLETED' | 'IN_PROGRESS' = 'CLAIMED') {
  const published: unknown[] = []
  const completed: unknown[] = []
  const failed: unknown[] = []
  const resolved: unknown[] = []
  const store: TrendRunStore = {
    claimRun: () => claim === 'CLAIMED'
      ? { state: 'CLAIMED', runId: 'run-1' }
      : { state: claim },
    previousState: () => ({ previousPhase: undefined, qualifyingStreak: 0 }),
    publish: (input) => { published.push(input); return { observations: input.evaluations.length, episodesChanged: 0 } },
    resolveOutcomes: (input) => { resolved.push(input); return 0 },
    completeRun: (input) => { completed.push(input) },
    failRun: (input) => { failed.push(input) },
  }
  return { store, published, resolved, completed, failed }
}

test('trend runner requests only the frozen manifest and resolves mature outcomes before completion', async () => {
  const { store, published, resolved, completed } = createStore()
  const requests: Array<{ symbols: readonly string[]; start: Date; end: Date }> = []
  const now = new Date('2026-08-21T20:20:00.000Z')
  const payload: BarsBySymbol = Object.fromEntries(
    [...TREND_UNIVERSE_V1.candidates, ...TREND_UNIVERSE_V1.benchmarks].map((symbol) => [symbol, bars(symbol)]),
  )
  const runner = createTrendRunner({
    store,
    now: () => now,
    getBars: async (symbols, timeframe, start, end) => {
      assert.equal(timeframe, '1Day')
      requests.push({ symbols, start, end })
      return { data: payload, status: { id: 'alpaca', label: 'Alpaca', ok: true, cadence: 'delayed-15m', message: 'ok', updatedAt: '2026-08-21T04:00:00.000Z' } }
    },
  })

  const result = await runner.run('2026-08-21')

  assert.equal(result.status, 'COMPLETED')
  assert.deepEqual(requests[0]?.symbols, [...TREND_UNIVERSE_V1.candidates, ...TREND_UNIVERSE_V1.benchmarks])
  assert.equal(requests[0]?.end.toISOString(), '2026-08-21T20:04:59.000Z')
  assert.equal(published.length, 1)
  assert.equal(resolved.length, 1)
  assert.equal((resolved[0] as { asOfDate: string }).asOfDate, '2026-08-21')
  assert.equal((resolved[0] as { bars: BarsBySymbol }).bars, payload)
  assert.equal(completed.length, 1)
  assert.equal((published[0] as { evaluations: readonly unknown[] }).evaluations.length, TREND_UNIVERSE_V1.candidates.length)
})

test('completed and active claims do not call the market provider', async () => {
  for (const state of ['COMPLETED', 'IN_PROGRESS'] as const) {
    const { store } = createStore(state)
    let calls = 0
    const runner = createTrendRunner({
      store,
      getBars: async () => { calls += 1; throw new Error('must not fetch') },
    })
    const result = await runner.run('2026-08-21')
    assert.equal(result.status, state === 'COMPLETED' ? 'ALREADY_COMPLETED' : 'IN_PROGRESS')
    assert.equal(calls, 0)
  }
})

test('provider failure is recorded with a safe code and does not publish partial observations', async () => {
  const { store, published, completed, failed } = createStore()
  const runner = createTrendRunner({
    store,
    now: () => new Date('2026-08-21T20:20:00.000Z'),
    getBars: async () => ({ status: { id: 'alpaca', label: 'Alpaca', ok: false, cadence: 'delayed-15m', message: 'secret provider payload' } }),
  })

  assert.deepEqual(await runner.run('2026-08-21'), {
    status: 'FAILED', runDate: '2026-08-21', errorCode: 'PROVIDER_UNAVAILABLE',
  })
  assert.equal(published.length, 0)
  assert.equal(completed.length, 0)
  assert.deepEqual(failed, [{ runId: 'run-1', failedAt: '2026-08-21T20:20:00.000Z', errorCode: 'PROVIDER_UNAVAILABLE' }])
})

test('CLI rejects unknown or closed dates and remains silent about internal paths', async () => {
  assert.throws(() => parseTrendRunDate(['--unknown=x'], new Date('2026-08-21T20:20:00Z')))
  assert.throws(() => parseTrendRunDate(['--date=2026-08-22'], new Date('2026-08-21T20:20:00Z')))
  const output: string[] = []
  const exitCode = await runTrendCli({
    args: ['--unknown=x'],
    enabled: true,
    runner: { run: async () => { throw new Error('not called') } },
    write: (message) => output.push(message),
  })
  assert.equal(exitCode, 2)
  assert.deepEqual(output, ['[opportunity-trend] INVALID_DATE：请使用 --date=YYYY-MM-DD（NYSE 开市日）'])
})

test('disabled CLI does not initialize or invoke the runner', async () => {
  let calls = 0
  const output: string[] = []
  const exitCode = await runTrendCli({
    args: [],
    enabled: false,
    runner: { run: async () => { calls += 1; throw new Error('must not run') } },
    write: (message) => output.push(message),
  })
  assert.equal(exitCode, 0)
  assert.equal(calls, 0)
  assert.deepEqual(output, [`[opportunity-trend] FEATURE_DISABLED rule=${TREND_RULE_VERSION}`])
})
