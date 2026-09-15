import assert from 'node:assert/strict'
import test from 'node:test'

import type { RadarCommitment } from '../db/radar-commitment-repository.ts'
import type { BarsBySymbol, ProviderResult } from '../providers/types.ts'
import { createExitChecker, type ExitCheckStore, type GetBars } from './exit-checker.ts'
import type { ExitRule } from './exit-rules.ts'

const NOW = new Date('2026-09-11T20:30:00.000Z')

function commitment(overrides: Partial<RadarCommitment> = {}): RadarCommitment {
  return {
    id: 'commit-MU-2026-09-01-abc',
    ticker: 'MU',
    protocol: 'LONG',
    detector: 'rank-v1',
    detectorVersion: 'rank-v1',
    committedAt: '2026-09-01T20:30:00.000Z',
    entrySessionDate: '2026-09-01',
    entryPrice: 100,
    thesis: 't',
    invalidation: 'i',
    exitRule: { kind: 'HARD_STOP_PCT', dropPct: 25 },
    reviewIntervalDays: 90,
    candidateSnapshot: {},
    events: [],
    adds: [],
    latestCheck: null,
    status: 'OPEN',
    nextReviewDate: '2026-11-30',
    reviewOverdueDays: 0,
    ...overrides,
  }
}

/** Daily bars from 2026-09-01 forward, one per calendar day (weekends included for simplicity). */
function barsFor(closes: readonly number[], symbol = 'MU'): BarsBySymbol {
  return {
    [symbol]: closes.map((close, index) => ({
      timestamp: new Date(Date.parse('2026-09-01T13:30:00.000Z') + index * 86_400_000).toISOString(),
      open: close, high: close, low: close, close, volume: 1_000_000,
    })),
  }
}

const provide = (bars: BarsBySymbol): GetBars => async () =>
  ({ status: { id: 'alpaca', label: 'Alpaca', ok: true, cadence: 'delayed-15m' }, data: bars }) as ProviderResult<BarsBySymbol>

function makeStore(commitments: readonly RadarCommitment[]) {
  const checks: unknown[] = []
  const triggers: unknown[] = []
  const store: ExitCheckStore = {
    listOpen: () => commitments,
    recordCheck: (input) => { checks.push(input) },
    appendTriggered: (input) => { triggers.push(input) },
  }
  return { store, checks, triggers }
}

test('止损被触发时记录检查并追加 EXIT_RULE_TRIGGERED，带上是哪一根', async () => {
  const { store, checks, triggers } = makeStore([commitment()])
  const summary = await createExitChecker({
    store, now: () => NOW, getBars: provide(barsFor([100, 95, 90, 74])),
  }).run()

  assert.equal(summary.triggered, 1)
  assert.deepEqual(summary.newlyTriggered, ['commit-MU-2026-09-01-abc'])
  assert.equal((checks[0] as { status: string }).status, 'TRIGGERED')
  assert.equal((triggers[0] as { sessionDate: string }).sessionDate, '2026-09-04')
  assert.equal((triggers[0] as { price: number }).price, 74)
})

test('已经记过触发的承诺不重复追加事件，但仍然记录当日检查', async () => {
  const withTrigger = commitment({
    events: [{
      id: 1, kind: 'EXIT_RULE_TRIGGERED', occurredAt: '2026-09-05T20:30:00.000Z',
      sessionDate: '2026-09-04', thesisDirection: null, price: 74, note: null,
    }],
  })
  const { store, checks, triggers } = makeStore([withTrigger])
  const summary = await createExitChecker({
    store, now: () => NOW, getBars: provide(barsFor([100, 95, 90, 74])),
  }).run()

  assert.equal(summary.triggered, 1)
  assert.deepEqual(summary.newlyTriggered, [], '重复推送同一次触发会让事件流失真')
  assert.equal(triggers.length, 0)
  assert.equal(checks.length, 1, '检查记录仍然要写，否则最近检查时间会停在过去')
})

test('行情不可用时记录 INSUFFICIENT_DATA，绝不记成未触发', async () => {
  const { store, checks, triggers } = makeStore([commitment()])
  const failing: GetBars = async () => ({
    status: { id: 'alpaca', label: 'Alpaca', ok: false, cadence: 'delayed-15m', message: '缺少 Alpaca API 密钥' },
  }) as ProviderResult<BarsBySymbol>
  const summary = await createExitChecker({ store, now: () => NOW, getBars: failing }).run()

  assert.equal(summary.insufficient, 1)
  assert.equal(summary.notTriggered, 0, '把数据缺失记成未触发，规则就悄悄失效了')
  assert.equal((checks[0] as { status: string }).status, 'INSUFFICIENT_DATA')
  assert.match((checks[0] as { reason: string }).reason, /缺少 Alpaca API 密钥/)
  assert.equal(triggers.length, 0)
})

test('行情请求抛异常时同样落成 INSUFFICIENT_DATA，不让整轮检查崩掉', async () => {
  const { store, checks } = makeStore([commitment({ id: 'a' }), commitment({ id: 'b', ticker: 'SNDK' })])
  let calls = 0
  const flaky: GetBars = async (symbols) => {
    calls += 1
    if (symbols[0] === 'MU') throw new Error('socket hang up')
    return provide(barsFor([100, 101, 102, 103], 'SNDK'))(symbols, '1Day', NOW, NOW)
  }
  const summary = await createExitChecker({ store, now: () => NOW, getBars: flaky }).run()

  assert.equal(calls, 2, '一个标的取数失败不应中断其余承诺的检查')
  assert.equal(summary.insufficient, 1)
  assert.equal(summary.notTriggered, 1)
  assert.match((checks[0] as { reason: string }).reason, /socket hang up/)
})

test('行情里没有进场日那根时报数据不足，并说明实际覆盖区间', async () => {
  const { store, checks } = makeStore([commitment({ entrySessionDate: '2026-08-15' })])
  const summary = await createExitChecker({
    store, now: () => NOW, getBars: provide(barsFor([100, 95, 90, 74])),
  }).run()

  assert.equal(summary.insufficient, 1)
  assert.match((checks[0] as { reason: string }).reason, /没有进场日 2026-08-15/)
  assert.match((checks[0] as { reason: string }).reason, /2026-09-01 至 2026-09-04/)
})

test('均线规则历史不足时报数据不足——门禁 fail-closed 传导到这一层', async () => {
  const rule: ExitRule = { kind: 'BELOW_SMA', sessions: 50, consecutive: 3 }
  const { store, checks } = makeStore([commitment({ exitRule: rule })])
  const summary = await createExitChecker({
    store, now: () => NOW, getBars: provide(barsFor([100, 99, 98, 97])),
  }).run()

  assert.equal(summary.insufficient, 1)
  assert.match((checks[0] as { reason: string }).reason, /50 日均线需要进场日前至少 49 根历史/)
})

test('NONE 规则每天照样记录检查，说明它为什么不会触发', async () => {
  const { store, checks, triggers } = makeStore([commitment({ exitRule: { kind: 'NONE' } })])
  const summary = await createExitChecker({
    store, now: () => NOW, getBars: provide(barsFor([100, 50, 20])),
  }).run()

  assert.equal(summary.notTriggered, 1)
  assert.equal(triggers.length, 0)
  assert.match((checks[0] as { reason: string }).reason, /论点复核/)
})

test('没有持仓中的承诺时不请求行情', async () => {
  const { store } = makeStore([])
  let calls = 0
  const counting: GetBars = async (...args) => { calls += 1; return provide(barsFor([100]))(...args) }
  const summary = await createExitChecker({ store, now: () => NOW, getBars: counting }).run()
  assert.deepEqual(
    { checked: summary.checked, calls },
    { checked: 0, calls: 0 },
  )
})

test('检查记录用美东交易日与请求时刻，不用本地日期', async () => {
  const { store, checks } = makeStore([commitment()])
  // 2026-09-12T02:00Z：东京已是 12 日，美东仍是 11 日
  const summary = await createExitChecker({
    store, now: () => new Date('2026-09-12T02:00:00.000Z'), getBars: provide(barsFor([100, 101])),
  }).run()
  assert.equal(summary.sessionDate, '2026-09-11')
  assert.equal((checks[0] as { sessionDate: string }).sessionDate, '2026-09-11')
})

test('检查跑成时记下当日收盘价；跑不成时不记——过期价会让无人看管的仓位看起来被量过', async () => {
  const { store, checks } = makeStore([commitment({ exitRule: { kind: 'HARD_STOP_PCT', dropPct: 90 } })])
  await createExitChecker({
    store, now: () => NOW, getBars: provide(barsFor([100, 101, 103])),
  }).run()
  assert.equal((checks[0] as { closePrice?: number }).closePrice, 103, '用最新一根的收盘')

  const failing: GetBars = async () => ({
    status: { id: 'alpaca', label: 'Alpaca', ok: false, cadence: 'delayed-15m', message: '取数失败' },
  }) as ProviderResult<BarsBySymbol>
  const blind = makeStore([commitment()])
  await createExitChecker({ store: blind.store, now: () => NOW, getBars: failing }).run()
  assert.equal((blind.checks[0] as { closePrice?: number }).closePrice, undefined)
})
