import assert from 'node:assert/strict'
import test from 'node:test'

import { openSignalDatabase } from './database.ts'
import { SqliteDcaPlanRepository, streak } from './dca-plan-repository.ts'

test('plans append, the newest is current, and a month is recorded once with the plan amounts', () => {
  const database = openSignalDatabase(':memory:')
  const repository = new SqliteDcaPlanRepository(database)
  assert.equal(repository.current(), undefined)
  repository.save(1_000, { SPY: 100, QQQ: 0, SMH: 0 }, new Date('2026-10-01T00:00:00Z'))
  const plan = repository.save(1_500, { SPY: 60, QQQ: 30, SMH: 10 }, new Date('2026-10-02T00:00:00Z'))
  assert.equal(repository.current()?.monthlyAmount, 1_500)

  assert.equal(repository.record('2026-10', plan, new Date('2026-10-14T00:00:00Z')), true)
  assert.equal(repository.record('2026-10', plan, new Date('2026-10-15T00:00:00Z')), false)
  assert.deepEqual(repository.log()[0].amounts, { SPY: 900, QQQ: 450, SMH: 150 })
  assert.throws(() => database.exec('DELETE FROM dca_log'), /append-only/)
  assert.throws(() => database.exec('UPDATE dca_plans SET monthly_amount = 1'), /append-only/)
})

test('streak counts back from this month, or from last month if this one is still open', () => {
  assert.equal(streak(['2026-10', '2026-09', '2026-08'], '2026-10'), 3)
  assert.equal(streak(['2026-09', '2026-08'], '2026-10'), 2, 'an unrecorded current month is not yet a break')
  assert.equal(streak(['2026-10', '2026-08'], '2026-10'), 1)
  assert.equal(streak(['2026-01', '2025-12'], '2026-01'), 2, 'crosses the year boundary')
  assert.equal(streak([], '2026-10'), 0)
})
