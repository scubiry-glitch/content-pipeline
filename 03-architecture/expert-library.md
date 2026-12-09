# 专家系统（expert-library）说明

> 范围：后端模块 `api/src/modules/expert-library/`、接口 `/api/v1/expert-library/**`、前端 `webapp/src/pages/Expert*.tsx`。
> 状态：2026-12-10。旧版 v2.0 专家库（`/api/v1/experts`、`experts` / `expert_library` 两张表）已于同日并入本模块（ADR-007 G2.4a），见文末「与旧版的关系」。

## 1. 它是什么

一个"人格化专家库"：库里每个专家不是一段 system prompt，而是一份结构化的 **Profile**（`ExpertProfile`），描述这个人怎么想、怎么判断、怎么说话。调用时引擎按 Profile 组装 prompt，让 LLM 以这个人的认知方式来分析、评审或生成内容；输出再经过校验与格式化。

三种任务（`task_type`）：

| task_type | 用途 | 流程 |
|---|---|---|
| `analysis` | 用专家视角分析一段材料 | 组 prompt → LLM → EMM 门控 → 表达 DNA 检查 → 格式化 |
| `evaluation` | 评审（打分、找问题） | Analyze-then-Judge：先提取显性特征，再忠实度/事实性双轴交叉比对，最后裁决 |
| `generation` | 以专家口吻产出 | 同 analysis，按 `output_schema.sections` 分节 |

## 2. 专家 Profile 长什么样

```
expert_id        string            主键，如 'musk'、'legacy-expert-general-reader'
name             string
domain           string[]          领域标签（兼容 taxonomy 编码，如 'E07.LLM'）
persona          ExpertPersona     风格、语气、偏见；
                                   cognition（心智模型、决策风格、风险态度、时间视野、启发式）
                                   values / taste / voice / blindSpots / expressionDNA / contradictions
method           ExpertMethod      frameworks、reasoning、analysis_steps；
                                   reviewLens（第一眼 / 深挖 / 致命一击 / 加分项）、证据标准、agenticProtocol
emm?             ExpertEMM         专家自己的评估模型：关键因子与权重（factor_hierarchy 权重和为 1）、否决规则、聚合方式
constraints      { must_conclude, allow_assumption }
output_schema    { format, sections[], rubrics? }
anti_patterns    string[]          不要出现的东西
signature_phrases string[]         口头禅
```

`assertExpertProfile()` 是合法性判据；`emm.factor_hierarchy` 权重之和必须在 1 ± 0.02。

## 3. 专家从哪来

| 来源 | 说明 | 入口 |
|---|---|---|
| 内置（代码） | `data/*.ts`：musk、jobs、buffett、munger、taleb、paulgraham、karpathy、feynman、bezos、zhangxiaolong、likaifu、yiMeng、huangzheng、xiaohongshu、weiHangkong + `topExperts.ts` 10 个 | `POST /admin/sync-builtins`（需管理员）把内置写库；`GET /admin/sync-builtins/manifest` 列顺序；`POST /admin/sync-builtins/item` 逐个同步 |
| 手工录入 / 编辑 | 前端 ExpertLibrary / ExpertAdmin 页 | `POST /experts`、`PUT/PATCH /experts/:id` |
| **抽取**（research-generate） | 给名字和领域，自动生成完整 Profile | `POST /experts/research-generate`，见 §5 |
| 知识源蒸馏 | 给专家挂资料，LLM 抽要点 | `POST /experts/:id/knowledge` |
| 旧版迁入 | `experts` / `expert_library` 旧行 | `api/scripts/migrate-legacy-experts.ts` |

存储：PostgreSQL 表 `expert_profiles`（列与 §2 一一对应，另有 `display_metadata` JSONB、`is_active`、`availability_status`、`authority_score`、`workspace_id`）。模块启动时 `initExpertEngineSingleton` 把 DB 和内置 profile 装进引擎；`listExperts()` 以 DB 为准，内存缓存只补 DB 里没有的。

## 4. 接口一览（前缀 `/api/v1/expert-library`，整组需登录）

### 4.1 专家管理

| 方法 路径 | 说明 |
|---|---|
| `GET /experts?domain=…&taxonomy_code=…` | 列表（精简） |
| `GET /experts?role=reader_rep` | **按旧版评审角色筛**（`fact_checker` / `logic_checker` / `domain_expert` / `reader_rep`，存 `display_metadata.role`）；返回 `title`、`role`、`domain`、`bio`。蓝军评审、读者画像选择用 |
| `GET /experts/full` | 含 `display_metadata` 的完整列表，前端兼容格式 |
| `GET /experts/:id` · `PUT /experts/:id` · `PATCH /experts/:id` | 读 / 全量更新 / 部分更新（持久化） |
| `POST /experts` | 新建，body 过 `assertExpertProfile` |
| `DELETE /experts/:id` | 软删（`is_active=false`） |
| `GET /experts/:id/performance` · `/invocations` · `/feedback-history` | 绩效、调用记录、反馈历史 |
| `GET/POST /experts/:id/knowledge` · `DELETE /experts/:id/knowledge/:sid` | 知识源（文本/文件/链接），入库时抽 summary + key_insights |
| `GET /stats` · `GET /stats/overview` | 统计（全景图页用） |

### 4.2 调用专家

| 方法 路径 | body | 说明 |
|---|---|---|
| `POST /invoke` | `{ expert_id, task_type, input_type, input_data, context?, params? }` | 核心调用。`input_type`：text / ppt / image / pdf / video / meeting_minutes；`params`：depth（quick/standard/deep）、methodology、focus_areas、output_format。返回分节结构 + 元数据，写 `expert_invocations` |
| `POST /chat` · `POST /chat/stream` | `{ expert_id, message, history?, conversation_id? }` | 与专家对话；stream 是 reasoning / content 两阶段 SSE |
| `POST /match` | `{ topic, outline?, expertIds? }` 或 `{ text, … }` | 给主题或一段文本，推荐最合适的专家 |
| `POST /review-outline` | `{ taskId, topic, outline, expertIds?, autoRevise? }` | 多专家评审大纲，可选自动修订 |
| `POST /debate` · `GET /debates` · `GET /debates/:id` · `PATCH /debates/:id/hide` · `PATCH /debates/:id/rate` | `{ topic, content, expertIds, rounds?, temperature?, context? }` | 多专家辩论（`debateEngine.ts`，`discussionClassifier.ts` 判讨论类型） |

### 4.3 面向内容的"专家视角"

| 方法 路径 | 说明 |
|---|---|
| `POST /hot-topic-perspectives` · `GET /hot-topic-perspectives/:topicId` | 给热点话题，列出相关专家及各自视角（`hotTopicExpertService.ts`） |
| `POST /asset-annotations` · `GET /asset-annotations/:assetId` | 给素材，专家做批注（`assetExpertService.ts`；CEO 董事会用） |
| `POST /asset-credibility` | 给素材，按专家 `emm` 评可信度 |

### 4.4 调度、反馈、心智模型

| 方法 路径 | 说明 |
|---|---|
| `POST /scheduling/recommend` | `{ topic, limit? }` 推荐评审专家组合 |
| `GET /scheduling/workloads` · `GET /scheduling/workload/:id` · `GET /scheduling/available` | 工作量与可用性 |
| `POST /scheduling/assign` · `POST /scheduling/complete` · `PUT /scheduling/availability/:id` | 派活 / 完成 / 设可用性（表 `expert_task_assignments`） |
| `POST /feedback` | 人工反馈 + 实际业务结果，写 `expert_feedback`（含 `rubric_scores`） |
| `POST /calibrate/:id` | 用反馈校准专家权重（`feedbackLoop.ts` → `emm.factor_hierarchy`） |
| `GET /mental-models` · `/refresh` · `/catalog` · `/:name` | 跨专家的心智模型图谱（`mentalModelGraph.ts`） |

## 5. 抽取专家：`POST /experts/research-generate`

**这一步只生成、不入库。** 它返回完整 Profile，确认满意后用 `POST /experts` 写入。

请求：
```json
{ "name": "某人", "domain": "宏观经济学", "title": "可选", "background": "可选，给它一些你已知的背景", "expert_id": "可选", "depth": "quick | standard | deep" }
```

流程（`researchService.ts`，`depth` 控制 maxTokens）：

1. **并行调研**：6 个 Agent 各查一个维度，每个维度一个 LLM 调用——著作与发表、访谈、社交媒体、外部评价、关键决策、认知演变。提示词要求"了解有限就诚实说明"。
2. **合成**：把六维结果交给"认知框架蒸馏"提示，产出 `mentalModels`（每个带跨领域证据、适用场景、失效条件）、`heuristics`（触发条件 → 规则 → 案例）、`expressionDNA`。这里做**三重验证**：心智模型须跨域复现；启发式须能解释已知决策；表达 DNA 须独特而非泛化。
3. **生成 Profile**：按 §2 结构组装，过 `assertExpertProfile`。

返回 `{ ok, expertId, name, phase1_research[6], phase2_synthesis, phase3_profile }`。

**注意**：调研完全基于 LLM 自身知识，**没有联网检索**。对公开人物效果取决于模型；对内部人员、虚构读者画像这类，不如手工写或用 `POST /experts/:id/knowledge` 挂资料。批量场景有 CLI `api/src/scripts/batch-generate-expert-profiles.ts`。

## 6. 代码结构

```
modules/expert-library/
├── index.ts            对外唯一入口（模块间只能经此访问）
├── router.ts           全部 HTTP 路由
├── ExpertEngine.ts     invoke / chat / loadExpert / createExpert / updateExpert / deleteExpert / listExperts
├── types.ts            ExpertProfile 及所有请求/响应类型
├── expertProfileDb.ts  DB 行 ⇄ Profile、assertExpertProfile、权重更新、展示投影
├── promptBuilder.ts    Profile → system prompt（buildSystemPrompt，按 taskType 切换）
├── inputProcessor.ts   输入 → InputAnalysis
├── analyzeThenJudge.ts evaluation 专用三步流程
├── emmGate.ts          输出是否符合专家 EMM
├── expressionDnaLinter.ts 输出是否符合表达 DNA
├── heuristicsMatcher.ts 从输入挑最相关的启发式注入 prompt
├── outputFormatter.ts  按 output_schema 分节 + 校验
├── feedbackLoop.ts     反馈入库、校准权重
├── researchService.ts  §5 的抽取流程
├── expertSeed.ts / builtinExpertIds.ts / data/   内置专家与同步
├── debateEngine.ts / outlineReviewer.ts / discussionClassifier.ts
├── expertMatcher.ts / schedulingService.ts / hotTopicExpertService.ts / assetExpertService.ts
├── knowledgeService.ts / mentalModelGraph.ts / statsService.ts
├── legacyRoles.ts      旧版角色常量、legacyRowToProfile、listExpertsByRole（G2.4a）
├── adapters/pipeline.ts  LLM 走 LLMRouter（taskType `expert_library`）
└── migrations/         001 建表、002 知识源语义检索、002 调用隐藏与评分、003 反馈量表
```

表：`expert_profiles`、`expert_invocations`、`expert_feedback`、`expert_knowledge_sources`、`expert_task_assignments`（建表在 `db/connection.ts` 与 `migrations/`）。

前端页面：`/expert-library`（库）、`/expert-panorama`（全景）、`/expert-chat`、`/expert-admin/:id`（编辑）、`/expert-comparison`、`/expert-network`、`/expert-knowledge-graph`、`/expert-scheduling`、`/expert-debate`。

其它模块怎么用它：`content-library`（`ContentLibraryEngine.ts`、`consolidation/factExtractor.ts`）和蓝军评审（`agents/blueTeam.ts`）都只经 `index.ts` 访问；后者用 `listExpertsByRole` 取评审员名单。

## 7. 与旧版（v2.0）的关系

2026-12-10 之前还有一套 `/api/v1/experts` + `experts` 表（增删改查页）和 `expert_library` 表（蓝军评审员名单），两者都被本模块取代：

- 代码已删：`routes/experts.ts`、`services/expertLibrary.ts`、`pages/Experts.tsx`。增删改查在 ExpertLibrary / ExpertAdmin 页。
- 旧表**没有删**，数据由 `api/scripts/migrate-legacy-experts.ts` 并入 `expert_profiles`：`expert_id` 前缀 `legacy-`，幂等（可重复跑）。默认 dry-run，`--apply` 才写。
- 旧版特有的"评审角色"（事实核查员 / 逻辑检察官 / 行业专家 / 读者代表）存到 `display_metadata.role`；`title` / `company` / `bio` / 原 `angle` 原样放 `display_metadata`，不丢。
- `services/expert-application/`、`services/expert-library-helpers/` 不是旧壳：它们被 4 个模块和 `server.ts` import，是放错目录的在用代码，归 ADR-007 Phase 5 搬迁。

## 8. 已知边界

- 抽取不联网（§5）。
- `listExperts()` 的 `domain` 过滤是字符串前缀匹配，不是 taxonomy 树。
- `expert_profiles.workspace_id` 列已存在但租户隔离未生效（全站如此，见 PROJECT_STATUS）。
- 内置专家与 DB 同 ID 时以 DB 为准，`sync-builtins` 会覆盖回内置版本。
