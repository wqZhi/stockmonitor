import type { CapabilityCoverage, RuleValidationStatus } from '../../src/data/assetProfile.ts'
import type { Direction, SectorVote, SignalStage } from '../../src/types.ts'
import type { AssetDataQualitySummary } from './dataQuality.ts'

export interface SignalProjection {
  readonly direction: Direction
  readonly stage: SignalStage
}

export interface CandidateObservation {
  readonly marketDataAt: string
  readonly votes: readonly SectorVote[]
}

export interface ShadowSignalDiagnostic {
  readonly legacy: SignalProjection
  readonly candidate: SignalProjection
  readonly matchesLegacy: boolean
  readonly differences: readonly string[]
  readonly userOutputSource: 'LEGACY'
  readonly evaluationStatus: 'COMPUTED' | 'ERROR'
  readonly errorCode?: 'SHADOW_EVALUATION_FAILED'
  readonly dataQuality: AssetDataQualitySummary
  readonly capabilityCoverage: CapabilityCoverage
  readonly ruleValidationStatus: RuleValidationStatus
  readonly candidateObservation?: CandidateObservation
}

interface ShadowSignalInput {
  readonly legacy: SignalProjection
  readonly candidate: SignalProjection
  readonly dataQuality: AssetDataQualitySummary
  readonly capabilityCoverage: CapabilityCoverage
  readonly ruleValidationStatus: RuleValidationStatus
  readonly candidateObservation?: CandidateObservation
}

export function createShadowSignalDiagnostic(input: ShadowSignalInput): ShadowSignalDiagnostic {
  const candidateObservation = input.candidateObservation === undefined
    ? undefined
    : Object.freeze({
      marketDataAt: input.candidateObservation.marketDataAt,
      votes: Object.freeze([...input.candidateObservation.votes]),
    })
  const differences = [
    ...(input.legacy.direction === input.candidate.direction
      ? []
      : [`方向：${input.legacy.direction} → ${input.candidate.direction}`]),
    ...(input.legacy.stage === input.candidate.stage
      ? []
      : [`阶段：${input.legacy.stage} → ${input.candidate.stage}`]),
  ]

  return Object.freeze({
    legacy: Object.freeze({ ...input.legacy }),
    candidate: Object.freeze({ ...input.candidate }),
    matchesLegacy: differences.length === 0,
    differences: Object.freeze(differences),
    userOutputSource: 'LEGACY',
    evaluationStatus: 'COMPUTED',
    dataQuality: input.dataQuality,
    capabilityCoverage: input.capabilityCoverage,
    ruleValidationStatus: input.ruleValidationStatus,
    candidateObservation,
  })
}

export function createShadowErrorDiagnostic(input: {
  readonly legacy: SignalProjection
  readonly dataQuality: AssetDataQualitySummary
}): ShadowSignalDiagnostic {
  return Object.freeze({
    legacy: Object.freeze({ ...input.legacy }),
    candidate: Object.freeze({ ...input.legacy }),
    matchesLegacy: false,
    differences: Object.freeze(['影子评估失败，未执行候选比较']),
    userOutputSource: 'LEGACY',
    evaluationStatus: 'ERROR',
    errorCode: 'SHADOW_EVALUATION_FAILED',
    dataQuality: input.dataQuality,
    capabilityCoverage: 'PARTIAL',
    ruleValidationStatus: 'UNVALIDATED',
  })
}
