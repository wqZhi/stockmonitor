import assert from 'node:assert/strict'
import test from 'node:test'

import type { MarketBar } from '../providers/types.ts'
import { resolveOpportunityOutcome } from './outcomes.ts'

function bar(timestamp: string, close: number): MarketBar {
  return { timestamp, open: close, high: close, low: close, close, volume: 100 }
}

const eventAt = '2026-08-20T12:00:00.000Z'

test('resolves 1H at the first common post-target bar and adjusts against SPY', () => {
  const result = resolveOpportunityOutcome({
    horizon: '1H', eventAt, referencePrice: 100, referenceSpyPrice: 500,
    now: new Date('2026-08-20T15:00:00.000Z'),
    candidateBars: [bar('2026-08-20T14:30:00.000Z', 104)],
    spyBars: [bar('2026-08-20T14:30:00.000Z', 502)],
  })
  assert.equal(result?.targetDataAt, '2026-08-20T14:30:00.000Z')
  assert.equal(result?.returnPct, 4)
  assert.equal(result?.spyAdjustedReturnPct, 3.6)
})

test('resolves CLOSE and 1D only after the relevant regular close', () => {
  const bars = [
    bar('2026-08-20T19:55:00.000Z', 104),
    bar('2026-08-21T19:55:00.000Z', 108),
  ]
  const close = resolveOpportunityOutcome({
    horizon: 'CLOSE', eventAt, referencePrice: 100, referenceSpyPrice: 500,
    now: new Date('2026-08-20T20:01:00.000Z'),
    candidateBars: bars,
    spyBars: bars.map((value) => ({ ...value, close: value.close * 5 })),
  })
  assert.equal(close?.targetDataAt, '2026-08-20T19:55:00.000Z')

  const beforeNextClose = resolveOpportunityOutcome({
    horizon: '1D', eventAt, referencePrice: 100, referenceSpyPrice: 500,
    now: new Date('2026-08-21T15:00:00.000Z'),
    candidateBars: bars,
    spyBars: bars.map((value) => ({ ...value, close: value.close * 5 })),
  })
  assert.equal(beforeNextClose, null)

  const afterNextClose = resolveOpportunityOutcome({
    horizon: '1D', eventAt, referencePrice: 100, referenceSpyPrice: 500,
    now: new Date('2026-08-21T20:01:00.000Z'),
    candidateBars: bars,
    spyBars: bars.map((value) => ({ ...value, close: value.close * 5 })),
  })
  assert.equal(afterNextClose?.targetDataAt, '2026-08-21T19:55:00.000Z')

  const afterHoursClose = resolveOpportunityOutcome({
    horizon: 'CLOSE', eventAt: '2026-08-20T21:00:00.000Z', referencePrice: 100, referenceSpyPrice: 500,
    now: new Date('2026-08-21T20:01:00.000Z'),
    candidateBars: bars,
    spyBars: bars.map((value) => ({ ...value, close: value.close * 5 })),
  })
  assert.equal(afterHoursClose?.targetDataAt, '2026-08-21T19:55:00.000Z')
})

test('does not resolve with missing reference, missing SPY, or future bars', () => {
  const common = {
    horizon: '1H' as const, eventAt, referencePrice: 100, referenceSpyPrice: 500,
    now: new Date('2026-08-20T15:00:00.000Z'),
  }
  assert.equal(resolveOpportunityOutcome({
    ...common,
    candidateBars: [bar('2026-08-20T15:05:00.000Z', 104)],
    spyBars: [bar('2026-08-20T15:05:00.000Z', 502)],
  }), null)
  assert.equal(resolveOpportunityOutcome({
    ...common,
    candidateBars: [bar('2026-08-20T14:30:00.000Z', 104)],
    spyBars: [],
  }), null)
  assert.equal(resolveOpportunityOutcome({
    ...common,
    referencePrice: null,
    candidateBars: [bar('2026-08-20T14:30:00.000Z', 104)],
    spyBars: [bar('2026-08-20T14:30:00.000Z', 502)],
  }), null)

  assert.equal(resolveOpportunityOutcome({
    ...common,
    eventAt: '2026-08-20T14:00:00.000Z',
    now: new Date('2026-08-20T15:00:01.000Z'),
    candidateBars: [bar('2026-08-20T15:00:00.000Z', 104)],
    spyBars: [bar('2026-08-20T15:00:00.000Z', 502)],
  }), null)
})

test('counts OPEN trading sessions across weekends for 1D and after-hours CLOSE', () => {
  const mondayBars = [bar('2026-08-24T19:55:00.000Z', 104)]
  const mondaySpy = [bar('2026-08-24T19:55:00.000Z', 502)]
  const nextDay = resolveOpportunityOutcome({
    horizon: '1D', eventAt: '2026-08-21T12:00:00.000Z', referencePrice: 100, referenceSpyPrice: 500,
    now: new Date('2026-08-24T20:01:00.000Z'), candidateBars: mondayBars, spyBars: mondaySpy,
  })
  assert.equal(nextDay?.targetDataAt, '2026-08-24T19:55:00.000Z')
  const afterHoursClose = resolveOpportunityOutcome({
    horizon: 'CLOSE', eventAt: '2026-08-21T21:00:00.000Z', referencePrice: 100, referenceSpyPrice: 500,
    now: new Date('2026-08-24T20:01:00.000Z'), candidateBars: mondayBars, spyBars: mondaySpy,
  })
  assert.equal(afterHoursClose?.targetDataAt, '2026-08-24T19:55:00.000Z')
})
