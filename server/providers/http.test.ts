import assert from 'node:assert/strict'
import test from 'node:test'

import { safeErrorMessage } from './http'

test('sanitizes API keys from provider error messages', () => {
  assert.equal(
    safeErrorMessage(new Error('request failed ?apiKey=secret-value&limit=1')),
    'request failed ?apiKey=***&limit=1',
  )
  assert.equal(
    safeErrorMessage(new Error('https://fred.test/?api_key=fred-secret&series_id=VIXCLS')),
    'https://fred.test/?api_key=***&series_id=VIXCLS',
  )
  assert.equal(
    safeErrorMessage(new Error('APCA-API-KEY-ID: public-id APCA-API-SECRET-KEY: private-secret')),
    'APCA-API-KEY-ID: *** APCA-API-SECRET-KEY: ***',
  )
  assert.equal(safeErrorMessage('unexpected'), '未知错误')
})
