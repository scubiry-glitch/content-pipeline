# ADR-005 执行计划：staged 分层生成（自动推进）

> 设计依据：[005-meeting-analysis-layered-generation.md](./005-meeting-analysis-layered-generation.md)
> 进度记录：[005-execution-progress.md](./005-execution-progress.md)（每个 goal 完成后更新）
> 工作区：`/Users/oz/website/content-pipeline-staged`（git worktree，分支 `feat/staged-pipeline`，基于 `feat/meetnotes-roster@53eaaed4`）
> 创建：2026-12-07

## 用户授权（2026-12-07）

- **全自动连续推进**：一个 goal 接一个 goal，不需要逐个确认。这条授权**覆盖** CLAUDE.md 中"一次修改超过 3 个文件需要确认"和"数据库任务做完第 1 步就暂停"的约定。
- **基线**：基于 `feat/meetnotes-roster`，只在上述 worktree 里工作，**绝不修改**主检出 `/Users/oz/website/content-pipeline` 中的任何文件。
- **数据库**：允许在**本地开发库**上执行迁移来验证；禁止连接或改动任何其他环境。

## 执行规则

1. **一次一个 goal**：严格按顺序，从进度文件里第一个未完成的 goal 开始。完成标准 = 测试通过 + 提交 + 进度文件已更新。
2. **TDD**：先写测试，运行确认失败（RED）；实现到通过（GREEN）；重构后仍然通过。测试命令：`cd api && npx vitest run tests/unit/meeting-notes`（必要时再跑全量 `npm test`）。单测里的 LLM 和 DB 一律 mock，**单测不允许真实调用 LLM**。
3. **基线失败不算回归**：G0.0 会记录基线时已失败的测试；之后只要求不新增失败。
4. **每个 goal 一个提交**，格式遵循 CLAUDE.md：`feat|fix|test|refactor|docs: <subject>`，正文写明改动、测试数、`Relates: 03-architecture/ADR/005-...#<章节>`，末尾加 `Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>`。**不 push、不开 PR**。
5. **迁移**：编号接在已有的最大编号之后（当前是 036）。必须幂等（`IF NOT EXISTS`），并附手写回滚注释。写完在本地库执行一次验证；数据库连不上时，按 CLAUDE.md 用 fallback 方式继续，并在进度文件里记录"未上库验证"。
6. **复杂问题**：按 CLAUDE.md 的调试协议写 `DEBUG_LOG.md`。同一个 goal 修了 3 轮测试仍然不过，就**停止**，在进度文件里写明卡点。
7. **TEST_STATUS.md**：每个 goal 结束时更新（只改 worktree 里的那份）。
8. **真实 LLM 调用的成本上限**：只有标注了 `💰` 的 goal 允许调用真实 LLM，单个 goal 最多处理 5 场会议。
9. **锁**：开工时写 `/Users/oz/website/content-pipeline-staged/.staged-run.lock`（内容是 ISO 时间）；结束或停止时删除。发现锁文件存在且不到 6 小时，说明另一轮正在执行，立即退出；超过 6 小时视为残留锁，覆盖即可。

## 必须停下来的情况（写进进度文件的"待用户决定"一栏后结束本轮）

- 同一个 goal 修了 3 轮测试仍然失败。
- 需要做破坏性操作：删除表或列、删除用户数据、改动非本地环境、force push。
- 需要改 `WHY.md`。
- 碰到下面"预设决定"没有覆盖到的产品决策。
- 全部 goal 完成。

## 预设决定（遇到时直接按此执行，不用停）

| 问题 | 预设 |
|---|---|
| 高风险关系的置信度门槛 | 0.8，写成可配置项 |
| CEO 自有表（`ceo_board_promises` / `ceo_decisions`） | **改成批注层**：只新增关联列和查询，不删表、不删数据 |
| `MN_PERSON_ROSTER` | 代码里让 scope 运行也支持花名册，但**不改默认值**（任何环境都还没开启过，是否开启由用户决定） |
| Stage 3 拆几路 | 按 4 路实现，并留一个合并为 2 路的配置开关 |
| 默认运行模式 | **不切换**。G4.5 只产出评估报告，切换由用户决定 |
| 历史数据回填 | 只写脚本（默认 dry-run），**不对全量数据执行** |

---

## Goals

### Phase 0 · 地基

**G0.0 环境与基线**
- 在 worktree 里安装依赖（`pnpm install`，失败时改用 `npm install`）；从主检出复制 `api/.env`（不提交）；把 `.staged-run.lock` 和 `.env` 加进 `.git/info/exclude`。
- 跑一遍 meeting-notes 单测和全量单测，把基线结果（总数和失败的用例名）记入进度文件。
- 确认本地库能否连接，记录迁移的执行方式。
- 验收：进度文件里有基线记录。

**G0.1 CEO 读取契约**（ADR §1.2「下游」、§5.5）
- 新迁移：最小视图 `v_commitment_ledger`（列包含 `scope_ids uuid[]`，经 `mn_scope_members` 得到；`owner_name`；`status` 暂时映射自 `state`；`workspace_id`）、`v_judgment_reuse`（`domain AS kind`、`scope_ids`）。
- 修复 CEO 中引用不存在列或表的查询：`ceo/rooms/tower/aggregator.ts`、`ceo/rooms/boardroom/service.ts`（≈:176-188、:310-317）、`ceo/rooms/war-room/aggregator.ts`（judgments、silence_signals）、`ceo/pipelines/runHandlers.ts` 的 g2（≈:648）、`ceo/rooms/compass/service.ts:528`（`mn_meetings`）、`ceo/rooms/tower/heatmap-service.ts:59`（`mn_scope_memberships`）。scope 过滤改用 `scope_ids && $1`。
- 修 `ceo/pipelines/scheduler.ts:42` 的去重条件（`axis='g5'` 与实际入队的 `'panorama-aggregate'` 不一致）。
- 验收：每处修复都有单测，断言 SQL 只引用真实存在的列；coord 和 team 不再落到兜底的固定值。

**G0.2 计数器派生化，重跑幂等**（ADR §1.2「幂等」、§3 原则 2）
- `open_questions.times_raised`、`risks.mention_count`、`judgments.reuse_count` 改为"提起过它的不同会议数"：在 metadata 或辅助表里记录会议 ID 集合，计数由集合大小得出。同一场会议重跑，计数不变。
- `consensus_track` 重跑时先删除本会议的旧行再插入，不再重复。
- 覆盖两条写入路径：`axes/projects/openQuestionsComputer.ts`、`riskHeatComputer.ts`、`axes/knowledge/reusableJudgmentsComputer.ts`、`consensusTrackComputer.ts`，以及 `runs/persistClaudeAxes.ts` 中对应的部分。
- 验收：同一场会议连续落库 3 次，所有计数与第 1 次相同。

**G0.3 节点身份稳定**（ADR §5.1）
- 新迁移：决策、承诺、假设、问题、风险、判断、反事实等节点表加 `anchor_turns int[]` 和 `status`（`active` / `retracted`，默认 active）。
- 落库改成"先匹配再写入"：对同一场会议、同一类节点，按 anchor 重叠度和文本相似度匹配旧行，匹配上的沿用 UUID 做 upsert，没匹配上的旧行标为 retracted。保持 `source` 保护规则，人工数据不动。
- 读取路径（`getMeetingAxes`、`composeAnalysis`、CEO 视图）过滤掉 retracted。
- 验收：同一场会议重跑后，决策的 UUID 不变，`based_on_ids` 不会悬空。

**G0.4 历史查询修正**
- `axes/registry.ts` 中的 `loadScopeDecisionHistory` 加上 `meeting_date < 本场日期` 过滤；meeting 级运行时改为取该会议所属的各个 scope，没有 scope 时按 workspace 取。
- library scope 和 scope 为 null 时的合并补上 workspace 过滤（`openQuestionsComputer`、`riskHeatComputer`、`composeAnalysis.ts` ≈:195）。
- 验收：单测覆盖"不引用时间更晚的决策"和"不跨 workspace"。

**G0.5 scope 关联主体 + 花名册覆盖 scope 运行**
- 新迁移：`mn_scopes.entity_id UUID NULL REFERENCES content_entities(id)`。
- `runEngine` 在 scope 运行时也构建 PersonRoster（仍然受 `MN_PERSON_ROSTER` 控制，不改默认值）。
- 验收：单测覆盖；Phase 0 收尾时在进度文件里写一段总结。

### Phase 1 · 关系表与 staged 模式的 L1 部分

**G1.1 `mn_relations`**（ADR §5.2）
- 迁移：建表和索引。仓储模块 `api/src/modules/meeting-notes/relations/relationStore.ts` 提供：upsert（以 `src, dst, rel, meeting_id` 为唯一键）、按来源替换（只替换同 run 来源的 llm 边，human 边保留，rejected 边阻止重新生成）、按端点查询、对端点为 retracted 的边做级联标记。
- 验收：以上规则全部有单测。

**G1.2 `staged` 模式骨架 + Stage 0**
- 在 `types.ts` 的 `RunMode` 里加 `'staged'`；打通 enqueue、router 参数和 `runEngine.execute()` 的分支（`runs/staged/` 目录）。
- Stage 0：发言编号 `[#tN pX]`；`speakingPct` 和时长由代码计算；按议题或时间分段（每段 ≤ 约 2 万字，带重叠）；注入花名册和主体注册表（`P:xx` / `E:xx` 短 ID）；说话人先走 personMatcher。
- 验收：Stage 0 是纯函数，有单测；长转写不会丢内容（所有分段拼起来覆盖全文）。

**G1.3 Stage 1 骨架抽取**
- prompt 模板 `runs/staged/prompts/skeleton.ts`：只抽事实节点和 L1 关系，每条带 `anchorTurns`，人物和主体字段为 `{name, refId}`，没有数量下限和跨会议字段。
- 解析加 schema 校验（沿用项目里已有的校验方式）；长会议按段抽取后由代码合并去重。
- 验收：用 mock LLM 的固定输出做单测，覆盖解析、合并、异常输入。

**G1.4 Stage 1.5 身份解析 + 落库**
- 迁移：让承诺等表的 `person_id` 可以为空，并增加 `raw_name`。
- 解析：先用 refId，再走 personMatcher / EntityResolver；未命中的写入 `mn_unresolved_mentions`，**数据行不丢弃**。
- 节点按 G0.3 的规则 upsert，L1 边写入 `mn_relations`。
- 验收：单测覆盖"未解析人物的承诺仍然落库"和"确认人物后回填"。

**G1.5 Stage 4 校验**
- 引文逐字匹配 anchor 对应的原文；本地 ID 和标签的引用完整性；枚举和数值区间。不合格字段最多重试 1 次，仍不合格的丢弃；写入 `metadata.qualityReport`（引文命中率、关系填充率、丢弃数）。
- 验收：单测覆盖。

**G1.6 💰 A/B 评估脚本**
- `api/src/scripts/eval-staged-vs-oneshot.ts`：选 ≤5 场本地会议（含长会议），用 staged 跑 Stage 0–1.5 + 4；oneshot 的结果**直接读库里已有的**，不重跑。对比截断与丢失情况、引文命中率、关系填充率、调用次数、token 数、耗时，结果写入 `api/docs/staged-eval-<日期>.md`。
- 验收：报告已生成；Phase 1 总结写入进度文件。

### Phase 2 · 跨会议对齐

**G2.1 候选召回**：同一 workspace（必须）+ `meeting_date <` 本场 + 人物或主体重叠 + embedding top-K + 时间窗；召回未完成的承诺、有效决策、未验证假设、未关闭问题、已有判断、待验证反事实。scope 只作加权。单测覆盖。

**G2.2 Stage 2 判定**：prompt 用 `H01` 这样的短标签呈现候选；输出 ADR §4.4 中的 L2 关系，必须引用本场 turn；代码把标签映射回 UUID，按门槛写成 active 或 proposed；**只写边**。单测用 mock LLM。

**G2.3 workspace 串行锁 + 补导入重放**：runQueue 按 workspace 加锁，Stage 2 按会议日期升序执行；导入的会议早于已对齐的最晚日期时，只对候选有交集的后续会议重放 Stage 2，并设上限。单测覆盖。

**G2.4 待确认关系的复核接口**：后端 API 支持列出 proposed 关系、确认、驳回（写入 `created_by='human'`）。前端只做最小可用版本，或者不做、只在进度文件里记录。单测覆盖。

### Phase 3 · L3 视图与传播

**G3.1 派生字段刷新器 + 完整 `v_*` 视图**（ADR §5.3、§5.5）：由边推导承诺、决策、假设、问题、判断的缓存字段；补齐全部视图；CEO 查询切换到视图。

**G3.2 传播**：发出 `relation.changed` 事件后，按 SQL 规则沿边传播（证伪 → `needs_review` → 风险热度），只刷新受影响的数据；标记 scope 和 CEO 为 dirty（复用 `mn_scopes.dirty_at`）。

**G3.3 每日规则任务**：承诺 slipped、问题 chronic、议题 endangered、反事实到期、关系完整性检查；挂到 meeting-notes 的 scheduler 上，默认开启，可以通过环境变量关闭。

**G3.4 跨轴链接**：用 `v_cross_axis_links` 替代 `crossAxisLinkResolver` 的 4 条规则；`mn_cross_axis_links` 作为兼容层保留。

**G3.5 替换占位计算**：`consensus_track`（按议题分别计算）、`beliefDrift`（改用真实的立场或关系数据）、`topic_lineage`（链条补全）；把 `mn_mental_model_hit_stats` 合并到 `mn_model_hitrates`（旧表只标记弃用，**不删**）。Phase 3 总结写入进度文件。

### Phase 4 · 解读层、渲染与 CEO 的 L4

**G4.1 Stage 3 四路并行**：people / knowledge / tension / meta 各一次调用，共享转写前缀和骨架，绑定专家人设和装饰器；产出挂到骨架 ID 上（affects / supports / abstracted_from / contested_by）；保留合并为 2 路的开关。单测用 mock LLM。

**G4.2 Stage 5 渲染**：`analysis`、metrics、`sourceEntry` 和 wiki 主体页由模板生成（文件名按 entity_id）；tldr、SCQA 和决议叙述用 1 次小调用。保持与现有 View A 的 schema 兼容。

**G4.3 CEO 的 L4 改造**：CEO 各命名生成项的上下文改为读 L3 视图；`relation.changed` 标记对应房间为 dirty；`ceo_board_promises.source_decision_id` 和 `ceo_decisions.linked_mn_decision_id` 写入真实的 mn ID（批注层，不删表）。

**G4.4 回填脚本**：`api/src/scripts/backfill-staged.ts`，默认 dry-run，支持分批和限流，输出成本预估。**不对全量数据执行**。

**G4.5 💰 最终评估**：用 ≤5 场会议跑完整 staged 流水线，与 oneshot 已有结果对比，写入 `api/docs/staged-eval-final-<日期>.md`，附上"是否切换默认模式"的建议。然后停下，等用户决定。
