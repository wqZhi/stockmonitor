import assert from 'node:assert/strict'
import test from 'node:test'

import {
  PersonalizationRequestError,
  parseDollarsToCents,
  parseOptionalPercentToBps,
  parsePercentToBps,
  requestPersonalization,
  saveAndGeneratePaperDecision,
} from './personalization.ts'

function jsonResponse(payload: unknown, status = 200) {
  return new Response(JSON.stringify(payload), { status, headers: { 'content-type': 'application/json' } })
}

test('converts strict dollar strings to integer cents without floating point rounding', () => {
  assert.equal(parseDollarsToCents('0', '标准投入金额'), 0)
  assert.equal(parseDollarsToCents('123.4', '标准投入金额'), 12_340)
  assert.equal(parseDollarsToCents('123.45', '标准投入金额'), 12_345)
  assert.equal(parseDollarsToCents(' 001.05 ', '标准投入金额'), 105)
  assert.throws(() => parseDollarsToCents('12.345', '标准投入金额'), /最多两位小数/)
  assert.throws(() => parseDollarsToCents('1e3', '标准投入金额'), /有效金额/)
  assert.throws(() => parseDollarsToCents('-1', '标准投入金额'), /有效金额/)
  assert.throws(() => parseDollarsToCents('', '标准投入金额'), /不能为空/)
})

test('converts percentages to integer basis points and enforces the 0–100 boundary', () => {
  assert.equal(parsePercentToBps('0', '当前仓位'), 0)
  assert.equal(parsePercentToBps('12.34', '当前仓位'), 1_234)
  assert.equal(parsePercentToBps('100', '当前仓位'), 10_000)
  assert.throws(() => parsePercentToBps('100.01', '当前仓位'), /0 到 100/)
  assert.throws(() => parsePercentToBps('1.234', '当前仓位'), /最多两位小数/)
})

test('an empty optional single-contribution limit remains null instead of becoming a zero lock', () => {
  assert.equal(parseOptionalPercentToBps('', '最大单次投入比例'), null)
  assert.equal(parseOptionalPercentToBps('0', '最大单次投入比例'), 0)
  assert.equal(parseOptionalPercentToBps('2.50', '最大单次投入比例'), 250)
})

test('personalization client reads saved inputs and posts the integer-only paper request', async () => {
  const calls: Array<{ url: string; init?: RequestInit }> = []
  const fetcher: typeof fetch = async (input, init) => {
    calls.push({ url: String(input), init })
    return jsonResponse({ success: true, data: { profile: null, latestDecision: null } })
  }

  await requestPersonalization('SPY', fetcher)
  await saveAndGeneratePaperDecision({
    requestId: '123e4567-e89b-42d3-a456-426614174000', symbol: 'SPY', input: {
      investmentMethod: 'DCA', baseContributionCents: 100_000, portfolioValueCents: 5_000_000,
      currentPositionBps: 2_000, targetPositionBps: 3_000, cashLimitCents: 150_000,
      riskTolerance: 'BALANCED', maxSingleContributionBps: 250,
    },
  }, fetcher)

  assert.deepEqual(calls.map(({ url, init }) => [url, init?.method ?? 'GET']), [
    ['/api/personalization/default?symbol=SPY', 'GET'],
    ['/api/personalization/recommendations', 'POST'],
  ])
  assert.equal(calls[1]?.init?.body, JSON.stringify({
    requestId: '123e4567-e89b-42d3-a456-426614174000', symbol: 'SPY', input: {
      investmentMethod: 'DCA', baseContributionCents: 100_000, portfolioValueCents: 5_000_000,
      currentPositionBps: 2_000, targetPositionBps: 3_000, cashLimitCents: 150_000,
      riskTolerance: 'BALANCED', maxSingleContributionBps: 250,
    },
  }))
})

test('personalization client preserves structured server failures', async () => {
  const fetcher: typeof fetch = async () => jsonResponse({ success: false, error: { code: 'UNSUPPORTED_SYMBOL', message: '该 ETF 暂不支持个性化建议', field: 'symbol' } }, 422)
  await assert.rejects(requestPersonalization('IWM', fetcher), (error: unknown) => {
    assert.ok(error instanceof PersonalizationRequestError)
    assert.equal(error.code, 'UNSUPPORTED_SYMBOL')
    assert.equal(error.field, 'symbol')
    return true
  })
})
