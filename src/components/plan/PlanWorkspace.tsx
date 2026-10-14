import { useCallback, useEffect, useMemo, useState } from 'react'

import type { PlanDrawdown, PlanReport } from '../../../server/plan/plan-service'
import { PLAN_SYMBOLS, mixStats, type MixStats, type PlanSymbol } from '../../../server/plan/mix'
import { RotationLedger } from '../dip/RotationLedger'

type Weights = Record<PlanSymbol, number>
const money = (value: number) => `$${value.toLocaleString('en-US', { maximumFractionDigits: 2 })}`
const pct = (value: number | null | undefined) => value === null || value === undefined ? '—' : `${value > 0 ? '+' : ''}${value.toFixed(1)}%`
const PRESETS: readonly { readonly label: string; readonly weights: Weights }[] = [
  { label: '100% SPY', weights: { SPY: 100, QQQ: 0, SMH: 0 } },
  { label: '50% SPY · 50% QQQ', weights: { SPY: 50, QQQ: 50, SMH: 0 } },
  { label: '100% QQQ', weights: { SPY: 0, QQQ: 100, SMH: 0 } },
  { label: '60% SPY · 30% QQQ · 10% SMH', weights: { SPY: 60, QQQ: 30, SMH: 10 } },
  { label: '40% SPY · 40% QQQ · 20% SMH', weights: { SPY: 40, QQQ: 40, SMH: 20 } },
  { label: '100% SMH', weights: { SPY: 0, QQQ: 0, SMH: 100 } },
]
const weightsLabel = (weights: Weights) => PLAN_SYMBOLS.filter((symbol) => weights[symbol] > 0).map((symbol) => `${symbol} ${weights[symbol]}%`).join(' · ')

async function post(path: string, body: unknown) {
  const response = await fetch(path, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) })
  const result = await response.json() as { success: boolean; error?: { message: string } }
  if (!result.success) throw new Error(result.error?.message ?? '保存失败')
}

export function ThisMonth({ report, onLog, busy }: { report: PlanReport; onLog: () => void; busy: boolean }) {
  const { plan, currentMonth } = report
  if (!plan) {
    return (
      <section className="plan-panel plan-this-month">
        <h2>本月定投 · {currentMonth}</h2>
        <p>还没有定投配置。先在下面「我的配置」里选一个比例和每月金额，保存后这里会告诉你每月该投多少。</p>
      </section>
    )
  }
  const done = report.log.find((entry) => entry.month === currentMonth)
  return (
    <section className="plan-panel plan-this-month">
      <h2>本月定投 · {currentMonth}</h2>
      <ul className="plan-amounts">
        {PLAN_SYMBOLS.filter((symbol) => plan.weights[symbol] > 0).map((symbol) => (
          <li key={symbol}><strong>{symbol}</strong><span>{money(Math.round(plan.monthlyAmount * plan.weights[symbol]) / 100)}</span></li>
        ))}
      </ul>
      {done
        ? <p className="plan-done" role="status">✓ 本月已记录（{done.recordedAt.slice(0, 10)}）</p>
        : <button type="button" className="plan-primary" disabled={busy} onClick={onLog}>本月已经投了，记一笔</button>}
      <p className="plan-streak">连续按时 <strong>{report.streak}</strong> 个月 · 每月 {money(plan.monthlyAmount)} · {weightsLabel(plan.weights)}</p>
      <p className="plan-note">记录写入后不能修改。这里不连券商、不会下单，「记一笔」只是你自己的纪律记录。</p>
    </section>
  )
}

function DrawdownCard({ item }: { item: PlanDrawdown }) {
  const reached = item.history?.filter((row) => -item.current.pct >= row.thresholdPct).at(-1)?.thresholdPct
  return (
    <article className="plan-panel plan-drawdown">
      <header>
        <strong>{item.symbol}</strong>
        <span>距 {item.current.highDate} 高点</span>
      </header>
      <p className={`plan-dd ${item.current.pct <= -10 ? 'plan-dd-deep' : ''}`}>{pct(item.current.pct)}</p>
      {item.history ? (
        <table>
          <thead><tr><th>跌到</th><th>次数</th><th>1 年后 平均 / 最差</th><th>3 年后 平均 / 最差</th></tr></thead>
          <tbody>
            {item.history.map((row) => (
              <tr key={row.thresholdPct} className={row.thresholdPct === reached ? 'plan-reached' : ''}>
                <th scope="row">−{row.thresholdPct}%</th>
                <td>{row.episodes}</td>
                {row.horizons.map((horizon) => (
                  <td key={horizon.label}>{horizon.samples === 0 ? '—' : `${pct(horizon.meanPct)} / ${pct(horizon.worstPct)}`}</td>
                ))}
              </tr>
            ))}
          </tbody>
        </table>
      ) : null}
      <p className="plan-note">{item.historySource}。每一轮下跌只在第一次跌到该深度那天计一次。</p>
    </article>
  )
}

export function Drawdowns({ report }: { report: PlanReport }) {
  // 有配置时只看自己实际持有的；没配置时看三只里最深的。
  const held = report.drawdowns.filter((item) => !report.plan || report.plan.weights[item.symbol] > 0)
  const deepest = Math.min(...held.map((item) => item.current.pct))
  return (
    <section className="plan-section" aria-labelledby="plan-drawdown-title">
      <h2 id="plan-drawdown-title">现在跌了多少</h2>
      <p className="plan-message" role="status">
        {deepest <= -10
          ? '跌得不少。下面是历史上每次跌到这个程度之后的样子：照常投，不要停，也不要卖。'
          : '离高点不远，属于正常波动。照常投。'}
      </p>
      <div className="plan-drawdowns">{report.drawdowns.map((item) => <DrawdownCard key={item.symbol} item={item} />)}</div>
    </section>
  )
}

function StatsCells({ stats }: { stats: MixStats | undefined }) {
  if (!stats) return <><td>—</td><td>—</td><td>—</td><td>—</td></>
  return (
    <>
      <td>{pct(stats.cagrPct)}</td>
      <td className="plan-neg">{pct(stats.maxDrawdownPct)}</td>
      <td className="plan-neg">{pct(stats.worst12mPct)}</td>
      <td>{stats.longestUnderwaterMonths} 个月</td>
    </>
  )
}

export function MixExplorer({ report, onSave, busy }: { report: PlanReport; onSave: (amount: number, weights: Weights) => void; busy: boolean }) {
  const [weights, setWeights] = useState<Weights>(report.plan?.weights ?? { SPY: 100, QQQ: 0, SMH: 0 })
  const [amount, setAmount] = useState(report.plan?.monthlyAmount ?? 1_000)
  const total = PLAN_SYMBOLS.reduce((sum, symbol) => sum + weights[symbol], 0)
  const recent = useMemo(() => mixStats(report.recent, weights), [report.recent, weights])
  const long = useMemo(() => mixStats(report.long, weights), [report.long, weights])
  const range = (stats: MixStats | undefined) => stats ? `${stats.from} → ${stats.to}` : ''

  return (
    <section className="plan-panel" aria-labelledby="plan-mix-title">
      <h2 id="plan-mix-title">我的配置（做一次就够）</h2>
      <p className="plan-note">
        比例比买点重要得多：它决定了你要扛多大的跌幅。选一个你在最差那一年也不会卖掉的比例。
        历史表现不代表未来，这里只摆数据，不替你做决定。
      </p>
      <div className="plan-form">
        <label>每月金额 <input type="number" min={1} step={100} value={amount} onChange={(event) => setAmount(Number(event.target.value))} /></label>
        {PLAN_SYMBOLS.map((symbol) => (
          <label key={symbol}>{symbol} %
            <input type="number" min={0} max={100} step={10} value={weights[symbol]}
              onChange={(event) => setWeights({ ...weights, [symbol]: Math.max(0, Math.min(100, Math.round(Number(event.target.value) || 0))) })} />
          </label>
        ))}
        <button type="button" className="plan-primary" disabled={busy || total !== 100 || !(amount > 0)} onClick={() => onSave(amount, weights)}>
          保存为我的配置
        </button>
      </div>
      {total !== 100 && <p className="plan-error" role="alert">三只比例合计 {total}%，需要正好 100%。</p>}

      <div className="plan-table-scroll">
        <table>
          <thead>
            <tr><th>配置</th><th>区间 / 备注</th><th>年化</th><th>最大跌幅</th><th>最差 12 个月</th><th>最长回本</th></tr>
          </thead>
          <tbody>
            <tr className="plan-current-mix">
              <th scope="row">当前输入 · 近十年</th><td>{range(recent)}</td><StatsCells stats={recent} />
            </tr>
            <tr className="plan-current-mix">
              <th scope="row">当前输入 · 1986 起</th>
              <td>{long ? range(long) : weights.SMH > 0 ? 'SMH 没有 1986 年起的免费数据' : '长历史没取到'}</td>
              <StatsCells stats={long} />
            </tr>
            {PRESETS.map((preset) => {
              const presetRecent = mixStats(report.recent, preset.weights)
              const presetLong = mixStats(report.long, preset.weights)
              return (
                <tr key={preset.label}>
                  <th scope="row"><button type="button" className="plan-link" onClick={() => setWeights(preset.weights)}>{preset.label}</button></th>
                  <td>近十年{presetLong ? ` / 1986 起最大跌幅 ${pct(presetLong.maxDrawdownPct)}` : ''}</td>
                  <StatsCells stats={presetRecent} />
                </tr>
              )
            })}
          </tbody>
        </table>
      </div>
      <p className="plan-note">
        近十年 = SPY / QQQ / SMH 真实复权数据（2016 起，含 2020、2022 两次大跌）。
        1986 起 = 长历史代理：SPY 用美国全市场、QQQ 用纳斯达克 100 价格指数（不含分红），含 2000 年互联网泡沫和 2008 年。
        每月再平衡到目标比例。跌幅按月末收盘计算，盘中最深处会更深（例如 2020 年 3 月）。
        <strong>含 SMH 的配置只有近十年数据，不含 2000、2008 那样的大跌，风险被明显低估。</strong>
      </p>
    </section>
  )
}

export function PlanView({ report, onLog, onSave, busy, error }: {
  report: PlanReport; onLog: () => void; onSave: (amount: number, weights: Weights) => void; busy: boolean; error?: string
}) {
  return (
    <div className="plan-view">
      {report.warnings.map((warning) => <p key={warning} className="plan-warning" role="alert">{warning}</p>)}
      {error && <p className="plan-error" role="alert">{error}</p>}
      <ThisMonth report={report} onLog={onLog} busy={busy} />
      <Drawdowns report={report} />
      <MixExplorer key={report.plan?.id ?? 'new'} report={report} onSave={onSave} busy={busy} />
      <RotationLedger />
      <p className="plan-note">仅供个人研究，不构成投资建议。</p>
    </div>
  )
}

export function PlanWorkspace() {
  const [report, setReport] = useState<PlanReport>()
  const [error, setError] = useState<string>()
  const [busy, setBusy] = useState(false)
  const load = useCallback(async () => {
    try {
      const response = await fetch('/api/plan')
      const body = await response.json() as { success: boolean; data?: PlanReport; error?: { message: string } }
      if (!body.success || !body.data) throw new Error(body.error?.message ?? '读取失败')
      setReport(body.data)
      setError(undefined)
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : '读取失败')
    }
  }, [])
  useEffect(() => { void load() }, [load])

  const act = (path: string, body: unknown) => {
    setBusy(true)
    post(path, body).then(load).catch((caught: unknown) => setError(caught instanceof Error ? caught.message : '保存失败')).finally(() => setBusy(false))
  }

  if (!report) {
    return <div className="plan-workspace">{error ? <p className="plan-error" role="alert">我的定投不可用：{error}</p> : <p role="status">正在读取行情与长历史（首次约 5 秒）…</p>}</div>
  }
  return (
    <div className="plan-workspace">
      <PlanView report={report} busy={busy} error={error}
        onLog={() => act('/api/plan/log', {})}
        onSave={(monthlyAmount, weights) => act('/api/plan/settings', { monthlyAmount, weights })} />
    </div>
  )
}
