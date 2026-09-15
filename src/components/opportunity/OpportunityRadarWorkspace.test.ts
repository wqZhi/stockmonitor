import assert from 'node:assert/strict'
import test from 'node:test'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'

import { OpportunityRadarWorkspace } from './OpportunityRadarWorkspace.tsx'

const render = (overrides = {}) => renderToStaticMarkup(createElement(OpportunityRadarWorkspace, {
  latestSessionDate: '2026-09-11', ruleVersion: 'rank-v1', rankingSessions: 3,
  newEntries: 5, risingRanks: 12, openCommitments: 1, needsAttention: 0,
  scorecard: null, ...overrides,
}))

test('规则版本与 UNVALIDATED 在首屏常驻，不是脚注', () => {
  const markup = render()
  assert.match(markup, /rank-v1 · UNVALIDATED/)
  assert.match(markup, /不表示这些股票会涨/)
})

test('KPI 全是发生过的事，胜率位置在零样本时说「尚无已结算结果」', () => {
  const markup = render()
  assert.match(markup, /新入榜/)
  assert.match(markup, />5</)
  assert.match(markup, /排名上升/)
  assert.match(markup, />12</)
  assert.match(markup, /跟踪胜率/)
  assert.match(markup, /尚无已结算结果/)
  assert.doesNotMatch(markup, /\d+%/, '零样本时任何百分比都是编的')
  assert.match(markup, /已记录 3 个交易日/)
})

test('有已结算笔数时胜率显示为数字并带上笔数', () => {
  const markup = render({ scorecard: {
    discovery: { ruleVersion: 'rank-v1', displayedRankLimit: 25, horizons: [], pendingRows: 0, unresolvableRows: 0 },
    capture: { closed: 6, open: 2, priced: 8, unpriced: 0, medianReturnPct: 3, hitRateVsList: 0.5,
      medianExcessVsListPct: 1, bestReturnPct: 40, worstReturnPct: -12, sufficient: false },
    captureHorizon: '20D', minimumIndependentPeriods: 20,
  } })
  assert.match(markup, /50% 跑赢名单（8 笔）/)
})

test('需要处理为 0 时不加高亮类，大于 0 时加', () => {
  assert.doesNotMatch(render(), /is-attention/)
  assert.match(render({ needsAttention: 2 }), /is-attention/)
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
