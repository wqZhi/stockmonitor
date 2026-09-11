import assert from 'node:assert/strict'
import test from 'node:test'

import { openSignalDatabase } from '../db/database.ts'
import { SqliteOpportunityRepository } from '../db/opportunity-repository.ts'
import type { NormalizedSecSourceItem, FetchedSecDocument } from './sec-source.ts'
import { createOpportunityWorker, runSecOpportunityPoll } from './worker.ts'

const source: NormalizedSecSourceItem = Object.freeze({
  accessionNumber: '0001234567-26-000201',
  cik: '0001234567',
  form: '8-K',
  acceptedAt: '2026-08-20T15:00:00.000Z',
  observedAt: '2026-08-20T15:01:00.000Z',
  documentUrl: 'https://www.sec.gov/Archives/edgar/data/1234567/000123456726000201/clinical.htm',
  companyName: 'ABCD Therapeutics, Inc.',
})

test('polls SEC metadata, fetches bounded documents, and persists a qualified candidate with a checkpoint', async () => {
  const database = openSignalDatabase(':memory:')
  const repository = new SqliteOpportunityRepository(database)
  const calls: string[] = []
  const adapter = {
    fetchFeed: async () => {
      calls.push('feed')
      return [source]
    },
    fetchDocument: async (url: string | URL): Promise<FetchedSecDocument> => {
      calls.push(String(url))
      return Object.freeze({
        documentUrl: source.documentUrl,
        text: 'The Phase 3 topline trial met its primary endpoint with no new safety signal. Trial ID: NCT01234567.',
        contentHash: 'c'.repeat(64),
      })
    },
  }

  const first = await runSecOpportunityPoll({
    repository,
    adapter,
    feedUrl: 'https://www.sec.gov/cgi-bin/browse-edgar?action=getcurrent',
    tickerForCik: () => 'ABCD',
    now: () => new Date('2026-08-20T15:02:00.000Z'),
  })
  assert.equal(first.status, 'COMPLETED')
  assert.equal(first.qualified, 1)
  assert.equal(repository.getLatestCheckpoint('SEC')?.startsWith('sec-feed:'), true)
  assert.deepEqual(calls, ['feed', source.documentUrl])

  const replay = await runSecOpportunityPoll({
    repository,
    adapter,
    feedUrl: 'https://www.sec.gov/cgi-bin/browse-edgar?action=getcurrent',
    tickerForCik: () => 'ABCD',
    now: () => new Date('2026-08-20T15:03:00.000Z'),
  })
  assert.equal(replay.status, 'ALREADY_COMPLETED')
  assert.equal(database.prepare('SELECT COUNT(*) AS count FROM opportunities').get()?.count, 1)
})

test('document failure leaves the SEC checkpoint unchanged and can be retried', async () => {
  const database = openSignalDatabase(':memory:')
  const repository = new SqliteOpportunityRepository(database)
  let shouldFail = true
  const adapter = {
    fetchFeed: async () => [source],
    fetchDocument: async (): Promise<FetchedSecDocument> => {
      if (shouldFail) throw new Error('temporary document failure')
      return Object.freeze({
        documentUrl: source.documentUrl,
        text: 'The Phase 3 topline trial met its primary endpoint with no new safety signal.',
        contentHash: 'd'.repeat(64),
      })
    },
  }

  const failed = await runSecOpportunityPoll({
    repository, adapter,
    feedUrl: 'https://www.sec.gov/cgi-bin/browse-edgar',
    tickerForCik: () => 'ABCD',
    now: () => new Date('2026-08-20T15:02:00.000Z'),
  })
  assert.equal(failed.status, 'FAILED')
  assert.equal(repository.getLatestCheckpoint('SEC'), null)

  shouldFail = false
  const retry = await runSecOpportunityPoll({
    repository, adapter,
    feedUrl: 'https://www.sec.gov/cgi-bin/browse-edgar',
    tickerForCik: () => 'ABCD',
    now: () => new Date('2026-08-20T15:03:00.000Z'),
  })
  assert.equal(retry.status, 'COMPLETED')
  assert.equal(database.prepare('SELECT COUNT(*) AS count FROM opportunities').get()?.count, 1)
  assert.equal(repository.listSourceItems()[0]?.fetchStatus, 'FETCHED')
  assert.equal(repository.listSourceItems()[0]?.fetchedAt, '2026-08-20T15:03:00.000Z')
})

test('start fails fast and leaves the worker stopped when the initial SEC cycle fails', async (context) => {
  const database = openSignalDatabase(':memory:')
  const repository = new SqliteOpportunityRepository(database)
  let feedCalls = 0
  const expected = new Error('SEC request timed out')
  const worker = createOpportunityWorker({
    repository,
    adapter: {
      fetchFeed: async () => {
        feedCalls += 1
        throw expected
      },
      fetchDocument: async () => {
        throw new Error('document fetch should not run')
      },
    },
    feedUrl: 'https://www.sec.gov/cgi-bin/browse-edgar',
    tickerForCik: () => null,
    pollIntervalMs: 100,
  })
  context.after(() => worker.stop())

  await assert.rejects(worker.start(), expected)
  assert.equal(worker.isRunning(), false)
  await delay(150)
  assert.equal(feedCalls, 1)
  await assert.doesNotReject(worker.stop())
})

test('a scheduled SEC failure is reported without an unhandled rejection and later cycles continue', async (context) => {
  const database = openSignalDatabase(':memory:')
  const repository = new SqliteOpportunityRepository(database)
  const errors: unknown[] = []
  const unhandled: unknown[] = []
  let feedCalls = 0
  const onUnhandled = (error: unknown) => unhandled.push(error)
  process.on('unhandledRejection', onUnhandled)
  context.after(() => process.off('unhandledRejection', onUnhandled))

  const worker = createOpportunityWorker({
    repository,
    adapter: {
      fetchFeed: async () => {
        feedCalls += 1
        if (feedCalls === 2) throw new Error('SEC request timed out')
        return []
      },
      fetchDocument: async () => {
        throw new Error('document fetch should not run')
      },
    },
    feedUrl: 'https://www.sec.gov/cgi-bin/browse-edgar',
    tickerForCik: () => null,
    pollIntervalMs: 100,
    onError: (error) => errors.push(error),
  })
  context.after(() => worker.stop())

  assert.equal(await worker.start(), true)
  await waitFor(() => feedCalls >= 3)
  assert.equal(errors.length, 1)
  assert.match(String(errors[0]), /SEC request timed out/)
  assert.deepEqual(unhandled, [])
  assert.equal(worker.isRunning(), true)

  await assert.doesNotReject(worker.stop())
  assert.equal(worker.isRunning(), false)
  const callsAfterStop = feedCalls
  await delay(150)
  assert.equal(feedCalls, callsAfterStop)
})

test('a failing error handler does not break the scheduled SEC loop', async (context) => {
  const database = openSignalDatabase(':memory:')
  const repository = new SqliteOpportunityRepository(database)
  const unhandled: unknown[] = []
  let feedCalls = 0
  const onUnhandled = (error: unknown) => unhandled.push(error)
  process.on('unhandledRejection', onUnhandled)
  context.after(() => process.off('unhandledRejection', onUnhandled))

  const worker = createOpportunityWorker({
    repository,
    adapter: {
      fetchFeed: async () => {
        feedCalls += 1
        if (feedCalls === 2) throw new Error('SEC request timed out')
        return []
      },
      fetchDocument: async () => {
        throw new Error('document fetch should not run')
      },
    },
    feedUrl: 'https://www.sec.gov/cgi-bin/browse-edgar',
    tickerForCik: () => null,
    pollIntervalMs: 100,
    onError: () => {
      throw new Error('logger failed')
    },
  })
  context.after(() => worker.stop())

  assert.equal(await worker.start(), true)
  await waitFor(() => feedCalls >= 3)
  assert.deepEqual(unhandled, [])
  assert.equal(worker.isRunning(), true)

  await assert.doesNotReject(worker.stop())
})

async function waitFor(predicate: () => boolean, timeoutMs = 1_000): Promise<void> {
  const deadline = Date.now() + timeoutMs
  while (!predicate()) {
    if (Date.now() >= deadline) throw new Error('condition was not met before timeout')
    await delay(10)
  }
}

function delay(milliseconds: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, milliseconds))
}
