import assert from 'node:assert/strict'
import test from 'node:test'

import type { BarsBySymbol, MarketBar } from '../providers/types.ts'
import { isNyseTradingDay } from '../market/nyse-calendar.ts'
import { replayNaiveBaselineHistory } from './validation-replay.ts'

test('replays false-to-true baseline episodes without repeating persistent true sessions', () => {
  const dates = sessions(130)
  const input = history(dates)
  const result = replayNaiveBaselineHistory({ bars: input, from: dates[64]!, to: dates[129]! })

  assert.equal(result.completeSpySessions, 66)
  assert.equal(result.episodes.length, 4)
  assert.deepEqual(result.episodes.map(({ baseline, openedSessionDate, closedSessionDate }) => ({
    baseline, openedSessionDate, closedSessionDate,
  })), [
    { baseline: 'CLOSE_ABOVE_SMA20', openedSessionDate: dates[64], closedSessionDate: dates[66] },
    { baseline: 'POSITIVE_RS20_VS_SPY', openedSessionDate: dates[64], closedSessionDate: dates[66] },
    { baseline: 'CLOSE_ABOVE_SMA20', openedSessionDate: dates[67], closedSessionDate: undefined },
    { baseline: 'POSITIVE_RS20_VS_SPY', openedSessionDate: dates[67], closedSessionDate: undefined },
  ])
  for (const episode of result.episodes) {
    assert.match(episode.episodeId, /^[a-f0-9]{64}$/)
    assert.match(episode.snapshotHash, /^[a-f0-9]{64}$/)
    assert.equal(episode.symbol, 'NVDA')
    assert.deepEqual(episode.outcomes.map(({ horizon, status }) => ({ horizon, status })), [
      { horizon: '5D', status: 'RESOLVED' },
      { horizon: '20D', status: 'RESOLVED' },
      { horizon: '60D', status: 'RESOLVED' },
    ])
  }
})

test('warms state before from and records only episodes opened inside the requested range', () => {
  const dates = sessions(80)
  const result = replayNaiveBaselineHistory({ bars: history(dates), from: dates[65]!, to: dates[79]! })

  assert.equal(result.completeSpySessions, 15)
  assert.deepEqual(result.episodes.map(({ baseline, openedSessionDate }) => ({ baseline, openedSessionDate })), [
    { baseline: 'CLOSE_ABOVE_SMA20', openedSessionDate: dates[67] },
    { baseline: 'POSITIVE_RS20_VS_SPY', openedSessionDate: dates[67] },
  ])
})

test('future poison, input ordering and bars after to cannot change a replay prefix', () => {
  const dates = sessions(105)
  const cutoff = dates[90]!
  const cleanBars = history(dates.slice(0, 91))
  const allBars = history(dates)
  const poisoned: BarsBySymbol = {
    ...allBars,
    NVDA: allBars.NVDA!.map((item, index) => index > 90 ? bar(item.timestamp.slice(0, 10), index % 2 ? 1 : 1_000_000) : item),
    SPY: allBars.SPY!.map((item, index) => index > 90 ? bar(item.timestamp.slice(0, 10), index % 2 ? 1_000_000 : 1) : item),
  }
  const expected = replayNaiveBaselineHistory({ bars: cleanBars, from: dates[64]!, to: cutoff })
  const actual = replayNaiveBaselineHistory({
    bars: Object.fromEntries(Object.entries(poisoned).map(([symbol, series]) => [symbol, [...series].reverse()])),
    from: dates[64]!,
    to: cutoff,
  })

  assert.deepEqual(actual, expected)
})

test('does not mutate inputs, returns deeply frozen deterministic output, and validates range', () => {
  const dates = sessions(80)
  const bars = history(dates)
  const before = structuredClone(bars)
  const result = replayNaiveBaselineHistory({ bars, from: dates[64]!, to: dates[79]! })
  const again = replayNaiveBaselineHistory({ bars, from: dates[64]!, to: dates[79]! })

  assert.deepEqual(bars, before)
  assert.deepEqual(again, result)
  assert.ok(Object.isFrozen(result))
  assert.ok(Object.isFrozen(result.episodes))
  assert.ok(result.episodes.every((episode) => Object.isFrozen(episode)
    && Object.isFrozen(episode.outcomes)
    && episode.outcomes.every(Object.isFrozen)))
  assert.throws(() => replayNaiveBaselineHistory({ bars, from: 'bad', to: dates[79]! }), /from/)
  assert.throws(() => replayNaiveBaselineHistory({ bars, from: dates[79]!, to: dates[64]! }), /ascending/)
})

function history(dates: readonly string[]): BarsBySymbol {
  return {
    SPY: dates.map((date, index) => bar(date, 100 + index * 0.1)),
    NVDA: dates.map((date, index) => bar(date, candidateClose(index))),
  }
}

function candidateClose(index: number): number {
  if (index === 66) return 1
  if (index >= 67) return 300 + index
  return 100 + index
}

function sessions(count: number): readonly string[] {
  const dates: string[] = []
  const cursor = new Date('2026-01-02T00:00:00.000Z')
  while (dates.length < count) {
    const date = cursor.toISOString().slice(0, 10)
    if (isNyseTradingDay(date)) dates.push(date)
    cursor.setUTCDate(cursor.getUTCDate() + 1)
  }
  return dates
}

function bar(date: string, close: number): MarketBar {
  return { timestamp: `${date}T21:00:00.000Z`, open: close, high: close, low: close, close, volume: 1_000 }
}
