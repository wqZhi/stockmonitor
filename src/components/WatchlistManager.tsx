import { useEffect, useRef, useState, type FormEvent } from 'react'

import type { SymbolValidationResult, WatchlistItem } from '../api/watchlist'
import { CapabilityBadge, RuleValidationBadge } from './CapabilityBadge'

interface WatchlistManagerProps {
  readonly open: boolean
  readonly items: readonly WatchlistItem[]
  readonly validation?: SymbolValidationResult
  readonly validationLoading: boolean
  readonly mutationLoading: boolean
  readonly error?: string
  readonly status?: string
  readonly onClose: () => void
  readonly onValidate: (symbol: string) => Promise<unknown>
  readonly onAdd: (symbol: string) => Promise<unknown>
  readonly onDelete: (symbol: string) => Promise<unknown>
  readonly onMove: (symbol: WatchlistItem['symbol'], direction: 'up' | 'down') => Promise<unknown>
}

export function isValidationCurrent(input: string, validatedSymbol: string) {
  return input.trim().toUpperCase() === validatedSymbol
}

function assetKindLabel(assetType: SymbolValidationResult['profile']['assetType'] | WatchlistItem['assetType']) {
  return assetType === 'SINGLE_STOCK' ? '股票' : 'ETF'
}

function focusableElements(container: HTMLElement) {
  return Array.from(container.querySelectorAll<HTMLElement>('button:not(:disabled), input:not(:disabled), [tabindex]:not([tabindex="-1"])'))
}

export function WatchlistManager(props: WatchlistManagerProps) {
  const { open, items, validation, validationLoading, mutationLoading, error, status, onClose, onValidate, onAdd, onDelete, onMove } = props
  const [symbol, setSymbol] = useState(validation?.profile.symbol ?? '')
  const dialogRef = useRef<HTMLDivElement>(null)
  const previousFocusRef = useRef<HTMLElement | null>(null)

  useEffect(() => {
    if (!open) return
    previousFocusRef.current = document.activeElement instanceof HTMLElement ? document.activeElement : null
    dialogRef.current?.focus()
    return () => {
      previousFocusRef.current?.focus()
      previousFocusRef.current = null
    }
  }, [open])
  if (!open) return null
  const currentValidation = validation && isValidationCurrent(symbol, validation.profile.symbol) ? validation : undefined

  const submit = async (event: FormEvent) => {
    event.preventDefault()
    try { await onValidate(symbol) } catch { /* visible through the shared status region */ }
  }
  const add = async () => {
    if (!currentValidation) return
    try { await onAdd(currentValidation.profile.symbol); setSymbol('') } catch { /* visible through the shared status region */ }
  }

  const handleDialogKeyDown = (event: React.KeyboardEvent<HTMLDivElement>) => {
    if (event.key === 'Escape') { event.preventDefault(); onClose(); return }
    if (event.key !== 'Tab' || !dialogRef.current) return
    const focusable = focusableElements(dialogRef.current)
    const first = focusable[0]
    const last = focusable.at(-1)
    if (!first || !last) { event.preventDefault(); dialogRef.current.focus(); return }
    if (event.shiftKey && document.activeElement === first) { event.preventDefault(); last.focus() }
    else if (!event.shiftKey && document.activeElement === last) { event.preventDefault(); first.focus() }
  }

  return (
    <div className="drawer-backdrop watchlist-backdrop" onMouseDown={(event) => event.target === event.currentTarget && onClose()}>
      <div ref={dialogRef} className="watchlist-manager" role="dialog" aria-modal="true" aria-labelledby="watchlist-manager-title" aria-describedby="watchlist-manager-description" tabIndex={-1} onKeyDown={handleDialogKeyDown}>
        <header>
          <div><h2 id="watchlist-manager-title">管理自选</h2><p id="watchlist-manager-description">验证股票或 ETF 代码后添加。单股默认进入部分分析，不会生成完整买卖结论。</p></div>
          <button type="button" aria-label="关闭自选管理" onClick={onClose}>×</button>
        </header>
        <form className="watchlist-add-form" onSubmit={(event) => void submit(event)}>
          <label htmlFor="watchlist-symbol">股票或 ETF 代码</label>
          <div><input id="watchlist-symbol" value={symbol} onChange={(event) => setSymbol(event.target.value.toUpperCase())} maxLength={15} autoComplete="off" aria-describedby="watchlist-form-status" placeholder="例如 AAPL 或 IWM" /><button type="submit" disabled={validationLoading || !symbol.trim()}>{validationLoading ? '验证中…' : '验证代码'}</button></div>
        </form>
        <div id="watchlist-form-status" className={`watchlist-form-status ${error ? 'is-error' : ''}`} role="status" aria-live="polite">
          {error ?? status ?? (currentValidation ? `${currentValidation.profile.displayName} · 已确认${assetKindLabel(currentValidation.profile.assetType)}` : '支持数据源中明确标记为活跃美国美元 ETF 或普通股的标的。')}
        </div>
        {currentValidation && (
          <section className="watchlist-validation" aria-label="代码验证结果">
            <div><strong>{currentValidation.profile.symbol}</strong><span>{currentValidation.profile.displayName}</span></div>
            <div><CapabilityBadge coverage={currentValidation.assessment.capabilityCoverage} /><RuleValidationBadge status={currentValidation.assessment.ruleValidationStatus} /></div>
            {currentValidation.assessment.reasons.map((reason) => <p key={reason}>{reason}</p>)}
            <button type="button" disabled={mutationLoading} onClick={() => void add()}>添加到自选</button>
          </section>
        )}
        <section className="watchlist-manager-items" aria-label="当前自选">
          {items.map((item, index) => {
            const firstDynamicIndex = items.findIndex((candidate) => !candidate.isCoreAsset)
            const lastIndex = items.length - 1
            return (
              <article key={item.symbol}>
                <div><strong>{item.symbol}</strong><span>{item.displayName}</span></div>
                {item.isCoreAsset ? <span className="watchlist-pinned">核心标的，固定保留</span> : (
                  <div className="watchlist-item-actions">
                    <button type="button" aria-label={`上移 ${item.symbol}`} disabled={mutationLoading || index === firstDynamicIndex} onClick={() => void onMove(item.symbol, 'up').catch(() => undefined)}>↑</button>
                    <button type="button" aria-label={`下移 ${item.symbol}`} disabled={mutationLoading || index === lastIndex} onClick={() => void onMove(item.symbol, 'down').catch(() => undefined)}>↓</button>
                    <button type="button" aria-label={`删除 ${item.symbol}`} disabled={mutationLoading} onClick={() => void onDelete(item.symbol).catch(() => undefined)}>删除</button>
                  </div>
                )}
              </article>
            )
          })}
        </section>
      </div>
    </div>
  )
}
