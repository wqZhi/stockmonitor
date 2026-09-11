import assert from 'node:assert/strict'
import test from 'node:test'

import { openSignalDatabase } from '../db/database.ts'
import { SqliteWatchlistRepository } from '../db/watchlist-repository.ts'
import { planWatchlistCapacity, WatchlistService, WatchlistServiceError } from './watchlist-service.ts'

function candidate(symbol: string) {
  return {
    symbol, displayName: `${symbol} ETF`, assetType: 'INDEX_THEME_ETF' as const,
    assessment: { capabilityCoverage: 'QUOTE_ONLY' as const, ruleValidationStatus: 'UNVALIDATED' as const, reasons: ['动态 ETF 暂仅提供行情'], assessedAt: '2026-08-14T20:00:00.000Z' },
  }
}

test('serializes concurrent validated additions and preserves both items', async () => {
  const repository = new SqliteWatchlistRepository(openSignalDatabase(':memory:'))
  let releaseFirst!: () => void
  const blocked = new Promise<void>((resolve) => { releaseFirst = resolve })
  const calls: string[] = []
  const service = new WatchlistService(repository, async (symbol) => {
    calls.push(symbol)
    if (symbol === 'IWM') await blocked
    return candidate(symbol)
  })

  const first = service.add('IWM')
  const second = service.add('ARKK')
  await Promise.resolve()
  assert.deepEqual(calls, ['IWM'])
  releaseFirst()
  await Promise.all([first, second])
  assert.deepEqual(calls, ['IWM', 'ARKK'])
  assert.deepEqual((await service.getDefault()).items.map((item) => item.symbol), ['SPY', 'QQQ', 'SMH', 'IWM', 'ARKK'])
})

test('protects core items and validates an order as an exact symbol set', async () => {
  const service = new WatchlistService(new SqliteWatchlistRepository(openSignalDatabase(':memory:')), async (symbol) => candidate(symbol))
  await assert.rejects(() => service.remove('SPY'), (error) => error instanceof WatchlistServiceError && error.code === 'CORE_ASSET_PROTECTED')
  await assert.rejects(() => service.reorder(['SPY']), (error) => error instanceof WatchlistServiceError && error.code === 'INVALID_ORDER')
})

function listedItem(symbol: string, isCoreAsset = false) {
  return {
    ...candidate(symbol),
    isCoreAsset,
    isPinned: isCoreAsset,
    sortOrder: 0,
  }
}

test('capacity planning is immutable and always gives core ETFs the first realtime slots', () => {
  const items = [listedItem('IWM'), listedItem('SMH', true), listedItem('ARKK'), listedItem('SPY', true), listedItem('QQQ', true)]
  const original = items.map((item) => item.symbol)
  const plan = planWatchlistCapacity(items, { maxSymbols: 20, realtimeSlots: 4 })

  assert.deepEqual(plan.selectedSymbols, ['SMH', 'SPY', 'QQQ', 'IWM'])
  assert.deepEqual(plan.capacity, {
    maxSymbols: 20, usedSymbols: 5, realtimeSlots: 4, realtimeUsed: 4, degradedSymbols: ['ARKK'],
  })
  assert.deepEqual(items.map((item) => item.symbol), original)
})

test('hydrates selected quotes and explicitly explains provider and capacity degradation', async () => {
  const repository = new SqliteWatchlistRepository(openSignalDatabase(':memory:'))
  repository.addItem(candidate('IWM'))
  repository.addItem(candidate('ARKK'))
  const service = new WatchlistService(
    repository,
    async (symbol) => candidate(symbol),
    async () => ({ SPY: { price: 700, changePct: 0.25, marketDataAt: '2026-08-14T19:55:00.000Z', cadence: 'delayed-15m', stale: false } }),
    { maxSymbols: 20, realtimeSlots: 4 },
  )

  const result = await service.getDefault()
  assert.equal(result.items.find((item) => item.symbol === 'SPY')?.quote?.price, 700)
  assert.match(result.items.find((item) => item.symbol === 'QQQ')?.assessment.reasons.join(' ') ?? '', /行情暂不可用/)
  assert.match(result.items.find((item) => item.symbol === 'ARKK')?.assessment.reasons.join(' ') ?? '', /实时行情槽位/)
  assert.deepEqual(result.capacity.degradedSymbols, ['ARKK', 'QQQ', 'SMH', 'IWM'])
})
