import type { CalendarEvent } from '../config/eventCalendar.ts'

export interface NearbyEvent {
  event: CalendarEvent
  daysAway: number
}

/** Finds the soonest calendar event that is today or within `windowDays` ahead (never looks backward). */
export function findNearbyEvent(
  events: readonly CalendarEvent[],
  now: Date,
  windowDays = 2,
): NearbyEvent | undefined {
  const today = nyDateString(now)
  const upcoming = events
    .map((event) => ({ event, daysAway: daysBetween(today, event.date) }))
    .filter(({ daysAway }) => daysAway >= 0 && daysAway <= windowDays)
    .sort((a, b) => a.daysAway - b.daysAway)

  return upcoming[0]
}

function nyDateString(date: Date): string {
  return new Intl.DateTimeFormat('en-CA', { timeZone: 'America/New_York' }).format(date)
}

function daysBetween(fromISODate: string, toISODate: string): number {
  const from = Date.parse(`${fromISODate}T00:00:00Z`)
  const to = Date.parse(`${toISODate}T00:00:00Z`)
  return Math.round((to - from) / 86_400_000)
}
