import { getSignalDatabase } from '../server/db/database.ts'
import { SqliteRotationRepository } from '../server/db/rotation-repository.ts'
import { AlpacaProvider } from '../server/providers/alpaca.ts'
import { loadRotationBars, recordDueMonths } from '../server/dip/rotation-service.ts'
import { ROTATION_RULE_VERSION, ROTATION_START_MONTH } from '../server/dip/rotation.ts'

/** 行业轮动前向账本：补记到期月份的决策。`npm run rotation:record`；`npm run dev` 收盘后自动跑。幂等。 */
try { process.loadEnvFile?.('.env') } catch { /* optional */ }

const provider = new AlpacaProvider({ keyId: process.env.ALPACA_API_KEY_ID, secretKey: process.env.ALPACA_API_SECRET_KEY })
const written = recordDueMonths(new SqliteRotationRepository(getSignalDatabase()), await loadRotationBars(provider))
console.log(written.length > 0
  ? `[rotation] ${ROTATION_RULE_VERSION} 记录 ${written.join(', ')}`
  : `[rotation] ${ROTATION_RULE_VERSION} 无到期月份（账本从 ${ROTATION_START_MONTH} 开始）`)
