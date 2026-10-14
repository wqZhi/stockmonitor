import assert from 'node:assert/strict'
import test from 'node:test'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'

import { OpportunityRadarWorkspace } from './OpportunityRadarWorkspace.tsx'

const render = (overrides = {}) => renderToStaticMarkup(createElement(OpportunityRadarWorkspace, {
  ruleVersion: 'rank-v1', openCommitments: 1, needsAttention: 0, scorecard: null, ...overrides,
}))

test('规则状态常驻——这是页面上唯一一处总体免责，不再重复六遍', () => {
  const markup = render()
  assert.match(markup, /rank-v1 · UNVALIDATED/)
  assert.match(markup, /固定规则自动排序，无人工挑选/)
  assert.match(markup, /不表示这些股票会涨/)
})

test('只留筛选 chip 里没有的两个计数——新入榜与排名上升本就是可点的 chip', () => {
  const markup = render()
  assert.match(markup, /持仓中/)
  assert.match(markup, /需要处理/)
  assert.doesNotMatch(markup, /新入榜|排名上升|跟踪胜率/,
    '与筛选 chip 或成绩单重复的计数不该在这里再说一遍')
})

test('不再重复导航与标题栏已有的信息', () => {
  const markup = render()
  assert.doesNotMatch(markup, /收盘后更新|不挑选、不解读/,
    '更新节奏在标题栏，页面名在导航高亮里')
})

test('需要处理为 0 时不加高亮类，大于 0 时加', () => {
  assert.doesNotMatch(render(), /is-attention/)
  assert.match(render({ needsAttention: 2 }), /is-attention/)
})
