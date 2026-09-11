import type { RegimeAssessment, RegimeConfidence } from '../../src/data/regime.ts'
import type { CoreAssetId } from '../../src/types.ts'
import { percentileRank, round, rollingRealizedVolSeries, simpleMovingAverage } from './metrics.ts'

const UNCALIBRATED_NOTE = '样本不足，暂不调整确认门槛'

export interface RegimeInput {
  basedOn: CoreAssetId
  closes: readonly number[]
  nearbyEventDaysAway?: number
}

/**
 * Deliberately simple and rule-based per PRD 12.4 ("不立即使用黑箱模型"): trend vs 50/200-day
 * SMA, realized-vol percentile against its own trailing 252-day history, and the event
 * calendar. Breadth and credit-market inputs are left out of the classifier for now —
 * folding them in without any calibration data risks hand-tuning an unvalidated black box;
 * this only informs the "全面分析" display, it does not yet gate the confirmation state
 * machine (no historical evidence yet that any regime-specific threshold is warranted).
 */
export function classifyRegime(input: RegimeInput): RegimeAssessment {
  const latestClose = input.closes.at(-1)
  const sma50 = simpleMovingAverage(input.closes, 50)
  const sma200 = simpleMovingAverage(input.closes, 200)
  const volSeries = rollingRealizedVolSeries(input.closes, 20)
  const currentVol = volSeries.at(-1)
  const volatilityPercentile = currentVol !== undefined ? percentileRank(volSeries, currentVol) : undefined

  if (input.nearbyEventDaysAway === 0) {
    return {
      regime: 'EVENT_WINDOW',
      confidence: 'HIGH',
      basedOn: input.basedOn,
      volatilityPercentile,
      ruleApplicabilityNote: '重大数据发布当日，建议提高确认门槛',
    }
  }

  // Checked before any volatility-based regime: a percentile computed against a short,
  // still-warming-up history is unreliable, and claiming HIGH_VOL_RISK_OFF from it would
  // overclaim confidence we don't have. Insufficient trend data means UNCERTAIN, full stop.
  if (latestClose === undefined || sma50 === undefined || sma200 === undefined) {
    return {
      regime: 'UNCERTAIN',
      confidence: 'LOW',
      basedOn: input.basedOn,
      volatilityPercentile,
      ruleApplicabilityNote: '历史数据不足，无法判断市场环境',
    }
  }

  if (volatilityPercentile !== undefined && volatilityPercentile >= 80) {
    return {
      regime: 'HIGH_VOL_RISK_OFF',
      confidence: volatilityPercentile >= 90 ? 'HIGH' : 'MEDIUM',
      basedOn: input.basedOn,
      volatilityPercentile,
      ruleApplicabilityNote: UNCALIBRATED_NOTE,
    }
  }

  const priceVsSma50 = round(((latestClose / sma50) - 1) * 100)
  const priceVsSma200 = round(((latestClose / sma200) - 1) * 100)

  if (volatilityPercentile !== undefined && volatilityPercentile <= 20 && Math.abs(priceVsSma50) < 2) {
    return {
      regime: 'LOW_VOL_CROWDED',
      confidence: volatilityPercentile <= 10 ? 'HIGH' : 'MEDIUM',
      basedOn: input.basedOn,
      volatilityPercentile,
      priceVsSma50,
      priceVsSma200,
      ruleApplicabilityNote: UNCALIBRATED_NOTE,
    }
  }

  if (latestClose > sma50 && sma50 > sma200) {
    return {
      regime: 'UPTREND',
      confidence: confidenceFromDistance(priceVsSma200),
      basedOn: input.basedOn,
      volatilityPercentile,
      priceVsSma50,
      priceVsSma200,
      ruleApplicabilityNote: UNCALIBRATED_NOTE,
    }
  }

  if (latestClose < sma50 && sma50 < sma200) {
    return {
      regime: 'DOWNTREND',
      confidence: confidenceFromDistance(priceVsSma200),
      basedOn: input.basedOn,
      volatilityPercentile,
      priceVsSma50,
      priceVsSma200,
      ruleApplicabilityNote: UNCALIBRATED_NOTE,
    }
  }

  return {
    regime: 'RANGE_BOUND',
    confidence: 'MEDIUM',
    basedOn: input.basedOn,
    volatilityPercentile,
    priceVsSma50,
    priceVsSma200,
    ruleApplicabilityNote: UNCALIBRATED_NOTE,
  }
}

function confidenceFromDistance(priceVsSma200: number): RegimeConfidence {
  return Math.abs(priceVsSma200) > 5 ? 'HIGH' : 'MEDIUM'
}
