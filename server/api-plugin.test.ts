import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import test from 'node:test'

import type { DashboardApiResponse } from '../src/api/dashboard.ts'
import { loadRuleConfig, type RuleConfig, type RuleConfigPatch } from './config/rules.ts'
import {
  createSqliteRadarCandidateService,
  createSqliteRadarCommitmentService,
  createSqliteSingleStockResearchService,
  marketApiPlugin,
  type MarketApiDependencies,
  type OpportunityRadarApiService,
} from './api-plugin.ts'
import { openSignalDatabase } from './db/database.ts'
import { SqliteSingleStockResearchRepository } from './db/single-stock-research-repository.ts'
import { SqliteWatchlistRepository } from './db/watchlist-repository.ts'

interface TestResponse {
  status: number
  headers: Record<string, string>
  body: Record<string, unknown>
}

type Middleware = (
  request: import('node:http').IncomingMessage,
  response: import('node:http').ServerResponse,
) => void | Promise<void>

function createHarness(
  dependencies: MarketApiDependencies,
  config: Parameters<typeof marketApiPlugin>[0] = {},
) {
  const handlers = new Map<string, Middleware>()
  const plugin = marketApiPlugin(config, dependencies)
  const configureServer = plugin.configureServer
  if (typeof configureServer !== 'function') throw new Error('configureServer hook is unavailable')
  configureServer.call({} as never, {
    middlewares: {
      use(path: string, handler: Middleware) {
        handlers.set(path, handler)
      },
    },
  } as never)

  return {
    async invoke(
      path: string,
      method: string,
      body?: string | readonly string[],
      requestHeaders: Record<string, string> = {},
      requestError?: Error,
    ): Promise<TestResponse> {
      const registeredPath = [...handlers.keys()]
        .filter((candidate) => path === candidate || path.startsWith(`${candidate}/`) || path.startsWith(`${candidate}?`))
        .sort((left, right) => right.length - left.length)[0]
      const handler = registeredPath ? handlers.get(registeredPath) : undefined
      assert.ok(handler, `missing handler for ${path}`)

      const request = new EventEmitter() as import('node:http').IncomingMessage
      request.method = method
      request.url = path.slice(registeredPath?.length ?? 0) || '/'
      request.headers = Object.fromEntries(
        Object.entries(requestHeaders).map(([name, value]) => [name.toLowerCase(), value]),
      )
      let destroyed = false
      request.destroy = (() => {
        destroyed = true
        return request
      }) as typeof request.destroy

      const headers: Record<string, string> = {}
      let settle!: (response: TestResponse) => void
      const completed = new Promise<TestResponse>((resolve) => { settle = resolve })
      const rawResponse = {
        statusCode: 200,
        setHeader(name: string, value: string | number | readonly string[]) {
          headers[name.toLowerCase()] = String(value)
          return rawResponse
        },
        end(payload?: string) {
          settle({
            status: rawResponse.statusCode,
            headers,
            body: payload ? JSON.parse(payload) as Record<string, unknown> : {},
          })
          return rawResponse
        },
      }
      const response = rawResponse as unknown as import('node:http').ServerResponse

      const operation = Promise.resolve(handler(request, response))
      queueMicrotask(() => {
        if (requestError) {
          request.emit('error', requestError)
          return
        }
        if (body !== undefined) {
          const chunks = typeof body === 'string' ? [body] : body
          for (const chunk of chunks) {
            request.emit('data', Buffer.from(chunk))
            if (destroyed) break
          }
        }
        if (!destroyed) request.emit('end')
      })

      const result = await completed
      await operation
      return result
    },
  }
}

function makeRuleStore() {
  let rules = loadRuleConfig()
  let updateCalls = 0
  const dependencies: Pick<MarketApiDependencies, 'loadRuleConfig' | 'updateRuleConfig'> = {
    loadRuleConfig: () => rules,
    updateRuleConfig: (patch) => {
      updateCalls += 1
      rules = applyPatch(rules, patch)
      return rules
    },
  }
  return { dependencies, get rules() { return rules }, get updateCalls() { return updateCalls } }
}

function applyPatch(current: RuleConfig, patch: RuleConfigPatch): RuleConfig {
  return {
    ...current,
    cooldownMinutes: patch.cooldownMinutes ?? current.cooldownMinutes,
    freshness: {
      ...current.freshness,
      enforceGating: patch.enforceFreshness ?? current.freshness.enforceGating,
    },
    stage: {
      ...current.stage,
      setupSectors: patch.requireThreeSectors === undefined
        ? current.stage.setupSectors
        : patch.requireThreeSectors ? 3 : 2,
    },
  }
}

function makeOpportunityRadarService() {
  const calls: Array<{ method: string; input?: unknown }> = []
  const feedbackRequestIds = new Set<string>()
  const service: OpportunityRadarApiService = {
    getStatus(now) {
      calls.push({ method: 'getStatus', input: now })
      return { mode: 'SHADOW', providerStatus: 'DELAYED' }
    },
    list(input) {
      calls.push({ method: 'list', input })
      return { items: [{ id: 'opp-1' }], nextCursor: null }
    },
    getDetail(id) {
      calls.push({ method: 'getDetail', input: id })
      return id === 'missing' ? null : { id }
    },
    appendFeedback(input) {
      calls.push({ method: 'appendFeedback', input })
      const inserted = !feedbackRequestIds.has(input.requestId)
      feedbackRequestIds.add(input.requestId)
      return { inserted, feedback: { ...input } }
    },
  }
  return { service, calls }
}

test('opportunity radar is disabled by default and exposes no service data', async () => {
  const radar = makeOpportunityRadarService()
  const harness = createHarness({ opportunityRadarService: radar.service })

  const response = await harness.invoke('/api/opportunities/status', 'GET')

  assert.equal(response.status, 404)
  assert.deepEqual(response.body, {
    success: false,
    error: { code: 'FEATURE_DISABLED', message: '机会雷达功能已关闭' },
  })
  assert.equal(radar.calls.length, 0)
})

test('enabled opportunity radar lazily opens its configured server-only database', async () => {
  const harness = createHarness({}, { opportunityRadarEnabled: true, opportunityDbPath: ':memory:' })

  const response = await harness.invoke('/api/opportunities/status', 'GET')

  assert.equal(response.status, 200)
  assert.equal(response.body.success, true)
  assert.equal((response.body.data as { mode: string }).mode, 'SHADOW')
  assert.equal(JSON.stringify(response.body).includes(':memory:'), false)
  assert.equal((await harness.invoke('/api/opportunities?lifecycle=ACTIVE&cursor=forged', 'GET')).status, 400)
  const feedback = JSON.stringify({
    requestId: '00000000-0000-4000-8000-000000000002', rating: 'NOISY',
  })
  assert.equal((await harness.invoke('/api/opportunities/unknown/feedback', 'POST', feedback,
    { 'Content-Type': 'application/json' })).status, 404)
})

test('opportunity status and list APIs use strict paths, filters, limit, and cursor', async () => {
  const radar = makeOpportunityRadarService()
  const harness = createHarness({
    opportunityRadarEnabled: true,
    opportunityRadarService: radar.service,
    now: () => Date.parse('2026-08-20T18:00:00.000Z'),
  })

  const status = await harness.invoke('/api/opportunities/status', 'GET')
  const list = await harness.invoke(
    '/api/opportunities?lifecycle=ACTIVE&marketState=DELAYED&limit=25&cursor=opaque-token',
    'GET',
  )
  const defaulted = await harness.invoke('/api/opportunities?limit=100', 'GET')
  const closed = await harness.invoke('/api/opportunities?lifecycle=CLOSED&limit=10', 'GET')

  assert.equal(status.status, 200)
  assert.deepEqual(status.body, { success: true, data: { mode: 'SHADOW', providerStatus: 'DELAYED' } })
  assert.equal(list.status, 200)
  assert.equal(defaulted.status, 200)
  assert.equal(closed.status, 200)
  assert.deepEqual(list.body, { success: true, data: { items: [{ id: 'opp-1' }], nextCursor: null } })
  assert.deepEqual(radar.calls, [
    { method: 'getStatus', input: '2026-08-20T18:00:00.000Z' },
    {
      method: 'list',
      input: { lifecycle: 'ACTIVE', marketState: 'DELAYED', limit: 25, cursor: 'opaque-token' },
    },
    { method: 'list', input: { lifecycle: 'ACTIVE', limit: 100 } },
    { method: 'list', input: { lifecycle: 'CLOSED', limit: 10 } },
  ])

  const invalidPaths = [
    '/api/opportunities/status?extra=1',
    '/api/opportunities?lifecycle=BAD',
    '/api/opportunities?marketState=BAD',
    '/api/opportunities?limit=0',
    '/api/opportunities?limit=101',
    '/api/opportunities?cursor=',
    '/api/opportunities?limit=2&limit=3',
    '/api/opportunities?unknown=1',
  ]
  for (const path of invalidPaths) assert.equal((await harness.invoke(path, 'GET')).status, 400, path)
  assert.equal((await harness.invoke('/api/opportunities/status/more', 'GET')).status, 404)
  assert.equal((await harness.invoke('/api/opportunities/status', 'POST')).status, 405)
})

test('opportunity detail validates the id and maps an absent opportunity to 404', async () => {
  const radar = makeOpportunityRadarService()
  const harness = createHarness({ opportunityRadarEnabled: true, opportunityRadarService: radar.service })

  const found = await harness.invoke('/api/opportunities/opp_ABC-123', 'GET')
  const missing = await harness.invoke('/api/opportunities/missing', 'GET')

  assert.equal(found.status, 200)
  assert.deepEqual(found.body, { success: true, data: { id: 'opp_ABC-123' } })
  assert.equal(missing.status, 404)
  assert.equal((missing.body.error as { code: string }).code, 'NOT_FOUND')
  assert.equal((await harness.invoke('/api/opportunities/bad%20id', 'GET')).status, 400)
  assert.equal((await harness.invoke('/api/opportunities/opp.1', 'GET')).status, 400)
  assert.equal((await harness.invoke('/api/opportunities/opp-1?extra=1', 'GET')).status, 400)
  assert.equal((await harness.invoke('/api/opportunities/opp-1/more', 'GET')).status, 404)
  assert.equal((await harness.invoke('/api/opportunities/opp-1', 'DELETE')).status, 405)
})

test('opportunity feedback is same-origin JSON-only, bounded, strict, and enum validated', async () => {
  const radar = makeOpportunityRadarService()
  const harness = createHarness({
    opportunityRadarEnabled: true,
    opportunityRadarService: radar.service,
    maxRequestBodyBytes: 128,
    now: () => Date.parse('2026-08-20T18:00:00.000Z'),
  })
  const requestId = '00000000-0000-4000-8000-000000000001'
  const body = JSON.stringify({ requestId, rating: 'USEFUL' })

  const created = await harness.invoke(
    '/api/opportunities/opp-1/feedback', 'POST', body,
    { Host: '127.0.0.1:5173', Origin: 'http://127.0.0.1:5173', 'Content-Type': 'application/json; charset=utf-8' },
  )
  assert.equal(created.status, 201)
  assert.deepEqual(radar.calls.at(-1), {
    method: 'appendFeedback',
    input: {
      opportunityId: 'opp-1',
      requestId,
      rating: 'USEFUL',
      createdAt: '2026-08-20T18:00:00.000Z',
    },
  })
  const repeated = await harness.invoke(
    '/api/opportunities/opp-1/feedback', 'POST', body,
    { 'Content-Type': 'application/json' },
  )
  assert.equal(repeated.status, 200)

  assert.equal((await harness.invoke('/api/opportunities/opp-1/feedback', 'POST', body)).status, 415)
  assert.equal((await harness.invoke('/api/opportunities/opp-1/feedback', 'POST', body,
    { Host: '127.0.0.1:5173', Origin: 'http://evil.test', 'Content-Type': 'application/json' })).status, 403)
  assert.equal((await harness.invoke('/api/opportunities/opp-1/feedback', 'POST', 'x'.repeat(129),
    { 'Content-Type': 'application/json' })).status, 413)
  for (const invalid of [
    {},
    { requestId: 'bad', rating: 'USEFUL' },
    { requestId, rating: 'BAD' },
    { requestId, rating: 'NOISY', extra: true },
  ]) {
    assert.equal((await harness.invoke('/api/opportunities/opp-1/feedback', 'POST', JSON.stringify(invalid),
      { 'Content-Type': 'application/json' })).status, 400)
  }
  assert.equal((await harness.invoke('/api/opportunities/opp-1/feedback?extra=1', 'POST', body,
    { 'Content-Type': 'application/json' })).status, 400)
  assert.equal((await harness.invoke('/api/opportunities/bad%20id/feedback', 'POST', body,
    { 'Content-Type': 'application/json' })).status, 400)
  assert.equal((await harness.invoke('/api/opportunities/opp-1/feedback', 'GET')).status, 405)
})

test('opportunity feedback maps an idempotency conflict without leaking repository errors', async () => {
  const radar = makeOpportunityRadarService()
  radar.service.appendFeedback = () => {
    throw new Error('requestId is already bound to different feedback')
  }
  const harness = createHarness({ opportunityRadarEnabled: true, opportunityRadarService: radar.service })

  const response = await harness.invoke('/api/opportunities/opp-1/feedback', 'POST', JSON.stringify({
    requestId: '00000000-0000-4000-8000-000000000003', rating: 'MISLEADING',
  }), { 'Content-Type': 'application/json' })

  assert.equal(response.status, 409)
  assert.deepEqual(response.body, {
    success: false,
    error: { code: 'CONFLICTING_REQUEST', message: 'requestId 已用于不同的反馈' },
  })
})

test('PUT /api/settings rejects wrong types, unsafe ranges, empty patches, and unknown fields', async () => {
  const store = makeRuleStore()
  const harness = createHarness(store.dependencies)
  const invalidBodies = [
    'null',
    '[]',
    '{}',
    JSON.stringify({ cooldownMinutes: -1 }),
    JSON.stringify({ cooldownMinutes: 4 }),
    JSON.stringify({ cooldownMinutes: 1.5 }),
    JSON.stringify({ cooldownMinutes: 1_441 }),
    JSON.stringify({ enforceFreshness: 'false' }),
    JSON.stringify({ requireThreeSectors: 1 }),
    JSON.stringify({ cooldownMinutes: 10, surprise: true }),
  ]

  for (const body of invalidBodies) {
    const response = await harness.invoke('/api/settings', 'PUT', body)
    assert.equal(response.status, 400, body)
    assert.equal(response.body.success, false)
    assert.equal(typeof response.body.error, 'string')
  }
  assert.equal(store.updateCalls, 0)
})

function watchlistItem(symbol: string, isCoreAsset = false) {
  return {
    symbol,
    displayName: `${symbol} ETF`,
    assetType: 'INDEX_THEME_ETF' as const,
    isCoreAsset,
    isPinned: isCoreAsset,
    sortOrder: 0,
    assessment: {
      capabilityCoverage: isCoreAsset ? 'FULL' as const : 'QUOTE_ONLY' as const,
      ruleValidationStatus: 'UNVALIDATED' as const,
      reasons: ['测试'],
      assessedAt: '2026-08-14T20:00:00.000Z',
    },
  }
}

function makeWatchlistService() {
  let items = [watchlistItem('SPY', true)]
  return {
    getDefault: () => ({
      id: 'default' as const,
      name: '我的 ETF' as const,
      items,
      capacity: { maxSymbols: 20, usedSymbols: items.length, realtimeSlots: 10, realtimeUsed: items.length, degradedSymbols: [] },
    }),
    validate: async (symbol: string) => watchlistItem(symbol),
    add: async (symbol: string) => {
      const item = { ...watchlistItem(symbol), sortOrder: items.length }
      items = [...items, item]
      return item
    },
    remove: async (symbol: string) => { items = items.filter((item) => item.symbol !== symbol) },
    reorder: async (symbols: readonly string[]) => {
      items = symbols.map((symbol, sortOrder) => ({ ...items.find((item) => item.symbol === symbol)!, sortOrder }))
      return {
        id: 'default' as const,
        name: '我的 ETF' as const,
        items,
        capacity: { maxSymbols: 20, usedSymbols: items.length, realtimeSlots: 10, realtimeUsed: items.length, degradedSymbols: [] },
      }
    },
  }
}

test('watchlist API exposes the approved plural REST contract', async () => {
  const service = makeWatchlistService()
  const harness = createHarness({ watchlistService: service })

  const initial = await harness.invoke('/api/watchlists/default', 'GET')
  assert.equal(initial.status, 200)
  assert.equal((initial.body.data as { id: string }).id, 'default')

  const validation = await harness.invoke('/api/symbols/validate?symbol=IWM', 'GET')
  assert.equal(validation.status, 200)
  assert.equal((validation.body.data as { symbol: string }).symbol, 'IWM')

  const created = await harness.invoke(
    '/api/watchlists/default/items', 'POST', JSON.stringify({ symbol: 'IWM' }), { 'Content-Type': 'application/json' },
  )
  assert.equal(created.status, 201)
  assert.equal((created.body.data as { symbol: string }).symbol, 'IWM')

  const ordered = await harness.invoke(
    '/api/watchlists/default/order', 'PUT', JSON.stringify({ symbols: ['IWM', 'SPY'] }), { 'Content-Type': 'application/json' },
  )
  assert.equal(ordered.status, 200)
  assert.deepEqual(((ordered.body.data as { items: Array<{ symbol: string }> }).items).map((item) => item.symbol), ['IWM', 'SPY'])

  const removed = await harness.invoke('/api/watchlists/default/items/IWM', 'DELETE')
  assert.equal(removed.status, 200)
  assert.equal((removed.body.data as { id: string }).id, 'default')
})

test('personalization API exposes GET defaults and serialized idempotent POST responses', async () => {
  const requestIds: string[] = []
  const service = {
    getDefault: (symbol: string) => ({ symbol, profile: null, assetPreference: null, latestDecision: null }),
    recommend: async (input: { requestId: string }) => {
      requestIds.push(input.requestId)
      return { created: requestIds.length === 1, data: { decision: { requestId: input.requestId } } }
    },
  }
  const harness = createHarness({ personalizationService: service as never })
  const defaults = await harness.invoke('/api/personalization/default?symbol=SPY', 'GET')
  assert.equal(defaults.status, 200)
  assert.equal((defaults.body.data as { symbol: string }).symbol, 'SPY')
  const body = JSON.stringify({ requestId: '123e4567-e89b-42d3-a456-426614174000', symbol: 'SPY', input: {
    investmentMethod: 'DCA', baseContributionCents: 100_000, portfolioValueCents: 5_000_000,
    currentPositionBps: 2_000, targetPositionBps: 3_000, cashLimitCents: 150_000,
    riskTolerance: 'BALANCED', maxSingleContributionBps: null,
  } })
  const created = await harness.invoke('/api/personalization/recommendations', 'POST', body, { 'Content-Type': 'application/json' })
  const repeated = await harness.invoke('/api/personalization/recommendations', 'POST', body, { 'Content-Type': 'application/json' })
  assert.equal(created.status, 201)
  assert.equal(repeated.status, 200)
})

test('Wheel Paper Mode API exposes isolated workspace reads and guarded mutations', async () => {
  const calls: string[] = []
  let observationWrites = 0
  const service = {
    getWorkspace: (symbol: string, limit: number) => { calls.push(`workspace:${symbol}:${limit}`); return { cycles: [], legs: [], settings: {} } },
    saveSettings: (request: unknown) => { calls.push('settings'); return request },
    createCycle: (request: unknown) => { calls.push('cycle'); return request },
    createCycleAndLeg: (cycle: unknown, leg: unknown) => { calls.push('position'); return { cycle, leg } },
    createLeg: (cycleId: string, request: unknown) => { calls.push(`leg:${cycleId}`); return request },
    recordEvent: (legId: string, request: unknown) => { calls.push(`event:${legId}`); return request },
    recordObservation: (legId: string, request: Record<string, unknown>) => {
      calls.push(`observation:${legId}`)
      observationWrites += 1
      return { created: observationWrites === 1, observation: { id: 'observation-1', legId, observedAt: '2026-08-18T16:00:00.000Z',
        ...request, underlyingSource: request.underlyingSource ?? 'MANUAL', metrics: {}, flags: [] } }
    },
    getObservations: (legId: string, limit: number) => { calls.push(`observations:${legId}:${limit}`); return [] },
  }
  const harness = createHarness({ wheelService: service as never })
  const uuid = '123e4567-e89b-42d3-a456-426614174000'
  assert.equal((await harness.invoke('/api/wheel/workspace?symbol=qqq&limit=10', 'GET')).status, 200)
  assert.equal((await harness.invoke('/api/wheel/workspace?symbol=QQQ&extra=1', 'GET')).status, 400)
  const cycleBody = JSON.stringify({ requestId: uuid, symbol: 'QQQ', strategy: 'CASH_SECURED_PUT' })
  assert.equal((await harness.invoke('/api/wheel/cycles', 'POST', cycleBody)).status, 415)
  assert.equal((await harness.invoke('/api/wheel/cycles', 'POST', cycleBody, { 'Content-Type': 'application/json' })).status, 201)
  const legInput = {
    strategy: 'CASH_SECURED_PUT', symbol: 'QQQ', contracts: 1, underlyingPriceCents: 44_000, strikePriceCents: 43_000,
    optionPriceCents: 250, bidCents: 225, askCents: 275, limitPriceCents: 250, feesCents: 50, dte: 35,
    deltaBps: -2_000, ivBps: 2_800, ivPercentileBps: 6_500, eventCheck: 'CLEAR', coverageConfirmed: true,
    assignmentPlanConfirmed: true, standardContractConfirmed: true,
  }
  assert.equal((await harness.invoke('/api/wheel/cycles/cycle-1/legs', 'POST', JSON.stringify({ requestId: uuid.replace(/0$/, '1'), input: legInput }), { 'Content-Type': 'application/json' })).status, 201)
  const positionBody = JSON.stringify({
    cycle: { requestId: uuid.replace(/0$/, '5'), symbol: 'QQQ', strategy: 'CASH_SECURED_PUT' },
    leg: { requestId: uuid.replace(/0$/, '6'), input: legInput },
  })
  assert.equal((await harness.invoke('/api/wheel/positions', 'POST', positionBody, { 'Content-Type': 'application/json' })).status, 201)
  assert.equal((await harness.invoke('/api/wheel/positions', 'POST', JSON.stringify({ ...JSON.parse(positionBody), extra: true }), { 'Content-Type': 'application/json' })).status, 400)
  assert.equal((await harness.invoke('/api/wheel/legs/leg-1/events', 'POST', JSON.stringify({ requestId: uuid.replace(/0$/, '2'), event: 'CLOSED' }), { 'Content-Type': 'application/json' })).status, 200)
  assert.equal((await harness.invoke('/api/wheel/legs/leg-1/events', 'POST', JSON.stringify({ requestId: uuid.replace(/0$/, '4'), event: 'CLOSED', underlyingPriceCents: 0 }), { 'Content-Type': 'application/json' })).status, 400)
  const observationBody = JSON.stringify({ requestId: uuid.replace(/0$/, '7'), marketDataAt: '2026-08-18T15:59:00.000Z',
    underlyingPriceCents: 44_000, optionMarkPriceCents: 125, dteRemaining: 34, estimatedCloseFeesCents: 4,
    underlyingSource: 'ALPACA_INDICATIVE', disciplineStatus: 'ON_PLAN', note: '按计划观察' })
  assert.equal((await harness.invoke('/api/wheel/legs/leg-1/observations', 'POST', observationBody)).status, 415)
  assert.equal((await harness.invoke('/api/wheel/legs/leg-1/observations', 'POST', observationBody,
    { Origin: 'http://evil.example', 'Content-Type': 'application/json' })).status, 403)
  assert.equal((await harness.invoke('/api/wheel/legs/leg-1/observations', 'POST', 'x'.repeat(8 * 1024 + 1),
    { 'Content-Type': 'application/json' })).status, 413)
  assert.equal((await harness.invoke('/api/wheel/legs/leg-1/observations', 'POST', observationBody, { 'Content-Type': 'application/json' })).status, 201)
  assert.equal((await harness.invoke('/api/wheel/legs/leg-1/observations', 'POST', observationBody, { 'Content-Type': 'application/json' })).status, 200)
  assert.equal((await harness.invoke('/api/wheel/legs/leg-1/observations?limit=7', 'GET')).status, 200)
  assert.equal((await harness.invoke('/api/wheel/legs/leg-1/observations?limit=0', 'GET')).status, 400)
  assert.equal((await harness.invoke('/api/wheel/legs/leg-1/observations/extra', 'GET')).status, 404)
  assert.equal((await harness.invoke('/api/wheel/legs/leg-1/observations', 'POST', JSON.stringify({ ...JSON.parse(observationBody), observedAt: 'client-owned' }), { 'Content-Type': 'application/json' })).status, 400)
  assert.equal((await harness.invoke('/api/wheel/settings', 'PUT', JSON.stringify({ requestId: uuid.replace(/0$/, '3'), dteMin: 30 }), { 'Content-Type': 'application/json' })).status, 200)
  assert.deepEqual(calls, ['workspace:QQQ:10', 'cycle', 'leg:cycle-1', 'position', 'event:leg-1',
    'observation:leg-1', 'observation:leg-1', 'observations:leg-1:7', 'settings'])
})

test('Wheel atomic position route keeps method, origin, size, path, and implementation guards', async () => {
  const uuid = '123e4567-e89b-42d3-a456-426614174000'
  const position = { cycle: { requestId: uuid, symbol: 'QQQ', strategy: 'CASH_SECURED_PUT' }, leg: { requestId: uuid.replace(/0$/, '1'), input: {
    strategy: 'CASH_SECURED_PUT', symbol: 'QQQ', contracts: 1, underlyingPriceCents: 44_000, strikePriceCents: 43_000,
    optionPriceCents: 250, bidCents: 225, askCents: 275, limitPriceCents: 250, feesCents: 50, dte: 35,
    deltaBps: -2_000, ivBps: 2_800, ivPercentileBps: 6_500, eventCheck: 'CLEAR', coverageConfirmed: true,
    assignmentPlanConfirmed: true, standardContractConfirmed: true,
  } } }
  const body = JSON.stringify(position)
  const service = { createCycleAndLeg: () => position }
  const harness = createHarness({ wheelService: service as never, maxRequestBodyBytes: 256 })
  assert.equal((await harness.invoke('/api/wheel/positions', 'GET')).status, 405)
  assert.equal((await harness.invoke('/api/wheel/positions', 'POST', body)).status, 415)
  assert.equal((await harness.invoke('/api/wheel/positions?extra=1', 'POST', body, { 'Content-Type': 'application/json' })).status, 404)
  assert.equal((await harness.invoke('/api/wheel/positions', 'POST', body, { Origin: 'http://evil.example', 'Content-Type': 'application/json' })).status, 403)
  assert.equal((await harness.invoke('/api/wheel/positions', 'POST', 'x'.repeat(257), { 'Content-Type': 'application/json' })).status, 413)
  const missingImplementation = createHarness({ wheelService: {} as never })
  assert.equal((await missingImplementation.invoke('/api/wheel/positions', 'POST', body, { 'Content-Type': 'application/json' })).status, 501)
})

test('Wheel Alpaca read-only API exposes status, Paper account, and strictly filtered option candidates', async () => {
  const calls: string[] = []
  const service = {
    getStatus: () => ({ configured: true, mode: 'PAPER', provider: 'ALPACA', tradingEnabled: false, marketDataFeed: 'indicative' }),
    getAccount: async () => {
      calls.push('account')
      return { status: 'ACTIVE', cashCents: 1_000_000, buyingPowerCents: 2_000_000, optionsBuyingPowerCents: 900_000, positions: [] }
    },
    getOptions: async (input: { symbol: string; strategy: string; dteMin: number; dteMax: number }) => {
      calls.push(`options:${input.symbol}:${input.strategy}:${input.dteMin}:${input.dteMax}`)
      return { symbol: input.symbol, underlyingPriceCents: 44_000, marketDataAt: '2026-08-18T13:30:00Z', feed: 'indicative', contracts: [] }
    },
  }
  const harness = createHarness({ wheelMarketReader: service as never })

  const status = await harness.invoke('/api/wheel/market/status', 'GET')
  assert.equal(status.status, 200)
  assert.deepEqual(status.body.data, service.getStatus())
  assert.equal((status.body.data as { tradingEnabled: boolean }).tradingEnabled, false)

  const account = await harness.invoke('/api/wheel/market/account', 'GET')
  assert.equal(account.status, 200)
  assert.equal((account.body.data as { cashCents: number }).cashCents, 1_000_000)

  const options = await harness.invoke('/api/wheel/market/options?symbol=qqq&strategy=CASH_SECURED_PUT&dteMin=30&dteMax=45', 'GET')
  assert.equal(options.status, 200)
  assert.equal((options.body.data as { symbol: string }).symbol, 'QQQ')
  assert.deepEqual(calls, ['account', 'options:QQQ:CASH_SECURED_PUT:30:45'])
})

test('Wheel Alpaca read-only routes reject unsafe methods, paths, origins, and query parameters before provider calls', async () => {
  let calls = 0
  const service = {
    getStatus: () => ({ configured: true }),
    getAccount: async () => { calls += 1; return {} },
    getOptions: async () => { calls += 1; return {} },
  }
  const harness = createHarness({ wheelMarketReader: service as never })

  assert.equal((await harness.invoke('/api/wheel/market/status', 'POST')).status, 405)
  assert.equal((await harness.invoke('/api/wheel/market/account?extra=1', 'GET')).status, 400)
  assert.equal((await harness.invoke('/api/wheel/market/account/extra', 'GET')).status, 404)
  assert.equal((await harness.invoke('/api/wheel/market/account', 'GET', undefined, { Host: '127.0.0.1:5173', Origin: 'http://evil.test' })).status, 403)
  for (const path of [
    '/api/wheel/market/options',
    '/api/wheel/market/options?symbol=BAD%20SYMBOL&strategy=CASH_SECURED_PUT&dteMin=30&dteMax=45',
    '/api/wheel/market/options?symbol=QQQ&strategy=BAD&dteMin=30&dteMax=45',
    '/api/wheel/market/options?symbol=QQQ&strategy=CASH_SECURED_PUT&dteMin=0&dteMax=45',
    '/api/wheel/market/options?symbol=QQQ&strategy=CASH_SECURED_PUT&dteMin=46&dteMax=45',
    '/api/wheel/market/options?symbol=QQQ&strategy=CASH_SECURED_PUT&dteMin=30&dteMax=45&extra=1',
  ]) assert.equal((await harness.invoke(path, 'GET')).status, 400, path)
  assert.equal(calls, 0)
})

test('Wheel Alpaca read-only API maps missing config and provider failures to stable sanitized errors', async () => {
  const missing = createHarness({ wheelMarketReader: {
    getStatus: () => ({ configured: false }),
    getAccount: async () => { throw Object.assign(new Error('secret should not leak'), { code: 'PROVIDER_NOT_CONFIGURED' }) },
    getOptions: async () => { throw Object.assign(new Error('secret should not leak'), { code: 'PROVIDER_NOT_CONFIGURED' }) },
  } as never })
  const notConfigured = await missing.invoke('/api/wheel/market/account', 'GET')
  assert.equal(notConfigured.status, 503)
  assert.deepEqual(notConfigured.body.error, { code: 'PROVIDER_NOT_CONFIGURED', message: 'Alpaca Paper 只读连接尚未配置' })
  assert.equal(JSON.stringify(notConfigured.body).includes('secret'), false)

  const unavailable = createHarness({ wheelMarketReader: {
    getStatus: () => ({ configured: true }),
    getAccount: async () => { throw Object.assign(new Error('APCA-API-SECRET-KEY: abc'), { code: 'PROVIDER_TIMEOUT' }) },
    getOptions: async () => { throw Object.assign(new Error('key=abc'), { code: 'PROVIDER_INVALID_RESPONSE' }) },
  } as never })
  assert.equal((await unavailable.invoke('/api/wheel/market/account', 'GET')).status, 504)
  const badResponse = await unavailable.invoke('/api/wheel/market/options?symbol=QQQ&strategy=COVERED_CALL&dteMin=30&dteMax=45', 'GET')
  assert.equal(badResponse.status, 502)
  assert.equal(JSON.stringify(badResponse.body).includes('abc'), false)
})

test('personalization POST enforces same-origin, JSON, byte limit, UUID, exact fields, and safe integer business bounds', async () => {
  const service = { getDefault: () => ({}), recommend: async () => ({ created: true, data: {} }) }
  const harness = createHarness({ personalizationService: service as never, maxRequestBodyBytes: 512 })
  const valid = { requestId: '123e4567-e89b-42d3-a456-426614174000', symbol: 'SPY', input: {
    investmentMethod: 'DCA', baseContributionCents: 100, portfolioValueCents: 10_000,
    currentPositionBps: 100, targetPositionBps: 200, cashLimitCents: 100,
    riskTolerance: 'BALANCED', maxSingleContributionBps: null,
  } }
  assert.equal((await harness.invoke('/api/personalization/recommendations', 'POST', JSON.stringify(valid))).status, 415)
  assert.equal((await harness.invoke('/api/personalization/recommendations', 'POST', JSON.stringify(valid),
    { Host: 'localhost:5173', Origin: 'http://evil.test', 'Content-Type': 'application/json' })).status, 403)
  assert.equal((await harness.invoke('/api/personalization/recommendations', 'POST', 'x'.repeat(513),
    { 'Content-Type': 'application/json' })).status, 413)
  assert.equal((await harness.invoke('/api/personalization/recommendations', 'POST', JSON.stringify({ ...valid, requestId: 'bad' }),
    { 'Content-Type': 'application/json' })).status, 400)
  assert.equal((await harness.invoke('/api/personalization/recommendations', 'POST', JSON.stringify({ ...valid, input: { ...valid.input, baseContributionCents: 1.2 } }),
    { 'Content-Type': 'application/json' })).status, 400)
  assert.equal((await harness.invoke('/api/personalization/recommendations', 'POST', JSON.stringify({ ...valid, input: { ...valid.input, maxSingleContributionBps: 0 } }),
    { 'Content-Type': 'application/json' })).status, 201)
  for (const invalidInput of [
    { ...valid.input, baseContributionCents: 99 },
    { ...valid.input, baseContributionCents: 100_000_001 },
    { ...valid.input, portfolioValueCents: 9_999 },
    { ...valid.input, portfolioValueCents: 1_000_000_000_001 },
    { ...valid.input, cashLimitCents: 10_001 },
  ]) {
    assert.equal((await harness.invoke('/api/personalization/recommendations', 'POST', JSON.stringify({ ...valid, input: invalidInput }),
      { 'Content-Type': 'application/json' })).status, 400)
  }
  assert.equal((await harness.invoke('/api/personalization/recommendations', 'POST', JSON.stringify({ ...valid, extra: true }),
    { 'Content-Type': 'application/json' })).status, 400)
})

test('watchlist writes enforce JSON content type, same-origin policy, 8 KiB limit, and strict request fields', async () => {
  const service = makeWatchlistService()
  const harness = createHarness({ watchlistService: service, maxRequestBodyBytes: 32 })

  const noContentType = await harness.invoke('/api/watchlists/default/items', 'POST', JSON.stringify({ symbol: 'IWM' }))
  assert.equal(noContentType.status, 415)
  const crossSite = await harness.invoke(
    '/api/watchlists/default/items', 'POST', JSON.stringify({ symbol: 'IWM' }),
    { Host: '127.0.0.1:5173', Origin: 'http://evil.example', 'Content-Type': 'application/json' },
  )
  assert.equal(crossSite.status, 403)
  const oversized = await harness.invoke(
    '/api/watchlists/default/items', 'POST', JSON.stringify({ symbol: 'IWM', padding: 'x'.repeat(64) }), { 'Content-Type': 'application/json' },
  )
  assert.equal(oversized.status, 413)
  const unknown = await harness.invoke(
    '/api/watchlists/default/items', 'POST', JSON.stringify({ symbol: 'IWM', extra: true }), { 'Content-Type': 'application/json' },
  )
  assert.equal(unknown.status, 400)
})

test('watchlist API rejects malformed symbols before calling the service and returns structured errors', async () => {
  const service = makeWatchlistService()
  let validateCalls = 0
  const harness = createHarness({ watchlistService: { ...service, validate: async (symbol) => { validateCalls += 1; return service.validate(symbol) } } })

  const response = await harness.invoke('/api/symbols/validate?symbol=BAD%20SYMBOL', 'GET')
  assert.equal(response.status, 400)
  assert.deepEqual(response.body.error, { code: 'INVALID_SYMBOL', message: '市场代码格式无效', field: 'symbol' })
  assert.equal(validateCalls, 0)
})

test('watchlist routes reject unrecognized path suffixes and query fields', async () => {
  const service = makeWatchlistService()
  const harness = createHarness({ watchlistService: service })

  assert.equal((await harness.invoke('/api/watchlists/default/unrecognized', 'GET')).status, 404)
  assert.equal((await harness.invoke('/api/watchlists/default/items/IWM', 'POST', '{}', { 'Content-Type': 'application/json' })).status, 404)
  assert.equal((await harness.invoke('/api/symbols/validate?symbol=IWM&extra=1', 'GET')).status, 400)
})

test('symbol validation rejects cross-site origins before provider access', async () => {
  const service = makeWatchlistService()
  let validateCalls = 0
  const harness = createHarness({
    watchlistService: { ...service, validate: async (symbol) => { validateCalls += 1; return service.validate(symbol) } },
  })
  const attempts: readonly Record<string, string>[] = [
    { Host: '127.0.0.1:5173', 'Sec-Fetch-Site': 'cross-site' },
    { Host: '127.0.0.1:5173', Origin: 'http://evil.example' },
    { Host: 'evil.example:5173', Origin: 'http://evil.example:5173' },
  ]

  for (const headers of attempts) {
    const response = await harness.invoke('/api/symbols/validate?symbol=IWM', 'GET', undefined, headers)
    assert.equal(response.status, 403)
    assert.equal((response.body.error as { code: string }).code, 'ORIGIN_FORBIDDEN')
  }
  assert.equal(validateCalls, 0)
})

test('symbol validation caches successes and failures by normalized symbol for a short TTL', async () => {
  const service = makeWatchlistService()
  let clock = 1_000
  let successCalls = 0
  const successHarness = createHarness({
    watchlistService: { ...service, validate: async (symbol) => { successCalls += 1; return service.validate(symbol) } },
    now: () => clock,
    symbolValidationCacheTtlMs: 100,
  })

  assert.equal((await successHarness.invoke('/api/symbols/validate?symbol=iwm', 'GET')).status, 200)
  assert.equal((await successHarness.invoke('/api/symbols/validate?symbol=IWM', 'GET')).status, 200)
  assert.equal(successCalls, 1)
  clock += 101
  assert.equal((await successHarness.invoke('/api/symbols/validate?symbol=IWM', 'GET')).status, 200)
  assert.equal(successCalls, 2)

  let failureCalls = 0
  const failureHarness = createHarness({
    watchlistService: { ...service, validate: async () => { failureCalls += 1; throw new Error('provider quota') } },
    now: () => 2_000,
    symbolValidationCacheTtlMs: 100,
  })
  assert.equal((await failureHarness.invoke('/api/symbols/validate?symbol=ARKK', 'GET')).status, 500)
  assert.equal((await failureHarness.invoke('/api/symbols/validate?symbol=arkk', 'GET')).status, 500)
  assert.equal(failureCalls, 1)
})

test('DELETE rejects query strings and every request body without executing the mutation', async () => {
  const service = makeWatchlistService()
  let removeCalls = 0
  const harness = createHarness({
    watchlistService: { ...service, remove: async (symbol) => { removeCalls += 1; return service.remove(symbol) } },
  })

  assert.equal((await harness.invoke('/api/watchlists/default/items/IWM?force=true', 'DELETE')).status, 400)
  assert.equal((await harness.invoke('/api/watchlists/default/items/IWM', 'DELETE', '{}')).status, 400)
  assert.equal((await harness.invoke(
    '/api/watchlists/default/items/IWM', 'DELETE', undefined, { 'Transfer-Encoding': 'chunked' },
  )).status, 400)
  assert.equal(removeCalls, 0)
})

test('DELETE enforces the 8 KiB request boundary before executing the mutation', async () => {
  const service = makeWatchlistService()
  let removeCalls = 0
  const harness = createHarness({
    watchlistService: { ...service, remove: async (symbol) => { removeCalls += 1; return service.remove(symbol) } },
    maxRequestBodyBytes: 8,
  })

  const response = await harness.invoke('/api/watchlists/default/items/IWM', 'DELETE', ['1234', '56789'])
  assert.equal(response.status, 413)
  assert.equal(removeCalls, 0)
})

test('PUT /api/settings rejects request bodies larger than the configured limit', async () => {
  const store = makeRuleStore()
  const harness = createHarness({ ...store.dependencies, maxRequestBodyBytes: 32 })

  const response = await harness.invoke(
    '/api/settings',
    'PUT',
    [JSON.stringify({ cooldownMinutes: 10 }), ' '.repeat(64)],
  )

  assert.equal(response.status, 413)
  assert.equal(response.body.success, false)
  assert.match(String(response.body.error), /过大/)
  assert.equal(store.updateCalls, 0)
})

test('request socket failures return a stable message without leaking transport details', async () => {
  const store = makeRuleStore()
  const harness = createHarness(store.dependencies)
  const response = await harness.invoke(
    '/api/settings',
    'PUT',
    undefined,
    {},
    new Error('ECONNRESET secret-proxy.internal /Users/private/socket'),
  )

  assert.equal(response.status, 400)
  assert.equal(response.body.error, '读取请求数据失败')
  assert.doesNotMatch(JSON.stringify(response.body), /ECONNRESET|secret-proxy|\/Users\/private/)
  assert.equal(store.updateCalls, 0)
})

test('PUT /api/settings does not expose filesystem details when persistence fails', async () => {
  const store = makeRuleStore()
  const harness = createHarness({
    ...store.dependencies,
    updateRuleConfig: () => { throw new Error('EACCES: /Users/private/config/signal-rules.json') },
  })

  const response = await harness.invoke('/api/settings', 'PUT', JSON.stringify({ cooldownMinutes: 30 }))

  assert.equal(response.status, 400)
  assert.equal(response.body.error, '设置保存失败，请稍后重试')
})

test('PUT /api/settings rejects cross-site and mismatched browser origins before updating rules', async () => {
  const store = makeRuleStore()
  const harness = createHarness(store.dependencies)
  const attempts: readonly Record<string, string>[] = [
    { Host: '127.0.0.1:5173', 'Sec-Fetch-Site': 'cross-site' },
    { Host: '127.0.0.1:5173', Origin: 'http://evil.example' },
    { Host: '127.0.0.1:5173', Origin: 'not a valid URL' },
    { Host: '127.0.0.1:5173', Origin: 'http://127.0.0.1:5173/path' },
    { Origin: 'http://127.0.0.1:5173' },
  ]

  for (const headers of attempts) {
    const response = await harness.invoke(
      '/api/settings',
      'PUT',
      JSON.stringify({ cooldownMinutes: 30 }),
      headers,
    )
    assert.equal(response.status, 403, JSON.stringify(headers))
    assert.equal(response.body.success, false)
    assert.match(String(response.body.error), /同源|跨站/)
  }
  assert.equal(store.updateCalls, 0)
})

test('PUT /api/settings accepts the exact local app origin and no-Origin command-line requests', async () => {
  const browserStore = makeRuleStore()
  const browserHarness = createHarness(browserStore.dependencies)
  const localOrigins = [
    { Host: '127.0.0.1:5173', Origin: 'http://127.0.0.1:5173', 'Sec-Fetch-Site': 'same-origin' },
    { Host: 'localhost:5173', Origin: 'http://localhost:5173', 'Sec-Fetch-Site': 'same-origin' },
    { Host: '[::1]:5173', Origin: 'http://[::1]:5173', 'Sec-Fetch-Site': 'same-origin' },
  ]
  for (const headers of localOrigins) {
    const browserResponse = await browserHarness.invoke(
      '/api/settings', 'PUT', JSON.stringify({ cooldownMinutes: 30 }), headers,
    )
    assert.equal(browserResponse.status, 200, JSON.stringify(headers))
  }

  const cliStore = makeRuleStore()
  const cliHarness = createHarness(cliStore.dependencies)
  const cliResponse = await cliHarness.invoke(
    '/api/settings',
    'PUT',
    JSON.stringify({ cooldownMinutes: 30 }),
  )

  assert.equal(browserStore.updateCalls, 3)
  assert.equal(cliResponse.status, 200)
  assert.equal(cliStore.updateCalls, 1)
})

test('settings update drains an old dashboard build, fences its cache, and blocks new builds until committed', async () => {
  const store = makeRuleStore()
  let resolveFirstBuild!: (value: DashboardApiResponse) => void
  const firstBuild = new Promise<DashboardApiResponse>((resolve) => { resolveFirstBuild = resolve })
  let buildCalls = 0
  const dashboard = { success: true } as DashboardApiResponse
  const harness = createHarness({
    ...store.dependencies,
    buildDashboard: async () => {
      buildCalls += 1
      return buildCalls === 1 ? firstBuild : dashboard
    },
  })

  const firstGet = harness.invoke('/api/dashboard', 'GET')
  await Promise.resolve()
  const update = harness.invoke('/api/settings', 'PUT', JSON.stringify({ cooldownMinutes: 30 }))
  await Promise.resolve()
  const secondGet = harness.invoke('/api/dashboard', 'GET')
  await Promise.resolve()

  assert.equal(buildCalls, 1, 'new dashboard builds must wait behind a settings write')
  assert.equal(store.updateCalls, 0, 'rules must not change while an old build can still publish')

  resolveFirstBuild(dashboard)
  assert.equal((await firstGet).status, 200)
  assert.equal((await update).status, 200)
  assert.equal((await secondGet).status, 200)
  assert.equal(store.updateCalls, 1)
  assert.equal(buildCalls, 2, 'the old generation must not refill the cache')
})

test('concurrent partial settings writes are serialized without losing fields', async () => {
  const store = makeRuleStore()
  const harness = createHarness(store.dependencies)

  const [cooldownResponse, freshnessResponse] = await Promise.all([
    harness.invoke('/api/settings', 'PUT', JSON.stringify({ cooldownMinutes: 30 })),
    harness.invoke('/api/settings', 'PUT', JSON.stringify({ enforceFreshness: false })),
  ])

  assert.equal(cooldownResponse.status, 200)
  assert.equal(freshnessResponse.status, 200)
  assert.equal(store.rules.cooldownMinutes, 30)
  assert.equal(store.rules.freshness.enforceGating, false)
  assert.equal(store.updateCalls, 2)
})

test('single-stock analysis API enforces exact GET path and returns the observation envelope', async () => {
  const service = { get: async (symbol: string) => ({ symbol, capabilityCoverage: 'PARTIAL' }) }
  const harness = createHarness({ singleStockAnalysisService: service as never })

  const response = await harness.invoke('/api/single-stock-analyses/AAPL', 'GET')
  assert.equal(response.status, 200)
  assert.equal(response.body.success, true)
  assert.equal((response.body.data as { symbol: string }).symbol, 'AAPL')
  assert.equal((await harness.invoke('/api/single-stock-analyses/AAPL?extra=1', 'GET')).status, 400)
  assert.equal((await harness.invoke('/api/single-stock-analyses/AAPL/more', 'GET')).status, 400)
  assert.equal((await harness.invoke('/api/single-stock-analyses/AAPL', 'POST')).status, 405)
})

test('single-stock analysis rejects invalid symbols and cross-site origins before service/cache access', async () => {
  let calls = 0
  const service = { get: async (symbol: string) => { calls += 1; return { symbol } } }
  const harness = createHarness({ singleStockAnalysisService: service as never })

  assert.equal((await harness.invoke('/api/single-stock-analyses/BAD%20SYMBOL', 'GET')).status, 400)
  assert.equal((await harness.invoke('/api/single-stock-analyses/AAPL', 'GET', undefined,
    { Host: '127.0.0.1:5173', Origin: 'http://evil.example' })).status, 403)
  assert.equal(calls, 0)
})

test('single-stock analysis caches success/failure, coalesces concurrent requests, expires, and stays bounded', async () => {
  let clock = 1_000
  let calls = 0
  let release!: () => void
  const gate = new Promise<void>((resolve) => { release = resolve })
  const service = { get: async (symbol: string) => { calls += 1; if (symbol === 'AAPL') await gate; return { symbol } } }
  const harness = createHarness({ singleStockAnalysisService: service as never, now: () => clock, singleStockAnalysisCacheTtlMs: 100 })

  const first = harness.invoke('/api/single-stock-analyses/AAPL', 'GET')
  const second = harness.invoke('/api/single-stock-analyses/aapl', 'GET')
  await Promise.resolve()
  assert.equal(calls, 1)
  release()
  assert.equal((await first).status, 200)
  assert.equal((await second).status, 200)
  clock += 101
  assert.equal((await harness.invoke('/api/single-stock-analyses/AAPL', 'GET')).status, 200)
  assert.equal(calls, 2)

  const bounded = createHarness({
    singleStockAnalysisService: { get: async (symbol: string) => { calls += 1; return { symbol } } } as never,
    now: () => 5_000,
  })
  for (let index = 0; index < 257; index += 1) {
    const symbol = `A${index.toString(36).toUpperCase()}`
    assert.equal((await bounded.invoke(`/api/single-stock-analyses/${symbol}`, 'GET')).status, 200)
  }
  const before = calls
  await bounded.invoke('/api/single-stock-analyses/A0', 'GET')
  assert.equal(calls, before + 1, 'the oldest entry must be evicted at the 256-entry limit')
})

test('single-stock analysis maps domain failures without leaking provider details', async () => {
  const harness = createHarness({
    singleStockAnalysisService: { get: async () => { throw Object.assign(new Error('/private/key failed'), { code: 'PROVIDER_UNAVAILABLE' }) } } as never,
  })
  const response = await harness.invoke('/api/single-stock-analyses/AAPL', 'GET')
  assert.equal(response.status, 503)
  assert.deepEqual(response.body.error, { code: 'PROVIDER_UNAVAILABLE', message: '单股行情暂不可用，请稍后重试' })
})

test('single-stock research API is GET-only, exact, same-origin guarded, and returns its frozen envelope', async () => {
  const calls: string[] = []
  const data = {
    symbol: 'AAPL', researchStatus: 'RESEARCHING', ruleValidationStatus: 'UNVALIDATED', ruleVersion: 'v0.3',
    methodVersion: 'close-to-close-adjusted-v1', coverage: { observations: 1, matured5d: 0, matured20d: 0,
      pending5d: 1, pending20d: 1, firstAt: '2026-08-14T20:00:00.000Z', lastAt: '2026-08-14T20:00:00.000Z' },
    latestObservations: [], summaries: { horizons: [], regimes: [], sensitivity: [] },
  }
  const harness = createHarness({ singleStockResearchService: { get: (symbol: string) => { calls.push(symbol); return data } } })

  const response = await harness.invoke('/api/single-stock-research/aapl', 'GET')
  assert.equal(response.status, 200)
  assert.deepEqual(response.body, { success: true, data })
  assert.equal((await harness.invoke('/api/single-stock-research/AAPL?extra=1', 'GET')).status, 400)
  assert.equal((await harness.invoke('/api/single-stock-research/AAPL/more', 'GET')).status, 400)
  assert.equal((await harness.invoke('/api/single-stock-research/AAPL', 'POST')).status, 405)
  assert.deepEqual(calls, ['AAPL'])
})

test('single-stock research rejects cross-site and malformed symbols before database/service access', async () => {
  let calls = 0
  const harness = createHarness({ singleStockResearchService: { get: () => { calls += 1; return {} } } })

  assert.equal((await harness.invoke('/api/single-stock-research/BAD%20SYMBOL', 'GET')).status, 400)
  assert.equal((await harness.invoke('/api/single-stock-research/AAPL', 'GET', undefined,
    { Host: '127.0.0.1:5173', Origin: 'http://evil.example' })).status, 403)
  assert.equal(calls, 0)
})

test('disabled single-stock research validates method, origin, and exact path before returning 404 without DB access', async () => {
  let calls = 0
  const harness = createHarness({
    singleStockResearchEnabled: false,
    singleStockResearchService: { get: () => { calls += 1; return {} } },
  })
  assert.equal((await harness.invoke('/api/single-stock-research/AAPL', 'GET')).status, 404)
  assert.equal((await harness.invoke('/api/single-stock-research/AAPL?x=1', 'GET')).status, 400)
  assert.equal((await harness.invoke('/api/single-stock-research/AAPL', 'POST')).status, 405)
  assert.equal((await harness.invoke('/api/single-stock-research/AAPL', 'GET', undefined,
    { Host: 'localhost:5173', Origin: 'http://evil.test' })).status, 403)
  assert.equal(calls, 0)
})

test('single-stock research maps domain and internal failures without provider, SQL, or path details', async () => {
  for (const [code, expectedStatus] of [['NOT_FOUND', 404], ['UNSUPPORTED_ASSET', 409], ['BROKEN', 500]] as const) {
    const harness = createHarness({ singleStockResearchService: { get: () => {
      throw Object.assign(new Error('SQLITE /Users/private/signals.sqlite provider-key'), { code })
    } } })
    const response = await harness.invoke('/api/single-stock-research/AAPL', 'GET')
    assert.equal(response.status, expectedStatus)
    assert.equal(JSON.stringify(response.body).includes('/Users/private'), false)
    assert.equal(JSON.stringify(response.body).includes('provider-key'), false)
  }
})

test('default single-stock research service reads the v13 ledger, caps observations, and maps numeric horizons to API labels', async () => {
  const database = openSignalDatabase(':memory:')
  const watchlists = new SqliteWatchlistRepository(database)
  watchlists.addItem({
    symbol: 'AAPL', displayName: 'Apple Inc.', assetType: 'SINGLE_STOCK',
    assessment: { capabilityCoverage: 'PARTIAL', ruleValidationStatus: 'UNVALIDATED', reasons: ['research'], assessedAt: '2026-08-14T20:20:00.000Z' },
    singleStockProfile: { symbol: 'AAPL', primaryExchange: 'XNAS', sicCode: '3571', sicDescription: 'Computers',
      source: 'massive', verifiedAt: '2026-08-14T20:20:00.000Z', templateVersion: 'single-stock-partial-v1' },
  })
  const repository = new SqliteSingleStockResearchRepository(database)
  repository.startRun({ id: 'run-1', cycleKey: '2026-08-14', runDate: '2026-08-14', startedAt: '2026-08-14T20:20:00.000Z',
    ruleVersion: 'single-stock-forward-v1', inputWatermark: '2026-08-14' })
  const { observation } = repository.appendObservation({
    runId: 'run-1', symbol: 'AAPL', observedSessionDate: '2026-08-14', observedAt: '2026-08-14T20:20:00.000Z',
    marketDataAt: '2026-08-14T20:00:00.000Z', stockClose: 220, spyClose: 650, return20dPct: 8,
    spyReturn20dPct: 3, relativeStrength20dPct: 5, relativeVolume20d: 1.2, realizedVolatility20dPct: 24,
    regimeName: 'UPTREND', regimeConfidence: 'HIGH', ruleVersion: 'single-stock-forward-v1',
    outcomeMethodVersion: 'close-to-close-adjusted-v1', ruleSnapshotJson: '{}', inputSnapshotJson: '{}', snapshotSha256: 'a'.repeat(64),
  })
  repository.resolveOutcome({ observationId: observation.id, horizon: 5, targetSessionDate: '2026-08-21',
    resolvedAt: '2026-08-21T20:20:00.000Z', stockClose: 231, spyClose: 656.5,
    stockReturnPct: 5, spyReturnPct: 1, excessReturnPct: 4 })
  const cursor = new Date('2026-07-01T12:00:00.000Z')
  for (let index = 0; index < 40; index += 1) {
    const date = cursor.toISOString().slice(0, 10)
    const runId = `run-history-${index}`
    repository.startRun({ id: runId, cycleKey: date, runDate: date, startedAt: `${date}T20:20:00.000Z`,
      ruleVersion: 'single-stock-forward-v1', inputWatermark: date })
    repository.appendObservation({
      runId, symbol: 'AAPL', observedSessionDate: date, observedAt: `${date}T20:20:00.000Z`,
      marketDataAt: `${date}T20:00:00.000Z`, stockClose: 180 + index, spyClose: 600 + index,
      return20dPct: 1, spyReturn20dPct: 0.5, relativeStrength20dPct: 0.5, relativeVolume20d: 1,
      realizedVolatility20dPct: 20, regimeName: 'UPTREND', regimeConfidence: 'MEDIUM',
      ruleVersion: 'single-stock-forward-v1', outcomeMethodVersion: 'close-to-close-adjusted-v1',
      ruleSnapshotJson: '{}', inputSnapshotJson: '{}', snapshotSha256: 'b'.repeat(64),
    })
    cursor.setUTCDate(cursor.getUTCDate() + 1)
  }

  const service = createSqliteSingleStockResearchService(database)
  const data = service.get('AAPL') as { coverage: { observations: number; matured5d: number }; latestObservations: Array<{
    outcomes: { '5d': { excessReturnPct: number } | null }
  }>; summaries: { horizons: Array<{ horizon: string }> } }
  assert.equal(data.coverage.observations, 41)
  assert.equal(data.coverage.matured5d, 1)
  assert.equal(data.latestObservations[0]?.outcomes['5d']?.excessReturnPct, 4)
  assert.equal(data.latestObservations.length, 40)
  assert.deepEqual(data.summaries.horizons.map(({ horizon }) => horizon), ['5d', '20d'])
  database.close()
})

// ---- 机会雷达承诺账本 ----

const SAME_ORIGIN = { host: '127.0.0.1:5173', origin: 'http://127.0.0.1:5173', 'content-type': 'application/json' }
const COMMIT_BODY = {
  requestId: 'req-01HQZX9K2M4P',
  ticker: 'MU',
  protocol: 'LONG',
  entrySessionDate: '2026-09-11',
  entryPrice: 977.41,
  thesis: '内存周期仍在加速，同业同步确认',
  invalidation: '合约价格连续两季下行',
  exitRule: { kind: 'BELOW_SMA', sessions: 50, consecutive: 3 },
  reviewIntervalDays: 90,
}

function makeRadarCommitmentHarness() {
  const database = openSignalDatabase(':memory:')
  const service = createSqliteRadarCommitmentService(database)
  return {
    database,
    harness: createHarness({
      radarCommitmentService: service,
      now: () => Date.parse('2026-09-11T20:30:00.000Z'),
    }),
  }
}

test('承诺写入后可读回，状态由事件推导', async () => {
  const { harness } = makeRadarCommitmentHarness()
  const created = await harness.invoke('/api/radar/commitments', 'POST', JSON.stringify(COMMIT_BODY), SAME_ORIGIN)
  assert.equal(created.status, 201)
  const commitment = (created.body.data as Record<string, unknown>)
  assert.equal(commitment.ticker, 'MU')
  assert.equal(commitment.status, 'OPEN')
  assert.deepEqual(commitment.exitRule, { kind: 'BELOW_SMA', sessions: 50, consecutive: 3 })

  const listed = await harness.invoke('/api/radar/commitments', 'GET', undefined, SAME_ORIGIN)
  assert.equal(listed.status, 200)
  const data = listed.body.data as { commitments: readonly unknown[]; researchBoundary: string }
  assert.equal(data.commitments.length, 1)
  assert.match(data.researchBoundary, /不表示该标的会上涨/)
})

test('重复提交同一 requestId 返回 409，不在不可删除的账本里多写一条', async () => {
  const { harness } = makeRadarCommitmentHarness()
  await harness.invoke('/api/radar/commitments', 'POST', JSON.stringify(COMMIT_BODY), SAME_ORIGIN)
  const again = await harness.invoke('/api/radar/commitments', 'POST', JSON.stringify(COMMIT_BODY), SAME_ORIGIN)
  assert.equal(again.status, 409)
  assert.equal((again.body.error as Record<string, unknown>).code, 'ALREADY_RECORDED')

  const listed = await harness.invoke('/api/radar/commitments', 'GET', undefined, SAME_ORIGIN)
  assert.equal((listed.body.data as { commitments: readonly unknown[] }).commitments.length, 1)
})

test('HTTP 拒绝 EXIT_RULE_TRIGGERED——界面不能声称系统做过没做的检查', async () => {
  const { harness } = makeRadarCommitmentHarness()
  await harness.invoke('/api/radar/commitments', 'POST', JSON.stringify(COMMIT_BODY), SAME_ORIGIN)
  const id = 'commit-MU-2026-09-11-' + '0'.repeat(0)
  const listed = await harness.invoke('/api/radar/commitments', 'GET', undefined, SAME_ORIGIN)
  const realId = ((listed.body.data as { commitments: readonly Record<string, unknown>[] }).commitments[0]).id as string
  assert.ok(realId.startsWith('commit-MU-2026-09-11-'), `意外的 ID 形态: ${realId} (${id})`)

  const rejected = await harness.invoke(`/api/radar/commitments/${realId}/events`, 'POST',
    JSON.stringify({ kind: 'EXIT_RULE_TRIGGERED' }), SAME_ORIGIN)
  assert.equal(rejected.status, 400)
  assert.equal((rejected.body.error as Record<string, unknown>).field, 'kind')
})

test('复核与平仓可追加；平仓后再追加返回 409', async () => {
  const { harness } = makeRadarCommitmentHarness()
  await harness.invoke('/api/radar/commitments', 'POST', JSON.stringify(COMMIT_BODY), SAME_ORIGIN)
  const listed = await harness.invoke('/api/radar/commitments', 'GET', undefined, SAME_ORIGIN)
  const id = ((listed.body.data as { commitments: readonly Record<string, unknown>[] }).commitments[0]).id as string

  const reviewed = await harness.invoke(`/api/radar/commitments/${id}/events`, 'POST',
    JSON.stringify({ kind: 'REVIEW', thesisDirection: 'WEAKENED', note: '估值扩张' }), SAME_ORIGIN)
  assert.equal(reviewed.status, 201)
  assert.equal((reviewed.body.data as Record<string, unknown>).status, 'OPEN')

  const closed = await harness.invoke(`/api/radar/commitments/${id}/events`, 'POST',
    JSON.stringify({ kind: 'CLOSED', price: 1400 }), SAME_ORIGIN)
  assert.equal((closed.body.data as Record<string, unknown>).status, 'CLOSED')

  const after = await harness.invoke(`/api/radar/commitments/${id}/events`, 'POST',
    JSON.stringify({ kind: 'REVIEW', thesisDirection: 'UNCHANGED' }), SAME_ORIGIN)
  assert.equal(after.status, 409)
  assert.equal((after.body.error as Record<string, unknown>).code, 'ALREADY_CLOSED')
})

test('缺失效条件、未知字段、错误方法与跨站请求各自被拒', async () => {
  const { harness } = makeRadarCommitmentHarness()
  const missing = await harness.invoke('/api/radar/commitments', 'POST',
    JSON.stringify({ ...COMMIT_BODY, invalidation: '  ' }), SAME_ORIGIN)
  assert.equal(missing.status, 400)
  assert.equal((missing.body.error as Record<string, unknown>).field, 'invalidation')

  const unknown = await harness.invoke('/api/radar/commitments', 'POST',
    JSON.stringify({ ...COMMIT_BODY, positionSize: 20000 }), SAME_ORIGIN)
  assert.equal((unknown.body.error as Record<string, unknown>).field, 'positionSize')

  assert.equal((await harness.invoke('/api/radar/commitments', 'DELETE', undefined, SAME_ORIGIN)).status, 405)
  assert.equal((await harness.invoke('/api/radar/commitments', 'POST', JSON.stringify(COMMIT_BODY),
    { ...SAME_ORIGIN, 'sec-fetch-site': 'cross-site' })).status, 403)
  assert.equal((await harness.invoke('/api/radar/commitments', 'POST', JSON.stringify(COMMIT_BODY),
    { host: '127.0.0.1:5173', origin: 'http://127.0.0.1:5173' })).status, 415)
})

test('未知承诺路径返回 404，未知查询参数返回 400', async () => {
  const { harness } = makeRadarCommitmentHarness()
  assert.equal((await harness.invoke('/api/radar/commitments/abc/unknown', 'POST', '{}', SAME_ORIGIN)).status, 404)
  assert.equal((await harness.invoke('/api/radar/commitments?limit=5', 'GET', undefined, SAME_ORIGIN)).status, 400)
  assert.equal((await harness.invoke('/api/radar/commitments?status=MAYBE', 'GET', undefined, SAME_ORIGIN)).status, 400)
})

test('忽略可写可撤销，并随候选名单一起返回', async () => {
  const database = openSignalDatabase(':memory:')
  const harness = createHarness({
    radarCandidateService: createSqliteRadarCandidateService(database),
    now: () => Date.parse('2026-09-11T20:30:00.000Z'),
  })

  const initial = await harness.invoke('/api/radar/candidates', 'GET', undefined, SAME_ORIGIN)
  assert.deepEqual((initial.body.data as { ignoredSymbols: readonly string[] }).ignoredSymbols, [])
  assert.equal((initial.body.data as { snapshot: unknown }).snapshot, null,
    '从未跑过名单必须是显式 null，不能靠 JSON 丢键')

  const ignored = await harness.invoke('/api/radar/candidates/ignored/MU', 'POST', '{}', SAME_ORIGIN)
  assert.deepEqual((ignored.body.data as { ignoredSymbols: readonly string[] }).ignoredSymbols, ['MU'])

  const restored = await harness.invoke('/api/radar/candidates/ignored/MU', 'DELETE', undefined, SAME_ORIGIN)
  assert.deepEqual((restored.body.data as { ignoredSymbols: readonly string[] }).ignoredSymbols, [],
    '忽略必须可撤销，否则按钮太贵没人敢按')
})

test('忽略拒绝非法代码、错误方法与跨站请求', async () => {
  const harness = createHarness({
    radarCandidateService: createSqliteRadarCandidateService(openSignalDatabase(':memory:')),
    now: () => Date.parse('2026-09-11T20:30:00.000Z'),
  })
  assert.equal((await harness.invoke('/api/radar/candidates/ignored/not%20a%20symbol', 'POST', '{}', SAME_ORIGIN)).status, 400)
  assert.equal((await harness.invoke('/api/radar/candidates/ignored/MU/extra', 'POST', '{}', SAME_ORIGIN)).status, 404)
  assert.equal((await harness.invoke('/api/radar/candidates/ignored/MU', 'PUT', '{}', SAME_ORIGIN)).status, 405)
  assert.equal((await harness.invoke('/api/radar/candidates/ignored/MU', 'POST', '{}',
    { ...SAME_ORIGIN, 'sec-fetch-site': 'cross-site' })).status, 403)
})
