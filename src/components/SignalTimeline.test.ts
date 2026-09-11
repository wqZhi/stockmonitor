import assert from 'node:assert/strict'
import test from 'node:test'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'

import type { SignalLogEntry } from '../../server/db/signal-log.ts'
import { filterSignalEntries, SignalTimeline } from './SignalTimeline.tsx'

function entry(id: number, asset: SignalLogEntry['asset'], stage: SignalLogEntry['stage'] = 'WATCH'): SignalLogEntry {
  return {
    id, asset, stage,
    loggedAt: `2026-08-03T${String(10 + id).padStart(2, '0')}:00:00.000Z`,
    marketDataAt: `2026-08-03T${String(10 + id).padStart(2, '0')}:00:00.000Z`,
    marketSession: '交易中', direction: 'BUY', buyEvidence: 2, sellEvidence: 0,
    price: 100 + id, ruleVersion: `rules-${id}`,
    outcomes: { '1d': { horizon: '1d' }, '3d': { horizon: '3d' }, '5d': { horizon: '5d' } },
  }
}

test('a successful empty signal history renders an honest empty state, never demo transitions', () => {
  const html = renderToStaticMarkup(createElement(SignalTimeline, { entries: [] }))

  assert.match(html, /尚无真实信号状态切换/)
  assert.doesNotMatch(html, /演示数据|v0\.1-demo|09:42 ET/)
})

test('timeline filtering preserves source order and can isolate an asset and stage', () => {
  const entries = [entry(3, 'SMH', 'CONFIRMED'), entry(2, 'QQQ', 'SETUP'), entry(1, 'QQQ', 'WATCH')]

  assert.deepEqual(filterSignalEntries(entries, { asset: 'ALL', stage: 'ALL' }), entries)
  assert.deepEqual(filterSignalEntries(entries, { asset: 'QQQ', stage: 'ALL' }).map(({ id }) => id), [2, 1])
  assert.deepEqual(filterSignalEntries(entries, { asset: 'ALL', stage: 'CONFIRMED' }).map(({ id }) => id), [3])
  assert.deepEqual(filterSignalEntries(entries, { asset: 'SPY', stage: 'ALL' }), [])
})

test('timeline renders accessible filters and keeps the complete history visible by default', () => {
  const entries = [entry(3, 'SMH'), entry(2, 'QQQ'), entry(1, 'SPY')]
  const html = renderToStaticMarkup(createElement(SignalTimeline, { entries }))

  assert.match(html, /aria-label="筛选信号时间线"/)
  assert.match(html, /aria-pressed="true">全部<\/button>/)
  assert.match(html, /rules-1/)
  assert.match(html, /rules-2/)
  assert.match(html, /rules-3/)
})

test('timeline does not call a truncated history boundary the first persisted record', () => {
  const html = renderToStaticMarkup(createElement(SignalTimeline, { entries: [entry(3, 'SMH')] }))

  assert.match(html, /前态未载入/)
  assert.doesNotMatch(html, /首次记录/)
})
