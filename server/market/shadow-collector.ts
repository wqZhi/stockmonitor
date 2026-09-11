import type { DatabaseSync } from 'node:sqlite'

import { CORE_ASSET_IDS } from '../../src/types.ts'
import type { RuleConfig } from '../config/rules.ts'
import type { RecordShadowEvaluationInput } from '../db/shadow-log.ts'
import { AlpacaProvider } from '../providers/alpaca.ts'
import type { IndexReading } from '../providers/massive.ts'
import { MassiveProvider } from '../providers/massive.ts'
import type { BarsBySymbol, ProviderResult } from '../providers/types.ts'
import { evaluateCoreMarketBatch } from './dashboard-service.ts'

const SUPPORT_ASSETS = ['IWM', 'RSP', 'HYG', 'LQD', 'TLT', 'UUP', 'XLK', 'XLU', 'XLY', 'XLP'] as const
const DAILY_SYMBOLS = [...CORE_ASSET_IDS, ...SUPPORT_ASSETS] as const

interface AlpacaBarsReader {
  readonly getBars: (
    symbols: readonly string[],
    timeframe: '5Min' | '1Day',
    start: Date,
    end: Date,
  ) => Promise<ProviderResult<BarsBySymbol>>
}

interface VolatilityIndexReader {
  readonly getVolatilityIndices: (
    start: Date,
    end: Date,
  ) => Promise<ProviderResult<readonly IndexReading[]>>
}

export interface ShadowCollectorProviders {
  readonly alpaca: AlpacaBarsReader
  readonly massive: VolatilityIndexReader
}

interface CollectShadowEvaluationsInput {
  readonly db: DatabaseSync
  readonly evaluatedAt: Date
  readonly rules: RuleConfig
  readonly providers: ShadowCollectorProviders
}

export interface ShadowEvaluationCollection {
  readonly evaluations: readonly RecordShadowEvaluationInput[]
  readonly inputWatermark: string
}

export async function collectShadowEvaluations(
  input: CollectShadowEvaluationsInput,
): Promise<ShadowEvaluationCollection> {
  const delayedEnd = new Date(input.evaluatedAt.getTime() - 16 * 60_000)
  const intradayStart = new Date(delayedEnd.getTime() - 5 * 24 * 60 * 60_000)
  const dailyStart = new Date(delayedEnd.getTime() - 430 * 24 * 60 * 60_000)
  const indexStart = new Date(delayedEnd.getTime() - 14 * 24 * 60 * 60_000)
  const [dailyResult, intradayResult, indexResult] = await Promise.all([
    input.providers.alpaca.getBars(DAILY_SYMBOLS, '1Day', dailyStart, delayedEnd),
    input.providers.alpaca.getBars(CORE_ASSET_IDS, '5Min', intradayStart, delayedEnd),
    input.providers.massive.getVolatilityIndices(indexStart, delayedEnd),
  ])
  if (!dailyResult.data || !intradayResult.data) {
    throw new Error('Shadow collector core market input is incomplete')
  }
  for (const asset of CORE_ASSET_IDS) {
    if (!intradayResult.data[asset]?.at(-1)) throw new Error(`${asset} 没有可用行情`)
  }
  const batch = evaluateCoreMarketBatch({
    daily: dailyResult.data,
    intraday: intradayResult.data,
    indexReadings: indexResult.data ?? [],
    rules: input.rules,
    db: input.db,
    now: input.evaluatedAt,
    shadowHistorySource: 'SCHEDULER',
  })
  return {
    evaluations: batch.evaluations.map(({ asset, diagnostic }) => ({
      asset: asset.id,
      evaluatedAt: input.evaluatedAt.toISOString(),
      ruleVersion: input.rules.ruleVersion,
      diagnostic,
    })),
    inputWatermark: batch.inputWatermark,
  }
}

export function createProviderShadowCollector(config: {
  readonly alpacaKeyId?: string
  readonly alpacaSecretKey?: string
  readonly massiveApiKey?: string
}, db: DatabaseSync) {
  const providers: ShadowCollectorProviders = {
    alpaca: new AlpacaProvider({ keyId: config.alpacaKeyId, secretKey: config.alpacaSecretKey }),
    massive: new MassiveProvider(config.massiveApiKey),
  }
  return (evaluatedAt: Date, rules: RuleConfig) => collectShadowEvaluations({
    db,
    evaluatedAt,
    rules,
    providers,
  })
}
