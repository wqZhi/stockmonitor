import type { CapabilityCoverage, CoverageAssessment, RuleValidationStatus } from '../../src/data/assetProfile.ts'
import type { SectorId } from '../../src/types.ts'

/** Thresholds mirror PRD 16.5's sample-size display rules (20/50/100 occurrences). */
function deriveValidationStatus(sampleCount: number, passedOutOfSampleBenchmark: boolean): RuleValidationStatus {
  if (sampleCount >= 100 && passedOutOfSampleBenchmark) return 'VALIDATED'
  if (sampleCount >= 50) return 'CALIBRATED'
  if (sampleCount >= 20) return 'PRELIMINARY'
  return 'UNVALIDATED'
}

export interface CoverageInput {
  symbolSupported?: boolean
  coreDataAvailable: boolean
  templateImplemented?: boolean
  proxiedSectors: readonly SectorId[]
  validatedSampleCount: number
  passedOutOfSampleBenchmark?: boolean
}

/**
 * Capability coverage describes what the system can analyze. Statistical maturity is
 * returned independently so a complete but unvalidated template remains FULL + UNVALIDATED.
 */
export function computeCoverage(input: CoverageInput): CoverageAssessment {
  const ruleValidationStatus = deriveValidationStatus(
    input.validatedSampleCount,
    input.passedOutOfSampleBenchmark === true,
  )
  const reasons: string[] = []

  if (input.symbolSupported === false) {
    reasons.push('代码无有效数据或没有适用的分析模板')
    return {
      capabilityCoverage: 'UNSUPPORTED',
      ruleValidationStatus,
      validatedSampleCount: input.validatedSampleCount,
      proxiedSectors: input.proxiedSectors,
      reasons,
    }
  }

  if (!input.coreDataAvailable) {
    reasons.push('核心行情数据不可用')
    return {
      capabilityCoverage: 'QUOTE_ONLY',
      ruleValidationStatus,
      validatedSampleCount: input.validatedSampleCount,
      proxiedSectors: input.proxiedSectors,
      reasons,
    }
  }

  if (input.proxiedSectors.length > 0) reasons.push(`${input.proxiedSectors.join('、')} 板块依赖代理数据`)
  if (input.templateImplemented === false) reasons.push('资产分析模板尚未完整实现')
  if (ruleValidationStatus === 'UNVALIDATED') reasons.push('分析能力可用，但规则尚未积累到最低验证样本量（20 次）')
  if (input.validatedSampleCount >= 100 && !input.passedOutOfSampleBenchmark) {
    reasons.push('样本量已达到 100 次，但尚未通过样本外基准比较')
  }

  const capabilityCoverage: CapabilityCoverage = input.proxiedSectors.length > 0 || input.templateImplemented === false
    ? 'PARTIAL'
    : 'FULL'
  if (reasons.length === 0) reasons.push('关键数据齐全且资产分析模板已实现')

  return {
    capabilityCoverage,
    ruleValidationStatus,
    validatedSampleCount: input.validatedSampleCount,
    proxiedSectors: input.proxiedSectors,
    reasons,
  }
}
