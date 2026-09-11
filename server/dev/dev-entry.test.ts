import assert from 'node:assert/strict'
import { existsSync, readFileSync } from 'node:fs'
import test from 'node:test'

const packageJson = JSON.parse(readFileSync(new URL('../../package.json', import.meta.url), 'utf8')) as {
  scripts: Record<string, string>
}

test('npm run dev points to the unified supervisor and keeps a web-only diagnostic command', () => {
  assert.equal(packageJson.scripts.dev, 'node --import tsx scripts/dev.ts')
  assert.equal(packageJson.scripts['dev:web'], 'vite')
})

test('single-stock research command points to an existing local one-shot script', () => {
  assert.equal(packageJson.scripts['research:stocks'], 'node --import tsx scripts/single-stock-research.ts')
  assert.equal(existsSync(new URL('../../scripts/single-stock-research.ts', import.meta.url)), true)
  const source = readFileSync(new URL('../../scripts/single-stock-research.ts', import.meta.url), 'utf8')
  assert.equal(source.includes('ENABLE_SINGLE_STOCK_RESEARCH'), true)
  assert.equal(source.includes('SINGLE_STOCK_RESEARCH_DISABLED'), false)
  assert.ok(source.indexOf('if (!enabled)') < source.indexOf('db = openSignalDatabase()'),
    'disabled mode must short-circuit before opening SQLite or requiring provider access')
})
