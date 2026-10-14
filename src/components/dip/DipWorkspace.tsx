import { useEffect, useState } from 'react'

import type { DipReport, DipSymbolReport } from '../../../server/dip/dip-plan'
import { RotationLedger } from './RotationLedger'

const money = (value: number) => `$${Math.round(value).toLocaleString('en-US')}`
const pct = (value: number) => `${value > 0 ? '+' : ''}${value.toFixed(2)}%`

export function actionLabel(report: DipSymbolReport): string {
  const { today } = report
  if (today.action === 'ADD') return `加仓 · 第 ${today.tiersTriggered} 档`
  if (today.action === 'IN_TIER') return `已在第 ${today.tiersTriggered} 档 · 今天不用再加`
  return '正常定投'
}

/** 从数据算出结论，不写死：回测输赢一变，这句话跟着变。 */
export function verdict(symbols: readonly DipSymbolReport[], longHistory?: DipSymbolReport): string {
  const head = shortVerdict(symbols)
  if (!longHistory) return head
  const { backtest } = longHistory
  const word = backtest.edgePct < 0 ? '同样跑输' : '跑赢'
  return `${head} 纳斯达克 100 长历史 ${backtest.start.slice(0, 4)}–${backtest.end.slice(0, 4)}${backtest.start < '2000' ? '（含 2000、2008）' : ''}${word}：${pct(backtest.edgePct)}。`
}

function shortVerdict(symbols: readonly DipSymbolReport[]): string {
  const losers = symbols.filter((item) => item.backtest.edgePct < 0)
  const detail = symbols.map((item) => `${item.symbol} ${pct(item.backtest.edgePct)}`).join('，')
  const span = symbols[0] ? `${symbols[0].backtest.start.slice(0, 4)}–${symbols[0].backtest.end.slice(0, 4)}` : ''
  if (losers.length === symbols.length) return `回测 ${span}：三只全部跑输纯定投（${detail}）。这个提醒目前没有证明能比定投多赚。`
  if (losers.length === 0) return `回测 ${span}：三只全部跑赢纯定投（${detail}）。但这是同一段历史上的结果，不是前向证据。`
  return `回测 ${span}：有输有赢（${detail}），没有一致优势。`
}

function TodayCard({ report }: { report: DipSymbolReport }) {
  const { today } = report
  return (
    <article className={`dip-card dip-action-${today.action.toLowerCase()}`}>
      <header>
        <strong>{report.symbol}</strong>
        <span>{today.date} · {today.close.toFixed(2)}</span>
      </header>
      <h2>{actionLabel(report)}</h2>
      {today.action === 'ADD' && today.deployShareOfReserve !== undefined && (
        <p className="dip-card-instruction">动用加仓储备的 {Math.round(today.deployShareOfReserve * 100)}%</p>
      )}
      <dl>
        <div><dt>距 52 周高点</dt><dd>{pct(today.drawdownPct)}</dd></div>
        <div><dt>52 周高点</dt><dd>{today.high.toFixed(2)}</dd></div>
        <div>
          <dt>下一档</dt>
          <dd>{today.nextTierPct !== undefined ? `−${today.nextTierPct}% · ${today.nextTierPrice?.toFixed(2)}` : '已是最后一档'}</dd>
        </div>
        {today.lastEvent && <div><dt>本轮上次加仓</dt><dd>{today.lastEvent.date}（第 {today.lastEvent.tier} 档）</dd></div>}
      </dl>
      <p className="dip-card-tiers">档位：{report.tiers.map((tier) => `−${tier}%`).join(' / ')}</p>
    </article>
  )
}

export function DipView({ report }: { report: DipReport }) {
  return (
    <div className="dip-view">
      <section className="dip-intro">
        <h1>加仓提醒</h1>
        <p>
          每月定投照常。每月预算的 {Math.round(report.reserveShare * 100)}% 存进加仓储备；
          价格距 52 周高点的回撤第一次穿过某一档时，提醒你动用储备。创新高后档位重置。
        </p>
        <p className="dip-verdict" role="status">{verdict(report.symbols, report.longHistory)}</p>
      </section>

      <section className="dip-cards" aria-label="今天">
        {report.symbols.map((item) => <TodayCard key={item.symbol} report={item} />)}
      </section>

      <section className="dip-backtest">
        <h2>回测：定投 + 加码 vs 纯定投</h2>
        <p className="dip-note">
          两边每月拿到同一笔 $1,000 预算。纯定投全部买入；加码策略没花出去的储备
          {report.cashRateSource === 'DTB3' ? '按 3 个月国库券利率（FRED DTB3）逐日计息' : '没取到利率，按 0 利息计（对加码偏不利）'}，计入期末价值。
          SPY / QQQ / SMH 用 Alpaca 复权日线（2016 起）；NDX 是 FRED 纳斯达克 100 价格指数（1986 起，不含分红，两边同样不含）。
        </p>
        <div className="dip-table-scroll">
          <table>
            <thead>
              <tr><th>标的</th><th>区间</th><th>总投入</th><th>纯定投</th><th>定投 + 加码</th><th>差额</th><th>加仓次数</th><th>储备利息</th><th>未用储备</th></tr>
            </thead>
            <tbody>
              {[...report.symbols, ...(report.longHistory ? [report.longHistory] : [])].map(({ symbol, backtest }) => (
                <tr key={symbol}>
                  <th scope="row">{symbol}</th>
                  <td>{backtest.start} → {backtest.end}</td>
                  <td>{money(backtest.contributed)}</td>
                  <td>{money(backtest.dcaValue)}</td>
                  <td>{money(backtest.dipValue)}</td>
                  <td className={backtest.edgePct < 0 ? 'dip-negative' : 'dip-positive'}>{pct(backtest.edgePct)}</td>
                  <td>{backtest.events.length}</td>
                  <td>{money(backtest.interestEarned)}</td>
                  <td>{money(backtest.idleCash)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        {report.longHistoryError && <p className="dip-note">长历史回测不可用：{report.longHistoryError}</p>}
        {[...report.symbols, ...(report.longHistory ? [report.longHistory] : [])].map(({ symbol, backtest }) => (
          <details key={symbol} className="dip-events">
            <summary>{symbol} 历次加仓（{backtest.events.length}）</summary>
            <ul>
              {backtest.events.map((event) => (
                <li key={`${event.date}-${event.tier}`}>{event.date} · 第 {event.tier} 档 · 回撤 {pct(event.drawdownPct)} · 投入 {money(event.amount)}</li>
              ))}
            </ul>
          </details>
        ))}
      </section>
    </div>
  )
}

export function DipWorkspace() {
  const [state, setState] = useState<{ report?: DipReport; error?: string }>({})
  useEffect(() => {
    let cancelled = false
    fetch('/api/dip')
      .then(async (response) => {
        const body = await response.json() as { success: boolean; data?: DipReport; error?: { message: string } }
        if (!body.success || !body.data) throw new Error(body.error?.message ?? '读取失败')
        if (!cancelled) setState({ report: body.data })
      })
      .catch((error: unknown) => { if (!cancelled) setState({ error: error instanceof Error ? error.message : '读取失败' }) })
    return () => { cancelled = true }
  }, [])

  return (
    <div className="dip-workspace">
      <RotationLedger />
      {state.error
        ? <p className="dip-error" role="alert">加仓提醒不可用：{state.error}</p>
        : state.report ? <DipView report={state.report} /> : <p role="status">正在读取行情与 1986 年以来的长历史（首次约 5 秒）…</p>}
    </div>
  )
}
