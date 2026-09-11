import assert from 'node:assert/strict'
import test from 'node:test'

import { createShadowScheduler } from './shadow-scheduler.ts'

function deferred<T>() {
  let resolve!: (value: T) => void
  let reject!: (error: unknown) => void
  const promise = new Promise<T>((resolvePromise, rejectPromise) => {
    resolve = resolvePromise
    reject = rejectPromise
  })
  return { promise, resolve, reject }
}

test('does not overlap sampling cycles and reports the skipped tick', async () => {
  const first = deferred<{ status: 'SUCCEEDED' }>()
  let calls = 0
  const scheduler = createShadowScheduler({
    runCycle: async () => {
      calls += 1
      return first.promise
    },
  })

  const running = scheduler.tick(new Date('2026-08-03T14:00:00.000Z'))
  const overlap = await scheduler.tick(new Date('2026-08-03T14:02:00.000Z'))

  assert.equal(calls, 1)
  assert.deepEqual(overlap, { status: 'SKIPPED', reason: 'PREVIOUS_RUN_ACTIVE' })
  first.resolve({ status: 'SUCCEEDED' })
  await running
})

test('releases the single-flight lock after a failed cycle', async () => {
  let calls = 0
  const scheduler = createShadowScheduler({
    runCycle: async () => {
      calls += 1
      if (calls === 1) throw new Error('first failure')
      return { status: 'SUCCEEDED' as const }
    },
  })

  await assert.rejects(scheduler.tick(new Date('2026-08-03T14:00:00.000Z')))
  assert.deepEqual(
    await scheduler.tick(new Date('2026-08-03T14:02:00.000Z')),
    { status: 'SUCCEEDED' },
  )
  assert.equal(calls, 2)
})

test('start and stop are idempotent and align the next tick to the interval boundary', () => {
  const timers: Array<{ callback: () => void; delay: number; handle: number }> = []
  const cleared: number[] = []
  const scheduler = createShadowScheduler({
    runCycle: async () => ({ status: 'SUCCEEDED' as const }),
    intervalMilliseconds: 120_000,
    now: () => new Date('2026-08-03T14:00:30.000Z'),
    setTimeoutFn: (callback, delay) => {
      const handle = timers.length + 1
      timers.push({ callback, delay, handle })
      return handle
    },
    clearTimeoutFn: (handle) => { cleared.push(handle as number) },
  })

  scheduler.start()
  scheduler.start()
  assert.equal(scheduler.isRunning(), true)
  assert.equal(timers.length, 1)
  assert.equal(timers[0]?.delay, 90_000)

  scheduler.stop()
  scheduler.stop()
  assert.equal(scheduler.isRunning(), false)
  assert.deepEqual(cleared, [1])
})

test('a callback captured before stop cannot start a cycle afterwards', async () => {
  let calls = 0
  let captured: (() => void) | undefined
  const scheduler = createShadowScheduler({
    runCycle: async () => {
      calls += 1
      return { status: 'SUCCEEDED' as const }
    },
    setTimeoutFn: (callback) => {
      captured = callback
      return 1
    },
    clearTimeoutFn: () => undefined,
  })

  scheduler.start()
  scheduler.stop()
  captured?.()
  await Promise.resolve()

  assert.equal(calls, 0)
})

test('scheduled callbacks use the canonical boundary even when the timer fires late', async () => {
  let captured: (() => void) | undefined
  const seen: string[] = []
  const scheduler = createShadowScheduler({
    now: () => new Date('2026-08-03T14:00:30.250Z'),
    runCycle: async (scheduledAt) => {
      seen.push(scheduledAt.toISOString())
      return { status: 'SUCCEEDED' }
    },
    setTimeoutFn: (callback) => {
      captured = callback
      return 1
    },
    clearTimeoutFn: () => undefined,
  })

  scheduler.start()
  captured?.()
  await new Promise((resolve) => setImmediate(resolve))
  await scheduler.stop()

  assert.deepEqual(seen, ['2026-08-03T14:01:00.000Z'])
})
