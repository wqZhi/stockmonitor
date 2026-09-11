import { useState } from 'react'

import { AssetSummary } from './components/AssetSummary'
import { DecisionPanel } from './components/DecisionPanel'
import { DynamicEtfSummary } from './components/DynamicEtfSummary'
import { EvidenceRelationship } from './components/EvidenceRelationship'
import { Header } from './components/Header'
import { MarketPulse } from './components/MarketPulse'
import { PriceChart } from './components/PriceChart'
import { PersonalizedDecision } from './components/PersonalizedDecision'
import { QuickDashboard } from './components/QuickDashboard'
import { SectorDetail } from './components/SectorDetail'
import { SectorMatrix } from './components/SectorMatrix'
import { SingleStockPartialAnalysis } from './components/SingleStockPartialAnalysis'
import { SettingsDrawer } from './components/SettingsDrawer'
import { SignalTimeline } from './components/SignalTimeline'
import { WatchlistBar } from './components/WatchlistBar'
import { WatchlistManager } from './components/WatchlistManager'
import { WheelWorkspace } from './components/wheel/WheelWorkspace'
import { OpportunityRadarWorkspace } from './components/opportunity/OpportunityRadarWorkspace'
import type { ChartRange } from './api/dashboard'
import { useDashboardData } from './hooks/useDashboardData'
import { usePersonalizationData } from './hooks/usePersonalizationData'
import { shouldRequestSingleStockAnalysis, useSingleStockAnalysis } from './hooks/useSingleStockAnalysis'
import { shouldRequestSingleStockResearch, useSingleStockResearch } from './hooks/useSingleStockResearch'
import { useWatchlistData } from './hooks/useWatchlistData'
import { useWheelData } from './hooks/useWheelData'
import { useWheelMarketData } from './hooks/useWheelMarketData'
import { useOpportunityRadarData } from './hooks/useOpportunityRadarData'
import { useTrendRadarData } from './hooks/useTrendRadarData'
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
import { openOpportunityAnalysis } from './lib/opportunity-navigation'

function App() {
  const opportunityRadarEnabled = import.meta.env?.VITE_ENABLE_OPPORTUNITY_RADAR === 'true'
  const opportunityTrendEnabled = import.meta.env?.VITE_ENABLE_OPPORTUNITY_TREND === 'true'
  const [selectedSymbol, setSelectedSymbol] = useState<MarketSymbol>(() => normalizeMarketSymbol('QQQ'))
  const [selectedSector, setSelectedSector] = useState<SectorId>('price')
  const [range, setRange] = useState<ChartRange>('1D')
  const [settingsOpen, setSettingsOpen] = useState(false)
  const [watchlistOpen, setWatchlistOpen] = useState(false)
  const [workspace, setWorkspace] = useState<AppWorkspace>(() => resolveAvailableWorkspace(readAppWorkspace(), opportunityRadarEnabled))
  const [mode, setMode] = useState<DashboardMode>(() => {
    const initialWorkspace = readAppWorkspace()
    return initialWorkspace === 'wheel' || initialWorkspace === 'radar' ? readDashboardMode() : initialWorkspace
  })
  const [refreshIntervalMs, setRefreshIntervalMs] = useState<RefreshIntervalMs>(readRefreshIntervalMs)
  const [wheelStrategy, setWheelStrategy] = useState<WheelStrategy>('CASH_SECURED_PUT')
  const [radarActionStatus, setRadarActionStatus] = useState<Readonly<Record<string, string | undefined>>>({})
  const [radarActionError, setRadarActionError] = useState<Readonly<Record<string, string | undefined>>>({})
  const isWheel = workspace === 'wheel'
  const isRadar = workspace === 'radar'
  const dashboard = useDashboardData(refreshIntervalMs, shouldRequestDashboardForWorkspace(workspace))
  const watchlist = useWatchlistData(!isWheel)
  const wheel = useWheelData(selectedSymbol, isWheel)
  const wheelMarket = useWheelMarketData(selectedSymbol, wheelStrategy, isWheel)
  const opportunityRadar = useOpportunityRadarData(isRadar && opportunityRadarEnabled)
  const trendRadar = useTrendRadarData(isRadar && opportunityRadarEnabled && opportunityTrendEnabled)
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
    if (nextWorkspace !== 'wheel' && nextWorkspace !== 'radar') {
      setMode(nextWorkspace)
      saveDashboardMode(nextWorkspace)
    }
  }

  const changeRefreshInterval = (nextIntervalMs: RefreshIntervalMs) => {
    setRefreshIntervalMs(nextIntervalMs)
    saveRefreshIntervalMs(nextIntervalMs)
  }

  const addRadarTickerToWatchlist = async (opportunityId: string, ticker: string) => {
    setRadarActionStatus((current) => ({ ...current, [opportunityId]: undefined }))
    setRadarActionError((current) => ({ ...current, [opportunityId]: undefined }))
    try {
      await watchlist.add(ticker)
      setRadarActionStatus((current) => ({ ...current, [opportunityId]: `${ticker} 已加入现有自选。` }))
    } catch (error) {
      setRadarActionError((current) => ({ ...current, [opportunityId]: error instanceof Error ? error.message : '无法加入现有自选' }))
      throw error
    }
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
          loading={opportunityRadar.loading}
          opportunityRadarEnabled={opportunityRadarEnabled}
          opportunityTrendEnabled={opportunityTrendEnabled}
        />
        <main className="dashboard-shell">
          <OpportunityRadarWorkspace
            status={opportunityRadar.status}
            items={opportunityRadar.items}
            closedItems={opportunityRadar.closedItems}
            trendStatus={trendRadar.status}
            trendItems={trendRadar.items}
            trendClosedItems={trendRadar.closedItems}
            trendDetail={trendRadar.detail}
            trendEnabled={opportunityTrendEnabled}
            historyLoading={opportunityRadar.historyLoading || trendRadar.historyLoading}
            closedError={[opportunityRadar.closedError, trendRadar.closedError].filter(Boolean).join('；') || undefined}
            loading={opportunityRadar.loading || trendRadar.loading}
            error={[opportunityRadar.error, trendRadar.error].filter(Boolean).join('；') || undefined}
            stale={opportunityRadar.stale || trendRadar.stale}
            detail={opportunityRadar.detail}
            detailLoading={opportunityRadar.detailLoading}
            detailError={opportunityRadar.detailError}
            watchlistSymbols={(watchlist.data?.items ?? []).map((item) => item.symbol)}
            actionStatusById={radarActionStatus}
            actionErrorById={radarActionError}
            feedbackPending={opportunityRadar.feedbackPending}
            feedbackStatus={opportunityRadar.feedbackStatus}
            feedbackError={opportunityRadar.feedbackError}
            watchlistMutationPending={watchlist.mutationLoading}
            onRefresh={() => { void opportunityRadar.refresh(); void trendRadar.refresh() }}
            onOpenDetail={(id) => void opportunityRadar.openDetail(id)}
            onOpenTrendDetail={(id) => void trendRadar.openDetail(id)}
            onCloseDetail={() => { opportunityRadar.closeDetail(); trendRadar.closeDetail() }}
            onAddToWatchlist={addRadarTickerToWatchlist}
            onOpenFullAnalysis={(opportunityId, ticker, watched) => openOpportunityAnalysis(
              { watched, opportunityId, ticker },
              {
                add: addRadarTickerToWatchlist,
                navigate: (nextTicker) => {
                  setSelectedSymbol(normalizeMarketSymbol(nextTicker))
                  changeWorkspace('advanced')
                },
              },
            )}
            onFeedback={opportunityRadar.submitFeedback}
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
        {mode !== 'quick' && <WatchlistBar
          items={watchlist.data?.items ?? []}
          selectedSymbol={selectedSymbol}
          loading={watchlist.loading}
          error={watchlist.listError}
          onSelect={setSelectedSymbol}
          onOpenManager={() => setWatchlistOpen(true)}
        />}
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
          <>
            <MarketPulse metrics={pulseMetrics} />
            <section className="asset-grid" aria-label="标的摘要">
              {assets.map((asset) => (
                <AssetSummary key={asset.id} asset={asset} selected={asset.id === selectedAsset} onSelect={(assetId) => setSelectedSymbol(normalizeMarketSymbol(assetId))} />
              ))}
            </section>
            <section className="primary-workspace">
              <PriceChart
                asset={activeAsset}
                range={range}
                onRangeChange={setRange}
                points={dashboard.data.charts[selectedAsset][range]}
                signals={dashboard.data.chartSignals?.[selectedAsset] ?? []}
                comparison={dashboard.data.contributionComparison?.[selectedAsset]}
              />
              <DecisionPanel
                asset={activeAsset}
                liveCopy={dashboard.data?.quickViews[selectedAsset]}
                leverageCards={dashboard.data?.leverageRisk[selectedAsset]}
              />
            </section>
            <EvidenceRelationship asset={activeAsset} details={details} />
            <SectorMatrix assets={assets} selectedAsset={selectedAsset} selectedSector={selectedSector} onSelect={selectMatrixCell} />
            <SectorDetail asset={selectedAsset} sector={selectedSector} details={details} />
            <SignalTimeline entries={dashboard.data?.signalLog} />
          </>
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

export function resolveAvailableWorkspace(workspace: AppWorkspace, opportunityRadarEnabled: boolean): AppWorkspace {
  return workspace === 'radar' && !opportunityRadarEnabled ? 'quick' : workspace
}

export function shouldRequestDashboardForWorkspace(workspace: AppWorkspace): boolean {
  return workspace !== 'wheel' && workspace !== 'radar'
}
