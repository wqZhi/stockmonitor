import assert from 'node:assert/strict'
import test from 'node:test'

import { openSignalDatabase } from './database.ts'
import {
  appendCommitmentEvent, listCommitments, recordCommitment, recordCommitmentAdd, recordCommitmentCheck,
  type RecordCommitmentInput,
} from './radar-commitment-repository.ts'

const base: RecordCommitmentInput = {
  id: 'commit-mu-2026-09-11',
  ticker: 'MU',
  protocol: 'LONG',
  detector: 'rank-v1',
  detectorVersion: 'rank-v1',
  committedAt: '2026-09-11T20:30:00.000Z',
  entrySessionDate: '2026-09-11',
  entryPrice: 977.41,
  thesis: '内存周期仍在加速，同业 SNDK/WDC 同步确认',
  invalidation: '合约价格连续两个季度下行，或同业指引转负',
  exitRule: { kind: 'BELOW_SMA', sessions: 50, consecutive: 3 },
  reviewIntervalDays: 90,
  candidateSnapshot: { rank: 10, momentum12_1: 5.43, distanceTo50Dma: 0.05, ret63: 0.10 },
}

test('承诺一旦写入即冻结：任何字段都不能再改', () => {
  const db = openSignalDatabase(':memory:')
  recordCommitment(db, base)
  assert.throws(() => db.exec("UPDATE radar_commitments SET exit_rule_kind = 'NONE'"), /frozen/,
    '行情难受时偷偷放宽认赔线，正是这张表要防的事')
  assert.throws(() => db.exec("UPDATE radar_commitments SET thesis = '我早就知道'"), /frozen/)
  assert.throws(() => db.exec('DELETE FROM radar_commitments'), /append-only/)
})

test('读回来的承诺带解析后的出场规则与进场快照', () => {
  const db = openSignalDatabase(':memory:')
  recordCommitment(db, base)
  const [commitment] = listCommitments(db, { asOf: '2026-09-12' })
  assert.deepEqual(commitment.exitRule, { kind: 'BELOW_SMA', sessions: 50, consecutive: 3 })
  assert.equal(commitment.candidateSnapshot.rank, 10)
  assert.equal(commitment.status, 'OPEN')
})

test('状态由事件推导，没有可以写歪的 status 列', () => {
  const db = openSignalDatabase(':memory:')
  recordCommitment(db, base)
  assert.equal(listCommitments(db)[0].status, 'OPEN')
  appendCommitmentEvent(db, {
    commitmentId: base.id, kind: 'CLOSED', occurredAt: '2026-12-01T21:00:00.000Z',
    sessionDate: '2026-12-01', price: 1400, note: '连续三日收在 50 日均线下，按承诺平一半后清仓',
  })
  assert.equal(listCommitments(db)[0].status, 'CLOSED')
  assert.deepEqual(listCommitments(db, { status: 'OPEN' }), [])
})

test('复核到期天数从最近一次复核推，没复核过就从进场日推', () => {
  const db = openSignalDatabase(':memory:')
  recordCommitment(db, { ...base, reviewIntervalDays: 90 })
  assert.equal(listCommitments(db, { asOf: '2026-12-21' })[0].nextReviewDate, '2026-12-10')
  assert.equal(listCommitments(db, { asOf: '2026-12-21' })[0].reviewOverdueDays, 11)

  appendCommitmentEvent(db, {
    commitmentId: base.id, kind: 'REVIEW', occurredAt: '2026-12-21T21:00:00.000Z',
    sessionDate: '2026-12-21', thesisDirection: 'UNCHANGED', note: '收入增长逻辑仍在',
  })
  const after = listCommitments(db, { asOf: '2026-12-21' })[0]
  assert.equal(after.nextReviewDate, '2027-03-21')
  assert.equal(after.reviewOverdueDays, 0)
})

test('复核必须说明论点状态，否则不是复核', () => {
  const db = openSignalDatabase(':memory:')
  recordCommitment(db, base)
  assert.throws(() => appendCommitmentEvent(db, {
    commitmentId: base.id, kind: 'REVIEW', occurredAt: '2026-12-21T21:00:00.000Z',
  }), /thesis holds/)
})

test('已平仓的承诺不能再追加事件，也不能平两次', () => {
  const db = openSignalDatabase(':memory:')
  recordCommitment(db, base)
  const close = { commitmentId: base.id, kind: 'CLOSED' as const, occurredAt: '2026-12-01T21:00:00.000Z' }
  appendCommitmentEvent(db, close)
  assert.throws(() => appendCommitmentEvent(db, close), /already closed/)
  assert.throws(() => appendCommitmentEvent(db, {
    commitmentId: base.id, kind: 'REVIEW', occurredAt: '2026-12-02T21:00:00.000Z', thesisDirection: 'UNCHANGED',
  }), /already closed/)
})

test('事件本身也是只增不改', () => {
  const db = openSignalDatabase(':memory:')
  recordCommitment(db, base)
  appendCommitmentEvent(db, {
    commitmentId: base.id, kind: 'REVIEW', occurredAt: '2026-10-01T21:00:00.000Z', thesisDirection: 'WEAKENED',
  })
  assert.throws(() => db.exec("UPDATE radar_commitment_events SET thesis_state = 'HOLDS'"), /append-only/)
  assert.throws(() => db.exec('DELETE FROM radar_commitment_events'), /append-only/)
})

test('缺论点、缺失效条件、或出场规则越界时拒绝写入，不补默认值', () => {
  const db = openSignalDatabase(':memory:')
  assert.throws(() => recordCommitment(db, { ...base, thesis: '   ' }), /thesis is required/)
  assert.throws(() => recordCommitment(db, { ...base, invalidation: '' }), /invalidation is required/)
  assert.throws(() => recordCommitment(db, { ...base, entryPrice: 0 }), /entryPrice/)
  assert.throws(() => recordCommitment(db, { ...base, reviewIntervalDays: 0 }), /reviewIntervalDays/)
  assert.throws(() => recordCommitment(db, { ...base, entrySessionDate: '2026-9-11' }), /session date/)
  assert.throws(() => recordCommitment(db, {
    ...base, exitRule: { kind: 'HARD_STOP_PCT', dropPct: 0 },
  }), /dropPct/)
  assert.equal(listCommitments(db).length, 0)
})

test('账本里没有金额字段——仓位规模归个性化决策', () => {
  const db = openSignalDatabase(':memory:')
  const columns = db.prepare("SELECT name FROM pragma_table_info('radar_commitments')")
    .all() as unknown as readonly { readonly name: string }[]
  const money = columns.filter((column) => /amount|shares|qty|quantity|dollar|percent_of_account|position_size/i.test(column.name))
  assert.deepEqual(money, [], '机会雷达不得输出金额或仓位规模')
})

test('检查记录只增不改，最近一条按 evaluatedAt 取', () => {
  const db = openSignalDatabase(':memory:')
  recordCommitment(db, base)
  assert.equal(listCommitments(db)[0].latestCheck, null, '从未检查必须是 null，不能是"未触发"')

  recordCommitmentCheck(db, {
    commitmentId: base.id, sessionDate: '2026-09-10', status: 'INSUFFICIENT_DATA',
    reason: 'MU 在请求区间内没有日线', ruleKind: 'BELOW_SMA', evaluatedAt: '2026-09-10T20:20:00.000Z',
  })
  recordCommitmentCheck(db, {
    commitmentId: base.id, sessionDate: '2026-09-11', status: 'NOT_TRIGGERED',
    reason: '未连续 3 日低于 50 日均线', ruleKind: 'BELOW_SMA', evaluatedAt: '2026-09-11T20:20:00.000Z',
  })
  const latest = listCommitments(db)[0].latestCheck
  assert.equal(latest?.status, 'NOT_TRIGGERED')
  assert.equal(latest?.sessionDate, '2026-09-11')

  assert.throws(() => db.exec("UPDATE radar_commitment_checks SET status = 'NOT_TRIGGERED'"), /append-only/,
    '把一条"数据不足"改写成"未触发"，正是这张表要防的事')
  assert.throws(() => db.exec('DELETE FROM radar_commitment_checks'), /append-only/)
  assert.equal(
    db.prepare('SELECT count(*) AS n FROM radar_commitment_checks').get()?.n, 2,
    '同一条承诺的多次检查都要留着，后来的补齐不覆盖早先的缺数记录',
  )
})

test('检查记录拒绝空原因与非法状态——不允许记一条没说明的检查', () => {
  const db = openSignalDatabase(':memory:')
  recordCommitment(db, base)
  assert.throws(() => recordCommitmentCheck(db, {
    commitmentId: base.id, sessionDate: '2026-09-11', status: 'NOT_TRIGGERED',
    reason: '   ', ruleKind: 'NONE', evaluatedAt: '2026-09-11T20:20:00.000Z',
  }), /reason is required/)
  assert.throws(() => recordCommitmentCheck(db, {
    commitmentId: base.id, sessionDate: '2026-9-11', status: 'NOT_TRIGGERED',
    reason: 'ok', ruleKind: 'NONE', evaluatedAt: '2026-09-11T20:20:00.000Z',
  }), /session date/)
  assert.equal(db.prepare('SELECT count(*) AS n FROM radar_commitment_checks').get()?.n, 0)
})

test('检查记录带回收盘价，缺价时为 null 而不是 0', () => {
  const db = openSignalDatabase(':memory:')
  recordCommitment(db, base)
  recordCommitmentCheck(db, {
    commitmentId: base.id, sessionDate: '2026-09-14', status: 'INSUFFICIENT_DATA',
    reason: '没有日线', ruleKind: 'BELOW_SMA', evaluatedAt: '2026-09-14T20:20:00.000Z',
  })
  assert.equal(listCommitments(db)[0].latestCheck?.closePrice, null,
    '跑不成的检查没有价格，0 会被当成真实报价')

  recordCommitmentCheck(db, {
    commitmentId: base.id, sessionDate: '2026-09-15', status: 'NOT_TRIGGERED',
    reason: '未触发', ruleKind: 'BELOW_SMA', evaluatedAt: '2026-09-15T20:20:00.000Z',
    closePrice: 1551.99,
  })
  assert.equal(listCommitments(db)[0].latestCheck?.closePrice, 1551.99)
})

test('加仓只增不改，且不存金额——仓位规模归个性化决策', () => {
  const db = openSignalDatabase(':memory:')
  recordCommitment(db, base)
  recordCommitmentAdd(db, {
    commitmentId: base.id, sessionDate: '2026-09-18', price: 1700,
    reason: '同业指引上修，论点强化', occurredAt: '2026-09-18T20:30:00.000Z',
  })
  const [commitment] = listCommitments(db)
  assert.equal(commitment.adds.length, 1)
  assert.equal(commitment.adds[0].price, 1700)

  const columns = db.prepare("SELECT name FROM pragma_table_info('radar_commitment_adds')")
    .all() as unknown as readonly { readonly name: string }[]
  assert.deepEqual(
    columns.filter((column) => /amount|shares|qty|quantity|dollar|position_size/i.test(column.name)),
    [], '加仓记录不得含金额或股数',
  )
  assert.throws(() => db.exec('UPDATE radar_commitment_adds SET price = 1'), /append-only/)
  assert.throws(() => db.exec('DELETE FROM radar_commitment_adds'), /append-only/)
})

test('已平仓的承诺不能再加仓', () => {
  const db = openSignalDatabase(':memory:')
  recordCommitment(db, base)
  appendCommitmentEvent(db, { commitmentId: base.id, kind: 'CLOSED', occurredAt: '2026-09-18T20:30:00.000Z' })
  assert.throws(() => recordCommitmentAdd(db, {
    commitmentId: base.id, sessionDate: '2026-09-21', price: 1700,
    reason: '晚了', occurredAt: '2026-09-21T20:30:00.000Z',
  }), /already closed/)
})

test('加仓缺理由时拒绝写入——读不到当初为什么加，这条记录就没有价值', () => {
  const db = openSignalDatabase(':memory:')
  recordCommitment(db, base)
  assert.throws(() => recordCommitmentAdd(db, {
    commitmentId: base.id, sessionDate: '2026-09-18', price: 1700,
    reason: '   ', occurredAt: '2026-09-18T20:30:00.000Z',
  }), /reason is required/)
  assert.throws(() => recordCommitmentAdd(db, {
    commitmentId: base.id, sessionDate: '2026-09-18', price: 0,
    reason: 'ok', occurredAt: '2026-09-18T20:30:00.000Z',
  }), /price must be positive/)
})

test('v30 之前的复核行读回来补成四值——UNCHANGED 是它当时能表达的全部', () => {
  const db = openSignalDatabase(':memory:')
  recordCommitment(db, base)
  // 模拟旧行：只写三值列
  db.prepare(`INSERT INTO radar_commitment_events
    (commitment_id, kind, occurred_at, thesis_state, created_at)
    VALUES (?, 'REVIEW', ?, 'HOLDS', ?)`)
    .run(base.id, '2026-09-16T20:30:00.000Z', '2026-09-16T20:30:00.000Z')
  assert.equal(listCommitments(db)[0].events[0].thesisDirection, 'UNCHANGED')
})

test('新写的复核两列都写，四值列是权威值', () => {
  const db = openSignalDatabase(':memory:')
  recordCommitment(db, base)
  appendCommitmentEvent(db, {
    commitmentId: base.id, kind: 'REVIEW', occurredAt: '2026-09-18T20:30:00.000Z',
    thesisDirection: 'STRENGTHENED',
  })
  assert.equal(listCommitments(db)[0].events[0].thesisDirection, 'STRENGTHENED')
  const legacy = db.prepare('SELECT thesis_state AS state FROM radar_commitment_events')
    .get() as { state: string }
  assert.equal(legacy.state, 'HOLDS', '旧列保持可读，STRENGTHENED 映射为 HOLDS')
})
