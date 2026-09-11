import assert from 'node:assert/strict'
import test from 'node:test'

import { openSignalDatabase } from './database.ts'
import { SqliteWatchlistRepository } from './watchlist-repository.ts'

test('migration v10 creates one default watchlist with immutable ordered core ETFs', () => {
  const database = openSignalDatabase(':memory:')
  const repository = new SqliteWatchlistRepository(database)

  assert.deepEqual(repository.listItems().map(({ symbol, sortOrder, isCoreAsset }) => ({ symbol, sortOrder, isCoreAsset })), [
    { symbol: 'SPY', sortOrder: 0, isCoreAsset: true },
    { symbol: 'QQQ', sortOrder: 1, isCoreAsset: true },
    { symbol: 'SMH', sortOrder: 2, isCoreAsset: true },
  ])
  assert.equal(database.prepare('SELECT COUNT(*) AS count FROM schema_migrations WHERE version = 10').get()?.count, 1)
})

test('repository adds, removes, and atomically reorders ETF items without mutating core metadata', () => {
  const database = openSignalDatabase(':memory:')
  const repository = new SqliteWatchlistRepository(database)
  const item = repository.addItem({
    symbol: 'IWM',
    displayName: 'iShares Russell 2000 ETF',
    assetType: 'BROAD_MARKET_ETF',
    assessment: {
      capabilityCoverage: 'QUOTE_ONLY',
      ruleValidationStatus: 'UNVALIDATED',
      reasons: ['动态 ETF 暂仅提供行情'],
      assessedAt: '2026-08-14T20:00:00.000Z',
    },
  })

  assert.equal(item.sortOrder, 3)
  repository.reorder(['IWM', 'SPY', 'QQQ', 'SMH'])
  assert.deepEqual(repository.listItems().map((entry) => entry.symbol), ['IWM', 'SPY', 'QQQ', 'SMH'])
  assert.equal(repository.removeItem('IWM'), true)
  assert.equal(repository.removeItem('SPY'), false)
  assert.deepEqual(repository.listItems().map((entry) => entry.symbol), ['SPY', 'QQQ', 'SMH'])
})

test('repository rejects duplicate symbols and reorder sets that are incomplete or duplicated', () => {
  const repository = new SqliteWatchlistRepository(openSignalDatabase(':memory:'))
  assert.throws(() => repository.addItem({
    symbol: 'SPY', displayName: 'duplicate', assetType: 'BROAD_MARKET_ETF',
    assessment: { capabilityCoverage: 'FULL', ruleValidationStatus: 'UNVALIDATED', reasons: [], assessedAt: '2026-08-14T20:00:00.000Z' },
  }), /已在自选列表/)
  assert.throws(() => repository.reorder(['SPY', 'QQQ']), /必须完整/)
  assert.throws(() => repository.reorder(['SPY', 'QQQ', 'QQQ']), /不能重复|必须完整/)
})

test('repository atomically adds a SINGLE_STOCK item and profile and rolls both back when profile persistence fails', () => {
  const database = openSignalDatabase(':memory:')
  const repository = new SqliteWatchlistRepository(database)
  const base = {
    symbol: 'AAPL', displayName: 'Apple Inc.', assetType: 'SINGLE_STOCK' as const,
    assessment: { capabilityCoverage: 'PARTIAL' as const, ruleValidationStatus: 'UNVALIDATED' as const, reasons: ['partial'], assessedAt: '2026-08-15T12:00:00Z' },
  }
  repository.addItem({ ...base, singleStockProfile: {
    symbol: 'AAPL', primaryExchange: 'XNAS', sicCode: '3571', sicDescription: 'Electronic Computers',
    source: 'massive', verifiedAt: '2026-08-15T12:00:00Z', templateVersion: 'single-stock-partial-v1',
  } })
  assert.equal(repository.findItem('AAPL')?.assetType, 'SINGLE_STOCK')
  assert.equal(database.prepare('SELECT primary_exchange FROM single_stock_profiles WHERE symbol = ?').get('AAPL')?.primary_exchange, 'XNAS')

  assert.throws(() => repository.addItem({ ...base, symbol: 'MSFT', singleStockProfile: {
    symbol: 'MSFT', primaryExchange: null, sicCode: null, sicDescription: null,
    source: 'massive', verifiedAt: '2026-08-15T12:00:00Z', templateVersion: 'invalid' as never,
  } }))
  assert.equal(repository.findItem('MSFT'), undefined)
  assert.equal(database.prepare('SELECT COUNT(*) AS count FROM single_stock_profiles WHERE symbol = ?').get('MSFT')?.count, 0)
})
