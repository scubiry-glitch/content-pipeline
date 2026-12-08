# ADR-006 附录：115 看板（99wiki 故事线站点）吸收范围

**日期**：2026-12-08
**状态**：范围已确认（2026-12-08）
**关联**：[ADR-006 §8](./006-unified-modular-architecture.md#8-修订2026-12-08l0-注册表入内核--议题概念与故事线)

## 0. 决定（已确认）

- 不单独新建应用，**在 App 2（内容库）的边界内重写**，依赖 `kernel/registry` 和 Postgres。**不改 `ContentLibraryEngine.ts`**：旧引擎冻结，只作为给 App 4 的门面。
- 吸收要**尽可能完整**：方法、人工积累的配置、界面都要；代码不照抄。115 用 JSON 文件存数据、正则做路由、登录写死在代码里，不适合多租户。
- 界面和实现细节由开发侧决定。管理者视角的部分并入 CEO 应用。
- 本机是本体，笔记本是 worker，115 保留为镜像。任务结果回到本机，115 按工作区权限只读展示本机结果。目标分工和实施边界见[阶段计划 §4.38](./006-absorption-plan.md#438-a62-三机分工决定)。

## 1. 115 现状（2026-12-08 实测）

- 部署：火山 115.190.221.164 `/proweb/run/99wiki`，pm2 进程 `dashboard`。前端 React + Vite，后端 TS（`server/api` 21 个文件、约 170 个接口；`server/lib` 44 个模块，约 1.24 万行）。
- 数据：`story-lines.json`（104 条线、16 个主体、57 个概念、7 个领域）、`documents.json`（1,873 个文档 + 88 场会议 + 讨论节点，24MB，每小时整体重写）、`causal-edges.json`、`okr-view.json`，以及配置目录 `config/`（主题路由 75 条、分析镜头、OKR 锚点、关键节点、主体别名）。
- 文档来源：vm46 每小时把 98wiki/99wiki 写进本机 author 库的 `archive_raw_records`（success 1,773 条），115 每小时从这张表同步。**我们的 api 没有读这张表。**
- 定时流程（`scheduler-runs.jsonl`）：文档归档（每小时）、周期自愈、KB 会议增量抽取、关键讨论深挖、故事线链路（增量重建 → 精修 → 自愈 → 因果 B → 综述 → 线间因果 → OKR 更新）、日报链路、周度全量兜底。

## 2. 吸收清单

去向：**K** = 内核注册表；**A2** = App 2 内容库（后端子模块 + `apps/knowledge` 前端）；**CEO** = App 3；**EX** = expert-library；**—** = 不吸收。

### 2.1 来源与入库

| 115 功能 | 页面 / 接口 / 任务 | 去向 | 说明 |
|---|---|---|---|
| 文档归档同步 | 任务「文档归档」，`sync_archive_documents.py` | A2 | 直接读 `archive_raw_records`（同库），按 sha256 去重，接 `storeDocument` / `doc.ingested`。沿用它已经算好的 5W2H、事实核查、专家观点、共识图和密级 |
| 知识接入监控 | `/kb-ingest`（归档进度、每日进度、scope、关键文档、配置、手动触发） | A2 | 入库进度页：文档 + 会议两路 |
| KB 会议增量抽取 | 任务「KB 增量」 | A2 | 我们的会议本来就在库里，改为消费 `meeting.analyzed` |
| 文档节点页 | `/documents`（搜索、门控、分组、设为关键、从故事线移除） | A2 | |
| 节点详情页 | `/nodes/:id`（原始信息、人工干预、上游、分析综合、共识分歧、事实核查、关系图、上浮到故事线） | A2 | 会议、文档、讨论三类节点共用 |
| 飞书群讨论（关键讨论） | `/discussions` 38 个接口（评分、提炼、抽决策 / 目标、5W2H、事实核查、共识图、相关文档、时间链建议、质量门、反馈）；任务「关键讨论深挖」 | A2 | **接入**，作为第三类来源（DISCUSS 节点），来自 OpenClaw 群会话。连带接入群组映射（2.5）和时间链（2.4） |

### 2.2 概念骨架（主体 / 概念 / 路由）

| 115 功能 | 页面 / 接口 / 任务 | 去向 | 说明 |
|---|---|---|---|
| 故事线路由管理 | `/story-topic-routes`，`config/story-topic-routes.json`（75 条） | K | 变成三轴概念 + 议题概念的管理界面；75 条路由一次性导入，作为已确认概念的种子 |
| 主体操作 | `/subjects/{create,rename,merge,expand,move-line,candidates,recompute}` | K + A2 | 改名、合并走注册表生命周期（可撤销）；移线走故事线人工归属 |
| 领域配置 | `/group-mappings/domains`、`subjectDomainOverrides` | K | 领域作为概念树顶层 |
| 主体别名 | `config/subject-aliases.json` | K | 导入为别名 |
| 新主体 / 升级候选 | `/upgrade-pending`、`/upgrade-confirm`、`pending-new-subjects.json` | K + CEO | 就是 §8 的每日候选 + 人工确认 |
| 分析镜头 | `config/lenses.json`（波特五力、PEST、SCQA…） | K | 作为 knowledge 轴下的框架概念树（框架货架） |

### 2.3 故事线

| 115 功能 | 页面 / 接口 / 任务 | 去向 | 说明 |
|---|---|---|---|
| 故事线列表 | `/story-lines`（专题 / 时间流两种视图，评分、门控、搜索、分享） | A2 | |
| 故事线详情（9 个视图） | 概览、时间线、因果图、节点管理、5W2H、共识分歧、事实核查、相关文档、信息图 | A2 | 信息图单列（2.7） |
| 目标确认 | `confirm-goal`、`update-goal`、`rerun-synthesis` | A2 | 人工确认的目标不被重跑覆盖 |
| 增量重建 + 稳定 ID + 人工保护 | `storyLines.ts`、manifest | A2 | 用表代替 JSON，按主体 hash 增量 |
| 聚合流水线 | `aggregationGuards`、`aggregationRefine`、`storyRefine`（派议题、选成员、拆巨型线、收碎线、概念归组、三刀去重） | A2 | 方法照搬，代码重写 |
| 评分 + 质量门 + 自愈 | `semanticScore`、`discussionScoring`、`selfHeal`、`qualityUpgrade`；任务「周期自愈」 | A2 | 5 项评分细则、B1 / B2 / B3 自愈路由 |
| 综述 | `storylineSynthesis`、`insightDistiller`、`goalExtractor`、`decisionExtractor`、`consensusMap`、`factCheck`、`fiveW2H`、`relatedDocs` | A2 | 文档侧已有部分预计算结果（2.1） |
| 重组建议 | `/story-lines/suggest-reorg` | A2 | |
| 分享链接（30 天免登录） | `/api/auth/share` | A2 | 要做成按工作区鉴权的只读链接 |

### 2.4 图谱、时间、透视、质检

| 115 功能 | 页面 / 接口 / 任务 | 去向 | 说明 |
|---|---|---|---|
| 知识图谱树视图 + 生长诊断 | `/graph`，`graphGrowth.ts`（新芽 / 活跃 / 稳定 / 脏归属 / 疑似分裂 / 强候选 / 已归档 / 可升级 OKR） | A2 | 诊断只读，不自动改 |
| 因果图（拓扑） | `/graph` 因果视图、`/graph/rebuild-causal`、`causalEdges`、`nodeCausal` | A2 | 我们已有因果 A/B，补线间因果和拓扑视图 |
| 时间轴 | `/timeline-axis` | A2 | 泳道 × 真实时间 × 因果箭头；跨归属开关不做（虚实线已放弃） |
| 时间链 + 自动规则 | `/timeline`、`/timeline-rules`、`timelineAutoRules` | A2 | 随讨论来源一起接入 |
| 透视矩阵 | `/pivot`（15 个维度任选行列） | A2 | 三轴概念作为维度；能力矩阵变成它的一个预设 |
| 能力矩阵 | `/capability-matrix` | A2 | 已有，改为透视的预设 |
| 目标看板 | `/goal-board`（按维度看全部故事线目标进展、风险警示、待核查事实） | CEO | |
| 全局聚合 | `/aggregate`（跨节点看未解高张力、待核查事实、按维度看线） | CEO | 并进每日焦点 / 规划台 |
| 金标准 + 质检历史 | `/gold-standards`、`/gold-quality`、`/quality-history`、`pipelineQC`、`qualitySnapshot`、`goldExamples` | A2 | 并进现有 7 维 QC，加金标准范例 |
| 运行状况 | `/scheduler-runs` | A2 | 知识流水线的运行记录页 |
| 信号权重、反馈 | `/signal-weights`、`/feedback/stats`、`feedbackStore` | A2 | |

### 2.5 管理者视角

| 115 功能 | 页面 / 接口 / 任务 | 去向 | 说明 |
|---|---|---|---|
| OKR 视图 | `/okr`、`/okr/config`、`/okr/routes/:id/preferred-line`、`config/okr-route-anchors.json` | CEO | 覆盖度（已覆盖 / 弱 / 未覆盖）、需补证据的 KR。KR 锚定到内核概念，不再锚定路由 ID |
| 每日焦点 / 角色报告 | `/daily`、`/openclaw-daily-focus`、`/key-discussion-detail`、`roleReportJson`；任务「日报链路」 | CEO | 方法并进 CEO 每日焦点：逐个生成再汇总、规则兜底、置信度、版本化格式。OpenClaw 会话来源取决于 2.1 的决定 |
| 日报推送设置 | `/daily-push-settings`、`/daily-push-now` | CEO | Webhook 来源优先级、立即推送 |
| 群组映射 | `/group-mappings`（群 → 领域 / 主体、关键词黑名单、低信号丢弃、推断） | A2 + K | 随讨论来源接入；群 → 领域 / 主体的映射落到内核概念 |

### 2.6 专家库

| 115 功能 | 去向 | 说明 |
|---|---|---|
| `/expert-library/match`、`/stats`，`expertClassifier` | EX | 并入现有 expertMatcher |

### 2.7 单项决定

| 115 功能 | 说明 |
|---|---|
| 一键信息图 | **吸收**，走外发门禁：商密内容先拦下确认，再调外部模型（`/story-lines/:id/infographic`，Gemini 通道，约 1–2 分钟） |
| 模型调用较多的定时任务 | 自愈、综述、因果 B、关键讨论深挖、周度全量兜底：**默认关，按需开**。每项一个开关加每日上限，先在一个工作区试跑再放开 |

### 2.8 不吸收（研发协作和运维类，用户已确认）

| 115 功能 | 原因 |
|---|---|
| 概览（构建状态、Git、进度）、工作区（产品 / 研发 / 架构 / DevOps / 运营五个角色台） | 研发协作用，ADR §1.2 已把研发 DevOps 剥离出业务系统 |
| 需求池 / 规格 / 需求文档 / 技术文档（`specs`、`requirements`、`requirement-docs`、`tech-docs`、`specPool*`） | 同上 |
| 服务管理（pm2 启停）、设置（环境 / 项目切换）、DEMO、LLM 代理（`/api/llm/*`） | 运维类；模型路由我们有自己的 |
| 运营数据（报价单、签约、设计师在线） | 属于另一个业务（美租报价），与知识库无关 |

## 3. 交付顺序（建议）

| 步 | 内容 | 依赖 |
|---|---|---|
| S1 | 接入 `archive_raw_records`（2.1 第 1 行） | 无 |
| S1b | 接入飞书群讨论（DISCUSS 节点）+ 群组映射 | S2（群 → 领域 / 主体映射落内核） |
| S2 | §8 R1 内核注册表 + 导入 115 的路由、别名、领域、镜头（2.2） | 无 |
| S3 | 故事线重建 + 聚合流水线 + 评分质量门（2.3） | S1、S2 |
| S4 | 前端：透视、图谱树 + 诊断、故事线列表 / 详情、时间轴、节点 / 文档页、入库进度（2.1–2.4） | S3 |
| S5 | 综述、自愈、线间因果、金标准质检 | S3 |
| S6 | CEO：OKR 覆盖度、目标看板、全局聚合、每日焦点方法、推送设置（2.5） | S3 |
| S7 | 核对同批数据的线数、成员和诊断计数，记录 115 的镜像角色及实施边界 | S1–S6 |

每步按 CLAUDE.md：TDD；涉及数据库的先出计划，做第 1 步后停下确认。
