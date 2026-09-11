import assert from 'node:assert/strict'
import test from 'node:test'

import { computeCoverage } from './coverage.ts'

test('QUOTE_ONLY when core data is unavailable, regardless of sample count', () => {
  const result = computeCoverage({ coreDataAvailable: false, proxiedSectors: [], validatedSampleCount: 200, passedOutOfSampleBenchmark: true })
  assert.equal(result.capabilityCoverage, 'QUOTE_ONLY')
  assert.equal(result.ruleValidationStatus, 'VALIDATED')
  assert.ok(result.reasons.some((reason) => reason.includes('核心行情')))
})

test('PARTIAL when data is real but the rule has not cleared the minimum sample bar', () => {
  const result = computeCoverage({ coreDataAvailable: true, proxiedSectors: [], validatedSampleCount: 5 })
  assert.equal(result.capabilityCoverage, 'FULL')
  assert.equal(result.ruleValidationStatus, 'UNVALIDATED')
})

test('PARTIAL when the rule is validated but a sector still relies on proxy data', () => {
  const result = computeCoverage({ coreDataAvailable: true, proxiedSectors: ['volatility', 'breadth'], validatedSampleCount: 150, passedOutOfSampleBenchmark: true })
  assert.equal(result.capabilityCoverage, 'PARTIAL')
  assert.equal(result.ruleValidationStatus, 'VALIDATED')
  assert.ok(result.reasons.some((reason) => reason.includes('volatility')))
})

test('sample count never changes capability coverage', () => {
  const unvalidated = computeCoverage({ coreDataAvailable: true, proxiedSectors: [], validatedSampleCount: 0 })
  const validated = computeCoverage({ coreDataAvailable: true, proxiedSectors: [], validatedSampleCount: 120, passedOutOfSampleBenchmark: true })

  assert.equal(unvalidated.capabilityCoverage, 'FULL')
  assert.equal(validated.capabilityCoverage, 'FULL')
  assert.equal(unvalidated.ruleValidationStatus, 'UNVALIDATED')
  assert.equal(validated.ruleValidationStatus, 'VALIDATED')
})

test('an incomplete template is PARTIAL regardless of validation maturity', () => {
  const result = computeCoverage({
    coreDataAvailable: true,
    templateImplemented: false,
    proxiedSectors: [],
    validatedSampleCount: 120,
    passedOutOfSampleBenchmark: true,
  })

  assert.equal(result.capabilityCoverage, 'PARTIAL')
  assert.equal(result.ruleValidationStatus, 'VALIDATED')
})

test('100 samples remain CALIBRATED until the out-of-sample benchmark passes', () => {
  const result = computeCoverage({
    coreDataAvailable: true,
    proxiedSectors: [],
    validatedSampleCount: 120,
    passedOutOfSampleBenchmark: false,
  })

  assert.equal(result.ruleValidationStatus, 'CALIBRATED')
})

test('an unsupported symbol is distinct from quote-only capability', () => {
  const result = computeCoverage({
    symbolSupported: false,
    coreDataAvailable: false,
    proxiedSectors: [],
    validatedSampleCount: 0,
  })

  assert.equal(result.capabilityCoverage, 'UNSUPPORTED')
})

test('validation status steps through PRD 16.5 thresholds', () => {
  assert.equal(computeCoverage({ coreDataAvailable: true, proxiedSectors: [], validatedSampleCount: 19 }).ruleValidationStatus, 'UNVALIDATED')
  assert.equal(computeCoverage({ coreDataAvailable: true, proxiedSectors: [], validatedSampleCount: 20 }).ruleValidationStatus, 'PRELIMINARY')
  assert.equal(computeCoverage({ coreDataAvailable: true, proxiedSectors: [], validatedSampleCount: 50 }).ruleValidationStatus, 'CALIBRATED')
  assert.equal(computeCoverage({ coreDataAvailable: true, proxiedSectors: [], validatedSampleCount: 100, passedOutOfSampleBenchmark: true }).ruleValidationStatus, 'VALIDATED')
})
