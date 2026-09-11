import assert from 'node:assert/strict'
import test from 'node:test'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'

import type { WheelLegObservation } from '../../api/wheel.ts'
import { WheelObservationSummary } from './WheelObservationSummary.tsx'

const observation: WheelLegObservation = {
  id: 'observation-1', legId: 'leg-1', observedAt: '2026-08-19T14:01:00.000Z',
  ruleVersion: 'wheel-paper-v1', snapshotSha256: 'a'.repeat(64),
  marketDataAt: '2026-08-19T14:00:00.000Z', underlyingPriceCents: 43_750,
  optionMarkPriceCents: 125, dteRemaining: 34, estimatedCloseFeesCents: 4,
  underlyingSource: 'MANUAL', disciplineStatus: 'ON_PLAN', note: '按计划观察',
  metrics: {
    optionUnrealizedPnlCents: 12_446, stockUnrealizedPnlCents: null,
    combinedUnrealizedPnlCents: 12_446, targetProgressBps: 5_000,
    profitTargetReached: true, strikeDistanceBps: 174,
  },
  flags: [{ code: 'PROFIT_TARGET_REACHED', severity: 'INFO', label: '观察目标已到达', detail: '仅作本地观察。' }],
}

test('observation summary has an honest empty state', () => {
  const html = renderToStaticMarkup(createElement(WheelObservationSummary, {}))
  assert.match(html, /还没有本地观察记录/)
})

test('observation summary renders the latest estimates with explicit non-trading language', () => {
  const html = renderToStaticMarkup(createElement(WheelObservationSummary, { observation }))

  assert.match(html, /最新观察/)
  assert.match(html, /\$124\.46/)
  assert.match(html, /50\.00%/)
  assert.match(html, /观察目标已到达/)
  assert.match(html, /本地估算/)
  assert.doesNotMatch(html, /下单/)
})

test('observation summary does not fabricate zero dollars for unknown estimates', () => {
  const html = renderToStaticMarkup(createElement(WheelObservationSummary, {
    observation: {
      ...observation,
      optionMarkPriceCents: undefined,
      metrics: { ...observation.metrics, optionUnrealizedPnlCents: null, combinedUnrealizedPnlCents: null, targetProgressBps: null, profitTargetReached: null },
    },
  }))

  assert.match(html, /暂不可估算/)
  assert.doesNotMatch(html, /\$0\.00/)
})
