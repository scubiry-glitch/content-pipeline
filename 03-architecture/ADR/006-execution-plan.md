# ADR-006 实施计划：统一模块化架构（分阶段 · 逐 goal 推进）

> 设计依据：[006-unified-modular-architecture.md](./006-unified-modular-architecture.md)（重点看 §4.4、§5、§7 评审意见）
> 目标依据：[WHY v2.0](../../WHY.md)（已冻结）——多位超级个体的云端 SaaS，先打通"会议 → 账本 → 规划"
> 进度记录：[006-execution-progress.md](./006-execution-progress.md)（每个 goal 完成后更新）
> 租户隔离线：[006-tenancy-track.md](./006-tenancy-track.md)（独立推进；第二个真实用户 / 私有部署上线前必须完成）
> 前置：ADR-005 已全部完成（G4.5 ✅，staged 已合入 main，见 [005-execution-progress.md](./005-execution-progress.md)）
> 创建：2026-12-07

---

## 0. 怎么用这份计划（目标模式）

每次只推进一个 goal。启动语：

```text
按 03-architecture/ADR/006-execution-plan.md 执行 <Goal 编号>。
先读进度文件确认前置 goal 已完成，再按该 goal 的「步骤 / 验收」执行，完成后更新进度文件并提交。
```

每个 goal 都写成可以单独执行的样子，包含这些字段：
- **前置**：哪些 goal 必须先完成。
- **范围**：会动哪些目录。
- **步骤**：要做的事。
- **验收**：可以用命令或测试检查的完成标准。
- **不做**：明确排除在外的事，防止范围膨胀。

标记说明：
- `🧑` 需要用户参与：做决定、人工抽样，或确认破坏性操作。
- `💰` 允许调用真实 LLM，单个 goal 最多处理 5 场会议。
- `🗄` 需要在本地开发库执行迁移。

---

## 1. 与 ADR-006 §5 原路线图的差异（及理由）

| 调整 | 原路线 | 本计划 | 理由 |
|---|---|---|---|
| ① 加 Phase 0 | 直接从 Iteration 1 开始 | 先做 §7.3 的 Iteration 0（隔离守卫、outbox、解环、基线） | 评审第 2、4 条是后续所有功能的地基 |
| ⑤ 租户隔离拆成独立线 | Iteration 0/1 内完成 fail-closed、`app_user`、8 张表补齐 | 主线只留守卫测试 + 编码约定；重活放进 [006-tenancy-track.md](./006-tenancy-track.md)，以「第二个真实用户 / 私有部署之前」为硬门槛 | WHY 只规定隔离必做、没规定时间；现在只有一个用户，提前做挡不住真实风险，却会拖住主链路（2026-12-07 用户确认） |
| ② 账本→规划提前 | Iteration 3 = App 2 图谱，Iteration 4 = App 3 融合 | **Phase 3 = 账本 → 规划闭环（只依赖 App 1 数据）**；Phase 4 = App 2 图谱；Phase 5 = 因果、QC、退役 | WHY 已确认的决策第 3 条：先打通"会议 → 账本 → 规划"主链路 |
| ③ 默认模式试点前移 | G4.5 后直接退役旧引擎 | Phase 1 加入 staged 试点 + L2 抽样（`🧑`），旧引擎退役放到最后一个 Phase | G4.5 报告建议先试点再切换；L2 填充率 0–10.9% 仍需验证 |
| ④ App 4 内容生产 | Iteration 4 顺带 | 不进本计划，单列后续 | WHY：内容生产排在后面 |

---

## 2. 执行规则

1. **一次一个 goal**：从进度文件里第一个未完成、且前置都已满足的 goal 开始。完成的标准：验收全部通过，已提交，进度文件已更新。
2. **工作区与分支**：
   - 主检出 `/Users/oz/website/content-pipeline` 在 `main` 上，并且有和本计划无关的未提交改动，**不要在主检出上开发**。
   - 每个 Phase 从 `main` 开一个 worktree，路径 `/Users/oz/website/content-pipeline-adr006`，分支 `feat/adr006-p<N>`。
   - Phase 的出口条件全部满足后，再由用户决定是否合入 `main`。
3. **TDD**：
   - RED → GREEN → REFACTOR。单测里的 LLM 一律 mock；DB 也 mock，标明是集成测试的除外。
   - 常用命令：`cd api && npx vitest run tests/unit/<目录>`；全量用 `cd api && npm test`。
4. **基线不回退**：P0.0 记录全量测试基线，之后的 goal 只能保持或提升基线。
5. **迁移**：
   - 编号接在对应目录现有的最大编号之后，必须幂等（`IF NOT EXISTS` / `CREATE OR REPLACE`），并附手写回滚注释。
   - 只在**本地开发库**执行，执行两次验证幂等。
   - 迁移只加不删：删表、删列放到 P5.x，并且需要 `🧑` 确认。
6. **提交**：
   - 每个 goal 一个提交，格式 `feat|fix|test|refactor|docs: <subject>`。
   - 正文写明改动、测试数，以及 `Relates: 03-architecture/ADR/006-execution-plan.md#<goal>`。
   - 末尾加 `Co-Authored-By`。
   - **不 push、不开 PR**，除非用户要求。
7. **护栏**（ADR-006 §4.3，P0.9 之后由测试强制执行）：
   - 新业务逻辑不写进 `meeting-notes/router.ts`、`runEngine.ts`、`ContentLibraryEngine.ts`。
   - 新文件超过约 400 行就拆分。
   - 不新增跨模块 import 内部文件。
8. **复杂问题**：按 CLAUDE.md 的调试协议写 `DEBUG_LOG.md`；同一个 goal 修了 3 轮测试还不过，就停下来，把卡点写进进度文件。
9. **租户约定（隔离线完成前，防止欠账变多）**：
   - 新建的业务表必须有 `workspace_id NOT NULL`，并 `ENABLE` + `FORCE ROW LEVEL SECURITY`、按现有写法建策略（P0.1 守卫测试强制）。
   - 新代码显式传 `workspaceId`：事件载荷、后台任务入参、repo 函数签名都要带；查询里显式按 `workspace_id` 过滤，不依赖 RLS。
   - 不开放给第二个真实用户、不交付私有部署，直到 [租户隔离线](./006-tenancy-track.md) 全部完成。

## 3. 必须停下来问用户的情况

- 删表、删列、删用户数据、改动非本地环境、force push。
- 需要改 `WHY.md` 或核心文档（功能需求、API 契约）。
- 任何会让第二个真实用户的数据进入系统的操作，而租户隔离线尚未完成。
- 标了 `🧑` 的 goal。
- 遇到下面「预设决定」没有覆盖的产品决策。
- 每个 Phase 结束时，确认出口条件并决定是否合入 `main`。

## 4. 预设决定

| 问题 | 预设 |
|---|---|
| 应用连库角色 | 新建非超级用户 `app_user`，不设 `BYPASSRLS`；迁移继续用 owner 角色执行。**在隔离线 T4 执行**，主线期间维持现状 |
| RLS 策略在未设置 workspace 时 | **拒绝**（fail-closed）。系统级任务显式切到 owner 连接，并记审计日志。**在隔离线 T4 执行** |
| 事件总线 | Postgres 事务性 outbox + 轮询（每 1–2 秒），LISTEN/NOTIFY 只用来唤醒；消费方按 `(event_id, consumer)` 幂等 |
| 写锁 | `pg_advisory_xact_lock(hashtext('mn:'||workspace_id))`，替代进程内的 `workspaceLock` |
| `mn_relations` 的归属 | 归 `kernel`，各 App 只能写自己命名空间（`mn.*` / `ceo.*` / `content.*`）的边，由写入接口校验 |
| `content_facts` 的写入 | 只有 App 2 的 `ingestFacts()` 能写；App 1 调用这个接口 |
| 现有的 16 处跨模块内部 import | 记入白名单作为技术债，契约测试采用"只减不增"（ratchet） |
| 公共主体的私有别名 | 存到租户私有的 `content_entity_aliases(workspace_id, entity_id, alias)`，不写回公共主体 |
| 前端 API | 新接口统一挂在 `/api/v1/...`；旧路由保持不动，不强制迁移 |
| 默认运行模式 | 维持现在的策略（重要会议 → cp，其余 → staged）；切换和旧引擎退役都要 `🧑` |

---

## 5. Goals

### Phase 0 · 地基（ADR-006 §7.3 Iteration 0）

> 出口条件：
> - 租户守卫测试在 CI 中运行，`KNOWN_GAPS` 只减不增；
> - API 与 worker 分进程部署时事件不丢；
> - App 1 不再 import CEO；
> - 契约测试已在 CI 中运行；
> - WHY 基线已填入。

**P0.0 基线与收口**
- 前置：无。
- 步骤：
  1. 建 worktree 和分支 `feat/adr006-p0`，把 `.env` 复制过去（不提交）。
  2. 跑全量测试，把通过数、失败数和失败用例名记入进度文件。
  3. 核对 ADR-005 的收尾项，在进度文件「待用户决定」里列出：默认模式切换、L2 抽样、`MN_PERSON_ROSTER`。
  4. 确认 ADR-005 的定时任务已经可以删除。
- 验收：进度文件里有基线记录。
- 不做：任何代码改动。

**P0.1 租户隔离盘点 + 自动守卫测试（RED）** 🗄
- 前置：P0.0。
- 范围：`api/tests/integration/tenancy/`。
- 步骤：
  1. 写一个测试，扫描 `information_schema` 和 `pg_class`：凡是不在全局白名单（系统表、公共字典）里的业务表，都必须有 `workspace_id NOT NULL` 列，并且 `relforcerowsecurity = true`。
  2. 把当前不合规的表列为 `KNOWN_GAPS`，这样测试先变绿；以后每补一张表就从清单里删掉一项。
  3. 输出一份盘点表：表名、所属模块、是否有 `workspace_id`、是否开了 RLS、策略是否 fail-open。
- 验收：
  - 测试通过；
  - 盘点表写进进度文件；
  - `KNOWN_GAPS` 至少覆盖 ADR §3.5 列出的 8 张表。
- 不做：修复（交给租户隔离线 T2–T4）。

> P0.2、P0.3 已移到 [租户隔离线](./006-tenancy-track.md)（T4、T1）。编号保留空位，避免改动下游引用。

**P0.4 事务性 outbox（kernel/events 雏形）** 🗄
- 前置：P0.1。
- 范围：新建 `api/src/kernel/events/`。
- 步骤：
  1. 新迁移建 `kernel_outbox(id, workspace_id, type, payload, created_at, available_at)` 和 `kernel_outbox_consumed(event_id, consumer, consumed_at)`。
  2. 实现 `publish(tx, event)`：和业务写入在同一个事务里提交。
  3. 实现 `subscribe(consumer, type, handler)`：轮询加 LISTEN 唤醒，用 `FOR UPDATE SKIP LOCKED` 取事件，handler 以载荷里的 `workspaceId` 为参数执行（隔离线 T1 会再包上 `withWorkspaceTx`），成功后写 `consumed`。
  4. 失败按指数退避重试，超过次数进死信状态。
  5. 载荷类型强制带 `workspaceId`。
- 验收（单测 + 集成测试）：
  - 事务回滚时事件不发出；
  - 两个消费进程并发时，同一事件只生效一次；
  - 进程被杀后重启能继续消费。
- 不做：迁移旧事件（交给 P0.5）。

**P0.5 事件迁移 + advisory lock**
- 前置：P0.4。
- 范围：`meeting-notes/adapters/pipeline.ts`、`content-library/adapters/pipeline.ts`、`runs/workspaceLock.ts`、`l3/propagation.ts`。
- 步骤：
  1. 把 `meeting.analyzed`、`relation.changed` 改由 outbox 发布。
  2. 两个模块各自 `new LocalEventBus()` 的地方保留同进程兼容的 shim，但实际走 outbox。
  3. `workspaceLock` 改成 `pg_advisory_xact_lock`，接口不变。
- 验收：
  - 集成测试模拟 API 和 worker 两个进程：A 发出 `relation.changed`，B 消费到并且只消费一次；
  - 原有 `workspaceLock` 单测全部通过；
  - 新增一个跨进程互斥用例。

**P0.6 解环：App 1 不再 import CEO**
- 前置：P0.5。
- 范围：`meeting-notes/l3/propagation.ts:29`、`ceo/l4/`。
- 步骤：
  1. 删掉 `import { markCeoL4Dirty } from '../../ceo/l4/dirty.js'`，App 1 只发 `relation.changed`。
  2. CEO 新增一个订阅者，消费 `relation.changed` 后调用 `markCeoL4Dirty`。
  3. 原来的同步断言改成"事件到达后 dirty 被标记"。
- 验收：
  - `grep -rn "ceo/" api/src/modules/meeting-notes` 没有 import；
  - CEO L4 单测和 propagation 单测通过。

**P0.7 `content_facts` 由 App 2 的写入接口负责**
- 前置：P0.6。
- 范围：`content-library/index.ts`（公开接口）、`meeting-notes/runs/persistClaudeFacts.ts`、`runs/staged/stage3.ts`。
- 步骤：
  1. App 2 暴露 `ingestFacts(tx, workspaceId, facts[], source)`，在接口里完成去重、实体解析和来源标注。
  2. App 1 的两处 `INSERT INTO content_facts` 改为调用这个接口。
  3. 写入行为保持等价，用快照测试对比改造前后的写入结果。
- 验收：
  - `grep -rln "INSERT INTO content_facts" api/src/modules/meeting-notes` 为空；
  - staged 和 legacy 的相关单测通过。

**P0.8 跨模块静态契约测试（ratchet）**
- 前置：P0.7。
- 范围：`api/tests/unit/architecture/`。
- 步骤：写三类测试。
  1. `modules/<A>/**` 不得 import `modules/<B>/**` 除 `index.ts` 以外的文件；把现存违规记入白名单，测试断言白名单只减不增。
  2. 各模块不得写其他模块拥有的表：用 SQL 字面量扫描 `INSERT|UPDATE|DELETE` 后面的表名前缀，对照表归属清单。
  3. `kernel/` 不得 import 任何 `modules/`。
- 验收：
  - 测试通过；
  - 白名单数量写入进度文件，16 处或者更少；
  - 故意加一条违规 import 时测试失败（手动验证后撤回）。

**P0.9 护栏测试：巨型文件只出不进**
- 前置：P0.8。
- 步骤：
  1. 测试断言 `meeting-notes/router.ts`、`runs/runEngine.ts`、`content-library/ContentLibraryEngine.ts` 的行数不超过当前值（只减不增）。
  2. 新文件的 400 行上限先给出警告清单，不让测试失败。
- 验收：测试通过，阈值写入进度文件。

**P0.10 WHY 基线补测** 💰 🧑
- 前置：P0.0。
- 步骤：
  1. 写度量脚本 `api/scripts/metrics/why-baseline.ts`，只读，测这几项：
     - 会后结构化结果的可用时间：用运行记录里 `created → completed` 的中位数；
     - 引文命中率；
     - 承诺被跟踪到明确状态的比例；
     - 跨会议关系数，以及待确认（proposed）的比例。
  2. "跨会议关系准确率"需要人工抽样：脚本输出 30 条 L2 关系的抽样表，交给用户标注（`🧑`）。
  3. "每周规划耗时"由用户自报。
- 验收：
  - WHY.md 成功标准表里的"待测"项填上实测值。这属于数据补充，不算 Why 变更（WHY 已确认的决策第 4 条）；
  - 脚本可以重复运行。

---

### Phase 1 · 共享内核 + 稳定契约（ADR-006 §5 Iteration 1）

> 出口条件：
> - `KNOWN_GAPS` 只减不增（清零交给租户隔离线 T2–T3）；
> - `kernel/` 成形，并且不依赖任何业务模块；
> - `/api/v1` 契约快照测试已建立；
> - staged 试点有结论。

**P1.1 建立 `api/src/kernel/`（搬家，不重写）**
- 前置：Phase 0。
- 步骤：
  1. 建 `kernel/{workspace,events,contracts,wiki}/`。
  2. 把 `withWorkspace`、`withWorkspaceTx`、advisory lock 搬到 `workspace/`；用 `kernel/workspace` 替代 `ceo/workspaceGuard.ts`。
  3. 把 P0.4 的 outbox 归到 `events/`。
  4. 旧路径保留 re-export，一个迭代后删除。
  5. 契约测试改成同时约束 `kernel/` 和 `modules/` 的依赖方向。
- 验收：全量测试不低于基线；P0.8 的契约测试覆盖 `kernel/`。

**P1.2 公共主体的私有别名表 `content_entity_aliases`** 🗄
- 前置：P1.1。
- 步骤：
  1. 新建 `content_entity_aliases(workspace_id NOT NULL, entity_id, alias)`，开 FORCE RLS（规则 9）。
  2. 公共主体的私有别名只写到这张表，不写回 `content_entities`。
  3. 读路径合并别名时显式按 `workspace_id` 过滤。
- 验收：
  - 别名泄漏测试：租户 A 给公共主体加的别名，租户 B 看不到；
  - 守卫测试通过（新表不进 `KNOWN_GAPS`）。
- 不做：给 content-library 原有 5 张表补 `workspace_id`（隔离线 T2）。

> P1.3 已移到 [租户隔离线](./006-tenancy-track.md)（T3）。

**P1.4 `ViewMeta` 降级契约 + `v_*` 追加列** 🗄
- 前置：P1.1。
- 步骤：
  1. 在 `kernel/contracts/viewMeta.ts` 定义 `{ source, freshness, display_state: 'ok'|'degraded'|'empty', quote_hit_rate?, proposed_relation_count? }`。
  2. 在 L3 `v_*` 视图**末尾**追加 `display_state` 和 `proposed_relation_count` 两列。
  3. App 1 的读接口返回 `meta`。
- 验收：
  - 视图迁移可以重复执行；
  - CEO 读取契约测试（`ceo-read-contract.test.ts`）通过；
  - 新增 ViewMeta 单测。

**P1.5 L4 增量：`memberHash` 跳过 + `dependsOnIds` 失效传播**
- 前置：P1.4，以及 P0.6（事件驱动）。
- 步骤：
  1. 算法：`memberHash = hash(按 ID 排序的输入节点和关系的版本)`。CEO L4 生成前先比对哈希，没有变化就跳过 LLM。
  2. L4 建议记录 `dependsOnIds`，收到 `relation.changed` 时只把受影响的建议标记为 dirty。
- 验收：
  - 单测覆盖三种情况：输入不变 → 0 次 LLM 调用；输入变化 → 只重算受影响的部分；依赖撤回 → 建议显示"依据已变化"。
- 不做：`classifyHybrid`（等真有使用场景时再做，见 P4.x）。

**P1.6 Stage 5 修复 + Wiki 原子写盘入内核**
- 前置：P1.1。
- 步骤：
  1. 修 G4.5 发现的问题：Stage 5 叙述 2/5 场不可解析。改成结构化输出或加宽松解析，失败时退回模板。
  2. 把 `wikiFrontmatter` 和原子写盘（先写临时文件再 rename）抽到 `kernel/wiki/`，App 1 和 App 2 共用。
- 验收：
  - fake LLM 喂 10 种畸形输出，都能降级成模板，不报错；
  - wiki 写盘中途被杀不留半截文件（单测模拟）。

**P1.7 `/api/v1` 稳定契约 + 跨域认证（为前端私有部署做准备）**
- 前置：P1.1。路由从认证上下文取 `workspaceId` 并显式传给 repo（规则 9）。
- 步骤：
  1. 新增 `/api/v1` 路由前缀，先收录前端主链路实际用到的接口：会议列表和详情、账本、CEO 房间读取。新路由文件独立存放。
  2. 用 OpenAPI 快照测试锁定 v1 的请求和响应结构。
  3. 认证支持 Bearer token 和可配置的 CORS 白名单。
- 验收：
  - 快照测试通过；
  - 前端用 `VITE_API_BASE` 指向不同的域，主链路能跑通（手动冒烟，记录在进度文件里）。
- 不做：迁移全部旧接口。

**P1.8 legacy 引擎物理隔离**
- 前置：P0.9。
- 步骤：
  1. 把 `oneshotRunner`、`claudeCliRunner`、`persistClaudeAxes`、`persistClaudeFacts` 移到 `runs/legacy/`，原路径保留 re-export。
  2. 契约测试禁止 `runs/staged/**` 和新代码 import `runs/legacy/**`。
- 验收：全量测试不低于基线；新增契约用例。

**P1.9 staged 试点 + L2 抽样验收** 💰 🧑
- 前置：P1.6。
- 步骤：
  1. 选一个 workspace（由用户指定），对新会议启用 staged。
  2. 积累至少 5 场会议后，运行 P0.10 的脚本输出 30 条 L2 抽样，交给用户标注。
  3. 对照 G4.5 报告的门槛：L2 准确率 ≥85%、Stage 5 不可解析 <10%、成本可接受（可以先试 2 路 Stage 3）。
- 验收：进度文件里写入试点结论，以及"是否切换默认模式"的用户决定。

---

### Phase 2 · App 1 视图体验（PRD-014；ADR-006 §5 Iteration 2）

> 出口条件：
> - 议题视图、人物单页、内联复核、数据源指示条都已上线；
> - 全部通过 `/api/v1` 访问；
> - 不新增 LLM 成本。

**P2.1 `meeting-notes/routes/` 拆壳 + 前端 `shared/` 骨架**
- 前置：Phase 1。
- 步骤：
  1. 建 `routes/{meetings,axes,scopes,review,topicBriefs,personDossier}.ts`，在 `router.ts` 里各只加一行注册。
  2. 前端建 `webapp/src/shared/`（ViewMeta 指示条组件、`appLinks.ts`、Workspace 上下文）和 `webapp/src/apps/meeting/`。
- 验收：`router.ts` 行数不增加（P0.9）；前端能构建。

**P2.2 议题优先视图：后端**
- 前置：P2.1。
- 步骤：
  1. 实现 `GET /api/v1/meetings/:id/topics` 和 `GET /api/v1/scopes/:id/topics`，聚合结构为：背景 → 决议 → 各方立场（论据 / 顾虑）→ 未决问题；每条带引文锚点和 `meta`。
  2. 只读 L1/L2 和 `v_*`，不调用 LLM。
- 验收：
  - 用固定数据做单测；
  - 空数据和降级数据返回 `display_state` 正确。

**P2.3 议题优先视图：前端**
- 前置：P2.2。
- 步骤：在会议 View A 和 Scope 页加"议题"tab，可以下钻到三轴，引文可以点击回到原话。
- 验收：浏览器手动冒烟（截图记录在进度文件）；组件对空数据和降级状态有防御。

**P2.4 人物单页（Person Dossier）：后端 + 前端**
- 前置：P2.1。
- 步骤：
  1. 实现 `GET /api/v1/people/:id/dossier`，返回这个人关切的议题、立场演变、承诺账本（兑现、逾期、取消），以及在哪些会议出现过。
  2. 前端放在 `apps/meeting/person/`。
- 验收：单测和手动冒烟都通过。

**P2.5 内联复核 + 数据源指示条**
- 前置：P2.3。
- 步骤：
  1. 在主视图里对 `unowned` / `proposed` 关系提供一键确认或拒绝，复用 ADR-005 G2.4 的复核接口。人工结果为 sticky，以后重跑不会覆盖。
  2. 三轴右侧加数据源指示条，显示引文命中率和降级状态。
- 验收：复核后重跑 staged，人工结果被保留（集成测试）。

---

### Phase 3 · 账本 → 规划闭环（App 3，只依赖 App 1 数据）

> 出口条件：
> - 每日和每周规划可以完全由账本数据生成；
> - 外发有门禁；
> - "每周规划耗时"有第二次测量。

**P3.1 每日焦点 / 每周复盘生成器**
- 前置：Phase 2，以及 P1.5。
- 步骤：
  1. CEO 新增 `planning/`，输入包括：逾期或即将到期的承诺、近期被推翻的决策、被证伪的假设、注意力分布（来自 tower）。
  2. 输出每日焦点 3–5 条、每周复盘草稿，每条都带依据 ID（`dependsOnIds`），并用 `memberHash` 做增量跳过。
- 验收：
  - 固定账本数据做快照测试；
  - 依据变化后被标记为 dirty（P1.5 的机制）。

**P3.2 保密分级 + 外发门禁**
- 前置：P3.1。
- 步骤：
  1. 节点和来源加 `confidentiality: public|internal|secret`，默认 `internal`。
  2. 所有外发通道（飞书推送、导出）统一经过 `kernel/egress` 门禁：`secret` 内容必须人工二次确认，并记审计日志。
- 验收：
  - 单测：`secret` 内容没有确认时，外发被拦截；
  - 审计表有记录。

**P3.3 飞书每日推送（经门禁）** 🧑
- 前置：P3.2。
- 步骤：通过定时任务和 outbox 推送每日焦点；用户确认推送目标和时间（按悉尼时间）。
- 验收：在测试群里收到一次推送（用户确认）。

**P3.4 规划页面（前端 `apps/ceo/planning`）**
- 前置：P3.1。
- 步骤：展示今日焦点、本周复盘、依据下钻（跳到 App 1 的议题或人物页）；依据已变化的条目显示提示。
- 验收：手动冒烟；复测 WHY 的"每周规划耗时"（`🧑` 自报）。

---

### Phase 4 · App 2 领域图谱与故事线（ADR-006 §5 Iteration 3）

> 出口条件：
> - 领域骨架、故事线、能力 × 项目矩阵上线；
> - App 1 ↔ App 2 双向深链；
> - `mn_topic_lineage` 的归属转移完成。

**P4.1 领域骨架 `domain › capability › concept`（不可变 UUID + `pinned`）** 🗄
- 前置：Phase 1。
- 范围：`content-library/taxonomy/`。
- 验收：
  - 改名不改 ID；
  - `pinned` 奠基文档不会被自动流程覆盖；
  - RLS 测试覆盖新表。

**P4.2 横切 Facet（`program / city / party`）+ 待确认主体队列** 🗄
- 前置：P4.1。
- 范围：`content-library/facets/`。
- 步骤：`content_entities` 中新出现、尚未确认的主体进入复核队列。
- 验收：单测通过；复核后主体状态正确流转。

**P4.3 多源轻量 L1 入库（含 `signalTier`）**
- 前置：P4.2。
- 步骤：对 PDF / DOCX / PPTX 做轻量抽取，并按 `signalTier` 分级。飞书和微信作为后续扩展，先留 adapter 接口。
- 验收：每种格式一个夹具文件，抽取单测通过。

**P4.4 `mn_topic_lineage` 归属转移方案 + 统一故事线引擎** 🗄 🧑
- 前置：P4.3，以及 P0.5（消费 `meeting.analyzed`）。
- 步骤：
  1. 先写归属转移方案（评审第 3 条），用户确认后再执行。
  2. 在 `storylines/` 实现故事线引擎。护栏：确定性 relabel、成员只增不减、人工精修受保护、防碎线 / 真异质桶。
- 验收：
  - 旧 lineage 数据迁移后条数一致；
  - 护栏单测通过。

**P4.5 能力 × 项目透视矩阵 + 双向深链 + 前端 `apps/knowledge/`**
- 前置：P4.4。
- 验收：
  - 矩阵接口有快照测试；
  - App 1 ↔ App 2 的深链可以往返跳转（手动冒烟）。

**P4.6 专家库 × 内容库跨源检索 + 共识 / 分歧图**
- 前置：P4.5。
- 验收：
  - 检索结果带来源和租户过滤；
  - 跨租户测试通过。

---

### Phase 5 · 因果、QC 与旧代码退役（ADR-006 §5 Iteration 4）

> 出口条件：
> - 7 维 QC 每日体检运行；
> - 旧引擎已退役（经用户确认）；
> - 代码库行数下降。

**P5.1 线内事件因果 A（确定性时序）**
- 前置：P4.4。
- 验收：单测覆盖时序推断与链式域 / 并列域的区分。

**P5.2 因果 B（LLM 机制解释，`memberHash` 缓存）+ 域级因果图** 💰
- 前置：P5.1。
- 验收：缓存命中时 0 次调用；最多处理 5 场会议的真实评估报告。

**P5.3 CEO 融合 App 2：矩阵空洞 + 外部研报事实 + 反馈闭环**
- 前置：P4.5，以及 Phase 3。
- 步骤：把专家反馈、`mn_model_hitrates`、`content_production_log` 联动起来。
- 验收：契约测试确认 CEO 只读 App 2 的公开接口和视图。

**P5.4 7 维 `pipelineQC` 每日体检卡（覆盖 App 1 + App 2）**
- 前置：P5.3。
- 步骤：纯代码、确定性评分，每天自动运行；结果入库，并在前端展示。
- 验收：
  - 每个维度都有单测；
  - 连续 3 天在本地运行有记录。

**P5.5 旧引擎退役（破坏性）** 🧑
- 前置：P1.9 已决定切换为 staged，并且已经观察 1–2 个周期。
- 步骤：
  1. 删除 `runs/legacy/`。
  2. 删除 `mn_cross_axis_links` 兼容层和 `mn_mental_model_hit_stats`。删表必须由用户逐项确认，并且先备份。
- 验收：
  - 全量测试不低于基线；
  - 行数减少量写入进度文件。

**P5.6 目录清理：合并 `lib/`、`libs/`、`utils/`；删除旧路径的 re-export**
- 前置：P5.5。
- 验收：契约测试通过；不存在悬空的 import。

---

### Phase 6 · 文档归档切到 Mac mini 链路（2026-12-10 用户新开）

> 背景：知识库文档原来走「vm46 `archive-ingest` 写 124 的 `author` 库 → 手动 `archive-import` 导进本机」。
> 本机 `archive_raw_records` 是 124 上那张表的旧副本，停在 2026-12-06，此后的新文档一份都没进知识库。
> Mac mini 上的 `feishu-archive` 链路（拉原件 → 笔记本抽取 → 发布）已经在跑，但每份文件都要人工定工作区，只发布了 3 份试点。
>
> 用户决定（2026-12-10）：
> - 以 Mac mini 链路为主。98wiki 默认进 `default`，99wiki 默认进 `99wiki`，可在系统设置里改。
> - 密级按 vm46 现有规则自动识别。
> - 抽取不能比 vm46 差，先照搬。
> - 文档分析（5W2H / 事实核查 / 共识地图 / 专家视角）要补。每日定时任务统一由 T3 线程 `9daa99ab`（会议纪要内容质量 QC）调度，系统里要有监控看板。
> - 补齐历史缺口。
>
> 出口条件：
> - 新文档无需人工，按设置自动进知识库，字段不少于 vm46 链路；
> - 文档分析每日自动补跑，监控看板能看到各环节积压；
> - 旧链路停用（经用户确认）。

**P6.0 两条链路逐项对照**
- 步骤：对照字段和能力（格式、去版本、标题规整、正文日期推断、密级、信号分、分析）；在两边都抽过的同一批原件上比较正文长度、标题、日期、密级。
- 验收：对照表和差距清单写进进度文件。

**P6.1 抽取照搬（本机 `archive-ingest-local`）**
- 前置：P6.0。
- 步骤：把 vm46 的 `extractText`、去版本、`inferBodyDate`、`documentMetadata`、密级关键词、信号分移植到 Mac mini 本机脚本，直接写 `archive_raw_records`（与 vm46 同表同口径）；`sync.py` 补齐 projects / wechat 来源。笔记本 v1 抽取（`feishu-extract-v1` + `publish.py`）不再是主路径，P6.7 下线。
- 验收：同一批样本上，正文、标题、日期、密级与 vm46 结果一致或更好，差异逐条说明。

**P6.2 系统设置「文档归档」**
- 内容：来源 → 工作区映射、默认密级规则、自动发布开关、暂缓名单、发布频率。存数据库，带审计。
- 验收：前端可改可读；`archive-import` 读这份设置。

**P6.3 按规则自动发布**
- 前置：P6.1、P6.2。
- 步骤：无人工决定时按设置自动定工作区和密级，人工决定优先；`Weekly/会议档案` 里的会议文件自动暂缓（按文件指纹与会议导入比对），不当文档重复导入。
- 验收：dry-run 清单经用户确认后开启。

**P6.4 文档分析补跑** 💰
- 前置：P6.3。
- 步骤：照搬 vm46 `archive-document-enrich.mjs` 的提示词与输出结构，跑在 worker 上；每日定时由线程 `9daa99ab` 调度并在该线程汇报。
- 验收：缺分析的文档数每天下降；失败可重试。

**P6.5 监控看板**
- 内容：原件 / 抽取 / 发布 / 分析各环节的计数、积压、失败、最近一次运行。
- 验收：页面数据与数据库、broker 计数一致。

**P6.6 补齐历史缺口**
- 前置：P6.3。
- 范围：2026-12-06 以后的新原件，以及 124 上有、本机没有的记录。
- 验收：缺口清零，或逐条列出未进的原因。

**P6.7 停用旧链路** 🧑
- 步骤：停 vm46 的采集与分析定时、不再运行本机 `archive-import`。保留代码和数据。
- 验收：经用户确认后执行；观察一个周期无回退。

**P6.8 新会议触发 CEO 房间刷新（P0.5 / P0.6 补漏）**
- 背景（2026-12-11 查 99wiki 董事会页全空时发现）：
  - `server.ts` 给会议模块传的是进程内 `LocalEventBus`，CEO 模块用的是自己的 `OutboxEventBus`。
  - 结果是 stagedRunner 发出的 `mn.relation.changed` 只在会议模块进程内广播：`kernel_outbox` 里从没出现过这个事件，CEO 的 `ceo_l4_dirty` 也收不到标记。
  - 每天 04:30 的自动刷新只处理被标记的项，所以任何工作区的新会议都不会让房间更新。
- 步骤：会议模块改用带 outbox 的总线（consumer 前缀 `meeting-notes`），`mn.relation.changed` 经 `kernel_outbox` 送达会议模块的 L3 传播和 CEO 的标记两个消费者；其余事件仍走进程内。
- 验收：单测证明会议模块发出的事件能被 CEO 的订阅收到；上线后新解析一场会，对应工作区出现 `ceo_l4_dirty` 行。

**P6.9 99wiki 六个房间补跑** 💰
- 前置：99wiki 转存的会议解析完（路由恢复由会议原件转存那条线负责）。
- 步骤：对 99wiki 调一次 `POST /api/v1/ceo/rooms/pulse/refresh`。
- 验收：六个房间都有结果，或被跳过的房间写明缺什么输入。

**P6.10 董事会读知识库非会议材料**
- 内容：发言提纲、汇报稿、督办清单等作为「口径」和「进展」来源；与会议去重；计作证据；没有董事名单时按「汇报对象」处理。用户 2026-12-11 已定这四点。
- 设计与拆分见 [006-p610-boardroom-kb.md](./006-p610-boardroom-kb.md)：P6.10a 公开接口取材料 → P6.10b 一致性审计接入 → P6.10c 前端 → P6.10d 💰 上线并对 99wiki 跑一次。

**P6.11 CEO 房间图优先**
- 内容：方向 / 协调 / 团队 / 各方四间房改为「结论横条 → 主图 → AI 审查详情 → 其余」。结论横条一行：审查的一句结论 + 纳入议程 + 跳到审查详情，取自 `/rooms/pulse`；审查块不再重复结论和议程按钮。主图：方向=战略星盘，协调=节奏脉搏（+透支预警），团队=阵型图（旁边兵棋推演、冲突温度计），各方=利益相关方热力图。董事会（唯一的图是董事关切雷达，没有董事时为空）和阳台不动。用户 2026-12-11 定。
- 验收：四间房顶部依次是横条、主图、审查；审查块里没有重复的结论与议程按钮；`npx vite build` 通过。

**P6.12 董事会房间优化（围绕「下次董事会我要带什么」）**
- P6.12a 收空块与重复：质疑声音没有任何董事关切时缩成一行入口；承诺面板只列董事承担 + 已逾期（与塔台同一判定），其余链到塔台；一页纸去掉内部编号（[MD13] / [MA20] / [main/…]）。
- P6.12b 带什么清单：由口径审查 + 该交代的承诺直接拼成，不调模型，可复制为文本；原简报收进「历史简报」。
- P6.12c 主图「口径 vs 现实」时间线：每处差异一行，空心点=当时怎么说、实心点=后来实际；数据取审查已有的带日期来源，证据新增 side 字段（旧结果靠 note 前缀兼容），不需要为 99wiki 重跑。
- P6.12d 💰 上线；Default 的审查是 P6.10 之前的（没有带来源的差异），重跑一次（1 次模型调用）让时间线有数据。
- 用户 2026-12-11 定：A + C + B，做完上线；「质疑声音按汇报对象抽关切」（D）以后再做。

**P6.13 协调房间主图换成承诺漏斗；节奏脉搏搬到方向房间**
- 背景：用户说「节奏脉搏 · 这周对吗」看不明白。实查：通栏后 SVG 被横向拉伸、无刻度；救火在 Default 近 8 周全是 0、支线不画；周按 `String(Date)` 字母排序（12 月排在 10 月前，「本周」实际是 10 月底）；99wiki 无记录、顶部空块；讲的是 CEO 时间分配，不回答协调房间「谁欠谁什么、卡在哪」。
- 内容：协调房间主图换成承诺漏斗（全部 → 具名责任人 → 有截止日 → 办结，第三级标逾期；与拖延的形状同一口径，`GET /tower/funnel` 实时、不调模型）；节奏脉搏搬到方向房间改为每周堆叠柱（主线 / 支线 / 救火，标小时、标周日期、缺的周留空、注明按会议时长估算）；接口修周排序并返回支线。
- 用户 2026-12-11 同意。

**P6.14 审查详情「上概览、下发现」**
- 背景：用户指出协调房间「承诺分布与责任人负载」左高右低。四间房（协调 / 方向 / 团队 / 各方）的审查详情都是左发现（带证据，高）右概览（矮）：实测左右内容高 600/384、617/453、363/223。
- 内容：概览挪到上方占满，发现按行分栏、同一行等高（共用 `.ceo-findings-stack`；协调房间责任人负载三列并排）；auto-fit 最小列宽改为 `min(Npx, 100%)` 防窄屏溢出。

**P6.15 承诺漏斗加信息量、承诺进出改日历热力图、规划台布局**
- 背景：用户反馈协调房间「承诺漏斗」信息量太少；「承诺进出」柱图不如原节奏热力图好看；规划台「今日焦点」太高、与右侧「本周复盘草稿」不对称。
- 内容：a) 漏斗每步标留存率、卡点标红；全账本办结 <5% 时「办结」不当卡点（多半没人勾）；右侧按会议月份拆开每月承诺的互斥去向（没落到人 / 没截止日 / 逾期 / 未到期 / 办结）+ 趋势句。承诺进出改两张「星期 × 周」日历热力图（近 26 周：会上新增；到期按逾期 / 宽限内 / 办结着色），只用日期。b) 规划台焦点全宽卡片网格，复盘 / 注意力 / 外发记录在下方一排。

**P6.16 阳台清净与反思提示口径**
- 背景：用户要求阳台以「反思和清净」为先。实测问题：同一事实（T+3 重提 6 次、沉默）在每周反思提示 / 三个问题 / 事实锚点 / 沉默列表里重复 3–4 次；每周反思提示把本人（赵一濛）写成交办对象并用守约率（办结几乎没人登记）评判；界面露出 selfPromiseProgress、anomalyScore、raised、anomaly=85.00 等字段名；「沉默 vs 发言」列别人的沉默；回答框离问题很远。
- 内容：首屏只留开场句 + 三个问题，回答框就地展开在所选问题下；事实锚点、本周事实提示、重新提问 / 入议程收进「依据」折叠；每周反思提示不再注入守约率、改 60–150 字第二人称并告知「你」是谁，出现本人姓名或守约率即拒收；三个问题 anchor 禁英文字段名（校验拒收）；沉默信号只列本人、显示会议名与异常分。上线后对两个工作区各重跑三个问题与每周反思提示（💰，固定 local-mac）。

## 6. 依赖总览

```text
P0.0 → P0.1 → P0.4 → P0.5 → P0.6 → P0.7 → P0.8 → P0.9
P0.0 → P0.10 (🧑)
Phase 0 → P1.1 ─┬→ P1.2
                ├→ P1.4 → P1.5
                ├→ P1.6 → P1.9 (🧑)
                └→ P1.7
          P0.9 → P1.8
Phase 1 → P2.1 ─┬→ P2.2 → P2.3 → P2.5
                └→ P2.4
Phase 2 + P1.5 → P3.1 ─┬→ P3.2 → P3.3 (🧑)
                       └→ P3.4
Phase 1 → P4.1 → P4.2 → P4.3 → P4.4 (🧑) → P4.5 → P4.6
P4.4 → P5.1 → P5.2 ;  P4.5 + Phase 3 → P5.3 → P5.4 ;  P1.9 + 观察期 → P5.5 (🧑) → P5.6
P6.0 → P6.1 ─┐
       P6.2 ─┴→ P6.3 ─┬→ P6.4 → P6.5
                      └→ P6.6 → P6.7 (🧑)
```

租户隔离线（独立）：P0.1 → T1 → T2 → T3 → T4 (🧑) → T5 (🧑)，可插在任意两个 Phase 之间；**第二个真实用户 / 私有部署之前必须完成**。

Phase 3 和 Phase 4 互不依赖。按 WHY 的优先级先做 Phase 3；人手允许时，P4.1–P4.3 可以并行。

## 7. 规模估计

| Phase | goal 数 | 估计 | 主要风险 |
|---|---|---|---|
| 0 | 9 | 中 | outbox 跨进程一致性；新代码漏传 `workspaceId`（靠规则 9 和代码评审） |
| 1 | 8 | 中 | staged 试点结论依赖用户标注 |
| 2 | 5 | 中 | 前端改动集中在 prototype 目录，扶正时注意别破坏现有页面 |
| 3 | 4 | 中 | 规划质量要靠用户主观评价，需要 `🧑` 反馈 |
| 4 | 6 | 大 | P4.4 的表归属转移 |
| 5 | 6 | 中 | 破坏性删除，逐项确认 |
| 6 | 8 | 中 | 抽取照搬要逐项对齐；自动发布前须 dry-run 确认；分析耗模型额度 |
| 隔离线 | 5 | 大 | T1 最容易漏掉后台路径；T2 唯一键改动可能和现有数据冲突（dry-run，逐条列出）；T4 由守卫测试和 `app_user` 冒烟兜底 |

**P6.17 会议详情 A/B/C 按任务重组：读 / 析 / 核**
- 背景（2026-12-12 用户反馈手机端）：A/B/C 源自 2026-04 原型的三套备选风格（Editorial / Workbench / Threads），同一份分析三种排法一起上线。张力、共识/分歧、关注点三处重复，常规纪要、新认知、观点对位两处重复；体征徽章分别跳到 A/B/C；B 的二级导航是左/中/右三栏而非内容。
- 内容（用户 2026-12-12 认同并要求直接做）：
  - A **读**（`/a`）：议题脉络 + 常规纪要。原 `?dim=tension|consensus|cross_view|focus_map|new_cognition` 跳转到 `/b` 对应 tab。
  - B **析**（`/b`）：张力 / 共识与分歧（含观点对位）/ 人物（信念线 + 关注点 + 新认知）/ 情绪，每个维度只出现一次，`?view=` 指定 tab。
  - C **核**（`/c`）：待复核（议题里的待复核与无主承诺）/ 参会人确认 / 原文（`?turn=` 定位）/ 质量（决策质量、会议代价、staged 运行详情）。
  - 体征徽章改为跳到对应视图与 tab；运行详情从外壳移入「核 · 质量」。分享页只显示读 / 析，`/c` 回落到 `/b`。
  - 路由字母不变，旧链接仍可用；原 B 工作台下线（文件删除另列清单待确认）。
- 验收：三个视图无重复维度；手机与桌面截图核对；`tsc`、相关前端测试通过，无新增失败；旧 `?dim=` 链接落到正确位置。

**P6.18 会议详情「问」：追问 + 专家栈 + 花名册合并**
- 背景（2026-12-12 用户）：原工作台「专家栈」与「追问此会」分开，追问只在析里有。追问依赖分析时的 Claude 会话，这个工作区 66 场会只有 1 场有；其余退回专家库 + DeepSeek。花名册人物要先手动生成画像、再导入专家库，才能被问到。
- 内容（用户要求一起做）：
  - 统一的「问」抽屉挂在成员会议详情外壳上，读 / 析 / 核顶栏都有入口；分享页不提供。
  - 回答者可多选（最多 4 位），同一个问题依次回答：本会（原文 + 分析）、本场参会人（模拟）、花名册里的人（模拟，依据人物档案）、专家库（按本场主题推荐）。模拟回答显著标注，存入知识库时也写明。
  - 就地入口：读的议题卡片、决策、承诺、纪要待办和风险；析的张力（预选双方）、观点对位（预选主张方与异议方）、人物；核的参会人；原文里选中一段后「就这段问」。
  - 后端新增 `GET /meetings/:id/ask/respondents`、`POST /meetings/:id/ask/stream`（新路由文件 `routes/meetingAsk.ts`），每次独立调用本机 Claude CLI（无会话、无工具、不读项目配置），原文放 system 最前以命中 prompt cache，进程内并发上限默认 2。
- 验收：API / webapp 相关测试与类型检查通过，无新增失败；真实数据跑通一次模拟回答；手机与桌面截图核对。
