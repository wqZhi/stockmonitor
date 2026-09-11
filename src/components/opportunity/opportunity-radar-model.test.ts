import assert from 'node:assert/strict'
import test from 'node:test'

import {
  filterRadarItems,
  opportunityDimensions,
  type RadarFilter,
} from './opportunity-radar-model.ts'
import type { OpportunityListItemDto } from '../../api/opportunity.ts'
import type { TrendListItemDto } from '../../api/trend.ts'

const item = {
  id: 'op-1', ticker: 'TGTX', issuer: 'TG Therapeutics', lifecycle: 'ACTIVE',
  opportunityType: 'CLINICAL_CATALYST', entryState: 'EARLY',
  marketState: 'DELAYED', extensionState: 'UNKNOWN', direction: 'POSITIVE', materiality: 'HIGH',
  referencePrice: 39.74, referencePriceAt: null, acceptedAt: '2026-08-20T12:00:00Z',
  observedAt: '2026-08-20T12:01:00Z', updatedAt: '2026-08-20T12:02:00Z', expiresAt: null,
  phase: 'PHASE_3', resultType: 'TOPLINE', primaryEndpoint: 'MET', safety: 'NO_EXPLICIT_NEW_SIGNAL',
  ruleVersion: 'v1', currentPrice: 40, marketDataAt: '2026-08-20T11:45:00Z',
  candidateReturnPct: null, spyReturnPct: null, spyAdjustedReturnPct: null,
  freshness: 'DELAYED', uncertainty: '行情延迟。',
} satisfies OpportunityListItemDto

const trendItem = {
  id: 'trend-1', ticker: 'MU', issuer: 'Micron Technology', lifecycle: 'ACTIVE',
  opportunityType: 'PRICE_TREND', phase: 'CONFIRMED', evidence: [
    { grade: 'A', dimension: 'STRUCTURE', passed: true, explanation: '均线结构', metrics: {} },
    { grade: 'B', dimension: 'RELATIVE_STRENGTH', passed: true, explanation: '相对强度', metrics: {} },
    { grade: 'C', dimension: 'VOLUME', passed: false, explanation: '成交量', metrics: {} },
    { grade: 'D', dimension: 'BREADTH', passed: true, explanation: '同业广度', metrics: {} },
  ],
  asOfSession: '2026-08-20', updatedAt: '2026-08-21T00:15:00Z', ruleVersion: 'price-trend-v1',
  spyRelativeStrengthPct: 7.4, smhRelativeStrengthPct: 3.1, volumeRatio: 1.22, peerBreadthPct: 68,
  coverage: { observedSessions: 200, requiredSessions: 200, observedPeers: 17, requiredPeers: 20 },
  freshness: 'CURRENT', uncertainty: '仅基于收盘后价格与成交量。',
} satisfies TrendListItemDto

test('filters real catalyst and Watchlist views without manufacturing trend opportunities', () => {
  const expectations: readonly [RadarFilter, number][] = [
    ['ALL', 1], ['CATALYST', 1], ['TREND', 0], ['WATCHLIST', 1],
  ]
  for (const [filter, count] of expectations) {
    assert.equal(filterRadarItems([item], filter, ['tgtx']).length, count)
  }
  assert.equal(filterRadarItems([item], 'WATCHLIST', ['NVDA']).length, 0)
})

test('filters catalyst and price trend records without merging their domain models', () => {
  const items = [item, trendItem] as const
  assert.deepEqual(filterRadarItems(items, 'ALL', []), items)
  assert.deepEqual(filterRadarItems(items, 'CATALYST', []), [item])
  assert.deepEqual(filterRadarItems(items, 'TREND', []), [trendItem])
  assert.deepEqual(filterRadarItems(items, 'WATCHLIST', ['mu']), [trendItem])
  assert.deepEqual(filterRadarItems(items, 'WATCHLIST', ['TGTX', 'MU']), items)
})

test('delayed market data cannot claim market confirmation regardless of state', () => {
  const dimensions = opportunityDimensions({ ...item, marketState: 'CONFIRMED' })
  assert.equal(dimensions.direction, '正向')
  assert.equal(dimensions.strength, '高')
  assert.equal(dimensions.marketConfirmation, '延迟数据，无法确认')
  assert.equal(dimensions.entryState, '无法确认')
  assert.doesNotMatch(Object.values(dimensions).join(' '), /实时|买入|推荐|快速布局|强烈看涨/)
})
