import type { WatchlistItem } from '../api/watchlist'
import { CapabilityBadge, RuleValidationBadge } from './CapabilityBadge'

const cadenceLabel = { realtime: '实时行情', 'delayed-15m': '延迟 15 分钟', eod: '日线收盘', unavailable: '行情暂不可用' } as const

export function DynamicEtfSummary({ item }: { readonly item: WatchlistItem }) {
  const singleStock = item.assetType === 'SINGLE_STOCK'
  return (
    <section className="dynamic-etf-summary" aria-labelledby="dynamic-etf-title">
      <header>
        <div><span className="eyebrow">{singleStock ? '自选股票 · 部分分析' : '自选 ETF · 行情与能力摘要'}</span><h1 id="dynamic-etf-title">{item.symbol} <small>{item.displayName}</small></h1></div>
        <div className="dynamic-etf-badges"><CapabilityBadge coverage={item.assessment.capabilityCoverage} /><RuleValidationBadge status={item.assessment.ruleValidationStatus} /></div>
      </header>
      {item.quote ? (
        <div className="dynamic-quote">
          <div><span>最新价格</span><strong>{item.quote.price.toFixed(2)}</strong></div>
          <div><span>涨跌幅</span><strong>{item.quote.changePct >= 0 ? '+' : ''}{item.quote.changePct.toFixed(2)}%</strong></div>
          <div><span>数据频率</span><strong>{cadenceLabel[item.quote.cadence]}</strong></div>
          <div><span>数据状态</span><strong>{item.quote.stale ? '行情已过期' : '时间有效'}</strong></div>
        </div>
      ) : <div className="dynamic-quote-empty" role="status">该{singleStock ? '股票' : ' ETF'}暂无可用报价，标的仍保留在自选列表中。</div>}
      <div className="dynamic-capability-note">
        <h2>当前能力边界</h2>
        <p>{singleStock ? '此股票目前是部分分析：展示个股自身、行业层和市场层的可用背景，不输出完整个股买卖结论，也不会继承核心 ETF 的验证状态。' : '此标的目前只展示可用行情与覆盖信息，不会生成完整买卖结论，也不会套用 SPY、QQQ、SMH 的核心图表或六板块规则。'}</p>
        {item.assessment.reasons.length > 0 && <ul>{item.assessment.reasons.map((reason) => <li key={reason}>{reason}</li>)}</ul>}
      </div>
    </section>
  )
}
