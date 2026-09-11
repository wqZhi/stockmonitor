import assert from 'node:assert/strict'
import test from 'node:test'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'

import { assets, type DetailRow } from '../data/dashboard.ts'
import type { SectorId } from '../types.ts'
import { EvidenceRelationship } from './EvidenceRelationship.tsx'

const details: Record<SectorId, readonly DetailRow[]> = {
  price: [],
  volatility: [
    { metric: 'VXN', current: '不可用', threshold: '≥ 24 极端', trend: '最新', contribution: '波动率票', freshness: 'Massive EOD' },
    { metric: '20 日实现波动率', current: '17.93%', threshold: '滚动观察', trend: '最新', contribution: '代理', freshness: 'Alpaca 延迟 SIP' },
  ],
  breadth: [], rotation: [], crossAsset: [],
  sentiment: [
    { metric: 'Fear & Greed', current: '未接入', threshold: '仅作背景', trend: '—', contribution: '不计票', freshness: '尚无可靠 live 数据源' },
    { metric: '近期重大事件', current: '近期无重大事件', threshold: '仅提示窗口', trend: '最新', contribution: '中性', freshness: '官方发布日程' },
  ],
}

test('evidence relationship explains the analysis path without claiming statistical causality', () => {
  const html = renderToStaticMarkup(createElement(EvidenceRelationship, {
    asset: assets[1],
    details,
  }))

  assert.match(html, /证据关系图/)
  assert.match(html, /分析顺序/)
  assert.match(html, /不代表统计因果/)
  assert.ok(html.indexOf('价格与波动') < html.indexOf('宽度与轮动'))
  assert.ok(html.indexOf('宽度与轮动') < html.indexOf('跨资产确认'))
  assert.ok(html.indexOf('跨资产确认') < html.indexOf('事件背景'))
  assert.match(html, /VXN 精确指数不可用/)
  assert.match(html, /20 日实现波动率 17\.93%/)
  assert.match(html, /Fear &amp; Greed 未接入/)
  assert.match(html, /不参与方向投票/)
  assert.doesNotMatch(html, /因果强度|相关系数/)
})
