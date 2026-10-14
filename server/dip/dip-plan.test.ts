import assert from 'node:assert/strict'
import test from 'node:test'

import { LOOKBACK_SESSIONS, RESERVE_SHARE, runDipPlan, type DailyClose } from './dip-plan.ts'

/** One bar per calendar day starting 2020-01-01, so months roll every ~30 bars. */
function series(prices: readonly number[]): DailyClose[] {
  return prices.map((close, index) => ({
    date: new Date(Date.UTC(2020, 0, 1) + index * 86_400_000).toISOString().slice(0, 10),
    close,
  }))
}

const flat = (length: number, price = 100) => Array.from({ length }, () => price)

test('flat prices: dip plan ends exactly level with DCA (reserve is idle cash, not lost money)', () => {
  const report = runDipPlan('SPY', series(flat(LOOKBACK_SESSIONS + 120)))
  assert.equal(report.backtest.events.length, 0)
  assert.equal(report.backtest.dipValue, report.backtest.dcaValue)
  assert.equal(report.backtest.idleCash, report.backtest.contributed * RESERVE_SHARE)
  assert.equal(report.today.action, 'NORMAL')
  assert.equal(report.today.nextTierPct, 10)
  assert.equal(report.today.nextTierPrice, 90)
})

test('a tier fires once per drawdown episode and today reports ADD on the crossing bar', () => {
  const prices = [...flat(LOOKBACK_SESSIONS + 40), 95, 89]
  const report = runDipPlan('SPY', series(prices))
  assert.equal(report.backtest.events.length, 1)
  assert.equal(report.today.action, 'ADD')
  assert.equal(report.today.tiersTriggered, 1)
  assert.equal(report.today.deployShareOfReserve, 0.3333)

  const stillDown = runDipPlan('SPY', series([...prices, 88, 87]))
  assert.equal(stillDown.backtest.events.length, 1, 'staying in the tier must not re-alert')
  assert.equal(stillDown.today.action, 'IN_TIER')
  assert.equal(stillDown.today.nextTierPct, 20)
})

test('a new high resets the episode so the next fall alerts again', () => {
  const prices = [...flat(LOOKBACK_SESSIONS + 10), 89, 100, 89]
  const report = runDipPlan('SPY', series(prices))
  assert.deepEqual(report.backtest.events.map((event) => event.tier), [1, 1])
})

test('gapping through two tiers in one day deploys both', () => {
  const report = runDipPlan('SPY', series([...flat(LOOKBACK_SESSIONS + 40), 75]))
  assert.deepEqual(report.backtest.events.map((event) => event.tier), [1, 2])
  assert.equal(report.today.deployShareOfReserve, 0.6667)
})

test('V-shaped crash and full recovery: buying the dip beats DCA', () => {
  const crash = Array.from({ length: 40 }, (_, index) => 100 - index)
  const recovery = Array.from({ length: 40 }, (_, index) => 61 + index)
  const report = runDipPlan('QQQ', series([...flat(LOOKBACK_SESSIONS + 60), ...crash, ...recovery, 100]))
  assert.equal(report.backtest.events.length, 3)
  assert.ok(report.backtest.edgePct > 0)
})

test('too little history is an error, not a silent default', () => {
  assert.throws(() => runDipPlan('SPY', series(flat(LOOKBACK_SESSIONS))), /至少需要/)
})

test('idle reserve earns the cash rate, forward-filled across days without an observation', () => {
  const closes = series(flat(LOOKBACK_SESSIONS + 366))
  const noRate = runDipPlan('SPY', closes)
  const withRate = runDipPlan('SPY', closes, [{ date: '2000-01-01', value: 5 }])
  assert.equal(noRate.backtest.interestEarned, 0)
  assert.ok(withRate.backtest.interestEarned > 0)
  assert.equal(withRate.backtest.dipValue, round2(noRate.backtest.dipValue + withRate.backtest.interestEarned))
  assert.ok(withRate.backtest.edgePct > 0, 'with flat prices, interest is the only difference')
})

const round2 = (value: number) => Number(value.toFixed(2))
