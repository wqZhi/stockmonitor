import assert from 'node:assert/strict'
import test from 'node:test'

import { SymbolValidationError, validateEtfSymbol } from './symbol-validation.ts'

test('normalizes and accepts active US dollar ETFs verified by Massive', async () => {
  const result = await validateEtfSymbol(' iwm ', async (symbol) => ({
    symbol, displayName: 'iShares Russell 2000 ETF', type: 'ETF', market: 'stocks', locale: 'us', currency: 'usd', active: true,
  }), () => new Date('2026-08-14T20:00:00.000Z'))

  assert.equal(result.symbol, 'IWM')
  assert.equal(result.assetType, 'INDEX_THEME_ETF')
  assert.equal(result.assessment.capabilityCoverage, 'QUOTE_ONLY')
})

test('accepts active US dollar common stocks as partial single-stock analysis candidates', async () => {
  const result = await validateEtfSymbol(' aapl ', async (symbol) => ({
    symbol, displayName: 'Apple Inc.', type: 'CS', market: 'stocks', locale: 'us', currency: 'usd', active: true,
  }), () => new Date('2026-08-15T14:00:00.000Z'))

  assert.equal(result.symbol, 'AAPL')
  assert.equal(result.displayName, 'Apple Inc.')
  assert.equal(result.assetType, 'SINGLE_STOCK')
  assert.equal(result.assessment.capabilityCoverage, 'PARTIAL')
  assert.equal(result.assessment.ruleValidationStatus, 'UNVALIDATED')
  assert.match(result.assessment.reasons.join(' '), /不输出完整个股买卖结论/)
})

test('fails closed for inactive/foreign/non-USD/unsupported assets, malformed responses, and provider failures', async () => {
  const attempts = [
    () => validateEtfSymbol('EWJ', async () => ({ symbol: 'EWJ', displayName: 'Japan', type: 'ETF', market: 'stocks', locale: 'global', currency: 'usd', active: true })),
    () => validateEtfSymbol('OLD', async () => ({ symbol: 'OLD', displayName: 'Old', type: 'ETF', market: 'stocks', locale: 'us', currency: 'usd', active: false })),
    () => validateEtfSymbol('FUT', async () => ({ symbol: 'FUT', displayName: 'Future', type: 'FUT', market: 'stocks', locale: 'us', currency: 'usd', active: true })),
    () => validateEtfSymbol('BAD', async () => undefined),
    () => validateEtfSymbol('IWM', async () => { throw new Error('/private/key/provider failure') }),
  ]

  for (const attempt of attempts) {
    await assert.rejects(attempt, (error) => error instanceof SymbolValidationError && !error.message.includes('/private'))
  }
})

test('rejects symbols outside the strict market-symbol whitelist before provider access', async () => {
  let calls = 0
  await assert.rejects(
    () => validateEtfSymbol('BAD SYMBOL', async () => { calls += 1; return undefined }),
    (error) => error instanceof SymbolValidationError && error.code === 'INVALID_SYMBOL',
  )
  assert.equal(calls, 0)
})
