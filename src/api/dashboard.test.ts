import assert from 'node:assert/strict'
import test from 'node:test'

import { DashboardRequestError, requestDashboard } from './dashboard.ts'

test('dashboard request preserves status and provider diagnostics from an HTTP failure', async () => {
  const provider = {
    id: 'alpaca' as const,
    label: 'Alpaca 完整 SIP',
    ok: false,
    cadence: 'delayed-15m' as const,
    message: 'upstream unavailable',
  }
  const fetcher: typeof fetch = async () => new Response(JSON.stringify({
    success: false,
    error: '行情提供方暂不可用',
    providers: [provider],
  }), { status: 503, headers: { 'content-type': 'application/json' } })

  await assert.rejects(
    requestDashboard(fetcher),
    (error: unknown) => {
      assert.ok(error instanceof DashboardRequestError)
      assert.equal(error.status, 503)
      assert.deepEqual(error.providers, [provider])
      assert.match(error.message, /行情提供方暂不可用/)
      return true
    },
  )
})
