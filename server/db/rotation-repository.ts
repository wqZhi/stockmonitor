import type { DatabaseSync } from 'node:sqlite'

import type { RotationDecision, RotationStrategy, RotationWeights } from '../dip/rotation.ts'

export class SqliteRotationRepository {
  constructor(private readonly database: DatabaseSync) {}

  list(ruleVersion: string): RotationDecision[] {
    return (this.database.prepare('SELECT month, strategy, weights_json FROM rotation_decisions WHERE rule_version = ? ORDER BY month, strategy')
      .all(ruleVersion) as { month: string; strategy: RotationStrategy; weights_json: string }[])
      .map((row) => ({ month: row.month, strategy: row.strategy, weights: JSON.parse(row.weights_json) as RotationWeights }))
  }

  /** 已有的月份不覆写（INSERT OR IGNORE），返回实际新写入的行数。 */
  record(ruleVersion: string, month: string, signalMonth: string, decisions: Readonly<Record<RotationStrategy, RotationWeights>>, recordedAt: string): number {
    const insert = this.database.prepare(`INSERT OR IGNORE INTO rotation_decisions
      (rule_version, month, strategy, weights_json, signal_month, recorded_at) VALUES (?, ?, ?, ?, ?, ?)`)
    let written = 0
    for (const [strategy, weights] of Object.entries(decisions)) {
      written += Number(insert.run(ruleVersion, month, strategy, JSON.stringify(weights), signalMonth, recordedAt).changes)
    }
    return written
  }
}
