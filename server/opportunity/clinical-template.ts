import { createHash } from 'node:crypto'

import {
  createEvidenceSpan,
  type EvidenceSpan,
  type SourceVerificationStatus,
} from './domain.ts'

export const CLINICAL_RULE_VERSION = 'clinical-topline-v1'

export type ClinicalPhase = 'PHASE_2B' | 'PHASE_3' | 'OTHER' | 'UNCLEAR'
export type ClinicalResultType = 'TOPLINE' | 'FINAL' | 'OTHER' | 'UNCLEAR'
export type PrimaryEndpointStatus = 'MET' | 'NOT_MET' | 'MIXED' | 'UNCLEAR'
export type SafetyStatus = 'NO_EXPLICIT_NEW_SIGNAL' | 'EXPLICIT_CONCERN' | 'UNCLEAR'
export type ClinicalExtractionStatus = 'COMPLETE' | 'PARTIAL' | 'CONFLICT'
export type ClinicalDirection = 'POSITIVE' | 'NEGATIVE' | 'MIXED' | 'UNKNOWN'
export type ClinicalMateriality = 'MATERIAL' | 'NOT_MATERIAL' | 'UNKNOWN'

export interface ClinicalTextInput {
  readonly sourceUrl: string
  readonly text: string
}

export interface ClinicalFacts {
  readonly phase: ClinicalPhase
  readonly resultType: ClinicalResultType
  readonly primaryEndpoint: PrimaryEndpointStatus
  readonly safety: SafetyStatus
  readonly productName: string | null
  readonly indication: string | null
  readonly trialId: string | null
  readonly evidenceSpans: readonly EvidenceSpan[]
  readonly extractionStatus: ClinicalExtractionStatus
}

export interface ClinicalMaterialityInput {
  readonly sourceVerified: boolean
  readonly sourceStatus?: SourceVerificationStatus
}

export interface ClinicalRuleSnapshot {
  readonly ruleVersion: string
  readonly qualification: Readonly<{
    readonly phases: readonly ['PHASE_2B', 'PHASE_3']
    readonly resultTypes: readonly ['TOPLINE', 'FINAL']
    readonly primaryEndpoint: 'MET'
    readonly safety: 'NO_EXPLICIT_NEW_SIGNAL'
    readonly sourceStatus: 'VERIFIED'
  }>
}

export interface ClinicalMaterialityDecision {
  readonly qualified: boolean
  readonly direction: ClinicalDirection
  readonly materiality: ClinicalMateriality
  readonly reasons: readonly string[]
  readonly ruleVersion: string
  readonly ruleSnapshot: ClinicalRuleSnapshot
  readonly snapshotSha256: string
}

interface LocatedMatch {
  readonly text: string
  readonly start: number
  readonly end: number
  readonly captures: readonly string[]
}

const PHASE_2B = /\bphase\s*(?:2b|IIb)\b/i
const PHASE_3 = /\bphase\s*(?:3|III)\b/i
const OTHER_PHASE = /\bphase\s*(?:1|I|2|II|4|IV)\b/i
const COMBINED_PHASE = /\bphase\s*(?:2\s*\/\s*3|2b\s*\/\s*3|3\s*\/\s*4|II\s*\/\s*III)\b/i
const TOPLINE = /\btop[\s-]?line\b/i
const FINAL = /\bfinal\s+(?:analysis|results?|data|readout)\b/i
const OTHER_RESULT = /\b(?:interim|preliminary|exploratory|readout|results?|data)\b/i
const PRIMARY_ENDPOINT = '(?:co[- ]?)?primary(?:\\s+(?:efficacy|safety|clinical|overall|key|pre[- ]?specified))?\\s+endpoint(?:s)?'
const MIXED_ENDPOINT = new RegExp('\\bmixed\\s+(?:primary\\s+)?endpoint\\s+results?\\b|\\bone\\s+(?:of\\s+)?(?:the\\s+)?' + PRIMARY_ENDPOINT + '[^.\\n]{0,100}\\b(?:another|second)\\s+primary\\s+endpoint\\b', 'i')
const MET_ENDPOINT = new RegExp('\\b(?:met|achieved|reached|demonstrated)\\b[^.\\n]{0,100}\\b' + PRIMARY_ENDPOINT + '\\b|\\b' + PRIMARY_ENDPOINT + '\\s+(?:was|were)\\s+(?:met|achieved|reached|demonstrated)\\b', 'i')
const NOT_MET_ENDPOINT = new RegExp('\\b(?:did\\s+not\\s+(?:meet|achieve|reach)|failed(?:\\s+to\\s+(?:meet|achieve|reach))?|missed)\\b[^.\\n]{0,100}\\b' + PRIMARY_ENDPOINT + '\\b|\\b' + PRIMARY_ENDPOINT + '\\s+(?:was|were)\\s+(?:not\\s+met|missed|not\\s+achieved|not\\s+reached)\\b', 'i')
const SIGNIFICANT_MET_ENDPOINT = new RegExp('\\b' + PRIMARY_ENDPOINT + '\\b[^.\\n]{0,140}\\b(?:showed|demonstrated|reported)\\b[^.\\n]{0,80}\\b(?:statistically\\s+)?significant\\b', 'i')
const SIGNIFICANT_NOT_MET_ENDPOINT = new RegExp('(?:\\b(?:did\\s+not\\s+(?:meet|achieve|reach)|failed(?:\\s+to\\s+(?:meet|achieve|reach))?)\\b[^.\\n]{0,100}\\b(?:statistical(?:ly)?\\s+significance|significant)\\b[^.\\n]{0,100}\\b' + PRIMARY_ENDPOINT + '\\b|\\b' + PRIMARY_ENDPOINT + '\\b[^.\\n]{0,100}\\b(?:did\\s+not|failed\\s+to|was\\s+not)\\b[^.\\n]{0,80}\\b(?:statistical(?:ly)?\\s+significance|significant)\\b)', 'i')
const SAFETY_CONCERN = /\b(?:new|unexpected|emerging|serious|significant)?\s*safety\s+(?:signal|concern|issue|finding|risk)s?\b|\b(?:unexpected|serious|fatal|life[- ]threatening)\s+(?:adverse events?|safety findings?)\b/i
const NO_SAFETY_SIGNAL = /\b(?:no|without)\s+(?:(?:any|a|an)\s+)?(?:new\s+)?safety\s+(?:signal|concern|issue|finding)s?\b|\b(?:manageable|favorable|comparable|consistent|unchanged)(?:\s+\w+){0,4}\s+safety\s+profile\b|\bsafety\s+profile\s+(?:was|remained|is)\s+(?:generally\s+)?(?:consistent|unchanged|favorable|comparable|manageable|managed)\b|\bsafety\s+(?:was|remained|is)\s+(?:generally\s+)?(?:consistent|unchanged|favorable|comparable|manageable|managed)\b|\b(?:well[- ]tolerated|generally\s+safe|safe\s+and\s+well[- ]tolerated)\b|\bno(?:\s+[\w-]+){0,4}\s+(?:serious\s+)?adverse events?\b/i
const AMBIGUOUS_SAFETY = /\b(?:safety|adverse events?)\b[^.\n]{0,80}\b(?:unclear|unknown|cannot\s+be\s+determined|not\s+yet\s+known)\b/i
const TRIAL_NCT = /\bNCT\d{8}\b/i
const TRIAL_LABEL = /\b(?:trial|study|protocol)\s*(?:ID|identifier|number)?\s*[:#-]\s*([A-Z0-9][A-Z0-9._/-]{1,60})\b/i
const PRODUCT_LABEL = /\b(?:product|drug|therapy|candidate|compound)\s*(?:name)?\s*[:#-]\s*([A-Z0-9][A-Z0-9._-]{1,60})\b/i
const PRODUCT_TRIAL = /\b(?:trial|study)\s+of\s+([A-Z][A-Za-z0-9-]{1,60})\b/
const PRODUCT_CANDIDATE = /\b([A-Z][A-Za-z0-9-]{1,60})\s+(?:candidate|therapy|drug)\b/
const INDICATION_LABEL = /\bindication\s*[:#-]\s*([^.;\n]{3,120})/i
const INDICATION_PHRASE = /\b(?:for\s+the\s+treatment\s+of|in\s+patients\s+with|in)\s+([^.;\n]{3,120})/i

/**
 * Cheap, deterministic pre-screen used before downloading or deeply parsing a
 * filing.  It intentionally requires both a trial phase and a clinical signal.
 */
export function preScreenClinicalText(text: string): boolean {
  if (typeof text !== 'string' || text.trim().length === 0) return false
  return Boolean((locate(text, PHASE_2B) || locate(text, PHASE_3) || locate(text, OTHER_PHASE))
    && /\b(?:clinical|trial|top[\s-]?line|primary\s+endpoint|patient|placebo)\b/i.test(text))
}

export const isLikelyClinicalText = preScreenClinicalText

export function extractClinicalFacts(input: ClinicalTextInput): ClinicalFacts
export function extractClinicalFacts(text: string, sourceUrl: string): ClinicalFacts
export function extractClinicalFacts(inputOrText: ClinicalTextInput | string, sourceUrl?: string): ClinicalFacts {
  const input: ClinicalTextInput = typeof inputOrText === 'string'
    ? { text: inputOrText, sourceUrl: sourceUrl ?? '' }
    : inputOrText
  if (typeof input.text !== 'string' || input.text.trim().length === 0) throw new Error('clinical text must be non-empty')
  if (typeof input.sourceUrl !== 'string' || input.sourceUrl.trim().length === 0) throw new Error('clinical sourceUrl must be non-empty')

  const evidence: EvidenceSpan[] = []
  const phase2b = locate(input.text, PHASE_2B)
  const phase3 = locate(input.text, PHASE_3)
  const otherPhase = locate(input.text, OTHER_PHASE)
  const combinedPhase = locate(input.text, COMBINED_PHASE)
  const phase: ClinicalPhase = combinedPhase || (phase2b && phase3) || (phase2b && otherPhase) || (phase3 && otherPhase)
    ? 'UNCLEAR'
    : phase2b
      ? 'PHASE_2B'
      : phase3
        ? 'PHASE_3'
        : otherPhase
          ? 'OTHER'
          : 'UNCLEAR'
  addEvidence(evidence, input.sourceUrl, combinedPhase, 'phase')
  addEvidence(evidence, input.sourceUrl, phase2b, 'phase')
  addEvidence(evidence, input.sourceUrl, phase3, 'phase')
  if (!phase2b && !phase3) addEvidence(evidence, input.sourceUrl, otherPhase, 'phase')

  const topline = locate(input.text, TOPLINE)
  const final = locate(input.text, FINAL)
  const otherResult = locate(input.text, OTHER_RESULT)
  const resultType: ClinicalResultType = final
    ? 'FINAL'
    : topline
      ? 'TOPLINE'
      : otherResult
        ? 'OTHER'
        : 'UNCLEAR'
  addEvidence(evidence, input.sourceUrl, final ?? topline ?? otherResult, 'resultType')

  const mixedEndpoint = locate(input.text, MIXED_ENDPOINT)
  const metEndpoint = locate(input.text, MET_ENDPOINT)
  const significantMetEndpoint = locate(input.text, SIGNIFICANT_MET_ENDPOINT)
  const notMetEndpoint = locate(input.text, NOT_MET_ENDPOINT)
  const significantNotMetEndpoint = locate(input.text, SIGNIFICANT_NOT_MET_ENDPOINT)
  const positiveEndpoint = metEndpoint ?? (significantMetEndpoint && !isNegativeSignificance(input.text, significantMetEndpoint) ? significantMetEndpoint : null)
  const negativeEndpoint = notMetEndpoint ?? significantNotMetEndpoint
  const primaryEndpoint: PrimaryEndpointStatus = mixedEndpoint || (positiveEndpoint && negativeEndpoint)
    ? 'MIXED'
    : positiveEndpoint
      ? 'MET'
      : negativeEndpoint
        ? 'NOT_MET'
        : 'UNCLEAR'
  addEvidence(evidence, input.sourceUrl, mixedEndpoint ?? positiveEndpoint ?? negativeEndpoint, 'primaryEndpoint')

  const safetyConcern = locateNonNegated(input.text, SAFETY_CONCERN)
  const noSafetySignal = locate(input.text, NO_SAFETY_SIGNAL)
  const safety: SafetyStatus = safetyConcern
    ? 'EXPLICIT_CONCERN'
    : locate(input.text, AMBIGUOUS_SAFETY)
      ? 'UNCLEAR'
      : noSafetySignal
        ? 'NO_EXPLICIT_NEW_SIGNAL'
        : 'UNCLEAR'
  addEvidence(evidence, input.sourceUrl, safetyConcern ?? noSafetySignal, 'safety')

  const trialMatch = locate(input.text, TRIAL_NCT) ?? locate(input.text, TRIAL_LABEL)
  const trialId = trialMatch
    ? (trialMatch.captures[0] ?? trialMatch.text).toUpperCase()
    : null
  addEvidence(evidence, input.sourceUrl, trialMatch, 'trialId')

  const productMatch = locate(input.text, PRODUCT_LABEL) ?? locate(input.text, PRODUCT_TRIAL) ?? locate(input.text, PRODUCT_CANDIDATE)
  const productName = productMatch?.captures[0] ?? null
  addEvidence(evidence, input.sourceUrl, productMatch, 'productName')

  const indicationMatch = locate(input.text, INDICATION_LABEL) ?? locate(input.text, INDICATION_PHRASE)
  const indication = cleanIndication(indicationMatch?.captures[0] ?? null)
  addEvidence(evidence, input.sourceUrl, indicationMatch, 'indication')

  const conflict = Boolean(combinedPhase || (phase2b && phase3) || (phase2b && otherPhase) || (phase3 && otherPhase))
  const incomplete = phase === 'UNCLEAR' || resultType === 'UNCLEAR' || primaryEndpoint === 'UNCLEAR' || safety === 'UNCLEAR'
  const extractionStatus: ClinicalExtractionStatus = conflict ? 'CONFLICT' : incomplete ? 'PARTIAL' : 'COMPLETE'

  return Object.freeze({
    phase,
    resultType,
    primaryEndpoint,
    safety,
    productName,
    indication,
    trialId,
    evidenceSpans: Object.freeze(evidence),
    extractionStatus,
  })
}

export function evaluateClinicalMateriality(
  facts: ClinicalFacts,
  source: ClinicalMaterialityInput,
): ClinicalMaterialityDecision {
  const reasons: string[] = []
  const sourceVerified = source.sourceVerified === true && source.sourceStatus !== 'PARTIAL' && source.sourceStatus !== 'UNVERIFIED'
  if (!sourceVerified) reasons.push('SOURCE_NOT_VERIFIED')
  if (facts.phase !== 'PHASE_2B' && facts.phase !== 'PHASE_3') reasons.push('PHASE_OUT_OF_SCOPE')
  if (facts.resultType !== 'TOPLINE' && facts.resultType !== 'FINAL') reasons.push('RESULT_TYPE_OUT_OF_SCOPE')
  if (facts.primaryEndpoint !== 'MET') reasons.push(facts.primaryEndpoint === 'UNCLEAR' ? 'PRIMARY_ENDPOINT_UNCLEAR' : 'PRIMARY_ENDPOINT_NOT_MET')
  if (facts.safety !== 'NO_EXPLICIT_NEW_SIGNAL') reasons.push(facts.safety === 'UNCLEAR' ? 'SAFETY_UNCLEAR' : 'EXPLICIT_SAFETY_CONCERN')
  if (facts.extractionStatus !== 'COMPLETE') reasons.push('FACTS_INCOMPLETE_OR_CONFLICTING')

  const qualified = sourceVerified
    && facts.phase !== 'OTHER' && facts.phase !== 'UNCLEAR'
    && facts.resultType !== 'OTHER' && facts.resultType !== 'UNCLEAR'
    && facts.primaryEndpoint === 'MET'
    && facts.safety === 'NO_EXPLICIT_NEW_SIGNAL'
    && facts.extractionStatus === 'COMPLETE'
  const direction: ClinicalDirection = facts.primaryEndpoint === 'MET'
    ? 'POSITIVE'
    : facts.primaryEndpoint === 'NOT_MET'
      ? 'NEGATIVE'
      : facts.primaryEndpoint === 'MIXED'
        ? 'MIXED'
        : 'UNKNOWN'
  const materiality: ClinicalMateriality = qualified
    ? 'MATERIAL'
    : reasons.some((reason) => reason.endsWith('UNCLEAR') || reason === 'SOURCE_NOT_VERIFIED' || reason === 'FACTS_INCOMPLETE_OR_CONFLICTING')
      ? 'UNKNOWN'
      : 'NOT_MATERIAL'
  const ruleSnapshot: ClinicalRuleSnapshot = Object.freeze({
    ruleVersion: CLINICAL_RULE_VERSION,
    qualification: Object.freeze({
      phases: ['PHASE_2B', 'PHASE_3'] as const,
      resultTypes: ['TOPLINE', 'FINAL'] as const,
      primaryEndpoint: 'MET' as const,
      safety: 'NO_EXPLICIT_NEW_SIGNAL' as const,
      sourceStatus: 'VERIFIED' as const,
    }),
  })
  const snapshotSha256 = createHash('sha256').update(JSON.stringify({
    ruleSnapshot,
    facts: {
      phase: facts.phase,
      resultType: facts.resultType,
      primaryEndpoint: facts.primaryEndpoint,
      safety: facts.safety,
      extractionStatus: facts.extractionStatus,
    },
    sourceVerified,
  })).digest('hex')

  return Object.freeze({
    qualified,
    direction,
    materiality,
    reasons: Object.freeze(reasons),
    ruleVersion: CLINICAL_RULE_VERSION,
    ruleSnapshot,
    snapshotSha256,
  })
}

function locate(text: string, pattern: RegExp): LocatedMatch | null {
  const flags = pattern.flags.replace('g', '')
  const match = new RegExp(pattern.source, flags).exec(text)
  if (!match || match.index === undefined) return null
  return Object.freeze({
    text: match[0],
    start: match.index,
    end: match.index + match[0].length,
    captures: Object.freeze(match.slice(1).filter((value): value is string => value !== undefined)),
  })
}

function locateNonNegated(text: string, pattern: RegExp): LocatedMatch | null {
  const flags = pattern.flags.replace('g', '')
  const matcher = new RegExp(pattern.source, `${flags}g`)
  let match: RegExpExecArray | null
  while ((match = matcher.exec(text)) !== null) {
    if (match.index === undefined) continue
    const candidate = Object.freeze({
      text: match[0],
      start: match.index,
      end: match.index + match[0].length,
      captures: Object.freeze(match.slice(1).filter((value): value is string => value !== undefined)),
    })
    const prefix = text.slice(Math.max(0, candidate.start - 24), candidate.start)
    if (!/\b(?:no|without|not|never)\b(?:\s+[\w-]+){0,4}\s*$/i.test(prefix)) return candidate
  }
  return null
}

function isNegativeSignificance(text: string, match: LocatedMatch): boolean {
  const sentenceEnd = text.slice(match.end).search(/[.\n]/)
  const context = text.slice(match.start, sentenceEnd < 0 ? Math.min(text.length, match.end + 100) : match.end + sentenceEnd)
  return /\b(?:not|no|never|failed|missed|worsen(?:ing|ed)?|deteriorat(?:e|ed|ion)|inferior|harm(?:ful)?|adverse)\b/i.test(context)
}

function addEvidence(target: EvidenceSpan[], sourceUrl: string, match: LocatedMatch | null, fact: string): void {
  if (!match) return
  target.push(createEvidenceSpan({
    sourceUrl,
    excerpt: match.text,
    startOffset: match.start,
    endOffset: match.end,
    fact,
  }))
}

function cleanIndication(value: string | null): string | null {
  if (!value) return null
  const cleaned = value
    .replace(/\s+(?:met|failed|achieved|reached|showed|demonstrated|reported)\b.*$/i, '')
    .replace(/[,:;]+$/, '')
    .trim()
  return cleaned.length > 0 ? cleaned : null
}
