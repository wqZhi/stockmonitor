# Phase 1 Feasibility Decision — SEC Clinical Catalyst Shadow

> 决定日期：2026-09-11
> 依据：[机会雷达 Master Roadmap](./opportunity-radar-master-roadmap.md) §8「停止/缩小条件」
> 结论：**STOP**。Clinical topline 模板停止运行，不修订、不降级为人工收件箱。

## 1. 为什么现在做这个决定

Roadmap §8 为 Phase 1 预先写下的停止条件之一：

> 确定性解析无法达到人工复核要求。
> 发生上述情况时，不自动引入 LLM 或更多来源。先形成 Phase 1 feasibility decision，
> 再决定修订、降级为人工候选收件箱或停止该模板。

该条件已经满足，且不是边缘情形。

## 2. 实测证据（`data/opportunity-radar-live.sqlite`，2026-08-20 至 2026-09-11）

| 项 | 数 |
|---|---|
| SEC 抓取运行 | 947+ |
| 抓到的 8-K / 6-K | 2,965 |
| 提取为 `VERIFIED` 的事件 | **0** |
| 生成的 opportunity | **0** |
| 人工复核样本 | 0（无候选可复核） |

事件表的状态分布是单一值：

```sql
sqlite> select extraction_status, direction, materiality, count(*)
        from catalyst_events group by 1,2,3;
INCOMPLETE | UNKNOWN | UNKNOWN | 2965
```

## 3. 根因：管线从未读到过新闻稿

`catalyst_source_items.exhibit_url` 对全部 2,965 行都是 `NULL`。实盘路径
（`server/opportunity/sec-source.ts`）中**没有任何一处出现 `exhibit`**——只有 replay 的
fixture 路径认这个字段。

因此 worker 抓取并解析的是 EDGAR 的 `...-index.htm` 索引页，而不是 Phase 1 范围所要求的
`Exhibit 99.1` 新闻稿。提取出的证据片段是索引页上的字面量 `"Data"`，offset 461。

> Phase 1 的范围定义是「SEC `8-K/6-K + Exhibit 99.1`」。该前提在实盘路径上不存在。
> 这不是「准确率不足」，是**结构性不可能产出**。

## 4. 为什么是 STOP 而不是修订

修订需要：exhibit 解析 + 新闻稿正文的确定性事实提取 + 逐适应症的重大性判断。代价高，而且
即使成功，产出在本系统内**无处可去**：

- 全面分析接不住：六板块为市场级；财务安全四项依赖 SEC XBRL 的 EBITDA / 利息保障，
  临床期生物科技这四项全为 `undefined`。
- 个性化决策接不住：没有可信判断，无法定倍数。
- Roadmap §3 的跨工作区契约「雷达 → 全面分析 → 个性化」在第一个箭头处即断裂。

降级为人工收件箱同样不成立：SEC 全量 8-K/6-K 每日数十至上百份，未经模板筛选的收件箱
就是 EDGAR 全文检索的劣化版本。

## 5. 执行的动作

- `ENABLE_OPPORTUNITY_RADAR` 保留（机会雷达工作区本身继续存在），**停止 SEC 轮询 worker**。
- 机会雷达页面移除临床催化卡片与「能力覆盖 / Shadow 复核 / 运行健康」面板。
- **数据一行不删**：`catalyst_source_items` / `catalyst_events` / `opportunities` 及其
  迁移全部保留（CLAUDE.md「迁移只增不改」「append-only 账本」）。
- `server/opportunity/` 引擎与 CLI 保留但不再调度。

## 6. 什么条件下可以重开

重开需要先满足全部三条，且须形成新的 decision 记录：

1. exhibit 解析在固定 replay 集（30–50 份 filing）上达到 Phase 1 原定的退出条件；
2. 下游至少有一个工作区能对临床期标的做出非 `UNVALIDATED` 的判断；
3. 有独立于本模板的证据说明该事件族对用户的实际决策有用。

## 7. 这条记录的意义

比临床模板本身更重要的是先例：**detector 有明确的出生条件，也有明确的死亡条件。**
后续每一条 detector（含 `rank-v1`）失败时，走同一流程关闭，不需要重新讨论。
