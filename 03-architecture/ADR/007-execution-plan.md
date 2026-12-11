# ADR-007 实施计划：工程收口与范围治理（分阶段 · 逐 goal 推进）

> 决策依据：[007-engineering-closure.md](./007-engineering-closure.md)（含 2026-12-09 盘点基线）
> 目标依据：[WHY v2.0](../../WHY.md)（已冻结）
> 进度记录：[007-execution-progress.md](./007-execution-progress.md)（每个 goal 完成后更新）
> 并行主线：[ADR-006 执行计划](./006-execution-plan.md) · [租户隔离线](./006-tenancy-track.md)（不变，本计划不重复实现）
> 创建：2026-12-09

---

## 0. 怎么用这份计划（目标模式）

每次只推进一个 goal。启动语：

```text
按 03-architecture/ADR/007-execution-plan.md 执行 <Goal 编号>。
先读进度文件确认前置 goal 已完成，再按该 goal 的「步骤 / 验收」执行，完成后更新进度文件并提交。
```

每个 goal 的字段：**前置**、**范围**、**步骤**、**验收**、**不做**。

标记说明：
- `🧑` 需要用户参与：做决定或确认破坏性操作。
- `🗄` 需要在本地开发库执行迁移。
- `🔒` 涉及认证、隐私或安全，合并前必须由用户确认。

执行规则沿用 [ADR-006 执行计划 §2](./006-execution-plan.md#2-执行规则) 第 1–9 条；"必须停下来问用户"沿用其 §3。补充两条：

10. **本计划不新增面向用户的功能**。发现缺口先记入进度文件"发现"，不顺手实现。
11. **删除类操作先列清单、后执行**：清单写进进度文件，经 `🧑` 确认后再删。

---

## 1. 待用户决定（启动前）

1. 是否接受"冻结新功能，直到主链路被真实使用"（ADR-007 §5 第 1 条）。
2. 私有数据是否重写 git 历史（G1.3 时再问，可先只做基线清零）。

未决定时按预设推进：第 1 条**不强制**，但新功能不得写进 `src/routes/`、`src/services/` 旧壳。

## 1.1 范围收窄（2026-12-09，用户确认）

G3.2 完成后复盘剩余 9 个 goal。判断标准：**有真实事故或真实代价撑着的才做；只是"更整齐"的改成棘轮或不做。**

| Goal | 处置 | 依据 |
|---|---|---|
| G3.3 模块迁移纳入账本 | **做（收窄）**：去掉原步骤 3（`setupMVPSchema` 导出 `000-baseline.sql` + 新老库结构对比）；加 runner `--database` 参数与目标库名打印；下线 v42–v45 四组死路由 | 启动全量重跑迁移出过两次事故：`2128e8fc`（启动 DDL 锁表把 API 挂死）、`4743dae2`（视图重建失败启动不了）。新库初始化目前没人用，`setupMVPSchema` 保留照跑 |
| G3.4 清理旧迁移目录 | **做** | 成本低；旧文件误导过 G3.1 的盘点 |
| G4.1 配置集中与校验 | **收窄为棘轮**：只对关键配置（数据库、认证密钥、LLM key）做启动校验，缺失即失败；`process.env` 194 处只减不增；不搬存量、不重排 `.env.example` | 单机部署，存量搬迁无收益 |
| G4.2 日志统一 | **收窄为棘轮**：`console.*` 1,901 处只减不增，`modules/`、`kernel/` 零新增；不做 logger 注入、`x-request-id`、`/health degraded` | 全量替换是体力活，单机系统收益接近零 |
| G4.3 LLM 成本可观测盘点 | **做**（纯文档） | 批量会议分析费钱、撞过 Kimi 429 |
| G5.1 `server.ts` 拆分 | **收窄为后半**：只做定时任务注册表 `jobs/registry.ts`（每项标注 API / worker 进程）；路由注册不拆，`server.ts ≤ 200 行`验收取消 | `c578e376` 修过 worker 进程误跑定时任务；现在两台机器跑 worker |
| G5.2 旧壳归属 | **收窄为棘轮**：只加规则 `modules/**`、`kernel/**` 不得新增 import `routes/`、`services/`；35 个文件不搬 | 纯搬家，改大量 import，用户无感 |
| G5.3 巨型文件棘轮下调 | **不做**（作为独立 goal） | `meeting-notes/router.ts` 两个月改 20 次，改到哪块顺手拆哪块；`ContentLibraryEngine.ts` 两个月改 2 次，拆了没人受益。现有 `file-size-guard` 上限保持 |
| G5.4 `as any` 棘轮 | **做**（并入下面的棘轮提交） | 只是一条测试 |

执行顺序：**G3.3 → G3.4 → G5.1（定时任务注册表）→ G4.3 → 棘轮合并提交（G4.1 / G4.2 / G5.2 / G5.4 一个提交）**。做完 ADR-007 收尾。

下文各 goal 的原始描述保留作记录，与本节冲突时以本节为准。

---

## 2. 基线（2026-12-09，`main @ ccdcb074`）

| 项 | 基线 |
|---|---|
| `tsc --noEmit`（api / webapp） | 通过 |
| `tests/unit` | 193 文件，192 通过，**1 失败**（`architecture/module-contracts.test.ts`，2 用例） |
| 跨模块内部 import 白名单 | 8 处 + **2 处未登记违规** |
| 跨模块 SQL 写表白名单 | 5 处 + **2 处未登记违规**（均写 `mn_runs`） |
| 超 400 行文件（modules + kernel） | 49 |
| `console.*` | 1,901 |
| `as any` | 725 |
| 直接读取的 `process.env.*` 变量 | 194 |
| 被跟踪的私有数据文件 | `data/content-wiki` 5,817；`uploads/` 17 |
| CI 工作流 | 1（仅 Docker 构建推送） |
| 集成测试 | 需本机开发库；未配置时报连接错误而非跳过 |

---

## 3. Goals

### Phase 0 · 护栏变绿

**出口条件**：CI 在 PR 和 main 上跑 `tsc` + `tests/unit`；`tests/unit` 全绿；本地无库也能得到明确的"跳过"清单。

#### G0.1 修复跨模块契约违规
- **前置**：无。
- **范围**：`api/src/modules/ceo/rooms/compass/atlasEvidence.ts`、`ceo/rooms/balcony/service.ts`、`ceo/rooms/war-room/sandbox-service.ts`、`meeting-notes/index.ts`、`tests/unit/architecture/module-contracts.test.ts`。
- **步骤**：
  1. `atlasEvidence.ts` 的 2 个 import 改走 `meeting-notes/index.ts` 公开接口；缺的接口在 `index.ts` 导出，不新开内部通道。
  2. `balcony/service.ts`、`war-room/sandbox-service.ts` 对 `mn_runs` 的写入，改走已有的 `ceo/pipelines/runQueue.ts`（在白名单内）或 meeting-notes 公开的入队接口。
  3. 白名单**不增加**。
- **验收**：`cd api && npx vitest run tests/unit/architecture` 全绿；白名单数量不变（import 8、SQL 写 5）。
- **不做**：清理白名单里的历史 13 处。

#### G0.2 CI 跑类型检查和单元测试
- **前置**：G0.1。
- **范围**：`.github/workflows/`。
- **步骤**：
  1. 新增 `ci.yml`：`pnpm install --frozen-lockfile` → `api` 与 `webapp` 各跑 `tsc --noEmit` → `cd api && npx vitest run tests/unit`。触发：PR 到 `main`、push 到 `main`。
  2. `docker.yml` 保持不变。
  3. 不引入 eslint（没有现成配置，列入 Phase 4 评估）。
- **验收**：Actions 页面两个工作流均通过；故意让一个测试失败时 CI 能拦截（验证后撤回）。
- **不做**：集成测试进 CI（需要测试库，见 G0.3）。

#### G0.3 测试分层：真库测试可识别、可跳过
- **前置**：无（可与 G0.1 并行）。
- **范围**：`api/tests/`、`api/package.json`、`api/README` 或 `04-development/testing.md`。
- **步骤**：
  1. 盘点 `tests/unit/**/*.db.test.ts` 及隐式连库的测试，迁到 `tests/integration/`，或在文件顶部 `describe.skipIf(!process.env.TEST_DATABASE_URL)`。
  2. 新增环境变量 `TEST_DATABASE_URL`，测试只认它，不回落到开发库的 `DATABASE_URL`；提供 `api/scripts/test-db-up.sh` 用 Docker 起一个一次性 PG（含 pgvector）。
  3. `npm test` = `vitest run`（未设变量时跳过并打印清单）；`npm run test:integration` = 需要变量，未设则直接报错退出。
  4. 写 `04-development/testing.md`：三种跑法、如何起测试库。
- **验收**：未设 `TEST_DATABASE_URL` 时 `cd api && npm test` 全绿且跳过数与盘点清单一致；设了之后集成测试跑通。
- **不做**：改测试内容；补新测试。

#### G0.4 根文档与现状对齐 ✅（2026-12-09 已随本计划完成）
- 重写 `Agents.md`、`CLAUDE.md`、`README.md`、`PROJECT_STATUS.md`，旧版归档到 `07-archive/`。
- **验收**：四个文档里没有 v1 流水线的内容、没有失效的绝对路径；`PROJECT_STATUS.md` 指向 ADR-006 / ADR-007 进度文件。

---

### Phase 1 · 认证、隐私与仓库卫生

**出口条件**：所有路由有明确的认证状态；私有数据不再被 git 跟踪；仓库里没有 `.bak`、备份导出和一次性脚本。

#### G1.1 未认证路由盘点 🧑
- **前置**：Phase 0。
- **范围**：`api/src/routes/`、`api/src/modules/*/routes`、`api/src/server.ts`、`webapp/src/`。
- **步骤**：
  1. 写只读脚本 `api/scripts/audit/route-auth-inventory.ts`：遍历所有路由注册点，输出 `03-architecture/route-auth-inventory.md`：方法、路径、归属（内核 / App 1–4 / v1 遗留）、是否有 `authenticate`/`preHandler` 保护、前端是否调用（`webapp/src` 全文搜索）、是否被脚本或外部 CLI 调用。
  2. 对每条未保护路由给出建议：加认证 / 保持公开（说明理由）/ 随 G2 下线。
  3. 交用户确认。
- **验收**：清单覆盖全部约 839 条路由；用户逐条或逐组给出结论。
- **不做**：改代码。

#### G1.2 补齐认证 🔒
- **前置**：G1.1。
- **范围**：G1.1 清单里标为"加认证"的路由文件、`api/src/middleware/auth.ts`、`api/src/services/apiCheck.ts`。
- **步骤**：
  1. 按确认结果给路由加 `authenticate`（显式传 `workspaceId` 的按 ADR-006 租户约定）。
  2. `NODE_ENV=production` 且 `ADMIN_API_KEY` / `COOKIE_SECRET` 未配置或等于默认值时，**拒绝启动**（接入已有的 `validateRequiredConfig`）。
  3. 每个改动至少一个测试：无凭证 401、有凭证行为不变。
- **验收**：清单里"加认证"项为 0；`tests/unit` 全绿；生产启动校验有测试。
- **不做**：移除 API Key 凭证（ADR-006 隔离线 T1 处理）；改会话机制。

#### G1.3 私有数据出库 🔒
- **前置**：Phase 0。
- **范围**：`.gitignore`、`data/content-wiki/`、`uploads/`、`api/src/lib/wikiRoot.ts`、`DEPLOY.md`。
- **步骤**：
  1. 确认 `WIKI_ROOT` 指向仓库外目录时全部读写路径正常（`MN_CLAUDE_WIKI_ROOT`、`CONTENT_LIBRARY_WIKI_ROOT` 的调用点逐个核对）。
  2. `.gitignore` 加 `data/content-wiki/`、`uploads/`；`git rm -r --cached` 这两个目录（本地文件保留）。
  3. 上传目录改为 `UPLOADS_DIR`（默认仓库外），`wikiRoot.ts` 的 fallback 同样移出仓库。
  4. `DEPLOY.md` 补"运行期数据目录"一节。
  5. 🧑 向用户报告：远端历史仍含这些文件；给出 `git filter-repo` 的步骤和影响，由用户决定是否执行、是否轮换可能出现在纪要中的凭证。
- **验收**：`git ls-files data uploads` 为空；新建会议上传后 `git status` 不出现数据文件；wiki 写入落在仓库外。
- **不做**：重写历史（除非用户在步骤 5 同意）。

#### G1.4 仓库垃圾清理 🧑
- **前置**：Phase 0。
- **范围**：仓库根目录、`deploy/backup/`、`api/src/**/*.bak*`、`api/src/providers/claude.ts.bak-*`。
- **步骤**：
  1. 列清单进进度文件：`.bak` 文件（13+1）、`_deploy-backup-*`、`*.zip`、`*.patch`、`deploy/backup/*.sql` 与 `*.tar.gz`、根目录一次性 `.mjs`/`.sh`（约 25 个）、`dashboard/` + `server.js`、`docs-site/`、`deploy/backup`。
  2. 每项标注：有引用 / 无引用、是否含数据、建议（删除 / 归档到 `07-archive/` / 保留）。
  3. 用户确认后执行；`07-archive/` 只收文档，不收二进制和数据库导出。
- **验收**：`git ls-files | grep -E "\.bak|\.zip|\.patch|backup"` 为空或每项都有"保留"理由；`tsc` 与 `tests/unit` 不受影响。
- **不做**：动 `skills/`、`onekeydeploy/`（有独立用途）。

#### G1.5 死依赖与死代码
- **前置**：G1.4。
- **范围**：`api/package.json`、`api/src/providers/`、`api/src/langgraph/`。
- **步骤**：
  1. 用 `depcheck` 或等价脚本列出未使用依赖，逐个核对后移除（已知：`bullmq`、`ioredis`）。
  2. `.bak` 源文件删除。
  3. `langgraph/`（4 个文件、`@langchain/*` 三个依赖）是否仍在用：查前端 `/lg-tasks` 路由和近 90 天提交，结论写入 G2.1 清单，本 goal 不删。
- **验收**：`pnpm install` 后 `tsc` 通过；`depcheck` 无未使用项，或每项有注释说明。
- **不做**：升级依赖版本。

---

### Phase 2 · v1 遗留冻结

**出口条件**：每个 v1–v7 时期的路由组和页面都有"冻结 / 下线 / 并入"的书面决定；冻结的组由测试守住。

#### G2.1 遗留清单与引用图
- **前置**：Phase 0。
- **范围**：`api/src/routes/`、`api/src/services/`、`webapp/src/pages/`、`webapp/src/prototype/`。
- **步骤**：
  1. 写只读脚本 `api/scripts/audit/legacy-inventory.ts`，输出 `03-architecture/legacy-inventory.md`：按功能组（v3.4 质量、v4.0 合规、v4.1 编排、v4.2 Stage3、v4.3 预测、v4.4 Copilot、v4.5 i18n、v2.0 专家、v5.x 流式、v2.2 情感、RSS、LangGraph、生产流水线）列出：路由文件与条数、对应 service、对应前端页面与 `App.tsx` 路由、是否被 4 个 App 或内核调用、近 90 天提交数、数据库表。
  2. 每组给建议：冻结 / 下线 / 并入某 App。
- **验收**：清单覆盖 `src/routes/` 全部 34 个文件和 `src/services/` 全部 56 个文件；每个前端页面能对应到一个组或标记为"v2 在用"。
- **不做**：改代码。

#### G2.2 逐组决定 🧑
- **前置**：G2.1；与 ADR-006 P5.5（旧引擎退役）合并为同一次决定。
- **步骤**：用户对每组给出结论，记入进度文件"预设决定"表。
- **验收**：每组都有结论。

#### G2.3 冻结执行
- **前置**：G2.2。
- **范围**：G2.2 标为"冻结"的文件、`tests/unit/architecture/`。
- **步骤**：
  1. 冻结文件头部加 `/** @frozen ADR-007 G2.3：只修 bug，不加路由 */`。
  2. 新增契约测试 `frozen-legacy.test.ts`：冻结文件不得新增路由声明、行数只减不增；`src/routes/`、`src/services/` 下不得新建文件。
  3. 前端：冻结页面从主导航移除，路由保留（直接链接仍可访问），页面顶部加"已冻结"提示。
- **验收**：契约测试全绿；手动注入一条新路由时测试失败（验证后撤回）。
- **不做**：删代码。

#### G2.4 下线执行 🧑
- **前置**：G2.2；G2.3。
- **范围**：标为"下线"的组。
- **步骤**：每组一个提交：删路由注册、路由文件、service、前端页面与 `App.tsx` 路由、`openapi.yaml` 对应路径；数据表**不删**（登记到进度文件，交给 ADR-006 P5.5 的删表流程）。
- **验收**：每组下线后 `tsc`、`tests/unit` 全绿；`webapp` 构建通过。
- **不做**：删表、删列。

---

### Phase 3 · 迁移账本统一

**出口条件**：一个 runner、一套连续编号、一张账本表；启动只跑未应用的迁移。

#### G3.1 迁移来源盘点
- **前置**：Phase 0。
- **步骤**：写 `database/MIGRATIONS.md`：列出 6 个来源（`connection.ts` 的 `setupMVPSchema`、`db/migrations`、三个模块的 `migrations/`、`api/migrations`、`database/*.sql`、根目录 `schema.sql`）各自的文件数、执行时机、是否有编号冲突、是否幂等。
- **验收**：文档与 `find` 结果一致。

#### G3.2 单一 runner 与账本表 🗄
- **前置**：G3.1。
- **范围**：`api/src/db/`。
- **步骤**：
  1. 迁移 `053-kernel-migrations.sql`：`kernel_migrations(version, name, checksum, applied_at)`，主键 `version`。
  2. 新 runner：读 `api/src/db/migrations/*.sql`，按文件名排序，跳过账本里已有且校验和一致的条目；校验和不一致时报错并停下。
  3. 首次运行：现有全部文件登记为已应用（不重跑）。
  4. 编号规则：从 `053` 起连续；现有重复编号文件不改名。
- **验收**：本地库执行两次，第二次 0 条执行；篡改一个已应用文件的校验和时 runner 拒绝启动。
- **不做**：迁移模块目录里的文件（G3.3）。

#### G3.3 模块迁移纳入账本 🗄
- **前置**：G3.2。
- **步骤**：
  1. meeting-notes（49）、content-library（32）、ceo（19）的迁移按模块前缀纳入同一账本（`mn_049`、`cl_032`、`ceo_019` 这类带命名空间的 version），`ensure*Schema.ts` 改为调用 runner。
  2. 启动流程：只跑未应用的；不再每次启动重跑全部 `IF NOT EXISTS`。
  3. ~~`setupMVPSchema` 导出为 `000-baseline.sql`~~（§1.1 取消，`setupMVPSchema` 照旧每次启动跑）。
  4. runner 加 `--database`，输出打印目标库名（G3.2 收尾时演练误写活库的教训）。
  5. 下线 v42–v45 四组死路由（表从未存在）。
- **验收**：启动日志打印"applied 0, pending 0"；第二次启动模块迁移 0 条执行。
- **不做**：合并或重写历史迁移内容；新库从零初始化对比。

#### G3.4 清理旧迁移目录 🧑
- **前置**：G3.3。
- **步骤**：删除 `api/migrations/`、`database/*.sql`、根目录 `schema.sql`、`api/src/db/experts*.sql` 中已被账本覆盖的部分；`database/schema.md` 改为指向 runner 的说明。
- **验收**：`git ls-files | grep -E "migrations/|schema.sql"` 只剩 `api/src/db/migrations/` 与模块目录。

---

### Phase 4 · 配置与可观测

#### G4.1 配置集中与校验
- **前置**：Phase 0。
- **范围**：新建 `api/src/config/`、全部 `process.env` 读取点。
- **步骤**：
  1. 按域建 schema（db、llm、auth、meeting-notes、ceo、content-library、jobs），用 `zod` 校验，启动时一次性解析并打印脱敏摘要。
  2. 契约测试：直接读取 `process.env` 的位置数量只减不增（基线 194）；`src/config/` 以外新增读取即失败。
  3. `api/.env.example` 按同样的域分组，补齐缺失变量。
- **验收**：契约测试全绿；基线数字在进度文件中更新。
- **不做**：改变任何变量的默认值（发现可疑默认值记入"发现"）。

#### G4.2 日志统一
- **前置**：G4.1。
- **步骤**：
  1. 统一 logger：HTTP 走 Fastify logger，其余模块通过依赖注入拿 logger；启用 `genReqId` 并回写响应头 `x-request-id`。
  2. 契约测试：`console.*` 只减不增（基线 1,901）；`src/modules/` 与 `src/kernel/` 零容忍。
  3. 把 `console.warn('… 不影响其他服务')` 这类启动降级改为结构化日志 + 健康检查暴露降级状态。
- **验收**：契约测试全绿；`/health` 在调度器启动失败时返回 `degraded`。

#### G4.3 LLM 成本可观测盘点
- **前置**：G4.1。
- **步骤**：WHY 要求"每次运行的成本可观测、有上限"。盘点现有 token / 费用记录（`expert_invocations`、mn_runs、ceo l4 等），输出 `03-architecture/llm-cost-observability.md`：哪些调用路径有记录、哪些没有、上限在哪里强制。缺口登记为后续 goal，本 goal 不实现。
- **验收**：文档覆盖 `src/providers/` 全部 provider 与所有调用方。

---

### Phase 5 · 结构收口

#### G5.1 `server.ts` 拆分
- **前置**：G2.2（知道哪些路由组要留）、G4.1。
- **步骤**：
  1. 路由注册按归属拆到 `api/src/apps/{kernel,meeting,content,ceo,legacy}/register.ts`；`server.ts` 只保留启动顺序。
  2. 定时任务集中到 `api/src/jobs/registry.ts`，每项标注"API 进程 / worker 进程"，用一条注册表决定谁跑什么，替代散落的 `if (workerOnly)`。
- **验收**：`server.ts` ≤ 200 行；`tests/unit` 全绿；API 与 worker 两种进程启动后调度器清单与改造前一致（启动日志对比）。

#### G5.2 旧壳归属
- **前置**：G5.1、G2.3。
- **步骤**：`src/routes/`、`src/services/` 中被 4 个 App 或内核使用的文件迁入对应 `modules/<app>/` 或 `kernel/`；其余随 G2 的决定冻结或下线。
- **验收**：`module-contracts.test.ts` 新增规则：`modules/**` 与 `kernel/**` 不得 import `routes/`、`services/`。

#### G5.3 巨型文件棘轮下调
- **前置**：G5.2。
- **步骤**：`file-size-guard.test.ts` 的三个上限按季度下调（`meeting-notes/router.ts` 5074 → 4000、`ContentLibraryEngine.ts` 3000 → 2500、`runEngine.ts` 2929 → 2400 为第一期目标）；400 行软告警清单从 49 减到 25 以下。
- **验收**：上限更新后测试全绿。

#### G5.4 `as any` 棘轮
- **前置**：G5.1。
- **步骤**：契约测试 `as any` 只减不增（基线 725），模块与内核内新增即失败。
- **验收**：测试全绿。

### Phase 6 · 分析质量

#### G6.1 会议议程项抽取（议题 ≠ 待办）
- **背景**：单场「议题脉络」由 L3 启发式聚类拼出，Stage 1 不抽议题；承诺 / 风险挂不上决议时各自成卡。样例会议 `86be6e1d` 出现 30 张卡，其中 14 张决议 / 立场 / 未决全为 0。
- **步骤**：
  1. Stage 1 提示词升 `stage1@v3`：新增 `agendaItems`（讨论的事情，名词短语），节点带 `topics`；承诺一条一件交付物；禁止按节点类型或纪要章节建议程项。解析、跨段合并、空议程项丢弃。
  2. Stage 4 校验议程项挂靠；Stage 1.5 落库（本场议程项表 + 节点→议程项关系，走现有关系表）。
  3. L3 `topicCluster` 有议程项时按议程项分组，未挂靠的进「其他」，不单独成卡；无议程项的旧会议保持现有聚类。
     议程项内区块不丢：背景事实（Stage 1 claims，**当前 Stage 1.5 跳过不落库，需补落库** + 假设）、决议与承接、各方立场
     （Stage 1 stances + 判断 + 张力观点 + 被否方案）、张力（独立区块）、未决与风险、行动项。Stage 3 的张力 / 判断 / 反事实
     先经关联决议继承议程项，否则按「文本相似度 + 引用轮次」挂靠（三场试跑 13/13 张力挂对），仍挂不上的进「其他」。
     验收加一条守恒：议题视图展示的节点数 = 本场节点总数。
  4. 用样例会议重跑验证；历史会议批量重跑另行决定（💰）。
- **命名**：会议内叫「议程项」，与知识库跨会议「议题」（`kind='topic', role='issue'`）区分；页面仍显示「议题脉络」。
- **验收**：样例会议卡片数明显下降、无 0/0/0 空卡；解析 / 合并 / 聚合 / 旧数据回退有单测；`tsc` 通过。

#### G6.2 逐字稿 + 纪要互补
- **背景**：同一场会常有逐字稿和会后纪要两份文档（`mn_meeting_same_as` 判为同一场）。现状只分析最长那份（一般是逐字稿），纪要被去重闸门跳过；纪要里会后补的结论、分工和整理者的口径全部丢失。逐字稿能抽出立场和原话，纪要抽不出；纪要结构清楚、有会后补充。用户决定两份都用（2026-12-12）。
- **步骤**：
  1. Stage 1 仍只从逐字稿抽取，立场、原话、轮次定位都以逐字稿为准。
  2. 新增一次「纪要对账」调用（`summary-reconcile@v1`）：纪要逐条对照骨架，分为已覆盖 / 纪要补充 / 说法矛盾三类；纪要原文片段必须能在纪要里找到。
  3. 纪要补充落为节点，标来源「纪要」（不当作会上发言）；说法矛盾记到对应节点的待复核原因。
  4. 议题页对纪要补充显示「纪要补充」标记。
  5. 用库里 3 组逐字稿 + 纪要先离线试跑，再正式重跑。
- **验收**：试跑三组的补充条目抽查无捏造、与已有节点不重复；矛盾条目可读；纪要补充不进入立场；单测覆盖解析 / 原文校验 / 落库；`tsc` 通过。

---

## 4. 依赖总览

```text
G0.1 → G0.2
G0.3（独立）
Phase 0 → G1.1 (🧑) → G1.2 (🔒)        Phase 0 → G1.3 (🔒) → G1.4 (🧑) → G1.5
Phase 0 → G2.1 → G2.2 (🧑, 与 ADR-006 P5.5 合并) → G2.3 → G2.4 (🧑)
Phase 0 → G3.1 → G3.2 (🗄) → G3.3 (🗄) → G3.4 (🧑)
Phase 0 → G4.1 → G4.2 ;  G4.1 → G4.3
G2.2 + G4.1 → G5.1 → G5.2 → G5.3 ;  G5.1 → G5.4
```

- Phase 1、2、3、4 互不依赖，可以按需穿插；建议顺序 **1 → 2 → 3 → 4 → 5**。
- 每完成一个 Phase，回到 [ADR-006 执行计划](./006-execution-plan.md) 推进一个待办 goal。
- 租户隔离线 T1 的输入来自 G1.1 的路由清单。

---

## 5. 规模估计

| Phase | goal 数 | 估计 | 主要风险 |
|---|---|---|---|
| 0 | 4（G0.4 已完成） | 小 | 无 |
| 1 | 5 | 中 | G1.3 历史重写需所有协作者重新克隆；G1.2 可能影响脚本或 CLI 调用 |
| 2 | 4 | 中 | 下线判断依赖用户对使用情况的了解 |
| 3 | 4 | 大 | 新老库结构对比可能发现漂移，需逐条解释 |
| 4 | 3 | 中 | 配置迁移面广，靠棘轮测试兜底 |
| 5 | 4 | 大 | `server.ts` 拆分涉及两种进程的启动行为 |
