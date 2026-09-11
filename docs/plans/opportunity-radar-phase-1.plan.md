# 机会雷达 Phase 1 实施计划

> 状态：Slice A、Slice B、Slice C 已实现并通过本地验收；Phase 1 继续积累 10 个交易日 Shadow 可靠性证据  
> 目标：交付一个本地常驻、默认关闭、可回放、可审计的 Shadow Clinical Catalyst Radar。  
> 父级路线图：[机会雷达 Master Roadmap](./opportunity-radar-master-roadmap.md)  
> 原则：Slice A 通过前不写页面；Slice B 通过前不讨论通知；整个 Phase 1 不做第二种事件。

## 当前执行状态（2026-08-21）

- 已完成：领域状态机、临床确定性抽取、materiality rule、SEC RSS/Atom adapter、Archives 文档边界、v16 additive ledger、append-only repository、checkpoint/replay/worker 测试、40 条本地合成 replay 验收集。
- 已验收：本地 smoke replay、40 条本地合成 acceptance replay、30 条官方 SEC Archives excerpt replay、失败重试、幂等 replay、显式 safety 证据门槛、候选行情与四个 outcome 解析单测、构建与安全边界收口、真实 ticker 历史行情 soak、完整页面与真实浏览器验收。官方 corpus 共 30 条、15 条按当前策略晋级、15 条 fail-closed、人工 expected 标签偏差为 0；excerpt 是规则校准样本，完整原文仍以 SEC 官方 URL 为准。当前全量回归：`npm test` 593/593 通过；`npm run build`、`npx tsc --noEmit` 和 `npm audit` 通过。新增 read service 行覆盖率 98.53%、API client 行覆盖率 96.93%、v17 feedback migration 行覆盖率 100%。
- 当前：Slice B 退出门已通过；只拉 qualified/active 候选股票和 SPY，不扩展事件族。真实 `TGTX` 历史 SIP soak 已完成自动映射、reference price、相对 SPY、延迟门禁、`1H / CLOSE / 1D / 5D` 全解析和跨进程幂等。
- 最新真实 ticker soak：`npm run opportunity:soak -- --db=data/opportunity-radar-soak-20260820-fresh.sqlite` 使用 SEC 官方 CIK 映射把 CIK `1001316` 解析为 `TGTX`，与官方 excerpt manifest 的 `sec-tgtx-enhance-2026-pos` 一致；Alpaca `providerStatus.ok=true`、`updatedAt=2026-06-05T20:10:00Z`。空库首轮 `qualified=1`、`opportunitiesCreated=1`、`opportunitiesActivated=1`、`outcomesCreated=4`、`outcomesResolved=4`、`missing=0`；同一固定时钟第二轮 `opportunitiesActivated=0`、`opportunitiesUpdated=0`、`outcomesCreated=0`、`outcomesResolved=0`。默认 DB 重跑返回 `ALREADY_COMPLETED`，确认历史账本幂等。该 corpus 的 `acceptedAt` 是日级校准时间，outcome 仅用于验证数据链路、门禁和幂等，不作为精确事件时点收益研究。
- 最新 SEC live poll：独立 live DB 首轮抓取 98 条 feed item、去重保存 95 条 source，`catalyst_ingestion_runs` 为 `COMPLETED`；本轮配置的 5 个 CIK 未出现在 feed 中，因此 `opportunities=0`、市场循环返回 `No market targets`，属于映射范围不足而非 worker/Alpaca 故障。
- SEC worker 稳定性：启动首轮失败会明确退出并保持 stopped；启动成功后的 SEC 超时会记录错误、保持进程运行并在下一轮继续，错误观察回调自身失败也不会形成未处理 rejection；`stop()` 可安全等待在途周期。
- 自动实体映射：worker 启动时固定从 SEC 官方 `company_tickers.json` 加载一次映射；手工 `SEC_TICKER_MAP_JSON` 优先覆盖，重复 ticker 的歧义 CIK 和未知 CIK fail-closed；映射不写入数据库，官方映射暂时不可用时 worker 降级运行而不把异常伪装成候选。
- 已实现：Slice C 的状态、ACTIVE 列表、详情证据链、Watchlist/部分分析联动、append-only Shadow 反馈和第五工作区；feature flag 默认关闭，Web 与 worker 显式共享 `OPPORTUNITY_DB_PATH`。真实浏览器 QA 已覆盖 1440、1180、375px 视口、0 console error、0 request failure、详情 Drawer Escape 关闭和焦点恢复。
- 已补全：页面包含全部/突发催化/我的自选筛选、明确禁用的趋势入口、Direction/机会强度/Market Confirmation/Entry State 四维卡片、加入自选/快速查看/全面分析三动作、真实 CLOSED 历史、Shadow 反馈与 outcome 统计，以及服务端可审计的能力覆盖声明。非 CURRENT 行情在服务端和前端双重强制 `Entry State = UNKNOWN`。
- 尚未开始：通知、第二事件族和云端部署。Phase 1 下一步是继续积累 10 个交易日 Shadow 可靠性证据与人工反馈，不自动进入 Phase 2。

## 1. 本阶段要证明什么

机会雷达在 Phase 1 只回答一个问题：

> SEC 披露了一项 Phase 2b / Phase 3 临床 topline 结果时，系统能否稳定地识别标的、提取关键事实、保存完整证据，并在不夸大实时性的前提下展示候选级市场反应？

本阶段不是收益预测项目，也不是买入推荐项目。成功标准依次是：

1. 不漏掉回放集中的范围内事件；
2. 不把模糊或负面结果错误晋级为正向候选；
3. 重跑、崩溃和断网恢复后不重复、不覆盖历史；
4. 每个判断都能回到 SEC 原文、时间戳和规则版本；
5. 最后才验证页面是否能让用户快速决定“要不要继续研究”。

## 2. 冻结范围

### 唯一事件族

- 美国上市生物医药公司；
- Phase 2b 或 Phase 3；
- topline / final clinical trial results；
- 只处理 SEC `8-K` / `6-K` 主文档及对应 `Exhibit 99.1`。

### 唯一发现来源

- SEC Latest Filings / EDGAR RSS 用于发现；
- SEC filing archive 用于读取 filing 和 Exhibit 99.1；
- SEC CIK → ticker 官方映射用于实体解析；
- SEC submissions API 用于对账与补抓。

SEC 官方说明 Latest Filings 及其 RSS 是接近实时获取 filing 的主要公开资源；自动访问必须提供可识别 User-Agent，并遵守不超过 10 requests/second 的公平访问限制。实现内部预算设为最多 2 requests/second，并优先使用条件请求与缓存。

- SEC Developer Resources: https://www.sec.gov/about/developer-resources
- SEC EDGAR APIs: https://www.sec.gov/search-filings/edgar-application-programming-interfaces
- SEC RSS: https://www.sec.gov/about/rss-feeds

ClinicalTrials.gov API 在工作日通常每日刷新一次，因此 Phase 1 不把它作为快速发现来源；未来最多作为事实补充与对账来源。

- ClinicalTrials.gov API: https://clinicaltrials.gov/data-api/api

### 明确不做

- 公司 IR、FDA、新闻社、论坛或社交媒体采集；
- Earnings、M&A、合同、资本募集等其他事件族；
- 全市场 Market-First Scanner；
- Trend Engine；
- LLM、TradingAgents 或外部付费 AI；
- Web Push、手机通知或浏览器通知；
- 买入建议、仓位或金额；
- 第二套 Watchlist；
- 云部署；
- “扫描 4,862 只股票”“实时发现”“快速布局”等能力文案。

## 3. 端到端数据流

```mermaid
flowchart LR
  A[SEC Latest Filings / RSS] --> B[Checkpoint Poller]
  B --> C{8-K / 6-K?}
  C -->|no| X[记录为范围外]
  C -->|yes| D[读取 filing / Exhibit 99.1]
  D --> E[accession + content hash 去重]
  E --> F[CIK → ticker]
  F --> G[临床关键词预筛]
  G --> H[确定性 facts extraction]
  H --> I[版本化 Clinical Rule]
  I --> J{Qualified?}
  J -->|no| K[保存抑制原因]
  J -->|yes| L[Shadow Opportunity]
  L --> M[仅拉候选股票 + SPY 行情]
  M --> N[Market / Extension State]
  N --> O[只读 Radar API]
  O --> P[机会列表 + 详情 Drawer]
```

昂贵步骤只发生在已经通过便宜过滤的记录上：先看 filing metadata，再下载文档，再解析事实，最后才拉候选行情。

## 4. 事实提取与规则

### Phase 1 只抽取

```text
phase: PHASE_2B | PHASE_3 | OTHER | UNCLEAR
resultType: TOPLINE | FINAL | OTHER | UNCLEAR
primaryEndpoint: MET | NOT_MET | MIXED | UNCLEAR
safety: NO_EXPLICIT_NEW_SIGNAL | EXPLICIT_CONCERN | UNCLEAR
productName: string | unknown
indication: string | unknown
trialId: string | unknown
evidenceSpans: source offset + excerpt + source URL
```

### 晋级条件

只有以下条件全部成立才产生正向 Shadow Opportunity：

```text
phase ∈ {PHASE_2B, PHASE_3}
AND resultType ∈ {TOPLINE, FINAL}
AND primaryEndpoint = MET
AND safety = NO_EXPLICIT_NEW_SIGNAL
AND source document verified
```

`UNCLEAR`、文本冲突、文档缺失、显式 safety concern、primary endpoint 未达标均 fail-closed。它们仍写入审计账本，但不进入机会列表。

首版使用确定性词典、规则和证据片段，不使用 LLM。所有规则都包含 `ruleVersion`、规则快照和 SHA-256。

## 5. 正交状态模型

不要用一个枚举同时表达来源真伪、市场反应和价格位置。

```mermaid
stateDiagram-v2
  [*] --> INGESTED
  INGESTED --> DUPLICATE
  INGESTED --> REJECTED
  INGESTED --> VERIFIED
  VERIFIED --> INCOMPLETE
  VERIFIED --> DISQUALIFIED
  VERIFIED --> QUALIFIED
  QUALIFIED --> ACTIVE
  ACTIVE --> CLOSED
```

ACTIVE Opportunity 另外维护：

- `marketState`: `PENDING_DATA | DELAYED | UNCONFIRMED | CONFIRMING | CONFIRMED | DIVERGING`
- `extensionState`: `UNKNOWN | NOT_EXTENDED | MOVING | EXTENDED | FADED`
- `closeReason`: `EXPIRED | INVALIDATED`

行情延迟或关键数据缺失时：

- `marketState` 最高只能是 `DELAYED`；
- `extensionState` 必须是 `UNKNOWN`；
- UI 不得显示 `EARLY`、`CONFIRMED` 或“适合买入”。

所有状态转换必须幂等、可重放、拒绝乱序市场数据，并追加记录触发原因与规则版本。

## 6. 最小数据模型

只增加六张表，采用 additive migration，不修改现有信号、自选、个性化或 Wheel 表。

1. `catalyst_ingestion_runs`
   - poll/checkpoint、水位、started/completed、状态、抓取/失败数量、错误摘要。
2. `catalyst_source_items`
   - accession 唯一键、CIK、ticker、form、acceptedAt、observedAt、URL、content hash、fetch 状态。
3. `catalyst_events`
   - source item、固定 event type、facts JSON、extraction status、direction、materiality、rule version、snapshot hash。
4. `opportunities`
   - event、ticker、lifecycle、market/extension state、reference price/time、opened/updated/expiresAt。
5. `opportunity_state_changes`
   - append-only 状态快照、触发原因、marketDataAt、recordedAt、规则版本。
6. `opportunity_outcomes`
   - `1H / CLOSE / 1D / 5D`、return、SPY-adjusted return、resolution status 和 method version。

不保存无限原始 HTML。只保存必要正文、证据片段、内容 hash 和官方 URL；本地原文缓存设置大小及保留期限。

## 7. 三个可独立验收的交付切片

### Slice A：可回放事件管线，不做页面

交付：

- SEC provider adapter；
- 可识别 User-Agent、域名 allowlist、请求超时、响应大小上限、2 req/s 内部限流；
- Latest Filings checkpoint 与 crash-safe 补抓；
- accession/content hash 去重；
- CIK/ticker 映射；
- 临床预筛、facts extractor、版本化 materiality rule；
- SQLite migration/repository；
- CLI 历史 replay 与报告；
- 至少 30–50 个历史 filing 的回放清单。

当前已有 `fixtures/opportunity-radar/clinical-replay-acceptance.synthetic.json` 作为 40 条本地合成验收集，用于锁定 fail-closed、去重和幂等行为；它不替代真实历史 filing corpus。官方 excerpt corpus 分为三份清单：`clinical-replay-sec-official.seed.json`、`clinical-replay-sec-official-expansion.json`、`clinical-replay-sec-official-expansion-2.json`，合计 30 条，均含 SEC Archives URL、CIK、accession、事件日、ticker/issuer、短证据片段和 expected 标签。

退出条件：管线正确性和恢复性全部通过，才进入 Slice B。

### Slice B：候选级行情与状态

交付：

- 只拉候选股票与 SPY 的 5 分钟行情；
- 事件前最后一个可用 bar 作为 reference price；
- 处理盘前、盘后、缺 bar 和延迟数据；
- 相对 SPY 的事件后市场反应；
- market/extension 状态转换；
- `1H / CLOSE / 1D / 5D` outcome placeholder 与后续解析；
- CLI Shadow 报告。

当前已落地的本地实现：

- `server/opportunity/market.ts`：只使用 regular-session 且不晚于 `now` 的 5 分钟 bar；盘前取上一交易日最后 bar；相对 SPY 的 `CONFIRMING / CONFIRMED / DIVERGING` 规则和 `DELAYED + UNKNOWN` 门禁均版本化为 `opportunity-market-v1`。
- `server/opportunity/market-worker.ts`：只查询已晋级候选和 SPY，写入 reference price、ACTIVE/market/extension 状态和四个 pending outcome；transition key、snapshot hash 和重复运行均可审计。历史 SIP 查询尾端固定留出 15 分钟加 1 秒，兼容免费 Basic 的延迟权限，不把 403 伪装成实时数据。
- `server/opportunity/outcomes.ts`：只在目标时点、regular-session bar 完整且候选/SPY 都可见时解析 `1H / CLOSE / 1D / 5D`，不回填未来数据。
- `npm run opportunity:market -- --db=...`：本地一次性 Shadow 行情循环；Alpaca 凭证缺失或行情不可用时显式 degraded，不伪装实时确认。

真实延迟行情 soak 与 Slice B 完整退出验收已完成：默认 `TGTX` 样本通过 SEC 官方 CIK 映射和 Alpaca 完整历史 SIP，四个 outcome 全部解析；同进程第二轮和跨进程复跑均零新增。

不实现 peer/sector confirmation、spread、halt、Level 2 或全市场扫描。

退出条件：不存在未来数据泄漏；延迟行情无法晋级实时确认；重放结果确定且幂等。

### Slice C：只读机会页面

交付：

- 独立 `radar` workspace，像 Wheel 一样不受 Dashboard readiness 阻塞；
- Header 新入口；
- Shadow Mode、来源范围、SEC 最近扫描时间、行情延迟状态；
- 活跃机会列表；
- 详情 Drawer；
- 加入现有 Watchlist；
- 已加入后打开现有“部分分析”；
- loading、empty、stale、error、degraded 状态；
- 用户反馈：`USEFUL | NOISY | MISLEADING`，用于 Shadow 评审，不影响规则。

首版不通知。没有机会时展示可信空状态，不列出“某股票暂无机会”。

## 8. 最小 API

```text
GET  /api/opportunities/status
GET  /api/opportunities?lifecycle=ACTIVE&marketState=&limit=&cursor=
GET  /api/opportunities/:id
POST /api/opportunities/:id/feedback
```

加入自选继续复用：

```text
POST /api/watchlists/default/items
```

所有查询参数和写请求使用严格校验；错误返回现有 API envelope；不会增加第二套收藏或自选模型。

## 9. 最小页面内容

页面顶部：

```text
Shadow Mode · 仅扫描 SEC 8-K/6-K 临床 topline 披露
SEC 最近成功扫描：11:38:12 ET · 行情约延迟 15 分钟
```

机会卡只显示：

- ticker / issuer；
- SEC accepted time 与本机 discovered time；
- Phase、primary endpoint、safety；
- 事件方向与重大性；
- reference/current price 及其数据时间；
- marketState 与 extensionState；
- 最大不确定性；
- `[查看详情] [加入自选]`。

Drawer 只显示事实、证据片段、规则为何触发、官方来源、市场反应、失效/过期条件与全部关键时点。无新闻列表、AI 分数、深度图表或仓位建议。

## 10. TDD 实施顺序

每个切片都严格执行 RED → GREEN → REFACTOR。

1. SEC fixture parser：合法、缺字段、异常 HTML、超大响应、非 allowlist URL。
2. accession/content hash 去重与 checkpoint：重复轮询、崩溃重启、事务成功后才推进游标。
3. facts extractor：正面、失败、模糊、安全警告；模糊必须 fail-closed。
4. materiality decision table、rule snapshot 与 hash。
5. additive migration、append-only repository 与幂等约束。
6. Worker integration：fake SEC、timeout、backoff、部分失败、重启恢复。
7. reference price：盘前、盘后、缺 bar、严格禁止未来数据。
8. market/extension 转换：合法、非法、重复、乱序和过期输入。
9. API contract：分页、严格查询、未知 id、provider degraded。
10. React hook/component：loading、empty、stale、error、Shadow 标签、无障碍 Drawer。
11. E2E：Dashboard 失败仍能打开 Radar；查看来源；加入自选；自选满时正确失败。
12. Replay 报告、完整测试、构建与至少 80% 覆盖率。

## 11. 现有模块复用

- `server/providers/http.ts`：统一超时与错误归一化模式；
- `AlpacaProvider.getBars`：候选级延迟行情；
- `normalizeMarketSymbol`：ticker 规范化；
- 现有 Watchlist service/API：唯一自选；
- SQLite additive migration、repository、append-only outcome 模式；
- Shadow scheduler 的 lease、heartbeat、single-flight 和恢复思想；
- 数据质量、freshness、rule version、snapshot hash 模式；
- API 同源、Content-Type、请求大小与严格字段校验；
- Wheel 的独立 workspace readiness；
- 现有无障碍 Dialog/Drawer 与视觉语言。

不要直接复用只针对 SPY/QQQ/SMH 的 Shadow collector，也不要把 Opportunity Worker 的生命周期绑定到 Vite Web。

## 12. 本地常驻运行

Phase 1 新增独立命令：

```text
npm run opportunity:worker
npm run opportunity:replay -- --manifest=...
npm run opportunity:market -- --db=data/signals.sqlite
npm run opportunity:soak
```

开发环境可以由 `npm run dev` 额外拉起 worker，但生产式本地运行由 macOS `launchd` 单独守护：

- UI/浏览器关闭不影响采集；
- worker heartbeat、最近成功扫描时间、连续失败次数和 checkpoint 可见；
- 网络恢复或进程重启后补抓；
- 先完成一个交易日手动 soak，再安装 launchd 配置；
- 不直接暴露公网端口；
- 每日备份 SQLite，监控数据库和原文缓存大小。

## 13. 验收门槛

### 管线正确性

- 固定 replay 集至少包含 30–50 个已知 filing；
- 范围内 filing ingestion 为 100%；
- 重跑、崩溃恢复后重复 opportunity 为 0；
- 模糊 endpoint 或明确 safety concern 被错误晋级为正向候选为 0；
- reference price 未来数据泄漏为 0；
- 每张卡都有 SEC URL、acceptedAt、observedAt、marketDataAt、规则版本和 evidence spans。

### 运行可靠性

- 连续运行 10 个交易日 Shadow；
- 健康周期内 `observedAt - acceptedAt` p95 不超过两次 poll 间隔；
- durable checkpoint 可在重启后补抓；
- Worker 失败不影响现有工作区；
- 缺失、过期或冲突行情不生成 `CONFIRMED`。

### 产品与质量

- 人工复核所有 qualified replay 样本，facts 与原文一致率达到 100%；
- 页面不出现“实时”“买入”“快速布局”等超出能力的文案；
- 所有单元、集成和 E2E 测试通过；
- 新增代码覆盖率至少 80%；
- 暂不以收益 precision 作为 Phase 1 通过门槛；收益只记录，不用于调参。

## 14. 安全与失败边界

- 只允许 `https://www.sec.gov` 与 `https://data.sec.gov`；
- 不接受来源文档中的任意跳转 URL，防止 SSRF；
- 不把 filing HTML 直接注入 React；服务端提取为纯文本并进行长度限制；
- `.env` 中要求 `SEC_USER_AGENT`，缺失时 worker fail-fast；
- provider 错误记录上下文但不记录密钥或敏感 header；
- 任何解析异常都 fail-closed，不生成机会；
- Opportunity Worker 是非关键旁路，不可阻塞现有 Dashboard/Wheel。

## 15. Feature Flag 与回滚

- `ENABLE_OPPORTUNITY_RADAR=false` 默认关闭；
- Header 入口、API 和 Worker 可分别关闭；
- migration 只新增表，不改写现有数据；
- 停止 Worker 后历史保持只读；
- 规则回退通过版本选择，不重算或覆盖旧事件；
- migration 前备份 SQLite；
- 若发生数据库争用，首先停 Worker；再决定是否迁移到独立 opportunity database。

## 16. 批准后的第一步

获批后只实施 Slice A，第一批提交顺序为：

1. domain contract + failing tests；
2. additive migration + repository tests；
3. SEC fixture adapter + security tests；
4. dedupe/checkpoint worker tests；
5. deterministic clinical facts/rule tests；
6. replay CLI + 30–50 filing manifest；
7. 完整 review、security review、测试和构建。

Slice A 验收通过后，再单独确认是否进入 Slice B。
