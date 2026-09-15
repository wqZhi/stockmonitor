import { useState } from 'react'

import type {
  AppendRadarEventRequest,
  RecordRadarAddRequest,
  CreateRadarCommitmentRequest,
  RadarCommitmentDto,
  RadarExitRuleDto,
  RadarProtocolDto,
  RadarThesisDirectionDto,
} from '../../api/radar'

export interface RadarCommitmentPanelProps {
  readonly commitments: readonly RadarCommitmentDto[]
  readonly researchBoundary?: string
  readonly loading: boolean
  readonly error?: string
  readonly submitting?: boolean
  readonly submitError?: string
  readonly submitField?: string
  readonly submitStatus?: string
  /** Latest session the data covers; the form refuses a later entry date. */
  readonly latestSessionDate: string
  /**
   * Pre-fill from a candidate row. Only symbol and close price: everything the ledger
   * actually freezes — the thesis, what would disprove it, the exit rule — has to be
   * typed, because a pre-filled one would be the system's answer rather than the user's.
   */
  readonly draft?: { readonly ticker: string; readonly entryPrice: number }
  readonly onRefresh: () => void
  readonly onCreate: (input: CreateRadarCommitmentRequest) => Promise<void>
  readonly onAppendEvent: (commitmentId: string, input: AppendRadarEventRequest) => Promise<void>
  readonly onRecordAdd: (commitmentId: string, input: RecordRadarAddRequest) => Promise<void>
}

export function RadarCommitmentPanel(props: RadarCommitmentPanelProps) {
  const open = props.commitments.filter((commitment) => commitment.status === 'OPEN')
  const closed = props.commitments.filter((commitment) => commitment.status === 'CLOSED')

  return (
    <section className="radar-commitments" aria-labelledby="radar-commitments-title">
      <header className="radar-commitments-header">
        <div>
          <span className="opportunity-shadow-badge">承诺账本 · 只增不改</span>
          <h2 id="radar-commitments-title">我的机会</h2>
          <p>{props.researchBoundary
            ?? '承诺账本只记录并冻结你自己写下的规则与论点；它不表示该标的会上涨，也不表示筛选规则已被证明具有优势。'}</p>
        </div>
        <button type="button" className="secondary-button" onClick={props.onRefresh} disabled={props.loading}>
          刷新承诺
        </button>
      </header>

      {props.error && (
        <div className="opportunity-state opportunity-state-error" role="alert">
          <strong>承诺账本读取失败</strong><span>{props.error}</span>
          <button type="button" onClick={props.onRefresh}>重新加载</button>
        </div>
      )}

      {props.loading && props.commitments.length === 0 ? (
        <div className="opportunity-state" role="status"><strong>正在读取承诺账本</strong></div>
      ) : open.length === 0 ? (
        <div className="opportunity-state" role="status">
          <strong>当前没有持仓中的承诺</strong>
          <span>记录一条承诺会冻结当时的论点、失效条件与出场规则，之后只能追加复核或平仓。</span>
        </div>
      ) : (
        <ul className="radar-commitment-list" aria-label="持仓中的承诺">
          {open.map((commitment) => (
            <CommitmentRow key={commitment.id} commitment={commitment}
              latestSessionDate={props.latestSessionDate}
              onAppendEvent={props.onAppendEvent} onRecordAdd={props.onRecordAdd} />
          ))}
        </ul>
      )}

      {/* 表单排在持仓之后并默认折叠：它一天最多用一次，而持仓状态每次打开都要看。
          从候选点「记录承诺」进来时带着 draft，这时自动展开。 */}
      <details className="radar-commitment-form-wrap" open={props.draft !== undefined}>
        <summary>记录一条承诺</summary>
        <CommitmentForm
          key={props.draft ? `${props.draft.ticker}-${props.draft.entryPrice}` : 'blank'}
          draft={props.draft}
          latestSessionDate={props.latestSessionDate}
          submitting={props.submitting}
          submitError={props.submitError}
          submitField={props.submitField}
          submitStatus={props.submitStatus}
          onCreate={props.onCreate}
        />
      </details>

      {closed.length > 0 && (
        <details className="radar-commitment-history">
          <summary>已平仓 {closed.length} 条</summary>
          <ul className="radar-commitment-list" aria-label="已平仓的承诺">
            {closed.map((commitment) => (
              <CommitmentRow key={commitment.id} commitment={commitment}
                latestSessionDate={props.latestSessionDate}
                onAppendEvent={props.onAppendEvent} onRecordAdd={props.onRecordAdd} />
            ))}
          </ul>
        </details>
      )}
    </section>
  )
}

type ExitKind = RadarExitRuleDto['kind']

function CommitmentForm({ draft, latestSessionDate, submitting, submitError, submitField, submitStatus, onCreate }: {
  readonly draft?: { readonly ticker: string; readonly entryPrice: number }
  readonly latestSessionDate: string
  readonly submitting?: boolean
  readonly submitError?: string
  readonly submitField?: string
  readonly submitStatus?: string
  readonly onCreate: (input: CreateRadarCommitmentRequest) => Promise<void>
}) {
  const [ticker, setTicker] = useState(draft?.ticker ?? '')
  const [protocol, setProtocol] = useState<RadarProtocolDto | ''>('')
  const [entrySessionDate, setEntrySessionDate] = useState(latestSessionDate)
  const [entryPrice, setEntryPrice] = useState(draft ? String(draft.entryPrice) : '')
  const [thesis, setThesis] = useState('')
  const [invalidation, setInvalidation] = useState('')
  const [exitKind, setExitKind] = useState<ExitKind | ''>('')
  const [dropPct, setDropPct] = useState('')
  const [smaSessions, setSmaSessions] = useState('50')
  const [smaConsecutive, setSmaConsecutive] = useState('3')
  const [reviewIntervalDays, setReviewIntervalDays] = useState('')
  const [localError, setLocalError] = useState<string>()

  const submit = () => {
    setLocalError(undefined)
    if (!protocol) { setLocalError('请选择持有协议：波段或长期'); return }
    if (!exitKind) { setLocalError('请选择出场规则；若确定不设价格出场，请明确选择「不设价格出场」'); return }
    let exitRule: RadarExitRuleDto
    if (exitKind === 'HARD_STOP_PCT' || exitKind === 'TRAILING_HIGH_PCT') {
      const parsed = Number(dropPct)
      if (!Number.isFinite(parsed) || parsed <= 0 || parsed >= 100) { setLocalError('回撤百分比必须是 0–100 之间的数字'); return }
      exitRule = { kind: exitKind, dropPct: parsed }
    } else if (exitKind === 'BELOW_SMA') {
      exitRule = { kind: 'BELOW_SMA', sessions: Number(smaSessions), consecutive: Number(smaConsecutive) }
    } else {
      exitRule = { kind: 'NONE' }
    }
    void onCreate({
      requestId: crypto.randomUUID(),
      ticker: ticker.trim().toUpperCase(),
      protocol,
      entrySessionDate,
      entryPrice: Number(entryPrice),
      thesis: thesis.trim(),
      invalidation: invalidation.trim(),
      exitRule,
      reviewIntervalDays: Number(reviewIntervalDays),
    }).catch(() => undefined)
  }

  return (
    <form className="radar-commitment-form" onSubmit={(event) => { event.preventDefault(); submit() }}>
      <p className="radar-commitment-freeze-notice">
        <strong>确认后即冻结。</strong>论点、失效条件与出场规则写入后不可修改、不可删除——
        行情难受时能改的规则不是规则。
      </p>

      <div className="radar-commitment-fields">
        <label>标的代码
          <input value={ticker} onChange={(event) => setTicker(event.target.value)} required maxLength={10} />
        </label>
        <label>持有协议
          <select value={protocol} onChange={(event) => setProtocol(event.target.value as RadarProtocolDto | '')} required>
            <option value="">请选择</option>
            <option value="SWING">波段（几周到几个月）</option>
            <option value="LONG">长期（几个月到几年）</option>
          </select>
        </label>
        <label>进场交易日
          <input type="date" value={entrySessionDate} max={latestSessionDate}
            onChange={(event) => setEntrySessionDate(event.target.value)} required />
        </label>
        <label>进场价
          <input type="number" step="0.01" min="0.01" value={entryPrice}
            onChange={(event) => setEntryPrice(event.target.value)} required />
        </label>
        <label>复核间隔（天）
          <input type="number" step="1" min="1" max="365" value={reviewIntervalDays}
            onChange={(event) => setReviewIntervalDays(event.target.value)} required />
        </label>
      </div>

      <label className="radar-commitment-textarea">为什么现在进
        <textarea value={thesis} onChange={(event) => setThesis(event.target.value)} required maxLength={4000} rows={3} />
      </label>
      <label className="radar-commitment-textarea">什么事实会证明我看错了
        <textarea value={invalidation} onChange={(event) => setInvalidation(event.target.value)} required maxLength={4000} rows={3} />
        <small>留空的失效条件等于没有失效条件；这一项到期复核时会原样摊给你看。</small>
      </label>

      <fieldset className="radar-commitment-exit">
        <legend>出场规则</legend>
        <p className="radar-commitment-exit-notice">
          这个数字必须你自己填。止损宽度直接决定右尾能不能被保留，
          <strong>本系统没有任何证据说哪个数字更好</strong>，所以不会给默认值。
        </p>
        <label>规则类型
          <select value={exitKind} onChange={(event) => setExitKind(event.target.value as ExitKind | '')} required>
            <option value="">请选择</option>
            <option value="HARD_STOP_PCT">自进场价回撤固定百分比</option>
            <option value="TRAILING_HIGH_PCT">自进场后最高价回撤固定百分比</option>
            <option value="BELOW_SMA">连续若干日收在均线之下</option>
            <option value="NONE">不设价格出场，只按论点复核</option>
          </select>
        </label>
        {(exitKind === 'HARD_STOP_PCT' || exitKind === 'TRAILING_HIGH_PCT') && (
          <label>回撤百分比
            <input type="number" step="0.5" min="0.5" max="99.5" value={dropPct}
              onChange={(event) => setDropPct(event.target.value)} required />
          </label>
        )}
        {protocol === 'SWING' && exitKind === 'NONE' && (
          <p className="radar-commitment-exit-conflict" role="status">
            <strong>波段协议 + 不设价格出场 = 没有出场机制。</strong>
            波段的期限是几周到几个月，而「只按论点复核」意味着在两次复核之间，
            无论跌多少都没有任何规则会提醒你。这不被禁止，但它不是波段纪律。
          </p>
        )}
        {exitKind === 'BELOW_SMA' && (
          <>
            <label>均线日数
              <input type="number" step="1" min="5" max="250" value={smaSessions}
                onChange={(event) => setSmaSessions(event.target.value)} required />
            </label>
            <label>连续天数
              <input type="number" step="1" min="1" max="20" value={smaConsecutive}
                onChange={(event) => setSmaConsecutive(event.target.value)} required />
            </label>
          </>
        )}
      </fieldset>

      {(localError || submitError) && (
        <p className="opportunity-action-error" role="alert">
          {localError ?? submitError}{submitField ? `（字段：${submitField}）` : ''}
        </p>
      )}
      {submitStatus && <p className="opportunity-action-status" role="status">{submitStatus}</p>}
      <button type="submit" disabled={submitting}>{submitting ? '正在写入…' : '确认并冻结'}</button>
    </form>
  )
}

function CommitmentRow({ commitment, latestSessionDate, onAppendEvent, onRecordAdd }: {
  readonly commitment: RadarCommitmentDto
  readonly latestSessionDate: string
  readonly onAppendEvent: (commitmentId: string, input: AppendRadarEventRequest) => Promise<void>
  readonly onRecordAdd: (commitmentId: string, input: RecordRadarAddRequest) => Promise<void>
}) {
  const [thesisDirection, setThesisDirection] = useState<RadarThesisDirectionDto>('UNCHANGED')
  const [note, setNote] = useState('')
  const [exitPrice, setExitPrice] = useState('')
  const [addPrice, setAddPrice] = useState('')
  const [addReason, setAddReason] = useState('')
  const triggered = commitment.events.find((event) => event.kind === 'EXIT_RULE_TRIGGERED')

  return (
    <li className="radar-commitment-item">
      <header>
        <div>
          <h4>{commitment.ticker}</h4>
          <span>{commitment.protocol === 'LONG' ? '长期协议' : '波段协议'}</span>
          <small>{commitment.detector} · {commitment.detectorVersion} · UNVALIDATED</small>
        </div>
        <span className={`radar-commitment-status status-${commitment.status.toLowerCase()}`}>
          {commitment.status === 'OPEN' ? '持仓中' : '已平仓'}
        </span>
      </header>

      <dl className="opportunity-facts">
        <div><dt>进场</dt><dd>{commitment.entrySessionDate} · {commitment.entryPrice}</dd></div>
        <div><dt>出场规则</dt><dd>{exitRuleLabel(commitment.exitRule)}</dd></div>
        <div><dt>最近检查</dt><dd>{checkLabel(commitment)}</dd></div>
        <div><dt>下次复核</dt><dd>
          {commitment.nextReviewDate}
          {commitment.reviewOverdueDays > 0 && <strong> · 已逾期 {commitment.reviewOverdueDays} 天</strong>}
        </dd></div>
      </dl>

      <p className="radar-commitment-thesis"><strong>当时为什么进</strong>{commitment.thesis}</p>
      <p className="radar-commitment-invalidation"><strong>什么会证明看错</strong>{commitment.invalidation}</p>

      {triggered && (
        <p className="opportunity-state opportunity-state-warn" role="status">
          <strong>出场条件已触发</strong>{triggered.note ?? '每日检查判定预先承诺的规则已满足。'}
        </p>
      )}

      {commitment.events.length > 0 && (
        <ol className="radar-commitment-events" aria-label={`${commitment.ticker} 事件流`}>
          {commitment.events.map((event) => (
            <li key={event.id}>
              <span>{eventKindLabel(event.kind)}</span>
              {event.thesisDirection && <span>{thesisDirectionLabel(event.thesisDirection)}</span>}
              <time dateTime={event.occurredAt}>{event.sessionDate ?? event.occurredAt.slice(0, 10)}</time>
              {event.note && <span>{event.note}</span>}
            </li>
          ))}
        </ol>
      )}

      {commitment.adds.length > 0 && (
        <ol className="radar-commitment-adds" aria-label={`${commitment.ticker} 加仓记录`}>
          {commitment.adds.map((add) => (
            <li key={add.id}>
              <span>加仓</span>
              <time dateTime={add.occurredAt}>{add.sessionDate}</time>
              <span>{add.price}</span>
              <span>{add.reason}</span>
            </li>
          ))}
        </ol>
      )}

      {commitment.status === 'OPEN' && (
        <details className="radar-commitment-add-form">
          <summary>记录一次加仓</summary>
          <p>
            只记录「你在哪一天、什么价位、因为什么加的」。
            <strong>不记金额</strong>——买多少归个性化决策。
          </p>
          <div>
            <label>加仓价
              <input type="number" step="0.01" min="0.01" value={addPrice}
                onChange={(event) => setAddPrice(event.target.value)} />
            </label>
            <label>为什么加
              <input value={addReason} onChange={(event) => setAddReason(event.target.value)} maxLength={4000} />
            </label>
            <button type="button" disabled={!(Number(addPrice) > 0) || addReason.trim().length === 0}
              onClick={() => void onRecordAdd(commitment.id, {
                sessionDate: latestSessionDate, price: Number(addPrice), reason: addReason.trim(),
              }).catch(() => undefined)}>记录加仓</button>
          </div>
        </details>
      )}

      {commitment.status === 'OPEN' && (
        <div className="radar-commitment-actions">
          <label>论点现在怎样
            <select value={thesisDirection}
              onChange={(event) => setThesisDirection(event.target.value as RadarThesisDirectionDto)}>
              {/* 「强化」与「仍然成立」必须分开：逻辑在强化时的回撤和逻辑走平时的
                  回撤，意思完全不同，而帮用户拿住正需要这个区分。 */}
              <option value="STRENGTHENED">进一步强化</option>
              <option value="UNCHANGED">仍然成立</option>
              <option value="WEAKENED">已经减弱</option>
              <option value="BROKEN">已经不成立</option>
            </select>
          </label>
          <label>备注
            <input value={note} onChange={(event) => setNote(event.target.value)} maxLength={4000} />
          </label>
          <button type="button" className="secondary-button" onClick={() => void onAppendEvent(commitment.id, {
            kind: 'REVIEW', thesisDirection, ...(note.trim() ? { note: note.trim() } : {}),
          }).catch(() => undefined)}>记录复核</button>
          <label>平仓价
            <input type="number" step="0.01" min="0.01" value={exitPrice}
              onChange={(event) => setExitPrice(event.target.value)} />
          </label>
          <button type="button" onClick={() => void onAppendEvent(commitment.id, {
            kind: 'CLOSED',
            ...(Number(exitPrice) > 0 ? { price: Number(exitPrice) } : {}),
            ...(note.trim() ? { note: note.trim() } : {}),
          }).catch(() => undefined)}>平仓</button>
        </div>
      )}
    </li>
  )
}

/**
 * States what the daily check actually found.
 *
 * Branches on the rule before the check, because a `NONE` rule cannot fire and so
 * "未触发" is vacuous for it — yet it reads as "checked, nothing wrong". A position with
 * no price exit was rendering that reassurance while being down 12%, which is the exact
 * silent-comfort failure the check table exists to prevent.
 *
 * "从未运行过" and "未触发" must likewise never render the same. A holding whose price
 * history was missing is unguarded, and the card is the only place that can say so.
 */
export function checkLabel(commitment: RadarCommitmentDto): string {
  if (commitment.exitRule.kind === 'NONE') {
    return '没有价格出场规则——不做价格检查，只靠你按期复核论点'
  }
  const check = commitment.latestCheck
  if (!check) return '⚠ 每日检查从未运行过——出场规则当前没有在看着'
  switch (check.status) {
    case 'TRIGGERED': return `${check.sessionDate} · 已触发：${check.reason}`
    case 'NOT_TRIGGERED': return `${check.sessionDate} · 未触发`
    case 'INSUFFICIENT_DATA': return `⚠ ${check.sessionDate} · 检查未能完成：${check.reason}`
  }
}

export function exitRuleLabel(rule: RadarExitRuleDto): string {
  switch (rule.kind) {
    case 'HARD_STOP_PCT': return `自进场价回撤 ${rule.dropPct}% 平仓`
    case 'TRAILING_HIGH_PCT': return `自进场后最高价回撤 ${rule.dropPct}% 平仓`
    case 'BELOW_SMA': return `连续 ${rule.consecutive} 日收在 ${rule.sessions} 日均线之下平仓`
    case 'NONE': return '不设价格出场，只按论点复核'
  }
}

function eventKindLabel(kind: RadarCommitmentDto['events'][number]['kind']): string {
  switch (kind) {
    case 'REVIEW': return '复核'
    case 'EXIT_RULE_TRIGGERED': return '出场条件触发'
    case 'CLOSED': return '平仓'
  }
}

function thesisDirectionLabel(direction: RadarThesisDirectionDto): string {
  switch (direction) {
    case 'STRENGTHENED': return '论点进一步强化'
    case 'UNCHANGED': return '论点仍然成立'
    case 'WEAKENED': return '论点已经减弱'
    case 'BROKEN': return '论点已经不成立'
  }
}
