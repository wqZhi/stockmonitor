import { getNyseSessionWindow, getNyseTradingDay } from '../market/nyse-calendar.ts'

const HEALTH_INTERVAL_MILLISECONDS = 5 * 60_000
const OPENING_GRACE_MILLISECONDS = 2 * 60_000
const REPORT_DELAY_MILLISECONDS = 20 * 60_000
const NEW_YORK_DATE = new Intl.DateTimeFormat('en-CA', {
  timeZone: 'America/New_York',
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
})

export interface ShadowAutomationState {
  readonly lastHealthBucket?: number
  readonly reportedDates: readonly string[]
  readonly researchedDates?: readonly string[]
}

export interface ShadowAutomationPlan {
  readonly runHealth: boolean
  readonly reportDate?: string
  readonly researchDate?: string
  readonly state: ShadowAutomationState
}

export function planShadowAutomation(
  now: Date,
  state: ShadowAutomationState,
): ShadowAutomationPlan {
  const timestamp = now.getTime()
  if (!Number.isFinite(timestamp)) return { runHealth: false, state: copyState(state) }

  const date = NEW_YORK_DATE.format(now)
  const tradingDay = getNyseTradingDay(date)
  const session = getNyseSessionWindow(date)
  if (tradingDay.status !== 'OPEN' || !session) {
    return { runHealth: false, state: copyState(state) }
  }

  const openAt = Date.parse(session.openAt)
  const closeAt = Date.parse(session.closeAt)
  const healthBucket = Math.floor(timestamp / HEALTH_INTERVAL_MILLISECONDS)
  const inHealthWindow = timestamp >= openAt + OPENING_GRACE_MILLISECONDS && timestamp < closeAt
  const runHealth = inHealthWindow && healthBucket !== state.lastHealthBucket
  const reportDue = timestamp >= closeAt + REPORT_DELAY_MILLISECONDS
    && !state.reportedDates.includes(date)
  const researchDue = timestamp >= closeAt + REPORT_DELAY_MILLISECONDS
    && !(state.researchedDates ?? []).includes(date)
  const reportedDates = reportDue ? [...state.reportedDates, date] : [...state.reportedDates]
  const researchedDates = researchDue ? [...(state.researchedDates ?? []), date] : [...(state.researchedDates ?? [])]

  return {
    runHealth,
    ...(reportDue ? { reportDate: date } : {}),
    ...(researchDue ? { researchDate: date } : {}),
    state: Object.freeze({
      ...(runHealth ? { lastHealthBucket: healthBucket } : { lastHealthBucket: state.lastHealthBucket }),
      reportedDates: Object.freeze(reportedDates),
      researchedDates: Object.freeze(researchedDates),
    }),
  }
}

function copyState(state: ShadowAutomationState): ShadowAutomationState {
  return Object.freeze({
    lastHealthBucket: state.lastHealthBucket,
    reportedDates: Object.freeze([...state.reportedDates]),
    researchedDates: Object.freeze([...(state.researchedDates ?? [])]),
  })
}
