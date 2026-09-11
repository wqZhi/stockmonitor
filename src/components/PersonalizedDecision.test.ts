import assert from 'node:assert/strict'
import test from 'node:test'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'

import { derivePersonalizationFormValues, PersonalizedDecision } from './PersonalizedDecision.tsx'
import type { PersonalizationData } from '../api/personalization.ts'
import type { WatchlistItem } from '../api/watchlist.ts'

const coreItem = {
  symbol: 'SPY', displayName: 'SPDR S&P 500 ETF Trust', isCoreAsset: true,
  assessment: { capabilityCoverage: 'FULL', ruleValidationStatus: 'UNVALIDATED' },
} as unknown as WatchlistItem

const dynamicItem = {
  symbol: 'IWM', displayName: 'iShares Russell 2000 ETF', isCoreAsset: false,
  assessment: { capabilityCoverage: 'QUOTE_ONLY', ruleValidationStatus: 'UNVALIDATED' },
} as unknown as WatchlistItem

const singleStockItem = {
  symbol: 'AAPL', displayName: 'Apple Inc.', assetType: 'SINGLE_STOCK', isCoreAsset: false,
  assessment: { capabilityCoverage: 'PARTIAL', ruleValidationStatus: 'UNVALIDATED', reasons: ['单股第一阶段不输出完整买卖结论'] },
} as unknown as WatchlistItem

const data = {
  profile: {
    investmentMethod: 'DCA', baseContributionCents: 100_000, portfolioValueCents: 5_000_000, cashLimitCents: 150_000,
    riskTolerance: 'BALANCED', maxSingleContributionBps: 250,
  },
  assetPreference: { symbol: 'SPY', currentPositionBps: 2_000, targetPositionBps: 3_000 },
  latestDecision: {
    id: 'decision-1', requestId: '123e4567-e89b-42d3-a456-426614174000', symbol: 'SPY', status: 'RECOMMENDED', action: 'BASE',
    multiplierBps: 10_000, recommendedAmountCents: 100_000, projectedAllocationBps: 2_157,
    projectedPositionBps: 2_157, reasons: ['长期定投纪律仍然有效。'],
    constraints: ['规则未验证，增强投入已锁定', '未超过本期现金上限'],
    tranchePlan: [{ percentBps: 10_000, amountCents: 100_000, condition: '按既定计划执行' }],
    stale: false, market: { source: 'OFFICIAL_DASHBOARD', generatedAt: '2026-08-14T19:55:00Z', direction: 'BUY', stage: 'CONFIRMED', ruleValidationStatus: 'UNVALIDATED', ruleVersion: 'v0.3-mvp' },
    snapshotSha256: 'a'.repeat(64), generatedAt: '2026-08-14T20:00:00Z',
  },
} as unknown as PersonalizationData

test('paper mode renders an accessible complete form and explicit non-trading boundary', () => {
  const html = renderToStaticMarkup(createElement(PersonalizedDecision, {
    item: coreItem, data, loading: false, submitting: false, isHistorical: false,
    onRefresh: async () => undefined, onSubmit: async () => undefined,
  }))

  assert.match(html, /个性化决策/)
  assert.match(html, /Paper Mode/)
  assert.match(html, /仅保存在本机，不连接券商，也不会下单/)
  for (const id of ['investment-mode', 'base-amount', 'portfolio-value', 'current-allocation', 'target-allocation', 'cash-limit', 'risk-preference', 'max-single-contribution']) {
    assert.match(html, new RegExp(`<label[^>]*for="${id}"`))
  }
  assert.match(html, /保存并生成纸面建议/)
  assert.match(html, /仅维持基础定投/)
  assert.match(html, /1\.00×/)
  assert.match(html, /\$1,000\.00/)
  assert.match(html, /预计仓位/)
  assert.match(html, /为什么不是更高/)
  assert.match(html, /为什么不是更低/)
  assert.match(html, /v0\.3-mvp/)
  assert.match(html, /增强投入已锁定/)
})

test('dynamic ETF renders an unavailable explanation and no misleading form', () => {
  const html = renderToStaticMarkup(createElement(PersonalizedDecision, {
    item: dynamicItem, loading: false, submitting: false, isHistorical: false,
    onRefresh: async () => undefined, onSubmit: async () => undefined,
  }))
  assert.match(html, /暂不能生成纸面建议/)
  assert.match(html, /QUOTE_ONLY/)
  assert.doesNotMatch(html, /<form/)
})

test('single stock stays locked out of paper recommendations while partial analysis is unvalidated', () => {
  const html = renderToStaticMarkup(createElement(PersonalizedDecision, {
    item: singleStockItem, loading: false, submitting: false, isHistorical: false,
    onRefresh: async () => undefined, onSubmit: async () => undefined,
  }))
  assert.match(html, /AAPL 暂不能生成纸面建议/)
  assert.match(html, /PARTIAL/)
  assert.match(html, /单股第一阶段不输出完整买卖结论/)
  assert.doesNotMatch(html, /<form/)
})

test('failed refresh keeps the previous decision but marks it historical', () => {
  const html = renderToStaticMarkup(createElement(PersonalizedDecision, {
    item: coreItem, data, loading: false, submitting: false, isHistorical: true, error: '读取失败',
    onRefresh: async () => undefined, onSubmit: async () => undefined,
  }))
  assert.match(html, /role="alert"/)
  assert.match(html, /历史纸面建议/)
  assert.match(html, /读取失败/)
  assert.match(html, /仅维持基础定投/)
})

test('switching to a core ETF without saved defaults clears every prior form field', () => {
  assert.deepEqual(derivePersonalizationFormValues(undefined, 'QQQ'), {
    investmentMethod: 'DCA', baseContribution: '', portfolioValue: '', currentPosition: '',
    targetPosition: '', cashLimit: '', riskTolerance: 'BALANCED', maxSingleContribution: '',
  })
})

test('global profile survives a symbol switch but asset weights never leak across ETFs', () => {
  const switchedData = {
    profile: {
      investmentMethod: 'DCA', baseContributionCents: 100_000, portfolioValueCents: 5_000_000,
      cashLimitCents: 150_000, riskTolerance: 'CONSERVATIVE', maxSingleContributionBps: null,
    },
    assetPreference: { symbol: 'SPY', currentPositionBps: 2_000, targetPositionBps: 3_000 },
  } as unknown as PersonalizationData

  assert.deepEqual(derivePersonalizationFormValues(switchedData, 'QQQ'), {
    investmentMethod: 'DCA', baseContribution: '1000.00', portfolioValue: '50000.00',
    currentPosition: '', targetPosition: '', cashLimit: '1500.00', riskTolerance: 'CONSERVATIVE',
    maxSingleContribution: '',
  })
})
