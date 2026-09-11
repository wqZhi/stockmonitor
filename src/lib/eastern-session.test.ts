import assert from 'node:assert/strict'
import test from 'node:test'

import { easternSessionDate } from './eastern-session.ts'

test('用美东日期，而不是浏览器本地日期', () => {
  // 2026-09-12T02:00Z：东京已是 12 日上午，美东仍是 11 日 22:00，交易日应为 11 日
  assert.equal(easternSessionDate(new Date('2026-09-12T02:00:00.000Z')), '2026-09-11')
  assert.equal(easternSessionDate(new Date('2026-09-11T20:30:00.000Z')), '2026-09-11')
})

test('输出 YYYY-MM-DD，可直接喂给 input[type=date] 与服务端校验', () => {
  assert.match(easternSessionDate(new Date('2026-01-05T15:00:00.000Z')), /^\d{4}-\d{2}-\d{2}$/)
})
