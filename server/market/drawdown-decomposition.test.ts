import assert from 'node:assert/strict'
import test from 'node:test'

import type { MarketBar } from '../providers/types.ts'
import { loadSectorMap, sectorEtfFor, sectorEtfSymbols } from '../config/sectorMap.ts'
import { decomposeDrawdown, DRAWDOWN_LOOKBACK_SESSIONS } from './drawdown-decomposition.ts'

/** A series that peaks at `peak` and ends `drawdownPct` below it. */
function series(peak: number, drawdownPct: number, length = DRAWDOWN_LOOKBACK_SESSIONS): readonly MarketBar[] {
  const end = peak * (1 + drawdownPct / 100)
  return Array.from({ length }, (_, index) => {
    const close = index === 0 ? peak : end
    return { timestamp: `2026-01-01T00:00:00.000Z`, open: close, high: close, low: close, close, volume: 1 }
  })
}

test('a memory-cycle style drawdown is classified as sector-led, not as a company problem', () => {
  const result = decomposeDrawdown('SNDK', {
    SNDK: series(2300, -57), SMH: series(300, -38), SPY: series(600, -6),
  })
  assert.equal(result.classification, 'SECTOR_CYCLE')
  assert.equal(result.sectorEtf, 'SMH')
  assert.equal(result.stockDrawdownPct, -57)
  assert.equal(result.sectorDrawdownPct, -38)
  assert.equal(result.marketDrawdownPct, -6)
  assert.equal(result.sectorExcessVsMarketPct, -32, '行业比大盘多跌的幅度是判定依据')
})

test('an identical stock drawdown with a healthy sector is a company-specific problem', () => {
  const result = decomposeDrawdown('SNDK', {
    SNDK: series(2300, -57), SMH: series(300, -8), SPY: series(600, -6),
  })
  assert.equal(result.classification, 'STOCK_SPECIFIC', '同样 -57%，行业没跌就不是周期')
  assert.equal(result.excessVsSectorPct, -49)
  assert.match(result.reason, /公司自身问题/)
})

test('a drawdown shared by sector and market is systemic, not a stock story', () => {
  const result = decomposeDrawdown('AAPL', {
    AAPL: series(250, -22), XLK: series(200, -20), SPY: series(600, -18),
  })
  assert.equal(result.classification, 'BROAD_MARKET')
})

test('a shallow pullback is reported as not in drawdown rather than forced into a class', () => {
  const result = decomposeDrawdown('AAPL', {
    AAPL: series(250, -4), XLK: series(200, -3), SPY: series(600, -2),
  })
  assert.equal(result.classification, 'NOT_IN_DRAWDOWN')
  assert.equal(result.excessVsSectorPct, undefined, '未进入回撤区间时不输出对比数字')
})

test('an unmapped symbol says so instead of silently comparing against the market', () => {
  const result = decomposeDrawdown('ZZZZ', { ZZZZ: series(100, -40), SPY: series(600, -6) })
  assert.equal(result.classification, 'UNMAPPED')
  assert.equal(result.sectorEtf, undefined)
  assert.equal(result.stockDrawdownPct, -40, '个股自身回撤仍然给出')
  assert.match(result.reason, /未收录行业归属/)
})

test('a missing sector series degrades to insufficient data, never to a clean verdict', () => {
  const result = decomposeDrawdown('NVDA', { NVDA: series(200, -40), SPY: series(600, -6) })
  assert.equal(result.classification, 'INSUFFICIENT_DATA')
  assert.equal(result.excessVsSectorPct, undefined)
})

test('a sector ETF is its own sector, so it never shows a gap against itself', () => {
  const result = decomposeDrawdown('SMH', { SMH: series(300, -38), SPY: series(600, -6) })
  assert.equal(result.sectorEtf, 'SMH')
  assert.equal(result.excessVsSectorPct, 0)
  assert.equal(result.classification, 'SECTOR_CYCLE', '半导体自身比大盘多跌，仍属板块级')
})

test('symbol lookup is case insensitive and every mapped ETF is fetchable', () => {
  assert.equal(sectorEtfFor('nvda'), 'SMH')
  assert.equal(sectorEtfFor('Aapl'), 'XLK')
  assert.equal(sectorEtfFor('NOTREAL'), undefined)
  assert.ok(sectorEtfSymbols().includes('SMH'))
})

test('the config rejects a ticker pointing at an undefined sector ETF', () => {
  const map = loadSectorMap()
  for (const etf of Object.values(map.tickers)) {
    assert.ok(etf in map.sectorEtfs, `${etf} 必须在 sectorEtfs 中定义`)
  }
})

test('within a falling sector, only an outlier far beyond beta is company-specific', () => {
  const beta = decomposeDrawdown('SNDK', {
    SNDK: series(2300, -57), SMH: series(300, -38), SPY: series(600, -6),
  })
  assert.equal(beta.classification, 'SECTOR_CYCLE', '高 beta 纯标的多跌 19% 属正常，不是公司问题')

  const outlier = decomposeDrawdown('SNDK', {
    SNDK: series(2300, -80), SMH: series(300, -38), SPY: series(600, -6),
  })
  assert.equal(outlier.classification, 'STOCK_SPECIFIC', '行业在跌，但它多跌 42% 已超出 beta 解释范围')
  assert.match(outlier.reason, /超出 beta 可解释范围/)
})
