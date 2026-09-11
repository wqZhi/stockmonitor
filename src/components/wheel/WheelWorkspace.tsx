import { useEffect, useMemo, useState } from 'react'

import type {
  RecordWheelLegEventRequest,
  RecordWheelLegObservationRequest,
  WheelLegObservation,
  WheelLegInput,
  WheelWorkspaceData as ApiWheelWorkspaceData,
} from '../../api/wheel.ts'
import { evaluateWheelLeg, type WheelEvaluation } from '../../features/wheel/domain.ts'
import {
  WHEEL_GUIDED_STEPS,
  buildCandidateView,
  buildWheelLearningSummary,
  createWheelExperienceState,
  setWheelExperienceMode,
  type WheelExperienceMode,
  type WheelGuidedStepId,
} from '../../features/wheel/guided.ts'
import { normalizeMarketSymbol } from '../../types.ts'
import type { WheelMarketAccount, WheelMarketOptions, WheelMarketStatus, WheelOptionCandidate } from '../../api/wheelMarket.ts'
import { WheelGuidedFlow } from './WheelGuidedFlow.tsx'
import { WheelObservationForm } from './WheelObservationForm.tsx'
import { WheelObservationSummary } from './WheelObservationSummary.tsx'
import { WheelObservationTimeline } from './WheelObservationTimeline.tsx'

export type WheelWorkspaceData = ApiWheelWorkspaceData

export type WheelOptionContractSnapshot = WheelOptionCandidate
export type WheelOptionSnapshot = WheelMarketOptions

interface WheelWorkspaceProps {
  readonly symbol: string
  readonly data: WheelWorkspaceData
  readonly loading: boolean
  readonly submitting?: boolean
  readonly error?: string
  readonly status?: string
  readonly marketStatus?: WheelMarketStatus
  readonly account?: WheelMarketAccount
  readonly options?: WheelOptionSnapshot
  readonly marketLoading?: boolean
  readonly marketError?: string
  readonly initialExperienceMode?: WheelExperienceMode
  readonly onLoadOptions?: () => void | Promise<void>
  readonly onStrategyChange?: (strategy: WheelLegInput['strategy']) => void
  readonly onRefresh: () => void | Promise<void>
  readonly onSymbolChange?: (symbol: string) => void
  readonly onCreateLeg: (input: WheelLegInput, cycleId?: string) => void | Promise<unknown>
  readonly onRecordEvent: (legId: string, request: Omit<RecordWheelLegEventRequest, 'requestId'>) => void | Promise<unknown>
  readonly observationsByLegId?: Readonly<Record<string, readonly WheelLegObservation[]>>
  readonly observationLoadingByLegId?: Readonly<Record<string, boolean>>
  readonly observationSubmittingByLegId?: Readonly<Record<string, boolean>>
  readonly observationErrorByLegId?: Readonly<Record<string, string | undefined>>
  readonly onRecordObservation?: (legId: string, request: Omit<RecordWheelLegObservationRequest, 'requestId'>) => void | Promise<unknown>
}

interface WheelDraft {
  symbol: string; strategy: WheelLegInput['strategy']; contracts: string; underlyingPrice: string; strikePrice: string
  optionPrice: string; bid: string; ask: string; limitPrice: string; fees: string; dte: string; delta: string
  iv: string; ivPercentile: string; marketDataAt: string; eventCheck: WheelLegInput['eventCheck']; coverage: boolean
  assignmentPlan: boolean; standardContract: boolean; sharesHeld: string; shareCost: string
}

const DEFAULT_DRAFT = (symbol: string): WheelDraft => ({
  symbol, strategy: 'CASH_SECURED_PUT', contracts: '1', underlyingPrice: '', strikePrice: '', optionPrice: '', bid: '', ask: '',
  limitPrice: '', fees: '0', dte: '35', delta: '', iv: '', ivPercentile: '',
  marketDataAt: '', eventCheck: 'PENDING', coverage: false, assignmentPlan: false, standardContract: false,
  sharesHeld: '', shareCost: '',
})

export function WheelWorkspace({ symbol, data, loading, submitting = false, error, status, marketStatus, account, options, marketLoading = false, marketError, initialExperienceMode = 'GUIDED', onLoadOptions, onStrategyChange, onRefresh, onSymbolChange, onCreateLeg, onRecordEvent, observationsByLegId = {}, observationLoadingByLegId = {}, observationSubmittingByLegId = {}, observationErrorByLegId = {}, onRecordObservation }: WheelWorkspaceProps) {
  const [draft, setDraft] = useState<WheelDraft>(() => DEFAULT_DRAFT(symbol))
  const [activeTab, setActiveTab] = useState<'new' | 'active' | 'history'>('new')
  const [experience, setExperience] = useState(() => setWheelExperienceMode(createWheelExperienceState(), initialExperienceMode))
  const [guidedStep, setGuidedStep] = useState<WheelGuidedStepId>('CHOOSE_STRATEGY')

  useEffect(() => {
    setDraft((current) => ({ ...current, symbol }))
  }, [symbol])

  const input = useMemo(() => draftToInput(draft, account), [draft, account])
  const evaluation = useMemo<WheelEvaluation>(() => evaluateWheelLeg(input), [input])
  const submitDisabled = submitting || evaluation.status === 'BLOCKED'
  const blockingChecks = evaluation.checks.filter((check) => check.severity === 'BLOCK').length
  const reviewChecks = evaluation.checks.filter((check) => check.severity === 'WARN' || check.severity === 'UNKNOWN').length
  const checksToHandle = blockingChecks > 0 ? blockingChecks : reviewChecks
  const activeLegs = data.legs.filter((leg) => leg.status === 'OPEN' || leg.status === 'DRAFT')
  const historyLegs = data.legs.filter((leg) => !activeLegs.includes(leg))
  const currentOptions = options?.symbol === safeNormalizedSymbol(draft.symbol) ? options : undefined
  const candidateView = useMemo(
    () => buildCandidateView(currentOptions?.contracts ?? [], draft.strategy, experience.selectedOptionSymbol),
    [currentOptions, draft.strategy, experience.selectedOptionSymbol],
  )
  const selectedContract = useMemo(
    () => currentOptions?.contracts.find((contract) => contract.optionSymbol === candidateView.selectedOptionSymbol),
    [candidateView.selectedOptionSymbol, currentOptions],
  )
  const learningSummary = useMemo(
    () => buildWheelLearningSummary(input, evaluation, account?.optionsBuyingPowerCents),
    [account?.optionsBuyingPowerCents, evaluation, input],
  )

  useEffect(() => {
    if (!marketLoading && experience.selectedOptionSymbol && !candidateView.selectedOptionSymbol) {
      setExperience((current) => ({ ...current, selectedOptionSymbol: undefined }))
    }
  }, [candidateView.selectedOptionSymbol, experience.selectedOptionSymbol, marketLoading])

  const update = <K extends keyof WheelDraft>(key: K, value: WheelDraft[K]) => setDraft((current) => ({ ...current, [key]: value }))
  const saveInput = async () => {
    if (submitDisabled) return
    try { onSymbolChange?.(normalizeMarketSymbol(input.symbol)) } catch { /* server will return a structured validation error */ }
    const inputSymbol = safeNormalizedSymbol(input.symbol)
    const existingShareCycle = input.strategy === 'COVERED_CALL'
      ? data.cycles
        .filter((cycle) => cycle.symbol === inputSymbol && cycle.status === 'SHARES_HELD')
        .reduce<(typeof data.cycles)[number] | undefined>((latest, cycle) => !latest || cycle.createdAt > latest.createdAt ? cycle : latest, undefined)
      : undefined
    await onCreateLeg(input, existingShareCycle?.id)
    setDraft(DEFAULT_DRAFT(draft.symbol))
    setExperience((current) => ({ ...current, selectedOptionSymbol: undefined }))
    setGuidedStep('CHOOSE_STRATEGY')
    setActiveTab('active')
  }
  const submit = async (event: React.FormEvent<HTMLFormElement>) => {
    event.preventDefault()
    await saveInput()
  }

  const selectStrategy = (strategy: WheelDraft['strategy']) => {
    onStrategyChange?.(strategy)
    const draftSymbol = safeNormalizedSymbol(draft.symbol)
    const assignedPut = strategy === 'COVERED_CALL'
      ? data.legs
        .filter((leg) => leg.symbol === draftSymbol && leg.strategy === 'CASH_SECURED_PUT' && leg.status === 'ASSIGNED')
        .reduce<(typeof data.legs)[number] | undefined>((latest, leg) => !latest || leg.openedAt > latest.openedAt ? leg : latest, undefined)
      : undefined
    setDraft((current) => ({
      ...current,
      strategy,
      ...(assignedPut ? {
        sharesHeld: String(assignedPut.contracts * 100),
        shareCost: (effectiveAssignedShareCostCents(assignedPut) / 100).toFixed(2),
      } : {}),
    }))
    setExperience((current) => ({ ...current, selectedOptionSymbol: undefined }))
  }

  const selectContract = (contract: WheelOptionContractSnapshot) => {
    const midpointCents = Math.max(0, Math.round((contract.bidCents + contract.askCents) / 2))
    const optionPriceCents = midpointCents || contract.bidCents || contract.askCents
    const equityPosition = account?.positions.find((position) => position.assetClass === 'us_equity' && position.symbol === safeNormalizedSymbol(draft.symbol))
    setDraft((current) => ({
      ...current,
      underlyingPrice: centsAsDollars(currentOptions?.underlyingPriceCents ?? 0),
      strikePrice: centsAsDollars(contract.strikePriceCents),
      optionPrice: centsAsDollars(optionPriceCents),
      bid: centsAsDollars(contract.bidCents),
      ask: centsAsDollars(contract.askCents),
      limitPrice: centsAsDollars(optionPriceCents),
      dte: String(contract.dte),
      delta: (contract.deltaBps / 100).toFixed(1),
      iv: (contract.ivBps / 100).toFixed(1),
      marketDataAt: toDatetimeLocal(contract.quoteAt || currentOptions?.marketDataAt),
      standardContract: contract.size === 100,
      coverage: current.strategy === 'CASH_SECURED_PUT'
        ? Boolean(account && account.optionsBuyingPowerCents >= contract.strikePriceCents * contract.size * numberOrZero(current.contracts))
        : Boolean(equityPosition && equityPosition.qty >= contract.size * numberOrZero(current.contracts)),
      ...(current.strategy === 'COVERED_CALL' && equityPosition ? {
        sharesHeld: String(Math.trunc(equityPosition.qty)),
        shareCost: centsAsDollars(equityPosition.averageEntryPriceCents),
      } : {}),
    }))
    setExperience((current) => ({ ...current, selectedOptionSymbol: contract.optionSymbol }))
  }

  const guidedStepIndex = WHEEL_GUIDED_STEPS.findIndex((step) => step.id === guidedStep)
  const guidedCanContinue = guidedStep === 'CHOOSE_STRATEGY'
    ? true
    : guidedStep === 'CHOOSE_SYMBOL'
      ? isValidSymbol(draft.symbol)
      : guidedStep === 'CHOOSE_CONTRACT'
        ? Boolean(selectedContract)
        : guidedStep === 'UNDERSTAND_TRADE'
          ? evaluation.calculation !== null && learningSummary.capital.sufficient !== false
          : evaluation.calculation !== null && evaluation.status !== 'BLOCKED'
  const goToNextGuidedStep = () => {
    if (!guidedCanContinue) return
    if (guidedStep === 'CHOOSE_SYMBOL') {
      try { onSymbolChange?.(normalizeMarketSymbol(draft.symbol)) } catch { return }
    }
    const next = WHEEL_GUIDED_STEPS[guidedStepIndex + 1]
    if (next) setGuidedStep(next.id)
  }
  const goToPreviousGuidedStep = () => {
    const previous = WHEEL_GUIDED_STEPS[guidedStepIndex - 1]
    if (previous) setGuidedStep(previous.id)
  }
  const setMode = (mode: WheelExperienceMode) => setExperience((current) => setWheelExperienceMode(current, mode))

  return (
    <section className="wheel-workspace" aria-labelledby="wheel-title">
      <header className="wheel-header">
        <div>
          <span className="paper-badge">本地模拟账本 · Alpaca 只读行情</span>
          <h1 id="wheel-title">Wheel 学习工具</h1>
          <p>跟着引导完成 CSP / Covered Call 练习；保存只发生在本地，不会向 Alpaca 提交订单。</p>
        </div>
        <div className="wheel-header-actions">
          <span className="wheel-source-note">{currentOptions ? `只读行情：${currentOptions.feed} · ${formatMarketTime(currentOptions.marketDataAt)}` : '尚未获取当前标的行情；仍可使用本地模拟'}</span>
          <button type="button" className="secondary-button" onClick={() => void onRefresh()} disabled={loading}>{loading ? '读取中…' : '刷新记录'}</button>
        </div>
      </header>
      {error && <div className="wheel-error" role="alert"><span>{error}</span><button type="button" onClick={() => void onRefresh()}>重试</button></div>}
      {status && <div className="wheel-status" role="status" aria-live="polite">{status}</div>}
      <nav className="wheel-experience-switch" aria-label="Wheel 操作模式">
        <button type="button" className={experience.mode === 'GUIDED' ? 'is-active' : ''} aria-pressed={experience.mode === 'GUIDED'} onClick={() => setMode('GUIDED')}>引导学习</button>
        <button type="button" className={experience.mode === 'QUICK' ? 'is-active' : ''} aria-pressed={experience.mode === 'QUICK'} onClick={() => setMode('QUICK')}>快速操作</button>
      </nav>
      <nav className="wheel-tabs" aria-label="Wheel 工具页面">
        <button type="button" className={activeTab === 'new' ? 'is-active' : ''} aria-pressed={activeTab === 'new'} onClick={() => setActiveTab('new')}>新建检查</button>
        <button type="button" className={activeTab === 'active' ? 'is-active' : ''} aria-pressed={activeTab === 'active'} onClick={() => setActiveTab('active')}>进行中 <span>{activeLegs.length}</span></button>
        <button type="button" className={activeTab === 'history' ? 'is-active' : ''} aria-pressed={activeTab === 'history'} onClick={() => setActiveTab('history')}>历史复盘 <span>{historyLegs.length}</span></button>
      </nav>
      {activeTab === 'new' && experience.mode === 'GUIDED' ? (
        <WheelGuidedFlow
          step={guidedStep}
          symbol={draft.symbol}
          strategy={draft.strategy}
          candidateView={candidateView}
          learningSummary={learningSummary}
          selectedContract={selectedContract}
          loading={marketLoading}
          error={marketError}
          canContinue={guidedCanContinue}
          submitting={submitting}
          onSymbolChange={(value) => update('symbol', value)}
          onStrategyChange={selectStrategy}
          onSelectContract={selectContract}
          onBack={goToPreviousGuidedStep}
          onNext={goToNextGuidedStep}
          onSave={saveInput}
          onLoadOptions={onLoadOptions ?? (() => undefined)}
          onSwitchQuick={() => setMode('QUICK')}
        />
      ) : activeTab === 'new' ? (
        <div className="wheel-grid">
          <form className="wheel-form" onSubmit={submit}>
            <div className="wheel-section-heading"><div><h2>模拟开仓</h2><p>先填写 6 项核心信息；行情与风险资料可在下方展开补充。</p></div><div className="wheel-section-tools"><span>{currentOptions ? `${currentOptions.feed} · ${candidateView.countLabel}` : `规则 ${evaluation.ruleVersion}`}</span>{onLoadOptions && <button type="button" className="secondary-button" onClick={() => void onLoadOptions()} disabled={marketLoading}>{marketLoading ? '获取中…' : '自动获取行情'}</button>}</div></div>
            <section className="wheel-market-panel" aria-label="Alpaca 只读行情">
              <div className="wheel-market-summary">
                <strong>Alpaca 只读</strong>
                <span>{marketStatus?.configured ? `已连接 · ${marketStatus.marketDataFeed}` : '未配置 · 手动模式需在高级信息补充标的现价'}</span>
                {account && <span>模拟账户购买力 {formatMoney(account.optionsBuyingPowerCents)}</span>}
              </div>
              {marketError && <p className="wheel-market-error">{marketError}；不影响手动记录。</p>}
              {candidateView.visible.length > 0 && <div className="wheel-option-list" aria-label="符合练习筛选条件的候选期权合约">
                {candidateView.visible.map((contract) => <button type="button" key={contract.optionSymbol} className={contract.optionSymbol === candidateView.selectedOptionSymbol ? 'is-selected' : ''} aria-pressed={contract.optionSymbol === candidateView.selectedOptionSymbol} onClick={() => selectContract(contract)}>
                  <strong>{contract.expirationDate} · ${formatCents(contract.strikePriceCents)}</strong>
                  <span>{contract.dte} DTE · Δ {(contract.deltaBps / 100).toFixed(1)}% · Bid/Ask ${formatCents(contract.bidCents)}/${formatCents(contract.askCents)}</span>
                </button>)}
              </div>}
              {currentOptions && candidateView.totalEligible === 0 && <p>{candidateView.staleCount > 0 ? candidateView.countLabel : '当前没有同时满足 30–45 DTE、|Delta| 15%–25% 的练习候选，可使用手动模式。'}</p>}
            </section>
            <div className="wheel-field-grid wheel-core-fields">
              <label htmlFor="wheel-symbol">标的代码<input id="wheel-symbol" value={draft.symbol} onChange={(event) => update('symbol', event.target.value.toUpperCase())} onBlur={() => { try { onSymbolChange?.(normalizeMarketSymbol(draft.symbol)) } catch { /* keep the draft editable until a valid code is entered */ } }} maxLength={10} /></label>
              <label htmlFor="wheel-strategy">策略<select id="wheel-strategy" value={draft.strategy} onChange={(event) => selectStrategy(event.target.value as WheelDraft['strategy'])}><option value="CASH_SECURED_PUT">Cash-Secured Put（CSP）</option><option value="COVERED_CALL">Covered Call（CC）</option></select></label>
              <NumberField id="wheel-dte" label="到期 / DTE（天）" value={draft.dte} onChange={(value) => update('dte', value)} />
              <NumberField id="wheel-strike" label="行权价（美元）" value={dollarsFromCents(draft.strikePrice)} onChange={(value) => update('strikePrice', centsFromDollars(value))} step="0.01" />
              <NumberField id="wheel-option" label="权利金 / 限价（美元/股）" value={dollarsFromCents(draft.optionPrice)} onChange={(value) => setDraft((current) => ({ ...current, optionPrice: centsFromDollars(value), limitPrice: centsFromDollars(value) }))} step="0.01" />
              <NumberField id="wheel-contracts" label="合约数量" value={draft.contracts} onChange={(value) => update('contracts', value)} />
            </div>
            <details className="wheel-advanced">
              <summary><span>高级信息与风险确认</span><small>手动模式需补标的现价；其余为行情、波动率和费用</small></summary>
              <div className="wheel-field-grid wheel-advanced-fields">
                <NumberField id="wheel-underlying" label="标的现价（美元）" value={dollarsFromCents(draft.underlyingPrice)} onChange={(value) => update('underlyingPrice', centsFromDollars(value))} step="0.01" />
                <NumberField id="wheel-bid" label="Bid（美元）" value={dollarsFromCents(draft.bid)} onChange={(value) => update('bid', centsFromDollars(value))} step="0.01" />
                <NumberField id="wheel-ask" label="Ask（美元）" value={dollarsFromCents(draft.ask)} onChange={(value) => update('ask', centsFromDollars(value))} step="0.01" />
                <NumberField id="wheel-fees" label="费用（美元）" value={dollarsFromCents(draft.fees)} onChange={(value) => update('fees', centsFromDollars(value))} step="0.01" />
                <NumberField id="wheel-delta" label="Delta（%）" value={draft.delta} onChange={(value) => update('delta', value)} step="0.1" min="-100" />
                <NumberField id="wheel-iv" label="IV（%）" value={draft.iv} onChange={(value) => update('iv', value)} step="0.1" />
                <NumberField id="wheel-iv-percentile" label="IV 分位（%）" value={draft.ivPercentile} onChange={(value) => update('ivPercentile', value)} step="0.1" />
                <label htmlFor="wheel-market-time">行情时间<input id="wheel-market-time" type="datetime-local" value={draft.marketDataAt} onChange={(event) => update('marketDataAt', event.target.value)} /></label>
              </div>
              {draft.strategy === 'COVERED_CALL' && <div className="wheel-field-grid wheel-cc-fields"><NumberField id="wheel-shares" label="持有股数" value={draft.sharesHeld} onChange={(value) => update('sharesHeld', value)} /><NumberField id="wheel-share-cost" label="持仓成本（美元/股）" value={dollarsFromCents(draft.shareCost)} onChange={(value) => update('shareCost', centsFromDollars(value))} step="0.01" /></div>}
              <label className="wheel-event-select" htmlFor="wheel-event-check">事件检查<select id="wheel-event-check" value={draft.eventCheck} onChange={(event) => update('eventCheck', event.target.value as WheelDraft['eventCheck'])}><option value="PENDING">尚未完成</option><option value="CLEAR">未发现事件</option><option value="PRESENT">存在事件，需复核</option><option value="NOT_APPLICABLE">不适用</option></select></label>
            </details>
            <details className="wheel-evaluation" role="status" aria-live="polite">
              <summary><span><strong>{evaluation.status === 'READY' ? '可以保存' : evaluation.status === 'REVIEW' ? '检查完成，但需要复核' : '检查结果尚未完成'}</strong><small>{checksToHandle} 项需要处理 · 展开查看逐项检查</small></span><b aria-hidden="true">⌄</b></summary>
              <div className="wheel-evaluation-details">
                <span>{evaluation.status === 'BLOCKED' ? '请修正硬阻断条件后再保存。确认警告后保存。' : evaluation.status === 'REVIEW' ? '确认警告后保存。' : '记录会进入本地 Paper Mode 账本。'}</span>
                <ul>{evaluation.checks.map((check) => <li key={check.code} className={`wheel-check-${check.severity.toLowerCase()}`}><b>{check.label}</b><span>{check.detail}</span></li>)}</ul>
              </div>
            </details>
            <button type="submit" className="wheel-submit" disabled={submitDisabled}>{submitting ? '保存中…' : '保存开仓记录'}</button>
          </form>
          <WheelCalculationCard evaluation={evaluation} />
        </div>
      ) : <WheelRecords tab={activeTab} data={data} onRecordEvent={onRecordEvent} observationsByLegId={observationsByLegId} observationLoadingByLegId={observationLoadingByLegId} observationSubmittingByLegId={observationSubmittingByLegId} observationErrorByLegId={observationErrorByLegId} onRecordObservation={onRecordObservation} />}
      <WheelInlinePositions data={data} />
      <footer className="wheel-boundary">Wheel 工具仅用于研究与本地模拟；Alpaca 连接仅允许只读，不自动下单、不保证收益。使用前请核对合约乘数、流动性、事件风险、指派与被叫走规则。</footer>
    </section>
  )
}

function NumberField({ id, label, value, onChange, step = '1', min = '0' }: { id: string; label: string; value: string; onChange: (value: string) => void; step?: string; min?: string }) {
  return <label htmlFor={id}>{label}<input id={id} type="number" inputMode="decimal" step={step} min={min} value={value} onChange={(event) => onChange(event.target.value)} /></label>
}

function WheelCalculationCard({ evaluation }: { evaluation: WheelEvaluation }) {
  const calculation = evaluation.calculation
  return <aside className="wheel-calculation" aria-label="Wheel 计算结果"><div className="wheel-section-heading"><div><h2>收益与风险估算</h2><p>简单年化仅用于不同 DTE 的横向比较。</p></div></div>{calculation ? <dl className="wheel-metrics"><Metric label="净权利金" value={formatMoney(calculation.netPremiumCents)} /><Metric label="现金 / 持仓占用" value={formatMoney(calculation.collateralCents)} /><Metric label="盈亏平衡价" value={formatMoney(calculation.breakevenPriceCents)} /><Metric label="50% 止盈目标" value={formatMoney(calculation.profitTargetPriceCents)} /><Metric label="简单年化" value={calculation.simpleAnnualizedBps === null ? '未知' : `${(calculation.simpleAnnualizedBps / 100).toFixed(2)}%`} /><Metric label={calculation.strategy === 'COVERED_CALL' ? '行权时最大利润' : '理论最大损失'} value={calculation.strategy === 'COVERED_CALL' && calculation.maxProfitCents !== null ? formatMoney(calculation.maxProfitCents) : formatMoney(calculation.theoreticalMaxLossCents)} /></dl> : <div className="wheel-calculation-empty">填写完整价格与覆盖条件后显示计算结果。</div>}<p className="wheel-formula">公式：净权利金 = 权利金 × 100 × 合约数 − 费用；简单年化 = 净权利金收益率 × 365 ÷ DTE。</p></aside>
}

function Metric({ label, value }: { label: string; value: string }) { return <div><dt>{label}</dt><dd>{value}</dd></div> }

export function WheelRecords({ tab, data, onRecordEvent, observationsByLegId = {}, observationLoadingByLegId = {}, observationSubmittingByLegId = {}, observationErrorByLegId = {}, onRecordObservation }: {
  tab: 'active' | 'history'
  data: WheelWorkspaceData
  onRecordEvent: WheelWorkspaceProps['onRecordEvent']
  observationsByLegId?: Readonly<Record<string, readonly WheelLegObservation[]>>
  observationLoadingByLegId?: Readonly<Record<string, boolean>>
  observationSubmittingByLegId?: Readonly<Record<string, boolean>>
  observationErrorByLegId?: Readonly<Record<string, string | undefined>>
  onRecordObservation?: WheelWorkspaceProps['onRecordObservation']
}) {
  const records = tab === 'active' ? data.legs.filter((leg) => leg.status === 'OPEN' || leg.status === 'DRAFT') : data.legs.filter((leg) => leg.status !== 'OPEN' && leg.status !== 'DRAFT')
  if (records.length === 0) return <div className="wheel-empty-state"><strong>{tab === 'active' ? '当前没有进行中的持仓' : '还没有历史复盘记录'}</strong><span>完成一次检查并保存后，记录会出现在这里。</span></div>
  return <div className="wheel-record-list">{records.map((leg) => {
    const observations = observationsByLegId[leg.id] ?? []
    const latest = observations[0]
    return <article className="wheel-record" key={leg.id}><header><div><span className="eyebrow">{leg.strategy === 'CASH_SECURED_PUT' ? `${leg.symbol} CSP` : `${leg.symbol} Covered Call`}</span><h2>{leg.status}</h2></div><small>{leg.id}</small></header><dl><Metric label="行权价" value={formatMoney(leg.strikePriceCents)} /><Metric label="权利金" value={formatMoney(leg.optionPriceCents)} /><Metric label="合约" value={`${leg.contracts} 张`} /><Metric label="50% 止盈目标" value={leg.profitTargetPriceCents === undefined ? '未计算' : formatMoney(leg.profitTargetPriceCents)} />{leg.realizedNetPnlCents !== undefined && <Metric label="已实现净损益" value={formatMoney(leg.realizedNetPnlCents)} />}</dl>{leg.status === 'OPEN' && <><WheelRecordActions leg={leg} onRecordEvent={onRecordEvent} />{onRecordObservation && <div className="wheel-observation-panel"><WheelObservationForm legId={leg.id} defaultUnderlyingPriceCents={latest?.underlyingPriceCents} submitting={observationSubmittingByLegId[leg.id]} error={observationErrorByLegId[leg.id]} onSubmit={(request) => onRecordObservation(leg.id, request)} /><WheelObservationSummary observation={latest} />{observationLoadingByLegId[leg.id] ? <p className="wheel-observation-loading">正在读取本地观察…</p> : <WheelObservationTimeline observations={observations} />}</div>}</>}</article>
  })}</div>
}

function WheelRecordActions({ leg, onRecordEvent }: { leg: WheelWorkspaceData['legs'][number]; onRecordEvent: WheelWorkspaceProps['onRecordEvent'] }) {
  const [closePrice, setClosePrice] = useState('')
  const [fees, setFees] = useState('0')
  const close = async (event: React.FormEvent<HTMLFormElement>) => {
    event.preventDefault()
    await onRecordEvent(leg.id, {
      event: 'CLOSED',
      ...(closePrice.trim() ? { optionPriceCents: cents(closePrice) } : {}),
      ...(fees.trim() ? { feesCents: cents(fees) } : {}),
    })
  }
  const terminalEvent = leg.strategy === 'CASH_SECURED_PUT' ? 'ASSIGNED' as const : 'CALLED_AWAY' as const
  return <div className="wheel-record-actions"><form className="wheel-close-form" onSubmit={close}><label htmlFor={`wheel-close-price-${leg.id}`}>平仓价（美元）<input id={`wheel-close-price-${leg.id}`} type="number" min="0" step="0.01" value={closePrice} onChange={(event) => setClosePrice(event.target.value)} /></label><label htmlFor={`wheel-close-fees-${leg.id}`}>平仓费用<input id={`wheel-close-fees-${leg.id}`} type="number" min="0" step="0.01" value={fees} onChange={(event) => setFees(event.target.value)} /></label><button type="submit">记录平仓</button></form><button type="button" onClick={() => void onRecordEvent(leg.id, { event: 'EXPIRED' })}>记录到期作废</button><button type="button" onClick={() => void onRecordEvent(leg.id, { event: terminalEvent })}>{leg.strategy === 'CASH_SECURED_PUT' ? '记录被指派' : '记录被叫走'}</button></div>
}

function WheelInlinePositions({ data }: { data: WheelWorkspaceData }) {
  if (data.cycles.length === 0 && data.legs.length === 0) return null
  return <section className="wheel-inline-positions" aria-label="当前周期摘要"><h2>周期摘要</h2>{data.cycles.slice(0, 5).map((cycle) => <div key={cycle.id}><span>{cycle.symbol} · {cycle.status}</span><small>{cycle.id}</small></div>)}{data.legs.slice(0, 5).map((leg) => <div key={leg.id}><span>{leg.symbol} {leg.strategy === 'CASH_SECURED_PUT' ? 'CSP' : 'Covered Call'} · {leg.status}</span><small>{leg.id} · 50% 止盈目标 {leg.profitTargetPriceCents === undefined ? '未计算' : formatMoney(leg.profitTargetPriceCents)}</small></div>)}</section>
}

function draftToInput(draft: WheelDraft, account?: WheelMarketAccount): WheelLegInput {
  const contracts = numberOrZero(draft.contracts)
  const strikePriceCents = cents(draft.strikePrice)
  const accountCoverage = draft.strategy === 'CASH_SECURED_PUT' && account
    ? account.optionsBuyingPowerCents >= strikePriceCents * contracts * 100
    : draft.coverage
  return {
    strategy: draft.strategy, symbol: draft.symbol || 'QQQ', contracts, underlyingPriceCents: cents(draft.underlyingPrice),
    strikePriceCents, optionPriceCents: cents(draft.optionPrice), bidCents: cents(draft.bid), askCents: cents(draft.ask),
    limitPriceCents: cents(draft.limitPrice), feesCents: cents(draft.fees), dte: numberOrZero(draft.dte), deltaBps: percentBps(draft.delta), ivBps: percentBps(draft.iv),
    ivPercentileBps: percentBps(draft.ivPercentile), ...(draft.marketDataAt ? { marketDataAt: new Date(draft.marketDataAt).toISOString() } : {}), eventCheck: draft.eventCheck,
    coverageConfirmed: accountCoverage, assignmentPlanConfirmed: draft.assignmentPlan, standardContractConfirmed: draft.standardContract,
    ...(draft.sharesHeld ? { sharesHeld: numberOrZero(draft.sharesHeld) } : {}), ...(draft.shareCost ? { shareCostCents: cents(draft.shareCost) } : {}),
  }
}

function effectiveAssignedShareCostCents(leg: WheelWorkspaceData['legs'][number]): number {
  const shares = leg.contracts * 100
  const netPremiumCents = leg.optionPriceCents * shares - (leg.feesCents ?? 0)
  return leg.strikePriceCents - Math.floor(netPremiumCents / shares)
}

function numberOrZero(value: string): number { const parsed = Number(value); return Number.isFinite(parsed) ? Math.trunc(parsed) : 0 }
function percentBps(value: string): number { const parsed = Number(value); return Number.isFinite(parsed) ? Math.round(parsed * 100) : 0 }
function cents(value: string): number { const parsed = Number(value); return Number.isFinite(parsed) ? Math.round(parsed * 100) : 0 }
function centsFromDollars(value: string): string { return value }
function dollarsFromCents(value: string): string { return value }
function formatMoney(value: number): string { return `$${(value / 100).toFixed(2)}` }
function formatCents(value: number): string { return (value / 100).toFixed(2) }
function centsAsDollars(value: number): string { return Number.isSafeInteger(value) ? (value / 100).toFixed(2) : '' }
function toDatetimeLocal(value: string | undefined): string {
  if (!value) return ''
  const date = new Date(value)
  if (Number.isNaN(date.getTime())) return ''
  const part = (number: number) => String(number).padStart(2, '0')
  return `${date.getFullYear()}-${part(date.getMonth() + 1)}-${part(date.getDate())}T${part(date.getHours())}:${part(date.getMinutes())}`
}
function safeNormalizedSymbol(value: string): string { try { return normalizeMarketSymbol(value) } catch { return value.trim().toUpperCase() } }
function isValidSymbol(value: string): boolean { try { normalizeMarketSymbol(value); return true } catch { return false } }
function formatMarketTime(value: string): string { const date = new Date(value); return Number.isNaN(date.getTime()) ? '时间未知' : date.toLocaleString('zh-CN') }
