import assert from 'node:assert/strict'
import test from 'node:test'

import { openSignalDatabase } from './database.ts'
import { SqliteSingleStockProfileRepository } from './single-stock-profile-repository.ts'

test('migration v12 creates an idempotent single-stock profile store', () => {
  const database = openSignalDatabase(':memory:')
  const repository = new SqliteSingleStockProfileRepository(database)

  repository.upsert({
    symbol: 'AAPL', primaryExchange: 'XNAS', sicCode: '3571', sicDescription: 'Electronic Computers',
    source: 'massive', verifiedAt: '2026-08-15T12:00:00.000Z', templateVersion: 'single-stock-partial-v1',
  })
  repository.upsert({
    symbol: 'AAPL', primaryExchange: 'XNAS', sicCode: '3571', sicDescription: 'Electronic Computers and Office Equipment',
    source: 'massive', verifiedAt: '2026-08-15T13:00:00.000Z', templateVersion: 'single-stock-partial-v1',
  })

  assert.deepEqual(repository.find('aapl'), {
    symbol: 'AAPL', primaryExchange: 'XNAS', sicCode: '3571', sicDescription: 'Electronic Computers and Office Equipment',
    source: 'massive', verifiedAt: '2026-08-15T13:00:00.000Z', templateVersion: 'single-stock-partial-v1',
  })
  assert.equal(database.prepare('SELECT COUNT(*) AS count FROM schema_migrations WHERE version = 12').get()?.count, 1)
  assert.equal(database.prepare('PRAGMA integrity_check').get()?.integrity_check, 'ok')
})

test('single-stock profile repository preserves nullable provider metadata', () => {
  const repository = new SqliteSingleStockProfileRepository(openSignalDatabase(':memory:'))
  repository.upsert({
    symbol: 'BRK.B', primaryExchange: null, sicCode: null, sicDescription: null,
    source: 'massive', verifiedAt: '2026-08-15T13:00:00.000Z', templateVersion: 'single-stock-partial-v1',
  })
  assert.equal(repository.find('BRK.B')?.primaryExchange, null)
})
