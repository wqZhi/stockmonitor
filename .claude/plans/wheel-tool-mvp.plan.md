# Wheel 工具 MVP 实施计划（已实现）

状态：**用户已确认，MVP 已实现并通过本地验证**  
日期：2026-08-17  
目标应用：市场信号雷达（本地桌面 Web）

## 1. 结论

把 Wheel 做成第四个顶层工作区：

`快速看板｜全面分析｜个性化决策｜Wheel 工具`

继续使用唯一主路由 `/`，不新增路由依赖。Wheel 是本地 Paper Mode 工具，不连接券商、不自动下单；第一版使用手动期权数据，现有延迟正股行情只作为带时间戳的可选预填。

第一版不是把 PDF 原文搬到页面，而是把其中的操作纪律转成：

- 可复核的输入检查；
- 确定性的金额计算；
- 明确区分 `BLOCK / WARN / PASS / UNKNOWN` 的规则结果；
- 可追溯的持仓生命周期与复盘账本。

## 2. 产品目标与成功标准

用户能够在一个页面完成：

1. 检查一笔 Cash-Secured Put 或 Covered Call 是否满足账户和合约约束；
2. 查看担保额、权利金、盈亏平衡、简单年化、50% 止盈价和被指派/被行权后的经济结果；
3. 保存 Paper Mode 开仓记录；
4. 手动更新价格并记录平仓、到期、被指派或被行权；
5. 查看一笔交易和整个 Wheel 周期的结果与复盘备注。

完成标准：

- 行情 Dashboard 故障时，Wheel 的手动计算、本地历史和生命周期操作仍可使用；
- 服务端对保存数据重新计算，不信任客户端提交的派生金额或检查结论；
- 缺失或过期数据显示 `UNKNOWN`，不能伪装成通过；
- 刷新页面后，进行中仓位与历史仍存在；
- 不产生券商写操作、实时期权能力或收益承诺；
- 新增代码的行、分支、函数覆盖率均不低于 80%，完整测试与生产构建通过。

## 3. MVP 用户流程

Wheel 工作区内部使用三个二级视图：

### 3.1 新建检查

- 选择 `Cash-Secured Put` 或 `Covered Call`；
- 输入标的、账户覆盖能力、标准合约、到期日、行权价、Delta、IV、IV Percentile、Bid、Ask、限价和事件检查；
- 即时查看计算结果、硬性阻止、纪律警告和未知项；
- 用户明确确认警告后，可以保存为 Paper Mode 周期/开仓腿。

### 3.2 进行中

- 展示当前 Put、持股和 Call 阶段；
- 手动记录正股价与期权价格；
- 展示 50% 止盈目标、价内/价外状态、剩余 DTE、临近到期和事件提示；
- 记录 `CLOSED / EXPIRED / ASSIGNED / CALLED_AWAY / CANCELLED`。

### 3.3 历史与复盘

- 按周期展示所有 Put、持股、Call 和事件；
- 展示已实现净损益、权利金、持仓天数、费用和备注；
- Roll 记录为“关闭旧腿 + 新开一腿”，通过关联字段连接，不设计不可解释的自动滚仓状态。

```mermaid
stateDiagram-v2
  [*] --> Cash
  Cash --> PutOpen: 开立 Cash-Secured Put
  PutOpen --> Cash: 平仓或到期
  PutOpen --> SharesHeld: Put 被指派
  SharesHeld --> CallOpen: 开立 Covered Call
  CallOpen --> SharesHeld: 平仓或到期
  CallOpen --> Cash: Call 被行权
  Cash --> [*]: 周期结束
```

## 4. 输入和规则边界

### 4.1 第一版支持

- 美股和 ETF 的标准 100 股合约；
- Cash-Secured Put；
- Covered Call；
- 整张合约开仓和整张合约事件；
- 手动输入期权市场数据；
- 现有自选代码作为建议项，允许输入并规范化其他合法代码；
- 现有延迟正股报价作为可选预填，同时显示 `marketDataAt / cadence / stale`；
- 手动填写或明确确认财报、分红和其他重大事件检查状态。

调整合约、非 100 股 multiplier、指数现金结算期权和其他特殊 deliverable 在 MVP 中直接标记为不支持。OCC 说明标准股票期权通常代表 100 股，但公司行动可能产生调整合约，因此页面不能把“1 张永远等于 100 股”写成无例外事实。

### 4.2 硬性阻止（BLOCK）

- 输入不是受支持的策略或标准合约；
- 合约数量不是安全范围内的正整数；
- 到期日不晚于计划日期；
- `Bid > Ask`、负价格、限价不合法或数值超出安全范围；
- CSP 可用现金不足 `行权价 × 100 × 张数`；
- Covered Call 可用股票不足 `100 × 张数`；
- Put/Call 与 Delta 方向不一致；
- 用户未确认 CSP 被指派后愿意持有，或 CC 被行权后愿意卖出；
- 选择市价单；MVP 只生成限价单摘要。

### 4.3 可确认警告（WARN）

- DTE 不在默认 30–45 天；小于 14 天显示高 Gamma 风险；
- Delta 绝对值不在默认 0.15–0.25；
- IV 不在默认 20%–35%；
- IV Percentile 不在默认 50%–80%；
- 到期前存在财报、分红或其他重大事件；
- Covered Call 行权价低于持股成本；
- Bid/Ask 价差超过版本化阈值；
- 单笔担保额或覆盖股票成本占账户比例过高；
- 自动预填价格已经过期。

### 4.4 未知（UNKNOWN）

财报、分红、IV、IV Percentile、Delta 或数据时间没有填写时，显示“尚未核验”，不显示绿色通过。用户可以保存草稿，但不能把它标记为“检查完成”。

`READY` 只表示输入完整且符合当前默认纪律，不表示交易安全或推荐开仓。Delta 只作为风险代理，不显示成精确被指派概率；OIC 的官方材料也将概率解释描述为部分交易者使用的一种近似视角。

## 5. 核心计算口径

金额使用整数美分，百分比和 Delta 使用 basis points；日期使用纽约市场日期 `YYYY-MM-DD`，事件时间保存为 UTC ISO timestamp。客户端和服务端共用同一个无副作用领域模块。

### 5.1 Cash-Secured Put

- 毛权利金、手填费用与净权利金；
- 现金担保额；
- 盈亏平衡价与被指派后的有效每股成本；
- 净权利金 / 现金担保收益率；
- `收益率 × 365 / DTE` 的简单年化；
- 标的跌至零的理论最大亏损；
- 50% Buy to Close 目标价。

### 5.2 Covered Call

- 所需股票数与覆盖检查；
- 毛/净权利金；
- 权利金调整后的持股成本；
- 行权价距离；
- 被行权时的总损益与封顶收益；
- 以覆盖股票成本为分母的权利金收益率和简单年化；
- 标的跌至零时由股票头寸产生的理论最大亏损；
- 50% Buy to Close 目标价。

所有结果必须同时显示分母、DTE、费用是否计入和数据录入时间。税务、滑点和券商实际保证金规则不纳入 MVP。

## 6. 推荐技术架构

### 6.1 前端工作区

不要简单把 `wheel` 加进当前分析模式后沿用所有判断。拆成：

```ts
type AnalysisMode = 'quick' | 'advanced' | 'personalized'
type AppWorkspace = AnalysisMode | 'wheel'
```

原因：当前单股分析/研究 hook 的启用条件与分析模式耦合，直接扩展 union 容易让 Wheel 意外请求单股分析或个性化服务。

推荐渲染顺序：

```text
应用壳层
├─ workspace === wheel
│  └─ WheelWorkspace（不等待 Dashboard）
└─ 分析工作区
   ├─ Dashboard 未就绪 → 原有加载/错误状态
   └─ Dashboard 已就绪 → 原有三种分析内容
```

Wheel 页面不显示全局自选条；新建表单使用当前选中代码作为默认值，并提供自选建议。这样保留上下文，又不会让自选条看起来像 Wheel 生命周期导航。

### 6.2 共享领域模块

新增按功能组织的纯 TypeScript 模块：

- `src/features/wheel/domain.ts`：不可变输入、结果、状态和事件类型；
- `src/features/wheel/calculations.ts`：CSP/CC 公式；
- `src/features/wheel/rules.ts`：版本化 `BLOCK/WARN/PASS/UNKNOWN` 规则；
- `src/features/wheel/transitions.ts`：合法生命周期转换。

浏览器用于即时预览；保存时服务端再次调用同一领域模块。客户端只提交原始输入，不提交并信任派生结果。

### 6.3 SQLite v14（additive）

不改写 v1–v13 表，新增：

1. `wheel_settings`：本地默认 DTE、Delta、IV、止盈阈值和 `rule_version`；
2. `wheel_cycles`：一个完整 Wheel 周期的标的、初始状态和查询投影；
3. `wheel_legs`：Put/Call 开仓腿、输入/规则/计算快照与 SHA-256；
4. `wheel_leg_events`：追加式生命周期事件、幂等 `request_id`、价格、费用和有界备注。

不提供物理删除。修正错误使用取消或更正事件；当前状态由事件折叠得到。Roll 使用 `rolled_from_leg_id` 连接旧腿和新腿。

迁移前创建明确的 pre-v14 SQLite 恢复点并执行 `PRAGMA integrity_check`；迁移必须支持空库、现有 v13、重复打开和失败回滚。v14 逻辑放入独立 migration 文件，避免继续膨胀 `database.ts`。

### 6.4 本地 API

```text
GET  /api/wheel/workspace?symbol=QQQ&limit=20
PUT  /api/wheel/settings
POST /api/wheel/positions
POST /api/wheel/cycles
POST /api/wheel/cycles/:cycleId/legs
POST /api/wheel/legs/:legId/events
```

不提供 DELETE。沿用现有同源、`application/json`、8 KiB body、严格路径/查询/未知字段校验、UUID requestId、symbol 规范化、事务、幂等和不泄露内部错误的边界；响应使用 `Cache-Control: no-store`。

### 6.5 主要文件影响

现有文件：

- `src/App.tsx`
- `src/components/Header.tsx` 及测试
- `src/lib/preferences.ts` 及测试
- `src/styles.css`、`src/layout-css.test.ts`
- 单股分析/研究 hook 及测试
- `server/api-plugin.ts` 及测试
- `server/db/database.ts` 与 migration 断言测试
- `README.md`、当前 PRD、UI Spec、Migration 文档

新增模块：

- `src/features/wheel/*`
- `src/api/wheel.ts`
- `src/hooks/useWheelData.ts`
- `src/components/wheel/*`
- `server/wheel/api.ts`
- `server/wheel/service.ts`
- `server/db/wheel-repository.ts`
- `server/db/migrations/v14-wheel.ts`
- 对应测试与浏览器验收脚本

## 7. TDD 实施阶段

### Phase 0：冻结确认稿与基线

- 用户确认本计划中的五项产品决定；
- 运行现有 `npm test` 和 `npm run build`；
- 备份 SQLite 并验证完整性；
- 先更新 PRD、UI Spec 和 Migration 计划，再开始实现。

### Phase 1：领域模型、计算与规则

1. 先写公式、取整、边界、规则等级、输入不变性和状态转换失败测试；
2. 实现最小领域代码令测试通过；
3. 将 PDF 阈值收敛为版本化默认规则 `wheel-sop-v1`；
4. 覆盖 CSP、CC、费用、事件未知和异常大数。

### Phase 2：SQLite 与 API

1. 先写 v14 additive、幂等、回滚、追加事件和非法转换测试；
2. 实现独立 migration、repository 和 service；
3. 先写 method/path/origin/content-type/body limit/未知字段测试；
4. 实现 `/api/wheel` handler；
5. 验证服务端忽略伪造的客户端派生结果。

### Phase 3：第四工作区 UI

1. 先写 Header、偏好保存、Dashboard 断线可用和 hook 不误触发测试；
2. 新增 `Wheel 工具` 顶层入口；
3. 实现“新建检查 / 进行中 / 历史”；
4. 提供逐字段错误、警告确认、数据来源/时间和 Paper Mode 边界；
5. 保证颜色不是唯一状态表达方式，完整键盘操作。

### Phase 4：生命周期与复盘

1. 覆盖 Put 平仓/到期/被指派；
2. 覆盖持股后建立 Call；
3. 覆盖 Call 平仓/到期/被行权；
4. 汇总每腿与周期损益、费用、天数和备注；
5. 明确禁止非法或重复生命周期事件。

### Phase 5：交付验证

- 完整 `npm test`；
- `node --test --experimental-test-coverage`，总体和新增代码均达到 80% 以上；
- `npm run build`；
- 离线安全审计；
- 真实浏览器验证完整 CSP → ASSIGNED → CC → CALLED_AWAY 路径；
- 验证 Dashboard 断线时手动工具和历史仍可用；
- 验证 1180、1280、1440、1920px，重点检查第四个 Header 标签与状态区不冲突；
- 验证刷新持久化、键盘操作、无横向溢出和无控制台错误；
- 更新 README、PRD、UI Spec、Migration 和一份 Wheel TDD 验收记录。

## 8. MVP 明确不做

- 实时或延迟 OPRA 期权链；
- 自动筛选“最佳合约”；
- 券商登录、持仓同步和自动下单；
- 裸卖 Put、保证金策略、价差和其他多腿策略；
- 自动滚仓、后台监控、提醒和推送；
- 自动获取财报或分红日期；
- 调整合约或非标准 deliverable；
- 部分张数开平仓；
- 税务计算、胜率承诺或概率预测；
- 把现有市场信号直接转换成 Wheel 开仓建议。

后续如接期权数据，先设计独立 `OptionMarketDataProvider`，明确 OPRA 权限、延迟、Greeks 口径、公司行动、调整合约、缓存和限频，再替换手动字段；不能在 MVP 中用现有实现波动率代理冒充期权 IV。

## 9. 主要风险与缓解

| 风险 | 缓解 |
|---|---|
| 手动数据过期或填错 | 保存来源与时间；逐字段校验；未知不判通过 |
| SOP 阈值被误解为保证 | 使用“默认纪律/警告”，不使用“安全/必胜”文案 |
| 年化数字误导 | 显示分母、DTE、公式和“简单年化，不是预测” |
| 指派生命周期复杂 | MVP 只支持整张合约；状态机拒绝非法事件 |
| 前端计算被篡改 | 服务端以原始输入重新计算并保存快照哈希 |
| 行情服务阻塞工具 | Wheel 在 Dashboard readiness 判断之前渲染 |
| 四个 Header 标签拥挤 | 覆盖 1180–1920px 真实浏览器布局测试 |
| 历史被误删或覆盖 | 追加式事件、不提供 DELETE、迁移前备份 |

## 10. 权威资料核对后的安全修正

- [OCC Equity Options Product Specifications](https://www.theocc.com/clearance-and-settlement/clearing/equity-options-product-specifications)：标准合约通常代表 100 股，但公司行动可能产生调整合约。
- [OIC Delta](https://www.optionseducation.org/advancedconcepts/delta)：Delta 可被部分交易者用作到期价内概率的近似视角，不应显示成精确指派概率。
- [OIC Options Assignment](https://www.optionseducation.org/referencelibrary/faq/options-assignment)：没有保证卖方不会被指派的“魔法数字”，且经纪商流程可能不同。
- [OIC Covered Call](https://www.optionseducation.org/strategies/all-strategies/covered-call-buy-write)：Covered Call 的前提是愿意按行权价卖出，主要下行风险仍来自股票头寸。
- [OIC Cash-Secured Put](https://www.optionseducation.org/strategies/all-strategies/cash-secured-put)：现金担保 Put 仍具有显著下行风险，不应被表达为低风险收益产品。

## 11. 需要用户确认的五项决定

以下均为推荐默认：

1. **首版范围**：完整实现“检查器 + 计算器 + 进行中仓位 + 历史复盘”，不是一次性计算器。
2. **数据方式**：期权、IV、Delta、财报和分红由用户手动填写；不接 OPRA，正股延迟行情仅作可选预填。
3. **规则等级**：资金/股票覆盖和合约合法性是硬阻止；DTE、Delta、IV、事件和成本价是可确认警告；缺失项是 UNKNOWN。
4. **持久化**：使用本地 SQLite v14 追加式账本，不用 localStorage 保存正式交易历史，不提供物理删除。
5. **计算口径**：费用手动填写并计入净收益；简单年化为 `净权利金收益率 × 365 / DTE`，Covered Call 以覆盖股票成本为收益率分母。

确认结果：用户已确认并进入实施。当前 MVP 已完成领域计算、SQLite v14、服务端校验、原子开仓 API、第四工作区 UI、生命周期记录和文档更新；`npm test` 与 `npm run build` 已通过。真实 OPRA/券商连接、自动筛选和自动下单仍按本计划明确排除。
