import { useMemo, useState } from 'react'

import type { ChartPoint, ChartRange } from '../api/dashboard'
import type { AssetSnapshot } from '../data/dashboard'
import type { SignalLogEntry } from '../../server/db/signal-log'
import type { ContributionComparison } from '../../server/market/contribution-comparison'

const RANGE_LABELS: Readonly<Record<ChartRange, string>> = {
  '1D': '当日',
  '5D': '5日',
  '1M': '1月',
  '3M': '3月',
  '6M': '6月',
  '1Y': '1年',
}
const RANGES = Object.keys(RANGE_LABELS) as readonly ChartRange[]
const TOOLTIP_SIGNAL_LIMIT = 3

interface PriceChartProps {
  asset: AssetSnapshot
  range: ChartRange
  onRangeChange: (range: ChartRange) => void
  points?: readonly ChartPoint[]
  signals?: readonly SignalLogEntry[]
  comparison?: ContributionComparison
}

export function PriceChart({ asset, range, onRangeChange, points = [], signals = [], comparison }: PriceChartProps) {
  const [historicalSignalScope, setHistoricalSignalScope] = useState<string>()
  const assetSignals = useMemo(
    () => signals.filter(({ asset: signalAsset }) => signalAsset === asset.id),
    [asset.id, signals],
  )
  // Falling back to the newest entry's version matters: without it, a missing `comparison`
  // silently drew every rule version at once and hid the toggle that says so.
  const currentRuleVersion = comparison?.ruleVersion ?? assetSignals[0]?.ruleVersion
  const currentSignalScope = currentRuleVersion === undefined ? undefined : `${asset.id}:${currentRuleVersion}`
  const showHistoricalSignals = currentSignalScope !== undefined && historicalSignalScope === currentSignalScope
  const historicalSignalCount = currentRuleVersion === undefined
    ? 0
    : assetSignals.filter(({ ruleVersion }) => ruleVersion !== currentRuleVersion).length
  const visibleSignals = currentRuleVersion !== undefined && !showHistoricalSignals
    ? assetSignals.filter(({ ruleVersion }) => ruleVersion === currentRuleVersion)
    : assetSignals
  const chart = useMemo(
    () => buildChartModel(points, range, visibleSignals, currentRuleVersion),
    [points, range, visibleSignals, currentRuleVersion],
  )
  const intraday = range === '1D'
  const priceSeriesLabel = intraday
    ? '价格（每5分钟收盘）'
    : chart.latestPointPartial ? '价格（日线；今日未收盘）' : '价格（日线收盘）'
  const vwapSeriesLabel = intraday ? '当日平均成交价（VWAP）' : '最新 K 线成交均价（VWAP）'
  const volatilityTitle = intraday ? '近1小时实现波动率（年化）' : '20日实现波动率（年化）'
  const volatilityMethod = intraday
    ? '每5分钟更新；开盘后需积累约1小时数据'
    : chart.latestPointPartial ? '按完整日线收盘计算；今日未收盘，不计入20日波动率' : '按每日收盘计算'

  return (
    <section className="chart-panel" aria-labelledby="chart-title">
      <div className="chart-header">
        <div>
          <div className="chart-title-row">
            <h2 id="chart-title">{asset.id} · {range === '1D' ? '5分钟' : '日线'}</h2>
            <strong>{formatChartValue(chart.summary?.close)}</strong>
            <span className={`chart-change chart-change-${asset.changeDirection}`}>{asset.change}</span>
            {chart.latestPointPartial && <em>未收盘</em>}
          </div>
          <p className="chart-ohlc">
            <span>开 {formatChartValue(chart.summary?.open)}</span>
            <span>高 {formatChartValue(chart.summary?.high)}</span>
            <span>低 {formatChartValue(chart.summary?.low)}</span>
            {/* A 0.7% day fills the whole panel; without this the chart reads as violent. */}
            <span>振幅 {formatPercent(chart.summary?.amplitudePct)}</span>
            <span>VWAP {formatChartValue(chart.latestVwap)}</span>
          </p>
        </div>
        <div className="range-picker" aria-label="图表时间范围">
          {RANGES.map((item) => (
            <button
              key={item}
              type="button"
              className={range === item ? 'is-active' : ''}
              aria-pressed={range === item}
              onClick={() => onRangeChange(item)}
            >
              {RANGE_LABELS[item]}
            </button>
          ))}
        </div>
      </div>

      <div className="chart-series-legend" aria-label="行情曲线说明">
        <span><i className="chart-series-price" aria-hidden="true" />{priceSeriesLabel}</span>
        <span>
          <i className="chart-series-vwap" aria-hidden="true" />
          {vwapSeriesLabel}
          <em>不是预测线</em>
        </span>
      </div>

      <div className="chart-signal-legend" aria-label="历史信号标记说明">
        <span className="legend-note">
          {showHistoricalSignals ? '当前及历史规则的状态变化' : '当前规则的状态变化'}（纵轴为记录价，非成交价）
        </span>
        <span><i className="legend-setup" aria-hidden="true" />进入 Setup</span>
        <span><i className="legend-confirmed" aria-hidden="true" />方向确认</span>
        <span><i className="legend-invalidated" aria-hidden="true">×</i>信号失效</span>
        {showHistoricalSignals && <span className="legend-note"><i className="legend-historical" aria-hidden="true" />历史规则版本</span>}
        {historicalSignalCount > 0 && (
          <button
            type="button"
            className="history-signal-toggle"
            aria-pressed={showHistoricalSignals}
            onClick={() => setHistoricalSignalScope(showHistoricalSignals ? undefined : currentSignalScope)}
          >
            {showHistoricalSignals ? '隐藏历史版本信号' : `显示 ${historicalSignalCount} 个历史版本信号`}
          </button>
        )}
      </div>

      {chart.pricePath ? (
        <>
          <div className="chart-frame">
            <svg viewBox="0 0 800 238" preserveAspectRatio="none" role="img" aria-label={`${asset.id} ${RANGE_LABELS[range]}价格与成交均价曲线`}>
              {/* Grid lines and the labels beside them are both projected from the same ticks,
                  so a label always sits on the height its price actually occupies. */}
              {chart.priceTicks.map((tick) => <line className="chart-grid" key={tick.text} x1="0" x2="800" y1={tick.y} y2={tick.y} />)}
              <g>
                <title>{priceSeriesLabel}</title>
                <path d={chart.pricePath} className="chart-price" />
              </g>
              {chart.vwapPath && (
                <g>
                  <title>{`${vwapSeriesLabel}：按成交量加权的平均成交价，不是预测线`}</title>
                  <path d={chart.vwapPath} className="chart-vwap" />
                </g>
              )}
              {/* The connector now means something real: the gap between the price the
                  decision was recorded at and where that bar closed. */}
              {chart.markers.map((marker) => marker.lineY === marker.y ? null : (
                <line
                  key={`connector-${marker.key}`}
                  className="signal-marker-connector"
                  x1={marker.x}
                  x2={marker.x}
                  y1={marker.lineY}
                  y2={marker.y}
                />
              ))}
            </svg>
            <div className="signal-marker-layer" role="group" aria-label="历史决策点">
              {chart.markers.map((marker) => (
                <span
                  key={marker.key}
                  className={`signal-marker signal-marker-${marker.lead.stage.toLowerCase()}${marker.historical ? ' is-historical' : ''}`}
                  data-signal-marker={marker.lead.stage}
                  style={{ left: `${marker.x / 8}%`, top: `${(marker.y / 238) * 100}%` }}
                  role="img"
                  tabIndex={0}
                  aria-label={marker.signals.map(formatSignalDescription).join('；另外：')}
                >
                  {marker.lead.stage === 'INVALIDATED' ? (
                    <span className="signal-marker-shape signal-invalidated-shape" aria-hidden="true">×</span>
                  ) : (
                    <span className="signal-marker-shape signal-dot-shape" aria-hidden="true" />
                  )}
                  {marker.signals.length > 1 && (
                    <span className="signal-marker-count" aria-hidden="true">{marker.signals.length}</span>
                  )}
                  {/* A deep stack would run off the panel, so the tooltip shows the first few
                      and points at the full history rather than growing without a bound. */}
                  <span className={`signal-marker-tooltip ${marker.x > 560 ? 'is-left' : ''}`} aria-hidden="true">
                    {marker.signals.slice(0, TOOLTIP_SIGNAL_LIMIT).map((signal) => (
                      <span className="signal-tooltip-entry" key={signal.id}>
                        {signalTooltipLines(signal).map((line, index) => (
                          <b key={line} className={index === 0 ? 'signal-tooltip-stage' : undefined}>{line}</b>
                        ))}
                      </span>
                    ))}
                    {marker.signals.length > TOOLTIP_SIGNAL_LIMIT && (
                      <span className="signal-tooltip-more">
                        另有 {marker.signals.length - TOOLTIP_SIGNAL_LIMIT} 条同位决策 · 见页面底部完整信号历史
                      </span>
                    )}
                  </span>
                </span>
              ))}
            </div>
            <div className="price-scale" aria-hidden="true">
              {chart.priceTicks.map((tick) => (
                <span key={tick.text} style={{ top: `${(tick.y / 238) * 100}%` }}>{tick.text}</span>
              ))}
            </div>
          </div>
          <div className="volatility-chart">
            <div className="volatility-heading">
              <div className="subplot-title">
                {volatilityTitle}
                <em>风险背景，不表示涨跌方向</em>
                <strong>{formatPercent(chart.latestVolatility)}</strong>
                {chart.volatilityTrend && (
                  <span className={`volatility-trend volatility-trend-${chart.volatilityTrend.toLowerCase()}`}>
                    {volatilityTrendLabel(chart.volatilityTrend)}
                  </span>
                )}
              </div>
              {chart.volatilityRange && (
                <span className="volatility-range">
                  本图范围 {formatPercent(chart.volatilityRange.low)}–{formatPercent(chart.volatilityRange.high)}
                </span>
              )}
            </div>
            <p className="volatility-explainer">
              只表示价格抖动大小，不代表上涨或下跌方向。
              <span>{volatilityMethod}；信号实际使用的波动率来源以证据详情为准。</span>
            </p>
            {chart.volatilityPath ? (
              <div className="volatility-frame">
                <svg viewBox="0 0 800 84" preserveAspectRatio="none" role="img" aria-label={`${asset.id} ${volatilityTitle}图`}>
                  {chart.volatilityTicks.map((tick) => <line className="chart-grid" key={tick.text} x1="0" x2="800" y1={tick.y} y2={tick.y} />)}
                  <g>
                    <title>{`${volatilityTitle}：只表示价格抖动大小，不预测涨跌方向`}</title>
                    <path d={chart.volatilityPath} className="chart-volatility" />
                  </g>
                </svg>
                <div className="price-scale" aria-hidden="true">
                  {chart.volatilityTicks.map((tick) => (
                    <span key={tick.text} style={{ top: `${(tick.y / 84) * 100}%` }}>{tick.text}%</span>
                  ))}
                </div>
              </div>
            ) : <div className="subplot-empty">样本不足，暂不绘制</div>}
          </div>
          <div className="chart-axis">
            {chart.axisLabels.map((label) => (
              <span key={label.key} className={`axis-${label.anchor}`} style={{ left: `${label.x}%` }}>{label.text}</span>
            ))}
          </div>
          {comparison && <ContributionComparisonSummary comparison={comparison} />}
        </>
      ) : (
        <div className="chart-empty" role="status">
          <strong>行情数据不可用</strong>
          <span>该周期没有足够的真实行情，未展示模拟曲线。</span>
          <div className="subplot-title">{volatilityTitle} <strong>不可用</strong></div>
        </div>
      )}
    </section>
  )
}

function ContributionComparisonSummary({ comparison }: { comparison: ContributionComparison }) {
  const statusLabel = comparison.status === 'UNAVAILABLE' ? '数据不足'
    : comparison.status === 'RESEARCHING' ? '研究中'
      : comparison.status === 'PRELIMINARY' ? '初步样本'
        : comparison.status === 'CALIBRATING' ? '校准中'
          : '较稳定样本'
  const nextCohortMonth = comparison.contributions === 0 && comparison.cohortStartedAt
    ? formatNextCohortMonth(comparison.cohortStartedAt)
    : undefined
  // Audit layer, not price evidence: one line by default, the rest on demand.
  return (
    <details className="contribution-comparison">
      <summary>
        <strong>买点验证</strong>
        <span>{statusLabel}</span>
        <b>成熟样本 {comparison.maturedSampleCount ?? 0} / {comparison.requiredSamples}</b>
        <em>查看验证详情</em>
      </summary>
      <div className="comparison-heading">
        <b>{formatComparisonCohort(comparison)}</b>
      </div>
      <div className="comparison-progress" aria-label="买点验证进度">
        <div><span>确认事件</span><strong>{comparison.confirmedCount}</strong></div>
        <div><span>实际执行</span><strong>{comparison.executedCount}</strong></div>
        <div><span>成熟样本</span><strong>{comparison.maturedSampleCount ?? 0} / {comparison.requiredSamples}</strong></div>
        <div><span>月度基准批次</span><strong>{comparison.contributions} / {comparison.requiredContributions}</strong></div>
      </div>
      <p className="comparison-why">
        {comparison.cohortStartedAt
          ? `规则 ${comparison.ruleVersion} 于 ${formatNewYorkDate(comparison.cohortStartedAt) ?? '—'} 启用，样本池按规则版本隔离，从那天重新计数；此前版本的样本仍保留，但不计入这一格。`
          : '样本池尚未建立：当前规则版本还没有产生可计的信号。'}
        {conclusionHorizon(comparison) && ` 月度基准批次每月最多 +1，满 ${comparison.requiredContributions} 次最早要到 ${conclusionHorizon(comparison)}——前提是这段时间内规则版本不再变动，否则计数从新版本重新开始。`}
      </p>
      {comparison.conclusionAllowed ? (
        <div className="comparison-results">
          <div><span>雷达等待确认</span><strong>{formatSignedPercent(comparison.radar.returnPct)}</strong></div>
          <div><span>固定月度定投</span><strong>{formatSignedPercent(comparison.fixedDca.returnPct)}</strong></div>
          <div><span>初步差异</span><strong>{formatSignedPoints(comparison.differencePctPoints)}</strong></div>
        </div>
      ) : (
        <p>继续前向采集；成熟样本满 {comparison.requiredSamples} 个、月度基准批次满 {comparison.requiredContributions} 次之前，不展示收益优劣结论。</p>
      )}
      {nextCohortMonth && (
        <p className="comparison-next-batch">{`首个完整月度基准批次从 ${nextCohortMonth}开始。`}</p>
      )}
      <small>前向记录，非历史回填 · 同额月度额外资金 · BUY+CONFIRMED 后下一交易日开盘 · 双方统一 5 bps 滑点 · 未投入资金按现金计入 · {formatComparisonWindow(comparison)} · 规则 {comparison.ruleVersion}</small>
    </details>
  )
}

function formatComparisonCohort(comparison: ContributionComparison): string {
  if (!comparison.cohortStartedAt) return `当前规则 ${comparison.ruleVersion} · 样本池等待建立`
  const cohortDate = formatNewYorkDate(comparison.cohortStartedAt)
  return cohortDate
    ? `当前规则 ${comparison.ruleVersion} · 样本自 ${cohortDate} 起累计`
    : `当前规则 ${comparison.ruleVersion} · 样本池等待建立`
}

function formatNewYorkDate(timestamp: string): string | undefined {
  const date = new Date(timestamp)
  if (!Number.isFinite(date.getTime())) return undefined
  return new Intl.DateTimeFormat('en-CA', {
    timeZone: 'America/New_York',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(date)
}

/**
 * The month the batch counter can first be full. It advances once per calendar month, so
 * the panel would otherwise show 0/20 for years with nothing saying how long that is.
 */
function conclusionHorizon(comparison: ContributionComparison): string | undefined {
  if (!comparison.cohortStartedAt || comparison.requiredContributions <= 0) return undefined
  const started = new Date(comparison.cohortStartedAt)
  if (!Number.isFinite(started.getTime())) return undefined
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone: 'America/New_York', year: 'numeric', month: 'numeric',
  }).formatToParts(started)
  const year = Number(parts.find(({ type }) => type === 'year')?.value)
  const month = Number(parts.find(({ type }) => type === 'month')?.value)
  if (!Number.isFinite(year) || !Number.isFinite(month)) return undefined
  // The first batch lands the month after the cohort starts, so the Nth is N months on.
  const absolute = (year * 12 + (month - 1)) + comparison.requiredContributions
  return `${Math.floor(absolute / 12)}年${(absolute % 12) + 1}月`
}

function formatNextCohortMonth(timestamp: string): string | undefined {
  const date = new Date(timestamp)
  if (!Number.isFinite(date.getTime())) return undefined
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone: 'America/New_York',
    year: 'numeric',
    month: 'numeric',
  }).formatToParts(date)
  const year = Number(parts.find(({ type }) => type === 'year')?.value)
  const month = Number(parts.find(({ type }) => type === 'month')?.value)
  const nextMonth = month === 12 ? 1 : month + 1
  const nextYear = month === 12 ? year + 1 : year
  return `${nextYear}年${nextMonth}月`
}

interface ChartModel {
  readonly pricePath?: string
  readonly vwapPath?: string
  readonly volatilityPath?: string
  readonly priceTicks: readonly ChartTick[]
  readonly volatilityTicks: readonly ChartTick[]
  readonly latestVwap?: number
  readonly latestVolatility?: number
  readonly volatilityRange?: { readonly low: number; readonly high: number }
  readonly volatilityTrend?: VolatilityTrend
  readonly summary?: {
    readonly open: number
    readonly high: number
    readonly low: number
    readonly close: number
    readonly amplitudePct: number
  }
  readonly axisLabels: readonly AxisLabel[]
  readonly markers: readonly SignalMarkerCluster[]
  readonly latestPointPartial?: boolean
}

type VolatilityTrend = 'EASING' | 'STEADY' | 'RISING'

/** `y` is in the subplot's own viewBox units, so grid lines and labels share one projection. */
export interface ChartTick {
  readonly text: string
  readonly y: number
}

export interface AxisLabel {
  readonly key: string
  readonly text: string
  /** Percentage of the plot width, taken from the label's own data index. */
  readonly x: number
  readonly anchor: 'start' | 'middle' | 'end'
}

/**
 * One drawn marker. `y` is always the projection of `lead.price` — a marker is never moved
 * off the price it was recorded at. Decisions too close together to draw separately are
 * collected into `signals` and counted on the badge instead of being pushed apart, which
 * on a 6-month chart displaced them by more than 100 price points.
 */
export interface SignalMarkerCluster {
  readonly key: string
  readonly lead: SignalLogEntry
  readonly signals: readonly SignalLogEntry[]
  readonly x: number
  readonly y: number
  /** Projection of the bar's close, so the dotted connector shows the intraday gap. */
  readonly lineY: number
  /** True when the lead came from a rule version other than the one in force. */
  readonly historical: boolean
}

export function buildChartModel(
  points: readonly ChartPoint[],
  range: ChartRange,
  signals: readonly SignalLogEntry[] = [],
  currentRuleVersion?: string,
): ChartModel {
  if (points.length < 2) return { priceTicks: [], volatilityTicks: [], axisLabels: [], markers: [] }
  const matchedSignals = signals
    .filter(isBuyChartSignal)
    .map((signal) => ({ signal, index: matchSignalIndex(points, range, signal.marketDataAt) }))
    .filter((entry): entry is { signal: SignalLogEntry; index: number } => entry.index !== undefined)
  const prices = [
    ...points.flatMap((point) => point.vwap === undefined ? [point.close] : [point.close, point.vwap]),
    ...matchedSignals.map(({ signal }) => signal.price),
  ]
  const minimum = Math.min(...prices)
  const maximum = Math.max(...prices)
  // The floor only exists to keep a flat series from dividing by zero. At 0.2% of a $700
  // price it was 1.42 on a 5-point range — more than half the domain was padding, and the
  // line sat in the middle 60% of the panel.
  const padding = Math.max((maximum - minimum) * 0.08, maximum * 0.0005)
  const low = minimum - padding
  const high = maximum + padding
  const pricePath = buildPath(points.map((point) => point.close), low, high, 218, 28)
  const vwapEntries = points
    .map((point, index) => ({ index, value: point.vwap }))
    .filter((entry): entry is { index: number; value: number } => entry.value !== undefined)
  const vwapPath = vwapEntries.length > 1
    ? buildIndexedPath(vwapEntries, points.length, low, high, 218, 28)
    : undefined
  const volatilityEntries = points
    .map((point, index) => ({ index, value: point.volatility }))
    .filter((entry): entry is { index: number; value: number } => entry.value !== undefined)
  const volatilityValues = volatilityEntries.map(({ value }) => value)
  const volatilityLow = volatilityValues.length > 0 ? Math.min(...volatilityValues) : 0
  const volatilityHigh = volatilityValues.length > 0 ? Math.max(...volatilityValues) : 0
  const volatilityPadding = Math.max((volatilityHigh - volatilityLow) * 0.12, volatilityHigh * 0.02, 0.1)
  const volatilityPath = volatilityEntries.length > 1
    ? buildIndexedPath(
      volatilityEntries,
      points.length,
      volatilityLow - volatilityPadding,
      volatilityHigh + volatilityPadding,
      72,
      10,
    )
    : undefined
  const first = points[0]
  const last = points.at(-1)
  const projectedMarkers = matchedSignals.map(({ signal, index }) => ({
    signal,
    x: Number(((index / (points.length - 1)) * 800).toFixed(1)),
    y: projectPrice(signal.price, low, high),
    lineY: projectPrice(points[index].close, low, high),
  }))
  return {
    pricePath,
    vwapPath,
    volatilityPath,
    priceTicks: niceTicks(low, high).map((tick) => ({ text: tick.text, y: projectPrice(tick.value, low, high) })),
    volatilityTicks: volatilityValues.length > 0
      ? niceTicks(volatilityLow - volatilityPadding, volatilityHigh + volatilityPadding, 3)
        .map((tick) => ({
          text: tick.text,
          y: projectVolatility(tick.value, volatilityLow - volatilityPadding, volatilityHigh + volatilityPadding),
        }))
      : [],
    latestVwap: last?.vwap,
    latestVolatility: volatilityEntries.at(-1)?.value,
    ...(volatilityValues.length > 0
      ? {
          volatilityRange: { low: volatilityLow, high: volatilityHigh },
          volatilityTrend: classifyVolatilityTrend(volatilityValues),
        }
      : {}),
    summary: first && last ? summarize(points, first, last) : undefined,
    axisLabels: axisLabels(points, range),
    markers: clusterMarkers(projectedMarkers, currentRuleVersion),
    ...(last?.partial ? { latestPointPartial: true } : {}),
  }
}

function projectPrice(price: number, low: number, high: number): number {
  return Number((218 - ((price - low) / (high - low)) * 190).toFixed(1))
}

function projectVolatility(value: number, low: number, high: number): number {
  return Number((72 - ((value - low) / (high - low)) * 62).toFixed(1))
}

function summarize(points: readonly ChartPoint[], first: ChartPoint, last: ChartPoint) {
  const high = Math.max(...points.map((point) => point.high ?? point.close))
  const low = Math.min(...points.map((point) => point.low ?? point.close))
  return {
    open: first.open ?? first.close,
    high,
    low,
    close: last.close,
    amplitudePct: low === 0 ? 0 : ((high - low) / low) * 100,
  }
}

const TICK_STEPS = [1, 2, 2.5, 5, 10] as const

/**
 * Ticks a person reads — 708 / 710 / 712 — instead of (high − low) / 4, which produces
 * values like 706.35 and can land a tick within a rounding error of the VWAP line.
 */
export function niceTicks(low: number, high: number, target = 5): readonly { value: number; text: string }[] {
  const span = high - low
  if (!(span > 0) || !Number.isFinite(span)) return []
  const rough = span / target
  const magnitude = 10 ** Math.floor(Math.log10(rough))
  const step = (TICK_STEPS.find((factor) => factor * magnitude >= rough) ?? 10) * magnitude
  const values: number[] = []
  for (let value = Math.ceil(low / step) * step; value <= high + step * 1e-9; value += step) {
    values.push(Number(value.toFixed(8)))
  }
  const decimals = [0, 1, 2, 3, 4].find((places) =>
    values.every((value) => Math.abs(Number(value.toFixed(places)) - value) < 1e-9)) ?? 2
  return values.map((value) => ({ value, text: value.toFixed(decimals) }))
}

/** Roughly one marker width in viewBox units; closer than this and two dots overlap. */
const MARKER_SPACING = 16

interface ProjectedSignal {
  readonly signal: SignalLogEntry
  readonly x: number
  readonly y: number
  readonly lineY: number
}

function clusterMarkers(
  markers: readonly ProjectedSignal[],
  currentRuleVersion?: string,
): readonly SignalMarkerCluster[] {
  const clusters: { lead: ProjectedSignal; signals: SignalLogEntry[] }[] = []
  for (const marker of markers) {
    const existing = clusters.find(({ lead }) =>
      Math.hypot(lead.x - marker.x, lead.y - marker.y) < MARKER_SPACING)
    if (existing) existing.signals.push(marker.signal)
    else clusters.push({ lead: marker, signals: [marker.signal] })
  }
  return clusters.map(({ lead, signals }) => ({
    key: `signal-${lead.signal.id}`,
    lead: lead.signal,
    signals,
    x: lead.x,
    y: lead.y,
    lineY: lead.lineY,
    historical: currentRuleVersion !== undefined && lead.signal.ruleVersion !== currentRuleVersion,
  }))
}

function classifyVolatilityTrend(values: readonly number[]): VolatilityTrend {
  const first = values[0]
  const latest = values.at(-1)
  if (first === undefined || latest === undefined || first === 0) return 'STEADY'
  const relativeChange = ((latest / first) - 1) * 100
  if (relativeChange <= -5) return 'EASING'
  if (relativeChange >= 5) return 'RISING'
  return 'STEADY'
}

function volatilityTrendLabel(trend: VolatilityTrend): string {
  if (trend === 'EASING') return '本图整体缓和'
  if (trend === 'RISING') return '本图整体升高'
  return '本图整体平稳'
}

function isBuyChartSignal(signal: SignalLogEntry): boolean {
  return signal.direction === 'BUY'
    && (signal.stage === 'SETUP' || signal.stage === 'CONFIRMED' || signal.stage === 'INVALIDATED')
}

function matchSignalIndex(points: readonly ChartPoint[], range: ChartRange, loggedAt: string): number | undefined {
  const signalTime = new Date(loggedAt).getTime()
  if (!Number.isFinite(signalTime)) return undefined

  if (range === '1D') {
    const firstTime = new Date(points[0].timestamp).getTime()
    const lastTime = new Date(points.at(-1)?.timestamp ?? '').getTime()
    if (signalTime < firstTime || signalTime > lastTime) return undefined

    return points.reduce((closestIndex, point, index) => {
      const distance = Math.abs(new Date(point.timestamp).getTime() - signalTime)
      const closestDistance = Math.abs(new Date(points[closestIndex].timestamp).getTime() - signalTime)
      return distance < closestDistance ? index : closestIndex
    }, 0)
  }

  const signalDay = newYorkDateKey(loggedAt)
  const matchingIndex = points.findIndex((point) => newYorkDateKey(point.timestamp) === signalDay)
  return matchingIndex >= 0 ? matchingIndex : undefined
}

function newYorkDateKey(timestamp: string): string {
  return new Intl.DateTimeFormat('en-CA', {
    timeZone: 'America/New_York',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(new Date(timestamp))
}

/** State changes, never orders — "买入 Setup" read as an instruction the system never gives. */
const SIGNAL_STAGE_LABEL: Readonly<Record<string, string>> = {
  SETUP: '进入 Setup',
  CONFIRMED: '方向确认',
  INVALIDATED: '信号失效',
}

function signalStageLabel(signal: SignalLogEntry): string {
  return SIGNAL_STAGE_LABEL[signal.stage] ?? signal.stage
}

function formatSignalTime(timestamp: string): string {
  return new Intl.DateTimeFormat('zh-CN', {
    timeZone: 'America/New_York',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
  }).format(new Date(timestamp))
}

function formatSignalOutcomes(signal: SignalLogEntry): string {
  return (['1d', '3d', '5d'] as const).map((horizon) => {
    const outcome = signal.outcomes[horizon]
    const label = horizon === '1d' ? '1日' : horizon === '3d' ? '3日' : '5日'
    return `${label} ${outcome.returnPct === undefined ? '待观察' : `${outcome.returnPct >= 0 ? '+' : ''}${outcome.returnPct.toFixed(2)}%`}`
  }).join(' · ')
}

/**
 * The same facts the screen reader already got. They used to reach only `aria-label`,
 * while the visible tooltip showed a stage and a price and nothing else.
 */
export function signalTooltipLines(signal: SignalLogEntry): readonly string[] {
  return [
    signalStageLabel(signal),
    `${formatSignalTime(signal.loggedAt)} ET · 记录价 ${signal.price.toFixed(2)}`,
    `买方证据 ${signal.buyEvidence} · 卖方 ${signal.sellEvidence} · 规则 ${signal.ruleVersion}`,
    formatSignalOutcomes(signal),
  ]
}

function formatSignalDescription(signal: SignalLogEntry): string {
  return signalTooltipLines(signal).join('；')
}

function buildPath(values: readonly number[], low: number, high: number, bottom: number, top: number): string {
  return values.map((value, index) => {
    const x = (index / (values.length - 1)) * 800
    const y = bottom - ((value - low) / (high - low)) * (bottom - top)
    return `${index === 0 ? 'M' : 'L'}${x.toFixed(1)},${y.toFixed(1)}`
  }).join(' ')
}

function buildIndexedPath(
  entries: readonly { readonly index: number; readonly value: number }[],
  totalPoints: number,
  low: number,
  high: number,
  bottom: number,
  top: number,
): string {
  return entries.map(({ index, value }, pathIndex) => {
    const x = (index / (totalPoints - 1)) * 800
    const y = bottom - ((value - low) / (high - low)) * (bottom - top)
    return `${pathIndex === 0 ? 'M' : 'L'}${x.toFixed(1)},${y.toFixed(1)}`
  }).join(' ')
}

function axisLabels(points: readonly ChartPoint[], range: ChartRange): readonly AxisLabel[] {
  const formatter = new Intl.DateTimeFormat('zh-CN', range === '1D'
    ? { timeZone: 'America/New_York', hour: '2-digit', minute: '2-digit', hour12: false }
    : { timeZone: 'America/New_York', month: '2-digit', day: '2-digit' })
  const snapped = range === '1D' ? hourBoundaryIndices(points, formatter) : calendarIndices(points)
  const indices = snapped.length >= 2 ? snapped : evenIndices(points)
  return indices.map((index) => {
    const x = (index / (points.length - 1)) * 100
    return {
      key: `${index}-${points[index].timestamp}`,
      text: formatter.format(new Date(points[index].timestamp)),
      x,
      anchor: x < 4 ? 'start' as const : x > 96 ? 'end' as const : 'middle' as const,
    }
  })
}

/**
 * Round hours plus the opening bar. Slicing the session into 8 equal parts instead gives
 * 10:25 / 11:20 / 12:15 — a 55-minute grid nobody reads clock time on.
 */
function hourBoundaryIndices(points: readonly ChartPoint[], formatter: Intl.DateTimeFormat): readonly number[] {
  const onTheHour = points.reduce<number[]>((kept, point, index) =>
    formatter.format(new Date(point.timestamp)).endsWith(':00') ? [...kept, index] : kept, [])
  return [0, ...onTheHour.filter((index) => index > 2)]
}

/**
 * Week or month starts, so a daily axis reads 08/11 · 08/18 · 08/25 rather than the
 * 08/11 · 08/14 · 08/19 · 08/24 that comes out of slicing the bars into eight equal parts.
 */
function calendarIndices(points: readonly ChartPoint[]): readonly number[] {
  const keys = points.map(({ timestamp }) => newYorkDateKey(timestamp))
  const byMonth = keys.length > 70
  const boundaries = keys.reduce<number[]>((kept, key, index) => {
    if (index === 0) return kept
    const changed = byMonth
      ? key.slice(0, 7) !== keys[index - 1].slice(0, 7)
      : weekIndex(key) !== weekIndex(keys[index - 1])
    return changed ? [...kept, index] : kept
  }, [])
  // Keep the opening bar labelled, but not right next to the first boundary.
  const withOpen = [0, ...boundaries.filter((index) => index > 2)]
  const stride = Math.ceil(withOpen.length / 8)
  return withOpen.filter((_, index) => index % stride === 0)
}

/** Whole weeks since the epoch, from the New York calendar date — no timezone maths. */
function weekIndex(dateKey: string): number {
  const [year, month, day] = dateKey.split('-').map(Number)
  return Math.floor((Date.UTC(year, month - 1, day) / 86_400_000 + 4) / 7)
}

function evenIndices(points: readonly ChartPoint[]): readonly number[] {
  const count = Math.min(8, points.length)
  return Array.from({ length: count }, (_, index) =>
    Math.round(index * (points.length - 1) / Math.max(1, count - 1)),
  ).filter((value, index, values) => values.indexOf(value) === index)
}

function formatChartValue(value: number | undefined): string {
  return value === undefined ? '不可用' : value.toFixed(2)
}

function formatPercent(value: number | undefined): string {
  return value === undefined ? '不可用' : `${value.toFixed(2)}%`
}

function formatSignedPercent(value: number | undefined): string {
  return value === undefined ? '不可用' : `${value >= 0 ? '+' : ''}${value.toFixed(2)}%`
}

function formatSignedPoints(value: number | undefined): string {
  return value === undefined ? '不可用' : `${value >= 0 ? '+' : ''}${value.toFixed(2)} 个百分点`
}

function formatComparisonWindow(comparison: ContributionComparison): string {
  if (!comparison.windowStart || !comparison.windowEnd) return '窗口等待建立'
  const format = (timestamp: string) => new Intl.DateTimeFormat('zh-CN', {
    timeZone: 'America/New_York',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(new Date(timestamp))
  return `窗口 ${format(comparison.windowStart)}–${format(comparison.windowEnd)}`
}
