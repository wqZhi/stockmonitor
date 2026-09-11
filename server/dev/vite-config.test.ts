import assert from 'node:assert/strict'
import { existsSync, mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import viteConfig, { createTrendReadHttpService, opportunityRadarClientFlag } from '../../vite.config.ts'

test('opportunity Radar client flag is injected as a Vite-style string', () => {
  assert.equal(opportunityRadarClientFlag('true'), 'true')
  assert.equal(opportunityRadarClientFlag('false'), 'false')
  assert.equal(opportunityRadarClientFlag(undefined), 'false')
})

test('development server fails fast when the configured port is occupied', async () => {
  assert.equal(typeof viteConfig, 'function')

  const resolved = await viteConfig({
    command: 'serve',
    mode: 'test',
    isSsrBuild: false,
    isPreview: false,
  })

  assert.equal(resolved.server?.port, 5173)
  assert.equal(resolved.server?.strictPort, true)
  assert.deepEqual(resolved.server?.allowedHosts, ['127.0.0.1', 'localhost', '[::1]'])
})

test('disabled Trend API service does not open or create the configured sqlite database', () => {
  const databasePath = join(mkdtempSync(join(tmpdir(), 'trend-vite-disabled-')), 'disabled.sqlite')
  const service = createTrendReadHttpService(false, databasePath)

  assert.equal(existsSync(databasePath), false)
  assert.throws(() => service.getStatus(), /FEATURE_DISABLED/)
  assert.equal(existsSync(databasePath), false)
})
