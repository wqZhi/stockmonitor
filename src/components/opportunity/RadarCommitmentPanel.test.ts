import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'

import { checkLabel, exitRuleLabel, RadarCommitmentPanel, type RadarCommitmentPanelProps } from './RadarCommitmentPanel.tsx'
import type { RadarCommitmentDto } from '../../api/radar.ts'

const commitment: RadarCommitmentDto = {
  id: 'commit-MU-2026-06-20-abc123def456',
  ticker: 'MU',
  protocol: 'LONG',
  detector: 'rank-v1',
  detectorVersion: 'rank-v1',
  committedAt: '2026-06-20T20:30:00.000Z',
  entrySessionDate: '2026-06-20',
  entryPrice: 660.5,
  thesis: 'AI 数据中心内存需求加速，同业同步确认',
  invalidation: '合约价格连续两个季度下行，或同业指引转负',
  exitRule: { kind: 'BELOW_SMA', sessions: 50, consecutive: 3 },
  reviewIntervalDays: 90,
  candidateSnapshot: { rank: 10 },
  events: [],
  adds: [],
  latestCheck: { sessionDate: '2026-09-11', status: 'NOT_TRIGGERED', reason: '认赔线未触发', evaluatedAt: '2026-09-11T20:30:00.000Z' },
  status: 'OPEN',
  nextReviewDate: '2026-09-18',
  reviewOverdueDays: 0,
}

function render(overrides: Partial<RadarCommitmentPanelProps> = {}): string {
  const props: RadarCommitmentPanelProps = {
    commitments: [commitment],
    loading: false,
    latestSessionDate: '2026-09-11',
    onRefresh: () => undefined,
    onCreate: async () => undefined,
    onAppendEvent: async () => undefined,
    onRecordAdd: async () => undefined,
    ...overrides,
  }
  return renderToStaticMarkup(createElement(RadarCommitmentPanel, props))
}

test('持仓卡把当时写下的论点与失效条件原样摊出来', () => {
  const markup = render()
  assert.match(markup, /AI 数据中心内存需求加速/)
  assert.match(markup, /合约价格连续两个季度下行/, '失效条件必须可见，否则复核无从判断')
  assert.match(markup, /连续 3 日收在 50 日均线之下平仓/)
  assert.match(markup, /持仓中/)
})

// 顶部的「需要你处理」汇总条负责提醒（见 radar-attention.test.ts）；卡片负责细节。
// 同一件事说两遍会让提醒贬值。
test('卡片显示逾期天数，但不再重复整块告警', () => {
  const markup = render({ commitments: [{ ...commitment, reviewOverdueDays: 11 }] })
  assert.match(markup, /已逾期 11 天/)
  assert.doesNotMatch(markup, /条承诺的复核已逾期/)
})

test('表单不给止损默认值，并说明为什么不给', () => {
  const markup = render()
  assert.match(markup, /没有任何证据说哪个数字更好/)
  assert.doesNotMatch(markup, /value="25"/, '预填一个止损数字会被读成系统的建议')
})

test('表单明写确认后冻结', () => {
  const markup = render()
  assert.match(markup, /确认后即冻结/)
  assert.match(markup, /行情难受时能改的规则不是规则/)
})

test('页面声明账本不表示标的会上涨', () => {
  const markup = render()
  assert.match(markup, /不表示该标的会上涨/)
  const custom = render({ researchBoundary: '自定义边界说明' })
  assert.match(custom, /自定义边界说明/)
})

test('出场条件被每日检查触发时，卡片上独立提示', () => {
  const markup = render({ commitments: [{
    ...commitment,
    events: [{
      id: 1, kind: 'EXIT_RULE_TRIGGERED', occurredAt: '2026-09-10T20:30:00.000Z',
      sessionDate: '2026-09-10', thesisDirection: null, price: 540,
      note: '收盘连续 3 日低于 50 日均线',
    }],
  }] })
  assert.match(markup, /出场条件已触发/)
  assert.match(markup, /收盘连续 3 日低于 50 日均线/)
})

test('已平仓的承诺收进折叠区，不占据持仓视野', () => {
  const closed: RadarCommitmentDto = {
    ...commitment, id: 'commit-closed', status: 'CLOSED',
    events: [{ id: 2, kind: 'CLOSED', occurredAt: '2026-08-01T20:30:00.000Z', sessionDate: '2026-08-01', thesisDirection: null, price: 900, note: '按承诺平仓' }],
  }
  const markup = render({ commitments: [commitment, closed] })
  assert.match(markup, /已平仓 1 条/)
  assert.match(markup, /持仓中的承诺/)
})

test('没有持仓时说明记录一条会发生什么，而不是只显示空', () => {
  const markup = render({ commitments: [] })
  assert.match(markup, /当前没有持仓中的承诺/)
  assert.match(markup, /之后只能追加复核或平仓/)
})

test('读取失败时给出重试入口，不静默显示成空账本', () => {
  const markup = render({ commitments: [], error: '连接失败' })
  assert.match(markup, /承诺账本读取失败/)
  assert.match(markup, /重新加载/)
})

test('进场日上限是最近交易日，不能录入未来', () => {
  const markup = render()
  assert.match(markup, /max="2026-09-11"/)
})

test('出场规则文案覆盖四种类型', () => {
  assert.equal(exitRuleLabel({ kind: 'HARD_STOP_PCT', dropPct: 25 }), '自进场价回撤 25% 平仓')
  assert.equal(exitRuleLabel({ kind: 'TRAILING_HIGH_PCT', dropPct: 30 }), '自进场后最高价回撤 30% 平仓')
  assert.equal(exitRuleLabel({ kind: 'BELOW_SMA', sessions: 100, consecutive: 2 }), '连续 2 日收在 100 日均线之下平仓')
  assert.equal(exitRuleLabel({ kind: 'NONE' }), '不设价格出场，只按论点复核')
})

test('卡片标注 detector 版本与 UNVALIDATED，不暗示已验证', () => {
  const markup = render()
  assert.match(markup, /rank-v1/)
  assert.match(markup, /UNVALIDATED/)
})

test('每日检查从未跑过时，卡片上明说这条持仓没有被守着', () => {
  const markup = render({ commitments: [{ ...commitment, latestCheck: null }] })
  assert.match(markup, /出场规则当前没有在看着/)
})

test('检查因缺行情失败时卡片说明原因，不显示成未触发', () => {
  const markup = render({ commitments: [{
    ...commitment,
    latestCheck: {
      sessionDate: '2026-09-11', status: 'INSUFFICIENT_DATA',
      reason: 'MU 在请求区间内没有日线', evaluatedAt: '2026-09-11T20:30:00.000Z',
    },
  }] })
  assert.match(markup, /MU 在请求区间内没有日线/)
  assert.doesNotMatch(markup, /· 未触发/)
})

test('检查正常跑过时显示交易日与结论', () => {
  assert.match(render(), /2026-09-11 · 未触发/)
})

test('NONE 规则永远不显示「未触发」——它不可能触发，那句话会读成「检查过了没事」', () => {
  const noPriceExit = { ...commitment, exitRule: { kind: 'NONE' } as const }
  // 无论检查跑没跑、结果如何，文案都必须说清它没有价格保护
  for (const latestCheck of [
    null,
    { sessionDate: '2026-09-14', status: 'NOT_TRIGGERED' as const, reason: '只按论点复核', evaluatedAt: '2026-09-14T20:30:00.000Z' },
  ]) {
    const markup = render({ commitments: [{ ...noPriceExit, latestCheck }] })
    assert.match(markup, /没有价格出场规则/)
    assert.doesNotMatch(markup, /· 未触发/,
      '一个没有任何价格保护的仓位不能被显示成「已检查、未触发」')
  }
})

test('最近检查文案区分四种情形', () => {
  const base = { ...commitment }
  assert.match(checkLabel({ ...base, latestCheck: null }), /从未运行过/)
  assert.match(checkLabel({ ...base, exitRule: { kind: 'NONE' }, latestCheck: null }), /没有价格出场规则/)
  assert.match(checkLabel({ ...base, latestCheck: { sessionDate: '2026-09-11', status: 'TRIGGERED', reason: '跌破认赔线', evaluatedAt: '2026-09-11T20:30:00.000Z' } }), /已触发：跌破认赔线/)
  assert.match(checkLabel({ ...base, latestCheck: { sessionDate: '2026-09-11', status: 'INSUFFICIENT_DATA', reason: '缺少日线', evaluatedAt: '2026-09-11T20:30:00.000Z' } }), /检查未能完成：缺少日线/)
})

test('表单默认折叠——一天最多用一次的东西不该占满一屏', () => {
  const markup = render()
  assert.match(markup, /<summary>记录一条承诺<\/summary>/)
  assert.doesNotMatch(markup, /<details class="radar-commitment-form-wrap" open/)
})

test('从候选点进来带着预填时，表单自动展开', () => {
  const markup = render({ draft: { ticker: 'SNDK', entryPrice: 1692.59 } })
  assert.match(markup, /radar-commitment-form-wrap" open/)
  assert.match(markup, /value="SNDK"/)
  assert.match(markup, /value="1692.59"/)
})

test('持仓状态排在表单之前——每次打开都要看的东西在上面', () => {
  const markup = render({ commitments: [] })
  assert.ok(markup.indexOf('当前没有持仓中的承诺') < markup.indexOf('记录一条承诺'),
    '空状态与持仓列表必须先于表单出现')
})

test('波段协议配「不设价格出场」时说明后果——不拦，但不能默默接受', () => {
  // SSR 拿不到交互后的 state，所以这里固化文案存在且措辞是陈述后果而非禁止
  const source = readFileSync(new URL('./RadarCommitmentPanel.tsx', import.meta.url), 'utf8')
  assert.match(source, /波段协议 \+ 不设价格出场 = 没有出场机制/)
  assert.match(source, /这不被禁止/, '系统不替用户决定规则，只说清后果')
  assert.match(source, /protocol === 'SWING' && exitKind === 'NONE'/)
})

test('论点方向四档——「强化」与「仍然成立」必须分开', () => {
  const markup = render()
  for (const label of ['进一步强化', '仍然成立', '已经减弱', '已经不成立']) {
    assert.match(markup, new RegExp(label))
  }
  assert.match(markup, /value="STRENGTHENED"/)
})

test('加仓入口只记日期、价位与理由，明写不记金额', () => {
  const markup = render()
  assert.match(markup, /<summary>记录一次加仓<\/summary>/)
  assert.match(markup, /不记金额<\/strong>——买多少归个性化决策/)
  assert.doesNotMatch(markup, /加仓金额|加仓股数|加仓比例/)
})

test('已记录的加仓显示在事件之外，带日期价位与理由', () => {
  const markup = render({ commitments: [{
    ...commitment,
    adds: [{ id: 1, sessionDate: '2026-09-18', price: 1700, reason: '同业指引上修，论点强化', occurredAt: '2026-09-18T20:30:00.000Z' }],
  }] })
  assert.match(markup, /2026-09-18/)
  assert.match(markup, /1700/)
  assert.match(markup, /同业指引上修，论点强化/)
})

test('已平仓的承诺不再显示加仓入口', () => {
  const closed = { ...commitment, status: 'CLOSED' as const, events: [{
    id: 1, kind: 'CLOSED' as const, occurredAt: '2026-09-18T20:30:00.000Z',
    sessionDate: '2026-09-18', thesisDirection: null, price: 1700, note: null,
  }] }
  const markup = render({ commitments: [closed] })
  assert.doesNotMatch(markup, /记录一次加仓/)
})
