import { useMemo, useState } from 'react'

import type { ChartPoint, ChartRange } from '../api/dashboard'
import type { AssetSnapshot } from '../data/dashboard'
import type { SignalLogEntry } from '../../server/db/signal-log'
import type { ContributionComparison } from '../../server/market/contribution-comparison'

const RANGE_LABELS: Readonly<Record<ChartRange, string>> = {
  '1D': '当日',
  '5D': '5日',
  '1M': '1月',
  '6M': '6月',
  '1Y': '1年',
}
const RANGES = Object.keys(RANGE_LABELS) as readonly ChartRange[]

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
  const currentSignalScope = comparison === undefined ? undefined : `${asset.id}:${comparison.ruleVersion}`
  const showHistoricalSignals = currentSignalScope !== undefined && historicalSignalScope === currentSignalScope
  const assetSignals = useMemo(
    () => signals.filter(({ asset: signalAsset }) => signalAsset === asset.id),
    [asset.id, signals],
  )
  const historicalSignalCount = comparison === undefined
    ? 0
    : assetSignals.filter(({ ruleVersion }) => ruleVersion !== comparison.ruleVersion).length
  const visibleSignals = comparison !== undefined && !showHistoricalSignals
    ? assetSignals.filter(({ ruleVersion }) => ruleVersion === comparison.ruleVersion)
    : assetSignals
  const chart = useMemo(
    () => buildChartModel(points, range, visibleSignals),
    [points, range, visibleSignals],
  )
  const intraday = range === '1D'
  const priceSeriesLabel = intraday
    ? '价格（每5分钟收盘）'
    : chart.latestPointPartial ? '价格（日线；今日未收盘）' : '价格（日线收盘）'
  const vwapSeriesLabel = intraday ? '当日平均成交价（VWAP）' : '最新 K 线成交均价（VWAP）'
  const volatilityTitle = intraday ? '近1小时波动程度（年化）' : '20日波动程度（年化）'
  const volatilityMethod = intraday
    ? '每5分钟更新；开盘后需积累约1小时数据'
    : chart.latestPointPartial ? '按完整日线收盘计算；今日未收盘，不计入20日波动率' : '按每日收盘计算'

  return (
    <section className="chart-panel" aria-labelledby="chart-title">
      <div className="chart-header">
        <div>
          <div className="chart-title-row">
            <h2 id="chart-title">{asset.id} · {range === '1D' ? '5分钟' : '日线'}</h2>
            <span>开 {formatChartValue(chart.summary?.open)}</span>
            <span>高 {formatChartValue(chart.summary?.high)}</span>
            <span>低 {formatChartValue(chart.summary?.low)}</span>
            <span>{chart.latestPointPartial ? '现' : '收'} {formatChartValue(chart.summary?.close)}</span>
          </div>
          <p>{vwapSeriesLabel}<strong>{formatChartValue(chart.latestVwap)}</strong></p>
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
          {comparison ? showHistoricalSignals ? '当前及历史规则决策' : '当前规则决策' : '真实历史决策'}（记录价非成交价）
        </span>
        <span><i className="legend-setup" aria-hidden="true" />买入 Setup</span>
        <span><i className="legend-confirmed" aria-hidden="true" />买方确认</span>
        <span><i className="legend-invalidated" aria-hidden="true">×</i>失效</span>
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
              <defs>
                <linearGradient id="priceFill" x1="0" x2="0" y1="0" y2="1">
                  <stop offset="0%" stopColor="#2d66e8" stopOpacity="0.18" />
                  <stop offset="100%" stopColor="#2d66e8" stopOpacity="0" />
                </linearGradient>
              </defs>
              {[35, 75, 115, 155, 195].map((y) => <line className="chart-grid" key={y} x1="0" x2="800" y1={y} y2={y} />)}
              <path d={`${chart.pricePath} L800,224 L0,224 Z`} fill="url(#priceFill)" />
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
              {chart.markers.map((marker) => marker.lineY === marker.displayY ? null : (
                <line
                  key={`connector-${marker.signal.id}`}
                  className="signal-marker-connector"
                  x1={marker.anchorX}
                  x2={marker.x}
                  y1={marker.lineY}
                  y2={marker.displayY}
                />
              ))}
            </svg>
            <div className="signal-marker-layer" role="group" aria-label="历史决策点">
              {chart.markers.map((marker) => {
                const description = formatSignalDescription(marker.signal)
                const shortLabel = `${marker.signal.stage === 'SETUP' ? 'Setup' : marker.signal.stage === 'CONFIRMED' ? '确认' : '失效'} ${marker.signal.price.toFixed(2)}`
                return (
                  <span
                    key={marker.signal.id}
                    className={`signal-marker signal-marker-${marker.signal.stage.toLowerCase()}`}
                    data-signal-marker={marker.signal.stage}
                    style={{ left: `${marker.x / 8}%`, top: `${marker.displayY / 2.38}%` }}
                    role="img"
                    tabIndex={0}
                    aria-label={description}
                  >
                    {marker.signal.stage === 'INVALIDATED' ? (
                      <span className="signal-marker-shape signal-invalidated-shape" aria-hidden="true">×</span>
                    ) : (
                      <span className="signal-marker-shape signal-dot-shape" aria-hidden="true" />
                    )}
                    <span className={`signal-marker-tooltip ${marker.x > 620 ? 'is-left' : ''}`} aria-hidden="true">{shortLabel}</span>
                  </span>
                )
              })}
            </div>
            <div className="price-scale">{chart.scale.map((value) => <span key={value}>{value}</span>)}</div>
          </div>
          <div className="volatility-chart">
            <div className="volatility-heading">
              <div className="subplot-title">
                {volatilityTitle}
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
              <svg viewBox="0 0 800 84" preserveAspectRatio="none" role="img" aria-label={`${asset.id} ${volatilityTitle}图`}>
                {[16, 40, 64].map((y) => <line className="chart-grid" key={y} x1="0" x2="800" y1={y} y2={y} />)}
                <g>
                  <title>{`${volatilityTitle}：只表示价格抖动大小，不预测涨跌方向`}</title>
                  <path d={chart.volatilityPath} className="chart-volatility" />
                </g>
              </svg>
            ) : <div className="subplot-empty">样本不足，暂不绘制</div>}
          </div>
          <div className="chart-axis">{chart.axisLabels.map((label) => <span key={label.key}>{label.text}</span>)}</div>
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
  return (
    <section className="contribution-comparison" aria-labelledby="comparison-title">
      <div className="comparison-heading">
        <div><strong id="comparison-title">买点验证</strong><span>{statusLabel}</span></div>
        <b>{formatComparisonCohort(comparison)}</b>
      </div>
      <div className="comparison-progress" aria-label="买点验证进度">
        <div><span>确认事件</span><strong>{comparison.confirmedCount}</strong></div>
        <div><span>实际执行</span><strong>{comparison.executedCount}</strong></div>
        <div><span>成熟样本</span><strong>{comparison.maturedSampleCount ?? 0} / {comparison.requiredSamples}</strong></div>
        <div><span>月度基准批次</span><strong>{comparison.contributions} / {comparison.requiredContributions}</strong></div>
      </div>
      {comparison.conclusionAllowed ? (
        <div className="comparison-results">
          <div><span>雷达等待确认</span><strong>{formatSignedPercent(comparison.radar.returnPct)}</strong></div>
          <div><span>固定月度定投</span><strong>{formatSignedPercent(comparison.fixedDca.returnPct)}</strong></div>
          <div><span>初步差异</span><strong>{formatSignedPoints(comparison.differencePctPoints)}</strong></div>
        </div>
      ) : (
        <p>继续前向采集；成熟样本和月度基准批次均达到 {comparison.requiredSamples} 个前不展示收益优劣结论。</p>
      )}
      {nextCohortMonth && (
        <p className="comparison-next-batch">{`首个完整月度基准批次从 ${nextCohortMonth}开始。`}</p>
      )}
      <small>前向记录，非历史回填 · 同额月度额外资金 · BUY+CONFIRMED 后下一交易日开盘 · 双方统一 5 bps 滑点 · 未投入资金按现金计入 · {formatComparisonWindow(comparison)} · 规则 {comparison.ruleVersion}</small>
    </section>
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
  readonly scale: readonly string[]
  readonly latestVwap?: number
  readonly latestVolatility?: number
  readonly volatilityRange?: { readonly low: number; readonly high: number }
  readonly volatilityTrend?: VolatilityTrend
  readonly summary?: { readonly open: number; readonly high: number; readonly low: number; readonly close: number }
  readonly axisLabels: readonly { readonly key: string; readonly text: string }[]
  readonly markers: readonly ProjectedSignalMarker[]
  readonly latestPointPartial?: boolean
}

type VolatilityTrend = 'EASING' | 'STEADY' | 'RISING'

interface ProjectedSignalMarker {
  readonly signal: SignalLogEntry
  readonly anchorX: number
  readonly x: number
  readonly y: number
  readonly lineY: number
  readonly displayY: number
}

export function buildChartModel(
  points: readonly ChartPoint[],
  range: ChartRange,
  signals: readonly SignalLogEntry[] = [],
): ChartModel {
  if (points.length < 2) return { scale: [], axisLabels: [], markers: [] }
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
  const padding = Math.max((maximum - minimum) * 0.12, maximum * 0.002)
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
  const projectedMarkers = matchedSignals.map(({ signal, index }) => {
    const x = Number(((index / (points.length - 1)) * 800).toFixed(1))
    return {
      signal,
      anchorX: x,
      x,
      y: projectPrice(signal.price, low, high),
      lineY: projectPrice(points[index].close, low, high),
    }
  })
  return {
    pricePath,
    vwapPath,
    volatilityPath,
    scale: Array.from({ length: 5 }, (_, index) => (high - ((high - low) * index / 4)).toFixed(2)),
    latestVwap: last?.vwap,
    latestVolatility: volatilityEntries.at(-1)?.value,
    ...(volatilityValues.length > 0
      ? {
          volatilityRange: { low: volatilityLow, high: volatilityHigh },
          volatilityTrend: classifyVolatilityTrend(volatilityValues),
        }
      : {}),
    summary: first && last ? {
      open: first.open ?? first.close,
      high: Math.max(...points.map((point) => point.high ?? point.close)),
      low: Math.min(...points.map((point) => point.low ?? point.close)),
      close: last.close,
    } : undefined,
    axisLabels: axisLabels(points, range),
    markers: separateCollidingMarkers(projectedMarkers),
    ...(last?.partial ? { latestPointPartial: true } : {}),
  }
}

function projectPrice(price: number, low: number, high: number): number {
  return Number((218 - ((price - low) / (high - low)) * 190).toFixed(1))
}

function separateCollidingMarkers(
  markers: readonly Omit<ProjectedSignalMarker, 'displayY'>[],
): readonly ProjectedSignalMarker[] {
  const offsets = [0, -18, 18, -36, 36, -54, 54]
  return markers.reduce<readonly ProjectedSignalMarker[]>((placed, marker) => {
    const displayY = offsets
      .map((offset) => Math.max(18, Math.min(224, marker.y + offset)))
      .find((candidate) => placed.every((other) => (
        Math.hypot(marker.x - other.x, candidate - other.displayY) >= 16
      ))) ?? marker.y
    return [...placed, { ...marker, displayY }]
  }, [])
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

function formatSignalDescription(signal: SignalLogEntry): string {
  const stage = signal.stage === 'SETUP' ? '买入 Setup'
    : signal.stage === 'CONFIRMED' ? '买方确认'
      : '买入信号失效'
  const decidedAt = new Intl.DateTimeFormat('zh-CN', {
    timeZone: 'America/New_York',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
  }).format(new Date(signal.loggedAt))
  const outcomes = (['1d', '3d', '5d'] as const).map((horizon) => {
    const outcome = signal.outcomes[horizon]
    const label = horizon === '1d' ? '1日' : horizon === '3d' ? '3日' : '5日'
    return `${label} ${outcome.returnPct === undefined ? '待观察' : `${outcome.returnPct >= 0 ? '+' : ''}${outcome.returnPct.toFixed(2)}%`}`
  }).join('，')
  return `${stage}；美东 ${decidedAt}；记录价 ${signal.price.toFixed(2)}；买方证据 ${signal.buyEvidence}，卖方证据 ${signal.sellEvidence}；规则 ${signal.ruleVersion}；${outcomes}`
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

function axisLabels(points: readonly ChartPoint[], range: ChartRange) {
  const formatter = new Intl.DateTimeFormat('zh-CN', range === '1D'
    ? { timeZone: 'America/New_York', hour: '2-digit', minute: '2-digit', hour12: false }
    : { timeZone: 'America/New_York', month: '2-digit', day: '2-digit' })
  const count = Math.min(8, points.length)
  const indices = Array.from({ length: count }, (_, index) =>
    Math.round(index * (points.length - 1) / Math.max(1, count - 1)),
  ).filter((value, index, values) => values.indexOf(value) === index)
  return indices.map((index) => ({
    key: `${index}-${points[index].timestamp}`,
    text: formatter.format(new Date(points[index].timestamp)),
  }))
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
