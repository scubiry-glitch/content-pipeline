# ADR-006：统一模块化架构 —— 共享内核 · 多应用边界 · 专家/内容库全链路继承与演进

**日期**：2026-12-07
**状态**：提议（Proposed · 基于 ADR-005 G4.5 完成后的基线演进）
**关联文档**：
- [ADR-008 故事线架构 v2.0 提案](008-unified-storylines.md) 延伸 §8，覆盖跨会聚合、降噪与持续演进。
- [ADR-004 人物名字解析](./004-person-name-resolution.md)
- [ADR-005 会议分析分层生成架构](./005-meeting-analysis-layered-generation.md)
- [PRD-014 会议分析视图体系与降级契约](../../01-product/prd/PRD-014-会议分析视图体系与降级契约.md)
- [Product-Spec-v7.0 ContentLibrary](../../01-product/Product-Spec-v7.0-ContentLibrary.md) · [Product-Spec-v6.4 专家与内容整合](../../01-product/Product-Spec-v6.4-Expert-Content-Integration.md) · [REVIEW_DATA_FLOW](../../01-product/REVIEW_DATA_FLOW.md)
- 外部借鉴：`scubiry-glitch/sopenbot@Neil`（`workspace/99wiki` 能力建模法、故事线防分裂、7 维 QC 与 `dashboard` 降级契约）

> **评审提示（2026-12-07）**：本 ADR 已经过一轮代码核对评审，部分前提与现状不符，见文末 [§7 评审意见与修订](#7-评审意见与修订2026-12-07)。执行前请先完成 §7.3 的 Iteration 0。
>
> **修订（2026-12-08）**：L0 坐标注册表（实体名词 + 概念名词）定为内核的一层；故事线重新定义为"议题概念 × 问题谱系"，议题概念每日复盘出候选、人工确认后挂到三轴概念下。见 [§8](#8-修订2026-12-08l0-注册表入内核--议题概念与故事线)。

---

## 0. 一句话结论

**以 ADR-005（G4.5 收口）+ 现有 `content-library` / `expert-library` / `workspace RLS` 为统一底座，采用「1 个共享内核 + 3（+1）个高内聚低耦合应用」的模块化单体（单仓同 Postgres）架构：**
- **逻辑边界清晰、单写者、无环依赖（DAG）**：会议分析（App 1）、内容库与领域图谱（App 2）、CEO 决策驾驶舱（App 3）、内容生产工作台（App 4）各自独立演进，不造大杂烩 Dashboard，也不拆分布式微服务。
- **全链路知识与专家资产只追加不覆写、按血缘继承演化**：素材一次入库，经共享坐标（UUID）、分层加工、确定性视图、双向反馈回流，形成「素材 → 事实/账本/图谱 → 专家洞察/决策/成稿 → 经验与权重反哺」的完整飞轮。

---

## 1. 系统拓扑：1 个共享内核 + 3（+1）个模块化应用

### 1.1 整体架构图

```text
                    ┌──────────────────────────────────────────────┐
                    │   App 3：CEO 决策驾驶舱 (`ceo`)               │
                    │   顶层只读消费 + 批注 + AI 建议(dependsOnIds) │
                    │   • 每日焦点摘要 & 飞书推送（含商密门禁）      │
                    │   • 左读 App 1 执行账本 · 右读 App 2 战略矩阵 │
                    └───────────────┬──────────────┬───────────────┘
                         读 L3 v_*  │              │  读 故事线/矩阵/15类产出物
                    ┌───────────────▼────┐    ┌────▼──────────────────┐
                    │ App 1：会议分析     │    │ App 2：内容库 & 图谱   │
                    │ (`meeting-notes`)  │    │ (`content-library`)   │
                    │                    │    │ （融合 99wiki 图谱）   │
                    │ • 单会理解(Stage)  │    │ • 多源入库 & L0/L1/L2  │
                    │ • 跨会对齐账本(L2) │    │ • 15 类标准产出物      │
                    │ • 管理三轴 22 Tab  │    │ • 核心文档建骨(pinned) │
                    │ • 单会议题脉络     │    │ • 领域›能力›概念›故事线 │
                    │ • 人物单页/内联复核│    │ • 能力×项目矩阵/因果   │
                    │ • 数据源可信度条   │    │ • Obsidian Wiki / QC  │
                    └─────────┬──────────┘    └──────────┬────────────┘
                              │      EventBus 异步联动    │
                              └─────────────┬────────────┘
                                            ▼
    ┌──────────────────────────────────────────────────────────────────────┐
    │            Shared Kernel（共享内核 · 同仓同 Postgres，非独立 App）      │
    │                                                                      │
    │  1. 多租户与安全：workspaces(is_shared) + workspace_members           │
    │                  + PostgreSQL FORCE RLS + 保密分级(public/int/secret) │
    │  2. 统一素材层：assets（meeting / report / rss / doc / 飞书 / 微信）  │
    │                + sha256 去重 + signalTier + pinned 奠基标记           │
    │  3. L0 统一坐标（不可变 UUID）：                                       │
    │     • mn_people(人+别名)  • content_entities(主体+别名+embedding)     │
    │     • taxonomy_anchors(领域/能力 C1-Cn/概念 + program·city·party)     │
    │     ⇒ 2026-12-08 修订：收拢为 kernel/registry（§8）                    │
    │        实体名词(花名册/机构…) + 概念名词(三轴概念树 + 议题概念)        │
    │  4. 专家顾问底座（`expert-library`）：                                 │
    │     • expert_profiles(WHO/HOW/EMM/DNA) + expert_knowledge_sources    │
    │     • expertMatcher / debateEngine / feedbackLoop 校准闭环            │
    │  5. 统一图与调度：mn_relations(命名空间隔离) · EventBus · run-routing │
    │  6. 共享工程契约：ViewMeta降级 · memberHash · classifyHybrid · QC框架 │
    └──────────────────────────────────────────────────────────────────────┘
                                            ▲
                                            │  消费 App 2 15类产出物 + 专家库
                                ┌───────────┴────────────┐
                                │ App 4：内容生产工作台   │
                                │ Planner → Research     │
                                │ → Writer → BlueTeam    │
                                │ (3×3×2 专家评审) → 发布 │
                                └────────────────────────┘
```

### 1.2 应用边界与 Dashboard 归宿

| 模块 | 职责定位 | 唯一写主权（Single Writer） | 说明 |
|---|---|---|---|
| **App 1 · `meeting-notes`** | 微观、高频、强时序会议理解与执行账本 | `mn_*` 节点表、L1/L2 边、人名/关系复核 | 吸收 `dashboard` 的单会议题脉络（背景→决议→立场→未决）与人物观点切片 |
| **App 2 · `content-library`** | 宏观、多源知识整合与领域能力图谱 | `content_facts`、`content_beliefs`、`content_entity_relations`、领域骨架、故事线、概念群、文档 Facet、宏观因果、Wiki、7 维 QC | 吸收 `99wiki` 的领域能力建模、故事线防分裂、能力×项目矩阵与质检卡 |
| **App 3 · `ceo`** | 管理者视角的跨源汇总、异常预警与决策批注 | `ceo_*` 批注表与 L4 房间建议（`dependsOnIds`） | 吸收 `dashboard` 的每日焦点摘要、降级回退与飞书定时推送；严禁直改底表 |
| **App 4 · 内容生产** | 基于内容库与专家库产出研报/深度文章 | `tasks`、`outline_versions`、`draft_versions`、`expert_reviews`、`blue_team_reviews` | 终稿与质量反馈回流 `assets`、`content_production_log`、`expert_feedback` |
| **Shared Kernel** | 跨应用坐标、专家引擎、模型路由与工程契约 | `workspaces`、`assets`、L0 坐标注册表、`expert_*`、`mn_relations`（按命名空间鉴权） | 物理同库同仓；研发 DevOps 监控（PM2/部署日志）剥离出本业务系统。**2026-12-08 修订**：L0 坐标注册表 = `kernel/registry`（实体名词 + 概念名词），只管身份与生命周期，不调 LLM；候选由各 App 产出后经其公开接口写入（§8） |

---

## 2. 全链路数据血缘：素材从哪来 → 怎么逐步生成 → 被哪里消费

### 2.1 素材入库层（从哪来）

系统收敛 5 类上游来源，统一落入 `assets`（附 `sha256` 判重、`workspace_id`、`source_kind`、`signal_tier`、`confidentiality`、`pinned`）：

1. **内部会议转写**（`meeting`）：音视频转写 / 飞书纪要 → 触发 App 1 完整 `staged` 流水线。
2. **外部研报与行业文档**（`research-report` / `document`）：PDF / DOCX / PPTX / Markdown（含 `pinned` 领域奠基文档）→ 触发 App 2 轻量 L1 抽取 + `TieredLoader` 分级摘要。
3. **实时资讯与归档流**（`rss` / 微信文章 / 飞书白名单群文件）：经自动抓取或归档入库 → 统一打 `v6.3` 分类标签并入 App 2。
4. **专家专属知识源**（`expert_knowledge_sources`）：专家访谈、公开演讲、著作、专题会议纪要 → 归属指定 `expert_id` 并与 App 2 跨源联合检索互通。
5. **内部生产回流**（App 4 终稿 / 深度研究报告）：经蓝军评审定稿并人工确认的产出物，可标记回流 `assets`，成为下一轮知识输入。

### 2.2 分层逐步生成链（怎么生成）

```text
[多源原始素材 assets + expert_knowledge_sources]
      │
      ├──► 路径 A · 会议理解（App 1 · ADR-005 staged）
      │      Stage 0(分段 + L0 不可变 UUID 注册表 + 混合路由去伪说话人)
      │      → Stage 1(骨架节点 + L1 边) → Stage 4(逐字引文校验 + qualityReport)
      │      → Stage 1.5(人名/主体解析，未命中进复核队列，行不丢弃)
      │      → Stage 2(按 ws 串行跨会对齐 L2 边) ∥ Stage 3(4路并行解读，绑定专家人设)
      │      → Stage 5(View A + 议题脉络 + 9段 + 实体 Wiki 原子写盘)
      │      → 发出 meeting.analyzed + relation.changed
      │
      ├──► 路径 B · 内容库与领域图谱加工（App 2 · v7.0 + 99wiki 能力建模）
      │      Layer 1 知识整合：FactExtractor(SPO + superseded_by) + EntityResolver + DeltaCompressor
      │      Layer 2 层级加载：TieredLoader 生成 L0(~80tok) / L1(~400tok 知识卡) / L2 全文
      │      Layer 3 混合检索：pgvector + tsvector BM25 + RRF/Rerank（打通 assets ∪ expert_knowledge_sources）
      │      Layer 4 跨源推理：ContradictionDetector(矛盾) + BeliefTracker(观点演化) + ExperienceLog
      │      Layer 5 领域建骨与故事线：
      │        • 自上而下：3–7 篇 pinned 核心文档立出 领域 › 能力(C1–Cn) › 概念群 不可变 UUID 骨架
      │        • 自下而上：消费 meeting.analyzed & doc.ingested → 挂能力主干 + 横切 Facet(program/city/party)
      │                   → 生长/归并故事线（带防碎线与真异质桶护栏）→ 透视矩阵 + 双层因果(A时序+B机制)
      │        • 修订（2026-12-08，§8）：故事线 = 已确认的议题概念 × 名下问题谱系；
      │          议题概念每日复盘产出候选 → 人工确认 → 挂到三轴（people / projects / knowledge）各自的概念下（每轴 0..n）
      │      → 输出：15 类标准产出物 API + 故事线/矩阵视图 + Obsidian Wiki + 7 维 pipelineQC
      │
      └──► 路径 C · 专家顾问加工（Shared Kernel · expert-library）
             expert_profiles(WHO人格 / HOW方法 / EMM门控 / 表达DNA / 反模式)
             + expert_knowledge_sources(自动抽 summary + key_insights + embedding)
             → expertMatcher(领域40% + 主题30% + 历史表现20% + 负载10%)
             → analyzeThenJudge / debateEngine → emmGate + expressionDnaLinter → expert_invocations
```

### 2.3 全系统消费矩阵（被哪里消费）

| 产出物来源 | 产出内容 | 消费方 | 消费方式 |
|---|---|---|---|
| **App 1 会议账本** | 9 个 L3 `v_*` 视图（含 `display_state`、`unowned`、`proposed_relation_count`） | App 1 三轴 22 Tab & 议题脉络 / App 3 CEO 各房间 / App 2 故事线 | 只读 SQL 视图 + 双向深链 |
| **App 1 会议事实** | `content_facts` + `about` 边 + `meeting.analyzed` | App 2 知识图谱 & 故事线归位 | 异步事件消费 |
| **App 2 内容库 15 类产出物** | ①–④ 选题（议题/趋势/角度/空白）<br>⑤–⑨ 研究（事实/图谱/增量/保鲜度/知识卡）<br>⑩–⑫ 写作（认知/素材+专家组合/共识分歧）<br>⑬–⑮ 审核（争议/观点演化/跨域洞察） | **App 4 内容生产 Agent 全链路**：<br>Planner ← ①–④<br>Researcher ← ⑤–⑨（L0→L1→L2 渐进加载）<br>Writer ← ⑩–⑫<br>BlueTeam ← ⑬⑧⑭ | 契约 API 主动注入 |
| **App 2 领域图谱** | 不可变 L0 实体与能力骨架（UUID）、故事线树、能力×项目透视矩阵、域级因果 | App 1（Stage 0 注入注册表 + 议题深链）<br>App 3 CEO（战略空洞、外部研报佐证、每日焦点） | 共享注册表 + 只读视图 |
| **专家库（`expert-library`）** | 专家人设/方法/辩论/评审意见 | App 1（Stage 3 四路绑定人设与装饰器）<br>App 2（`assetExpertService` / `hotTopicExpertService` 自动解读与共识分歧图 ⑫）<br>App 3（CEO 多视角顾问与沙盘）<br>App 4（大纲评审 `outlineReviewer` + 蓝军串/并行评审 `expert_reviews → blue_team_reviews`） | 引擎调用（Adapter 注入） |

---

## 3. 继承与更新机制（核心：如何只增不丢、持续进化）

这是整套系统长期运行不腐化、不漂移的关键，分 **5 条继承与更新闭环**：

### 3.1 事实、节点与关系的「不可变版本链 + 人工优先」继承

| 资产类型 | 更新策略 | 历史继承与防破坏护栏 |
|---|---|---|
| **L0 坐标（人 / 实体 / 能力骨架）** | UUID 永久不变；改名只追加别名；合并走 `mergeEntities` / `bindUnresolvedMention` 并回填外键 | 未命中白名单的名字不丢行，进 `mn_unresolved_mentions` / 待确认主体队列；杜绝 LLM 自由改名冲掉下游配置 |
| **会议 L1 节点** | 重跑先按 `anchor_turns` + 文本相似度匹配旧行沿用 UUID upsert；缺席节点标 `node_status='retracted'` | 软删除不物理删行，指向 retracted 节点的边自动级联标 retracted；人工数据（`manual_import/human_edit`）永不覆盖 |
| **跨会关系边（`mn_relations`）** | 按来源（`prompt_version` 前缀）增量替换 `created_by='llm'` 的边 | `created_by='human'` 边永不覆盖；`status='rejected'` 的边永久阻断 LLM 再次生成同条边 |
| **内容库事实（`content_facts`）** | 新事实冲突或更新时插入新行，旧行标 `is_current=false` + `superseded_by=new_id` | 保留完整版本链，天然支撑产出物 ⑦ 信息增量报告、⑧ 事实保鲜度报告、⑬ 争议话题 |
| **观点/信念（`content_beliefs`）** | 随新事实追加 `supporting_facts / contradicting_facts`，状态变更写入 `history JSONB` | 完整保留 `evolving → confirmed / disputed / refuted` 演化脉络（产出物 ⑭） |
| **领域故事线（`kg_storylines`）** | 增量归位新成员 + 跨主体防分裂合并 + 碎线收敛 | 人工精修线（`created_by='human'` / 归档线）与成员级 override 永久保留；成员数只增不减硬护栏 |
| **蓝军评审与稿件（App 4）** | `draft_versions` 通过 `source_review_id` 串版本链；串行 `expert_reviews` 完成后统一同步 `blue_team_reviews` | 对外始终以 `blue_team_reviews` 为单一数据源，历史修订稿完整可回溯 |

### 3.2 专家顾问的「双重进化闭环」（显式校准 + 隐式实证）

专家画像不是写死的静态 prompt，而是通过三条回路持续继承与更新：
1. **知识源增量更新**：新会议、访谈、研报通过 `addKnowledgeSource` 追加到 `expert_knowledge_sources`（旧源只软停用 `is_active=false`，不删历史），每次调用实时语义检索最新洞察。
2. **显式人工反馈校准**：用户在评审/解读/CEO 建议中提交 `expert_invocations.user_rating` 与 `expert_feedback`（`human_score` + 分维度 `rubric_scores` + 实际业务结果 `actual_outcome`）→ 定时/手动触发 `feedbackLoop.calibrateExpert()` 识别持续偏弱维度 → `updateExpertWeights()` 更新权重，并在 `data/generated/pending-review → approved` 审核流中迭代画像。
3. **隐式业务实证反哺**：
   - App 4 的 `content_production_log` 记录「哪些素材组合 + 哪些专家组合 → 产出高分文章」，直接驱动产出物 ⑪（最佳素材+专家组合推荐）与 `expertMatcher` 历史表现分；
   - App 1 的 `mn_model_hitrates` 统计会议中激活的心智模型在后续决策/假设验证中的真实命中率，反向检验专家方法论的有效性。

### 3.3 L4/L5 叙事与建议的「脏标记 + `memberHash` 跳过 + 确定性降级」更新

- **触发**：底层关系或故事线变动 → 发出 `relation.changed` / `storyline.updated` → 只标受影响的 Scope / 故事线 / CEO 房间为 `dirty`，不自动全量重跑 LLM。
- **跳过**：真正执行 L4/L5 重算前，计算输入结构化摘要的 `memberHash`（SHA1）；若与上次生成一致，直接清除 `dirty` 零成本跳过。
- **依赖失效**：CEO L4 的 AI 建议强制挂载 `dependsOnIds`（引用具体 `mn.decision / mn.assumption / mn.question` UUID），一旦对应前提被证伪、推翻或解决，自动将该建议标为过期。
- **降级**：任何 L4/L5 产出必须携带 `ViewMeta`（`schemaVersion / generatedBy / confidence / degraded / partialFailed / quality / dirty`）；LLM 失败或分路过半异常时，确定性降级为 L3 视图模板拼装，页面永不空白。

### 3.4 Obsidian Wiki 的「块级所有权 + 稳态原子写盘」继承

- 沿用 [wikiFrontmatter.ts](../../api/src/modules/content-library/wiki/wikiFrontmatter.ts) 的双应用所有权契约：
  - 文件级：`frontmatter.app = 'meeting-notes' | 'knowledge-library' | 'manual'`；
  - 块级：`<!-- block:meeting-<id8> -->` / `<!-- block:cl-summary -->`，各 App 重跑只更新自己拥有的 block，**人工编辑块与其他 App 的块永久继承保留**；
  - 落盘：`writeMarkdownStable`（正文未变跳过写入）+ `.tmp.<pid>.<ts>` → `fs.rename` 原子替换。

### 3.5 多租户隔离与知识继承规则

基于现有 `workspaces` + `is_shared` + `039-rls-workspace-isolation.sql`（PostgreSQL `FORCE RLS`）：
- **补齐隔离圈**：为目前缺失 `workspace_id` 的 8 张核心表补列与 RLS：
  - `content-library`：`content_entities`（唯一键改为 `(workspace_id, canonical_name)`）、`content_facts`、`content_beliefs`、`content_entity_relations`、`content_production_log`；
  - `expert-library`：`expert_knowledge_sources`、`expert_invocations`、`expert_feedback`（`expert_profiles` 已有 `workspace_id`）；
  - 以及新增的领域骨架、故事线、QC 快照表。
- **公共继承、私域隔离**：
  - 公共层（`is_shared = true`）：内置顶级专家模板、84 类通用 `TAXONOMY`、公开研报与公共行业实体——所有租户只读继承；
  - 租户私域（`is_shared = false`）：私有会议、商密文档、私有能力骨架（如专属 `C1–C9`）、私有专家知识源与校准权重、私有故事线与 CEO 房间——写严格限定本 `workspace_id`，绝不跨租户泄漏。
- **后台零旁路 + 外发门禁**：所有异步 Worker、EventBus 消费、定时规则、缓存键与写锁强制带 `workspace_id` 并在 `withWorkspaceTx(workspaceId)` 内执行；租户内叠加保密分级（`public / internal / secret`），商密内容在飞书推送或导出前强制人工二次确认。

---

## 4. 工程演进策略：留 80% 底座演进 + 局部绞杀/重写 20%

### 4.1 现状体量与技术债实测（截至 2026-12-07）

| 模块 | 体量 | 现状诊断 |
|---|---|---|
| `meeting-notes` | 110 文件 / **34,120 行** / 46 迁移 | 冷热分化：新写的 `runs/staged/*`、`relations/*`、`l3/*` 干净且单测全绿；历史包袱集中在 `router.ts`（**5,032 行**）、`runEngine.ts`（**2,969 行**）及旧 3 套运行模式（`oneshot` / `claude-cli` / `multi-axis`） |
| `content-library` | 38 文件 / **11,450 行** / 8 迁移 | 零框架依赖 + Adapter 注入 + Wiki 双 App 保护底子扎实；热点集中在 `ContentLibraryEngine.ts`（**3,000 行**），且缺 `workspace_id` + RLS |
| `expert-library` | 44 文件 / **14,094 行** / 4 迁移 | 沉淀了完整专家画像、EMM 门控、辩论和反馈校准资产，高复用价值 |
| `ceo` | 64 文件 / **11,275 行** / 12 迁移 | G0.1 / G3.1 已用契约测试锁死改读 L3 视图，架构持续收敛 |
| `webapp/src` | 353 文件 / **120,576 行** | 已有三轴 22 Tab、CEO 房间、内容库、专家库全套交互 |
| 核心底座 & 测试 | 50 核心迁移 / **98 个测试文件（900+ 全绿）** | Auth + `workspaces` + `is_shared` + Postgres `FORCE RLS` 均已验证跑通 |

**结论**：**不推倒整库重写**（19 万行生产代码 + 120 迁移 + 900+ 绿灯单测，整库重写会导致 2–3 个月业务空窗并重踩边界坑），**也不往巨型热点文件无脑叠代码**；采用 **绞杀者模式（Strangler Fig）** 分 4 个区域区别处置：

### 4.2 四区处置矩阵

| 区域 | 处置策略 | 具体做法 |
|---|---|---|
| **1. 稳固底座与新内核**<br>Auth/RLS、`assets`、`expert-library`、`runs/staged/*`、`mn_relations`、`l3/*` | **直接保留（0 重写）** | 已符合本 ADR 目标形态，直接在其上增量演进 |
| **2. `99wiki` 领域图谱/故事线/矩阵/QC/降级** | **在 App 2 内净室重写（不搬旧脚本）** | 不照搬 `sopenbot` 的文件版 JSON 与字符串匹配代码；吸收方法论，在 `content-library` 下新开 `domain/`、`storylines/`、`qc/` 子目录，基于 Postgres + 不可变 UUID + RLS + TDD 干净实现 |
| **3. 历史旧引擎**<br>`api-oneshot` / `claude-cli` / 旧 `multi-axis` 22 个 computer | **绞杀退役（不叠新功能）** | G4.5 确认 `staged` 切为默认模式后立即冻结旧 3 套模式，不接入 PRD-014 / ADR-006 新能力，观察 1–2 个周期后整块删除，卸掉 1 万+ 行历史包袱 |
| **4. 巨型热点文件 & 前端**<br>`meeting-notes/router.ts`(5032行)、`ContentLibraryEngine.ts`(3000行)、`runEngine.ts`(2969行)、`webapp/src`(12万行) | **增量拆壳（不停产大重构）** | 新业务逻辑禁止写入巨型文件，一律建独立子路由/子服务/独立前端页面挂载；顺路触碰旧接口时逐步切到 `v_*` 视图并抽离 |

### 4.3 防“越叠越乱”的三条工程护栏

1. **全仓推广架构契约测试**：延续 G3.1 锁定 `ceo/**` 不得直查 `mn_commitments|mn_judgments` 的做法，为 App 1 / App 2 / App 3 补充静态边界单测，阻止跨应用 import 内部实现或跨界写表。
2. **文件行数与挂载红线**：新文件超过 ~400 行即拆分；`meeting-notes/router.ts` 与 `ContentLibraryEngine.ts` 仅允许加一行路由注册或 facade 转发，禁止新增业务实现。
3. **显式设旧代码下线里程碑**：G4.5 切默认后，将“退役旧 3 套会议引擎 + 删除 `mn_cross_axis_links` 兼容层 + 删除已弃用 `mn_mental_model_hit_stats`”排入后续清理项，让代码库随迭代持续变瘦。

### 4.4 逐步重构的代码目录结构调整（零停产）

按“只动新功能落脚点 + 渐进拆壳”的原则，对现有目录做 5 处定向调整：

1. **新建共享内核目录 `api/src/kernel/`（切断跨模块穿墙引用）**
   收口目前散落在 `db/repos/`、`content-library/adapters/`、`content-library/wiki/`、`meeting-notes/runs/`、`ceo/` 的公共能力，禁止模块间相对路径 import 对方内部文件：
   ```text
   api/src/kernel/
   ├── workspace/    # 统一 withWorkspace / withWorkspaceTx / workspaceLock（替代 ceo/workspaceGuard）
   ├── events/       # 统一 EventBus（强约束载荷必带 workspaceId）
   ├── contracts/    # ViewMeta 降级契约、L0 坐标类型、跨 App 只读契约类型
   ├── llm/          # 对接 run-routing + memberHash 增量缓存 + classifyHybrid 混合路由
   ├── wiki/         # 抽离 wikiFrontmatter + 原子写盘（App 1 / App 2 共用）
   └── qc/           # pipelineQC 确定性评分器公共框架
   ```
   *清理顺带项*：Iteration 4 合并整理 `api/src/lib/`、`api/src/libs/`、`api/src/utils/` 三个重叠目录。

2. **统一迁移总编排 + RLS 防漏自动守卫**
   保留各模块 `migrations/` 自治，但在 `api/src/db/ensureAllSchemas.ts` 固定执行顺序：`core → kernel(workspaces/RLS) → expert-library → content-library → meeting-notes → ceo`；并加一条自动化测试，扫描所有不在全局白名单内的业务表，缺 `workspace_id` 或未开 `FORCE RLS` 直接失败。

3. **三大模块局部拆壳（新目录净室隔离）**
   - **`api/src/modules/meeting-notes/`**：新建 `routes/`（`topicBriefs.ts`、`personDossier.ts`、`review.ts`、`axes.ts`、`scopes.ts`、`meetings.ts`），原 5,032 行 `router.ts` 逐步退化为注册入口；旧 `oneshotRunner` / `claudeCliRunner` / `persistClaudeAxes` 归入 `runs/legacy/`，与 `runs/staged/` 物理隔离，待 G4.5 稳定后整目录删除。
   - **`api/src/modules/content-library/`**：`ContentLibraryEngine.ts` 退化为纯 Facade；按领域图谱新开 6 个净室子目录：`taxonomy/`（领域›能力›概念 UUID 骨架 + `pinned`）、`facets/`（`program/city/party`）、`storylines/`（故事线 + 防碎线护栏 + 双层因果）、`matrix/`（能力×项目透视矩阵）、`qc/`（7 维体检卡）、`routes/`（拆分原 1,083 行 `router.ts`）。
   - **`api/src/modules/ceo/`**：删冗余 `workspaceGuard.ts`（改走 `kernel/workspace/`），新增 `adapters/contentLibrary.ts` 承接故事线/矩阵/外部证据读取。

4. **App 4（内容生产）渐进模块化**
   Iteration 3–4 梳理 `api/src/services/`（64 文件）与 `api/src/agents/`：基础能力（auth / assets / storage / embedding）归入 `kernel/`，内容生产与蓝军评审链路逐步收口到 `api/src/modules/studio/`，与 App 1/2/3 对称。

5. **前端 `webapp/src/`：从 `prototype/` 扶正为「共享层 + 按 App 归组」**
   ```text
   webapp/src/
   ├── shared/          # ViewMeta 健康度/数据源指示条、内联复核气泡、双向深链 appLinks.ts、Workspace 上下文
   ├── apps/
   │   ├── meeting/     # 逐步扶正 prototype/meeting/；PRD-014 议题脉络、人物单页直接建此目录
   │   ├── knowledge/   # 挂载 packages/content-library-ui + 领域故事线树、能力×项目矩阵、QC 页
   │   ├── ceo/         # 逐步扶正 prototype/ceo/；挂 L4 降级卡与 dependsOn 变更提示
   │   └── studio/      # 内容生产与蓝军评审页面逐步收拢
   └── pages/           # 冻结为旧页过渡区，只删不增
   ```

**目录调整与 Iteration 对齐节奏**：
- **Iteration 1**：建 `api/src/kernel/` + 跨模块静态契约测试 + RLS 自动防漏测试 + 冻结 2 个巨型文件；
- **Iteration 2**：建 `meeting-notes/routes/`、`webapp/src/shared/`、`webapp/src/apps/meeting/`；
- **Iteration 3**：建 `content-library/{taxonomy,facets,storylines,matrix,qc,routes}/`、`webapp/src/apps/knowledge/`；
- **Iteration 4**：删 `meeting-notes/runs/legacy/` 与弃用表、清理 `lib/libs` 重叠目录、按需收拢 `modules/studio/`。

---

## 5. G4.5 完成后的分阶段迭代路线图

假设 ADR-005（G0.0–G4.5）全部完成且 `staged` 评估达标，后续分 4 个 Iteration 推进（均可按 TDD + 单 Goal 拆分）。**在 Iteration 1 之前，必须先完成 §7.3 的 Iteration 0。**

| 阶段 | 主题 | 核心交付 | 依赖与风险控制 |
|---|---|---|---|
| **Iteration 1** | **多租户补洞 + 共享契约底座** | 1. 补齐 `content-library` 5 表 + `expert-library` 3 表的 `workspace_id`、租户内唯一键与 RLS；异步 Worker 强制走 `withWorkspaceTx`<br>2. 落地共享包：`ViewMeta` 降级契约、`memberHash` 增量跳过、`classifyHybrid`（先用于 Stage 0 伪说话人清洗）、Stage 5 Wiki 原子写盘<br>3. L3 `v_*` 补列 `display_state` & `proposed_relation_count`；CEO L4 建议补 `dependsOnIds` 失效传播；补齐跨 App 静态契约测试 | 零破坏性变更，所有新列追加在视图末尾；先补多租户再扩图谱表，避免后续迁移返工 |
| **Iteration 2** | **App 1 视图体验升级（落地 PRD-014）** | 1. 会议 View A 与 Scope 页上线 **「议题优先（背景→决议→各方立场[论据/顾虑]→未决问题）」** 横向聚合视图（下钻三轴）<br>2. 人物轴上线 **单人关切与立场总览（Person Dossier）**<br>3. 主视图内联 `unowned` / `proposed` 一键复核 + 三轴右侧「数据源指示条」透出引文命中率与降级状态 | 纯复用现有 L1/L2 边与 L3 视图，不增加额外 LLM 成本；新路由独立拆文件，不写进 5032 行 `router.ts` |
| **Iteration 3** | **App 2 领域图谱与故事线升级** | 1. L0 扩展：`domain › capability › concept` 不可变 UUID 骨架表、`pinned` 奠基文档、横切 Facet（`program/city/party`）、`content_entities` 待确认主体队列<br>2. 多源轻量 L1 入库（PDF/DOCX/PPTX/飞书/微信 + `signalTier`）；统一故事线引擎（合并 `mn_topic_lineage`，含概念群与防碎线/真异质桶护栏），异步消费 `meeting.analyzed`<br>3. 上线 **「能力 × 项目」透视矩阵** + App 1 ↔ App 2 双向深链；打通专家库与内容库跨源检索与共识分歧图 | 在 `content-library` 新子目录净室实现；遵循“确定性 relabel、成员只增不减、人工精修受保护”护栏 |
| **Iteration 4** | **App 3 全域融合 + 双层因果 + 7 维 QC + 旧引擎退役** | 1. 线内事件因果（A 确定性时序 + B LLM 机制，`memberHash` 缓存）+ 域级因果图（链式域 / 并列域区分）<br>2. App 3（CEO）融合 App 2 的矩阵空洞、外部研报事实与每日焦点飞书推送（商密门禁）；专家反馈 + `mn_model_hitrates` + `content_production_log` 闭环联动<br>3. 上线 **7 维确定性 `pipelineQC` 每日体检卡**（覆盖 App 1 + App 2）→ 退役旧 `99wiki/dashboard` 文件版脚本及旧 3 套会议引擎 | 每天自动跑纯代码确定性体检，形成“测→修→复测”长期闭环 |

---

## 6. 相关既有模块与文档索引

| 领域 | 代码 / 文档位置 |
|---|---|
| 会议分析（App 1） | `api/src/modules/meeting-notes/`、[ADR-005](./005-meeting-analysis-layered-generation.md)、[PRD-014](../../01-product/prd/PRD-014-会议分析视图体系与降级契约.md) |
| 内容库与 Wiki（App 2） | `api/src/modules/content-library/`（`ContentLibraryEngine.ts`、`wiki/wikiGenerator.ts`、`wiki/wikiFrontmatter.ts`）、[Product-Spec-v7.0](../../01-product/Product-Spec-v7.0-ContentLibrary.md) |
| CEO 驾驶舱（App 3） | `api/src/modules/ceo/` |
| 内容生产与蓝军（App 4） | `api/src/agents/`、[REVIEW_DATA_FLOW.md](../../01-product/REVIEW_DATA_FLOW.md) |
| 专家顾问底座 | `api/src/modules/expert-library/`（`ExpertEngine.ts`、`knowledgeService.ts`、`feedbackLoop.ts`、`expertMatcher.ts`）、[Product-Spec-v6.4](../../01-product/Product-Spec-v6.4-Expert-Content-Integration.md) |
| 多租户与 RLS 底座 | `api/src/db/repos/withWorkspace.ts`、`api/src/db/migrations/032-add-workspace-id.sql`、`035-workspace-is-shared.sql`、`039-rls-workspace-isolation.sql` |

---

## 7. 评审意见与修订（2026-12-07）

本节是对照代码（`feat/meetnotes-roster` 与 `feat/staged-pipeline` 两个分支）核对后的评审结论，并结合已冻结的 [WHY v2.0](../../WHY.md)：作为云端 SaaS 服务多位超级个体，未来支持前端页面私有部署，优先打通"会议 → 账本 → 规划"主链路。

### 7.1 保留的部分

- **形态**：模块化单体（单仓、同一个 Postgres），不拆微服务，不整库重写。
- **单写者 + 只读视图契约**：CEO 已改为读 `v_*` 视图（`v_commitment_ledger` 被读 13 处），已经验证可行。
- **只增不丢的继承规则**（§3.1）：已在 ADR-005 的 G0.3 / G1.1 落地。
- **巨型文件只出不进**：`router.ts` 5,032 行、`runEngine.ts` 2,969 行、`ContentLibraryEngine.ts` 3,000 行（已核对）。

### 7.2 需要修正的问题

| # | 问题 | 证据 | 修正 |
|---|---|---|---|
| 1 | **多租户隔离实际没有生效**；"FORCE RLS 已验证跑通"的说法不成立。WHY v2.0 已把数据库层隔离定为硬约束，因此这是**必做项** | 应用以 SUPERUSER 连库，RLS 被绕过（`withWorkspace.ts` 注释自述）；`withWorkspaceTx` 没有调用方，`SET LOCAL app.workspace_id` 从未执行；策略在未设置 workspace 时全部放行（`039-rls-workspace-isolation.sql:48`） | 应用改用非超级用户角色；策略改为"未设置就拒绝"；加请求级中间件统一设置 workspace；后台 worker、事件消费、定时任务都走同一个入口；补"所有业务表都有 workspace_id 且开启 FORCE RLS"的自动化测试 |
| 2 | **事件总线承载不了跨 App 异步联动**，§2.2 路径 B 和 §3.3 的 dirty 标记都依赖它 | 各模块各自 `new LocalEventBus()`（`meeting-notes/adapters/pipeline.ts:282`、`content-library/adapters/pipeline.ts:105`），同一进程内也不互通；事件发出即丢、不落库；部署上已有 API 与 worker 分离（`MN_WORKER_ONLY`），跨进程事件会丢失。ADR-005 G2.3 的 workspace 锁也只在单进程内有效 | 在同一个 Postgres 上做事务性 outbox（事件表 + 轮询或 LISTEN/NOTIFY），消费方保证幂等；锁改用 `pg_advisory_lock` |
| 3 | **单写者原则与现状不符，文档内部也有矛盾** | `content_facts` 定为 App 2 独占，但 meeting-notes 在写（`persistClaudeFacts.ts`、`runs/staged/stage3.ts`）；`mn_relations` 同时出现在"App 1 唯一写主权"和"Shared Kernel"两栏，CEO 还会写 `ceo.* → mn.*` 的边；Iteration 3 要把 App 1 的 `mn_topic_lineage` 并入 App 2 | 由表的所有者提供写入接口（例如 App 2 暴露 `ingestFacts()`）；`mn_relations` 明确归内核并按命名空间控制写权限，或各 App 自建边表再用 union 视图合并；表的所有权转移要单独写迁移计划 |
| 4 | **依赖关系已经有环**，并非单向无环 | `meeting-notes/l3/propagation.ts:29` 直接 import `ceo/l4/dirty.js`（App 1 → App 3），而 App 3 又读 App 1 的视图；meeting-notes 有 16 处 import content-library 的内部文件，其中 `entityResolver`、`mergeEntities` 是业务逻辑 | App 1 只发 `relation.changed`，CEO 订阅后自己标记 dirty（依赖第 2 条）；L0 主体注册表及其解析器作为独立的共享模块，通过公开的 `index.ts` 对外提供 |
| 5 | **"内核"定义前后矛盾且过胖** | §1 把 expert-library（1.4 万行业务代码）、`assets`、`mn_relations` 放进 Shared Kernel；§4.4 又说内核"只放薄契约，不放业务逻辑" | 分两层：`kernel/` 只放 workspace、事件 outbox、契约类型、wiki 原子写盘等纯基础设施，不依赖任何业务模块；expert-library、L0 注册表作为共享业务模块，和普通 App 一样只通过公开接口调用 |
| 6 | **前提未满足，代码不在同一分支** | 状态写"基于 G4.5 完成后"，但 G4.5（最终评估与是否切换默认模式）尚未执行；本 ADR 所在分支没有它引用的 `runs/staged/*`、`l3/*`（只在 `feat/staged-pipeline`）；"98 个测试文件、900+ 全绿"未核实，ADR-005 G0.0 记录的基线是 708 个用例、12 个失败；`memberHash` / `classifyHybrid` / `ViewMeta` 在仓库中并不存在，是从 sopenbot 借鉴的新概念 | 以 G4.5 的结果作为退役旧引擎的依据；先确定分支合并顺序；测试数据以实测为准；§4.4 中这三项按新开发工作量估算 |
| 7 | ~~**与 WHY 不对齐**~~（已解决） | 原 WHY 定位为"我本人的内容生产流水线" | WHY v2.0 已冻结：多位用户的云端 SaaS，主链路"会议 → 账本 → 规划"优先，内容生产靠后，与本 ADR 的排序一致 |
| 8 | **各 Iteration 缺少验收标准**，范围过大 | Iteration 3、4 同时包含图谱、故事线、矩阵、7 维 QC、因果、飞书推送 | 每个 Iteration 按 ADR-005 执行计划的格式拆成带验收标准的 goal |
| 9 | **前端私有部署的约束未体现**（WHY v2.0 新增） | §4.4 第 5 条只做目录归组 | 前端只通过公开、带版本号的 API 访问后端；认证支持跨域；前端构建产物不依赖后端内部实现 |
| 10 | **公共主体与租户私有别名的边界未定义** | §3.5 计划把 `content_entities` 唯一键改为 `(workspace_id, canonical_name)`，同时公共主体由所有租户只读继承 | 私有工作区给公共主体加的别名存放在租户私有的映射表里，不写回公共主体，避免跨租户泄漏 |

### 7.3 Iteration 0（插在 Iteration 1 之前）

| Goal | 内容 | 验收 |
|---|---|---|
| I0.1 | 跑完 ADR-005 G4.5，决定 staged 是否成为默认模式；合并 `feat/staged-pipeline` | 评估报告已出；合并后全量单测不低于基线 |
| I0.2 | 租户隔离在数据库层生效（第 1 条） | 非超级用户角色下，未设置 workspace 的查询读不到任何租户数据；跨租户读写测试全部被拒绝 |
| I0.3 | 事件 outbox + advisory lock（第 2 条） | API 与 worker 分离部署时，`meeting.analyzed` / `relation.changed` 不丢失、不重复生效 |
| I0.4 | 解环：去掉 App 1 对 CEO 的 import；`content_facts` 改为通过 App 2 的写入接口（第 3、4 条） | 跨模块静态契约测试通过：不允许 import 其他模块的内部文件、不允许跨模块写表 |
| I0.5 | 补测 WHY v2.0 成功标准中的基线数值 | WHY.md 的"待测"项都填上实测值 |

完成 Iteration 0 后，再按 §5 的 Iteration 1–4 推进；Iteration 1 中的多租户条目以 I0.2 为前提。

> **第 5 条处理结论（2026-12-08）**：内核分两层。`kernel/` 基础设施层（workspace、事件 outbox、契约、wiki、egress）保持纯基础设施；新增 `kernel/registry` 注册表层，收拢 L0 坐标（实体名词 + 概念名词），因为 App 1 / App 2 / CEO / App 4 都要用。注册表层只放身份、别名、生命周期与确定性匹配，不调 LLM、不 import 任何业务模块。expert-library 仍按原结论作为共享业务模块。详见 §8。

> 可执行的 goal 拆分见 [006-execution-plan.md](./006-execution-plan.md)，进度记录在 [006-execution-progress.md](./006-execution-progress.md)。
>
> **修订（2026-12-07）**：评审第 1 条（租户隔离）的重活拆成独立的 [租户隔离线](./006-tenancy-track.md)，不再挡在 Iteration 0。主线只保留守卫测试和"新表必须带 `workspace_id`"的约定；隔离线必须在第二个真实用户或首个私有部署上线前完成。

---

## 8. 修订（2026-12-08）：L0 注册表入内核 · 议题概念与故事线

### 8.1 背景（实测，默认库 2026-12-08）

- 故事线 3,627 条（3 个工作区、32 个 scope），其中只有 1 场会议的 **3,554 条（98%）**；语义合并产出 53 条；文档成员 0；人工命名 0；健康状态 dead 3,495 / endangered 51 / alive 81。
- 原因：故事线身份 = "一个开放问题的谱系"，问题原文几乎不重复，所以一个问题一条线。
- 开放问题 5,991 个，三轴坐标覆盖：projects 轴 `scope_id` 27%（另有 `blocks` 217、`resolves` 110 条边）；people 轴 `owner_person_id` 14%，提出人基本未存；knowledge 轴只有 4 条 `about → content.entity`，`category` 仅 4 个大类。
- `content_taxonomy_nodes`、`content_document_capabilities` 均为 0 行。
- 花名册（`mn_people`、`runs/personRoster.ts`、`mn_merge_log`、`mn_people_merge_candidates`）在 meeting-notes 内部，其他 App 使用需要穿墙引用。

### 8.2 决定

1. **L0 坐标注册表放进内核**，新增 `kernel/registry`。理由：App 1（Stage 0 注入、解析）、App 2（故事线、文档）、CEO（每日复盘、规划）、App 4 都要用同一套坐标。
2. 注册表分两类名词，共用一套生命周期：
   - **实体名词**：人（花名册）、机构、地点……按名字 / 别名认身份。
   - **概念名词**：三轴（people / projects / knowledge）各自的概念树，以及议题概念。按语义 + 树位置认身份。
3. **注册表只管身份与生命周期**：不可变 UUID、规范名 + 别名、工作区隔离、候选 → 确认 / 驳回 / 合并（可撤销）、合并日志、复核队列、确定性匹配。**不调 LLM，不 import 任何业务模块。**
4. **候选由各 App 产出**，只经 `kernel/registry` 的公开接口写入：App 1 从问题谱系 / 人名，App 2 从文档，CEO 在每日焦点里展示候选并收集确认。
5. **故事线重新定义**：故事线 = 一个已确认的议题概念 × 名下的问题谱系。问题谱系本身保持原子、不改（出生 / 提及 / 决议 / 终结），App 1 读的 `v_content_storyline_lineage` 契约不变。
6. **三轴平等**：议题概念挂到三轴各自的概念下，每轴 0..n 个，不设主轴、不分主次。一条故事线同时出现在项目、人物、知识三个切面里，用这一点解释它的多元性。

### 8.3 结构

```
kernel/registry/
├── 公共生命周期   UUID · 规范名 + 别名 · workspace_id + RLS · 状态(candidate/confirmed/rejected/merged)
│                  合并日志 + 撤销 · 复核队列 · 确定性匹配（规范化 + 别名）
├── entities/      实体名词：人（花名册迁入，见 8.6 第 3 步）、机构、地点…
└── concepts/      概念名词：
                   ├ 三轴概念树  axis ∈ {people, projects, knowledge}，parent_id 成树
                   └ 议题概念    挂到三轴概念（每轴 0..n，边带状态）
                                 名下问题谱系（只增不减）

问题谱系（App 1 计算，原子）──归入──► 议题概念 ──挂到──► 三轴概念
```

- 挂载与归入用边表达，沿用 `mn_relations` 的状态语义（`proposed` / `active` / `rejected` / `retracted`），人工确认或驳回的边不被重跑覆盖。具体落在 `mn_relations`（按命名空间鉴权，见 §7 第 3 条）还是内核独立边表，在迁移设计时定。
- 租户边界沿用 §7 第 10 条：公共概念只读继承；私有工作区加的别名、子概念放在租户私有映射里，不写回公共层。
- `content_taxonomy_nodes` 现为 0 行，并入内核概念表（迁移设计时确认），`content_document_capabilities` 随之改指向。

### 8.4 每日候选流程

1. **时间**：每日规则（`l3/dailyRules.ts`）之后运行，与 04:15 QC、04:30 CEO 刷新错开。
2. **输入**：当天有变化的问题（新出生、再次提及、被决议）。
3. **先匹配**：与已确认的议题概念做确定性 / 缓存匹配，命中即归入（`proposed`），不调 LLM。
4. **再生成**：未命中的问题按 scope 聚一次，产出候选议题概念，并为每个候选给出三轴建议位置。输入集合 hash 不变则不调 LLM（沿用 `questionSetHash` 缓存）。
5. **上限**：每工作区每天候选数有上限（默认 10，可配置），避免没人审。
6. **确认**：候选进入复核队列（复用 L2 内联复核与 `content_entity_reviews` 的交互形态），在 CEO 每日焦点 / 规划台露出"今日待确认议题概念"。确认后成为故事线。

### 8.5 对既有内容的影响

- §2.2 Layer 5：故事线不再由"开放问题谱系"直接成线；P4.4 的护栏（成员只增不减、人工命名保护、乱序重放一致）继续适用于议题概念。
- `semanticMerge.ts`：从"整 scope 重新分组"改为"新问题匹配已有议题概念，匹配不上才产候选"。
- `dailyRules.ts` 的 endangered / dead 降级改为作用在议题概念（故事线）上，不再作用在单个问题谱系上。
- 7 维 QC 增加"单点故事线占比""已确认议题概念数""候选积压"。

### 8.6 分步（每步做完停下确认）

| 步 | 内容 | 验收 |
|---|---|---|
| R1 | 建 `kernel/registry` 公共生命周期 + 概念名词（三轴概念树、议题概念、挂载边、复核队列）；花名册不动 | 迁移幂等、带 `workspace_id` + FORCE RLS；契约测试：registry 不 import 业务模块；单测覆盖候选 → 确认 / 驳回 / 合并 / 撤销 |
| R2 | 每日候选流程，在一个 scope 试点 | 试点 scope 的单点故事线占比明显下降（记录前后值）；第二次运行同一输入 0 次 LLM；人工决定不被重跑覆盖 |
| R3 | 花名册迁入 `kernel/registry/entities`（单独写迁移计划） | `mn_people` 引用全部切换；`normalized_label` 仍用 `legacyNormalizeName`；合并 / 撤销行为不变 |
| R4 | 故事线视图与接口切换到议题概念；QC 新维度 | `/api/v1` 故事线列表 / 详情带 ViewMeta；三轴切面可查 |

具体运行入口、问题归线和旧主题分组迁移见[主题 scope、会议问题与故事线交接](./006-topic-scope-handoff.md)。

### 8.7 吸收 115 看板（99wiki 故事线站点）

决定：在 App 2 边界内重写，不新建应用，不改 `ContentLibraryEngine.ts`；尽可能完整地吸收方法、人工配置和界面，管理者视角并入 CEO。完整清单、待定项和交付顺序见 [006-115-dashboard-absorption.md](./006-115-dashboard-absorption.md)。

A6.2 已确认运行分工。本机是本体，保存权威业务状态。笔记本是 worker，执行任务并向本机回报结果。115 保留为镜像，按工作区权限只读展示本机结果。[阶段计划 §4.38](./006-absorption-plan.md#438-a62-三机分工决定)
