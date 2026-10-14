import type { DatabaseSync } from 'node:sqlite'

import { PLAN_SYMBOLS, type PlanSymbol } from '../plan/mix.ts'

export interface DcaPlan { readonly id: number; readonly monthlyAmount: number; readonly weights: Readonly<Record<PlanSymbol, number>>; readonly createdAt: string }
export interface DcaLogEntry { readonly month: string; readonly planId: number; readonly amounts: Readonly<Record<PlanSymbol, number>>; readonly recordedAt: string }

export class SqliteDcaPlanRepository {
  constructor(private readonly database: DatabaseSync) {}

  current(): DcaPlan | undefined {
    const row = this.database.prepare('SELECT id, monthly_amount, weights_json, created_at FROM dca_plans ORDER BY id DESC LIMIT 1').get() as
      { id: number; monthly_amount: number; weights_json: string; created_at: string } | undefined
    return row && { id: row.id, monthlyAmount: row.monthly_amount, weights: JSON.parse(row.weights_json), createdAt: row.created_at }
  }

  save(monthlyAmount: number, weights: Readonly<Record<PlanSymbol, number>>, now: Date): DcaPlan {
    this.database.prepare('INSERT INTO dca_plans (monthly_amount, weights_json, created_at) VALUES (?, ?, ?)')
      .run(monthlyAmount, JSON.stringify(weights), now.toISOString())
    return this.current()!
  }

  log(): DcaLogEntry[] {
    return (this.database.prepare('SELECT month, plan_id, amounts_json, recorded_at FROM dca_log ORDER BY month DESC').all() as
      { month: string; plan_id: number; amounts_json: string; recorded_at: string }[])
      .map((row) => ({ month: row.month, planId: row.plan_id, amounts: JSON.parse(row.amounts_json), recordedAt: row.recorded_at }))
  }

  /** 按当前配置记下本月。已记过返回 false（不覆写）。 */
  record(month: string, plan: DcaPlan, now: Date): boolean {
    const amounts = Object.fromEntries(PLAN_SYMBOLS.map((symbol) => [symbol, Math.round(plan.monthlyAmount * plan.weights[symbol]) / 100]))
    const result = this.database.prepare('INSERT OR IGNORE INTO dca_log (month, plan_id, amounts_json, recorded_at) VALUES (?, ?, ?, ?)')
      .run(month, plan.id, JSON.stringify(amounts), now.toISOString())
    return Number(result.changes) === 1
  }
}

/** 连续按时的月数：从本月（已记）或上月（本月还没记，不算断）往回数。 */
export function streak(months: readonly string[], currentMonth: string): number {
  const recorded = new Set(months)
  const step = (month: string) => {
    const [year, mon] = month.split('-').map(Number)
    return new Date(Date.UTC(year, mon - 2, 1)).toISOString().slice(0, 7)
  }
  let month = recorded.has(currentMonth) ? currentMonth : step(currentMonth)
  let count = 0
  while (recorded.has(month)) {
    count += 1
    month = step(month)
  }
  return count
}
