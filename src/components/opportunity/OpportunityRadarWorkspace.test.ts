import assert from 'node:assert/strict'
import test from 'node:test'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'

import { OpportunityRadarWorkspace } from './OpportunityRadarWorkspace.tsx'

const render = (overrides = {}) => renderToStaticMarkup(createElement(OpportunityRadarWorkspace, {
  latestSessionDate: '2026-09-11', ruleVersion: 'rank-v1',
  forwardSamples: 0, forwardSampleThreshold: 100, ...overrides,
}))

test('规则版本与 UNVALIDATED 在首屏常驻，不是脚注', () => {
  const markup = render()
  assert.match(markup, /rank-v1 · UNVALIDATED/)
  assert.match(markup, /不表示这些股票会涨/)
  assert.match(markup, /前向样本 0\/100/)
})

test('明写固定规则、无人工挑选——这是筛选器唯一能声称的东西', () => {
  assert.match(render(), /固定规则自动排序，无人工挑选/)
})

test('行情时间与延迟可见，不让人以为是实时', () => {
  const markup = render()
  assert.match(markup, /行情截至 2026-09-11 收盘/)
  assert.match(markup, /延迟约 15 分钟/)
})

test('已停掉的两条线不出现在页面上', () => {
  const markup = render()
  assert.doesNotMatch(markup, /SEC|临床|Shadow 复核|能力覆盖|趋势形成中/,
    '停掉的 detector 留在页面上会被当成还在产出')
})
