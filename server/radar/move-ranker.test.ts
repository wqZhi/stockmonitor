import assert from 'node:assert/strict'
import test from 'node:test'

import {
  MOVE_RULES, MOVE_RULES_HASH, MOVE_RULE_VERSION, percentile, rankMoveCandidates,
  type MoveCandidateInput,
} from './move-ranker.ts'

const SESSIONS = 300

function series(
  close: (index: number) => number,
  volume: (index: number) => number = () => 1_000_000,
): Omit<MoveCandidateInput, 'symbol'> {
  return {
    closes: Array.from({ length: SESSIONS }, (_, index) => close(index)),
    volumes: Array.from({ length: SESSIONS }, (_, index) => volume(index)),
  }
}

/** 下行 300 天后价格只剩两成，成交量要够大才不会先被流动性门槛剔掉。 */
const faller = (symbol: string) => ({
  symbol,
  ...series(
    (index) => 100 * 0.995 ** index * (1 + (index % 2 === 0 ? 0.01 : -0.01)),
    () => 5_000_000,
  ),
})

/** Rising, at its high, with volume picking up on the last bar. */
const mover = (symbol: string, drift = 0.004) => ({
  symbol,
  ...series(
    (index) => 100 * (1 + drift) ** index * (1 + (index % 2 === 0 ? 0.01 : -0.01)),
    (index) => index === SESSIONS - 1 ? 3_000_000 : 1_000_000,
  ),
})

const reasonOf = (result: ReturnType<typeof rankMoveCandidates>, symbol: string) =>
  result.excluded.find((entry) => entry.symbol === symbol)?.reason

test('规则快照带版本与哈希，改口径必须改版本号', () => {
  assert.equal(MOVE_RULES.version, MOVE_RULE_VERSION)
  assert.match(MOVE_RULES_HASH, /^[0-9a-f]{64}$/)
  assert.equal(rankMoveCandidates([]).rulesHash, MOVE_RULES_HASH)
})

test('四个读数都描述当下，不含 252 日动量', () => {
  const result = rankMoveCandidates([mover('UP')])
  const readings = result.scored[0]?.readings
  assert.deepEqual(Object.keys(readings ?? {}).sort(),
    ['advUsd', 'proximityToHigh', 'relativeVolume', 'return20', 'volatilityExpansion'])
  assert.ok((readings?.relativeVolume ?? 0) > 2, '最后一根量放大三倍，量比应明显大于 1')
  assert.ok((readings?.proximityToHigh ?? 0) > 0.97, '持续上行的标的应贴近年内高点')
})

test('20 日窗口内没有上行的被剔除——这个 detector 排的是当下的强度', () => {
  const result = rankMoveCandidates([mover('UP'), faller('DOWN')])
  assert.equal(reasonOf(result, 'DOWN'), 'NOT_RISING')
  assert.deepEqual(result.scored.map((entry) => entry.symbol), ['UP'])
})

test('与 rank-v1 同一条理由：单日 >200% 判为复权缺陷', () => {
  const base = mover('ARTIFACT')
  const closes = [...base.closes]
  for (let i = 200; i < closes.length; i += 1) closes[i] *= 19
  const result = rankMoveCandidates([{ ...base, closes }])
  assert.equal(reasonOf(result, 'ARTIFACT'), 'CORPORATE_ACTION_ARTIFACT')
})

test('流动性与历史不足各自给出明确原因', () => {
  const thin = { symbol: 'THIN', ...series((index) => 100 * 1.004 ** index * (1 + (index % 2 === 0 ? 0.01 : -0.01)), () => 1) }
  const short = mover('SHORT')
  const result = rankMoveCandidates([
    thin,
    { symbol: 'SHORT', closes: short.closes.slice(-100), volumes: short.volumes.slice(-100) },
  ])
  assert.equal(reasonOf(result, 'THIN'), 'ILLIQUID')
  assert.equal(reasonOf(result, 'SHORT'), 'INSUFFICIENT_HISTORY')
})

test('分数是四个分位的均值，所以必须整批计算——单只标的没有分位', () => {
  const strong = mover('STRONG', 0.006)
  const weak = mover('WEAK', 0.0005)
  const both = rankMoveCandidates([strong, weak])
  assert.deepEqual(both.scored.map((entry) => entry.symbol), ['STRONG', 'WEAK'])
  assert.ok(both.scored[0].score > both.scored[1].score)

  const alone = rankMoveCandidates([weak])
  assert.equal(alone.scored[0]?.score, 100, '独自成池时它就是每一项的最高分位')
})

test('剔除原因带计数，名单外的东西也要能解释', () => {
  const result = rankMoveCandidates([mover('UP'), faller('DOWN')])
  assert.deepEqual(result.exclusionCounts, { NOT_RISING: 1 })
})

test('分位函数：并列取最高，空池为 0', () => {
  assert.equal(percentile([1, 2, 3, 4], 4), 100)
  assert.equal(percentile([1, 2, 3, 4], 1), 25)
  assert.equal(percentile([5, 5], 5), 100, '并列在池顶')
  assert.equal(percentile([], 1), 0)
})
