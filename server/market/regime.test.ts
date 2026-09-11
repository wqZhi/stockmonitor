import assert from 'node:assert/strict'
import test from 'node:test'

import { classifyRegime } from './regime.ts'

/**
 * Builds a deterministic close-price series from a sequence of "eras", each holding a
 * fixed noise amplitude for `daysPerEra` days, oscillating around `100 + drift * day`
 * (not compounded from the previous close, so zero drift gives a genuinely flat series
 * rather than one that drifts from alternating +x%/-x% compounding).
 */
function buildCloses(amplitudes: readonly number[], daysPerEra: number, drift: number): number[] {
  const closes: number[] = []
  let day = 0
  for (const amplitude of amplitudes) {
    for (let i = 0; i < daysPerEra; i += 1) {
      const base = 100 + drift * day
      const noise = base * (amplitude / 100) * (day % 2 === 0 ? 1 : -1)
      closes.push(Math.round((base + noise) * 100) / 100)
      day += 1
    }
  }
  return closes
}

test('classifies a clear uptrend when price sits above rising 50d/200d SMAs', () => {
  const closes = buildCloses([0.5, 1.0, 2.0, 2.5, 1.5], 50, 0.3)
  const result = classifyRegime({ basedOn: 'SPY', closes })

  assert.equal(result.regime, 'UPTREND')
  assert.equal(result.confidence, 'HIGH')
  assert.ok((result.priceVsSma200 ?? 0) > 0)
})

test('classifies a clear downtrend when price sits below falling 50d/200d SMAs', () => {
  const closes = buildCloses([0.5, 1.0, 2.0, 2.5, 1.5], 50, -0.3)
  const result = classifyRegime({ basedOn: 'SPY', closes })

  assert.equal(result.regime, 'DOWNTREND')
  assert.ok((result.priceVsSma200 ?? 0) < 0)
})

test('classifies range-bound when price oscillates around flat SMAs with unremarkable volatility', () => {
  const closes = buildCloses([0.5, 1.0, 2.0, 2.5, 1.5], 50, 0)
  const result = classifyRegime({ basedOn: 'SPY', closes })

  assert.equal(result.regime, 'RANGE_BOUND')
})

test('classifies high-vol risk-off when recent volatility spikes far above its own history', () => {
  const closes = buildCloses([0.3, 0.3, 0.3, 0.3, 6], 50, 0)
  const result = classifyRegime({ basedOn: 'SPY', closes })

  assert.equal(result.regime, 'HIGH_VOL_RISK_OFF')
  assert.equal(result.confidence, 'HIGH')
})

test('classifies low-vol crowded when recent volatility collapses near its own flat SMA', () => {
  const closes = buildCloses([3, 3, 3, 3, 0.2], 50, 0)
  const result = classifyRegime({ basedOn: 'SPY', closes })

  assert.equal(result.regime, 'LOW_VOL_CROWDED')
})

test('classifies uncertain rather than a false high-vol read when history is too short for a 200d SMA', () => {
  const closes = buildCloses([1], 50, 0.2)
  const result = classifyRegime({ basedOn: 'SPY', closes })

  assert.equal(result.regime, 'UNCERTAIN')
  assert.equal(result.confidence, 'LOW')
})

test('an event today overrides every other classification', () => {
  const closes = buildCloses([0.5, 1.0, 2.0, 2.5, 1.5], 50, 0.3)
  const result = classifyRegime({ basedOn: 'SPY', closes, nearbyEventDaysAway: 0 })

  assert.equal(result.regime, 'EVENT_WINDOW')
  assert.equal(result.confidence, 'HIGH')
})
