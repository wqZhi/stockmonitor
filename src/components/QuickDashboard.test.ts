import assert from 'node:assert/strict'
import test from 'node:test'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'

import { assets } from '../data/dashboard.ts'
import { quickViewByAsset } from '../data/quickDashboard.ts'
import type { Direction, SignalStage } from '../types.ts'
import { QuickDashboard, QuickDashboardDetail, quickDetailFocusableSelector } from './QuickDashboard.tsx'

function renderDashboard() {
  return renderToStaticMarkup(createElement(QuickDashboard, {
    selectedAsset: 'QQQ',
    onSelectAsset: () => undefined,
    assets,
    quickViews: quickViewByAsset,
  }))
}

function renderDetail(assetId: 'SPY' | 'QQQ' | 'SMH' = 'QQQ') {
  const asset = assets.find((item) => item.id === assetId)
  assert.ok(asset)

  return renderToStaticMarkup(createElement(QuickDashboardDetail, {
    asset,
    quickView: quickViewByAsset[assetId],
    onClose: () => undefined,
  }))
}

function overviewButton(html: string, assetId: 'SPY' | 'QQQ' | 'SMH') {
  const match = html.match(new RegExp(`<button[^>]*aria-label="查看 ${assetId} 详细证据"[^>]*>[\\s\\S]*?<\\/button>`))
  assert.ok(match, `expected an accessible overview button for ${assetId}`)
  return match[0]
}

test('the fast dashboard shows SPY, QQQ, and SMH conclusions together on first render', () => {
  const html = renderDashboard()
  const spy = overviewButton(html, 'SPY')
  const qqq = overviewButton(html, 'QQQ')
  const smh = overviewButton(html, 'SMH')

  assert.match(spy, /aria-haspopup="dialog"/)
  assert.match(spy, /方向仍有分歧/)
  assert.match(spy, /维持常规定投/)
  assert.match(spy, /买方 1 · 卖方 1 · 中性 2/)
  assert.doesNotMatch(spy, />2<em>\/ 6<\/em>/)

  assert.match(qqq, /aria-haspopup="dialog"/)
  assert.match(qqq, /买方机会正在形成/)
  assert.match(qqq, /分批观察，等待确认/)
  assert.match(qqq, /买方 3 · 卖方 0 · 中性 1/)

  assert.match(smh, /aria-haspopup="dialog"/)
  assert.match(smh, /进入买方观察区/)
  assert.match(smh, /保持小仓位观察/)
  assert.match(smh, /买方 2 · 卖方 0 · 中性 2/)

  assert.equal((html.match(/aria-haspopup="dialog"/g) ?? []).length, 3)
})

test('no symbol picker here: all three cards are on screen, so picking one only moved a ring', () => {
  const html = renderDashboard()

  assert.doesNotMatch(html, /aria-pressed=/)
  assert.equal((html.match(/aria-haspopup="dialog"/g) ?? []).length, 3)
})

test('the watchlist entry rides the source row instead of claiming one of its own', () => {
  const html = renderToStaticMarkup(createElement(QuickDashboard, {
    selectedAsset: 'QQQ',
    onSelectAsset: () => undefined,
    assets,
    quickViews: quickViewByAsset,
    extraSymbols: ['AAPL'],
    onSelectSymbol: () => undefined,
    onOpenWatchlist: () => undefined,
  }))

  const bar = html.match(/<div class="quick-asset-bar">.*?<\/span><\/div>/)?.[0] ?? ''
  assert.match(bar, />AAPL</)
  assert.match(bar, /\+ 自选/)
  assert.match(bar, /数据来源/)
})

test('the market verdict block states the conclusion and the discipline that follows from it', () => {
  const html = renderToStaticMarkup(createElement(QuickDashboard, {
    selectedAsset: 'QQQ',
    onSelectAsset: () => undefined,
    assets,
    quickViews: quickViewByAsset,
    marketVerdict: {
      headline: '中性偏多',
      detail: '市场宽度买方（宽度代理 5 日相对表现 +0.8%）。',
      discipline: '正常执行定投计划',
      disciplineDetail: '在既定策略下按计划执行。本页仅供研究，不构成交易依据。',
      direction: 'BUY',
      stage: 'WATCH',
      buyEvidence: 2,
      sellEvidence: 0,
      countedSectors: ['breadth', 'rotation', 'crossAsset'],
    },
  }))

  assert.match(html, /今日市场/)
  assert.match(html, /中性偏多/)
  assert.match(html, /今日行动/)
  assert.match(html, /正常执行定投计划/)
  assert.match(html, /不构成交易依据/)
})

test('a missing market verdict says so instead of leaving a confident blank headline', () => {
  const html = renderDashboard()

  assert.match(html, /市场结论不可用/)
  assert.match(html, /三个市场级板块没有可用读数/)
})

test('support and resistance render as 未提供 when the engine could not derive them', () => {
  const html = renderDashboard()
  const spy = overviewButton(html, 'SPY')

  assert.match(spy, /最强支撑/)
  assert.match(spy, /主要阻力/)
  assert.match(spy, /未提供/)
})

test('a derived level shows its price, and its touch count rides along as the row title', () => {
  const withLevels = assets.map((asset) => asset.id === 'SPY'
    ? {
        ...asset,
        levels: {
          support: { price: 742.15, touches: 3, lastTouchedAt: '2026-08-20T00:00:00.000Z', distancePct: -0.021 },
          resistance: { price: 770.4, touches: 2, lastTouchedAt: '2026-09-02T00:00:00.000Z', distancePct: 0.017 },
        },
      }
    : asset)
  const html = renderToStaticMarkup(createElement(QuickDashboard, {
    selectedAsset: 'SPY',
    onSelectAsset: () => undefined,
    assets: withLevels,
    quickViews: quickViewByAsset,
  }))
  const spy = overviewButton(html, 'SPY')

  assert.match(spy, /742\.15 附近/)
  assert.match(spy, /770\.40 附近/)
  assert.match(spy, /3 次触及/)
})

test('conflicted cards spell out the decision instead of implying progress', () => {
  const html = renderDashboard()
  const spy = overviewButton(html, 'SPY')

  assert.match(spy, /当前判断/)
  assert.match(spy, /多空抵消，暂不行动/)
})

test('the overview keeps detailed evidence out of the fast path', () => {
  const html = renderDashboard()

  assert.doesNotMatch(html, /6 项独立证据/)
  assert.doesNotMatch(html, /RSI\(6\) 19\.0/)
  assert.doesNotMatch(html, /价格、波动率和市场宽度三个独立板块/)
})

test('the overview keeps an asset card visible when its quick view copy is missing', () => {
  const html = renderToStaticMarkup(createElement(QuickDashboard, {
    selectedAsset: 'QQQ',
    onSelectAsset: () => undefined,
    assets,
    quickViews: {
      SPY: quickViewByAsset.SPY,
      SMH: quickViewByAsset.SMH,
    },
  }))

  const qqq = html.match(/<button[^>]*aria-label="QQQ 详细数据暂不可用"[^>]*>[\s\S]*?<\/button>/)?.[0]
  assert.ok(qqq, 'expected QQQ to remain visible with unavailable copy')
  assert.match(qqq, /disabled/)
  assert.match(qqq, /结论暂不可用/)
  assert.match(qqq, /等待数据恢复/)
  assert.doesNotMatch(qqq, /aria-haspopup="dialog"/)
  assert.equal((html.match(/aria-haspopup="dialog"/g) ?? []).length, 2)
})

test('QQQ detail is an accessible modal containing its six independent evidence items', () => {
  const html = renderDetail('QQQ')

  assert.match(html, /role="dialog"/)
  assert.match(html, /aria-modal="true"/)
  assert.match(html, /aria-labelledby="quick-detail-title-QQQ"/)
  assert.match(html, /id="quick-detail-title-QQQ"/)
  assert.match(html, /QQQ/)
  assert.match(html, /参与本次判断：3 项/)
  assert.match(html, /背景指标：3 项/)
  assert.match(html, /买方 3 · 卖方 0 · 中性 1/)
  assert.match(html, /买方信号占优，等待确认/)
  assert.match(html, /<summary>数据与计算说明<\/summary>/)
  assert.match(html, /RSI\(6\) 19\.0/)
  assert.match(html, /VXN 分位 94%/)
  assert.match(html, /参与度 38%/)
  assert.match(html, /SMH \/ QQQ 趋稳/)
  assert.match(html, /US10Y 4\.659%/)
  assert.match(html, /恐惧与贪婪 37/)
  assert.equal((html.match(/quick-signal-tile/g) ?? []).length, 6)
})

test('detail evidence explains current value, reference condition, and decision impact', () => {
  const html = renderDetail('SPY')

  assert.equal((html.match(/>当前值</g) ?? []).length, 6)
  assert.equal((html.match(/>参考条件</g) ?? []).length, 6)
  assert.match(html, /对结论 \+1/)
  assert.match(html, /对结论 −1/)
  assert.match(html, /不计入方向判断/)
})

test('detail prioritizes sell and buy evidence before neutral background metrics', () => {
  const html = renderDetail('SPY')
  const sellIndex = html.indexOf('卖方·已触发')
  const buyIndex = html.indexOf('买方·已触发')
  const neutralIndex = html.indexOf('中性·未触发')

  assert.ok(sellIndex >= 0)
  assert.ok(buyIndex > sellIndex)
  assert.ok(neutralIndex > buyIndex)
})

test('detail modal uses explicit buy, sell, and neutral metric states', () => {
  const html = renderDetail('SPY')

  assert.match(html, /买方·已触发/)
  assert.match(html, /卖方·已触发/)
  assert.match(html, /中性·未触发/)
  assert.doesNotMatch(html, /<span class="quick-tile-state">已触发<\/span>/)
  assert.doesNotMatch(html, /<span class="quick-tile-state">正常<\/span>/)
})

test('detail modal exposes a keyboard-reachable close control with an accessible name', () => {
  const html = renderDetail('QQQ')

  assert.match(html, /<button[^>]*type="button"[^>]*aria-label="关闭 QQQ 详细数据"[^>]*>/)
  assert.doesNotMatch(html, /tabindex="-1"[^>]*aria-label="关闭 QQQ 详细数据"/)
})

test('detail modal focus trap includes disclosure and form controls', () => {
  assert.match(quickDetailFocusableSelector, /button:not\(:disabled\)/)
  assert.match(quickDetailFocusableSelector, /summary/)
  assert.match(quickDetailFocusableSelector, /input:not\(:disabled\)/)
  assert.match(quickDetailFocusableSelector, /select:not\(:disabled\)/)
  assert.match(quickDetailFocusableSelector, /textarea:not\(:disabled\)/)
  assert.match(quickDetailFocusableSelector, /\[tabindex\]:not\(\[tabindex="-1"\]\)/)
})

test('a neutral detail metric stays normal when its threshold copy says observe', () => {
  const smh = quickViewByAsset.SMH
  const quickView = {
    ...smh,
    metrics: smh.metrics.map((metric) => metric.sector === 'volatility'
      ? { ...metric, threshold: '观察：≥ 24' }
      : metric),
  }
  const asset = assets.find((item) => item.id === 'SMH')
  assert.ok(asset)
  const html = renderToStaticMarkup(createElement(QuickDashboardDetail, {
    asset,
    quickView,
    onClose: () => undefined,
  }))

  assert.match(html, /<strong>波动率<\/strong><span class="quick-tile-state">中性·未触发<\/span>/)
})

test('each overview conclusion exposes a color class plus a visible non-color marker', () => {
  const cases: readonly [SignalStage, Direction, string, string, string][] = [
    ['NORMAL', 'BUY', 'normal', '○', '正常'],
    ['NORMAL', 'SELL', 'normal', '○', '正常'],
    ['WATCH', 'BUY', 'watch', '◐', '观察'],
    ['SETUP', 'BUY', 'setup', '!', '机会形成'],
    ['CONFIRMED', 'BUY', 'confirmed', '↑', '买方确认'],
    ['CONFIRMED', 'SELL', 'sell', '↓', '卖方确认'],
    ['INVALIDATED', 'BUY', 'invalidated', '×', '已失效'],
  ]

  for (const [stage, direction, tone, icon, label] of cases) {
    const stagedAssets = assets.map((asset) => asset.id === 'QQQ'
      ? { ...asset, stage, direction }
      : asset)
    const html = renderToStaticMarkup(createElement(QuickDashboard, {
      selectedAsset: 'QQQ',
      onSelectAsset: () => undefined,
      assets: stagedAssets,
      quickViews: quickViewByAsset,
    }))
    const qqq = overviewButton(html, 'QQQ')

    assert.match(qqq, new RegExp(`quick-tone-${tone}`))
    assert.match(qqq, new RegExp(`<span aria-hidden="true">${icon}<\\/span>${label}`))
  }
})

test('the card counts only the sectors that can cast a direction vote', () => {
  const html = renderToStaticMarkup(createElement(QuickDashboard, {
    selectedAsset: 'SPY',
    onSelectAsset: () => undefined,
    assets,
    quickViews: quickViewByAsset,
  }))

  // Four sectors vote. Using all six filed volatility and sentiment as "neutral evidence"
  // and printed a 6 denominator against 全面分析's "3 / 4 个方向板块".
  const compositions = html.match(/买方 \d+ · 卖方 \d+ · 中性 \d+/g) ?? []
  assert.ok(compositions.length >= 3)
  for (const composition of compositions) {
    const [buy, sell, neutral] = (composition.match(/\d+/g) ?? []).map(Number)
    assert.equal(buy + sell + neutral, 4, `${composition} does not add up to the four voting sectors`)
  }
})

test('a leading side is never described as a stand-off', () => {
  const smh = assets.find((asset) => asset.id === 'SMH')
  assert.ok(smh)
  const leaning = { ...smh, direction: 'BUY' as const, stage: 'WATCH' as const, votes: [
    { sector: 'price' as const, direction: 'BUY' as const, strength: 'WATCH' as const, label: '短期超卖' },
    { sector: 'breadth' as const, direction: 'SELL' as const, strength: 'WATCH' as const, label: '宽度分化' },
    { sector: 'rotation' as const, direction: 'BUY' as const, strength: 'WATCH' as const, label: '轮动转强' },
    { sector: 'crossAsset' as const, direction: 'NEUTRAL' as const, strength: 'NORMAL' as const, label: '跨资产中性' },
  ] }
  const html = renderToStaticMarkup(createElement(QuickDashboard, {
    selectedAsset: 'SMH',
    onSelectAsset: () => undefined,
    assets: [leaning],
    quickViews: quickViewByAsset,
  }))

  // 2 buy vs 1 sell is a lead, not a stand-off — the old rule fired on any non-zero pair.
  assert.match(html, /买方证据尚不足，继续观察/)
  assert.doesNotMatch(html, /多空抵消/)
})

test('recent changes name their day and mark where the rule version turns over', () => {
  const base = {
    asset: 'SPY' as const, marketSession: '盘后', direction: 'BUY' as const, stage: 'WATCH' as const,
    buyEvidence: 2, sellEvidence: 0, price: 700, marketDataAt: '2026-09-10T20:00:00.000Z',
    outcomes: { '1d': { horizon: '1d' as const }, '3d': { horizon: '3d' as const }, '5d': { horizon: '5d' as const } },
  }
  const html = renderToStaticMarkup(createElement(QuickDashboard, {
    selectedAsset: 'SPY',
    onSelectAsset: () => undefined,
    assets,
    quickViews: quickViewByAsset,
    changes: [
      { ...base, id: 1, loggedAt: '2026-09-10T23:10:00.000Z', ruleVersion: 'v0.4-mvp~5741c878' },
      { ...base, id: 2, loggedAt: '2026-09-10T20:15:00.000Z', ruleVersion: 'v0.3-mvp~b320afba' },
    ],
  }))

  // "23:10" alone could be yesterday or last month.
  assert.match(html, /最近变化 · 09\/10/)
  // The two rows came from different rules and are not comparable.
  assert.match(html, /以下为 v0\.3 规则，与上方不可直接比较/)
  // The hash is audit detail, not headline text — short form outside, full value in the title.
  assert.match(html, /规则 v0\.4</)
  assert.match(html, /title="规则 v0\.4-mvp~5741c878"/)
})

test('the focus badge names one card, and nothing when the three tie', () => {
  const vote = (sector: 'price' | 'breadth' | 'rotation' | 'crossAsset', direction: 'BUY' | 'SELL' | 'NEUTRAL') =>
    ({ sector, direction, strength: direction === 'NEUTRAL' ? 'NORMAL' as const : 'WATCH' as const, label: sector })
  const withVotes = (id: 'SPY' | 'QQQ' | 'SMH', stage: 'NORMAL' | 'WATCH', votes: ReturnType<typeof vote>[]) => {
    const base = assets.find((asset) => asset.id === id)
    assert.ok(base)
    return { ...base, stage, votes }
  }
  const render = (list: ReturnType<typeof withVotes>[]) => renderToStaticMarkup(createElement(QuickDashboard, {
    selectedAsset: 'SPY', onSelectAsset: () => undefined, assets: list, quickViews: quickViewByAsset,
  }))

  // SMH leads 2–1 while the other two are 1–1: one clear standout.
  const standout = render([
    withVotes('SPY', 'WATCH', [vote('price', 'BUY'), vote('breadth', 'SELL')]),
    withVotes('QQQ', 'WATCH', [vote('price', 'BUY'), vote('breadth', 'SELL')]),
    withVotes('SMH', 'WATCH', [vote('price', 'BUY'), vote('rotation', 'BUY'), vote('breadth', 'SELL')]),
  ])
  assert.equal((standout.match(/今日关注/g) ?? []).length, 1)

  // All three identical: the badge must not invent a standout.
  const tied = render(['SPY', 'QQQ', 'SMH'].map((id) =>
    withVotes(id as 'SPY', 'WATCH', [vote('price', 'BUY'), vote('breadth', 'SELL')])))
  assert.doesNotMatch(tied, /今日关注/)

  // A quiet day with nothing past NORMAL: also no badge.
  const quiet = render(['SPY', 'QQQ', 'SMH'].map((id) =>
    withVotes(id as 'SPY', 'NORMAL', [vote('price', 'NEUTRAL')])))
  assert.doesNotMatch(quiet, /今日关注/)
})

test('a level outside the month it actually traded is marked as out of reach', () => {
  const spy = assets.find((asset) => asset.id === 'SPY')
  assert.ok(spy)
  const month = Array.from({ length: 22 }, (_, index) => ({ close: 740 + index }))
  const html = renderToStaticMarkup(createElement(QuickDashboard, {
    selectedAsset: 'SPY',
    onSelectAsset: () => undefined,
    quickViews: quickViewByAsset,
    sparklines: { SPY: month },
    assets: [{
      ...spy,
      levels: {
        // 676 is 11.7% below spot and nowhere near the 740–761 the asset actually traded.
        support: { price: 676.19, touches: 5, lastTouchedAt: '2026-04-02T20:00:00.000Z', distancePct: -0.117 },
        resistance: { price: 755, touches: 3, lastTouchedAt: '2026-09-02T20:00:00.000Z', distancePct: 0.012 },
      },
    }],
  }))

  assert.match(html, /is-out-of-reach[^>]*>\s*<small>最强支撑/)
  assert.match(html, /超出近一月价格区间，不是当前决策位/)
  // The resistance sits inside the range, so it keeps full weight.
  assert.doesNotMatch(html, /is-out-of-reach[^>]*>\s*<small>主要阻力/)
})

test('each sparkline names its own amplitude, so the three are not read as one scale', () => {
  const flat = Array.from({ length: 22 }, (_, index) => ({ close: 700 + index * 0.05 }))
  const swinging = Array.from({ length: 22 }, (_, index) => ({ close: 700 + index * 2 }))
  const html = renderToStaticMarkup(createElement(QuickDashboard, {
    selectedAsset: 'SPY',
    onSelectAsset: () => undefined,
    assets,
    quickViews: quickViewByAsset,
    sparklines: { SPY: flat, QQQ: swinging, SMH: swinging },
  }))

  // 700 → 701.05 is 0.15%; 700 → 742 is 6.0%. Same shape on screen, very different moves.
  assert.match(html, /近 1 月 · 本图振幅 0\.1%/)
  assert.match(html, /近 1 月 · 本图振幅 6\.0%/)
})

test('a series too short to measure still labels the period without inventing a number', () => {
  const html = renderToStaticMarkup(createElement(QuickDashboard, {
    selectedAsset: 'SPY',
    onSelectAsset: () => undefined,
    assets,
    quickViews: quickViewByAsset,
    sparklines: { SPY: [{ close: 700 }] },
  }))

  assert.match(html, />近 1 月</)
  assert.doesNotMatch(html, /本图振幅 NaN/)
})

test('the change log is capped to the factor list, and says how many it left out', () => {
  const base = {
    asset: 'SPY' as const, marketSession: '盘后', direction: 'BUY' as const, stage: 'WATCH' as const,
    buyEvidence: 2, sellEvidence: 0, price: 700, ruleVersion: 'v0.4-mvp~5741c878',
    marketDataAt: '2026-09-10T20:00:00.000Z',
    outcomes: { '1d': { horizon: '1d' as const }, '3d': { horizon: '3d' as const }, '5d': { horizon: '5d' as const } },
  }
  const html = renderToStaticMarkup(createElement(QuickDashboard, {
    selectedAsset: 'SPY',
    onSelectAsset: () => undefined,
    onOpenHistory: () => undefined,
    assets,
    quickViews: quickViewByAsset,
    changes: Array.from({ length: 7 }, (_, index) => ({
      ...base, id: index + 1, loggedAt: `2026-09-10T20:${String(10 + index).padStart(2, '0')}:00.000Z`,
    })),
  }))

  // Six rows against three factors left the left column ending 300px short.
  assert.equal((html.match(/class="quick-changes"[\s\S]*?<\/ol>/)?.[0].match(/<li>/g) ?? []).length, 3)
  assert.match(html, /还有 4 条 · 查看全部 →/)
})

test('a short day keeps the plain history link rather than claiming nothing was hidden', () => {
  const html = renderToStaticMarkup(createElement(QuickDashboard, {
    selectedAsset: 'SPY',
    onSelectAsset: () => undefined,
    onOpenHistory: () => undefined,
    assets,
    quickViews: quickViewByAsset,
    changes: [{
      id: 1, asset: 'SPY', marketSession: '盘后', direction: 'BUY', stage: 'WATCH',
      buyEvidence: 2, sellEvidence: 0, price: 700, ruleVersion: 'v0.4-mvp~5741c878',
      loggedAt: '2026-09-10T23:10:00.000Z', marketDataAt: '2026-09-10T20:00:00.000Z',
      outcomes: { '1d': { horizon: '1d' }, '3d': { horizon: '3d' }, '5d': { horizon: '5d' } },
    }],
  }))

  assert.match(html, /查看历史记录 →/)
  assert.doesNotMatch(html, /还有 \d+ 条/)
})
