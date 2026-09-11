import assert from 'node:assert/strict'
import test from 'node:test'

import { assertSecUserAgent, companyFactsUrl, SecXbrlError, SecXbrlProvider } from './sec-xbrl.ts'

const UA = 'StockMonitor/0.1 research@example.com'

test('the companyfacts URL zero-pads the CIK to ten digits on the SEC data host', () => {
  assert.equal(companyFactsUrl('320193').href, 'https://data.sec.gov/api/xbrl/companyfacts/CIK0000320193.json')
  assert.equal(companyFactsUrl('CIK0000320193').href, 'https://data.sec.gov/api/xbrl/companyfacts/CIK0000320193.json')
  assert.throws(() => companyFactsUrl('abc'), SecXbrlError)
  assert.throws(() => companyFactsUrl('12345678901'), SecXbrlError)
})

test('an anonymous or contactless User-Agent is refused before any request', () => {
  assert.throws(() => assertSecUserAgent(undefined), /必须包含应用名称和可联系的电子邮件地址/)
  assert.throws(() => assertSecUserAgent('StockMonitor'), /电子邮件/)
  assert.throws(() => assertSecUserAgent('a@b.co\nX-Injected: 1'), /电子邮件/)
  assert.equal(assertSecUserAgent(`  ${UA}  `), UA)
})

test('a company without XBRL data is reported as absent, not as an outage', async () => {
  const provider = new SecXbrlProvider({ userAgent: UA, fetch: async () => new Response('', { status: 404 }) })
  await assert.rejects(() => provider.getCompanyFacts('1'), (error: SecXbrlError) => error.code === 'NOT_FOUND')
})

test('an oversized response is rejected instead of being parsed', async () => {
  const provider = new SecXbrlProvider({
    userAgent: UA, maxResponseBytes: 10,
    fetch: async () => new Response(JSON.stringify({ facts: { a: 1 } }), { status: 200 }),
  })
  await assert.rejects(() => provider.getCompanyFacts('1'), (error: SecXbrlError) => error.code === 'RESPONSE_TOO_LARGE')
})

test('a successful response carries the identifying User-Agent and returns the facts', async () => {
  let sentUserAgent: string | undefined
  const provider = new SecXbrlProvider({
    userAgent: UA,
    fetch: async (_url, init) => {
      sentUserAgent = new Headers(init?.headers).get('user-agent') ?? undefined
      return new Response(JSON.stringify({ cik: 320193, facts: {} }), { status: 200 })
    },
  })
  const result = await provider.getCompanyFacts('320193')
  assert.equal(sentUserAgent, UA)
  assert.equal(result.cik, 320193)
})

test('consecutive requests are spaced by the courtesy interval', async () => {
  const started: number[] = []
  const provider = new SecXbrlProvider({
    userAgent: UA, minRequestIntervalMs: 60,
    fetch: async () => { started.push(Date.now()); return new Response('{}', { status: 200 }) },
  })
  await Promise.all([provider.getCompanyFacts('1'), provider.getCompanyFacts('2')])
  assert.equal(started.length, 2)
  assert.ok(started[1] - started[0] >= 55, `两次请求间隔 ${started[1] - started[0]}ms，应不低于节流间隔`)
})
