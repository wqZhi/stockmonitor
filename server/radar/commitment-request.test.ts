import assert from 'node:assert/strict'
import test from 'node:test'

import { CommitmentRequestError, parseAppendEvent, parseCreateCommitment } from './commitment-request.ts'

const OPTIONS = {
  detector: 'rank-v1',
  detectorVersion: 'rank-v1',
  committedAt: '2026-09-11T20:30:00.000Z',
  latestSessionDate: '2026-09-11',
} as const

const body = (overrides: Readonly<Record<string, unknown>> = {}) => ({
  requestId: 'req-01HQZX9K2M4P',
  ticker: 'MU',
  protocol: 'LONG',
  entrySessionDate: '2026-09-11',
  entryPrice: 977.41,
  thesis: '内存周期仍在加速，同业同步确认',
  invalidation: '合约价格连续两季下行，或同业指引转负',
  exitRule: { kind: 'BELOW_SMA', sessions: 50, consecutive: 3 },
  reviewIntervalDays: 90,
  ...overrides,
})

const field = (fn: () => unknown): string => {
  try { fn() } catch (error) {
    if (error instanceof CommitmentRequestError) return error.field
    throw error
  }
  throw new Error('应当抛错但没有')
}

test('合法请求解析出可直接落库的承诺', () => {
  const input = parseCreateCommitment(body(), OPTIONS)
  assert.equal(input.ticker, 'MU')
  assert.equal(input.detector, 'rank-v1')
  assert.deepEqual(input.exitRule, { kind: 'BELOW_SMA', sessions: 50, consecutive: 3 })
  assert.deepEqual(input.candidateSnapshot, {})
})

test('相同 requestId 推出相同主键，重复提交会撞主键而不是多写一条冻结记录', () => {
  const first = parseCreateCommitment(body(), OPTIONS)
  const second = parseCreateCommitment(body(), { ...OPTIONS, committedAt: '2026-09-11T20:31:00.000Z' })
  assert.equal(first.id, second.id, '账本不可删除，重复提交必须落在同一行上')

  const other = parseCreateCommitment(body({ requestId: 'req-different-000' }), OPTIONS)
  assert.notEqual(other.id, first.id)
})

test('缺论点或缺失效条件被拒，并指出是哪个字段', () => {
  assert.equal(field(() => parseCreateCommitment(body({ thesis: '  ' }), OPTIONS)), 'thesis')
  assert.equal(field(() => parseCreateCommitment(body({ invalidation: undefined }), OPTIONS)), 'invalidation')
})

test('未知字段被拒，不静默忽略', () => {
  assert.equal(field(() => parseCreateCommitment(body({ positionSize: 20000 }), OPTIONS)), 'positionSize',
    '金额字段必须被明确拒绝——仓位规模归个性化决策')
})

test('进场日不能晚于最近交易日', () => {
  assert.equal(field(() => parseCreateCommitment(body({ entrySessionDate: '2026-09-12' }), OPTIONS)), 'entrySessionDate')
})

test('出场规则越界时报在 exitRule 字段上，并带上原因', () => {
  assert.equal(field(() => parseCreateCommitment(body({ exitRule: { kind: 'HARD_STOP_PCT', dropPct: 0 } }), OPTIONS)), 'exitRule')
  assert.equal(field(() => parseCreateCommitment(body({ exitRule: { kind: 'MAGIC' } }), OPTIONS)), 'exitRule')
})

test('价格、复核间隔、协议、代码的非法值各自被拒', () => {
  assert.equal(field(() => parseCreateCommitment(body({ entryPrice: 0 }), OPTIONS)), 'entryPrice')
  assert.equal(field(() => parseCreateCommitment(body({ entryPrice: '977.41' }), OPTIONS)), 'entryPrice')
  assert.equal(field(() => parseCreateCommitment(body({ reviewIntervalDays: 90.5 }), OPTIONS)), 'reviewIntervalDays')
  assert.equal(field(() => parseCreateCommitment(body({ reviewIntervalDays: 0 }), OPTIONS)), 'reviewIntervalDays')
  assert.equal(field(() => parseCreateCommitment(body({ protocol: 'DAYTRADE' }), OPTIONS)), 'protocol')
  assert.equal(field(() => parseCreateCommitment(body({ ticker: 'not a symbol' }), OPTIONS)), 'ticker')
})

const eventContext = {
  commitmentId: 'commit-MU-2026-09-11-abc123',
  occurredAt: '2026-12-21T21:00:00.000Z',
  latestSessionDate: '2026-12-21',
} as const

test('HTTP 不接受 EXIT_RULE_TRIGGERED——界面不能声称系统做过没做的检查', () => {
  const error = field(() => parseAppendEvent({ kind: 'EXIT_RULE_TRIGGERED' }, eventContext))
  assert.equal(error, 'kind')
  assert.throws(() => parseAppendEvent({ kind: 'EXIT_RULE_TRIGGERED' }, eventContext), /只能由每日检查写入/)
})

test('复核必须带论点方向（四值），平仓不得带论点方向', () => {
  assert.equal(field(() => parseAppendEvent({ kind: 'REVIEW' }, eventContext)), 'thesisDirection')
  assert.equal(field(() => parseAppendEvent({ kind: 'REVIEW', thesisDirection: 'MAYBE' }, eventContext)), 'thesisDirection')
  assert.equal(field(() => parseAppendEvent({ kind: 'CLOSED', thesisDirection: 'BROKEN' }, eventContext)), 'thesisDirection')

  const review = parseAppendEvent({ kind: 'REVIEW', thesisDirection: 'WEAKENED', note: '估值扩张' }, eventContext)
  assert.equal(review.thesisDirection, 'WEAKENED')
  assert.equal(review.commitmentId, eventContext.commitmentId)
})

test('事件日期不能晚于最近交易日，价格必须为正', () => {
  assert.equal(field(() => parseAppendEvent({ kind: 'CLOSED', sessionDate: '2026-12-22' }, eventContext)), 'sessionDate')
  assert.equal(field(() => parseAppendEvent({ kind: 'CLOSED', price: -1 }, eventContext)), 'price')
})

test('进场日必须是真实交易日——冻结后改不了，不能造出永远无法检查的承诺', () => {
  // 2026-08-01 是周六：日线不存在，出场检查会永久报数据不足
  assert.equal(field(() => parseCreateCommitment(body({ entrySessionDate: '2026-08-01' }), OPTIONS)), 'entrySessionDate')
  assert.throws(() => parseCreateCommitment(body({ entrySessionDate: '2026-08-01' }), OPTIONS), /不是 NYSE 交易日/)
  // 2026-08-03 是周一，应当通过
  assert.equal(parseCreateCommitment(body({ entrySessionDate: '2026-08-03' }), OPTIONS).entrySessionDate, '2026-08-03')
})
