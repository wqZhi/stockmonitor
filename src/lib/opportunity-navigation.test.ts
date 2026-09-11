import assert from 'node:assert/strict'
import test from 'node:test'

import { openOpportunityAnalysis } from './opportunity-navigation.ts'

test('adds an unwatched ticker before opening full analysis', async () => {
  const calls: string[] = []
  await openOpportunityAnalysis({ watched: false, opportunityId: 'op-1', ticker: 'TGTX' }, {
    add: async () => { calls.push('add') },
    navigate: () => { calls.push('navigate') },
  })
  assert.deepEqual(calls, ['add', 'navigate'])
})

test('does not navigate when adding the ticker fails', async () => {
  const calls: string[] = []
  await assert.rejects(
    openOpportunityAnalysis({ watched: false, opportunityId: 'op-1', ticker: 'TGTX' }, {
      add: async () => { calls.push('add'); throw new Error('Watchlist unavailable') },
      navigate: () => { calls.push('navigate') },
    }),
    /Watchlist unavailable/,
  )
  assert.deepEqual(calls, ['add'])
})

test('opens analysis immediately for an existing Watchlist ticker', async () => {
  const calls: string[] = []
  await openOpportunityAnalysis({ watched: true, opportunityId: 'op-1', ticker: 'TGTX' }, {
    add: async () => { calls.push('add') },
    navigate: () => { calls.push('navigate') },
  })
  assert.deepEqual(calls, ['navigate'])
})
