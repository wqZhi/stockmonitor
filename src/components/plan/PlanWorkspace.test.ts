import assert from 'node:assert/strict'
import test from 'node:test'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'

import type { PlanReport } from '../../../server/plan/plan-service.ts'
import { Drawdowns, MixExplorer, ThisMonth } from './PlanWorkspace.tsx'

const months = (count: number, ret: number) => Array.from({ length: count }, (_, index) => ({ month: `${2016 + Math.floor(index / 12)}-${String((index % 12) + 1).padStart(2, '0')}`, ret }))
const history = [10, 20, 30, 40].map((thresholdPct) => ({
  thresholdPct, episodes: 3,
  horizons: [{ label: '1 年后', samples: 3, meanPct: 12, worstPct: -8, positiveShare: 0.67 }, { label: '3 年后', samples: 0, meanPct: null, worstPct: null, positiveShare: null }],
}))
const base: PlanReport = {
  currentMonth: '2026-10', plan: null, log: [], streak: 0,
  recent: { SPY: months(120, 0.01), QQQ: months(120, 0.012), SMH: months(120, 0.02) },
  long: { SPY: months(480, 0.008), QQQ: months(480, 0.01) },
  drawdowns: [
    { symbol: 'SPY', current: { asOf: '2026-10-14', close: 760, high: 779, highDate: '2026-10-01', pct: -2.4 }, history, historySource: '美国全市场' },
    { symbol: 'QQQ', current: { asOf: '2026-10-14', close: 680, high: 760, highDate: '2026-09-01', pct: -10.5 }, history, historySource: '纳斯达克 100' },
    { symbol: 'SMH', current: { asOf: '2026-10-14', close: 560, high: 668, highDate: '2026-07-01', pct: -16.2 }, history, historySource: 'SMH 自身' },
  ],
  warnings: [],
}
const plan = { id: 1, monthlyAmount: 1_500, weights: { SPY: 60, QQQ: 30, SMH: 10 }, createdAt: '2026-10-01T00:00:00Z' }

test('without a plan, this month asks for a configuration instead of inventing amounts', () => {
  const html = renderToStaticMarkup(createElement(ThisMonth, { report: base, onLog: () => undefined, busy: false }))
  assert.match(html, /还没有定投配置/)
  assert.doesNotMatch(html, /本月已经投了，记一笔/)
})

test('with a plan, this month splits the amount and offers one log action until recorded', () => {
  const open = renderToStaticMarkup(createElement(ThisMonth, { report: { ...base, plan }, onLog: () => undefined, busy: false }))
  assert.match(open, /\$900/)
  assert.match(open, /\$450/)
  assert.match(open, /\$150/)
  assert.match(open, /记一笔/)
  const done = renderToStaticMarkup(createElement(ThisMonth, {
    report: { ...base, plan, streak: 4, log: [{ month: '2026-10', planId: 1, amounts: { SPY: 900, QQQ: 450, SMH: 150 }, recordedAt: '2026-10-14T15:00:00Z' }] },
    onLog: () => undefined, busy: false,
  }))
  assert.match(done, /本月已记录/)
  assert.match(done, /连续按时 <strong>4<\/strong> 个月/)
  assert.doesNotMatch(done, /本月已经投了，记一笔/)
})

test('a deep drawdown says keep investing and highlights the depth already reached', () => {
  const html = renderToStaticMarkup(createElement(Drawdowns, { report: base }))
  assert.match(html, /照常投，不要停，也不要卖/)
  assert.equal((html.match(/class="plan-reached"/g) ?? []).length, 2, 'QQQ and SMH reached −10%; SPY did not')
  assert.match(html, /—/, 'unreached three-year horizon shows a dash, not 0%')
})

test('mix explorer says plainly when SMH has no long history instead of substituting a proxy', () => {
  const html = renderToStaticMarkup(createElement(MixExplorer, { report: { ...base, plan }, onSave: () => undefined, busy: false }))
  assert.match(html, /SMH 没有 1986 年起的免费数据/)
  assert.match(html, /不替你做决定/)
})

test('with a plan, the drawdown message only looks at what the user actually holds', () => {
  const spyOnly = { ...plan, weights: { SPY: 100, QQQ: 0, SMH: 0 } }
  const html = renderToStaticMarkup(createElement(Drawdowns, { report: { ...base, plan: spyOnly } }))
  assert.match(html, /离高点不远/)
})
