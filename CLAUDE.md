# 市场信号雷达 — 代理工作约定

本地运行的中文市场研究工作台。仅供个人研究，不自动交易，不连接券商写权限。

## 当前产品形态（2026-10-14 删减）

导航只剩 **我的定投**（默认首页，`src/components/plan/`、`server/plan/`）、**机会雷达**、**Wheel 工具**。
快速看板、全面分析、个性化决策、加仓提醒**只是从导航隐藏**，代码、数据、后台任务都保留；
存在本地偏好里的旧选择一律落到「我的定投」（`resolveAvailableWorkspace`）。
隐藏原因：回测与前向数据显示，它们作为买卖信号没有择时能力（入场择时、回撤加码、看板信号都跑输定投）。
「我的定投」的定投配置与每月记录（v33 `dca_plans` / `dca_log`）只追加；记录只能记当月。

## 开工前必读

1. 本文件。
2. 动**机会雷达 / Trend** → 读 `docs/plans/opportunity-radar-master-roadmap.md`（该线的单一事实来源），再读当前 Active Phase 计划。
3. 动**核心六板块引擎 / 个股 / 个性化** → 读 `docs/plans/core-engine-rework.plan.md`（该线的单一事实来源）。

两条线平行推进，边界见各自 plan 的"范围边界"节。

## 不可违反的约定

- **规则版本隔离**：改 `config/signal-rules.json` 的任何阈值或投票口径，必须同时改 `ruleVersion`。历史样本按规则版本隔离，**永不覆写**。
- **迁移只增不改**：`server/db/database.ts` 的迁移必须是 additive（`ADD COLUMN` / `CREATE TABLE IF NOT EXISTS`）。不 DROP、不改列语义。每个迁移写一条 `schema_migrations` 记录。
- **append-only 账本**：Wheel 记录、Shadow 反馈、研究 outcomes 只追加不修改。
- **密钥不进前端**：所有外部请求留在 Node/Vite 服务层。环境变量**不加 `VITE_` 前缀**。浏览器只访问 `/api/*`。
- **soak 数据库文件名必须含 `soak`**：soak CLI 会拒绝不含该字串的路径，防止误写 live DB。
- **不伪装数据**：代理值（实现波动率代替 VIX 等）必须显式标记。数据缺失/过期时降级显示，**不静默填默认值**——静默降级会让信号悄悄失效而界面看着正常。

## 命令

```bash
npm run dev          # 唯一日常入口：Web + API + Shadow worker + 健康检查 + 机会雷达 worker（ENABLE_OPPORTUNITY_RADAR=true 时）
npm test             # 1090 tests（截至 2026-09-15）
npm run build        # tsc -b && vite build
npx tsc --noEmit     # 类型检查
```

> `test` 脚本里的 glob **必须加引号**（`"src/**/*.test.ts"`）交给 node 自己展开。
> 不加引号时 shell 把 `**` 当成 `*`，只匹配一层目录，`src/components/opportunity/`、
> `src/features/wheel/`、`server/db/migrations/` 下的 11 个测试文件会静默不执行。

> **改 `server/api-plugin.ts` 必须重启 `npm run dev`。** Vite 的 middleware 在
> `configureServer` 里一次性注册，HMR 不会重新注册——新端点会以 404 出现，而函数本身
> 完全正确，很容易误判成路由写错。

排错：`npm run dev:web` / `shadow:worker` / `opportunity:worker` / `health:shadow` / `opportunity:soak`

`npm run radar:rank`：跑一次 rank-v1 机械筛选并落库（`--dry-run` 只打印不写），
同时开新的前向待结算并结算到期批次。名单每天必须落库——「首次入榜」「名次变化」
算不出来只能记下来，而这也是 rank-v1 唯一的前向样本来源（回测拿不到：退市名已从
provider 的资产宇宙里整条擦除）。
`npm run radar:check`：承诺账本出场规则每日检查。退出码 3 = 有承诺因缺行情未能检查，
**数据不足不记为「未触发」**。两者都由 `npm run dev` 在收盘后自动各跑一次。

`npm run rotation:record`：行业轮动前向账本（`rotation-v1`，规则见 `server/dip/rotation.ts`，已冻结）。
补记到期月份的决策，幂等；`npm run dev` 收盘后自动跑。账本从 2026-11 起，改口径必须换规则版本和起始月。
百年回测与诊断：`npm run allocation:test`；被否掉的两条：`npm run smart:entry`（入场择时）、加仓提醒 tab 的回撤加码。

**成绩单的样本单位是「独立周期」，不是行数。** 同一交易日结算的两百条跟着同一波市场
动，只算一次观察；`independentPeriods = 交易日数 ÷ 区间长度`，不足
`MINIMUM_INDEPENDENT_PERIODS`（20，明确是拍的判断）时不对优势下结论。
**主基准是同期全池中位数，不是 SPY**——高 beta 上「跑赢 SPY」主要反映 beta。
「前 25 vs 全池」量排序，「全池 vs SPY」量门禁。用户自己的基准是「当天等权买下整张名单」。
**零样本一律显示破折号,不显示 0%**：后者会被读成量过且失败。

**两个 radar CLI 不读 `OPPORTUNITY_DB_PATH`**（那是已停的 SEC/趋势两条线的库）。
承诺、名单与 API 必须同库，否则 worker 检查的是空库而页面看着正常。有测试钉住。

## 结构

```
server/
  market/          六板块信号引擎、状态机、数据质量
  db/              SQLite schema + repositories（迁移在 database.ts）
  providers/       Alpaca / Massive / FRED / CNN（外部 IO 只在这里）
  opportunity/     机会雷达（SEC clinical shadow）
  trend/           Price-Only Trend 研究线
  personalization/ Paper Mode 倍数与分批
  single-stock/    个股部分分析
src/
  components/      UI（测试并置）
  features/wheel/  Wheel 工作区
config/            signal-rules.json（阈值）、event-calendar.json
scripts/           每个 npm script 一个入口
docs/plans/        计划文件（单一事实来源）
docs/testing/      TDD 与浏览器验收快照
```

测试与实现并置：`foo.ts` 旁边是 `foo.test.ts`。新增逻辑必须带测试。

## 引擎缺陷状态

**已修复**（改动投票口径前先读 `server/market/vote-regression.test.ts`，它固化了五个历史场景）：

- ~~波动率没有 SELL 分支~~ / ~~breadth `inverted=true` 把宽度恶化记为买入证据~~ / ~~崩盘、熊市、泡沫顶、平静牛市全部输出 BUY 的恒真函数~~ → **v0.4（Phase 1）已修复**。
- ~~`signal_outcomes` 没有基准列~~ → **v20（Phase 0）已修复**。`npm run report:benchmark` 查看超额收益。

**已关闭的两条 detector**（数据与引擎保留，不再调度）：

- **SEC 临床**（2026-09-11 STOP）：2,965 份 filing 产出 0 条候选，`exhibit_url` 全 NULL，
  实盘路径从未解析 Exhibit 99.1。见 `docs/plans/opportunity-radar-phase-1-feasibility-decision.md`。
- **价格趋势 Shadow**：913-session 验证择时超额≈0，且那 20 只标的全是今天还活着的半导体
  （生存偏差顺风仍无成绩）。日更已停；replay/soak/report CLI 保留为验证流程模板。

**仍然存在**：

- **引擎混用均值回归与动量**：价格超卖投买票（均值回归），宽度/轮动/信用走强投买票（动量）。两套逻辑在同一个计票里，v0.4 只消除了重复计票与符号错误，没有解决这个不一致。需要重新设计，不是修补。
- **架构无法对个股做差异化判断**：参与方向投票的 4 个板块（价格、宽度、轮动、跨资产）中，宽度与跨资产是全市场共享指标，`rotation` 对非 SMH 标的一律取 `xlyXlp`（也是市场级）。真正与标的相关的只有 `price`。加 N 只票会得到 N 张几乎相同的卡片——这是 Phase 2 要解决的。
- **样本量不足**：v0.4 尚未积累独立样本；v0.2/v0.3 合计 89 个信号、6 周、单一市场环境，不足以对任何规则下结论。

**当前口径**：参与方向投票的是 4 个板块；波动率与情绪只提供读数与背景，不投方向。`setupSectors = 3` 即 4 取 3。

**快速看板的两个展示项**（均为展示指标，不参与任何门禁，未改 `ruleVersion`）：
- **摆动枢轴支撑/阻力**（`server/market/price-levels.ts`）：252 日日线，±5 日枢轴，0.75% 聚类，按触及次数取最强、同强度取最近。该侧无枢轴则为 `undefined`，界面显示「未提供」。**不进投票、不进网格、不进任何门禁。**
- **市场级结论**（`server/market/market-verdict.ts`）：只聚合宽度 / 轮动 / 跨资产三个全市场板块，取 SPY 的票（SMH 的 rotation 是 SMH/QQQ，不是市场读数），沿用 `rules.stage` 阈值，不引入新阈值。个股的票与已记录样本完全未动，因此 `ruleVersion` 不动——为这个视图 bump 版本会白白隔断 v0.4 尚未积累起来的样本。

**个股维度**（Phase 2/3 已加，均为零数据成本）：
- 三层回撤分解（个股 / 行业 ETF / SPY，252 日窗口），`config/sector-map.json` 维护 ticker→行业 ETF。
- 财务安全四项（经营现金流 / 净债务EBITDA / 利息保障 / 现金短债），来自 SEC XBRL `companyfacts`。
- **XBRL 铁律：任何比率必须来自同一财务期间。** 各指标独立取"最新年度"会产生跨财年的无意义比率（Ford 案例：2025 营业利润 ÷ 2023 利息支出 = -1.2x）。分母缺失则比率为 undefined，绝不回溯更早年份。
- 财务安全是非关键旁路，SEC 失败只降级该面板；缺 `SEC_USER_AGENT` 时显示"未检查"——未检查不等于安全。
- 回撤网格（Phase 4）：预先承诺的分批阶梯，不是买入信号。两道门禁 fail-closed，`undefined` 一律拦截。
- 估值分位（Phase 5）：**展示指标，不参与任何门禁**。网格签名里没有估值，已有测试固化。要让它进入决策必须先有回放证据。
- **PIT 铁律**：任何基于财报的历史序列必须走 `asOfCompanyFacts`。用重述后的数字做回测会知道当时不可能知道的事——回测漂亮、实盘失效，而且代码不会报错。

## 验证命令

```bash
npm run replay:votes -- --years=3   # 历史回放：对比改动前后的择时能力
npm run report:benchmark            # 实盘样本：信号 vs 被动持有 SPY
```

**看「择时超额」列，不要看「vs SPY」列。** 后者在高 beta 标的上主要反映 beta：本窗口内 SMH 相对 SPY 每 20 个交易日约领先 3%，与有没有信号无关。唯一衡量择时能力的是「信号日收益 − 同一标的无条件持有收益」。

当前事实：三年回放显示 v0.3 与 v0.4 的择时超额均接近 0，胜率约 45–48%。**这套投票映射没有可观测的择时能力**，其价值在纪律与仓位结构，不在预测。

改动这些必须走新 `ruleVersion`，并保留旧样本以便对比。

## 边界

- 阈值仍在前向验证阶段，**不作为交易依据**。
- 个股默认 `PARTIAL + UNVALIDATED`，不输出完整买卖结论。
- 杠杆 ETF（TQQQ/SQQQ/SOXL/SOXS）只作执行风险卡，不产生独立市场票。
- Fear & Greed 与波动率/宽度/信用信息重叠，**只作背景，不参与投票**。
