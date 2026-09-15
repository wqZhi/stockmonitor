import assert from 'node:assert/strict'
import test from 'node:test'

import { openSignalDatabase } from './database.ts'
import {
  countRankingSessions, ignoreSymbol, latestRankingSnapshot, listIgnoredSymbols,
  listPendingCohorts, openMissingCandidateOutcomes, recordRankingRun, symbolNames,
  unignoreSymbol, upsertSymbolNames,
} from './radar-ranking-repository.ts'

const candidate = (symbol: string, score: number) => ({
  symbol, score, momentum12_1: 1.2, return63: 0.1, annualVolatility: 0.5,
  distanceToSma: 0.05, returnExTopDays: 0.8, advUsd: 5e8, closePrice: 100,
})

const run = (sessionDate: string, symbols: readonly string[]) => ({
  sessionDate, ruleVersion: 'rank-v1', rulesHash: 'a'.repeat(64),
  universeSize: 5360, liquidSize: 1302,
  exclusionCounts: { TREND_NOT_INTACT: 769, JUMP_DRIVEN: 247 },
  marketDataAt: `${sessionDate}T20:00:00.000Z`, completedAt: `${sessionDate}T20:20:00.000Z`,
  candidates: symbols.map((symbol, index) => candidate(symbol, 10 - index)),
})

test('名次由写入顺序决定，读回按名次升序', () => {
  const db = openSignalDatabase(':memory:')
  recordRankingRun(db, run('2026-09-10', ['SNDK', 'MU', 'LITE']))
  const snapshot = latestRankingSnapshot(db)
  assert.deepEqual(snapshot?.candidates.map((row) => [row.rank, row.symbol]),
    [[1, 'SNDK'], [2, 'MU'], [3, 'LITE']])
})

test('排名变化取上一个已记录交易日，新入榜为 null', () => {
  const db = openSignalDatabase(':memory:')
  recordRankingRun(db, run('2026-09-10', ['MU', 'SNDK', 'LITE']))
  recordRankingRun(db, run('2026-09-11', ['SNDK', 'MU', 'TSM']))

  const bySymbol = new Map(latestRankingSnapshot(db)!.candidates.map((row) => [row.symbol, row]))
  assert.equal(bySymbol.get('SNDK')?.previousRank, 2, 'SNDK 从 #2 升到 #1')
  assert.equal(bySymbol.get('MU')?.previousRank, 1)
  assert.equal(bySymbol.get('TSM')?.previousRank, null, '今天才入榜的没有前一名次，不能编一个')
})

test('入榜时长按已记录的交易日数算，不按自然日', () => {
  const db = openSignalDatabase(':memory:')
  recordRankingRun(db, run('2026-09-08', ['MU']))
  recordRankingRun(db, run('2026-09-09', ['MU']))
  // 跳过 09-10（例如当天没跑成），09-11 继续
  recordRankingRun(db, run('2026-09-11', ['MU', 'TSM']))

  const bySymbol = new Map(latestRankingSnapshot(db)!.candidates.map((row) => [row.symbol, row]))
  assert.equal(bySymbol.get('MU')?.sessionsOnList, 3, '只数真正跑过的场次，缺跑的那天不算')
  assert.equal(bySymbol.get('TSM')?.sessionsOnList, 1)
})

test('同一交易日只写一次——重跑不会产生第二份顺序不同的名单', () => {
  const db = openSignalDatabase(':memory:')
  assert.equal(recordRankingRun(db, run('2026-09-11', ['MU', 'SNDK'])), true)
  assert.equal(recordRankingRun(db, run('2026-09-11', ['SNDK', 'MU'])), false,
    '同一天两份名单会让"排名变化"失去意义')
  assert.deepEqual(latestRankingSnapshot(db)?.candidates.map((row) => row.symbol), ['MU', 'SNDK'])
})

test('剔除统计随名单一起存下来——名单外的东西也要能解释', () => {
  const db = openSignalDatabase(':memory:')
  recordRankingRun(db, run('2026-09-11', ['MU']))
  const snapshot = latestRankingSnapshot(db)
  assert.deepEqual(snapshot?.exclusionCounts, { TREND_NOT_INTACT: 769, JUMP_DRIVEN: 247 })
  assert.equal(snapshot?.liquidSize, 1302)
  assert.equal(snapshot?.universeSize, 5360)
})

test('从未跑过时返回 undefined，不返回空名单', () => {
  const db = openSignalDatabase(':memory:')
  assert.equal(latestRankingSnapshot(db), undefined, '空名单会被读成"今天没有候选"，那是另一回事')
  assert.equal(countRankingSessions(db), 0)
})

test('名单只增不改', () => {
  const db = openSignalDatabase(':memory:')
  recordRankingRun(db, run('2026-09-11', ['MU']))
  assert.throws(() => db.exec('UPDATE radar_rankings SET rank = 99'), /append-only/)
  assert.throws(() => db.exec('DELETE FROM radar_rankings'), /append-only/)
  assert.throws(() => db.exec("UPDATE radar_ranking_runs SET scored_size = 0"), /append-only/)
})

test('前向样本计数按已记录场次累加', () => {
  const db = openSignalDatabase(':memory:')
  recordRankingRun(db, run('2026-09-10', ['MU']))
  recordRankingRun(db, run('2026-09-11', ['MU']))
  assert.equal(countRankingSessions(db), 2)
})

test('忽略可以撤销——不可撤销的按钮没人敢按，名单就永远不收敛', () => {
  const db = openSignalDatabase(':memory:')
  assert.deepEqual(listIgnoredSymbols(db), [])

  ignoreSymbol(db, 'mu', '2026-09-11T20:30:00.000Z')
  ignoreSymbol(db, 'SNDK', '2026-09-11T20:31:00.000Z')
  assert.deepEqual(listIgnoredSymbols(db), ['MU', 'SNDK'], '代码统一大写存储')

  ignoreSymbol(db, 'MU', '2026-09-12T20:30:00.000Z')
  assert.deepEqual(listIgnoredSymbols(db), ['MU', 'SNDK'], '重复忽略不产生第二行')

  unignoreSymbol(db, 'mu')
  assert.deepEqual(listIgnoredSymbols(db), ['SNDK'])
})

test('忽略不影响排名与前向样本——它只是本读者的视图', () => {
  const db = openSignalDatabase(':memory:')
  recordRankingRun(db, run('2026-09-11', ['MU', 'SNDK']))
  ignoreSymbol(db, 'MU', '2026-09-11T20:30:00.000Z')

  assert.deepEqual(latestRankingSnapshot(db)?.candidates.map((row) => row.symbol), ['MU', 'SNDK'],
    '被忽略的标的仍然在名单里，隐藏发生在展示层')
  assert.equal(countRankingSessions(db), 1)
})

test('自检补齐：有名单但没开待结算的场次会被补上，且不重复开', () => {
  const db = openSignalDatabase(':memory:')
  recordRankingRun(db, run('2026-09-11', ['MU', 'SNDK']))
  recordRankingRun(db, run('2026-09-14', ['SNDK', 'TSM']))
  assert.equal(db.prepare('SELECT count(*) AS n FROM radar_candidate_outcomes').get()?.n, 0)

  const opened = openMissingCandidateOutcomes(db, '2026-09-15T20:20:00.000Z')
  assert.equal(opened, 16, '2 场 × 2 只 × 4 个 horizon')
  assert.equal(openMissingCandidateOutcomes(db, '2026-09-15T20:21:00.000Z'), 0,
    '已经开过的场次不重复开')
})

test('待结算按场次+horizon 分批列出，最早的场次在前', () => {
  const db = openSignalDatabase(':memory:')
  recordRankingRun(db, run('2026-09-14', ['SNDK']))
  recordRankingRun(db, run('2026-09-11', ['MU']))
  openMissingCandidateOutcomes(db, '2026-09-15T20:20:00.000Z')

  const cohorts = listPendingCohorts(db)
  assert.equal(cohorts.length, 8, '2 场 × 4 个 horizon')
  assert.equal(cohorts[0]?.sessionDate, '2026-09-11', '先结算最早的场次')
})

test('名称查找表可覆盖——名字会变（CREE→WOLF），它不是历史事实', () => {
  const db = openSignalDatabase(':memory:')
  upsertSymbolNames(db, [['cree', 'Cree, Inc.']], '2026-01-01T00:00:00.000Z')
  assert.deepEqual(symbolNames(db), { CREE: 'Cree, Inc.' })

  upsertSymbolNames(db, [['CREE', 'Wolfspeed, Inc.']], '2026-09-15T00:00:00.000Z')
  assert.deepEqual(symbolNames(db), { CREE: 'Wolfspeed, Inc.' }, '覆盖而不是追加第二行')

  upsertSymbolNames(db, [['MU', '   ']], '2026-09-15T00:00:00.000Z')
  assert.equal(symbolNames(db).MU, undefined, '空名称不写入')
})

test('已落库场次缺名称时退到当前查找表——那些行不可改写，否则名字永远是空的', () => {
  const db = openSignalDatabase(':memory:')
  recordRankingRun(db, run('2026-09-11', ['MU']))
  assert.equal(latestRankingSnapshot(db)?.candidates[0]?.companyName, null)

  upsertSymbolNames(db, [['MU', 'Micron Technology']], '2026-09-15T00:00:00.000Z')
  assert.equal(latestRankingSnapshot(db)?.candidates[0]?.companyName, 'Micron Technology')
})
