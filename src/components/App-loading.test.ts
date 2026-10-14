import assert from 'node:assert/strict'
import test from 'node:test'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'

import App from '../App.tsx'

test('initial loading state never masquerades demo fixtures as live analysis', () => {
  const html = renderToStaticMarkup(createElement(App))

  // 2026-10-14 起首页是「我的定投」：加载中只说在读取，不出现任何演示数字。
  assert.match(html, /正在读取行情与长历史/)
  assert.doesNotMatch(html, /747\.03|684\.47|波动率代理 0\.78%/)
})
