import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'

import { RadarArgumentError, resolveRadarDatabasePath } from './database-path.ts'

test('不带参数时返回 undefined，交给 openSignalDatabase 用默认库', () => {
  assert.equal(resolveRadarDatabasePath([]), undefined)
})

test('--db= 覆盖默认库；空值、重复、未知参数都被拒', () => {
  assert.equal(resolveRadarDatabasePath(['--db=/tmp/x.sqlite']), '/tmp/x.sqlite')
  assert.throws(() => resolveRadarDatabasePath(['--db=']), RadarArgumentError)
  assert.throws(() => resolveRadarDatabasePath(['--db=a', '--db=b']), RadarArgumentError)
  assert.throws(() => resolveRadarDatabasePath(['--bogus']), RadarArgumentError)
  assert.equal(resolveRadarDatabasePath(['--dry-run'], ['--dry-run']), undefined)
})

test('radar CLI 不读 OPPORTUNITY_DB_PATH——读了就会写进 API 看不到的那个库', () => {
  for (const path of ['scripts/radar-rank.ts', 'scripts/radar-exit-check.ts']) {
    const source = readFileSync(new URL(`../../${path}`, import.meta.url), 'utf8')
    const code = source.split('\n').filter((line) => !line.trim().startsWith('//')).join('\n')
    assert.doesNotMatch(code, /process\.env\.OPPORTUNITY_DB_PATH/,
      `${path} 一旦读这个变量，承诺写在一个库、检查读另一个库，而两端都报成功`)
  }
})
