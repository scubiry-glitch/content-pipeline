# ADR-006 执行进度

> 计划：[006-execution-plan.md](./006-execution-plan.md) · 租户隔离线：[006-tenancy-track.md](./006-tenancy-track.md)
> 当前 Phase：5（Phase 4 已于 2026-12-07 合入 main @ `f84ee9f5`；分支 `feat/adr006-p5`） · 下一个 goal：**P5.5 旧引擎退役（需你确认）**；等待用户的项：P1.9、P3.3、P3.4、P4.5 冒烟、P5.4 连续 3 天记录（P5.2 已于 12-08 复评，见日志）

## 待用户决定

1. **ADR-005 默认模式切换**：是否 / 何时把默认运行模式切为 `staged`（建议按 P1.9 先在单个 workspace 试点 + L2 抽样后再切）。
2. **ADR-005 L2 关系人工抽样验收**：ADR-005 Phase 2 目标准确率 ≥85% 尚未人工抽样（将结合 P0.10 / P1.9 抽样 30 条请用户标注）。
3. **`MN_PERSON_ROSTER` 开关**：代码已支持 scope 级花名册，是否默认开启待用户决定。
4. **ADR-005 自定阈值确认**：中风险 L2 门槛 0.6、风险复核加权 1.5、slipped/chronic 阈值、consensus 打分系数、CEO 决策文本匹配 0.6、回填单价默认值。
5. ~~**ADR-005 定时任务可删除**~~：已于 2026-12-07 删除 `scheduled-task:203a6d7c-8f44-4284-a8c2-bce753f7dea4`。
6. ~~**P0.10 每周规划耗时**~~：用户已自报「碎片式规划，动态调整议题优先级」，已写入 `WHY.md`；30 条 L2 关系统计抽样留待 P1.9 试点跑量后重跑 `why-baseline.ts` 补齐。

## 基线

- 记录于 2026-12-07（HEAD = `94918384`，worktree `/Users/oz/website/content-pipeline-adr006`，分支 `feat/adr006-p0`）
- 全量测试 `cd api && npx vitest run`：**108 个测试文件全部通过，1018 个用例全部通过，0 失败**（耗时 2.35s）。
- 本地开发库：可连接（`postgres@author`，`public` schema 共 159 张表）。

## Goals

| Goal | 状态 | 提交 | 备注 |
|---|---|---|---|
| P0.0 基线与收口 | ✅ | `afbb351d` | worktree + `.env` + 依赖就绪；全量 108 文件 / 1018 用例全绿；本地库可连；ADR-005 定时任务已确认 `enabled=false` 可删 |
| P0.1 租户隔离盘点 + 守卫测试 | ✅ | `1a9b6231` | 159 表盘点完成：72 合规（均 fail-open）、17 全局白名单、70 项 `KNOWN_GAPS`（覆盖 ADR §3.5 全 8 表）；守卫测试 `rls-guard.db.test.ts` 4/4 通过 |
| ~~P0.2~~ | ➡️ | | 移到隔离线 T4 |
| ~~P0.3~~ | ➡️ | | 移到隔离线 T1 |
| P0.4 事务性 outbox | ✅ | `ad971770` | 迁移 `045-kernel-outbox.sql`（本地库执行两次验证幂等，两表带 `workspace_id NOT NULL` + `FORCE RLS`，P0.1 守卫 0 新增违规）；`api/src/kernel/events/` 实现 `publish`/`claimAndProcessOnce`/`subscribe`（SAVEPOINT 回滚 + 指数退避 + `dead_letter` + LISTEN 唤醒）；5 单测 + 4 真库集成测试全绿 |
| P0.5 事件迁移 + advisory lock | ✅ | `3739afc5` | 新增 `OutboxEventBus`（同进程 shim + 持久化 outbox）；`meeting-notes` 与 `content-library` 的 `adapters/pipeline.ts` 接入 outbox；`stagedRunner` 发出 `mn.relation.changed` + `meeting.analyzed`；`WorkspaceLock` 叠加 `pg_advisory_xact_lock(hashtext('mn:'\|\|key))`；跨进程集成测试 + 原单测 35/35 全绿 |
| P0.6 解环（App 1 不 import CEO） | ✅ | `1485a06c` | 删除 `meeting-notes/l3/propagation.ts` 对 `ceo/l4/dirty.js` 的直接 import；新增 `ceo/l4/subscriber.ts` 经 `OutboxEventBus` 订阅 `mn.relation.changed` 驱动 `markCeoL4Dirty` 并在 `CeoEngine` 自动注册；`grep -rn "ceo/" api/src/modules/meeting-notes` 0 代码 import；`ceo-l4` + `l3-propagation` 25/25 通过 |
| P0.7 content_facts 写入接口 | ✅ | `78efb875` | `content-library/index.ts` 公开 `ingestFacts(tx, workspaceId, facts, source)`（含去重、实体解析、taxonomy 校验、同源清理）；`persistClaudeFacts.ts` 与 `stage3.ts` 改为调用该接口（同时消除 `wikiFrontmatter` 跨模块内部 import）；`meeting-notes` 中 `INSERT/DELETE content_facts` 0 残留；等价性快照 + staged 28/28 通过 |
| P0.8 跨模块静态契约测试 | ✅ | `94dda69a` | 新增 `api/tests/unit/architecture/module-contracts.test.ts`（3 条静态守卫）：跨模块内部 import ratchet 白名单 **15** 处（≤16，补齐 `run-routing/index.ts` 并收口 7 处直连）；跨模块 SQL 写表 ratchet 白名单 **5** 处（`content_facts` 0 违规）；`kernel/` 零容忍依赖 `modules/`；已手动注入违规 import 验证 RED 后撤回恢复 3/3 绿 |
| P0.9 巨型文件护栏测试 | ✅ | `b6b678b2` | 新增 `api/tests/unit/architecture/file-size-guard.test.ts`：硬上限 `meeting-notes/router.ts ≤ 5074`、`runs/runEngine.ts ≤ 2986`、`content-library/ContentLibraryEngine.ts ≤ 3000`；400 行软告警当前 44 文件（`kernel/` 0 超限）；全量测试 **115 文件 / 1042 用例全绿（0 失败）** |
| P0.10 WHY 基线补测 🧑💰 | ✅ | `HEAD` | 已新增可重复只读脚本 `api/scripts/metrics/why-baseline.ts` 并实测填入 `WHY.md`（`staged` 中位 1m 8s、引文中位 88.9%/均值 75.0%、承诺终态 1.6%/非默认 9.3%、L2 总数 2 条 / proposed 0%）；用户已自报每周规划现状「碎片式规划，动态调整议题优先级」；已导出 [006-p010-l2-sample.md](./006-p010-l2-sample.md)（30 条统计抽样在 P1.9 跑量后重跑补齐） |
| P1.1 kernel/ 搬家 | ✅ | `17a5d141` | 建立 `api/src/kernel/{workspace,events,contracts,wiki}/`；迁入 `withWorkspace`、`WorkspaceLock`、`createWorkspaceGuard`（`ceo/workspaceGuard.ts` 改为调用内核，旧路径保留 re-export）；增强 `module-contracts.test.ts` 校验 `kernel/` 四子域及零依赖 `modules/routes/services`；全量 115 文件 / 1042 用例全绿 |
| P1.2 私有别名表 content_entity_aliases | ✅ | `4dcb70ad` | 迁移 `046-content-entity-aliases.sql`（本地库两次执行幂等，`workspace_id NOT NULL` + `FORCE RLS`，P0.1 守卫 0 新增违规）；新增 `entityAliases.ts` 并接入 `EntityResolver`（有 `workspaceId` 时绝不写回 `content_entities.aliases`，读路径显式按 `workspace_id` 合并）；真库跨租户别名隔离测试 + RLS 守卫 8/8 通过 |
| ~~P1.3~~ | ➡️ | | 移到隔离线 T3 |
| P1.4 ViewMeta + v_* 追加列 | ✅ | `48f28dc6` | 在 `kernel/contracts/viewMeta.ts` 定义 `ViewMeta` 与 `buildViewMeta()`；迁移 `047-l3-views-view-meta.sql`（本地库两次执行幂等）在 8 个 `v_*` 视图末尾追加 `display_state`、`proposed_relation_count`；App 1 公开 `readL3View()` 返回 `{ items, meta }`；`view-meta` + `ceo-read-contract` + `ceo-l4` 29/29 通过 |
| P1.5 memberHash + dependsOnIds | ✅ | `9af61030` | 迁移 `048-ceo-l4-incremental.sql`（幂等追加 `member_hash` / `depends_on_ids` / `basis_changed`）；新增 `ceo/l4/incremental.ts` 并接入 `handleCeoRun` 与 `l4/subscriber.ts`；单测覆盖输入不变 0 次 LLM、局部变化只重算受影响部分、依赖撤回展示「依据已变化」（28/28 通过） |
| P1.6 Stage 5 修复 + wiki 原子写盘 | ✅ | `e27b51b9` | 升级 `stage5.ts` 宽松 JSON 修复 + `buildTemplateNarrative` 模板兜底（10 种畸形 LLM 输出均零报错降级）；将 `wikiFrontmatter` 与 `writeFileAtomic`（临时文件+`fsync`+`rename`，异常自动清理）迁入 `api/src/kernel/wiki/`，同时把跨模块内部 import 白名单从 15 收紧至 **10**；32/32 测试全绿 |
| P1.7 /api/v1 契约 + 跨域认证 | ✅ | `2f9f7f22` | 新增独立 `/api/v1` 契约路由（`meetings`、`meetings/:id`、`ledger/:kind`、`ceo/rooms/:room/summary`，全带 `ViewMeta` 与显式 `workspaceId`）；`auth.ts` 支持 `Authorization: Bearer`；`corsConfig.ts` 支持 `CORS_ALLOWED_ORIGINS` 白名单；`webapp/src/api/client.ts` 支持 `VITE_API_BASE` + Bearer；OpenAPI 快照 + 跨域模拟冒烟 8/8 通过 |
| P1.8 legacy 引擎物理隔离 | ✅ | `cbe3b584` | 将 `oneshotRunner`、`claudeCliRunner`、`persistClaudeAxes`、`persistClaudeFacts` 迁入 `meeting-notes/runs/legacy/`，原路径保留 1 行兼容 re-export；在 `module-contracts.test.ts` 新增规则 4 禁止 `runs/staged/**` 与 `kernel/**` 引用 `runs/legacy/**`；全量测试 **120 文件 / 1073 用例全绿（0 失败）** |
| P1.9 staged 试点 + L2 抽样 🧑💰 | 🟡 | `HEAD` | 已选定管理员 `Default`（`61307c1b-f493-45d2-803d-1250ad26c14c`）为试点工作区；`modePolicy.ts` 新增 `MN_STAGED_PILOT_WORKSPACES` 按工作区启用 `staged` 并写入本地 `api/.env`；顺手修复 `/api/v1/meetings` 改读 `v_mn_meeting`；本地复测：试点开始后 1 场新会议完成 staged，工作区已有 76 条 L2；待积累 ≥5 场新会议后重跑 `why-baseline.ts --sample 30` 供人工标注 |
| P2.1 routes/ 拆壳 + 前端 shared/ | ✅ | f13fe9f6 | 已合入 main |
| P2.2 议题视图后端 | ✅ | 7c3a233b | 已合入 main |
| P2.3 议题视图前端 | ✅ | 9a9256f6 | 已合入 main |
| P2.4 人物单页 | ✅ | 8c9b9c16 | 已合入 main |
| P2.4 补充 · 会议身份依据 | ✅ | 本分支 | 人物档案、参会复核共用原文版本及当前绑定校验。解析补录原稿标签，确认时保留出处，可单独登记参会或确认长期花名。同工作区内按需生成候选。已用本机历史清单只读回放并通过独立 PostgreSQL 的确认、重试、改绑、换稿和隔离测试。 |
| P2.5 内联复核 + 数据源指示条 | ✅ | 15c4c96f | 已合入 main |
| P3.1 每日焦点 / 每周复盘 | ✅ | `ca578c2e`、`7dc968a7` | 已合入本地 main。按会议证据与截止日选取，同场同一交付保留多份依据，周复盘按悉尼自然周汇总。 |
| P3.2 保密分级 + 外发门禁 | ✅ | `ca578c2e` | 已合入本地 main。规划与导出继承所用账本和会议依据中的最高保密级别。 |
| P3.3 飞书每日推送 🧑 | 🟡 | bb01ce03 | 测试卡已投递；群内实际收件待确认 |
| P3.4 规划页面 | 🟡 | `eb092c1c`、`ffd9b36d` | 本周目标、交办、回看和办结已接入本地 main。作战室和门户共用本周安排。每周规划是否在 30 分钟内仍待实际试用。 |
| P4.1 领域骨架 | ✅ | `2333dbd6` | 三级 UUID、改名留别名、奠基文档保护；本地迁移两遍，数据库与隔离守卫 5/5 通过 |
| P4.2 Facet + 待确认主体队列 | ✅ | `36284853` | 项目 / 城市 / 参与方文档筛选，主体首次出现进入所属工作区队列，重复观测保留人工决定。API 回归 1085/1085。 |
| P4.3 多源轻量 L1 入库 | ✅ | `85fd9fd6` | PDF、DOCX、PPTX 夹具；实际 multipart 上传、带定位的 L1、同工作区 SHA-256 去重以及同事务 doc.ingested。127 个测试文件、1090 个用例通过。 |
| P4.4 lineage 归属转移 + 故事线 🧑 | ✅ | `e485fbdd` | 用户确认后在本地库回填 1,021 条（3 个工作区），逐行与逐成员对账 0 差异后切换为 App 2 单写；旧表只读保留。见[执行记录](./006-lineage-transfer.md#执行记录2026-12-07用户确认核对无差异后切换) |
| P4.5 能力×项目矩阵 + 深链 | 🟡 | `1b7c2eb1` | 矩阵接口 + 快照测试、文档↔能力标注（迁移 014）、前端 `/knowledge/matrix`、App 1 项目轴 ↔ 矩阵双向深链已完成；本地库暂无能力节点和项目标注，往返跳转的手动冒烟待用户确认 |
| P4.6 跨源检索 + 共识分歧图 | ✅ | | `/search`（文档、会议、事实、专家知识，结果带来源与工作区，显式租户过滤）与 `/consensus`（按主体+谓词归组，共识 / 分歧 / 单一来源，专家知识作为评注）；跨租户集成测试通过；本地实测检索 0.3–0.6 秒。旧 `CrossSourceSearch` 无租户过滤，已标记废弃（无调用方） |
| P5.1 因果 A | ✅ | `59b047fd` | 线内：按时间排步骤，同一时刻视为同时，相邻步骤连边（再次提起 / 促成决策 / 关闭），带间隔天数。域内（一个 scope 的故事线）：链式 / 并列 / mixed / single，单点线不参与判定。接口 `/storylines/:id/causality`、`/causality/domain`，不落库。本地 1,021 条历史线都只有 1 个事件，现阶段域判定均为 `insufficient`，需等新会议积累多事件的线 |
| P5.2 因果 B 💰 | ✅ | `7651b93b` | 机制解释只解释因果 A 已有的边，按 memberHash 缓存（迁移 015）；`POST /storylines/:id/causality/explain`、`GET /causality/domain/graph`（只读缓存，不调 LLM）。真实评估（5 次调用，第二遍 5 条全部命中缓存、0 次调用）：9 条候选边全部是同一场会议与随后导入的会议纪要（间隔 0–2.4 小时），不是因果；因此 P5.1 加了 12 小时同步窗口，之后本地没有真正跨会议的故事线，机制解释质量待新会议积累后复评（`scripts/knowledge/causality-eval.ts`） |
| P5.3 CEO 融合 App 2 | ✅ | `891e7461` | App 2 新增 CEO 知识简报公开接口：能力空洞（矩阵里别处有、本项目没有）、外部佐证（非会议文档事实，按 signal_tier）、专家反馈闭环（调用 / 评分 / 人工反馈 / 内容生产质量 + 框架内心智模型在本工作区的命中率）。CEO 提示词上下文与罗盘提示词接入，新增 `GET /ceo/knowledge-brief`。契约规则 5：CEO 不直接查 content_* 表、只 import content-library/index。本地实测 55 ms：外部佐证 10 条、活跃专家 10 位、空洞 0（尚无能力树） |
| P5.4 7 维 pipelineQC | 🟡 | (本次提交) | 7 个维度纯代码打分（不调 LLM）：运行成功率、数据新鲜度、关系复核积压、关系证据覆盖、承诺状态明确率、故事线引用完整性、文档结构化覆盖；ok 处 100 分、warn 处 60 分，线性、截断；总分取有数据维度的均分，总状态取最差。迁移 016 `content_qc_daily`（每工作区每天一行，重跑覆盖当天）；每天 04:15（悉尼）自动运行，`QC_DAILY=0` 关闭、`QC_DAILY_CRON` 改时间；`GET /qc/daily`、`POST /qc/run`；前端 `/knowledge/qc`；手动脚本 `scripts/knowledge/pipeline-qc.ts`。第 1 天（2026-12-07）：主工作区 `61307c1b` 97 分，6 项正常，文档结构化 45%（注意）。验收要求连续 3 天本地运行，待 12-08、12-09 自动运行后补记再改 ✅ |
| P5.5 旧引擎退役 🧑 | ⏸ | | 前置条件 P1.9 未满足，只做了只读盘点：重要会议仍走 `legacy/claudeCliRunner`，`mn_cross_axis_links` 仍被 `renderMultiDim` 读取；目前只有 `mn_mental_model_hit_stats` 可以删。顺序、备份命令和验收见 [006-p55-retirement-plan.md](./006-p55-retirement-plan.md)。未删除任何代码或表 |
| P5.6 目录清理 | ⏸ | | 依赖 P5.5。已盘点 `lib/`、`libs/`、`utils/` 的文件和引用数，方案见同一文档 |

## 租户隔离线

> 🚧 **门槛**：T1–T5 全部 ✅ 之前，不接入第二个真实用户、不开放注册、不交付私有部署。
> 门槛状态：**未解除**

| Goal | 状态 | 提交 | 备注 |
|---|---|---|---|
| T1 请求级中间件 + 后台统一入口 | ⬜ | | 原 P0.3 |
| T2 content-library 5 表补齐隔离 | ⬜ | | 原 P1.2 隔离部分 |
| T3 expert-library 3 表补齐隔离 | ⬜ | | 原 P1.3 |
| T4 fail-closed + app_user 🧑 | ⬜ | | 原 P0.2 |
| T5 双租户端到端门槛验收 🧑 | ⬜ | | |

## 日志

- 2026-12-07 计划创建。
- 2026-12-07 租户隔离拆成独立线（用户确认）：主线 41 → 38 个 goal，隔离线 5 个 goal；P0.4 / P1.7 / P0.10 前置调整。
- 2026-12-07 P0.0 ✅ 建 worktree `feat/adr006-p0`，全量测试 108 文件 / 1018 用例全绿，本地库 `postgres@author`（159 表）可连，ADR-005 收尾项与定时任务状态已登记。
- 2026-12-07 P0.1 ✅ 租户隔离盘点与守卫测试 `api/tests/integration/tenancy/rls-guard.db.test.ts`（4 用例通过）；159 表中 72 合规（fail-open）、17 全局白名单、70 项 `KNOWN_GAPS`。
- 2026-12-07 P0.4 ✅ 迁移 `045-kernel-outbox.sql`（本地库幂等验证 + 通过 P0.1 RLS 守卫）；`api/src/kernel/events/` 事务性 outbox（5 单测 + 4 真库集成测试全部通过）。
- 2026-12-07 P0.5 ✅ `OutboxEventBus` 接入 `meeting-notes` / `content-library`，`stagedRunner` 发布 `meeting.analyzed` + `mn.relation.changed`，`WorkspaceLock` 升级 `pg_advisory_xact_lock`（跨进程集成测试 + 原锁/传播单测 35/35 全绿）。
- 2026-12-07 P0.6 ✅ 解除 `meeting-notes` → `ceo` 反向 import；新增 `ceo/l4/subscriber.ts` 订阅 `mn.relation.changed` 并接入 `CeoEngine` + `OutboxEventBus`（`ceo-l4` + `l3-propagation` 25/25 全绿）。
- 2026-12-07 P0.7 ✅ `content-library` 公开 `ingestFacts()`，App 1 两处 `content_facts` 写入（`persistClaudeFacts.ts` / `stage3.ts`）全部迁移（等价性快照 + staged 28/28 全绿，0 残留 SQL 写入）。
- 2026-12-07 P0.8 ✅ 新增 `api/tests/unit/architecture/module-contracts.test.ts`：跨模块内部 import 白名单收紧至 15 处（≤16），跨模块 SQL 写表白名单 5 处，`kernel/` 零依赖 `modules/`（含违规注入 RED 验证，3/3 全绿）。
- 2026-12-07 P0.9 ✅ 新增 `api/tests/unit/architecture/file-size-guard.test.ts`（`router.ts ≤ 5074` / `runEngine.ts ≤ 2986` / `ContentLibraryEngine.ts ≤ 3000`，400 行软告警 44 文件、`kernel/` 0 超限）；全量回归 **115 文件 / 1042 用例全绿**。Phase 0 自动 goal 全部完成，暂停于 `P0.10 🧑💰` 与 Phase 0 出口验收。
- 2026-12-07 P0.10 ✅ 已删除停用的 ADR-005 定时任务；实现并运行只读脚本 `api/scripts/metrics/why-baseline.ts`，系统实测基线与用户自报每周规划现状均已填入 `WHY.md` 并导出 `03-architecture/ADR/006-p010-l2-sample.md`。Phase 0 全部达标，合入 `main`。
- 2026-12-07 P1.1 ✅ 建立 `api/src/kernel/{workspace,events,contracts,wiki}/`，迁入 `withWorkspace`/`WorkspaceLock`/`createWorkspaceGuard`，旧路径保留 re-export，全量回归 115 文件 / 1042 用例全绿。
- 2026-12-07 P1.2 ✅ 新增 `content_entity_aliases`（`046-content-entity-aliases.sql`，FORCE RLS + 幂等）与 `entityAliases.ts`，`EntityResolver` 私有别名不再污染公共主体（真库隔离测试 + RLS 守卫 8/8 全绿）。
- 2026-12-07 P1.4 ✅ `kernel/contracts/viewMeta.ts` + 迁移 `047-l3-views-view-meta.sql`（8 个 `v_*` 视图末尾追加 `display_state`/`proposed_relation_count`，幂等验证）+ App 1 `readL3View()`（29/29 全绿）。
- 2026-12-07 P1.5 ✅ CEO L4 增量更新（`048-ceo-l4-incremental.sql` + `ceo/l4/incremental.ts`）：`memberHash` 命中跳过 LLM、`dependsOnIds` 精准失效与「依据已变化」提示（28/28 全绿）。
- 2026-12-07 P1.6 ✅ Stage 5 叙述容错解析 + 模板兜底（10 种畸形输出全通过）；`wikiFrontmatter` + `writeFileAtomic` 迁入 `api/src/kernel/wiki/`，跨模块内部 import 白名单进一步收紧至 10 处（32/32 全绿）。
- 2026-12-07 P1.7 ✅ 新增 `/api/v1` 独立契约路由 + OpenAPI 快照测试 + `Authorization: Bearer` 认证 + `CORS_ALLOWED_ORIGINS` 白名单 + `webapp` `VITE_API_BASE` 透传（8/8 全绿，含模拟跨域主链路冒烟）。
- 2026-12-07 P1.8 ✅ 将 4 个旧引擎文件物理隔离至 `runs/legacy/`（原路径保留 re-export），静态契约新增规则 4 禁止 `runs/staged/**` 与 `kernel/**` 引用 legacy；全量回归 **120 文件 / 1073 用例全绿**。Phase 1 自动项全部收口，暂停于 `P1.9 🧑💰` 试点与 Phase 1 出口验收。

## P0.1 租户隔离盘点（2026-12-07，共 159 张 public 基表）

| 分类 | 数量 | 说明 |
|---|---|---|
| 已合规（`workspace_id NOT NULL` + `FORCE RLS`） | 72 | 全部策略当前为 **fail-open**（`current_setting('app.workspace_id', true) IS NULL` 放行，留待隔离线 T4 切 fail-closed） |
| 全局白名单（系统 / 认证拓扑 / 公共字典） | 17 | `migrations`, `checkpoint_*`(4), `users`, `user_identities`, `auth_sessions`, `auth_audit_log`, `workspaces`, `workspace_members`, `taxonomy_domains`, `taxonomy_audit_log`, `compliance_rules`, `sensitive_words`, `source_authority`, `translation_cache` |
| `KNOWN_GAPS`（不合规业务表，ratchet 只减不增） | 70 | 按模块汇总见下表（已覆盖 ADR §3.5 全部 8 张核心表） |

### `KNOWN_GAPS` 按模块盘点

| 模块 | 表名 | `workspace_id` | RLS | fail-open | 归属计划 |
|---|---|---|---|---|---|
| `content-library` (核心 5) | `content_entities`, `content_facts`, `content_beliefs`, `content_entity_relations`, `content_production_log` | 缺失 | OFF | 否 | 隔离线 T2 |
| `content-library` (附属 5) | `content_entity_merge_candidates`, `content_keyword_relations`, `content_synthesis_cache`, `content_topic_enrichments`, `task_purpose_docs` | 缺失 | OFF | 否 | 隔离线 T2 / 后续清理 |
| `expert-library` (核心 3) | `expert_knowledge_sources`, `expert_invocations`, `expert_feedback` | 缺失 | OFF | 否 | 隔离线 T3 |
| `expert-library` (旧表 3) | `expert_library`, `expert_task_assignments`, `experts` | 缺失 | OFF | 否 | 隔离线 T3 / 后续清理 |
| `meeting-notes` (有列缺 RLS · 2) | `mn_relations`, `mn_name_ignore` | NOT NULL | OFF | 否 | 补开 RLS（隔离线 T2/T4 顺带） |
| `meeting-notes` (可空缺 RLS · 4) | `mn_unresolved_mentions`, `mn_people_merge_candidates`, `mn_people_not_same`, `mn_people_backup_20261206` | NULLABLE | OFF | 否 | 隔离线 / 备份表待清 |
| `meeting-notes` (缺列缺 RLS · 8) | `mn_topic_lineage`, `mn_model_hitrates`, `mn_consensus_tracks`, `mn_concept_drifts`, `mn_external_experts`, `mn_meeting_participants`, `mn_meeting_shares`, `mn_merge_log` | 缺失 | OFF | 否 | 隔离线 / P4.4 迁移 |
| `ceo` (1) | `ceo_l4_dirty` | NULLABLE | OFF | 否 | 隔离线 T4 前收口 |
| `assets / archive` (12) | `asset_ai_analysis`, `asset_content_chunks`, `asset_deep_analysis`, `asset_directory_bindings`, `asset_embeddings`, `asset_library`, `asset_quotes`, `asset_themes`, `asset_tracked_files`, `archive_ingest_runs`, `archive_raw_record_paths`, `archive_raw_records` | 缺失 | OFF | 否 | 隔离线 / 经主表 `assets` 关联 |
| `core / studio` (27) | `ai_task_recommendations`, `blue_team_reviews`, `draft_edits`, `draft_generation_progress`, `draft_intermediate_versions`, `draft_revision_progress`, `draft_revisions`, `keyword_stats`, `outline_comments`, `outputs`, `pipeline_tasks`, `production_tasks`, `question_decisions`, `recommendation_logs`, `report_hot_topic_relations`, `reports`, `research_annotations`, `research_reports`, `rss_fetch_logs`, `sentiment_analysis`, `task_archives`, `task_logs`, `task_queue`, `task_review_progress`, `themes`, `web_search_results`, `workflow_rules` | 缺失 | OFF | 否 | App 4 后续阶段 |
- 2026-12-07 Phase 4 快进合入 main（`f84ee9f5`），main 已按锁文件安装新增依赖；Phase 5 开分支 `feat/adr006-p5`。
- 2026-12-07 P5.2 真实评估前，用 `causality-eval.ts --recompute` 对 scope `c0c7a625…`、`9e92d4c2…` 重算议题谱系（无 LLM，只增不减），各写入 200 条故事线。
- 2026-12-07 23:50 Phase 5 合入 main（`d9459af7`），API 已重启。默认工作区 5 场新会议（11-23～11-25）随全量补跑以 staged 跑完，全部成功。新建项目「贵阳旅居」（`d2d9ffa9`），按标题或「旅居/贵阳」出现 ≥10 次自动挂了 17 场会议（10-15～11-26）。不调 LLM 重算议题谱系，得到 0 条故事线，原因有两个：① 开放问题只在项目级运行时才写入 scope_id，这 17 场的 142 个问题 scope_id 都为空；② 跨会议合并只用精确文本匹配，全库 1,625 个问题里 1,579 个只出现 1 次，这 17 场的问题之间 trigram 相似度没有超过 0.3 的。而人工看能找到同一条线，比如 11-13「C 端上线核心亮点选哪个」与 11-26「1 月 1 日上线发布会讲什么、差异化亮点」。结论：P5.1/P5.2 的评估真正卡在问题去重要改成语义合并，而不是缺会议
- 2026-12-07 故事线语义合并上线（迁移 017；`storylines/semanticMerge.ts`；`scripts/knowledge/storyline-semantic-merge.ts`）：① 项目重算时，绑定会议的会议级问题也算进来（该会议已有挂在本项目下的问题时只用那些）；② 每个项目 1 次 LLM 分组（代码校验：id 合法、不重复、跨 ≥2 场会议），按问题集合 hash 缓存，会议运行时只读缓存、不调 LLM；③ 合并线身份键 `sem:<锚点问题>`，被吸收的单条线标 `merged_into`、不删除，视图只露出未吸收的线。「贵阳旅居」实测：1 次调用（glm-5.3-flash，34 秒）得到 12 组，跨会议的线从 3 条增到 13 条（如「1 月 1 日上线内容与亮点」11-13 → 11-26、「VR 拍摄落地与费用模式」11-05 → 11-13 → 11-16），重跑命中缓存 0 次调用。已知问题：同一场会议的逐字稿和纪要被当成两场（11-26 的两条线因此虚报“2 场”）；`meeting_clean` 等无日期测试文档会混入。全量测试 143 文件 / 1,152 用例全绿
- 2026-12-08 同一场会议识别（迁移 meeting-notes 047 `mn_meeting_same_as`；`dedupe/sameMeeting.ts`；`scripts/meetings/same-meeting-detect.ts`，确定性规则，无 LLM）：重复导入（5 字片段 Jaccard ≥ 0.9，不限日期）、分段（包含度 ≥ 0.95）、同日不同转写（包含度 ≥ 0.8）、同一录音（标题时间戳精确到秒相同，包含度 ≥ 0.5）、逐字稿 + 纪要（同日同标题核心、非通用会议名）。默认工作区 297 份会议文档里 61 份归到同一场（重复 34、分段 12、同日标题 10、同一录音 4、同日相似 1），抽查无误判。议题谱系先映射到规范会议再计数；已有成员按映射改写并合并重复（护栏 2 唯一例外，更正身份不删证据）；语义组应用时复查跨 ≥2 场、组解散后旧合并线被锚点收起。「贵阳旅居」跨会议的线 13 → 11 条，去掉的 2 条正是逐字稿 + 纪要虚报的。全量 145 文件 / 1,161 用例全绿
- 2026-12-08 会议每日整理（迁移 meeting-notes 048 `mn_hygiene_daily`；`hygiene/dailyHygiene.ts`，挂在 meeting-notes scheduler，每天 04:00 悉尼，排在 04:15 pipelineQC 之前；`MN_HYGIENE_DAILY=0` 关闭；手动 `scripts/meetings/daily-hygiene.ts`）：逐工作区依次做 ① 同场会议识别 ② 通用会议名按摘要起标题 ③ 全部有会议的范围重算议题谱系 + 语义合并，各步独立容错，结果按工作区 / 天写一行。首次真跑 3 个工作区全部 ok、10 次 LLM、约 2 分钟；第二次同日重跑 1 次 LLM、5 秒（语义分组命中缓存）。默认工作区 30 个范围，跨会议的线 190 条。修了一个回归：标题按摘要改名后录音时间戳没了，“同一录音”规则失效（61 → 56）；识别改用 `metadata.originalTitle`，恢复 61，加了回归测试
- 2026-12-08 重复文档不再重复分析（`dedupe/duplicateGate.ts`，接在 `runEngine.enqueue`）：单场会议、非手动触发时，若该文档是同一场会议的重复件且规范文档已有分析结果，直接返回 `duplicate-of:<规范id>`，上传接口把该文档标为 `duplicate`。先查映射表，查不到现场检测（约 1.7 秒）。手动“重新分析”不拦；`skipDuplicateMeetings` 可强制开 / 关；`MN_SKIP_DUPLICATE_MEETINGS=0` 整体关闭。真实库核对：61 份重复件中 59 份会被跳过（另 2 份的规范文档还没分析），规范文档一份都不拦
- 2026-12-08 P5.2 复评（`causality-eval.ts --execute`，8 个跨会议线最多的范围，5 次 LLM，第二遍 5 条全部命中缓存、0 次调用）：带因果边的线 9 → 35 条，这次是真正跨会议的（间隔 1–14 天）。5 条线共 20 条边：置信度 ≥ 0.5 的 6 条（30%，如江苏银行“纪要梳理的合作事项 → 洽谈会决策” 0.75、内容预算“小方案为后续规划提供基础” 0.7），13 条模型明确写“证据不足”，没有编造。问题：① 输入只有事件元数据和短文本，证据太薄，是低分主因，下一步应把成员的问题 / 决议原文喂给解释；② 同一范围里仍有近义线没合并（「C端产品嵌入贝壳App呈现与入口」与「C端产品在贝壳App内如何呈现…」）；③ 逐字稿与隔几天才导入的智能纪要，内容不重合、日期不同，同场识别抓不到，被当成跨会议的“再次提及”
- 2026-12-10 A2.2 / A3.6 文档归属复核已接入知识库待归属页。全量计算项目和系列先例、展示例外、一次采用并回读；归档刷新保留分类。详见 [吸收计划的文档待归属复核](./006-absorption-plan.md)。
- 2026-12-10 CEO 房间信噪比审计落盘（`006-ceo-snr-audit-2026-12-10.md`，只读审计 + 计划，未改代码）：六个房间 33 个面板只有 6 个 hero；三项深入审计：① 生产 Mock 开关（`WorldShell` 常驻挂载，`Alt+M` 跨应用持久化，写路径不受约束）；② Tower 同一 `v_commitment_ledger` 有 0/7/14 天三套逾期宽限，查询失败显示「承诺均在掌控中」/ 责任清晰度 100%；③ Boardroom 4 个 P0（关切 PATCH 路径 404、三条写语句无 workspace 过滤、关切计数失败静默为 0、预读包重新生成失败不可见）。计划复核后修正三处：写路径不能复用 `wsFilterClause`（空 workspace 放行且含 shared）；G4 复用既有 `RunProgressPanel`；hero 与同房间其他面板 workspace 口径不一致（新增 P1-2）。用户确认第 11 节 22 项待决定全部按推荐，P0 四个 goal 在分支 `fix/boardroom-p0` 实施
- 2026-12-10 Mock A+C 完成（`fix/ceo-mock-prod-guard`，基于 `main`）：CEO 生产壳不再存在 Mock 假信号通道。**A**：`WorldShell` 移除 `MockToggleProvider` / `MockToggleBar`（真实用户原本可用右下角圆点、Alt+M 或 `localStorage` 键 `meeting-proto.forceMock` 把自己切到演示数据，写路径还不受开关约束）；CEO 侧新增 `apps/ceo/shared/useForceMock.ts` 恒返回 false，21 个房间组件的 `forceMock` 分支成为死代码（演示数据与分支清理属 B，另立 goal）。**C**：新增 `api/tests/unit/ceo/ceo-mock-boundary.test.ts`（5 用例，CI 只跑 `tests/unit`，因此守卫放在 api 侧扫描 webapp 源码）：`apps/ceo/**` 不得 import `prototype/**`、不得出现 `MockToggle*` 与 `meeting-proto.forceMock`、shim 必须恒 false 且所有引用者指向它。为满足边界守卫，把被 CEO 复用的两个原型工具搬出原型目录：`prototype/_useIsMobile.ts` → `shared/useIsMobile.ts`（12 处引用）、`prototype/meeting/_axisRegistry.ts` → `shared/axisRegistry.ts`（6 处引用，含注释与两处文档路径）；`webapp/tests/meeting-people-commitments.test.tsx` 的 `vi.mock` 路径同步更新且该用例通过。变异验证：重新挂载开关 + 让 shim 读 localStorage 时 4 个用例失败，恢复后全绿。全量 `api` 单测 1564 用例通过（基线 1559，新增 5）；`api` 与 `webapp` 的 `tsc --noEmit` 均通过；无 schema 变更。审计依据见 `fix/boardroom-p0` 上的 `03-architecture/ADR/006-ceo-snr-audit-2026-12-10.md` 第 5 节
- 2026-12-10 Mock B 完成（`fix/ceo-mock-prod-guard`）：CEO 各房间彻底删除演示数据兜底，面板在无数据时只显示空状态。**删除** 6 个 fixture 文件共 616 行（Balcony 88 / Boardroom 136 / Compass 66 / Situation 115 / Tower 107 / WarRoom 104）与 `apps/ceo/shared/useForceMock.ts` shim（14 行），移除 21 个房间组件里的 `forceMock` 分支与依赖项。**行为变化**：Tower `DeficitAlert` 改由 `/tower/deficit` 指标计算（原默认值填充）、`RhythmPulse` 统一用 `api.weeks`（不足 8 周补 0）、`index.tsx` 会后判断拆出 `loading|ready|failed` 三态、`CommitmentKanban` 卡片按钮改由 `c.id` 守卫；Balcony `RoiGauge` / `BalconyRhythm` / `SilenceRow` / `SelfPromiseList` 一律 `EmptyHint`，三个反思问题直接渲染 `ThreeQuestions`（原 `REFLECTIONS` 假文案块删除）；Compass 四个子组件（`Astrolabe` / `TimePie` / `DriftRadar` / `ProjectAtlasCard`）改为必填 props、`index.tsx` 无数据即空态；Situation `RubricMatrix` / `SignalWall` / `StakeholderHeatmap` 去 fixture 并自带空态，`index.tsx` 的 horizon tab 内联为纯 UI；WarRoom `ConflictThermo` / `FormationAnalysis` / `FormationMap` / `SandboxList` / `index.tsx` 同上，`SandboxList` 的卡点备注保留。**守卫扩展**：`ceo-mock-boundary.test.ts` 从 5 用例扩到 8，新增「不得 import fixture 模块」「不得存在 fixture 文件」「不得再出现 `FIXTURE` / `演示数据` / `示例数据`」三条；`room-panels.test.ts` 的 `timePanelsEnabled` 改为单参（`VITE_CEO_TIME_PANELS=1` 才开）。全量 `api` 单测 **210 文件 / 1567 用例通过**（A+C 后 1564，净 +3）；`api` 与 `webapp` 的 `tsc --noEmit` 均通过；无 schema 变更；原型目录（`webapp/src/prototype/meeting/**`）的 Mock 开关按计划保留，CEO 生产壳已与原型彻底断开（A 的边界守卫强制）。Relates: ADR-006 CEO 信噪比审计 · 第 5 节 B
- 2026-12-10 P0-G1 完成（`fix/boardroom-p0`）：关切「已回应 / 归档」请求从 `PATCH /concerns/:id`（后端未注册，点击必然 404）改为 `PATCH /concerns/:id/status`；失败时读取服务端 `error`/`message` 并显示，错误提示改为红色。新增 `api/tests/unit/ceo/boardroom-client-contract.test.ts`（4 用例）静态比对 Boardroom 前端请求与后端已注册路由，变异验证：去掉 `/status` 后 2 个用例失败。全量 210 文件 / 1563 用例通过（基线 209 / 1559 + 1 文件 4 用例），`webapp` `tsc --noEmit` 通过
- 2026-12-10 P0-G2 完成（`fix/boardroom-p0`）：`updateDirector` / `deleteDirector` / `updateConcernStatus` 签名改为 `(deps, workspaceId, id, …)`，三条写语句改为 `WHERE id = $n AND workspace_id = $m::uuid`；缺少 workspace 时服务层直接返回 `workspace required` 且不发任何查询，路由层缺 workspace 返回 400 `WORKSPACE_REQUIRED`，跨 workspace 的 id 返回 404。不复用 `wsFilterClause`（空 workspace 放行且含 shared workspace），shared 工作区的董事与关切保持「可见不可改」。前端改名/删除失败不再静默，显示服务端原因。新增 `api/tests/unit/ceo/boardroom-service.test.ts`（6 用例）。全量 211 文件 / 1569 用例通过；`api` 与 `webapp` 的 `tsc --noEmit` 均通过
- 2026-12-10 P0-G3 完成（`fix/boardroom-p0`）：`listConcerns` 不再把查询失败静默成 0。返回 `{ items, counts: ConcernsCounts | null, degraded, itemsDegraded, errors }`：计数查询失败时 `counts` 为 `null`（原来 `.catch(() => ({ rows: [] }))` 退化成全 0），列表查询失败时返回空数组并标记 `itemsDegraded`（原来整个请求抛错）。前端计数显示 `—`、新增降级提示条，空状态在降级时显示「关切查询失败」而不是「没有待回应的关切」。新增 4 个用例（`boardroom-service.test.ts` 共 10）。全量 211 文件 / 1573 用例通过；`api` 与 `webapp` 的 `tsc --noEmit` 均通过
- 2026-12-10 P0-G4 完成（`fix/boardroom-p0`）：预读包重新汇编不再「入队后失联」。新增 `hasDraftBrief(deps, workspaceId, scopeId?)`，判定条件与 `pipelines/prompts/index.ts` 的 `loadPromptCtx` 一致（`status='draft'`，scope 与 workspace 均可空）；`POST /briefs/regenerate` 入队前校验，无 draft 时直接返回 409 `NO_DRAFT_BRIEF` 与明确原因（非 UUID 的 scopeId 返回 400），不再入队后失败。前端复用 `shared/RunProgressPanel` 跟踪 run：成功后自动重取 `/briefs`，失败显示 `metadata.ceoResult.message` 或 `error_message`，去掉「约 30 秒后刷新可见」；网络/非 2xx 错误区分红色提示。新增 4 个用例（service 13 + contract 5）。全量 211 文件 / 1577 用例通过；`api` 与 `webapp` 的 `tsc --noEmit` 均通过。P0 四个 goal 全部完成，无 schema 变更；真实 SQL / RLS / 跨 workspace 端到端验证待本地数据库恢复
- 2026-12-10 G-P6 全房间契约守卫完成（`feat/ceo-contract-guard`）：把「前端调了后端没有的路由」变成 CI 能抓的错误。新增 `api/tests/unit/ceo/_clientContract.ts`（静态解析器）+ `all-rooms-client-contract.test.ts`（12 用例）。**路由侧**从 `api/src/server.ts` 递归解析、不写死前缀：跟随 `import { a as b }` 别名、barrel `export { … } from`、`fastify.register(createXxxRouter(), { prefix })` 前缀叠加、以及 knowledge 视图的本地 `register('<path>')` helper。**请求侧**覆盖六条通道：字面量 `fetch`、模板与字符串拼接（`${` 前不是 `/` 就截断、是 `/` 才归一成 `:param`）、裸变量就近回溯、四个封装函数的调用点（`planningApi.callV1`、`_apiAdapters.jsonFetch`、`SayDoAudit.request`、`EvidencePanels.useAtlasResource`）、JSX `endpoint`、`new EventSource`。**实测** 813 条已注册路由 / 145 个请求点 / 0 个 404 / 0 个无法解析，即存量契约缺口为 0，本项是防回归而非修 bug。唯一生产代码改动：`SayDoAudit.tsx` 把 `['lines','say-do'].map(p => request(p))` 拆成两次显式调用，否则路径藏在字符串数组里无法静态解析。守卫自带有效性断言：路由数 > 700（曾因 import 别名断链掉到 397）、请求点 ≥ 130、必须解析到 `PATCH /api/v1/commitments/:param/status`、六个房间的代表路由都在解析集内、每个登记封装函数至少被命中一次、能复现并区分 P0-G1 那类 404。全量 `api` 单测 **224 文件 / 1686 用例通过**（基线 1674，+12）；`api` 与 `webapp` 的 `tsc --noEmit`、`webapp` `vite build` 均通过；无 schema 变更。Relates: ADR-006 CEO 信噪比审计 · 第 11 节 D-P6
- 2026-12-10 scope kind 收口完成（`fix/kb-scope-kind`，基于 `main@cd83c627`）：按[分组、议题与故事线的概念模型](./006-concept-model-grouping-storyline.md)修正 PR #30 上线的两个功能。① 成员分组索引（`views/memberScopes.ts`）只收 `mn_scopes.kind` 为 `project` / `client` 的分组，旧主题容器（`topic`）与缺失 kind 的 scope 不进入泳道，成员没有分组时落「未标注分组」，不回退到旧主题；新增 `scopeKinds`，顺序固定为项目在前、相关方按名称。② 线泳道维度「主题 scope」改为「项目 / 相关方」：先项目后相关方，同类按成员数降序、同数按名称，道名带类型标记，tooltip 逐个标明分组类型。③ 会议问题用 scope 名补主体（`storylines/routingInputs.ts`）只扫描项目 / 相关方名称。API 新增 6 例（227 文件 / 1714 例通过），Webapp 泳道 7 例（全量 49 / 50，唯一失败的 `knowledge-operations` 用例在 `main` 上本就失败）；两端 `tsc` 通过。未量化：排除 topic 后挂载率的变化（本机无数据库）
- 2026-12-10 会议信号成员·第一步完成（`feat/kb-storyline-signals`，基于 `fix/kb-scope-kind@7103176c`）：故事线成员新增第四类「会议信号」（`meeting_signal`），一类成员 + 子类型 `signalType`（决议 / 假设 / 张力 / 可复用判断 / 承诺 / 反事实；风险 `mn_risks` 是 scope 级聚合、没有会议与日期，本轮不纳入）。本步只做**读路径与契约**，库里尚无信号成员，可单独上线；写入路径（候选加载 → 归线漏斗 → 持久化）是第二步，**必须在本步部署之后再上**——否则知识投影会把信号 ID 当文档 ID 去查资产表，整个接口报错。改动：① `storylines/signals.ts` 注册表（类型清单、来源表 / 会议列 / 正文列、摘要分节）。② 读路径全部按类型分流：投影 `sourceIdLists` 只把文档 / 讨论送去查资产、问题查账本，信号不查；节点证据按子类型查来源表，经 `v_mn_meeting` 做工作区隔离（6 张信号表没有 `workspace_id`），可撤销的信号只取 `node_status='active'`；线摘要按子类型进结论 / 判断 / 待核验分节（承诺 →「会议承诺」）；阶段叙事按子类型计数（「1 项决议」「1 个提问」）；泳道用候选上的 `scopeIds`，仍只认项目 / 相关方；因果证据读成员事件里的标题快照。③ 迁移 `034-storyline-signals.sql` 放开 4 张表的成员类型约束（幂等，已登记启动清单）；路由与 OpenAPI 枚举接受 `meeting_signal`。④ 前端：来源类型清单统一到 `apps/knowledge/sourceKinds.ts`，信号成员按子类型命名与分道，不再被显示成「讨论」或当成文档打开。API 228 个测试文件 / 1727 例通过，Webapp 168 例通过（唯一失败为 `main` 既有的 `knowledge-operations` 用例），两端 `tsc` 0 错误。未做：写入路径、预演脚本 `--source meeting_signal`、覆盖率分母按信号类型拆分。
- 2026-12-10 会议信号成员·第二步完成（写入路径，同一分支）：会议信号进入归线漏斗并落库为故事线成员。① 新建 `storylines/signalCandidates.ts`：从 6 张信号表按类型逐表加载候选，经 `v_mn_meeting` 做工作区隔离并取会议日期（找不到会议或会议没有日期的信号不进候选）；可撤销的表只取 `node_status='active'`（张力表没有该列），已被取代的决议（`is_current=false`）不进候选；分组 = 信号自身分组 ∪ 会议分组，只认项目 / 相关方；主体与会议问题走同一条路（正文、会议名、分组名做已确认名称 / 别名匹配）；置顶沿用讨论的规则。② 加载受工作区开关 `settings->'contentLibraryQuality'->'storylineSignals'` 控制：未设置 = 不加载，`true` = 六类全开，对象 = 按类型开。读与写共用 `loadRoutingInputs`，所以关掉开关时已写入的信号成员只是隐藏（不在可见候选里）而不删除，重新打开即恢复。**因此本步部署后生产行为不变**，先用预演看各类型的量再决定打开哪些类型。③ 预演脚本 `--source meeting_signal`（不受开关限制，可加 `--signal-type <类型>` 只看一类），摘要新增 `bySignalType`，按类型给出 examined / withSubject / matched。API 229 个测试文件 / 1735 例通过，`tsc` 0 错误。更正第一步记录：决议 / 假设 / 张力三张表其实带 `workspace_id`（033 回填、038 去掉默认值），判断 / 承诺 / 反事实三张没有；隔离统一经会议，对两类表都成立。未做：打开哪些类型的决定（需生产只读预演的各类型数量）、覆盖率分母按信号类型拆分、信号的质量门槛（如低置信决议）。
- 2026-12-11 G-T1 承诺口径统一完成（`feat/ceo-tower-ledger`）：Tower 三个面板原本各自定义逾期，数字互相对不上——hero 用 `due_at < NOW()`、DelayShape 用视图 `overdue_days > 0`（同为 0 宽限）、Kanban 前端用 `days_overdue > 7`；而且旧口径用 `meeting_date` / `created_at` 兜底，把「没有截止日」也算进逾期。新增 `rooms/tower/ledger.ts`（64 行纯函数）作为唯一口径：`COMMITMENT_WINDOW_DAYS = 60`、`OVERDUE_GRACE_DAYS = 7`、`isOverdue(dueAt, now, grace)`、`daysOverdue()`（净天数，已扣宽限）、`overdueWhere(alias)`（三面板共用 SQL 片段，刻意不含 COALESCE）。三条规则：无截止日一律不算逾期；到期后有 7 天宽限；逾期天数是净天数。落地：① hero 的 `stats.overdue` 从「state 分组里累加」改为单独一条 `COUNT(*)`（`overdueWhere()` + 排除 done/cancelled），`slipped` 不再无条件计入逾期；② `delayShape.ts` 的 `lateItems` / 两处 `lateOrRisk` 改用 `isLate()`（有截止日 + 净逾期或标记滑落），「最长单条逾期」改报净天数；③ `CommitmentKanban.tsx` 加 `OVERDUE_GRACE_DAYS` 常量、`netOverdue()`、`isLateCommitment()`，逾期列/宽限列/文案都由净天数决定，宽限内显式显示「宽限内（第 N 天）」而不是混进逾期列。**数字会下降**：逾期条数与「逾期 N 天」都按新口径重算，这是口径纠正不是数据丢失。api 单测 **230 文件 / 1744 用例通过**（基线 229 文件 / 1735 用例，+1 文件 / +9 用例）；其中一条守「前后端宽限常量不漂移」（读 `CommitmentKanban.tsx` 断言等于 `OVERDUE_GRACE_DAYS`）。api / webapp `tsc` 通过，webapp `vite build` 通过；无 schema 变更。Relates: ADR-006 CEO 信噪比审计 · 第 11 节 D-T1 / 执行计划第 5.2 节 G-T1
- 2026-12-11 G-T2 Tower 失败不再显示成「正常」完成（`feat/ceo-tower-ledger`）：两处伪信号——① `listBlockers` 的 `catch` 吞成 `{ items: [] }`，前端渲染成「当前无超期卡点。承诺均在掌控中」，即**查询失败被当成运营健康**；② `computeResponsibilityClarity` 在「窗口内无活跃承诺」和「查询失败」两种情况下都返回 `1`，页头显示「责任清晰度 100%」。修正：`listBlockers` 返回 `{ items, degraded }`，`catch → degraded: true`；`computeResponsibilityClarity` 改签名 `Promise<number | null>`，无样本与失败都返回 `null`（与同文件 `computeCoordScore` 的既有口径对齐）；`getTowerDashboard` 透传 `blockersDegraded`，`responsibilityClarity: number | null`，`metric.value` 为 null 时显示「—」、`delta` 改「近90天 · 无样本」（0% 会被读成「责任全不清楚」，是另一种伪信号）。前端 `BlockerList` 新增 `degraded` 入参，失败时显示「卡点查询失败，先看承诺看板。这不代表当前没有卡点。」，卡点块 meta 改「查询失败」；`/tower/dashboard` 契约只增字段，`/tower/blockers`（无前端调用者）顺带返回同一形状。改动前 grep 全部调用点：`computeResponsibilityClarity` 仅 `service.ts` 使用，`responsibilityClarity` 仅 Tower 首屏消费，`computeCoordScore` 独立查询不受影响。api 单测 **231 文件 / 1752 用例通过**（+1 文件 / +8 用例）；api / webapp `tsc` 通过，webapp `vite build` 通过；无 schema 变更。Relates: ADR-006 CEO 信噪比审计 · 第 11 节 D-T1 / 执行计划 5.3 G-T2
