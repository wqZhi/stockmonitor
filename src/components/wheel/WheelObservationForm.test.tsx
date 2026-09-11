import assert from 'node:assert/strict'
import test from 'node:test'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'

import { WheelObservationForm, buildWheelObservationRequest } from './WheelObservationForm.tsx'

test('observation draft conversion preserves optional unknowns instead of inventing values', () => {
  const request = buildWheelObservationRequest({
    underlying: '437.50', optionMark: '', dte: '', discipline: 'ON_PLAN', note: '  今天按计划  ',
  }, 'MANUAL', new Date('2026-08-19T14:00:00.000Z'))

  assert.deepEqual(request, {
    marketDataAt: '2026-08-19T14:00:00.000Z', underlyingPriceCents: 43_750,
    underlyingSource: 'MANUAL', disciplineStatus: 'ON_PLAN', note: '今天按计划',
  })
  assert.throws(() => buildWheelObservationRequest({
    underlying: '', optionMark: '', dte: '', discipline: 'ON_PLAN', note: '',
  }, 'MANUAL', new Date()), /有效的标的现价/)
})

test('observation form keeps the daily local check-in light and never presents an order action', () => {
  const html = renderToStaticMarkup(createElement(WheelObservationForm, {
    legId: 'leg-1', defaultUnderlyingPriceCents: 43_750,
    onSubmit: async () => undefined,
  }))

  assert.match(html, /记录观察/)
  assert.match(html, /本地观察与估算/)
  assert.match(html, /id="wheel-observation-underlying-leg-1"[^>]*value="437\.50"/)
  assert.match(html, /期权标记价（可选）/)
  assert.match(html, /剩余 DTE（可选）/)
  assert.match(html, /计划纪律/)
  assert.match(html, /观察备注/)
  assert.match(html, /value="ON_PLAN"/)
  assert.match(html, /value="DEVIATED"/)
  assert.match(html, /value="REVIEW_NEEDED"/)
  assert.doesNotMatch(html, /下单|买入|卖出|执行订单/)
})

test('observation form exposes an accessible error and disables repeat submission', () => {
  const html = renderToStaticMarkup(createElement(WheelObservationForm, {
    legId: 'leg-1', submitting: true, error: '观察记录失败',
    onSubmit: async () => undefined,
  }))

  assert.match(html, /role="alert"/)
  assert.match(html, /观察记录失败/)
  assert.match(html, /type="submit"[^>]*disabled/)
})
