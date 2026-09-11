import assert from 'node:assert/strict'
import test from 'node:test'

import { analyzeShadowCanary, type ShadowCanaryRow } from './shadowCanary.ts'

function sessionRows(
  startIso: string,
  minutes: number,
  overrides: Partial<ShadowCanaryRow> = {},
): ShadowCanaryRow[] {
  const rows: ShadowCanaryRow[] = []
  const start = Date.parse(startIso)
  for (let minute = 0; minute < minutes; minute += 1) {
    for (const asset of ['SPY', 'QQQ', 'SMH'] as const) {
      rows.push({
        evaluatedAt: new Date(start + minute * 60_000).toISOString(),
        inputWatermark: `snapshot:${minute}`,
        asset,
        legacyDirection: 'BUY',
        legacyStage: 'WATCH',
        candidateDirection: 'BUY',
        candidateStage: 'WATCH',
        evaluationStatus: 'COMPUTED',
        dataQualityStatus: 'DELAYED',
        confirmationAllowed: true,
        ...overrides,
      })
    }
  }
  return rows
}

function fullTradingDayRows(overrides: Partial<ShadowCanaryRow> = {}): ShadowCanaryRow[] {
  return sessionRows('2026-08-03T13:30:00.000Z', 390, overrides)
}

test('a weekend report is MARKET_CLOSED regardless of sample volume', () => {
  const report = analyzeShadowCanary('2026-08-01', fullTradingDayRows())

  assert.equal(report.status, 'MARKET_CLOSED')
  assert.equal(report.releaseRecommendation, 'HOLD')
})

test('an official NYSE holiday is MARKET_CLOSED', () => {
  const report = analyzeShadowCanary('2026-12-25', [])

  assert.equal(report.status, 'MARKET_CLOSED')
  assert.equal(report.releaseRecommendation, 'HOLD')
})

test('a complete official early-close session can enter manual review', () => {
  const rows = sessionRows('2026-11-27T14:30:00.000Z', 210)
  const report = analyzeShadowCanary('2026-11-27', rows)

  assert.equal(report.status, 'READY_FOR_REVIEW')
  assert.equal(report.metrics.completeEvaluationCycles, 210)
})

test('calendar dates outside the versioned coverage fail closed', () => {
  const report = analyzeShadowCanary('2029-01-02', [])

  assert.equal(report.status, 'CALENDAR_UNKNOWN')
  assert.equal(report.releaseRecommendation, 'HOLD')
})

test('a partial weekday cannot satisfy the full-day exit gate', () => {
  const rows = fullTradingDayRows().slice(0, 180)
  const report = analyzeShadowCanary('2026-08-03', rows)

  assert.equal(report.status, 'INSUFFICIENT_DATA')
  assert.equal(report.releaseRecommendation, 'HOLD')
})

test('a complete low-error trading day becomes ready for manual review, never automatic cutover', () => {
  const report = analyzeShadowCanary('2026-08-03', fullTradingDayRows())

  assert.equal(report.status, 'READY_FOR_REVIEW')
  assert.equal(report.releaseRecommendation, 'REVIEW')
  assert.equal(report.metrics.evaluationCycles, 390)
  assert.equal(report.metrics.assetCoverage, 3)
  assert.equal(report.metrics.errorRate, 0)
})

test('excessive shadow errors block progression', () => {
  const rows = fullTradingDayRows().map((row, index) => index < 60 ? { ...row, evaluationStatus: 'ERROR' as const } : row)
  const report = analyzeShadowCanary('2026-08-03', rows)

  assert.equal(report.status, 'BLOCKED')
  assert.ok(report.reasons.some((reason) => reason.includes('错误率')))
})

test('material direction or stage drift blocks progression for investigation', () => {
  const rows = fullTradingDayRows().map((row, index) => index < 180
    ? { ...row, candidateDirection: 'SELL' as const, candidateStage: 'SETUP' as const }
    : row)
  const report = analyzeShadowCanary('2026-08-03', rows)

  assert.equal(report.status, 'BLOCKED')
  assert.ok(report.metrics.directionDifferenceRate > 0.05)
  assert.ok(report.metrics.stageDifferenceRate > 0.1)
})

test('a new CONFIRMED state while the quality gate is closed is a hard blocker', () => {
  const rows = fullTradingDayRows().map((row, index) => index === 3
    ? { ...row, candidateStage: 'CONFIRMED' as const, confirmationAllowed: false }
    : row)
  const report = analyzeShadowCanary('2026-08-03', rows)

  assert.equal(report.status, 'BLOCKED')
  assert.equal(report.metrics.unsafeConfirmationCount, 1)
  assert.ok(report.reasons.some((reason) => reason.includes('质量门关闭')))
})

test('global asset presence cannot hide missing assets in most evaluation cycles', () => {
  const rows = fullTradingDayRows().filter((row, index) => row.asset === 'SPY' || index < 3)
  const report = analyzeShadowCanary('2026-08-03', rows)

  assert.equal(report.status, 'INSUFFICIENT_DATA')
  assert.equal(report.metrics.evaluationCycles, 390)
  assert.equal(report.metrics.completeEvaluationCycles, 1)
})

test('asset coverage counts the exact core set rather than any three symbols', () => {
  const rows = fullTradingDayRows().map((row) => row.asset === 'SMH'
    ? { ...row, asset: 'IWM' as 'SMH' }
    : row)
  const report = analyzeShadowCanary('2026-08-03', rows)

  assert.equal(report.status, 'INSUFFICIENT_DATA')
  assert.equal(report.metrics.assetCoverage, 2)
  assert.equal(report.metrics.unexpectedAssetCount, 390)
})

test('an excessive quality-gated rate blocks manual progression', () => {
  const report = analyzeShadowCanary('2026-08-03', fullTradingDayRows({ confirmationAllowed: false }))

  assert.equal(report.status, 'BLOCKED')
  assert.equal(report.metrics.qualityGatedRate, 1)
  assert.ok(report.reasons.some((reason) => reason.includes('质量门控率')))
})

test('a carried CONFIRMED state at the first observation is not misclassified as a new transition', () => {
  const rows = fullTradingDayRows({ candidateStage: 'CONFIRMED', confirmationAllowed: false })
  const report = analyzeShadowCanary('2026-08-03', rows, {
    SPY: 'CONFIRMED',
    QQQ: 'CONFIRMED',
    SMH: 'CONFIRMED',
  })

  assert.equal(report.metrics.unsafeConfirmationCount, 0)
})

test('an opening CONFIRMED without prior-state evidence fails closed', () => {
  const rows = fullTradingDayRows().map((row, index) => index === 0
    ? { ...row, candidateStage: 'CONFIRMED' as const, confirmationAllowed: false }
    : row)
  const report = analyzeShadowCanary('2026-08-03', rows)

  assert.equal(report.metrics.unsafeConfirmationCount, 1)
  assert.equal(report.status, 'BLOCKED')
})

test('isolated single-asset edge samples cannot extend complete-cycle coverage', () => {
  const rows = fullTradingDayRows().filter((row, index) => {
    const minute = Math.floor(index / 3)
    return (minute >= 20 && minute <= 370) || (row.asset === 'SPY' && (minute === 0 || minute === 389))
  })
  const report = analyzeShadowCanary('2026-08-03', rows)

  assert.equal(report.metrics.completeEvaluationCycles, 351)
  assert.equal(report.status, 'INSUFFICIENT_DATA')
  assert.ok(report.metrics.observedSpanMinutes < 360)
})

test('scheduler ticks with an unchanged market watermark count as one evidence cycle', () => {
  const rows = fullTradingDayRows({ inputWatermark: 'unchanged-market-input' })
  const report = analyzeShadowCanary('2026-08-03', rows)

  assert.equal(report.metrics.evaluationCycles, 1)
  assert.equal(report.metrics.completeEvaluationCycles, 1)
  assert.equal(report.status, 'INSUFFICIENT_DATA')
})
