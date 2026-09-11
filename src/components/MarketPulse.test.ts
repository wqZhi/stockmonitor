import assert from 'node:assert/strict'
import test from 'node:test'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'

import type { PulseMetric } from '../data/dashboard.ts'
import { MarketPulse } from './MarketPulse.tsx'

test('market pulse distinguishes an unavailable volatility index from its realized-volatility proxy', () => {
  const metrics: readonly PulseMetric[] = [{
    label: 'VXN', value: '不可用', change: '代理 QQQ 实现波动率 17.93%',
    movement: 'neutral', frequency: 'EOD', context: '规则使用代理，不等同于波动率指数',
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
    movement: 'neutral', frequency: 'CONTEXT', context: '尚无已验证的 live 数据源',
  }]
  const html = renderToStaticMarkup(createElement(MarketPulse, { metrics }))

  assert.match(html, /Fear &amp; Greed/)
  assert.match(html, /未接入/)
  assert.match(html, /不参与投票/)
  assert.doesNotMatch(html, />37</)
})
