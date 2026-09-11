import assert from 'node:assert/strict'
import test from 'node:test'

import type { MarketBar } from '../providers/types.ts'
import { assessOpportunityMarket } from './market.ts'

const eventAt = '2026-08-20T12:00:00.000Z' // 08:00 ET, before the regular session
const now = new Date('2026-08-20T15:00:00.000Z')

function bar(timestamp: string, close: number): MarketBar {
  return { timestamp, open: close, high: close, low: close, close, volume: 100 }
}

test('uses the last pre-event regular-session bar and excludes future bars', () => {
  const assessment = assessOpportunityMarket({
    eventAt,
    now: new Date('2026-08-20T15:05:00.000Z'),
    declaredDelaySeconds: 0,
    candidateBars: [
      bar('2026-08-19T19:55:00.000Z', 100),
      bar('2026-08-20T14:30:00.000Z', 102),
      bar('2026-08-20T15:00:00.000Z', 103),
      bar('2026-08-20T15:05:00.000Z', 150),
    ],
    spyBars: [
      bar('2026-08-19T19:55:00.000Z', 500),
      bar('2026-08-20T14:30:00.000Z', 502),
      bar('2026-08-20T15:00:00.000Z', 503),
      bar('2026-08-20T15:05:00.000Z', 700),
    ],
  })

  assert.equal(assessment.referencePrice, 100)
  assert.equal(assessment.referencePriceAt, '2026-08-19T19:55:00.000Z')
  assert.equal(assessment.currentPrice, 103)
  assert.equal(assessment.currentPriceAt, '2026-08-20T15:00:00.000Z')
  assert.equal(assessment.candidateReturnPct, 3)
  assert.equal(assessment.spyReturnPct, 0.6)
  assert.equal(assessment.spyAdjustedReturnPct, 2.4)
  assert.equal(assessment.postEventBars, 2)
  assert.equal(assessment.marketState, 'CONFIRMING')
  assert.equal(assessment.extensionState, 'MOVING')
  assert.equal(assessment.freshness, 'CURRENT')
})

test('does not confirm delayed market data even when the move is large', () => {
  const assessment = assessOpportunityMarket({
    eventAt,
    now,
    declaredDelaySeconds: 900,
    candidateBars: [bar('2026-08-19T19:55:00.000Z', 100), bar('2026-08-20T14:55:00.000Z', 110)],
    spyBars: [bar('2026-08-19T19:55:00.000Z', 500), bar('2026-08-20T14:55:00.000Z', 501)],
  })

  assert.equal(assessment.freshness, 'DELAYED')
  assert.equal(assessment.marketState, 'DELAYED')
  assert.equal(assessment.extensionState, 'UNKNOWN')
})

test('fails closed for missing reference data, stale data, and divergence', () => {
  const missing = assessOpportunityMarket({
    eventAt,
    now,
    declaredDelaySeconds: 0,
    candidateBars: [bar('2026-08-20T14:30:00.000Z', 102)],
    spyBars: [],
  })
  assert.equal(missing.freshness, 'MISSING')
  assert.equal(missing.marketState, 'DELAYED')
  assert.equal(missing.extensionState, 'UNKNOWN')
  assert.equal(missing.referencePrice, null)

  const stale = assessOpportunityMarket({
    eventAt,
    now,
    declaredDelaySeconds: 0,
    maxAgeSeconds: 60,
    candidateBars: [bar('2026-08-20T14:30:00.000Z', 102)],
    spyBars: [bar('2026-08-20T14:30:00.000Z', 502)],
  })
  assert.equal(stale.freshness, 'MISSING')
  assert.equal(stale.marketState, 'DELAYED')

  const diverging = assessOpportunityMarket({
    eventAt,
    now,
    declaredDelaySeconds: 0,
    candidateBars: [bar('2026-08-19T19:55:00.000Z', 100), bar('2026-08-20T14:30:00.000Z', 99)],
    spyBars: [bar('2026-08-19T19:55:00.000Z', 500), bar('2026-08-20T14:30:00.000Z', 510)],
  })
  assert.equal(diverging.freshness, 'CURRENT')
  assert.equal(diverging.marketState, 'DIVERGING')
  assert.equal(diverging.extensionState, 'FADED')
})

test('requires a short sustained move before CONFIRMED', () => {
  const assessment = assessOpportunityMarket({
    eventAt,
    now,
    declaredDelaySeconds: 0,
    candidateBars: [
      bar('2026-08-19T19:55:00.000Z', 100),
      bar('2026-08-20T14:30:00.000Z', 106),
      bar('2026-08-20T14:35:00.000Z', 106),
      bar('2026-08-20T14:40:00.000Z', 106),
    ],
    spyBars: [
      bar('2026-08-19T19:55:00.000Z', 500),
      bar('2026-08-20T14:30:00.000Z', 502),
      bar('2026-08-20T14:35:00.000Z', 502),
      bar('2026-08-20T14:40:00.000Z', 502),
    ],
  })
  assert.equal(assessment.marketState, 'CONFIRMED')
  assert.equal(assessment.extensionState, 'EXTENDED')
  assert.equal(Object.isFrozen(assessment), true)
})

test('does not count a candidate bar that is newer than the common SPY watermark', () => {
  const assessment = assessOpportunityMarket({
    eventAt,
    now,
    declaredDelaySeconds: 0,
    candidateBars: [
      bar('2026-08-19T19:55:00.000Z', 100),
      bar('2026-08-20T14:30:00.000Z', 103),
      bar('2026-08-20T14:35:00.000Z', 110),
    ],
    spyBars: [
      bar('2026-08-19T19:55:00.000Z', 500),
      bar('2026-08-20T14:30:00.000Z', 502),
    ],
  })
  assert.equal(assessment.currentPriceAt, '2026-08-20T14:30:00.000Z')
  assert.equal(assessment.postEventBars, 1)
  assert.equal(assessment.marketState, 'CONFIRMING')
})

test('treats a five-minute timestamp as the bar start, not as a completed close', () => {
  const assessment = assessOpportunityMarket({
    eventAt: '2026-08-20T14:30:01.000Z',
    now: new Date('2026-08-20T14:40:00.000Z'),
    declaredDelaySeconds: 0,
    candidateBars: [
      bar('2026-08-20T14:25:00.000Z', 100),
      bar('2026-08-20T14:30:00.000Z', 110),
      bar('2026-08-20T14:35:00.000Z', 112),
    ],
    spyBars: [
      bar('2026-08-20T14:25:00.000Z', 500),
      bar('2026-08-20T14:30:00.000Z', 502),
      bar('2026-08-20T14:35:00.000Z', 503),
    ],
  })
  assert.equal(assessment.referencePrice, 100)
  assert.equal(assessment.referencePriceAt, '2026-08-20T14:25:00.000Z')
})
