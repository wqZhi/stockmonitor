import assert from 'node:assert/strict'
import test from 'node:test'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'

import { deriveAttentionItems } from './radar-attention.ts'
import { RadarAttentionBar } from './RadarAttentionBar.tsx'
import type { RadarCommitmentDto } from '../../api/radar.ts'

const commitment = (overrides: Partial<RadarCommitmentDto> = {}): RadarCommitmentDto => ({
  id: 'c1', ticker: 'MU', protocol: 'LONG', detector: 'rank-v1', detectorVersion: 'rank-v1',
  committedAt: '2026-06-20T20:30:00.000Z', entrySessionDate: '2026-06-19', entryPrice: 660,
  thesis: 't', invalidation: 'i', exitRule: { kind: 'BELOW_SMA', sessions: 50, consecutive: 3 },
  reviewIntervalDays: 90, candidateSnapshot: {}, events: [], adds: [],
  latestCheck: { sessionDate: '2026-09-11', status: 'NOT_TRIGGERED', reason: '未触发', evaluatedAt: '2026-09-11T20:30:00.000Z' },
  status: 'OPEN', nextReviewDate: '2026-09-17', reviewOverdueDays: 0, ...overrides,
})

const render = (commitments: readonly RadarCommitmentDto[]) => renderToStaticMarkup(
  createElement(RadarAttentionBar, { commitments, onOpenCommitments: () => undefined }),
)

test('一切正常时整块不渲染——每天都亮的横幅两周后就没人看了', () => {
  assert.deepEqual(deriveAttentionItems([commitment()]), [])
  assert.equal(render([commitment()]), '')
})

test('出场触发排在最前，因为它要的是一个决定', () => {
  const items = deriveAttentionItems([
    commitment({ id: 'overdue', ticker: 'NVDA', reviewOverdueDays: 11 }),
    commitment({ id: 'fired', ticker: 'MU', events: [{
      id: 1, kind: 'EXIT_RULE_TRIGGERED', occurredAt: '2026-09-10T20:30:00.000Z',
      sessionDate: '2026-09-10', thesisDirection: null, price: 540, note: '连续 3 日收在 50 日均线下',
    }] }),
  ])
  assert.deepEqual(items.map((item) => item.kind), ['EXIT_TRIGGERED', 'REVIEW_OVERDUE'])
  assert.match(items[0].detail, /连续 3 日收在 50 日均线下/)
})

test('没被守着排在复核逾期之前——它是无声的那个', () => {
  const items = deriveAttentionItems([
    commitment({ id: 'overdue', ticker: 'NVDA', reviewOverdueDays: 11 }),
    commitment({ id: 'blind', ticker: 'SNDK', latestCheck: null }),
  ])
  assert.deepEqual(items.map((item) => [item.kind, item.ticker]),
    [['UNGUARDED', 'SNDK'], ['REVIEW_OVERDUE', 'NVDA']])
})

test('检查因缺行情失败同样算没被守着', () => {
  const items = deriveAttentionItems([commitment({
    latestCheck: { sessionDate: '2026-09-11', status: 'INSUFFICIENT_DATA', reason: 'MU 没有日线', evaluatedAt: '2026-09-11T20:30:00.000Z' },
  })])
  assert.equal(items[0]?.kind, 'UNGUARDED')
  assert.match(items[0].detail, /MU 没有日线/)
})

test('已触发的不再重复报成没被守着', () => {
  const items = deriveAttentionItems([commitment({
    latestCheck: null,
    events: [{ id: 1, kind: 'EXIT_RULE_TRIGGERED', occurredAt: '2026-09-10T20:30:00.000Z', sessionDate: '2026-09-10', thesisDirection: null, price: 540, note: null }],
  })])
  assert.deepEqual(items.map((item) => item.kind), ['EXIT_TRIGGERED'])
})

test('未设价格出场规则的不算没被守着', () => {
  assert.deepEqual(deriveAttentionItems([commitment({ exitRule: { kind: 'NONE' }, latestCheck: null })]), [])
})

test('已平仓的承诺不再要求处理', () => {
  assert.deepEqual(deriveAttentionItems([commitment({
    status: 'CLOSED', reviewOverdueDays: 30, latestCheck: null,
  })]), [])
})

test('渲染出的条目带标的、类别与具体原因', () => {
  const markup = render([commitment({ latestCheck: null })])
  assert.match(markup, /需要你处理/)
  assert.match(markup, /MU/)
  assert.match(markup, /没有被守着/)
  assert.match(markup, /每日检查从未运行过/)
  assert.match(markup, /去处理/)
})
