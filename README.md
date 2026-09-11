# 市场信号雷达

本地运行的中文市场研究工作台。系统以 SPY、QQQ、SMH 为完整支持的核心 ETF，在同一个桌面单页中提供快速结论、全面证据、个性化 Paper Mode、Wheel 记录工具、自选管理和单股部分分析。

> 仅供个人研究和决策辅助，不自动交易，不连接券商写权限，也不承诺预测结果。

## 当前产品结构

应用只有一个主路由 `/`，顶部最多提供五个工作区；机会雷达默认由 feature flag 隐藏：

- **快速看板**：首屏同时展示 SPY、QQQ、SMH 的当前结论、阶段、动作和独立证据数；点击任一卡片，在无障碍对话框中查看六项详细证据。
- **全面分析**：展示市场脉搏、三资产摘要、价格图、决策面板、证据关系、六板块矩阵、原始数据和信号时间线。
- **个性化决策**：根据本地保存的金额、仓位和现金约束生成 Paper Mode 建议；能力或规则验证不足时会锁定增强建议。
- **Wheel 工具**：独立的 Paper Mode 页面，手动记录 Cash-Secured Put / Covered Call，提供开仓前检查、收益与风险估算、生命周期事件和本地历史复盘。
- **机会雷达**：展示 SEC 临床 topline Shadow 候选、四维机会状态、官方证据链、真实 CLOSED 历史和复核统计；复用现有自选，并可进入快速证据 Drawer 或全面分析。趋势、Market-first、实时新闻和通知会明确显示为未接入，不发送交易建议。

三个 Dashboard 工作区共享当前标的、数据健康、规则版本和本地偏好；Wheel 仍使用同一个顶层入口，但不依赖 Dashboard 数据 readiness。SPY、QQQ、SMH 始终优先；用户还可以在自选中添加经验证的 ETF 或普通股：

- 动态 ETF 只展示报价、能力覆盖和规则验证状态，不冒充完整六板块结论。
- 普通股默认是 `PARTIAL + UNVALIDATED`，只提供价格、成交量、波动率、相对 SPY 和前向研究进度，不输出完整个股买卖结论。
- TQQQ、SQQQ、SOXL、SOXS 只作为执行风险卡，不产生独立市场票。

## 运行

使用当前受支持的 Node.js LTS。在项目根目录创建 `.env`：

```env
ALPACA_API_KEY_ID=
ALPACA_API_SECRET_KEY=
MASSIVE_API_KEY=
FRED_API_KEY=
ENABLE_SINGLE_STOCK_RESEARCH=true
ENABLE_OPPORTUNITY_RADAR=true

# 机会雷达 SEC Shadow Worker
SEC_FEED_URL=https://www.sec.gov/cgi-bin/browse-edgar?action=getcurrent&type=8-K&owner=exclude&count=100&output=atom
SEC_USER_AGENT=StockMonitor/0.1 your-email@example.com
SEC_TICKER_MAP_JSON={"1001316":"TGTX","1590750":"VRDN","906709":"NKTR"}
SEC_POLL_INTERVAL_MS=60000
OPPORTUNITY_DB_PATH=data/signals.sqlite
```

`SEC_USER_AGENT` 必须替换成真实可联系的邮箱。worker 每次启动会从 SEC 官方 `company_tickers.json` 加载一次 CIK→ticker 映射；`SEC_TICKER_MAP_JSON` 是本地显式 override，优先于官方唯一映射。官方映射暂时不可用时 worker 会降级继续运行，未映射或多 ticker 歧义 CIK 仍可进入 SEC 来源账本，但不会晋级为候选。映射只保存在当前进程内，不写入数据库。

`.env` 已被忽略，不会进入前端 bundle。密钥变量不要添加 `VITE_` 前缀，否则可能暴露给浏览器。

```bash
npm install
npm run dev
```

`npm run dev` 是日常唯一启动入口，会统一启动：

- Web 与本地 API；
- M2 Shadow Worker；
- 交易时段健康检查；
- NYSE 收盘后的影子验收报告；
- 启用时的单股前向研究采集。

Shadow 和单股研究都是非关键旁路：失败不会中断 Web，也不会自动切换正式信号引擎。按 `Ctrl+C` 会等待进行中的任务并安全停止子进程。

开发排错命令：

```bash
npm run dev:web
npm run shadow:worker
npm run health:shadow
npm run report:shadow -- --date=2026-08-17
npm run research:stocks -- --date=2026-08-17
```

## 数据源与口径

- **Alpaca**：核心 ETF、支持 ETF 和执行 ETF 的完整 SIP 行情，约延迟 15 分钟；机会雷达的历史请求会把查询尾端留在当前时间至少 15 分钟以前，以兼容免费 Basic 权限。
- **Massive**：优先尝试 VIX/VXN EOD，并用于自选代码和资产类型验证。当前账户无指数权限时可能返回 403。
- **FRED**：美国十年期国债收益率；当 Massive 缺失、失败或数据过期时，按标的回退到 `VIXCLS` / `VXNCLS` 官方日收盘。
- **CNN**：先访问 Fear & Greed 页面取得短期 `wbdFch` Cookie，再读取页面内部 JSON。只接受合法的 0–100 分数、评级和时间戳；反爬页、HTML 或异常载荷会失败关闭。
- **本地计算**：RSI、VWAP、收益、实现波动率、ETF 相对强弱、数据质量和信号状态。

市场脉搏当前显示 VIX、VXN、US10Y、UUP、IWM/SPY、HYG/LQD 和 CNN Fear & Greed。Fear & Greed 与波动率、宽度和信用指标存在信息重叠，因此只作背景，不参与买卖投票，也不会在本地重新计算 CNN 分数。

浏览器只访问本地 `/api/*`。外部请求和密钥都留在本地 Node/Vite 服务层；设置界面只显示 provider 状态，不读取或修改 `.env`。

## 信号与安全边界

核心 ETF 使用六个独立板块：价格、波动率、市场宽度、行业轮动、跨资产、情绪与事件。每个板块对一个方向最多贡献一票，方向和成熟阶段分开显示。

- 方向：`BUY`、`SELL`、`NEUTRAL`、`CONFLICT`。
- 阶段：`NORMAL`、`WATCH`、`SETUP`、`CONFIRMED`、`INVALIDATED`。
- 关键数据缺失、过期或冲突时，系统会降级或阻止新的确认。
- 实现波动率等代理值会明确标记，不能伪装成 VIX/VXN。
- Fear & Greed、重大事件和杠杆 ETF 不会重复增加方向票。
- 当前阈值仍处于研究和前向验证阶段，不应直接作为交易依据。

## 本地数据与 API

SQLite 当前迁移版本为 v19，保存信号、后续结果、Shadow 评估、自选、个性化 Paper Mode、单股 profile、独立前向研究账本、Wheel append-only 记录、机会雷达账本和 append-only Shadow 反馈。迁移是 additive 的；历史结果按规则和方法版本隔离，不覆写旧记录。

主要本地 API：

- `GET /api/dashboard`
- `GET|PUT /api/settings`
- `GET /api/watchlists/default`
- `POST /api/watchlists/default/items`
- `DELETE /api/watchlists/default/items/:symbol`
- `PUT /api/watchlists/default/order`
- `GET /api/symbols/validate?symbol=...`
- `GET /api/opportunities/status`
- `GET /api/opportunities?lifecycle=ACTIVE&limit=20`
- `GET /api/opportunities/:id`
- `POST /api/opportunities/:id/feedback`
- `GET /api/single-stock-analyses/:symbol`
- `GET /api/single-stock-research/:symbol`
- `GET /api/personalization/default?symbol=...`
- `POST /api/personalization/recommendations`
- `GET /api/wheel/workspace?symbol=...&limit=...`
- `GET /api/wheel/market/status`
- `GET /api/wheel/market/account`
- `GET /api/wheel/market/options?symbol=...&strategy=CASH_SECURED_PUT&dteMin=30&dteMax=45`
- `PUT /api/wheel/settings`
- `POST /api/wheel/positions`（原子创建新周期与第一条腿）
- `POST /api/wheel/cycles`、`POST /api/wheel/cycles/:id/legs`
- `POST /api/wheel/legs/:id/events`

写请求执行同源、Content-Type、请求体大小和严格字段校验。个人信息和研究数据只保存在本机。

## 验证

```bash
npm test
npm run build
```

截至 2026-09-10，完整测试 `npm test` 为 672/672 通过，`npx tsc --noEmit`、`npm run build`、`npm audit` 均通过。机会雷达 Slice C 另用真实浏览器在 1440、1180、375px 视口验收，确认第五工作区、四维 TGTX 卡片、ACTIVE/CLOSED 读取、筛选、详情 Drawer、SEC 官方链接、键盘关闭与移动端布局可用。

## 文档职责

- [`CLAUDE.md`](CLAUDE.md)：代理与新会话的开工约定；规则版本隔离、additive 迁移、已知引擎缺陷清单。任何改动前先读。
- [`docs/plans/core-engine-rework.plan.md`](docs/plans/core-engine-rework.plan.md)：核心六板块引擎与个股决策线的单一事实来源；Phase 0–5、门槛与范围边界。与机会雷达 roadmap 平行，互不覆盖。
- [`docs/plans/opportunity-radar-master-roadmap.md`](docs/plans/opportunity-radar-master-roadmap.md)：机会雷达长期方向的单一事实来源；定义北极星、Phase 0–6、进入/退出门槛、停止条件和 roadmap 治理。开始任何机会雷达工作前先读此文件，再读当前 Active Phase 计划。
- [`docs/plans/opportunity-radar-phase-1.plan.md`](docs/plans/opportunity-radar-phase-1.plan.md)：机会雷达 Phase 1 的当前实施计划；只覆盖 SEC Clinical Shadow Radar 的 Slice A/B/C。
- [`docs/PRD-market-signal-radar-v1.1.md`](docs/PRD-market-signal-radar-v1.1.md)：当前产品目标、边界和长期验收标准。
- [`docs/UI-SPEC-single-page-dashboard.md`](docs/UI-SPEC-single-page-dashboard.md)：当前单页 UI、三模式和交互规格。
- [`docs/MIGRATION-market-signal-radar-v1.1.md`](docs/MIGRATION-market-signal-radar-v1.1.md)：M0–M6 迁移状态、实现事实和恢复边界。
- [`docs/PRD-market-signal-radar.md`](docs/PRD-market-signal-radar.md)：v0.x 历史基线，已被 v1.1 取代。
- [`docs/testing/wheel-tool-mvp.tdd.md`](docs/testing/wheel-tool-mvp.tdd.md)：Wheel MVP 的 TDD 验收记录。
- `docs/testing/`：各功能交付时的 TDD 和浏览器验收快照。

## 当前限制与下一步

- Massive 指数权限不可用时只能显示 FRED 日收盘，不是盘中 VIX/VXN。
- CNN 页面内部接口可能变更；失败时显示不可用，不使用本地仿制分数。
- 核心 ETF 规则仍需继续积累样本外证据；Shadow 通过只代表可进入人工复核，不代表自动切流。
- 单股尚未接入行业基准、基本面、估值、财报预期和公司事件，不能升级为完整买卖模型。
- 个性化功能保持 Paper Mode，不连接券商、不自动执行。
- Wheel 工具可通过服务端 Alpaca 凭证只读获取 Paper 账户摘要与 indicative 期权候选，也可继续手动记录；它不会向 Alpaca 提交、修改或取消订单。建议使用独立的 `ALPACA_PAPER_API_KEY_ID` / `ALPACA_PAPER_API_SECRET_KEY`，未配置时接口安全降级；为兼容现有本地环境，也会回退复用服务端 `ALPACA_API_KEY_ID` / `ALPACA_API_SECRET_KEY`。凭证不会进入浏览器响应或前端 bundle。
- 机会雷达 Phase 1 的 Slice A、B、C 已实现并通过本地验收：30 条官方 SEC Archives excerpt replay gate、自动 CIK→ticker、真实 `TGTX` 历史 SIP soak、四个 outcome、跨进程幂等，以及只读状态/列表/详情页面。页面与 API 默认关闭；启用时必须让 Web 与 worker 使用同一个 `OPPORTUNITY_DB_PATH`。首版仍不发通知。可用 `npm run opportunity:soak` 在隔离的 `data/opportunity-radar-soak.sqlite` 重跑默认 TGTX 验收；命令拒绝不含 `soak` 的数据库文件名，避免误写 live DB。默认 corpus 的 `acceptedAt` 是日级校准时间，因此 outcome 只证明数据链路、门禁和幂等，不代表精确事件时点收益。SEC 常驻 worker 仍需要 `SEC_USER_AGENT`、`SEC_FEED_URL`，并通过 `npm run opportunity:worker` 启动。
- Price-Only Trend 的本地长期研究报告可用 `npm run opportunity:trend-report -- --db=data/opportunity-trend-soak-validation.sqlite --from=2023-01-03 --to=2026-08-24` 生成。命令只接受隔离的 `*trend*soak*.sqlite`，会回放固定 20 标的 Trend、两条 naive baseline，并解析 5D/20D/60D 个股、SPY 和超额收益。输出永久标记 `SHADOW / PRICE_ONLY / UNVALIDATED`；`READY_FOR_REVIEW` 只表示达到 504 个完整 SPY session 的人工复核门槛，不代表胜率、统计显著性或交易建议。
