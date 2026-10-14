import { fetchFrenchCsv as frenchCsv } from '../server/providers/french.ts'
import {
  ALLOCATION_VERSION, parseFrenchMonthly, randomSignals, simulateAllocation, volMatchedWealth, type MonthlyData, type StrategyId,
} from '../server/dip/allocation.ts'

/**
 * Smart Allocation 对打定投市场：`npm run allocation:test`。
 * 数据每次从 Kenneth French 数据库现取（zip 只用 `unzip -p` 读到内存，不解压到磁盘）。
 * 判定口径事先写定：只看 1990–2026；风险对等期末资产 > 定投市场、夏普 > 市场、且夏普胜过 ≥190/200 次随机对照。
 */
const RANDOM_RUNS = 200

const industries = parseFrenchMonthly(await frenchCsv('10_Industry_Portfolios'))
const factors = parseFrenchMonthly(await frenchCsv('F-F_Research_Data_Factors'))
const factorByMonth = new Map(factors.rows.map((row) => [row.month, row.values]))
const rows = industries.rows.filter((row) => factorByMonth.has(row.month))
const mktIndex = factors.header.indexOf('Mkt-RF')
const rfIndex = factors.header.indexOf('RF')
const data: MonthlyData = {
  months: rows.map((row) => row.month),
  industries: rows.map((row) => row.values),
  market: rows.map((row) => factorByMonth.get(row.month)![mktIndex] + factorByMonth.get(row.month)![rfIndex]),
  riskFree: rows.map((row) => factorByMonth.get(row.month)![rfIndex]),
}

const at = (month: string) => {
  const index = data.months.indexOf(month)
  if (index < 0) throw new Error(`没有 ${month} 的数据`)
  return index
}
const periods: readonly [string, number, number][] = [
  ['全期', 12, data.months.length],
  ['1927–1989', 12, at('199001')],
  ['1990–今（判定段）', at('199001'), data.months.length],
  ['2000–今', at('200001'), data.months.length],
]
const strategies: readonly [StrategyId, string][] = [
  ['MKT', '定投市场（基准）'], ['IND_MOM', '行业动量 前3'], ['TSMOM', '市场趋势择时'], ['DUAL', '双动量'],
]
const money = (value: number) => `$${Math.round(value).toLocaleString('en-US')}`
const pad = (value: string, width: number) => value + ' '.repeat(Math.max(0, width - [...value].reduce((w, ch) => w + (ch.charCodeAt(0) > 255 ? 2 : 1), 0)))

console.log(`${ALLOCATION_VERSION}  Kenneth French 10 行业（市值加权、含分红）${data.months[0]}–${data.months.at(-1)}；成本 0.1%；不计税；随机对照 ×${RANDOM_RUNS}\n`)
for (const [label, start, end] of periods) {
  const benchmark = simulateAllocation(data, 'MKT', start, end)
  const riskFree = data.riskFree.slice(start, end)
  console.log(`━━ ${label}  ${data.months[start]} → ${data.months[end - 1]}  每月 $1,000，共投入 ${money(benchmark.contributed)}`)
  console.log(`   ${pad('策略', 18)}${pad('期末资产', 18)}${pad('风险对等后', 18)}${pad('年化', 9)}${pad('波动', 9)}${pad('夏普', 8)}${pad('最大回撤', 10)}夏普胜随机`)
  for (const [id, name] of strategies) {
    const result = id === 'MKT' ? benchmark : simulateAllocation(data, id, start, end)
    const matched = id === 'MKT' ? result.terminalWealth : volMatchedWealth(result.monthlyReturns, benchmark.monthlyReturns, riskFree)
    let beaten = '—'
    if (id !== 'MKT') {
      const randomSharpes = Array.from({ length: RANDOM_RUNS }, (_, seed) => simulateAllocation(data, id, start, end, randomSignals(data, start, end, seed + 1)).sharpe)
      beaten = `${randomSharpes.filter((sharpe) => sharpe < result.sharpe).length}/${RANDOM_RUNS}`
    }
    const edge = id === 'MKT' ? '' : ` (${matched >= benchmark.terminalWealth ? '+' : ''}${((matched / benchmark.terminalWealth - 1) * 100).toFixed(0)}%)`
    console.log(`   ${pad(name, 18)}${pad(money(result.terminalWealth), 18)}${pad(money(matched) + edge, 18)}${pad(result.cagrPct + '%', 9)}${pad(result.volatilityPct + '%', 9)}${pad(String(result.sharpe), 8)}${pad(result.maxDrawdownPct + '%', 10)}${beaten}`)
  }
  console.log('')
}
console.log('「风险对等后」= 把策略的超额收益缩放到与市场同等波动后重算期末资产（缩放系数为同区间事后值）。')
console.log('三个策略同时检验，存在多重检验：单个策略偶然过线的概率高于 5%。')
