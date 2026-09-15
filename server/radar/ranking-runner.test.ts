import assert from 'node:assert/strict'
import test from 'node:test'

import type { BarsBySymbol, MarketBar, ProviderResult } from '../providers/types.ts'
import {
  createRankingRunner, RankingRunError, type GetBars, type RankingUniverseAsset,
} from './ranking-runner.ts'

const NOW = new Date('2026-09-11T20:30:00.000Z')

const asset = (symbol: string, name = `${symbol} Inc`, exchange = 'NASDAQ', tradable = true):
RankingUniverseAsset => ({ symbol, name, exchange, tradable })

/** 300 根稳步上行的日线，足以通过所有门禁。 */
function grinder(closes = 300, volume = 2_000_000): readonly MarketBar[] {
  return Array.from({ length: closes }, (_, index) => {
    const close = 100 * 1.004 ** index * (1 + (index % 2 === 0 ? 0.012 : -0.012))
    return {
      timestamp: new Date(Date.parse('2025-07-01T20:00:00.000Z') + index * 86_400_000).toISOString(),
      open: close, high: close, low: close, close, volume,
    }
  })
}

function provider(bars: Readonly<Record<string, readonly MarketBar[]>>): { getBars: GetBars; calls: string[][] } {
  const calls: string[][] = []
  const getBars: GetBars = async (symbols) => {
    calls.push([...symbols])
    const data: BarsBySymbol = {}
    for (const symbol of symbols) if (bars[symbol]) data[symbol] = bars[symbol]
    return { status: { id: 'alpaca', label: 'Alpaca', ok: true, cadence: 'delayed-15m' }, data } as ProviderResult<BarsBySymbol>
  }
  return { getBars, calls }
}

test('候选池每次机械生成，剔除基金类名称与非上市交易所', () => {
  const assets = [
    asset('MU'), asset('SPY', 'SPDR S&P 500 ETF Trust', 'ARCA'), asset('QQQ', 'Invesco QQQ Trust'),
    asset('OTCX', 'Some Shell Co', 'OTC'), asset('DEAD', 'Delisted Co', 'NASDAQ', false),
    asset('TOOLONGSYM'),
  ]
  const { getBars, calls } = provider({ MU: grinder() })
  return createRankingRunner({ listAssets: async () => assets, getBars, now: () => NOW })
    .run().then(() => {
      assert.deepEqual(calls[0], ['MU'], 'ETF、OTC、不可交易、超长代码都不应进入候选池')
    })
})

test('先用短窗口筛流动性，只有合格者才取满年历史', async () => {
  const assets = [asset('MU'), asset('THIN')]
  const { getBars, calls } = provider({ MU: grinder(), THIN: grinder(300, 10) })
  const result = await createRankingRunner({ listAssets: async () => assets, getBars, now: () => NOW }).run()

  assert.deepEqual(calls[0], ['MU', 'THIN'], '第一轮是全池的流动性粗筛')
  assert.deepEqual(calls[1], ['MU'], '第二轮只取流动性合格的，避免为几千只标的拉满年历史')
  assert.equal(result.liquidSize, 1)
  assert.equal(result.universeSize, 2)
})

test('交易日取自最新一根日线，不取运行时刻', async () => {
  const { getBars } = provider({ MU: grinder() })
  const result = await createRankingRunner({
    listAssets: async () => [asset('MU')], getBars,
    // 运行时刻是 09-12 美东 09:00，但最新日线还停在更早
    now: () => new Date('2026-09-12T13:00:00.000Z'),
  }).run()
  assert.equal(result.sessionDate, result.marketDataAt.slice(0, 10).length === 10
    ? new Intl.DateTimeFormat('en-CA', { timeZone: 'America/New_York' }).format(new Date(result.marketDataAt))
    : '', '名单必须标成它实际覆盖的交易日')
})

test('剔除统计随名单返回，名单外的东西也要能解释', async () => {
  const flat = Array.from({ length: 300 }, (_, index) => ({
    timestamp: new Date(Date.parse('2025-07-01T20:00:00.000Z') + index * 86_400_000).toISOString(),
    open: 100, high: 100, low: 100, close: 100, volume: 2_000_000,
  }))
  const { getBars } = provider({ MU: grinder(), FLAT: flat })
  const result = await createRankingRunner({
    listAssets: async () => [asset('MU'), asset('FLAT')], getBars, now: () => NOW,
  }).run()
  assert.ok(Object.keys(result.exclusionCounts).length > 0, '被剔的标的必须有可展示的原因计数')
  assert.deepEqual(result.candidates.map((candidate) => candidate.symbol), ['MU'])
})

test('资产名单为空时报错，不产出一份空名单', async () => {
  const { getBars } = provider({})
  await assert.rejects(
    () => createRankingRunner({ listAssets: async () => [], getBars, now: () => NOW }).run(),
    (error: unknown) => error instanceof RankingRunError && error.code === 'UNIVERSE_UNAVAILABLE',
  )
})

test('行情不可用时报错而不是记一份残缺名单', async () => {
  const failing: GetBars = async () => ({
    status: { id: 'alpaca', label: 'Alpaca', ok: false, cadence: 'delayed-15m', message: '缺少密钥' },
  }) as ProviderResult<BarsBySymbol>
  await assert.rejects(
    () => createRankingRunner({ listAssets: async () => [asset('MU')], getBars: failing, now: () => NOW }).run(),
    (error: unknown) => error instanceof RankingRunError && error.code === 'BARS_UNAVAILABLE'
      && /缺少密钥/.test((error as Error).message),
  )
})

test('每条候选带上当日收盘价，供承诺表单预填进场价', async () => {
  const { getBars } = provider({ MU: grinder() })
  const result = await createRankingRunner({ listAssets: async () => [asset('MU')], getBars, now: () => NOW }).run()
  assert.ok((result.candidates[0]?.closePrice ?? 0) > 0)
})

test('名称覆盖整个合格宇宙，不只是今天通过门禁的——名字属于符号', async () => {
  // FLAT 会被门禁剔除，但它的名称仍应被记下来：已落库的场次可能还在展示它
  const flat = Array.from({ length: 300 }, (_, index) => ({
    timestamp: new Date(Date.parse('2025-07-01T20:00:00.000Z') + index * 86_400_000).toISOString(),
    open: 100, high: 100, low: 100, close: 100, volume: 2_000_000,
  }))
  const { getBars } = provider({ MU: grinder(), FLAT: flat })
  const result = await createRankingRunner({
    listAssets: async () => [asset('MU', 'Micron Technology, Inc.'), asset('FLAT', 'Flatline Corp')],
    getBars, now: () => NOW,
  }).run()

  assert.deepEqual(result.candidates.map((candidate) => candidate.symbol), ['MU'])
  assert.deepEqual([...result.companyNames].sort(),
    [['FLAT', 'Flatline Corp'], ['MU', 'Micron Technology, Inc.']],
    '被门禁剔除的标的也要有名字——已记录的场次仍在展示它')
})
