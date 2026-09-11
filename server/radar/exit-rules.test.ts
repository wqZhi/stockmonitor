import assert from 'node:assert/strict'
import test from 'node:test'

import { evaluateExitRule, parseExitRule, type ExitRule } from './exit-rules.ts'

const series = (...closes: readonly number[]) => closes
const evaluate = (rule: ExitRule, closes: readonly number[], entryIndex: number, entryPrice = closes[entryIndex]) =>
  evaluateExitRule({ rule, entryPrice, closes, entryIndex })

test('硬止损在收盘跌破认赔线时触发，并指出是哪一根', () => {
  const result = evaluate({ kind: 'HARD_STOP_PCT', dropPct: 25 }, series(100, 95, 80, 74), 0)
  assert.equal(result.status, 'TRIGGERED')
  assert.equal(result.status === 'TRIGGERED' ? result.sessionIndex : -1, 3)
})

test('硬止损不看进场前的价格——进场之前跌过不算触发', () => {
  // 进场前从 200 跌到 100，进场后一路上行：认赔线必须以进场价为基准
  const result = evaluate({ kind: 'HARD_STOP_PCT', dropPct: 25 }, series(200, 100, 110, 130), 1)
  assert.equal(result.status, 'NOT_TRIGGERED')
})

test('跟踪止损以进场后最高价为基准，而不是进场价', () => {
  // 100 进场 → 涨到 200 → 回落到 140：自进场 +40%，但自最高 -30%
  const result = evaluate({ kind: 'TRAILING_HIGH_PCT', dropPct: 25 }, series(100, 200, 140), 0)
  assert.equal(result.status, 'TRIGGERED', '赢家规则必须在从高点回撤时触发，否则右尾无保护')
  const hard = evaluate({ kind: 'HARD_STOP_PCT', dropPct: 25 }, series(100, 200, 140), 0)
  assert.equal(hard.status, 'NOT_TRIGGERED', '同一段行情对硬止损不应触发')
})

test('均线规则要求连续天数，单日跌破不触发', () => {
  const closes = [...Array.from({ length: 10 }, () => 100), 90, 101, 90, 90]
  const single = evaluate({ kind: 'BELOW_SMA', sessions: 5, consecutive: 2 }, closes, 9, 100)
  assert.equal(single.status, 'TRIGGERED')
  assert.equal(single.status === 'TRIGGERED' ? single.sessionIndex : -1, 13, '应在第二个连续日触发，不在首个跌破日')

  const oneDayOnly = evaluate({ kind: 'BELOW_SMA', sessions: 5, consecutive: 2 }, [...Array.from({ length: 10 }, () => 100), 90, 101], 9, 100)
  assert.equal(oneDayOnly.status, 'NOT_TRIGGERED', '跌破一日又收回不应触发')
})

test('均线历史不足时报数据不足，绝不当成未触发', () => {
  const result = evaluate({ kind: 'BELOW_SMA', sessions: 50, consecutive: 3 }, series(100, 99, 98), 0)
  assert.equal(result.status, 'INSUFFICIENT_DATA',
    '静默返回未触发会让规则悄悄失效，而界面显示一切正常')
})

test('价格序列有缺口或进场价无效时报数据不足', () => {
  assert.equal(evaluateExitRule({ rule: { kind: 'HARD_STOP_PCT', dropPct: 20 }, entryPrice: 100, closes: [100, Number.NaN, 70], entryIndex: 0 }).status, 'INSUFFICIENT_DATA')
  assert.equal(evaluateExitRule({ rule: { kind: 'HARD_STOP_PCT', dropPct: 20 }, entryPrice: 0, closes: [100, 70], entryIndex: 0 }).status, 'INSUFFICIENT_DATA')
  assert.equal(evaluateExitRule({ rule: { kind: 'HARD_STOP_PCT', dropPct: 20 }, entryPrice: 100, closes: [100, 70], entryIndex: 5 }).status, 'INSUFFICIENT_DATA')
})

test('NONE 是合法选择：长期协议可以不设价格出场，只按论点复核', () => {
  const result = evaluate({ kind: 'NONE' }, series(100, 40, 10), 0)
  assert.equal(result.status, 'NOT_TRIGGERED')
  assert.match(result.reason, /论点复核/)
})

test('规则解析拒绝越界或缺参的输入，不替用户补默认值', () => {
  assert.deepEqual(parseExitRule({ kind: 'HARD_STOP_PCT', dropPct: 25 }), { kind: 'HARD_STOP_PCT', dropPct: 25 })
  assert.deepEqual(parseExitRule({ kind: 'BELOW_SMA', sessions: 50, consecutive: 3 }), { kind: 'BELOW_SMA', sessions: 50, consecutive: 3 })
  for (const bad of [
    { kind: 'HARD_STOP_PCT' }, { kind: 'HARD_STOP_PCT', dropPct: 0 }, { kind: 'HARD_STOP_PCT', dropPct: 100 },
    { kind: 'BELOW_SMA', sessions: 50 }, { kind: 'BELOW_SMA', sessions: 3, consecutive: 2 },
    { kind: 'BELOW_SMA', sessions: 50, consecutive: 0 }, { kind: 'MAGIC' }, null, 'HARD_STOP_PCT',
  ]) {
    assert.throws(() => parseExitRule(bad), `应拒绝: ${JSON.stringify(bad)}`)
  }
})
