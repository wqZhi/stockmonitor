import { pathToFileURL } from 'node:url'

import { loadRuleConfig, type RuleConfig } from '../server/config/rules.ts'
import { AlpacaProvider } from '../server/providers/alpaca.ts'
import { replayVotes, REPLAY_METHOD_VERSION, type ReplayResult } from '../server/market/vote-replay.ts'

/**
 * Replays one or more rule versions over real history and prints their excess return
 * against passive SPY, so a rule change can be judged without waiting years for forward
 * samples.
 *
 * The comparison is in-sample by construction: v0.4's thresholds were chosen while
 * looking at this history. A poor result is therefore meaningful and a good one is not
 * — the report says so on every run rather than trusting the reader to remember.
 */
const REPLAY_SYMBOLS = ['SPY', 'QQQ', 'SMH', 'IWM', 'RSP', 'XLY', 'XLP', 'HYG', 'LQD'] as const

interface Variant { readonly label: string; readonly rules: RuleConfig }

/** The pre-v0.4 mapping, reconstructed for comparison only. */
function legacyRules(current: RuleConfig): RuleConfig {
  return { ...current, ruleVersion: 'v0.3-mvp（对照）', breadth: { buyThreshold: -1, sellThreshold: 1 } }
}

function formatSummary(result: ReplayResult, label: string): string {
  const lines = [`\n━━ ${label}  规则 ${result.ruleVersion}  回放 ${result.sessions} 个交易日  信号 ${result.episodes.length} 条`]
  lines.push(`   ${'方向'.padEnd(10)}${'周期'.padEnd(6)}${'样本'.padEnd(7)}${'信号%'.padEnd(9)}${'无条件持有%'.padEnd(13)}${'择时超额%'.padEnd(11)}${'vs SPY%'.padEnd(9)}择时为正`)
  for (const row of result.summary) {
    lines.push(`   ${row.direction.padEnd(10)}${String(row.horizon + 'd').padEnd(6)}${String(row.samples).padEnd(7)}`
      + `${String(row.avgReturnPct).padEnd(9)}${String(row.avgBuyHoldPct).padEnd(13)}${String(row.timingEdgePct).padEnd(11)}`
      + `${String(row.avgExcessVsSpyPct).padEnd(9)}${row.positiveTimingEdge}/${row.samples}`)
  }
  return lines.join('\n')
}

export async function runVoteReplay(argv: readonly string[] = process.argv.slice(2)): Promise<number> {
  let years = 3
  for (const arg of argv) {
    if (arg.startsWith('--years=')) years = Number(arg.slice('--years='.length))
    else {
      console.error(`[replay:votes] unknown argument: ${arg}`)
      console.error('用法：npm run replay:votes -- [--years=3]')
      return 2
    }
  }
  if (!Number.isFinite(years) || years <= 0 || years > 10) {
    console.error('[replay:votes] --years 必须在 1 到 10 之间')
    return 2
  }

  try {
    process.loadEnvFile?.('.env')
  } catch { /* .env is optional */ }

  const end = new Date(Date.now() - 16 * 60_000)
  const start = new Date(end.getTime() - years * 365 * 24 * 60 * 60 * 1_000)
  const provider = new AlpacaProvider({
    keyId: process.env.ALPACA_API_KEY_ID ?? process.env.ALPACA_KEY_ID,
    secretKey: process.env.ALPACA_API_SECRET_KEY ?? process.env.ALPACA_SECRET_KEY,
  })
  const bars = await provider.getBars([...REPLAY_SYMBOLS], '1Day', start, end)
  if (!bars.status.ok || !bars.data) {
    console.error(`[replay:votes] 行情不可用：${bars.status.message ?? '未知错误'}`)
    return 1
  }

  const current = loadRuleConfig()
  const variants: readonly Variant[] = [
    { label: '改动前', rules: legacyRules(current) },
    { label: '当前', rules: current },
  ]
  console.log(`回放窗口 ${start.toISOString().slice(0, 10)} → ${end.toISOString().slice(0, 10)}`)
  console.log(`方法版本 ${REPLAY_METHOD_VERSION}（纯日线；VWAP 只影响确认跃迁，不影响投票方向）`)
  for (const variant of variants) console.log(formatSummary(replayVotes(bars.data, variant.rules), variant.label))

  console.log('\n读法：「择时超额」= 信号日收益 − 同一标的在本窗口的无条件持有收益。')
  console.log('  这是唯一衡量择时能力的列。「vs SPY」在高 beta 标的上主要反映 beta 而非信号——')
  console.log('  本窗口内 SMH 相对 SPY 每 20 个交易日约领先 3%，与是否有信号无关。')
  console.log('\n⚠ 这不是样本外证据')
  console.log('  当前规则的阈值是对照同一段历史选定的，存在过拟合。')
  console.log('  结果不佳有参考价值；结果良好只代表"未被证伪"，不代表规则可泛化。')
  console.log('  纯日线回放不含盘中确认与冷却，与实盘状态机不完全一致。')
  return 0
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  runVoteReplay().then((code) => { process.exitCode = code })
}
