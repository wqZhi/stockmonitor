import type { SqliteSingleStockProfileRepository, SingleStockProfile } from '../db/single-stock-profile-repository.ts'
import type { SqliteWatchlistRepository } from '../db/watchlist-repository.ts'
import type { BarsBySymbol, MarketBar, ProviderResult } from '../providers/types.ts'
import { normalizeMarketSymbol } from '../../src/types.ts'
import { buildSingleStockAnalysis, expectedLatestNyseDailyDate } from './analysis.ts'
import { decomposeDrawdown } from '../market/drawdown-decomposition.ts'
import { sectorEtfFor } from '../config/sectorMap.ts'
import { assessFinancialSafety, type FinancialSafety } from './financial-safety.ts'
import { buildValuationPercentile, type ValuationPercentile } from './valuation.ts'
import type { CikLookup } from './cik-lookup.ts'
import { SecXbrlProvider } from '../providers/sec-xbrl.ts'
import { buildDrawdownGrid, type DrawdownGridPlan } from '../personalization/drawdown-grid.ts'
import type { SqlitePersonalizationRepository } from '../db/personalization-repository.ts'

export type SingleStockAnalysisErrorCode = 'INVALID_SYMBOL' | 'NOT_FOUND' | 'UNSUPPORTED_ASSET' | 'PROVIDER_UNAVAILABLE'

export class SingleStockAnalysisError extends Error {
  constructor(readonly code: SingleStockAnalysisErrorCode, message: string) { super(message) }
}

const MISSING_CAPABILITIES = Object.freeze([
  'SECTOR_BENCHMARK', 'FUNDAMENTALS_AND_VALUATION', 'EARNINGS_EXPECTATIONS', 'COMPANY_NEWS_AND_EVENTS',
])
const ALPACA_FULL_SIP_LABEL = 'Alpaca 完整 SIP'

export class SingleStockAnalysisService {
  constructor(
    private readonly watchlists: Pick<SqliteWatchlistRepository, 'findItem'>,
    private readonly profiles: Pick<SqliteSingleStockProfileRepository, 'find'>,
    private readonly loadBars: (symbols: readonly string[], start: Date, end: Date) => Promise<ProviderResult<BarsBySymbol>>,
    private readonly now: () => Date = () => new Date(),
    private readonly financialSafety?: {
      readonly lookup: CikLookup
      readonly provider: Pick<SecXbrlProvider, 'getCompanyFacts'>
    },
    private readonly sizing?: Pick<SqlitePersonalizationRepository, 'getDefaults'>,
  ) {}

  /**
   * The grid needs portfolio size and the existing weight to compute a cap, and both
   * are user-entered. Without them there is a ladder shape but no honest amounts, so
   * nothing is returned rather than sizing against an assumed portfolio.
   */
  private buildGrid(
    symbol: string,
    decomposition: ReturnType<typeof decomposeDrawdown>,
    safety: FinancialSafety | undefined,
  ): DrawdownGridPlan | undefined {
    if (!this.sizing) return undefined
    const { profile, preference } = this.sizing.getDefaults(symbol)
    if (!profile) return undefined
    return buildDrawdownGrid(symbol, decomposition, safety, {
      portfolioValueCents: profile.portfolioValueCents,
      currentPositionBps: preference?.currentPositionBps ?? 0,
      cashLimitCents: profile.cashLimitCents,
    })
  }

  /**
   * Non-critical side path: SEC being slow, rate limited or missing a company must
   * degrade this one panel, never the price analysis the page is built on.
   */
  private async readFilings(symbol: string, bars: readonly MarketBar[]): Promise<{
    safety?: FinancialSafety
    valuation?: ValuationPercentile
  }> {
    if (!this.financialSafety) return {}
    try {
      const cik = await this.financialSafety.lookup.cikFor(symbol)
      if (cik === undefined) return {}
      const facts = await this.financialSafety.provider.getCompanyFacts(cik)
      return {
        safety: assessFinancialSafety(symbol, facts),
        // Measurement only: valuation is displayed and gates nothing. It joins the
        // decision when the replay harness shows it earns a place, not before.
        valuation: buildValuationPercentile(symbol, bars, facts),
      }
    } catch {
      return {}
    }
  }

  async get(input: string) {
    let symbol: string
    try { symbol = normalizeMarketSymbol(input) } catch { throw new SingleStockAnalysisError('INVALID_SYMBOL', '市场代码格式无效') }
    const item = this.watchlists.findItem(symbol)
    if (!item) throw new SingleStockAnalysisError('NOT_FOUND', '该股票尚未加入本地自选')
    if (item.assetType !== 'SINGLE_STOCK') throw new SingleStockAnalysisError('UNSUPPORTED_ASSET', '该标的不是支持的普通股')
    const profile = this.profiles.find(symbol)
    if (!profile) throw new SingleStockAnalysisError('NOT_FOUND', '该股票缺少已验证的元数据')

    const end = this.now()
    // 430 days covers the 252-session drawdown window used by the decomposition; the
    // 21-session partial analysis only reads the tail, so the longer history is free.
    const start = new Date(end.getTime() - 430 * 24 * 60 * 60 * 1000)
    const sectorEtf = sectorEtfFor(symbol)
    const requested = Object.freeze([symbol, 'SPY', ...(sectorEtf && sectorEtf !== symbol ? [sectorEtf] : [])])
    let result: ProviderResult<BarsBySymbol>
    try { result = await this.loadBars(requested, start, end) } catch {
      throw new SingleStockAnalysisError('PROVIDER_UNAVAILABLE', '单股行情暂不可用，请稍后重试')
    }
    if (!result.status.ok || !result.data) {
      throw new SingleStockAnalysisError('PROVIDER_UNAVAILABLE', '单股行情暂不可用，请稍后重试')
    }
    let computed: ReturnType<typeof buildSingleStockAnalysis>
    try { computed = buildSingleStockAnalysis(result.data[symbol] ?? [], result.data.SPY ?? [], end) } catch {
      throw new SingleStockAnalysisError('PROVIDER_UNAVAILABLE', '单股行情暂不可用，请稍后重试')
    }
    const drawdownDecomposition = decomposeDrawdown(symbol, result.data)
    const { safety: financialSafety, valuation } = await this.readFilings(symbol, result.data[symbol] ?? [])
    const drawdownGrid = this.buildGrid(symbol, drawdownDecomposition, financialSafety)
    const freshness = buildFreshness(computed.marketDataAt, end)
    const common = Object.freeze({
      symbol,
      displayName: item.displayName,
      assetType: 'SINGLE_STOCK' as const,
      ruleValidationStatus: 'UNVALIDATED' as const,
      templateVersion: profile.templateVersion,
      marketDataAt: computed.marketDataAt,
      provider: Object.freeze({ id: 'alpaca' as const, label: ALPACA_FULL_SIP_LABEL, cadence: 'daily' as const }),
      freshness,
      profile: publicProfile(profile),
      missingCapabilities: MISSING_CAPABILITIES,
      drawdownDecomposition,
      financialSafety,
      valuation,
      drawdownGrid,
    })
    return Object.freeze({ ...common, ...computed })
  }
}

function publicProfile(profile: SingleStockProfile) {
  return Object.freeze({
    primaryExchange: profile.primaryExchange,
    sicCode: profile.sicCode,
    sicDescription: profile.sicDescription,
    source: profile.source,
    verifiedAt: profile.verifiedAt,
  })
}

function buildFreshness(asOf: string, now: Date) {
  const asOfDate = toNewYorkDate(asOf)
  return Object.freeze({ status: asOfDate === expectedLatestNyseDailyDate(now) ? 'FRESH' as const : 'STALE' as const, asOf })
}

function toNewYorkDate(timestamp: string): string {
  return new Intl.DateTimeFormat('en-CA', {
    timeZone: 'America/New_York', year: 'numeric', month: '2-digit', day: '2-digit',
  }).format(new Date(timestamp))
}
