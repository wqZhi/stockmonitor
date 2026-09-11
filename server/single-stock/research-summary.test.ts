import assert from 'node:assert/strict'
import test from 'node:test'

import { summarizeSingleStockResearch } from './research-summary.ts'

function samples(count: number, regime = 'UPTREND') {
  return Array.from({ length: count }, (_, index) => ({
    observationId: index + 1,
    regimeName: regime,
    relativeStrength20dPct: index % 2 === 0 ? 6 : -1,
    relativeVolume20d: index % 2 === 0 ? 1.3 : 0.8,
    horizon: 5 as const,
    stockReturnPct: index - 5,
    spyReturnPct: index - 6,
    excessReturnPct: 1,
    ruleVersion: 'single-stock-forward-v1',
  }))
}

test('withholds descriptive statistics below 20 mature samples', () => {
  const summary = summarizeSingleStockResearch({
    symbol: 'AAPL', ruleVersion: 'single-stock-forward-v1', samples: samples(19),
  })
  assert.equal(summary.horizons[0]?.displayStatus, 'RESEARCHING')
  assert.equal(summary.horizons[0]?.sampleCount, 19)
  assert.equal('stats' in (summary.horizons[0] ?? {}), false)
})

test('publishes descriptive mean, median, and positive-return rate at 20 samples', () => {
  const summary = summarizeSingleStockResearch({
    symbol: 'AAPL', ruleVersion: 'single-stock-forward-v1', samples: samples(20),
  })
  assert.equal(summary.horizons[0]?.displayStatus, 'DESCRIPTIVE')
  assert.equal(summary.horizons[0]?.sampleCount, 20)
  assert.deepEqual(summary.horizons[0]?.stats, {
    meanStockReturnPct: 4.5,
    medianStockReturnPct: 4.5,
    positiveReturnRatePct: 70,
    meanSpyReturnPct: 3.5,
    meanExcessReturnPct: 1,
  })
})

test('keeps rule versions and regimes isolated and uses only preregistered sensitivity groups', () => {
  const summary = summarizeSingleStockResearch({
    symbol: 'AAPL', ruleVersion: 'single-stock-forward-v1',
    samples: [
      ...samples(20, 'UPTREND'),
      ...samples(20, 'DOWNTREND'),
      ...samples(20).map((sample) => ({ ...sample, ruleVersion: 'future-rule' })),
    ],
  })
  assert.deepEqual([...new Set(summary.regimes.map((group) => group.regime))].sort(), ['DOWNTREND', 'UPTREND'])
  assert.deepEqual([...new Set(summary.sensitivity.map((group) => group.cohort))].sort(), [
    'RS_GE_5', 'RS_NON_NEGATIVE', 'RV_GE_1', 'RV_GE_1_2',
  ])
  assert.equal(summary.horizons[0]?.sampleCount, 40)
})
