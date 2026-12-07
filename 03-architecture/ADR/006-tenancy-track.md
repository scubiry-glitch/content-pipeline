# ADR-006 租户隔离线（独立推进 · 上线前必须完成）

> 主计划：[006-execution-plan.md](./006-execution-plan.md)（主线只保留"不让欠账变多"的三条规矩，见主计划 §2 规则 9）
> 进度：记在 [006-execution-progress.md](./006-execution-progress.md) 的「租户隔离线」表
> 设计依据：ADR-006 §3.5、§7 评审第 1 条；WHY 已确认的决策第 1 条（数据库层强制隔离是必做项）
> 创建：2026-12-07

---

## 0. 为什么单独拆出来

- WHY 规定隔离**必须做**，但没规定**什么时候做**。现在只有一个真实用户，提前做完挡不住任何真实风险。
- 最费劲、最容易出无声故障的是两件事：改造所有调用方，以及把策略切成 fail-closed。漏掉一个调用方，那个功能就会悄悄查不到数据。把它们放在主线前面，会拖住"会议 → 账本 → 规划"。
- 拆出去的代价是欠账会随新表、新入口增长。主线用守卫测试（P0.1）和编码约定（主计划规则 9）把增长控制住。

## 1. 硬门槛（Gate）

下面任何一件事发生**之前**，本线 T1–T5 必须全部 ✅：

1. 第二个真实用户（或第二个 workspace 写入真实数据）；
2. 开放注册或邀请；
3. 交付第一个私有部署；
4. 任何把多个用户的真实数据放进同一个云端库的操作。

违反门槛属于「必须停下来问用户」的情况。

## 2. 什么时候做

- 可以插在**任意两个 Phase 之间**，也可以和主线并行（单独开 worktree `/Users/oz/website/content-pipeline-tenancy`，分支 `feat/adr006-tenancy`）。
- 建议最晚在 Phase 3 结束时启动：Phase 4 会新建不少表，越早做越便宜。
- 执行规则（TDD、迁移、提交、停下来问用户）与主计划 §2、§3 相同。

## 3. 顺序设计

先改调用方，再补表，**最后**才切 fail-closed。前几步在超级用户连接下也能跑，不改变现有行为；只有 T4 会改变行为，而那时所有调用方和表都已经就绪。

```text
主线 P0.1（守卫测试）→ T1 → T2 → T3 → T4 → T5（门槛验收）
```

---

## 4. Goals

**T1 请求级 workspace 中间件 + 后台统一入口**（原 P0.3）
- 前置：主线 P0.1；如果主线已完成 P0.4，则本 goal 一并改造 outbox handler。
- 范围：`api/src/server.ts`、`db/repos/withWorkspace.ts`（或 P1.1 之后的 `kernel/workspace/`）、各模块的 worker 和定时任务入口。
- 步骤：
  1. 写 Fastify `onRequest` 中间件：从认证上下文得到 `workspaceId`，在请求范围内开一个 `withWorkspaceTx`，用 AsyncLocalStorage 提供当前连接；repos 优先使用这个连接。
  2. 盘点所有后台入口（meeting-notes worker、CEO scheduler、content-library 任务、每日规则任务、outbox 消费者），一律改成在 `withWorkspaceTx(workspaceId, …)` 里执行；跨租户的批处理改成逐个租户循环。
  3. 补测试：每类入口至少一个用例，断言执行时已经设置了 `app.workspace_id`。
- 验收：
  - 全量测试不低于基线；
  - 入口盘点表写进进度文件，每个入口标明已改造。
- 不做：切换连接角色或改策略（交给 T4）。

**T2 content-library 5 张表补齐租户隔离** 🗄（原 P1.2 的隔离部分）
- 前置：T1。
- 表：`content_entities`、`content_facts`、`content_beliefs`、`content_entity_relations`、`content_production_log`。
- 步骤：
  1. 加 `workspace_id`：先允许为空，回填后再设为 NOT NULL；回填脚本默认 dry-run。
  2. `content_entities` 的唯一键改为 `(workspace_id, canonical_name)`；冲突逐条列出，不自动合并。
  3. 开 FORCE RLS，策略先沿用现有写法（fail-closed 在 T4 统一切换）。
  4. 主线 P1.2 建的 `content_entity_aliases` 改为依赖 RLS 过滤，去掉代码里的显式过滤（保留测试）。
- 验收：
  - 5 张表从 `KNOWN_GAPS` 中移除；
  - 跨租户测试覆盖这 5 张表。
- 不做：对全量生产数据执行回填（`🧑`）。

**T3 expert-library 3 张表补齐租户隔离** 🗄（原 P1.3）
- 前置：T2。
- 表：`expert_knowledge_sources`、`expert_invocations`、`expert_feedback`。
- 做法同 T2。内置专家模板保持 `is_shared`，所有租户只读。
- 验收：`KNOWN_GAPS` 清零。

**T4 策略切成 fail-closed + 非超级用户角色** 🗄 🧑（原 P0.2）
- 前置：T3（`KNOWN_GAPS` 已清零）。
- 范围：`api/src/db/migrations/`、`api/src/db/config.ts`、`withWorkspace`。
- 步骤：
  1. 新迁移重写 `039` 以及之后所有表的策略：去掉 `IS NULL OR = ''` 的放行分支。共享数据保留 `is_shared = true` 只读可见。
  2. 新迁移创建 `app_user` 角色（`NOSUPERUSER NOBYPASSRLS`），授予业务表的 DML 权限。
  3. 应用连接默认使用 `app_user`；`DB_OWNER_*` 只给迁移脚本和显式标注的系统任务用，系统任务记审计日志。
  4. `withWorkspace` 里关于 SUPERUSER 绕过的注释改成现状说明。
  5. 守卫测试（P0.1）加一条：任何策略里出现放行分支即失败。
- 验收（集成测试，真实本地库）：
  - 用 `app_user` 不设 workspace 时，查询业务表返回 0 行，写入被拒绝；
  - 设成 A 时看不到 B 的数据，也写不进 B；
  - `is_shared` 的数据对所有租户可读、不可写；
  - 以 `app_user` 启动 API 和 worker，冒烟跑通"上传会议 → staged 运行 → CEO 房间读取"一次（LLM 用 fake）。
- `🧑`：切换线上连接角色前由用户确认。

**T5 门槛验收：双租户端到端** 🧑
- 前置：T4。
- 步骤：
  1. 本地建两个 workspace，各上传 2 场会议（fake LLM），跑完主链路：会议 → 账本 → 规划，以及当时已有的 App 2 功能。
  2. 用 A 的身份遍历 `/api/v1` 和旧路由的读接口，断言看不到 B 的任何 ID；后台事件、wiki 写盘路径同样检查。
  3. 把检查脚本留在 `api/tests/integration/tenancy/`，接入 CI。
- 验收：脚本通过；进度文件写明"门槛已解除"，并由用户确认。
