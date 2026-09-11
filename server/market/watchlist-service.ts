import { normalizeMarketSymbol } from '../../src/types.ts'
import type { NewWatchlistItem, SqliteWatchlistRepository, WatchlistItem, WatchlistQuote } from '../db/watchlist-repository.ts'

export type WatchlistServiceErrorCode = 'DUPLICATE_SYMBOL' | 'NOT_FOUND' | 'CORE_ASSET_PROTECTED' | 'INVALID_ORDER' | 'WATCHLIST_FULL'

export class WatchlistServiceError extends Error {
  constructor(readonly code: WatchlistServiceErrorCode, message: string) {
    super(message)
  }
}

export interface DefaultWatchlist {
  readonly id: 'default'
  readonly name: '我的 ETF'
  readonly items: readonly WatchlistItem[]
  readonly capacity: WatchlistCapacity
}

export interface WatchlistCapacity {
  readonly maxSymbols: number
  readonly usedSymbols: number
  readonly realtimeSlots: number
  readonly realtimeUsed: number
  readonly degradedSymbols: readonly string[]
}

export interface WatchlistCapacityConfig {
  readonly maxSymbols: number
  readonly realtimeSlots: number
}

const DEFAULT_CAPACITY: WatchlistCapacityConfig = Object.freeze({ maxSymbols: 20, realtimeSlots: 10 })

export class WatchlistService {
  private mutationQueue: Promise<void> = Promise.resolve()

  constructor(
    private readonly repository: SqliteWatchlistRepository,
    private readonly validateSymbol: (symbol: string) => Promise<NewWatchlistItem>,
    private readonly loadQuotes: (symbols: readonly string[]) => Promise<Readonly<Record<string, WatchlistQuote>>> = async () => ({}),
    private readonly capacityConfig: WatchlistCapacityConfig = DEFAULT_CAPACITY,
  ) {}

  async getDefault(): Promise<DefaultWatchlist> {
    await this.mutationQueue
    return this.buildDefault()
  }

  private async buildDefault(): Promise<DefaultWatchlist> {
    const storedItems = this.repository.listItems()
    const plan = planWatchlistCapacity(storedItems, this.capacityConfig)
    let quotes: Readonly<Record<string, WatchlistQuote>> = {}
    try {
      quotes = await this.loadQuotes(plan.selectedSymbols)
    } catch {
      quotes = {}
    }
    const slotDegraded = new Set(plan.capacity.degradedSymbols)
    const missingQuotes = plan.selectedSymbols.filter((symbol) => !quotes[symbol])
    const degradedSymbols = [...plan.capacity.degradedSymbols, ...missingQuotes]
    const items = storedItems.map((item): WatchlistItem => {
      const quote = quotes[item.symbol]
      const extraReason = slotDegraded.has(item.symbol)
        ? `已超出 ${this.capacityConfig.realtimeSlots} 个实时行情槽位，当前仅保留元数据`
        : !quote ? '该标的行情暂不可用，未使用陈旧价格代替' : undefined
      return Object.freeze({
        ...item,
        ...(quote ? { quote } : {}),
        assessment: extraReason
          ? Object.freeze({ ...item.assessment, reasons: Object.freeze([...item.assessment.reasons, extraReason]) })
          : item.assessment,
      })
    })
    return Object.freeze({
      id: 'default',
      name: '我的 ETF',
      items: Object.freeze(items),
      capacity: Object.freeze({ ...plan.capacity, degradedSymbols: Object.freeze(degradedSymbols) }),
    })
  }

  async validate(input: string): Promise<NewWatchlistItem | WatchlistItem> {
    await this.mutationQueue
    const symbol = parseSymbol(input)
    return this.repository.findItem(symbol) ?? this.validateSymbol(symbol)
  }

  add(input: string): Promise<WatchlistItem> {
    return this.enqueue(async () => {
      const symbol = parseSymbol(input)
      if (this.repository.findItem(symbol)) throw new WatchlistServiceError('DUPLICATE_SYMBOL', `${symbol} 已在自选列表中`)
      if (this.repository.listItems().length >= this.capacityConfig.maxSymbols) {
        throw new WatchlistServiceError('WATCHLIST_FULL', `自选列表最多支持 ${this.capacityConfig.maxSymbols} 个标的`)
      }
      return this.repository.addItem(await this.validateSymbol(symbol))
    })
  }

  remove(input: string): Promise<void> {
    return this.enqueue(async () => {
      const symbol = parseSymbol(input)
      const existing = this.repository.findItem(symbol)
      if (!existing) throw new WatchlistServiceError('NOT_FOUND', `${symbol} 不在自选列表中`)
      if (existing.isCoreAsset) throw new WatchlistServiceError('CORE_ASSET_PROTECTED', '核心 ETF 不可删除')
      if (!this.repository.removeItem(symbol)) throw new WatchlistServiceError('NOT_FOUND', `${symbol} 不在自选列表中`)
    })
  }

  reorder(inputs: readonly string[]): Promise<DefaultWatchlist> {
    return this.enqueue(async () => {
      let symbols: string[]
      try {
        symbols = inputs.map((input) => normalizeMarketSymbol(input))
        const current = this.repository.listItems().map((item) => item.symbol)
        if (symbols.length !== current.length || new Set(symbols).size !== symbols.length || symbols.some((symbol) => !current.includes(symbol))) {
          throw new Error('invalid')
        }
      } catch {
        throw new WatchlistServiceError('INVALID_ORDER', '排序必须完整包含当前自选代码且不能重复')
      }
      this.repository.reorder(symbols)
      return this.buildDefault()
    })
  }

  private enqueue<T>(operation: () => Promise<T> | T): Promise<T> {
    const result = this.mutationQueue.then(operation)
    this.mutationQueue = result.then(() => undefined, () => undefined)
    return result
  }
}

export function planWatchlistCapacity(
  items: readonly WatchlistItem[],
  config: WatchlistCapacityConfig = DEFAULT_CAPACITY,
): { readonly selectedSymbols: readonly string[]; readonly capacity: WatchlistCapacity } {
  const maxSymbols = Math.max(3, Math.trunc(config.maxSymbols))
  const realtimeSlots = Math.max(3, Math.min(maxSymbols, Math.trunc(config.realtimeSlots)))
  const prioritized = [
    ...items.filter((item) => item.isCoreAsset),
    ...items.filter((item) => !item.isCoreAsset),
  ]
  const selectedSymbols = prioritized.slice(0, realtimeSlots).map((item) => item.symbol)
  const degradedSymbols = prioritized.slice(realtimeSlots).map((item) => item.symbol)
  return Object.freeze({
    selectedSymbols: Object.freeze(selectedSymbols),
    capacity: Object.freeze({
      maxSymbols,
      usedSymbols: items.length,
      realtimeSlots,
      realtimeUsed: selectedSymbols.length,
      degradedSymbols: Object.freeze(degradedSymbols),
    }),
  })
}

function parseSymbol(input: string): string {
  try {
    return normalizeMarketSymbol(input)
  } catch {
    throw new WatchlistServiceError('NOT_FOUND', '市场代码格式无效')
  }
}
