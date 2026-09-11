/**
 * Which database the radar CLIs write to.
 *
 * Deliberately ignores `OPPORTUNITY_DB_PATH`. That variable points at the SEC clinical
 * and price-trend ledgers, both retired; the commitment ledger and the daily ranking are
 * read by the API through `getSignalDatabase()`, so a CLI honouring it would write
 * commitments the exit check never sees and rankings the page never shows — while both
 * ends reported success. Only an explicit `--db=` overrides, and that exists for tests.
 */
export class RadarArgumentError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'RadarArgumentError'
  }
}

export function resolveRadarDatabasePath(
  argv: readonly string[],
  allowedFlags: readonly string[] = [],
): string | undefined {
  const dbArguments = argv.filter((argument) => argument.startsWith('--db='))
  const unknown = argv.find((argument) => !argument.startsWith('--db=') && !allowedFlags.includes(argument))
  if (unknown !== undefined) throw new RadarArgumentError(`不认识的参数 ${unknown}`)
  if (dbArguments.length > 1) throw new RadarArgumentError('--db= 只能出现一次')
  const value = dbArguments[0]?.slice('--db='.length)
  if (dbArguments.length === 1 && !value) throw new RadarArgumentError('--db= 不能为空')
  return value
}
