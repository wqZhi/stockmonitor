import { useEffect, useState, type FormEvent } from 'react'

import {
  parseDollarsToCents,
  parseOptionalPercentToBps,
  parsePercentToBps,
  type GeneratePaperDecisionRequest,
  type InvestmentMethod,
  type PaperDecision,
  type PersonalizationData,
  type PersonalizationInput,
  type RiskTolerance,
} from '../api/personalization'
import type { WatchlistItem } from '../api/watchlist'

interface PersonalizedDecisionProps {
  readonly item?: WatchlistItem
  readonly data?: PersonalizationData
  readonly loading: boolean
  readonly submitting: boolean
  readonly error?: string
  readonly status?: string
  readonly isHistorical: boolean
  readonly onRefresh: () => Promise<void>
  readonly onSubmit: (request: GeneratePaperDecisionRequest) => Promise<unknown>
}

export interface PersonalizationFormValues {
  readonly investmentMethod: InvestmentMethod
  readonly baseContribution: string
  readonly portfolioValue: string
  readonly currentPosition: string
  readonly targetPosition: string
  readonly cashLimit: string
  readonly riskTolerance: RiskTolerance
  readonly maxSingleContribution: string
}

const DEFAULT_FORM: PersonalizationFormValues = {
  investmentMethod: 'DCA', baseContribution: '', portfolioValue: '', currentPosition: '',
  targetPosition: '', cashLimit: '', riskTolerance: 'BALANCED', maxSingleContribution: '',
}

const ACTION_LABELS: Record<PaperDecision['action'], string> = {
  SKIP: '本期不追加投入', REDUCED: '降低本期投入', BASE: '仅维持基础定投', ENHANCED: '有限增强投入',
}

function centsInput(value?: number | null): string {
  return value == null ? '' : (value / 100).toFixed(2)
}

function bpsInput(value?: number | null): string {
  return value == null ? '' : (value / 100).toFixed(2)
}

export function derivePersonalizationFormValues(data: PersonalizationData | undefined, symbol: string): PersonalizationFormValues {
  const profile = data?.profile
  const preference = data?.assetPreference?.symbol === symbol ? data.assetPreference : undefined
  if (!profile && !preference) return { ...DEFAULT_FORM }
  return {
    investmentMethod: profile?.investmentMethod ?? 'DCA',
    baseContribution: centsInput(profile?.baseContributionCents),
    portfolioValue: centsInput(profile?.portfolioValueCents),
    currentPosition: bpsInput(preference?.currentPositionBps),
    targetPosition: bpsInput(preference?.targetPositionBps),
    cashLimit: centsInput(profile?.cashLimitCents),
    riskTolerance: profile?.riskTolerance ?? 'BALANCED',
    maxSingleContribution: bpsInput(profile?.maxSingleContributionBps),
  }
}

function validateForm(values: PersonalizationFormValues): PersonalizationInput {
  const input: PersonalizationInput = {
    investmentMethod: values.investmentMethod,
    baseContributionCents: parseDollarsToCents(values.baseContribution, '标准投入金额'),
    portfolioValueCents: parseDollarsToCents(values.portfolioValue, '组合总市值'),
    currentPositionBps: parsePercentToBps(values.currentPosition, '当前仓位'),
    targetPositionBps: parsePercentToBps(values.targetPosition, '目标仓位'),
    cashLimitCents: parseDollarsToCents(values.cashLimit, '本期现金上限'),
    riskTolerance: values.riskTolerance,
    maxSingleContributionBps: parseOptionalPercentToBps(values.maxSingleContribution, '最大单次投入比例'),
  }
  if (input.baseContributionCents < 100 || input.baseContributionCents > 100_000_000) throw new Error('标准投入金额必须在 $1 到 $1,000,000 之间')
  if (input.portfolioValueCents < 10_000 || input.portfolioValueCents > 1_000_000_000_000) throw new Error('组合总市值必须在 $100 到 $10,000,000,000 之间')
  if (input.cashLimitCents > input.portfolioValueCents) throw new Error('本期现金上限不能超过组合总市值')
  return input
}

function createRequestId(): string {
  if (globalThis.crypto?.randomUUID) return globalThis.crypto.randomUUID()
  const randomHex = Array.from({ length: 31 }, () => Math.floor(Math.random() * 16).toString(16)).join('')
  const variant = ((Number.parseInt(randomHex[15] ?? '0', 16) & 0x3) | 0x8).toString(16)
  return `${randomHex.slice(0, 8)}-${randomHex.slice(8, 12)}-4${randomHex.slice(12, 15)}-${variant}${randomHex.slice(16, 19)}-${randomHex.slice(19, 31)}`
}

export function PersonalizedDecision({ item, data, loading, submitting, error, status, isHistorical, onRefresh, onSubmit }: PersonalizedDecisionProps) {
  const [values, setValues] = useState<PersonalizationFormValues>(() => derivePersonalizationFormValues(data, item?.symbol ?? ''))
  const [validationError, setValidationError] = useState<string>()

  useEffect(() => {
    setValues(derivePersonalizationFormValues(data, item?.symbol ?? ''))
  }, [data, item?.symbol])

  if (!item) {
    return <section className="personalization-state" role="status">正在读取当前 ETF 的个性化能力…</section>
  }

  const unavailable = !item.isCoreAsset || item.assessment.capabilityCoverage !== 'FULL' || data?.eligibility?.eligible === false
  if (unavailable) {
    return (
      <section className="personalization-unavailable" aria-labelledby="personalization-unavailable-title">
        <span className="paper-badge">Paper Mode</span>
        <h1 id="personalization-unavailable-title">{item.symbol} 暂不能生成纸面建议</h1>
        <p>当前能力为 {item.assessment.capabilityCoverage}。个性化金额只对完整支持的核心 ETF 开放，避免把报价摘要误当成已验证的决策依据。</p>
        {(data?.eligibility?.reasons ?? item.assessment.reasons ?? []).map((reason) => <small key={reason}>{reason}</small>)}
      </section>
    )
  }

  const decision = data?.decision ?? data?.latestDecision ?? undefined
  const unvalidated = item.assessment.ruleValidationStatus === 'UNVALIDATED' || decision?.market.ruleValidationStatus === 'UNVALIDATED'

  const update = <K extends keyof PersonalizationFormValues>(key: K, value: PersonalizationFormValues[K]) => {
    setValues((current) => ({ ...current, [key]: value }))
    setValidationError(undefined)
  }

  const handleSubmit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault()
    if (submitting) return
    try {
      const input = validateForm(values)
      setValidationError(undefined)
      await onSubmit({ requestId: createRequestId(), symbol: item.symbol, input })
    } catch (submitError) {
      setValidationError(submitError instanceof Error ? submitError.message : '无法生成纸面建议')
    }
  }

  return (
    <section className="personalized-decision" aria-labelledby="personalization-title">
      <header className="personalization-header">
        <div><span className="paper-badge">Paper Mode</span><h1 id="personalization-title">个性化决策 · {item.symbol}</h1></div>
        <p><strong>仅保存在本机，不连接券商，也不会下单。</strong> 所有金额都是研究用途的纸面计划。</p>
      </header>
      {unvalidated && <div className="personalization-lock" role="status"><strong>增强投入已锁定</strong><span>规则仍为 UNVALIDATED，本阶段最高只允许 1.0×，不会生成增强投入。</span></div>}
      {(error || validationError) && <div className="personalization-error" role="alert"><strong>{isHistorical ? '历史纸面建议，不是当前建议' : '暂时无法更新'}</strong><span>{validationError ?? error}</span>{error && <button type="button" onClick={() => void onRefresh()} disabled={loading}>重新读取</button>}</div>}
      {status && <p className="personalization-status" role="status">{status}</p>}
      <div className="personalization-grid">
        <form className="personalization-form" onSubmit={(event) => void handleSubmit(event)} aria-describedby="paper-mode-note">
          <div className="personalization-section-heading"><h2>我的约束</h2><span>金额 USD · 仓位 %</span></div>
          <p id="paper-mode-note">信息只用于本机计算，并随纸面建议保存为不可修改的输入快照。</p>
          <FieldSelect id="investment-mode" label="投资方式" value={values.investmentMethod} onChange={(value) => update('investmentMethod', value as InvestmentMethod)} options={[['DCA', '长期定投'], ['LONG_TERM_ADD', '长期持有加仓']]} />
          <div className="personalization-field-pair">
            <FieldInput id="base-amount" label="标准投入金额" suffix="$" value={values.baseContribution} onChange={(value) => update('baseContribution', value)} />
            <FieldInput id="portfolio-value" label="组合总市值" suffix="$" value={values.portfolioValue} onChange={(value) => update('portfolioValue', value)} />
            <FieldInput id="current-allocation" label="当前仓位" suffix="%" value={values.currentPosition} onChange={(value) => update('currentPosition', value)} />
            <FieldInput id="target-allocation" label="目标仓位" suffix="%" value={values.targetPosition} onChange={(value) => update('targetPosition', value)} />
            <FieldInput id="cash-limit" label="本期现金上限" suffix="$" value={values.cashLimit} onChange={(value) => update('cashLimit', value)} />
            <FieldInput id="max-single-contribution" label="最大单次投入比例（可选）" suffix="%" required={false} value={values.maxSingleContribution} onChange={(value) => update('maxSingleContribution', value)} />
          </div>
          <FieldSelect id="risk-preference" label="风险偏好" value={values.riskTolerance} onChange={(value) => update('riskTolerance', value as RiskTolerance)} options={[['CONSERVATIVE', '保守'], ['BALANCED', '平衡'], ['AGGRESSIVE', '激进']]} />
          <button className="personalization-submit" type="submit" disabled={submitting || loading}>{submitting ? '正在生成…' : '保存并生成纸面建议'}</button>
        </form>
        <DecisionResult decision={decision} historical={isHistorical || Boolean(decision?.stale)} loading={loading} />
      </div>
    </section>
  )
}

function FieldInput({ id, label, suffix, value, required = true, onChange }: { id: string; label: string; suffix: string; value: string; required?: boolean; onChange: (value: string) => void }) {
  return <div className="personalization-field"><label htmlFor={id}>{label}</label><div><span>{suffix}</span><input id={id} inputMode="decimal" autoComplete="off" required={required} value={value} onChange={(event) => onChange(event.target.value)} /></div></div>
}

function FieldSelect({ id, label, value, options, onChange }: { id: string; label: string; value: string; options: readonly (readonly [string, string])[]; onChange: (value: string) => void }) {
  return <div className="personalization-field"><label htmlFor={id}>{label}</label><select id={id} value={value} onChange={(event) => onChange(event.target.value)}>{options.map(([optionValue, copy]) => <option key={optionValue} value={optionValue}>{copy}</option>)}</select></div>
}

function DecisionResult({ decision, historical, loading }: { decision?: PaperDecision; historical: boolean; loading: boolean }) {
  if (!decision) return <section className="paper-result paper-result-empty" aria-live="polite"><h2>尚未生成纸面建议</h2><p>{loading ? '正在读取本机历史…' : '填写左侧约束后，系统会生成可追溯的有限档位建议。'}</p></section>
  const higherReason = decision.constraints[0] ?? '已达到当前规则允许的最高离散档位。'
  const lowerReason = decision.reasons[0] ?? '当前市场状态和长期纪律支持此档位。'
  return (
    <section className="paper-result" aria-label="纸面建议结果" aria-live="polite">
      <div className="paper-result-heading"><div><span>{historical ? '历史纸面建议' : '当前纸面建议'}</span><h2>{ACTION_LABELS[decision.action]}</h2></div><strong>{(decision.multiplierBps / 10_000).toFixed(2)}×</strong></div>
      {historical && <p className="paper-history-note">该快照不是当前建议；请恢复数据后重新生成。</p>}
      <div className="paper-amounts"><div><span>建议金额</span><strong>{formatUsd(decision.recommendedAmountCents)}</strong></div><div><span>预计仓位</span><strong>{formatPercent(decision.projectedPositionBps)}</strong></div></div>
      <ResultList title="硬约束" values={decision.constraints} />
      <ResultList title="决策依据" values={decision.reasons} />
      <div className="paper-explanations"><div><h3>为什么不是更高</h3><p>{higherReason}</p></div><div><h3>为什么不是更低</h3><p>{lowerReason}</p></div></div>
      <div className="paper-tranches"><h3>纸面分批计划</h3>{decision.tranchePlan.length ? decision.tranchePlan.map((tranche, index) => <div key={`${tranche.condition}-${index}`}><b>{formatPercent(tranche.percentBps)}</b><span>{formatUsd(tranche.amountCents)} · {tranche.condition}</span></div>) : <p>本期无投入批次，条件变化后再评估。</p>}</div>
      <footer><span>规则 {decision.market.ruleVersion} · {decision.market.ruleValidationStatus}</span><span>市场数据 {formatEastern(decision.market.marketDataAt ?? decision.market.generatedAt)}</span><span>生成于 {formatEastern(decision.generatedAt)}</span></footer>
    </section>
  )
}

function ResultList({ title, values }: { title: string; values: readonly string[] }) {
  return <div className="paper-constraints"><h3>{title}</h3>{values.length ? <ul>{values.map((value) => <li key={value}>{value}</li>)}</ul> : <p>未触发额外限制。</p>}</div>
}

function formatUsd(cents: number): string {
  return new Intl.NumberFormat('en-US', { style: 'currency', currency: 'USD' }).format(cents / 100)
}

function formatPercent(bps: number): string {
  return `${(bps / 100).toFixed(2)}%`
}

function formatEastern(timestamp: string): string {
  return new Intl.DateTimeFormat('zh-CN', { timeZone: 'America/New_York', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hour12: false }).format(new Date(timestamp))
}
