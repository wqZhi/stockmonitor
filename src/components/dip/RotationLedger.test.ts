import assert from 'node:assert/strict'
import test from 'node:test'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'

import type { RotationReport } from '../../../server/dip/rotation-service.ts'
import { RotationLedgerView } from './RotationLedger.tsx'

const preview = { forMonth: '2026-11', asOf: '2026-10-14', weights: { IND_MOM: { XLK: 1 / 3, XLE: 1 / 3, XLU: 1 / 3 }, TSMOM: { SPY: 1 }, DUAL: { XLK: 1 / 3, XLE: 1 / 3, XLU: 1 / 3 } } }

test('an empty ledger shows dashes, never 0%, and labels the preview as provisional', () => {
  const report: RotationReport = {
    ruleVersion: 'rotation-v1', startMonth: '2026-11', recordedMonths: [], preview,
    performance: (['SPY_DCA', 'IND_MOM', 'TSMOM', 'DUAL'] as const).map((strategy) => ({ strategy, months: 0, contributed: 0, wealth: 0, edgePct: null })),
  }
  const html = renderToStaticMarkup(createElement(RotationLedgerView, { report }))
  assert.doesNotMatch(html, /0\.00%/)
  assert.match(html, /2026-11 预览 · 行业动量 前3/)
  assert.match(html, /月底前会变/)
  assert.match(html, /2029-11/)
})
