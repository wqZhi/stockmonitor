import assert from 'node:assert/strict'
import test from 'node:test'

import {
  SecSourceAdapter,
  SecSourceError,
  isAllowedSecUrl,
  normalizeSecSourceItem,
  parseSecFeed,
  validateSecUserAgent,
} from './sec-source.ts'

const USER_AGENT = 'Stock Monitor/0.1 contact@example.com'
const OBSERVED_AT = '2026-08-20T15:00:00.000Z'
const ARCHIVE_URL = 'https://www.sec.gov/Archives/edgar/data/320193/000032019326000001/0000320193-26-000001-index.htm'

function response(body: string, init: ResponseInit = {}): Response {
  return new Response(body, {
    status: 200,
    headers: { 'content-type': 'application/xml', ...init.headers },
    ...init,
  })
}

const rssFixture = `<?xml version="1.0" encoding="UTF-8"?>
<rss version="2.0"><channel><item>
  <title>8-K - ACME BIO topline results</title>
  <link>${ARCHIVE_URL}</link>
  <guid>000032019326000001</guid>
  <formType>8-K</formType>
  <cik>320193</cik>
  <acceptedDate>2026-08-20T14:58:10.000Z</acceptedDate>
  <companyName>Acme &amp; Bio, Inc.</companyName>
</item></channel></rss>`

test('requires a non-blank identifiable SEC User-Agent with contact address', () => {
  assert.equal(validateSecUserAgent(USER_AGENT), USER_AGENT)
  assert.throws(() => validateSecUserAgent(undefined), (error: unknown) => {
    assert.ok(error instanceof SecSourceError)
    assert.equal(error.code, 'SEC_USER_AGENT_REQUIRED')
    return true
  })
  assert.throws(() => validateSecUserAgent('Stock Monitor'), /User-Agent/)
  assert.throws(() => new SecSourceAdapter({ userAgent: 'x' }), /User-Agent/)
})

test('parses RSS entries and normalizes form, CIK, accession, acceptedAt and archive URL', () => {
  const items = parseSecFeed(rssFixture, OBSERVED_AT)

  assert.deepEqual(items, [{
    accessionNumber: '0000320193-26-000001',
    cik: '0000320193',
    form: '8-K',
    acceptedAt: '2026-08-20T14:58:10.000Z',
    observedAt: OBSERVED_AT,
    documentUrl: ARCHIVE_URL,
    companyName: 'Acme & Bio, Inc.',
    title: '8-K - ACME BIO topline results',
  }])
})

test('parses Atom entries, derives CIK and accession from the archive document URL, and ignores other forms', () => {
  const atom = `<feed xmlns="http://www.w3.org/2005/Atom">
    <entry>
      <title>6-K clinical update</title>
      <id>tag:sec.gov,2026:000123456726000777</id>
      <link rel="alternate" href="https://www.sec.gov/Archives/edgar/data/1234567/000123456726000777/0001234567-26-000777.htm?x=1#fragment" />
      <category term="6-K" />
      <updated>2026-08-20T13:00:00Z</updated>
    </entry>
    <entry>
      <title>10-Q quarterly report</title>
      <link href="https://www.sec.gov/Archives/edgar/data/1234567/000123456726000778/0001234567-26-000778.htm" />
      <category term="10-Q" />
      <updated>2026-08-20T12:00:00Z</updated>
    </entry>
  </feed>`

  assert.deepEqual(parseSecFeed(atom, OBSERVED_AT), [{
    accessionNumber: '0001234567-26-000777',
    cik: '0001234567',
    form: '6-K',
    acceptedAt: '2026-08-20T13:00:00.000Z',
    observedAt: OBSERVED_AT,
    documentUrl: 'https://www.sec.gov/Archives/edgar/data/1234567/000123456726000777/0001234567-26-000777.htm',
    title: '6-K clinical update',
  }])
})

test('does not widen the Phase 1 form scope to amended 8-K/6-K filings', () => {
  const amendment = `<rss><channel><item>
    <title>8-K/A amended filing</title>
    <link>${ARCHIVE_URL.replace('000032019326000001', '000032019326000002').replace('0000320193-26-000001', '0000320193-26-000002')}</link>
    <formType>8-K/A</formType><cik>320193</cik><acceptedDate>${OBSERVED_AT}</acceptedDate>
  </item></channel></rss>`

  assert.deepEqual(parseSecFeed(amendment, OBSERVED_AT), [])
})

test('normalizes direct source fields and fails closed on missing or conflicting identity', () => {
  assert.deepEqual(normalizeSecSourceItem({
    accession: '000123456726000001',
    cik: 'CIK1234567',
    form: '8-k',
    acceptedAt: '2026-08-20',
    documentUrl: 'https://www.sec.gov/Archives/edgar/data/1234567/000123456726000001/0001234567-26-000001-index.htm',
    observedAt: OBSERVED_AT,
  }), {
    accessionNumber: '0001234567-26-000001',
    cik: '0001234567',
    form: '8-K',
    acceptedAt: '2026-08-20T00:00:00.000Z',
    observedAt: OBSERVED_AT,
    documentUrl: 'https://www.sec.gov/Archives/edgar/data/1234567/000123456726000001/0001234567-26-000001-index.htm',
  })

  assert.equal(parseSecFeed('<rss><channel><item><formType>8-K</formType><link>https://evil.example/a</link></item></channel></rss>', OBSERVED_AT).length, 0)
  assert.equal(parseSecFeed('<rss><channel><item><formType>8-K</formType><link>https://www.sec.gov/Archives/edgar/data/1234567/000123456726000001/0001234567-26-000001.htm</link><cik>7654321</cik></item></channel></rss>', OBSERVED_AT).length, 0)
  assert.throws(() => normalizeSecSourceItem({
    accession: '000123456726000001', cik: '1234567', form: '8-K', acceptedAt: OBSERVED_AT,
    documentUrl: 'https://data.sec.gov/submissions/CIK0001234567.json', observedAt: OBSERVED_AT,
  }), /Archives|archive document/i)
})

test('allows only HTTPS SEC hosts and rejects lookalikes, credentials, ports and non-archive document paths', () => {
  assert.equal(isAllowedSecUrl('https://www.sec.gov/cgi-bin/browse-edgar?action=getcurrent'), true)
  assert.equal(isAllowedSecUrl('https://sec.gov/Archives/edgar/data/1/1/a.htm'), true)
  assert.equal(isAllowedSecUrl('https://data.sec.gov/submissions/CIK0000320193.json'), true)
  assert.equal(isAllowedSecUrl('http://www.sec.gov/Archives/edgar/data/1/1/a.htm'), false)
  assert.equal(isAllowedSecUrl('https://www.sec.gov.evil.example/Archives/edgar/data/1/1/a.htm'), false)
  assert.equal(isAllowedSecUrl('https://evilsec.gov/Archives/edgar/data/1/1/a.htm'), false)
  assert.equal(isAllowedSecUrl('https://user:pass@www.sec.gov/Archives/edgar/data/1/1/a.htm'), false)
  assert.equal(isAllowedSecUrl('https://www.sec.gov:8443/Archives/edgar/data/1/1/a.htm'), false)
})

test('uses injected fetch, sends SEC headers, disables redirects and normalizes the feed', async () => {
  const calls: Array<{ url: string; init?: RequestInit }> = []
  const adapter = new SecSourceAdapter({
    userAgent: USER_AGENT,
    fetch: async (input, init) => {
      calls.push({ url: String(input), init })
      return response(rssFixture)
    },
  })

  const items = await adapter.fetchFeed('https://www.sec.gov/cgi-bin/browse-edgar?action=getcurrent', OBSERVED_AT)

  assert.equal(items.length, 1)
  assert.equal(calls.length, 1)
  assert.equal(calls[0]?.init?.redirect, 'error')
  assert.equal(new Headers(calls[0]?.init?.headers).get('User-Agent'), USER_AGENT)
  assert.equal(new Headers(calls[0]?.init?.headers).get('Accept'), 'application/rss+xml, application/atom+xml, application/xml, text/xml;q=0.9')
})

test('rejects non-allowlisted request URLs and non-allowlisted final response URLs before returning content', async () => {
  let calls = 0
  const adapter = new SecSourceAdapter({ userAgent: USER_AGENT, fetch: async () => {
    calls += 1
    return response(rssFixture)
  } })
  await assert.rejects(() => adapter.fetchFeed('https://evil.example/feed'), (error: unknown) => {
    assert.ok(error instanceof SecSourceError)
    assert.equal(error.code, 'SEC_INVALID_URL')
    return true
  })
  assert.equal(calls, 0)

  const redirected = new SecSourceAdapter({ userAgent: USER_AGENT, fetch: async () => {
    const result = response(rssFixture)
    Object.defineProperty(result, 'url', { value: 'https://evil.example/redirected', configurable: true })
    return result
  } })
  await assert.rejects(() => redirected.fetchFeed('https://www.sec.gov/cgi-bin/browse-edgar'), /redirect|allowlist/i)
})

test('enforces HTTP status and bounded response size including chunked bodies', async () => {
  const adapter = new SecSourceAdapter({ userAgent: USER_AGENT, maxResponseBytes: 32, fetch: async () => response('forbidden', { status: 403 }) })
  await assert.rejects(() => adapter.fetchFeed('https://www.sec.gov/cgi-bin/browse-edgar'), (error: unknown) => {
    assert.ok(error instanceof SecSourceError)
    assert.equal(error.code, 'SEC_HTTP_ERROR')
    return true
  })

  const tooLarge = new SecSourceAdapter({ userAgent: USER_AGENT, maxResponseBytes: 32, fetch: async () => response(rssFixture, { headers: { 'content-length': String(Buffer.byteLength(rssFixture)) } }) })
  await assert.rejects(() => tooLarge.fetchFeed('https://www.sec.gov/cgi-bin/browse-edgar'), /too large|响应过大/i)

  const chunked = new SecSourceAdapter({ userAgent: USER_AGENT, maxResponseBytes: 16, fetch: async () => new Response(new ReadableStream({
    start(controller) {
      controller.enqueue(new TextEncoder().encode('1234567890'))
      controller.enqueue(new TextEncoder().encode('1234567890'))
      controller.close()
    },
  }), { status: 200, headers: { 'content-type': 'application/xml' } }) })
  await assert.rejects(() => chunked.fetchFeed('https://www.sec.gov/cgi-bin/browse-edgar'), /too large|响应过大/i)
})

test('aborts slow injected requests at the configured timeout', async () => {
  const adapter = new SecSourceAdapter({
    userAgent: USER_AGENT,
    timeoutMs: 10,
    fetch: async (_input, init) => new Promise<Response>((_resolve, reject) => {
      init?.signal?.addEventListener('abort', () => reject(new DOMException('aborted', 'AbortError')), { once: true })
    }),
  })

  await assert.rejects(() => adapter.fetchFeed('https://www.sec.gov/cgi-bin/browse-edgar'), (error: unknown) => {
    assert.ok(error instanceof SecSourceError)
    assert.equal(error.code, 'SEC_TIMEOUT')
    return true
  })
})

test('fetches an Archives document with bounded plain-text extraction and a content hash', async () => {
  const documentUrl = 'https://www.sec.gov/Archives/edgar/data/1234567/000123456726000001/clinical.htm'
  const adapter = new SecSourceAdapter({
    userAgent: USER_AGENT,
    minRequestIntervalMs: 0,
    fetch: async (_input, init) => {
      assert.equal(new Headers(init?.headers).get('User-Agent'), USER_AGENT)
      assert.equal(init?.redirect, 'error')
      return response('<html><head><style>.x{display:none}</style></head><body><h1>Phase 3</h1><script>alert(1)</script><p>Primary endpoint met &amp; no new safety signal.</p></body></html>')
    },
  })

  const document = await adapter.fetchDocument(`${documentUrl}?download=1#fragment`)
  assert.equal(document.documentUrl, documentUrl)
  assert.equal(document.text, 'Phase 3 Primary endpoint met & no new safety signal.')
  assert.match(document.contentHash, /^[a-f0-9]{64}$/)
})
