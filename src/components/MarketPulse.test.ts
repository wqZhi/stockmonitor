import assert from 'node:assert/strict'
import test from 'node:test'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'

import type { PulseMetric } from '../data/dashboard.ts'
import { MarketPulse } from './MarketPulse.tsx'

test('market pulse distinguishes an unavailable volatility index from its realized-volatility proxy', () => {
  const metrics: readonly PulseMetric[] = [{
    label: 'VXN', value: '不可用', change: '代理 QQQ 实现波动率 17.93%',
    movement: 'neutral', frequency: 'EOD', role: 'RISK', context: '规则使用代理，不等同于波动率指数',
  }]
  const html = renderToStaticMarkup(createElement(MarketPulse, { metrics }))

  assert.match(html, /VXN/)
  assert.match(html, /不可用/)
  assert.match(html, /代理 QQQ 实现波动率 17\.93%/)
  assert.match(html, /不等同于波动率指数/)
})

test('market pulse presents Fear & Greed as unconnected non-voting context without a fake score', () => {
  const metrics: readonly PulseMetric[] = [{
    label: 'Fear & Greed', value: '未接入', change: '仅作背景 · 不参与投票',
    movement: 'neutral', frequency: 'CONTEXT', role: 'RISK', context: '尚无已验证的 live 数据源',
  }]
  const html = renderToStaticMarkup(createElement(MarketPulse, { metrics }))

  assert.match(html, /Fear &amp; Greed/)
  assert.match(html, /未接入/)
  assert.match(html, /不参与投票/)
  assert.doesNotMatch(html, />37</)
})

test('the band groups readings by whether they can move a vote, and only that group says so', () => {
  const metrics: readonly PulseMetric[] = [
    { label: 'IWM / SPY', value: '0.393', change: '+0.17%', movement: 'up', frequency: 'DELAYED', role: 'DIRECTION' },
    { label: 'VIX', value: '18.26', change: '−11.62%', movement: 'down', frequency: 'EOD', role: 'RISK' },
    { label: 'US10Y', value: '4.659%', change: '−0.30%', movement: 'down', frequency: 'EOD', role: 'MACRO' },
  ]
  const html = renderToStaticMarkup(createElement(MarketPulse, { metrics }))

  assert.match(html, /方向 \/ 风险资产[\s\S]*风险背景[\s\S]*宏观背景/)
  // Nothing but the first group may claim it feeds a vote.
  assert.equal((html.match(/进入宽度与跨资产投票/g) ?? []).length, 1)
  assert.equal((html.match(/不参与投票/g) ?? []).length, 2)
})

test('a group with no readings leaves no empty heading behind', () => {
  const metrics: readonly PulseMetric[] = [
    { label: 'VIX', value: '18.26', change: '−11.62%', movement: 'down', frequency: 'EOD', role: 'RISK' },
  ]
  const html = renderToStaticMarkup(createElement(MarketPulse, { metrics }))

  assert.equal((html.match(/<h3>/g) ?? []).length, 1)
  assert.doesNotMatch(html, /<h3>方向/)
  assert.doesNotMatch(html, /<h3>宏观背景/)
})
