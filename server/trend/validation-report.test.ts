import assert from 'node:assert/strict'
import test from 'node:test'
import { buildTrendValidationReport, type TrendValidationReportInput } from './validation-report.ts'

const horizon = (status: 'RESOLVED' | 'PENDING' | 'MISSING', stock?: number, spy?: number) => ({
  status,
  stockReturn: stock ?? null,
  spyReturn: spy ?? null,
  excessReturn: stock !== undefined && spy !== undefined ? stock - spy : null,
} as const)

function input(completeSpySessions = 504): TrendValidationReportInput {
  return {
    coverage: {
      from: '2024-01-02',
      to: '2025-12-31',
      completeSpySessions,
      expectedSpySessions: 504,
    },
    cohorts: [
      {
        cohort: 'TREND',
        episodes: [
          { episodeId: 't-2', symbol: 'AMD', outcomes: {
            '5D': horizon('RESOLVED', 0.3, 0.1),
            '20D': horizon('PENDING'),
            '60D': horizon('MISSING'),
          } },
          { episodeId: 't-1', symbol: 'NVDA', outcomes: {
            '5D': horizon('RESOLVED', 0.1, 0.05),
            '20D': horizon('RESOLVED', 0.2, 0.1),
            '60D': horizon('PENDING'),
          } },
          { episodeId: 't-3', symbol: 'NVDA', outcomes: {
            '5D': horizon('RESOLVED', 0.2, 0.15),
            '20D': horizon('MISSING'),
            '60D': horizon('PENDING'),
          } },
        ],
      },
      { cohort: 'BASELINE_SMA20', episodes: [] },
      { cohort: 'BASELINE_RS20', episodes: [] },
    ],
  }
}

test('builds a deterministic, deeply frozen Shadow price-only validation DTO', () => {
  const report = buildTrendValidationReport(input())

  assert.equal(report.mode, 'SHADOW')
  assert.equal(report.scope, 'PRICE_ONLY')
  assert.equal(report.validation, 'UNVALIDATED')
  assert.equal(report.status, 'READY_FOR_REVIEW')
  assert.match(report.contentHash, /^[a-f0-9]{64}$/)
  assert.ok(Object.isFrozen(report))
  assert.ok(Object.isFrozen(report.cohorts[0]?.horizons['5D']))

  const trend = report.cohorts.find((item) => item.cohort === 'TREND')!
  assert.deepEqual(trend.horizons['5D'], {
    resolved: 3,
    pending: 0,
    missing: 0,
    total: 3,
    coverage: 1,
    stock: { median: 0.2, p25: 0.15, p75: 0.25 },
    spy: { median: 0.1, p25: 0.075, p75: 0.125 },
    excess: { median: 0.05, p25: 0.05, p75: 0.125 },
  })
  assert.deepEqual(trend.horizons['20D'], {
    resolved: 1,
    pending: 1,
    missing: 1,
    total: 3,
    coverage: 1 / 3,
    stock: { median: 0.2, p25: 0.2, p75: 0.2 },
    spy: { median: 0.1, p25: 0.1, p75: 0.1 },
    excess: { median: 0.1, p25: 0.1, p75: 0.1 },
  })
  assert.deepEqual(trend.symbolDistribution, [
    { symbol: 'AMD', episodes: 1 },
    { symbol: 'NVDA', episodes: 2 },
  ])
})

test('uses the 504 complete-SPY-session gate and represents empty statistics without claims', () => {
  const report = buildTrendValidationReport(input(503))
  const baseline = report.cohorts.find((item) => item.cohort === 'BASELINE_SMA20')!

  assert.equal(report.status, 'INSUFFICIENT_SAMPLE')
  assert.deepEqual(baseline.horizons['60D'], {
    resolved: 0, pending: 0, missing: 0, total: 0, coverage: 0,
    stock: null, spy: null, excess: null,
  })
  assert.ok(report.limitations.every((text) => !/(win rate|significant|outperform|recommend)/i.test(text)))
})

test('canonicalizes cohort and episode ordering before hashing', () => {
  const first = input()
  const second: TrendValidationReportInput = {
    coverage: first.coverage,
    cohorts: [...first.cohorts].reverse().map((cohort) => ({
      ...cohort,
      episodes: [...cohort.episodes].reverse(),
    })),
  }

  assert.deepEqual(buildTrendValidationReport(first), buildTrendValidationReport(second))
})

test('rejects malformed cohorts and resolved outcomes without complete returns', () => {
  const value = input()
  assert.throws(() => buildTrendValidationReport({ ...value, cohorts: value.cohorts.slice(0, 2) }), /three required cohorts/)
  assert.throws(() => buildTrendValidationReport({
    ...value,
    cohorts: value.cohorts.map((cohort) => cohort.cohort !== 'TREND' ? cohort : {
      ...cohort,
      episodes: [{ episodeId: 'bad', symbol: 'NVDA', outcomes: {
        '5D': horizon('RESOLVED'), '20D': horizon('PENDING'), '60D': horizon('PENDING'),
      } }],
    }),
  }), /finite returns/)
})
