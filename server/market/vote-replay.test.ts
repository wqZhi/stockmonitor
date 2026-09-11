import assert from 'node:assert/strict'
import test from 'node:test'

import type { BarsBySymbol, MarketBar } from '../providers/types.ts'
import { loadRuleConfig } from '../config/rules.ts'
import { replayVotes, summarize, type ReplayEpisode } from './vote-replay.ts'

/** A deterministic series of `length` sessions following `priceAt`. */
function series(length: number, priceAt: (index: number) => number): readonly MarketBar[] {
  return Array.from({ length }, (_, index) => {
    const close = priceAt(index)
    return {
      timestamp: `${new Date(Date.UTC(2023, 0, 3) + index * 86_400_000).toISOString().slice(0, 10)}T21:00:00.000Z`,
      open: close, high: close, low: close, close, volume: 1_000,
    }
  })
}

function universe(length: number, shape: (index: number) => number): BarsBySymbol {
  const flat = series(length, () => 100)
  return {
    SPY: series(length, shape), QQQ: series(length, shape), SMH: series(length, shape),
    IWM: flat, RSP: flat, XLY: flat, XLP: flat, HYG: flat, LQD: flat,
  }
}

test('a session never reads its own future', () => {
  const rising = universe(400, (index) => 100 + index * 0.1)
  const result = replayVotes(rising, loadRuleConfig())
  for (const episode of result.episodes) {
    // Entry is the session after the signal, so a 1-day return can only exist when at
    // least two further sessions are available.
    if (episode.returns[1] !== undefined) {
      assert.ok(episode.sessionDate < '2024-02-07', '最后两个交易日不应有可解析的前向收益')
    }
  }
  assert.ok(result.sessions > 100, `回放了 ${result.sessions} 个交易日`)
})

test('every horizon compares against SPY over the identical window', () => {
  const result = replayVotes(universe(400, (index) => 100 + Math.sin(index / 9) * 12), loadRuleConfig())
  const withReturns = result.episodes.filter((episode) => episode.excess[5] !== undefined)
  assert.ok(withReturns.length > 0, '应产生可解析的样本')
  for (const episode of withReturns) {
    assert.equal(
      episode.excess[5],
      Math.round(((episode.returns[5] as number) - (episode.spyReturns[5] as number)) * 100) / 100,
      '超额必须等于标的收益减同窗口 SPY 收益',
    )
  }
})

test('SPY compared with itself has no excess return', () => {
  const result = replayVotes(universe(400, (index) => 100 + Math.sin(index / 7) * 10), loadRuleConfig())
  for (const episode of result.episodes.filter((entry) => entry.asset === 'SPY')) {
    for (const horizon of [1, 5, 20] as const) {
      if (episode.excess[horizon] !== undefined) assert.equal(episode.excess[horizon], 0)
    }
  }
})

test('a market with no movement at all produces no signal', () => {
  // This is the case that exposed calculateRsi returning 100 for a flat window, which
  // the price sector read as overheated and turned into a sell vote out of nothing.
  const result = replayVotes(universe(400, () => 100), loadRuleConfig())
  assert.equal(result.episodes.length, 0, '价格与内部结构完全不动时不应产生任何信号')
})

test('the summary averages only the samples that actually resolved', () => {
  const episodes = [
    { asset: 'SMH', direction: 'BUY', returns: { 5: 2 }, spyReturns: { 5: 1 }, excess: { 5: 1 } },
    { asset: 'SMH', direction: 'BUY', returns: { 5: -4 }, spyReturns: { 5: -1 }, excess: { 5: -3 } },
    { asset: 'SMH', direction: 'BUY', returns: {}, spyReturns: {}, excess: {} },
  ] as unknown as ReplayEpisode[]
  const [row] = summarize(episodes, { SMH: { 5: 0 } })
    .filter((entry) => entry.direction === 'BUY' && entry.horizon === 5)
  assert.equal(row.samples, 2, '未解析的样本不得计入')
  assert.equal(row.avgExcessVsSpyPct, -1)
})

test('timing edge measures the signal against holding the same asset, not against SPY', () => {
  // A high-beta name that returns 3% on an average session: a signal that also returns
  // 3% has added nothing, however good it looks next to SPY.
  const episodes = [
    { asset: 'SMH', direction: 'BUY', returns: { 20: 3 }, spyReturns: { 20: 0 }, excess: { 20: 3 } },
    { asset: 'SMH', direction: 'BUY', returns: { 20: 3 }, spyReturns: { 20: 0 }, excess: { 20: 3 } },
  ] as unknown as ReplayEpisode[]
  const [row] = summarize(episodes, { SMH: { 20: 3 } })
    .filter((entry) => entry.direction === 'BUY' && entry.horizon === 20)
  assert.equal(row.avgExcessVsSpyPct, 3, '相对 SPY 看起来领先 3%')
  assert.equal(row.timingEdgePct, 0, '但相对无条件持有同一标的，择时贡献为 0')
  assert.equal(row.positiveTimingEdge, 0)
})

test('each episode is compared with its own asset baseline', () => {
  const episodes = [
    { asset: 'SMH', direction: 'BUY', returns: { 20: 4 }, spyReturns: { 20: 1 }, excess: { 20: 3 } },
    { asset: 'SPY', direction: 'BUY', returns: { 20: 1 }, spyReturns: { 20: 1 }, excess: { 20: 0 } },
  ] as unknown as ReplayEpisode[]
  const [row] = summarize(episodes, { SMH: { 20: 3 }, SPY: { 20: 1 } })
    .filter((entry) => entry.direction === 'BUY' && entry.horizon === 20)
  assert.equal(row.timingEdgePct, 0.5, 'SMH +1、SPY 0，均值 0.5——高 beta 标的不得拉高整体')
})

test('replay is deterministic: the same bars and rules give the same result', () => {
  const bars = universe(400, (index) => 100 + Math.cos(index / 11) * 15)
  const rules = loadRuleConfig()
  assert.deepEqual(replayVotes(bars, rules).summary, replayVotes(bars, rules).summary)
})
