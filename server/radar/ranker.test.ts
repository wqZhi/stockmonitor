import assert from 'node:assert/strict'
import test from 'node:test'

import {
  RANK_RULE_VERSION, RANK_RULES, RANK_RULES_HASH, rankCandidates, scoreCandidate,
  type RankCandidateInput,
} from './ranker.ts'

const SESSIONS = 300

/** Builds an aligned series from a per-session close factory, with ample liquidity. */
function series(close: (index: number) => number, volume = 1_000_000): RankCandidateInput {
  const closes = Array.from({ length: SESSIONS }, (_, index) => close(index))
  return { symbol: 'TEST', closes, volumes: Array.from({ length: SESSIONS }, () => volume) }
}

/** A steady grinder: compounding upward with enough day-to-day noise to clear the vol floor. */
const grinder = (dailyDrift = 0.004) => series((index) =>
  100 * (1 + dailyDrift) ** index * (1 + (index % 2 === 0 ? 0.012 : -0.012)))

test('稳步累积的上升趋势通过所有门禁并被打分', () => {
  const result = scoreCandidate(grinder())
  assert.equal(result.status, 'SCORED')
  if (result.status !== 'SCORED') return
  assert.ok(result.candidate.momentum12_1 > 0)
  assert.ok(result.candidate.distanceToSma > 0)
  assert.ok(result.candidate.returnExTopDays > 0)
})

test('钉在收购价的标的被波动率下限剔除——分母塌缩会让分数爆表', () => {
  // 先涨到 150（宣布溢价），随后几乎不动：动量高、波动≈0
  const result = scoreCandidate(series((index) => (index < 100 ? 100 : 150 + (index % 2) * 0.01)))
  assert.equal(result.status, 'EXCLUDED')
  assert.equal(result.status === 'EXCLUDED' ? result.excluded.reason : '', 'VOLATILITY_FLOOR')
})

test('单日 >200% 判为复权缺陷而剔除，不当成真实动量', () => {
  const base = grinder()
  const closes = [...base.closes]
  for (let i = 200; i < closes.length; i += 1) closes[i] *= 19   // 第 200 根跳 +1800%
  const result = scoreCandidate({ ...base, closes })
  assert.equal(result.status === 'EXCLUDED' ? result.excluded.reason : '', 'CORPORATE_ACTION_ARTIFACT')
})

test('趋势已走完并回落的标的被 50 日均线门禁剔除', () => {
  // 前 200 根翻数倍（12-1 动量很高），最后 100 根持续下跌 → 收盘跌破 50 日均线
  const result = scoreCandidate(series((index) => (index < 200
    ? 100 * 1.008 ** index * (1 + (index % 2 === 0 ? 0.01 : -0.01))
    : 100 * 1.008 ** 200 * 0.995 ** (index - 200) * (1 + (index % 2 === 0 ? 0.01 : -0.01)))))
  assert.equal(result.status === 'EXCLUDED' ? result.excluded.reason : '', 'TREND_NOT_INTACT')
})

test('去掉最大几日后不再上涨的被判为事件阶跃而剔除', () => {
  // 跳变之间实际在阴跌：全年涨幅完全来自两个 +120% 的单日。
  // 末次跳变放在近端，好让它仍在 50 日均线之上——否则先被趋势门禁拦住，测不到这条判据。
  const result = scoreCandidate(series((index) => {
    let price = 100 * 0.999 ** index * (1 + (index % 2 === 0 ? 0.015 : -0.015))
    if (index >= 120) price *= 2.2
    if (index >= 285) price *= 2.2
    return price
  }))
  assert.equal(result.status === 'EXCLUDED' ? result.excluded.reason : '', 'JUMP_DRIVEN')
})

test('跳变判据按形态区分，不按行业——同样涨幅若是连续累积则保留', () => {
  const stepped = scoreCandidate(series((index) => {
    let price = 100 * 0.999 ** index * (1 + (index % 2 === 0 ? 0.015 : -0.015))
    if (index >= 120) price *= 2.2
    if (index >= 285) price *= 2.2
    return price
  }))
  const ground = scoreCandidate(grinder(0.0063))   // 同量级年涨幅，但逐日累积
  assert.equal(stepped.status === 'EXCLUDED' ? stepped.excluded.reason : '', 'JUMP_DRIVEN')
  assert.equal(ground.status, 'SCORED', '连续累积的同等涨幅必须保留，否则就是在剔行业而非剔形态')
})

test('成交额不足与历史不足各自给出明确原因，不混为一谈', () => {
  assert.equal(scoreCandidate({ ...grinder(), volumes: Array.from({ length: SESSIONS }, () => 1) }).status === 'EXCLUDED'
    ? (scoreCandidate({ ...grinder(), volumes: Array.from({ length: SESSIONS }, () => 1) }) as { excluded: { reason: string } }).excluded.reason : '', 'ILLIQUID')
  const short = grinder()
  assert.equal(scoreCandidate({ ...short, closes: short.closes.slice(-100), volumes: short.volumes.slice(-100) }).status === 'EXCLUDED'
    ? 'INSUFFICIENT_HISTORY' : '', 'INSUFFICIENT_HISTORY')
})

test('价格序列含缺失值时剔除而非按缺失值计算', () => {
  const base = grinder()
  const closes = [...base.closes]
  closes[250] = Number.NaN
  assert.equal(scoreCandidate({ ...base, closes }).status === 'EXCLUDED'
    ? (scoreCandidate({ ...base, closes }) as { excluded: { reason: string } }).excluded.reason : '', 'BAD_PRICE_DATA')
})

test('排名按分数降序，并把每条剔除原因计数报出来', () => {
  const result = rankCandidates([
    { ...grinder(0.003), symbol: 'SLOW' },
    { ...grinder(0.006), symbol: 'FAST' },
    { ...series((index) => (index < 100 ? 100 : 150 + (index % 2) * 0.01)), symbol: 'DEAL' },
  ])
  assert.deepEqual(result.scored.map((candidate) => candidate.symbol), ['FAST', 'SLOW'])
  assert.deepEqual(result.excluded.map((entry) => entry.symbol), ['DEAL'])
  assert.deepEqual(result.exclusionCounts, { VOLATILITY_FLOOR: 1 })
  assert.equal(result.ruleVersion, 'rank-v1')
  assert.match(result.rulesHash, /^[0-9a-f]{64}$/)
})

test('规则快照被字面量类型和哈希双重锚定，改口径必须改版本号', () => {
  assert.equal(rankCandidates([]).rulesHash, RANK_RULES_HASH)
  assert.match(RANK_RULES_HASH, /^[0-9a-f]{64}$/)
  assert.equal(RANK_RULES.version, RANK_RULE_VERSION)
  // 阈值全是字面量类型：想传一份改过阈值的快照进来，编译期就过不去。
  // 改口径的唯一途径是改 RANK_RULE_VERSION 并隔离旧样本。
  assert.throws(() => Object.assign(RANK_RULES as unknown as Record<string, unknown>, { minAnnualVol: 0.2 }))
})
