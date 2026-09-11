import type { WheelStrategy } from '../../api/wheel.ts'
import type { WheelOptionCandidate } from '../../api/wheelMarket.ts'
import {
  WHEEL_GUIDED_STEPS,
  type CandidateView,
  type LearningSummary,
  type WheelGuidedStepId,
} from '../../features/wheel/guided.ts'

export interface WheelGuidedFlowProps {
  readonly step: WheelGuidedStepId
  readonly symbol: string
  readonly strategy: WheelStrategy
  readonly candidateView: CandidateView
  readonly learningSummary: LearningSummary
  readonly selectedContract?: WheelOptionCandidate
  readonly loading: boolean
  readonly error?: string
  readonly canContinue: boolean
  readonly submitting: boolean
  readonly onSymbolChange: (symbol: string) => void
  readonly onStrategyChange: (strategy: WheelStrategy) => void
  readonly onSelectContract: (contract: WheelOptionCandidate) => void
  readonly onBack: () => void
  readonly onNext: () => void
  readonly onSave: () => void | Promise<void>
  readonly onLoadOptions: () => void | Promise<void>
  readonly onSwitchQuick: () => void
}

export function WheelGuidedFlow({
  step,
  symbol,
  strategy,
  candidateView,
  learningSummary,
  selectedContract,
  loading,
  error,
  canContinue,
  submitting,
  onSymbolChange,
  onStrategyChange,
  onSelectContract,
  onBack,
  onNext,
  onSave,
  onLoadOptions,
  onSwitchQuick,
}: WheelGuidedFlowProps) {
  const currentIndex = Math.max(0, WHEEL_GUIDED_STEPS.findIndex((item) => item.id === step))
  const currentStep = WHEEL_GUIDED_STEPS[currentIndex]
  const isFirst = currentIndex === 0
  const isLast = currentIndex === WHEEL_GUIDED_STEPS.length - 1

  return (
    <section className="wheel-guided" aria-labelledby="wheel-guided-title">
      <header className="wheel-guided-header">
        <div>
          <p className="wheel-guided-kicker">新手引导</p>
          <h2 id="wheel-guided-title">跟着步骤完成一次 Wheel 练习</h2>
          <p>每次只处理一个决定。这里保存的是本地模拟记录，不是券商订单。</p>
        </div>
        <button type="button" className="secondary-button" onClick={onSwitchQuick}>切换到快速操作</button>
      </header>

      <ol className="wheel-guided-progress" aria-label="Wheel 新手引导进度">
        {WHEEL_GUIDED_STEPS.map((item) => (
          <li
            key={item.id}
            data-wheel-step={item.id}
            className={item.id === step ? 'is-current' : item.number < currentStep.number ? 'is-complete' : ''}
            aria-current={item.id === step ? 'step' : undefined}
          >
            <span aria-hidden="true">{item.number}</span>
            <b>{item.title}</b>
          </li>
        ))}
      </ol>

      {error ? <div className="wheel-guided-error" role="alert">{error}</div> : null}

      <article className="wheel-guided-lesson" aria-labelledby="wheel-guided-step-title">
        <p className="wheel-guided-step-count">第 {currentStep.number} 步，共 {WHEEL_GUIDED_STEPS.length} 步</p>
        <h3 id="wheel-guided-step-title">{currentStep.title}</h3>
        <GuidedLesson
          step={step}
          symbol={symbol}
          strategy={strategy}
          candidateView={candidateView}
          learningSummary={learningSummary}
          selectedContract={selectedContract}
          loading={loading}
          onSymbolChange={onSymbolChange}
          onStrategyChange={onStrategyChange}
          onSelectContract={onSelectContract}
          onLoadOptions={onLoadOptions}
        />
      </article>

      <footer className="wheel-guided-actions">
        <button type="button" className="secondary-button" onClick={onBack} disabled={isFirst || submitting}>上一步</button>
        {isLast ? (
          <button type="button" className="wheel-submit" onClick={() => void onSave()} disabled={!canContinue || submitting}>
            {submitting ? '保存中…' : '保存到本地模拟账本'}
          </button>
        ) : (
          <button type="button" className="wheel-submit" onClick={onNext} disabled={!canContinue || loading}>下一步</button>
        )}
      </footer>
    </section>
  )
}

interface GuidedLessonProps {
  readonly step: WheelGuidedStepId
  readonly symbol: string
  readonly strategy: WheelStrategy
  readonly candidateView: CandidateView
  readonly learningSummary: LearningSummary
  readonly selectedContract?: WheelOptionCandidate
  readonly loading: boolean
  readonly onSymbolChange: (symbol: string) => void
  readonly onStrategyChange: (strategy: WheelStrategy) => void
  readonly onSelectContract: (contract: WheelOptionCandidate) => void
  readonly onLoadOptions: () => void | Promise<void>
}

function GuidedLesson(props: GuidedLessonProps) {
  switch (props.step) {
    case 'CHOOSE_STRATEGY': return <StrategyLesson strategy={props.strategy} onChange={props.onStrategyChange} />
    case 'CHOOSE_SYMBOL': return <SymbolLesson symbol={props.symbol} onChange={props.onSymbolChange} />
    case 'CHOOSE_CONTRACT': return <ContractLesson {...props} />
    case 'UNDERSTAND_TRADE': return <CapitalLesson summary={props.learningSummary} contract={props.selectedContract} />
    case 'SIMULATE': return <ScenarioLesson summary={props.learningSummary} />
    case 'REVIEW': return <ReviewLesson strategy={props.strategy} symbol={props.symbol} summary={props.learningSummary} contract={props.selectedContract} />
  }
}

function StrategyLesson({ strategy, onChange }: { readonly strategy: WheelStrategy; readonly onChange: (strategy: WheelStrategy) => void }) {
  return <div className="wheel-guided-choices">
    <p>先决定你现在处在哪个阶段。两种做法承担的责任不同。</p>
    <button type="button" aria-pressed={strategy === 'CASH_SECURED_PUT'} className={strategy === 'CASH_SECURED_PUT' ? 'is-selected' : ''} onClick={() => onChange('CASH_SECURED_PUT')}>
      <strong>现金担保 Put（CSP）</strong>
      <span>先留好买入 100 股的现金；如果被指派，你要按行权价接下股票。</span>
    </button>
    <button type="button" aria-pressed={strategy === 'COVERED_CALL'} className={strategy === 'COVERED_CALL' ? 'is-selected' : ''} onClick={() => onChange('COVERED_CALL')}>
      <strong>Covered Call（CC）</strong>
      <span>先有 100 股股票，再卖出一张 Call；如果被叫走，你要按行权价卖出股票。</span>
    </button>
  </div>
}

function SymbolLesson({ symbol, onChange }: { readonly symbol: string; readonly onChange: (symbol: string) => void }) {
  return <div className="wheel-guided-symbol">
    <p>一张标准美股期权通常对应 100 股。先问自己：如果价格下跌，我是否仍愿意持有这家公司或 ETF？</p>
    <label htmlFor="wheel-guided-symbol">输入标的代码
      <input id="wheel-guided-symbol" value={symbol} maxLength={10} autoComplete="off" onChange={(event) => onChange(event.target.value.toUpperCase())} />
    </label>
    <aside>不要只因为权利金看起来高就选择标的。你需要能接受接下并持有 100 股。</aside>
  </div>
}

function ContractLesson({ candidateView, loading, onLoadOptions, onSelectContract }: GuidedLessonProps) {
  return <div className="wheel-guided-contracts">
    <div className="wheel-guided-contract-heading">
      <div><p>这里把到期时间和 Delta 落在练习范围内的合约列出来。</p><strong>{candidateView.countLabel}</strong></div>
      <button type="button" className="secondary-button" onClick={() => void onLoadOptions()} disabled={loading}>{loading ? '获取中…' : '重新获取行情'}</button>
    </div>
    {candidateView.visible.length > 0 ? <div className="wheel-guided-candidate-list" aria-label="可选择的期权合约">
      {candidateView.visible.slice(0, 24).map((candidate) => {
        const selected = candidate.optionSymbol === candidateView.selectedOptionSymbol
        return <button
          type="button"
          key={candidate.optionSymbol}
          className={`wheel-guided-candidate${selected ? ' is-selected' : ''}`}
          aria-pressed={selected}
          onClick={() => onSelectContract(candidate)}
        >
          <strong>{candidate.expirationDate} · {formatMoney(candidate.strikePriceCents)} 行权价</strong>
          <span>{candidate.dte} 天到期 · Delta {(candidate.deltaBps / 100).toFixed(1)}% · Bid/Ask {formatMoney(candidate.bidCents)}/{formatMoney(candidate.askCents)}</span>
          <small>行情时间 {formatQuoteTime(candidate.quoteAt)}</small>
        </button>
      })}
    </div> : <p className="wheel-guided-empty">还没有候选合约。确认标的和策略后获取行情，也可以稍后切换到快速操作手动填写。</p>}
  </div>
}

function CapitalLesson({ summary, contract }: { readonly summary: LearningSummary; readonly contract?: WheelOptionCandidate }) {
  return <div className="wheel-guided-capital">
    <p>先看最坏情况下需要承担多少股票，再看权利金。资金占用不是亏损上限的替代品。</p>
    <div className="wheel-guided-capital-card" role="status">
      <strong>{summary.capital.label}</strong>
      {contract ? <span>当前合约：{contract.dte} 天到期，{formatMoney(contract.strikePriceCents)} 行权价，每张按 {contract.size} 股计算。</span> : <span>选择合约后，这里会显示对应的金额。</span>}
      {summary.capital.sufficient === false ? <b>账户购买力不足，请减少合约数量或换一个行权价。</b> : null}
    </div>
  </div>
}

function ScenarioLesson({ summary }: { readonly summary: LearningSummary }) {
  return <div className="wheel-guided-scenarios">
    <p>开仓前，把三种可能发生的事情都读一遍。每天检查是否触发原先写下的条件。</p>
    <div className="wheel-guided-scenario-list">
      {summary.scenarios.map((scenario, index) => <section key={scenario.title} data-wheel-scenario={index + 1}>
        <h4>{scenario.title}</h4>
        <p>{scenario.detail}</p>
      </section>)}
    </div>
    <small>{summary.disclaimer}</small>
  </div>
}

function ReviewLesson({ strategy, symbol, summary, contract }: { readonly strategy: WheelStrategy; readonly symbol: string; readonly summary: LearningSummary; readonly contract?: WheelOptionCandidate }) {
  return <div className="wheel-guided-review">
    <p>最后核对一次。保存后，你可以在“进行中”里每天记录变化，并按原计划处理。</p>
    <dl>
      <div><dt>策略</dt><dd>{strategy === 'CASH_SECURED_PUT' ? '现金担保 Put（CSP）' : 'Covered Call（CC）'}</dd></div>
      <div><dt>标的</dt><dd>{symbol || '尚未填写'}</dd></div>
      <div><dt>合约</dt><dd>{contract ? `${contract.expirationDate} · ${formatMoney(contract.strikePriceCents)} 行权价` : '尚未选择'}</dd></div>
      <div><dt>资金</dt><dd>{summary.capital.label}</dd></div>
    </dl>
    <div className="wheel-guided-local-boundary" role="note">
      <strong>这一步只保存练习记录</strong>
      <span>它不会出现在 Alpaca 订单列表，也不会向 Alpaca 发送订单。</span>
    </div>
  </div>
}

function formatMoney(cents: number): string {
  return `$${(cents / 100).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`
}

function formatQuoteTime(value: string): string {
  const date = new Date(value)
  return Number.isNaN(date.getTime()) ? '未知' : date.toLocaleString('zh-CN')
}
