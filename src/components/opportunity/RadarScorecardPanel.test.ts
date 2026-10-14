import assert from 'node:assert/strict'
import test from 'node:test'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'

import {
  headlineWinRate, RadarScorecardPanel, summarizeHorizon,
} from './RadarScorecardPanel.tsx'
import type {
  RadarCaptureScorecardDto, RadarHorizonScorecardDto, RadarScorecardDto,
} from '../../api/radar.ts'

const emptyStats = {
  count: 0, medianReturnPct: null, medianExcessVsPoolPct: null, hitRateVsPool: null,
  rightTailCount: 0, worstReturnPct: null, medianMaxReturnPct: null, medianMinReturnPct: null,
}

const horizon = (overrides: Partial<RadarHorizonScorecardDto> = {}): RadarHorizonScorecardDto => ({
  horizon: '20D', settledRows: 0, settledSessions: 0, independentPeriods: 0, sufficient: false,
  displayed: emptyStats, pool: emptyStats, poolMedianVsSpyPct: null, ...overrides,
})

const capture = (overrides: Partial<RadarCaptureScorecardDto> = {}): RadarCaptureScorecardDto => ({
  closed: 0, open: 1, priced: 0, unpriced: 1, medianReturnPct: null, hitRateVsList: null,
  medianExcessVsListPct: null, bestReturnPct: null, worstReturnPct: null, sufficient: false,
  ...overrides,
})

const scorecard = (overrides: Partial<RadarScorecardDto> = {}): RadarScorecardDto => ({
  discovery: {
    ruleVersion: 'rank-v1', displayedRankLimit: 25, pendingRows: 2784, unresolvableRows: 0,
    horizons: [horizon({ horizon: '5D' }), horizon({ horizon: '20D' }),
      horizon({ horizon: '60D' }), horizon({ horizon: '120D' })],
  },
  capture: capture(),
  captureHorizon: '20D',
  minimumIndependentPeriods: 20,
  ...overrides,
})

const render = (props: Partial<RadarScorecardPanelProps> = {}) => renderToStaticMarkup(
  createElement(RadarScorecardPanel, { scorecard: scorecard(), rankingSessions: 3, ...props }),
)
type RadarScorecardPanelProps = Parameters<typeof RadarScorecardPanel>[0]

test('零样本时每一格是破折号，不是 0%——0% 会被读成量过且失败', () => {
  const markup = render()
  assert.doesNotMatch(markup, />0%</, '胜率列出现 0% 等于声称量过了')
  assert.doesNotMatch(markup, />\+0\.0%</)
  assert.match(markup, />—</)
})

test('明说行数不是样本数——否则读者会拿 2,784 当成已验证', () => {
  const markup = render()
  assert.match(markup, /行数不是样本数/)
  assert.match(markup, /同一个交易日结算的两百条跟着同一波市场动，只算一次观察/)
  assert.match(markup, /独立周期不足 20 时，本表不对优势下任何结论/)
})

test('主基准写明是全池中位数而非 SPY，并说清各自量的是什么', () => {
  const markup = render()
  assert.match(markup, /同期全池中位数/)
  assert.match(markup, /主要反映 beta 而不是排序能力/)
  assert.match(markup, /前 25 名 vs 全池」\s*量的是排序/)
  assert.match(markup, /全池 vs SPY」量的是门禁/)
})

test('你的基准写明是「等权买下整张名单」而不是 SPY', () => {
  const markup = render()
  assert.match(markup, /当天等权买下整张名单/)
  assert.match(markup, /比闭眼全买好吗/)
})

test('样本不足时逐行标出，并在你的成绩单里说明还差多少', () => {
  const markup = render()
  assert.match(markup, /class="is-insufficient"/)
  assert.match(markup, /不足 20 笔，不区分优势与运气/)
})

test('有样本时正常显示数字，并且不再出现样本不足的说明', () => {
  const settled = horizon({
    horizon: '20D', settledRows: 4400, settledSessions: 440, independentPeriods: 22, sufficient: true,
    displayed: {
      count: 550, medianReturnPct: 3.2, medianExcessVsPoolPct: 1.4, hitRateVsPool: 0.56,
      rightTailCount: 7, worstReturnPct: -38.4, medianMaxReturnPct: 9.1, medianMinReturnPct: -6.3,
    },
  })
  const markup = render({ scorecard: scorecard({
    discovery: { ...scorecard().discovery, horizons: [settled] },
    capture: capture({ priced: 25, closed: 20, open: 5, unpriced: 0, medianReturnPct: 6.1,
      hitRateVsList: 0.6, medianExcessVsListPct: 2.2, bestReturnPct: 140.5, worstReturnPct: -31.2,
      sufficient: true }),
  }) })
  assert.match(markup, /\+1\.4%/)
  assert.match(markup, />56%</)
  assert.match(markup, />7</)
  assert.match(markup, /-38\.4%/)
  assert.doesNotMatch(markup, /不区分优势与运气/)
  assert.doesNotMatch(markup, /class="is-insufficient"/)
})

test('账本为空时说清「还没有记录」而不是渲染一张空表', () => {
  const markup = render({ scorecard: null })
  assert.match(markup, /成绩单 · 尚无数据/)
  assert.match(markup, /在此之前无法给出任何胜率/)
  assert.doesNotMatch(markup, /<table/)
})

test('头条胜率区分三种状态——破折号放在这个位置会被读成坏了', () => {
  assert.equal(headlineWinRate(capture({ priced: 0 })), '尚无已结算结果')
  assert.equal(headlineWinRate(capture({ priced: 1, hitRateVsList: null })),
    '1 笔在跟踪 · 名单基准待结算',
    '有持仓但基准还没结算，不能显示成「— 跑赢名单」')
  assert.equal(headlineWinRate(capture({ priced: 8, hitRateVsList: 0.5 })), '50% 跑赢名单（8 笔）')
})

test('单区间摘要在样本不足时把独立周期带上', () => {
  assert.equal(summarizeHorizon(horizon()), '尚无已结算结果')
  assert.match(
    summarizeHorizon(horizon({ settledRows: 200, independentPeriods: 1, displayed: { ...emptyStats, count: 25, medianExcessVsPoolPct: 2, hitRateVsPool: 0.6 } })),
    /独立周期 1，样本不足/,
  )
  assert.doesNotMatch(
    summarizeHorizon(horizon({ settledRows: 4000, independentPeriods: 25, sufficient: true, displayed: { ...emptyStats, count: 500, medianExcessVsPoolPct: 2, hitRateVsPool: 0.6 } })),
    /样本不足/,
  )
})

test('胜率出现在成绩单标题行——它是一句长话，不适合顶部的大数字格', () => {
  assert.match(render(), /成绩单 · rank-v1 · UNVALIDATED · 尚无已结算结果/)
  const withSamples = render({ scorecard: scorecard({
    capture: capture({ priced: 8, hitRateVsList: 0.5 }),
  }) })
  assert.match(withSamples, /UNVALIDATED · 50% 跑赢名单（8 笔）/)
})
