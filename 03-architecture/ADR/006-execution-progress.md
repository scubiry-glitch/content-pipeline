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
| P2.2 / P2.3 跨会议问题的原文依据 | 分支已验证 | `fix/source-reviewed-meeting-questions` | 后场议题页按本场原文复核结果排除错挂问题，真正续议的问题可分别查看首提与后场的依据。复核绑定工作区、正文和分析版本，保留人工审核。新增 9 例回归测试。 |
| P2.2 / P2.3 议题节点引文 | 分支已验证 | `fix/topic-node-source-excerpts` | 在本场原文核对节点保存的引句，按完整节点编号展示。同一发言涵盖多个议题时，逐项对照其引文。缺乏直接引文时标明发言上下文。会议切换及引文刷新已覆盖，新增 5 例回归。 |
| P2.4 人物单页 | ✅ | 8c9b9c16 | 已合入 main |
| P2.4 补充 · 会议身份依据 | ✅ | 本分支 | 人物档案、参会复核共用原文版本及当前绑定校验。解析补录原稿标签，确认时保留出处，可单独登记参会或确认长期花名。同工作区内按需生成候选。已用本机历史清单只读回放并通过独立 PostgreSQL 的确认、重试、改绑、换稿和隔离测试。 |
| P2.4 补充 · 会议观点署名与引文 | ✅ | 本分支 | A/B/C 将完整且同一署名的多个立场单列，保留每项立场和理由。确认姓名后，张力引文仍可按绑定的录音标签和发言轮次定位。已核对本机实际接口，并在隔离预览中用两场会议验证三种视图。API 单测 1950 项通过，两端类型检查通过。 |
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
| P6.0 两条链路逐项对照 | ✅ | (本次提交) | 2026-12-10 新开 Phase 6（文档归档切到 Mac mini 链路）。对照结果见下方「P6.0 两条文档链路对照」：Mac mini 抽取在 docx / pptx 上明显丢字，并且没有密级、正文日期、去版本、文档分析，P6.1 必须照搬 vm46 |
| P6.1 抽取照搬 | ✅ | (本次提交) | 本机 `archive-ingest-local` 写 `archive_raw_records`；sync.py 补 projects / wechat。样本上与 vm46 正文、密级、日期、层级一致。首次入库新增 49 条，结果见下方「P6.1 结果」 |
| P6.2 系统设置「文档归档」 | ✅ | (本次提交) | 全局设置表 + 历史表（迁移 035），GET/PUT `/api/v1/knowledge/archive/settings`（仅超级管理员，乐观并发），系统设置页新增一节；`archive-import` 与本机抽取已读设置。合并重启后再导入 69 份会议暂缓名单，详见下方「P6.2 结果」 |
| P6.3 按规则自动发布 | ✅ | (本次提交) | 2026-12-10 用户确认后上线：新增 45 份（98wiki 19、99wiki 26），暂缓 69 份，失败 0；两个 launchd 定时任务已装。见下方「P6.1–P6.3 上线」 |
| P6.4 文档分析照搬 | ✅ | 3cf28850 | 本机 `archive-enrich` 已上线，历史补跑 202/203。每日 03:00 任务 `archive-document-enrich-daily` 已由调度线程 9daa99ab 建好（首次 2026-12-11 03:00）。见下方「P6.4 结果」 |
| P6.5 监控看板 | ✅ | 4af25d7f | `/kb/runs` 新增「文档归档链路」四段卡片，接口 `GET /api/v1/knowledge/archive/status`，仅超级管理员。见下方「P6.5 结果」 |
| P6.6 补齐历史缺口 | 🟡 待确认 | (本次提交) | 与 124 按指纹对账：本机多 17 份；124 多 12 份，其中 3 份不该补，9 份在 vm46 上已被删除，等用户决定。见下方「P6.6 对账」 |
| P6.7 停用旧链路 🧑 | ⏳ | | |
| P6.8 新会议触发 CEO 房间刷新 | ✅ | 9ca779ee | `server.ts` 原来给会议模块传进程内 `LocalEventBus`，覆盖了 P0.5 接好的 outbox 总线：`mn.relation.changed` 从没进过 `kernel_outbox`，CEO 的订阅（consumer `ceo`）收不到，`ceo_l4_dirty` 只有 12-07 一次性回填的标记。改为 `createMeetingNotesEventBus()`；新增跨总线单测（含 LocalEventBus 对照） |
| P6.9 99wiki 六个房间补跑 💰 | ⏳ | | 等 99wiki 转存会议解析完 |
| P6.10 董事会读知识库非会议材料 | ✅ | | 用户 12-11 定了四点（口径按标题自动挑、会议与文档去重、文档算证据、没有董事时按汇报对象处理），设计见 [006-p610-boardroom-kb.md](./006-p610-boardroom-kb.md) |
| P6.10a 取材料的公开接口 | ✅ | (本次提交) | `content-library` 导出 `getBoardroomDocumentFeed`：按标题分口径 / 进展 / 外部，排除会议记录、低信号、个人类，版本族只留最新，同一天同一类最多 2 份，每类上限 8 / 6 / 4。99wiki 实测（近 90 天 227 份）：口径 8、进展 2、外部 3，合并版本 19 份 |
| P6.10b 一致性审计接入 | ✅ | (本次提交) | 审计读口径 / 进展材料，已作为会议入库的文件按原件指纹去掉；文档编 D、会议编 M 给模型，差异要引用编号，解析时按目录校验，转成带证据的 `said_vs_reality_gap`（两边有来源才 high，同组来源只出一条）；没有董事时提示词与结果按「汇报对象」处理。顺手修 main 上的取数错误：规划台已办事项查了不存在的 `updated_at`，审计在取数阶段就会报错 |
| P6.10c 前端 | ✅ | (本次提交) | 一致性审计的 finding 下新增「文档依据」，链接到 `/assets/:id`；没有董事时标题与追问显示「汇报对象」，右栏显示汇报 / 进展材料份数；空态文案提到汇报材料。`vite build` 通过 |
| P6.10d 上线并跑 99wiki 💰 | ✅ | 5b72cd81 | 17:24 AEDT 上线（API 重启、前端 `index-BYfFpPDs.js`）。99wiki 董事会审计 1 次模型调用成功：3 条差异全部带来源，汇报对象推断为「省商务厅吴海云副厅长」，首页董事会 high 4、无证据 0，成为今日先看 |
| P6.10e 董事会页排版 | ✅ | d0950298 | 口径错位与同话题发现合成一张卡（并排三栏、带会议/文档依据），其余发现占满下方；关切面板改通栏；承诺表默认 12 行可展开、标签不换行；一页纸正文按 markdown 渲染（原来 `##`/`**` 原样露出）。99wiki 页面总高约 6100px → 2100px |
| P6.11 CEO 房间图优先 | ✅ | 22570895 | 方向/协调/团队/各方：结论横条 → 主图 → 审查详情；审查块不再重复结论与议程按钮。董事会、阳台不动 |
| P6.12a–c 董事会房间优化 | ✅ | f9e20f56 | 收空块与重复（关切一行、承诺只列董事+逾期、一页纸去编号）；带什么清单；「口径 vs 现实」时间线 + 图优先 |
| P6.12d 上线 💰 | ✅ | f9e20f56 | 17:54 AEDT 重启 API、前端 `index-Dh9xqSMg.js`（含 P6.11）；Default 审查重跑 1 次（local-mac）成功，时间线 3 行 |
| P6.13 承诺漏斗 / 节奏脉搏搬家 / 承诺进出 | ✅ | 6393a8f0 | 协调房间主图=承诺漏斗；节奏视图→承诺进出；方向房间新增每周时间走势；修周排序 bug |
| P6.14 审查详情上概览下发现 | ✅ | 3b83ae7d | 协调 / 方向 / 团队 / 各方 四间房；窄屏最小列宽 |
| P6.15 漏斗加月份拆分 / 承诺进出日历热力图 / 规划台布局 | ✅ | e7e6bf09 | 只用账本实时数据，不调模型；API 已重启 |
| P6.16 阳台清净与反思提示口径 | ✅ | 3023395b | 两个工作区已重跑三个问题 + 4 条每周反思提示（💰，local-mac） |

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
- 2026-12-11 P6.8 ✅（待上线）查 99wiki 董事会页全空时发现 CEO 房间不随新会议刷新。根因是 `server.ts` 的共享总线用了进程内 `LocalEventBus`，P0.5 的 outbox 接线在运行时被覆盖；会议模块的 L3 传播（同进程订阅）不受影响，只有 CEO 收不到。修复后 `mn.relation.changed` / `meeting.analyzed` 经 `kernel_outbox` 投递，会议模块与 CEO 按各自 consumer 消费。新增 `tests/unit/ceo/ceo-l4-cross-bus.test.ts`（3 例）。全量 api 单测 2065 过 / 1 失败（`frozen-legacy` 的 `knowledgeSchema.ts 561 → 580`，main 上已有）；`tsc` 在 `meeting-notes/ingest/routes.ts:732` 有 1 个错误，来自 main 上的 c83346d0，非本次改动。注意：`meeting.analyzed` 目前没有消费者，会像 `doc.ingested` 一样在 outbox 里积 pending。
- 2026-12-11 17:06 P6.8 上线（main `9ca779ee`，API 重启，pid 5471）。手动往 outbox 补发一条 99wiki 的 `mn.relation.changed`（今天写过关系的 16 场会，cause `backfill.p6.8`）：`meeting-notes` 与 `ceo` 两个 consumer 都已消费，99wiki 新增 161 条 `ceo_l4_dirty`（工作区级 23 条），日志无错误。笔记本 worker 仍是旧代码，它跑完的会议照旧不会发标记，需要更新那边的代码包。
- 2026-12-11 P6.10a ✅ `content-library/ceoBridge/boardroomFeed.ts`，从 `content-library/index` 导出，CEO 不直接查表（规则 5）。新增单测 6 例；类型检查 0 错误；architecture + content-library 单测 308 过 / 1 失败（`frozen-legacy` 的 `knowledgeSchema.ts`，main 上已有）。99wiki 实测清单：口径有发言提纲、实施方案 v4、厨神活动方案、住建厅报告等 8 份；进展有商务厅督办清单、厨神谈判清单；外部有平安银行新闻汇总、消费金融行业日报、PMI 研究。
- 2026-12-11 P6.10b ✅ 改 `consistency.ts` / `consistencyRun.ts`，新增 `boardroom-consistency-docs` 8 例。干跑时发现 `ceo_planning_items` 没有 `updated_at` 列（12-08 `3904533e` 引入），`collectConsistencyFacts` 必然报错，任何工作区的一致性审计都跑不出来；改为按 `week_start` 取近 14 天（与 pulse.ts 一致）并在失败时按空处理。只读干跑：99wiki 决策 23、逾期 6、口径 8、进展 2、外部 3、会议来源 4；Default 口径 8、进展 6、外部 4，同样没有董事名单，也会按「汇报对象」处理。
- 2026-12-11 P6.10c ✅ 改 `RoomHeroShared.tsx`（新增 `DocumentEvidence`，`MeetingRef` 的 meetingId 改可选）和 `ConsistencyAudit.tsx`。webapp 类型检查通过，`vite build` 构建到临时目录通过；ceo + architecture 单测除 frozen-legacy 外全过。
- 2026-12-11 P6.10d ✅ 合入 main `5b72cd81`，17:24 重启 API（pid 13069），前端换成 `index-BYfFpPDs.js`，旧 dist 备份 `~/content-pipeline-data/webapp-dist-before-20261211-1724`。第一次从页面接口触发的 99wiki 审计失败，报 `updated_at` 列不存在。原因是经 124 隧道连进来的远端进程跑的是旧代码，也在轮询 CEO 队列（`target_worker IS NULL` 谁都能领），抢走了这次任务。改用 `workerHint: local-mac` 重新入队后成功：headline「代发试点时间表、进京露出与厨神权益均与 12 月 10 日实际定调对不上」；3 条差异各引用会议和文档（发言提纲、实施方案 v4、商务厅督办清单、厨神谈判清单）；最难一句出自「省商务厅吴海云副厅长」。**遗留**：远端旧进程仍会领走未指定 worker 的 CEO 任务（包括 04:30 自动刷新），待用户决定加路由规则或更新、停掉那个进程。
- 2026-12-11 P6.10e ✅ 用户反馈董事会页「失衡」。实测三处：① 审查区左列 873px、右列约 280px，且 3 个话题左右各列一遍；② 「质疑声音」面板只占半宽，右侧空着，标题被挤成一字一行；③ 承诺表 50 行、每行 69px（来源/状态标签折行）。改为错位卡片并排 + 其余发现通栏、关切面板通栏且标题行可换行、承诺表默认 12 行。用户又指出一页纸（2026 Q2 · BOARD #14 v3）markdown 符号裸露：`body_md` 原以 pre-wrap 纯文本输出，改用 react-markdown + GFM（不开 raw HTML）。仅前端，`npx vite build` 通过。合入 main `d0950298`，17:39 上线（前端 `index-DERpdxlk.js`，API 未重启），旧 dist 备份 `~/content-pipeline-data/webapp-dist-before-20261211-1739`。
- 2026-12-11 P6.11 ✅ 用户要求「图优先」（例：战略星盘应在言行对账上面）并要结论横条。新增 `RoomHeadlineStrip`（取 `/rooms/pulse` 的 headline + 纳入议程 + 「看审查 ↓」），四个审查组件加 `headlineAbove` 不再重复结论与议程按钮；四间房块顺序调整。Default 工作区实测：方向 横条→星盘→言行对账；协调 横条→节奏脉搏（无透支预警时通栏）→拖延的形状；团队 横条→阵型图 610px 与右侧兵棋推演+冲突温度计等高→风险预演；各方 横条→热力图→盲区雷达；均无横向溢出。CEO 单测 485 通过，Compass 前端测试 2 通过，`npx vite build` 通过。
- 2026-12-11 P6.12a–c ✅ 董事会实测：质疑声音 Default 2 位董事 0 条关切、99wiki 无董事；承诺面板是全账本（Default 1933 条、99wiki 162 条），改为 focus=board 后分别 220 / 16 条；99wiki 0 份简报、Default 最新 12-08；一页纸露出 [MD#]×5、[MA#]×2、[main/…]、[drift/…]。改动：`listPromises` 加 `focus=board`（董事承担或逾期，逾期按最近滑掉排前，另返回 ledgerTotal）；ConcernsBlock 无关切时一行；PromiseTable 改「截止」列 + 逾期天数；BringList（不调模型、可复制）；SaidRealityTimeline；口径证据加 `side`（finding 身份不变，有测试）；董事会接入结论横条（图优先）。写测试时抓到时间线构建遍历错对象的 bug，已修。API CEO 单测 489 通过；前端新增 7 个测试通过；`ceo-room-clarity` 2 条失败在 P6.11 之前的代码上同样失败（既有）；frozen-legacy 既有失败不变；`npx vite build` 通过。
- 2026-12-11 P6.12d ✅ P6.11、P6.12 合入 main（`22570895`、`f9e20f56`），17:54 重启 API，前端换成 `index-Dh9xqSMg.js`，旧 dist 备份 `~/content-pipeline-data/webapp-dist-before-20261211-1754`。`/promises?focus=board` 实测 99wiki 16/162、Default 220/1933。Default 审查是 P6.10 之前的，用 `workerHint: local-mac` 重跑一次（run `da087cb8…`，1 次模型调用）成功：3 处差异全部带 side；headline「贵州评级「全绿上线」与江苏银行「六项合作」口径，均与现场决策严重缩水」。99wiki 沿用今天的审查（旧结果靠 note 前缀兼容），没有重跑。两个工作区页面实测：横条 → 时间线（各 3 行 8 个点）→ 审查 → 带什么清单 → 该交代的承诺 → 质疑声音一行；无横向溢出；页面上不再出现 [MD#]/[MA#]。
- 2026-12-11 P6.13 ✅ 漏斗实测（与拖延的形状同一取数）：Default 1933 → 具名 1123 → 有截止日 201 → 办结 1（逾期 175）；99wiki 162 → 42 → 11 → 0（逾期 9）；计算 0.2s。节奏数据原来 `String(row.week_start)` 做键按字母排，改用 `planningDay` 后为 10-12 … 12-07 的日期顺序。`tower-data-source.test.ts` 的前端路径随文件搬到 Compass。API CEO 单测 491 通过（新增 2）；前端新增 3 个测试通过；`ceo-room-clarity` 2 条、frozen-legacy 既有失败不变；`npx vite build` 通过。顺带发现「节奏视图」7×24 热力图不成立：会议与截止日只有日期没有钟点（Default 近 8 周 70/76 场会、79/82 个截止日落在 0 点，99wiki 全部），用户同意改成「承诺进出」：每个时段会上新增 vs 到期（办结 / 逾期 / 宽限内），只用日期；近 8 周进出不足 10 条时改按月（99wiki 承诺集中在 5–9 月）。实测 Default 近 8 周每周新增 33–132 条、到期 0–19 条、办结 0；99wiki 按月。`RhythmsTabs.tsx`、`TeamHeatmap.tsx` 已不再引用，待用户确认后删除（后端 heatmap 路由仍有测试，暂留）。
- 2026-12-11 P6.13 上线：合入 main `6393a8f0`，18:12 重启 API，前端换成 `index-BX1lAXBO.js`，旧 dist 备份 `~/content-pipeline-data/webapp-dist-before-20261211-1812`。页面实测：Default 协调房间 横条 → 漏斗（100% / 58% / 10% / 0.6%，「卡在办结」）→ 拖延的形状 → 承诺看板 → 承诺进出（按周，近 8 周新增 507、到期 49、办结 0、逾期 30）；方向房间每周时间走势 10-19…12-07 日期顺序、每柱标小时；99wiki 协调房间漏斗 + 承诺进出按月（5–12 月）。99wiki 协调房间没有结论横条：拖延的形状从未对 99wiki 跑过（属 P6.9 六房间刷新）。注意：横条里的「1799 条」来自较早的审查快照，漏斗是实时的 1933 条，重跑审查后一致。
- 2026-12-11 P6.14 ✅ 改后实测（Default，1280 宽）：协调 责任人 3+3 并排、发现 3 列（行高 261 / 334）；方向 概览 1150×384 在上、发现 3 列；团队 概览 1150×416 在上、「被否方案」占满一行、发现 3 列；各方 概览 1150×223 在上、发现 2 列；均无横向溢出。前端 CEO 测试除既有 `ceo-room-clarity` 2 条外通过；`npx vite build` 通过。
- 2026-12-11 P6.14 上线：合入 main `3b83ae7d`，18:26 换前端 `index-C7pAHsa4.js`（只改前端，API 未重启），旧 dist 备份 `~/content-pipeline-data/webapp-dist-before-20261211-1826`；线上协调房间复核布局与预发一致。
- 2026-12-11 P6.15 ✅ 实测（Default，1280 宽）：漏斗 1933→1123（留存 58%）→201（留存 18%，标卡点）；有截止日 201 条 逾期 175 · 未到期 25 · 办结 1；按月 更早 446 / 7–12 月 260/298/281/269/295/84，缺口 74–97%；漏斗与月份两栏 557×198 等高。承诺进出两张日历 555×181 并排，364 格，近半年新增 1503、到期 137、逾期 118。规划台焦点 5 卡两列（每卡 551×299），复盘 / 注意力 / 外发三块 373×294 一排；均无横向溢出。api ceo 496 通过；前端新增 3 条通过，既有失败 `ceo-room-clarity` 2 条、`knowledge-operations` / `knowledge-pivot` 各 1 条（main 上同样失败）。
- 2026-12-11 P6.15 上线：合入 main `e7e6bf09`，18:38 重启 API（`/tower/funnel` 带 cohorts、`/tower/commitment-flow` 带 calendar），18:39 换前端 `index-td-51XEX.js`，旧 dist 备份 `~/content-pipeline-data/webapp-dist-before-20261211-1839`。
- 2026-12-11 P6.15c 今日焦点卡片紧凑化：徽标与标题同行、简述 / 建议动作限两行、依据与置信折叠；实测 1280 宽 5 张卡三列 365×164，焦点区高 1395 → 484，无横向溢出。合入 main `df6d6738`，18:41 换前端（只改前端），旧 dist 备份 `~/content-pipeline-data/webapp-dist-before-20261211-1841`。
- 2026-12-11 P6.16 上线：合入 main `3023395b`，18:59 重启 API，19:01 换前端，旧 dist 备份 `~/content-pipeline-data/webapp-dist-before-20261211-1901`。重跑（全部 local-mac、succeeded）：三个问题 Default `e85278ed` / 99wiki `97f3ea20`，每周反思提示 4 条（Default 1、99wiki 3）。新文案无英文字段名、无本人第三人称、无守约率。实测 Default：首屏开场句 + 3 问，「依据」折叠默认关闭（y=931），「这一周的痕迹」从 y=2135 提到 1145；点「回应这一个」回答框出现在该问题卡片内；「我的异常沉默」只列本人 5 场（含会议名与异常分）。api 全量仅既有 frozen-legacy 失败；webapp 新增 1 条通过，既有失败 4 条不变。
- 2026-12-18 P6.17 后续调整：单场归属审核移入「核」第二个子页，保留会议列表批量入口。会议组件 11 项测试及前端类型检查通过。
- 2026-12-18 P6.17 样式调整：单场归属审核沿用会议主题，分组展示当前归属、待核实建议和来源。会议组件 12 项测试及前端类型检查通过。
- 2026-12-18 P6.17 归属审核按会议去重并折叠关联来源，本场原文和带定位的引文单列。会议组件 13 项测试及前端类型检查通过。
- 2026-12-18 P6.17 关联会议展开后显示真实标题，按工作区批量读取可见来源，保留原文跳转。API 单测 4928、归属集成 21、前端会议组件 13 项及两端类型检查通过。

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
- 2026-12-10 线泳道新增「责任人」维度（`feat/kb-lane-owner`，基于 `main@d45bd71e`）：泳道此前只有「证据类型 / 项目与相关方」两种分法。① 只读补字段：新 `views/memberOwners.ts` 在线详情里给成员补 `ownerName`——会议问题取问题账本的责任人，会议承诺取承诺人（经 `v_mn_meeting` 限定本工作区）；裸说话人占位（「说话人4」）不算责任人，带角色说明的（「说话人1 → GR/美租/金融战略负责人」）只留后半段；文档、决议等没有责任人的成员不配。② 前端 `StorylineLineLanes` 的分组逻辑改成按维度通用（项目 / 相关方与责任人共用排序、小道合并、未标注计数），责任人维度下没有责任人的成员只在标题行计数；tooltip、悬停卡、详情面板都标出责任人。③ 已知局限：现有 1,021 条会议问题只有 13% 填了责任人，多数线在该维度下仍是「未标注责任人」，责任人补充后自动变好，不改数据。测试：接口 +4 例（全量 1879），前端 +5 例、改 1 例。
- 2026-12-11 G-B6 董事会厅三个简报面板合并为一个（`refactor/ceo-boardroom-panels`，P2）：②预读包草稿、⑥一页纸套版、⑦历史档案读的是同一张 `ceo_briefs`，却各自 `fetch('/briefs')`——同屏三条全表查询（LIMIT 30），目录内容还大量重叠。① 新 `rooms/Boardroom/BriefPanel.tsx`：一条 `/briefs` 同时供养「预读包目录」与「历史场次」两个 tab，`/one-pager` 改惰性（只有切到该 tab 才拉），删掉旧的三组件（`PrebriefDraft` / `VersionsTabs` / `BriefArchives`）；同屏请求从 3 条降到 1 条（切一页纸才 +1）；② 三态显式：`loading` / `empty`（还没有简报）/ `failed`（读取失败，带 HTTP 码），G-B2 的「仅显示最新 N 份，共 M 份」截断提示随之迁入并保留；③ 多选范围时「重新汇编」按钮**禁用并说明**「重新汇编一次只能重新汇编一个范围」——后端本来就会 409，之前是点了才收到一句看不懂的错误；④ 顺带修好契约守卫的漏报：`${BRIEFS}${...}` 这类常量拼接原先被当成「不是本房间的请求」静默跳过；现在先展开文件内字符串常量，展开不掉的插值一律记 `unresolved` 让守卫失败。守卫的「自身有效」断言也从写死数量下限改成「每个面板都必须有调用」，面板合并不会再把守卫弄红；⑤ 执行计划里「`ceo_prisms` / `ceo_attention_alloc` 移回 Compass」已核对：Boardroom 现在没有任何面板读这两张表（前端 panorama 的 `prisms` 是图例构造，不是 `ceo_prisms` 表），无可迁移内容，若后续要把棱镜折线从 Panorama 收回 Compass 另立 goal。api 单测 **244 文件 / 1831 用例通过**（+1 文件 / +18 用例）；api / webapp `tsc` 通过，webapp `vite build` 通过；无 schema 变更。Relates: ADR-006 CEO 信噪比审计 · 第 6.x 节 P2 / 执行计划 6.6 G-B6
- 2026-12-11 G-B7 董事会厅承诺面板收敛（`refactor/ceo-boardroom-panels`，P2）：面板 meta 写着「与塔台实时一致」，但两侧口径根本不同——塔台有 7 天宽限、只把有截止日的算逾期，这里既不算逾期也没有宽限；而且整个工作区的承诺全摊在屏幕上，董事会厅最该先看的「董事本人承担的那几条」淹在几十条里。① 后端 `listPromises` 用 `ceo_directors.name = owner_name` 标出 `owner_is_director`，排序把董事承担的提到最前；窗口函数 `COUNT(*) FILTER (… ) OVER ()` 一次给出**全量**董事承担条数（`directorOwned`），不是本页数；② 前端 ④ 面板显示「董事承担 M 条」（tooltip 写明按姓名比对、可能漏配）、责任人列加「董事」标记，右上角新增「逾期与责任分布看塔台（7 天宽限）→」链接（新 `ceoTowerLink()`）；③ 假表述删掉：`service.ts` 注释与前后面板 meta 改成真实分工「与塔台同一份账本 · 这里看谁答应了什么，逾期判定在塔台」；④ 不做假子集：归属靠姓名判等，匹配不上的照常显示并归入「其他归属人」，不声称这些是「董事会专属承诺」。api 单测 **245 文件 / 1839 用例通过**（+1 文件 / +8 用例）；api / webapp `tsc` 通过，webapp `vite build` 通过；无 schema 变更。Relates: ADR-006 CEO 信噪比审计 · 第 6.x 节 P2 / 执行计划 6.6 G-B7
- 2026-12-11 G-B8 董事会厅「hero 三问」与 ⑤ 反方演练二选一（`refactor/ceo-boardroom-panels`，P2 / D-B2）：两者回答的是同一个问题——「别人会怎么质疑我」。⓪ 里的 hero 三问是每周自动产出的必答题；⑤ 是按需 LLM 生成的攻击/防守，绝大多数时候是空的（要点按钮才生成），却常驻并排占一整条 `spanFull`，等于同一信号出现两次、还多一次 LLM 触发入口。处置：保留 hero 三问；⑤ 收进 ⓪ 的 `<details>` 展开区，说明写「按需生成（与上面三个必答题不重复：这里练怎么答，不另列问题）」。能力不删、首屏不再重复。api 单测 **246 文件 / 1844 用例通过**（+1 文件 / +5 用例）；api / webapp `tsc` 通过，webapp `vite build` 通过；无 schema 变更。Relates: ADR-006 CEO 信噪比审计 · 第 6.x 节 P2 / 执行计划 6.6 G-B8
- 2026-12-11 G-B9 董事会厅 ③ 外脑批注折进二级 tab（`refactor/ceo-boardroom-panels`，P2）：① 董事关切雷达与 ③ 外脑批注本来都是「本房间之外的质疑声音」，分开摆要读标题才分得清用途；批注常年只有零星几条却常驻占半个网格、每次还发一条请求。处置：新 `ConcernAnnotationsTabs.tsx` 把 ①③ 合成一个 Block 的两个 tab，未选中的 tab **不挂载**（不点开就不发请求、不渲染空骨架），能力全保留；`RoomDetails` 里的面板从 5 块降到 3 块（①③ / ④ / ②）。api 单测 **247 文件 / 1848 用例通过**（+1 文件 / +4 用例）；api / webapp `tsc` 通过，webapp `vite build` 通过；无 schema 变更。Relates: ADR-006 CEO 信噪比审计 · 第 6.x 节 P2 / 执行计划 6.6 G-B9
- 2026-12-11 G-B10 董事会厅 hero 规则层重写（`refactor/ceo-boardroom-panels`，P3 / D-B4）：hero 首屏十几条结论里，一半是不可核验的伪信号。逐条处置——① **统一门禁**：`severity === 'high'` 必须 `evidence.length > 0`，否则自动降 `medium`（喊得最响却点不开证据的，本来就不该是 high）；② **`decision_reversal` 加 90 天窗**（SQL `m.meeting_date > NOW() - INTERVAL '90 days'`，与 `recentDecisions` 一致），默认 `medium`，只有「最新简报目录仍在沿用被推翻的口径」才升 `high`（改口本身不是错，错的是还在照旧说）；③ **`overdue_commitments_exposure` 只认 `status = 'late'`**，去掉 `at_risk`（那是「可能延期」），文案「高优逾期」→「已逾期」；④ **`repeated_unanswered_concerns` 补证据**：`consistencyRun` 取 `c.source_meeting_id` 并 `LEFT JOIN v_mn_meeting`，evidence 指向「最早在哪场会上被问」，没有来源会议的关切换不到证据、也就进不了 high；⑤ **`brief_coverage_drift` 先下线**（D-B4）：旧判定是「关切主题前 3 字是否为简报目录子串」，中文里几乎什么都命中；kind 保留在类型里只为渲染历史 payload，prompt 的 finding 枚举也已摘掉；⑥ **规则层接收「规划台近 14 天已办结」**：`consistencyRun` 把这份清单读进 `consistencyFacts.closedIssues`（原先只喂给模型、规则层完全看不见），`sharesLongRun(≥6 字)` 判定闭环并把对应关切/改口下沉；阈值刻意不复用那个 3 字思路，短词重叠不算命中；`consistencyMemberHash` 加入 `ci` 让办结变化能失效缓存；⑦ **`boardroom-promises` 写入路径停用**：`handleBoardroomPromises` 不再调模型、不再 `INSERT ceo_board_promises`，显式返回 `{ skipped: true, reason: 'deprecated', message }`；prompt 文件顶部标注停用原因。**表 `ceo_board_promises` 保留未删**——删数据/删表需单独确认（🧑），届时可连带清 `prompts/boardroom-promises.ts` 与 PROMPTS 注册。api 单测 **248 文件 / 1866 用例通过**（+1 文件 / +18 用例；同步改写 `ceo-l4.test.ts` 的 boardroom-promises 用例与 `boardroom-consistency.test.ts` 的 4 类发现断言）；api / webapp `tsc` 通过，webapp `vite build` 通过；无 schema 变更。Relates: ADR-006 CEO 信噪比审计 · 第 6.8 节 P3 / 执行计划 6.8 G-B10
- 2026-12-10 会议信号在生产环境启用并重建（Default 工作区，经用户逐项同意后执行）：① 工作区开关 `contentLibraryQuality.storylineSignals` 设为 `true`（六类全开），原值备份在生产机 `/tmp/workspace-61307c1b-…-settings-before-signals-1796879951583.json`；② 重建前把 11 张故事线相关表整表导出到生产机 `~/content-pipeline-data/storyline-rebuild-20261210/`（带 `manifest.json`；`content_storylines` 3,567 行、`content_storyline_members` 5,200 行），恢复脚本 `storyline-restore.mts` 备而未用；③ `storyline-rule-rebuild --apply` 退出码 0：写入 28 条线、3,778 个成员，闸门关闭（kept 19,877 / excluded 0）；④ 与备份逐行核对：故事线 3,567 → 3,570（新增 3、删除 0、变更 28；页面可见 29 → 32），成员 5,200 → 7,516（新增 2,316 = 会议信号 2,301 + 会议问题 15，删除 0），页面可见成员 1,508 → 3,824。信号构成：判断 722、决议 587、假设 280、承诺 272、张力 251、反事实 189（与只读预演的 2,216 同量级）。新增 3 条线（「O1 房+人 · KR4 杭州（环投）」7 个成员、「O2 金融 · KR1 募(1亿)」4 个、「战略合作」3 个）已逐条查看，内容正常，保留。重建语义是**只增不删**（`mergeStoryline` 取成员并集），所以没有清理任何旧线。未在浏览器里实际查看页面效果（需登录线上站点），以上数字来自数据库与备份的比对。⑤ 同时合入生产机本地已上线的 `feat/kb-lanes-role`：线泳道「证据类型」维度改为按作用分层（材料 → 群讨论 → 问题按战略 / 运营 / 治理 / 分析细分 → 认识 → 行动，圆点形状按信号子类型、空心实心按问题状态），与上一条「责任人」维度合并后三种维度并存（`merge/kb-lanes-role-owner`）。
- 2026-12-11 G-R1 三室 hero 与 Compass / Situation 首屏读取失败可见（`feat/ceo-snr-phase3`，审计 §12 R-1）：Premortem / BlindspotRadar / ThreeQuestions 原来 `r.ok ? r.json() : null` + `.catch(() => setX(null))`，接口 500 时显示"暂无报告。需要近期会议里记录的决策"等"缺资料"文案，把用户引向补资料；Compass 首屏 5 个请求、Situation 3 个请求同样把失败折成空（Situation ④ 覆盖度警报失败时显示"coverage 完整"）。处置：`rooms/_shared/DataState.tsx` 新增 `readRoomJson`（非 2xx / 非 JSON / `ok:false` 抛错，组件里仍写字面量 `fetch(...)`，契约守卫照常核对路径）与 `LoadError`（写明哪份数据读取失败、原因、"这不代表没有数据"、重试）；三个 hero 区分失败与暂无；Compass 与 Situation 改 `Promise.allSettled` 按请求记失败，对应面板显示 `LoadError`，计数在失败时显示 `—`。新增 `api/tests/unit/ceo/ceo-room-load-error.test.ts`（11 用例，静态扫描 5 个文件）：RED 10 失败 → GREEN；变异验证（Premortem 改回旧写法）守卫变红。全量 `api` 单测 1982 用例，1981 通过（基线 1971，新增 11），唯一失败为基线既有的 `frozen-legacy`（`routes/v1/knowledgeSchema.ts` 561 → 580，与本线无关）；`webapp` `tsc` 与 `vite build` 通过；后端 `getLatest*` 不吞错（500 会到前端），无需改后端
- 2026-12-11 G-H1 首页概览读取失败可见（`feat/ceo-snr-phase3`，审计 §12 H-6）：`rooms/pulse.ts` 四段查询（六棱镜、六张结果表、规划台议程、运行记录）的异常全部吞掉，六表都失败时 `rowId` 全空，首页显示"六室尚未生成分析报告"并引导去建目标；飞书六格显示"暂无 AI 结论"。处置：保留"单表失败不影响其他房间"的部分返回，房间级新增 `loadFailed`，整体新增 `failedSources: ('prisms'|'planning'|'runs')[]`；首页在有失败时显示"X、Y 读取失败，下面只显示读到的部分"（规划台失败时加注"已办结标记可能缺失"，本周议程数显示 `—`），房间卡显示"结论读取失败"、评分显示"评分读取失败"，"尚未生成"引导只在没有任何读取失败时出现；飞书六格读取失败时显示"结论读取失败"。`rooms-pulse.test.ts` 新增 4 用例并在原用例补 `loadFailed` 断言（RED 4 失败 → GREEN）。全量 `api` 1986 用例，1985 通过，唯一失败为基线既有 `frozen-legacy`；中途触发 `as any` 棘轮（`[] as any[]`），已改为显式返回类型；`api` / `webapp` `tsc` 与 `vite build` 通过
- 2026-12-11 G-H2 首页与飞书共用一个"今日先看"（`feat/ceo-snr-phase3`，审计 §12 H-1 / H-2 / D-H1 / D-H4）：① 首页按棱镜分升序、飞书按 high 数降序，同一天可能指向不同房间；② 飞书按 `room.<room>:<rowId>` 判办结，而规划台、房间 hero、六室挑战条写入的都是 `manual:<rowId>`，全仓库没有 `room.` 键的写入方——首页办结过的房间晨间卡照推。原测试 `why-alignment-fixes` 第 4 例正是用不存在的 `room.` 键造数据才通过，改成生产格式后立即变红（复现）。处置：`rooms/pulse.ts` 新增 `roomAgendaKey()` 与 `pickPriorityRoom()`（候选：有结论、读取成功、未办结；排序：high 数 → 棱镜分低 → 发现数），`getRoomsPulse` 返回 `priorityRoom`；飞书 `pickHardestRoomChallenge` 改用它；前端 `priorityRoom()` 直接读后端结果，不再自行排序。`rooms-pulse.test.ts` 新增 4 用例，`why-alignment-fixes` 第 4 例改用 `manual:` 键（RED 5 失败 → GREEN）。全量 `api` 1990 用例，1989 通过，唯一失败为基线既有 `frozen-legacy`；`api` / `webapp` `tsc` 与 `vite build` 通过。注：G-F1 之后办结改挂 `finding_key`
- 2026-12-11 G-H3 入口门禁：证据与年龄（`feat/ceo-snr-phase3`，审计 §12 H-4 / H-5 / D-H2 / D-H3）：`extractRoomPulse` 原来只数 `severity === 'high'`，没有证据的 high、几个月前的结论都计入并决定推荐；飞书六格把 `degraded`（模型降级）写成"数据已陈旧"，真正超龄的结论反而没人标。处置：① `highSeverityCount` 只计 `evidence` 非空的 high，另报 `unevidencedHighCount`（六个旗舰结果的 finding 均带 `evidence` 字段，已逐一核对）；② 新增 `STALE_DAYS = 14` 与 `stale`：超过 14 天或有结果行却没有生成时间即陈旧，`pickPriorityRoom` 排除陈旧结论；③ 飞书六格 `degraded` 写"模型降级"、`stale` 写"已陈旧（N 天前）"，两者分开；④ 首页卡片陈旧时显示"已 N 天未更新"（年龄不明显示"更新时间不明"），模型降级单独标注；有结论但无可推荐房间时说明原因（已办结 / 超过 14 天 / 读取失败），不留空白。注意：会议流停更期间，房间结论不重算，首页"今日先看"会如实变空——这是 D-H2 的预期效果。`rooms-pulse.test.ts` 新增 4 用例，旧用例 fixture 补证据与生成时间（RED 4 失败 → GREEN）。全量 `api` 1994 用例，1993 通过，唯一失败为基线既有 `frozen-legacy`；`api` / `webapp` `tsc` 与 `vite build` 通过
- 2026-12-11 G-R2 作战室风险预演规则去恒定 high（`feat/ceo-snr-phase3`，审计 §12 R-2 / D-R2）：`high_friction_decision` 只要窗口内有一场决策会就固定 high（主会议是"最密集的那场"，永远存在）；被否方案 ≥5、沉默 ≥2 人是写死门槛，而取数只看最密集的 4 场，天然偏高。处置：① 取数 SQL 去掉 `LIMIT 4`，取近 12 周全部决策会的分歧密度（被否方案 ×2 + 张力 ×2 + 沉默，与原排序口径一致），JS 里排序取前 4 场做预演、全部场次作基线（`facts.baseline`）；② `compareWithBaseline`：基线跨度 ≥8 周且 ≥4 场时，主会议高于 P75 才为 outlier；③ `high_friction_decision` 仅 outlier 为 high，否则 medium（密度为 0 时 low），文案写明"高于本工作区近 12 周 75% 的决策会 / 属常见水平 / 历史不足未比较"；被否方案、沉默两条在 outlier 前提下才可能 high；④ 统一门禁：无证据的 high 降为 medium（与 G-B10 一致）；⑤ 基线并入输入指纹，基线变化会触发重算。注意：已落库的旧结果保持旧严重度，直到下一次输入变化或手动"重新预演"。`war-room-premortem.test.ts` 新增 9 用例（8 条规则 + 1 条取数，RED 8 失败 → GREEN）。全量 `api` 2003 用例，2002 通过，唯一失败为基线既有 `frozen-legacy`；`api` `tsc` 通过；未改 `webapp`
- 2026-12-11 G-R3 言行对账"被推翻"规则（`feat/ceo-snr-phase3`，审计 §12 R-2 / D-R3）：翻案查询不限时间（历史上翻过一次案就永久出现），且有 1 个已确认即 high——与 G-B10 改掉的 Boardroom"决策被推翻"同类。处置：① `sayDoRun.ts` 翻案查询加窗口：支持会议须在近 N 周（默认 12）内；② `sayDo.ts` 严重度：≥2 个已确认，或已确认翻案的支持会议被归到主线上，才 high；单个已确认、只有待复核均为 medium。`unmapped_hotspot` 的 40% 阈值复核后保留：它是"不属于任何战略线的会议占比"，本身有含义且带证据，不是恒定 high。已知遗留：`main_starved`（主线 12 周零会议）判 high 但 `evidence: []`，按 G-H3 口径不计入首页 high 数；它是可从主线清单直接核对的确定性事实，本 goal 未改。（更正：G-F1 只给它按 `lineIds` 建立稳定身份，证据仍为空——证据类型要求指向会议，零会议的主线没有可指的会议；是否让首页单独计入这类"确定性无证据"结论，待用户决定。）`compass-say-do.test.ts` 新增 5 用例（RED 2 失败 → GREEN；"≥2 个"与"主线"两例在旧实现下也为 high，作为回归护栏）。全量 `api` 2008 用例，2007 通过，唯一失败为基线既有 `frozen-legacy`；`api` `tsc` 通过；未改 `webapp`
- 2026-12-11 G-R4 删除态势室旧规则式盲区（`feat/ceo-snr-phase3`，审计 §12 R-2 / D-R1，用户已确认删除）：`situation/aggregator.ts` 的 4 条规则全是写死阈值（如"LP 维度 < 0.5"即 high），经 `GET /situation/blindspots` 供 `Situation/index.tsx` 折叠区"④ 规则型覆盖度警报"，与 ⓪ 盲区雷达（`/blindspot-radar`）形成两套盲区；查询失败时还显示"暂无触发盲点 — coverage 完整"。**删除清单**：① 后端路由 `GET /api/v1/ceo/situation/blindspots`（`rooms/situation/router.ts`）；② `listBlindspots`（`rooms/situation/service.ts`）；③ `computeBlindspots`（`rooms/situation/aggregator.ts`，108 行）；④ 前端 `Situation/index.tsx` 的 ④ 区块（71 行）、`BlindspotApi` 类型、`blindspots` / `alarmsOpen` 状态与对应请求。**保留**：`computeCoverage` / `REQUIRED_KINDS`（态势 dashboard、全景、运行处理器仍在用）。`api/openapi.yaml` 无此路由；仓库内唯一调用方为上述前端；`docs/ceo-app-samples*` 是历史样例未动。仓库外是否有调用方未知（115 看板等），如有会得到 404。验证：契约守卫（前端调用 ↔ 后端路由）通过、`vite build` 通过、全量 `api` 2008 用例 2007 通过（唯一失败为基线既有 `frozen-legacy`）
- 2026-12-11 G-R5 截断告知总数 + 刷新文案与调度一致（`feat/ceo-snr-phase3`，审计 §12 R-3 / R-4 / D-R4）：① 盲区雷达只渲染前 8 项、言行对账会议流向只列 6 条线、推荐主线只列 3 个，均不告知总数 → 超出时写"显示 N / 共 M"。② 核对调度：hero 没有固定的周定时（周日 21:00 只入队 `panorama-aggregate`）；实际是 `l4/autoRefresh.ts` 每天 04:30 检查输入是否变化，变化才入队、同一生成项 7 天内最多一次、输入指纹不变直接跳过。作战室"每周自动"、态势室"每周更新"、董事会厅"每周自动"（审计 7.5 节记过，G-B10 未改到）统一改为"输入变化时更新（7 天内最多一次）"，与 Tower G-T7 的措辞一致；按 D-R4 不新增定时任务（会议流停更期间定时重算只会重复改写旧结论）。新增 `api/tests/unit/ceo/ceo-room-copy-truncation.test.ts`（4 用例：`rooms/**` 禁用"每周自动 / 每周更新"、三室文案、两处截断提示；RED 4 失败 → GREEN）。全量 `api` 2012 用例，2011 通过，唯一失败为基线既有 `frozen-legacy`；`webapp` `tsc` 与 `vite build` 通过
- 2026-12-11 G-F1 finding 稳定身份，办结不再随重算丢失（`feat/ceo-snr-phase3`，审计 §12 H-3 / D-F1）：规划台"已办结"挂在 `manual:<rowId>` 上，rowId 是结果表最新一行，房间每次重算都换新，同一件事以"新"重新进入"今日先看"。处置：新增 `api/src/modules/ceo/shared/findingKey.ts`——`findingKey = hash(房间, kind, 排序后的主体 id)`，主体 id 取自 evidence 的会议 / 资料 / 承诺 / 人员 / 决策 / 关切 id 与 `lineIds`，文本不进 key；房间级 `roomFindingsKey = hash(房间, 排序后的 finding_key 集合)`。pulse 每个房间新增 `agendaKey = manual:fk.<room>.<roomFindingsKey>`（没有 finding 时回退 `manual:<rowId>`），`roomAgendaKeys()` 同时认新键与旧键 `manual:<rowId>`，已有办结记录继续有效；`pickPriorityRoom` 与飞书晨间卡随之生效。前端 `AgendaButton`、`RoomsChallengesStrip` 改写 `agendaKey`，`agendaState(pulse, item)` 同时认新旧键。**无 schema 变更**：身份由 payload 纯函数算出，对历史结果同样有效（计划原写"schema 变更"，实施中发现不需要）。语义：finding 集合不变则办结持续；出现新 finding 才重新浮出。新增 `api/tests/unit/ceo/finding-key.test.ts`（11 用例：身份稳定性 4、pulse 办结 4、前端写入方静态守卫 3；RED → GREEN），`rooms-pulse.test.ts` 1 处随接口改名。全量 `api` 2023 用例，2022 通过，唯一失败为基线既有 `frozen-legacy`；中途再次触发 `as any` 棘轮，已去掉断言；`api` / `webapp` `tsc` 与 `vite build` 通过
- 2026-12-11 G-F2 finding"知道了 / 暂时别提"与新 / 持续 / 已消失（`feat/ceo-snr-phase3`，审计 §12 G-F2 / D-F2，第 2 节共性问题 7"没有负反馈"）：① 迁移 `ceo/021-finding-states.sql`：新表 `ceo_finding_states`（主键 `(workspace_id, finding_key)`，`state ∈ {acked, snoozed}`，snoozed 必须带 `snooze_until`，工作区 RLS；幂等，只新增表；回滚 `DROP TABLE IF EXISTS ceo_finding_states`），登记进 `ensureCeoSchema` 与 `database/MIGRATIONS.md`（20 → 21）。② `rooms/findingStates.ts`：`withFindingKeys`（给 payload 每条 finding 补 key）、`isMuted`（acked 一直有效，snoozed 默认 14 天到期）、`parseFindingStateInput`（房间 / 状态 / 16 位十六进制 key 校验）、`setFindingState` / `listFindingStates`（严格 `workspace_id = $1`，不放行空工作区、不含共享工作区）。主体集合变化即为新 key，旧状态自然失效，不需要额外"自动解除"。③ 路由 `GET /api/v1/ceo/rooms/finding-states?room=` 与 `PUT /api/v1/ceo/rooms/finding-states/:key`（无工作区 400，输入非法 400）；六个 hero GET 接口返回带 `key` 的 finding。④ pulse：结果表改取最近 2 行，与上一版比较得 `newCount / persistingCount / resolvedCount`（无上一版为 null）；读取用户状态，已处理的 finding 计 `mutedCount`、不计入 `highSeverityCount`；全部 finding 都已处理的房间不进"今日先看"；状态读取失败记入 `failedSources: 'states'` 并按未处理计算。⑤ 前端：新 `rooms/_shared/FindingActions.tsx`（`useFindingStates` + "知道了 / 14 天内别再提 / 撤销"，已处理的条目淡化），接入六个 hero（DelayShape、ConsistencyAudit、Premortem、BlindspotRadar、ThreeQuestions、SayDoAudit）。**上线注意**：新表在 API 启动时由迁移创建；重启前 `ceo_finding_states` 不存在，pulse 会把 `states` 记为读取失败、首页提示后照常显示，hero 按钮保存会失败并提示。新增 `api/tests/unit/ceo/finding-states.test.ts`（17 用例：key 补充 1、状态读写 4、pulse 3、接线 9；RED → GREEN），契约守卫覆盖新增的 GET / PUT。全量 `api` 2039 用例，2038 通过，唯一失败为基线既有 `frozen-legacy`（中途 `migrations-inventory` 因 MIGRATIONS.md 计数未更新失败，已同步）；`api` / `webapp` `tsc` 与 `vite build` 通过
- 2026-12-11 G-H4 首页卡片收敛到三个元素（`feat/ceo-snr-phase3`，审计 §12 H-7 / D-H5）：原卡片 8 个元素 × 6 张（健康分、结论、待补资料、追问、发现数 / 高风险、待更新标记、日期、议程按钮）。现在每张卡只有：① 一句结论（读取失败 / 待补资料时占用同一位置）；② 一个状态，由新纯函数 `roomStatus()`（`webapp/src/apps/ceo/shared/roomPulse.ts`）按优先级取一：读取失败 > 待补资料 / 尚未生成 > 已办结 > 已陈旧 > 已全部处理 > N 条新发现 > N 条与上次相同 > N 条待看（已"知道了 / 别再提"的不计入）；③ 更新时间（陈旧时为"已 N 天未更新"，模型降级、输入已变化待重算并入这一行）。健康分移到房名悬停提示；追问只在"今日先看"出现；"纳入本周议程"留在房间 hero 与规划台。新增 `api/tests/unit/ceo/ceo-home-card.test.ts`（15 用例：状态判定 10 条直接导入 webapp 纯函数测试，卡片不得渲染追问 / 议程按钮 / 发现数 / 分数徽标 4 条 + 使用 `roomStatus` 1 条；RED 15 失败 → GREEN）。全量 `api` 2054 用例，2053 通过，唯一失败为基线既有 `frozen-legacy`；`api` / `webapp` `tsc` 与 `vite build` 通过。未在浏览器里看过实际效果（本地无数据库）

## P6.0 两条文档链路对照（2026-12-10）

**链路现状**
- vm46 `archive-ingest.mjs` 通过 ssh 写入 124 服务器自己的 `author` 库，不写 Mac mini。124 上 1840 条，最后一条新记录是 12-10 12:15（北京时间）；过去 24 小时只跑了 4 次。
- Mac mini 本机 `archive_raw_records` 有 1796 条，停在 12-06，是 124 那张表的旧副本。本机 `archive-import` 只在 12-09 12:18 手动跑过一次。
- Mac mini `feishu-archive`：sync 每 15 分钟拉原件（1299 份，1.7G）；笔记本抽了 845 份（808 份成功、37 份失败）；`decisions` 表只有 3 份人工决定，所以只发布了 3 份。12-06 以后的 80 份新原件：抽取 56 份成功、12 份失败，0 份进知识库。
- `~/feishu-workspace/vm46` 是 11-10 的一次性快照，不在同步。`~/feishu-workspace` 本身是飞书机器人的工作目录（lark-channel-bridge），其中 `Weekly/会议档案` 有 75 份与 vm46 原件是同一个文件，61 份已在 `meeting-holds.json` 里暂缓，另有 14 份没暂缓，会被当成文档再导一次。

**同一批原件的抽取对比**（两边都成功的 676 份）

| 项 | vm46 | Mac mini（feishu-extract-v1） |
|---|---|---|
| 正文长度 | 基准 | 571 份基本一致；66 份只有 50–90%；38 份不到一半（docx 36 份、pptx 2 份） |
| 抽取方式 | docx / pptx 用 pandoc，pdf 用 pypdf，md / txt 原样读 | 自带解析器（parse.cjs），docx 表格等内容丢失 |
| 失败 | — | 7 份 vm46 成功、Mac mini 失败 |
| 密级 | 关键词识别（商密、保密、行内、仅限、内部、未公开、薪酬、客户名单）；676 份中 339 份标为敏感 | 无，靠人工决定 |
| 正文日期 | `inferBodyDate`，676 份中 665 份有日期 | 无 |
| 去版本 / 标题规整 | `normalizeTitle` + `dedupLatestVersions` | 无 |
| 信号层级 | 596 份两边都为 high；34 份 Mac high / vm46 mid；7 份 Mac medium / vm46 low | 有，口径略宽 |
| 文档分析 | `archive-document-enrich.mjs`，676 份中 561 份已有 | 无（只有一段摘要） |

**结论**：P6.1 照搬 vm46 的抽取方式（pandoc / pypdf）、密级、日期、去版本；P6.4 照搬分析提示词。会议档案文件的暂缓名单要改成自动按指纹比对（P6.3）。

### P6.1 结果（2026-12-10）

- **原件来源补齐**：`sync.py` 按 vm46 口径同步三类来源（98wiki：feishu / projects；99wiki：feishu / wechat / projects）。非 feishu 来源套 vm46 的文件过滤，并且跳过所有隐藏目录（对端正在传的 `.rsync-tmp/` 半成品），这一条比 vm46 严。清单共 3101 份：98wiki feishu 568、projects 884；99wiki feishu 731、projects 869、wechat 49。
- **抽取工具与 vm46 同版本**：pandoc 3.9.0.2（`~/.local/bin/pandoc`）、pypdf 6.13.0（`~/Library/Application Support/content-pipeline/archive-ingest/.venv`）。样本里最差的 12 份 docx 和若干 PDF，本机和 vm46 抽出的正文完全一致。172 份抽样里，正文指纹、密级理由、信号分、层级、主题全部一致；只差在旧记录的 `dateSource` 为空，以及同一指纹挂在不同路径或来源下。
- **首次入库**（`--apply`，`archive_ingest_runs.mode = 'local'`）：去版本后 2170 份候选，丢掉旧版本 512 份；已有 2095 份；新增 75 条路径，合计 49 条新记录（同一文件同时出现在 feishu 和 projects 下）；70 份抽取成功，5 份失败。失败的都是只有图片、没有文字层的 PDF，vm46 同样抽不出，记录保留 `extraction_status = failed`。
- **未接入调度**：launchd 定义在 `onekeydeploy/feishu-archive/com.contentpipeline.archive-ingest-local.plist`，每 30 分钟一次，跑主检出。本分支合并后再装。
- **笔记本 v1 抽取暂停**：`auto-enroll` 已改名 `auto-enroll.disabled-P6.1`，新来源不再进笔记本旧队列。改动前的脚本和清单备份在 `~/content-pipeline-data/feishu-archive-before-P6.1-20261210/`。
- **与 124 对账留给 P6.6**：vm46 仍在写 124 自己的库（1840 条）。本机现有 1845 条，两边差多少由 P6.6 按指纹对账。

### P6.2 结果（2026-12-10）

- **存储**：`content_archive_settings`（全局一行，带 revision）和 `content_archive_settings_history`（每次保存一行），见迁移 `035-archive-settings.sql`，已加入启动清单。归档来源跨工作区，所以两张表登记在 RLS 守卫的 `GLOBAL_TABLE_WHITELIST`。初始值与 P6.2 之前写死的行为一致：98wiki → default，99wiki → 99wiki；机密理由为商密、薪酬、客户名单、未公开；自动发布关闭；抽取每 30 分钟；文档分析关闭，每天 03:00，每次最多 50 份。
- **权限**：只有超级管理员能看能改。设置影响所有工作区，用某个工作区的 owner / admin 判断不合适。保存时带 revision，别人先改过就返回 409；映射到不存在的工作区返回 400。
- **谁读设置**：
  - `archive-import`：不给 `--holds` 时，从设置读目的工作区、机密理由和暂缓集合。暂缓集合 = 人工名单 + 与会议重复的文件（开关打开时）。给 `--holds` 时行为照旧。
  - `archive-ingest-local --scheduled`：按 `ingestIntervalMinutes` 决定这一轮跑还是跳过。launchd 每 15 分钟唤醒一次。
  - 自动发布（P6.3）和文档分析（P6.4）的字段先存着，由各自的目标接入。
- **和计划不同的一处**：原打算把 `Weekly/会议档案` 路径下的文件自动暂缓。实际查下来，`archive_raw_records` 里没有一条路径在这个目录下：会议文件是经飞书频道以别的路径进来的。所以改为按正文比对：正文去空白后的前 300 字与 default 工作区的会议资产一致，就暂缓。这与当初生成 69 份暂缓名单的 `--capture-holds` 口径相同，两处现在共用同一个函数 `meetingDuplicateShas`。
- **验证**：在活库的事务里把迁移跑了两遍，读取、保存、写历史都正常，最后回滚，活库没有留下改动。单测：后端 6 条（archive-settings），前端 3 条（archive-settings.test.tsx）。
- **合并重启后要做**：把 `~/Library/Application Support/content-pipeline/feishu-archive/meeting-holds.json` 的 69 个指纹写进设置的暂缓名单，备注「P6.2 迁入：会议暂缓」。

### P6.3 预演（2026-12-10，待用户确认）

- **怎么跑**：`archive-publish-auto` 读设置。对每个来源先预演，再按预演指纹提交；预演和提交之间有新记录进来，就整批回滚，等下一轮。
  - 低于门槛的文件记为 belowTier，不导入。
  - 个别文件校验失败只计数，不让整批卡住；人工 `archive-import --apply` 仍是整批回滚。
  - launchd 定义在 `com.contentpipeline.archive-publish-auto.plist`，每 30 分钟一次。开关关闭时 `--scheduled` 直接跳过。
- **预演条件**：在活库事务里临时建设置表，用迁移默认值（门槛 low），加上 69 份会议暂缓（与会议重复的自动识别出 58 份，都在 69 份里），跑完回滚。
- **结果**：

| 来源 → 工作区 | 新增 | 刷新 | 暂缓 | 低于门槛 | 失败 |
|---|---|---|---|---|---|
| 98wiki → default | 19（内部 10 / 公开 9，全部高层级） | 162 | 35 | 0 | 0 |
| 99wiki → 99wiki | 26（机密 1 / 内部 11 / 公开 14；高 23、中 1、低 2） | 84 | 34 | 0 | 0 |

- **刷新的来历**：这 246 条在 2026-12-09 16:06（悉尼）被一次批量更新动过 `updated_at`。这比本目标早，下次人工导入也会刷新。刷新只同步元数据和层级，密级只会收紧。
- **门槛验证**：门槛改为 high 后，99wiki 新增降到 23（中、低的 3 份被挡），98wiki 不变。
- **逐份清单**：`~/content-pipeline-data/archive-p63-preview-20261210.json`。
- **集成测试**：`archive-import.db.test.ts` 已加门槛和清单断言。本机没有 Docker 测试库，项目规定不连开发库，所以这一条没跑；实际行为已由上面的活库回滚预演覆盖。

### P6.1–P6.3 上线（2026-12-10 18:06–18:15 悉尼）

- **代码**：main 快进到 `20ea1d7e`（本地，未推送）。
- **前端**：从干净的 worktree 构建 dist 并替换，线上 bundle `index-DCIZdYZF.js`。旧 dist 备份在 `~/content-pipeline-data/webapp-dist-before-p6-20261210-1806`。
- **API**：`launchctl kickstart -k` 重启。迁移 035 已执行（content-library applied 1, pending 0），启动日志无错误，未登录访问 `/api/v1/knowledge/archive/settings` 返回 401。
- **设置**：第 2 版，写入者 `ops:P6.3 用户确认 2026-12-10`：暂缓名单写入 69 份，自动发布打开，门槛 low。
- **首次发布**：新增 98wiki → default 19 份、99wiki → 99wiki 26 份；刷新 246；暂缓 69；失败 0。45 个 `doc.ingested` 事件都已被文档消费者处理（kernel_outbox_consumed）。用知识库投影核对过，两个工作区都能看到新文档。
- **定时任务**：`com.contentpipeline.archive-ingest-local`（每 15 分钟唤醒，按设置间隔执行）和 `com.contentpipeline.archive-publish-auto`（每 30 分钟）已装。首轮都退出码 0：抽取 0 条新增；发布 0 条新增，说明重复执行不会重复导入。日志在 `~/Library/Application Support/content-pipeline/archive-ingest/`。
- **vm46 原链路仍在跑**，写 124 自己的库，与本机互不影响；停掉它留给 P6.7，需用户确认。

### P6.4 结果（2026-12-10）

- **照搬内容**：与 vm46 `archive-document-enrich.mjs` 相同的部分：提示词逐字一致，正文截前 12000 字，JSON 不合法时让模型修复一次，最早入库的先做，写回 `document_enrichment` / `document_enriched_at` / `updated_at`。多了一项检查：四个顶层字段必须齐全。分析写回会改 `updated_at`，自动发布据此把分析同步到知识库文档。
- **模型**：本机只有智谱 GLM 可用（`claude` 和 `zhipu` 两个 provider 都走智谱）。vm46 先用 claude-sonnet-4-6，失败再用 deepseek。在 4 份 vm46 已分析过的文档上对照：
  - 3 份会议逐字稿：两边结构和数量相当。
  - 「研究漏斗」：本机论断数偏少（12 对 20），而且更保守，原文没注明出处的数字标「待核验」；vm46 都标「原文有据」，并逐字引用原文。
  - 换 glm-5.3 / glm-5.1 后也没有更丰富（8 / 10 条），所以选 glm-5.3-flash，提示词不改。
- **密级**：机密文档同样发给外部模型分析，与 vm46 一致。模型调用没有外发门禁，门禁只管飞书外发。
- **历史补跑**：203 份，5 并发，跑了约 50 分钟，中途多次遇到智谱 429 限流（与会议归档批次共用额度）。成功 202 份：智谱通道 201 份，路由兜底 1 份。失败 1 份（429），留给次日的每日任务。完成时已有 199 份同步进知识库文档，其余随下一轮自动发布同步（每 30 分钟一次）。
- **设置**：第 3 版，分析开启，每天 03:00，每次最多 50 份。
- **每日调度**：计划任务 `archive-document-enrich-daily`（scheduled-task:6926baea…）由 9daa99ab 建立，每天 03:00 悉尼，首次运行 2026-12-11 03:00。

### P6.5 结果（2026-12-10 18:46 悉尼上线）

- **位置**：知识库「知识流水线运行状况」（`/kb/runs`）顶部新增「文档归档链路」，只对超级管理员显示。数据来自 `GET /api/v1/knowledge/archive/status`，只读事务。
- **四段内容**：
  - ① 原件同步：sync.py 日志里每个来源最近一行（远端文件数），以及最近一次运行时间。
  - ② 本机抽取：最近一次运行、新增和失败数、近 24 小时 / 7 天新增、抽取失败累计。
  - ③ 自动发布：开关和门槛；每个工作区最近一次导入（新增 / 刷新 / 暂缓 / 失败）；未发布数（不含暂缓名单）；待同步更新数。
  - ④ 文档分析：开关和每日时间、最近一次运行、成功和失败数、已分析 / 待分析。
  - 每段同时显示对应 launchd 任务是否已加载、最近退出码。
- **告警**：
  - 定时任务未加载，或退出码不为 0
  - 同步超过 45 分钟没跑
  - 抽取超过「间隔×2+15」分钟没跑
  - 自动发布超过 75 分钟没跑或最近一次没成功
  - 文档分析超过 26 小时没跑，或积压超过两天的处理量
  - 自动发布关闭时提示
- **验证**：用临时超级管理员会话通过 HTTP 调了一次（用完即删）：返回 200，无告警，三个定时任务都已加载、退出码 0。单测：后端 5 条，前端 2 条。

### P6.6 对账（2026-12-10 18:55 悉尼）

- **12-06 以后的新原件**：本机抽取最近一轮 inserted 0、全部 deduped，说明当前原件都已入库（P6.1 首次入库新增 49 条）。
- **与 124 按文件指纹比对**：124 有 1840 条，本机 1845 条，两边共有 1828 条。
  - **只在本机（17）**：projects 14、feishu 3，是 vm46 没收进来的；其中 1 份抽取失败。这是新链路多出来的部分，不需要处理。
  - **只在 124（12）**：
    - 2 份是 vm46 正在传输时的半成品（`.rsync-tmp/` 下的同一个 PDF）。vm46 把它们入了库，其中一份标成 success，这是 vm46 的缺陷；本机按设计跳过。**不补。**
    - 1 份 `98wiki/feishu/20261208_贵阳白云城投一期运营服务方案_v2.pptx`：本机清单里有这份文件，但同名的较新版本已经入库，按 vm46 同样的去版本规则被去掉。vm46 是在不同轮次分别看到这两份，所以两份都入了库。**不补，口径一致。**
    - **9 份 2026-12-07 的文件已从 vm46 归档目录删除**（99wiki feishu 8 份、wechat 1 份），本机同步开始时就已经不在了：
      - 姜行工资代发客群经营传达稿（.md / .docx / 公文版.pdf / 公文版v2无附件.pdf，共 4 份）
      - 个贷-关于协助开展表外业务同业对标分析的联系函.docx
      - 对标平安银行分析报告20260428_计划财务部.docx（vm46 上只剩临时上传目录里的一份）
      - 姜行长与刘静对话过程梳理_双视角点评版.pdf
      - 平安银行对标分析_基于姜行长代发客群部署.pdf
      - 20261207-平安信用卡数智化转型的五维跃迁.md（wechat）
      - 源头删除可能是有意的，**是否从 124 补回由用户决定**。
- **文档分析**：两边共有的记录里，本机有分析而 124 没有的 142 份；124 有而本机没有的 1 份，它就是补跑里那份因 429 失败的，会由每日任务补上。

### 会议原件流转总览（2026-12-11，用户追加）

- 独立分支增加生成中心「原件流转」标签、只读状态接口及会议流转任务说明。
- 展示本机监听清单与任务状态，会议解析结果按当前工作区过滤。明确显示镜像到 Weekly 尚无自动转存，清单变动时间不作为监听心跳。
- 实现与验证在独立 worktree，合入本机 main 的时间由用户决定。
- 验证：新增后端 4 条和前端 2 条测试通过，API 类型检查、前端 `tsc -b` 通过。本机只读核对监听清单 217 个文件、211 个基线指纹、6 个新增解析回执，当前 default 工作区 6 场最近解析均成功。全量后端测试 1972 通过、1 失败（随后补充的路由 2 条另行通过）；失败为原 main 也能复现的 `knowledgeSchema.ts` 冻结行数基线超限（561→580），此次未改该文件。

### 每日质检总分显示修正（2026-12-11）

- 用户反馈 `/kb/runs` 的 7700%。后端 overall 按 0–100 存储，前端两处误按比例乘 100；改为显示「77 分」等实际分数。
- 只读核查 99wiki 当天 overall=77、status=fail。失败来自运行成功率 19/42、承诺逾期 15/19、承诺无负责人 50/85。总状态取最差维度，因此平均总分与 fail 可同时存在。
- 回归测试使用实际量纲的 77，断言显示 77 分且不出现 7700%。修正在独立分支，等待用户决定合入时间。

- 2026-12-11 16:15 悉尼，用户批准后 main 快进合入 `58a2ab45` 和 `7ea6b4c9`。前端重新构建替换、旧构建备份在私有数据目录，API 已重启。新状态路由对无工作区的 API key 返回预期 403 NO_WORKSPACE，前端页面 HTTP 200。99wiki 的 feishu/wechat/projects 已包含在现有 15 分钟同步中，补入会议流程说明。

### 统一调度来源接入（2026-12-11，用户追加）

- `/kb/scheduler-runs` 增加超级管理员可见的 T3／launchd 计划表和归档质检最近回执。原 API 后台运行账本及工作区筛选保持有效。
- 新只读接口 `/api/v1/knowledge/scheduler/overview`。共享内核通过本机 T3 SQLite 的只读连接读取本项目白名单字段，通过系统 plutil／launchctl 读取本机任务，通过批次私有 JSON 读取计数。提示词、凭证、原文和错误原文均不进入响应。
- T3 表结构、文件或任务状态不可读时显式报告未知，保留启停和来源信息。调度执行成功与内容质检结论分别显示，launchd 缺少触发时间时显示未提供。
- 实机核对 15 个任务定义、3 类质检回执，读取无错误。前后端针对性测试、类型检查和前端构建通过。全量后端测试 1978 通过、1 条既有冻结行数基线失败（main 同样复现）。

### 两工作区会议原件历史核对与自动转存（2026-12-11，用户授权）

- 用户选择同时核对历史并补齐未归档会议。98wiki → default，99wiki → 99wiki，原件及已有分析保留。
- 本机预检在去版本后识别 98wiki 244 份、99wiki 62 份候选。98wiki 已有 187 份（含同场识别）、重复原件 37 份、正文不足 4 份、待补入 16 份。99wiki 已有 8 份、重复原件 7 份、待补入 47 份。原件明细仅存私有 preview.json，尚未批量复制或提交分析。
- 新转存脚本使用文件/正文指纹及既有同场识别、原子写入和目标指纹保护，安装器配置 15 分钟转存和独立 99wiki 监听。现有默认监听器保留。
- 发现并修正来源工作区未显式传给资产创建的问题。回归测试先复现失败，修复后通过。已在本机创建 99wiki 专用上传来源，但尚未向其提交历史文件。
- API 总览按 default／99wiki 分别读取监听目录、状态及真实转存回执，其他工作区显示未配置。
- 针对性测试、API 与前端类型检查、构建通过。新任务安装及历史复制等待本次代码合入 main 后执行，合入时间由用户决定。

### 会议总览目录与样式跟进（2026-12-11）

- 原件同步卡片增加所选工作区的 vm46 来源目录和本机镜像目录；监听目录继续单独展示。
- 页面参考知识库运行页统一卡片、键值计数、状态色和最近会议列表，并增加窄屏布局。
- 首轮转存已完成 98wiki 16 份、99wiki 47 份；导入验证中发现显式 auto 模式覆盖来源 staged 默认，且来源的 workerHint 未传给入队。安装器改为明确 staged，上传入队沿用来源工作区和 workerHint。针对本次尚未执行的任务保存原路由与状态后暂挂，待 API 更新后恢复到 laptop-worker，保留正在执行的任务。

- 16:32–16:42 悉尼实机启用：统一调度返回 17 个任务、3 类回执、无采集错误；两个来源首轮共转存 63 份。更新了服务器/镜像目录和卡片样式。首轮路由纠正保留已有运行结果，50 条未执行/失败记录保存原状态后恢复到笔记本；已有在途结束后共享并发恢复 5。浏览器预览进入登录页，截图工具因桌面窗口不产出帧失败，登录后目视检查未完成。

- 后续模型核对：当前 worker 是智谱直连，批量出现 429；Bella 直连探测连接超时，现有隧道聊天端点 404，部分历史解析失败仍待通道恢复后重试。来源路由使用 EnqueueRunRequest 的 workerHint 字段，类型检查及上传回归测试通过。流程文档已补充实际启用状态、两个来源目录及该未解决项。

### 公共事务线独立归档来源（2026-12-11，用户追加）

- 用户指定新建 43 的 `public-affairs/{feishu,wechat,projects}`，连接现有公共事务线工作区；远端目录、本机镜像及独立会议监听目录已建立。
- 在独立 worktree 扩展原件同步、本机抽取、来源设置和自动发布；共享既有任务周期与每日文档分析。相同文件复用抽取结果并记录新来源路径，按目标工作区去重；自动会议暂缓只检查当前来源的目的工作区。
- 新增显式配置的会议来源档案、独立监听安装器及网页总览识别。空来源也有独立扫描回执，未扫描时不借用其他工作区的成功记录。初始化不把历史文件静默登记为已处理；保留既有来源、人工数据和监听回执。
- 配置安装有 main 分支检查、工作区行锁、全局设置 revision 校验和私有修改前快照。待用户决定合入本机 main 后启用运行配置。
- 验证：后端全量 2,100 条通过、1 条既有失败（`knowledgeSchema.ts` 561→580，main 单独重现）；API 类型检查和前端 `tsc -b` 通过。Python 同步测试 5 条通过；新来源真实 SSH 同步三个通道成功，均为空目录。安装器语法和空基线初始化核对通过，流程说明已更新。
- 用户批准启用后已合入本机 main、更新前端并安装独立监听。启用期间到达首份真实会议原件，暴露原始缓存表的旧来源 CHECK 约束；补迁移 036 并加入启动账本和安装前置检查。临时表验证先重现 23514，再连续执行两次迁移，确认新来源可写、98/99 与其他约束均保留。
- 19:27 悉尼核验：三个通道、来源映射及真实状态接口已接通。镜像 2 个文件（含索引 1 个），会议正文抽取 1 份并成功分析写回；知识库因同工作区已有会议自动暂缓 1 份。五个 launchd 环节最近退出码均为 0，每日分析仍为悉尼 03:00；原有设置完整保留，私有启用回执已保存。

### 工作区归档初始化 skill（2026-12-11，用户追加）

- 项目 `skills/workspace-archive-setup/` 固化目录、映射、来源 CHECK、共享任务、去重、历史核对、回滚及真实接口验收；Codex `.agents/skills/` 和 Claude `.claude/skills/` 以相对软链接共用一份技能。
- 配套 `preflight.mjs` 在数据库只读事务中核对当前代码、约束、目标工作区与专用来源，读取镜像、监听清单及 launchd 状态；不执行迁移、上传、模型调用或远端改动，不输出凭证、正文、日志。
- 实测 default/98wiki、99wiki/99wiki、公共事务线/public-affairs 预检通过；把公共事务线错误映射为 99wiki 时明确失败。技能格式校验通过。技能代码和入口在独立分支，合入时间由用户决定。
- 用户批准后 `d2b07903` 已合入本机 main。随后用户发现公共事务线跨区可见：来源归属正确，但该工作区已有 `is_shared=true`，读取规则将共享区全量纳入。用户明确选择关闭全员共享；通过既有工作区接口关闭并保留其他设置，实测公共事务线 A/B/C=200，default 与 99wiki A/B/C=404，会议库相同隔离。技能补共享语义和预检，不能将全员共享当作个人 CEO 跨区分析权限。

### 工作区会议解析完成推送（2026-12-11，用户追加）

- 独立 worktree 增加工作区飞书推送设置、版本化接口、只在 API 运行的 10 秒发送任务及持久化去重回执。公共事务线地址仅保存到私有数据库；接口不回显 webhook，原件与凭证不进 Git。
- 成功解析后推送标题和受成员权限保护的详情入口；跨工作区点击先校验成员再切换。保留现有共享设置，不生成免登录分享；发送经 kernel 外发门禁，secret 未确认拦截。超时/中断不自动重发。
- 迁移 052 本机执行两次，NOT NULL workspace_id、ENABLE/FORCE RLS 与策略均核验。临时表验证历史不补推、重复扫描去重、工作区隔离和旧回调不重复。相关后端测试与前端链接权限测试通过，类型检查和构建通过；全量测试只余已知冻结行数基线项，等待合入启用及真实发送回执。
- 用户批准后 `b547d209` 已合入本机 main 并启用。公共事务线真实测试经外发门禁送达，重复请求仍为同一回执、尝试次数 1；工作区继续仅成员可读。

### staged 导入标题漏判与推送卡片跟进（2026-12-11）

- 导入器加在文件名前面的 16/64 位内容指纹绕过原有录音标题规则，导致 Stage 5 跳过起名、标题质检错误通过。统一让这类标题进入起名和每日标题补救，保留来源日期、材料类型及人工标题保护。
- 先以合成文件名复现漏判和质检误通过，再核对 Stage 5 编排可依据本场原文完成标题写回；具体业务标题保留。相关 6 文件 66 条测试通过；全量 2,120 条通过、1 条既有冻结行数基线失败（knowledgeSchema.ts 561→580）；API 类型检查通过。
- 用户指出的文章已在本机保存修改前快照，校验源哈希、分析版本、人工保护及在途任务后只修正展示标题；A/B/C 真实接口及会议库均返回新标题，正文、分析、原文件名及日期保留。回执仅存私有目录，不改写原 run 的历史质检结论。
- 飞书通知改用 JSON 2.0 卡片：主题标题、工作区副标题、日期和材料类型、主按钮及成员访问说明。按用户追加要求加入已有一句话结论、SCQA 四格及最多两条张力摘要；截断长度、转义提及语法，不额外生成，未核实张力明确标记待核对。新摘要卡经既有持久化领取与外发门禁实发 1 次，飞书接收成功（attempts=1）；自动任务采用新版仍待用户决定合入本机 main。
- 用户手机截图显示 SCQA 双列过窄，调整为 S → C → Q → A 四段整行，各项标题与正文分行；摘要长度和张力标注保持原规则。相关 13 项测试及 API 类型检查通过；经外发门禁补发单列测试卡 1 次，飞书接收成功。修改保留在原独立分支，未自动合入 main。
- 用户要求按钮进入免登录分享页。推送改为复用本场有效 link 分享，没有时在门禁通过后创建七天分享；分享和发送领取在同一事务，未放行不创建公开能力，资产行锁使并发通知复用同一有效链接。保留成员入口和工作区非共享状态。相关 19 项测试、类型检查及前端构建通过；临时表验证过期/targeted 排除、同场复用和工作区守卫。真实测试复用已有分享、匿名详情接口 200、发送 1 次成功，工作区仍非共享。公网目前仍是旧 main，页面完整议题修复及新通知逻辑待用户决定合入后启用。

### 分享会议 A/B/C 展示修复（2026-12-11，用户反馈）

- 普通页 A/B/C 一直读取完整 A 数据后切换表现形式；共享页却随标签取 B/C 精简结构，使星云、共识、观点对位等 sections 丢失。共享壳统一读取 A，切换链接时清空旧数据并丢弃过期请求。
- 共享议题原先依赖不存在的普通路由 id 且只能调用成员接口。现由既有有效分享 token 验证后，按源资产工作区聚合本场议题，内嵌人物映射与已确认/拒绝的本场绑定。未增加工作区级公开接口、不返回名册候选；过滤批外会议问题与引文。页面显示只读卡片，隐藏跨轴、复核、绑定和成员追问入口。
- 实际只读 HTTP 路由验证 200、25 张议题、聚合完整、SQL 错误 0，无效 token 404。以这份真实回执在本地构建预览逐项点验：议题 25、星云人物节点 4；张力 4、共识 4、观点对位 2，与普通页一致；信念更新 0 来自原分析，无补造。
- API 和前端类型检查、前端构建、相关回归通过。全量 API 2,125 通过、1 项既有冻结行数基线失败；前端 118 通过、4 项既有失败，已在 main 的 ceo-room-clarity、knowledge-operations、knowledge-pivot 三文件复现。代码仅在独立分支，待用户决定合入 main。
- 用户于 2026-12-11 明确批准后，四项修复已随 `89270055` 快进合入本机 main；21:46–21:47 悉尼时间重建前端、重载 API 与本机空闲 worker。公网和本机均返回新 bundle，匿名分享接口包含 25 张议题、4 个关注点、4 条张力、4 条共识和 2 条观点对位，议题聚合完整且无读取错误；信念更新仍为原数据的 0。合入后相关 API 81 项、前端 4 项测试通过，API 类型检查与前端构建通过。两条其他 worker 在途运行未重启，工作区保持非共享；本次启用未重复发送飞书测试卡。

### 99wiki 历史会议质量补救（2026-12-11，用户追加）

- 用户授权补救并明确允许真实笔记本执行 30 篇缺失分析的补跑及后续质检，最多 5 篇并发、Bella 通道、去重和版本校验。初始会议库 65 条，33 条无分析、47 个标题候选；其中 2 条是隐藏空正文占位、3 条无分析记录已归并至同范围规范文档。65 份源哈希、旧标题、旧分析与页面状态已存私有目录，独立清单不混入旧 211 份归档统计。
- 会议库原先直接查询资产，包含议题视图已隐藏的占位及重复稿，造成列表可见而议题 404。列表改用既有 `v_mn_meeting` 的可见范围，并过滤软删除，分页在数据库过滤之后执行；保留拥有独立轴数据的资料版本，不删除原件。先以查询契约回归复现，再验证相关 14 条测试及类型检查通过；全量 2,130 条通过，唯一失败仍为既有 `knowledgeSchema.ts` 冻结行数基线。真实只读查询预期显示 60 条，5 条隐藏/重复记录不再进入库列表。
- 已在本机 main 提交 `8bc7ecf1` 并重载 API；用工作区实际成员临时 session 在公网复验，列表显示 60 条，隐藏占位与无轴重复稿均已排除、规范文档均保留，临时 session 随后撤销。管理员 API key 是全库视图，`X-Workspace-ID` 不会选择工作区，不能据此断言成员可见范围。
- 已逐篇校验源哈希、分析/名册版本、人工标题保护和在途任务后修正 17 个已有分析标题，A/B/C 与会议库回读一致；旧标题、原文件名、日期和材料版本保留在私有快照。另核清 5 处日期冲突：4 处按正文明确日期修正，1 处保留录音日期、区分次日导出日期；不修改正文或原分析内容，不计新增文章。30 篇缺失分析清单、哈希及已合入代码已准备交接，用户指定真实笔记本的 Bella GLM-5.3-Flash 代理执行，补跑与原生五项回执仍待收尾复检。

### Stage 5 标题需要证据时的专项补救（2026-12-11，用户反馈）

- 用户指出新共享会议仍显示导入文件名。实际 run 的叙述成功、分析写回，但 `stage5.title=needs_evidence`、原生标题检查为待核；旧流程只在叙述返回或节点标签可逐字核验时改名，没有专门补救。优先按决议等结构化锚点选题，避免按发言时间截取前 18 段而遗漏后段核心议题；无可用锚点时读取有正文的发言作为候选依据。
- 已写回且没有可核实标题时，仅追加一次字段级起题调用，逐字核对给定原文轮次，并继续沿用旧标题、runId、源哈希及人工保护的 CAS 写回。调用计入 Stage 5 的 `llmCalls`，`titleRepair` 区分找到候选、证据不足、调用失败及禁用；不记录原始模型回复或错误正文。原文不足仍保持待核，不以新标题补造结论；人工标题、并发修改及明确关闭生成的行为保持原保护。
- 当前文章已按原文修正展示标题，并保留脱敏转写材料标识、原文件名、旧标题、日期及旧 run 的真实质检回执。A/B/C、会议库及匿名共享接口均已回读新标题；正文和原分析未变。TDD 先复现叙述成功但标题未补救，相关 66 项回归及类型检查通过；全量 2,143 项通过，唯一失败仍为既有 `knowledgeSchema.ts` 冻结行数基线。

### 本批单一署名观点显示修复启用（2026-12-11）

- 接入独立分支的 3c5a8be4：A/B/C 的共识与分歧按当前会议人物解析归并同一署名下的不同主张，保留原主张、理由及历史分析；缺失或转述的另一方继续待核，不凭非空字段视为双方分歧成立。兼容既有人工录音标签与旧署名字段；合入时保留匿名共享接口携带的人名及人工名册绑定。
- 本批 195 篇实际页面数据重放覆盖 41 篇、51 张同署名卡片；这是显示覆盖数，不作为逐篇内容合格数。新增三种匿名共享视图的渲染回归，相关 API 9 项和前端 6 项通过，API/Web 类型检查及前端构建通过。全量 API 2,149 项通过，唯一失败仍为既有 knowledgeSchema.ts 冻结行数；前端全量 270 项通过、4 项既有失败（ceo-room-clarity / knowledge-operations / knowledge-pivot），新增三项共享渲染回归另通过。运行期原文与逐篇证据仅存批次私有目录。

### 共享会议标题存量回补与浅底可读性（2026-12-11）

- 另一篇新共享会议在悉尼 23:24 已由旧进程完成，早于 23:30 起题专项补救启用，原回执仍为 title=needs_evidence。已据正文分别核验合作方案、房贷 SP 分润口径与江苏银行，字段级回补标题并保留脱敏转写标识、源文件名、日期和旧分析；A/B/C 与实际成员会议库回读一致，未改写原生质检回执。
- 会议页的浅纸面标题继承了全局 --text，切到暗色主题时会变成近白文字；局部 --ink-4 也过浅。将旧全局文字变量限在 .meeting-proto 内映射到纸面色板，标题明确使用 --ink，次级文字加深，原有显式强调色保留。真实共享页 DOM 复现暗色全局文本下标题对比度约 1.05、导航序号约 2.39，补丁后约 14.91 / 4.75；三种共享视图及相关内容测试共 5 项、Web 类型检查与 Vite 构建通过。截图通道未产出帧，可读性依据为实际 DOM 计算样式与浏览器像素换算；不作为截图验收。

### 本批归属不完整的分歧显示修复（2026-12-12）

- 本批两篇待收口文章的共识面板仍把缺少第二方署名或转述的主张计为分歧。A/B/C 新增「归属待核的观点」，保留主张、理由、原转述标注及已确认人物；空立场明确标记，缺失或跨会人物不被补造为本场参会人。只将立场齐全且各侧人物归属相互独立的卡片保留在分歧计数，同署名观点沿用已上线的单列处理。
- TDD 先复现 3 项分类错误后修复，相关 API 6 项及匿名共享 A/B/C 回归 5 项通过；API/Web 类型检查、Vite 构建通过。全量 API 2,150 项通过、1 项既有 frozen-legacy 失败；前端 273 项通过、4 项既有失败，未新增失败。本批 195 篇实际接口重放保存于私有目录：A/B 精读有60篇69张、C独立数据有91篇115张归属待核卡片，未改写任何主张或原分析；覆盖数不代表这些文章均已完成原文验收。

### P6.17 会议详情 A/B/C 按任务重组：读 / 析 / 核（2026-12-12，用户新开）

- 分支 `feat/meeting-read-analyze-review`（worktree `/Users/oz/website/content-pipeline-rar`），2026-12-12 合入本机 main。
- A 读：议题脉络 + 常规纪要；左栏参会人只读（状态改按原稿标签匹配，原按展示名匹配会把已确认的人显示为未审核），确认入口统一到核。旧 `?dim=` 分析类深链跳到 `/b?view=`。
- B 析：张力（独立 tensions 接口、带原文核对）/ 共识与分歧（分歧图 + 观点对位）/ 人物（信念线 + 关注点星云 + 新认知）/ 情绪；「追问此会」和张力级追问从原工作台移入。
- C 核：待复核（议题「待复核」筛选，tab 显示待确认关系 + 无主承诺总数）/ 参会人（按原稿标签匹配复核记录）/ 原文 / 质量（决策质量、会议代价、staged 运行详情）。
- 新增只读接口 `GET /meetings/:id/transcript`（新路由文件 `routes/transcript.ts`，Stage 0 turn 与 #T 锚点同号，仅本工作区成员，API key 403）。原「回到原话」跳到的 `/b?turn=` 工作台从未处理 turn 参数，现指向 `/c?tab=transcript&turn=`。
- 体征徽章改为跳视图（质量/必要性→核·质量，张力/情绪→析）；外壳不再常驻运行详情；分享页只有读/析，`/c` 回落 `/b`。
- 测试：API 全量 299 文件 2,193 通过（含此前的 frozen-legacy 一项也通过）；webapp 125 通过、4 项既有失败（ceo-room-clarity / knowledge-operations / knowledge-pivot）；API tsc 0 错误。
- **发现**：webapp 根 `tsconfig.json` 是 `files: []` + references，`npx tsc --noEmit -p .` 实际不检查任何文件；须用 `-p tsconfig.app.json`（或 `tsc -b`）。此前本会话两次手机端提交据此报「tsc 通过」并不成立，其中 `MobileSubTabs` 引入 2 个类型错误（运行时无影响，但让 huoshanpro 远端 `tsc -b` 构建失败），另一会话已在 `1cd3a00c` 修复；本次另把 `MobileSubTabs` 的 value/onChange 改为 `NoInfer<T>` 防再犯。合入前 `tsc -b` 0 错误。
- 截图核对：本机预览（dist.next + 临时会话）手机 393 宽与桌面 1280 宽逐个 tab 看过；原文 tab 需 API 重启后才有数据。
- **待确认删除（🧑）**：`webapp/src/prototype/meeting/VariantWorkbench.tsx`（1,226 行，已无路由与引用，`CostAndTensionCard` 已复制到 `_qualityPanels.tsx`）。专家栈（原工作台左栏）随之不再展示；真实数据多为空（无 run.expertRoles）。
- **补回（2026-12-12，分支 `feat/p617-analyze-extras`）**：用户复查后要求补回原工作台两项。
  - 张力解读：axes 的认知偏差 / 心智模型 / 判断 / 情绪曲线张力峰按主题词配到每条张力。现为「析 · 张力」卡片底部的折叠面板，默认收起，无匹配不显示；逻辑照搬到 `_tensionInterp.tsx`，并补单测 `tests/meeting-tension-interp.test.ts`。
  - 跨轴线索：「相关 n」放在析的 tab 行右侧，轴随 tab 切换（张力→知识、共识与分歧→项目、人物→人物、情绪→会议本身）；分享页不显示。窄屏弹层改为 fixed 左右留边，原 absolute 右对齐会被左侧裁掉。
  - 已知：单主题会议里各条张力配到的模型和判断高度重合，原算法本就如此，未改。
  - 专家栈另做设计，与追问合并考虑（待用户确认方案）。
  - 验证：`tsc -b` 0 错误；webapp 283 项中 279 通过，4 项既有失败不变；手机 390 宽、桌面 1400 宽截图已核对。

### P6.18 会议详情「问」：追问 + 专家栈 + 花名册合并（2026-12-12，用户新开）

- 分支 `feat/p618-ask`（worktree `/Users/oz/website/content-pipeline-rar`）。
- 后端：
  - `ask/askPrompt.ts`：纯函数，拼 system 与 stdin。
  - `ask/askContext.ts`：读库组装上下文，复用 `getPersonDossier`、`listPeopleV1`。
  - `routes/meetingAsk.ts`：两个接口。
  - `config/meetingAsk.ts`：环境变量 `MN_ASK_MODEL` / `MN_ASK_TIMEOUT_MS` / `MN_ASK_CONCURRENCY`。
  - `meetingChat.ts` 只把 SSE 两个工具函数改为导出。
  - 参会人按 id、原稿标签或已确认人物 id 三种匹配，张力双方两种 id 都能用。
- 前端：
  - `apps/meeting/ask/`：Provider、抽屉、回答者选择、流式 hook、`AskButton`。
  - 外壳顶栏加「问」，各处就地入口见计划。
  - 析里原 `MeetingChatDrawer` 与「追问此会」按钮改为走「问」。
- 真实数据验证：99wiki 会议 76b75639，585 段原文、7 位参会人。
  - 模拟「网金条线汇报人」回答饭卡场景顾虑，引用了其本人发言 #T332/#T339/#T342。
  - system 约 7.5 万字，首次 cache 写入约 7.8 万 token。
- 已知：
  - 99wiki 工作区专家库为空（187 位专家都在 Default 工作区，按工作区隔离不跨区），抽屉里不显示专家分组。
  - 原 `MeetingChatDrawer` 的「接着分析会话问」模式不再有入口（全工作区仅 1 场会有会话）。
- 测试：
  - API 303 文件，2213 项全过（含棘轮：环境变量读取移到 `src/config/`）。
  - webapp 286 项中 282 项通过，4 项既有失败不变。
  - 新增 API 8 项、webapp 3 项测试。
  - `tsc -b` 与 API tsc 均 0 错误。
- 上线（2026-12-12 12:4x 悉尼时间）：已合入 main、重启 API、替换 dist。
  - 线上实测：手机端从张力「问」进入，预选双方，模拟姜斌和网金条线汇报人依次回答，引用各自原话。
  - 桌面端核对：议题卡片、析 · 人物「模拟提问」、原文选段浮条。
  - 上线后修了两处：CLI 路径在模块加载时读取，早于 dotenv，launchd 下找不到 claude；抽屉缺设计变量。另外原文浮条改为 fixed。
- 用户反馈（会议 211b0550）：纪要待办的负责人是裸名字「一帆」，问他返回 404。
  - 已修：兜底顺序为人物 id → 花名册同名或别名（唯一时）→ 只按本场原文提及模拟。
  - 分析没给参会人名单时，用原文说话人补齐候选。
  - 已重启 API，线上实测正常回答。
- **待确认删除（🧑）**：`webapp/src/prototype/meeting/MeetingChatDrawer.tsx`（已无路由内引用，仅剩 `VariantWorkbench.tsx` 引用），与 `VariantWorkbench.tsx` 一并待确认。

### P6.19 Meeting 与 KB 页面整理（2026-12-13）

- 改版前的 26 个文件已单独保存在本机提交 `c74dd299`，包括归档运维文件和两份构建备份。
- Meeting 按今天、会议库、执行账本、跨会分析、待复核组织。新建会议常驻，花名册、生成任务和采集来源收进管理。账本的五个页签保留所选范围，跨会分析不再默认选择第一个项目。
- 今天页按用户时区拆开逾期和本周剩余承诺，支持展开来源和进入账本。新建和会议库清除模拟进度、费用、专家与占位结论。停止执行上传的 TS 文件，保留顶层 summary 和 analysis.summary 两种 JSON 导入方式。
- 单场观点按人物列出，保留可核实的情绪时间轴。复核保留单场条件，异常会议标识不扩大到全库。通知切区后复查当前会话，公开分享仍单独只读。
- KB 日常入口为总览、故事线、文档、图谱、分析、研究产品。概念、入库、运行、质检收进管理。保留旧版链接、调度回执、入库明细、主题挂载与能力矩阵入口。
- 总览突出重点故事线和待处理项。故事线索引、文档筛选、证据详情及回跳保留上下文。窄屏分开显示索引和详情。图谱展开成员按工作区和范围取消过期请求。修正质检分差、失败计数下界、部分请求失败及重试。
- 两个模块各自维护路由，按页加载。KB 五类运营页拆分。后端独立注册今天、版本和恢复路由。版本读取、比较、备份和恢复限定当前工作区，旧单场快照兼容元数据中的会议标识。
- 验证通过 API 单测 306 文件 2271 项、API 类型检查和 webapp 生产构建。前端全量 424 项中 422 项通过，剩余两项为改版前已失败的 ceo-room-clarity 测试。原有两项 KB 失败已修复。
- 离线检查用模拟数据覆盖 45 个页面及兼容地址，在 390 和 1280 像素下共 90 次检查，无整页崩溃、白屏或整页横向溢出。只读演练未连接真实数据库，未执行恢复、合并、对外分享或部署。
- 现有限制仍在。账本筛选仅作用于已加载的最多 500 条记录，全文检索每次最多检查最近 12 场。今天和版本明细要求选定工作区的会话。主脚本仍超过 Vite 体积提醒阈值。
- 保留旧内容工具的有效路由和待确认的单场工作台、旧对话抽屉。未删除数据或表，未修改 WHY。此项不代表租户隔离线完成。

### P6.20 Meeting 与 KB 首屏加载（2026-12-13）

- P6.19 已在本机 main 发布，API、会议 Worker 和两个公网入口均已验证。本项目标继续降低首次加载成本。
- 主站和 CEO 按路由加载，图表和 PDF 移出首屏。两个首页预先加载各自的模块外壳与页面，登录检查完成才读取业务数据。Tailwind 改为构建期生成，拉丁字体和图标本地化，中文衬线使用系统字体。门户、仪表盘、任务列表才挂载按用户和工作区区分的任务缓存。
- 今天页独立读取统计和最近五场，后端按工作区、完成时间去重。范围目录首次使用时再读。总览使用轻量摘要和质检快照，30 天历史展开后再读，按失败区块重试。
- 故事线按证据数分页，保留筛选范围内的直达键，首批 30 条即可查看。扩展详情包含成员数据，仅在暂时不可用时回读基础详情。未引入跨请求的业务数据缓存。
- 生产构建检查（webapp 下 npm run check:entry）按入口、外壳和页面的静态脚本依赖去重，gzip 后今天页 128226 字节、知识总览 129093 字节，预算各 200000 字节。该测量不含样式、字体、数据和网络时延。
- API 308 文件 2282 项通过，另用本机临时 PostgreSQL 和合成数据验证最近会议查询 1 项。两端类型检查和生产构建通过。前端全量 454 项中 452 项通过，剩余两项仍为基线 ceo-room-clarity。模拟会话下检查桌面和手机入口，未读取真实会议或调用模型。本项未部署。

### P6.21 设置页重整（2026-12-13）

- P6.20 已合入本机 main。设置首页独立展示个人偏好，首次访问时才加载模型服务与管理员文档归档。保留工作区、成员与推送入口，支持分区深链、切换时保留草稿，返回中枢或管理工作区前提示未保存修改。
- 统一本机配色和跟随系统逻辑，迁移旧主题偏好并增加预览。默认筛选、自动刷新和刷新间隔实际接入任务列表，隐藏尚无消费方的通知选项。恢复默认只影响本机个人偏好。
- 模型服务展示配置影响范围，测试连通需确认，保存仅提交变更，失败可重试。归档设置修复客户端二次解包，保留权限校验、输入校验及并发冲突后的草稿。
- 设置专项 5 文件 32 项通过，前端全量 483 项中 481 项通过，剩余两项仍为基线 ceo-room-clarity。类型检查、生产构建及入口预算通过。模拟会话下验证 53 条路由的桌面与手机布局，设置三分区另测 320 到 1280 像素、草稿及离开提醒。未连接真实模型、写入归档或部署。

### P6.22 会议范围切换、重算与生成中心（2026-12-13）

- P6.21 已合入本机 main。恢复右上角的圆角范围标签和两列分类，按全库、项目、相关方、主题选择。浏览分类不切换数据或提交计算。长列表支持搜索、键盘关闭，分组数量和会议数使用已有数据。
- 今天保留全库汇总，主动打开菜单才加载目录，选定后进入对应范围的会议库。会议库在地址中保留分类、分组与归档状态，子分组与多相关方按会议去重。与分析页共用当前工作区的目录，分组变更后刷新。手机会议库保留原生分组选项。
- 执行账本与支持重算的分析页提供常显重算和生成中心，历史版本保留轴与范围。跨会演变只进生成中心。重算按实际类别和 ID 备份与入队，切换范围时清空旧确认，单场分层分析仍单独选择会议。预检和队列去重限定工作区，保留旧单场补算脚本的资产工作区回填。这不代表租户隔离线已完成。
- API 308 文件 2299 项通过。前端范围、会议库及重算专项 65 项通过，前端全量 509 项中 507 项通过，剩余两项仍为基线 ceo-room-clarity。两端类型检查、生产构建和首屏预算通过。模拟会话复验 106 组路由布局，另测 320–1280 像素分组、搜索、返回、打开重算与生成中心。未请求真实快照、调用模型、提交重算或部署。

### P6.23 会议恢复三轴与今天跟进明细（2026-12-13）

- P6.22 已发布，发布后 72 项检查通过。本轮恢复人物轴、项目轴、知识轴。执行账本继续提供数据，撤下独立导航。人物轴查看承诺与角色，项目轴查看决策、问题、风险和责任，知识轴查看判断与假设。议题脉络归入跨会演变，分组人物管理归入管理。
- 会议库的已选分组可沿用到三轴和跨会演变。保留右上角范围、重算及生成中心。旧项目假设链接保留查询参数和锚点，知识轴内的假设沿用项目数据、快照及重算任务。生成中心的结果可直接回到对应页签。假设清单在窄屏展开显示验证人、证据和期限。
- 今天按逾期、本周到期、长期未决和近七天新增判断提供独立明细，按需分页，与首页复用工作区、分类和当地日历规则。来源会议可返回原分类。人物轴分开显示延期状态和逾期天数。中枢四种布局和搜索入口同步，旧名称作为搜索别名。未迁移存量截止日，历史上只有日期但按时间戳写入的记录仍可能因时区跨日。
- API 单测 308 文件 2305 项、临时 PostgreSQL 集成 2 项通过。前端专项 116 项在悉尼和洛杉矶时区分别通过，全量 560 项中 558 项通过，两项基线失败均为 ceo-room-clarity。两端类型检查、生产构建和首屏预算通过。离线示例数据复验 106 组路由布局，另测 320–1280 像素页面、分组跨轴切换、历史入口、重算面板与明细返回。未调用真实模型、提交重算、改写业务数据或发布本轮。

### P6.24 人物档案页头（2026-12-13）

- P6.23 已发布，两域名共 134 项检查通过。人物档案页将重复的标题和返回按钮合为「人物轴 › 人物档案」，从分组进入时返回原分组。姓名、职务和机构共用一块区域，记录范围在宽屏靠右、窄屏独立成行。
- 别名、身份依据与来源信息可展开，身份变更和关系复核提醒保持可见。修复展开状态栏挤掉姓名，以及快速切换记录范围时旧响应覆盖新内容的问题。
- 线上预览停在登录页。用本地合成数据和实际组件，复现 360 像素下展开状态后姓名可用宽度为零的问题。修复后复验 320–1440 像素内的 12 组布局，未见横向溢出。前端专项 29 项、类型检查、生产构建和首屏预算通过。前端全量 567 项中通过 565 项，保留两项 ceo-room-clarity 基线失败。未访问个人资料或部署本轮。

### P6.25 整合首页独立预览（2026-12-13）

- 登录后可单独打开 `/home-preview`，用 `?tab=week` 和 `?tab=review` 直达本周安排与复盘。原首页、布局偏好和各频道路由不变。新页按需加载，沿用快捷导航和工作区切换入口。
- 首页串联今日焦点、会议原话与会内提问、个人安排、跨会复核、跟进明细、会议及知识库文档。办结只更新个人安排。会议与文档各保留最近六条，混排后按所选类别展示。来源加载失败时独立提示，可重试。
- 规划读取和保存增加可选的工作区核对。另一标签页切换会话工作区后，原页发出的规划请求会在读写数据库前被拒绝。实际数据范围仍取自认证会话。此校验只涉及规划请求，租户隔离线仍按原计划推进。
- API 单测 2318 项、前端首页与路由专项 52 项、两端类型检查、Vite 内存生产构建与首屏预算通过。前端全量 586 项通过 584 项，剩余两项与改动前的 ceo-room-clarity 失败一致。当前 ESLint 8 无法直接载入仓库配置，使用同版本兼容配置检查 11 个前端文件，保留 App 的快速刷新警告。使用虚构数据在 320、390、884、1280 像素下检查切换焦点、保存安排、交办表单、复盘、长标题和搜索。未访问真实工作区，未调用模型或发布。

### P6.26 全产品页面精修（2026-12-13）

- 统一字族、文字层级、间距、圆角、焦点和减少动态效果偏好。中枢保留四套布局和快捷键，默认展示今天的简报与常用入口。去掉未生效的租户隔离提示，切换工作区时重置旧简报。
- 会议保留人物、项目、知识三轴和原有的范围切换、重算及生成中心入口。纪要精读按数据展示决议、行动项和风险，人物档案仍可展开核对已确认参会记录。知识库统一侧栏和主题，窄屏搜索按需展开，保留检索范围。
- 驾驶舱、规划、专家、任务、素材和设置等页面统一导航与操作反馈。公共快捷搜索使用真实页面入口，去掉静态示例统计。修正任务筛选和导出、RSS 采集状态及手机表单溢出。保留独立的整合首页预览。
- 更新驾驶舱契约测试的过期数据，校验服务端推荐房间、稳定议程键、已办结及失败重试。前端 95 文件 617 项，API 单测 309 文件 2318 项全部通过。两端类型检查、前端生产构建与首屏体积预算通过。
- 本地生产构建使用合成数据，50 个页面共 169 组宽度检查未发现页面级横向溢出或脚本异常。另复验 14 组桌面和手机交互。未接入生产数据，未发布。

### 2026-12-13 会议人物绑定修复

- 确认说话人身份时，人物子查询补齐外层读取的单位和职务列，修复 PostgreSQL 报列不存在导致的绑定失败。
- 回归用例先复现缺列，修复后 API 类型检查和 309 个文件的 2319 项单测通过。本机验证了单场绑定和三个会议视图，未改动全局别名。

### 2026-12-13 时光小笺与材料归属

- 整合首页、会议阅读页、知识库文档节点及素材原文页接入微光时刻、人生来信、念念不忘、高光时刻。按工作区和材料编号读取同一条记录。会议可定位到发言轮次，文档仅在正文唯一命中时定位。分享页不请求，缺图仍可阅读。
- 迁移 037 新增两张工作区隔离表。原文、引用资格或分析版本变化后，读取时复核来源。每份材料保留一张，没找到可信信号时跳过当前版本。
- 笔记本主 worker 新增独立任务 source-moments，默认关闭。经本机规则摘句，四种固定公开画意经人工确认与内核门禁后由 Bella Seedream 5 配图。同一工作区按主题复用，失败最多重试三次。详见[部署与审计说明](../../api/deploy/source-moments.md)。
- API 单测 313 文件 2345 项、前端 98 文件 641 项、临时 PostgreSQL 17 集成测试 6 项通过。重复执行迁移两次，两端类型检查、内存构建及首屏体积检查通过。未发布线上页面或迁移生产库。

### 2026-12-13 四类短笺写作与北京独立调度

- 微光时刻、人生来信、念念不忘、高光时刻各自使用写作模板，分别提取细节、心愿、追问、行动。保留原话与材料归属，配图沿用独立的四种宋式画意。
- 火山北京通过独立入口领取公开文档和已核验的公开摘句，笔记本继续处理会议。给 Bella 的文本只允许脱敏公开摘句和已确认的文体提示词，内部和机密材料不进模型。Claude CLI 固定调用 GLM-5.3-Flash，图像仍由 Bella Seedream 5 处理。写作和配画分开授权与审计。
- 迁移 038 在 037 的小笺表上记录写作版本、状态与租约。多端并发时按工作区和材料版本去重，写回前复核密级、原句、可见性与租约。脱敏或改写失败保留本地版本。见[部署与审计说明](../../api/deploy/source-moments.md)。
- 验证通过 2452 项 API 单测、641 项前端测试、7 项隔离 PostgreSQL 集成测试、两端类型检查、生产构建与首屏体积检查。隔离库重复执行 037、038 两次。发布前以共享库迁移账本的只读快照演练启动清单，待应用项仅有 037 和 038。

### 2026-12-13 · 会议参会人校对

- Stage 3 补充出席反证和共享声道约束，Stage 5 增加本场候选及采纳回执，校验原文、名单和绑定版本。质检反查原文，日常整理支持同场举证和名单增量写回。见[运行说明](../../04-development/meeting-archive-pipeline-ops.md)。
- API 类型检查及 318 文件 2467 项单测通过。195 份本机档案只读回放，临时表验证两次执行、同场补录、驳回及并发过期。批次适配器与敏感回放数据留在运行目录。

### 2026-12-13 新版五个频道与全部信笺

- 在整合工作台恢复 CEO 六室星盘、会议梅枝、知识竹叶、顾问楼阁、工坊帆舟。导航和横幅均先进入对应的新版频道，每页保留原频道首页与常用子页。原站根路径与原频道路由保持不变。
- 工作区常驻「全部信笺」入口。四种文体各自支持向前翻查，按工作区、文体、时间与主键校验分页位置。已选卡片按需读取工作区内的配画，支持展开查看，等待配画和读取失败时保留本地宋式插画。
- 调度回归覆盖新增工作区、单区失败隔离。验证通过 2471 项 API 单测、666 项前端测试、8 项临时 PostgreSQL 集成测试、两端类型检查、生产构建与首屏体积检查。使用合成资料检查横幅、频道切换和明暗两种配色。

### 2026-12-13 · 会议与信笺统一调度

- 工作区节点心跳、共享容量、任务租约和公开能力选择进入共享内核。会议原文与每日参会核查留在本地执行端，公开信笺优先北京，公开知识分析使用单独审批。详见[信笺运行说明](../../api/deploy/source-moments.md)。
- 迁移 039 在隔离 PostgreSQL 连续运行两次。API 类型检查、319 文件 2475 项单测、调度集成测试及模拟外发回写验证通过。

### 2026-12-13 · 新版首页与频道题头

- 新版首页、频道及信笺页先展示画面，再展示频道导航。沿用 B 方案的朱日群山、梅枝栖雀、墨竹、江上三帆和金月夜亭，原工作规划的三帆用于经营全景。内容工坊与全部信笺分别用书案、封笺。通过题签进入时从页首开始阅读。
- 首页五幅题签集中放在今日重点和待跟进之后。默认显示三项重点，其余可展开。首页导航收起内容工坊，保留题签、频道路径与原频道首页入口。
- 以线上前端 6ff0972d 为基线单独验证，675 项前端测试、类型检查、生产构建与首屏体积检查通过。使用合成资料检查窄屏、桌面与明暗两种配色。主分支 3fe79916 的研究产品页在无 window 的测试环境有一项既有失败，干净基线可复现，此次前端发布不含该改动。

### 2026-12-14 · 专家频道：研讨、判断回看、名录

- 新版专家频道改为三个标签。**研讨**按议题、分歧两种看法阅读同一次研讨，分歧下可展开反方质疑。**判断回看**先列未回看项，按结果、前提、归因、反事实四问回看，结论记为成立、部分成立或不成立，并作为反馈写给参与专家。**名录**沿用按议题找顾问，匹配结果可直接「请他参与」，带议题和人选预填发起研讨页。
- 新发起的辩论在 `params.workspaceId` 记录工作区；新增 `GET /expert-library/discussions` 与 `PATCH /expert-library/discussions/:id/review`，均只读写本工作区记录。回看结论记在 `params.review`，与原辩论页星级评分分开，不改表结构。此前 29 条辩论没有工作区归属，不出现在频道中，仍可在原辩论页查看。
- 前瞻、预演、假设三种看法与采纳理由、前提核对留待下一步，需要新的生成提示词和存储。
- 验证：API 2556 项单测中仅迁移清单一项失败，主分支同样失败；前端 679 项中仅研究产品页一项既有失败。两端类型检查、生产构建通过；SQL 在真实库的回滚事务中验证。
- 2026-12-14 上线：前端在 `desk-mast-20261213-203311/source` 上只叠加本项补丁构建（main 上未发布的研究产品页改动不随行），API 17:10 AEDT 重启。部署记录 `content-pipeline-backups/deployments/experts-20261214-170830/`，旧 dist 备份 `~/content-pipeline-data/webapp-dist-before-experts-20261214-170830`。
- 2026-12-14 旧辩论归入工作区（用户确认「归入各自的」）：按议题与各工作区资料标题的匹配归属，只给 `params` 增加 `workspaceId`，不改内容、不删记录。撤回：`params - 'workspaceId'`。清单 `content-pipeline-backups/deployments/experts-backfill-20261214/plan.json`。
  - **99wiki（10）**：江苏银行信用卡复盘提纲、高端权益信用卡与境外经营、车抵贷宁波兜底、省外四分行消费贷对标、银行保险合作、车生活方案评审、江苏银行车生活可行性、Token 信用卡、个体工商户贷款复制、OPC。
  - **Default（5）**：高端美租装修消费贷、北京二手房后市、省心租核心价值、贝壳 ACN 与经纪人、保租房定价。
  - **不归（14）**：测试 4 条（SRC-TEST、测试 Kimi 路由、测试议题、仅「江苏银行」）；重复 10 条，只保留同一议题更新的一条。
  - 省心租归 Default、银行保险合作归 99wiki，用户 2026-12-14 确认。
- 2026-12-14 会议库标题与重复导入（用户确认「3 组重复归档掉其中一份」）：12-14 同 4 场会议经上传(13:51)与粘贴(15:05)各导入一次，标题停在原始文件名（自动起名只在 04:00 跑）。已按原文/分析摘要改为「日期 + 主题」，原标题存 `metadata.originalTitle`，`titleSource` 记来源（summary / transcript / insufficient_source）；3 份仅一句话的转写标「过短未分析」不编主题。
  - 归档（可在「查看归档」恢复，不删除）：`0438fc22`（宁波银行，保留已分析的 `00f7b847`）、`eecce4f8`（贵阳服务者认证，保留已分析的 `a78177f5`）、`59efd937`（贵阳软装垫资，两份均未分析，保留带文件名与哈希来源的 `ee9f95d2`）。

### 2026-12-14 · 专家频道四页：研讨、深度研究、判断回看、名录

- 用户确认样稿「可以就这么做吧」。频道读取本工作区会议里没处理完的材料，不再只展示辩论记录。新增 `GET /expert-library/desk`，所有查询只读当前工作区。
  - **研讨**：来自会议的未决问题、分歧、关键前提与风险（按「议题 / 分歧 / 假设 / 预演」标注），加上消费金融日报的「对我行启示」与待核验项，以及原有的专家研讨记录。相近的分歧按字串相似度去重。
  - **深度研究**：最近一期选题，先显示第一条行动，展开后看分歧、误判代价、机制与完整行动，并列出本期没查完的方向。
  - **判断回看**：已过复查日的放弃路径附会上约定的检验标准；未验证但支撑决策的前提；原有专家研讨结论的回看（可保存）。放弃路径和前提此次只读，不写回会议数据。
  - **名录**：本区顾问用名字首字生成印章头像，展示口头禅、擅长场合、盲点和参与次数；研讨中出现过的模拟角色单独列出。
- 每条议题一位主理专家，一行显示在「请专家补充」旁边，点击后带议题与主理人发起研讨。99wiki 的 6 位顾问按 `leadRoles.ts` 关键词分工，日报议题归日报负责人；没有分工表的工作区按顾问库匹配取得分 ≥ 0.1 的第一位，找不到时显示「暂无对口顾问」。主理是每次读取时现算的，不落库。
- 验证：API 329 个文件 2558 项单测中仅迁移清单一项既有失败，前端 680 项中仅研究产品页一项既有失败，两端类型检查通过。用 99wiki 真实数据在本机临时预览四个标签（只读导出、临时会话事后删除）。
- 待定：主理人是否落库固定；放弃路径与前提的回看结论是否经 `mn_relations` 写回；会议「问」的回答存为研讨（新表、自动或手动）；前瞻 / 预演的生成；跨工作区共享顾问库；息差账房擅长场合数据存成了 `[object Object]`，以及名为「99」的研讨角色。
- 2026-12-14 上线（用户「一上线」）：前端在 `experts-20261214-170830/source` 上只叠加本项前端补丁构建（680 项前端测试全过、首屏体积检查通过），18:40 AEDT 替换 dist 并重启 API；重启时运行中的两条会议分析在笔记本 worker 上，不受影响。部署记录 `content-pipeline-backups/deployments/experts-desk-20261214-184027/`，旧 dist 备份 `~/content-pipeline-data/webapp-dist-before-experts-desk-20261214-184027`。线上冒烟：99wiki 总览返回 10 条会议议题、4 条日报启示、5 个研究选题、6 位顾问、6 条过期放弃路径。

### 2026-12-14 · 会议「问」的回答自动留存进研讨

- 用户确认「自动保存」。`POST /meetings/:id/ask/stream` 正常结束且有回答时写入新表 `mn_asks`（迁移 `meeting-notes/058`，启动时自动执行，可重复执行）；中途停止、超时、出错的回答不写。前端「问」抽屉不改，原有「存到知识库」按钮照旧。
- 专家频道「研讨」新增「来自会议追问」：同一场会的同一问题归为一张卡，展开看各位回答者的回答（模拟回答标明非本人发言），可回到会议继续问。回答者里有本区顾问时由他主理，否则按分工关键词指派。
- `database/MIGRATIONS.md` 会议迁移数改为 59（清单跑 57 个），原先漏记 057 导致的清单测试失败一并消除。
- 验证：API 329 个文件 2559 项单测全过；前端 680 项中仅研究产品页一项既有失败；迁移与查询在真实库回滚事务中执行两遍。
- 2026-12-14 上线（用户「先上线」）：前端在 `experts-desk-20261214-184027/source` 上叠加本项前端补丁构建（680 项全过、首屏体积检查通过），18:47 AEDT 重启 API，`mn_asks` 已建并登记于 `kernel_migrations`。部署记录 `content-pipeline-backups/deployments/desk-asks-20261214-184748/`，旧 dist 备份 `~/content-pipeline-data/webapp-dist-before-desk-asks-20261214-184748`。

### 2026-12-14 · 研讨与「问」对齐：研讨改为「问」的多轮版

- 用户要求研讨与「问」对齐、不影响现有功能（「先上线，然后开始做剩下的工作」）。旧辩论一次请求跑完三轮、只能选专家、依据靠手贴材料；「问」已有按原文回答、多类回答者、流式与并发控制。研讨改为在「问」的底座上加轮次。
- 后端（会议模块，`mn_` 表归属不变）：`POST /meeting-notes/discuss/stream`、`GET /meeting-notes/discuss/:id`。材料为一场会议（沿用「问」的原文 system 与回答者设定，可命中 prompt cache）或卡片原文（日报、深度研究、风险、自拟背景）；1–4 位回答者依次流式回答；三轮为各自判断 → 交叉质疑（至少两位）→ 主理人归纳（结论 / 分歧 / 待验证的前提 / 下一步，无主理专家时由中立主持归纳）。每轮回答写 `mn_asks`（`discussion_id` + `round`），研讨写 `mn_discussions`（迁移 `meeting-notes/059`，`mn_asks.meeting_id` 改为可空）。「问」与研讨共用 CLI 并发名额（`ask/askCli.ts`）；「问」的提示词拆出 `meetingSystemPrompt` / `focusSection`，输出不变。
- 前端：专家频道卡片上的「请专家补充」、名录「请他参与」、页首「发起研讨」改为在频道内打开研讨抽屉（预填议题、材料、主理人；可改问题、选人、选轮次、中途停止），结束后刷新。研讨标签新增「研讨记录」（主理归纳，可展开各轮回答）；旧辩论改称「早先的辩论」，只读保留，判断回看照旧。
- 不变：会议详情「问」抽屉与接口、「存到知识库」、原 `/expert-debate` 页与 `/expert-library/debate` 接口。
- 验证：API 330 个文件 2566 项单测全过（研讨 7 项）；前端 682 项中仅研究产品页一项既有失败；迁移与总览查询在真实库回滚事务中执行。本机预览用 99wiki 真实总览 + 模拟研讨流检查抽屉、三轮显示、记录刷新与展开。
- 上线（2026-12-14 20:31）：后端随另一会话 19:01 重启 API 时已带上（mn_discussions 已建）；前端由 `desk-asks-20261214-184748/source` + webapp 补丁（f42622d9..55f0f259）构建，记录 `deployments/discuss-20261214-203135/`，入口 `index-ChBLPaj8.js`，旧 dist 备份 `~/content-pipeline-data/webapp-dist-before-discuss-20261214-203135`。
- 线上首测：99wiki「渠道运营部到底管什么」卡片，专家琉 + 本会，三轮 46 秒、约 $0.32；四段综述齐全，研讨记录出现在总览，`GET /discuss/:id` 返回 4 条回答。

### 2026-12-16 会议 staged 试点复核

- pi CLI 每进程同时执行上限默认 2（MN_STAGED_PI_CONCURRENCY）。无输出和账户错误 1302 至多退避一次，只有网关 429/529 使用既有批次切换规则。
- 五项质检补记混合来源降级和低引文命中率，带日期的 Untitled 也进入标题复核。保留原降级状态和人工标题保护。
- API 单测 2791 项通过，类型检查通过。运行中 worker 尚未重载。

### 2026-12-16 · 多节点冗余 G1

- [计划与验收](006-worker-redundancy.md)。完成 G1 代码及隔离演练。G2 入口和数据容灾单独实施。
- 045 扩展工作区内节点注册。设置页可查看主机、实例、能力和租约，暂停新领取。会议支持自动、优先和锁定。按模型账户共享 CLI 并发槽，重启后按输入指纹复用同一运行的第一阶段片段和第三阶段分组。
- vm46 仅通过 SSH 按需计算公开文档摘录，调度端在发送前复查公开级别、引用和版本，保留外发审计。无主库副本，无模型凭证。已验证真实 SSH 样例及隔离库接管。
- API 单测 350 文件 2789 项通过，PostgreSQL 调度集成 1 项通过，045 连跑两次，前后端类型检查与前端构建通过。

### 2026-12-16 · G1 实体 Mac 身份绑定

- Mini 仅使用 local-mac，实体 MacBook 使用 laptop-worker。启动前按注册表检查主机名，错误身份或缺配置时退出。未指定会议保持本地优先，原有北京显式授权规则保留。
- API 单测 2790 项和类型检查通过。切换时先核对笔记本数据库与诊断，再停 Mini 同名服务，按工作区检查租约。

### 2026-12-16 · G1 北京 Worker 合并

- [北京单实例方案](006-worker-redundancy.md)。合并服务入口和调度身份，保持独立信笺连接池，兼容旧会议指派，未指定的会议仍在本地优先处理。
- API 单测 2792 项、类型检查、PostgreSQL 调度集成 1 项通过。验证旧名称锁定、拒绝错误实例及非授权指派，信息图不重复启动。部署情况以运行环境注册和服务验证为准。

### 2026-12-16 · G1.1 Worker 稳定性

本地实现与隔离验证完成，部署按节点验收。详见 [Worker 冗余方案](006-worker-redundancy.md)。涵盖本地优先与接管、旧信息图进程隔离、数据库就绪探测、笔记本双路径和 24 小时统计。API 单测 2797 项、隧道测试 19 项通过，隔离 PostgreSQL 重复迁移与调度集成通过，前后端类型检查及前端构建通过。实体笔记本离线时须保留待验状态。

G1.1 上线验收跟进：Mini 与北京统一进程已在 21 个工作区注册，046 已登记。实际补跑遇到跨网空队列轮询，改为先取有到期待办或超时任务的工作区 ID，再进入原工作区事务。启用 RLS 时保留逐工作区核查。隔离库验证空队列、退避和到期领取，单测 2797 项和 API 类型检查通过。

### 2026-12-17 · 会议花名册每日盘点

按工作区显式启用。每日同场识别后核对具名发言与已确认的发言人对照，复用花名册，按证据建档并回填五类历史引用。人名认领按当前工作区过滤，展示独立场次与待核原因。详见[会议归档运维说明](../../04-development/meeting-archive-pipeline-ops.md#工作区花名册每日盘点)。

API 单测 2816 项、隔离 PostgreSQL 集成 8 项通过，前后端类型检查和前端构建通过。前端 706 项直接通过。研究产品工作区切换用例在原分支同样因 Node 环境缺少 window 失败，临时模拟 window.location 后单独复跑通过。

### 2026-12-17 · 人名认领工作区切换

认领页面标明当前工作区。切换时重置名单、搜索和处理状态，过期响应或混入其他工作区的结果无法用于操作。候选缓存按本区花名册重新核对。工作区切换、延迟响应和候选隔离已覆盖，API 单测 2816 项、隔离 PostgreSQL 9 项、前端 709 项和双端类型检查通过。另一个研究产品测试沿用上条记录的环境说明。

### 2026-12-17 · P6.4 公开文档分析恢复

北京优先、Mini 备用，两个节点均已在 21 个工作区注册 enrich。独立轮询到期任务，保留发布版本、可见性、外发门禁与审计校验。每日任务单列新增入队、过去 24 小时写回、待办和异常，缺少调度表时禁止退回直接调用。部署前 50 份有效待办，已验证北京首份实际写回与逐份公开资料授权审计。API 2828 项单测、类型检查通过。未中断北京服务进行强制故障演练。

### 2026-12-17 · G2 主服务容灾设计

[第二阶段方案](006-service-disaster-recovery.md)已编写，实施待用户安排。下一步为 G2.0 容量、授权、独立备份和隔离还原准备。北京第一备、vm46 第二备均未通过接管验收。此次仅更新文档。

### 2026-12-17 旧分支整合
- 会议 061 仅在同区主记录可见且副本没有轴数据时折叠副本，保留依赖视图。知识库 047 补齐当事人关联表，范围类型复用会议 051。
- 故事线「分析」从本线可见证据汇总人员、待决问题和判断，可回到来源。文档只显示分面仍在且关联和人员均已确认的记录。未执行回填或空壳清理。
- 问题去重工具仅在本机使用。在 api 目录执行 `pnpm exec tsx src/scripts/meetings/dedupe-open-questions.ts --workspace <UUID> --meeting <UUID>` 只读预览。仅处理无关系和故事线引用、来源为模型、同场且业务字段完全相同的开放问题。预览只列 ID 和摘要，不调用模型。
- 获得数据操作授权后，追加 `--apply <本次预览摘要>` 软撤回。用 `--undo <原预览摘要>` 预览恢复，再追加 `--apply <恢复预览摘要>` 恢复未改动记录。临时库验证了过期拒绝、引用保护、撤回和恢复。未对真实工作区执行。

### 2026-12-18 · G1.2 信笺配文收件箱调度

本地实现及模拟故障验证完成。沿用北京无数据库收件箱协议，Mini 按工作区复用节点选择、暂停和任务锁，卡片租约防重复写回。增加有审批的 Mini 单卡备援、按工作区统计的模型采用率及失败分类。收件箱路由与备用分别显式开启，详见[运行说明](../../api/deploy/source-moments.md)。独立写作授权、模型、输入范围与提示词摘要保持不变。

API 单测 4908 项、新增前端测试 2 项通过，API 和前端类型检查、前端生产构建通过。断链、恢复、冷却、锁冲突、审批和过期租约使用模拟验证。未切换线上路由，真实故障接管与实际采用率变化待上线验收。

### 2026-12-18 · 会议重试后路由归还首选

- 现象：3 场会议排队 9–11 小时未领取。首选 laptop-worker 冷却过期并恢复在线后，路由门禁放行首选，但失败的重新排队把 target_worker 钉在当时的备援 local-mac，claim UPDATE 只认 target_worker 或 failover 标记，导致首选被跳过；备援又按规则让位给在线首选，两边都领不到。
- 修复：`prepareMnRunClaimWithFailover` 在门禁已放行且 target_worker 与当前节点不同时返回 `target-reclaim` failover 标记，由当前选中节点回收（优先模式与自动模式都覆盖）。新增 1 项单测（首选可回收、备援不抢活、自动模式回收）。API 单测 524 文件 4917 项通过，类型检查通过。

### 2026-12-18 · G1 会议模型账号并发隔离

[会议 Worker 账号池](006-worker-redundancy.md#会议-worker-共用-bella-账号2026-12-18) 已接入 Pi 和指定的 Claude Code 包装器。按工作区封存和授权，跨机器按账号共享并发槽，领取后复核冷却和启用状态。保留模型、路由和业务审批范围。迁移 057 重复执行通过，API 类型检查与 4,987 项单测通过。三个独立进程通过合成请求验证，Mini 占用两个账号的全部槽时，北京对第三个账号的实际调用和释放验证通过。验收未使用真实会议材料，供应商独立配额尚未测定。

### 2026-12-18 · 会议参会人候选检索

三轮推荐优先保留点名问答，并从同场其他已确认编号寻找重合任务。历史片段按发言人去重补充，单场重复证据只计最高分，第三轮可核对已确认署名和本人对比反证。仍须人工确认。API 类型检查和 5,009 项单测通过。离线评估隐藏目标绑定，保留其他已确认编号，使用空关键词，分别统计候选覆盖和前五覆盖，不评估最终模型准确率。

### 2026-12-18 · 会议参会人三级推荐

单条和批量共用三级规则。高可信档案进入人工复核，中可信显示候选和核实动作，低可信仅列称呼或职责。终审逐条标明原稿行号、说话人和目标归属，明确反证不降级展示，终审输出预算提高到 1300。批量按标签的最高等级计数。隔离检出通过 API 5015 项、前端 808 项测试和两端类型检查。

### 2026-12-18 · 发言人复核补回有原稿出处的姓名线索

参会人页直接展示关联同一待核编号、同一档案和原稿版本的出席依据，以及点名后的相邻回答。过滤反向称呼，出席记录不作已确认发言。模型漏提时将有原话的记录送交终审，出席候选至多中可信，原稿称呼仅作低可信线索。隔离检出通过 API 5019 项、前端 813 项测试及两端类型检查。

### 2026-12-18 · Mini HTTP 副本与会议并发验收

[HTTP 副本运维](006-worker-redundancy.md#mini-的-http-发布副本与数据库连接2026-12-18) 已上线。保留当前入口和直接回滚版，登录目录移出 16 份旧启动项。复核实际下一次发布后，清退任务识别并退出旧热备。悉尼 19:39 采样时两版空闲连接合计 0，全库 26/100。使用两个发布包的连接代码分别发起 24 个并发只读查询，各占用至多 4 条连接，全部完成且空闲后归零。只释放了一次确认卡死的北京 SSH 会话，原通道重连，Mini、MacBook、北京的会议心跳均已恢复。未启用北京端自动恢复。

API 类型检查与 5,024 项单测、10 项清退测试通过。隔离 PostgreSQL 调度集成 5 项用三个随机顺序复测通过。模拟本地两席占满的心跳后，五篇合成会议分配为 Mini 两篇、笔记本三篇，每篇仅一次写回。另验证重复领取、断联、北京仅明确指派、账号池八槽占满时第九次等待和释放。未外发会议内容或重跑已有结果，真实跨机模型吞吐仍待后续已授权任务验证。

### 2026-12-18 · 会议称呼与应答复核

补充双方互称、联合点名、拼音对照、演示交接和主持续接。对同一工作区同日有多个共同账号的会议，展示同姓且有共同短语的唯一署名出处。相同原稿不重复计证，线索不绑定。两端类型检查通过，API 5028 项、前端 817 项测试通过。

### 2026-12-18 · 参会人确认弹窗带入推荐姓名

确认弹窗接收当前编号的原稿称呼、同日署名和单条或批量模型结果，预填首选并可切换。推荐姓名自动搜索工作区花名册，操作范围仍默认本场。前端类型检查及 823 项测试通过。

### 2026-12-18 · 复用跨会议已确认的发言归属

在本工作区按原稿版本和档案核对历史绑定，排除仅出席、已删除、重复原稿与有冲突的账号。个人账号按同名账号复核，会议室要求同日、共同个人账号和称呼应答，不沿用视频编号。参会人候选与模型终审共用出处，仍需人工确认。API 类型检查及 5052 项单测通过，使用只读真实数据验证三条候选能带入弹窗并检索到档案。

### 2026-12-18 · 无档案账号的姓名复核

个人账号可用全名、名字或花名与相邻应答交叉核对，展示两段原话。有明确点名与应答的线索可进入模型终审，仅有署名的提示只用于人工搜索。确认弹窗已有同名候选时隐藏重复新建入口。两场真实会议数据的组件回放通过，未调用外部模型。API 5056 项、前端 825 项单测和两端类型检查通过。

### 2026-12-18 · G1 北京与笔记本解除对 PostgreSQL 反向隧道的依赖

- Mini 为北京和笔记本分别运行协调器。两个远端的纯计算服务均通过独立加密探针，全部 21 个工作区按原身份接管。北京容量 3，笔记本容量 5，Mini 原本地 Worker 容量 2。vm46 不参与会议，不新增审批或互联网监听。Mini 负责账号锁、任务归属和结果提交。配文收件箱与主机容灾的实施范围不变。
- 历史质检复用 Mini 的数据库及笔记本的空闲会议槽。原工单限定工作区、批次、租约和材料版本。使用真实隔离 PostgreSQL 验证原子领取、工作区隔离、审计、变更拒绝、修复候选和事务回滚，并修正事务内时间不前进导致的过期误判。共享库只读预筛确认审读和修复队列均为空，未重跑终态记录。
- [部署及回退手册](../../05-operations/compute-exchange/README.md)。API 类型检查、5,136 项单测、99 项隔离 PostgreSQL 测试、14 项历史质检入口测试、20 项北京隧道测试、19 项 Mini 隧道测试通过。打包程序用模拟 CLI 通过账号解封、加密交付、回执确认。探针未调用真实模型。两端分别从悉尼时间 20:29 和 20:41 起做 72 小时分钟采样，实际业务写回和连续稳定性须另外验收。
- 20:45 笔记本旧服务、旧质检和旧数据库转发均停用，Mini 历史质检恢复轮询。北京 15432 已无客户端，停用专用恢复定时器与 Mini 的 14 号观察及反向转发。演练恢复时两次 PostgreSQL 握手分别用时 933、1,152 毫秒，20:46 再次关闭并确认无监听。未动独立 15433 和 vm46。断开后北京四种能力和笔记本会议能力均取得正确探针回执并确认，分别耗时 15.5、19.8 秒。

### 2026-12-18 · 参会人确认弹窗分步复核

手机使用底部弹窗，首屏展示原始名称、一个推荐人选、可展开的证据及本场确认按钮。查找其他人时保留姓名预填，无候选时直接查找。全局合并移到更多操作并单独提示影响范围，保留人工确认。前端 827 项测试及类型检查通过，使用 320 和 390 像素宽度检查长名称与展开依据。

### 2026-12-18 · G1 Worker 版本同步与巡检

在独立目标分支实现主进程启动版本、协调器快照校验、北京与笔记本计算心跳、vm46 空探针和配文常驻进程版本回执。复用现有注册和统计字段，无新增迁移。全库巡检分别识别版本差异、混跑、缺报和未知，保留原有 72 小时采样起点。见[发布与回退手册](../../05-operations/compute-exchange/README.md)。API 5,151 项单测、99 项隔离 PostgreSQL 测试和类型检查通过。上线时逐项复核实际进程版本、工作区注册和原路由。

### 2026-12-18 · 移动阅读页标题去重

手机阅读页保留可编辑的完整页头标题，正文保留参会人数，同场资料改为短链接。分享页及桌面排版不变。前端 828 项测试和类型检查通过。

### 2026-12-18 · 跨会议称呼核对与共用账号出席复核

用重复称呼与相邻应答核对已验证的往期单位、职务和本场业务词。同一账号先说被点名者不在、后来又接话时展示前后原文与时间，仅推荐登记出席，保留声道待核，已登记时禁用重复提交。工作区内 240 场只读回放仅命中同场两份记录，未据此估算总体召回率。API 5164 项、前端 831 项单测及两端类型检查通过。

### 2026-12-18 · 共同出席线索

参会人复核页单列同伴姓名、时间与原话，不预填为发言人。模型推荐排除仅由同处一地的表述支持的姓名。真实原稿只读回放命中两场不同会议，未自动新建档案。API 5185 项、前端 833 项测试及类型检查通过。
