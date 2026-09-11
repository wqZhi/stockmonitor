import assert from 'node:assert/strict'
import test from 'node:test'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'

import { assets, pulseMetrics } from '../data/dashboard.ts'
import { quickViewByAsset } from '../data/quickDashboard.ts'
import type { ChartRanges, DashboardMeta } from '../api/dashboard.ts'
import { AdvancedDashboard } from './AdvancedDashboard.tsx'

const EMPTY_CHARTS: ChartRanges = { '1D': [], '5D': [], '1M': [], '6M': [], '1Y': [] }

const META: DashboardMeta = {
  status: 'partial',
  generatedAt: '2026-09-10T20:40:19.000Z',
  stageThresholds: { watchSectors: 2, setupSectors: 3 },
  delayedByMinutes: 15,
  marketSession: '盘后',
  providers: [
    { id: 'alpaca', label: 'Alpaca 完整 SIP', ok: true, cadence: 'delayed-15m', message: '' },
    { id: 'massive', label: 'Massive Indices', ok: false, cadence: 'eod', message: '' },
  ],
}

function render(assetId: 'SPY' | 'QQQ' | 'SMH' = 'SMH') {
  const activeAsset = assets.find((item) => item.id === assetId)
  assert.ok(activeAsset)
  return renderToStaticMarkup(createElement(AdvancedDashboard, {
    assets,
    selectedAsset: assetId,
    activeAsset,
    selectedSector: 'price',
    onSelectAsset: () => undefined,
    onSelectSector: () => undefined,
    quickView: quickViewByAsset[assetId],
    pulseMetrics,
    charts: EMPTY_CHARTS,
    range: '1D',
    onRangeChange: () => undefined,
    meta: META,
  }))
}

test('the hero states the action, both evidence sides, and what the stage is waiting on', () => {
  const html = render('SMH')

  assert.match(html, /当前动作/)
  assert.match(html, /主要支持/)
  assert.match(html, /主要阻碍/)
  assert.match(html, /第 3 个独立方向证据（当前 2\/3）/)
})

test('the evidence balance never files a vote under 支持 when it argues the other way', () => {
  const html = render('SPY')

  // SPY carries one buy and one sell vote: with no lead, both are obstacles.
  assert.match(html, /支持（0）/)
  assert.match(html, /阻碍（2）/)
  assert.match(html, /暂无支持当前方向的板块/)
})

test('the stage path marks exactly one current step for assistive technology', () => {
  const html = render('SMH')

  assert.equal((html.match(/aria-current="step"/g) ?? []).length, 1)
  assert.match(html, /失效/)
})

test('the upgrade and invalidation conditions come from the live copy, not from prose', () => {
  const html = render('SMH')
  const smh = quickViewByAsset.SMH

  assert.match(html, /升级条件（进入确认）/)
  assert.match(html, new RegExp(smh.missing[0]))
  assert.match(html, /失效条件（回落至观察）/)
  assert.match(html, new RegExp(smh.invalidation[0]))
})

test('the pulse band separates readings that vote from readings that only inform', () => {
  const html = render('SMH')

  assert.match(html, /方向证据/)
  assert.match(html, /背景参考/)
  // Volatility and sentiment are barred from voting, so they must never claim evidence.
  assert.doesNotMatch(html, /Fear &amp; Greed[\s\S]{0,220}方向证据/)
})

test('the six sectors are grouped by whether they can move the direction at all', () => {
  const html = render('SMH')

  assert.match(html, /方向证据（决定方向投票）/)
  assert.match(html, /风险与背景（不参与方向投票）/)
  assert.equal((html.match(/adv-sector-tile is-/g) ?? []).length, 6)
})

test('the audit block names the failing provider instead of reporting everything healthy', () => {
  const html = render('SMH')

  assert.match(html, /Massive Indices（不可用）/)
  assert.match(html, /部分数据降级/)
  assert.match(html, /SQLite（本地）/)
  assert.match(html, /15 分钟/)
})
