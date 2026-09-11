import assert from 'node:assert/strict'
import test from 'node:test'

import { createShadowErrorDiagnostic, createShadowSignalDiagnostic } from './shadowSignal.ts'

const quality = {
  status: 'DELAYED' as const,
  allowsNewConfirmation: true,
  confidencePenalty: 0.05,
  blockingKeys: [],
  proxyKeys: [],
  observations: [],
}

test('shadow diagnostics report a match without replacing the legacy result', () => {
  const diagnostic = createShadowSignalDiagnostic({
    legacy: { direction: 'BUY', stage: 'SETUP' },
    candidate: { direction: 'BUY', stage: 'SETUP' },
    dataQuality: quality,
    capabilityCoverage: 'FULL',
    ruleValidationStatus: 'UNVALIDATED',
  })

  assert.equal(diagnostic.matchesLegacy, true)
  assert.equal(diagnostic.userOutputSource, 'LEGACY')
  assert.equal(diagnostic.evaluationStatus, 'COMPUTED')
  assert.deepEqual(diagnostic.differences, [])
})

test('a shadow failure remains diagnostic-only and falls back to legacy output', () => {
  const diagnostic = createShadowErrorDiagnostic({
    legacy: { direction: 'SELL', stage: 'WATCH' },
    dataQuality: quality,
  })

  assert.equal(diagnostic.evaluationStatus, 'ERROR')
  assert.equal(diagnostic.errorCode, 'SHADOW_EVALUATION_FAILED')
  assert.equal(diagnostic.userOutputSource, 'LEGACY')
  assert.deepEqual(diagnostic.candidate, diagnostic.legacy)
})

test('shadow diagnostics expose candidate differences while keeping legacy as source', () => {
  const diagnostic = createShadowSignalDiagnostic({
    legacy: { direction: 'BUY', stage: 'CONFIRMED' },
    candidate: { direction: 'BUY', stage: 'WATCH' },
    dataQuality: { ...quality, status: 'STALE', allowsNewConfirmation: false, confidencePenalty: 1, blockingKeys: ['core_quote'] },
    capabilityCoverage: 'PARTIAL',
    ruleValidationStatus: 'PRELIMINARY',
  })

  assert.equal(diagnostic.matchesLegacy, false)
  assert.equal(diagnostic.userOutputSource, 'LEGACY')
  assert.deepEqual(diagnostic.differences, ['阶段：CONFIRMED → WATCH'])
})
