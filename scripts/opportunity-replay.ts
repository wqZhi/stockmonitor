import { stat, readFile, writeFile } from 'node:fs/promises'
import { pathToFileURL } from 'node:url'

import { openSignalDatabase } from '../server/db/database.ts'
import { SqliteOpportunityRepository } from '../server/db/opportunity-repository.ts'
import {
  parseClinicalReplayManifest,
  replayClinicalManifest,
} from '../server/opportunity/replay.ts'

const MAX_MANIFEST_BYTES = 16 * 1024 * 1024

export interface OpportunityReplayCliOptions {
  readonly manifestPath: string
  readonly databasePath?: string
  readonly reportPath?: string
  readonly now?: string
}

export async function runOpportunityReplay(argv: readonly string[] = process.argv.slice(2)): Promise<number> {
  let options: OpportunityReplayCliOptions
  try {
    options = parseArgs(argv)
  } catch (error) {
    console.error(`[opportunity:replay] ${error instanceof Error ? error.message : 'invalid arguments'}`)
    console.error('用法：npm run opportunity:replay -- --manifest=path [--db=path] [--report=path] [--now=ISO-8601]')
    return 2
  }

  let database: ReturnType<typeof openSignalDatabase> | undefined
  try {
    const manifestJson = await readBoundedManifest(options.manifestPath)
    const manifest = parseClinicalReplayManifest(JSON.parse(manifestJson) as unknown)
    database = openSignalDatabase(options.databasePath)
    const summary = replayClinicalManifest(new SqliteOpportunityRepository(database), manifest, {
      now: options.now,
    })
    const report = Object.freeze({
      generatedAt: new Date().toISOString(),
      manifestPath: options.manifestPath,
      databasePath: options.databasePath ?? 'data/signals.sqlite',
      summary,
    })
    if (options.reportPath) await writeFile(options.reportPath, `${JSON.stringify(report, null, 2)}\n`, 'utf8')
    console.log(JSON.stringify(report, null, 2))
    return summary.status === 'FAILED' || summary.expectationMismatches.length > 0 ? 1 : 0
  } catch (error) {
    console.error(`[opportunity:replay] ${error instanceof Error ? error.message : 'replay failed'}`)
    return 1
  } finally {
    database?.close()
  }
}

function parseArgs(argv: readonly string[]): OpportunityReplayCliOptions {
  let manifestPath: string | undefined
  let databasePath: string | undefined
  let reportPath: string | undefined
  let now: string | undefined
  for (const argument of argv) {
    const [key, ...rest] = argument.split('=')
    const value = rest.join('=').trim()
    if (!value && key !== '--help') throw new Error(`${key} 需要值`)
    switch (key) {
      case '--manifest': manifestPath = value; break
      case '--db': databasePath = value; break
      case '--report': reportPath = value; break
      case '--now': now = value; break
      case '--help': throw new Error('请提供 --manifest；可选 --db、--report、--now')
      default: throw new Error(`未知参数：${key}`)
    }
  }
  if (!manifestPath) throw new Error('缺少 --manifest')
  return Object.freeze({ manifestPath, ...(databasePath ? { databasePath } : {}), ...(reportPath ? { reportPath } : {}), ...(now ? { now } : {}) })
}

async function readBoundedManifest(path: string): Promise<string> {
  const details = await stat(path)
  if (!details.isFile()) throw new Error('manifest 必须是普通文件')
  if (details.size > MAX_MANIFEST_BYTES) throw new Error('manifest exceeds 16 MiB')
  return readFile(path, 'utf8')
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  process.exitCode = await runOpportunityReplay()
}
