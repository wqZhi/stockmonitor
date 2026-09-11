import assert from 'node:assert/strict'
import test from 'node:test'

import type { BarsBySymbol, ProviderResult } from '../providers/types.ts'
import { openSignalDatabase } from '../db/database.ts'
import { SqliteSingleStockResearchRepository } from '../db/single-stock-research-repository.ts'
import { SqliteWatchlistRepository } from '../db/watchlist-repository.ts'
import { isNyseTradingDay } from '../market/nyse-calendar.ts'
import {
  createSingleStockResearchRunner,
  createSqliteSingleStockResearchRunStore,
  parseResearchRunDate,
  runSingleStockResearchCli,
  type SingleStockResearchRunStore,
} from './research-runner.ts'

const NOW = new Date('2026-08-14T20:20:00.000Z')

function providerResult(data?: BarsBySymbol): ProviderResult<BarsBySymbol> {
  return data
    ? { data, status: { id: 'alpaca', label: 'Alpaca 完整 SIP', ok: true, cadence: 'daily', message: 'ok' } }
    : { status: { id: 'alpaca', label: 'Alpaca SIP', ok: false, cadence: 'daily', message: '/private/provider-key quota' } }
}

function makeStore(overrides: Partial<SingleStockResearchRunStore> = {}) {
  const calls: string[] = []
  const store: SingleStockResearchRunStore = {
    listWatchlistedSingleStocks: () => ['AAPL', 'MSFT'],
    listPendingResearchSymbols: () => [],
    claimRun: () => ({ state: 'CLAIMED', runId: 'run-1' }),
    publish: (input) => { calls.push(`publish:${input.symbols.join(',')}`); return { observations: 2, matured5d: 1, matured20d: 0, degradedSymbols: [] } },
    completeRun: (input) => { calls.push(`complete:${input.runDate}`) },
    failRun: (input) => { calls.push(`fail:${input.runDate}:${input.errorCode}`) },
    ...overrides,
  }
  return { store, calls }
}

test('research runner claims one NYSE run date and fetches watchlisted stocks plus SPY in one 430-day daily batch', async () => {
  const { store, calls } = makeStore()
  const requests: Array<{ symbols: readonly string[]; timeframe: string; start: Date; end: Date }> = []
  const runner = createSingleStockResearchRunner({
    store, now: () => NOW,
    getBars: async (symbols, timeframe, start, end) => {
      requests.push({ symbols, timeframe, start, end })
      return providerResult({ AAPL: [], MSFT: [], SPY: [] })
    },
  })

  const result = await runner.run('2026-08-14')
  assert.equal(result.status, 'COMPLETED')
  assert.deepEqual(requests[0]?.symbols, ['AAPL', 'MSFT', 'SPY'])
  assert.equal(requests[0]?.timeframe, '1Day')
  assert.equal(requests[0]?.end.toISOString(), NOW.toISOString())
  assert.equal((requests[0]!.end.getTime() - requests[0]!.start.getTime()) / 86_400_000, 430)
  assert.deepEqual(calls, ['publish:AAPL,MSFT', 'complete:2026-08-14'])
})

test('research runner is idempotent for a completed/in-progress date and skips provider access', async () => {
  for (const claim of ['COMPLETED', 'IN_PROGRESS'] as const) {
    let providerCalls = 0
    const { store } = makeStore({ claimRun: () => ({ state: claim }) })
    const runner = createSingleStockResearchRunner({
      store, now: () => NOW,
      getBars: async () => { providerCalls += 1; return providerResult({}) },
    })
    assert.equal((await runner.run('2026-08-14')).status, claim === 'COMPLETED' ? 'ALREADY_COMPLETED' : 'IN_PROGRESS')
    assert.equal(providerCalls, 0)
  }
})

test('an empty watchlist completes as SKIPPED without provider access', async () => {
  let providerCalls = 0
  const { store, calls } = makeStore({ listWatchlistedSingleStocks: () => [] })
  const runner = createSingleStockResearchRunner({
    store, now: () => NOW,
    getBars: async () => { providerCalls += 1; return providerResult({}) },
  })
  assert.equal((await runner.run('2026-08-14')).status, 'SKIPPED')
  assert.equal(providerCalls, 0)
  assert.deepEqual(calls, ['complete:2026-08-14'])
})

test('provider and publishing failures mark the run retryable with sanitized stable error codes', async () => {
  const providerStore = makeStore()
  const providerRunner = createSingleStockResearchRunner({ store: providerStore.store, now: () => NOW, getBars: async () => providerResult() })
  assert.deepEqual(await providerRunner.run('2026-08-14'), { status: 'FAILED', runDate: '2026-08-14', errorCode: 'PROVIDER_UNAVAILABLE' })
  assert.deepEqual(providerStore.calls, ['fail:2026-08-14:PROVIDER_UNAVAILABLE'])

  const publishStore = makeStore({ publish: () => { throw new Error('SQLITE /Users/private/signals.sqlite') } })
  const publishRunner = createSingleStockResearchRunner({
    store: publishStore.store, now: () => NOW,
    getBars: async () => providerResult({ AAPL: [], MSFT: [], SPY: [] }),
  })
  assert.deepEqual(await publishRunner.run('2026-08-14'), { status: 'FAILED', runDate: '2026-08-14', errorCode: 'PUBLISH_FAILED' })
  assert.deepEqual(publishStore.calls, ['fail:2026-08-14:PUBLISH_FAILED'])

  const readStore = makeStore({ listPendingResearchSymbols: () => { throw new Error('/private/database path') } })
  const readRunner = createSingleStockResearchRunner({ store: readStore.store, now: () => NOW, getBars: async () => providerResult({}) })
  assert.deepEqual(await readRunner.run('2026-08-14'), { status: 'FAILED', runDate: '2026-08-14', errorCode: 'PUBLISH_FAILED' })
  assert.deepEqual(readStore.calls, ['fail:2026-08-14:PUBLISH_FAILED'])
})

test('runner rejects malformed or non-open run dates before touching storage', async () => {
  let claims = 0
  const { store } = makeStore({ claimRun: () => { claims += 1; return { state: 'CLAIMED', runId: 'run-1' } } })
  const runner = createSingleStockResearchRunner({ store, now: () => NOW, getBars: async () => providerResult({}) })
  await assert.rejects(runner.run('2026-08-15'), /NYSE/)
  await assert.rejects(runner.run('not-a-date'), /NYSE/)
  assert.equal(claims, 0)
})

test('sqlite adapter appends only the research ledger and preserves official signal/shadow tables', async () => {
  const database = openSignalDatabase(':memory:')
  const watchlists = new SqliteWatchlistRepository(database)
  watchlists.addItem({
    symbol: 'AAPL', displayName: 'Apple Inc.', assetType: 'SINGLE_STOCK',
    assessment: { capabilityCoverage: 'PARTIAL', ruleValidationStatus: 'UNVALIDATED', reasons: ['research'], assessedAt: NOW.toISOString() },
    singleStockProfile: { symbol: 'AAPL', primaryExchange: 'XNAS', sicCode: '3571', sicDescription: 'Computers',
      source: 'massive', verifiedAt: NOW.toISOString(), templateVersion: 'single-stock-partial-v1' },
  })
  const repository = new SqliteSingleStockResearchRepository(database)
  const beforeSignals = count(database, 'signals')
  const beforeShadow = count(database, 'shadow_evaluations')
  const bars = tradingBars('2026-07-01', '2026-08-14')
  let providerCalls = 0
  const runner = createSingleStockResearchRunner({
    store: createSqliteSingleStockResearchRunStore({ repository, watchlists }),
    now: () => NOW,
    getBars: async () => {
      providerCalls += 1
      return providerResult({ AAPL: bars.map((bar) => ({ ...bar, close: bar.close * 2 })), SPY: bars })
    },
  })

  assert.equal((await runner.run('2026-08-14')).status, 'COMPLETED')
  assert.equal(repository.listObservations({ symbol: 'AAPL' }).length, 1)
  assert.equal(repository.listOutcomes(repository.listObservations({ symbol: 'AAPL' })[0]?.id).length, 2)
  assert.equal(count(database, 'signals'), beforeSignals)
  assert.equal(count(database, 'shadow_evaluations'), beforeShadow)
  assert.equal((await runner.run('2026-08-14')).status, 'ALREADY_COMPLETED')
  assert.equal(providerCalls, 1)

  assert.equal(watchlists.removeItem('AAPL'), true)
  let postDeleteSymbols: readonly string[] = []
  const laterBars = tradingBars('2026-07-01', '2026-08-17')
  const maturityRunner = createSingleStockResearchRunner({
    store: createSqliteSingleStockResearchRunStore({ repository, watchlists }),
    now: () => new Date('2026-08-17T20:20:00.000Z'),
    getBars: async (symbols) => {
      postDeleteSymbols = symbols
      return providerResult({ AAPL: laterBars.map((bar) => ({ ...bar, close: bar.close * 2 })), SPY: laterBars })
    },
  })
  assert.equal((await maturityRunner.run('2026-08-17')).status, 'COMPLETED')
  assert.deepEqual(postDeleteSymbols, ['AAPL', 'SPY'], 'pending history must continue resolving after watchlist deletion')
  assert.equal(repository.listObservations({ symbol: 'AAPL' }).length, 1, 'a deleted stock must not create new observations')
  database.close()
})

test('research CLI parses explicit/default NY dates and returns stable sanitized exit codes', async () => {
  assert.equal(parseResearchRunDate(['--date=2026-08-14'], NOW), '2026-08-14')
  assert.equal(parseResearchRunDate([], NOW), '2026-08-14')
  assert.throws(() => parseResearchRunDate(['--unknown=1'], NOW))
  assert.throws(() => parseResearchRunDate(['--date=2026-08-15'], NOW))

  const messages: string[] = []
  const failed = await runSingleStockResearchCli({
    args: ['--date=2026-08-14'], enabled: true, write: (message) => messages.push(message),
    runner: { run: async () => ({ status: 'FAILED', runDate: '2026-08-14', errorCode: 'PROVIDER_UNAVAILABLE' }) },
  })
  assert.equal(failed, 1)
  assert.equal(messages[0], '[single-stock-research] FAILED date=2026-08-14 code=PROVIDER_UNAVAILABLE')
  assert.equal(await runSingleStockResearchCli({ args: [], enabled: false, write: () => undefined,
    runner: { run: async () => { throw new Error('/private/provider-key') } } }), 0)
})

test('sqlite adapter resolves pending outcomes for removed stocks without appending new observations', async () => {
  const database = openSignalDatabase(':memory:')
  const watchlists = new SqliteWatchlistRepository(database)
  watchlists.addItem({
    symbol: 'AAPL', displayName: 'Apple Inc.', assetType: 'SINGLE_STOCK',
    assessment: { capabilityCoverage: 'PARTIAL', ruleValidationStatus: 'UNVALIDATED', reasons: ['research'], assessedAt: NOW.toISOString() },
    singleStockProfile: { symbol: 'AAPL', primaryExchange: 'XNAS', sicCode: '3571', sicDescription: 'Computers',
      source: 'massive', verifiedAt: NOW.toISOString(), templateVersion: 'single-stock-partial-v1' },
  })
  const repository = new SqliteSingleStockResearchRepository(database)
  repository.startRun({
    id: 'old-run', cycleKey: '2026-08-04', runDate: '2026-08-04', startedAt: '2026-08-04T20:20:00.000Z',
    ruleVersion: 'single-stock-forward-v1', inputWatermark: '2026-08-04',
  })
  const bars = tradingBars('2026-07-01', '2026-08-14')
  const observedBar = bars.find((bar) => bar.timestamp.startsWith('2026-08-04T'))
  assert.ok(observedBar)
  const { observation } = repository.appendObservation({
    runId: 'old-run', symbol: 'AAPL', observedSessionDate: '2026-08-04', observedAt: '2026-08-04T20:20:00.000Z',
    marketDataAt: '2026-08-04T20:00:00.000Z', stockClose: observedBar.close * 2, spyClose: observedBar.close,
    return20dPct: 4, spyReturn20dPct: 2, relativeStrength20dPct: 2, relativeVolume20d: 1.1,
    realizedVolatility20dPct: 18, regimeName: 'UPTREND', regimeConfidence: 'MEDIUM',
    ruleVersion: 'single-stock-forward-v1', outcomeMethodVersion: 'close-to-close-adjusted-v1',
    ruleSnapshotJson: '{}', inputSnapshotJson: '{}', snapshotSha256: 'b'.repeat(64),
  })
  assert.equal(watchlists.removeItem('AAPL'), true)

  const requests: Array<readonly string[]> = []
  const runner = createSingleStockResearchRunner({
    store: createSqliteSingleStockResearchRunStore({ repository, watchlists }),
    now: () => NOW,
    getBars: async (symbols) => {
      requests.push(symbols)
      return providerResult({ AAPL: bars.map((bar) => ({ ...bar, close: bar.close * 2 })), SPY: bars })
    },
  })

  const result = await runner.run('2026-08-14')
  assert.equal(result.status, 'COMPLETED')
  assert.deepEqual(requests[0], ['AAPL', 'SPY'])
  assert.equal(repository.listObservations({ symbol: 'AAPL' }).length, 1)
  assert.equal(repository.listOutcomes(observation.id).filter((outcome) => outcome.status === 'RESOLVED').length, 1)
  database.close()
})

test('QUOTE_ONLY degradation still resolves an older pending outcome for the same watchlisted stock', async () => {
  const database = openSignalDatabase(':memory:')
  const watchlists = new SqliteWatchlistRepository(database)
  watchlists.addItem({
    symbol: 'AAPL', displayName: 'Apple Inc.', assetType: 'SINGLE_STOCK',
    assessment: { capabilityCoverage: 'PARTIAL', ruleValidationStatus: 'UNVALIDATED', reasons: ['research'], assessedAt: NOW.toISOString() },
    singleStockProfile: { symbol: 'AAPL', primaryExchange: 'XNAS', sicCode: null, sicDescription: null,
      source: 'massive', verifiedAt: NOW.toISOString(), templateVersion: 'single-stock-partial-v1' },
  })
  const repository = new SqliteSingleStockResearchRepository(database)
  repository.startRun({ id: 'old-run', cycleKey: '2026-08-04', runDate: '2026-08-04', startedAt: '2026-08-04T20:20:00.000Z',
    ruleVersion: 'single-stock-forward-v1', inputWatermark: '2026-08-04' })
  const { observation } = repository.appendObservation({
    runId: 'old-run', symbol: 'AAPL', observedSessionDate: '2026-08-04', observedAt: '2026-08-04T20:20:00.000Z',
    marketDataAt: '2026-08-04T20:00:00.000Z', stockClose: 200, spyClose: 100,
    return20dPct: 4, spyReturn20dPct: 2, relativeStrength20dPct: 2, relativeVolume20d: 1,
    realizedVolatility20dPct: 18, regimeName: 'UPTREND', regimeConfidence: 'MEDIUM',
    ruleVersion: 'single-stock-forward-v1', outcomeMethodVersion: 'close-to-close-adjusted-v1',
    ruleSnapshotJson: '{}', inputSnapshotJson: '{}', snapshotSha256: 'c'.repeat(64),
  })
  const shortBars = tradingBars('2026-08-04', '2026-08-14')
  const runner = createSingleStockResearchRunner({
    store: createSqliteSingleStockResearchRunStore({ repository, watchlists }), now: () => NOW,
    getBars: async () => providerResult({
      AAPL: shortBars.map((bar, index) => ({ ...bar, close: 200 + index })),
      SPY: shortBars.map((bar, index) => ({ ...bar, close: 100 + index })),
    }),
  })
  const result = await runner.run('2026-08-14')
  assert.deepEqual(result, { status: 'COMPLETED', runDate: '2026-08-14', degradedSymbols: ['AAPL'] })
  assert.equal(repository.listObservations({ symbol: 'AAPL' }).length, 1)
  assert.equal(repository.listOutcomes(observation.id).find(({ horizon }) => horizon === 5)?.status, 'RESOLVED')
  database.close()
})

function tradingBars(startDate: string, endDate: string) {
  const cursor = new Date(`${startDate}T12:00:00.000Z`)
  const result = []
  let index = 0
  while (cursor.toISOString().slice(0, 10) <= endDate) {
    const date = cursor.toISOString().slice(0, 10)
    if (isNyseTradingDay(date)) {
      const close = 100 + index
      result.push({ timestamp: `${date}T20:00:00.000Z`, open: close - 1, high: close + 1, low: close - 2, close, volume: 1_000 + index })
      index += 1
    }
    cursor.setUTCDate(cursor.getUTCDate() + 1)
  }
  return result
}

function count(database: ReturnType<typeof openSignalDatabase>, table: string): number {
  return Number((database.prepare(`SELECT COUNT(*) AS count FROM ${table}`).get() as { count: number }).count)
}
