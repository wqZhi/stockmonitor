# 市场信号雷达 v1.1 迁移附录

> 状态：Accepted migration baseline  
> 初始日期：2026-08-01  
> 实现记录同步至：2026-08-17  
> 来源：[`PRD-market-signal-radar-v1.1.md`](./PRD-market-signal-radar-v1.1.md)

## 1. 迁移原则

1. 保留现有 React + TypeScript + Vite 本地架构；除非出现经验证且无法由 TypeScript 满足的数据计算需求，不迁移到 Python/FastAPI。
2. 采用增量迁移，不同时替换信号引擎、数据库和 UI。
3. SPY、QQQ、SMH 是兼容性基线；迁移期间其旧版方向、阶段和日志行为必须通过回归测试。
4. 所有数据库变化采用 additive migration，现有 `signals` 和 `signal_outcomes` 不删除、不重建、不覆盖。
5. 新引擎先影子运行，记录与旧引擎的差异；达到退出标准后才成为用户可见结果。
6. 个性化决策首先以 paper mode 运行，不接券商，不自动下单。

## 2. 已确定的领域契约

### 2.1 标的类型

- `CoreAssetId`：兼容性核心集合，仅包含 SPY、QQQ、SMH。
- `MarketSymbol`：经过规范化和验证的通用市场代码。
- 核心标的是通用市场代码的子集，但动态自选不得依赖固定 union。

### 2.2 两轴状态

每个标的必须分别保存：

- `capabilityCoverage`：FULL / PARTIAL / QUOTE_ONLY / UNSUPPORTED；
- `ruleValidationStatus`：UNVALIDATED / PRELIMINARY / CALIBRATED / VALIDATED。

能力完整不代表规则已经验证。任何增强投入建议都必须同时检查两个维度。

### 2.3 产品行动模型

长期投资默认采用“基础定投 + 机会增强”：

- 基础定投用于保持长期纪律；
- 市场信号只调整额外投入和执行节奏；
- 数据过期、能力不足或规则未验证时，不生成新的增强投入建议；
- 产品描述机会质量，不宣称识别确定底部。

## 3. 迁移阶段与退出标准

### M0：冻结基线

- 现有测试全部通过；
- 保存核心三标的 API contract/golden fixtures；
- 旧版 UI Spec 标记为迁移基线；
- 数据库生成可恢复备份。

### M1：兼容领域模型

- `CoreAssetId` 与 `MarketSymbol` 分离；
- AssetProfile 注册表支持非核心标的；
- 能力覆盖与规则验证状态独立计算；
- 现有核心三标的 UI 和 API 行为不变；
- 新增边界验证和兼容回归测试。

### M2：数据质量与影子引擎

- 引入逐条数据质量和适用性契约；
- 新模板路由与旧引擎并行计算；
- 连续运行至少一个完整交易日；
- 记录断线、限流、延迟和新旧结果差异；
- 未达到退出标准时，UI 继续使用旧引擎结果。

当前实现状态：M2 基础设施与运营验收已完成。系统已为核心行情、波动率和宽度代理生成逐条质量记录，区分 GOOD、DELAYED、STALE、PROXY、MISSING 和 CONFLICTED；候选状态机使用独立的 `shadow_evaluations` 历史，并通过 additive API 字段返回差异。正式 `signals`、快速看板、全面分析和用户行动文案仍完全使用旧引擎结果；M2 验收通过不构成自动切流授权。

影子运行可用 `npm run report:shadow -- --date=YYYY-MM-DD` 生成按纽约日期统计的验收报告。当前最低完整性门槛为：精确覆盖 SPY、QQQ、SMH；以发生变化的完整行情水位作为独立证据，按每五分钟节奏覆盖至少 90% 的常规交易时段（普通交易日不少于 71 个完整周期）；首末样本分别不晚于 09:40 ET、不早于 15:50 ET，跨度至少 360 分钟。完整后仍要求错误率不高于 1%、质量门控率不高于 20%、方向差异率不高于 5%、阶段差异率不高于 10%；质量门关闭期间出现任何新的 `CONFIRMED` 都会直接阻断。结果只会进入人工复核，不会自动切流；`INSUFFICIENT_DATA` 使用可重试退出状态，最终 `HOLD` 与 `READY_FOR_REVIEW` 均不会被误判为自动切流授权。

独立 shadow-only provider 采集器与 Worker 已接通。日常唯一入口 `npm run dev` 会统一启动 Web/API 与 Shadow Worker，在交易时段每五分钟自动运行健康检查，并在 NYSE 实际收盘二十分钟后自动生成当日报告；`shadow:worker`、`health:shadow`、`report:shadow` 只保留为开发排错入口。Shadow 异常会退避重启，但不会中断 Web 或触发自动切流；`Ctrl+C` 会统一安全停止所有子进程。采集不依赖 dashboard 请求，只写 scheduler 与 `shadow_evaluations`；正式 `signals` 和 `signal_outcomes` 不变。报告已接入版本化 NYSE 日历；周末与官方节假日判定为 `MARKET_CLOSED / HOLD`，覆盖范围外判定为 `CALENDAR_UNKNOWN / HOLD`。

2026-08-14 人工复核结论：`READY_FOR_REVIEW` 报告通过 M2 退出门槛。当日规则 cohort 为 `v0.3-mvp~b320afba`，常规时段共 1,167 条记录、389 个三资产完整周期，覆盖 SPY、QQQ、SMH 3/3，错误率、方向差异率、阶段差异率均为 0.00%，质量门控率为 4.11%，门控期间违规确认为 0。上述结论只关闭 M2 运营验收项；正式读路径切换仍需独立实施与回归。页面中的“成熟样本 20”和“月度基准批次 20”属于长期收益对照展示门槛，不是 M2 退出条件。

调度基础设施进展：已新增版本化 `NYSE-2026-2028-v1` 日历，覆盖官方节假日、13:00 ET 提前收盘和 DST，范围外 fail-closed；已建立 scheduler run heartbeat、唯一 cycle claim、带 generation fencing 的进程 lease 与每分钟防重入调度内核。Worker 每周期重新读取规则，通过共享的无写副作用评估器生成精确三资产批次，再由 fenced transaction 原子发布；scheduler 是独立采集链路中唯一的影子持久化生产者。Canary 报告按真实常规/提前收盘窗口计算完整性。

调度心跳将 `input_watermark` 与执行周期分开记录：执行周期用于证明 runner 在线，行情水位用于证明取得了新的 5 分钟市场输入。不得把每分钟 scheduler tick 数量直接解释为独立行情样本数量。NYSE 日历年度依据来自官方 [Holidays & Trading Hours](https://www.nyse.com/trade/hours-calendars)。

### M3：ETF 自选

- 首批仅支持 ETF；
- 支持代码验证、AssetProfile、capability cache 和 watchlist CRUD；
- 超出数据额度时显式降级；
- 核心三标的始终保持可用和优先更新。

当前实现状态：M3 ETF 自选 MVP 已完成并通过本地验收。系统新增 SQLite v10 additive migration，创建默认 `watchlists/default` 与 `watchlist_items`，并固定保留 SPY、QQQ、SMH 三个核心 ETF。API 提供 `GET /api/watchlists/default`、`POST /api/watchlists/default/items`、`DELETE /api/watchlists/default/items/:symbol`、`PUT /api/watchlists/default/order` 和 `GET /api/symbols/validate?symbol=...`；写请求执行同源校验、8 KiB 请求体边界和严格路径/查询/字段校验，有 JSON body 的请求还必须使用正确 content-type。代码验证当前 fail-closed，仅接受 Massive 元数据明确标记为 active / US / USD / ETF 的标的；普通股票、非美元、境外、停用或无法验证的代码不会进入自选。代码验证在 provider 访问前执行同源校验，并以 60 秒 TTL、256 项上限的服务端缓存合并并发请求，避免跨站消耗 provider 额度。

前端保持单页结构，不新增第三个顶层页面。自选条和管理抽屉已经接入首页：核心 ETF 仍走完整快速看板/全面分析兼容流；动态 ETF 只展示报价、能力覆盖和规则验证状态，不生成六板块买卖结论。容量规划始终优先核心 ETF，超过实时行情槽位的自选会显示降级原因，不静默丢弃。

M3 验收证据记录在 `docs/testing/m3-etf-watchlist.tdd.md`。截至 2026-08-14，本地验证结果为：`npm test` 317/317 通过；覆盖率为行 91.22%、分支 82.39%、函数 86.69%；`npm run build` 通过；`npm audit --offline --audit-level=moderate` 为 0 vulnerabilities；14 英寸桌面视口的真实 Chrome 验收通过自选条、核心顺序、管理弹窗、代码归一化、Escape 关闭与 API contract。验收过程中修复了间接依赖 `nanoid` 的高危审计项，`package-lock.json` 已更新到安全版本。数据库恢复点为 `data/signals.sqlite.pre-m3-backup`，完整性检查为 `ok`。

### M4：验证与个性化 paper mode

- 确定个性化字段字典、单位、价格时点、取整和约束优先级；
- 使用确定性决策表映射离散倍数；
- 保存用户输入、规则版本和建议快照；
- `FULL + UNVALIDATED` 不输出增强投入建议；
- 至少达到 `PRELIMINARY` 后才允许有限增强，并明确显示研究状态。

M4 本地开发已完成，验收证据记录在 `docs/testing/m4-personalized-paper-mode.tdd.md`。截至 2026-08-14，本地验证结果为：`npm test` 347/347 通过；覆盖率为行 90.92%、分支 82.33%、函数 85.82%；`npm run build` 通过；`npm audit --offline --audit-level=moderate` 为 0 vulnerabilities；SQLite 完整性检查为 `ok`，最高迁移版本为 11；真实 Chrome 验收通过个性化模式、Paper Mode 边界、UNVALIDATED 锁定、动态 ETF 禁用和桌面视口横向溢出检查。数据库恢复点为 `data/signals.sqlite.pre-m4-backup`。

### M5：单股部分分析

- 单股默认 PARTIAL；
- 缺少公司级基本面和事件数据时，不输出完整买卖结论；
- 单股模板独立验证，不继承核心 ETF 的验证状态。

M5 本地开发已完成，验收证据记录在 `docs/testing/m5-single-stock-partial-analysis.tdd.md`。截至 2026-08-15，本地验证结果为：`npm test` 378/378 通过；覆盖率为 91.31% lines、82.43% branches、86.74% functions；`npm run build` 通过；`npm audit --offline --audit-level=moderate` 为 0 vulnerabilities；SQLite 完整性为 `ok` 且最高迁移版本为 12。隔离的真实 Chrome 验收通过快速、全面与个性化锁定三模式，0 console/page errors、无横向溢出，且没有写入真实自选数据。系统现在允许 Massive 元数据明确标记为 active / US / USD / CS 的普通股进入自选，默认保存为 `SINGLE_STOCK + PARTIAL + UNVALIDATED`。SQLite v12 仅新增已验证的 Massive 交易所/SIC profile；单股观察按已完成的 NYSE 日线即时计算，并通过只读 `GET /api/single-stock-analyses/:symbol` 返回。快速和全面模式分别提供紧凑/展开的价格、成交量、波动率及相对 SPY 观察；个性化模式不请求单股分析 API，也不显示金额表单。M5 未接入行业基准、公司基本面/估值、财报预期或公司事件，因此不会生成完整买卖结论。

### M6：单股前向研究账本

M6 本地开发已完成，验收证据记录在 `docs/testing/m6-single-stock-forward-research.tdd.md`。截至 2026-08-15，本地验证结果为：`npm test` 423/423 通过；覆盖率为 91.86% lines、82.61% branches、88.15% functions；`npm run build` 通过；`npm audit --offline --audit-level=moderate` 为 0 vulnerabilities；SQLite 完整性为 `ok` 且最高迁移版本为 13。隔离 Chrome 三模式验收脚本的创建被当前工具用量上限阻断，本轮未将浏览器验收记为通过。

SQLite v13 新增独立的 `single_stock_research_runs`、`single_stock_research_observations` 和 `single_stock_research_outcomes`，不复用正式 `signals` / `signal_outcomes`，也不保存方向、阶段、买卖动作、金额、滑点或交易结果。观察只对当前自选中的 `SINGLE_STOCK` 建立；如果股票后续移出自选，已存在的 pending 5d/20d outcome 仍会继续成熟，但不会新增观察记录。观察和结果均按 `single-stock-forward-v1` / `close-to-close-adjusted-v1` 隔离，观察快照保存冻结 regime 和规则快照 hash；resolved outcome 一旦写入即不可覆盖。

日常入口 `npm run dev` 会在 NYSE 实际收盘后 20 分钟触发一次单股研究采集；也可手动运行 `npm run research:stocks -- --date=YYYY-MM-DD`。该采集是非关键旁路，失败只记录稳定错误码并允许重试，不影响 Web、Shadow 或正式信号。后端只读接口为 `GET /api/single-stock-research/:symbol`，先做 method/path/origin 校验，再访问 DB；仅当前自选单股可读，最多返回最近 40 个观察。前端在快速/全面模式展示前向验证进度、5d/20d 生命周期、regime 分层和预注册敏感性分组；个性化模式不请求该研究接口。n < 20 只显示 `RESEARCHING`，不返回统计；n >= 20 只显示描述性统计，不宣称因果、独立性、参数优化或交易结论。

### 2026-08-17 当前实现补充（不新增数据库迁移）

本节记录 M6 之后已经落地、但不改变 SQLite schema version 的 UI 与 provider 改进；M0–M6 的历史验收数字和恢复点保持原样。

- 快速看板改为 SPY、QQQ、SMH 三张核心概览卡同屏展示，不再要求用户逐个切换后才能看到结论。每张卡显示结论、动作、状态标记和方向证据数；点击后打开六项独立证据详情 dialog。
- 快速详情 dialog 使用 `role="dialog"`、`aria-modal`、可访问名称与描述，支持 Escape、背景关闭、Tab 焦点圈定和焦点恢复。该改动只重排阅读层级，不改变六板块、方向、阶段或计票逻辑。
- Massive 仍是 VIX/VXN EOD 首选；当权限失败、标的缺失或 Massive 数据过期时，按标的回退 FRED `VIXCLS` / `VXNCLS` 官方日收盘。下游保留来源标记，并继续用 NYSE 交易日规则判断新鲜度。
- Fear & Greed 通过 CNN 页面下发的短期 `wbdFch` Cookie 读取页面内部 JSON。连接器只转发该 allowlist Cookie，只接受 0–100 数字分数、非空评级和合法时间戳，并对 418、HTML、超大或异常载荷失败关闭。
- CNN Fear & Greed 只以 `CONTEXT` 背景显示，不在本地计算，也不参与买卖投票；CNN 故障只使背景项不可用，不阻塞核心行情或制造替代分数。
- 当前市场脉搏固定为 VIX、VXN、US10Y、UUP、IWM/SPY、HYG/LQD、Fear & Greed；代理、日频、延迟和背景数据分别标注来源及口径。

本轮验证：`npm test` 433/433 通过，`npm run build` 通过；本地真实 `/api/dashboard` 已确认 FRED VIX/VXN fallback 与 CNN Fear & Greed 可返回并正确标注。该验证不改变 M2 的人工切流边界，也不代表核心规则已完成样本外验证。

### 2026-08-17 Wheel 工具 MVP（v14）

Wheel 作为第四个顶层工作区接入现有 `/` 单页，不新增独立路由或券商权限。它是可脱离 Dashboard readiness 使用的 Paper Mode：行情服务不可用时仍可手动填写、计算、读取本地历史；自动预填（如后续接入）必须显示不可用或过期。

- 前端提供 CSP / Covered Call 开仓前检查、整数美分计算、50% 止盈目标、简单年化、进行中持仓、历史复盘和生命周期事件。
- 后端新增 SQLite v14 additive migration：`wheel_settings`、`wheel_cycles`、`wheel_legs` 和 append-only `wheel_leg_events`；写请求按 `requestId` 幂等，事件表和腿记录禁止删除/更新。
- `POST /api/wheel/positions` 在新周期场景下以一个 `BEGIN IMMEDIATE` 事务原子写入周期与第一条腿；校验失败不会留下孤立周期。
- 服务端重新执行结构、覆盖、合约乘数、DTE、Delta、IV、事件和行情时间检查，并保存规则版本、评估快照和 hash。工具不接 OPRA、不自动下单、不把手动记录标记为实时确认。
- 当前恢复点为 `data/signals.sqlite.pre-wheel-backup`；既有 v14 数据库若缺少兼容列，会在迁移时以 additive 方式补齐，不删除交易记录。

## 4. 数据迁移要求

- 新增 `schema_migrations`，每次迁移必须幂等且可检测版本；
- 迁移前备份 SQLite 文件，并验证备份可打开；
- 旧信号保留原始 ID；新增字段无法回填时使用明确的 `LEGACY_UNKNOWN` 或空值，不伪造数据；
- 规则更新必须保存规则快照或内容哈希，不能只保存可重复使用的版本字符串；
- 新旧 API 至少保留一个迁移阶段的兼容读取能力；
- 回滚只切换读取路径或 feature flag，不删除新表和历史记录。

## 5. 当前仍未授权实施的范围

以下范围仍未授权实施：

- 2.0× 增强投入；
- 完整个股买卖结论；
- 自动交易或券商写入权限；
- Python/FastAPI 重写。

## 6. 2026-08-03 修复与验证记录

本轮在不删除用户历史的前提下完成了以下修复：

- 跨资产指标按纽约交易日交集对齐，指标与六个月图表保留至少 430 日行情请求窗口；
- 新鲜度按 NYSE 交易时段和预期数据水位判断，休市、周末和盘后不再被墙钟时间误判；
- 缺失 VWAP、前收或辅助行情时明确显示不可用，不再用收盘价或零值伪造；
- 信号状态、去重、冷却、Shadow 报告和成熟样本均按不可变 `ruleVersion` 隔离；
- 信号与三个 outcome 原子写入；决策成交使用 `loggedAt` 之后第一个 NYSE 常规开盘，盘前可在当天开盘成交，禁止用更早的 `marketDataAt` 回填交易；
- BUY/SELL outcome 使用方向一致的 high/low MFE、MAE 与 5bps 滑点；当前方法标记为 `first-open-hilo-v2`；
- 旧 outcome 原值保留并标记为 `legacy-close-v0` 或旧方法版本，不自动改写，也不混入当前成熟样本；
- Radar 与固定定投比较使用固定 cohort 起点，只把实际有现金并成交的订单计入 `executedCount`；
- Shadow 只统计水位真实推进的完整三资产样本，不再把重复 scheduler tick 当成新证据；异常资产、遗留 RUNNING、租约丢失和混合规则版本均会阻断；
- 设置接口增加类型、范围、未知字段、8 KiB 请求体、并发写入、缓存 generation 与同源校验；
- 前端刷新失败会保留旧图但显著标记过期和 provider 原因；详情按 SPY、QQQ、SMH 分开；设置弹窗支持焦点圈定、Escape 与焦点恢复；并发刷新只允许最新请求提交状态；
- `npm run dev` 继续作为用户唯一入口；Vite 端口被占用时明确失败，Alpaca 多页采集具有 60 秒整体截止时间，统一停机宽限为 120 秒。

TDD 与交付证据：

- 新增回归测试均先观察到失败，再以最小实现修复；覆盖日期错位、盘前成交、规则串线、迁移保值、无现金虚增、重复水位、跨站设置、过期 UI 和请求乱序等路径；
- `npm test`：241/241 通过；
- 覆盖率：行 88.57%、分支 81.24%、函数 86.27%；
- `npm run build`：通过；
- `npm audit --offline`：0 个已知漏洞；
- 真实浏览器只读验收：全面分析可打开，设置弹窗键盘焦点、Tab 圈定、Escape 关闭和焦点恢复均通过；验收进程已停止。

该退出条件已于 2026-08-14 完成：修复后的单一规则版本已积累一个完整 NYSE 交易日的 Shadow 样本并通过人工复核。旧的混合版本 Shadow 样本仍不得作为切流依据。
