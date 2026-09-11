import assert from 'node:assert/strict'
import test from 'node:test'

import { CORE_ASSET_IDS } from '../../src/types.ts'
import { ASSET_PROFILE_REGISTRY } from './assetProfiles.ts'

test('dashboard compatibility contract keeps the three core assets in stable order', () => {
  assert.deepEqual(
    ASSET_PROFILE_REGISTRY.list().map((profile) => profile.symbol),
    CORE_ASSET_IDS,
  )
})
