import assert from 'node:assert/strict'
import test from 'node:test'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'

import { SettingsDrawer } from './SettingsDrawer.tsx'

test('settings use a labelled modal surface with a keyboard focus target', () => {
  const html = renderToStaticMarkup(createElement(SettingsDrawer, {
    open: true,
    onClose: () => undefined,
    refreshIntervalMs: 15_000,
    onRefreshIntervalChange: () => undefined,
  }))

  assert.match(html, /role="dialog"/)
  assert.match(html, /aria-modal="true"/)
  assert.match(html, /aria-labelledby="settings-title"/)
  assert.match(html, /aria-describedby="settings-description"/)
  assert.match(html, /tabindex="-1"/)
  assert.match(html, /aria-label="关闭设置"/)
})
