# Wheel 工具 MVP TDD 验收记录

日期：2026-08-17  
范围：第四个顶层工作区、Paper Mode 计算与本地 Wheel ledger

## 验收结果

- `npm test`：454/454 通过
- `npm run build`：通过
- API：workspace/settings、原子 positions、cycle/leg、lifecycle events 均有严格字段、UUID、整数范围、同源和幂等校验
- SQLite：v14 additive migration；新周期与第一条腿使用一个 `BEGIN IMMEDIATE` 事务；事件与腿记录 append-only
- UI：新建检查、CSP/CC 计算、进行中、历史复盘、事件记录、错误/空状态和 Paper Mode 边界均有组件测试

## 关键回归

1. CSP 现金覆盖不足、CC 股票覆盖不足、事件计划未确认和合约乘数未确认时阻断保存。
2. WARN / UNKNOWN 项在用户确认前不能提交。
3. CSP 被指派后可以在同一周期继续建立 Covered Call；Covered Call 到期后保留持股状态。
4. 重复 `requestId` 返回原记录；同一 id 搭配不同 payload 返回冲突，不产生第二条事件或腿。
5. 原子开仓的周期与第一条腿标的、策略必须一致；评估阻断时不会留下孤立周期。
6. Dashboard / provider 断线不会阻止 Wheel 页面手动读取、计算和保存本地记录。

## 边界

本验收不包含 OPRA 实时期权链、券商连接、自动下单、自动滚动或收益保证；所有期权价格和行情时间均由用户手动录入并保留来源边界。
