import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'

import type { DrawdownClassification, DrawdownDecomposition } from '../market/drawdown-decomposition.ts'
import type { FinancialSafety, SafetyRating } from '../single-stock/financial-safety.ts'

/**
 * A pre-committed ladder for adding into a decline.
 *
 * This is not a buy signal and derives from no forecast. Nothing here predicts where
 * the bottom is, because nothing can: the ladder exists precisely because that question
 * is unanswerable. It converts "is this the bottom" — which cannot be answered — into
 * "how much do I add at each depth", which can always be executed.
 *
 * The arithmetic is the whole argument. Buying the entire position at the high and
 * riding it to -26% loses money; the same capital spread across -30/-40/-50 bands is
 * ahead at the identical price. The ladder gives up the perfect entry, which was never
 * obtainable, in exchange for an outcome that needs no prediction at all.
 *
 * Two gates make it safe, and both fail closed. Without them a ladder is a machine for
 * averaging into companies that never come back: the sector check (Phase 2) separates a
 * cyclical decline from one company unravelling, and the solvency check (Phase 3) keeps
 * it away from balance sheets that may not survive the cycle. An unchecked stock is
 * never eligible — not checked is not the same as safe.
 *
 * Paper mode throughout. It plans; it never places, sizes against a live account, or
 * claims a position was filled.
 */

export interface DrawdownGridConfig {
  readonly version: string
  readonly startDrawdownPct: number
  readonly stepPct: number
  readonly bandCount: number
  readonly maxPositionBps: number
  readonly eligibleClassifications: readonly DrawdownClassification[]
  readonly eligibleSafetyRatings: readonly SafetyRating[]
}

export interface GridBand {
  readonly drawdownPct: number
  readonly amountCents: number
  readonly cumulativeAmountCents: number
  /** Portfolio weight once this band and every shallower one is filled. */
  readonly cumulativePositionBps: number
  readonly triggered: boolean
}

export interface DrawdownGridPlan {
  readonly symbol: string
  readonly status: 'ELIGIBLE' | 'BLOCKED'
  readonly blockedReason?: string
  readonly currentDrawdownPct?: number
  readonly deepestTriggeredPct?: number
  readonly bands: readonly GridBand[]
  readonly totalAllocationCents: number
  readonly maxPositionBps: number
  readonly notes: readonly string[]
}

export interface GridSizingInput {
  readonly portfolioValueCents: number
  readonly currentPositionBps: number
  readonly cashLimitCents: number
}

const CONFIG_PATH = fileURLToPath(new URL('../../config/drawdown-grid.json', import.meta.url))
let cached: DrawdownGridConfig | undefined

export function loadDrawdownGridConfig(path: string = CONFIG_PATH): DrawdownGridConfig {
  if (path !== CONFIG_PATH) return JSON.parse(readFileSync(path, 'utf-8')) as DrawdownGridConfig
  cached ??= JSON.parse(readFileSync(CONFIG_PATH, 'utf-8')) as DrawdownGridConfig
  return cached
}

const PAPER_MODE_NOTE = '纸面计划：只做记录与测算，不下单、不连接券商。'
const NO_FORECAST_NOTE = '触发条件只有跌幅，不含任何对底部的预测。跌幅加深即进入下一档，与看法无关。'

export function buildDrawdownGrid(
  symbol: string,
  decomposition: DrawdownDecomposition,
  safety: FinancialSafety | undefined,
  sizing: GridSizingInput,
  config: DrawdownGridConfig = loadDrawdownGridConfig(),
): DrawdownGridPlan {
  const blocked = (blockedReason: string): DrawdownGridPlan => Object.freeze({
    symbol, status: 'BLOCKED', blockedReason, bands: Object.freeze([]),
    totalAllocationCents: 0, maxPositionBps: config.maxPositionBps,
    currentDrawdownPct: decomposition.stockDrawdownPct,
    notes: Object.freeze([PAPER_MODE_NOTE]),
  })

  if (!config.eligibleClassifications.includes(decomposition.classification)) {
    return blocked(gateReasonFor(decomposition))
  }
  // Absent is not passing: a stock whose filings could not be read is never eligible.
  if (safety === undefined) {
    return blocked('未取到 SEC 财报，无法确认偿付能力。未检查不等于安全，因此不启动网格。')
  }
  if (!config.eligibleSafetyRatings.includes(safety.rating)) {
    return blocked(`财务安全为 ${safety.rating}：${safety.reasons[0] ?? '不满足加仓门槛'}`)
  }

  const headroomBps = Math.max(0, config.maxPositionBps - sizing.currentPositionBps)
  if (headroomBps === 0) {
    return blocked(`当前仓位已达上限 ${formatBps(config.maxPositionBps)}，不再加仓。`)
  }

  // The ladder is capped by both the position limit and available cash, so filling every
  // band can never breach the single-name limit however deep the decline runs.
  const headroomCents = floorMulDiv(sizing.portfolioValueCents, headroomBps, 10_000)
  const totalAllocationCents = Math.max(0, Math.min(headroomCents, sizing.cashLimitCents))
  if (totalAllocationCents === 0) {
    return blocked('可用现金为 0，无法执行网格。')
  }

  const current = decomposition.stockDrawdownPct
  const perBand = Math.floor(totalAllocationCents / config.bandCount)
  const bands: GridBand[] = []
  let cumulative = 0
  for (let index = 0; index < config.bandCount; index += 1) {
    const drawdownPct = round(config.startDrawdownPct + config.stepPct * index)
    // The last band absorbs the rounding remainder so the ladder sums to the allocation.
    const amountCents = index === config.bandCount - 1 ? totalAllocationCents - cumulative : perBand
    cumulative += amountCents
    bands.push(Object.freeze({
      drawdownPct,
      amountCents,
      cumulativeAmountCents: cumulative,
      cumulativePositionBps: sizing.currentPositionBps
        + Math.floor((cumulative * 10_000) / Math.max(1, sizing.portfolioValueCents)),
      triggered: current !== undefined && current <= drawdownPct,
    }))
  }

  const triggered = bands.filter((band) => band.triggered)
  return Object.freeze({
    symbol,
    status: 'ELIGIBLE',
    currentDrawdownPct: current,
    deepestTriggeredPct: triggered.at(-1)?.drawdownPct,
    bands: Object.freeze(bands),
    totalAllocationCents,
    maxPositionBps: config.maxPositionBps,
    notes: Object.freeze([
      NO_FORECAST_NOTE,
      `全部档位加满后单票占比不超过 ${formatBps(config.maxPositionBps)}，该上限本身就是对判断错误的保护。`,
      PAPER_MODE_NOTE,
    ]),
  })
}

function gateReasonFor(decomposition: DrawdownDecomposition): string {
  switch (decomposition.classification) {
    case 'STOCK_SPECIFIC':
      return `行业未同步下跌，属公司自身问题：${decomposition.reason}。向下加仓可能是在接一把不会反弹的刀。`
    case 'NOT_IN_DRAWDOWN':
      return `距高点 ${decomposition.stockDrawdownPct ?? '—'}%，尚未到第一档。`
    case 'UNMAPPED':
      return '未收录行业归属，无法判断是板块周期还是公司自身问题。'
    default:
      return '缺少足够的日线历史，无法判断下跌性质。'
  }
}

function floorMulDiv(value: number, numerator: number, denominator: number): number {
  return Math.floor((value * numerator) / denominator)
}

function formatBps(bps: number): string {
  return `${round(bps / 100)}%`
}

function round(value: number): number {
  return Math.round((value + Number.EPSILON) * 100) / 100
}
