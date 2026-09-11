# 市场信号雷达 — 代理工作约定

本地运行的中文市场研究工作台。仅供个人研究，不自动交易，不连接券商写权限。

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
npm run dev          # 唯一日常入口：Web + API + Shadow worker + 健康检查
npm test             # 672 tests（截至 2026-09-10）
npm run build        # tsc -b && vite build
npx tsc --noEmit     # 类型检查
```

排错：`npm run dev:web` / `shadow:worker` / `health:shadow` / `opportunity:soak`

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

## 已知的引擎缺陷（正在 core-engine-rework 中处理）

这些是**已确认**的问题，不是待验证的猜测：

- `dashboard-service.ts` `thresholdVote`：波动率板块**没有 SELL 分支**，VIX 80 投买票、VIX 10 算正常。
- `dashboard-service.ts` `buildVotes` 的 breadth 传 `inverted=true`：**宽度恶化被编码成买入证据**。
- 上述两条导致引擎近似恒真 BUY——崩盘、熊市、泡沫顶、平静牛市四个场景实测全部输出 BUY。
- `signal_outcomes` 表**没有基准列**，无法回答"是否跑赢无脑持有 SPY"。
- 六板块中 5 个是市场级共享指标，`rotation` 对非 SMH 标的一律取 `xlyXlp`——**当前架构无法对个股做差异化判断**。

改动这些必须走新 `ruleVersion`，并保留旧样本以便对比。

## 边界

- 阈值仍在前向验证阶段，**不作为交易依据**。
- 个股默认 `PARTIAL + UNVALIDATED`，不输出完整买卖结论。
- 杠杆 ETF（TQQQ/SQQQ/SOXL/SOXS）只作执行风险卡，不产生独立市场票。
- Fear & Greed 与波动率/宽度/信用信息重叠，**只作背景，不参与投票**。
