import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'

import { loadRuleConfig, updateRuleConfig, withRuleFingerprint } from './rules.ts'

test('loads the committed signal-rules config with the expected shape', () => {
  const rules = loadRuleConfig()

  assert.equal(typeof rules.ruleVersion, 'string')
  assert.ok(rules.stage.setupSectors > rules.stage.watchSectors)
  assert.ok(rules.confirmation.requiredCount > 0)
  assert.ok(rules.invalidation.opposingSectorCount > 0)
  assert.ok(rules.freshness.maxDelayMinutes > 0)
})

test('updateRuleConfig persists a partial patch to disk and returns the merged config', () => {
  const dir = mkdtempSync(join(tmpdir(), 'signal-rules-test-'))
  const path = join(dir, 'signal-rules.json')
  writeFileSync(path, JSON.stringify(loadRuleConfig()), 'utf-8')

  try {
    const updated = updateRuleConfig({ cooldownMinutes: 30, enforceFreshness: false, requireThreeSectors: false }, path)
    assert.equal(updated.cooldownMinutes, 30)
    assert.equal(updated.freshness.enforceGating, false)
    assert.equal(updated.stage.setupSectors, 2)
    assert.notEqual(updated.ruleVersion, loadRuleConfig().ruleVersion)

    const onDisk = JSON.parse(readFileSync(path, 'utf-8'))
    assert.equal(onDisk.cooldownMinutes, 30)
    assert.equal(onDisk.freshness.enforceGating, false)
    assert.equal(onDisk.stage.setupSectors, 2)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('semantic rule edits create a different immutable cohort fingerprint', () => {
  const current = loadRuleConfig()
  const changed = withRuleFingerprint({ ...current, cooldownMinutes: current.cooldownMinutes + 1 })
  const unchanged = withRuleFingerprint({ ...current })

  assert.notEqual(changed.ruleVersion, current.ruleVersion)
  assert.equal(unchanged.ruleVersion, current.ruleVersion)
})
