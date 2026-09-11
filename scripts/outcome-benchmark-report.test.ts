import assert from 'node:assert/strict'
import test from 'node:test'

import { formatReport, MINIMUM_SAMPLE_FOR_REVIEW } from './outcome-benchmark-report.ts'

const ROW = {
  ruleVersion: 'v0.3-mvp', horizon: '1d', direction: 'BUY', samples: 40,
  avgReturn: -0.542, avgSpyReturn: -0.153, avgExcess: -0.389, positiveExcess: 12,
}

test('an empty ledger points at the backfill instead of printing an empty table', () => {
  const output = formatReport([], { resolved: 0, benchmarked: 0, signals: 0 })
  assert.match(output, /没有带基准的结果/)
  assert.match(output, /backfill:benchmark/)
})

test('sample adequacy is judged on distinct signals, not on outcome rows', () => {
  const belowThreshold = formatReport([ROW], { resolved: 216, benchmarked: 216, signals: 76 })
  assert.match(belowThreshold, /独立信号仅 76 个/, '216 条结果行不得掩盖 76 个信号的真实样本量')
  assert.match(belowThreshold, /不是三次独立观测/)

  const atThreshold = formatReport([ROW], {
    resolved: 900, benchmarked: 900, signals: MINIMUM_SAMPLE_FOR_REVIEW,
  })
  assert.doesNotMatch(atThreshold, /低于人工复核门槛/)
})

test('every report refuses to imply a verdict, whatever the numbers say', () => {
  const output = formatReport([ROW], { resolved: 216, benchmarked: 216, signals: 76 })
  assert.match(output, /不构成胜率、统计显著性或交易依据/)
  assert.match(output, /无法区分规则效果与当期行情/)
  assert.match(output, /超额为负不代表规则必然失效/, '负超额同样不得被读成结论')
})

test('the table reports the signal, the benchmark and the gap side by side', () => {
  const output = formatReport([ROW], { resolved: 216, benchmarked: 216, signals: 76 })
  const line = output.split('\n').find((row) => row.startsWith('v0.3-mvp'))
  assert.ok(line !== undefined, '应有一行数据')
  for (const value of ['-0.542', '-0.153', '-0.389', '12/40']) {
    assert.ok(line.includes(value), `缺少 ${value}`)
  }
})
