import { AlpacaProvider } from '../server/providers/alpaca.ts'
import { FredProvider } from '../server/providers/fred.ts'
import {
  SMART_ENTRY_VERSION, entryScores, scoreBuckets, shuffled, simulateSmartEntry, type EntryBar, type EntryResult,
} from '../server/dip/smart-entry.ts'

/**
 * Smart Entry v1 对打定投：`npm run smart:entry`。
 * ETF 用 Alpaca 复权日线（2016 起，宽度 = RSP/SPY）；长历史用 FRED 纳斯达克 100（只有收盘价、无宽度）。
 * 随机对照：把真实分数的时间顺序打乱 200 次，分布不变、择时信息摧毁。
 */
const SHUFFLES = 200

try { process.loadEnvFile?.('.env') } catch { /* optional */ }

const fred = new FredProvider(process.env.FRED_API_KEY)
const [rates, vix, ndx] = await Promise.all([
  fred.getSeries('DTB3', '1985-01-01'), fred.getSeries('VIXCLS', '1990-01-01'), fred.getSeries('NASDAQ100', '1986-01-01'),
])
const alpaca = await new AlpacaProvider({ keyId: process.env.ALPACA_API_KEY_ID, secretKey: process.env.ALPACA_API_SECRET_KEY })
  .getBars(['SPY', 'QQQ', 'SMH', 'RSP'], '1Day', new Date('2016-01-01'), new Date(Date.now() - 16 * 60_000))
if (!alpaca.data) throw new Error(`Alpaca 不可用：${alpaca.status.message}`)

const vixByDate = new Map(vix.map((row) => [row.date, row.value]))
const rspByDate = new Map(alpaca.data.RSP.map((bar) => [bar.timestamp.slice(0, 10), bar.close]))
const spyByDate = new Map(alpaca.data.SPY.map((bar) => [bar.timestamp.slice(0, 10), bar.close]))

const datasets: Record<string, EntryBar[]> = {}
for (const symbol of ['SPY', 'QQQ', 'SMH']) {
  datasets[`${symbol} 2016–`] = alpaca.data[symbol].map((bar) => {
    const date = bar.timestamp.slice(0, 10)
    const rsp = rspByDate.get(date)
    const spy = spyByDate.get(date)
    return { date, open: bar.open, close: bar.close, vix: vixByDate.get(date), ...(rsp && spy ? { breadth: rsp / spy } : {}) }
  })
}
// FRED 只有收盘价：开盘价用当天收盘代替，等于「信号次日收盘成交」。
datasets['NDX 1990–（无宽度）'] = ndx.filter((row) => row.date >= '1990-01-01').map((row) => ({ date: row.date, open: row.value, close: row.value, vix: vixByDate.get(row.date) }))

const sign = (value: number) => `${value >= 0 ? '+' : ''}${value.toFixed(2)}%`
console.log(`${SMART_ENTRY_VERSION}  参数事先定死，无调参；信号次日开盘成交；现金按 DTB3 计息\n`)

for (const [name, bars] of Object.entries(datasets)) {
  const totals = entryScores(bars).map((score) => score?.total)
  const real: EntryResult = simulateSmartEntry(bars, totals, rates)
  const first = totals.findIndex((score) => score !== undefined)
  const randomEdges = Array.from({ length: SHUFFLES }, (_, seed) =>
    simulateSmartEntry(bars, [...totals.slice(0, first), ...shuffled(totals.slice(first), seed + 1)], rates).edgePct,
  ).sort((left, right) => left - right)
  const beaten = randomEdges.filter((edge) => edge < real.edgePct).length
  const buckets = scoreBuckets(bars, totals)

  console.log(`━━ ${name}  ${real.start} → ${real.end}  总投入 $${real.contributed.toLocaleString()}`)
  console.log(`   期末资产   定投 $${real.dcaWealth.toLocaleString()}   Smart $${real.smartWealth.toLocaleString()}   差额 ${sign(real.edgePct)}`)
  console.log(`   XIRR       定投 ${real.dcaXirrPct}%   Smart ${real.smartXirrPct}%`)
  console.log(`   平均成本   定投 ${real.dcaAverageCost}   Smart ${real.smartAverageCost}   平均闲置现金 $${real.averageCash}   平均等待 ${real.averageWaitDays} 天`)
  console.log(`   随机打乱分数 ×${SHUFFLES}：中位 ${sign(randomEdges[SHUFFLES / 2])}，5%–95% [${sign(randomEdges[10])}, ${sign(randomEdges[189])}]；真实分数胜过 ${beaten}/${SHUFFLES}`)
  console.log(`   分数分组 → 之后 20 日收益（无条件 ${sign(buckets.unconditionalPct)}）`)
  for (const bucket of buckets.buckets) console.log(`     ${bucket.label.padEnd(7)} 样本 ${String(bucket.samples).padEnd(6)} ${bucket.meanForward20Pct === null ? '—' : sign(bucket.meanForward20Pct)}`)
  console.log('')
}
console.log('读法：差额 > 0 且真实分数胜过 ≥190/200 次随机打乱，才算信号本身有用；')
console.log('分组须随分数单调上升。20 日窗口相互重叠，样本数 ÷ 20 才是独立观察数。')
