import assert from 'node:assert/strict'
import test from 'node:test'

import { requestWheelMarketAccount, requestWheelMarketOptions, requestWheelMarketStatus } from './wheelMarket.ts'

const ok = (data: unknown) => Promise.resolve(new Response(JSON.stringify({ success: true, data }), {
  status: 200,
  headers: { 'Content-Type': 'application/json' },
}))

test('requests read-only Wheel market status, account, and filtered options', async () => {
  const urls: string[] = []
  const fetcher = (input: string | URL | Request) => {
    urls.push(String(input))
    if (String(input).includes('/options?')) return ok({ symbol: 'QQQ', underlyingPriceCents: 44_000, marketDataAt: '2026-08-18T14:00:00Z', feed: 'indicative', contracts: [] })
    if (String(input).endsWith('/account')) return ok({ status: 'ACTIVE', cashCents: 5_000_000, buyingPowerCents: 5_000_000, optionsBuyingPowerCents: 5_000_000, positions: [] })
    return ok({ configured: true, mode: 'PAPER', provider: 'ALPACA', tradingEnabled: false, marketDataFeed: 'indicative' })
  }

  const status = await requestWheelMarketStatus(fetcher as typeof fetch)
  const account = await requestWheelMarketAccount(fetcher as typeof fetch)
  const options = await requestWheelMarketOptions('qqq', 'CASH_SECURED_PUT', 30, 45, fetcher as typeof fetch)

  assert.equal(status.tradingEnabled, false)
  assert.equal(account.status, 'ACTIVE')
  assert.equal(options.symbol, 'QQQ')
  assert.match(urls[2] ?? '', /symbol=QQQ&strategy=CASH_SECURED_PUT&dteMin=30&dteMax=45/)
})

test('read-only Wheel market client returns safe server errors', async () => {
  const fetcher = () => Promise.resolve(new Response(JSON.stringify({
    success: false,
    error: { code: 'PROVIDER_NOT_CONFIGURED', message: 'Alpaca 只读连接尚未配置' },
  }), { status: 503, headers: { 'Content-Type': 'application/json' } }))
  await assert.rejects(() => requestWheelMarketAccount(fetcher as typeof fetch), /尚未配置/)
})

test('read-only Wheel market client rejects transport and malformed success responses safely', async () => {
  const networkFailure = () => Promise.reject('offline')
  await assert.rejects(
    () => requestWheelMarketStatus(networkFailure as typeof fetch),
    /无法连接只读行情服务/,
  )

  const invalidJson = () => Promise.resolve(new Response('not-json', { status: 502 }))
  await assert.rejects(
    () => requestWheelMarketStatus(invalidJson as typeof fetch),
    /返回无效数据（HTTP 502）/,
  )

  const invalidEnvelope = () => Promise.resolve(new Response(JSON.stringify({ data: {} }), {
    status: 200,
    headers: { 'Content-Type': 'application/json' },
  }))
  await assert.rejects(
    () => requestWheelMarketStatus(invalidEnvelope as typeof fetch),
    /返回无效数据（HTTP 200）/,
  )

  const failedSuccessEnvelope = () => Promise.resolve(new Response(JSON.stringify({ success: true, data: {} }), {
    status: 503,
    headers: { 'Content-Type': 'application/json' },
  }))
  await assert.rejects(
    () => requestWheelMarketStatus(failedSuccessEnvelope as typeof fetch),
    /响应异常（HTTP 503）/,
  )
})
