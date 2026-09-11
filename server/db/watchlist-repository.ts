import type { DatabaseSync } from 'node:sqlite'

import type { AssetType, CapabilityCoverage, RuleValidationStatus } from '../../src/data/assetProfile.ts'
import { normalizeMarketSymbol } from '../../src/types.ts'
import { upsertSingleStockProfile, type SingleStockProfile } from './single-stock-profile-repository.ts'

export interface WatchlistAssessment {
  readonly capabilityCoverage: CapabilityCoverage
  readonly ruleValidationStatus: RuleValidationStatus
  readonly reasons: readonly string[]
  readonly assessedAt: string
}

export interface WatchlistItem {
  readonly symbol: string
  readonly displayName: string
  readonly assetType: AssetType
  readonly isCoreAsset: boolean
  readonly isPinned: boolean
  readonly sortOrder: number
  readonly assessment: WatchlistAssessment
  readonly quote?: WatchlistQuote
}

export interface WatchlistQuote {
  readonly price: number
  readonly changePct: number
  readonly marketDataAt: string
  readonly cadence: 'delayed-15m'
  readonly stale: boolean
}

export interface NewWatchlistItem {
  readonly symbol: string
  readonly displayName: string
  readonly assetType: AssetType
  readonly assessment: WatchlistAssessment
  readonly singleStockProfile?: SingleStockProfile
}

interface ItemRow {
  symbol: string
  display_name: string
  asset_type: AssetType
  is_core_asset: number
  is_pinned: number
  sort_order: number
  capability_coverage: CapabilityCoverage
  rule_validation_status: RuleValidationStatus
  assessment_reasons_json: string
  assessed_at: string
}

const DEFAULT_WATCHLIST_ID = 'default'

export class SqliteWatchlistRepository {
  constructor(private readonly database: DatabaseSync) {}

  listItems(): readonly WatchlistItem[] {
    const rows = this.database.prepare(`SELECT symbol, display_name, asset_type, is_core_asset, is_pinned,
      sort_order, capability_coverage, rule_validation_status, assessment_reasons_json, assessed_at
      FROM watchlist_items WHERE watchlist_id = ? ORDER BY sort_order, symbol`).all(DEFAULT_WATCHLIST_ID) as unknown as ItemRow[]
    return rows.map(mapItem)
  }

  findItem(symbol: string): WatchlistItem | undefined {
    const normalized = normalizeMarketSymbol(symbol)
    const row = this.database.prepare(`SELECT symbol, display_name, asset_type, is_core_asset, is_pinned,
      sort_order, capability_coverage, rule_validation_status, assessment_reasons_json, assessed_at
      FROM watchlist_items WHERE watchlist_id = ? AND symbol = ?`).get(DEFAULT_WATCHLIST_ID, normalized) as unknown as ItemRow | undefined
    return row ? mapItem(row) : undefined
  }

  addItem(input: NewWatchlistItem): WatchlistItem {
    const symbol = normalizeMarketSymbol(input.symbol)
    this.database.exec('BEGIN IMMEDIATE')
    try {
      if (this.findItem(symbol)) throw new Error(`${symbol} 已在自选列表中`)
      const row = this.database.prepare('SELECT COALESCE(MAX(sort_order), -1) + 1 AS next_order FROM watchlist_items WHERE watchlist_id = ?')
        .get(DEFAULT_WATCHLIST_ID) as { next_order: number }
      this.database.prepare(`INSERT INTO watchlist_items (
        watchlist_id, symbol, display_name, asset_type, is_core_asset, is_pinned, sort_order,
        capability_coverage, rule_validation_status, assessment_reasons_json, assessed_at, created_at
      ) VALUES (?, ?, ?, ?, 0, 0, ?, ?, ?, ?, ?, ?)`).run(
        DEFAULT_WATCHLIST_ID,
        symbol,
        input.displayName.trim(),
        input.assetType,
        row.next_order,
        input.assessment.capabilityCoverage,
        input.assessment.ruleValidationStatus,
        JSON.stringify(input.assessment.reasons),
        input.assessment.assessedAt,
        input.assessment.assessedAt,
      )
      if (input.singleStockProfile) upsertSingleStockProfile(this.database, input.singleStockProfile)
      this.database.exec('COMMIT')
      return this.findItem(symbol) as WatchlistItem
    } catch (error) {
      this.database.exec('ROLLBACK')
      throw error
    }
  }

  removeItem(symbol: string): boolean {
    const result = this.database.prepare('DELETE FROM watchlist_items WHERE watchlist_id = ? AND symbol = ? AND is_core_asset = 0')
      .run(DEFAULT_WATCHLIST_ID, normalizeMarketSymbol(symbol))
    return Number(result.changes) > 0
  }

  reorder(symbols: readonly string[]): readonly WatchlistItem[] {
    const normalized = symbols.map(normalizeMarketSymbol)
    const current = this.listItems().map((item) => item.symbol)
    if (normalized.length !== current.length || new Set(normalized).size !== normalized.length) {
      throw new Error('排序代码不能重复且必须完整')
    }
    if (normalized.some((symbol) => !current.includes(symbol))) throw new Error('排序代码必须完整匹配当前自选列表')

    this.database.exec('BEGIN IMMEDIATE')
    try {
      // Offset first to preserve the unique (watchlist_id, sort_order) constraint.
      this.database.prepare('UPDATE watchlist_items SET sort_order = sort_order + 100000 WHERE watchlist_id = ?')
        .run(DEFAULT_WATCHLIST_ID)
      const update = this.database.prepare('UPDATE watchlist_items SET sort_order = ? WHERE watchlist_id = ? AND symbol = ?')
      normalized.forEach((symbol, index) => update.run(index, DEFAULT_WATCHLIST_ID, symbol))
      this.database.exec('COMMIT')
      return this.listItems()
    } catch (error) {
      this.database.exec('ROLLBACK')
      throw error
    }
  }
}

function mapItem(row: ItemRow): WatchlistItem {
  const reasons = parseReasons(row.assessment_reasons_json)
  return Object.freeze({
    symbol: row.symbol,
    displayName: row.display_name,
    assetType: row.asset_type,
    isCoreAsset: row.is_core_asset === 1,
    isPinned: row.is_pinned === 1,
    sortOrder: row.sort_order,
    assessment: Object.freeze({
      capabilityCoverage: row.capability_coverage,
      ruleValidationStatus: row.rule_validation_status,
      reasons: Object.freeze(reasons),
      assessedAt: row.assessed_at,
    }),
  })
}

function parseReasons(value: string): string[] {
  try {
    const parsed: unknown = JSON.parse(value)
    return Array.isArray(parsed) ? parsed.filter((reason): reason is string => typeof reason === 'string') : []
  } catch {
    return []
  }
}
