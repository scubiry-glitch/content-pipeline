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
- 2026-12-11 G-T3 截断可见完成（`feat/ceo-tower-ledger`）：三处「看到的不等于全部」——① `listCommitmentsByStatus` 有 `LIMIT 120`，前端从不说明还有多少没加载；② Kanban 每列只渲染 8 张，列头却只显示本列总数（`count` 是全量、`cards` 是切片，两者不一致也没提示）；③ 卡点雷达首屏只列 5 条，meta 却写「N 个红点」。修正：主查询与卡点查询都加 `COUNT(*) OVER ()::int AS window_total`（一次查询拿到 LIMIT 前的总数，不额外发第二条 COUNT），`listCommitmentsByStatus` 返回 `total` / `truncated`，`listBlockers` 返回 `total`，`/tower/dashboard` 新增 `blockerTotal`。前端：Kanban 列头改「显示数 / 共 总数」（`cards.length < count` 时才显示斜杠），整体被 LIMIT 截断时在窗口切换行右侧显示「仅最新 N 条，共 M 条（更早的未加载）」；卡点块 meta 改「5 / 共 N 个红点」。api 单测 **232 文件 / 1760 用例通过**（+1 文件 / +8 用例）；api / webapp `tsc` 通过，webapp `vite build` 通过；无 schema 变更。Relates: ADR-006 CEO 信噪比审计 · 第 11 节 D-T1 / 执行计划 5.4 G-T3
- 2026-12-11 G-T4 卡点并入承诺看板完成（`feat/ceo-tower-ledger`，D-T4→D-T1）：删除 Tower 首屏「卡点雷达 · 超期/无人接」Block 及其 `BlockerList` 组件——它与看板「⊗ 逾期」列是同一份承诺的两套算法（卡点用 `COALESCE(due_at, meeting_date, created_at)` + 14 天停滞，看板用宽限 7 天的净逾期），答案不一致；且卡点把「没有死线」的承诺按会议日期算成「后续卡点」，正是 D-T1 指出的系统性误读。逾期信号统一由看板承接，`Tower/index.tsx` 的面板清单去掉 `blocker` 键；`DashboardData` 不再消费 `topBlockers` / `blockerTotal` / `blockersDegraded`。**接口不随面板一起删**：`/tower/blockers`、`listBlockers`（含 G-T2 的 `degraded`、G-T3 的 `total`）与 `/tower/dashboard` 的 `blockerTotal` 全部保留，避免回退后端契约。同时补上审计 6.2 表最后一行（看板不读 `source`）：`CommitmentKanban` 新增 `loadState: loading|ready|failed`，`d?.source === 'empty'` 或 fetch 失败 → 显示「承诺看板查询失败。这不代表当前没有承诺，请稍后重试。」，加载中显示「加载中…」，空列不再同时代表「加载中 / 查不到 / 真的没有」三种情况。G-T2 的前端断言随之从 `Tower/index.tsx` 迁到 `CommitmentKanban.tsx`。api 单测 **233 文件 / 1764 用例通过**（+1 文件 / +4 用例）；api / webapp `tsc` 通过，webapp `vite build` 通过；无 schema 变更。⚠️ 视觉改动无自动化验证，空态/降级态需手工过一遍。Relates: ADR-006 CEO 信噪比审计 · 第 11 节 D-T1 / 执行计划 5.5 G-T4
- 2026-12-11 G-T6 节奏面板数据口径完成（`feat/ceo-tower-ledger`，D-T3/D-M3/D-X7 按推荐值接受）：① 团队热力图会议维度从 `assets.created_at`（资料入库时间）改到 `v_mn_meeting.meeting_date`（会议发生时间，`COALESCE(occurred_at, meeting_date, analysis.date, created_at)`），入库与开会可以差好几天，旧口径实际画的是「录入节奏」；② 移除 `mn_runs`（CEO 分析任务起跑）这一路信号——分析跑得多不等于会开得多，它也不是团队节奏；③ 节奏对比的 `planLine` 从写死的 `20` 改 `null`（D-M3：用户从未设过周预算，拿 20h 当基准会让「主线被稀释」的告警变成伪判据），前端 `RhythmPulse` 改为 `planLine: number | null`，`null` 时不画计划线、不渲染图例、不进 warning 分支；④ `ceo_time_roi` 两处查询去掉 `OR workspace_id IN (SELECT id FROM workspaces WHERE is_shared)`（D-X7：接受跨工作区数据消失，与「可见不可改」方向一致）。面板合并已由既有 `RhythmsTabs`（团队/个人双 tab）达成，本 goal 不重画可视化。api 单测 **234 文件 / 1769 用例通过**（+1 文件 / +5 用例）；api / webapp `tsc` 通过，webapp `vite build` 通过；无 schema 变更。Relates: ADR-006 CEO 信噪比审计 · 第 11 节 D-T3 / 执行计划 5.7 G-T6
- 2026-12-11 G-T7 拖延的形状刷新口径完成（`feat/ceo-tower-ledger`，D-T4 **改选计划中的备选方案**）：计划推荐「接入周定时任务」，实施时核对调度链发现真实机制已经存在——`markCeoL4Dirty` 在承诺/会议变化时把 `tower-delay-shape` 标脏，`enqueueDirtyCeoL4` 在每日 04:30 档消费，同一 (workspace, scope, axis) **7 天内最多入队一次**，且 `runHandlers` 的 `memberHash` 未变会直接跳过 LLM。即真实口径是「变化驱动 + 7 天节流」，而不是「每周更新」（旧 meta 文案）。再加一个时间驱动的周任务只会产生输入未变时的无意义入队，与信噪比目标相反，因此改为：① 保留现有链路不动；② 面板 meta 改「根据承诺账本 · 承诺变化时更新（7 天内最多一次）」；③ 加守卫测试断言 `axesForRooms(['tower'])` 含 `tower-delay-shape`、它不在 `MANUAL_ONLY_AXES`（保证「会自动更新」不是空话）、且文案不再出现「每周更新」。api 单测 **235 文件 / 1772 用例通过**（+1 文件 / +3 用例）；api / webapp `tsc` 通过，webapp `vite build` 通过；无 schema 变更。Relates: ADR-006 CEO 信噪比审计 · 第 11 节 D-T4 / 执行计划 5.8 G-T7
- 2026-12-11 G-T5 会后判断移出 Tower（`feat/ceo-tower-ledger`，D-T2 按推荐值）：删除首屏「会后 10 分钟卡 · 上次未关闭项」Block、`PostMeetingCard` 组件、两块重复的 `PostMeetingApi` 声明，以及 `loadTower` 里与之并行的第二个 `fetch`（`Promise.all` 收成单请求，省一次往返）。理由：该卡读的是 `mn_judgments`（会议判断），不是承诺；塔台只回答「谁欠谁什么、卡在哪」，会后判断属于 Boardroom 的语境。**接口保留**：`/tower/post-meeting` 与 `getPostMeeting` 不动，Boardroom 的 rebuttal 输入与它同源，契约守卫继续覆盖。顺带清掉因删除而变成无用的 `EmptyHint` import。api 单测 **236 文件 / 1774 用例通过**（+1 文件 / +2 用例）；api / webapp `tsc` 通过，webapp `vite build` 通过；无 schema 变更。Relates: ADR-006 CEO 信噪比审计 · 第 11 节 D-T2 / 执行计划 5.6 G-T5
- 2026-12-11 G-B2 董事会厅截断可见（`refactor/ceo-boardroom-signal`，P1-5）：五处 `LIMIT`（关切 80 / 简报 30 / 承诺 50 / 反方演练 20 / hero 董事 5）一律被当成全量显示。四处列表查询加 `COUNT(*) OVER ()::int AS window_total`（hero 董事用 `COUNT(DISTINCT d.id) OVER ()`），一次查询拿 LIMIT 前总数、不额外发 count；返回体加 `total` 与 `truncated`。`getBoardroomDashboard` 新增 `concernsTotal`（首屏列 5 位董事但报真实人数，消费点留到 G-B6 的 index.tsx 改造，避免与 G-B6..B9 的串行提交冲突）。前端：`ConcernsRadar` 加「仅显示最新 N 条，共 M 条（更早的未加载）」；`PromiseTable` 的「共 N 条」改用后端 total 并在截断时标「已显示 X」；`RebuttalRehearsal` 同理（界面只取前 3 条，total 报全量）；`BriefArchives` 加「仅显示最新 N 份，共 M 份」。api 单测 **237 文件 / 1782 用例通过**（+1 文件 / +8 用例）；api / webapp `tsc` 通过，webapp `vite build` 通过；无 schema 变更。Relates: ADR-006 CEO 信噪比审计 · 第 6.1 节 P1-5 / 执行计划 6.2 G-B2
- 2026-12-11 G-B3 董事会厅新鲜度来源修正（`refactor/ceo-boardroom-signal`，P1-6 / P1-7）：① `boardroom` 来源加入 `ceo_director_concerns`，`tsExpr` 用 `GREATEST(raised_at, resolved_at)`——提出与回应都算一次写入，「回完一批关切」不会仍显示陈旧（Postgres `GREATEST` 忽略 NULL，`resolved_at` 未填时回落到 `raised_at`）；② 删掉 `SOURCES` 里 `ceo_board_promises` 的定义。该表已不在 `ROOM_FRESHNESS_SOURCES` 任何房间里（此前 `p2-p3-dedup.test.ts` 已守住），`listPromises` 也早改成只读 `v_commitment_ledger`，留着定义只是每次新鲜度查询白跑一条 UNION。**表本身不删**——`promptHandlers.ts` 的 `boardroom-promises` 仍会写它（`MANUAL_ONLY_AXES` 内，只手动触发），库表与写入路径留给 G-B10 规则层一并处理。api 单测 **238 文件 / 1785 用例通过**（+1 文件 / +3 用例）；api `tsc` 通过；纯后端改动，无前端/构建影响；无 schema 变更。Relates: ADR-006 CEO 信噪比审计 · 第 6.1 节 P1-6 / P1-7 / 执行计划 6.3 G-B3
- 2026-12-11 G-B1a 董事会厅多选范围不再只取第一个（`refactor/ceo-boardroom-signal`，P1-2）：`getOnePager` / `getArchives` / `computeForwardPct` / `POST /briefs/regenerate` 原先都只吃 `scopeIds[0]`，选了三个范围只按第一个算，界面无从得知另两个被丢了。① 三者改收 `scopeIds?: string[]`，SQL 改 `($1::uuid[] IS NULL OR scope_id = ANY($1::uuid[]))`（`computeForwardPct` 语义 = 取最近更新的一份相关简报）；② 为把多选传递到底，顺带改 `computeAlignmentScore` / `getTimePie`（`getOnePager` 内部依赖），会议过滤 `sm2.scope_id = ANY($3::uuid[])`；③ 五处调用点同步（`compass/router` 单 scope 包 `[scopeId]`、`boardroom/router` 直接传 `scopeIds`、`boardroom/service` 传 `ids ?? undefined`、`panorama/service` 与 `pipelines/runHandlers` 同理）；④ `POST /briefs/regenerate` 接受 `scopeIds`，多选时返回 409 `MULTI_SCOPE_REGENERATE_UNSUPPORTED`——run 的 `scope_id` 是单值，静默取第一个会让另两个范围看起来「已重建」。未改 `Boardroom/index.tsx`（属 G-B1b），故无 `vite build`。api 单测 **239 文件 / 1793 用例通过**（+1 文件 / +8 用例）；api `tsc` 通过；无 schema 变更。Relates: ADR-006 CEO 信噪比审计 · 第 6.1 节 P1-2 / 执行计划 6.4 G-B1a
- 2026-12-11 G-B1b 董事会厅面板接入范围筛选（`refactor/ceo-boardroom-signal`，P1-3）：上方有范围选择器，原先只有 ①②④ 真正按范围过滤。① ⑤`RebuttalRehearsal`、⑥`VersionsTabs`（`/briefs` + `/one-pager`）、⑦`BriefArchives` 三处接 `useSelectedScopes` + `buildScopeQuery`，effect 依赖改 `scopeKey`；② ⓪`ConsistencyAudit` **不做假接入**——`ceo_boardroom_consistency` 表没有 `scope_id` 列，审查本身就是工作区级（一次审查覆盖全库），面板 meta 改为「全工作区（不随范围筛选变化）」，把「看起来跟随筛选、实际不跟随」变成明示；要真正按范围审查需加列与重跑，留给后续 schema goal。api 单测 **240 文件 / 1797 用例通过**（+1 文件 / +4 用例）；api / webapp `tsc` 通过，webapp `vite build` 通过；无 schema 变更。Relates: ADR-006 CEO 信噪比审计 · 第 6.1 节 P1-3 / 执行计划 6.4 G-B1b
- 2026-12-11 G-B4 关切计数真实归并（`refactor/ceo-boardroom-signal`，P1-1）：`raised_count` 由模型写入，每次运行**直插一行**，同一件事被提三次就是三行 `raised_count = 1`；界面「N 次」其实是行数，hero 的「反复关切」没有可信底座。① schema（单独提交 `d8cbcc86`）：`ceo_director_concerns` 加 `topic_key TEXT NULL` + **部分**唯一索引 `(workspace_id, director_id, topic_key) WHERE topic_key IS NOT NULL`——历史行 `topic_key` 为 NULL 不参与唯一冲突，索引可安全建立；另加只读视图 `v_ceo_concern_merge_candidates` 列出会被合并的重复组，供人工核对。② 新 `rooms/boardroom/concerns.ts`：`normalizeTopicKey`（去空白/标点/符号、小写、按码点截断 30 字；空或纯标点 → `null`）+ `upsertConcern`（有 key 时 `ON CONFLICT … DO UPDATE SET raised_count = 既有 + EXCLUDED`、`raised_at = LEAST(既有, 新)` 保留最早提出时间、`source_meeting_id` 用 `COALESCE` 保留首个来源；`topic_key` 为 null 时退回单行插入，**不做假归并**；`workspaceId` 为空直接抛错，不写孤儿行）。③ `promptHandlers.ts` 的 `boardroom-concerns` 改用 `upsertConcern`（topic 原文仍进 `topic` 列用于展示）；前端 `ConcernsRadar` 的「N 次」本来就对 `raised_count` 求和，无需改动。④ **历史数据尚未归并**：需要 `topic_key` 回填 + 合并重复行（会删行），按纪律等用户确认后单独执行，脚本只放 `/tmp`、不落仓库；未确认前老数据仍是一事一行，仅新写入开始累加。api 单测 **241 文件 / 1806 用例通过**（+1 文件 / +9 用例）；api `tsc` 通过；`database/MIGRATIONS.md` 的 ceo 段计数同步 19 → 20。Relates: ADR-006 CEO 信噪比审计 · 第 6.1 节 P1-1 / 执行计划 6.5 G-B4
- 2026-12-11 G-B5 董事会厅页头瘦身（`refactor/ceo-boardroom-signal`，P1-4）：页头只显示一个「前瞻占比」徽标，却调 `/dashboard` 全量——状态计数、董事分组、承诺聚合、多选回显四组查询白算；更糟的是查询失败时 `forwardPct` 直接冒泡，页头**静默不显示**，用户分不清「没有简报」和「查不到」。① 新 `rooms/boardroom/header.ts` 的 `getBoardroomHeader` 只发**一条**查询；`aggregator.ts` 拆出 `computeForwardPctDetail`（`{ hasBrief, pct, updatedAt }`，`computeForwardPct` 保留为 `pct ?? 0` 兼容旧调用）；② 三种状态显式分开：`state='empty'`（没有简报，无基线）/ `'ok'`（有简报算出百分比，含「有简报但没标前瞻章节」的 0%）/ `'failed'`（查询失败，`value='—'`、`delta='查询失败，数字不可用'`，绝不退化成 0%）；③ 新路由 `GET /header`（`dashboard` 保留，有契约测试与脚本依赖），带 `signatureViewMeta`（`generatedAt` 取最近简报 `updated_at`，`degraded = state==='failed'`）；④ 前端 `index.tsx` 改调 `/header`，徽标按 state 换色并标注「查询失败」「暂无简报」，`title` 说明口径。api 单测 **242 文件 / 1813 用例通过**（+1 文件 / +7 用例）；api / webapp `tsc` 通过，webapp `vite build` 通过；无 schema 变更。Relates: ADR-006 CEO 信噪比审计 · 第 6.1 节 P1-4 / 执行计划 6.6 G-B5
- 2026-12-10 线泳道数据质量排查（「房地产经纪行业研究」「O1 房+人 · KR3 贵州候鸟」两条线），四类问题的成因与处理：
  1. **会议分组维度全空（代码，自 42475b17 起）**：分组只在 `/detail` 返回，前端 `mergeMemberDates` 只补日期。已修（46e608d2），所有线受益。
  2. **会议日期错（存量 + 增量）**：上传 / 粘贴导入都不写 `occurred_at`，`v_mn_meeting` 回退到导入时间；只有批量脚本 `import-meeting-archive.ts` 回填。已修导入（ea4cbfe7）；存量 114 场按标题 / 文件名日期回填（74 场日期变化，备份 `~/content-pipeline-data/occurred_at-backfill-20261210.json`），18 场标题和文件名都无日期，未动。
  3. **问题近似重复（存量 + 增量）**：每月 1 日 library 重算重抽开放问题，只按全文精确去重，LLM 换措辞即新插一行；全库 5,762 条活跃问题中 3,830 条来自重跑。已修增量（8b50530e，library 范围跳过已抽过的会议）。**存量待定**：trigram 相似度分布连续、无可靠阈值，需语义判断，方案见下。
  4. **成员挂错线（规则，按关键词实时投影）**：`gg-o1-kr3-guizhou` 的 matchAny 含单字词「贵州」「旅居」，只匹配问题原文，顺带提到即入线。**规则修改待确认**。
  - 清单 A（贵州候鸟线，移出 9 条）**已执行 2026-12-10**：`gg-o1-kr3-guizhou` 加 excludeAny `算力 / 公共数据 / 好房 / 数据业务收入 / 数据公司业务收入 / 博海集团`（先在内存预演，确认恰好移出这 9 条、无文档受影响），`storyline-rule-rebuild --apply` 重建，线成员 68 → 59；规则原值备份 `~/content-pipeline-data/route-gg-o1-kr3-guizhou-before-20261210.json`。原清单：f086d580 贵州算力中心（江苏住建会）；1accf6c4 / cc32e8a1 / ec6e7da3 江苏「好房标准」；072eea7f / 79ad9eed / b396abcb / 10f78f74 数据业务收入记在哪个主体；843ab70b 贵州公共数据产品清单（贵安算力会）。另有 2 条存疑：547c196a 云管家轻托管归属、d2309c4e 中间引流产品。
  - 待确认清单 B（贵州候鸟线，同会近似重复，建议各保留最早一条）：资产画像 6b3c4bd2 / a89fe57b / 98ffa122 / 6758ee77 / 3c9e2373；旅行社资质 3c4850a1 / 859f5d99；贵州银行 179b1c3c / db5f1316 / 453b1477；按天确认收入 31e8fbdb / e25fb1ac；一栋楼新筑平台 0f80045b / 7bc5321a；数据收入主体 072eea7f / 79ad9eed / b396abcb（同时在清单 A）。11-19 两份「原始转写稿」与 11-18/19 已有会议是否同一场，交给每日整理的同场识别复核。

## 开放问题全库去重（2026-12-10，`fix/question-dedupe`，试跑完成待确认）

> 承接上一节第 3 条「问题近似重复（存量）」。月度重算曾对每场会议重复抽取开放问题（只做全文精确去重，LLM 换措辞即新插一行），全库 `mn_open_questions` 活跃 `llm_extracted` 4,481 行（61307c1b=4,269 / b2fa6d52=102 / 877c9caf=60 / 35c6d155=50），其中 3,008 行来自重跑。library 范围重算的增量入口已修（8b50530e），本 goal 处理存量。

### 方案（两阶段：确定性候选 + 模型裁簇）

- 脚本 `api/src/scripts/meetings/dedupe-open-questions.ts` + `question-dedupe/{llm,group,store}.ts`（分支 `fix/question-dedupe`，worktree `../content-pipeline-qdedupe`）。
- **范围**：仅同会内（按 `first_raised_meeting_id` 分组）、`node_status='active' AND source='llm_extracted'`。`manual_import` / `staged` / `restored` 一律不动，仅作对照登记（模型判定某 LLM 条与 manual 条等价时只输出 `manualMatches`，不删行——保留锚点原则，等价行是否撤回由用户逐条定夺）。
- **阶段 1（确定性，不耗模型）**：归一化（去空白、小写）后全文相同 → 折叠；字符 3-gram 倒排 + Jaccard ≥ 0.2 → union-find 候选簇。阈值据实测校准（0.25~0.35 区间抽查全为真重复；候选只送模型复核，不是合并依据）。
- **阶段 2（模型裁簇）**：候选簇按 8 簇/批送 glm-5.3-flash（`thinking: disabled`，直连 `/v1/messages`），逐簇判断「是否同一信息缺口」。精度优先：same=false / confidence < high / 缺 reason / 未回应 → 一律不执行。更晚写法明显更具体时保留该行（须给理由）。
- **软删口径**（同 `runs/nodeIdentity.ts`）：`node_status='retracted', retracted_at=NOW(), updated_at=NOW()`；原文本/元数据备份进 `metadata.dedupeBackup`，批次号 `metadata.dedupeRun`，指向 `metadata.dedupeInto`。keeper 并入 `raised_meeting_ids` 并集、重算 `times_raised`。
- **引用迁移**（事务内，SERIALIZABLE + 行锁 + 状态复核）：`mn_relations` 端点改指 keeper（遇冲突撤边不留自环）；`content_storyline_members` 的 `meeting_question` 成员改指 keeper（撞唯一性则删行）；迁移明细存 `metadata.dedupeRefsMoved`。
- **回滚**：`--rollback <batchId>` 按批次恢复行状态、引用指回、清理 keeper 聚合字段；执行前全量备份写 `~/content-pipeline-data/question-dedupe-<batchId>.json`。
- 单测 20 用例（折叠/聚类/提示词/解析校验/计划组装/JSON 抠取），api 单测 **244 文件 / 1845 用例全绿**，`tsc` 通过；`storylines-engine` 写职责守卫放行 `src/scripts/`（运维脚本不在模块边界内）。

### 试跑结果（20 场，问题数最多的前 20；2026-12-10 15:38 悉尼）

- 2,497 行 → 拟撤 **428（17.1%）**；46 组以上的语义组由模型 high 置信确认；无 judge 错误。
- LLM 成本：输入 52,541 tok + 输出 14,060 tok ≈ 66.6k tok，耗时 190s。**全量外推 ≈ 129k tok / 6-7 分钟**（glm-5.3-flash 价格极低，成本可忽略）。
- 引用面：拟撤行中 `mn_relations` 2 条、故事线成员 139 行需迁移。
- 抽查三组（11/10/7 行）全部为同一问题的月度换措辞变体，keeper 选择合理（更完整写法保留并给理由）。

### 拟撤清单（20 场）

| 会议 | 行数 | 拟撤 | 精确+语义组 |
|---|---|---|---|
| 8226c3bb 探讨装修贷款与分期付款的定价策略 | 506 | 121 | 2+43 |
| 439cbb8e 2026-04-27 美租续约·三方案技术对齐会 | 232 | 107 | 0+35 |
| 2fcd4400 会议纪要-续约沟通 | 210 | 59 | 0+21 |
| dade6c66 2026-04-27 探讨装修贷款定价策略 | 208 | 35 | 0+22 |
| db308601 2026-04-27 内部战略碰头 | 188 | 16 | 0+11 |
| 52a9e413 2026-06-15 高标甄选复盘与规划 | 133 | 9 | 0+8 |
| db866879 上海汇聚 AI 项目·两轮 | 121 | 14 | 0+9 |
| f846d7f2 贝壳与清华五道口+房协课题 | 83 | 17 | 0+11 |
| a00e1e0e 业务系统及营销工作规划-多轴 | 77 | 6 | 0+6 |
| 2a30e464 上海汇聚 AI 项目·两轮 | 76 | 2 | 0+2 |
| ebee7ed8 高端租赁产品规划 | 75 | 3 | 0+3 |
| c92b9151 秋果集团-未来合作 | 75 | 8 | 0+4 |
| 52fca53a 上海惠居三人晚间研讨 | 74 | 6 | 0+3 |
| 7b81b7ac 养老 | 70 | 7 | 0+6 |
| 92b39c2e 业务系统 API Oneshot | 67 | 0 | — |
| 89815a03 中国经济周刊与清华五道口 | 65 | 8 | 1+5 |
| 4582e07d 上海高端研讨第三次 | 64 | 1 | 0+1 |
| 619d4e60 不动产数据产品规划 | 58 | 0 | — |
| 50ecf0a0 环投集团与贝壳合作 | 58 | 0 | — |
| 14e7b90f 房产数据产品需求对齐 | 57 | 9 | 0+6 |

明细（每组的 keeper / 撤回行 / 理由 / 置信度）：`~/content-pipeline-data/question-dedupe-report-qdedupe-20261210-1538.json` 与 `question-dedupe-plan-qdedupe-20261210-1538.json`。

### 等待用户确认后再执行

> **已批准并于 2026-12-10 15:52 执行完毕**，见下节。

1. ~~**确认后执行**：`--apply --plan <上述计划文件>`（每场一个事务；先单场演练「应用→回滚→再应用」验证回滚，再跑剩余 19 场）~~ 已完成。
2. 全量（其余 ~1,984 行 / 100+ 场）在 20 场执行验证无误后单独确认。
3. manual 等价登记（15 条 LLM 行与人工导入行同问）如何处置：撤 LLM 行还是仅标注。
4. `mn_risks` 同病（4,971 行活跃 llm_extracted，无 `first_raised_meeting_id` 列，无法按会分组）——本轮不动，仅记录。

### 执行结果（2026-12-10 15:52，悉尼）

**演练（52fca53a，撤 6）**：apply → rollback → apply → rollback 四步全通，终态零残留（active 92 恢复、批次标记 0、贵州线成员 56 不变）。演练抓出并修复三个缺陷：

1. `retractRow` metadata UPDATE 的 WHERE 绑定错写成 keeper（`$1`）——dedupeRun/dedupeBackup/dedupeRefsMoved 落在 keeper 上而撤回行无标记。重写为两条 UPDATE：① keeper 并入 raised/times_raised + 记 dedupe_merged_raised；② dup 写软删标记 + 自包含回滚载体。首次执行污染的 3 个 keeper 与 6 个无标记 dup 已手工恢复（/tmp/qd-undrill.cjs）。
2. `rollbackBatch` keeper 清理 CTE 的 `jsonb_set` 缺闭合括号（syntax error near FROM）。
3. keeper 清理排在恢复循环之后——恢复先抹掉 dup 的 dedupeRun，清理 EXISTS 就找不到 keeper 了，永远 0 行；移到循环之前（keeper清理=3 验证通过）。

**正式执行**：`--apply --plan question-dedupe-plan-qdedupe-20261210-1538.json` → 20 场撤回 **428 行**（与计划逐场一致），无错误。备份 → `~/content-pipeline-data/question-dedupe-qdedupe-20261210-1538.json`（含全量计划与逐场明细）。

**验证（10 项全绿）**：① 批次标记行 428，全部 retracted + 备份 + 指向齐备；② 428/428 的 dedupeInto 均指向 active keeper；③ 撤回行 source 全部 llm_extracted；④ manual_import 488 / staged 1064 / restored 1 全部 active，保护源零触碰；⑤ 引用迁移明细：成员删 127、成员改指 12、关系改指 2、关系撤边 2（与预估 139+2 吻合）；⑥ 成员表 0 行指向已撤回问题；⑦ 贵州线成员 56 不变；⑧ keeper times_raised 与 raised 数组全部匹配；⑨ 全库仅一个批次标记，演练批次零残留；⑩ 计划逐场撤回数与执行完全一致。

**附带发现（非本批次造成，记录待后续 goal）**：全库 88 条 `mn_relations` chronic 自环（src_id=dst_id，全部创建于 12-07/12-08，系 chronic 计算历史写入；其中 4 条的行是本批次 keeper，但边先于批次存在，retarget 造成数 = 0）。`mn_risks` 4,971 行活跃 llm_extracted 同病未动。

单测 244 文件 / 1845 用例全绿；tsc 通过。剩余：全量执行（其余 100+ 场）、manual 等价 15 条处置，均待用户单独确认。回滚方式：`--rollback qdedupe-20261210-1538`。
