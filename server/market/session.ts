import { getNyseTradingDay } from './nyse-calendar.ts'

export type MarketSession = '盘前' | '交易中' | '盘后' | '休市'

export function marketSession(now: Date): MarketSession {
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone: 'America/New_York',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
  }).formatToParts(now)
  const value = Object.fromEntries(parts.map((part) => [part.type, part.value]))
  const tradingDay = getNyseTradingDay(`${value.year}-${value.month}-${value.day}`)
  if (tradingDay.status !== 'OPEN') return '休市'
  const minutes = Number(value.hour) * 60 + Number(value.minute)
  if (minutes < 9 * 60 + 30) return '盘前'
  const closeMinutes = tradingDay.closeTimeEt === '13:00' ? 13 * 60 : 16 * 60
  if (minutes < closeMinutes) return '交易中'
  return '盘后'
}
