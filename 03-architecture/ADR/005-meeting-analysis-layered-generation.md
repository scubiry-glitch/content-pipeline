# ADR-005: 会议分析分层生成架构 —— 内容分层 · 生成顺序 · 触发时机 · 应用模块

**日期**：2026-12-06
**状态**：提议（Proposed）
**涉及模块**：`api/src/modules/meeting-notes/`（runs / axes / longitudinal / crosslinks / review）、`api/src/modules/ceo/`、`content-library`（content_entities / wiki）
**关联文档**：[ADR-004 人物名字解析](./004-person-name-resolution.md)、[docs/meeting-ceo-prompts-and-data-model.md](../../docs/meeting-ceo-prompts-and-data-model.md)

---

## 0. 一句话结论

**每场会议都是一次"增量事件"：只把本场的事实节点和关系边追加进系统。跨会议的状态、计数、画像全部由关系边派生，以 SQL 视图的形式对外提供。LLM 只处理新会议和有限的候选集，叙事内容在需要时再生成。**

落地方式是新增一种运行模式 `staged`，与 `multi-axis`、`claude-cli`、`api-oneshot` 并存，经过 A/B 评估后再切换默认模式。

---

## 1. 背景

### 1.1 现有三种生成模式

| 模式 | 拓扑 | 主要问题 |
|---|---|---|
| `multi-axis` | 22 个子维度 computer 各自调用 LLM，长转写按 4500 字分块，总调用数 = 子维度数 × 块数 | 成本高、结果碎片化；各子维度没有共享 ID，单场会议内的实体无法互相引用；scope 级运行时每场会议都全量重抽 |
| `claude-cli` | 一次 `claude -p` 生成全部 16 个轴的 JSON；scope 层靠 `--resume` 让会话历史累积 | 与 oneshot 的问题相同；跨会议记忆依赖模型自己记住，不查数据库 |
| `api-oneshot`（当前默认） | 进程内 SDK 一次生成 `{meeting, participants, analysis, axes, facts, wikiMarkdown}` | 见 1.2 |

### 1.2 现状问题清单（已核对代码）

**生成质量**
- 输出上限 `MN_ONESHOT_MAX_TOKENS=16384`（`runs/oneshotRunner.ts:114`），但 prompt 要求的最低输出量远超这个数（代码注释自述"65k+ token"），截断是常态，因此堆了 `salvageTruncatedJson`、`tryRepairJson`、续跑等一整套补救逻辑。
- 转写超过 12 万字符时，`condenseTranscriptForOneshot`（`oneshotRunner.ts:232`）每 12000 字只保留开头 900 字和结尾 380 字，**约 89% 的内容被丢弃**，而且没有任何提示。
- schema 要求模型填写 `timesRaised`、`reuseCount`、`linkedMeetings`、`trend`、`supersededBy` 等跨会议字段，prompt 里却没有提供任何历史数据；"本场没拍板也要列 ≥3 条决策"之类的数量下限会诱导模型编造。
- 同一内容被多次生成（`analysis.tension` 与 `axes.tension` 重复；`metrics` 和 `sourceEntry` 本可以由代码生成），占输出的 30–40%。
- 引文要求逐字照抄，但没有任何校验。

**关联与账本**
- `based_on_ids`、`underpins_decision_ids` 被写死为 `[]`（`persistClaudeAxes.ts:394,429`）；`rejected_at_decision_id`、`superseded_by_id` 在任何路径下都没有写入。
- 全仓库没有 `UPDATE mn_commitments`，承诺状态从来不会跨会议更新。
- oneshot 的 scope 阶段固定传 `isFreshSession: true`，却要求模型"只引用 session history 里的 J-XX"；`scopeUpdates` 只写进 metadata，没有真正落库（`runEngine.ts:1775` 处标着 TODO）。
- 唯一真正可用的跨会议关联是 multi-axis 模式的 `decisionProvenanceComputer`：它把 scope 内的历史决策注入为 D01 这样的短标签，由 LLM 引用后在代码里映射回 UUID。但查询没有日期过滤（会引用到时间更晚的会议），对 meeting 级 scope 运行时历史为空。
- `crossAxisLinkResolver` 的 4 条规则本质上都是"同一场会议内两两相连"，噪声很大。

**幂等与身份**
- 重跑时先删除本场数据行再插入，**UUID 每次都会变**；`based_on_ids` 是没有外键的 `UUID[]`，引用会悄无声息地失效。
- `open_questions.times_raised`、`risks.mention_count`、`judgments.reuse_count` 每次重跑都会再加 1；`consensus_track` 每次都重复插入。
- `PersonRoster` 仅在 `MN_PERSON_ROSTER=1` 时启用（`runEngine.ts:2346`），且只对 meeting 级运行生效；oneshot 只认已确认的绑定，**未确认人物相关的数据行被直接丢弃**。
- `mn_scopes` 没有关联到 `content_entities`：scope "某项目"和会议里提到的项目"某项目"在系统里是两样不相关的东西。

**调度**
- `enqueueDagForMeeting`（L1/L2 DAG）没有任何调用方；只有重启后才会检查依赖，内存入队路径会绕过；`trigger_meeting_id` 存了但从来没被读取。
- registry 的 produces / consumes 只是显示用的标签，不是依赖图；`mental_models` 与 `model_hitrate` / `external_experts` 之间存在竞态。
- 项目级"自动增量"曾经因为实际上是全量重算而被关闭（单次约 ¥6–10，2026-04-28 一天堆积了 30 个被取消的任务，见 `scheduler.ts` 头部注释）。

**下游（CEO 模块）**
- 多处查询引用了不存在的列或表，错误被 try/catch 吞掉，指标退化成固定值：
  - `mn_commitments.scope_id`（`ceo/rooms/boardroom/service.ts:183`）
  - `mn_commitments.owner_name / status / scope_id`（`ceo/rooms/tower/aggregator.ts:16-20`）：coord 棱镜固定为 1
  - `mn_judgments.kind / scope_id`（`ceo/rooms/war-room/aggregator.ts:27-30`）：team 棱镜固定为 0.72
  - `mn_silence_signals.scope_id / created_at`（同一文件 `:44-47`）
  - 不存在的表 `mn_meetings`（`compass/service.ts:528`）、`mn_scope_memberships`（`tower/heatmap-service.ts:59`）
- CEO 用 LLM 重新推导了一批与 meeting-notes 重复的概念：`ceo_board_promises.status`（承诺）、`ceo_decisions`（决策；`linked_mn_decision_id` 从来没写过）、drift-alert / echo 的 refute 判定（假设被证伪）、`concerns.raised_count`（问题被反复提出）。
- CEO 没有挂在会议导入事件上，全部靠按钮、脚本或每周的 g5 定时任务；g5 的去重条件查的是 `axis='g5'`，实际入队的却是 `'panorama-aggregate'`（`ceo/pipelines/scheduler.ts:42,47`），所以去重永远不生效。
- 若干 L3 计算是桩实现或占位：`consensus_track`（所有议题共用同一个分数）、`beliefDrift`（用 `generality_score*2-1` 冒充立场值）、`topic_lineage`（链条里只有"诞生"节点）、沉默信号没有历史基线、命中率有两张表在重复计算。

---

## 2. 目标与非目标

**目标**
1. 单场会议的抽取不截断、长会议不丢内容、引文可以校验。
2. 单场内、跨会议、跨轴的逻辑关系**显式存储、可追溯到原话、可人工修正**。
3. 跨会议状态（承诺、决策、假设、问题）作为真实的账本，能被 CEO 等下游直接使用。
4. 新会议的处理成本与历史会议数量无关。
5. 人工复核的结果不会被重跑覆盖。

**非目标**
- 不在本 ADR 中重做前端视觉。
- 不替换 ADR-004 的人名解析管道，只把它接入新流程。
- 不在本 ADR 中引入新的 LLM provider。

---

## 3. 设计原则

1. **事件追加，不在原值上改写**：会议只追加节点和边；状态由边派生。
2. **状态和计数一律派生**：`state`、`times_raised`、`reuse_count` 等字段只能由 L3 刷新器写入，任何 LLM 阶段都不能写。
3. **LLM 先抽取、再对齐**：抽取本场内容时不给历史，避免模型往历史上硬套；对齐作为单独一个阶段，只做判定。
4. **身份先于关系**：人和主体的身份解析完成后，才能做跨会议对齐。
5. **节点身份稳定**：重跑时保留 UUID，被撤回的节点做软删除，边不会悬空。
6. **人工结果优先**：`created_by='human'` 的边和数据永远不会被重跑覆盖。
7. **成本有上限**：实时路径只处理本场 + top-K 候选；全量操作只能手动触发。
8. **契约化读取**：下游只读 L3 视图（`v_*`），不直接查底层表。

---

## 4. 内容分层

### 4.1 五层模型

```
L4 叙事层   scope 摘要 · wiki 主体页 · CEO 各房间生成项      LLM · 按需（dirty 驱动）
   ↑ 只读 L3
L3 视图层   账本状态 · 计数 · 画像 · 跨轴链接 · 统计关联      SQL · 关系一变就刷新
   ↑ 只读 L1/L2 的边
L2 账本层   跨会议对齐边：进展 / 推翻 / 证伪 / 再次提出 …     代码召回 + LLM 判定 · 每场一次
   ↑
L1 单篇层   本场节点 + 本场内关系 + 解读（偏误 / 张力 …）       LLM · 每场一次 · 不看历史
   ↑
L0 主体层   人（mn_people）· 主体（content_entities）          代码匹配 + 人工复核
```

| 层 | 产出 | 生产者 | 存储 | 成本 | 可重算性 |
|---|---|---|---|---|---|
| L0 | 名字 → ID | personMatcher / EntityResolver + 复核 | `mn_people`、`content_entities`、`mn_unresolved_mentions` | ≈0 | 随时 |
| L1 | 节点 + L1 边 | LLM（Stage 1、3） | `mn_*` 节点表 + `mn_relations(layer=L1)` | 高，只针对本场 | 只在 prompt 版本升级时重跑 |
| L2 | 跨会议边 | 代码召回 + LLM 判定（Stage 2） | `mn_relations(layer=L2)` | 中（top-K） | 可以，但必须按时间顺序重放 |
| L3 | 派生状态与指标 | SQL / 规则 | `v_*` 视图 + 缓存列 | ≈0 | 随时 |
| L4 | 叙事文本 | LLM | `assets.metadata`、wiki、`ceo_*` | 中 | 由 dirty 标记驱动，手动或定时触发 |

### 4.2 主体体系：人物、公司、产品、项目

- **人物**和**公司 / 产品 / 项目 / 技术等主体**都放在 **L0**，处理方式一致：Stage 0 注入注册表，Stage 1 引用短 ID，Stage 1.5 解析身份。
- "项目"这个词在系统里有三种含义，需要分开处理：

| 含义 | 是什么 | 归属 |
|---|---|---|
| ① 会议里提到的某个项目 | 主体 | L0（`content_entities.type=project`） |
| ② `mn_scopes(kind=project/client/topic)` | 组织会议的容器（与会议多对多、有父子层级、可事后绑定） | **不属于任何一层**，是贯穿 L1–L4 的筛选和展示维度 |
| ③ "项目轴" | 一类分析内容（决策 / 假设 / 问题 / 风险） | 轴（见 4.3） |

- **新增** `mn_scopes.entity_id → content_entities.id`：client scope 关联公司主体，project scope 关联项目主体，用于自动推荐绑定 scope，以及让 scope 和主体在 L2 召回时互相补充。

### 4.3 轴 × 层矩阵

在新模式里，轴不再是处理单元，而是**节点和视图的分类标签**。它保留三个作用：前端分区展示、Stage 3 的并行分工、专家人设绑定（沿用 `ROLE_TO_AXES`）。

| 轴 | L1 节点 | L2 关系 | L3 视图 |
|---|---|---|---|
| people | 承诺、发言质量、沉默、本场角色 | 承诺进展 / 完成 / 延期 / 取消 | 兑现率、可信度画像、人际关系网 |
| projects | 决策、假设、问题、风险 | 沿用 / 推翻 / 再次确认；证实 / 证伪；再次提出 / 已解决 | 决策树、问题账本、风险热度 |
| knowledge | 判断、心智模型、偏误、反事实、facts | 判断复用、反事实验证 | 模型命中率、概念漂移、议题谱系 |
| meta | 决策质量、必要性、情绪曲线 | （无） | 会议质量和后续兑现率的关联 |
| tension | 张力、共识、分歧、crossView | 立场变化 | 结盟 / 对立关系、信念漂移 |
| 主体 | `about` 边 | 按主体召回候选 | 主体档案 `v_entity_dossier` |

**跨轴关系 = 矩阵中不同行之间的边**。它与同一轴内的关系存在同一张 `mn_relations` 表里，不需要专门的跨轴解析器。

### 4.4 关系类型目录

节点类型统一带模块命名空间：`mn.meeting`、`mn.decision`、`mn.commitment`、`mn.assumption`、`mn.question`、`mn.risk`、`mn.judgment`、`mn.bias`、`mn.counterfactual`、`mn.mental_model`、`mn.tension`、`mn.person`、`ce.entity`、`ceo.strategic_line`、`ceo.director_concern`、`ceo.board_promise` …

**L1：单篇内关系（Stage 1 / 3 产出，必须附 turn 证据）**

| rel | src → dst | 用途 |
|---|---|---|
| `underpins` | assumption → decision | 假设被证伪时定位受影响的决策；证据等级沿边传播 |
| `implements` | commitment → decision | 决议有没有人执行 |
| `blocks` / `resolves` | question ↔ decision | 问题卡住了哪个决策 / 被哪个决策解决 |
| `rejected_at` | counterfactual → decision | 取舍记录，便于事后复盘 |
| `threatens` / `inverse_of` | risk → decision / assumption | 风险的来源 |
| `affects` | bias → decision / assumption | 偏误影响了哪条结论 |
| `supports` | mental_model → decision / judgment | 命中率统计的前提 |
| `abstracted_from` | judgment → decision | 判断从哪个决策中提炼 |
| `contested_by` | decision → tension | 有分歧仍然通过的决策 |
| `about` | 任意节点 → ce.entity | 主体档案、按主体召回 |

**L2：跨会议关系（Stage 2 产出，src 通常是 `mn.meeting` 或本场的节点）**

| rel | src → dst | attrs | 置信度门槛 |
|---|---|---|---|
| `progresses` | meeting → commitment | progress, new_due | 低风险，直接生效 |
| `completes` / `cancels` | meeting → commitment | — | **高风险**，低于门槛时标为 proposed |
| `based_on` / `reaffirms` | decision → decision(旧) | — | 低风险 |
| `supersedes` | decision → decision(旧) | reason | **高风险** |
| `confirms` / `falsifies` | meeting → assumption | evidence_grade | **高风险** |
| `re_raises` | meeting → question | — | 低风险 |
| `resolves` | decision → question(旧) | — | 中 |
| `reuses` | meeting → judgment | — | 低风险 |
| `validates` / `invalidates` | meeting → counterfactual | — | 中 |
| `same_as` | 节点 → 节点（跨会议去重） | — | 中 |

**L3：规则产出（`created_by='rule'`）**

| rel / 标记 | 规则 |
|---|---|
| commitment `slipped` | 过期且之后 N 场相关会议都没有提到 |
| decision `needs_review` | 有 `underpins` 边指向它的假设被证伪；或它依赖的决策被推翻 |
| question `chronic` | `re_raises` 次数 ≥3 |
| topic `endangered` | N 天没人提 |
| 统计关联 | 例如高张力会议 → 承诺延期率；**明确标注为"相关"，不当作因果** |

---

## 5. 数据模型

### 5.1 节点身份稳定化

- 每个 L1 节点增加 `anchor_turns int[]`（证据 turn）和 `status`（`active` / `retracted`）。
- 重跑时**先匹配再写入**：新抽出的节点按 `(meeting_id, kind)` 与同场的旧节点匹配（优先看 anchor_turns 是否重叠，其次看文本或 embedding 相似度）。匹配上的沿用原 UUID 做 upsert；没匹配上的旧节点标为 `retracted`，不物理删除。
- 指向 retracted 节点的边自动标为 `retracted`，L3 视图会过滤掉它们。
- 人工数据（`source in ('manual_import','human_edit')`）沿用现有保护规则。

### 5.2 关系表

```sql
CREATE TABLE mn_relations (
  id             UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  workspace_id   UUID NOT NULL,
  src_type       VARCHAR(40) NOT NULL,  -- 'mn.decision' / 'ceo.strategic_line' …
  src_id         UUID NOT NULL,
  dst_type       VARCHAR(40) NOT NULL,
  dst_id         UUID NOT NULL,
  rel            VARCHAR(40) NOT NULL,
  layer          CHAR(2) NOT NULL CHECK (layer IN ('L1','L2','L3')),
  meeting_id     UUID,                  -- 产生这条边的会议
  meeting_date   TIMESTAMPTZ,           -- 冗余存储，便于按时间重放
  evidence       JSONB NOT NULL DEFAULT '[]',  -- [{turn, quote}]
  attrs          JSONB NOT NULL DEFAULT '{}',  -- progress / new_due / reason …
  confidence     NUMERIC(3,2),
  created_by     VARCHAR(8) NOT NULL CHECK (created_by IN ('llm','rule','human')),
  status         VARCHAR(12) NOT NULL DEFAULT 'active'
                 CHECK (status IN ('proposed','active','rejected','retracted')),
  run_id         UUID,
  prompt_version VARCHAR(40),
  created_at     TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at     TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (src_type, src_id, dst_type, dst_id, rel, meeting_id)
);
-- 索引：(dst_type, dst_id, status)、(src_type, src_id)、(workspace_id, meeting_date)、(rel, status)
```

- 节点类型多态，无法加外键。用两样东西兜底：5.1 的软删除，加上每天跑一次的完整性检查任务（找出端点不存在的边）。
- 重跑时只替换 `created_by='llm' AND run_id/prompt_version` 来自同一来源的边；`human` 的边永远保留，`rejected` 的边阻止 LLM 再次生成同一条边。
- `mn_cross_axis_links` 保留一个版本周期作为兼容层，之后由 `v_cross_axis_links` 替代。

### 5.3 派生字段（只能由 L3 刷新器写入）

| 表.字段 | 派生规则 |
|---|---|
| `mn_commitments.state / progress` | 最近一条有效的 progresses / completes / cancels 边；`slipped` 规则 |
| `mn_decisions.is_current / superseded_by_id / based_on_ids` | supersedes / based_on 边 |
| `mn_assumptions.verification_state` | confirms / falsifies 边 |
| `mn_open_questions.status / times_raised / last_raised_meeting_id` | re_raises / resolves 边 |
| `mn_risks.mention_count / heat_score / trend` | 提及边按时间窗统计 |
| `mn_judgments.reuse_count / linked_meeting_ids` | reuses 边 |

保留这些列作为缓存，是为了兼容现有前端和 CEO 的查询，过渡期内不破坏它们。

### 5.4 其他 schema 变更

- `mn_scopes.entity_id UUID NULL REFERENCES content_entities(id)`。
- L1 节点表统一补上 `workspace_id`（部分表已有，见 migration 040）和 `meeting_date` 冗余列。
- 合并重复的命中率表：保留 `mn_model_hitrates`，弃用 `mn_mental_model_hit_stats`。

### 5.5 L3 读取契约（`v_*` 视图）

| 视图 | 关键列 | 主要消费方 |
|---|---|---|
| `v_commitment_ledger` | id, workspace_id, **scope_ids[]**, person_id, **owner_name**, text, due_at, **status**, progress, last_evidence_meeting_id, overdue_days | MN 人物轴、CEO tower / boardroom / people-agents |
| `v_decision_lineage` | id, scope_ids[], title, is_current, superseded_by, based_on[], needs_review, review_reason, weakest_assumption_grade | MN 项目轴、CEO compass / war-room sandbox |
| `v_assumption_status` | id, text, grade, state, falsified_in_meeting, affected_decisions[] | CEO compass echo / drift |
| `v_question_ledger` | id, text, status, times_raised, first / last_meeting, resolved_by | MN 项目轴、CEO boardroom concerns |
| `v_risk_heat` | id, text, severity, heat, trend, has_action | MN 项目轴、CEO situation |
| `v_judgment_reuse` | id, text, domain AS **kind**, reuse_count, linked_meetings[] | MN 知识轴、CEO war-room / g2 |
| `v_person_reliability` | person_id, commit_kept_rate, assumption_hit_rate, counterfactual_accuracy, sample_n | MN 人物页、CEO balcony / people-agents |
| `v_entity_dossier` | entity_id, kind, decisions / risks / questions / commitments 计数和最新条目 | 主体页、wiki |
| `v_cross_axis_links` | src, dst, rel, score, evidence_count | MN 跨轴卡片 |

视图列名有意对齐 CEO 现有查询里使用的列名（`scope_id`、`status`、`owner_name`、`kind`），这样 CEO 那边的修复只需要把表名换成视图名。

---

## 6. 生成流水线（`staged` 模式）

```
Stage 0  准备上下文 ─────────────── 纯代码
Stage 1  骨架抽取 ───────────────── LLM ×1（长会议按段 ×N）
Stage 1.5 身份解析 ──────────────── 纯代码 + 复核队列
Stage 2  跨会议对齐 ─────────────── 代码召回 + LLM ×1（按 workspace 串行）
Stage 3  解读层 ─────────────────── LLM ×4 并行
Stage 4  校验 ───────────────────── 纯代码（只对不合格字段重试）
Stage 5  渲染 ───────────────────── 模板 + LLM ×1（只写文字部分）
         └→ 发出事件 → L3 刷新 → 标记 L4 dirty
```

### Stage 0 · 准备上下文（纯代码）
- 转写按发言切分并编号：`[#t123 p2] 原文`。`speakingPct`、时长、议题切换点由代码计算。
- 长转写**按议题或时间分段**（每段 ≤ 约 2 万字，相邻段保留重叠），取代现在只保留头尾的压缩方式。
- 注入注册表：PersonRoster（默认开启，scope 运行也使用）+ 本 workspace 相关的 `content_entities`，每个给一个稳定短 ID（`P:07`、`E:12`）。
- 说话人标签先走 personMatcher 的 L0–L3 匹配，命中的直接绑定。

### Stage 1 · 骨架抽取（LLM，不看历史）
- 输出：decisions / commitments / assumptions / openQuestions / risks / claims，每条包含 `localId`、`anchorTurns`，人物和主体字段为 `{name, refId|null}`，再加 4.4 中 L1 的关系边。
- 负责人可以是不在场的人；不设数量下限；不包含任何跨会议字段。
- 长会议：每段各抽一次，由代码按 anchorTurns 和相似度合并去重。
- 复用 `extractListOverChunks` 的 dedupeKey 和错误采样机制。

### Stage 1.5 · 身份解析（纯代码）
- `refId=null` 的名字走 personMatcher L1–L4 或 EntityResolver；唯一命中就绑定，其余进入 `mn_unresolved_mentions`。
- **数据行不丢弃**：`person_id` 先留空并保存 `raw_name`，人工确认后回填。
- 节点按 5.1 的方式 upsert（稳定 UUID），L1 边写入 `mn_relations`。

### Stage 2 · 跨会议对齐（代码召回 + LLM 判定）
- **召回（代码）**：同一 workspace（必须满足）、`meeting_date < 本场日期`，按"相同人物或主体 + embedding top-K + 时间窗"取出：未完成的承诺、当前有效的决策、未验证的假设、未关闭的问题、已有判断、待验证的反事实。scope 只作为加权条件。
- **判定（LLM）**：输入是本场骨架加上候选（候选以 H01 这样的短标签呈现），输出 4.4 中 L2 的关系边，每条必须引用本场的 turn。
- **写入（代码）**：标签映射回 UUID，按置信度门槛决定写成 `active` 还是 `proposed`。**只写边，不写状态。**
- 复用 `decisionProvenanceComputer` 的标签注入模式，补上日期过滤。

### Stage 3 · 解读层（4 路并行，共享缓存的转写前缀 + 骨架）
| 分路 | 产出 | 挂接方式 |
|---|---|---|
| people | 发言质量、沉默、本场角色、newCognition | 人物 ID |
| knowledge | 判断、心智模型、偏误、反事实、facts（SPO） | `affects` / `supports` / `abstracted_from` 边挂到骨架 ID 上 |
| tension | 张力、共识、分歧、crossView、focusMap | `contested_by` 边 |
| meta | 决策质量、必要性、情绪曲线 | 会议 |

每一路绑定对应专家的人设和装饰器（沿用 `expertProfileLoader` 和 `DECORATOR_FRAGMENTS`）。

### Stage 4 · 校验（纯代码）
- 引文逐字匹配 anchorTurns 对应的原文；本地 ID 和历史标签的引用完整；枚举值和数值区间检查。
- 只把不合格的字段打回对应的 Stage 重试（最多 1 次），仍不合格的丢弃并记入 `metadata.qualityReport`。
- 每次运行产出一个质量分：引文命中率、关系填充率、被丢弃的字段数。

### Stage 5 · 渲染
- **由模板生成**：`summary.metrics`、`sourceEntry` 的 9 段结构、wiki 主体页（**按 entity_id 生成文件名**，不再用 LLM 给的名字做 slugify）、`assets.metadata.analysis`（复用 `composeAnalysis` 的映射）。
- **由 LLM 生成（1 次小调用）**：tldr、SCQA、决议叙述。输入是结构化结果，不是转写。

---

## 7. 顺序与依赖

### 7.1 Stage 依赖（按读写哪些表显式声明）

```
Stage0 ──→ Stage1 ──→ Stage1.5 ──┬──→ Stage2 ──┐
                                 └──→ Stage3 ──┴──→ Stage4 ──→ Stage5 ──→ events
```
- Stage 2 和 Stage 3 都只依赖 Stage 1.5，可以并行。Stage 3 不读 L2 的结果，叙事中需要引用跨会议关系的部分放到 Stage 5 或 L4 去做。
- 依赖条件在**统一的入队路径**里检查（修复现在内存入队会绕过检查的问题），每个 stage 声明自己读写的表，取代 `SEQUENTIAL_AFTER`。

### 7.2 跨会议顺序
- Stage 0 / 1 / 3 / 4 / 5 可以在会议之间完全并行。
- **Stage 2 按 workspace 串行，并按 `meeting_date` 升序执行**，通过 runQueue 的 workspace 级锁实现。
- **补导入较早的会议**：如果某场会议的日期早于该 workspace 已对齐的最晚日期，在它完成 Stage 2 之后，找出之后的会议中候选集有交集的（人物或主体重叠），只对这些会议重放 Stage 2，并设置重放数量上限。
- **会议绑定到新 scope**：只影响召回时的加权，不强制重放；用户可以手动触发对这一场会议的重放。

### 7.3 事件与传播

| 事件 | 触发方 | 后续动作 |
|---|---|---|
| `meeting.ingested` | 导入 | 入队 staged run |
| `meeting.l1.done` | Stage 1.5 | 入队 Stage 2（等 workspace 锁） |
| `relation.changed` | Stage 2 / 人工 / 规则 | SQL 沿边传播（证伪 → needs_review → 风险热度）→ 刷新受影响的 L3 → 标记相关 scope 和 CEO 房间为 dirty |
| `person.bound` / `entity.merged` | 复核工作台 | 回填 person_id / entity_id → 只对相关节点重放 Stage 2 |
| `scope.bound` / `scope.unbound` | scopeService | 刷新 L3 的 scope 维度 → 标记 dirty |
| `prompt_version.bumped` | 发布 | 只标记，不自动重跑 |
| `daily.tick` | 定时 | 规则检查（第 8 节）+ 关系完整性检查 |

---

## 8. 触发时机

| 档位 | 时延 | 范围 | 内容 | 成本 |
|---|---|---|---|---|
| **实时** | 分钟级，上传后自动 | 只处理这一场会议 | Stage 0–5 → L3 增量刷新 | 固定：本场转写 + top-K 候选，与历史会议数量无关 |
| **事件驱动** | 秒级 | 受影响的节点 | 关系传播、L3 刷新、复核后回填、dirty 标记 | ≈0（SQL） |
| **定时** | 每天 | workspace | 承诺 slipped、反事实到期提醒、议题 endangered、问题 chronic、完整性检查；CEO g5 周聚合保留 | ≈0（SQL） |
| **一键 / 手动** | 用户触发 | scope 或 workspace | scope 全量重放 L2（保留 L1）；按 prompt 版本重跑 L1；L4 叙事重新生成（scope 摘要、wiki、CEO 生成项）；历史数据回填 | 高，有预估和确认步骤 |

**判断标准：** 只依赖单场会议、或有界候选集的部分实时做；纯 SQL 的部分事件驱动；依赖时间流逝的部分定时跑；需要通读全部历史的部分只能手动触发。

---

## 9. 应用模块对接

### 9.1 Meeting Notes
| 页面 / 功能 | 数据来源 |
|---|---|
| 会议详情 View A | Stage 5 渲染的 `assets.metadata.analysis` |
| 轴视图（人物 / 项目 / 知识） | L1 节点 + L3 视图，按轴分区 |
| scope / 项目页 | L3 视图按 scope 过滤 + L4 scope 摘要（dirty 时显示"刷新"） |
| 跨轴卡片 | `v_cross_axis_links` |
| 主体页 | `v_entity_dossier` + wiki 主体页 |
| **复核工作台**（扩展） | 未解析的人名和主体（已有）+ **proposed 关系队列（新增）** + 主体合并候选（已有）；人工操作写 `created_by='human'` 的边 |

### 9.2 CEO
| 房间 | 现状 | 改为 |
|---|---|---|
| tower（承诺、阻塞、协调） | 查询了不存在的列；状态从不更新 | 读 `v_commitment_ledger` |
| boardroom（承诺表、关切） | mn 部分在有 scope 时恒为空；`ceo_board_promises.status` 由 LLM 一次性设定 | 读 `v_commitment_ledger`；`ceo_board_promises` 改为 CEO 层的批注，`source_decision_id` 填真实的 mn 决策 ID；关切通过 `ceo.director_concern → mn.question` 边关联到 `v_question_ledger` |
| compass（echo、drift、战略线） | LLM 每次重新推导证伪判断 | echo 的"假设 → 事实 → 结局"直接读 `v_assumption_status`；战略线通过 `ceo.strategic_line → mn.decision` 边关联；drift-alert 改为读 L3 的 L4 生成项 |
| war-room（阵型、沙盘） | `judgments.kind` 不存在 | 读 `v_judgment_reuse`、`v_decision_lineage` |
| situation（干系人、信号） | 干系人和人物只靠名字匹配 | `ceo_stakeholders` 关联 `mn_people` 和 `content_entities`；风险读 `v_risk_heat` |
| balcony（反思、ROI） | 自我承诺按情绪判断兑现与否 | 读 `v_person_reliability` |
| panorama / g5 | 去重条件写错 | 修好去重条件；棱镜读 L3 视图 |
| 各命名生成项（compass-*、boardroom-*、ceo-decisions-capture …） | 按钮触发，LLM 从原始表重新推导 | **作为 L4**：输入改为 L3 视图；由 `relation.changed` 标记 dirty |

### 9.3 Wiki / Content Library
- 主体页按 `entity_id` 生成，`blockContent` 由模板加 L4 叙事组成。
- `content_facts` 由 Stage 3 knowledge 分路产出，`subject` / `object` 尽量引用实体 ID。

---

## 10. 人工干预与一致性

- 人工确认、驳回、新建的边都记为 `created_by='human'`。重跑和重放永远不会覆盖它们，`rejected` 的边还会阻止 LLM 再次生成同一条边。
- 置信度门槛按关系类型配置（4.4 表中的高风险关系默认 0.8，可调）。
- 所有状态都能追溯：状态 ← 边 ← 会议 + turn + 原话。
- 撤回（retracted）是软删除，事后可以审计。

---

## 11. 成本与性能（量级估算）

| 模式 | 每场会议的 LLM 调用 | 输出量 | 新增一场会议对 scope 的成本 |
|---|---|---|---|
| api-oneshot | 1 | 目标约 65k，被截断到 16k | 本场 1 次（scope 阶段基本无效） |
| multi-axis（scope 运行） | 约 16 × 块数 × **该 scope 内的会议数** | 分散 | 随历史会议数线性增长 |
| **staged** | 约 7（长会议时 Stage 1 按段数增加） | 每次 2–6k，总量少于 oneshot | 本场固定成本 + Stage 2 的 top-K |

- Stage 1 和 Stage 3 共用同一份转写前缀。如果 provider 支持前缀缓存（Claude API 支持），输入成本约为 oneshot 的 1.x 倍；不支持的话约为 4–5 倍，需要在 Phase 1 实测。
- 延迟：Stage 2 和 Stage 3 并行，总时长与 oneshot 的单次长调用相近。

---

## 12. 落地计划

每个阶段都按 TDD 推进（先写测试并确认失败，再实现到通过），并更新 `TEST_STATUS.md`。超过 3 个文件的改动先列出文件清单确认。

### Phase 0 · 地基（不依赖新模式，可以单独上线）
| 项 | 内容 | 验收 |
|---|---|---|
| 0a | 新建最小 L3 视图 `v_commitment_ledger`、`v_judgment_reuse` 等；修复 CEO 中引用不存在列和表的查询；修 g5 去重条件 | coord 和 team 棱镜不再是固定值；boardroom 在有 scope 时显示 mn 承诺 |
| 0b | 计数器改为派生值（times_raised / mention_count / reuse_count）；consensus_track 不再重复插入 | 同一场会议重跑 N 次后，计数不变 |
| 0c | 节点身份稳定化（5.1） | 重跑后 UUID 不变，`based_on_ids` 不悬空 |
| 0d | `mn_scopes.entity_id`；PersonRoster 默认开启并在 scope 运行中启用；历史决策查询补日期过滤 | 不会引用时间更晚的决策 |

### Phase 1 · 关系表 + staged 模式的 L1 部分
- `mn_relations` 迁移；`RunMode` 加 `'staged'`；实现 Stage 0 / 1 / 1.5 / 4 + 节点和边落库；oneshot 仍为默认模式。
- 评估脚本：挑 5–10 场会议（含 ≥2 场长会议），三种模式各跑一遍，对比截断率、引文命中率、L1 关系填充率、成本和耗时。

### Phase 2 · 跨会议对齐
- Stage 2：承诺跟踪、决策溯源、假设验证、问题再次提出、判断复用；workspace 级锁；补导入较早会议时的重放；proposed 关系进入复核工作台。
- 验收：人工抽样评审 L2 关系的准确率（目标 ≥85%，按关系类型统计）。

### Phase 3 · L3 全量视图 + 传播 + 定时规则
- 完成第 5.5 节的全部视图；`relation.changed` 传播；每日规则；用 `v_cross_axis_links` 替代 `crossAxisLinkResolver`；替换桩实现（consensus_track、beliefDrift、topic_lineage、沉默基线）；合并重复的命中率表。

### Phase 4 · 解读层 + 渲染 + CEO 的 L4 切换
- Stage 3 四路并行、Stage 5 模板渲染；CEO 各命名生成项改读 L3，接入 dirty 标记；根据评估结果切换默认模式；历史会议回填（一键、分批执行）。

---

## 13. 备选方案

| 方案 | 优点 | 缺点 | 结论 |
|---|---|---|---|
| A. 继续 oneshot，只调 prompt | 改动最小 | 截断、编造、长会议丢内容、跨会议关联做不了，都是结构性问题 | 只做 Phase 0 级别的止血 |
| B. 增强 multi-axis | 已有历史注入、分块抽取、花名册 | 调用次数随子维度和块数相乘；没有共享 ID，单场内关系做不了；scope 运行全量重算 | 复用它的组件，不作为主路径 |
| C. 单次大调用 + 历史注入 | 实现简单 | 输出更大、截断更严重；抽取和对齐混在一起，模型容易硬套历史 | 否决 |
| **D. staged + 关系表 + 派生视图** | 输出小而准；关系显式、可追溯；新会议成本固定；与 CEO 契约化对接 | 实现量较大；Stage 2 的准确率和复核量需要调优 | **采纳** |

---

## 14. 风险与开放问题

1. **Provider 是否支持前缀缓存**：火山、SiliconFlow 等需要实测，结果决定 Stage 3 是拆成 4 路还是合并为 2 路。
2. **Stage 2 准确率与复核负担**：置信度门槛需要根据 Phase 2 的抽样结果调整。
3. **多态边没有外键**：靠软删除和每日完整性检查兜底。
4. **workspace 串行的吞吐**：只有 Stage 2 串行，单次调用较小，预计够用；批量回填时需要限流。
5. **历史回填成本**：存量会议重跑 L1 的一次性成本需要单独预估，并分批执行。
6. **CEO 自有表的去留**：`ceo_board_promises`、`ceo_decisions` 是改为批注层还是逐步弃用，需要产品确认。
7. **工作区状态**：`oneshotRunner.ts`、`runEngine.ts`、`claudeCliRunner.ts` 等文件目前有未提交的改动，Phase 0/1 开工前需要先处理。

---

## 15. 后果

**正面**
- 承诺、决策、假设、问题第一次成为真实的跨会议账本，CEO 驾驶舱的数字有了真实来源。
- 每条结论都能追溯到原话；人工修正不会被覆盖。
- 新会议成本固定，不再出现"一次上传触发全量重算"的情况。

**负面 / 代价**
- 新增一种运行模式和一张关系表，过渡期内需要同时维护四种模式。
- 派生字段过渡期内需要缓存列和视图双轨运行。
- 复核工作台需要新增"待确认关系"队列，有一定的运营负担。

---

## 16. 相关代码索引

| 主题 | 位置 |
|---|---|
| oneshot 运行器 / 转写压缩 | `api/src/modules/meeting-notes/runs/oneshotRunner.ts` |
| 全量 prompt 模板 | `api/src/modules/meeting-notes/runs/promptTemplates/claudeCliFullPipeline.ts` |
| scope prompt | `api/src/modules/meeting-notes/runs/promptTemplates/claudeCliScope.ts` |
| 运行引擎 / 模式分支 | `api/src/modules/meeting-notes/runs/runEngine.ts` |
| 轴数据落库 | `api/src/modules/meeting-notes/runs/persistClaudeAxes.ts` |
| 轴注册表 / 调度 / 历史注入 | `api/src/modules/meeting-notes/axes/registry.ts` |
| 分块抽取 | `api/src/modules/meeting-notes/axes/_shared.ts` |
| 决策溯源（标签注入范例） | `api/src/modules/meeting-notes/axes/projects/decisionProvenanceComputer.ts` |
| 花名册 / 匹配器 | `api/src/modules/meeting-notes/runs/personRoster.ts`、`personMatcher.ts` |
| 跨轴解析器（待替代） | `api/src/modules/meeting-notes/crosslinks/crossAxisLinkResolver.ts` |
| 纵向计算 | `api/src/modules/meeting-notes/longitudinal/` |
| DAG 入队 | `api/src/modules/meeting-notes/MeetingNotesEngine.ts`（`enqueueDagForMeeting`） |
| CEO 任务处理 / 定时 | `api/src/modules/ceo/pipelines/runHandlers.ts`、`promptHandlers.ts`、`scheduler.ts` |
| CEO 房间查询 | `api/src/modules/ceo/rooms/*/service.ts`、`aggregator.ts` |

---

## 17. 修订记录

| 日期 | 版本 | 说明 |
|---|---|---|
| 2026-12-06 | v0.1 | 初稿：基于 oneshot / multi-axis / CEO 模块的代码复核 |
