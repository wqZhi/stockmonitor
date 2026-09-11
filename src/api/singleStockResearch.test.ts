import assert from 'node:assert/strict'
import test from 'node:test'

import { requestSingleStockResearch, SingleStockResearchRequestError } from './singleStockResearch.ts'

export const research = {
  symbol: 'AAPL',
  researchStatus: 'RESEARCHING',
  ruleValidationStatus: 'UNVALIDATED',
  ruleVersion: 'single-stock-partial-v1',
  methodVersion: 'close-to-close-adjusted-v1',
  coverage: {
    observations: 21, matured5d: 20, matured20d: 1, pending5d: 1, pending20d: 20,
    firstAt: '2026-07-15T20:10:00.000Z', lastAt: '2026-08-14T20:10:00.000Z',
  },
  latestObservations: [{
    id: 21, observedSessionDate: '2026-08-14', observedAt: '2026-08-14T20:10:00.000Z', marketDataAt: '2026-08-14T20:00:00.000Z',
    metrics: { stockClose: 231.59, spyClose: 644.22, return20dPct: 4.2, relativeVolume20d: 1.18, realizedVolatility20dPct: 24.8, spyReturn20dPct: 1.7, relativeStrength20dPct: 2.5 },
    regime: { name: 'UPTREND', confidence: 'HIGH' },
    outcomes: {
      '5d': { resolvedAt: '2026-08-21T20:10:00.000Z', resolvedSessionDate: '2026-08-21', stockReturnPct: 2.1, spyReturnPct: 0.8, excessReturnPct: 1.3 },
      '20d': null,
    },
  }],
  summaries: {
    horizons: [
      { horizon: '5d', sampleCount: 20, displayStatus: 'DESCRIPTIVE', stats: { meanStockReturnPct: 1.3, medianStockReturnPct: 1.1, positiveReturnRatePct: 60, meanSpyReturnPct: 0.6, meanExcessReturnPct: 0.7 } },
      { horizon: '20d', sampleCount: 1, displayStatus: 'RESEARCHING' },
    ],
    regimes: [{ regime: 'UPTREND', horizon: '5d', sampleCount: 12, displayStatus: 'RESEARCHING' }],
    sensitivity: [{ cohort: 'RS_GE_5', label: '相对强弱 ≥ 5%', horizon: '5d', sampleCount: 4, displayStatus: 'RESEARCHING' }],
  },
} as const

function response(data: unknown, status = 200) {
  return new Response(JSON.stringify(data), { status, headers: { 'Content-Type': 'application/json' } })
}

test('research client normalizes symbol and strictly parses a valid response', async () => {
  const calls: string[] = []
  const fetcher = (async (url: string | URL | Request) => {
    calls.push(String(url))
    return response({ success: true, data: research })
  }) as typeof fetch
  const result = await requestSingleStockResearch(' aapl ', fetcher)
  assert.equal(result.coverage.matured5d, 20)
  assert.equal(result.latestObservations[0]?.outcomes['5d']?.excessReturnPct, 1.3)
  assert.deepEqual(calls, ['/api/single-stock-research/AAPL'])
})

test('research client preserves safe API errors and rejects malformed envelopes', async () => {
  const failed = (async () => response({ success: false, error: { code: 'NOT_IN_WATCHLIST', message: '请先加入自选' } }, 404)) as typeof fetch
  await assert.rejects(requestSingleStockResearch('AAPL', failed), (error: unknown) => {
    assert.ok(error instanceof SingleStockResearchRequestError)
    assert.equal(error.status, 404)
    assert.equal(error.code, 'NOT_IN_WATCHLIST')
    return true
  })
  const malformed = (async () => response({ data: research })) as typeof fetch
  await assert.rejects(requestSingleStockResearch('AAPL', malformed), /无效数据/)
})

test('research parser enforces summary disclosure gates and exact enums', async () => {
  const rejects = async (data: unknown) => {
    const fetcher = (async () => response({ success: true, data })) as typeof fetch
    await assert.rejects(requestSingleStockResearch('AAPL', fetcher), /无效数据/)
  }
  await rejects({ ...research, summaries: { ...research.summaries, horizons: [{ horizon: '20d', sampleCount: 1, displayStatus: 'RESEARCHING', stats: research.summaries.horizons[0].stats }] } })
  await rejects({ ...research, summaries: { ...research.summaries, horizons: [{ horizon: '5d', sampleCount: 20, displayStatus: 'DESCRIPTIVE' }] } })
  await rejects({ ...research, summaries: { ...research.summaries, horizons: [{ horizon: '5d', sampleCount: 19, displayStatus: 'DESCRIPTIVE', stats: research.summaries.horizons[0].stats }] } })
  await rejects({ ...research, latestObservations: [{ ...research.latestObservations[0], regime: { name: 'BULL', confidence: 'HIGH' } }] })
  await rejects({ ...research, summaries: { ...research.summaries, sensitivity: [{ cohort: 'AUTO_OPTIMIZED', label: '最优', horizon: '5d', sampleCount: 20, displayStatus: 'RESEARCHING' }] } })
})

test('research parser rejects symbol drift, non-finite metrics, invalid timestamps and unknown fields', async () => {
  const rejects = async (data: unknown) => {
    const fetcher = (async () => response({ success: true, data })) as typeof fetch
    await assert.rejects(requestSingleStockResearch('AAPL', fetcher), /无效数据/)
  }
  await rejects({ ...research, symbol: 'MSFT' })
  await rejects({ ...research, coverage: { ...research.coverage, extra: 1 } })
  await rejects({ ...research, coverage: { ...research.coverage, matured5d: 22 } })
  await rejects({ ...research, latestObservations: [{ ...research.latestObservations[0], observedAt: 'yesterday' }] })
  await rejects({ ...research, latestObservations: [{ ...research.latestObservations[0], observedSessionDate: '2026-02-31' }] })
  await rejects({ ...research, latestObservations: [{ ...research.latestObservations[0], metrics: { ...research.latestObservations[0].metrics, stockClose: Number.NaN } }] })
  await rejects({ ...research, latestObservations: [{ ...research.latestObservations[0], metrics: { ...research.latestObservations[0].metrics, relativeVolume20d: -1 } }] })
})
