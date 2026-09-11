import { getNyseSessionWindow } from './nyse-calendar.ts'

export interface ExecutableSessionOpen {
  readonly sessionDate: string
  readonly openAt: string
}

const newYorkDate = new Intl.DateTimeFormat('en-CA', {
  timeZone: 'America/New_York',
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
})

/** Returns the first regular NYSE open strictly after a decision became observable. */
export function firstRegularOpenAfter(decidedAt: string): ExecutableSessionOpen | undefined {
  const decision = new Date(decidedAt)
  if (Number.isNaN(decision.getTime())) return undefined

  const firstDate = newYorkDate.format(decision)
  const cursor = new Date(`${firstDate}T12:00:00.000Z`)
  for (let offset = 0; offset <= 14; offset += 1) {
    const candidate = new Date(cursor)
    candidate.setUTCDate(candidate.getUTCDate() + offset)
    const sessionDate = candidate.toISOString().slice(0, 10)
    const session = getNyseSessionWindow(sessionDate)
    if (session !== undefined && new Date(session.openAt).getTime() > decision.getTime()) {
      return { sessionDate, openAt: session.openAt }
    }
  }
  return undefined
}
