import { stat, readFile, lstat } from 'node:fs/promises'
import { basename, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'

import { openSignalDatabase } from '../server/db/database.ts'
import { SqliteOpportunityRepository } from '../server/db/opportunity-repository.ts'
import { createSecTickerMapLoader, createSecTickerResolver } from '../server/opportunity/sec-ticker-map.ts'
import { parseClinicalReplayManifest } from '../server/opportunity/replay.ts'
import { runRealTickerHistoricalSoak } from '../server/opportunity/soak.ts'
import { AlpacaProvider } from '../server/providers/alpaca.ts'

const DEFAULT_MANIFEST = 'fixtures/opportunity-radar/clinical-replay-sec-official-expansion.json'
const DEFAULT_SAMPLE = 'sec-tgtx-enhance-2026-pos'
const DEFAULT_DATABASE = 'data/opportunity-radar-soak.sqlite'
const DEFAULT_NOW = '2026-06-05T20:30:00.000Z'
const MAX_MANIFEST_BYTES = 16 * 1024 * 1024
const MAX_PATH_LENGTH = 4_096

export interface OpportunitySoakCliOptions {
  readonly manifestPath: string
  readonly sampleId: string
  readonly databasePath: string
  readonly now: string
}

export function parseOpportunitySoakArgs(argv: readonly string[]): OpportunitySoakCliOptions {
  let manifestPath = DEFAULT_MANIFEST
  let sampleId = DEFAULT_SAMPLE
  let databasePath = DEFAULT_DATABASE
  let now = DEFAULT_NOW
  for (const argument of argv) {
    const [key, ...rest] = argument.split('=')
    const value = rest.join('=').trim()
    if (!value && key !== '--help') throw new Error(`${key} 需要值`)
    switch (key) {
      case '--manifest': manifestPath = boundedValue(value, '--manifest', MAX_PATH_LENGTH); break
      case '--sample': sampleId = boundedValue(value, '--sample', 200); break
      case '--db': databasePath = boundedValue(value, '--db', MAX_PATH_LENGTH); break
      case '--now':
        if (!Number.isFinite(Date.parse(value))) throw new Error('--now 必须是有效 ISO-8601 时间')
        now = new Date(value).toISOString()
        break
      case '--help': throw new Error('可选参数：--manifest、--sample、--db、--now')
      default: throw new Error(`未知参数：${key}`)
    }
  }
  assertIsolatedDatabasePath(databasePath)
  return Object.freeze({ manifestPath, sampleId, databasePath, now })
}

export async function runOpportunitySoak(argv: readonly string[] = process.argv.slice(2)): Promise<number> {
  let options: OpportunitySoakCliOptions
  try {
    loadEnvFile()
    options = parseOpportunitySoakArgs(argv)
    await assertSafeDatabaseTarget(options.databasePath)
  } catch (error) {
    console.error(`[opportunity:soak] ${safeMessage(error, 'invalid arguments')}`)
    console.error('用法：npm run opportunity:soak -- [--manifest=path] [--sample=id] [--db=*soak*.sqlite] [--now=ISO-8601]')
    return 2
  }

  let database: ReturnType<typeof openSignalDatabase> | undefined
  try {
    const userAgent = requiredEnvironment('SEC_USER_AGENT')
    const manifestText = await readBoundedManifest(options.manifestPath)
    const manifest = parseClinicalReplayManifest(JSON.parse(manifestText) as unknown)
    const officialRecords = await createSecTickerMapLoader({ userAgent }).load()
    const tickerResolver = createSecTickerResolver(officialRecords)
    database = openSignalDatabase(options.databasePath)
    const provider = new AlpacaProvider({
      keyId: process.env.ALPACA_API_KEY_ID ?? process.env.ALPACA_KEY_ID,
      secretKey: process.env.ALPACA_API_SECRET_KEY ?? process.env.ALPACA_SECRET_KEY,
    })
    const summary = await runRealTickerHistoricalSoak({
      repository: new SqliteOpportunityRepository(database),
      provider,
      manifest,
      sampleId: options.sampleId,
      tickerForCik: tickerResolver.tickerForCik,
      now: new Date(options.now),
    })
    console.log(JSON.stringify({
      generatedAt: new Date().toISOString(),
      status: 'PASSED',
      mode: 'SHADOW_HISTORICAL_SOAK',
      databasePath: options.databasePath,
      mappingSource: 'SEC_OFFICIAL',
      eventTimePrecision: options.manifestPath === DEFAULT_MANIFEST ? 'DAY' : 'UNVERIFIED',
      performanceUse: 'CALIBRATION_ONLY',
      ...summary,
    }, null, 2))
    return 0
  } catch (error) {
    console.error(`[opportunity:soak] ${safeMessage(error, 'historical soak failed')}`)
    return 1
  } finally {
    database?.close()
  }
}

function loadEnvFile(): void {
  try {
    process.loadEnvFile?.('.env')
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error
  }
}

function requiredEnvironment(name: string): string {
  const value = process.env[name]?.trim()
  if (!value) throw new Error(`缺少环境变量 ${name}`)
  return value
}

function boundedValue(value: string, name: string, maxLength: number): string {
  if (value.length === 0 || value.length > maxLength || value.includes('\0')) throw new Error(`${name} 无效`)
  return value
}

function assertIsolatedDatabasePath(path: string): void {
  const filename = basename(path).toLowerCase()
  if (!filename.includes('soak') || !filename.endsWith('.sqlite')) {
    throw new Error('--db 必须是隔离的 soak SQLite（文件名需包含 soak 并以 .sqlite 结尾）')
  }
}

async function assertSafeDatabaseTarget(path: string): Promise<void> {
  const target = resolve(path)
  const protectedTargets = [resolve('data/signals.sqlite'), resolve('data/opportunity-radar-live.sqlite')]
  if (protectedTargets.includes(target)) throw new Error('--db 不得指向 live 数据库')
  try {
    const details = await lstat(target)
    if (details.isSymbolicLink() || !details.isFile()) throw new Error('--db 必须是普通 SQLite 文件且不能是符号链接')
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error
  }
}

async function readBoundedManifest(path: string): Promise<string> {
  const details = await stat(path)
  if (!details.isFile()) throw new Error('manifest 必须是普通文件')
  if (details.size > MAX_MANIFEST_BYTES) throw new Error('manifest exceeds 16 MiB')
  return readFile(path, 'utf8')
}

function safeMessage(error: unknown, fallback: string): string {
  if (!(error instanceof Error)) return fallback
  return error.message.slice(0, 500)
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  process.exitCode = await runOpportunitySoak()
}
