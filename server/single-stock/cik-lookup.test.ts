import assert from 'node:assert/strict'
import test from 'node:test'

import { createCikLookup } from './cik-lookup.ts'

const loaderFor = (records: ReadonlyArray<{ cik: string; ticker: string }>) => {
  let calls = 0
  return { loader: { load: async () => { calls += 1; return records } }, calls: () => calls }
}

test('a ticker resolves to its official CIK, case insensitively', async () => {
  const { loader } = loaderFor([{ cik: '0000320193', ticker: 'AAPL' }, { cik: '0000037996', ticker: 'F' }])
  const lookup = createCikLookup('UA test@example.com', loader)
  assert.equal(await lookup.cikFor('aapl'), '0000320193')
  assert.equal(await lookup.cikFor('F'), '0000037996')
  assert.equal(await lookup.cikFor('NOTLISTED'), undefined)
})

test('the official map is fetched once and reused', async () => {
  const { loader, calls } = loaderFor([{ cik: '1', ticker: 'AAA' }])
  const lookup = createCikLookup('UA test@example.com', loader)
  await lookup.cikFor('AAA')
  await lookup.cikFor('AAA')
  assert.equal(calls(), 1)
})

test('a ticker claimed by two CIKs is dropped rather than resolved arbitrarily', async () => {
  const { loader } = loaderFor([{ cik: '1', ticker: 'DUP' }, { cik: '2', ticker: 'DUP' }])
  const lookup = createCikLookup('UA test@example.com', loader)
  assert.equal(await lookup.cikFor('DUP'), undefined, '歧义 ticker 不得随意选一个 CIK')
})

test('an unavailable map degrades to unknown instead of throwing', async () => {
  const lookup = createCikLookup('UA test@example.com', { load: async () => { throw new Error('network down') } })
  assert.equal(await lookup.cikFor('AAPL'), undefined)
})
