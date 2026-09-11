import assert from 'node:assert/strict'
import test from 'node:test'

import { loadRuleConfig } from '../config/rules.ts'
import { openSignalDatabase } from '../db/database.ts'
import type { IndexReading } from '../providers/massive.ts'
import type { BarsBySymbol, MarketBar, ProviderResult } from '../providers/types.ts'
import { collectShadowEvaluations, type ShadowCollectorProviders } from './shadow-collector.ts'

const evaluatedAt = new Date('2026-08-03T14:00:00.000Z')
const latestByCore = {
  SPY: '2026-08-03T13:44:00.000Z',
  QQQ: '2026-08-03T13:45:00.000Z',
  SMH: '2026-08-03T13:43:00.000Z',
} as const

function bar(timestamp: string, close: number): MarketBar {
  return { timestamp, open: close - 1, high: close + 1, low: close - 2, close, volume: 1_000, vwap: close }
}

function dailyBars(symbols: readonly string[]): BarsBySymbol {
  return Object.fromEntries(symbols.map((symbol, symbolIndex) => [
    symbol,
    Array.from({ length: 260 }, (_, index) => bar(
      new Date(Date.UTC(2025, 10, 17 + index)).toISOString(),
      100 + symbolIndex + index * 0.1,
    )),
  ]))
}

function intradayBars(symbols: readonly string[]): BarsBySymbol {
  return Object.fromEntries(symbols.flatMap((symbol) => {
    const timestamp = latestByCore[symbol as keyof typeof latestByCore]
    return timestamp ? [[symbol, [bar(timestamp, 125)]] as const] : []
  }))
}

function providers(calls: string[], omit?: 'SPY' | 'QQQ' | 'SMH'): ShadowCollectorProviders {
  return {
    alpaca: {
      async getBars(symbols, timeframe): Promise<ProviderResult<BarsBySymbol>> {
        calls.push(`alpaca:${timeframe}`)
        const data = timeframe === '1Day' ? dailyBars(symbols) : intradayBars(symbols.filter((symbol) => symbol !== omit))
        return {
          data,
          status: { id: 'alpaca', label: 'test', ok: true, cadence: 'delayed-15m', message: 'ok' },
        }
      },
    },
    massive: {
      async getVolatilityIndices(): Promise<ProviderResult<readonly IndexReading[]>> {
        calls.push('massive:indices')
        return {
          data: [],
          status: { id: 'massive', label: 'test', ok: true, cadence: 'eod', message: 'proxy expected' },
        }
      },
    },
  }
}

function count(db: ReturnType<typeof openSignalDatabase>, table: string): number {
  return (db.prepare(`SELECT COUNT(*) AS count FROM ${table}`).get() as { count: number }).count
}

test('returns exactly three stable shadow inputs without writing any database table', async () => {
  const db = openSignalDatabase(':memory:')
  db.prepare(`INSERT INTO signals (
    asset, logged_at, market_session, direction, stage, buy_evidence, sell_evidence,
    price, rule_version, votes_json
  ) VALUES ('SPY', ?, '交易中', 'BUY', 'WATCH', 1, 0, 100, 'legacy', '[]')`).run(evaluatedAt.toISOString())
  const before = ['signals', 'signal_outcomes', 'shadow_evaluations', 'shadow_scheduler_runs']
    .map((table) => [table, count(db, table)] as const)
  const rules = { ...loadRuleConfig(), ruleVersion: 'rules-a' }

  const result = await collectShadowEvaluations({
    db,
    evaluatedAt,
    rules,
    providers: providers([]),
  })

  assert.deepEqual(result.evaluations.map(({ asset }) => asset), ['SPY', 'QQQ', 'SMH'])
  assert.ok(result.evaluations.every((input) => input.evaluatedAt === evaluatedAt.toISOString()))
  assert.ok(result.evaluations.every((input) => input.ruleVersion === 'rules-a'))
  assert.deepEqual(
    ['signals', 'signal_outcomes', 'shadow_evaluations', 'shadow_scheduler_runs']
      .map((table) => [table, count(db, table)] as const),
    before,
  )
  db.close()
})

test('builds a bounded deterministic watermark from every market input', async () => {
  const db = openSignalDatabase(':memory:')
  const result = await collectShadowEvaluations({
    db,
    evaluatedAt,
    rules: loadRuleConfig(),
    providers: providers([]),
  })

  assert.match(result.inputWatermark, /^market-input:v1:[a-f0-9]{64}$/)
  assert.ok(result.inputWatermark.length <= 512)
  db.close()
})

test('uses injected minimal providers and rejects a missing core asset', async () => {
  const db = openSignalDatabase(':memory:')
  const calls: string[] = []

  await assert.rejects(collectShadowEvaluations({
    db,
    evaluatedAt,
    rules: loadRuleConfig(),
    providers: providers(calls, 'SMH'),
  }), /SMH 没有可用行情/)
  assert.deepEqual(calls, ['alpaca:1Day', 'alpaca:5Min', 'massive:indices'])
  db.close()
})
