import assert from 'node:assert/strict'
import test from 'node:test'
import { createElement, type ComponentProps } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'

import { Header } from './Header.tsx'

test('header exposes three labelled modes and identifies personalized as selected', () => {
  const html = renderToStaticMarkup(createElement(Header, {
    mode: 'personalized', onModeChange: () => undefined, onOpenSettings: () => undefined, loading: false,
  }))
  assert.match(html, /快速看板/)
  assert.match(html, /全面分析/)
  assert.match(html, /个性化决策/)
  assert.match(html, /aria-pressed="true" class="is-active">个性化决策/)
})

test('header exposes Wheel as a separate fourth workspace', () => {
  const html = renderToStaticMarkup(createElement(Header, {
    workspace: 'wheel',
    mode: 'quick',
    onWorkspaceChange: () => undefined,
    onModeChange: () => undefined,
    onOpenSettings: () => undefined,
    loading: false,
    wheelMarket: { configured: true, loading: false, feed: 'indicative', marketDataAt: '2026-08-19T14:00:00.000Z' },
  }))

  assert.match(html, /Wheel 工具/)
  assert.match(html, /aria-pressed="true" class="is-active">Wheel 工具/)
  assert.match(html, /Alpaca Paper 只读已连接 · indicative/)
  assert.match(html, /不会提交订单/)
  assert.doesNotMatch(html, /状态未知|等待真实行情|Wheel 手动可用/)
})

test('header exposes Radar as a fifth workspace only while its feature flag is enabled', () => {
  const hidden = renderToStaticMarkup(createElement(Header, {
    workspace: 'quick', mode: 'quick', onWorkspaceChange: () => undefined,
    onModeChange: () => undefined, onOpenSettings: () => undefined, loading: false,
    opportunityRadarEnabled: false,
  }))
  assert.doesNotMatch(hidden, /机会雷达/)

  const visible = renderToStaticMarkup(createElement(Header, {
    workspace: 'radar', mode: 'quick', onWorkspaceChange: () => undefined,
    onModeChange: () => undefined, onOpenSettings: () => undefined, loading: false,
    opportunityRadarEnabled: true,
  }))
  assert.match(visible, /机会雷达/)
  assert.match(visible, /aria-pressed="true" class="is-active">机会雷达/)
  assert.match(visible, /Shadow Mode/)
  assert.doesNotMatch(visible, /等待真实行情|状态未知/)
})

test('Radar header describes both enabled discovery channels', () => {
  const catalystOnly = renderToStaticMarkup(createElement(Header, {
    workspace: 'radar', mode: 'quick', onWorkspaceChange: () => undefined,
    onModeChange: () => undefined, onOpenSettings: () => undefined, loading: false,
    opportunityRadarEnabled: true,
  }))
  assert.match(catalystOnly, /仅 SEC 8-K\/6-K 临床 topline/)

  const catalystAndTrend = renderToStaticMarkup(createElement(Header, {
    workspace: 'radar', mode: 'quick', onWorkspaceChange: () => undefined,
    onModeChange: () => undefined, onOpenSettings: () => undefined, loading: false,
    opportunityRadarEnabled: true,
    opportunityTrendEnabled: true,
  }))
  assert.match(catalystAndTrend, /SEC 临床 \+ 收盘后价格趋势/)
  assert.doesNotMatch(catalystAndTrend, /仅 SEC/)
})

test('Wheel header ignores dashboard state and reports its own read-only connection states', () => {
  const renderWheel = (wheelMarket: ComponentProps<typeof Header>['wheelMarket']) => renderToStaticMarkup(createElement(Header, {
    workspace: 'wheel', mode: 'quick', onWorkspaceChange: () => undefined, onModeChange: () => undefined,
    onOpenSettings: () => undefined, loading: true, error: 'dashboard failed',
    meta: { generatedAt: '2026-08-19T13:00:00.000Z', marketSession: '交易中', status: 'live', delayedByMinutes: 0, providers: [] },
    wheelMarket,
  }))

  const loading = renderWheel({ loading: true })
  assert.match(loading, /正在读取 Alpaca 只读行情/)
  assert.doesNotMatch(loading, /dashboard failed|交易中/)

  const unavailable = renderWheel({ loading: false, error: '暂时无法连接' })
  assert.match(unavailable, /只读行情不可用 · 本地模拟仍可用/)
  assert.doesNotMatch(unavailable, /dashboard failed|交易中/)

  const manual = renderWheel({ loading: false, configured: false })
  assert.match(manual, /本地模拟可用 · Alpaca 未配置/)
  assert.doesNotMatch(manual, /dashboard failed|交易中/)
})
