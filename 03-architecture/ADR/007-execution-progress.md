# ADR-007 执行进度

> 计划：[007-execution-plan.md](./007-execution-plan.md) · 决策：[007-engineering-closure.md](./007-engineering-closure.md)
> 当前：ADR-007 按 §1.1 收窄范围全部完成；G4.3 后续 C1–C3 已补。C4/C5 用户决定暂不做（2026-12-09）；C6 未排期
> 基线：2026-12-09，`main @ ccdcb074`（见计划 §2）

## 待用户决定

0. ~~G1.1 路由认证清单~~ 已按授权处理（G1.2）。保留公开的 18 条登记在 `api/tests/unit/contracts/route-auth.test.ts` 的 `PUBLIC_ROUTES`：`/health`×3、`/api/auth` 的 login 与 OAuth×3、`/meeting-notes/shared/:token`、`/api/v3` 的只读端点（RSS、热点、质量分、情感）。用户已确认 `/api/v3` 作为公开只读 API 成立（2026-12-09）。
1. **是否接受"冻结新功能"**，直到 ADR-006 的 P1.9、P3.4 有结论（计划 §1）。
2. ~~是否重写 git 历史~~ 用户决定**不重写**（2026-12-09）。已出库的 wiki、上传文件、`deploy/backup/` 仍留在远端历史里——因此仓库在可见未来只对本人开放；凭证轮换未要求。

3. **G1.4 垃圾清单**：用户确认「按建议」，已执行（见 Goals 表）。**只剩 l 行**：`scripts/` 下 17 个运维脚本（`check-*.mjs`、`inspect-*`、`simulate-*`、`verify-*`、`backfill-claude-wiki.mjs`、`batch-*.mjs`、`nightly-claude-cli-fallback.mjs`、`run-meeting-generators.mjs`、`rebind-scopes.sql`、`start-v3.sh`）是否还在跑，需要逐个说；`scripts/meeting-archive/` 是在用的守护，留。

4. ~~G2.2 逐组决定~~ 用户决定**「按建议」**（2026-12-10），已执行：冻结 103 个文件（登记 `03-architecture/frozen-legacy.json`）；下线 LangGraph 与 12 个死文件；并入（内核 → kernel、RSS/Zep → content-library、v2.0 专家剩余 → kernel/expert-library）是搬目录，归 G5.2。详见日志。

5. **会议分析节点 TODO（2026-12-14 记）**
   - [ ] **第三个分析节点（待用户拍板）**：Mac mini 上再起一个 worker（如 `local-bella`），库在本机，模型经 `com.yimeng.bella-forward`（`127.0.0.1:18900` → 14 → Bella GLM-5.3-Flash）。依据：同一场 MCP，local-mac 1 分 52 秒、cloud-worker-14 18 分 23 秒，后者时间几乎全耗在跨境数据库往返；经 18900 调一次 MCP 规模的模型约 44–51 秒（14 本地 25–39 秒）。要做：登记节点（代码白名单 + 库约束迁移，注意与 043 编号错开）、wrapper 放行本地转发地址、launchd、实测。依赖 14（ssh、yunshu、18900 转发）。
   - [ ] **数据库跨境链路**：Mac ↔ 14 单条 ssh 隧道丢包时队头阻塞，笔记本与 14 都受影响（21:01–21:07 连续探测失败；笔记本 3cb05036 连库超时）。候选：WireGuard（需本机 sudo 安装 + 14 配置，需用户确认）。做了第三节点后可降级处理。
   - [ ] 14 的 run 不记 Bella 用量（3c2e0592 的 `bellaUsage` 为空），成本统计缺口。
   - [ ] GLM 产出质检 beliefs / tensions 常为 needs_review，核实是否模型能力问题。
   - [ ] 14 重启后 4–5 分钟内无心跳，期间显式派给它的任务仍会被转走。
   - [ ] 笔记本临时目录 `/tmp/laptop-deploy-20261214.*`、14 上 `/root/laptop-deploy-20261214/` 可删（删除前列清单）。


## Goals

| Goal | 状态 | 提交 | 备注 |
|---|---|---|---|
| G0.1 修复跨模块契约违规 | ✅ | (本次提交) | 新增 `meeting-notes/runs/ceoRunInsert.ts`（`mn_runs` INSERT 的唯一跨模块写入口）并经 `index.ts` 导出；`identifiableName`、`isLikelyNonPerson` 同样经 `index.ts` 导出。 balcony / war-room 保留「认领 + 入队」单语句原子性；白名单不变（import 8、SQL 写 5）。`tests/unit` 196 文件 / 1455 用例全绿 |
| G0.2 CI 跑类型检查和单元测试 | ✅ | (本次提交) | 新增 `.github/workflows/ci.yml`：两个 job（api：tsc + tests/unit；webapp：tsc），Node 20，与 Dockerfile 一致。本地按同一命令复跑通过；Actions 上的结果待 push 后确认 |
| G0.3 测试分层：真库测试可识别、可跳过 | ✅ | (本次提交) | `npm test` 只跑 `tests/unit`（197 文件 / 1458 用例）；`npm run test:integration` 只认 `TEST_DATABASE_URL`，未设置时 `tests/integration/setup.ts` 抛错并清掉 `DB_*`/`DATABASE_*`、屏蔽 `.env`；`scripts/test-db-up.sh` 起 Docker 测试库（本机无 Docker，脚本未实测）。盘点：集成测试 54 个文件全部在 `tests/integration/`。写 `04-development/testing.md`；新增守卫 `contracts/layering.test.ts` |
| G0.4 根文档与现状对齐 | ✅ | (本次提交) | 重写 `Agents.md`、`CLAUDE.md`、`README.md`、`PROJECT_STATUS.md`；旧版在 `07-archive/*-v1*` |
| G1.1 未认证路由盘点 🧑 | ✅ 清单已出；用户授权按我的判断执行 | (本次提交) | 脚本 `api/scripts/audit/route-auth-inventory.ts`，输出 [route-auth-inventory.md](../route-auth-inventory.md)。793 条挂载路由：已认证 614、可选 1、**无认证 178**（其中 webapp 在用 42）。另有 7 个 content-library 路由文件（21 条）源码里有但没挂载。**待用户逐组确认** |
| G1.2 补齐认证 🔒 | ✅ | (本次提交) | 11 个路由文件整组 `addHook('preHandler', authenticate)`（content-library、expert-library、communityTopics、streaming×3、v45-i18n、sentiment、llm、langgraph、taxonomy）；零散 3 条加 preHandler（`/api/v3/sentiment/analyze`、`/meeting-notes/`、`/meeting-notes/config/axis-recompute`）。复核清单：无认证 178 → **18**（全是登记的公开路由）。生产环境默认/缺失密钥拒绝启动（`findInsecureProductionSecrets`）。守卫 `contracts/route-auth.test.ts` 含公开登记表 |
| G1.3 私有数据出库 🔒 | ✅ 基线清零 | (本次提交) | `.gitignore` 加 `data/content-wiki/`、`uploads/`、`api/uploads/`（第三个是盘点时漏掉的，124 份会议文件）；`git rm --cached` 5,958 个文件，本地文件保留。**代码默认路径未改**（改了会让现有部署读不到数据），迁移方法与合入警告写在 `DEPLOY.md`。守卫 `contracts/runtime-data-untracked.test.ts`：三目录 ls-files 为空；被跟踪的媒体文件只允许在测试 fixtures。历史重写与凭证轮换待用户决定 |
| G1.4 仓库垃圾清理 🧑 | ✅（l 行除外） | (本次提交) | 用户确认「按建议」（2026-12-09）。删 68 个文件：16 个 `.bak`、`_deploy-backup-*`、5 个 zip、patch、`dashboard/`+`server.js`、`.playwright-mcp/`、`screenshots/`、`.claude` 的 lock 与 worktrees、根目录 11 个一次性脚本；另删 `api/ecosystem.config.cjs`（根目录那份才是被用的，且已可移植）。归档：`docs-site/` → `07-archive/docs-site-v3`，14 个 seed/update 脚本 → `07-archive/one-off-scripts/`。修：`start-dev.sh` 改用脚本自身目录；`.gitignore` 去掉 `test-*.ts`（它藏了 4 个已跟踪的脚本），加 `.playwright-mcp/`、`.claude/worktrees/`、`.claude/*.lock` |
| G1.5 死依赖与死代码 | ✅ | (本次提交) | 移除 `bullmq`、`ioredis`、`winston`、`ts-node`（depcheck + grep 复核）。`.bak` 16 个全部有对应正式文件，删除放在 G1.4 清单里一起确认 |
| G2.1 遗留清单与引用图 | ✅ | (本次提交) | 脚本 `api/scripts/audit/legacy-inventory.ts` → `03-architecture/legacy-inventory.md`。覆盖 routes 40 个文件 / 400 条（不含 modules）、services 104、agents 8、前端页面 135（39 个未挂 App.tsx）。按 13 个功能组给建议。**整体近 90 天提交为 0**——旧壳 7 个月没动。疑似死代码 8 个（3 个是 barrel index，另 5 个见清单） | 输出 `03-architecture/legacy-inventory.md` |
| G2.2 逐组决定 🧑 | ✅ 用户「按建议」 | | 冻结：App 4 生产流水线、v3.4、v4.0–v4.5、v2.2、v5.x（并入 App 4）、LLM 与配置、v1 契约、未归类旧壳。并入：内核 4 个路由文件 → kernel；RSS/public-api、Zep → content-library；v2.0 专家剩余 19 文件 → kernel / expert-library。下线：LangGraph、疑似死代码。并入组的搬迁放 G5.2 |
| G2.4a 专家组并入 expert-library | ✅ | (本次提交) | 新增 `modules/expert-library/legacyRoles.ts`（角色常量、`legacyRowToProfile`、`listExpertsByRole`、`insertLegacyProfile`），全部经 `index.ts` 导出；`GET /expert-library/experts?role=reader_rep` 按 `display_metadata.role` 筛。消费者切换：`agents/blueTeam.ts` 评审员名单改读模块（经 index，不再 import 模块内部文件）；`ReviewConfigPanel` 读 `role=reader_rep`；`pages/Experts.tsx` 与 `/api/v1/experts` 删除（增删改查由 ExpertLibrary / ExpertAdmin 页承担）。`db/connection.ts` 不再往 `expert_library` 播 4 个默认评审员。迁移脚本 `scripts/migrate-legacy-experts.ts`（默认 dry-run，`--apply` 写，`ON CONFLICT DO NOTHING` 幂等）把 `experts`（2 行）+ `expert_library`（4 行种子）并入 `expert_profiles`，本地库实跑两次：第一次插入 6、第二次跳过 6。旧表不删。测试 `tests/unit/expert-library-legacy-merge.test.ts` 8 例；`tests/unit` 204 文件 / 1523 用例全绿；api、webapp tsc 通过 |
| G2.3 冻结执行 | ✅ | (本次提交) | 没有逐个文件加 `@frozen` 头，改为登记制：清单脚本生成 `03-architecture/frozen-legacy.json`（冻结文件 → 非空非注释行数上限、并入待搬文件、modules/kernel 对冻结文件的 import 基线 10 条）。守卫 `tests/unit/architecture/frozen-legacy.test.ts` 四条：旧壳不能有未登记文件、登记只在 routes/services/agents、行数不超基线、模块 import 只减不增。导航里「LangGraph任务」一项随 G2.4 去掉 |
| G2.4 下线执行 🧑 | ✅ | (本次提交) | 用户确认（2026-12-10）。删 35 个文件：LangGraph 全部（`src/langgraph/`、`routes/langgraph.ts`、`@langchain/*` 3 个依赖、前端 2 页 + `lg-task-detail/` 7 个 tab、`GraphVisualization.tsx`、`api/langgraph.ts`、路由与导航）；疑似死代码 12 个（原 8 个：`services/ai/index`、`assets-ai/index`、`agents/index`、`assetLibrary`、`finalizeTask`、`htmlRenderer`、`meetingClassifier`、`translation`；barrel 删掉后暴露 3 个：`services/ai/cache`、`services/ai/prompts-v2`、`agents/writer`）；另删只被死代码引用的 `src/index.ts`（无人 import 的总 barrel）、`src/pipeline/orchestrator.ts`、`src/demo.ts`（`pnpm demo`）。测试：删 `meeting-classifier.test.ts`，`multi-language-support.test.ts` 去掉 `translateRSSItem` 两例保留 `TranslationService` 三例。**数据表一个没删**（`draft_annotations`、langgraph checkpoints 等留在库里）。路由 788 → 779 |
| G3.1 迁移来源盘点 | ✅ | 3a24879c | 文档 [database/MIGRATIONS.md](../../database/MIGRATIONS.md)；`tests/unit/db/migrations-inventory.test.ts` 守文件数与重号组。结论：没有统一 runner，公共目录 59 个迁移里 47 个无代码执行；8 个来源不是 6 个 |
| G3.2 单一 runner 与账本表 🗄 | ✅ | c41d3f40 | `api/src/db/migrate.ts` + `pnpm db:migrate`；账本迁移是 **054**（053 已被占）。`author` 库已 baseline 42 个，apply 两次均 0 条；篡改校验和被拒（演练库验证）。18 个历史缺口经用户批准**登记为 baseline、不执行**（账本 60/60，`apply` 两次均 0 条）；演练库 `author_g32` 已删 |
| G3.3 模块迁移纳入账本 🗄 | ✅ | 6ce82b8c、eff473c4 | `runBootSteps`：三个 `ensure*` 经账本，演练库第二次启动 0 条；`--database`；v43/v44/v45 下线，**v42 保留**（`/stage3/versions` 在用） |
| G3.4 清理旧迁移目录 🧑 | ✅ 用户确认 | 8e385b29 | 删旧迁移 17 个 + v43–v45 残留 15 个；旧 `migrations` 表已 DROP；`author_g33` 已删。验收 `git ls-files` 只剩核心与模块迁移目录（另 `assets-ai/schema.sql` 仍被 `db:migrate:v6.2` 使用） |
| G4.1 配置集中与校验 | ✅（收窄） | 0f4509f4 | `src/config/startupCheck.ts`：无数据库配置拒绝启动，LLM key 只打摘要；`process.env` 棘轮基线 387（不含 scripts/、config/） |
| G4.2 日志统一 | ✅（收窄） | 0f4509f4 | `console.*` 棘轮基线 1,034（不含 scripts/），按文件只减不增 |
| G4.3 LLM 成本可观测盘点 | ✅ | f5edc1f4 | [llm-cost-observability.md](../llm-cost-observability.md)：只有 `mn_runs.cost_tokens` 一处记录，30 天覆盖会议分析 7%、CEO 15%；无 token/金额上限。缺口 C1–C6 待立 goal |
| G5.1 `server.ts` 拆分 | ✅（收窄） | 3489b383 | `api/src/jobs/registry.ts` 一张表：11 个任务 + 2 个引擎内执行器，标注 api / worker；`server.ts` 612 → 510 行；清单与顺序由 `tests/unit/jobs/registry.test.ts` 钉死 |
| G5.2 旧壳归属 | ✅（收窄） | 0f4509f4 | `modules/**` import `routes/`/`services/` 棘轮基线 12 处（11 个文件）；文件不搬 |
| G5.3 巨型文件棘轮下调 | ➖ 不做 | | 见计划 §1.1：改到哪块顺手拆 |
| G5.4 `as any` 棘轮 | ✅ | 0f4509f4 | 基线 682（不含 scripts/） |
| G6.1 会议议程项抽取 | ✅ | 4500f3dd、af1646b6、43958ecc | stage1@v3 议程项 + 立场 + 事实入库；议题页按议程项分组；4 场正式重跑全部 0 张空卡、节点守恒。见 2026-12-12 日志 |
| G6.2 逐字稿 + 纪要互补 | ✅ | 801f2bd4…46f8e8f4 | 纪要对账 `summary-reconcile@v1`：补漏标「纪要补充」、矛盾标「纪要说法不同」；3 组正式重跑 0 空卡、守恒。顺带修限流退避与缺段不落库。见 2026-12-12 日志 |

## 日志


### 2026-12-12 · G6.2 逐字稿 + 纪要互补（上线）

- 用户决定逐字稿和纪要「都跑、互相补充」。做法：Stage 1 仍只从逐字稿抽取；Stage 4 之后加一次纪要对账调用，把纪要逐条分为已覆盖 / 纪要补充 / 说法矛盾。纪要原文片段必须能在纪要里找到，找不到的丢弃。纪要补充落为节点（`metadata.origin='summary'`，承诺写在 `evidence_refs`，事实用 `mn_claims.origin`，迁移 054），无逐字稿轮次；矛盾记在节点上（事实用 `mn_claims.summary_conflict`，迁移 055）。纪要补充的决议 / 问题不进各方立场；承诺仍挂负责人名下（带标记），保证守恒。开关 `MN_STAGED_SUMMARY=0`（`src/config/stagedFlags.ts`）。
- 找纪要：`mn_meeting_same_as` 里以本场为规范文档的其他文档，标题含纪要 / 总结 / 摘要 / 整理稿 / 会议记录、正文 ≤ 逐字稿 60%、≥ 200 字。库里符合的 3 组；另有 14 组上 / 下分段、5 组同一录音两次转写，不在本次范围。
- 离线试跑（`src/scripts/trial-dual-source.ts`，本机、只读）：居住服务 覆盖 26 / 补充 7 / 矛盾 2；成都可信空间 3 / 28 / 0（逐字稿只录到前半场，凉山算力、银证通等全靠纪要）；贵阳旅居 36 / 11 / 1。原文校验 0 失败。提示词据此加两条：不输出与议题无关的个人隐私；「提出 / 设想」类写成事实，不算决议。
- 正式重跑（local-mac），线上核验：

| 会议 | run | 卡片 | 空卡 | 纪要补充 | 矛盾 | 守恒 |
|---|---|---|---|---|---|---|
| fe7ba824 居住服务 | 810ab5e0 | 8 | 0 | 15 | 0 | ✅ |
| 9d15a599 成都可信空间 | b35cda9f | 16 | 0 | 27 | 1 | ✅ |
| 6f502446 贵阳旅居 | 2ba70279 | 24 | 0 | 19 | 1 | ✅ |

- 事故与修复：三场并发重跑时模型限流（429）。① 贵阳首跑对账调用失败（run 成功、无补充）→ 对账失败等 20 秒重试 1 次。② 居住服务一次重跑 Stage 1 第 2 段两次都 429，残缺骨架（2 个节点）覆盖了之前的好结果 → Stage 1 遇限流等 30 秒再重试；**用户同意**：分段因模型调用失败缺失时 run 判失败、不落库、保留上次结果（输出格式坏仍照旧继续）。随后单独重跑恢复。③ 居住服务有一处矛盾落在事实上、事实表无处存 → 迁移 055。
- 误伤：01:55 为迁移 055 重启 API 时，打断了一个别处手动触发的 run `08fbddc9`（会议 ecb58c5c「江苏银行全省有奖发票项目推进」，工作区 35c6d155），已被启动清理标 failed，未重新入队。该会议前一次 run `74a6de55` 因「质检回执未写入」失败，与 API key 入队落默认工作区是同一个坑。
- 遗留：纪要文档自己的页面仍是旧分析，未跳转到逐字稿那场；对账结果有模型波动（居住服务三次跑出矛盾 2 / 2 / 0）。

### 2026-12-12 · G6.1 上线与正式重跑

- 实现：`mn_agenda_items` / `mn_agenda_members` / `mn_claims` / `mn_stances`（迁移 053）；Stage 1.5 写入议程项、事实、立场；Stage 3 的张力、判断、反事实先跟随关联决议的议程项，否则按文本相似度 + 轮次挂靠（阈值 0.2），仍挂不上进「其他」。`topicCluster` 有议程项时按议程项分组，旧会议仍走原聚类。前端议程卡只显示非零计数、空段落隐藏，新增「分歧张力」段，小议程与「其他」默认收起。
- 测试：新增 `agenda-items.test.ts` 14 例、`meeting-agenda-topic-card.test.tsx` 2 例。既有失败未变（main 上同样失败）：api `frozen-legacy`；webapp `ceo-room-clarity`×2、`knowledge-operations`、`knowledge-pivot`。
- 上线：活 API 于 main 43958ecc 重启，迁移 applied 1；前端 dist 已替换，旧版备份 `~/content-pipeline-data/webapp-dist-before-agenda-20261212-0100`。
- 正式重跑（workerHint `local-mac`，笔记本 worker 仍是旧代码）。线上 `/api/v1/meetings/:id/topics` 核验：

| 会议 | run | 卡片 | 空卡 | 立场 | 事实 | 张力 | 决议 |
|---|---|---|---|---|---|---|---|
| 86be6e1d 样例 | 9ee6a9ee | 16 议程 | 0 | 27 | 6 | 4 | 11 |
| 600afee2 本地生活 | 6fdfa16b | 10 议程 | 0 | 19 | 11 | 4 | 6 |
| 8252112c 上线前准备 | 0c213d72 | 25 议程 + 其他 | 0 | 59 | 16 | 5 | 27 |
| 20d4a398 易鑫 | 6a88f390 | 20 议程 | 0 | 36 | 50 | 4 | 20 |

- 守恒：按议题服务同口径的视图（决议、承诺、假设、未决、风险、判断、张力、事实、立场）逐条核对，4 场全部出现在卡片里。库里另有旧运行的决议等不在视图中（页面本来就不显示），不计入。
- 坑：API key 入队时 `currentWorkspaceId` 为空，run 落默认工作区；会议不在默认工作区且该工作区非共享时，质检回执写不进去，run 失败（易鑫首次 c8592bbb）。本次重入队后手工把 `mn_runs.workspace_id` 改为会议所在工作区。根治待定（API key 入队按会议资产的工作区落库）。
- 遗留：长会议议程项仍偏多；「说话人N」无法对应到人；整理稿抽不出立场。用户提出逐字稿与整理稿「都跑、互相补充」，方案已给出，待确认后立 G6.2。

### 2026-12-12 · G6.1 议程项抽取（试跑）

- 用户确认立项（ADR-007 新增 Phase 6）。分支 `feat/meeting-agenda-items`。
- 已完成第 1 步：`stage1@v3` 提示词 + 解析 / 合并 / 空议程项丢弃；`tsc` 通过。
- 离线试跑样例会议 `86be6e1d`（`src/scripts/trial-agenda-items.ts`，只读库、真实 LLM）：现状 30 张卡（14 张全 0）→ 11 个议程项 + 「其他」3 条会务；43 个节点 40 个挂上议程项。仍有个别错挂（研发排期挂到成都客诉）。
- 发现：v2 / v3 都偶发模型在 quote 里写未转义的英文双引号导致首次解析失败、靠重试兜底；一次试跑在 `maxTokens=6000` 下重试只得到 4 个节点，v3 输出更长，第 2 步时把 Stage 1 `maxTokens` 提到 10000 左右并复测。
- 加入各方立场（stances，挂议程项）、跨段议程项整理（agenda-consolidate@v1，+1 次小调用）、偷懒输出重试。三场逐字稿试跑（旧卡数 / 全 0 → 新议程项；立场条数）：易鑫 33/17 → 20（整理前 32），立场 7（全是决议提出人）→ 20 条 6 人；本地生活 23/13 → 8，立场 6 → 10 条 7 人；上线前准备 65/27 → 23（整理前 25），立场 32（全是决议提出人）→ 20 条 8 人。未归节点均为 0。
- 遗留：长会议议程项仍偏多（23 个，其中 1–2 个节点的小项约一半），整理调用偏保守；逐字稿只有「说话人N」时立场无法对应到人；整理稿（如 86be6e1d）抽不出立场。

### 2026-12-09 · C4/C5 暂缓（用户决定）

- 统一 `llm_calls` 记账表（C4）与按工作区的 token/金额预算拦截（C5）先不做；预算口径未定。C6（4 个 provider 补用量解析）未排期。

### 2026-12-09 · LLM 成本记录补漏（G4.3 后续 C1–C3，用户同意顺手做）

- C1：`runEngine` 的 staged 分支包进 `llmUsageStorage.run(counter, …)`，与 multi-axis 分支一致；成功、失败两个 finalize 本来就写 counter，所以 C3（失败 run 也记）随之解决。staged 走 claude-cli provider 时 token 仍为 0（`claudeCliLlm.ts` 不解析用量，C6）。
- C2：`runHandlers.ts` 新增 `withCostRecording`，6 类房间功能在派发处包一层，每次 `invoke` 后调已有的 `recordLlmCost`；房间代码不改。
- 测试：`tests/unit/ceo/room-cost-recording.test.ts` 3 例（含 staged 包裹守卫）。**2026-12-09 22:16 活 API 已重启生效**（日志里迁移 applied 47/19/15、`[config]`、`[jobs]` 各一行，无错误），可用 `llm-cost-observability.md` 文末查询复核覆盖率。

### 2026-12-09 · 棘轮合并提交（G4.1 / G4.2 / G5.2 / G5.4）

- `tests/unit/architecture/ratchets.test.ts` + `ratchets.baseline.json`：四条规则统一按文件计数，任何文件不得超过基线，基线外的新文件视为 0。范围 `api/src/**`，不含 `src/scripts/`（命令行工具）；`process.env` 另不含 `src/config/`。基线：process.env 387 / console 1,034 / `as any` 682 / modules→旧壳 import 12。计划里的 194 / 1,901 / 725 是另一种口径（含 scripts、按行），以本基线为准。
- 收紧：数字变少时测试提示，`RATCHET_UPDATE=1` 重写基线。人为注入违规（已有文件加 `as any`、新文件写 console 与 import services）均被拦下。
- G4.1 关键配置：数据库配置缺失拒绝启动；LLM key 不拦（7 个 provider 按需配，worker 可只用 CLI），只打脱敏摘要；认证会话在库里，没有密钥类变量可查。与 §1.1 原文"缺失即失败"的差异在此说明。
- 测试：全量 1556 通过，tsc 0 错。

### 2026-12-09 · LLM 成本可观测盘点（G4.3）

- 文档 `03-architecture/llm-cost-observability.md`，覆盖 `providers/` 15 个文件与全部调用方（在用模块 7 个适配器 + 5 个直连 + 9 个脚本 + 冻结旧壳 22 个）。
- 最大的两个漏：会议分析 staged 模式的用量计数器 `llmUsageStorage` 写了没接（`runEngine` 从不 `run()` 包住执行），277 个 run 只有 6 个有数；CEO 6 类房间功能调了模型不调 `recordLlmCost`（62 个 run）。
- 没有任何 token / 金额上限，只有内容库的每日调用次数上限与会议分析并发。
- 后续候选 C1–C6：C1/C2 纯补漏可直接做；C4（统一 `llm_calls` 表）/C5（预算拦截）需用户先定预算口径。

### 2026-12-15 · 小笺写作收件箱模式试点（火山北京不连数据库）

- 改动：9f650c82、37a580bb。本机 launchd `com.contentpipeline.moment-inbox-courier` 每 60 秒一次 ssh 交换（租约 20 分钟、在途上限 15）；14 上新服务 `content-pipeline-moment-inbox`（/root/worker/moment-inbox，并发 5，不含数据库驱动）。旧服务 `content-pipeline-moments` 未动、仍在跑。
- 首轮（悉尼 12-15 00:51–00:58）：8 轮交换全部成功，耗时 4–8 秒；29 个结果，写成 20、格式不合格待重试 9、丢失 0；模型耗时中位 13 秒、最长 60 秒；另有 96 张卡按原规则标为不外发。积压已清空。
- 统计：`~/Library/Application Support/content-pipeline/moment-inbox/stats.jsonl`（只有计数与耗时）。
- 回退：`launchctl bootout gui/$UID/com.contentpipeline.moment-inbox-courier` + 14 上 `systemctl disable --now content-pipeline-moment-inbox`，在途卡片租约到期后由旧服务接手。

### 2026-12-15 · 会议分析默认改由本机跑（路由评估后第一轮调整）

- 依据 12-14 18:09–22:30（悉尼）评估：本机会议分析 3/3、质检重跑 12/12，约 2 分钟一场；笔记本 4/6、质检重跑 0/6；14 修好后 1/1、质检重跑 2/6。远端失败与 Mac↔14 隧道丢包/卡死时段吻合。
- `meetingTarget` 默认值、`fallbackOrder('meeting')` 改为本机优先，笔记本为备用；审阅/摘录仍笔记本优先（8428b6c0）。
- 批次脚本 `quality-repair-consume.cjs`（仓库外）workerHint 改 local-mac，备份 `.bak-20261215`。
- 验证：未指定节点入队 run 17de494a → target local-mac，排队约 45 秒、运行约 2 分钟、成功。
- 未做（需用户确认）：笔记本改走 101.47 中转、WireGuard、worker3、删 run-routing.json 中指向 43 的旧规则、调本机并发。

### 2026-12-14 · cloud-worker-14 加入派单心跳 + 远端尊重取消（G5.1 延伸）

- 现象：显式派给 cloud-worker-14 的会议 90 秒后被判离线、转给笔记本 / local-mac；取消的 run（1fb31a0a、fdd84913）在笔记本跑完仍写回分析并改成 succeeded。
- 心跳（1f8e90f4、aeead9ba）：`KNOWN_WORKERS` / `createDispatch` / registry dispatch 作业放行 cloud-worker-14，只报 `meeting`；库里 `dispatch_workers_worker_check` 也要放宽——迁移 042，新增测试钉住代码白名单与库约束一致。未显式指定时会议仍是 laptop → local-mac。
- 取消（c9a94c37）：`persistAnalysisToAsset` 发现产出 run 已 cancelled 就不写；终态 succeeded / failed 的 UPDATE 加 `state = 'running'` 守护。
- 部署：14 已更新 6 个源文件（备份后缀 `.bak-20261214b`）并重启；20 个工作区心跳正常。
- 14 每次 Stage 1 都 `claude CLI exit 1`（a9cb2e31）：systemd 服务没配 `User=`，进程无 HOME，wrapper `set -u` 引用 `$HOME` 直接退出。手动测试自带 HOME，所以一直"正常"。修复：14 加 drop-in `Environment=HOME=/root`；wrapper 兜底 HOME；报错附 stderr 摘要。
- 显式派单仍被转走（b0ea8b68）：在线按工作区判，14 重启后心跳要几分钟才铺满。改为按节点判：本工作区没有新鲜行时借该节点在其它工作区的最新心跳。14 重启后约 4.5 分钟才出第一次心跳（启动期查询经隧道慢），这段窗口仍会转走。

### 2026-12-09 · 定时任务注册表（G5.1 收窄版）

- `api/src/jobs/registry.ts`：api 进程 1 个消费者（outbox `doc.ingested`）+ 10 个定时任务，worker 进程 1 个（远程信息图队列）。顺序、错峰、日志文案、失败策略（6 个 fatal 抛出 → 进程退出，4 个 warn 继续）逐项照搬原 `server.ts`。
- `RunEngine` 执行器（`MN_API_ONLY`）与 `CeoRunQueue`（`CEO_WORKER_DISABLE`/`CEO_API_ONLY`）仍由引擎构造控制，在注册表 `ENGINE_EXECUTORS` 里登记备查。
- 日志变化：worker 末行由"跳过所有定时任务"改为 `[jobs] worker 进程已启动：remote-infographic-worker`；api 多一行已启动清单。
- 验收方式：单测钉死两种进程的清单与顺序、错峰与失败策略，并守卫 `server.ts` 不再直接起定时任务。**没有真起进程对比启动日志**：起 api 会跑定时任务、起 worker 会从活库领 run，都不安全；首次真实验证是下次活 API 重启时看 `[jobs]` 那行。

### 2026-12-09 · 清理旧迁移目录（G3.4，用户确认）

- 删旧迁移 17 个：`api/migrations/` 11 个、`schema.sql`、`database/{author_schema.sql,init/01-init.sql,migrations/langgraph-checkpoints.sql}`、`api/src/db/experts{,-v2}.sql`。`docker/docker-compose.v3.yml` 去掉对 `database/init` 的挂载；`database/schema.md` 改为指路。
- 删 v43–v45 残留：后端 routes 3 + services 3；前端 3 个页面（含 css）、`api/copilot.ts`、`client.ts` 里预测/国际化的类型与 API（250 行）、`App.tsx` 3 条路由、导航里 Copilot/国际化两项、`routes.ts` 两项、舆情页的"预测分析"标签。
- 清单外的连带：`tests/unit/multi-language-support.test.ts`（只测被删的 i18nService，4 例）一并删；`route-auth.test.ts` 白名单与 `frozen-legacy.json` 去掉对应条目。
- 库：`author` 的旧 `migrations` 表（1 行 `v4.0-compliance`）已 DROP，无依赖对象；备份在 `author-pre-g33-20261209-2112.dump`。演练库 `author_g33` 已删。
- 没删 `db/migrations/047`、`031`（G3.1 曾列为候选）：它们已在核心账本里，删了成孤儿条目，验收也不要求。
- 测试：后端 1541 通过（少 4 例即被删的 i18n 测试），tsc 0 错；前端 `npm run build` 通过。

### 2026-12-09 · 模块迁移纳入账本（G3.3）

- 先备份 `~/content-pipeline-data/author-pre-g33-*.dump`，还原到 `author_g33` 演练；**活库 `author` 本次没有任何写入**。活 API 跑在 `/Users/oz/website/content-pipeline`（分支 `feat/ceo-rooms-honest-data`），那边合入 main 并重启后，第一次启动会把 81 个模块迁移各跑一次（等同今天每次启动做的事）并登记，之后启动 0 条。
- 发现：30 个模块迁移文件创建后被原地改过，团队习惯"改旧文件、下次启动生效"。所以模块迁移校验和变了是**重跑一次 + 告警**，不拒绝启动；核心目录仍严格。
- 发现：content-library 32 个文件只有 15 个在启动清单里（G3.1 误写为全跑）；meeting-notes 两个 021 故意不跑。保持原样，没纳入。
- 发现：G3.2 演练误写活库的原因是 `DATABASE_URL` 优先于 `DB_NAME`；`--database` 现在两个都改，并打印 `current_database()`。
- v42–v45 复核：v43 预测 / v44 Copilot / v45 i18n 的表全不存在，已取消注册（原本每个请求 500，现在 404）。**v42 stage3 不是死的**：`/stage3/versions` 用 `draft_versions`（存在），`tasks/:id/edit` 的 Stage3Editor 在用；只有 annotations / chat 部分缺表。之前说"四组都是死功能"不对。
- 未做完整 `server.ts` 启动验证（会拉起定时任务、可能对外发消息）；演练脚本调用的是与 `server.ts` 相同的三个函数和 `withBootLockTimeout`。
- eff473c4 的提交说明写了"进度文件记 G3.3 完成"，实际那次脚本出错没写进去，本条补上。

**G3.4 删除清单（待用户确认）**，在原计划（`api/migrations/` 11 个、`database/*.sql`、根 `schema.sql`、`api/src/db/experts*.sql`、旧 `migrations` 表 1 行）之外追加 v43–v45 残留：
- 后端：`routes/v43-prediction.ts`、`routes/v44-copilot.ts`、`routes/v45-i18n.ts`、`services/predictionService.ts`、`services/copilotService.ts`、`services/i18nService.ts`
- 前端：`pages/Prediction.tsx`、`pages/CopilotChat.tsx`、`pages/I18nManager.tsx`（及其 css）、`api/copilot.ts`、`client.ts` 里的 `predictionApi` / `i18nApi`、`App.tsx` 里 `/copilot` `/prediction` `/i18n` 三条路由
- 演练库 `author_g33`

### 2026-12-09 · 范围收窄（用户确认）

- 剩余 9 个 goal 按"有事故撑着才做"复盘，见计划 §1.1。G5.3 不做；G4.1/G4.2/G5.2 收窄为棘轮，与 G5.4 合成一个提交；G5.1 只做定时任务注册表；G3.3 去掉 `000-baseline.sql`。
- 顺序：G3.3 → G3.4 → G5.1 → G4.3 → 棘轮合并提交。

### 2026-12-10 · 历史缺口处置（G3.2 收尾）

- 用户批准：18 个 v3/v4 时期的迁移全部登记为 baseline，不执行。`author` 账本 60/60，`pnpm db:migrate apply` 两次均 0 条；全库只有 `kernel_migrations` 一张新表、method 全是 baseline。
- 偏离了一次自己的规矩：本想先在演练库 `author_g32` 走一遍，但 `DATABASE_NAME=author_g32` 对 runner 不生效（它走 `PG*` 环境变量），`baseline --force` 直接写进了 `author`。结果与演练会得到的一样（只是登记，不跑 SQL），但流程错了；runner 应支持 `--database` 或在输出里打印目标库，留给 G3.3 顺手补。
- 演练库 `author_g32` 已删（585 MB），备份 `author-pre-g32-20261209-2048.dump` 保留。
- 四组死路由 `v42-stage3` / `v43-prediction` / `v44-copilot` / `v45-i18n`（表从未存在）用户同意放进后续清理：归 G4.1 之前的 Phase 2 冻结组处置，G3.3 做完后单独一个提交下线。

### 2026-12-10 · 统一 runner 与账本（G3.2）

- 先复核 G3.1，有 4 处错：读文件执行的迁移只有 4 个（不是 12 个，026/029/031/036/006_add/007_add 是 DDL 抄进 TS）；003、006 各三个不是两个；带 DROP/DELETE 的 36 个不是 28 个；052/053/l3_views 其实已应用（当时查错表名）。已在 `database/MIGRATIONS.md` 末尾记勘误。
- 我之前提议"第一次真跑那 47 个手工迁移"和计划第 3 步矛盾——计划是"现有文件登记为已应用、不重跑"。实际做法：探测 → 已应用的登记 baseline → 其余留作历史缺口、不执行。
- 先 `pg_dump` 到 `~/content-pipeline-data/author-pre-g32-20261209-2048.dump`（198 MB），还原到 `author_g32` 演练，演练结果与 `author` 探测逐行一致后才动 `author`。对 `author` 的改动只有：建 `kernel_migrations` 表、插 42 行。
- 探测：32 个对象全在；9 个是 `DO` 块动态 SQL（032–044 多租户、053 授权），按语义逐个核对后 `--force` 登记；13 个部分、5 个完全没跑——全是 v3/v4 时期的功能。
- 顺带发现：`v42-stage3` / `v43-prediction` / `v44-copilot` / `v45-i18n` 路由仍注册在 `server.ts`，表从未存在，是死功能。
- runner 未接入启动（启动接入是 G3.3）；旧 `migrations` 表未删（G3.4）。

### 2026-12-10 · 迁移来源盘点（G3.1）

- 计划写的是 6 个来源，实际 8 个：漏了 `expert-library/migrations`（4 个文件，**没有任何 runner**）和 `services/assets-ai/*.sql`（只靠 `pnpm db:migrate:v6.2` 手工跑）。
- 最大的发现：`src/db/migrations/` 59 个文件里只有 12 个被代码引用，其余 47 个**没有任何代码会执行**，全靠人手 `psql`。库里那张 `migrations` 表只被 001–007 自己写，1 行。所以"启动时跑了迁移"这个印象只对 `setupMVPSchema()` 和三个 `ensure*` 成立。
- 重号：`db/migrations` 内部 6 组（两套编号习惯混用，`NNN-vX.Y` 和 `NN_add_x`），三个模块目录各自和它重叠；014、015 缺号。28 个文件带 `DROP`/`DELETE`（G3.2 复核：实为 36 个），重跑不安全——G3.2 的账本必须带 checksum、先探测库状态。
- 本地库抽查：052、053、`l3_views` 的表不存在，本地库落后于目录。

### 2026-12-10 · 冻结与下线（G2.2 / G2.3 / G2.4）

- Phase 2 收口。用户对剩余 12 组说「按建议」。执行时偏离计划两处，都是为少碰文件：冻结用登记制而不是给 60 个文件加头（见 G2.3 行）；并入组不现在搬目录——那是纯移动、改动面大，放 Phase 5 的 G5.2 和其它搬迁一起做。
- 下线的判据仍是「无人 import」。barrel（`index.ts`）删掉后才看得见后面的 `ai/cache`、`ai/prompts-v2`、`agents/writer`，所以疑似死代码从 8 个变 11 个，一起删了。`src/index.ts`、`src/pipeline/orchestrator.ts`、`src/demo.ts` 不在 routes/services/agents 三个目录里，清单脚本之前没扫到，这次 tsc 报错才发现——清单脚本的扫描范围以后要加上 `src/` 顶层的散文件。
- 清单脚本现在按组带处置（冻结 / 并入 / 下线），`legacy-inventory.md` 的「建议」列改叫处置；疑似死代码 0 个。

### 2026-12-10 · 专家组并入（G2.4a）

- 更正一条错误记录：本机**有** PostgreSQL（127.0.0.1:5432，库 `author`，用户 `postgres`，无密码），只是没装 `psql` 命令行；之前写「本机无 PostgreSQL、集成测试跑不了」不成立。迁移动作可以本地实跑验证；集成测试要不要接这个库，留给 G2.2 之后决定（它是开发库，集成测试需要一次性库）。
- 旧专家系统实际有 3 个活消费者，不是死代码；而且旧表里的「评审角色」四个值、`experts.angle` 三个值在新版都没有对应字段。处理：角色存 `display_metadata.role`，其余名片信息（title / company / bio / 原 angle）原样放 `display_metadata`，不丢。`bio` 没有对应格子，`persona.style` 用旧的 `system_prompt`，没有就按角色给默认。
- 旧 `blueTeam` 的「真人专家」名单其实只有 4 条种子，而且角色和它自带的 4 个 AI 评审员完全重复；`selectedIds` 分支查 `experts WHERE is_active`（旧表没这个列，必报错）。现在两条分支都走模块。
- `ReviewConfigPanel` 一直拿不到 `angle=reader` 的专家（录入页只能选 challenger / expander / synthesizer），实际上常年显示的是内置的 10 个模拟读者画像；切换后若库里有 `reader_rep` 专家会优先显示，否则行为不变。
- 一个没查清的现象：单测里把 `authenticate` mock 成 `vi.fn()` 时 fastify `inject` 会挂住，换成普通 async 函数就正常。该测试用后者，原因待查，先记在这里。
- 清单脚本对专家组的预设改为「并入（Phase 5 搬目录）」，`legacy-inventory.md` 已重新生成：路由 39 文件 / 395 条，services 103，页面 134。

### 2026-12-09 · 盘点与立项

- 完成架构盘点，结论写入 [007-engineering-closure.md](./007-engineering-closure.md) §1。
- 本机实测：`tsc --noEmit`（api / webapp）通过；`tests/unit` 193 文件中 1 个失败（`module-contracts.test.ts`，跨模块 import 2 处、跨模块 SQL 写表 2 处，均在 `ceo/rooms/`）。全量 `vitest run` 另有 48 个文件因连不上本机开发库失败（默认角色 `scubiry` 不存在），归入 G0.3。
- G0.4 完成：根文档四份重写并归档旧版。
- G2.1 完成：判据——`src/routes/` 40 个文件、`src/services/` 104 个全部出现在清单里，每个页面能对应到路由文件或标为未挂载。数字比计划里写的（34 / 56）多，是因为计划写时没算子目录。最大发现：旧壳整体 90 天 0 提交，其中 v2.0 专家和 LangGraph 两组前端 0 引用。
- G1.4 完成（l 行除外）：Phase 1 收口。判据——根目录只剩 README、AGENTS、DEPLOY、CHANGELOG、pm2 配置、`start-dev.sh`；仓库里不再有备份、压缩包、浏览器调试产物、写死他人机器路径的脚本。
- G1.4 清单已列（见待用户决定第 3 条）。只先做了一件不需要判断的事：`deploy/backup/` 停止跟踪——那是 130MB 的真实数据库导出，和 wiki 一样属于「运行期数据不进 git」，不是垃圾清理。其余等确认。
- G1.5 依赖部分完成：`bullmq`/`ioredis` 代码里只剩注释；`winston`/`ts-node` 零引用。depcheck 另报了 `@xmldom/xmldom`、`jsonrepair`、`pinyin-pro` 未使用，核对后是误报（depcheck 不认 `.js` 后缀的 ESM import），保留。
- G1.3 完成：`git ls-files data uploads api/uploads` 为空。没有按计划第 3 步改默认目录——那会让现在读 `data/content-wiki` 的部署瞬间「丢」数据，属于需要你在场做的迁移。
- G1.2 完成：判据——除登记的公开路由外一律需要登录；没有按「前端是否在用」区别对待，因为无认证的写操作和会花钱的端点（`PUT /api/llm/model-config`、`POST /api/llm/chat/completions`、`POST …/invoke`）不管有没有人调用都不该开着。守卫测试同时锁住两端：该认证的文件必须有钩子，公开路由必须没有（防止登记表失真）。`tests/unit` 197 文件 / 1458 用例。
- G1.1 完成（清单）：静态解析 `server.ts` 的 `register` 树（含 index.ts 再导出、`async function(instance)` 打包、`registerXxx(fastify)` 直调），793 条路由；与 grep 到的 824 处声明相差 31 = 未挂载 21 + standalone/workerDiagnostics 6 + `.route({})` 形式等。判定依据写在每条的「why」里，条件钩子（只在 `:id` 存在时 authenticate）单独成表。
- G0.3 完成：原 `vitest run` 没有 config，unit + integration 一起跑，没库时 48 个文件报连接错误。现在两层分开。实测：未设变量时 `test:integration` 在 setup 处报错、0 个测试文件执行；设一个连不上的地址时错误是 `ECONNREFUSED 127.0.0.1:1`，证明没有回落到 `scubiry`。
- G0.1 完成：`module-contracts.test.ts` 由 2 失败转为全绿。做法：meeting-notes 拥有 `INSERT INTO mn_runs … SELECT … FROM claimed` 片段（`ceoRunInsertFromClaimed`），CEO 只提供自己的 `WITH claimed AS (UPDATE … RETURNING)`，行为与参数顺序不变。新增单测 `ceo-run-insert.test.ts`。复测 `tests/unit`：196 文件 / 1455 用例通过；`tsc --noEmit` 通过。

## 发现（不在本计划范围内，顺手记下）

- `modules/content-library/routes/{operations,topicCandidates,graphActions,goldQc,timelineRules,storylineEdits,infographic}.ts` 共 21 条路由没有被任何地方 `register`，是死代码还是漏挂载，交 G2.1。（G1.1 盘点发现）
- `/api/auth/oauth/:provider/start|callback` 无认证是设计如此（OAuth 入口），但需要确认 callback 有 state 校验。（G1.1）
- `sentiment.ts` 同时挂在 `/api/v1/sentiment` 和 `/api/v1/quality/sentiment`，两处都无认证。（G1.1）
- 静态解析踩到的坑：`// /api/auth/*` 和 `'*/*'` 里的 `/*` 会被天真的注释正则当成块注释开头，吞掉后面几百行。脚本里用逐字符扫描规避。

- `start-dev.sh`、`api/ecosystem.config.cjs` 里的绝对路径指向另一台机器（`/Users/scubiry/...`、`/Users/行业研究/...`）；`api/ecosystem.config.cjs` 写死 node 解释器路径。归入 G1.4 清单。
- `connection.ts` 默认 `DB_USER='scubiry'`，`db/config.ts` 默认 `app_user`，两处不一致。归入 G4.1。
- `content-library` 有 `standalone.ts`，`meeting-notes` 也有，可能绕过 `server.ts` 单独起服务，需在 G1.1 确认其认证状态。
- `RunEngine.reapPriorOrphans`（`meeting-notes/runs/runEngine.ts`）启动时把本机所有开始超过 30 秒的 running run 标成失败，不看执行进程是否还在：API 重启会误标同机 worker 正在执行的 run。已修（`fix/startup-reap-live-pid`）：按 `metadata.apiPid` 核实执行进程是否存活，仍在执行的不收，交给心跳超时的常规回收；没记进程号的旧行按原规则处理。
