import { readFileSync, writeFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { createHash } from 'node:crypto'

export interface RuleConfig {
  ruleVersion: string
  stage: { watchSectors: number; setupSectors: number }
  price: {
    extremeRsi: number
    extremeReturn5: number
    watchRsi: number
    watchDrawdown25: number
    overheatRsi: number
    overheatReturn5: number
  }
  volatility: { extreme: number; watch: number }
  breadth: { buyThreshold: number; sellThreshold: number }
  rotation: { buyThreshold: number; sellThreshold: number }
  crossAsset: { buyThreshold: number; sellThreshold: number }
  confirmation: { requiredCount: number }
  invalidation: { opposingSectorCount: number }
  freshness: { maxDelayMinutes: number; enforceGating: boolean }
  cooldownMinutes: number
}

export interface RuleConfigPatch {
  cooldownMinutes?: number
  enforceFreshness?: boolean
  requireThreeSectors?: boolean
}

const PATCH_FIELDS = new Set<keyof RuleConfigPatch>([
  'cooldownMinutes',
  'enforceFreshness',
  'requireThreeSectors',
])

export const MIN_COOLDOWN_MINUTES = 5
export const MAX_COOLDOWN_MINUTES = 1_440

export class RuleConfigPatchError extends Error {}

const CONFIG_PATH = fileURLToPath(new URL('../../config/signal-rules.json', import.meta.url))

let cached: RuleConfig | undefined

/**
 * Cached for the process lifetime — edit config/signal-rules.json by hand and restart
 * the dev server to pick up changes. updateRuleConfig() is the exception: it writes
 * through and refreshes the cache immediately, since it's the app's own settings UI.
 */
export function loadRuleConfig(path: string = CONFIG_PATH): RuleConfig {
  if (path !== CONFIG_PATH) return withRuleFingerprint(JSON.parse(readFileSync(path, 'utf-8')) as RuleConfig)
  cached ??= withRuleFingerprint(JSON.parse(readFileSync(CONFIG_PATH, 'utf-8')) as RuleConfig)
  return cached
}

/** Reads the current file on every call for long-running workers. */
export function readRuleConfigFresh(path: string = CONFIG_PATH): RuleConfig {
  return withRuleFingerprint(JSON.parse(readFileSync(path, 'utf-8')) as RuleConfig)
}

export function updateRuleConfig(patch: RuleConfigPatch, path: string = CONFIG_PATH): RuleConfig {
  const current = loadRuleConfig(path)
  const next = withRuleFingerprint({
    ...current,
    cooldownMinutes: patch.cooldownMinutes ?? current.cooldownMinutes,
    freshness: {
      ...current.freshness,
      enforceGating: patch.enforceFreshness ?? current.freshness.enforceGating,
    },
    stage: {
      ...current.stage,
      setupSectors: patch.requireThreeSectors === undefined ? current.stage.setupSectors : (patch.requireThreeSectors ? 3 : 2),
    },
  })
  writeFileSync(path, `${JSON.stringify(next, null, 2)}\n`, 'utf-8')
  if (path === CONFIG_PATH) cached = next
  return next
}

/** Validates the untrusted JSON boundary before a patch can change signal safety rules. */
export function parseRuleConfigPatch(input: unknown): RuleConfigPatch {
  if (!input || typeof input !== 'object' || Array.isArray(input)) {
    throw new RuleConfigPatchError('设置内容必须是 JSON 对象')
  }

  const record = input as Record<string, unknown>
  const fields = Object.keys(record)
  if (fields.length === 0) throw new RuleConfigPatchError('请至少提交一项设置')

  const unknownField = fields.find((field) => !PATCH_FIELDS.has(field as keyof RuleConfigPatch))
  if (unknownField) throw new RuleConfigPatchError(`不支持的设置项：${unknownField}`)

  if (record.cooldownMinutes !== undefined) {
    if (
      typeof record.cooldownMinutes !== 'number'
      || !Number.isInteger(record.cooldownMinutes)
      || record.cooldownMinutes < MIN_COOLDOWN_MINUTES
      || record.cooldownMinutes > MAX_COOLDOWN_MINUTES
    ) {
      throw new RuleConfigPatchError(`信号冷却时间必须是 ${MIN_COOLDOWN_MINUTES}–${MAX_COOLDOWN_MINUTES} 分钟之间的整数`)
    }
  }

  if (record.enforceFreshness !== undefined && typeof record.enforceFreshness !== 'boolean') {
    throw new RuleConfigPatchError('数据过期门控必须是布尔值')
  }
  if (record.requireThreeSectors !== undefined && typeof record.requireThreeSectors !== 'boolean') {
    throw new RuleConfigPatchError('独立板块确认必须是布尔值')
  }

  return {
    ...(record.cooldownMinutes === undefined ? {} : { cooldownMinutes: record.cooldownMinutes }),
    ...(record.enforceFreshness === undefined ? {} : { enforceFreshness: record.enforceFreshness }),
    ...(record.requireThreeSectors === undefined ? {} : { requireThreeSectors: record.requireThreeSectors }),
  } as RuleConfigPatch
}

/** Any semantic rule edit creates a new immutable comparison cohort, even if the human label was not changed. */
export function withRuleFingerprint(rules: RuleConfig): RuleConfig {
  const baseVersion = rules.ruleVersion.split('~')[0]
  const semanticRules = { ...rules, ruleVersion: undefined }
  const fingerprint = createHash('sha256').update(JSON.stringify(semanticRules)).digest('hex').slice(0, 8)
  return { ...rules, ruleVersion: `${baseVersion}~${fingerprint}` }
}
