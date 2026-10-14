import { useEffect, useState } from 'react'

import type { RotationReport } from '../../../server/dip/rotation-service'

const LABELS: Record<string, string> = { SPY_DCA: 'SPY 定投（基准）', IND_MOM: '行业动量 前3', TSMOM: '趋势择时', DUAL: '双动量' }
const money = (value: number) => `$${Math.round(value).toLocaleString('en-US')}`
const weightsText = (weights: Readonly<Record<string, number>>) =>
  Object.entries(weights).map(([symbol, weight]) => `${symbol} ${Math.round(weight * 100)}%`).join(' · ')

export function RotationLedgerView({ report }: { report: RotationReport }) {
  const started = report.recordedMonths.length > 0
  return (
    <section className="dip-backtest" aria-labelledby="rotation-title">
      <h2 id="rotation-title">行业轮动 · 前向账本</h2>
      <p className="dip-note">
        规则 {report.ruleVersion} 已冻结：百年回测里通过事先判定、但 2010 年后风险对等不再占优的那三条规则，
        换成可交易的 SPDR 行业 ETF。每月用上月末收盘决策、本月第一个交易日开盘成交，决策写入即不可改。
        账本从 {report.startMonth} 开始，没有一笔是事后补记的。
      </p>
      <p className="dip-note">
        复核点：12 个月看实现是否正常；36 个月（{report.startMonth.replace(/^(\d{4})/, (year) => String(Number(year) + 3))}）
        若三条规则的期末资产都不高于 SPY 定投，停止。期末资产未做风险对等：行业集中度更高，赢了也可能只是多担了风险。
      </p>
      <div className="dip-table-scroll">
        <table>
          <thead><tr><th>策略</th><th>已记录月数</th><th>总投入</th><th>当前资产</th><th>相对 SPY 定投</th></tr></thead>
          <tbody>
            {report.performance.map((row) => (
              <tr key={row.strategy}>
                <th scope="row">{LABELS[row.strategy]}</th>
                <td>{row.months}</td>
                <td>{started ? money(row.contributed) : '—'}</td>
                <td>{started ? money(row.wealth) : '—'}</td>
                <td className={row.edgePct === null ? '' : row.edgePct < 0 ? 'dip-negative' : 'dip-positive'}>
                  {row.edgePct === null ? '—' : `${row.edgePct > 0 ? '+' : ''}${row.edgePct.toFixed(2)}%`}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <dl className="rotation-weights">
        {report.latest && (['IND_MOM', 'TSMOM', 'DUAL'] as const).map((strategy) => (
          <div key={`latest-${strategy}`}><dt>{report.latest!.month} 持仓 · {LABELS[strategy]}</dt><dd>{weightsText(report.latest!.weights[strategy])}</dd></div>
        ))}
        {(['IND_MOM', 'TSMOM', 'DUAL'] as const).map((strategy) => (
          <div key={`preview-${strategy}`}><dt>{report.preview.forMonth} 预览 · {LABELS[strategy]}</dt><dd>{weightsText(report.preview.weights[strategy])}</dd></div>
        ))}
      </dl>
      <p className="dip-note">预览按截至 {report.preview.asOf} 的价格计算，月底前会变；以月末收盘为准。</p>
    </section>
  )
}

export function RotationLedger() {
  const [state, setState] = useState<{ report?: RotationReport; error?: string }>({})
  useEffect(() => {
    let cancelled = false
    fetch('/api/rotation')
      .then(async (response) => {
        const body = await response.json() as { success: boolean; data?: RotationReport; error?: { message: string } }
        if (!body.success || !body.data) throw new Error(body.error?.message ?? '读取失败')
        if (!cancelled) setState({ report: body.data })
      })
      .catch((error: unknown) => { if (!cancelled) setState({ error: error instanceof Error ? error.message : '读取失败' }) })
    return () => { cancelled = true }
  }, [])
  if (state.error) return <p className="dip-backtest dip-error" role="alert">行业轮动账本不可用：{state.error}</p>
  if (!state.report) return <p className="dip-backtest" role="status">正在读取行业轮动账本…</p>
  return <RotationLedgerView report={state.report} />
}
