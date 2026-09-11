import type { CapabilityCoverage, RuleValidationStatus } from '../api/watchlist'

const coverageLabels: Record<CapabilityCoverage, string> = {
  FULL: '完整覆盖', PARTIAL: '部分覆盖', QUOTE_ONLY: '仅行情', UNSUPPORTED: '暂不支持',
}
const validationLabels: Record<RuleValidationStatus, string> = {
  UNVALIDATED: '规则未验证', PRELIMINARY: '初步验证', CALIBRATED: '已校准', VALIDATED: '规则已验证',
}

export function CapabilityBadge({ coverage }: { coverage: CapabilityCoverage }) {
  return <span className={`capability-badge capability-${coverage.toLowerCase()}`}>{coverageLabels[coverage]}</span>
}

export function RuleValidationBadge({ status }: { status: RuleValidationStatus }) {
  return <span className={`rule-badge rule-${status.toLowerCase()}`}>{validationLabels[status]}</span>
}
