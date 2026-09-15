# 机会雷达 Master Roadmap

> 文档角色：机会雷达长期方向的单一事实来源（Single Source of Truth）  
> 状态：Phase 1（SEC 临床）已按自身停止条件关闭（2026-09-11）；Phase 5 Price-Only Trend 已完成 913-session 描述性验证但择时超额≈0，日更已停、代码保留为验证流程模板；当前在建为 `rank-v1` 横截面排名器与承诺账本  
> 更新规则：阶段开始、阶段结束、范围变化或关键假设被证伪时更新  
> 当前执行子计划：无活跃 Phase。在建能力为 `rank-v1` 机械筛选器 + 承诺账本（见 CLAUDE.md「命令」节）
> 已关闭：[Phase 1 Feasibility Decision](./opportunity-radar-phase-1-feasibility-decision.md)

## 1. 为什么需要这份总路线图

每个 Phase 的实施计划负责回答“当前这一步怎么做”；本文件负责确保完成当前阶段以后仍然知道：

- 机会雷达最终要解决什么问题；
- 后续阶段为什么存在；
- 每个阶段必须证明什么才能继续；
- 哪些能力属于机会雷达，哪些必须交给其他工作区；
- 什么情况下应该暂停、缩小或放弃某条路线；
- 云端、AI、实时行情等技术选择何时才值得引入。

以后新的想法不得直接插入当前 Phase。它们必须先放入本文件的 Future Parking Lot，再判断属于哪个长期结果。

## 2. 产品北极星

> 本节于 2026-09-15 由用户重写。下面的「正式产品定义」是原文，优先于本文件其余部分
> 任何与之冲突的旧表述。

### 正式产品定义

> 机会雷达是市场信号雷达中的主动机会发现与持有管理系统。它持续扫描股票市场，从事件
> 催化、基本面变化、产业趋势、周期拐点、价格行为等多个维度寻找具有显著上涨潜力的候选
> 机会，区分近期交易机会与长期结构性机会，对候选进行验证和排序，并将少数高质量机会
> 推送给用户进行模拟建仓。建仓后，系统持续跟踪原始投资逻辑是否强化、维持或失效，
> 帮助用户在真正的大行情中既能尽早参与，也能避免因短期波动过早退出。

一句话：**「帮我找到现在最值得买的股票，并帮助我把真正的大机会拿住。」**

### 它解决的上游问题

> 我现在手里有一笔钱，但不知道买什么。市场上这么多股票，当前最值得我关注、研究和
> 模拟建仓的是哪几个？

不是「这只股票现在怎么样」——那是全面分析的职责。

### 两条线

| | 时间尺度 | 寻找什么 |
|---|---|---|
| **近期机会** | 几天到几个月 | 重大临床结果、财报拐点、行业周期反转、供需改善、事件催化、错杀修复、趋势启动 |
| **长期大机会** | 1–3 年 | 产业趋势、公司竞争力与盈利能力的结构性变化，且市场可能还没有完全定价 |

近期机会的目标是**在行情充分展开之前**发现，而不是等股票已经暴涨后才提示「异动」。
长期大机会的核心不是预测明天涨不涨。

### 完整生命周期

发现只完成一半。系统要覆盖：

```
扫描市场 → 发现候选 → 验证机会 → 排序 → 推荐 → 加入模拟盘
        → 持续跟踪 → 加仓/继续持有 → 逻辑失效时退出
```

推送一条机会后，理想的下一步不是继续看几十页研究报告，而是「这条值得我进一步下注，
加入模拟盘」。之后系统持续回答「当初买它的理由还成立吗」：逻辑强化就帮用户拿住；
只是正常回撤，不因短期波动把用户吓出去；核心逻辑真的破坏，才明确降级或退出。

### 宁缺毋滥

机会雷达不是新闻页，不是普通 Screener，更不是每天机械推荐十只股票。只推真正值得占用
用户资金和注意力的机会。**有时候最正确的结果是「今天没有足够好的新机会，继续保留现金」。**

### 措辞边界（实现约定）

页面用语停在「值得研究」，不写「值得投入资金」。后者是系统当前没有证据支撑的认证，
把它印在界面上等于替用户承担一个它承担不了的判断。

### 对账（2026-09-15，随提交 1d8b1e4 更新）

| 定义里的能力 | 现状 |
|---|---|
| 持续扫描整个市场 | **已建成**：5,370 → 1,266 → 209，每日落库，机械生成候选池 |
| 尽可能提前发现 | **建错了**：`12-1 动量`按定义计的是一年前起算的涨幅，结构上是回头看。探针实测：换成「现在在动」的口径后，同池内两张榜只重叠 11/25，且 SNDK 与 AXTI 都不在新榜上 |
| 近期机会（六个维度） | **未开始**：临床结果 / 财报拐点 / 行业周期 / 供需 / 事件催化 / 错杀修复 六项里，只有「趋势启动」接通（就是当前的价格因子） |
| 长期大机会 | **无 detector 路径**。判断产业趋势、竞争力与「市场是否已定价」不是计算。这条线的可行形态是记账与纪律（长期协议 + 季度论点复核），**那部分已建成** |
| 验证机会 | **记账已建成，结论未到**：v26 前向账本，全部可评分标的 × 4 个区间。当前 2,784 条待结算、0 条已结算、独立周期 0 |
| 排序 | **有，但排的东西不对**：排「过去一年涨得多」而非「现在在动」 |
| 推荐 | **已建成**：名单 + 新入榜 / 排名上升 / 季度仍在涨 三个切法 |
| 加入模拟盘 | **已建成**：承诺账本，冻结论点、失效条件、出场规则，写入即不可改 |
| 持续跟踪原始逻辑 | **已建成**：每日出场检查 + 到期复核 + append-only 事件流；检查跑不成时明说「没被守着」 |
| **加仓** | **未做**：`radar_commitment_events.kind` 只有 REVIEW / EXIT_RULE_TRIGGERED / CLOSED，没有加仓事件 |
| **逻辑强化** | **未做**：`thesis_state` 只有 HOLDS / WEAKENED / BROKEN，分不出「强化」与「维持」。而定义里「逻辑继续强化就帮用户拿住」正需要这个区分 |
| 逻辑失效时退出 | **已建成**：CLOSED 事件，不可重复平仓 |
| 宁缺毋滥 | **未做**：页面每天固定 25 条，且基本是同一批。定义要求「今天可以是零条」 |
| 措辞停在「值得研究」 | **已建成**：页面底部明写，并有测试固化 |
| 职责分工 | 一致：雷达「买谁」、全面分析「为什么」、个性化「买多少」 |

**结论：持有管理这一半基本建成，但缺「加仓」与「强化」两个生命周期节点；发现这一半
用一个回头看的价格因子答了一个向前看的问题，而五个发现维度里只有价格接通。**

### 剩余工作，按成本分档

| 档 | 项 | 成本 |
|---|---|---|
| **A 免费** | 宁缺毋滥（默认只显示变化，0 条时明说） | 半天 |
| | 加仓事件（`ADD_POSITION`） | 半天 |
| | `thesis_state` 增加 STRENGTHENED | 半天 |
| **B 换因子** | `move-v1`：量比 + 20 日涨幅 + 距年高 + 波动扩张。走同样流程（独立 ruleVersion / 账本 / 成绩单 / 停止条件），并行落库一周再换默认视图 | 2–3 天 |
| **C 买数据** | 分析师预期修正（财报拐点）约 $50–100/月 | 钱 + 1 周接入 |
| | 行业价格/库存/供需 | 待调研 |
| | 事件源（SEC 临床已按停止条件关闭） | 待重新选题 |
| | 估值锚（错杀修复；估值分位现为纯展示项） | 1 周 |
| **D 只能等** | 独立周期达到 20（20D 区间） | 约 2027 年中 |

**A 档不依赖任何未验证的东西，B 档之前应先跑完并行对比，C 档应等 B 档出实物再决定花钱。**

### 从这里往前，瓶颈是数据而不是算法

| 维度 | 缺什么 |
|---|---|
| 财报拐点 | 分析师预期修正——付费数据 |
| 行业周期 / 供需改善 | 行业价格、库存、产能——Phase 5 的 sector-fact template 从未开始 |
| 事件催化 | 事件源——SEC 临床已按停止条件关闭（2,965 份产出 0 条） |
| 错杀修复 / 未完全定价 | 估值锚 + 质量基线——估值分位目前是纯展示项，不进任何门禁 |

### 长期产品护栏

- 进入通知阶段后，高优先级提醒默认不超过 3 条/日，允许为 0；
- 同一事件、同一状态转换的重复提醒为 0；
- 缺失、过期或冲突数据不得产生新确认；
- “来源已验证”不得表达成“上涨结果已验证”；
- 机会雷达不得输出金额、仓位、自动交易或确定收益。


## 3. 五个工作区永远不变的职责边界

| 工作区 | 唯一职责 | 禁止侵入 |
|---|---|---|
| 快速看板 | 已关注标的现在是什么状态 | 不主动发现陌生标的 |
| 机会雷达 | 新发生了什么，哪些值得立即研究，市场已反应到哪一步 | 不给金额，不替代完整分析 |
| 全面分析 | 深入验证一个已经选中的标的 | 不承担全市场主动扫描 |
| 个性化决策 | 结合资金、仓位和风险约束决定投入规模 | 不判断事件真伪，不发现机会 |
| Wheel 工具 | 记录、计算和管理 Wheel 生命周期 | 不自动寻找 Wheel 标的 |

### 跨工作区契约

```mermaid
flowchart LR
  R[机会雷达：发现与分诊] -->|加入唯一 Watchlist| Q[快速看板：持续关注]
  R -->|打开现有能力| A[全面分析：深入验证]
  A -->|分析能力与规则达到门槛| P[个性化决策：资金与仓位]
  W[Wheel 工具] -. 独立账本，不接收自动推荐 .- R
```

机会雷达永远不能直接跨过全面分析，向用户输出投入金额或交易执行建议。

## 4. 不随阶段改变的系统原则

1. **真实变化优先**：先发现真实发生的事件或市场异常，再判断意义；不让 AI 寻找理由推荐股票。
2. **来源验证是门禁**：`SOURCE_VERIFIED` 与结果方向、市场确认、规则验证分开。
3. **事实与判断分层**：AI 或解析器可以提取事实；方向、重大性、状态与失效尽量由版本化规则决定。
4. **事件与市场双向发现**：长期目标是 Event-First 与 Market-First 互相补漏，但不是一期同时实现。
5. **延迟不可伪装**：延迟、代理、缺失、冲突数据必须显式显示，并限制可进入的状态。
6. **历史不可覆盖**：候选、状态变化、规则版本、提醒和结果使用 append-only 或版本化记录。
7. **先 Shadow 后提醒**：没有足够样本和人工复核前，不主动打扰用户。
8. **模板独立验证**：Clinical、Earnings、M&A、Trend 等不能共享一个万能评分器。
9. **昂贵计算位于漏斗末端**：LLM/TradingAgents 只处理少量已经被筛出的高价值候选。
10. **本地优先不是能力承诺**：本地电脑解决运行位置，不自动解决数据授权、来源延迟和远程送达。

## 5. 总体能力架构

```mermaid
flowchart TD
  S[公开事件源] --> I[Ingestion / Timestamp / Dedupe]
  I --> C[Entity Mapping / Event Cluster]
  C --> T[事件模板与事实提取]
  T --> M[Materiality / Direction]

  X[Market Scanner] --> Y[Market Anomaly]
  Y --> Z[Cause Search]

  M --> F[Opportunity Fusion]
  Z --> F
  F --> MC[Market Confirmation]
  MC --> ES[Extension / Entry State]
  ES --> RK[Ranking / Suppression]
  RK --> UI[Opportunity Radar]
  UI --> DA[全面分析]
  DA --> PD[个性化决策]

  RK --> AL[Alert Delivery]
  RK --> EV[Forward Outcomes / Missed-event Audit]
```

不是每个 Phase 都实现整张图。后续阶段只能增加能力，不能破坏前面已经建立的可追溯性和 fail-closed 边界。

## 6. 阶段总览

| 阶段 | 用户结果 | 主要能力 | 状态 |
|---|---|---|---|
| Phase 0 | 明确机会雷达为何存在，以及它与其他工作区的边界 | 北极星、指标、架构原则、阶段治理 | 已完成 |
| Phase 1 | 用户可以信任一个临床催化候选是真实、可追溯的 | SEC Clinical Shadow Pipeline、候选行情、只读页面 | **STOPPED（2026-09-11）**：2,965 份 filing 产出 0 条候选，`exhibit_url` 全 NULL，实盘路径从未解析 Exhibit 99.1。见 [feasibility decision](./opportunity-radar-phase-1-feasibility-decision.md) |
| Phase 2 | 用户能在仍有研究价值时收到少量低噪声临床催化提醒 | 同事件族来源补强、提醒状态机、本机通知 | 未开始 |
| Phase 3 | 用户能发现多种重大公司级突发变化，而不降低可信度 | 模板逐个扩展、多源事件聚类、跨模板排序 | 未开始 |
| Phase 4 | 即使事件源漏报或延迟，系统也能从异常行情反查原因 | 限定 universe Market-First Scanner、Fusion | 未开始/受实时数据依赖阻塞 |
| Phase 5 | 用户能看到持续数日到数周的结构性机会，而不只看到突发事件 | Trend Engine、行业模板、趋势生命周期 | Price-Only feasibility slice 已实现；行业事实模板与正式 Shadow 验证未开始 |
| Phase 6 | 用户能把少量最佳候选无缝送入深度分析，并在需要时远程收到提醒 | TradingAgents 审查、工作区联动、可选远程交付 | 未开始 |

阶段以证据门槛推进，不以日历日期强行推进。只有当前阶段达到退出条件，下一阶段才进入 Active。

---

## 7. Phase 0 — 战略与边界锁定

### Outcome Statement

> Enable the local investor to understand exactly what Opportunity Radar discovers and what it refuses to decide, so that future implementation does not duplicate or weaken the existing workspaces.

### 已完成结果

- 定义五个工作区；
- 锁定“主动发现与分诊”的唯一职责；
- 明确 Time to Useful Attention、Detection Coverage 和 False-alert Burden；
- 确立 Event-First + Market-First 的终局架构；
- 确立本地优先、Shadow 优先和前向验证原则；
- 明确云端不是 Phase 1 前提。

### 完成状态

`COMPLETE`。以后只能通过正式 roadmap decision 修改北极星或职责边界。

---

## 8. Phase 1 — 建立可信的单模板 Shadow Radar

### Outcome Statement

> Enable the user to verify that a Phase 2b/3 clinical topline candidate is real, correctly interpreted, and fully traceable, so that Opportunity Radar earns trust before it sends any alert.

### 用户问题

“系统展示的这条临床催化到底是不是真的？原文是什么？规则为什么触发？市场数据是否足够新？”

### 范围

- 唯一事件族：Phase 2b / Phase 3 clinical topline；
- 唯一发现来源：SEC `8-K/6-K + Exhibit 99.1`；
- 确定性 facts extraction 与 fail-closed rules；
- append-only Shadow ledger；
- 候选级股票/SPY 行情，不扫描全市场；
- 只读机会页面；
- 本地独立 Worker，不发送通知。

### 子切片

1. Slice A：可回放事件管线；
2. Slice B：候选级行情与状态；
3. Slice C：只读机会页面。

详细计划见：[Phase 1 实施计划](./opportunity-radar-phase-1.plan.md)。

### 进入条件

- Phase 0 边界已锁定；
- SEC 自动访问规则和 User-Agent 配置明确；
- Phase 1 范围得到批准。

### 退出条件

- 固定 replay 集至少 30–50 个 filing；
- 范围内 ingestion 100%；
- 重跑和恢复后的重复 opportunity 为 0；
- 模糊 endpoint 或明确 safety concern 错误晋级为 0；
- reference price 未来数据泄漏为 0；
- 连续运行 10 个交易日 Shadow；
- 每条候选都具有来源、关键时钟、证据片段、数据质量和规则版本；
- 页面文案不暗示实时、买入或确定收益。

### 停止/缩小条件

- SEC filing 对目标事件覆盖率明显不足；
- 确定性解析无法达到人工复核要求；
- 本地 worker 无法在可接受维护成本下稳定恢复。

发生上述情况时，不自动引入 LLM 或更多来源。先形成 Phase 1 feasibility decision，再决定修订、降级为人工候选收件箱或停止该模板。

---

## 9. Phase 2 — 从可信记录升级为及时、低噪声提醒

### Outcome Statement

> Enable the user to notice verified clinical catalysts while they still deserve immediate research, so that the system reduces manual monitoring without creating alert fatigue.

### 用户问题

“系统已经能可靠识别事件，但能不能在我还来得及研究时主动告诉我？”

### 计划范围

- 保持 Clinical 作为唯一事件族；
- 在 SEC 之外增加少量、明确 allowlist 的 issuer IR 官方源，用于同事件族延迟补强；
- 多来源 fingerprint 与同事件合并；
- 首次发现、来源升级、市场确认升级和过度延伸的状态通知；
- macOS 本机原生通知；
- 每日上限、去重、冷却、静默时段和通知 outbox；
- 用户反馈：有用、噪声、误导；
- missed-event daily audit。

### 进入条件

- Phase 1 全部退出条件通过；
- 至少 20 个有效 Shadow 候选完成人工复核；
- false-positive 原因已分类；
- 本地 worker 重启和补抓稳定。

### 退出条件

- 最高级通知 100% 有官方来源；
- 重启、重复抓取和状态升级不会重复推送；
- 提醒上限与抑制机制有效；
- 用户认为“值得点开”的高等级通知达到预先批准的门槛；
- Source → received → assessed → delivered 各段延迟可独立测量；
- 连续运行期间没有因 stale/missing 数据产生错误确认。

### 明确不做

- 第二种事件模板；
- 手机/远程通知；
- 全市场市场异动；
- TradingAgents；
- 云端迁移。

### 停止/缩小条件

- 引入 IR 源后维护成本高于带来的覆盖提升；
- 即使严格限流仍产生不可接受的提醒负担；
- 大多数事件在系统识别时已经失去研究价值。

---

## 10. Phase 3 — 扩展公司级 Catalyst Coverage

### Outcome Statement

> Enable the user to discover several high-impact corporate event types through template-specific evidence, so that broader coverage does not sacrifice the trust earned in Clinical Radar.

### 用户问题

“除了临床结果，还有哪些重大公司变化值得马上研究？”

### 模板增加顺序

每个模板是一个独立子阶段，必须单独达到 Shadow 门槛后才能进入正式排序：

1. Earnings / Guidance；
2. FDA / Regulatory；
3. M&A；
4. Capital Raise；
5. Product / Contract；
6. Legal / Management，仅在数据与规则可验证时进入。

### 每个模板必须单独定义

- facts schema；
- 正面、负面、混合与不确定条件；
- materiality rule；
- 数据质量门禁；
- 失效条件；
- 事件特定 outcome horizon；
- Shadow 样本门槛；
- 误报与漏报基准。

### 进入条件

- Phase 2 的低噪声提醒已稳定；
- 事件聚类、规则版本和提醒抑制可支持第二模板；
- 选定新模板具有正式来源和足够回放样本。

### 退出条件

- 至少三个事件模板达到各自 Shadow 门槛；
- 跨模板排序不依赖不可解释单一 AI Score；
- 同一事件的多来源、修订和重复披露被正确合并；
- 每个模板的 precision、coverage 和 latency 独立展示；
- 新模板没有提高 Clinical 模板的误报率或破坏其规则。

### 明确不做

- 万能 `analyzeStockNews()`；
- 把不同模板放入同一套未经校准的百分制；
- Market-First 扫描；
- Trend Engine。

---

## 11. Phase 4 — 用 Market-First 补足来源盲区

### Outcome Statement

> Enable the system to surface unexplained, material market moves even when supported event feeds miss or lag the cause, so that discovery coverage is not determined by a single information provider.

### 用户问题

“如果新闻源漏了，但股票已经出现异常，系统能不能先提醒我有事情发生，并继续找原因？”

### 外部前置依赖

本阶段只有在以下条件满足后才能开始：

- 获得合法、低延迟、可覆盖限定 universe 的行情能力；
- provider entitlement、rate limit、数据许可和成本已明确；
- 当前 15 分钟延迟路径不能被用来声称实时 Market-First；
- 本地存储和网络容量完成一个交易日压力验证。

如果没有预算或可行数据源，本 Phase 保持 `BLOCKED_BY_DATA`，不会阻塞前面 Catalyst Radar 的持续使用。

### 计划范围

- 从 100–300 个高流动性标的开始，而不是全部美股；
- 价格、成交量、RVOL、gap、相对 SPY/sector 的异常检测；
- `UNEXPLAINED_MARKET_ANOMALY` 候选；
- 反向查询已支持事件源；
- Event-First 与 Market-First 聚合；
- 原因未找到时明确显示“异动未解释”，不伪造故事；
- 通过回放与每日 top-mover postmortem 衡量 missed-event coverage。

### 进入条件

- Phase 3 至少三个模板稳定；
- 实时数据 feasibility 通过；
- anomaly detection 基准、universe 和存储预算获批。

### 退出条件

- 限定 universe 的异常抓取具有明确 coverage；
- 未解释异常不会被展示为已验证机会；
- Fusion 能正确合并事件和行情时间线；
- false-anomaly burden 低于预先批准门槛；
- 行情中断、halt、缺 bar 和乱序数据全部 fail-closed。

### 明确不做

- 直接扩到 4,862 个标的；
- Level 2、高频交易或毫秒延迟；
- 把异动本身解释成买入理由。

---

## 12. Phase 5 — 从突发事件扩展到结构性 Trend Radar

### 当前拆分状态（2026-08-21）

为避免把尚未取得的行业供需、库存和盈利预期数据伪装成结构性事实，Phase 5 被拆为两个独立门槛：

1. `Price-Only Trend Feasibility Slice`：已实现。固定 20 个半导体候选，加 `SPY`/`SMH` 基准；每日收盘后本地运行；以结构、相对强度、成交量、同业广度 A–D 证据驱动独立 Trend 状态机；使用独立 v18 append-only ledger、只读 API、页面筛选/详情/历史和隔离回放工具。2026-08-25 又完成 913 个 SPY session 的 v19 隔离描述性验证账本、5D/20D/60D outcomes 和两条 naive baseline 报告；状态仅为 `READY_FOR_REVIEW`，不等于统计或实盘验证。
2. `Sector-Fact Trend Template`：未开始。行业价格、库存、供需、盈利预期修正等正式来源仍未接入，因此当前卡片永久标注“仅基于价格与成交量”，不得表述成已验证的行业基本面趋势。

当前 slice 是 Shadow/研究能力，不发通知、不排名、不生成交易金额，也不代表 Phase 5 的正式退出条件已满足。

### Outcome Statement

> Enable the user to recognize multi-day and multi-week structural opportunities through sector-specific evidence, so that Opportunity Radar captures durable repricing processes as well as sudden catalysts.

### 用户问题

“除了刚发生的公告，哪些行业或公司正在形成持续数周的结构性机会？”

### 第一模板建议

Semiconductor / Memory Trend，用于验证 SanDisk 类型机会。候选证据包括：

- 行业价格与库存；
- 供需变化；
- 盈利预期修正；
- 同行确认；
- 相对强度；
- 持续时间与失效条件。

### 关键原则

- Trend 与 Catalyst 使用不同状态机、时间尺度和 outcome horizon；
- Trend 不能伪装成突发提醒；
- 每个行业需要自己的事实 schema 与规则；
- UI 才在本阶段增加“突发催化 / 趋势机会”筛选。

### 进入条件

- Phase 4 Fusion 与市场状态基础稳定，或独立 Trend 数据 feasibility 明确通过；
- 有正式、稳定、合法的行业数据来源；
- 至少一个行业具有足够历史回放数据。

### 退出条件

- 首个行业模板完成独立 Shadow 验证；
- 趋势形成、延伸、衰减、失效可被重放；
- 与简单相对强度/均线基准完成比较；
- 用户能区分“重大事件仍成立”与“现在价格位置已恶化”；
- 不使用事后选择的行业或参数证明成功。

### 明确不做

- 一个模板覆盖所有行业；
- 用新闻情绪代替供需和盈利证据；
- 在样本不足时展示稳定胜率。

---

## 13. Phase 6 — 深度审查、工作区闭环与可选远程交付

### Outcome Statement

> Enable the user to send only the highest-value opportunities into deep analysis and receive them through the channel actually needed, so that expensive reasoning and infrastructure are reserved for proven value.

### 用户问题

“这个候选值得我投入更多研究时间吗？我不在电脑旁时是否真的需要收到它？”

### 计划范围

- 只有高等级候选才触发 TradingAgents 或其他深度审查；
- 深度分析不负责扫描，只审查已有候选；
- 机会详情与全面分析共享 symbol、event context 和 evidence bundle；
- 全面分析验证后，才允许进入个性化决策；
- 根据真实痛点决定是否增加手机/远程通知；
- 只有当本地 uptime 或远程送达成为实证问题时，才拆出公共 Cloud Watcher。

### 云端触发条件

满足以下任一条件并形成数据证据后，才评估云端：

- 用户经常不在本机旁，导致高价值候选无法及时送达；
- 本地断电、睡眠、更新或网络问题造成不可接受的范围内漏报；
- 多设备访问成为真实使用需求；
- 本地资源已无法在合理维护成本下完成已验证工作负载。

即使进入云端：

- 只迁移公开市场 watcher、候选计算与通知 delivery；
- 用户仓位、个性化数据和 Wheel ledger 默认保留本地；
- 不因部署方式改变产品职责边界。

### 进入条件

- 前序 Radar 已证明候选质量和用户价值；
- 深度分析有清晰的增量评价方法；
- 远程通知或云端需求来自真实失败记录，不来自假设。

### 退出条件

- 深度审查仅用于少量高价值候选；
- 与不使用深度审查的基准相比有可测增量；
- 工作区跳转保留来源、事件和规则上下文；
- 远程 delivery 有认证、限流、去重和可观测性；
- 云端故障不会破坏本地用户数据或 Wheel 账本。

---

## 14. 横跨所有阶段的基础设施轨道

这些不是独立产品 Phase，而是每个阶段必须持续维护的能力。

### A. 数据与来源

- provider adapters；
- source capability 与 entitlement；
- accepted/published/received/assessed/market/delivered 时钟；
- durable checkpoint、回补、限流和 provider health；
- 内容 hash、实体映射和来源修订。

### B. 规则与验证

- facts schema；
- rule version、snapshot hash；
- fail-closed data-quality gates；
- historical replay；
- forward outcomes；
- missed-event audit；
- 模板分层指标和基准。

### C. 本地运行可靠性

- 独立 worker；
- `launchd` 常驻；
- heartbeat、backoff、crash catch-up；
- SQLite 备份、完整性和容量监控；
- UI 与 worker 生命周期解耦。

### D. 用户体验与安全

- Shadow/validated 状态清晰；
- 来源、延迟、不确定性和失效条件可见；
- 原始 HTML 不直接进入前端；
- 外部 URL allowlist 和 SSRF 防护；
- 不使用暗示确定收益或交易执行的文案；
- 颜色以外提供文字状态。

## 15. 指标层级

### 运行指标

- poll success rate；
- checkpoint lag；
- provider error/rate-limit；
- worker heartbeat；
- queue age；
- database/cache size；
- duplicate suppression rate。

### 发现指标

- detection coverage；
- source-to-received latency；
- received-to-assessed latency；
- assessed-to-delivered latency；
- unsupported/suppressed reason distribution；
- missed-event postmortem count。

### 候选质量指标

- facts 与原文一致率；
- source verification rate；
- useful/noisy/misleading feedback；
- template-level precision 与置信区间；
- duplicate/contradictory candidate rate；
- false-alert burden。

### 市场结果指标

- event-to-alert move；
- next executable price；
- `1H / CLOSE / 1D / 3D / 5D / 20D`；
- MFE / MAE；
- SPY/sector-adjusted return；
- template、regime、market/extension state 分层。

结果指标用于验证规则，不用于承诺未来表现。样本不足时只展示记录，不展示稳定命中结论。

## 16. Roadmap 治理：防止 lost direction

### 文档层级

```text
Master Roadmap（本文件）
  ├── Phase 1 实施计划
  ├── Phase 2 实施计划（到阶段开始时才创建）
  ├── Phase 3 模板子计划（逐模板创建）
  └── Architecture Decision Records / 测试验收记录
```

### 强制维护规则

1. 同一时间只有一个 Product Phase 为 `ACTIVE`。
2. 开始阶段前，必须从本文件复制该阶段目标，并创建独立实施计划。
3. 实施计划可以调整输出，不能擅自改变本文件定义的用户结果和职责边界。
4. 每完成一个 Slice，在子计划记录实际结果；不直接把整个 Phase 标为完成。
5. Phase 完成时，把退出指标和证据链接回本文件。
6. 新想法先进入 Future Parking Lot，不直接加入当前开发。
7. 如果关键假设被证伪，允许暂停、缩小或取消后续 Phase；不能为了维护原路线而伪造成功。
8. 云端、LLM、更多数据源属于手段，必须由某个用户结果和已观察痛点触发。
9. 每次开始新会话或新代理工作前，先读取本文件和当前 Active Phase 计划。
10. 任何改变五工作区边界、北极星或阶段顺序的决定，都要在本文件的 Decision Log 记录原因。
11. 一个增量只增加一个主要未知量；新来源、新模板、新模型和新通知渠道不能同时引入。
12. 每次扩展严格执行 replay → Shadow → notification，不允许跳过中间门槛。
13. 每个来源、事件模板、Market-First、Trend 和通知渠道必须有独立 feature flag / kill switch。
14. 达到最小样本后，如果连续两个规则版本仍不能优于基准或满足噪声护栏，应停止扩大该能力。
15. 每月复盘 usefulness、漏报参考集、false-alert burden、数据成本与运行缺口；不能只展示成功案例。

### 阶段状态

- `NOT_STARTED`
- `PLANNED`
- `ACTIVE`
- `BLOCKED_BY_DATA`
- `VALIDATING`
- `COMPLETE`
- `STOPPED`

## 17. Future Parking Lot

这些想法保留，但在满足前置结果前不得进入开发：

- 财报电话会实时转录；
- 新闻社和社交媒体；
- 期权流、暗池、Level 2；
- 自动生成交易计划；
- 手机 App；
- 多用户账户；
- 自动下单；
- 全市场毫秒级扫描；
- 通用新闻情绪分数；
- 组合级机会排序；
- Wheel 自动选股。

其中“自动下单”和“Wheel 自动选股”当前不属于已批准产品方向，除非未来单独重做产品边界评审。

## 18. Decision Log

### 2026-08-20 — 建立总路线图

- 决定：采用 Phase 0–6 的 outcome-based roadmap；
- 原因：避免 Phase 1 完成后失去长期方向，或把未来能力提前塞入当前范围；
- 决定：所有阶段默认本地运行；云端仅由已验证的 uptime/remote-delivery 痛点触发；
- 决定：Phase 1 只做 SEC Clinical Catalyst；
- 决定：Market-First 必须等待低延迟行情 feasibility；
- 决定：Trend Engine 与 Catalyst Engine 独立验证。

### 2026-08-20 — 批准并开始 Phase 1 Slice A

- 决定：先实施可回放、可审计的 SEC 临床事件管线；不修改 Header、机会页面或通知；
- 已落地：确定性临床规则、SEC allowlist/限流/文档边界、v16 append-only ledger、checkpoint/replay/worker smoke path；
- 当时未解锁：真实 30–50 filing corpus、候选行情（Slice B）和页面（Slice C）；该 corpus gate 已在后续记录中通过。

### 2026-08-20 — Slice A 本地管线验收并进入 corpus gate

- 决定：Slice A 本地实现通过后，Phase 1 先进入真实 SEC filing corpus validation，不直接跳到行情或页面；
- 已验收：`npm test` 531/531，`npm run build` 与 `npx tsc --noEmit` 通过，clinical smoke replay 在本机 SQLite 上幂等通过；
- 修复：v16 迁移追加 early local draft repair，补齐本机旧表缺失的 `close_reason` 列；
- 未解锁：候选级行情（Slice B）、机会页面（Slice C）、通知和第二事件族。

### 2026-08-20 — 30 条官方 SEC excerpt corpus gate 通过

- 已验收：三份官方 SEC Archives excerpt replay 清单共 30 条，15 条晋级、15 条 fail-closed，人工 expected 标签偏差为 0；重放、失败保护和幂等通过；
- 规则收口：缺少明确 safety 证据时标记 `UNKNOWN` 并 fail-closed；补齐 `primary efficacy endpoint`、显著性结果和“无严重不良事件”措辞；
- 决定：解锁 Phase 1 Slice B，只实现候选股票 + SPY 的行情确认与状态，不做页面、通知或第二事件族。

### 2026-08-20 — Slice B 首个本地行情循环落地

- 已落地：候选/SPY 5 分钟 regular-session 投影、完整 bar watermark、reference price、延迟门禁、market/extension 状态、四个 outcome placeholder 与到期解析、append-only snapshot 和本地 CLI；历史 SIP 查询尾端固定早于当前时间 15 分钟以上，兼容免费 Basic 权限；
- 验收：相同序列修订会 fail-closed，旧候选按 `expires_at` 过滤，行情窗口有 30 天上限；当时全量 `npm test` 545/545，构建和 TypeScript 检查通过；
- 保持范围：仍不写页面、不发通知、不做 peer/sector 或全市场扫描；下一道门是接入可用 Alpaca 延迟行情后完成本地交易日 soak。

### 2026-08-20 — Alpaca Basic 延迟 SIP smoke 通过

- 已验证：`opportunity:market` 返回 `providerStatus.ok=true`、`updatedAt=18:15Z`，历史 SIP 查询尾端兼容免费 Basic 权限；重复运行仍保持幂等。
- 边界：当前本地数据库唯一机会来自 `clinical-replay-smoke.json` 的虚构 `ABCD`，Alpaca 不会返回该代码的 bar，因此 `missing=1` 是预期的 fail-closed，不代表 provider 失败。
- 下一步：换用真实 SEC 候选（或独立历史 real-ticker replay DB）完成 Slice B 行情 soak；仍不进入页面或通知。

### 2026-08-20 — SEC live worker 首轮抓取通过

- 已验证：独立 live DB 首轮完成 98 条 feed item、95 条去重 source 写入，worker 端到端 SEC 抓取和文档提取链路可用。
- 当前限制：手工 CIK→ticker 映射未覆盖本轮 filing，故没有 `QUALIFIED` 候选；下一步需扩大映射或改为自动读取 SEC 官方公司 ticker 映射，再等待真实临床 filing。

### 2026-08-20 — SEC worker 临时超时恢复修复

- 已修复：启动成功后的 SEC 请求超时不再产生未处理 rejection 或终止 Node 进程；worker 会报告本轮错误，并以最高 `8x pollInterval` 的有界指数退避继续轮询，成功后恢复正常间隔。
- 安全边界：错误观察回调自身抛错也不会重新击穿后台循环；`stop()` 会取消待执行 timer，并安全等待当前周期。
- 保留语义：启动首轮失败继续 fail-fast，使缺失配置、无效 SEC URL 等启动问题可见；当前全量验收为 `npm test` 548/548，构建和 TypeScript 检查通过。
- 下一步不变：补齐自动 CIK→ticker 映射，再进行真实 SEC 候选与 Slice B 行情 soak。

### 2026-08-20 — SEC 官方 CIK→ticker 自动映射接入

- 已落地：worker 启动时固定读取 SEC 官方 `company_tickers.json` 一次；映射响应有 HTTPS/host allowlist、禁止重定向、User-Agent、15 秒超时和 5 MiB 流式上限。
- 规则：CIK 规范为 10 位、ticker 规范为大写；一个 CIK 对应多个 ticker 时保持歧义并 fail-closed；`SEC_TICKER_MAP_JSON` 只作为明确 override。
- 缓存：只做进程内 Promise/结果复用，不新增本地持久缓存或数据库迁移；官方下载失败时 worker 降级运行并保留显式 override，未知 CIK 继续 fail-closed。
- 下一步：用新 worker 重启后继续观察真实 SEC filing，随后完成真实 ticker 的 Slice B 行情 soak。
- 验收：自动映射定向测试与既有 worker 测试 12/12 通过；全量 `npm test` 555/555，构建和 TypeScript 检查通过。

### 2026-08-20 — Slice B 真实 ticker 历史行情 soak 通过

- 样本：官方 SEC corpus `sec-tgtx-enhance-2026-pos`；CIK `1001316` 由 SEC 官方映射解析为 `TGTX`，不依赖 fixture ticker 直接放行。
- 行情：Alpaca 完整历史 SIP 成功，reference price 为 `39.74`（`2026-05-26T19:55:00Z`），provider watermark 为 `2026-06-05T20:10:00Z`；延迟行情保持 `DELAYED`，未伪装实时确认。
- 结果：`1H / CLOSE / 1D / 5D` 四个 outcome 全部 `RESOLVED`；第二次市场周期与跨进程复跑 activation/update/outcome 新增均为 0。
- 证据边界：该官方 excerpt corpus 的 `acceptedAt` 为日级归一化时间；本次 outcome 证明链路、延迟门禁与幂等，不代表精确 SEC accepted timestamp 下的收益测量。
- 隔离：专用 `data/opportunity-radar-soak.sqlite`；CLI 拒绝不含 `soak` 的 SQLite 文件名和符号链接，不触碰 live DB。
- 决定：Slice B 退出条件通过，解锁 Slice C 只读机会页面；10 个交易日 Shadow 可靠性观察继续作为 Phase 1 总体验收，不阻塞页面的 Shadow 实现。
- 验收：`npm test` 564/564、构建、TypeScript 检查通过；新增 soak 核心行覆盖率 90.96%、函数覆盖率 100%。

### 2026-08-21 — Slice C 本地只读页面通过

- 交付：feature flag 后的第五工作区、状态/ACTIVE 列表/详情 API、SEC 证据链、行情延迟与不确定性边界、Watchlist/部分分析联动和 append-only Shadow 反馈。
- 隔离：Radar 不依赖 Dashboard readiness；Web 与 worker 显式读取同一个 `OPPORTUNITY_DB_PATH`，关闭 flag 时入口与 API 均 fail-closed。
- 真实验收：使用隔离 soak DB 展示 `TGTX`，状态、列表和详情均返回 200；桌面与 375px 页面无水平溢出，Drawer 的 Escape、焦点归还和 SEC 官方链接通过浏览器检查；控制台错误和失败请求均为 0。
- 边界：仍为 Shadow、无通知、无交易建议、无第二事件族；Phase 2 未解锁。
- 决定：Slice C 本地实现完成，Phase 1 转入 10 个交易日可靠性观察与人工复核。

### 2026-08-21 — Slice C 页面信息架构补全

- 页面结构：增加全部/突发催化/我的自选筛选、明确禁用的趋势机会入口、四维机会表达、三个跨工作区动作、真实 CLOSED 历史、Shadow 复核统计和能力覆盖说明。
- 数据边界：未新增来源、Worker、通知、排名或示例机会；Trend、Market-first、IR/FDA/实时新闻继续显示为未接入。
- 安全门禁：非 CURRENT 行情在服务端与视图模型两层都强制 Entry State 无法确认；CLOSED 详情继续使用 SEC 官方 URL allowlist，查询保持严格枚举与 keyset pagination。
- 真实验收：隔离 soak DB 的 TGTX 在 1440/1180/375px 正确显示四维状态和三个动作；ACTIVE/CLOSED API、筛选、Drawer、键盘焦点与无横向溢出通过，控制台错误和失败请求均为 0。
- 决定：页面产品结构已完整，但这不代表 Phase 2 数据能力已上线；下一步仍是 Phase 1 可靠性观察。

### 2026-08-21 — 延期可靠性等待并实现 Price-Only Trend feasibility slice

- 用户决定：当前不等待 Phase 1 的 10 个交易日可靠性验收，先继续本地产品开发；该证据门槛仅延期，未被视为通过，Phase 2 通知仍未解锁。
- 已落地：固定 20 个半导体候选与 `SPY`/`SMH`、每日收盘后 one-shot、A–D 可解释价格证据、`FORMING/CONFIRMED/EXTENDED/FADED` 独立状态机、v18 独立账本、只读 Trend API、机会雷达筛选/卡片/详情/历史和真实本地数据库接入。
- 回放：77 个历史 session 首轮暴露并修复 `EXTENDED → CONFIRMED` 回退；修复后失败 session 全部补齐，第三次同输入回放为 77/77 幂等跳过；真实 2026-08-20 one-shot 完成并生成 NVDA `FORMING` 记录。
- 页面验收：1440、1180、375px 无横向溢出，Drawer Escape/焦点归还、控制台和失败请求检查通过；Header 在 Trend flag 开启时明确显示“SEC 临床 + 收盘后价格趋势”。
- 安全边界：仅价格/成交量 Shadow，不使用 AI 分数，不接行业事实、通知、云端或全市场扫描；60-session 前向验证、简单基线比较及 5D/20D/60D outcome 解析仍是后续证据工作，不得宣称胜率。
- 决定：这次只证明独立 Trend 工程闭环与数据 feasibility，不把原 Phase 5 标记为完成，也不绕过行业模板的正式进入/退出条件。

### 2026-08-25 — Price-Only Trend 长样本描述性验证完成

- 工程：每日 one-shot 与历史 replay 会精确解析 episode 开启后第 5/20/60 个 SPY session 的个股、SPY 和超额收益；旧的已完成 replay 也能在截止日幂等补齐 pending outcomes。
- 对照：冻结 `close > SMA20` 与 `20D 个股相对 SPY 收益 > 0` 两条 edge-triggered naive baseline；持续为真不重复开 episode，关闭后才能重开。
- 隔离：新增 v19 validation ledger；baseline run/episode/outcome/report 与产品 v18 完全分离，报告和证据 append-only，resolved outcome 不可覆盖；命令只接受隔离 `*trend-soak*.sqlite`。
- 真实回放：2023-01-03 至 2026-08-24 共 913/913 session 完成，失败 0；Trend 164 episodes、SMA20 1,087、RS20 912；报告 hash 为 `00bee30e9954c60e1c7bcf8d8995654824abce9c0ef26483b54cfcfad664113b`。
- 决定：达到冻结的 504-session 人工复核门槛，状态为 `READY_FOR_REVIEW`。结果仍受固定 cohort、survivorship bias、重叠 outcomes 和历史回放限制，不展示胜率、不通知、不排名、不调参，也不把 Phase 5 正式行业模板标记完成。

## 19. 当前唯一下一步

当前状态：

```text
Phase 0: COMPLETE
Phase 1: ENGINEERING_COMPLETE / VALIDATION_DEFERRED — 10 日可靠性门槛未通过，通知未解锁
Phase 2–4: NOT_STARTED
Phase 5: ACTIVE — Price-Only 工程与 913-session 描述性验证完成；正式行业事实模板与前向/统计验证未完成
Phase 6: NOT_STARTED
```

当前页面开发不再被等待样本阻塞；用户可继续让本地 `npm run dev` 与机会 Worker 运行，积累数据，但这不会自动把任何验证门槛标记为通过。

Price-Only Trend 的 outcomes、简单基线和长期样本报告已完成。下一项尚未批准的产品工作是评估正式行业事实来源与首个 `Sector-Fact Trend Template`，或继续积累真实前向样本；达到 Phase 1 总退出条件前仍不自动进入 Phase 2 通知，达到 Phase 5 正式退出条件前也不得把价格趋势称为行业结构性事实。

可靠性观察期间：

- 不接全市场扫描或 peer/sector confirmation；
- 不做通知；
- 不开始第二种事件；
- 不评估云部署。
