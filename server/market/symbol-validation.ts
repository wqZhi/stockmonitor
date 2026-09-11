import type { AssetType } from '../../src/data/assetProfile.ts'
import { normalizeMarketSymbol } from '../../src/types.ts'
import type { TickerMetadata } from '../providers/types.ts'
import type { NewWatchlistItem } from '../db/watchlist-repository.ts'
import { SINGLE_STOCK_TEMPLATE_VERSION } from '../db/single-stock-profile-repository.ts'

export type SymbolValidationErrorCode = 'INVALID_SYMBOL' | 'PROVIDER_UNAVAILABLE' | 'UNSUPPORTED_ASSET'

export class SymbolValidationError extends Error {
  constructor(readonly code: SymbolValidationErrorCode, message: string) {
    super(message)
  }
}

export async function validateEtfSymbol(
  input: string,
  loadMetadata: (symbol: string) => Promise<TickerMetadata | undefined>,
  now: () => Date = () => new Date(),
): Promise<NewWatchlistItem> {
  let symbol: string
  try {
    symbol = normalizeMarketSymbol(input)
  } catch {
    throw new SymbolValidationError('INVALID_SYMBOL', '市场代码格式无效')
  }

  let metadata: TickerMetadata | undefined
  try {
    metadata = await loadMetadata(symbol)
  } catch {
    throw new SymbolValidationError('PROVIDER_UNAVAILABLE', '暂时无法验证该代码，请稍后重试')
  }
  if (!metadata) throw new SymbolValidationError('PROVIDER_UNAVAILABLE', '数据源未返回完整证券元数据')
  const verifiedSymbol = metadata.symbol.toUpperCase()
  const metadataType = metadata.type.toUpperCase()
  const commonBaseSupported = verifiedSymbol === symbol
    && metadata.market.toLowerCase() === 'stocks'
    && metadata.locale.toLowerCase() === 'us'
    && metadata.currency.toLowerCase() === 'usd'
    && metadata.active
  const isSupportedEtf = commonBaseSupported && metadataType === 'ETF'
  const isSupportedCommonStock = commonBaseSupported && metadataType === 'CS'
  if (!isSupportedEtf && !isSupportedCommonStock) {
    throw new SymbolValidationError('UNSUPPORTED_ASSET', '目前仅支持活跃的美国美元 ETF 或普通股')
  }

  const assessedAt = now()
  return Object.freeze({
    symbol,
    displayName: metadata.displayName.trim(),
    assetType: isSupportedCommonStock ? 'SINGLE_STOCK' : classifyDynamicEtf(symbol),
    assessment: isSupportedCommonStock ? singleStockPartialAssessment(assessedAt) : dynamicEtfAssessment(assessedAt),
    ...(isSupportedCommonStock ? {
      singleStockProfile: Object.freeze({
        symbol,
        primaryExchange: metadata.primaryExchange ?? null,
        sicCode: metadata.sicCode ?? null,
        sicDescription: metadata.sicDescription ?? null,
        source: 'massive' as const,
        verifiedAt: assessedAt.toISOString(),
        templateVersion: SINGLE_STOCK_TEMPLATE_VERSION,
      }),
    } : {}),
  })
}

function classifyDynamicEtf(_symbol: string): AssetType {
  return 'INDEX_THEME_ETF'
}

function dynamicEtfAssessment(assessedAt: Date) {
  return Object.freeze({
    capabilityCoverage: 'QUOTE_ONLY' as const,
    ruleValidationStatus: 'UNVALIDATED' as const,
    reasons: Object.freeze(['动态 ETF 暂仅提供行情，完整分析模板仍在验证中']),
    assessedAt: assessedAt.toISOString(),
  })
}

function singleStockPartialAssessment(assessedAt: Date) {
  return Object.freeze({
    capabilityCoverage: 'PARTIAL' as const,
    ruleValidationStatus: 'UNVALIDATED' as const,
    reasons: Object.freeze([
      '单股第一阶段仅覆盖价格、成交量、相对强弱和市场背景，不输出完整个股买卖结论。',
      '公司级基本面、财报预期和公司特有事件数据尚未接入，单股模板独立保持未验证。',
    ]),
    assessedAt: assessedAt.toISOString(),
  })
}
