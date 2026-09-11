import { existsSync, lstatSync } from 'node:fs'
import { basename, resolve } from 'node:path'

export interface TrendSoakArgs {
  readonly databasePath: string
  readonly from: string
  readonly to: string
}

export function parseTrendSoakArgs(args: readonly string[], cwd: string = process.cwd()): TrendSoakArgs {
  const values = new Map<string, string>()
  for (const argument of args) {
    const separator = argument.indexOf('=')
    const key = separator < 0 ? argument : argument.slice(0, separator)
    const value = separator < 0 ? '' : argument.slice(separator + 1).trim()
    if (!['--db', '--from', '--to'].includes(key) || !value || values.has(key)) {
      throw new Error('soak arguments must contain unique --db, --from and --to values')
    }
    values.set(key, value)
  }
  if (values.size !== 3) throw new Error('soak requires --db, --from and --to')
  const databasePath = resolve(cwd, values.get('--db') as string)
  const fileName = basename(databasePath).toLowerCase()
  if (!fileName.includes('trend') || !fileName.includes('soak') || !fileName.endsWith('.sqlite')
    || fileName === 'opportunity-radar-live.sqlite' || fileName === 'signals.sqlite') {
    throw new Error('soak database must be an isolated *trend*soak*.sqlite file')
  }
  if (existsSync(databasePath) && lstatSync(databasePath).isSymbolicLink()) {
    throw new Error('soak database cannot be a symbolic link')
  }
  const from = values.get('--from') as string
  const to = values.get('--to') as string
  validateDate(from)
  validateDate(to)
  if (from > to) throw new Error('soak date range must be ascending')
  return Object.freeze({ databasePath, from, to })
}

function validateDate(value: string): void {
  const parsed = new Date(`${value}T00:00:00.000Z`)
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)
    || Number.isNaN(parsed.valueOf())
    || parsed.toISOString().slice(0, 10) !== value) throw new Error('soak dates must be YYYY-MM-DD')
}
