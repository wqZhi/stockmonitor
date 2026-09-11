import assert from 'node:assert/strict'
import test from 'node:test'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'

import type { DashboardMeta } from '../api/dashboard.ts'
import type { AssetSnapshot, DetailRow } from '../data/dashboard.ts'
import type { SectorId } from '../types.ts'
import { Header } from './Header.tsx'
import { SectorDetail } from './SectorDetail.tsx'
import { SectorMatrix } from './SectorMatrix.tsx'

const meta: DashboardMeta = {
  status: 'live',
  generatedAt: '2026-08-03T14:00:00.000Z',
  delayedByMinutes: 15,
  marketSession: '交易中',
  providers: [{
    id: 'alpaca',
    label: 'Alpaca 完整 SIP',
    ok: true,
    cadence: 'delayed-15m',
    message: '正常',
  }],
}

test('a refresh outage marks retained market data as stale and exposes provider diagnostics as an alert', () => {
  const html = renderToStaticMarkup(createElement(Header, {
    mode: 'advanced',
    onModeChange: () => undefined,
    onOpenSettings: () => undefined,
    meta,
    loading: false,
    error: '行情服务不可用',
    failedProviders: [{
      id: 'alpaca',
      label: 'Alpaca 完整 SIP',
      ok: false,
      cadence: 'delayed-15m',
      message: 'HTTP 503 provider unavailable',
    }],
  }))

  assert.match(html, /连接中断/)
  assert.match(html, /role="alert"/)
  assert.match(html, /HTTP 503 provider unavailable/)
  assert.doesNotMatch(html, /数据正常|真实数据模式/)
})

test('first-load failure never claims that demo market data is being shown', () => {
  const html = renderToStaticMarkup(createElement(Header, {
    mode: 'quick',
    onModeChange: () => undefined,
    onOpenSettings: () => undefined,
    loading: false,
    error: '无法读取真实行情',
  }))

  assert.match(html, /真实行情不可用/)
  assert.doesNotMatch(html, /演示回退|当前使用演示/)
})

test('healthy and partially available data use the compact header status instead of a second banner', () => {
  const html = renderToStaticMarkup(createElement(Header, {
    mode: 'quick',
    onModeChange: () => undefined,
    onOpenSettings: () => undefined,
    meta: {
      ...meta,
      status: 'partial',
      providers: [{
        id: 'massive',
        label: 'Massive Indices',
        ok: false,
        cadence: 'eod',
        message: 'HTTP 403',
      }],
    },
    loading: false,
  }))

  assert.match(html, /部分可用/)
  assert.match(html, /Massive Indices HTTP 403/)
  assert.doesNotMatch(html, /class="demo-banner/)
})

test('asset detail identifies live evidence and renders an honest empty state', () => {
  const details: Record<SectorId, readonly DetailRow[]> = {
    price: [],
    volatility: [],
    breadth: [],
    rotation: [],
    crossAsset: [],
    sentiment: [],
  }

  const html = renderToStaticMarkup(createElement(SectorDetail, {
    asset: 'SPY',
    sector: 'price',
    details,
  }))

  assert.match(html, /暂无 SPY 的真实证据/)
  assert.doesNotMatch(html, /演示数据/)
})

test('the selected matrix cell exposes its selected state to assistive technology', () => {
  const asset: AssetSnapshot = {
    id: 'SPY',
    name: 'S&P 500 ETF',
    price: '100',
    change: '+1%',
    changeDirection: 'up',
    direction: 'BUY',
    stage: 'WATCH',
    confirmations: 0,
    confirmationsRequired: 2,
    source: 'Alpaca SIP',
    updated: '08/03 10:00',
    votes: [{ sector: 'price', direction: 'BUY', strength: 'WATCH', label: '低于 VWAP' }],
  }
  const html = renderToStaticMarkup(createElement(SectorMatrix, {
    assets: [asset],
    selectedAsset: 'SPY',
    selectedSector: 'price',
    onSelect: () => undefined,
  }))

  assert.match(html, /aria-pressed="true"/)
})
