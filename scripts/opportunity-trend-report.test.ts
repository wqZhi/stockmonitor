import assert from 'node:assert/strict'
import test from 'node:test'

import { openSignalDatabase } from '../server/db/database.ts'
import type { BarsBySymbol, MarketBar } from '../server/providers/types.ts'
import { TREND_UNIVERSE_V1 } from '../server/trend/rules.ts'
import { runOpportunityTrendReport } from './opportunity-trend-report.ts'

function fixture(): BarsBySymbol {
  const dates: string[] = []
  const cursor = new Date('2023-01-02T00:00:00.000Z')
  while (dates.length < 90) {
    if (![0, 6].includes(cursor.getUTCDay())) dates.push(cursor.toISOString().slice(0, 10))
    cursor.setUTCDate(cursor.getUTCDate() + 1)
  }
  return Object.freeze(Object.fromEntries(
    [...TREND_UNIVERSE_V1.candidates, ...TREND_UNIVERSE_V1.benchmarks].map((symbol, symbolIndex) => [
      symbol,
      Object.freeze(dates.map((date, index): MarketBar => {
        const close = 100 + index * (symbol === 'SPY' ? 0.1 : 0.3) + Math.sin(index / 5) + symbolIndex
        return Object.freeze({ timestamp: `${date}T21:00:00.000Z`, open: close, high: close + 1, low: close - 1, close, volume: 1_000_000 })
      })),
    ]),
  ))
}

test('report command runs Trend replay and emits one research-only JSON result', async () => {
  const database = openSignalDatabase(':memory:')
  const output: string[] = []
  const bars = fixture()
  const code = await runOpportunityTrendReport([
    '--db=/private/tmp/opportunity-trend-soak-report-test.sqlite',
    '--from=2023-04-03',
    '--to=2023-05-05',
  ], {
    environment: { ALPACA_API_KEY_ID: 'test', ALPACA_API_SECRET_KEY: 'test' },
    createProvider: () => ({ getBars: async () => ({ status: { id: 'test', label: 'test', ok: true, cadence: 'daily', message: 'ok' }, data: bars }) }),
    openDatabase: () => database,
    now: () => new Date('2023-05-05T22:00:00.000Z'),
    write: (value) => output.push(value),
    writeError: (value) => output.push(value),
  })

  assert.equal(code, 0)
  assert.equal(output.length, 1)
  const result = JSON.parse(output[0]!)
  assert.equal(result.mode, 'SHADOW')
  assert.equal(result.scope, 'PRICE_ONLY')
  assert.equal(result.validation, 'UNVALIDATED')
  assert.equal(result.report.status, 'INSUFFICIENT_SAMPLE')
  assert.equal(result.trendReplay.sessionsFailed, 0)
})

test('report command rejects missing credentials before opening a database', async () => {
  let opened = false
  const output: string[] = []
  const code = await runOpportunityTrendReport([
    '--db=/private/tmp/opportunity-trend-validation-soak-missing-env.sqlite',
    '--from=2023-04-03',
    '--to=2023-05-05',
  ], {
    environment: {},
    createProvider: () => ({ getBars: async () => ({ status: { ok: true }, data: fixture() }) }),
    openDatabase: () => {
      opened = true
      return openSignalDatabase(':memory:')
    },
    now: () => new Date('2023-05-05T22:00:00.000Z'),
    write: (value) => output.push(value),
    writeError: (value) => output.push(value),
  })

  assert.equal(code, 2)
  assert.equal(opened, false)
  assert.match(output[0] ?? '', /缺少环境变量 ALPACA_API_KEY_ID/)
})

test('report command maps provider and replay failures to sanitized operator errors', async () => {
  const providerOutput: string[] = []
  const providerCode = await runOpportunityTrendReport([
    '--db=/private/tmp/opportunity-trend-validation-soak-provider.sqlite',
    '--from=2023-04-03',
    '--to=2023-05-05',
  ], {
    environment: { ALPACA_API_KEY_ID: 'test', ALPACA_API_SECRET_KEY: 'test' },
    createProvider: () => ({ getBars: async () => ({ status: { ok: false } }) }),
    openDatabase: () => openSignalDatabase(':memory:'),
    now: () => new Date('2023-05-05T22:00:00.000Z'),
    write: (value) => providerOutput.push(value),
    writeError: (value) => providerOutput.push(value),
  })

  const replayOutput: string[] = []
  const replayCode = await runOpportunityTrendReport([
    '--db=/private/tmp/opportunity-trend-validation-soak-empty.sqlite',
    '--from=2023-04-03',
    '--to=2023-05-05',
  ], {
    environment: { ALPACA_API_KEY_ID: 'test', ALPACA_API_SECRET_KEY: 'test' },
    createProvider: () => ({ getBars: async () => ({ status: { ok: true }, data: Object.freeze({ SPY: [] }) }) }),
    openDatabase: () => openSignalDatabase(':memory:'),
    now: () => new Date('2023-05-05T22:00:00.000Z'),
    write: (value) => replayOutput.push(value),
    writeError: (value) => replayOutput.push(value),
  })

  assert.equal(providerCode, 1)
  assert.deepEqual(providerOutput, ['[opportunity-trend-report] PROVIDER_UNAVAILABLE'])
  assert.equal(replayCode, 2)
  assert.deepEqual(replayOutput, ['[opportunity-trend-report] 长期验证报告启动失败，请检查隔离数据库、日期参数与历史行情'])
})
