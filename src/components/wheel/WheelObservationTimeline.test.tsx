import assert from 'node:assert/strict'
import test from 'node:test'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'

import type { WheelLegObservation } from '../../api/wheel.ts'
import { WheelObservationTimeline } from './WheelObservationTimeline.tsx'

function observation(index: number): WheelLegObservation {
  return {
    id: `observation-${index}`, legId: 'leg-1', observedAt: `2026-08-${String(19 - index).padStart(2, '0')}T14:01:00.000Z`,
    ruleVersion: 'wheel-paper-v1', snapshotSha256: String(index).padStart(64, '0'),
    marketDataAt: `2026-08-${String(19 - index).padStart(2, '0')}T14:00:00.000Z`, underlyingPriceCents: 43_750 - index * 10,
    underlyingSource: 'MANUAL', disciplineStatus: index === 0 ? 'REVIEW_NEEDED' : 'ON_PLAN',
    note: index === 0 ? '<script>不是 HTML</script>' : `观察 ${index}`,
    metrics: {
      optionUnrealizedPnlCents: null, stockUnrealizedPnlCents: null, combinedUnrealizedPnlCents: null,
      targetProgressBps: null, profitTargetReached: null, strikeDistanceBps: 100,
    },
    flags: [],
  }
}

test('timeline shows only the latest seven observations and treats notes as plain text', () => {
  const html = renderToStaticMarkup(createElement(WheelObservationTimeline, {
    observations: Array.from({ length: 9 }, (_, index) => observation(index)),
  }))

  assert.match(html, /最近 7 条观察/)
  assert.equal((html.match(/data-wheel-observation=/g) ?? []).length, 7)
  assert.match(html, /&lt;script&gt;不是 HTML&lt;\/script&gt;/)
  assert.doesNotMatch(html, /<script>/)
  assert.doesNotMatch(html, /观察 7|观察 8/)
})

test('timeline has an honest empty history state', () => {
  const html = renderToStaticMarkup(createElement(WheelObservationTimeline, { observations: [] }))
  assert.match(html, /暂无观察历史/)
})
