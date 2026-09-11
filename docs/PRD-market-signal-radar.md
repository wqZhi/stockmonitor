# PRD：实时市场信号雷达

> 状态：历史基线（已被 [`PRD-market-signal-radar-v1.1.md`](./PRD-market-signal-radar-v1.1.md) 取代，不再作为当前实现依据）  
> 更新日期：2026-07-30  
> 形态：本地运行的单页桌面网页版，仅供个人使用  
> 保留原因：记录 v0.x 的原始产品假设、数据源调研和早期验收范围；后续实现与状态更新只写入 v1.1 PRD、现行 UI Spec 和迁移附录。

## 1. Summary

本项目是一个本地运行的实时市场监控网页。它持续监测 SPY、QQQ、SMH 及相关市场数据，把信息分成价格、波动率、市场宽度、行业轮动、跨资产和情绪六个 sector，并分别识别信号的方向与成熟阶段。

第一版主要回答：“当前盘中是否形成了值得为未来 1–5 个交易日继续观察的买方或卖方 Setup？”它不承诺预测涨跌，也不自动交易。核心价值是减少用户在多个网站之间切换，并用一致、可解释的规则发现多信号共振。

## 2. Contacts

| 名称 | 角色 | 说明 |
|---|---|---|
| 项目所有者 | 用户、唯一使用者 | 决定监测标的、阈值和最终交易行为 |
| Codex | 产品与开发协作者 | 规格、实现、测试和数据源适配 |

## 3. Background

目前需要同时查看价格、VIX、利率、美元、行业 ETF、市场宽度和情绪数据。数据分散，而且同一个市场变化可能被多个高度相关的指标重复表达。

现有看板常把“某个数值触线”直接展示成买入信号，但高 VIX、低 RSI 或大幅回撤只说明市场处于压力或超卖状态，并不自动代表反转已经发生。

本项目要解决两个问题：

1. 把实时和慢速市场数据放在一个本地网页中。
2. 区分“压力出现”“抛售衰竭”和“反转确认”，避免把单一极端指标误解为确定的买卖点。

### 3.1 产品边界

第一版明确不做：

- iOS、Android 或桌面客户端。
- 手机端适配、移动端重排或多页面导航。
- 用户注册、云端同步和多人使用。
- 券商下单、自动交易或仓位管理。
- 对外发布市场数据。
- 确定性的“明天必涨”提示。
- 依赖昂贵的逐笔期权、暗池或 Level 2 数据。

## 4. Objective

### 4.1 目标

建立一个稳定、易懂、可追溯的个人市场状态雷达：

- 用户在一个页面内理解 SPY、QQQ、SMH 当前状态。
- 用户在 5 秒内看到当前方向、成熟阶段、已满足条件和尚缺条件。
- 页面明确说明哪些独立 sector 已触发，以及触发原因。
- 每次信号都自动保存，之后核对 1 小时、收盘、1 日、3 日和 5 日表现。
- 数据源可以替换，不与 Yahoo Finance 或某一家供应商绑定。

### 4.2 Key Results

MVP 完成时：

1. 本地一条命令可启动前端、后端和数据库。
2. 市场开放时，核心 ETF 报价在数据源允许范围内自动更新。
3. 每条数据显示来源、最后更新时间和延迟状态。
4. SPY、QQQ、SMH 分别显示六个 sector 的状态。
5. 高度相关的原始指标不会重复计票。
6. 每个 Setup 和确认信号都写入本地数据库，刷新页面不会丢失。
7. 数据过期或缺失时，系统不得产生新的买卖确认。
8. 所有阈值可配置，不需要修改代码。

前向验证阶段：

1. 自动统计每类信号出现次数和后续收益分布。
2. 至少积累 20 次同类信号后，才展示该规则的历史命中统计。
3. 预测模型只有在样本外结果优于简单规则时才进入正式页面。

## 5. Market Segment

### 5.1 目标用户

唯一目标用户是项目所有者本人。主要任务是：

- 在交易时间快速理解市场处于正常、压力、衰竭还是反转状态。
- 重点观察 SPY、QQQ、SMH。
- 在需要时使用 TQQQ、SQQQ、SOXL 等工具，但不从这些杠杆 ETF 自身生成重复市场信号。
- 保存长期信号记录，判断规则究竟是否有效。

### 5.2 约束

- 优先使用免费或低成本数据。
- 允许不同指标有不同更新频率。
- 本地运行，不要求公网部署。
- 免费实时行情可能只覆盖单一交易所或少量 symbol。
- 完整市场宽度、实时 OPRA 期权和完整 SIP 行情可能需要后续付费。

## 6. Value Propositions

### 6.1 用户获得

- 一个页面了解市场，而不是打开多个网站。
- 一眼看到多 sector 是否共振。
- 知道“为什么触发”，而不只是看到绿色或红色。
- 将压力、Setup 和确认分开，降低过早抄底的风险。
- 用真实记录验证规则，减少事后挑选成功案例。

### 6.2 用户避免

- 把 RSI、跌幅和回撤误算成三份独立证据。
- 把 VIX 上升直接理解为买入。
- 使用过期或延迟数据却不知道。
- 把 QQQ 和 TQQQ 同时算作两个纳指信号。
- 因临时情绪不断改变规则。

## 7. Solution

### 7.1 UX

#### 7.1.1 单页双模式结构

页面默认进入“快速看板”，用户可在 Header 切换到“全面分析”。两种模式共用当前标的、数据状态和信号引擎，模式偏好保存在本地。

- 快速看板：面向 5 秒决策阅读，展示结论、行动等级、六块信号拼图、确认条件和失效条件。
- 全面分析：面向研究与复盘，展示图表、板块矩阵、原始指标和时间线。

不增加模式入口页，避免用户每天打开工具时多一次点击。

```text
┌──────────────────────────────────────────────────────────────┐
│ Header：市场时段 · 数据健康 · 最后更新 · 设置                │
├──────────────────────────────────────────────────────────────┤
│ Market Pulse：VIX · VXN · US10Y · DXY · IWM/SPY · HYG/LQD   │
├──────────────────────────────────────────────────────────────┤
│ SPY Summary       QQQ Summary       SMH Summary               │
├────────────────────────────────────┬─────────────────────────┤
│ Active Asset Chart                 │ Decision Panel          │
│ 价格 · VWAP · 信号标记 · 波动率子图│ 方向 · 阶段 · Signal Rail│
├────────────────────────────────────┴─────────────────────────┤
│ Sector Matrix → Selected Sector Detail → Signal Timeline     │
└──────────────────────────────────────────────────────────────┘
```

这是一个路由为 `/` 的纵向单页工作台，不是把所有内容强行塞进一屏。首屏负责结论和决策；向下滚动查看证据、原始值和历史。详细布局与交互以关联的 UI Spec 为准。

#### 7.1.2 颜色语义

颜色不能单独承担含义。每个状态同时使用颜色、文字和图标。

| 颜色 | 指标状态 | 示例 |
|---|---|---|
| 灰 | 正常或未触发 | `○ 正常` |
| 黄 | 接近阈值 | `◐ 观察` |
| 橙 | 已进入极端区 | `! 极端` |
| 绿标签 | 支持买方方向 | `↑ 买方证据 +1` |
| 红标签 | 支持卖方或风险方向 | `↓ 风险证据 +1` |
| 蓝 | 选中、说明或普通信息 | 不参与信号 |

指标严重程度和方向必须分开。例如 VIX 极端时使用橙色边框，同时显示绿色的“买方候选证据”；在出现反转确认前不能整张卡变绿。

正常文字对比度至少 4.5:1。实时变化通过文字和图标表达，不只闪烁颜色。

#### 7.1.3 顶层信号模型

每个目标资产分别保存两个维度，不能把它们混成一个状态：

| 维度 | 可选值 |
|---|---|
| 方向 | `BUY`、`SELL`、`NEUTRAL`、`CONFLICT` |
| 成熟阶段 | `NORMAL`、`WATCH`、`SETUP`、`CONFIRMED`、`INVALIDATED` |

- **NORMAL**：0–1 个独立 sector 提供同方向证据。
- **WATCH**：至少 2 个独立 sector 接近或已经触发。
- **SETUP**：初始规则为至少 3 个独立 sector 同方向触发。
- **CONFIRMED**：Setup 后，独立确认组满足配置的条件。
- **INVALIDATED**：确认条件失效、反方向证据增强或关键数据过期。

因此系统可以表达 `BUY + SETUP`、`SELL + CONFIRMED` 或 `CONFLICT + WATCH`，而不是只存在一条“抄底”路径。

“至少 3 个”是 MVP 假设，必须通过历史和前向记录验证，不能当成已证明结论。

#### 7.1.4 实时信号防抖

实时值在阈值附近来回波动时，页面不得反复变色或重复报警。信号引擎必须支持：

- 不同的进入阈值与退出阈值。
- 最短持续时间。
- 状态冷却时间。
- 相同状态不重复写入日志。
- 断线恢复后重新评估，不能沿用断线前的确认状态。

### 7.2 Key Features

#### 7.2.1 目标资产

核心信号对象：

- SPY
- QQQ
- SMH

执行工具，仅显示风险，不产生独立市场票数：

- TQQQ
- SQQQ
- SOXL
- SOXS

确认与背景标的：

- IWM、RSP
- HYG、LQD、TLT
- XLK、XLF、XLE、XLY、XLP、XLV、XLI、XLU
- DXY 或可交易代理
- 黄金；BTC 为可选观察项

#### 7.2.2 六个 sector

##### A. 价格与趋势

- 1 分钟、5 分钟、30 分钟、当日涨跌。
- 盘前缺口。
- 距 VWAP 的百分比。
- RSI：5 分钟、1 小时、日线。
- ATR 和实现波动率。
- 5 日、20 日跌幅。
- 52 周回撤。
- 相对成交量。

##### B. 波动率与期权

- SPY：VIX1D、VIX、VIX3M。
- QQQ：VXN。
- SMH：VXSMH；不可得时使用 SMH 隐含或实现波动率代理。
- VVIX、SKEW。
- VIX/VIX3M 期限结构。
- Put/Call Ratio。
- 当前值、变化率和滚动历史分位数。

##### C. 市场宽度

- 上涨/下跌股票数。
- 上涨/下跌成交量。
- SPY、QQQ 成分股站上 VWAP 的比例。
- 站上 20 日、50 日均线的比例。
- 新高/新低数量。
- RSP/SPY、IWM/SPY。

免费 MVP 如无法获得完整实时宽度，先使用 RSP/SPY、IWM/SPY 和行业参与度代理，并明确显示“代理数据”。

##### D. 行业轮动

- 上涨行业数量。
- 站上 VWAP 的行业数量。
- XLY/XLP。
- XLK/XLU。
- SMH/QQQ。
- 周期与防御行业相对强弱。

##### E. 跨资产

- 美国 10 年期收益率及其变化。
- DXY。
- HYG/LQD。
- TLT。
- 黄金。
- BTC 为可选项，不参与默认评分。

##### F. 情绪与事件

- Fear & Greed，仅作情绪总览或低权重信息。
- Put/Call。
- CPI、FOMC、就业等事件标记。
- QQQ 和 SMH 主要权重公司的财报标记。
- 盘前、正常交易、盘后和闭市状态。

Fear & Greed 已包含动量、宽度、Put/Call、VIX、避险需求和信用需求，不能再作为完全独立的一票。

#### 7.2.3 方向确认

确认条件与 sector 共振分开计算，且同时支持买方与卖方路径。

买方确认候选：

- 价格重新站上 VWAP。
- 波动率从盘中高点回落。
- 市场宽度停止恶化或开始改善。
- 指数创新低，但波动率或宽度没有同步创新极端值。
- 相对成交量支持价格反转。
- SMH/QQQ、IWM/SPY 或 XLY/XLP 开始转强。

卖方确认候选：

- 价格跌破 VWAP 或关键支撑后未能快速收复。
- 波动率从低位扩张并持续。
- 市场宽度开始恶化。
- 指数创新高，但宽度或相对强弱没有同步改善。
- 放量下跌或反弹量能衰减。
- SMH/QQQ、IWM/SPY 或 XLY/XLP 开始转弱。

至少满足多少项由配置文件决定。默认值只用于试运行，Phase 0 和历史回放后再校准。

#### 7.2.4 杠杆 ETF 风险卡

TQQQ、SQQQ、SOXL 和 SOXS 显示：

- 原始资产信号，例如 QQQ 或 SMH 的状态。
- 实时价格、VWAP、相对成交量和买卖价差。
- 当日高点回撤。
- 实际日收益与目标日杠杆倍数的偏差。
- 当前执行风险。

杠杆 ETF 不参与原始市场共振计数。

#### 7.2.5 信号日志

每次状态变化保存：

- 时间和交易时段。
- 资产。
- 原始数据与数据源。
- 六个 sector 分数。
- 触发阈值和规则版本。
- 总体状态。
- 数据延迟和缺失情况。
- 之后 1 小时、收盘、1 日、3 日和 5 日收益。
- 最大有利变动和最大不利变动。

日志不得被后续数据覆盖。

### 7.3 Data Sources

#### 7.3.1 决策

采用数据适配层，不让 UI 和信号引擎直接调用任何供应商。优先级为：

1. 有正式文档的免费 API 或 WebSocket。
2. 官方公开数据。
3. Yahoo Finance/yfinance 作为个人原型和降级备用。
4. 付费供应商作为未来可选升级。

#### 7.3.2 免费数据源矩阵

| 数据源 | 免费能力 | 适合用途 | 主要限制 | MVP 决策 |
|---|---|---|---|---|
| Twelve Data Basic | 8 API credits/min、800/day、8 个试用 WebSocket credits；个人内部使用 | 少量核心 ETF 实时流 | 免费 symbol 数量有限；具体指数授权需逐一确认 | 首选实时候选 |
| Alpaca Basic | 免费 IEX 实时 WebSocket，最多约 30 个 symbol；15 分钟前可取完整 SIP 历史 | ETF 实时价格和分钟 bar | 实时只覆盖 IEX，不代表全市场成交 | 第二实时候选 |
| Yahoo Finance + yfinance | 免费、使用方便；分钟与日线历史 | 原型、历史补齐、备用报价 | 非稳定的正式金融行情 API；可能限流、变更或中断 | 不作为唯一主源 |
| Alpha Vantage Free | 大部分接口免费 | 少量日线、历史与技术数据 | 25 requests/day；实时和 15 分钟延迟美股数据为 premium | 备用，不适合实时轮询 |
| Massive Stocks Basic | $0；5 requests/min、2 年历史、EOD、分钟聚合和技术指标 | SPY、QQQ、SMH 等 ETF 的历史验证和 EOD 交叉校验 | 免费版是 EOD，不是实时；5 requests/min 不适合高频轮询 | 历史/EOD 备用 |
| Massive Indices Basic | $0；5 requests/min、1+ 年历史、EOD、分钟聚合、Snapshot 和有限 WebSocket | SPX、NDX、VIX 等指数的历史/EOD 研究 | 只开放有限指数；免费 WebSocket 不代表实时数据；VXN、VXSMH 等需用 key 实测 | 指数历史源候选 |
| FRED/ALFRED | 免费 REST API | 利率、信用利差、宏观历史和历史发布版本 | 多数为日频或更慢 | 官方慢速源 |
| Cboe 公共数据 | VIX 等历史收盘 CSV、公开统计页面 | 波动率历史和方法校验 | 公共网页可能延迟；真正实时指数 feed 需要授权 | 官方历史源 |
| FINRA | 日度 short-volume、延迟 ATS 数据 | 场外成交背景研究 | ATS 按证券数据延迟 2–4 周，不适合实时触发 | 后续研究源 |

来源与限制：

- [Twelve Data pricing](https://twelvedata.com/pricing)
- [Alpaca market data plans](https://docs.alpaca.markets/us/docs/about-market-data-api)
- [yfinance API reference](https://ranaroussi.github.io/yfinance/reference/index.html)
- [Alpha Vantage limits](https://www.alphavantage.co/support/)
- [Massive Stocks pricing](https://massive.com/pricing?product=stocks)
- [Massive Indices pricing](https://massive.com/pricing?product=indices)
- [FRED API](https://fred.stlouisfed.org/docs/api/fred/overview.html)
- [Cboe VIX historical data](https://www.cboe.com/tradable-products/vix/vix-historical-data)
- [FINRA ATS timing](https://www.finra.org/investors/insights/can-you-swim-dark-pool)

#### 7.3.3 Yahoo Finance 判断

Yahoo Finance/yfinance 对个人本地原型很方便，可以用于：

- SPY、QQQ、SMH、TQQQ 等历史和备用报价。
- `^VIX`、`^VXN` 等在 Yahoo 存在的指数。
- 日线回测和最近分钟数据补齐。

但它不能作为唯一生产级实时源，原因是：

- yfinance 是第三方库，不是带稳定服务承诺的交易所行情 API。
- intraday 历史范围有限；其文档注明分钟级数据通常只能取得最近约 60 天。
- 接口、cookie、限流或 symbol 支持可能变化。
- 如果未来对外提供服务，需要重新审查数据授权和再分发许可。

本项目仅本地个人使用，MVP 可以保留 yfinance fallback，但主逻辑必须能切换到其他 provider。

#### 7.3.4 Massive 判断

Massive 值得接入，但免费版的角色不是主实时行情：

- Stocks Basic 用于 ETF 的历史、EOD 和数据交叉校验。
- Indices Basic 用于指数目录、历史和 EOD 数据。
- Basic 页面虽然列出 WebSocket、Snapshot 和分钟聚合，但套餐 recency 明确为 End-of-Day；不能因为传输方式是 WebSocket 就把数据当成实时。
- Indices Basic 只包含 limited index tickers。注册免费 key 后必须实际查询 `SPX`、`NDX`、`VIX`、`VXN`、`VXSMH`、`VIX1D` 和 `VIX3M` 的 entitlement。
- 如果关键指数不在 Basic 范围内，先使用 Cboe 历史数据或代理指标，不立即购买 Starter/Advanced。

Massive Indices Starter 为 15 分钟延迟，Advanced 才是实时。MVP 不需要现在付费。

#### 7.3.5 其他候选公司

当前 PRD 已覆盖足够多的数据源，不需要同时实现所有供应商。以下候选只在 Phase 0 失败时考虑：

| 数据源 | 免费能力 | 判断 |
|---|---|---|
| Tiingo Starter | $0；最多 500 个 unique symbols/月、50 requests/hour、1000/day，偏重长期 EOD 历史 | 很好的历史数据备选，不解决完整实时指数 |
| Finnhub Free | $0；60 API calls/min、WebSocket 最多 50 symbols，个人使用 | 可作为 ETF 实时流候选；具体行情 entitlement 和稳定性需实测 |
| Tradier | 券商账户持有人可获得美股和期权实时行情 | 如果用户已经使用 Tradier，价值很高；否则不为数据专门开户 |
| Marketstack Free | 100 requests/month、EOD、1 年历史 | 额度过低，对本项目没有明显增量 |

不建议使用 RapidAPI 上的 Yahoo 包装器或未注明授权的抓取 API。它们没有解决 Yahoo fallback 本身的稳定性和授权问题。

来源：

- [Tiingo pricing](https://www.tiingo.com/about/pricing)
- [Finnhub pricing](https://finnhub.io/pricing)
- [Tradier market data](https://docs.tradier.com/docs/market-data)
- [Marketstack pricing](https://marketstack.com/pricing/)

#### 7.3.6 数据频率

| 层级 | 频率 | 数据 |
|---|---|---|
| 实时层 | 1–15 秒或 WebSocket | SPY、QQQ、SMH、执行 ETF、成交和 VWAP |
| 分钟层 | 1 分钟 | RSI、ATR、相对成交量、sector ETF、代理宽度 |
| 日频层 | 每日更新 | 信用利差、Fear & Greed、估值、部分波动率历史 |
| 周频层 | 每周 | ATS、调查型情绪 |

页面不得把日频或周频数据伪装成实时数据。

### 7.4 Technology

#### 7.4.1 推荐技术栈

- 前端：React + TypeScript + Vite。
- 图表：轻量金融图表库，具体库在技术 spike 后确定。
- 后端：Python + FastAPI。
- 数据计算：pandas/NumPy；指标公式由本地代码计算，避免消耗供应商指标额度。
- 本地数据库：SQLite；大量历史 bar 后可升级 DuckDB。
- 调度：后端 background scheduler。
- 前后端实时通信：WebSocket；降级为短轮询。
- 配置：本地 YAML/JSON。
- 密钥：`.env`，不得写入源代码。

选择 Python 后端是因为历史分析、指标计算和后续概率模型更方便。React 用于实现清晰、稳定的桌面工作台和图表界面。

#### 7.4.2 架构

```text
数据供应商
   ↓
Provider Adapters
   ↓
标准化行情事件
   ├── 原始数据存储
   ├── 特征计算
   └── 数据质量检查
          ↓
      Sector Engine
          ↓
      State Machine
          ├── Signal Log
          └── WebSocket → React Dashboard
```

#### 7.4.3 Provider 接口

每个 provider 至少实现：

```text
get_quote(symbol)
get_bars(symbol, interval, start, end)
subscribe_quotes(symbols)
get_market_status()
health_check()
```

标准化数据必须包含：

```text
symbol
timestamp
provider
market_session
price
bid
ask
volume
is_delayed
delay_seconds
quality_status
```

#### 7.4.4 本地数据表

- `raw_quotes`
- `bars`
- `features`
- `sector_scores`
- `signals`
- `signal_outcomes`
- `provider_health`
- `rule_versions`

写入原始数据和信号时使用追加模式，不修改历史记录。

### 7.5 Assumptions

以下内容尚未被证明：

- 三个独立 sector 共振足以形成有用的 Setup。
- VWAP、VIX 回落和宽度改善是最佳确认组合。
- 免费 IEX 数据足够支持个人实时判断。
- VXN、VXSMH、VIX1D 等都能通过一个免费 provider 稳定取得。
- Sector ETF 代理可以替代完整实时市场宽度。
- Fear & Greed 能稳定自动取得；目前没有依赖它的核心设计。
- 规则对 SPY、QQQ、SMH 可以使用相同结构，但阈值很可能需要分别校准。

这些假设必须通过 data spike、历史回放和前向日志验证。

## 8. Release

### Phase 0：数据可行性 Spike（核心链路已完成）

目标：在做完整 UI 前证明数据能稳定取得。

- [x] 接入 Alpaca 完整 SIP 延迟行情 adapter。
- [x] 接入 Massive Indices EOD adapter，并验证当前免费权限对 VIX/VXN 返回 403。
- [x] 接入 FRED 日频 adapter。
- 验证 SPY、QQQ、SMH、TQQQ、IWM、RSP、HYG、LQD。
- 验证 VIX、VXN、VXSMH、VIX1D、VIX3M 的可用性和延迟。
- 连续运行一个完整交易日。
- 记录请求限制、缺失、延迟和断线重连。
- 根据结果选择默认 provider。

退出标准：核心目标资产可以稳定更新；不可免费取得的指标有明确代理或从 MVP 删除。

### Phase 1：本地 Dashboard MVP（进行中）

- React 单页桌面工作台和本地 Node/Vite 数据服务。
- Header、Market Pulse 与数据过期横幅。
- SPY、QQQ、SMH 顶层 Summary 和 active asset 切换。
- Active Asset Chart、Decision Panel 与 Signal Rail。
- 六个 sector × 三个资产的摘要矩阵，以及单个 sector 详情表。
- 方向与成熟阶段分开显示。
- 颜色、文字、图标、数据频率和更新时间。
- 配置化阈值。
- 实时信号防抖、状态日志与底部 Timeline。
- QQQ/SMH 对应的 TQQQ、SQQQ、SOXL、SOXS 执行风险提示。
- 数据过期保护。
- 设置 drawer。

Phase 1 不等待完整市场宽度、OPRA、Gamma、暗池、机器学习预测、移动端或深色主题。

### Phase 2：历史回放与前向验证

- 历史数据导入。
- 任意交易日回放。
- 信号后 1 小时、收盘、1/3/5 日结果。
- 相关性和重复指标检查。
- 每个规则版本单独统计。

### Phase 3：可选概率模型

- 分别为 SPY、QQQ、SMH 建模。
- 输出概率和置信度，不输出确定预测。
- 使用 walk-forward 样本外验证。
- 与固定规则和简单基准比较。
- 只有明显改善且结果稳定才进入主页面。

### Future：可选付费数据

免费方案不足时，按优先级升级：

1. 完整 SIP 实时股票行情和全市场宽度。
2. OPRA 实时期权和隐含波动率。
3. 更完整的 Cboe 实时波动率指数。
4. 0DTE、Gamma、订单流和深度数据。

不优先购买暗池聚合数据，因为公开 ATS 数据延迟较长，实时逐笔场外成交也难以可靠判断方向。

## Acceptance Checklist

- [ ] 只需本地运行，不依赖云服务。
- [ ] 只有一个主路由 `/`，不包含手机端布局或多页面导航。
- [ ] 第一屏可见数据健康、三只资产摘要、active chart 和 Decision Panel。
- [ ] 用户 5 秒内能回答 active asset 的方向、成熟阶段、原因和尚缺条件。
- [x] API key 仅保存在 `.env`。
- [x] 任一 provider 失效时，页面显示故障而不是静默使用旧数据。
- [x] 页面明确显示实时、延迟、日频或周频。
- [ ] 重复标的和重复指标不会重复计票。
- [ ] TQQQ、SQQQ、SOXL、SOXS 不产生独立市场方向票。
- [ ] 每个信号都能追溯到原始值、阈值、数据源和规则版本。
- [ ] 颜色之外有文字和图标。
- [ ] 方向与成熟阶段分开存储和显示。
- [ ] 没有独立确认条件时不显示 `CONFIRMED`。
- [ ] 实时值在阈值附近波动时不会反复记录同一信号。
- [ ] 所有历史结果使用信号发生当时可获得的数据。
