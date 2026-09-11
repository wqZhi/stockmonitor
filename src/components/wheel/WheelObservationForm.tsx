import { useEffect, useRef, useState } from 'react'

import type { RecordWheelLegObservationRequest, WheelObservationSource } from '../../api/wheel.ts'

interface WheelObservationFormProps {
  readonly legId: string
  readonly defaultUnderlyingPriceCents?: number
  readonly underlyingSource?: WheelObservationSource
  readonly submitting?: boolean
  readonly error?: string
  readonly onSubmit: (request: Omit<RecordWheelLegObservationRequest, 'requestId'>) => void | Promise<unknown>
}

interface WheelObservationDraft {
  readonly underlying: string
  readonly optionMark: string
  readonly dte: string
  readonly discipline: RecordWheelLegObservationRequest['disciplineStatus']
  readonly note: string
}

export function WheelObservationForm({ legId, defaultUnderlyingPriceCents, underlyingSource = 'MANUAL', submitting = false, error, onSubmit }: WheelObservationFormProps) {
  const [underlying, setUnderlying] = useState(() => dollars(defaultUnderlyingPriceCents))
  const [optionMark, setOptionMark] = useState('')
  const [dte, setDte] = useState('')
  const [discipline, setDiscipline] = useState<RecordWheelLegObservationRequest['disciplineStatus']>('ON_PLAN')
  const [note, setNote] = useState('')
  const [localError, setLocalError] = useState<string>()
  const [saving, setSaving] = useState(false)
  const submissionLocked = useRef(false)

  useEffect(() => {
    if (defaultUnderlyingPriceCents !== undefined) setUnderlying(dollars(defaultUnderlyingPriceCents))
  }, [defaultUnderlyingPriceCents])

  const submit = async (event: React.FormEvent<HTMLFormElement>) => {
    event.preventDefault()
    if (submitting || submissionLocked.current) return
    submissionLocked.current = true
    setSaving(true)
    setLocalError(undefined)
    try {
      await onSubmit(buildWheelObservationRequest({ underlying, optionMark, dte, discipline, note }, underlyingSource, new Date()))
      setOptionMark('')
      setDte('')
      setNote('')
    } catch (error) {
      if (error instanceof WheelObservationDraftError) setLocalError(error.message)
    } finally {
      submissionLocked.current = false
      setSaving(false)
    }
  }

  const disabled = submitting || saving
  return <form className="wheel-observation-form" onSubmit={submit} aria-label="记录本地观察">
    <header><div><strong>记录观察</strong><span>只保存本地观察与估算，不会向券商发送任何订单。</span></div></header>
    {(error || localError) && <p className="wheel-observation-error" role="alert">{error ?? localError}</p>}
    <div className="wheel-observation-fields">
      <label htmlFor={`wheel-observation-underlying-${legId}`}>标的现价（美元）<input id={`wheel-observation-underlying-${legId}`} type="number" min="0.01" step="0.01" required value={underlying} onChange={(event) => setUnderlying(event.target.value)} /></label>
      <label htmlFor={`wheel-observation-option-${legId}`}>期权标记价（可选）<input id={`wheel-observation-option-${legId}`} type="number" min="0" step="0.01" value={optionMark} onChange={(event) => setOptionMark(event.target.value)} /></label>
      <label htmlFor={`wheel-observation-dte-${legId}`}>剩余 DTE（可选）<input id={`wheel-observation-dte-${legId}`} type="number" min="0" max="365" step="1" value={dte} onChange={(event) => setDte(event.target.value)} /></label>
      <label htmlFor={`wheel-observation-discipline-${legId}`}>计划纪律<select id={`wheel-observation-discipline-${legId}`} value={discipline} onChange={(event) => setDiscipline(event.target.value as RecordWheelLegObservationRequest['disciplineStatus'])}><option value="ON_PLAN">按计划</option><option value="DEVIATED">偏离计划</option><option value="REVIEW_NEEDED">需要复盘</option></select></label>
    </div>
    <label className="wheel-observation-note" htmlFor={`wheel-observation-note-${legId}`}>观察备注<textarea id={`wheel-observation-note-${legId}`} maxLength={500} value={note} onChange={(event) => setNote(event.target.value)} placeholder="记录今天看到的变化（纯文本，可选）" /></label>
    <button type="submit" disabled={disabled}>{disabled ? '保存中…' : '保存本地观察'}</button>
  </form>
}

class WheelObservationDraftError extends Error {}

export function buildWheelObservationRequest(
  draft: WheelObservationDraft,
  underlyingSource: WheelObservationSource,
  now: Date,
): Omit<RecordWheelLegObservationRequest, 'requestId'> {
  const underlyingPriceCents = cents(draft.underlying)
  if (underlyingPriceCents <= 0) throw new WheelObservationDraftError('请填写有效的标的现价。')
  return {
    marketDataAt: now.toISOString(),
    underlyingPriceCents,
    ...(draft.optionMark.trim() ? { optionMarkPriceCents: cents(draft.optionMark) } : {}),
    ...(draft.dte.trim() ? { dteRemaining: Math.trunc(Number(draft.dte)) } : {}),
    underlyingSource,
    ...(draft.discipline ? { disciplineStatus: draft.discipline } : {}),
    ...(draft.note.trim() ? { note: draft.note.trim() } : {}),
  }
}

function dollars(value: number | undefined): string {
  return value === undefined ? '' : (value / 100).toFixed(2)
}

function cents(value: string): number {
  const parsed = Number(value)
  return Number.isFinite(parsed) ? Math.round(parsed * 100) : 0
}
