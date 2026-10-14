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
  poolSize: 209,
  percentiles: [
    { dimension: 'momentum12_1', label: '12-1 动量', value: 18.05, percentile: 100 },
    { dimension: 'return63', label: '63 日涨幅', value: -0.27, percentile: 4 },
    { dimension: 'distanceToSma', label: '距 50 日均线', value: 0.02, percentile: 22 },
    { dimension: 'returnExTopDays', label: '去跳变涨幅', value: 8.14, percentile: 99 },
    { dimension: 'advUsd', label: '20 日成交额', value: 17_909_000_000, percentile: 100 },
  ],
  closes: [
    { date: '2026-07-01', close: 1200 }, { date: '2026-08-01', close: 1700 },
    { date: '2026-09-15', close: 1551.99 },
  ],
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

test('门禁读数不在中栏重复——侧栏已带池内分位，那是更强的展示', () => {
  const markup = render()
  assert.match(markup, /三道门禁全部通过/)
  assert.match(markup, /12 个月涨幅 ÷ 年化波动 = 13\.5/)
  // 同一批数字此前在行内、中栏四格、侧栏各出现一次；只留侧栏那份
  assert.doesNotMatch(markup, /radar-detail-fact/)
  assert.equal((markup.match(/\$17909M/g) ?? []).length, 1, '成交额只在侧栏出现一次')
})

test('63 日为负时把矛盾说出来，而不是让两个数并列', () => {
  const markup = render()
  assert.match(markup, /但最近一个季度在回落：63 日涨幅 -27%/)
  assert.match(markup, /已经走完的行情仍会排在前面/)
  assert.doesNotMatch(render({ detail: detail({ candidate: candidate({ return63: 0.3 }) }) }),
    /最近一个季度在回落/)
})

test('未接入的维度列在侧栏而不是隐藏——藏起来读者会以为都权衡过了', () => {
  const markup = render()
  for (const label of ['分析师目标价', '盈利预期修正', '行业供需与库存', '事件催化', '估值分位', '相关主题']) {
    assert.match(markup, new RegExp(label))
  }
  assert.match(markup, /未接入（付费数据）/)
  assert.match(markup, /SEC 临床线已关闭/)
})

test('中栏不再重复总体免责——它在右上角角标与侧栏环下各一次，说三遍会失效', () => {
  const markup = render()
  assert.doesNotMatch(markup, /固定规则的机械输出，不是判断/)
  // 侧栏那句解释的是一个具体数字为什么不是评分，不可替代，所以保留
  assert.match(markup, /不是综合评分/)
})

test('股价走势用真实日线，并给出区间与覆盖天数', () => {
  const markup = render()
  assert.match(markup, /股价走势/)
  assert.match(markup, /<path/)
  assert.match(markup, /个交易日/)
  assert.match(markup, /2026-07-01/)
})

test('行情读不到时说清「读取失败」，不画空框也不说「没有历史价格」', () => {
  const markup = render({ detail: detail({ closes: null }) })
  assert.match(markup, /行情读取失败，未显示走势/)
  assert.match(markup, /这不表示该标的没有历史价格/)
  assert.doesNotMatch(markup, /<path/)
})

test('日线不足两根时不画线——两点才成线', () => {
  const markup = render({ detail: detail({ closes: [{ date: '2026-09-15', close: 1560 }] }) })
  assert.match(markup, /日线不足两根/)
  assert.doesNotMatch(markup, /<path/)
})

test('评分环显示池内分位，并明说它不是综合评分', () => {
  const markup = render()
  assert.match(markup, /动量分位/)
  assert.match(markup, /在同场次 209 只通过门禁的候选里的位置/)
  assert.match(markup, /不是综合评分<\/strong>——综合分需要五个维度的权重，其中四个没有数据/)
})

test('五项读数各带原始值与池内分位', () => {
  const markup = render()
  assert.match(markup, /12-1 动量/)
  assert.match(markup, /20 日成交额/)
  assert.match(markup, />100</)
  assert.match(markup, />4</)
})

test('不留 tab 条——「数据边界」与侧栏未接入列重复，删掉后只剩一个 tab', () => {
  const markup = render()
  assert.doesNotMatch(markup, /radar-detail-tabs|核心逻辑|相关事件|财务数据/)
  // 未接入的信息仍然一直可见，在侧栏
  assert.match(markup, /分析师目标价/)
  assert.match(markup, /未接入（付费数据）/)
})

test('名次变化区分新入榜与有前一名次', () => {
  assert.match(render(), /#1 → #1/)
  assert.match(render({ detail: detail({ candidate: candidate({ previousRank: null }) }) }), /新入榜/)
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
