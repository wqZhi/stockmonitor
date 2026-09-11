export const NYSE_CALENDAR_VERSION = 'NYSE-2026-2028-v1' as const

export type NyseDayStatus = 'OPEN' | 'CLOSED' | 'UNKNOWN'
export type NyseSessionType = 'REGULAR' | 'EARLY_CLOSE' | 'HOLIDAY' | 'WEEKEND' | 'OUT_OF_RANGE'

export interface NyseTradingDay {
  readonly calendarVersion: typeof NYSE_CALENDAR_VERSION
  readonly date: string
  readonly status: NyseDayStatus
  readonly sessionType: NyseSessionType
  readonly openTimeEt?: '09:30'
  readonly closeTimeEt?: '13:00' | '16:00'
  readonly reason?: string
}

export interface NyseSessionWindow {
  readonly openAt: string
  readonly closeAt: string
}

interface CalendarDate {
  readonly year: number
  readonly month: number
  readonly day: number
}

const MIN_YEAR = 2026
const MAX_YEAR = 2028
const DATE_PATTERN = /^(\d{4})-(\d{2})-(\d{2})$/

const EARLY_CLOSE_REASONS: Readonly<Record<string, string>> = Object.freeze({
  '2026-11-27': 'Day after Thanksgiving',
  '2026-12-24': 'Christmas Eve',
  '2027-11-26': 'Day after Thanksgiving',
  '2028-07-03': 'Day before Independence Day',
  '2028-11-24': 'Day after Thanksgiving',
})

const newYorkDateTime = new Intl.DateTimeFormat('en-US', {
  timeZone: 'America/New_York',
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
  hour: '2-digit',
  minute: '2-digit',
  second: '2-digit',
  hourCycle: 'h23',
})

function pad(value: number): string {
  return String(value).padStart(2, '0')
}

function formatDate({ year, month, day }: CalendarDate): string {
  return `${year}-${pad(month)}-${pad(day)}`
}

function parseDate(value: string): CalendarDate | undefined {
  const match = DATE_PATTERN.exec(value)
  if (!match) return undefined

  const parsed = {
    year: Number(match[1]),
    month: Number(match[2]),
    day: Number(match[3]),
  }
  const date = new Date(Date.UTC(parsed.year, parsed.month - 1, parsed.day))
  const isValid = date.getUTCFullYear() === parsed.year
    && date.getUTCMonth() === parsed.month - 1
    && date.getUTCDate() === parsed.day

  return isValid ? parsed : undefined
}

function utcDate(year: number, month: number, day: number): Date {
  return new Date(Date.UTC(year, month - 1, day))
}

function dateFromUtc(value: Date): CalendarDate {
  return {
    year: value.getUTCFullYear(),
    month: value.getUTCMonth() + 1,
    day: value.getUTCDate(),
  }
}

function nthWeekday(year: number, month: number, weekday: number, ordinal: number): CalendarDate {
  const first = utcDate(year, month, 1)
  const offset = (weekday - first.getUTCDay() + 7) % 7
  return { year, month, day: 1 + offset + ((ordinal - 1) * 7) }
}

function lastWeekday(year: number, month: number, weekday: number): CalendarDate {
  const finalDay = new Date(Date.UTC(year, month, 0))
  const offset = (finalDay.getUTCDay() - weekday + 7) % 7
  return { year, month, day: finalDay.getUTCDate() - offset }
}

function nearestWeekday(year: number, month: number, day: number): CalendarDate {
  const holiday = utcDate(year, month, day)
  const weekday = holiday.getUTCDay()
  if (weekday === 6) holiday.setUTCDate(holiday.getUTCDate() - 1)
  if (weekday === 0) holiday.setUTCDate(holiday.getUTCDate() + 1)
  return dateFromUtc(holiday)
}

// Anonymous Gregorian algorithm; NYSE observes Good Friday two days before Easter.
function easterSunday(year: number): CalendarDate {
  const a = year % 19
  const b = Math.floor(year / 100)
  const c = year % 100
  const d = Math.floor(b / 4)
  const e = b % 4
  const f = Math.floor((b + 8) / 25)
  const g = Math.floor((b - f + 1) / 3)
  const h = ((19 * a) + b - d - g + 15) % 30
  const i = Math.floor(c / 4)
  const k = c % 4
  const l = (32 + (2 * e) + (2 * i) - h - k) % 7
  const m = Math.floor((a + (11 * h) + (22 * l)) / 451)
  const month = Math.floor((h + l - (7 * m) + 114) / 31)
  const day = ((h + l - (7 * m) + 114) % 31) + 1
  return { year, month, day }
}

function shiftDate(value: CalendarDate, days: number): CalendarDate {
  const date = utcDate(value.year, value.month, value.day)
  date.setUTCDate(date.getUTCDate() + days)
  return dateFromUtc(date)
}

function holidayEntries(year: number): ReadonlyArray<readonly [string, string]> {
  const easter = easterSunday(year)
  const newYearsDay = utcDate(year, 1, 1)
  // NYSE does not move a Saturday New Year's holiday to the preceding Friday.
  const observedNewYear = newYearsDay.getUTCDay() === 0
    ? shiftDate({ year, month: 1, day: 1 }, 1)
    : { year, month: 1, day: 1 }

  return [
    [formatDate(observedNewYear), "New Year's Day"],
    [formatDate(nthWeekday(year, 1, 1, 3)), 'Martin Luther King Jr. Day'],
    [formatDate(nthWeekday(year, 2, 1, 3)), "Washington's Birthday"],
    [formatDate(shiftDate(easter, -2)), 'Good Friday'],
    [formatDate(lastWeekday(year, 5, 1)), 'Memorial Day'],
    [formatDate(nearestWeekday(year, 6, 19)), 'Juneteenth National Independence Day'],
    [formatDate(nearestWeekday(year, 7, 4)), 'Independence Day'],
    [formatDate(nthWeekday(year, 9, 1, 1)), 'Labor Day'],
    [formatDate(nthWeekday(year, 11, 4, 4)), 'Thanksgiving Day'],
    [formatDate(nearestWeekday(year, 12, 25)), 'Christmas Day'],
  ]
}

function holidayReason(year: number, date: string): string | undefined {
  return holidayEntries(year).find(([holiday]) => holiday === date)?.[1]
}

function closedDay(date: string, sessionType: 'HOLIDAY' | 'WEEKEND', reason: string): NyseTradingDay {
  return {
    calendarVersion: NYSE_CALENDAR_VERSION,
    date,
    status: 'CLOSED',
    sessionType,
    reason,
  }
}

export function getNyseTradingDay(date: string): NyseTradingDay {
  const parsed = parseDate(date)
  if (!parsed || parsed.year < MIN_YEAR || parsed.year > MAX_YEAR) {
    return {
      calendarVersion: NYSE_CALENDAR_VERSION,
      date,
      status: 'UNKNOWN',
      sessionType: 'OUT_OF_RANGE',
      reason: `Calendar coverage is limited to ${MIN_YEAR}-${MAX_YEAR}`,
    }
  }

  const weekday = utcDate(parsed.year, parsed.month, parsed.day).getUTCDay()
  if (weekday === 0 || weekday === 6) return closedDay(date, 'WEEKEND', 'Weekend')

  const holiday = holidayReason(parsed.year, date)
  if (holiday) return closedDay(date, 'HOLIDAY', holiday)

  const earlyCloseReason = EARLY_CLOSE_REASONS[date]
  return {
    calendarVersion: NYSE_CALENDAR_VERSION,
    date,
    status: 'OPEN',
    sessionType: earlyCloseReason ? 'EARLY_CLOSE' : 'REGULAR',
    openTimeEt: '09:30',
    closeTimeEt: earlyCloseReason ? '13:00' : '16:00',
    ...(earlyCloseReason ? { reason: earlyCloseReason } : {}),
  }
}

export function isNyseTradingDay(date: string): boolean {
  return getNyseTradingDay(date).status === 'OPEN'
}

function zonedDateTimeToUtc(date: CalendarDate, time: string): Date {
  const [hour, minute] = time.split(':').map(Number)
  const approximateUtc = Date.UTC(date.year, date.month - 1, date.day, hour, minute)
  const parts = Object.fromEntries(
    newYorkDateTime.formatToParts(new Date(approximateUtc)).map((part) => [part.type, part.value]),
  )
  const representedAsUtc = Date.UTC(
    Number(parts.year),
    Number(parts.month) - 1,
    Number(parts.day),
    Number(parts.hour),
    Number(parts.minute),
    Number(parts.second),
  )
  const timeZoneOffset = representedAsUtc - approximateUtc
  return new Date(approximateUtc - timeZoneOffset)
}

export function getNyseSessionWindow(date: string): NyseSessionWindow | undefined {
  const day = getNyseTradingDay(date)
  const parsed = parseDate(date)
  if (day.status !== 'OPEN' || !day.openTimeEt || !day.closeTimeEt || !parsed) return undefined

  return {
    openAt: zonedDateTimeToUtc(parsed, day.openTimeEt).toISOString(),
    closeAt: zonedDateTimeToUtc(parsed, day.closeTimeEt).toISOString(),
  }
}
