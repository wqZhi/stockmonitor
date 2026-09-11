import assert from 'node:assert/strict'
import test from 'node:test'

import type { DashboardApiResponse } from '../../src/api/dashboard.ts'
import { loadRuleConfig } from '../config/rules.ts'
import { openSignalDatabase } from '../db/database.ts'
import { SqlitePersonalizationRepository } from '../db/personalization-repository.ts'
import { SqliteWatchlistRepository } from '../db/watchlist-repository.ts'
import { PersonalizationService, PersonalizationServiceError } from './service.ts'

const request = {
  requestId: '123e4567-e89b-42d3-a456-426614174000', symbol: 'SPY', investmentMethod: 'DCA' as const,
  baseContributionCents: 1_000, portfolioValueCents: 1_000_000, currentPositionBps: 1_000,
  targetPositionBps: 2_000, cashLimitCents: 10_000, riskTolerance: 'BALANCED' as const,
  maxSingleContributionBps: null,
}

function dashboard(quality: 'GOOD' | 'STALE' | 'MISSING' | 'CONFLICTED' = 'GOOD'): DashboardApiResponse {
  return {
    success: true,
    meta: { status: 'live', generatedAt: '2026-08-14T19:56:00.000Z', delayedByMinutes: 15,
      marketSession: '交易中', providers: [] },
    assets: [{ id: 'SPY', name: 'SPY', price: '100', change: '0%', changeDirection: 'up', direction: 'BUY',
      stage: 'CONFIRMED', confirmations: 2, confirmationsRequired: 2, source: 'official', updated: 'now', votes: [] }],
    shadowDiagnostics: { SPY: { legacy: { direction: 'BUY', stage: 'CONFIRMED' }, candidate: { direction: 'SELL', stage: 'INVALIDATED' },
      matchesLegacy: false, differences: [], userOutputSource: 'LEGACY', evaluationStatus: 'COMPUTED',
      dataQuality: { status: quality, allowsNewConfirmation: quality === 'GOOD', confidencePenalty: 0,
        blockingKeys: [], proxyKeys: [], observations: [] }, capabilityCoverage: 'FULL', ruleValidationStatus: 'PRELIMINARY',
      candidateObservation: { marketDataAt: '2026-08-14T19:55:00.000Z', votes: [] } } } as never,
    pulseMetrics: [], quickViews: {} as never, detailsByAsset: {} as never, charts: {} as never,
    chartSignals: {} as never, contributionComparison: {} as never, signalLog: [], leverageRisk: {} as never,
  }
}

test('service uses official legacy direction while persisting candidate observation only as the input watermark', async () => {
  const database = openSignalDatabase(':memory:')
  database.prepare("UPDATE watchlist_items SET rule_validation_status = 'PRELIMINARY' WHERE symbol = 'SPY'").run()
  const repository = new SqlitePersonalizationRepository(database)
  const service = new PersonalizationService(repository, new SqliteWatchlistRepository(database),
    async () => dashboard(), loadRuleConfig, () => new Date('2026-08-14T20:00:00.000Z'))
  const result = await service.recommend(request)
  assert.equal(result.created, true)
  assert.equal((result.data.decision as { multiplierBps: number }).multiplierBps, 12_500)
  const stored = repository.findRecommendationByRequestId(request.requestId)!
  assert.equal(stored.marketSnapshot.direction, 'BUY')
  assert.equal(stored.marketSnapshot.marketDataAt, '2026-08-14T19:55:00.000Z')
  assert.equal((stored.inputSnapshot as { symbol: string }).symbol, 'SPY')

  await assert.rejects(service.recommend({ ...request, symbol: 'QQQ' }),
    (error: unknown) => error instanceof PersonalizationServiceError && error.code === 'CONFLICTING_REQUEST')
  database.close()
})

test('service blocks missing/conflicted market quality and degrades explicit STALE quality', async () => {
  for (const status of ['MISSING', 'CONFLICTED'] as const) {
    const database = openSignalDatabase(':memory:')
    const service = new PersonalizationService(new SqlitePersonalizationRepository(database), new SqliteWatchlistRepository(database),
      async () => dashboard(status), loadRuleConfig, () => new Date('2026-08-14T20:00:00.000Z'))
    await assert.rejects(service.recommend(request),
      (error: unknown) => error instanceof PersonalizationServiceError && error.code === 'STALE_OR_UNAVAILABLE_MARKET')
    database.close()
  }
  const database = openSignalDatabase(':memory:')
  database.prepare("UPDATE watchlist_items SET rule_validation_status = 'PRELIMINARY' WHERE symbol = 'SPY'").run()
  const service = new PersonalizationService(new SqlitePersonalizationRepository(database), new SqliteWatchlistRepository(database),
    async () => dashboard('STALE'), loadRuleConfig, () => new Date('2026-08-14T20:00:00.000Z'))
  const result = await service.recommend(request)
  assert.equal((result.data.decision as { multiplierBps: number }).multiplierBps, 10_000)
  database.close()
})

test('ineligible and unsupported defaults never expose the global personal profile', () => {
  const database = openSignalDatabase(':memory:')
  const repository = new SqlitePersonalizationRepository(database)
  repository.saveInputs({ investmentMethod: 'DCA', baseContributionCents: 50_000, portfolioValueCents: 5_000_000,
    cashLimitCents: 100_000, riskTolerance: 'BALANCED', maxSingleContributionBps: null },
  { symbol: 'SPY', currentPositionBps: 1_000, targetPositionBps: 2_000 }, '2026-08-14T20:00:00.000Z')
  database.prepare(`INSERT INTO watchlist_items (watchlist_id, symbol, display_name, asset_type, is_core_asset,
    is_pinned, sort_order, capability_coverage, rule_validation_status, assessment_reasons_json, assessed_at, created_at)
    VALUES ('default', 'IWM', 'IWM ETF', 'BROAD_MARKET_ETF', 0, 0, 3, 'QUOTE_ONLY', 'UNVALIDATED', '[]', ?, ?)`).run(
      '2026-08-14T20:00:00.000Z', '2026-08-14T20:00:00.000Z')
  const service = new PersonalizationService(repository, new SqliteWatchlistRepository(database),
    async () => dashboard(), loadRuleConfig, () => new Date('2026-08-14T20:00:00.000Z'))
  for (const symbol of ['IWM', 'AAPL']) {
    const result = service.getDefault(symbol)
    assert.equal(result.eligibility.eligible, false)
    assert.equal(result.profile, null)
    assert.equal(result.assetPreference, null)
    assert.equal(result.latestDecision, null)
  }
  database.close()
})
