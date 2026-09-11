import assert from 'node:assert/strict'
import test from 'node:test'

import type { MarketBar } from '../providers/types.ts'
import { isNyseTradingDay } from '../market/nyse-calendar.ts'
import { resolveTrendOutcomes } from './outcomes.ts'

function bar(date: string, close: number): MarketBar {
  return { timestamp: `${date}T20:00:00.000Z`, open: close, high: close, low: close, close, volume: 1_000 }
}

function sessions(count: number, start = '2026-01-02'): readonly string[] {
  const dates: string[] = []
  const cursor = new Date(`${start}T00:00:00.000Z`)
  while (dates.length < count) {
    const date = cursor.toISOString().slice(0, 10)
    if (isNyseTradingDay(date)) dates.push(date)
    cursor.setUTCDate(cursor.getUTCDate() + 1)
  }
  return dates
}

test('resolves close-to-close stock, SPY, and excess returns on exact 5/20/60 SPY sessions', () => {
  const dates = sessions(61)
  const stock = dates.map((date, index) => bar(date, 100 + index))
  const spy = dates.map((date, index) => bar(date, 200 + index))

  const outcomes = resolveTrendOutcomes({
    openedSessionDate: dates[0]!, stockBars: stock, spyBars: spy, asOfDate: dates[60]!,
  })

  assert.deepEqual(outcomes.map((item) => item.horizon), ['5D', '20D', '60D'])
  assert.deepEqual(outcomes.map((item) => item.targetSessionDate), [dates[5], dates[20], dates[60]])
  assert.deepEqual(outcomes.map((item) => item.status), ['RESOLVED', 'RESOLVED', 'RESOLVED'])
  assert.equal(outcomes[0]!.stockReturnPct, 5)
  assert.equal(outcomes[0]!.spyReturnPct, 2.5)
  assert.equal(outcomes[0]!.excessReturnPct, 2.5)
  assert.equal(outcomes[1]!.stockReturnPct, 20)
  assert.equal(outcomes[1]!.spyReturnPct, 10)
  assert.equal(outcomes[2]!.stockReturnPct, 60)
  assert.equal(outcomes[2]!.spyReturnPct, 30)
})

test('leaves immature and exact-target-missing outcomes pending without substituting a nearby stock date', () => {
  const dates = sessions(61)
  const stock = dates.filter((_, index) => index !== 5).map((date, index) => bar(date, 100 + index))
  const spy = dates.map((date, index) => bar(date, 200 + index))

  const outcomes = resolveTrendOutcomes({
    openedSessionDate: dates[0]!, stockBars: stock, spyBars: spy, asOfDate: dates[20]!,
  })

  assert.deepEqual(outcomes[0], {
    horizon: '5D', status: 'PENDING', targetSessionDate: dates[5],
    stockReturnPct: null, spyReturnPct: null, excessReturnPct: null,
  })
  assert.equal(outcomes[1]!.status, 'RESOLVED')
  assert.deepEqual(outcomes[2], {
    horizon: '60D', status: 'PENDING', targetSessionDate: null,
    stockReturnPct: null, spyReturnPct: null, excessReturnPct: null,
  })
})

test('requires both opening-session closes and does not infer them from adjacent dates', () => {
  const dates = sessions(21)
  const outcomes = resolveTrendOutcomes({
    openedSessionDate: dates[0]!,
    stockBars: dates.slice(1).map((date, index) => bar(date, 101 + index)),
    spyBars: dates.map((date, index) => bar(date, 200 + index)),
    asOfDate: dates[20]!,
  })
  assert.ok(outcomes.every((item) => item.status === 'PENDING'))
})

test('as-of cutoff blocks future poison before validation and session counting', () => {
  const dates = sessions(61)
  const asOfDate = dates[20]!
  const clean = resolveTrendOutcomes({
    openedSessionDate: dates[0]!,
    stockBars: dates.slice(0, 21).map((date, index) => bar(date, 100 + index)),
    spyBars: dates.slice(0, 21).map((date, index) => bar(date, 200 + index)),
    asOfDate,
  })
  const poisoned = resolveTrendOutcomes({
    openedSessionDate: dates[0]!,
    stockBars: [...dates.map((date, index) => bar(date, 100 + index)), bar('2099-01-01', Number.NaN)],
    spyBars: [...dates.map((date, index) => bar(date, 200 + index)), bar('2099-01-01', -1)],
    asOfDate,
  })
  assert.deepEqual(poisoned, clean)
  assert.equal(poisoned[2]!.status, 'PENDING')
})

test('weekend bars never count as forward SPY sessions', () => {
  const dates = sessions(6, '2026-01-02')
  const weekend = ['2026-01-03', '2026-01-04']
  const stockBars = [...dates, ...weekend].map((date, index) => bar(date, 100 + index))
  const spyBars = [...dates, ...weekend].map((date, index) => bar(date, 200 + index))

  const outcomes = resolveTrendOutcomes({
    openedSessionDate: dates[0]!, stockBars, spyBars, asOfDate: dates[5]!,
  })

  assert.equal(outcomes[0]?.status, 'RESOLVED')
  assert.equal(outcomes[0]?.targetSessionDate, dates[5])
})

test('historical SPY sessions before the live calendar coverage remain usable for validation', () => {
  const dates: string[] = []
  const cursor = new Date('2023-01-03T00:00:00.000Z')
  while (dates.length < 61) {
    if (cursor.getUTCDay() !== 0 && cursor.getUTCDay() !== 6) dates.push(cursor.toISOString().slice(0, 10))
    cursor.setUTCDate(cursor.getUTCDate() + 1)
  }
  const outcomes = resolveTrendOutcomes({
    openedSessionDate: dates[0]!,
    stockBars: dates.map((date, index) => bar(date, 100 + index)),
    spyBars: dates.map((date, index) => bar(date, 200 + index)),
    asOfDate: dates[60]!,
  })
  assert.equal(outcomes[2]?.status, 'RESOLVED')
})

test('unordered exact duplicates are deterministic and inputs remain unchanged', () => {
  const dates = sessions(21)
  const stock = dates.map((date, index) => bar(date, 100 + index)).reverse()
  const spy = dates.flatMap((date, index) => [bar(date, 200 + index), bar(date, 200 + index)]).reverse()
  const stockBefore = structuredClone(stock)
  const spyBefore = structuredClone(spy)

  const first = resolveTrendOutcomes({ openedSessionDate: dates[0]!, stockBars: stock, spyBars: spy, asOfDate: dates[20]! })
  const second = resolveTrendOutcomes({ openedSessionDate: dates[0]!, stockBars: [...stock].reverse(), spyBars: [...spy].reverse(), asOfDate: dates[20]! })

  assert.deepEqual(first, second)
  assert.deepEqual(stock, stockBefore)
  assert.deepEqual(spy, spyBefore)
  assert.ok(Object.isFrozen(first))
  assert.ok(first.every(Object.isFrozen))
})

test('rejects invalid in-cutoff prices and conflicting duplicate session closes', () => {
  const dates = sessions(6)
  const valid = dates.map((date, index) => bar(date, 100 + index))
  assert.throws(() => resolveTrendOutcomes({
    openedSessionDate: dates[0]!, stockBars: [bar(dates[0]!, 0), ...valid.slice(1)],
    spyBars: valid, asOfDate: dates[5]!,
  }), /stockBars.*positive finite close/)
  assert.throws(() => resolveTrendOutcomes({
    openedSessionDate: dates[0]!, stockBars: valid,
    spyBars: [...valid, bar(dates[5]!, 999)], asOfDate: dates[5]!,
  }), /spyBars.*conflicting closes/)
})

test('rejects malformed episode and cutoff dates', () => {
  assert.throws(() => resolveTrendOutcomes({ openedSessionDate: 'bad', stockBars: [], spyBars: [], asOfDate: '2026-01-01' }), /openedSessionDate/)
  assert.throws(() => resolveTrendOutcomes({ openedSessionDate: '2026-01-01', stockBars: [], spyBars: [], asOfDate: 'bad' }), /asOfDate/)
})
