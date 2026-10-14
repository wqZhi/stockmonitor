import { useMemo, useState } from 'react'

import { DynamicEtfSummary } from './components/DynamicEtfSummary'
import { Header } from './components/Header'
import { PersonalizedDecision } from './components/PersonalizedDecision'
import { AdvancedDashboard } from './components/AdvancedDashboard'
import { QuickDashboard } from './components/QuickDashboard'
import { SingleStockPartialAnalysis } from './components/SingleStockPartialAnalysis'
import { SettingsDrawer } from './components/SettingsDrawer'
import { WatchlistBar } from './components/WatchlistBar'
import { WatchlistManager } from './components/WatchlistManager'
import { WheelWorkspace } from './components/wheel/WheelWorkspace'
import { OpportunityRadarWorkspace } from './components/opportunity/OpportunityRadarWorkspace'
import { PlanWorkspace } from './components/plan/PlanWorkspace'
import { RadarAttentionBar } from './components/opportunity/RadarAttentionBar'
import { RadarScorecardPanel } from './components/opportunity/RadarScorecardPanel'
import { deriveAttentionItems } from './components/opportunity/radar-attention'
import { RadarCandidateDetail } from './components/opportunity/RadarCandidateDetail'
import { RadarCandidateList } from './components/opportunity/RadarCandidateList'
import { RadarCommitmentPanel } from './components/opportunity/RadarCommitmentPanel'
import { useRadarCandidates } from './hooks/useRadarCandidates'
import { useRadarCommitments } from './hooks/useRadarCommitments'
import { easternSessionDate } from './lib/eastern-session'
import type { ChartRange } from './api/dashboard'
import { useDashboardData } from './hooks/useDashboardData'
import { usePersonalizationData } from './hooks/usePersonalizationData'
import { shouldRequestSingleStockAnalysis, useSingleStockAnalysis } from './hooks/useSingleStockAnalysis'
import { shouldRequestSingleStockResearch, useSingleStockResearch } from './hooks/useSingleStockResearch'
import { useWatchlistData } from './hooks/useWatchlistData'
import { useWheelData } from './hooks/useWheelData'
import { useWheelMarketData } from './hooks/useWheelMarketData'
import type { WheelStrategy } from './api/wheel'
import {
  readAppWorkspace,
  readDashboardMode,
  readRefreshIntervalMs,
  saveAppWorkspace,
  saveDashboardMode,
  saveRefreshIntervalMs,
  type DashboardMode,
  type AppWorkspace,
  type RefreshIntervalMs,
} from './lib/preferences'
import { isCoreAssetId, normalizeMarketSymbol, type CoreAssetId, type MarketSymbol, type SectorId } from './types'

function App() {
  const opportunityRadarEnabled = import.meta.env?.VITE_ENABLE_OPPORTUNITY_RADAR === 'true'
  const [selectedSymbol, setSelectedSymbol] = useState<MarketSymbol>(() => normalizeMarketSymbol('QQQ'))
  const [selectedSector, setSelectedSector] = useState<SectorId>('price')
  const [range, setRange] = useState<ChartRange>('1D')
  const [settingsOpen, setSettingsOpen] = useState(false)
  const [watchlistOpen, setWatchlistOpen] = useState(false)
  const [workspace, setWorkspace] = useState<AppWorkspace>(() => resolveAvailableWorkspace(readAppWorkspace(), opportunityRadarEnabled))
  const [mode, setMode] = useState<DashboardMode>(() => {
    const initialWorkspace = readAppWorkspace()
    return initialWorkspace === 'wheel' || initialWorkspace === 'radar' || initialWorkspace === 'dip' || initialWorkspace === 'plan' ? readDashboardMode() : initialWorkspace
  })
  const [refreshIntervalMs, setRefreshIntervalMs] = useState<RefreshIntervalMs>(readRefreshIntervalMs)
  const [wheelStrategy, setWheelStrategy] = useState<WheelStrategy>('CASH_SECURED_PUT')
  const isWheel = workspace === 'wheel'
  const isRadar = workspace === 'radar'
  const dashboard = useDashboardData(refreshIntervalMs, shouldRequestDashboardForWorkspace(workspace))
  const watchlist = useWatchlistData(!isWheel)
  const wheel = useWheelData(selectedSymbol, isWheel)
  const wheelMarket = useWheelMarketData(selectedSymbol, wheelStrategy, isWheel)
  // 承诺账本不依赖筛选器或 SEC 管线：它只记录用户自己写下的规则，没有统计声明，
  // 所以只要在雷达页就可用，不受 opportunityRadarEnabled 之外的开关影响。
  const radarCommitments = useRadarCommitments({ enabled: isRadar && opportunityRadarEnabled })
  const radarCandidates = useRadarCandidates({ enabled: isRadar && opportunityRadarEnabled })
  const [commitmentDraft, setCommitmentDraft] = useState<{ ticker: string; entryPrice: number }>()
  // 只保留筛选 chip 与成绩单都没有的两个计数；其余重复的已删
  const radarKpis = useMemo(() => ({
    openCommitments: radarCommitments.commitments.filter((commitment) => commitment.status === 'OPEN').length,
    needsAttention: deriveAttentionItems(radarCommitments.commitments).length,
  }), [radarCommitments.commitments])
  const personalization = usePersonalizationData(selectedSymbol, !isWheel && !isRadar && mode === 'personalized' && isCoreAssetId(selectedSymbol))
  const selectedAsset: CoreAssetId = isCoreAssetId(selectedSymbol) ? selectedSymbol : 'QQQ'
  const assets = dashboard.data?.assets ?? []
  const pulseMetrics = dashboard.data?.pulseMetrics ?? []
  const quickViews = dashboard.data?.quickViews
  const details = dashboard.data?.detailsByAsset?.[selectedAsset]
  const activeAsset = assets.find((asset) => asset.id === selectedAsset) ?? assets[1]
  const selectedWatchlistItem = watchlist.data?.items.find((item) => item.symbol === selectedSymbol)
  const selectedIsSingleStock = selectedWatchlistItem?.assetType === 'SINGLE_STOCK'
  const selectedPartialSingleStock = selectedWatchlistItem?.assetType === 'SINGLE_STOCK'
    && selectedWatchlistItem.assessment.capabilityCoverage === 'PARTIAL'
  const singleStockResearchEnabled = import.meta.env?.VITE_ENABLE_SINGLE_STOCK_RESEARCH !== 'false'
  const shouldLoadSingleStockResearch = shouldRequestSingleStockResearch(
    !isWheel && !isRadar && selectedPartialSingleStock,
    mode,
    singleStockResearchEnabled,
  )
  const singleStockAnalysis = useSingleStockAnalysis(selectedSymbol, !isWheel && !isRadar && shouldRequestSingleStockAnalysis(selectedIsSingleStock, mode))
  const singleStockResearch = useSingleStockResearch(
    selectedSymbol,
    shouldLoadSingleStockResearch,
  )

  const selectMatrixCell = (asset: CoreAssetId, sector: SectorId) => {
    setSelectedSymbol(normalizeMarketSymbol(asset))
    setSelectedSector(sector)
  }

  const removeWatchlistItem = async (symbol: string) => {
    await watchlist.remove(symbol)
    if (symbol === selectedSymbol) setSelectedSymbol(normalizeMarketSymbol('QQQ'))
  }

  const changeMode = (nextMode: DashboardMode) => {
    setMode(nextMode)
    setWorkspace(nextMode)
    saveDashboardMode(nextMode)
    saveAppWorkspace(nextMode)
  }

  const changeWorkspace = (nextWorkspace: AppWorkspace) => {
    if (nextWorkspace === 'radar' && !opportunityRadarEnabled) return
    setWorkspace(nextWorkspace)
    saveAppWorkspace(nextWorkspace)
    if (nextWorkspace !== 'wheel' && nextWorkspace !== 'radar' && nextWorkspace !== 'dip' && nextWorkspace !== 'plan') {
      setMode(nextWorkspace)
      saveDashboardMode(nextWorkspace)
    }
  }

  const changeRefreshInterval = (nextIntervalMs: RefreshIntervalMs) => {
    setRefreshIntervalMs(nextIntervalMs)
    saveRefreshIntervalMs(nextIntervalMs)
  }

  if (workspace === 'plan') {
    return (
      <div className="app-shell">
        <Header
          mode={mode}
          workspace={workspace}
          onModeChange={changeMode}
          onWorkspaceChange={changeWorkspace}
          onOpenSettings={() => setSettingsOpen(true)}
          loading={false}
          opportunityRadarEnabled={opportunityRadarEnabled}
        />
        <main className="dashboard-shell">
          <PlanWorkspace />
        </main>
        <SettingsDrawer
          open={settingsOpen}
          onClose={() => setSettingsOpen(false)}
          providers={dashboard.data?.meta.providers}
          refreshIntervalMs={refreshIntervalMs}
          onRefreshIntervalChange={changeRefreshInterval}
        />
      </div>
    )
  }

  if (isWheel) {
    return (
      <div className="app-shell wheel-shell">
        <Header
          mode={mode}
          workspace={workspace}
          onModeChange={changeMode}
          onWorkspaceChange={changeWorkspace}
          onOpenSettings={() => setSettingsOpen(true)}
          meta={dashboard.data?.meta}
          loading={dashboard.loading}
          error={dashboard.error}
          failedProviders={dashboard.failedProviders}
          staleSince={dashboard.staleSince}
          wheelMarket={{
            loading: wheelMarket.loading,
            configured: wheelMarket.snapshot?.status.configured,
            feed: wheelMarket.snapshot?.status.marketDataFeed,
            marketDataAt: wheelMarket.snapshot?.options?.marketDataAt,
            error: wheelMarket.error,
          }}
          opportunityRadarEnabled={opportunityRadarEnabled}
        />
        <main className="dashboard-shell">
          <WheelWorkspace
            symbol={selectedSymbol}
            data={wheel.data}
            loading={wheel.loading}
            submitting={wheel.submitting}
            error={wheel.error}
            status={wheel.status}
            marketStatus={wheelMarket.snapshot?.status}
            account={wheelMarket.snapshot?.account}
            options={wheelMarket.snapshot?.options}
            marketLoading={wheelMarket.loading}
            marketError={wheelMarket.error}
            onLoadOptions={wheelMarket.refresh}
            onStrategyChange={setWheelStrategy}
            onRefresh={wheel.refresh}
            onSymbolChange={(value) => { try { setSelectedSymbol(normalizeMarketSymbol(value)) } catch { /* keep invalid draft local to the form */ } }}
            onCreateLeg={wheel.createLeg}
            onRecordEvent={wheel.recordEvent}
            observationsByLegId={wheel.observationsByLegId}
            observationLoadingByLegId={wheel.observationLoadingByLegId}
            observationSubmittingByLegId={wheel.observationSubmittingByLegId}
            observationErrorByLegId={wheel.observationErrorByLegId}
            onRecordObservation={wheel.recordObservation}
          />
        </main>
        <SettingsDrawer
          open={settingsOpen}
          onClose={() => setSettingsOpen(false)}
          providers={dashboard.data?.meta.providers}
          refreshIntervalMs={refreshIntervalMs}
          onRefreshIntervalChange={changeRefreshInterval}
        />
      </div>
    )
  }

  if (isRadar) {
    return (
      <div className="app-shell radar-shell">
        <Header
          mode={mode}
          workspace={workspace}
          onModeChange={changeMode}
          onWorkspaceChange={changeWorkspace}
          onOpenSettings={() => setSettingsOpen(true)}
          loading={radarCommitments.loading}
          opportunityRadarEnabled={opportunityRadarEnabled}
        />
        <main className="dashboard-shell">
          <OpportunityRadarWorkspace
            ruleVersion={radarCandidates.data?.snapshot?.ruleVersion ?? 'rank-v1'}
            openCommitments={radarKpis.openCommitments}
            needsAttention={radarKpis.needsAttention}
            scorecard={radarCandidates.data?.scorecard ?? null}
          />
          <RadarAttentionBar
            commitments={radarCommitments.commitments}
            onOpenCommitments={() => {
              document.getElementById('radar-commitments-title')?.scrollIntoView({ behavior: 'smooth' })
            }}
          />
          <RadarCandidateList
            data={radarCandidates.data}
            loading={radarCandidates.loading}
            error={radarCandidates.error}
            ignoredSymbols={radarCandidates.data?.ignoredSymbols ?? []}
            onRefresh={() => { void radarCandidates.refresh() }}
            onIgnore={(symbol) => { void radarCandidates.ignore(symbol).catch(() => undefined) }}
            onRecordCommitment={(candidate) => setCommitmentDraft({
              ticker: candidate.symbol, entryPrice: candidate.closePrice,
            })}
            onOpenFullAnalysis={(symbol) => {
              setSelectedSymbol(normalizeMarketSymbol(symbol))
              changeWorkspace('advanced')
            }}
            selectedSymbol={radarCandidates.selectedSymbol}
            onSelect={(symbol) => { void radarCandidates.select(symbol) }}
            detailPane={(
              <RadarCandidateDetail
                detail={radarCandidates.detail}
                loading={radarCandidates.detailLoading}
                error={radarCandidates.detailError}
                onRecordCommitment={(candidate) => setCommitmentDraft({
                  ticker: candidate.symbol, entryPrice: candidate.closePrice,
                })}
                onOpenFullAnalysis={(symbol) => {
                  setSelectedSymbol(normalizeMarketSymbol(symbol))
                  changeWorkspace('advanced')
                }}
                onIgnore={(symbol) => { void radarCandidates.ignore(symbol).catch(() => undefined) }}
              />
            )}
          />
          <RadarCommitmentPanel
            commitments={radarCommitments.commitments}
            researchBoundary={radarCommitments.researchBoundary}
            loading={radarCommitments.loading}
            error={radarCommitments.error}
            submitting={radarCommitments.submitting}
            submitError={radarCommitments.submitError}
            submitField={radarCommitments.submitField}
            submitStatus={radarCommitments.submitStatus}
            latestSessionDate={easternSessionDate()}
            draft={commitmentDraft}
            onRefresh={() => { void radarCommitments.refresh() }}
            onCreate={radarCommitments.create}
            onAppendEvent={radarCommitments.appendEvent}
            onRecordAdd={radarCommitments.recordAdd}
          />
          <RadarScorecardPanel
            scorecard={radarCandidates.data?.scorecard ?? null}
            rankingSessions={radarCandidates.data?.forwardSessions ?? 0}
          />
        </main>
        <SettingsDrawer
          open={settingsOpen}
          onClose={() => setSettingsOpen(false)}
          refreshIntervalMs={refreshIntervalMs}
          onRefreshIntervalChange={changeRefreshInterval}
        />
      </div>
    )
  }

  if (!dashboard.data || !activeAsset || !quickViews) {
    return (
      <div className="app-shell">
        <Header
          mode={mode}
          workspace={workspace}
          onModeChange={changeMode}
          onWorkspaceChange={changeWorkspace}
          onOpenSettings={() => setSettingsOpen(true)}
          loading={dashboard.loading}
          error={dashboard.error}
          failedProviders={dashboard.failedProviders}
          staleSince={dashboard.staleSince}
          opportunityRadarEnabled={opportunityRadarEnabled}
        />
        <main className="dashboard-shell">
          <section className="dashboard-data-state" role={dashboard.error ? 'alert' : 'status'}>
            <strong>{dashboard.error ? '真实行情暂不可用' : '正在读取真实行情'}</strong>
            <span>{dashboard.error ?? '正在校验 SPY、QQQ、SMH 的常规交易时段数据。'}</span>
            <button type="button" onClick={() => void dashboard.refresh()}>重新加载</button>
          </section>
        </main>
        <SettingsDrawer
          open={settingsOpen}
          onClose={() => setSettingsOpen(false)}
          providers={dashboard.data?.meta.providers}
          refreshIntervalMs={refreshIntervalMs}
          onRefreshIntervalChange={changeRefreshInterval}
        />
      </div>
    )
  }

  return (
    <div className="app-shell">
      <Header
        mode={mode}
        workspace={workspace}
        onModeChange={changeMode}
        onWorkspaceChange={changeWorkspace}
        onOpenSettings={() => setSettingsOpen(true)}
        meta={dashboard.data?.meta}
        loading={dashboard.loading}
        error={dashboard.error}
        failedProviders={dashboard.failedProviders}
        staleSince={dashboard.staleSince}
        opportunityRadarEnabled={opportunityRadarEnabled}
      />
      <main className="dashboard-shell">
        {dashboard.error && (
          <section className="dashboard-stale-alert" aria-label="过期行情提示">
            <strong>行情更新已中断</strong>
            <span>{dashboard.error}。下方内容是上次成功数据，已过期。</span>
            <button type="button" onClick={() => void dashboard.refresh()}>立即重试</button>
          </section>
        )}
        {selectedIsSingleStock || mode === 'personalized' ? <WatchlistBar
          items={watchlist.data?.items ?? []}
          selectedSymbol={selectedSymbol}
          loading={watchlist.loading}
          error={watchlist.listError}
          onSelect={setSelectedSymbol}
          onOpenManager={() => setWatchlistOpen(true)}
        /> : null}
        {selectedIsSingleStock && selectedWatchlistItem ? (
          <SingleStockPartialAnalysis
            item={selectedWatchlistItem}
            mode={mode}
            data={singleStockAnalysis.data}
            loading={singleStockAnalysis.loading}
            error={singleStockAnalysis.error}
            isHistorical={singleStockAnalysis.isHistorical}
            onRefresh={singleStockAnalysis.refresh}
            research={shouldLoadSingleStockResearch ? {
              data: singleStockResearch.data,
              loading: singleStockResearch.loading,
              error: singleStockResearch.error,
              isHistorical: singleStockResearch.isHistorical,
              onRefresh: singleStockResearch.refresh,
            } : undefined}
          />
        ) : mode === 'personalized' ? (
          <PersonalizedDecision
            item={selectedWatchlistItem}
            data={personalization.data}
            loading={personalization.loading}
            submitting={personalization.submitting}
            error={personalization.error}
            status={personalization.status}
            isHistorical={personalization.isHistorical}
            onRefresh={personalization.refresh}
            onSubmit={personalization.submit}
          />
        ) : !isCoreAssetId(selectedSymbol) && selectedWatchlistItem ? (
          <DynamicEtfSummary item={selectedWatchlistItem} />
        ) : mode === 'quick' ? (
          <QuickDashboard
            selectedAsset={selectedAsset}
            onSelectAsset={(asset) => setSelectedSymbol(normalizeMarketSymbol(asset))}
            assets={assets}
            quickViews={quickViews}
            marketVerdict={dashboard.data.marketVerdict}
            sparklines={{
              SPY: dashboard.data.charts.SPY['1M'],
              QQQ: dashboard.data.charts.QQQ['1M'],
              SMH: dashboard.data.charts.SMH['1M'],
            }}
            changes={dashboard.data.signalLog}
            meta={{
              generatedAt: dashboard.data.meta.generatedAt,
              marketSession: dashboard.data.meta.marketSession,
              status: dashboard.data.meta.status,
              ruleVersion: dashboard.data.contributionComparison?.[selectedAsset]?.ruleVersion,
              source: activeAsset.source,
            }}
            extraSymbols={(watchlist.data?.items ?? []).filter((item) => !item.isCoreAsset).map((item) => item.symbol)}
            onSelectSymbol={(symbol) => setSelectedSymbol(normalizeMarketSymbol(symbol))}
            onOpenWatchlist={() => setWatchlistOpen(true)}
            onOpenFullAnalysis={() => changeMode('advanced')}
            onOpenHistory={() => changeMode('advanced')}
          />
        ) : (
          <AdvancedDashboard
            assets={assets}
            selectedAsset={selectedAsset}
            activeAsset={activeAsset}
            selectedSector={selectedSector}
            onSelectAsset={(asset) => setSelectedSymbol(normalizeMarketSymbol(asset))}
            onSelectSector={selectMatrixCell}
            quickView={dashboard.data.quickViews[selectedAsset]}
            details={details}
            pulseMetrics={pulseMetrics}
            charts={dashboard.data.charts[selectedAsset]}
            chartSignals={dashboard.data.chartSignals?.[selectedAsset]}
            comparison={dashboard.data.contributionComparison?.[selectedAsset]}
            range={range}
            onRangeChange={setRange}
            signalLog={dashboard.data.signalLog}
            leverageCards={dashboard.data.leverageRisk[selectedAsset]}
            meta={dashboard.data.meta}
            extraSymbols={(watchlist.data?.items ?? []).filter((item) => !item.isCoreAsset).map((item) => item.symbol)}
            onSelectSymbol={(symbol) => setSelectedSymbol(normalizeMarketSymbol(symbol))}
            onOpenWatchlist={() => setWatchlistOpen(true)}
          />
        )}
      </main>
      <div className="desktop-only-notice"><strong>桌面端看板</strong><span>请使用至少 1180 像素宽的窗口。</span></div>
      <SettingsDrawer
        open={settingsOpen}
        onClose={() => setSettingsOpen(false)}
        providers={dashboard.data?.meta.providers}
        refreshIntervalMs={refreshIntervalMs}
        onRefreshIntervalChange={changeRefreshInterval}
      />
      <WatchlistManager
        open={watchlistOpen}
        items={watchlist.data?.items ?? []}
        validation={watchlist.validation}
        validationLoading={watchlist.validationLoading}
        mutationLoading={watchlist.mutationLoading}
        error={watchlist.formError}
        status={watchlist.status}
        onClose={() => setWatchlistOpen(false)}
        onValidate={watchlist.validate}
        onAdd={watchlist.add}
        onDelete={removeWatchlistItem}
        onMove={watchlist.move}
      />
    </div>
  )
}

export default App

/**
 * 2026-10-14 删减：快速看板、全面分析、个性化决策、加仓提醒从导航隐藏（代码与数据保留）。
 * 回测显示它们作为买卖信号没有择时能力；存在本地偏好里的旧选择一律落到「我的定投」。
 */
const HIDDEN_WORKSPACES: ReadonlySet<AppWorkspace> = new Set(['quick', 'advanced', 'personalized', 'dip'])

export function resolveAvailableWorkspace(workspace: AppWorkspace, opportunityRadarEnabled: boolean): AppWorkspace {
  if (HIDDEN_WORKSPACES.has(workspace)) return 'plan'
  return workspace === 'radar' && !opportunityRadarEnabled ? 'plan' : workspace
}

export function shouldRequestDashboardForWorkspace(workspace: AppWorkspace): boolean {
  return workspace !== 'wheel' && workspace !== 'radar' && workspace !== 'dip' && workspace !== 'plan'
}
