import assert from 'node:assert/strict'
import test from 'node:test'

import { parseOpportunitySoakArgs, runOpportunitySoak } from '../../scripts/opportunity-soak.ts'

test('historical soak CLI defaults to the reviewed TGTX sample and isolated database', () => {
  assert.deepEqual(parseOpportunitySoakArgs([]), {
    manifestPath: 'fixtures/opportunity-radar/clinical-replay-sec-official-expansion.json',
    sampleId: 'sec-tgtx-enhance-2026-pos',
    databasePath: 'data/opportunity-radar-soak.sqlite',
    now: '2026-06-05T20:30:00.000Z',
  })
})

test('historical soak CLI accepts bounded overrides but rejects live database targets', () => {
  assert.deepEqual(parseOpportunitySoakArgs([
    '--manifest=fixtures/opportunity-radar/clinical-replay-sec-official-expansion.json',
    '--sample=sec-bbio-propel3-2026-pos',
    '--db=/tmp/bbio-soak.sqlite',
    '--now=2026-02-23T21:30:00.000Z',
  ]), {
    manifestPath: 'fixtures/opportunity-radar/clinical-replay-sec-official-expansion.json',
    sampleId: 'sec-bbio-propel3-2026-pos',
    databasePath: '/tmp/bbio-soak.sqlite',
    now: '2026-02-23T21:30:00.000Z',
  })

  assert.throws(() => parseOpportunitySoakArgs(['--db=data/signals.sqlite']), /--db 必须是隔离的 soak SQLite/)
  assert.throws(() => parseOpportunitySoakArgs(['--db=data/opportunity-radar-live.sqlite']), /--db 必须是隔离的 soak SQLite/)
  assert.throws(() => parseOpportunitySoakArgs(['--now=not-a-date']), /--now 必须是有效 ISO-8601 时间/)
  assert.throws(() => parseOpportunitySoakArgs(['--unknown=value']), /未知参数/)
})

test('historical soak CLI returns distinct argument and operational failure exit codes', async () => {
  const originalError = console.error
  const previousUserAgent = process.env.SEC_USER_AGENT
  console.error = () => undefined
  process.env.SEC_USER_AGENT = 'Market Signal Radar test test@example.com'
  try {
    assert.equal(await runOpportunitySoak(['--db=data/signals.sqlite']), 2)
    assert.equal(await runOpportunitySoak([
      '--manifest=fixtures/opportunity-radar/does-not-exist.json',
      '--db=data/cli-test-soak.sqlite',
    ]), 1)
  } finally {
    console.error = originalError
    if (previousUserAgent === undefined) delete process.env.SEC_USER_AGENT
    else process.env.SEC_USER_AGENT = previousUserAgent
  }
})
