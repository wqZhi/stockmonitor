import type { DatabaseSync } from 'node:sqlite'

import { normalizeMarketSymbol } from '../../src/types.ts'

export const SINGLE_STOCK_TEMPLATE_VERSION = 'single-stock-partial-v1' as const

export interface SingleStockProfile {
  readonly symbol: string
  readonly primaryExchange: string | null
  readonly sicCode: string | null
  readonly sicDescription: string | null
  readonly source: 'massive'
  readonly verifiedAt: string
  readonly templateVersion: typeof SINGLE_STOCK_TEMPLATE_VERSION
}

interface SingleStockProfileRow {
  symbol: string
  primary_exchange: string | null
  sic_code: string | null
  sic_description: string | null
  metadata_source: 'massive'
  verified_at: string
  template_version: typeof SINGLE_STOCK_TEMPLATE_VERSION
}

export class SqliteSingleStockProfileRepository {
  constructor(private readonly database: DatabaseSync) {}

  find(input: string): SingleStockProfile | undefined {
    const symbol = normalizeMarketSymbol(input)
    const row = this.database.prepare(`SELECT symbol, primary_exchange, sic_code, sic_description,
      metadata_source, verified_at, template_version FROM single_stock_profiles WHERE symbol = ?`)
      .get(symbol) as unknown as SingleStockProfileRow | undefined
    return row ? mapProfile(row) : undefined
  }

  upsert(profile: SingleStockProfile): void {
    upsertSingleStockProfile(this.database, profile)
  }
}

export function upsertSingleStockProfile(database: DatabaseSync, profile: SingleStockProfile): void {
  database.prepare(`INSERT INTO single_stock_profiles (
    symbol, primary_exchange, sic_code, sic_description, metadata_source, verified_at, template_version
  ) VALUES (?, ?, ?, ?, ?, ?, ?)
  ON CONFLICT(symbol) DO UPDATE SET
    primary_exchange = excluded.primary_exchange,
    sic_code = excluded.sic_code,
    sic_description = excluded.sic_description,
    metadata_source = excluded.metadata_source,
    verified_at = excluded.verified_at,
    template_version = excluded.template_version`).run(
    normalizeMarketSymbol(profile.symbol), profile.primaryExchange, profile.sicCode, profile.sicDescription,
    profile.source, profile.verifiedAt, profile.templateVersion,
  )
}

function mapProfile(row: SingleStockProfileRow): SingleStockProfile {
  return Object.freeze({
    symbol: row.symbol,
    primaryExchange: row.primary_exchange,
    sicCode: row.sic_code,
    sicDescription: row.sic_description,
    source: row.metadata_source,
    verifiedAt: row.verified_at,
    templateVersion: row.template_version,
  })
}
