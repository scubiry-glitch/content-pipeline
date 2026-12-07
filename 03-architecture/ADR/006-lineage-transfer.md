# P4.4 议题谱系归属转移草案

2026-12-07，本地开发库 author。待确认后执行数据库回填和写入切换。

## 存量与归属

议题生成器按 scope 和议题文本更新 `mn_topic_lineage`，每日健康检查会修改同一张表。App 1 知识轴、Wiki 和 CEO 的 Compass 提示词都在读它。历史表没有 workspace_id，全局计算曾按议题文本去重。

只读盘点得到 1,021 行，其中 661 行有 scope，360 行的 scope 为空。将 scope 的工作区、出生会议的素材工作区、lineage_chain 各个 meeting_id 的素材工作区取并集，1,021 行各自恰好归属一个工作区。缺失 scope、缺失会议引用、非法链结构、无归属和归属冲突的数量均为 0。此结论仅适用于本次数据库快照。

可复查 [只读盘点 SQL](../../api/scripts/knowledge/lineage-preflight.sql)。该查询在一个可重复读的只读事务内返回异常 ID。

## 建议的切换顺序

1. 在同一数据库事务快照中重做盘点。任何一行出现孤立引用、无归属或多归属，列出旧 ID 并暂停该次切换。全局行按证据所属工作区迁入，保留 scope 为空的含义。
2. App 2 新增故事线与成员表，强制工作区隔离。每条旧行保留原 UUID、scope、名称、健康状态、起止时间、mention_count 及原始 JSON 链。保留链的顺序及同一会议里的多个事件。历史 UUID 作迁移键，重复回填幂等。初次导入逐行复制，语义合并单独评审。
3. 首次回填后按工作区与 scope 核对计数，双向 EXCEPT 核对逐行字段，逐成员核对会议、角色、决策及顺序。正式切换时让两个旧写入点进入同一个受控窗口，在锁内追平增量并再次对账；仅在差异为零时切换。
4. App 2 成为唯一写入方，按已有 outbox 契约异步消费 meeting.analyzed 及 doc.ingested。App 1 和 CEO 通过公开读接口取数。健康状态的每日更新也走 App 2。按工作区与事件消费键幂等，重复事件及乱序事件不得减少成员或覆盖人工命名。
5. 旧表保留到观察期结束。回滚前暂停新消费，通过保留的旧 ID 和事件位置将切换后的兼容字段同步回旧表，再恢复旧读写。只有新端支持的人工批注与多源成员继续保存在新表。退役旧表需要另行确认。

## 故事线验收

同一批输入乱序、重放，生成相同标签与成员。人工命名与固定归属优先；没有新证据的重算不会移除成员。测试同时覆盖同义议题、同名异义议题及相互独立的文档，避免把无关内容归入同一条线。端到端对照一条 App 1 议题、一条 CEO 读取和一个重复 outbox 事件。

迁移的人工决策是是否同意本地库按以上证据规则、逐行保留 UUID 并切换写入职责。本阶段尚未复制或修改历史谱系。

## 执行记录（2026-12-07，用户确认"核对无差异后切换"）

本地开发库执行结果：

| 步骤 | 结果 |
|---|---|
| 迁移 `content-library/migrations/013-storylines.sql` | 执行两遍，幂等。新表 `content_storylines`、`content_storyline_members` 已开 FORCE RLS |
| `lineage-backfill.ts`（dry-run） | 盘点 1,021 / 1,021 可唯一归属；对账 0 差异，未提交 |
| `lineage-backfill.ts --apply` | 锁住旧表写入后回填 1,021 条故事线、1,021 个成员，分布在 3 个工作区；对账 0 差异后提交。重复执行仍为 0 差异 |
| `--verify` | 只读复核通过 |

对账内容：按工作区 + scope 核对计数；双向 EXCEPT 逐行比对 ID、工作区、scope、名称、出生会议、健康状态、最后活跃、原始链 JSON、mention_count、创建与更新时间；逐成员比对会议、角色、决策和顺序。

写入切换：

- 议题谱系计算（App 1）只计算，按工作区分组后调用 App 2 的 `ingestTopicLineage()` 写入。全局（scope 为空）计算不再跨工作区去重。
- 每日健康降级改为调用 App 2 的 `decayStorylineHealth()`。
- 读方（App 1 议题谱系接口、Wiki 知识轴、CEO Compass 提示词）改读公开视图 `v_content_storyline_lineage`，字段与旧表同形。CEO 读取额外限定本工作区。
- 静态测试保证没有代码再写 `mn_topic_lineage`，并且只有 `content-library/storylines` 写新表。
- `mn_topic_lineage` 保留，不再更新；切换后 `--verify` 出现差异属预期。

与草案的差异：

- 第 4 步原计划经 outbox 异步消费。实际采用与 P0.7 `ingestFacts` 相同的同步公开写入接口。原因：议题数据来自 App 1 自己的节点和关系表，App 2 无法单独从 `meeting.analyzed` 事件重算。写入接口按身份键幂等、成员只增不减，以后改挂 outbox 消费者时不需要改数据。
- 文档成员（`source_kind = 'document'`）的表结构和合并规则已就位，但还没有接入 `doc.ingested`。等 P4.5/P4.6 有使用场景时再接。

回滚：先停写入，执行 [lineage-rollback.sql](../../api/scripts/knowledge/lineage-rollback.sql) 把兼容字段同步回旧表，再 revert 读写代码。退役旧表需另行确认。
