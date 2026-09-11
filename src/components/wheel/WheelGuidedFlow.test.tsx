import assert from 'node:assert/strict'
import test from 'node:test'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'

import type { WheelOptionCandidate } from '../../api/wheelMarket.ts'
import type { CandidateView, LearningSummary, WheelGuidedStepId } from '../../features/wheel/guided.ts'
import { WheelGuidedFlow } from './WheelGuidedFlow.tsx'

const contract: WheelOptionCandidate = {
  optionSymbol: 'QQQ260918P00667000', type: 'put', size: 100, feed: 'indicative',
  strategy: 'CASH_SECURED_PUT', expirationDate: '2026-09-18', dte: 30,
  strikePriceCents: 66_700, bidCents: 424, askCents: 429, deltaBps: -1_520,
  ivBps: 2_800, quoteAt: '2026-08-19T14:00:00.000Z',
}

const candidateView: CandidateView = {
  visible: [contract], totalEligible: 30, staleCount: 0,
  countLabel: '30 个符合条件的 Put 候选，显示前 24 个',
  selectedOptionSymbol: contract.optionSymbol,
}

const learningSummary: LearningSummary = {
  capital: {
    requiredCents: 6_670_000, buyingPowerCents: 10_000_000,
    sufficient: true, label: '需要占用约 $66,700.00，占账户购买力 66.70%',
  },
  scenarios: [
    { title: '上涨或横盘', detail: '期权到期时可能不被指派。' },
    { title: '跌破行权价', detail: '你可能需要按行权价买入 100 股。' },
    { title: '提前管理', detail: '到达计划条件时可以记录平仓。' },
  ],
  disclaimer: '这里只是本地模拟，不保证收益。',
}

function render(step: WheelGuidedStepId, overrides: Record<string, unknown> = {}): string {
  return renderToStaticMarkup(createElement(WheelGuidedFlow, {
    step,
    symbol: 'QQQ',
    strategy: 'CASH_SECURED_PUT',
    candidateView,
    learningSummary,
    selectedContract: contract,
    loading: false,
    canContinue: true,
    submitting: false,
    onSymbolChange: () => undefined,
    onStrategyChange: () => undefined,
    onSelectContract: () => undefined,
    onBack: () => undefined,
    onNext: () => undefined,
    onSave: () => undefined,
    onLoadOptions: () => undefined,
    onSwitchQuick: () => undefined,
    ...overrides,
  }))
}

test('guided flow always exposes six accessible progress steps and one current lesson', () => {
  const html = render('CHOOSE_SYMBOL')

  assert.equal((html.match(/data-wheel-step=/g) ?? []).length, 6)
  assert.equal((html.match(/aria-current="step"/g) ?? []).length, 1)
  assert.equal((html.match(/class="wheel-guided-lesson"/g) ?? []).length, 1)
  assert.match(html, /第 2 步，共 6 步/)
  assert.match(html, /100 股/)
  assert.match(html, /愿意持有/)
})

test('strategy lesson explains CSP and Covered Call in plain Chinese', () => {
  const html = render('CHOOSE_STRATEGY')

  assert.match(html, /现金担保 Put（CSP）/)
  assert.match(html, /Covered Call（CC）/)
  assert.match(html, /先有 100 股/)
})

test('contract lesson shows honest count, capped candidates, and selected state', () => {
  const many = Array.from({ length: 24 }, (_, index) => ({
    ...contract,
    optionSymbol: `${contract.optionSymbol}-${index}`,
    strikePriceCents: contract.strikePriceCents + index * 100,
  }))
  const html = render('CHOOSE_CONTRACT', {
    candidateView: {
      ...candidateView,
      visible: many,
      selectedOptionSymbol: many[3].optionSymbol,
    },
  })

  assert.match(html, /30 个符合条件的 Put 候选，显示前 24 个/)
  assert.equal((html.match(/class="wheel-guided-candidate(?: |")/g) ?? []).length, 24)
  assert.equal((html.match(/aria-pressed="true"/g) ?? []).length, 1)
  assert.match(html, /wheel-guided-candidate is-selected/)
})

test('capital lesson never turns unknown amounts into zero dollars', () => {
  const html = render('UNDERSTAND_TRADE', {
    learningSummary: {
      ...learningSummary,
      capital: {
        requiredCents: null, buyingPowerCents: null, sufficient: null,
        label: '待完整输入后计算资金占用',
      },
    },
    selectedContract: undefined,
  })

  assert.match(html, /待完整输入后计算资金占用/)
  assert.doesNotMatch(html, /\$0(?:\.00)?/)
})

test('simulation lesson presents exactly three scenarios', () => {
  const html = render('SIMULATE')

  assert.equal((html.match(/data-wheel-scenario=/g) ?? []).length, 3)
  for (const scenario of learningSummary.scenarios) assert.match(html, new RegExp(scenario.title))
})

test('review step labels local-only save and states the Alpaca boundary', () => {
  const html = render('REVIEW')

  assert.match(html, />保存到本地模拟账本</)
  assert.match(html, /不会出现在 Alpaca 订单列表/)
  assert.match(html, /不会向 Alpaca 发送订单/)
  assert.match(html, /切换到快速操作/)
})

test('loading and error states remain actionable and navigation honors disabled state', () => {
  const html = render('CHOOSE_CONTRACT', {
    loading: true,
    error: '行情暂时不可用',
    canContinue: false,
  })

  assert.match(html, /role="alert"/)
  assert.match(html, /行情暂时不可用/)
  assert.match(html, /获取中/)
  assert.match(html, /下一步[^<]*<\/button>/)
  assert.match(html, /disabled=""/)
})
