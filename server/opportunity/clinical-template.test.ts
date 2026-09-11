import assert from 'node:assert/strict'
import test from 'node:test'

import {
  CLINICAL_RULE_VERSION,
  evaluateClinicalMateriality,
  extractClinicalFacts,
  preScreenClinicalText,
} from './clinical-template.ts'

const sourceUrl = 'https://www.sec.gov/Archives/edgar/data/example/clinical.htm'

test('pre-screens only text that has a phase and clinical-results signal', () => {
  assert.equal(preScreenClinicalText('The company announced a Phase 3 topline clinical trial result.'), true)
  assert.equal(preScreenClinicalText('The company announced a new Chief Financial Officer.'), false)
})

test('extracts a qualifying Phase 3 topline result and evidence spans deterministically', () => {
  const facts = extractClinicalFacts({
    sourceUrl,
    text: 'The Phase 3 trial of ABC-101 in lung cancer met its primary endpoint. The topline results showed no new safety signal. Trial ID: NCT01234567.',
  })

  assert.equal(facts.phase, 'PHASE_3')
  assert.equal(facts.resultType, 'TOPLINE')
  assert.equal(facts.primaryEndpoint, 'MET')
  assert.equal(facts.safety, 'NO_EXPLICIT_NEW_SIGNAL')
  assert.equal(facts.trialId, 'NCT01234567')
  assert.ok(facts.evidenceSpans.length >= 4)
  assert.ok(facts.evidenceSpans.every((span) => span.sourceUrl === sourceUrl))

  const decision = evaluateClinicalMateriality(facts, { sourceVerified: true })
  assert.equal(decision.qualified, true)
  assert.equal(decision.direction, 'POSITIVE')
  assert.equal(decision.materiality, 'MATERIAL')
  assert.equal(decision.ruleVersion, CLINICAL_RULE_VERSION)
  assert.match(decision.snapshotSha256, /^[a-f0-9]{64}$/)
  assert.equal(Object.isFrozen(decision), true)
})

test('fails closed on unclear endpoint, failed endpoint, safety concern, and unverified source', () => {
  const cases = [
    ['The Phase 3 topline study had mixed primary endpoint results.', 'MIXED', 'UNCLEAR'],
    ['The Phase 2b topline study did not meet its primary endpoint.', 'NOT_MET', 'UNCLEAR'],
    ['The Phase 3 final analysis met its primary endpoint, but a new safety signal was observed.', 'MET', 'EXPLICIT_CONCERN'],
    ['The Phase 3 topline study reported encouraging data.', 'UNCLEAR', 'UNCLEAR'],
  ] as const

  for (const [text, endpoint, safety] of cases) {
    const facts = extractClinicalFacts({ sourceUrl, text })
    assert.equal(facts.primaryEndpoint, endpoint)
    assert.equal(facts.safety, safety)
    const decision = evaluateClinicalMateriality(facts, { sourceVerified: false })
    assert.equal(decision.qualified, false)
    assert.ok(decision.reasons.length > 0)
  }
})

test('treats conflicting phase or endpoint signals as unclear instead of guessing', () => {
  const facts = extractClinicalFacts({
    sourceUrl,
    text: 'The Phase 2b / Phase 3 topline study met one primary endpoint but failed another primary endpoint.',
  })

  assert.equal(facts.phase, 'UNCLEAR')
  assert.equal(facts.primaryEndpoint, 'MIXED')
  assert.equal(evaluateClinicalMateriality(facts, { sourceVerified: true }).qualified, false)
})

test('does not mistake negated safety language for a safety concern', () => {
  const facts = extractClinicalFacts({
    sourceUrl,
    text: 'The Phase 2b final results met the primary endpoint, with no new safety concerns and a consistent safety profile.',
  })

  assert.equal(facts.safety, 'NO_EXPLICIT_NEW_SIGNAL')
  assert.equal(evaluateClinicalMateriality(facts, { sourceVerified: true }).qualified, true)

  const article = extractClinicalFacts({
    sourceUrl,
    text: 'The Phase 3 final results met the primary endpoint, without a new safety signal.',
  })
  assert.equal(article.safety, 'NO_EXPLICIT_NEW_SIGNAL')
})

test('recognizes endpoint-first wording and keeps combined phases fail-closed', () => {
  const met = extractClinicalFacts({
    sourceUrl,
    text: 'The Phase 3 final results reported that the primary endpoint was met, with no new safety signals.',
  })
  assert.equal(met.primaryEndpoint, 'MET')
  assert.equal(evaluateClinicalMateriality(met, { sourceVerified: true }).qualified, true)

  const notMet = extractClinicalFacts({
    sourceUrl,
    text: 'The Phase 3 topline study reported that the primary endpoint was not met.',
  })
  assert.equal(notMet.primaryEndpoint, 'NOT_MET')
  assert.equal(evaluateClinicalMateriality(notMet, { sourceVerified: true }).qualified, false)

  const combinedPhase = extractClinicalFacts({
    sourceUrl,
    text: 'The Phase 2/3 topline study met its primary endpoint.',
  })
  assert.equal(combinedPhase.phase, 'UNCLEAR')
  assert.equal(evaluateClinicalMateriality(combinedPhase, { sourceVerified: true }).qualified, false)
})

test('requires explicit safety evidence and understands efficacy-endpoint wording', () => {
  const missingSafety = extractClinicalFacts({
    sourceUrl,
    text: 'The Phase 3 topline trial met its primary endpoint. No safety results were included in this update.',
  })
  assert.equal(missingSafety.safety, 'UNCLEAR')
  assert.equal(evaluateClinicalMateriality(missingSafety, { sourceVerified: true }).qualified, false)

  const significantEndpoint = extractClinicalFacts({
    sourceUrl,
    text: 'The Phase 2b topline trial primary endpoint showed a statistically significant dose response. The treatment was well tolerated.',
  })
  assert.equal(significantEndpoint.primaryEndpoint, 'MET')

  const failedEfficacyEndpoint = extractClinicalFacts({
    sourceUrl,
    text: 'The Phase 3 topline trial did not meet statistical significance in the primary efficacy endpoint. The treatment was well tolerated.',
  })
  assert.equal(failedEfficacyEndpoint.primaryEndpoint, 'NOT_MET')

  const negatedSeriousEvents = extractClinicalFacts({
    sourceUrl,
    text: 'The Phase 3 topline trial met its primary endpoint. No serious adverse events were drug-related.',
  })
  assert.equal(negatedSeriousEvents.safety, 'NO_EXPLICIT_NEW_SIGNAL')
})

test('does not let later safety concerns or negative significance hide behind positive wording', () => {
  const laterConcern = extractClinicalFacts({
    sourceUrl,
    text: 'The Phase 3 topline trial met its primary endpoint. No new safety signal was observed, although serious adverse events were higher in the treatment arm.',
  })
  assert.equal(laterConcern.safety, 'EXPLICIT_CONCERN')
  assert.equal(evaluateClinicalMateriality(laterConcern, { sourceVerified: true }).qualified, false)

  const worsening = extractClinicalFacts({
    sourceUrl,
    text: 'The Phase 3 topline trial primary endpoint showed a statistically significant worsening. The treatment was well tolerated.',
  })
  assert.equal(worsening.primaryEndpoint, 'UNCLEAR')
  assert.equal(evaluateClinicalMateriality(worsening, { sourceVerified: true }).qualified, false)

  const notSignificant = extractClinicalFacts({
    sourceUrl,
    text: 'The Phase 3 topline trial primary endpoint was not statistically significant. The treatment was well tolerated.',
  })
  assert.equal(notSignificant.primaryEndpoint, 'NOT_MET')
})
