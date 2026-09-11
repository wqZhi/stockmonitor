# M6 单股前向研究账本 TDD 验收记录

日期：2026-08-15

范围：本地 M6 开发，不提交远端，不接券商，不自动交易。

## 已实现

- SQLite v13 独立研究账本：`single_stock_research_runs`、`single_stock_research_observations`、`single_stock_research_outcomes`。
- 每日 post-close one-shot：`npm run dev` 在 NYSE 收盘后 20 分钟触发；手动入口为 `npm run research:stocks -- --date=YYYY-MM-DD`。
- 研究接口：`GET /api/single-stock-research/:symbol`，同源和严格 path/method 校验在 DB 访问前执行。
- UI：单股快速/全面模式展示前向研究进度；个性化模式不请求研究接口。
- 研究边界：只采集当前自选 `SINGLE_STOCK` 的观察；已移除自选的历史 pending outcome 继续成熟但不新增观察。
- 统计披露门：n < 20 仅 `RESEARCHING` 且无 stats；n >= 20 仅描述性统计。

## TDD 覆盖

- RED：新增研究 parser、repository、runner/API、自动调度和 UI 用例先覆盖缺模块/缺入口/合同缺口。
- GREEN：实现 v13 迁移、账本 repository、runner、只读 API、客户端 parser、hooks 和面板。
- IMPROVE：补齐缺失 `scripts/single-stock-research.ts`；pending outcome symbol 改为 repository 单 SQL 查询；确认删除自选后不新增观察。

关键回归：

- 不写正式 `signals` / `signal_outcomes` / `shadow_evaluations`。
- provider 和 publish 失败只暴露稳定错误码，不泄漏路径、SQL 或 key。
- API 拒绝 cross-site、query/hash、多段 path、非 GET 和非法 symbol。
- 前端 parser fail-closed：未知字段、symbol drift、非法 enum、非有限数和错误 stats disclosure 均拒绝。
- 已成熟 outcome immutable，观察 append-only。

## 本地验证

- `npm test`：423/423 通过。
- 覆盖率：91.86% lines、82.61% branches、88.15% functions。
- `npm run build`：通过。
- SQLite：`PRAGMA integrity_check` = `ok`，最高 migration = 13。
- `npm audit --offline --audit-level=moderate`：0 vulnerabilities。
- `ENABLE_SINGLE_STOCK_RESEARCH=false npm run research:stocks -- --date=2026-08-14`：输出 `FEATURE_DISABLED` 且无需 provider secret 或数据库读取。
- 隔离 Chrome 三模式验收脚本的创建被当前工具用量上限阻断，本轮未伪报浏览器通过；组件、hook、API 与构建验收均已通过。

## 未包含

- 基本面、估值、财报、新闻或公司事件。
- 完整个股买卖结论、自动交易、券商写入。
- 参数优化、p-value、因果或统计独立性声明。
