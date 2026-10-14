import assert from 'node:assert/strict'
import test from 'node:test'
import { createElement, type ComponentProps } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'

import { Header } from './Header.tsx'

// 2026-10-14 删减：导航只剩我的定投、机会雷达（开关控制）、Wheel 工具。
test('header shows only the plan, radar and wheel workspaces; the retired ones are hidden', () => {
  const html = renderToStaticMarkup(createElement(Header, {
    workspace: 'plan', mode: 'quick', onWorkspaceChange: () => undefined,
    onModeChange: () => undefined, onOpenSettings: () => undefined, loading: false, opportunityRadarEnabled: true,
  }))
  assert.match(html, /aria-pressed="true" class="is-active">我的定投/)
  assert.match(html, /机会雷达/)
  assert.match(html, /Wheel 工具/)
  assert.doesNotMatch(html, /快速看板|全面分析|个性化决策|加仓提醒/)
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
  assert.match(visible, /本地研究/)
  assert.doesNotMatch(visible, /等待真实行情|状态未知/)
})

// SEC 临床与价格趋势两条线都已停（见 docs/plans/opportunity-radar-phase-1-feasibility-decision.md）。
// 标题栏必须说页面现在实际在做的事，而不是曾经接过什么源。
test('Radar header states the current rule and that it is unvalidated', () => {
  const markup = renderToStaticMarkup(createElement(Header, {
    workspace: 'radar', mode: 'quick', onWorkspaceChange: () => undefined,
    onModeChange: () => undefined, onOpenSettings: () => undefined, loading: false,
    opportunityRadarEnabled: true,
  }))
  assert.match(markup, /rank-v1 机械筛选 · UNVALIDATED/)
  assert.doesNotMatch(markup, /SEC|临床|价格趋势|Shadow Mode/, '已停掉的数据源与其措辞都不该留在标题栏')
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
