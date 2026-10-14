import assert from 'node:assert/strict'
import test from 'node:test'

import { openSignalDatabase } from './database.ts'
import {
  countDetectorSessions, latestDetectorSnapshot, recordDetectorRun,
} from './radar-detector-repository.ts'
import { upsertSymbolNames } from './radar-ranking-repository.ts'

const run = (ruleVersion: string, sessionDate: string, symbols: readonly string[]) => ({
  ruleVersion, sessionDate, rulesHash: 'a'.repeat(64),
  universeSize: 5370, liquidSize: 1266, exclusionCounts: { NOT_RISING: 800 },
  marketDataAt: `${sessionDate}T20:00:00.000Z`, completedAt: `${sessionDate}T20:20:00.000Z`,
  candidates: symbols.map((symbol, index) => ({
    symbol, score: 100 - index, closePrice: 100,
    readings: { relativeVolume: 1.5, return20: 0.1, proximityToHigh: 0.98, volatilityExpansion: 1.2 },
  })),
})

test('两条 detector 可以记录同一个交易日——这是新表存在的全部理由', () => {
  const db = openSignalDatabase(':memory:')
  assert.equal(recordDetectorRun(db, run('move-v1', '2026-09-16', ['APA', 'VLO'])), true)
  assert.equal(recordDetectorRun(db, run('probe-v1', '2026-09-16', ['MU'])), true,
    '旧表的 session_date 单键会在这里撞；新表按 ruleVersion 分键')

  assert.deepEqual(latestDetectorSnapshot(db, 'move-v1')?.candidates.map((row) => row.symbol), ['APA', 'VLO'])
  assert.deepEqual(latestDetectorSnapshot(db, 'probe-v1')?.candidates.map((row) => row.symbol), ['MU'])
})

test('同一 ruleVersion 同一交易日只写一次', () => {
  const db = openSignalDatabase(':memory:')
  assert.equal(recordDetectorRun(db, run('move-v1', '2026-09-16', ['APA'])), true)
  assert.equal(recordDetectorRun(db, run('move-v1', '2026-09-16', ['VLO'])), false)
  assert.deepEqual(latestDetectorSnapshot(db, 'move-v1')?.candidates.map((row) => row.symbol), ['APA'])
})

test('名次变化与入榜时长只在同一 ruleVersion 内计算', () => {
  const db = openSignalDatabase(':memory:')
  recordDetectorRun(db, run('move-v1', '2026-09-15', ['VLO', 'APA']))
  recordDetectorRun(db, run('move-v1', '2026-09-16', ['APA', 'UNM']))
  // 另一条线同期也在记，不应污染 move-v1 的名次历史
  recordDetectorRun(db, run('other-v1', '2026-09-15', ['APA']))

  const bySymbol = new Map(latestDetectorSnapshot(db, 'move-v1')!.candidates.map((row) => [row.symbol, row]))
  assert.equal(bySymbol.get('APA')?.previousRank, 2, 'APA 从 #2 升到 #1')
  assert.equal(bySymbol.get('UNM')?.previousRank, null, '新入榜没有前一名次')
  assert.equal(bySymbol.get('APA')?.sessionsOnList, 2)
  assert.equal(bySymbol.get('UNM')?.sessionsOnList, 1)
})

test('读数原样带回，不同 detector 的因子互不干扰', () => {
  const db = openSignalDatabase(':memory:')
  recordDetectorRun(db, {
    ...run('move-v1', '2026-09-16', []),
    candidates: [{
      symbol: 'APA', score: 92, closePrice: 30.5,
      readings: { relativeVolume: 2.2, return20: 0.11, proximityToHigh: 1, volatilityExpansion: 0.72 },
    }],
  })
  assert.deepEqual(latestDetectorSnapshot(db, 'move-v1')?.candidates[0]?.readings,
    { relativeVolume: 2.2, return20: 0.11, proximityToHigh: 1, volatilityExpansion: 0.72 })
})

test('缺名称时退到当前查找表——已落库的行不可改写', () => {
  const db = openSignalDatabase(':memory:')
  recordDetectorRun(db, run('move-v1', '2026-09-16', ['APA']))
  assert.equal(latestDetectorSnapshot(db, 'move-v1')?.candidates[0]?.companyName, null)
  upsertSymbolNames(db, [['APA', 'APA Corporation']], '2026-09-16T20:20:00.000Z')
  assert.equal(latestDetectorSnapshot(db, 'move-v1')?.candidates[0]?.companyName, 'APA Corporation')
})

test('从未跑过时返回 undefined，不返回空名单', () => {
  const db = openSignalDatabase(':memory:')
  assert.equal(latestDetectorSnapshot(db, 'move-v1'), undefined)
  assert.equal(countDetectorSessions(db, 'move-v1'), 0)
})

test('剔除统计与漏斗随名单一起存下来', () => {
  const db = openSignalDatabase(':memory:')
  recordDetectorRun(db, run('move-v1', '2026-09-16', ['APA']))
  const snapshot = latestDetectorSnapshot(db, 'move-v1')
  assert.deepEqual(snapshot?.exclusionCounts, { NOT_RISING: 800 })
  assert.deepEqual([snapshot?.universeSize, snapshot?.liquidSize, snapshot?.scoredSize], [5370, 1266, 1])
})

test('名单只增不改', () => {
  const db = openSignalDatabase(':memory:')
  recordDetectorRun(db, run('move-v1', '2026-09-16', ['APA']))
  assert.throws(() => db.exec('UPDATE radar_detector_rankings SET rank = 99'), /append-only/)
  assert.throws(() => db.exec('DELETE FROM radar_detector_runs'), /append-only/)
})
