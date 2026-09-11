import assert from 'node:assert/strict'
import test from 'node:test'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'

import App from '../App.tsx'

test('initial loading state never masquerades demo fixtures as live analysis', () => {
  const html = renderToStaticMarkup(createElement(App))

  assert.match(html, /正在读取真实行情/)
  assert.doesNotMatch(html, /747\.03|684\.47|波动率代理 0\.78%/)
})
