import type { ChartPoint } from '../../src/api/dashboard.ts'
import type { CoreAssetId } from '../../src/types.ts'
import {
  SIGNAL_EXECUTION_SLIPPAGE_BPS,
  SIGNAL_OUTCOME_METHOD_VERSION,
  type SignalLogEntry,
} from '../db/signal-log.ts'
import { getNyseSessionWindow, isNyseTradingDay } from './nyse-calendar.ts'
import { firstRegularOpenAfter } from './execution-time.ts'

const CONTRIBUTION_AMOUNT = 100
const SLIPPAGE_BPS = SIGNAL_EXECUTION_SLIPPAGE_BPS
/** How many matured signals it takes before the radar side is statistically worth reading. */
const REQUIRED_SAMPLES = 20
/**
 * How many monthly contributions the passive side needs. Deliberately NOT REQUIRED_SAMPLES:
 * that is a sample count, and feeding it here silently meant "20 calendar months". Under a
 * cohort that restarts on every ruleVersion bump — and versions have been turning over every
 * few weeks — a two-year gate can never be reached. Twelve is one full year of entry points,
 * which is at least attainable if the rules hold still.
 */
const REQUIRED_CONTRIBUTIONS = 12

export type ComparisonStatus = 'UNAVAILABLE' | 'RESEARCHING' | 'PRELIMINARY' | 'CALIBRATING' | 'MATURE'

export interface ComparisonEntry {
  readonly signalId: number
  readonly decidedAt: string
  readonly executedAt: string
  readonly rawOpen: number
  readonly executionPrice: number
}

export interface ComparisonPortfolio {
  readonly contributed: number
  readonly invested: number
  readonly cash: number
  readonly units: number
  readonly fees: number
  readonly totalValue: number
  readonly returnPct?: number
}

export interface ContributionComparison {
  readonly status: ComparisonStatus
  readonly methodVersion: 'monthly-extra-v2' | 'monthly-extra-v3' | 'monthly-extra-v4'
  readonly ruleVersion: string
  readonly asOf: string
  readonly cohortStartedAt?: string
  readonly confirmedCount: number
  readonly executedCount: number
  readonly maturedSampleCount?: number
  readonly pendingCount: number
  readonly requiredSamples: number
  readonly requiredContributions: number
  readonly contributions: number
  readonly contributionAmount: number
  readonly slippageBps: number
  readonly windowStart?: string
  readonly windowEnd?: string
  readonly entries: readonly ComparisonEntry[]
  readonly radar: ComparisonPortfolio
  readonly fixedDca: ComparisonPortfolio
  readonly differencePctPoints?: number
  readonly conclusionAllowed: boolean
}

interface ComparisonInput {
  readonly asset: CoreAssetId
  readonly ruleVersion: string
  readonly signals: readonly SignalLogEntry[]
  readonly dailyBars: readonly ChartPoint[]
  readonly asOf: Date
  readonly cohortStartedAt?: string
}

interface ExecutableEntry extends ComparisonEntry {
  readonly barIndex: number
}

const EMPTY_PORTFOLIO: ComparisonPortfolio = {
  contributed: 0,
  invested: 0,
  cash: 0,
  units: 0,
  fees: 0,
  totalValue: 0,
}

export function buildContributionComparison(input: ComparisonInput): ContributionComparison {
  if (Number.isNaN(input.asOf.getTime())) throw new Error('比较截止时间无效')
  const bars = [...input.dailyBars]
    .filter((bar) => isCompletedBar(bar, input.asOf))
    .sort((left, right) => left.timestamp.localeCompare(right.timestamp))
  const eligibleSignals = input.signals
    .filter((signal) => signal.asset === input.asset
      && signal.ruleVersion === input.ruleVersion
      && new Date(signal.loggedAt).getTime() <= input.asOf.getTime()
      && new Date(signal.marketDataAt).getTime() <= new Date(signal.loggedAt).getTime())
    .sort((left, right) => left.loggedAt.localeCompare(right.loggedAt))

  const cohortStartedAt = input.cohortStartedAt ?? eligibleSignals[0]?.loggedAt
  const validCohortStart = cohortStartedAt !== undefined
    && Number.isFinite(new Date(cohortStartedAt).getTime())
    && new Date(cohortStartedAt).getTime() <= input.asOf.getTime()
  const base = {
    methodVersion: 'monthly-extra-v4' as const,
    ruleVersion: input.ruleVersion,
    asOf: input.asOf.toISOString(),
    ...(validCohortStart ? { cohortStartedAt } : {}),
    requiredSamples: REQUIRED_SAMPLES,
    requiredContributions: REQUIRED_CONTRIBUTIONS,
    contributionAmount: CONTRIBUTION_AMOUNT,
    slippageBps: SLIPPAGE_BPS,
  }
  if (bars.length < 2 || !hasCompleteTradingCalendar(bars) || !validCohortStart) {
    return {
      ...base,
      status: bars.length < 2 || !hasCompleteTradingCalendar(bars) ? 'UNAVAILABLE' : 'RESEARCHING',
      confirmedCount: 0,
      executedCount: 0,
      maturedSampleCount: 0,
      pendingCount: 0,
      contributions: 0,
      entries: [],
      radar: EMPTY_PORTFOLIO,
      fixedDca: EMPTY_PORTFOLIO,
      conclusionAllowed: false,
    }
  }

  const startMonth = monthKey(cohortStartedAt)
  const contributionBars = firstBarOfEachMonth(bars).filter(({ bar }) => monthKey(bar.timestamp) > startMonth)
  const firstContribution = contributionBars[0]
  const confirmed = independentConfirmedEpisodes(eligibleSignals).filter((signal) => signal.direction === 'BUY')
  const fundedConfirmations = confirmed.filter((signal) => firstContribution === undefined
    || nyDateKey(signal.loggedAt) >= nyDateKey(firstContribution.bar.timestamp))
  const executable = fundedConfirmations
    .map((signal) => matchNextTradingDayBar(signal, bars))
    .filter((entry): entry is ExecutableEntry => entry !== undefined)
  const independentExecutable = [...new Map(executable.map((entry) => [entry.executedAt, entry])).values()]
  const latestClose = bars.at(-1)?.close ?? 0
  const dca = simulateDca(contributionBars, latestClose)
  const radarSimulation = simulateRadar(contributionBars, independentExecutable, latestClose)
  const radar = radarSimulation.portfolio
  const executedCount = radarSimulation.entries.length
  const maturedSampleCount = confirmed.filter(isMaturedSignal).length
  const conclusionAllowed = maturedSampleCount >= REQUIRED_SAMPLES && contributionBars.length >= REQUIRED_CONTRIBUTIONS
  const status = comparisonStatus(maturedSampleCount, bars.length)
  const radarReturn = returnPct(radar.totalValue, radar.contributed)
  const dcaReturn = returnPct(dca.totalValue, dca.contributed)

  return {
    ...base,
    status,
    confirmedCount: confirmed.length,
    executedCount,
    maturedSampleCount,
    pendingCount: confirmed.length - executedCount,
    contributions: contributionBars.length,
    windowStart: firstContribution?.bar.timestamp,
    windowEnd: bars.at(-1)?.timestamp,
    entries: radarSimulation.entries.map(({ barIndex: _barIndex, ...entry }) => entry),
    radar: { ...radar, ...(conclusionAllowed ? { returnPct: radarReturn } : {}) },
    fixedDca: { ...dca, ...(conclusionAllowed ? { returnPct: dcaReturn } : {}) },
    ...(conclusionAllowed ? { differencePctPoints: round(radarReturn - dcaReturn) } : {}),
    conclusionAllowed,
  }
}

function hasCompleteTradingCalendar(bars: readonly ChartPoint[]): boolean {
  const dates = new Set(bars.map((bar) => nyDateKey(bar.timestamp)))
  const first = bars[0] && nyDateKey(bars[0].timestamp)
  const last = bars.at(-1) && nyDateKey(bars.at(-1)?.timestamp ?? '')
  if (!first || !last) return false
  const cursor = new Date(`${first}T12:00:00.000Z`)
  const end = new Date(`${last}T12:00:00.000Z`)
  while (cursor.getTime() <= end.getTime()) {
    const key = cursor.toISOString().slice(0, 10)
    if (isNyseTradingDay(key) && !dates.has(key)) return false
    cursor.setUTCDate(cursor.getUTCDate() + 1)
  }
  return true
}

function isCompletedBar(bar: ChartPoint, asOf: Date): boolean {
  if (!Number.isFinite(bar.open) || !Number.isFinite(bar.close)) return false
  const session = getNyseSessionWindow(nyDateKey(bar.timestamp))
  return session !== undefined && new Date(session.closeAt).getTime() <= asOf.getTime()
}

function firstBarOfEachMonth(bars: readonly ChartPoint[]) {
  const seen = new Set<string>()
  return bars.flatMap((bar, barIndex) => {
    const month = monthKey(bar.timestamp)
    if (seen.has(month)) return []
    seen.add(month)
    return [{ bar, barIndex }]
  })
}

function matchNextTradingDayBar(signal: SignalLogEntry, bars: readonly ChartPoint[]): ExecutableEntry | undefined {
  // A decision cannot execute before it was logged and observable. marketDataAt is
  // deliberately not an execution anchor because delayed inputs must never backfill trades.
  const executableSession = firstRegularOpenAfter(signal.loggedAt)
  if (executableSession === undefined) return undefined
  const barIndex = bars.findIndex((bar) => nyDateKey(bar.timestamp) === executableSession.sessionDate)
  const bar = bars[barIndex]
  if (!bar || bar.open === undefined) return undefined
  return {
    signalId: signal.id,
    decidedAt: signal.loggedAt,
    executedAt: executableSession.openAt,
    rawOpen: bar.open,
    executionPrice: round(bar.open * (1 + SLIPPAGE_BPS / 10_000), 4),
    barIndex,
  }
}

function isMaturedSignal(signal: SignalLogEntry): boolean {
  const outcome = signal.outcomes['5d']
  return outcome.methodVersion === SIGNAL_OUTCOME_METHOD_VERSION
    && outcome.resolvedAt !== undefined
    && outcome.returnPct !== undefined
    && Number.isFinite(outcome.returnPct)
}

function simulateDca(
  contributionBars: readonly { readonly bar: ChartPoint; readonly barIndex: number }[],
  latestClose: number,
): ComparisonPortfolio {
  const units = contributionBars.reduce((total, { bar }) => total + CONTRIBUTION_AMOUNT / effectivePrice(bar.open ?? bar.close), 0)
  const fees = contributionBars.reduce((total, { bar }) => total + impliedSlippage(CONTRIBUTION_AMOUNT, bar.open ?? bar.close), 0)
  const contributed = contributionBars.length * CONTRIBUTION_AMOUNT
  return portfolio(contributed, contributed, 0, units, fees, latestClose)
}

function simulateRadar(
  contributionBars: readonly { readonly bar: ChartPoint; readonly barIndex: number }[],
  entries: readonly ExecutableEntry[],
  latestClose: number,
): { readonly portfolio: ComparisonPortfolio; readonly entries: readonly ExecutableEntry[] } {
  const contributionsByIndex = new Map(contributionBars.map(({ barIndex }) => [barIndex, CONTRIBUTION_AMOUNT]))
  const entriesByIndex = new Set(entries.map(({ barIndex }) => barIndex))
  const lastIndex = Math.max(
    ...contributionBars.map(({ barIndex }) => barIndex),
    ...entries.map(({ barIndex }) => barIndex),
    0,
  )
  let cash = 0
  let units = 0
  let invested = 0
  let fees = 0
  const filledEntries: ExecutableEntry[] = []
  const entryPriceByIndex = new Map(entries.map((entry) => [entry.barIndex, entry.rawOpen]))
  for (let index = 0; index <= lastIndex; index += 1) {
    cash += contributionsByIndex.get(index) ?? 0
    const entry = entries.find((candidate) => candidate.barIndex === index)
    const rawOpen = entryPriceByIndex.get(index)
    if (!entriesByIndex.has(index) || cash <= 0 || rawOpen === undefined) continue
    units += cash / effectivePrice(rawOpen)
    fees += impliedSlippage(cash, rawOpen)
    invested += cash
    cash = 0
    if (entry !== undefined) filledEntries.push(entry)
  }
  const contributed = contributionBars.length * CONTRIBUTION_AMOUNT
  return { portfolio: portfolio(contributed, invested, cash, units, fees, latestClose), entries: filledEntries }
}

function independentConfirmedEpisodes(signals: readonly SignalLogEntry[]): SignalLogEntry[] {
  let activeDirection: SignalLogEntry['direction'] | undefined
  const episodes: SignalLogEntry[] = []
  for (const signal of signals) {
    if (activeDirection !== undefined && signal.direction !== activeDirection) activeDirection = undefined
    if (signal.stage === 'INVALIDATED') {
      activeDirection = undefined
      continue
    }
    if (signal.stage !== 'CONFIRMED' || activeDirection !== undefined) continue
    activeDirection = signal.direction
    episodes.push(signal)
  }
  return episodes
}

function portfolio(
  contributed: number,
  invested: number,
  cash: number,
  units: number,
  fees: number,
  latestClose: number,
): ComparisonPortfolio {
  return {
    contributed: round(contributed),
    invested: round(invested),
    cash: round(cash),
    units: round(units, 6),
    fees: round(fees, 4),
    totalValue: round((units * latestClose) + cash),
  }
}

function effectivePrice(rawOpen: number): number {
  return rawOpen * (1 + SLIPPAGE_BPS / 10_000)
}

function impliedSlippage(amount: number, rawOpen: number): number {
  const units = amount / effectivePrice(rawOpen)
  return units * (effectivePrice(rawOpen) - rawOpen)
}

function comparisonStatus(samples: number, barCount: number): ComparisonStatus {
  if (barCount < 2) return 'UNAVAILABLE'
  if (samples < 20) return 'RESEARCHING'
  if (samples < 50) return 'PRELIMINARY'
  if (samples < 100) return 'CALIBRATING'
  return 'MATURE'
}

function returnPct(totalValue: number, contributed: number): number {
  return contributed > 0 ? round(((totalValue / contributed) - 1) * 100) : 0
}

function nyDateKey(timestamp: string): string {
  return new Intl.DateTimeFormat('en-CA', {
    timeZone: 'America/New_York',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(new Date(timestamp))
}

function monthKey(timestamp: string): string {
  return nyDateKey(timestamp).slice(0, 7)
}

function round(value: number, decimals = 2): number {
  const factor = 10 ** decimals
  return Math.round((value + Number.EPSILON) * factor) / factor
}
