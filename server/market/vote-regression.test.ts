import assert from 'node:assert/strict'
import test from 'node:test'

import { loadRuleConfig } from '../config/rules.ts'
import { buildVotes, type AssetMetrics, type SharedMarketMetrics } from './dashboard-service.ts'
import type { SectorVote } from '../../src/types.ts'

/**
 * Historical regression set for the v0.4 vote mapping.
 *
 * Before v0.4 every one of these scenarios produced BUY — a crash, a bear market, a
 * bubble top and a quiet bull market all read the same, which is a constant function
 * carrying no information. Two defects caused it: breadth counted deteriorating market
 * internals as buying evidence, and volatility could only ever add buy votes, so a
 * selloff was counted once by `price` and again by `volatility`.
 *
 * These are direction assertions, not calibrated thresholds. They exist to stop the
 * engine silently returning to "always buy"; they do not claim the levels are right.
 */
const NOW = new Date('2026-09-10T19:00:00Z')

function shared(overrides: Partial<SharedMarketMetrics>): SharedMarketMetrics {
  return {
    iwmSpy: 0, rspSpy: 0, smhQqq: 0, xlyXlp: 0, hygLqd: 0, tltReturn: 0, uupReturn: 0, ...overrides,
  }
}

function metrics(overrides: Partial<AssetMetrics>): AssetMetrics {
  return { symbol: 'SPY', price: 500, timestamp: NOW.toISOString(), ...overrides }
}

function tally(votes: readonly SectorVote[]) {
  const buy = votes.filter((vote) => vote.direction === 'BUY').length
  const sell = votes.filter((vote) => vote.direction === 'SELL').length
  return { buy, sell, direction: buy > sell ? 'BUY' : sell > buy ? 'SELL' : buy > 0 ? 'CONFLICT' : 'NEUTRAL' }
}

function votesFor(metric: Partial<AssetMetrics>, market: Partial<SharedMarketMetrics>) {
  return buildVotes(metrics(metric), {}, shared(market), loadRuleConfig(), NOW)
}

test('a 2020-style crash is not read as a buy setup', () => {
  const result = tally(votesFor(
    { rsi6: 8, return5: -15, drawdown25: -32, realizedVolatility: 80 },
    { iwmSpy: -4, rspSpy: -3, xlyXlp: -6, hygLqd: -8 },
  ))
  assert.equal(result.direction, 'SELL', '崩盘中内部结构全面恶化，不应输出买入')
  assert.ok(result.buy < 3, `买票 ${result.buy} 不得达到 Setup 门槛`)
})

test('a slow bear market is not read as a buy setup', () => {
  const result = tally(votesFor(
    { rsi6: 25, return5: -4, drawdown25: -12, realizedVolatility: 26 },
    { iwmSpy: -1.5, rspSpy: -1.2, xlyXlp: -2, hygLqd: -1.5 },
  ))
  assert.equal(result.direction, 'SELL')
})

test('a bubble top with deteriorating breadth does not reach a buy setup', () => {
  const result = tally(votesFor(
    { rsi6: 70, return5: 3, drawdown25: -1, realizedVolatility: 13 },
    { iwmSpy: -2.5, rspSpy: -1.8, xlyXlp: 1.5, hygLqd: 0.5 },
  ))
  assert.ok(result.buy < 3, `指数新高但宽度恶化时买票 ${result.buy} 不得达到 Setup`)
  assert.equal(result.sell, 1, '恶化的宽度必须计入卖方证据')
})

test('a healthy bull market with strong internals may reach a buy setup', () => {
  const result = tally(votesFor(
    { rsi6: 55, return5: 1, drawdown25: -2, realizedVolatility: 12 },
    { iwmSpy: 1.5, rspSpy: 1.2, xlyXlp: 1, hygLqd: 0.4 },
  ))
  assert.equal(result.direction, 'BUY', '内部结构健康时买入是合理输出')
  assert.equal(result.sell, 0)
})

test('deteriorating breadth is sell evidence and strengthening breadth is buy evidence', () => {
  const weak = votesFor({ rsi6: 50 }, { iwmSpy: -2, rspSpy: -2 })
  const strong = votesFor({ rsi6: 50 }, { iwmSpy: 2, rspSpy: 2 })
  assert.equal(weak.find((vote) => vote.sector === 'breadth')?.direction, 'SELL', '宽度恶化曾被记为买入理由')
  assert.equal(strong.find((vote) => vote.sector === 'breadth')?.direction, 'BUY')
})

test('volatility never casts a direction vote at any level', () => {
  for (const realizedVolatility of [5, 12, 24, 30, 80]) {
    const vote = votesFor({ realizedVolatility }, {}).find((entry) => entry.sector === 'volatility')
    assert.equal(vote?.direction, 'NEUTRAL', `波动率 ${realizedVolatility} 不得投方向票`)
    assert.equal(vote?.value, realizedVolatility, '读数仍需保留，供证据展示与确认检查使用')
  }
})

test('an oversold selloff yields one buy vote, not two', () => {
  const votes = votesFor({ rsi6: 8, return5: -15, realizedVolatility: 80 }, {})
  assert.equal(tally(votes).buy, 1, '价格与波动率读的是同一次下跌，只能计一票')
})
