import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'

import type { WheelOptionCandidate } from '../../api/wheelMarket.ts'
import { WheelRecords, WheelWorkspace, type WheelWorkspaceData } from './WheelWorkspace.tsx'

const emptyData: WheelWorkspaceData = { cycles: [], legs: [], settings: undefined }
const componentSource = readFileSync(new URL('./WheelWorkspace.tsx', import.meta.url), 'utf8')

function renderWorkspace(symbol = 'QQQ'): string {
  return renderToStaticMarkup(createElement(WheelWorkspace, {
    symbol,
    data: emptyData,
    loading: false,
    initialExperienceMode: 'QUICK',
    onRefresh: () => undefined,
    onCreateLeg: async () => undefined,
    onRecordEvent: async () => undefined,
  }))
}

test('Wheel workspace defaults to a six-step beginner guide without dashboard data', () => {
  const html = renderToStaticMarkup(createElement(WheelWorkspace, {
    symbol: 'QQQ',
    data: emptyData,
    loading: false,
    onRefresh: () => undefined,
    onCreateLeg: async () => undefined,
    onRecordEvent: async () => undefined,
  }))

  assert.match(html, /Wheel 学习工具/)
  assert.match(html, /本地模拟账本 · Alpaca 只读行情/)
  assert.match(html, /新建检查/)
  assert.match(html, /进行中/)
  assert.match(html, /历史复盘/)
  assert.match(html, /aria-pressed="true"[^>]*>引导学习/)
  assert.match(html, /aria-pressed="false"[^>]*>快速操作/)
  assert.equal((html.match(/data-wheel-step=/g) ?? []).length, 6)
  assert.match(html, /跟着步骤完成一次 Wheel 练习/)
  assert.match(html, /不是券商订单/)
})

test('Wheel form exposes text status without confirmation checkboxes', () => {
  const html = renderWorkspace('SPY')

  assert.match(html, /role="status" aria-live="polite"/)
  assert.match(html, /检查结果尚未完成/)
  assert.match(html, /确认警告后保存/)
  assert.match(html, /type="submit"[^>]*disabled/)
  assert.match(html, /数据来源与时间/)
  assert.doesNotMatch(html, /type="checkbox"/)
})

test('Wheel form keeps only the six decision inputs in the default section', () => {
  const html = renderWorkspace('SPY')
  const advancedStart = html.indexOf('<details class="wheel-advanced"')
  const coreMarkup = html.slice(0, advancedStart)
  const advancedMarkup = html.slice(advancedStart)

  assert.ok(advancedStart > 0)
  assert.doesNotMatch(html, /<details class="wheel-advanced"[^>]* open/)
  for (const field of ['wheel-symbol', 'wheel-strategy', 'wheel-dte', 'wheel-strike', 'wheel-option', 'wheel-contracts']) {
    assert.match(coreMarkup, new RegExp(`(?:id|for)="${field}"`))
  }
  assert.match(coreMarkup, /权利金 \/ 限价/)
  for (const field of ['wheel-underlying', 'wheel-bid', 'wheel-ask', 'wheel-fees', 'wheel-delta', 'wheel-iv', 'wheel-iv-percentile', 'wheel-market-time']) {
    assert.doesNotMatch(coreMarkup, new RegExp(`(?:id|for)="${field}"`))
    assert.match(advancedMarkup, new RegExp(`(?:id|for)="${field}"`))
  }
  assert.match(advancedMarkup, /高级信息与风险确认/)
  assert.match(advancedMarkup, /id="wheel-delta"[^>]*value=""/)
  assert.match(advancedMarkup, /id="wheel-iv"[^>]*value=""/)
  assert.match(advancedMarkup, /id="wheel-iv-percentile"[^>]*value=""/)
})

test('Quick mode reports candidate totals honestly and exposes the read-only loader', () => {
  const quoteAt = new Date().toISOString()
  const contracts = Array.from({ length: 30 }, (_, index): WheelOptionCandidate => ({
    optionSymbol: `SPY260918P00${600 + index}000`, type: 'put', size: 100, feed: 'indicative',
    strategy: 'CASH_SECURED_PUT', expirationDate: '2026-09-18', dte: 30,
    strikePriceCents: 60000 + index * 100, bidCents: 400, askCents: 420,
    deltaBps: -2000, ivBps: 2800, quoteAt,
  }))
  const html = renderToStaticMarkup(createElement(WheelWorkspace, {
    symbol: 'SPY',
    data: emptyData,
    loading: false,
    initialExperienceMode: 'QUICK',
    options: {
      symbol: 'SPY',
      underlyingPriceCents: 65000,
      marketDataAt: quoteAt,
      feed: 'indicative',
      contracts,
    },
    onLoadOptions: async () => undefined,
    onRefresh: () => undefined,
    onCreateLeg: async () => undefined,
    onRecordEvent: async () => undefined,
  }))

  assert.match(html, /indicative · 30 个符合条件的 Put 候选，显示前 24 个/)
  assert.match(html, /自动获取行情/)
  const optionList = html.match(/<div class="wheel-option-list"[\s\S]*?<\/div>/)?.[0] ?? ''
  assert.equal((optionList.match(/<button/g) ?? []).length, 24)
  assert.doesNotMatch(html, /建议合约/)
})

test('Quick mode never renders contracts belonging to a previous symbol snapshot', () => {
  const html = renderToStaticMarkup(createElement(WheelWorkspace, {
    symbol: 'QQQ', data: emptyData, loading: false, initialExperienceMode: 'QUICK',
    options: {
      symbol: 'SPY', underlyingPriceCents: 65000, marketDataAt: '2026-08-19T14:45:00.000Z', feed: 'indicative',
      contracts: [{
        optionSymbol: 'SPY260918P00600000', type: 'put', size: 100, feed: 'indicative',
        strategy: 'CASH_SECURED_PUT', expirationDate: '2026-09-18', dte: 30,
        strikePriceCents: 60000, bidCents: 400, askCents: 420, deltaBps: -2000,
        ivBps: 2800, quoteAt: '2026-08-19T14:45:00.000Z',
      }],
    },
    onRefresh: () => undefined, onCreateLeg: async () => undefined, onRecordEvent: async () => undefined,
  }))

  assert.doesNotMatch(html, /\$600\.00/)
  assert.doesNotMatch(html, /SPY260918/)
  assert.match(html, /尚未获取当前标的行情/)
})

test('Wheel check details are collapsed behind a useful summary by default', () => {
  const html = renderWorkspace()

  assert.match(html, /<details class="wheel-evaluation"[^>]*>/)
  assert.doesNotMatch(html, /<details class="wheel-evaluation"[^>]* open/)
  assert.match(html, /<summary[^>]*>[\s\S]*检查结果尚未完成[\s\S]*项需要处理/)
  assert.match(html, /展开查看逐项检查/)
  assert.match(html, /wheel-check-block/)
})

test('Wheel workspace renders in-progress and history records when supplied', () => {
  const html = renderToStaticMarkup(createElement(WheelWorkspace, {
    symbol: 'QQQ',
    data: {
      cycles: [{ id: 'cycle-1', symbol: 'QQQ', status: 'PUT_OPEN', createdAt: '2026-08-17T12:00:00.000Z' }],
      legs: [{ id: 'leg-1', cycleId: 'cycle-1', strategy: 'CASH_SECURED_PUT', symbol: 'QQQ', status: 'OPEN', strikePriceCents: 44000, optionPriceCents: 250, contracts: 1, openedAt: '2026-08-17T12:00:00.000Z', profitTargetPriceCents: 125 }],
      settings: undefined,
    },
    loading: false,
    onRefresh: () => undefined,
    onCreateLeg: async () => undefined,
    onRecordEvent: async () => undefined,
  }))

  assert.match(html, /PUT_OPEN/)
  assert.match(html, /QQQ CSP/)
  assert.match(html, /50% 止盈目标/)
  assert.match(html, /leg-1/)
  assert.match(componentSource, /event: 'EXPIRED'/)
  assert.match(componentSource, /记录到期作废/)
})

test('only an OPEN Wheel leg exposes the local observation form and its latest history', () => {
  const leg = { id: 'leg-open', cycleId: 'cycle-1', strategy: 'CASH_SECURED_PUT' as const, symbol: 'QQQ', status: 'OPEN', strikePriceCents: 44_000, optionPriceCents: 250, contracts: 1, openedAt: '2026-08-17T12:00:00.000Z' }
  const observation = {
    id: 'observation-1', legId: leg.id, observedAt: '2026-08-19T14:01:00.000Z',
    ruleVersion: 'wheel-paper-v1', snapshotSha256: 'a'.repeat(64),
    marketDataAt: '2026-08-19T14:00:00.000Z', underlyingPriceCents: 43_750,
    underlyingSource: 'MANUAL' as const, disciplineStatus: 'ON_PLAN' as const, note: '按计划观察',
    metrics: { optionUnrealizedPnlCents: null, stockUnrealizedPnlCents: null, combinedUnrealizedPnlCents: null, targetProgressBps: null, profitTargetReached: null, strikeDistanceBps: -57 },
    flags: [],
  }
  const common = { tab: 'active' as const, onRecordEvent: async () => undefined, onRecordObservation: async () => undefined }
  const openHtml = renderToStaticMarkup(createElement(WheelRecords, {
    ...common, data: { cycles: [], legs: [leg], settings: undefined },
    observationsByLegId: { [leg.id]: [observation] },
  }))
  const closedHtml = renderToStaticMarkup(createElement(WheelRecords, {
    ...common, tab: 'history',
    data: { cycles: [], legs: [{ ...leg, id: 'leg-closed', status: 'CLOSED' }], settings: undefined },
    observationsByLegId: { 'leg-closed': [observation] },
  }))

  assert.match(openHtml, /记录观察/)
  assert.match(openHtml, /最近 7 条观察/)
  assert.doesNotMatch(openHtml, /不会向 Alpaca 发送订单[^]*下单/)
  assert.doesNotMatch(closedHtml, /记录观察/)
})
