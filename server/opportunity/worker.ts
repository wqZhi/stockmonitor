import { createHash } from 'node:crypto'

import type { SqliteOpportunityRepository } from '../db/opportunity-repository.ts'
import type { FetchedSecDocument, NormalizedSecSourceItem, SecSourceAdapter } from './sec-source.ts'
import { replayClinicalManifest, type ClinicalReplaySummary } from './replay.ts'

export interface OpportunityPollAdapter {
  readonly fetchFeed: SecSourceAdapter['fetchFeed']
  readonly fetchDocument: (documentUrl: string | URL) => Promise<FetchedSecDocument>
}

export interface SecOpportunityPollConfig {
  readonly repository: SqliteOpportunityRepository
  readonly adapter: OpportunityPollAdapter
  readonly feedUrl: string | URL
  readonly tickerForCik: (cik: string) => string | null | undefined
  readonly now?: () => Date
  readonly runId?: string
}

export interface OpportunityWorkerConfig extends SecOpportunityPollConfig {
  readonly pollIntervalMs?: number
  readonly onError?: (error: unknown) => void
}

export interface OpportunityWorker {
  readonly runOnce: () => Promise<ClinicalReplaySummary>
  readonly start: () => Promise<boolean>
  readonly stop: () => Promise<void>
  readonly isRunning: () => boolean
}

const DEFAULT_POLL_INTERVAL_MS = 60_000
const MAX_BACKOFF_FAILURES = 3

/** One bounded SEC feed → document → deterministic clinical replay cycle. */
export async function runSecOpportunityPoll(config: SecOpportunityPollConfig): Promise<ClinicalReplaySummary> {
  const now = config.now ?? (() => new Date())
  const observedAt = now()
  const sourceItems = await config.adapter.fetchFeed(config.feedUrl, observedAt)
  const checkpoint = checkpointForFeed(sourceItems)
  const replayItems = []
  for (const sourceItem of sourceItems) {
    try {
      const document = await config.adapter.fetchDocument(sourceItem.documentUrl)
      replayItems.push({
        sourceItem,
        text: document.text,
        contentHash: document.contentHash,
        ticker: safeTicker(config.tickerForCik(sourceItem.cik)),
        issuer: sourceItem.companyName,
        sourceVerified: true,
      })
    } catch {
      replayItems.push({
        sourceItem,
        text: '',
        ticker: safeTicker(config.tickerForCik(sourceItem.cik)),
        issuer: sourceItem.companyName,
        sourceVerified: false,
      })
    }
  }
  return replayClinicalManifest(config.repository, {
    version: 1,
    checkpoint,
    items: Object.freeze(replayItems),
  }, {
    now: observedAt,
    ...(config.runId ? { runId: config.runId } : {}),
  })
}

export function createOpportunityWorker(config: OpportunityWorkerConfig): OpportunityWorker {
  const interval = validateInterval(config.pollIntervalMs ?? DEFAULT_POLL_INTERVAL_MS)
  let running = false
  let timer: ReturnType<typeof setTimeout> | undefined
  let inFlight: Promise<ClinicalReplaySummary | undefined> | undefined
  let consecutiveBackgroundFailures = 0

  const schedule = () => {
    if (!running || timer !== undefined) return
    const backoffMultiplier = 2 ** Math.min(consecutiveBackgroundFailures, MAX_BACKOFF_FAILURES)
    timer = setTimeout(() => {
      timer = undefined
      void runCycle('background')
    }, interval * backoffMultiplier)
  }

  const runCycle = async (mode: 'startup' | 'background'): Promise<ClinicalReplaySummary | undefined> => {
    if (!running || inFlight) return inFlight
    const cycle = runSecOpportunityPoll(config)
      .then((summary) => {
        if (mode === 'background') consecutiveBackgroundFailures = 0
        return summary
      })
      .catch((error) => {
        if (mode === 'startup') throw error
        consecutiveBackgroundFailures = Math.min(consecutiveBackgroundFailures + 1, MAX_BACKOFF_FAILURES)
        try {
          config.onError?.(error)
        } catch {
          // Error observers must not turn a handled polling failure back into
          // an unhandled rejection that terminates the long-running worker.
        }
        return undefined
      })
      .finally(() => {
        inFlight = undefined
        schedule()
      })
    inFlight = cycle
    return cycle
  }

  return {
    runOnce: async () => runSecOpportunityPoll(config),
    start: async () => {
      if (running) return false
      running = true
      try {
        await runCycle('startup')
        return true
      } catch (error) {
        running = false
        if (timer !== undefined) {
          clearTimeout(timer)
          timer = undefined
        }
        throw error
      }
    },
    stop: async () => {
      running = false
      if (timer !== undefined) {
        clearTimeout(timer)
        timer = undefined
      }
      await inFlight?.catch(() => undefined)
    },
    isRunning: () => running,
  }
}

function checkpointForFeed(items: readonly NormalizedSecSourceItem[]): string {
  const material = items
    .map((item) => `${item.accessionNumber}|${item.acceptedAt}|${item.form}`)
    .sort()
    .join('\n')
  return `sec-feed:${createHash('sha256').update(material).digest('hex').slice(0, 32)}`
}

function safeTicker(value: string | null | undefined): string | null {
  if (typeof value !== 'string') return null
  const ticker = value.trim().toUpperCase()
  return /^[A-Z][A-Z0-9.-]{0,9}$/.test(ticker) ? ticker : null
}

function validateInterval(value: number): number {
  if (!Number.isSafeInteger(value) || value < 100) throw new Error('pollIntervalMs must be an integer >= 100')
  return value
}
