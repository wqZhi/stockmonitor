import assert from 'node:assert/strict'
import test from 'node:test'

import { parseTrendSoakArgs } from './soak-cli.ts'

test('trend soak requires an explicitly isolated trend-soak sqlite database', () => {
  const parsed = parseTrendSoakArgs([
    '--db=data/my-trend-soak.sqlite', '--from=2026-05-01', '--to=2026-08-21',
  ], '/workspace')
  assert.equal(parsed.databasePath, '/workspace/data/my-trend-soak.sqlite')
  assert.equal(parsed.from, '2026-05-01')
  assert.equal(parsed.to, '2026-08-21')
  assert.throws(() => parseTrendSoakArgs([
    '--db=data/opportunity-radar-live.sqlite', '--from=2026-05-01', '--to=2026-08-21',
  ], '/workspace'))
  assert.throws(() => parseTrendSoakArgs([
    '--db=data/trend-soak.sqlite', '--from=2026-08-21', '--to=2026-05-01',
  ], '/workspace'))
})

test('trend soak accepts descriptive isolated names and rejects normalized invalid dates', () => {
  const parsed = parseTrendSoakArgs([
    '--db=data/opportunity-trend-validation-soak.sqlite', '--from=2023-01-03', '--to=2026-08-24',
  ], '/workspace')
  assert.equal(parsed.databasePath, '/workspace/data/opportunity-trend-validation-soak.sqlite')
  assert.throws(() => parseTrendSoakArgs([
    '--db=data/opportunity-trend-validation-soak.sqlite', '--from=2023-02-31', '--to=2023-03-01',
  ], '/workspace'))
})
