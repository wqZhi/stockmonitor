import assert from 'node:assert/strict'
import test from 'node:test'

import {
  APP_WORKSPACE_STORAGE_KEY,
  DASHBOARD_MODE_STORAGE_KEY,
  REFRESH_INTERVAL_STORAGE_KEY,
  parseAppWorkspace,
  parseDashboardMode,
  parseRefreshIntervalMs,
  readAppWorkspace,
  readDashboardMode,
  readRefreshIntervalMs,
  saveAppWorkspace,
  saveDashboardMode,
  saveRefreshIntervalMs,
} from './preferences'

test('recognizes the three supported dashboard modes', () => {
  assert.equal(parseDashboardMode('quick'), 'quick')
  assert.equal(parseDashboardMode('advanced'), 'advanced')
  assert.equal(parseDashboardMode('personalized'), 'personalized')
})

test('recognizes Wheel as a separate application workspace', () => {
  assert.equal(parseAppWorkspace('quick'), 'quick')
  assert.equal(parseAppWorkspace('advanced'), 'advanced')
  assert.equal(parseAppWorkspace('personalized'), 'personalized')
  assert.equal(parseAppWorkspace('wheel'), 'wheel')
  assert.equal(parseAppWorkspace('radar'), 'radar')
  assert.equal(parseAppWorkspace('plan'), 'plan')
  assert.equal(parseAppWorkspace('legacy'), 'quick')
})

test('defaults unknown or missing values to quick mode', () => {
  assert.equal(parseDashboardMode('legacy'), 'quick')
  assert.equal(parseDashboardMode(null), 'quick')
})

test('reads and saves the selected mode in browser storage', () => {
  const values = new Map<string, string>()
  Object.defineProperty(globalThis, 'window', {
    configurable: true,
    value: {
      localStorage: {
        getItem: (key: string) => values.get(key) ?? null,
        setItem: (key: string, value: string) => values.set(key, value),
      },
    },
  })

  saveDashboardMode('advanced')

  assert.equal(values.get(DASHBOARD_MODE_STORAGE_KEY), 'advanced')
  assert.equal(readDashboardMode(), 'advanced')
  Reflect.deleteProperty(globalThis, 'window')
})

test('reads and saves the selected application workspace in browser storage', () => {
  const values = new Map<string, string>()
  Object.defineProperty(globalThis, 'window', {
    configurable: true,
    value: {
      localStorage: {
        getItem: (key: string) => values.get(key) ?? null,
        setItem: (key: string, value: string) => values.set(key, value),
      },
    },
  })

  saveAppWorkspace('radar')

  assert.equal(values.get(APP_WORKSPACE_STORAGE_KEY), 'radar')
  assert.equal(readAppWorkspace(), 'radar')
  Reflect.deleteProperty(globalThis, 'window')
})

test('falls back safely when browser storage is unavailable', () => {
  Object.defineProperty(globalThis, 'window', {
    configurable: true,
    value: {
      localStorage: {
        getItem: () => {
          throw new Error('blocked')
        },
        setItem: () => {
          throw new Error('blocked')
        },
      },
    },
  })

  assert.equal(readDashboardMode(), 'quick')
  assert.doesNotThrow(() => saveDashboardMode('quick'))
  Reflect.deleteProperty(globalThis, 'window')
})

test('defaults unknown or missing refresh intervals to 15 seconds', () => {
  assert.equal(parseRefreshIntervalMs('5000'), 5_000)
  assert.equal(parseRefreshIntervalMs('60000'), 60_000)
  assert.equal(parseRefreshIntervalMs('3000'), 15_000)
  assert.equal(parseRefreshIntervalMs(null), 15_000)
})

test('reads and saves the selected refresh interval in browser storage', () => {
  const values = new Map<string, string>()
  Object.defineProperty(globalThis, 'window', {
    configurable: true,
    value: {
      localStorage: {
        getItem: (key: string) => values.get(key) ?? null,
        setItem: (key: string, value: string) => values.set(key, value),
      },
    },
  })

  saveRefreshIntervalMs(60_000)

  assert.equal(values.get(REFRESH_INTERVAL_STORAGE_KEY), '60000')
  assert.equal(readRefreshIntervalMs(), 60_000)
  Reflect.deleteProperty(globalThis, 'window')
})
