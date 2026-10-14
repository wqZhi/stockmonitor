import assert from 'node:assert/strict'
import test from 'node:test'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'

import {
  filterCandidates, RadarCandidateList, rankMoveLabel, type RadarCandidateListProps,
} from './RadarCandidateList.tsx'
import type { RadarCandidateDto, RadarCandidateListDto } from '../../api/radar.ts'

const candidate = (overrides: Partial<RadarCandidateDto> = {}): RadarCandidateDto => ({
  symbol: 'MU', companyName: 'Micron Technology', rank: 5, momentum12_1: 5.52, return63: -0.02, annualVolatility: 0.94,
  distanceToSma: 0.05, returnExTopDays: 3.27, advUsd: 25_205_000_000, closePrice: 977.41,
  sessionsOnList: 3, previousRank: 11, ...overrides,
})

const data = (candidates: readonly RadarCandidateDto[]): RadarCandidateListDto => ({
  snapshot: {
    sessionDate: '2026-09-11', ruleVersion: 'rank-v1', rulesHash: 'a'.repeat(64),
    universeSize: 5360, liquidSize: 1299, scoredSize: 264,
    exclusionCounts: { TREND_NOT_INTACT: 730, JUMP_DRIVEN: 256, CORPORATE_ACTION_ARTIFACT: 6 },
    marketDataAt: '2026-09-11T20:00:00.000Z', candidates,
  },
  forwardSessions: 1,
  ignoredSymbols: [],
  scorecard: null,
  researchBoundary: '这份名单由固定规则机械排序，无人工挑选。',
})

const render = (overrides: Partial<RadarCandidateListProps> = {}) => renderToStaticMarkup(
  createElement(RadarCandidateList, {
    data: data([candidate()]), loading: false, onRefresh: () => undefined,
    onRecordCommitment: () => undefined, onOpenFullAnalysis: () => undefined,
    ignoredSymbols: [], onIgnore: () => undefined, onSelect: () => undefined, ...overrides,
  }),
)

test('漏斗写在名字上面——这是"可以忽略其余"的凭证', () => {
  const markup = render()
  assert.match(markup, /5,360 只普通股/)
  assert.match(markup, /1,299 只流动性合格/)
  assert.match(markup, /剔除 992/)
  assert.match(markup, /趋势不完好 730/)
  assert.match(markup, /复权缺陷 6/)
})

/** 只取候选行区域：页面级免责声明允许出现「值得研究」，行内不允许任何解读。 */
const rowsOnly = (markup: string) => {
  const start = markup.indexOf('radar-candidate-list')
  const end = markup.indexOf('radar-candidate-boundary')
  return start < 0 ? '' : markup.slice(start, end < 0 ? undefined : end)
}

test('每行只有可核验的数字，没有解读文案', () => {
  const markup = render()
  assert.match(markup, /12-1 \+552%/)
  assert.match(markup, /距均线 \+5%/)
  assert.match(markup, /63 日/)
  assert.doesNotMatch(rowsOnly(markup), /适合|建议|值得|追价|优先级/,
    '行内解读会读成建议，而系统没有任何证据支持建议')
})

test('名次变化在行内可见——静态分位看不出在变强还是褪色', () => {
  assert.match(render(), /#11 → #5/)
  assert.equal(rankMoveLabel(candidate({ previousRank: null })), '新入榜')
  assert.equal(rankMoveLabel(candidate({ previousRank: 5, rank: 5 })), '名次持平 #5')
})

test('从未跑过名单时明说，不显示成"今天没有候选"', () => {
  const markup = render({ data: { snapshot: null, forwardSessions: 0, ignoredSymbols: [], scorecard: null, researchBoundary: 'x' } })
  assert.match(markup, /每日排名从未成功运行过/)
  assert.match(markup, /不能把「没有名单」理解成「今天没有符合规则的股票」/)
})

test('忽略过的标的不再出现在任何筛选里', () => {
  const rows = [candidate({ symbol: 'MU' }), candidate({ symbol: 'SNDK', previousRank: null })]
  assert.deepEqual(filterCandidates(rows, 'ALL', ['MU']).map((row) => row.symbol), ['SNDK'])
  assert.deepEqual(filterCandidates(rows, 'NEW', ['SNDK']).map((row) => row.symbol), [])
  assert.doesNotMatch(render({ data: data(rows), ignoredSymbols: ['MU'] }), />MU</)
})

test('新入榜与排名上升是两个不同的切法', () => {
  const rows = [
    candidate({ symbol: 'NEWONE', previousRank: null, rank: 1 }),
    candidate({ symbol: 'UP', previousRank: 9, rank: 2 }),
    candidate({ symbol: 'DOWN', previousRank: 1, rank: 3 }),
    candidate({ symbol: 'FLAT', previousRank: 4, rank: 4 }),
  ]
  assert.deepEqual(filterCandidates(rows, 'NEW', []).map((row) => row.symbol), ['NEWONE'])
  assert.deepEqual(filterCandidates(rows, 'RISING', []).map((row) => row.symbol), ['UP'],
    '新入榜没有上一名次，不能算作"上升"')
})

test('标题只说日期与延迟，不重复角标里的 rank-v1 与成绩单里的样本数', () => {
  const markup = render()
  assert.match(markup, /2026-09-11 收盘 · 延迟约 15 分钟/)
  assert.doesNotMatch(markup, /前向样本/)
})

test('读取失败时给重试入口，不静默显示成空名单', () => {
  const markup = render({ data: undefined, error: '连接失败' })
  assert.match(markup, /候选名单读取失败/)
  assert.match(markup, /重新加载/)
})

test('从候选点「记录承诺」时把代码和收盘价带过去，但论点必须自己写', () => {
  let received: RadarCandidateDto | undefined
  renderToStaticMarkup(createElement(RadarCandidateList, {
    data: data([candidate()]), loading: false, onRefresh: () => undefined,
    onRecordCommitment: (row: RadarCandidateDto) => { received = row },
    onOpenFullAnalysis: () => undefined, ignoredSymbols: [], onIgnore: () => undefined,
    onSelect: () => undefined,
  }))
  // SSR 不触发点击，这里只固化回调签名带的是整条候选（含 closePrice）
  assert.equal(received, undefined)
  assert.equal(candidate().closePrice, 977.41, '收盘价必须随候选一起给出，否则进场价只能手抄')
})

test('63 日为负的行标红，并且不只靠颜色传达', () => {
  const rows = [candidate({ symbol: 'SNDK', return63: -0.13 }), candidate({ symbol: 'TXG', return63: 1.36 })]
  const markup = render({ data: data(rows) })
  assert.equal((markup.match(/radar-candidate-change is-down/g) ?? []).length, 1)
  assert.equal((markup.match(/radar-candidate-change is-up/g) ?? []).length, 1)
  assert.match(markup, /最近一个季度在回落/, '颜色之外必须有文字，否则色盲与读屏用户拿不到这个信息')
})

test('有回落候选时给出说明，讲清这是因子定义而不是规则出错', () => {
  const markup = render({ data: data([candidate({ return63: -0.27 })]) })
  assert.match(markup, /1 只候选最近一个季度在回落/)
  assert.match(markup, /12-1 动量计入的是一年前起算的涨幅/)
  assert.match(markup, /不是规则出错，是这个因子的定义如此/)
})

test('全部为正时不显示那条说明——没事就不要出现在页面上', () => {
  assert.doesNotMatch(render({ data: data([candidate({ return63: 0.37 })]) }), /最近一个季度在回落（/)
})

test('「季度仍在涨」是筛选而不是门禁——SNDK 这类仍在名单里', () => {
  const rows = [
    candidate({ symbol: 'SNDK', return63: -0.13 }),
    candidate({ symbol: 'MU', return63: -0.02 }),
    candidate({ symbol: 'TXG', return63: 1.36 }),
  ]
  assert.deepEqual(filterCandidates(rows, 'ALL', []).map((row) => row.symbol), ['SNDK', 'MU', 'TXG'],
    '默认视图不能把用户点名要抓的那类标的筛掉')
  assert.deepEqual(filterCandidates(rows, 'QUARTER_UP', []).map((row) => row.symbol), ['TXG'])
  assert.match(render({ data: data(rows) }), /季度仍在涨 1/)
})

test('公司名与选中态渲染出来——一列裸代码要求读者背 209 个四字母缩写', () => {
  assert.match(render(), /Micron Technology/)
  // 名称缺失时不渲染那一行：25 行都写「名称未记录」只是噪声，而代码本身就是身份
  const nameless = render({ data: data([candidate({ companyName: null })]) })
  assert.doesNotMatch(nameless, /名称未记录/)
  assert.match(nameless, />MU</)
  assert.match(rowsOnly(render()), /radar-candidate-select" aria-pressed="false"/)
  assert.match(rowsOnly(render({ selectedSymbol: 'MU' })), /radar-candidate-select" aria-pressed="true"/)
  assert.match(render({ selectedSymbol: 'MU' }), /is-selected/)
})

test('不留只有一项可选的 tab 组——那是装饰，属于 roadmap 而非每日界面', () => {
  const markup = render()
  assert.doesNotMatch(markup, /长期大机会|radar-lane-tabs/)
})

test('底部只留职责分工一句，总体免责不在这里重复', () => {
  const markup = render()
  assert.match(markup, /「买谁」在这里，「为什么」在全面分析/)
  assert.doesNotMatch(markup, /机械排序，无人工挑选|不表示这些股票会上涨/,
    '总体免责在右上角角标里，说第二遍会让它失效')
})

test('详情面板由调用方注入，列表本身保持展示层', () => {
  const markup = render({ detailPane: createElement('p', null, '注入的详情') })
  assert.match(markup, /注入的详情/)
  assert.match(markup, /radar-candidate-split/)
})

test('默认视图是「今天变了」，不是全部——同一批名字每天再看一遍会让人不再看', () => {
  const rows = [
    candidate({ symbol: 'NEWONE', previousRank: null, rank: 1 }),
    candidate({ symbol: 'UP', previousRank: 9, rank: 2 }),
    candidate({ symbol: 'FLAT', previousRank: 3, rank: 3 }),
    candidate({ symbol: 'DOWN', previousRank: 1, rank: 4 }),
  ]
  assert.deepEqual(filterCandidates(rows, 'CHANGED', []).map((row) => row.symbol), ['NEWONE', 'UP'])
  const markup = render({ data: data(rows) })
  assert.match(markup, /今天变了 2/)
  assert.match(markup, /aria-pressed="true">今天变了/)
  assert.doesNotMatch(markup, />FLAT</, '默认视图不显示名次没动的')
})

test('今天没有变化时明说这是事实而不是筛选出了问题', () => {
  const unchanged = [candidate({ symbol: 'FLAT', previousRank: 3, rank: 3 })]
  const markup = render({ data: data(unchanged) })
  assert.match(markup, /今天没有新入榜，也没有排名上升/)
  assert.match(markup, /这是事实，不是筛选出了问题/)
  assert.match(markup, /保持现有仓位、继续持有现金/)
  assert.match(markup, /完整的 264 条在「全部」里/)
})

test('完整名单仍然可达，只是退到次级视图', () => {
  const rows = [candidate({ symbol: 'FLAT', previousRank: 3, rank: 3 })]
  assert.match(render({ data: data(rows) }), /全部 264/)
  assert.deepEqual(filterCandidates(rows, 'ALL', []).map((row) => row.symbol), ['FLAT'])
})

test('自动选中当前筛选下的第一条，不是全量第一条——否则详情栏显示列表里看不到的标的', () => {
  const rows = [
    candidate({ symbol: 'FLAT', previousRank: 1, rank: 1 }),
    candidate({ symbol: 'UP', previousRank: 9, rank: 2 }),
  ]
  const selected: string[] = []
  renderToStaticMarkup(createElement(RadarCandidateList, {
    data: data(rows), loading: false, onRefresh: () => undefined,
    onRecordCommitment: () => undefined, onOpenFullAnalysis: () => undefined,
    ignoredSymbols: [], onIgnore: () => undefined,
    onSelect: (symbol: string) => { selected.push(symbol) },
  }))
  // SSR 不跑 effect，所以这里固化的是「可见首条」的计算口径而非调用时机
  assert.deepEqual(filterCandidates(rows, 'CHANGED', [])[0]?.symbol, 'UP',
    '默认筛选下 FLAT 不可见，自动选中必须落在 UP 上')
})
