# ADR-007：工程收口与范围治理

**日期**：2026-12-09
**状态**：已接受
**关联文档**：
- [WHY v2.0](../../WHY.md)（已冻结）：超级个体的知识管理与工作规划系统
- [ADR-006 统一模块化架构](./006-unified-modular-architecture.md) 与 [执行进度](./006-execution-progress.md)
- [ADR-006 差距分析（2026-12-08）](./006-gap-analysis-2026-12-08.md)
- [007-execution-plan.md](./007-execution-plan.md)（目标模式推进）· [007-execution-progress.md](./007-execution-progress.md)

---

## 0. 一句话结论

**仓库里住着两个产品**：WHY v2.0 冻结的"第二大脑 + 参谋部"，和 v1"内容生产流水线"的遗留。后者的代码、页面、路由、文档仍在被编译、注册和维护，却没有对应的当前需求。本 ADR 决定：**不推倒重写，先把护栏修好，再分阶段把遗留冻结、把底座收口**，让新工作只发生在 4 个 App 和内核上。

---

## 1. 上下文：2026-12-09 架构盘点基线

基准：`main @ ccdcb074`。以下数字均为实测，作为本 ADR 各 goal 的验收起点。

### 1.1 规模

| 维度 | 现状 |
|---|---|
| 后端 `api/src` | 715 个 TS 文件，172,416 行；`modules/` 约 10 万行（meeting-notes 39.8k、content-library 24.8k、ceo 18.5k、expert-library 14.3k，其中 6.3k 是内置专家数据） |
| 前端 `webapp/src` | 578 个文件，149,280 行；`App.tsx` 注册 166 条路由 |
| HTTP 路由 | 约 839 条，其中 `src/routes/`（v1–v7 旧壳）418 条 |
| 类型检查 | `api`、`webapp` 的 `tsc --noEmit` 均通过 |

### 1.2 需求角度

| 问题 | 证据 |
|---|---|
| 实现范围远超冻结范围 | WHY 定义 4 个 App；前端 100 多个页面里，Compliance、Prediction、Copilot、I18n、Orchestrator、Sentiment、HotTopics、RSS、LangGraph 任务等来自 v2–v7，无废弃标记，无使用方说明 |
| 隐私硬约束未落地 | git 跟踪 `data/content-wiki` 5,817 个文件（88 MB，含 2,529 个实体页、452 个来源页、一份 `.trash` 备份）和 `uploads/meeting-notes` 17 份会议纪要原件 |
| API 契约解耦未落地 | `openapi.yaml` 只描述 8 个 v1 路径；"稳定契约 `/api/v1`"实际只有 `routes/v1/` 下 4 个文件，其余数百条路由只是 URL 带前缀 |
| 新 App 的闭环未被真实使用 | `ceo_planning_items` ≈ 0 行；L2 跨会议关系 2 条；承诺终态率 1.6%（详见 ADR-006 差距分析） |
| 协作指南失效 | `Agents.md`、`CLAUDE.md`、`README.md`、`PROJECT_STATUS.md` 描述的是 v1 MVP 或另一台机器的目录 |

### 1.3 工程角度

| 问题 | 证据 |
|---|---|
| 护栏在 main 上是红的 | `module-contracts.test.ts` 2 个用例失败：`ceo/rooms/compass/atlasEvidence.ts` 直接 import meeting-notes 2 个内部文件；`ceo/rooms/balcony/service.ts`、`ceo/rooms/war-room/sandbox-service.ts` 直接写 `mn_runs` |
| CI 不跑测试和 lint | 只有 `docker.yml`；仓库没有 eslint 配置 |
| 未认证路由 | `streamingBlueTeam`、`streamingOutline`、`streamingSequential`、`communityTopics`、`langgraph`、`sentiment` 及 content-library 约 7 个路由文件无认证引用；`ADMIN_API_KEY` 未配置时回退硬编码默认值并赋予 `isSuperAdmin` |
| Schema 有 6 个来源 | `connection.ts` 内联 232 条 DDL；`db/migrations` 58 个文件且编号重复；三个模块各 49 / 32 / 19 个幂等迁移，每次启动全部重跑并抢表锁；另有 `api/migrations`、`database/*.sql`、根目录 `schema.sql` |
| 配置分散 | 194 个环境变量散落在 `process.env` 读取处，没有集中 schema |
| 可观测性弱 | 1,901 处 `console.*`，Fastify logger 基本未用；无 request id |
| 结构性债务 | 49 个文件超过 400 行；`meeting-notes/router.ts` 4,926 行；`ContentLibraryEngine.ts` 3,000 行（已顶到上限）；`server.ts` 622 行承担全部装配；`src/routes` 与 `src/services` 和 `src/modules` 职责重叠；725 处 `as any` |
| 死依赖与死代码 | `bullmq`、`ioredis` 在依赖里但未使用（队列实际是进程内 `queue-simple`）；13 个 `.bak` 文件被提交 |
| 仓库垃圾 | `_deploy-backup-*`、`*.zip`、`*.patch`、`deploy/backup/*.sql` 数据库导出、根目录 20 多个一次性脚本、另一套 `dashboard/` + `server.js`、`docs-site/` |
| 测试环境 | 集成测试直连本机开发库，无独立测试库；`tests/unit` 混有需真库的 `.db.test.ts`，连不上时报连接错误而非跳过 |

### 1.4 已经做对的部分（保持，不重做）

- `kernel/`（workspace、events、contracts、wiki、egress）方向正确。
- 事务性 outbox 已在用。
- 契约测试 + ratchet 的思路正确，问题只是 CI 没跑。
- ADR-006 的执行记录诚实、可核验。
- 租户隔离线的门槛设计（第二个真实用户 / 私有部署之前必须完成）正确，本 ADR 不改变它。

---

## 2. 决策

1. **新增 ADR-007 作为工程收口线**，与 ADR-006 主线并行推进，共用水位规则（见 §4）。范围是：修护栏、补认证、清理仓库、冻结遗留、统一迁移、收口配置与结构。
2. **遗留代码先冻结、后决定、再下线**：不直接删除。先出清单和引用图，由用户逐组决定"冻结 / 下线 / 并入模块"，再用契约测试把冻结状态固定下来。
3. **私有数据必须离开 git**：`data/content-wiki` 与 `uploads/` 基线清零，是否清理历史由用户决定。
4. **租户隔离仍在 ADR-006 租户隔离线执行**；本 ADR 的认证缺口盘点（G1.1）作为 T1 的输入，不重复实现。
5. **不新增面向用户的功能**，直到 ADR-006 的待用户项（P1.9 试点、P3.4 规划页实际使用）有结论。这是建议而非强制，见 §5 待用户决定。

---

## 3. 备选方案

| 方案 | 优点 | 缺点 | 结论 |
|---|---|---|---|
| A. 推倒重写，只保留 4 个 App | 代码量立刻减半 | WHY 明确"不推倒重写"；单人 + AI 无法承担；会丢掉仍在服务的数据路径 | 否 |
| B. 只修红灯，其余不动 | 成本最低 | 遗留继续稀释精力；隐私数据继续在仓库里；每个新功能都在错误的文档上生长 | 否 |
| **C. 分阶段收口**（本 ADR） | 每阶段可独立验收；不阻塞 ADR-006 主线；破坏性操作都有 `🧑` 关口 | 周期较长，需要纪律 | **是** |

---

## 4. 与 ADR-006 的关系

- **主线不变**：ADR-006 剩余 goal（P1.9、P3.3、P3.4、P4.5、P5.4、P5.5）按其执行计划继续。
- **先收口、后交替**：ADR-007 的 Phase 0（护栏）和 Phase 1（认证与隐私）优先完成，预计 1–2 周；之后每完成一个 ADR-007 Phase，回到 ADR-006 推进一个待办 goal。
- **合并决策**：ADR-006 P5.5"旧引擎退役"与 ADR-007 G2.2"遗留逐组决定"合并为同一次用户决定。
- **规则共用**：ADR-006 执行规则 1–9（一次一个 goal、TDD、基线不回退、迁移幂等、不 push、400 行、不新增跨模块 import、租户约定）对本 ADR 同样适用。

---

## 5. 待用户决定

1. **是否接受"冻结新功能"**（§2 第 5 条），直到主链路被真实使用。
2. **`data/content-wiki` 与 `uploads/` 的历史是否清理**（git filter-repo 重写历史 + 通知协作者重新克隆），还是只做基线清零。
3. **仓库垃圾清单的取舍**（G1.4 会给出清单）。
4. **遗留路由与页面的逐组决定**（G2.2）。

---

*维护：按 [007-execution-plan.md](./007-execution-plan.md) 推进，每个 goal 完成后更新 [007-execution-progress.md](./007-execution-progress.md)。*
