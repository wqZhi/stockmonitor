import assert from 'node:assert/strict'
import test from 'node:test'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'

import { buildDipReport, LOOKBACK_SESSIONS } from '../../../server/dip/dip-plan.ts'
import { DipView, verdict } from './DipWorkspace.tsx'

function bars(prices: readonly number[]) {
  return prices.map((close, index) => ({ timestamp: new Date(Date.UTC(2020, 0, 1) + index * 86_400_000).toISOString(), close }))
}

const flat = Array.from({ length: LOOKBACK_SESSIONS + 60 }, () => 100)

test('verdict is computed from the backtest, so a losing strategy is never shown as a winner', () => {
  // 一路上涨、从不回撤：储备一直闲置，这正是加码跑输定投的典型情形。
  const steadyRise = bars(Array.from({ length: LOOKBACK_SESSIONS + 120 }, (_, index) => 100 + index))
  const report = buildDipReport({ SPY: steadyRise, QQQ: steadyRise, SMH: steadyRise })
  assert.ok(report.symbols.every((item) => item.backtest.edgePct < 0))
  assert.match(verdict(report.symbols), /三只全部跑输纯定投/)
})

test('today card says ADD only on the crossing day', () => {
  const report = buildDipReport({ SPY: bars([...flat, 89]), QQQ: bars(flat), SMH: bars(flat) })
  const html = renderToStaticMarkup(createElement(DipView, { report }))
  assert.match(html, /加仓 · 第 1 档/)
  assert.match(html, /动用加仓储备的 33%/)
  assert.equal(html.match(/正常定投<\/h2>/g)?.length, 2)
})

test('long-history row and verdict appear when FRED data is present, and its absence is stated', () => {
  const rising = bars(Array.from({ length: LOOKBACK_SESSIONS + 120 }, (_, index) => 100 + index))
  const ndx = Array.from({ length: LOOKBACK_SESSIONS + 120 }, (_, index) => ({ date: new Date(Date.UTC(1990, 0, 1) + index * 86_400_000).toISOString().slice(0, 10), value: 100 + index }))
  const withLong = buildDipReport({ SPY: rising, QQQ: rising, SMH: rising }, { ndx, cashRates: [{ date: '1980-01-01', value: 3 }] })
  const html = renderToStaticMarkup(createElement(DipView, { report: withLong }))
  assert.match(html, /<th scope="row">NDX<\/th>/)
  assert.match(html, /纳斯达克 100 长历史 1990–1991（含 2000、2008）同样跑输/)
  assert.match(html, /DTB3/)

  const without = buildDipReport({ SPY: rising, QQQ: rising, SMH: rising }, { longHistoryError: 'FRED 超时' })
  const degraded = renderToStaticMarkup(createElement(DipView, { report: without }))
  assert.match(degraded, /长历史回测不可用：FRED 超时/)
  assert.match(degraded, /按 0 利息计/)
})
