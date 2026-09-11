import type { ChartPoint, ChartRange, ChartRanges, DashboardMeta } from '../api/dashboard'
import type { AssetSnapshot, DetailRow, LeverageRiskCard as LeverageRiskCardData, PulseMetric } from '../data/dashboard'
import type { QuickViewCopy } from '../data/quickDashboard'
import type { SignalLogEntry } from '../../server/db/signal-log'
import type { ContributionComparison } from '../../server/market/contribution-comparison'
import type { CoreAssetId, SectorId, SignalStage } from '../types'
import { CONTEXT_SECTORS, DIRECTION_SECTORS, sectorLabel, summarizeAsset, voteSentence } from '../lib/advanced-summary'
import { deriveSignal } from '../lib/signal'
import { AssetTabs } from './AssetTabs'
import { PriceChart } from './PriceChart'
import { SectorDetail } from './SectorDetail'
import { SectorMatrix } from './SectorMatrix'
import { DirectionText, StageText } from './SignalLabels'
import { LeverageRiskCard } from './LeverageRiskCard'
import { MarketPulse } from './MarketPulse'
import { SignalTimeline, previousStateLabel, stateLabel } from './SignalTimeline'

interface AdvancedDashboardProps {
  assets: readonly AssetSnapshot[]
  selectedAsset: CoreAssetId
  activeAsset: AssetSnapshot
  selectedSector: SectorId
  onSelectAsset: (asset: CoreAssetId) => void
  onSelectSector: (asset: CoreAssetId, sector: SectorId) => void
  quickView?: QuickViewCopy
  details?: Record<SectorId, readonly DetailRow[]>
  pulseMetrics: readonly PulseMetric[]
  charts: ChartRanges
  chartSignals?: readonly SignalLogEntry[]
  comparison?: ContributionComparison
  range: ChartRange
  onRangeChange: (range: ChartRange) => void
  signalLog?: readonly SignalLogEntry[]
  leverageCards?: readonly LeverageRiskCardData[]
  meta: DashboardMeta
  extraSymbols?: readonly string[]
  onSelectSymbol?: (symbol: string) => void
  onOpenWatchlist?: () => void
}

const STAGE_PATH: readonly { stage: SignalStage; label: string }[] = [
  { stage: 'NORMAL', label: '正常' },
  { stage: 'WATCH', label: '观察' },
  { stage: 'SETUP', label: 'Setup' },
  { stage: 'CONFIRMED', label: '确认' },
  { stage: 'INVALIDATED', label: '失效' },
]

const EASTERN = new Intl.DateTimeFormat('zh-CN', {
  timeZone: 'America/New_York', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hour12: false,
})

const PROVIDER_CADENCE: Record<DashboardMeta['providers'][number]['cadence'], string> = {
  'delayed-15m': '延迟 15 分钟',
  eod: '收盘后',
  daily: '日频',
  context: '背景',
}

function voteTone(direction: string, strength: string): string {
  if (direction === 'BUY') return 'buy'
  if (direction === 'SELL') return 'sell'
  return strength === 'NORMAL' ? 'neutral' : 'watch'
}

/**
 * A proxy has to say it is a proxy, and Fear & Greed has to say it never votes. These two
 * lines sit under the context sectors — the only place on the page that claim belongs.
 */
function contextBasis(asset: AssetSnapshot, details?: Record<SectorId, readonly DetailRow[]>) {
  const volatilityRows = details?.volatility ?? []
  const exactName = asset.id === 'SPY' ? 'VIX' : asset.id === 'QQQ' ? 'VXN' : undefined
  const exact = exactName ? volatilityRows.find((row) => row.metric === exactName) : undefined
  const proxy = volatilityRows.find((row) => row.metric === '20 日实现波动率')
  const fearGreed = (details?.sentiment ?? []).find((row) => row.metric === 'Fear & Greed')
  return [
    {
      title: '波动率口径',
      value: exactName
        ? (exact && exact.current !== '不可用' ? `${exactName} ${exact.current}` : `${exactName} 精确指数不可用`)
        : '使用标的实现波动率',
      note: proxy ? `当前代理：${proxy.metric} ${proxy.current}，不等同于期权波动率指数。` : undefined,
    },
    {
      title: '情绪口径',
      value: `Fear & Greed ${fearGreed?.current ?? '未接入'}`,
      note: '与价格、宽度、波动率和信用环境重叠，只作背景，不参与方向投票。',
    },
  ]
}

/** Price-evidence readings live in the detail tables; this picks the ones worth a glance. */
function priceEvidenceRows(details?: Record<SectorId, readonly DetailRow[]>): readonly DetailRow[] {
  const price = details?.price ?? []
  const realized = (details?.volatility ?? []).filter((row) => row.metric.includes('实现波动率'))
  return [...price, ...realized].slice(0, 4)
}

export function AdvancedDashboard({
  assets, selectedAsset, activeAsset, selectedSector, onSelectAsset, onSelectSector,
  quickView, details, pulseMetrics, charts, chartSignals, comparison, range, onRangeChange,
  signalLog, leverageCards, meta, extraSymbols, onSelectSymbol, onOpenWatchlist,
}: AdvancedDashboardProps) {
  const summary = summarizeAsset(activeAsset, meta.stageThresholds)
  const signal = deriveSignal(activeAsset.votes, meta.stageThresholds)
  const setupSectors = meta.stageThresholds?.setupSectors ?? 3
  const priceVote = activeAsset.votes.find((vote) => vote.sector === 'price')
  const changes = (signalLog ?? []).filter((entry) => entry.asset === selectedAsset).slice(0, 5)

  return (
    <div className="advanced-dashboard">
      <AssetTabs
        assetIds={assets.map((asset) => asset.id)}
        selected={selectedAsset}
        onSelect={onSelectAsset}
        extraSymbols={extraSymbols}
        onSelectSymbol={onSelectSymbol}
        onOpenWatchlist={onOpenWatchlist}
        meta={`数据来源：${activeAsset.source} · 更新时间 ${activeAsset.updated}`}
      />

      <section className="adv-hero" aria-labelledby="adv-hero-title">
        <div className="adv-hero-top">
          <div className="adv-hero-id">
            <h1 id="adv-hero-title">{activeAsset.id}</h1>
            <span>{activeAsset.name}</span>
          </div>
          <div className="adv-hero-price">
            <strong>{activeAsset.price}</strong>
            <span className={`quick-change-${activeAsset.changeDirection}`}>{activeAsset.change}</span>
          </div>
          <span className={`adv-stage-badge stage-${activeAsset.stage.toLowerCase()}`}><StageText stage={activeAsset.stage} /></span>
          <div className="adv-hero-copy">
            <strong>{quickView?.headline ?? '结论暂不可用'}</strong>
            <p>{quickView?.explanation ?? '缺少该标的的实时读数，本页不给出结论。'}</p>
          </div>
        </div>
        <dl className="adv-hero-facts">
          <div><dt>当前动作</dt><dd>{quickView?.action ?? '等待数据恢复'}</dd></div>
          <div>
            <dt>主要支持</dt>
            <dd>{summary.supporting.length > 0 ? summary.supporting.map((vote) => sectorLabel(vote.sector)).join('、') : '暂无同向证据'}</dd>
          </div>
          <div>
            <dt>主要阻碍</dt>
            <dd>{summary.opposing.length > 0 ? summary.opposing.map((vote) => sectorLabel(vote.sector)).join('、') : '暂无反向证据'}</dd>
          </div>
          <div><dt>下一步等待</dt><dd>{summary.nextStep}</dd></div>
        </dl>
      </section>

      <div className="adv-row adv-row-two">
        <section className="quick-panel" aria-labelledby="adv-balance-title">
          <div className="quick-panel-heading">
            <h2 id="adv-balance-title">证据天平</h2>
            <span className="adv-panel-note">{setupSectors} / {DIRECTION_SECTORS.length} 个方向板块同向才进入 Setup</span>
          </div>
          <p className="adv-balance-current">
            当前判断：<DirectionText direction={activeAsset.direction} /> · <StageText stage={activeAsset.stage} />
            <span> （买方 {signal.buyEvidence} · 卖方 {signal.sellEvidence}）</span>
          </p>
          <div className="adv-balance">
            <div className="adv-balance-side">
              <h3 className="adv-support">支持（{summary.supporting.length}）</h3>
              {summary.supporting.length === 0
                ? <p className="quick-empty">暂无支持当前方向的板块。</p>
                : <ul>{summary.supporting.map((vote) => <li key={vote.sector} className="is-support">{voteSentence(vote)}</li>)}</ul>}
            </div>
            <div className="adv-balance-side">
              <h3 className="adv-oppose">阻碍（{summary.opposing.length}）</h3>
              {summary.opposing.length === 0
                ? <p className="quick-empty">暂无反向板块。</p>
                : <ul>{summary.opposing.map((vote) => <li key={vote.sector} className="is-oppose">{voteSentence(vote)}</li>)}</ul>}
            </div>
          </div>
        </section>

        <section className="quick-panel" aria-labelledby="adv-path-title">
          <div className="quick-panel-heading">
            <h2 id="adv-path-title">阶段路径</h2>
            <span className="adv-panel-note">{summary.nextStep}</span>
          </div>
          <ol className="adv-stage-path">
            {STAGE_PATH.map(({ stage, label }) => (
              <li key={stage} className={stage === activeAsset.stage ? 'is-current' : ''} aria-current={stage === activeAsset.stage ? 'step' : undefined}>
                <span className="adv-stage-node" aria-hidden="true" />
                <span>{label}</span>
              </li>
            ))}
          </ol>
          <div className="adv-conditions">
            <div className="adv-condition adv-condition-up">
              <h3>升级条件（进入确认）</h3>
              {quickView && quickView.missing.length > 0
                ? <ul>{quickView.missing.map((item) => <li key={item}>{item}</li>)}</ul>
                : <p className="quick-empty">暂无升级条件数据。</p>}
            </div>
            <div className="adv-condition adv-condition-down">
              <h3>失效条件（回落至观察）</h3>
              {quickView && quickView.invalidation.length > 0
                ? <ul>{quickView.invalidation.map((item) => <li key={item}>{item}</li>)}</ul>
                : <p className="quick-empty">暂无失效条件数据。</p>}
            </div>
          </div>
        </section>
      </div>

      <section className="quick-panel adv-chart-panel" aria-labelledby="adv-chart-title">
        <div className="quick-panel-heading"><h2 id="adv-chart-title">价格趋势与技术指标</h2></div>
        <div className="adv-chart-body">
          <PriceChart
            asset={activeAsset}
            range={range}
            onRangeChange={onRangeChange}
            points={charts[range] as readonly ChartPoint[]}
            signals={chartSignals ?? []}
            comparison={comparison}
          />
          <aside className="adv-price-evidence">
            <h3>价格证据：{priceVote ? <DirectionText direction={priceVote.direction} /> : '暂无'}</h3>
            <dl>
              {priceEvidenceRows(details).map((row) => (
                <div key={row.metric}>
                  <dt>{row.metric}</dt>
                  <dd>{row.current}</dd>
                  <small>{row.threshold}</small>
                </div>
              ))}
            </dl>
          </aside>
        </div>
      </section>

      <MarketPulse metrics={pulseMetrics} />

      <section className="quick-panel" aria-labelledby="adv-sectors-title">
        <div className="quick-panel-heading">
          <h2 id="adv-sectors-title">六大分析板块</h2>
          <span className="adv-panel-note">点选板块查看下方的阈值与读数明细</span>
        </div>
        {([
          { title: '方向证据（决定方向投票）', ids: DIRECTION_SECTORS, basis: false },
          { title: '风险与背景（不参与方向投票）', ids: CONTEXT_SECTORS, basis: true },
        ] as const).map((group) => (
          <div className="adv-sector-group" key={group.title}>
            <h3>{group.title}</h3>
            <div className="adv-sector-tiles">
              {group.ids.map((sectorId) => {
                const vote = activeAsset.votes.find((item) => item.sector === sectorId)
                const selected = sectorId === selectedSector
                return (
                  <button
                    type="button"
                    key={sectorId}
                    aria-pressed={selected}
                    className={`adv-sector-tile is-${voteTone(vote?.direction ?? 'NEUTRAL', vote?.strength ?? 'NORMAL')} ${selected ? 'is-selected' : ''}`}
                    onClick={() => onSelectSector(selectedAsset, sectorId)}
                  >
                    <span>{sectorLabel(sectorId)}</span>
                    <strong>{vote ? <DirectionText direction={vote.direction} /> : '暂无数据'}</strong>
                    <small>{vote?.label ?? '本板块没有该标的的读数'}</small>
                  </button>
                )
              })}
            </div>
            {group.basis && (
              <dl className="adv-basis">
                {contextBasis(activeAsset, details).map((item) => (
                  <div key={item.title}>
                    <dt>{item.title}</dt>
                    <dd>{item.value}</dd>
                    {item.note && <small>{item.note}</small>}
                  </div>
                ))}
              </dl>
            )}
          </div>
        ))}
      </section>

      <SectorDetail asset={selectedAsset} sector={selectedSector} details={details} />
      <SectorMatrix assets={assets} selectedAsset={selectedAsset} selectedSector={selectedSector} onSelect={onSelectSector} />

      <div className="adv-row adv-row-two">
        <section className="quick-panel" aria-labelledby="adv-timeline-title">
          <div className="quick-panel-heading">
            <h2 id="adv-timeline-title">最近状态变化</h2>
            <span className="adv-panel-note">最多 5 条 · 完整历史在页面底部</span>
          </div>
          {changes.length === 0
            ? <p className="quick-empty">{selectedAsset} 尚无规则状态变化。</p>
            : <ol className="quick-changes">
                {changes.map((entry) => (
                  <li key={entry.id}>
                    <time dateTime={entry.loggedAt}>{EASTERN.format(new Date(entry.loggedAt))}</time>
                    <div>
                      <strong>{entry.asset}：{previousStateLabel(signalLog ?? [], entry)} → {stateLabel(entry)}</strong>
                      <p>买方 {entry.buyEvidence} · 卖方 {entry.sellEvidence} · 规则 {entry.ruleVersion}</p>
                    </div>
                  </li>
                ))}
              </ol>}
        </section>

        <section className="quick-panel" aria-labelledby="adv-audit-title">
          <div className="quick-panel-heading"><h2 id="adv-audit-title">原始数据与审计</h2></div>
          <dl className="adv-audit">
            <div>
              <dt>数据提供商</dt>
              <dd>{meta.providers.map((provider) => `${provider.label}${provider.ok ? '' : '（不可用）'}`).join(' / ')}</dd>
            </div>
            <div><dt>数据延迟</dt><dd>{meta.delayedByMinutes} 分钟 · {meta.providers.map((provider) => PROVIDER_CADENCE[provider.cadence]).filter((value, index, all) => all.indexOf(value) === index).join('、')}</dd></div>
            <div><dt>规则版本</dt><dd><code>{comparison?.ruleVersion ?? '未载入'}</code></dd></div>
            <div><dt>数据存储</dt><dd>SQLite（本地）</dd></div>
            <div><dt>市场时段</dt><dd>{meta.marketSession} · 最后更新 {EASTERN.format(new Date(meta.generatedAt))}（美东）</dd></div>
            <div><dt>系统状态</dt><dd>{meta.status === 'partial' ? '部分数据降级，缺失项不以默认值填充' : '全部数据源正常'}</dd></div>
          </dl>
        </section>
      </div>

      <details className="adv-drawer">
        <summary>查看全部信号历史</summary>
        <SignalTimeline entries={signalLog} />
      </details>

      {leverageCards && leverageCards.length > 0 && (
        <details className="adv-drawer">
          <summary>相关执行参考 · 杠杆 ETF 风险（不产生独立市场票）</summary>
          <div className="leverage-card-grid">
            {leverageCards.map((card) => <LeverageRiskCard key={card.symbol} card={card} />)}
          </div>
        </details>
      )}

    </div>
  )
}
