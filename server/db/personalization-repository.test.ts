import assert from 'node:assert/strict'
import test from 'node:test'

import { openSignalDatabase } from './database.ts'
import { SqlitePersonalizationRepository } from './personalization-repository.ts'

test('v11 creates additive personalization tables', () => {
  const database = openSignalDatabase(':memory:')
  const version = database.prepare('SELECT version FROM schema_migrations WHERE version = 11').get() as { version: number }
  assert.equal(version.version, 11)
  for (const table of ['user_profiles', 'user_asset_preferences', 'action_recommendations']) {
    const row = database.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name = ?").get(table) as { name: string }
    assert.equal(row.name, table)
  }
  database.close()
})

test('repository saves defaults and returns an immutable recommendation for duplicate requestId', () => {
  const database = openSignalDatabase(':memory:')
  const repository = new SqlitePersonalizationRepository(database)
  repository.saveInputs({
    investmentMethod: 'DCA', baseContributionCents: 100_000, portfolioValueCents: 10_000_000,
    cashLimitCents: 200_000, riskTolerance: 'BALANCED', maxSingleContributionBps: null,
  }, { symbol: 'SPY', currentPositionBps: 1_000, targetPositionBps: 2_000 }, '2026-08-14T20:00:00.000Z')
  assert.equal(repository.getDefaults('SPY').profile?.baseContributionCents, 100_000)
  assert.equal(repository.getDefaults('SPY').profile?.maxSingleContributionBps, null)
  assert.equal(repository.getDefaults('SPY').preference?.targetPositionBps, 2_000)

  const stored = repository.saveRecommendation({
    id: 'rec-1', requestId: '123e4567-e89b-42d3-a456-426614174000', symbol: 'SPY', generatedAt: '2026-08-14T20:00:00.000Z',
    status: 'RECOMMENDED', action: 'BASE', multiplierBps: 10_000, recommendedAmountCents: 100_000,
    projectedPositionBps: 1_089, reasons: ['基础定投'], constraints: [], tranchePlan: [{ percentBps: 10_000, amountCents: 100_000, condition: '按既定计划执行' }],
    inputSnapshot: { baseContributionCents: 100_000 }, marketSnapshot: { source: 'OFFICIAL_DASHBOARD' }, ruleSnapshot: { ruleVersion: 'v0.3' }, snapshotSha256: 'a'.repeat(64),
  })
  const duplicate = repository.saveRecommendation({ ...stored, id: 'rec-2', recommendedAmountCents: 0 })
  assert.equal(duplicate.id, 'rec-1')
  assert.equal(duplicate.recommendedAmountCents, 100_000)
  database.close()
})

test('atomic persistence rolls back profile and recommendation together', () => {
  const database = openSignalDatabase(':memory:')
  const repository = new SqlitePersonalizationRepository(database)
  database.exec("CREATE TRIGGER fail_preference BEFORE INSERT ON user_asset_preferences BEGIN SELECT RAISE(ABORT, 'forced'); END")
  assert.throws(() => repository.persistInputsAndRecommendation(
    { investmentMethod: 'DCA', baseContributionCents: 100, portfolioValueCents: 10_000,
      cashLimitCents: 100, riskTolerance: 'BALANCED', maxSingleContributionBps: null },
    { symbol: 'SPY', currentPositionBps: 100, targetPositionBps: 200 },
    { id: 'rec', requestId: '123e4567-e89b-42d3-a456-426614174000', symbol: 'SPY', generatedAt: '2026-08-15T00:00:00.000Z',
      status: 'RECOMMENDED', action: 'BASE', multiplierBps: 10_000, recommendedAmountCents: 100,
      projectedPositionBps: 200, reasons: [], constraints: [], tranchePlan: [], inputSnapshot: {},
      marketSnapshot: {}, ruleSnapshot: {}, snapshotSha256: 'b'.repeat(64) }, '2026-08-15T00:00:00.000Z'))
  assert.equal(repository.getDefaults('SPY').profile, undefined)
  assert.equal(repository.findRecommendationByRequestId('123e4567-e89b-42d3-a456-426614174000'), undefined)
  database.close()
})
