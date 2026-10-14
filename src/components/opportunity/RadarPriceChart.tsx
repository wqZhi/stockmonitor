import { useState } from 'react'

import type { RadarDailyCloseDto } from '../../api/radar'

export const CHART_RANGES = [
  { key: '1W', sessions: 5 }, { key: '1M', sessions: 21 },
  { key: '3M', sessions: 63 }, { key: '6M', sessions: 126 },
] as const
export type ChartRange = typeof CHART_RANGES[number]['key']

export interface RadarPriceChartProps {
  readonly closes: readonly RadarDailyCloseDto[] | null
  readonly symbol: string
}

/**
 * Real daily closes, with a range the reader picks.
 *
 * `closes === null` means the provider could not be read, which is a different statement
 * from "this symbol has no price history" — so it renders as a stated failure rather than
 * an empty frame. Ranges longer than the data are offered but labelled with what was
 * actually available, because silently showing three months when asked for six would
 * misrepresent the span.
 *
 * No intraday range: the feed is delayed fifteen minutes and only daily bars are stored,
 * so a "1D" tab would either be empty or quietly show yesterday.
 */
export function RadarPriceChart(props: RadarPriceChartProps) {
  const [range, setRange] = useState<ChartRange>('3M')

  if (props.closes === null) {
    return (
      <section className="radar-chart" aria-label={`${props.symbol} 股价走势`}>
        <header><h4>股价走势</h4></header>
        <p className="radar-chart-unavailable">行情读取失败，未显示走势——这不表示该标的没有历史价格。</p>
      </section>
    )
  }
  if (props.closes.length < 2) {
    return (
      <section className="radar-chart" aria-label={`${props.symbol} 股价走势`}>
        <header><h4>股价走势</h4></header>
        <p className="radar-chart-unavailable">日线不足两根，画不出走势。</p>
      </section>
    )
  }

  const sessions = CHART_RANGES.find((entry) => entry.key === range)?.sessions ?? 63
  const slice = props.closes.slice(-sessions)
  const change = (slice[slice.length - 1].close / slice[0].close - 1) * 100
  const min = Math.min(...slice.map((point) => point.close))
  const max = Math.max(...slice.map((point) => point.close))
  const span = max - min || 1
  const path = slice.map((point, index) => {
    const x = (index / (slice.length - 1)) * 100
    const y = 94 - ((point.close - min) / span) * 88
    return `${index === 0 ? 'M' : 'L'}${x.toFixed(2)},${y.toFixed(2)}`
  }).join(' ')

  return (
    <section className="radar-chart" aria-label={`${props.symbol} 股价走势`}>
      <header>
        <h4>股价走势</h4>
        <div className={`radar-chart-change ${change >= 0 ? 'is-up' : 'is-down'}`}>
          <strong>{change >= 0 ? '+' : ''}{change.toFixed(1)}%</strong>
          <span>{slice.length} 个交易日</span>
        </div>
      </header>
      <nav aria-label="走势区间">
        {CHART_RANGES.map((entry) => (
          <button key={entry.key} type="button" aria-pressed={range === entry.key}
            onClick={() => setRange(entry.key)}>{entry.key}</button>
        ))}
      </nav>
      <svg viewBox="0 0 100 100" preserveAspectRatio="none" role="img"
        aria-label={`${props.symbol} 最近 ${slice.length} 个交易日收盘`}>
        <path d={path} fill="none" stroke={change >= 0 ? '#2f8f5b' : '#b5504a'}
          strokeWidth="1.2" vectorEffect="non-scaling-stroke" />
      </svg>
      <footer>
        <span>{slice[0].date}</span>
        <span>{min.toFixed(2)} – {max.toFixed(2)}</span>
        <span>{slice[slice.length - 1].date}</span>
      </footer>
    </section>
  )
}
