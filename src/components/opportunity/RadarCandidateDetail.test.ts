import assert from 'node:assert/strict'
import test from 'node:test'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'

import { RadarCandidateDetail } from './RadarCandidateDetail.tsx'
import type { RadarCandidateDetailDto, RadarCandidateDto } from '../../api/radar.ts'

const candidate = (overrides: Partial<RadarCandidateDto> = {}): RadarCandidateDto => ({
  symbol: 'SNDK', companyName: 'Sandisk', rank: 1, momentum12_1: 18.05, return63: -0.27,
  annualVolatility: 1.34, distanceToSma: 0.02, returnExTopDays: 8.14,
  advUsd: 17_909_000_000, closePrice: 1551.99, sessionsOnList: 3, previousRank: 1, ...overrides,
})

const detail = (overrides: Partial<RadarCandidateDetailDto> = {}): RadarCandidateDetailDto => ({
  candidate: candidate(),
  history: [
    { sessionDate: '2026-09-11', rank: 2, closePrice: 1633.35 },
    { sessionDate: '2026-09-14', rank: 1, closePrice: 1551.99 },
    { sessionDate: '2026-09-15', rank: 1, closePrice: 1560.00 },
  ],
  ...overrides,
})

const render = (props: Partial<Parameters<typeof RadarCandidateDetail>[0]> = {}) =>
  renderToStaticMarkup(createElement(RadarCandidateDetail, {
    detail: detail(), loading: false, onRecordCommitment: () => undefined,
    onOpenFullAnalysis: () => undefined, onIgnore: () => undefined, ...props,
  }))

test('标题问的是「为什么它在这张名单上」，不是「为什么这是一个机会」', () => {
  const markup = render()
  assert.match(markup, /它为什么在这张名单上/)
  assert.doesNotMatch(markup, /为什么这是一个机会/,
    '后者需要对业务、行业与估值的看法，系统没有这些输入')
})

test('列出通过的门禁与排序依据，全部可核验', () => {
  const markup = render()
  assert.match(markup, /20 日成交额 \$17909M，通过 \$50M 门槛/)
  assert.match(markup, /收盘高于 50 日均线 \+2%/)
  assert.match(markup, /去掉最大 3 个单日后仍上涨 \+814%/)
  assert.match(markup, /12 个月涨幅 ÷ 年化波动 = 13\.5/)
})

test('63 日为负时把矛盾说出来，而不是让两个数并列', () => {
  const markup = render()
  assert.match(markup, /但最近一个季度在回落：63 日涨幅 -27%/)
  assert.match(markup, /已经走完的行情仍会排在前面/)
  assert.doesNotMatch(render({ detail: detail({ candidate: candidate({ return63: 0.3 }) }) }),
    /最近一个季度在回落/)
})

test('未接入的五个维度列出来而不是隐藏——藏起来读者会以为都权衡过了', () => {
  const markup = render()
  for (const label of ['分析师目标价', '盈利预期修正', '行业供需与库存', '事件催化', '估值分位']) {
    assert.match(markup, new RegExp(label))
  }
  assert.match(markup, /未接入（付费数据）/)
  assert.match(markup, /SEC 临床线 2026-09-11 已按停止条件关闭/)
})

test('明写这是机械输出，系统未评估业务与估值', () => {
  assert.match(render(), /固定规则的机械输出，不是判断/)
  assert.match(render(), /未评估该公司的业务、行业地位或估值/)
})

test('迷你图标注横轴是记录过的场次，不是连续行情', () => {
  const markup = render()
  assert.match(markup, /<polyline/)
  assert.match(markup, /已记录 3 个场次/)
  assert.match(markup, /横轴是名单记录过的交易日，不是连续行情/)
})

test('只有一个场次时不画线——两点才成线，一点画出来是假的', () => {
  const markup = render({ detail: detail({
    history: [{ sessionDate: '2026-09-15', rank: 1, closePrice: 1560 }],
  }) })
  assert.doesNotMatch(markup, /<polyline/)
})

test('名次变化区分新入榜与有前一名次', () => {
  assert.match(render(), /上一场第 1 名 → 当前第 1 名/)
  assert.match(render({ detail: detail({ candidate: candidate({ previousRank: null }) }) }),
    /新入榜，当前第 1 名/)
})

test('未选中时提示去左侧选一条，不渲染空白面板', () => {
  const markup = render({ detail: undefined })
  assert.match(markup, /从左侧选一条候选/)
  assert.match(markup, /系统看不见的部分/)
})

test('公司名缺失时不渲染那一行——代码本身是身份，不需要声明名字没有', () => {
  const markup = render({ detail: detail({ candidate: candidate({ companyName: null }) }) })
  assert.doesNotMatch(markup, /名称未记录/)
  assert.match(markup, />SNDK</)
})

test('读取失败时报错并保留重试路径，不显示成「没有详情」', () => {
  const markup = render({ detail: undefined, error: '连接失败' })
  assert.match(markup, /读取候选详情失败/)
  assert.match(markup, /连接失败/)
})
