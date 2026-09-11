import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'

export type EventType = 'CPI' | 'EMPLOYMENT' | 'FOMC'

export interface CalendarEvent {
  date: string
  type: EventType
  label: string
}

export interface EventCalendar {
  source: string
  updated: string
  events: readonly CalendarEvent[]
}

const CALENDAR_PATH = fileURLToPath(new URL('../../config/event-calendar.json', import.meta.url))

let cached: EventCalendar | undefined

/**
 * CPI/Employment/FOMC dates are pre-announced by BLS/OMB/the Fed a year in advance, so a
 * static yearly file (see config/event-calendar.json for sources) is more reliable here
 * than depending on a live calendar API — refresh this file once a year.
 */
export function loadEventCalendar(path: string = CALENDAR_PATH): EventCalendar {
  if (path !== CALENDAR_PATH) return JSON.parse(readFileSync(path, 'utf-8')) as EventCalendar
  cached ??= JSON.parse(readFileSync(CALENDAR_PATH, 'utf-8')) as EventCalendar
  return cached
}
