import { defineConfig, loadEnv } from 'vite'
import react from '@vitejs/plugin-react'
import { marketApiPlugin } from './server/api-plugin.ts'
import { openSignalDatabase } from './server/db/database.ts'
import { SqliteTrendRepository } from './server/db/trend-repository.ts'
import { trendHttpPlugin, type TrendHttpService } from './server/trend/http-plugin.ts'
import { TrendReadService } from './server/trend/read-service.ts'

export function opportunityRadarClientFlag(value: string | undefined): 'true' | 'false' {
  return value === 'true' ? 'true' : 'false'
}

export function createTrendReadHttpService(enabled: boolean, databasePath: string | undefined): TrendHttpService {
  if (!enabled) {
    return Object.freeze({
      getStatus: () => { throw new Error('FEATURE_DISABLED') },
      list: () => { throw new Error('FEATURE_DISABLED') },
      getDetail: () => { throw new Error('FEATURE_DISABLED') },
    })
  }
  const trendDatabase = openSignalDatabase(databasePath?.trim() || undefined)
  return new TrendReadService(new SqliteTrendRepository(trendDatabase))
}

export default defineConfig(({ mode }) => {
  const env = loadEnv(mode, process.cwd(), '')
  const opportunityTrendEnabled = env.ENABLE_OPPORTUNITY_TREND === 'true'

  return {
    plugins: [
      react(),
      marketApiPlugin({
        alpacaKeyId: env.ALPACA_API_KEY_ID,
        alpacaSecretKey: env.ALPACA_API_SECRET_KEY,
        alpacaPaperKeyId: env.ALPACA_PAPER_API_KEY_ID || env.ALPACA_API_KEY_ID,
        alpacaPaperSecretKey: env.ALPACA_PAPER_API_SECRET_KEY || env.ALPACA_API_SECRET_KEY,
        massiveApiKey: env.MASSIVE_API_KEY,
        fredApiKey: env.FRED_API_KEY,
        opportunityRadarEnabled: env.ENABLE_OPPORTUNITY_RADAR === 'true',
        opportunityDbPath: env.OPPORTUNITY_DB_PATH,
      }, {
        singleStockResearchEnabled: env.ENABLE_SINGLE_STOCK_RESEARCH !== 'false',
      }),
      trendHttpPlugin({
        enabled: opportunityTrendEnabled,
        service: createTrendReadHttpService(opportunityTrendEnabled, env.OPPORTUNITY_DB_PATH),
      }),
    ],
    define: {
      'import.meta.env.VITE_ENABLE_SINGLE_STOCK_RESEARCH': JSON.stringify(env.ENABLE_SINGLE_STOCK_RESEARCH),
      'import.meta.env.VITE_ENABLE_OPPORTUNITY_RADAR': JSON.stringify(opportunityRadarClientFlag(env.ENABLE_OPPORTUNITY_RADAR)),
      'import.meta.env.VITE_ENABLE_OPPORTUNITY_TREND': JSON.stringify(opportunityRadarClientFlag(env.ENABLE_OPPORTUNITY_TREND)),
    },
    server: {
      host: '127.0.0.1',
      port: 5173,
      strictPort: true,
      allowedHosts: ['127.0.0.1', 'localhost', '[::1]'],
    },
  }
})
