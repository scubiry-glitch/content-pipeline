# ADR-005 执行进度

> 计划：[005-execution-plan.md](./005-execution-plan.md)
> 每完成一个 goal，就把它的状态改为 ✅，并填上提交号和备注；停下来时在"待用户决定"一栏写明原因。

## 当前状态

- 下一个 goal：**G4.2**
- 最近一轮：2026-12-06T23:26Z 开始

## 待用户决定

（暂无）

## Goal 状态

| Goal | 状态 | 提交 | 备注 |
|---|---|---|---|
| G0.0 环境与基线 | ✅ | `dc3c9a60` | pnpm 依赖就绪；基线见下；本地库可连 |
| G0.1 CEO 读取契约 | ✅ | `8a3ec8d9` | migration 037（`v_mn_meeting`/`v_commitment_ledger`/`v_judgment_reuse` + `mn_try_timestamptz`）已上库验证；tower/boardroom/war-room/heatmap/compass/g2/g4 改读视图；g5 去重修好。war-room 的 build 计数**新增 mn_tensions（显性分歧）**，因为 judgments.domain 几乎没有 build/disagreement 标签——请用户留意此口径。coord 棱镜在本地库仍为 1：所有承诺都有 person_id，G1.4 引入 raw_name 后才会出现“无主”。 |
| G0.2 计数器派生化 | ✅ | `5713681b` | `axes/_counters.ts`：会议集合存 metadata（`raised_meeting_ids` / `mentioned_meeting_ids`），judgments 用 `linked_meeting_ids`；历史行首次触碰时把旧计数冻结为下限（`*_legacy_count`），不让已有数字变小。persistClaudeAxes 路径计数一律写 1，LLM 自报值进 `metadata.llmClaimed`。consensus_track 先删本会议旧行。本地库事务内实跑 3 次（ROLLBACK），计数均为 1。 |
| G0.3 节点身份稳定 | ✅ | `19017221` | migration 038（7 张节点表加 `anchor_turns`/`node_status`/`retracted_at`；**列名用 `node_status` 而不是 ADR 的 `status`**，因为 `mn_open_questions.status` 已被占用）；`runs/nodeIdentity.ts`（bigram 相似度 + anchor 重叠匹配、INSERT→按 id upsert 改写、`NodeIdentityWriter`，迁移缺失时退回先删后插）；persistClaudeAxes 7 类节点改为先匹配再写入；getMeetingAxes / composeAnalysis / v_commitment_ledger / v_judgment_reuse 过滤 retracted。本地库事务内实跑：决策 UUID 不变、缺席决策被 retracted、反事实→决策外键保留。**未覆盖**：multi-axis 各 computer（仍为 replaceExisting 先删后插，留给 staged 模式取代）；router 里其它直接查节点表的列表接口尚未过滤 retracted（G3.1 切视图时统一处理）。 |
| G0.4 历史查询修正 | ✅ | `20e30473` | `loadScopeDecisionHistory` 导出并重写：本场日期/workspace 取自 `v_mn_meeting`，`meeting_date <` 本场，meeting 级运行取所属 scope（无 scope 按 workspace），只看 active，取最近 20 条升序编号；runAxisAll 不再要求 scopeId。openQuestions / riskHeat / reusableJudgments 的合并查找补 workspace 过滤（并只合并 active），composeAnalysis 的 risks 兜底补 workspace 过滤。本地库验证 3 场会议：历史各 20 条，0 条晚于本场或跨 workspace。 |
| G0.5 scope 关联主体 + 花名册 | ✅ | `f3e52795` | migration 039（`mn_scopes.entity_id` 可空外键，ON DELETE SET NULL，不回填）已上库；runEngine 花名册改为按会议懒构建并缓存（scope 运行展开到每场会议时也有），跑完逐场 flush；`MN_PERSON_ROSTER` 默认值未改。 |
| G1.1 mn_relations | ✅ | `84a93857` | migration 040 已上库（唯一键用 `COALESCE(meeting_id, 全零 UUID)` 表达式索引，meeting_id 为 NULL 也唯一）；`relations/relationStore.ts`：RELATION_CATALOG（层 + L2 风险等级）、upsert（human/rejected 不覆盖）、按来源替换（来源 = prompt_version 的 stage 前缀）、按端点查询、级联撤回（human 边保留）；NodeIdentityWriter 撤回节点时级联撤回边。本地库事务内验证全部规则。 |
| G1.2 staged 骨架 + Stage 0 | ✅ | `8b182ef7` | `types.ts` 新增 `RUN_MODES` / `parseRunMode`（含 `staged`），runEngine（enqueue / 重启恢复 / resume）、router、ingest 统一用它；execute 新增 staged 分支 → `runs/staged/stagedRunner.ts`。`runs/staged/stage0.ts` 纯函数：复用 transcriptParser 切发言、`[#tN pK]` 编号、按时长/字数算 speakingPct、按发言打包分段（≤2 万字、重叠 2 turn、超长发言切开）、P:xx / E:xx 注册表（只收本场出现过的）、说话人走 roster.match。PersonRoster 加 `listMembers()` / `attendees()`。本地库两场 7 万字会议实跑：4 段、每段 ≤19992 字、turn 全覆盖、约 180ms。**未做**：前端模式选择器没有加 staged（router 的 modes 默认列表未改，API 可传 `mode=staged`）；parser 会把『录音主题 / 录音时间 / 智能纪要』等头部行识别成说话人（既有行为，speakingPct 为 0）。 |
| G1.3 Stage 1 骨架抽取 | ✅ | `d91a9c7a` | `runs/staged/prompts/skeleton.ts`（`stage1@v1`：只抽 6 类事实节点 + 7 种 L1 关系，必填 anchorTurns，人物/主体统一 {name, refId}，无数量下限、无跨会议字段）；`runs/staged/stage1.ts`：`parseSkeleton`（safeJsonParse + 逐条规整 + zod，坏条目丢弃记 issue，未知 refId 置空记 issue，非 L1 关系丢弃）、`mergeSkeletons`（anchor 重叠且相似度≥0.3 或相似度≥0.85 合并，重编 D01/C01…，关系重映射、悬空关系计数丢弃）、`runStage1`（每段 1 次调用，失败/抛错重试 1 次 temperature 0.3，默认并发 2）。**未接入** stagedRunner 落库——落库在 G1.4 与身份解析一起做。 |
| G1.4 Stage 1.5 身份解析 + 落库 | ✅ | `16b8342d` | 迁移 041（本地库已执行两次验证幂等）：`mn_commitments.person_id` 可空 + `raw_name`，`mn_decisions.proposer_raw_name`、`mn_open_questions.owner_raw_name`；5 张节点表 source CHECK 增加 `'staged'`（staged 产出与 llm_extracted / claude_cli 平行，重跑互不覆盖）。`runs/staged/stage15.ts`：`resolveIdentities`（人物 refId → 花名册 resolve → 注册表名字/别名；主体 refId → 注册表名字/别名）、`persistStagedSkeleton`（5 类节点走 NodeIdentityWriter，新增 `assignId` 选项让新节点带确定 uuid 以便写边；underpins 边同时回写 `underpins_decision_ids`；L1 边走 `replaceRelationsForSource`，about 边终点类型 `content.entity`；未解析人名由花名册 flush，无花名册时直写 `mn_unresolved_mentions`）、`backfillResolvedPerson`。复核 `bindUnresolvedMention` 绑定后自动回填（全局别名 → 同工作区；仅本场 → 本场）。stagedRunner 已串上 Stage 1 → 1.5，统计写 `metadata.staged.stage1/stage15`；全部分段失败时 run 失败。本地库 BEGIN/ROLLBACK 实测：无主承诺落库、重跑 id 稳定、2 条 L1 边、回填成功、`v_commitment_ledger` 可读到。**注意**：claims 没有对应表，暂不落库（只计 `claimsSkipped`）；主体未命中的只保留名字，没有走 EntityResolver 新建主体（避免造噪声实体）。 |
| G1.5 Stage 4 校验 | ✅ | `aa890dd8` | `runs/staged/stage4.ts`（`stage4@v1`）：引文按 anchor turn 原文逐字匹配（忽略空白/标点/全半角，可跨相邻 anchor）；anchor 越界剔除；关系端点存在 + 方向符合 L1 目录（about 终点须为注册表主体）；refId 不在注册表置空；枚举非法丢节点，confidence 越界 / 非法日期置空。不合格的 quote / anchorTurns **一次调用**批量修复，仍不合格的 quote 置空、节点或关系丢弃（连带边）。报告写 `mn_runs.metadata.qualityReport`（顶层），摘要写 `staged.stage4`；`MN_STAGED_STAGE4_RETRY=0` 关闭修复调用。**顺序说明**：ADR 中 Stage 4 在 Stage 3 之后；Phase 1 先放在 Stage 1 → 1.5 之间，保证落库节点都有有效证据，Stage 3 接入后复用同一套校验。 |
| G1.6 💰 A/B 评估 | ✅ | `948436f3` | `api/src/scripts/eval-staged-vs-oneshot.ts`（≤5 场，`--list` 不调 LLM）+ `runs/staged/evalReport.ts`（纯函数，有单测）。报告 `api/docs/staged-eval-2026-12-07.md`：5 场（6.7k–50k 字），模型 glm-5.3-flash。staged 0 截断、覆盖 100%、36 条 L1 关系（oneshot 0）、耗时 302s vs 4950s；全文引文命中 73.1% vs 74.1%；token 输入 344k vs 124k、输出 36k vs 75k。**发现两个问题（已写进报告，作为后续修正项，未在本 goal 修）**：①Stage 4 修复调用在 33–38 条待修时输出不可解析（maxTokens=3000 可能截断），导致整批丢弃；②说话人标注少的转写 turn 过长（6.7k 字只有 7 个 turn），模型给出的 anchor 越界，修复提示词膨胀。eval 运行在本地库留下 6 条 `metadata.eval='G1.6'` 的 mn_runs 和 source='staged' 的节点。 |
| G2.1 候选召回 | ✅ | `b525bf2a` | `runs/staged/stage2Recall.ts`：`buildRecallAnchor`（骨架人物 / 未解析原名 / 注册表主体及别名 / 会议 scope / 节点文本）→ `loadRecallPool`（每类一条 SQL：workspace 必须、`meeting_date <` 本场、时间窗默认 180 天、排除本场、active、未关闭条件；每类池 ≤200，按日期倒序）→ `selectCandidates`（人物 / 主体（about 边或文本提及）/ 文本 bigram ≥0.4 / embedding ≥0.75 至少命中一项；scope +0.2 只加权；近期加分；同类文本相似 ≥0.9 视为重复；每类 8 条、总 40 条；H01… 标签按类别 + 时间升序）。参数走 `MN_STAGED_RECALL_*`。本地库 3 场会议实测：0 条晚于本场，单类查询 <100ms。**注意**：本地库 decisions / judgments 的 embedding 全为空，语义信号目前只有文本相似度；大 workspace 里池上限 200 会截掉时间窗内较早的节点。尚未接入 stagedRunner（G2.2 接入）。 |
| G2.2 Stage 2 判定 | ✅ | `d39b1fa3` | `runs/staged/prompts/align.ts`（`stage2@v1`，14 种 L2 关系 + src/dst 约束，`M` = 本场会议，类型 `mn.meeting`）+ `runs/staged/stage2.ts`：证据 turn = 骨架 anchor 优先 + 与候选文本 bigram 覆盖 ≥50% 的 turn，预算 1.5 万字；`parseAlignment` 校验关系类型 / src·dst 类别（same_as 要求同类）/ 本场 anchor / 引文逐字（不符置空）/ 置信度夹取 / 去重，标签映射回 UUID；**高风险门槛 0.8（预设），中风险（resolves / validates / invalidates / same_as）门槛 0.6**——中风险门槛预设未覆盖，按 ADR "中" 取 0.6 并做成 `MN_STAGED_L2_MID_THRESHOLD` 可调，请用户留意；低风险直接 active。写入走 `replaceRelationsForSource(layer=L2)`，只写边。stagedRunner 在 Stage 1.5 后接 Stage 2（`MN_STAGED_STAGE2=0` 关闭，出错不让 run 失败），统计写 `metadata.staged.stage2`。本地库事务内验证（ROLLBACK、fake LLM）：22 个候选、completes 0.7 → proposed、重跑幂等、目标承诺 state 不变。**暂未做**：G2.3 的 workspace 串行锁（目前 Stage 2 跟随 run 并发执行）。 |
| G2.3 串行锁 + 重放 | ✅ | `1effe8c1` | `runs/workspaceLock.ts`：进程内按 key 串行的优先级锁（等待者按会议日期升序获得锁，同优先级先来先得）。**只锁 Stage 2**，没有给 RunQueue 整体加锁——否则 Stage 0/1/4 也会被串行化，与 ADR §7.2"Stage 0/1/3/4/5 完全并行"不符。stagedRunner 的 Stage 2（召回 + 判定 + 重放）在 `stage2WorkspaceLock` 内执行，key = workspace，priority = meeting_date。`runs/staged/stage2Replay.ts`：`findReplayTargets`（同 workspace、日期晚于本场、已对齐过 = 有 staged stage2 记录或 stage2 L2 边、人物 / 原名 / about 主体有交集，升序，上限 `MN_STAGED_REPLAY_MAX` 默认 5，0 关闭）、`loadPersistedSkeleton`（从 source='staged' 的 active 节点重建骨架与 id 映射）、`replayStage2ForMeeting`（只重放 Stage 2，不级联）。新增 `stagedInput.ts`（runner 与重放共用的 Stage 0 准备）。本地库事务内验证（ROLLBACK、fake LLM）通过。**局限**：锁只在单进程内有效，多 worker 部署需换 DB advisory lock；"已对齐"的判定依赖 mn_runs.metadata.staged.stage2，G2.2 之前的 staged 运行不计入。 |
| G2.4 复核接口 | ✅ | `e52a9e15` | `review/relationReviewService.ts` + 路由 `GET /relations/review`（默认 proposed；`status=proposed\|active\|rejected\|all`、`rel`、`meetingId`、`limit`；按当前 workspace 过滤，api-key 视图不过滤；两端节点文本按类型批量取）、`POST /relations/:id/confirm`（→ active）、`POST /relations/:id/reject`（→ rejected，body `{reason}`）。确认 / 驳回都写 `created_by='human'`，复核信息记 `attrs.review`（action / by / at / reason / 原 status 与 created_by）。错误码复用 reviewError（404 / 422 / 409）。本地库事务内验证：确认 / 驳回后重跑 Stage 2，两条 human 边都被跳过。**前端未做**（计划允许）：复核工作台需要新增"待确认关系"标签页，调用上述 3 个接口即可。`relation.changed` 事件在 G3.2 接入。 |
| G3.1 派生刷新 + 视图 | ✅ | `72423c91` | 迁移 042（本地库执行两次验证幂等）：承诺 state CHECK 增加 `cancelled`；mn_relations 加两个 active 部分索引；补齐 §5.5 全部 9 个视图（`v_commitment_ledger` 追加 `raw_name`/`unowned`，owner_name 回落 raw_name，status 含 cancelled，last_evidence_meeting_id 取最近一条 L2 边；新增 `v_decision_lineage`（needs_review：依赖假设被证伪 / 依赖决策被推翻 / L3 needs_review 边）、`v_assumption_status`、`v_question_ledger`、`v_risk_heat`、`v_person_reliability`（守约率 = done/(done+slipped)；假设命中率按本人提出决策所依赖的假设；反事实准确率 = 否掉的路径事后 invalid 的比例）、`v_entity_dossier`（按 about 边聚合）、`v_cross_axis_links`（按端点所属轴过滤跨轴 active 边））。`l3/derivedRefresher.ts`：`DERIVED_RULES` 每类节点一条 SQL（承诺 progresses/completes/cancels、决策 supersedes/based_on、假设 confirms/falsifies、问题 re_raises/resolves、风险 same_as、判断 reuses），`refreshDerived` 只刷新给定节点；`affectedNodesFromRelations`（给 G3.2 用）；`refreshWorkspace`（手动/回填）。**兼容口径**：staged 行没有边时回到基线；其他来源只有存在边时才改写；计数并入 G0.2 的会议集合并保留 legacy 下限；风险热度沿用 riskHeatComputer 口径（提及数 × 严重度 1–4 × 已行动 0.4），顺带把 Stage 1.5 的初始热度从 0–1 改成同一口径。CEO：tower（列表/卡点/节奏/待提/会后判断）、people-agents、recommendation、prompts、g4 runHandlers 全部改读 `v_commitment_ledger` / `v_judgment_reuse`，反事实查询过滤 retracted；契约测试锁定 ceo/** 不再 `FROM mn_commitments|mn_judgments`。**顺带修了两个既有 bug**：tower 承诺列表 `assets.id(varchar) = meeting_id(uuid)` 报错导致恒为空（现在本地库返回 100 条）；`loadPromptCtx` 无 scope 时查不存在的 `assets.asset_type` 直接抛错（改读 `v_mn_meeting`）。router：`/scopes/:id/{decisions,assumptions,open-questions,risks,judgments,commitments,provenance}` 过滤 retracted。本地库 BEGIN/ROLLBACK 实测：7 类边推导全部正确、重复刷新幂等、`refreshWorkspace` 146 个节点 6ms。**未做**：router 其余约 30 处节点表查询（today/stats、grep、people/*、cross-axis-clues 等）仍未过滤 retracted——cross-axis-clues 留给 G3.4 用 `v_cross_axis_links` 替换时一并处理；`/people/:id/commitments` 查询了不存在的 `mn_commitments.scope_id`（既有 bug，未修）。实体节点类型代码里用 `content.entity`（ADR 写的是 `ce.entity`），视图两者都认。 |
| G3.2 传播 | ✅ | `b0ce6350` | `l3/propagation.ts`：事件 `mn.relation.changed`（载荷 workspaceId / relationIds / meetingIds / cause），`registerRelationPropagation` 在 MeetingNotesEngine 构造时注册（每个 eventBus 一次，同 workspace 进程内串行，`MN_L3_PROPAGATION=0` 关闭）。传播：加载变化的边（含 rejected / retracted）→ 两端 `refreshDerived` → 决策 `needs_review` 写成 **L3 规则边**（created_by='rule'，src = 原因节点：被证伪的假设 / 被推翻或待复核的依赖决策，attrs.reason / depth）：第 1 层 = 边上的决策 + 变化假设 underpins 的决策，逐层沿 based_on 找下游，上限 `MN_L3_PROPAGATE_MAX_DEPTH`（默认 3）；原因消失的旧规则边标 retracted → 有 threatens / inverse_of 边指向这些决策或变化假设的风险重算热度（目标决策 needs_review 或假设被证伪时 × `MN_L3_REVIEW_HEAT_BOOST`，默认 1.5，`metadata.review_boost`）→ 边所在会议 + 节点所属会议 / scope 标记 `mn_scopes.dirty_at`（reason `relation.changed:<cause>`），完成后发 `mn.scope.dirty`（CEO 房间级 dirty 留给 G4.3 订阅）。接入点：stagedRunner 结束时发（本场 + 被重放的会议，cause = stage2 / stage15）；复核 confirm / reject 传 eventBus 后发（路由已接）。**顺带修了 G3.1 的一个缺口**：非 staged 行的派生规则只在有 active 边时改写，边被驳回 / 撤回后状态回不去（真实库验证时发现）；现在曾有相关边、但都已 rejected / retracted 的行也回到基线（承诺 → on_track、决策 → 当前有效、假设 → unverified、问题 → open/assigned）——代价是 oneshot 原先自带的状态不会恢复（例如 LLM 当初标的 confirmed 会变成 unverified），请用户留意。本地库 BEGIN/ROLLBACK 实测：证伪 → 2 层 needs_review（v_decision_lineage 两条都为 true）、风险热度 3.00 → 4.50、4 个 scope dirty、7ms；重复传播幂等；驳回证伪边后假设回到 unverified、2 条规则边 retracted、热度回 3.00；supersedes / completes / resolves 驳回后决策 / 承诺 / 问题也都回到基线。**未做**：风险加权系数 1.5 是自定的（预设未覆盖，可调）；needs_review 只沿 based_on 传递，没有沿 implements 把承诺标为待复核；无 scope 的会议没有 workspace 级 dirty 存储；`person.bound` / `entity.merged` 事件（§7.3）未接。 |
| G3.3 每日规则 | ✅ | `366bc1e9` | `l3/dailyRules.ts`（`runDailyRules`）挂到 meeting-notes scheduler（`startMeetingNotesScheduler`，默认开启，`MN_L3_DAILY_RULES=0` 关闭，cron `MN_L3_DAILY_CRON` 默认每天 03:30；`runDailyRulesNow()` 手动触发）。**标记类规则写 L3 规则边，src = dst = 节点本身**（meeting_id 为空 → 每个节点一条，幂等；attrs 没变不更新，不产生事件；不再满足的标 retracted；human / rejected 不动）：`slipped`（承诺过期、未完成，之后 ≥ `MN_L3_SLIPPED_MIN_MEETINGS`=2 场相关会议都没有 progresses/completes/cancels 边；相关会议 = 同 scope，无 scope 时同 workspace；**`MN_L3_SLIPPED_ALIGNED_ONLY` 默认 1，只数跑过 Stage 2 的会议**——没对齐过的会议无从判断“没提到”）、`chronic`（times_raised ≥ `MN_L3_CHRONIC_MIN`=3 且未解决，不看是否有负责人）、`review_due`（新增 L3 关系类型：反事实复查日期已到且之后没有 validates/invalidates 边）。`endangered`：mn_topic_lineage 超过 30 天没提 → endangered，超过 90 天 → dead（只降级，天数可配），所在 scope 标 dirty。完整性检查：端点不存在或节点已 retracted 的边，非 human 的 retracted（attrs.integrity），human 的只报告。有变化的边按 workspace 发 relation.changed（cause `rule.daily`）→ G3.2 传播；DERIVED_RULES 增加：active slipped → 承诺 state=slipped、active chronic → 问题 status=chronic（resolved 优先），标记撤回后（staged 或曾有边）回到 on_track / open|assigned。**顺带修了 G3.1 的计数缺口**：还没有会议集合的历史问题 / 风险被派生规则首次刷新时，times_raised / mention_count 会掉到 1（chronic 会来回翻）；现在首次刷新把旧计数冻结为 `*_legacy_count`。本地库 BEGIN/ROLLBACK 实测（now=2026-12-07）：chronic 标记 87、review_due 187、slipped 0（只数已对齐会议；改为数全部会议是 99）、完整性 0 条悬空、821 个议题降为 dead（本地数据最近一次提及在 2026-07，按规则全部超过 90 天）；传播后 slipped 承诺 1 → 100、chronic 问题 105 → 147、标记与状态 0 不一致；再跑一次 0 变化；全量规则约 1.4s。**未做 / 需留意**：议题 endangered 只改 mn_topic_lineage.health_state，没有写成边（议题不是图节点）；“统计关联”（§4.4 L3 correlates_with）未做；每日报告只打日志，没有落表。 |
| G3.4 跨轴链接 | ✅ | `12000aba` | `CrossAxisLinkResolver`：`recomputeForScope` 默认**不再跑 PR4 的 4 条旧规则**（同会议笛卡尔积，本地库 1.5 万行里 `decision_yields_judgment` 占 1.37 万；`MN_CROSSLINK_LEGACY_RULES=1` 可恢复），改为把 `v_cross_axis_links` 同步进 `mn_cross_axis_links`（兼容层，给按 scope 读表的 renderMultiDim）：同步行 `metadata.source='v_cross_axis_links'`，count = 边数、score = 平均置信度 × 100；视图里消失的同步行**清零（count = 0, metadata.stale）不删除**；scope 运行按成员会议过滤、meeting 运行按 meeting_ids 过滤。`listBySource`（`getCrossAxisLinks`）直接读视图的出边 + 入边（新增 `direction`），再并上兼容表里的旧规则行（排除同步行和清零行）。**顺带修了**：旧 upsert 的 `count = count + EXCLUDED.count`（每次重算都累加）改为取新值；renderMultiDim 读兼容表时跳过清零行；`/meetings/:id/cross-axis-clues` 与 `/cross-axis-clues` 的 12 处节点表查询过滤 retracted（G3.1 遗留）。本地库 BEGIN/ROLLBACK 实测：library 同步 7 条（5ms），重跑 0 新增、7 更新；meeting / project 范围各 2 条；listBySource 出 / 入边都能取到，旧 bias 行仍可读；撤回一条边后对应同步行清零。**需留意**：旧规则默认关闭后，oneshot 模式新会议不再产生 bias / decision_yields_judgment 这类跨轴行（旧行保留可读）；staged 模式要到 G4.1（Stage 3 产出 affects / supports / abstracted_from / contested_by 边）后，知识轴 / meta 轴的跨轴链接才会多起来。cross-axis-clues 的 3 条线索仍是原 SQL（只加了过滤），没有改成读视图。 |
| G3.5 替换占位计算 | ✅ | `41d443ec` | 纯函数集中在 `l3/knowledgeDerivations.ts`。**consensus_track** 按议题分别计算：议题 = 本场提起过的 active 问题（含 G0.2 会议集合）+ 本场决策 + 本场张力（相似度 ≥0.85 合并）；分数 = 0.5 基线，有对应决策（议题本身 / resolves 边 / 文本相近）+0.3（决策带 contested_by 边只 +0.1），命中张力 − 最大强度×0.5 − 每多一条 0.05，议题上的异常沉默每人 −0.05（上限 −0.15），夹在 0–1；`divergence_persons` = 张力参与人，`dominant_view` = 对应决策标题，`evidence_refs` 记录依据。**topic_lineage** 链条补全：birth / mention（metadata.raised_meeting_ids + first/last_raised + re_raises 边）/ decision（resolves 边，带 decision_id）/ death（已解决时）；日期改取 `v_mn_meeting.meeting_date`（不再读 assets.created_at）；mention_count = 链条中的不同会议数（不低于 times_raised）；只读 active 问题。**beliefDrift** 改用真实数据：本人提出的决策 + 本人判断（active），按 L2 边 / about 主体 / 判断 domain 聚成话题；首点 +1，reaffirms / based_on / reuses / confirms 等同向，supersedes / invalidates / falsifies / cancels 翻转，无边沿用前值（置信度 0.4，note `[no-relation]`）；同场本人参与张力 → 强度 ×(1−强度/2)；少于 2 个点不产出；**别人推翻本人决策不算本人立场变化**。**命中率合并**：迁移 043（本地库执行两次验证幂等）给 `mn_mental_model_hit_stats` 加 DEPRECATED 注释（不删表、不删数据），旧 550 行一次性拷贝到 `mn_model_hitrates(window_label='all')`（ON CONFLICT DO NOTHING，`metadata.merged_from`）；`MentalModelHitRate` 改写新表（flag / trend_30d / hits_30d 进 metadata），`listForScope` 从新表读出旧形状；wiki 命中率表只展示 6m（避免 all 行重复）。本地库 BEGIN/ROLLBACK 实测：张力最多的会议 18 个议题 9 种分数（旧实现全部相同），重跑仍 18 行；某 scope 200 个议题链条正常（本地库几乎没有 re_raises / resolves 边，平均链长 1.05）；beliefDrift 某 scope 80 → 2 条序列；hit_stats 行数不变。**行为变化 / 需留意**：①beliefDrift 重算会**删除本 scope 下没再产出的旧序列**（派生缓存，旧值是占位值；本地库实测一个 scope 从 80 条变 2 条），router 的“自认矛盾”线索会随之变少；②consensus 张力匹配门槛 0.3、决策 0.35、沉默 0.3、各项加减分系数都是自定的（预设未覆盖），集中在 `knowledgeDerivations.ts` 顶部常量；③topic_lineage 的 library 维度仍不按 workspace 过滤（ComputeArgs 没有 workspaceId，沿用旧行为）。**未做**：ADR §6 Phase 3 列表里的“沉默基线”（silence 的历史基线）不在本计划 G3.5 范围内，未做；consensus 没有改成读 Stage 3 的 tension 产出（G4.1 之后 contested_by 边才会出现）。 |
| G4.1 Stage 3 并行 | ✅ | `d7c885d6` | 迁移 044（本地库执行两次验证幂等）：16 张解读层表（判断 / 反事实 / 偏误 / 心智模型 / 证据等级 / 张力 / 张力时刻 / 共识项与立场 / focus_map / 发言质量 / 沉默 / 角色轨迹 / 决策质量 / 必要性 / 情绪曲线）source CHECK 增加 `staged`，只重建约束。`runs/staged/prompts/interpret.ts`（`stage3@v1`）：四路 people / knowledge / tension / meta；**system 对所有分路相同，user = 共享前缀（转写 + 注册表 + 骨架编号 D01…）+ 本路任务**，专家人设（`personaByAxis`，沿用 ROLE_TO_AXES 扩散）和装饰器（`DECORATOR_FRAGMENTS`，改为 export）只放在本路任务里，前缀逐字相同以便 provider 前缀缓存；`MN_STAGED_STAGE3_BRANCHES=2` 合并为 people+meta / knowledge+tension 两路（预设开关，默认 4 路）；转写默认全文，超过 `DEFAULT_STAGE3_MAX_CHARS`=8 万字时保留骨架 anchor ±1 turn 全文、其余截到 60 字（记 `transcriptTruncated`）。`runs/staged/stage3.ts`：`parseStage3Output`（只解析本路字段；无有效 anchor 的条目丢弃、引文按 Stage 4 的 `quoteMatches` 逐字校验不符置空、枚举 / 区间规整、emotionCurve 越界 turn 丢弃）→ `buildStage3Relations`（judgment -abstracted_from-> 决策、mental_model -supports-> 决策 / 判断、bias -affects-> 决策 / 假设、counterfactual -rejected_at-> 决策、决策 -contested_by-> tension；终点不存在或类型不符的丢弃）→ `persistStage3`（source=staged：判断 / 反事实走 NodeIdentityWriter；偏误 / 心智模型 / 张力用**稳定 uuid**（会议 + 类别 + 文本 + 首个 anchor），重跑边 id 不变；每场一行 / 每人一行的表 upsert，`ON CONFLICT … WHERE source NOT IN (human_edit, manual_import)` 不覆盖人工数据；facts 写 `content_facts`（context.source=staged，主体 refId 解析为 subjectEntityId）；人物表需要 person_id，未解析的人跳过计 `skippedNoPerson`）。每路调用失败 / 不可解析时重试 1 次（temperature 0.2→0.4）；**某一路失败时其它路照常落库，失败路的表不清理；产出边的分路（knowledge / tension）有失败时边只 upsert、不按来源替换**（避免误撤回旧边）。stagedRunner：Stage 3 与 Stage 2 用 `Promise.all` 并行（都只依赖 Stage 1.5，§7.1），`MN_STAGED_STAGE3=0` 关闭，出错不让 run 失败，统计写 `metadata.staged.stage3`；relation.changed 的 cause 在 Stage 2 关闭且 Stage 3 写了边时为 `stage3`。runEngine 把 `strategySpec` 和 `expertPersonaByAxis` 传给 staged（之前 staged 没有读专家配置）。本地库 BEGIN/ROLLBACK 实测（会议 92b39c2e，17 个 staged 决策，fake LLM）：6 条 stage3 边全部 active，`v_cross_axis_links` 能读到 affects / rejected_at / abstracted_from / contested_by；重跑后边 id 相同、各表行数不变；0 条 SQL 错误；单次落库约 10ms。**行为变化 / 需留意**：①每场一行的表（mn_decision_quality / mn_meeting_necessity / mn_affect_curve / mn_evidence_grades 未写）与每人一行的表（发言质量 / focus_map）**最后一次运行覆盖**：staged 跑过之后 oneshot / claude-cli 的同场行会被改成 source=staged（反之亦然），实测某场 decision_quality 从 claude_cli 变为 staged；人工行不覆盖。②facts 写入 `content_facts` 后，与 claude-cli 模式的 facts 可能并存（不同 source），wiki / zep 同步会读到。③情绪曲线没有时间戳时 `t_sec` 用 turn 序号（并附 `turn` 字段）。④Stage 3 输出 newCognition / crossView 目前**不落库**（没有对应表），只在 Stage3Result 里，留给 G4.2 Stage 5 渲染 analysis 用。**未做**：Stage 3 没有修复调用（Stage 4 的修复只针对骨架；不合格的 Stage 3 条目直接丢弃 / 置空，计入 stats.droppedItems / quotes）；证据等级分布（mn_evidence_grades）未由 Stage 3 产出（ADR 表里 knowledge 分路不含它，骨架假设已有 evidenceGrade，留给 G4.2 由代码统计）。**发现的既有问题（未修）**：迁移 042 的 `v_cross_axis_links` 把 `mn.tension` 归到 `meta` 轴，而 ADR §4.3 中 tension 是独立的轴，contested_by 因此显示为 projects→meta。 |
| G4.2 Stage 5 渲染 | ⬜ | | |
| G4.3 CEO L4 改造 | ⬜ | | |
| G4.4 回填脚本 | ⬜ | | |
| G4.5 💰 最终评估 | ⬜ | | |

## 基线（G0.0 填写）

记录于 2026-12-06（UTC），HEAD = `45edb615`。

- 依赖：仓库根 `pnpm install --frozen-lockfile`（workspace 安装，vitest 在根 `node_modules/.bin`）。
- `cd api && npx vitest run tests/unit/meeting-notes`：**37 文件 / 256 用例全部通过**。
- `cd api && npx vitest run`（全量）：**708 用例，696 通过，12 失败；74 文件中 4 个失败**。基线失败（不算回归）：
  - `tests/unit/health.test.ts`：套件加载失败（`./pool` 不存在）。
  - `tests/unit/deep-analysis-meeting-routing.test.ts` › internal_ops meeting → skip=true（1）。
  - `tests/unit/multi-language-support.test.ts`：检测源语言、翻译标题摘要、自动翻译抓取文章、标记翻译质量（4）。
  - `src/routes/public-api.test.ts`：RSS 列表、RSS 搜索、热点话题、质量评分、MSI、推荐内容（6，DB 角色 `scubiry` 不存在 → 500）、CORS（1，404）。
- 本地库：`api/.env` 指向 `127.0.0.1:5432/author`（Postgres.app 19），**可连接**，含真实数据（137 条会议 asset、496 条承诺）；migration 036 已上库。
- 迁移执行方式：SQL 文件放 `api/src/modules/meeting-notes/migrations/NNN-*.sql` 并加入 `api/src/db/ensureMeetingNotesSchema.ts` 的 `FILES`；本地验证用 `node api/.staged-sql.mjs <file.sql>`（或 `-e "SQL"`），该脚本读 `api/.env`，未纳入版本库（已加入 `info/exclude`）。没有 psql。
- `api/.env` 从主检出复制（`.gitignore` 已忽略）；`.staged-run.lock`、`api/.staged-sql.mjs` 在 `info/exclude`。

## 阶段总结

### Phase 0 · 地基（G0.0–G0.5，2026-12-06 完成）

- **迁移 037–039 已在本地库执行（各执行两次验证幂等）**：037 最小 L3 视图（`v_mn_meeting` / `v_commitment_ledger` / `v_judgment_reuse` + `mn_try_timestamptz`）；038 节点表 `anchor_turns` / `node_status` / `retracted_at`；039 `mn_scopes.entity_id`。
- **CEO**：tower / boardroom / war-room / heatmap / compass / g2 / g4 改读视图，g5 去重修好。本地库实测 team 棱镜 0.561（原恒为 0.72），boardroom 有 scope 时 mn 承诺 50 条（原恒为 0）。coord 棱镜仍为 1，要等 G1.4 让承诺允许无主（raw_name）。
- **幂等**：计数改为"不同会议数"（会议集合存 metadata，历史行冻结旧计数为下限）；consensus_track 不再重复；persistClaudeAxes 7 类节点先匹配再写入，UUID 稳定，缺席节点软删除。
- **历史查询**：不再引用时间更晚的决策，不跨 workspace；meeting 级运行也能拿到历史决策。
- **测试**：meeting-notes 256 → 289，全量 708 → 751，失败数保持基线 12 个。
- **需要用户留意的口径**：①节点软删除列名为 `node_status`（ADR 写的是 `status`，与 `mn_open_questions.status` 冲突）；②war-room 的建设性冲突计数加入了 `mn_tensions`；③multi-axis 各 computer 仍是先删后插，router 中其它直接查节点表的接口未过滤 retracted（计划在 staged 模式 / G3.1 切视图时处理）。

### Phase 1 · 关系表与 staged L1（G1.1–G1.6，2026-12-07 完成）

- **迁移 040–041 已在本地库执行**：040 `mn_relations`；041 承诺 `person_id` 可空 + `raw_name`、决策/问题的 raw_name 列、5 张节点表 source 允许 `'staged'`。
- **staged 流水线**（`mode=staged`）：Stage 0（发言编号、分段、P:/E: 注册表）→ Stage 1（每段 1 次调用抽骨架 + L1 关系，跨段合并）→ Stage 4（证据 / 引用完整性 / 枚举校验，至多 1 次修复调用，写 `metadata.qualityReport`）→ Stage 1.5（身份解析、节点稳定 upsert、L1 边入 `mn_relations`、未解析人名进复核队列且数据行不丢）。
- **A/B 结论**（详见报告）：结构性目标达成（0 截断、全文覆盖、显式关系），速度明显更快；引文可信度与 oneshot 持平；输入 token 更高。
- **建议在 Phase 2 前后择机处理的修正项**（不阻塞，按计划继续推进）：Stage 4 修复调用按 ≤10 条分批并抢救截断的 JSON；Stage 0 把超过约 400 字的发言切成子 turn；评估成本时关注主体注册表的注入量。
- **测试**：meeting-notes 334 → 352，全量 796 → 814，失败数保持基线 12 个。

### Phase 2 · 跨会议对齐（G2.1–G2.4，2026-12-07 完成）

- **无新迁移**（全部复用 040 `mn_relations`）。
- **Stage 2 接入 staged 流水线**：Stage 1.5 落库后 → 召回（`stage2Recall.ts`：同 workspace、日期早于本场、180 天窗、未关闭节点；人物 / 主体 / 文本 / embedding 信号，scope 只加权；每类 8 条、总 40 条，H01 标签）→ 判定（`stage2.ts`，`stage2@v1`，1 次 LLM 调用，14 种 L2 关系，必须引用本场 turn）→ 写边（高风险门槛 0.8、中风险 0.6，低于门槛为 proposed；只写边）。
- **顺序**：Stage 2 在进程内 workspace 锁里执行，等待者按会议日期升序；补导入较早会议时，对已对齐、人物 / 主体有交集的更晚会议只重放 Stage 2（上限 5，不级联）。
- **人工复核**：`/relations/review` + confirm / reject，结果为 human 边，重跑不覆盖、驳回的不再生成。
- **开关**：`MN_STAGED_STAGE2=0`、`MN_STAGED_RECALL_*`、`MN_STAGED_L2_HIGH_THRESHOLD` / `MN_STAGED_L2_MID_THRESHOLD`、`MN_STAGED_REPLAY_MAX`。
- **ADR 的 Phase 2 验收（人工抽样评审 L2 关系准确率 ≥85%）尚未进行**：需要用户在真实运行 staged 后抽样复核；Phase 2 期间没有真实 LLM 调用（计划里 G2.x 都不是 💰 goal），L2 判定质量要等 G4.5 的最终评估或用户手动跑。
- **需要用户留意**：①中风险关系门槛 0.6 是自定的（预设只覆盖高风险 0.8）；②本地库 embedding 全为空，召回的语义信号只有文本相似度；③workspace 锁只在单进程有效；④复核前端未做。
- **测试**：meeting-notes 352 → 404，全量 814 → 866，失败数保持基线 12 个。

### Phase 3 · L3 视图与传播（G3.1–G3.5，2026-12-07 完成）

- **迁移 042–043 已在本地库执行（各两次验证幂等）**：042 承诺 state 增加 `cancelled`、mn_relations active 部分索引、§5.5 全部 9 个 `v_*` 视图；043 命中率表合并（旧表只加弃用注释）。
- **派生字段**：`l3/derivedRefresher.ts` 由边推导承诺 / 决策 / 假设 / 问题 / 风险 / 判断的缓存字段；CEO 全部改读 `v_commitment_ledger` / `v_judgment_reuse` 等视图（契约测试锁定）。
- **传播**：`mn.relation.changed` → 两端刷新 → 决策 needs_review（L3 规则边，沿 based_on 最多 3 层）→ 风险热度加权 → scope dirty；来源：staged 运行结束、人工复核、每日规则。
- **每日规则**：slipped / chronic / review_due（L3 规则边）、议题 endangered/dead、关系完整性检查；挂在 meeting-notes scheduler，`MN_L3_DAILY_RULES=0` 关闭。
- **跨轴链接**：`mn_cross_axis_links` 降为兼容层（同步自 `v_cross_axis_links`），PR4 的 4 条笛卡尔积旧规则默认关闭。
- **占位计算替换**：consensus_track 按议题、topic_lineage 链条补全、beliefDrift 用真实节点 + 关系、命中率并入 `mn_model_hitrates`。
- **测试**：meeting-notes 404 → 463，全量 866 → 908（并行任务修复了 12 个既有失败，现为全绿）。
- **需要用户留意的口径 / 行为变化**：①非 staged 行在相关边全部被驳回 / 撤回后回到基线，oneshot 原先自带的状态不会恢复（G3.2）；②风险热度复核加权 1.5、slipped 只数已对齐会议、chronic ≥3 次等阈值均为自定且可配（G3.2 / G3.3）；③本地数据最近提及在 2026-07，821 个议题被每日规则降为 dead（G3.3）；④旧跨轴规则默认关闭后 oneshot 新会议不再产生 bias 类跨轴行（G3.4）；⑤beliefDrift 重算删除本 scope 未再产出的旧占位序列（G3.5）；⑥consensus 打分系数为自定（G3.5）。
- **未做**：沉默信号的历史基线；议题 endangered 没有写成边；统计关联 correlates_with；每日报告未落表；router 中部分节点表查询（today/stats、grep、people/*）仍未过滤 retracted；`person.bound` / `entity.merged` 事件。

## 运行日志
- 2026-12-06T16:16Z G0.0 ✅ 依赖、.env、基线（mn 256/256，全量 696/708）、本地库可连
- 2026-12-06 G0.1 ✅ CEO 读取契约（migration 037；新增 10 个单测；本地库实跑：team 棱镜 0.561，boardroom 有 scope 时 mn 承诺 50 条）
- 2026-12-06 G0.2 ✅ 计数器派生化（8 个新单测；meeting-notes 264/264；全量 714/726）
- 2026-12-06 G0.3 ✅ 节点身份稳定（migration 038；13 个新单测；meeting-notes 277/277；全量 727/739）
- 2026-12-06 G0.4 ✅ 历史查询修正（8 个新单测；meeting-notes 285/285；全量 735/747）
- 2026-12-06 G0.5 ✅ scope 关联主体 + 花名册覆盖 scope 运行（migration 039；4 个新单测；meeting-notes 289/289；全量 739/751）。Phase 0 完成。
- 2026-12-06 G1.1 ✅ mn_relations + relationStore（migration 040；15 个新单测；meeting-notes 304/304；全量 754/766）
- 2026-12-06 G1.2 ✅ staged 骨架 + Stage 0（13 个新单测；meeting-notes 317/317；全量 767/779）
- 2026-12-06 修复：G0.5 的 scope-roster 单测执行 scope 运行收尾时会调用 MeetingAxesGenerator，写坏了 worktree 中 26 个 data/content-wiki 文件（未提交）。已在测试里 mock wiki 生成器，并把这 26 个文件 checkout 回 HEAD；预先存在的 Overview 页面.md 改动未动。
- 2026-12-07 G1.3 ✅ Stage 1 骨架抽取（9 个新单测，LLM 全 mock；meeting-notes 326/326；全量 776/788）
- 2026-12-07 G1.4 ✅ Stage 1.5 身份解析 + 落库（迁移 041；8 个新单测 + runner 测试扩展；meeting-notes 334/334；全量 784/796）
- 2026-12-07 本轮收尾：完成 G1.3、G1.4，下一个 goal G1.5；待用户决定：无
- 2026-12-07 G1.5 ✅ Stage 4 校验（10 个新单测；meeting-notes 344/344；全量 794/806）
- 2026-12-07 G1.6 ✅ A/B 评估（5 场真实 LLM + 1 次冒烟；8 个新单测；meeting-notes 352/352；全量 802/814）。Phase 1 完成。
- 2026-12-07 本轮收尾：完成 G1.5、G1.6，下一个 goal G2.1；待用户决定：无
- 2026-12-07 G2.1 ✅ Stage 2 候选召回（19 个新单测；meeting-notes 371/371；全量 821/833）
- 2026-12-07 G2.2 ✅ Stage 2 判定（15 个新单测，LLM 全 mock；meeting-notes 386/386；全量 836/848）
- 2026-12-07 G2.3 ✅ workspace 串行锁 + 补导入重放（11 个新单测；meeting-notes 397/397；全量 847/859）
- 2026-12-07 G2.4 ✅ 待确认关系复核接口（7 个新单测；meeting-notes 404/404；全量 854/866）。Phase 2 完成。
- 2026-12-07 本轮收尾：完成 G2.1–G2.4（Phase 2），下一个 goal G3.1；在 Phase 边界收尾（G3.1 工作量大，留给下一轮完整上下文）；待用户决定：无
- 2026-12-07 G3.1 ✅ 派生刷新器 + 完整 v_* 视图 + CEO 切视图（迁移 042；10 个新单测；meeting-notes 413/413；全量 864/876）
- 2026-12-07 本轮收尾：完成 G3.1，下一个 goal G3.2；待用户决定：无
- 2026-12-07 G3.2 ✅ relation.changed 传播（13 个新单测 + runner 断言；meeting-notes 426/426；全量 877/889）
- 2026-12-07 G3.3 ✅ 每日规则任务（14 个新单测；meeting-notes 440/440；全量 891/903）
- 2026-12-07 G3.4 ✅ 跨轴链接改读 v_cross_axis_links（6 个新单测；meeting-notes 446/446；全量 897/909）
- 2026-12-07 本轮收尾：完成 G3.2–G3.4，下一个 goal G3.5；在 goal 边界收尾（G3.5 含 3 个占位计算替换 + 命中率表合并 + Phase 3 总结，留给下一轮完整上下文）；待用户决定：无
- 2026-12-07 G3.5 ✅ 替换占位计算 + 合并命中率表（迁移 043；17 个新单测；meeting-notes 463/463；全量 908/908——并行任务已修复 12 个既有失败）。Phase 3 完成。
- 2026-12-07 本轮收尾：完成 G3.5（Phase 3），下一个 goal G4.1；在 Phase 边界收尾（G4.1 Stage 3 四路并行涉及 prompt、专家人设与装饰器，留给下一轮完整上下文）；待用户决定：无
- 2026-12-07 G4.1 ✅ Stage 3 四路并行（迁移 044；10 个新单测，LLM 全 mock；meeting-notes 473/473；全量 918/918）
- 2026-12-07 本轮收尾：完成 G4.1，下一个 goal G4.2；在 goal 边界收尾（G4.2 Stage 5 渲染涉及 composeAnalysis / sourceEntry / wiki 主体页 / View A 兼容，留给下一轮完整上下文）；待用户决定：无
