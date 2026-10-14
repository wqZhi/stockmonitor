import assert from 'node:assert/strict'
import test from 'node:test'

import { openSignalDatabase } from '../db/database.ts'
import { SqliteRotationRepository } from '../db/rotation-repository.ts'
import { ROTATION_RULE_VERSION, ROTATION_SYMBOLS, SECTOR_ETFS, decideRotation, monthEndCloses, previousMonth, replayRotation, type DailyBar } from './rotation.ts'
import { buildRotationReport, recordDueMonths } from './rotation-service.ts'

/** 每个交易日一根，价格 = growth^(月序号)。用每月 1、15、28 号三根近似交易日。 */
function series(from: string, months: number, monthlyGrowth: (month: number) => number): DailyBar[] {
  const out: DailyBar[] = []
  let price = 100
  for (let m = 0; m < months; m += 1) {
    const month = previousMonth(from, -m)
    const next = price * monthlyGrowth(m)
    for (const day of ['01', '15', '28']) out.push({ date: `${month}-${day}`, open: price, close: day === '28' ? next : price })
    price = next
  }
  return out
}

function universe(from: string, months: number, override: Partial<Record<string, (month: number) => number>> = {}) {
  return Object.fromEntries(ROTATION_SYMBOLS.map((symbol) => [symbol, series(from, months, override[symbol] ?? (() => 1.005))]))
}

test('12-1 momentum skips the latest month; trend compares SPY with BIL over 12 months', () => {
  // XLE 只在信号月当月暴涨（被跳过）；XLK/XLV/XLU 在之前 11 个月领先。
  const bars = universe('2025-01', 22, {
    XLE: (m) => (m === 20 ? 2 : 1.0),
    XLK: () => 1.02, XLV: () => 1.019, XLU: () => 1.018,
    BIL: () => 1.003,
  })
  const closes = Object.fromEntries(Object.entries(bars).map(([symbol, items]) => [symbol, monthEndCloses(items)]))
  const decision = decideRotation('2026-09', closes)
  assert.deepEqual(Object.keys(decision.IND_MOM).sort(), ['XLK', 'XLU', 'XLV'])
  assert.deepEqual(decision.TSMOM, { SPY: 1 })
  assert.deepEqual(decision.DUAL, decision.IND_MOM)
})

test('falling SPY year sends TSMOM and DUAL to bills', () => {
  const bars = universe('2025-01', 22, { SPY: () => 0.98, BIL: () => 1.003 })
  const closes = Object.fromEntries(Object.entries(bars).map(([symbol, items]) => [symbol, monthEndCloses(items)]))
  const decision = decideRotation('2026-09', closes)
  assert.deepEqual(decision.TSMOM, { BIL: 1 })
  assert.deepEqual(decision.DUAL, { BIL: 1 })
})

test('a missing month-end close refuses to decide instead of defaulting', () => {
  const bars = universe('2026-01', 9)
  const closes = Object.fromEntries(Object.entries(bars).map(([symbol, items]) => [symbol, monthEndCloses(items)]))
  assert.throws(() => decideRotation('2026-09', closes), /缺少/)
})

test('replay: all-SPY weights equal the benchmark; zero months shows no edge', () => {
  const bars = universe('2026-01', 6)
  const all = (month: string) => (['IND_MOM', 'TSMOM', 'DUAL'] as const).map((strategy) => ({ month, strategy, weights: { SPY: 1 } }))
  const result = replayRotation([...all('2026-03'), ...all('2026-04')], bars)
  assert.equal(result[0].contributed, 2_000)
  assert.ok(result.slice(1).every((row) => row.wealth === result[0].wealth && row.edgePct === 0))
  assert.ok(replayRotation([], bars).every((row) => row.edgePct === null))
})

test('replay refuses a ledger with a missing month', () => {
  const bars = universe('2026-01', 6)
  const decisions = ['2026-02', '2026-04'].flatMap((month) => (['IND_MOM', 'TSMOM', 'DUAL'] as const).map((strategy) => ({ month, strategy, weights: { SPY: 1 } })))
  assert.throws(() => replayRotation(decisions, bars), /断开/)
})

test('recorder: nothing before the start month, then fills due months in order, idempotently, append-only', () => {
  const database = openSignalDatabase(':memory:')
  const repository = new SqliteRotationRepository(database)
  const bars = universe('2025-01', 26)

  assert.deepEqual(recordDueMonths(repository, bars, new Date('2026-10-14T21:00:00Z')), [])
  assert.deepEqual(recordDueMonths(repository, bars, new Date('2027-01-05T21:00:00Z')), ['2026-11', '2026-12', '2027-01'])
  assert.deepEqual(recordDueMonths(repository, bars, new Date('2027-01-20T21:00:00Z')), [])
  assert.equal(repository.list(ROTATION_RULE_VERSION).length, 9)
  assert.throws(() => database.exec("UPDATE rotation_decisions SET weights_json = '{}'"), /append-only/)
  assert.throws(() => database.exec('DELETE FROM rotation_decisions'), /append-only/)

  const report = buildRotationReport(repository, bars, new Date('2027-01-20T21:00:00Z'))
  assert.equal(report.latest?.month, '2027-01')
  assert.equal(report.preview.forMonth, '2027-02')
  assert.equal(report.performance[0].months, 3)
  assert.equal(SECTOR_ETFS.length, 11)
})
