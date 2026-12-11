# Agent 协作指南

> 本文件对人和 Agent 都适用。项目目标是 [WHY.md](WHY.md)（v2.0，已冻结，不可自行修改）。
> 推进方式：目标模式，见 [ADR-006 执行计划](03-architecture/ADR/006-execution-plan.md)（产品主线）和 [ADR-007 执行计划](03-architecture/ADR/007-execution-plan.md)（工程收口）。

## 项目是什么

为高净值、高精力的超级个体提供的"第二大脑 + 参谋部"：会议和知识自动沉淀为可追溯的关系网，用来跟踪承诺、检验判断、规划工作和产出内容。服务多位用户，每个用户有独立隔离的工作区。

核心链路：**会议 → 执行账本 → 工作规划**。

### 产品构成与代码位置

| 能力 | 模块 | 后端 `api/src/modules/` | 前端 `webapp/src/` |
|---|---|---|---|
| 共享内核（工作区隔离、事件 outbox、契约、wiki、外发门禁） | kernel | `api/src/kernel/` | — |
| App 1 会议理解与执行账本 | meeting-notes | `meeting-notes/` | `apps/meeting/`、`prototype/meeting/` |
| App 2 知识库与领域图谱 | content-library | `content-library/` | `apps/knowledge/`、`pages/ContentLibrary*.tsx` |
| App 3 决策驾驶舱与工作规划 | ceo | `ceo/` | `apps/ceo/` |
| 共享 专家顾问 | expert-library | `expert-library/` | `pages/Expert*.tsx` |
| App 4 内容生产（蓝军评审） | 旧壳 | `routes/production.ts`、`services/`、`agents/` | `pages/Tasks.tsx`、`pages/task-detail/` |

`api/src/routes/` 和 `api/src/services/` 是 v1–v7 时期的旧壳，待 ADR-007 Phase 2 逐组决定冻结或下线。**新功能不要写进这两个目录。**

## 技术栈与仓库布局

- TypeScript + Node.js（ESM，`.js` 后缀 import）+ Fastify + PostgreSQL（pgvector、RLS）。
- 前端 React 18 + Vite + React Router；`webapp/src/prototype/` 是未扶正的页面。
- pnpm workspace：`api`、`webapp`。
- 单体仓库同时存放文档：`01-product/`（产品）、`03-architecture/`（架构与 ADR）、`04-development/`、`05-operations/`、`07-archive/`。
- 模块化单体：模块之间只经 `modules/<A>/index.ts` 互相访问，不 import 对方内部文件、不写对方的表。由 `api/tests/unit/architecture/module-contracts.test.ts` 强制，白名单只减不增。

## 常用命令

```bash
pnpm install                     # 根目录安装
cd api && pnpm dev               # API，默认端口 3006（PORT 可改）
cd api && pnpm run worker:mn     # 会议分析 worker（不开 HTTP；MN_WORKER_ONLY=true）
cd webapp && pnpm dev            # 前端，http://localhost:5173
cd api && npx tsc --noEmit       # 类型检查（webapp 同理）
cd api && npm test                            # 单元测试，不需要数据库
cd api && npm run test:db:up                   # Docker 起一次性测试库
TEST_DATABASE_URL=... npm run test:integration # 集成测试，只认这个变量；见 04-development/testing.md
```

环境变量在 `api/.env`（模板 `api/.env.example`）。至少配置一个 LLM 的 key，否则 API 拒绝启动。启动时默认**不**跑全量迁移（`DB_AUTO_MIGRATE=true` 才跑）；会议、CEO、知识三个模块的幂等迁移每次启动都会执行。

## 开发规则

1. **一次一个 goal**，先读对应进度文件确认前置已完成，完成后更新进度文件。
2. **TDD**：RED → GREEN → REFACTOR。单测里 LLM 和 DB 一律 mock。
3. **不回退基线**：`tests/unit` 全绿；`tsc` 通过。
4. **新代码**：
   - 业务逻辑不写进 `meeting-notes/router.ts`、`runs/runEngine.ts`、`ContentLibraryEngine.ts`；新文件约 400 行以内。
   - 新表必须有 `workspace_id NOT NULL` 并启用 RLS；代码里显式传 `workspaceId`、显式按 `workspace_id` 过滤。
   - 新接口挂在 `/api/v1/...` 并带 ViewMeta；前端只经版本化接口访问。
   - 迁移幂等，只在本地开发库执行，执行两次验证。
5. **必须停下来问用户**：删除数据或表、改动非本地环境、force push、改 `WHY.md`、任何标了 `🧑` 的 goal、让第二个真实用户的数据进入系统（租户隔离线未完成前）。
6. **提交**：每个 goal 一个提交，`feat|fix|test|refactor|docs: <subject>`，正文写改动、测试数、`Relates:` 对应计划。不 push、不开 PR，除非用户要求。
7. **仅 goal 模式要求 worktree 和独立分支**；普通修复、调试和文档调整可直接在当前检出进行。相关测试和类型检查通过、无新增失败后，自动合入本机 `main`，无需逐次确认；不 push、不开 PR。第 5 条中需要用户确认的操作仍按原规则执行。

## 安全与隐私（硬约束）

- 会议、纪要、商业信息高度敏感。运行期数据（wiki、上传文件）不得进入 git。
- 对外发送前必须经外发门禁（`api/src/kernel/egress/`）和人工确认。
- 多租户隔离**尚未生效**：应用目前以超级用户连库，RLS 被绕过。在 [租户隔离线](03-architecture/ADR/006-tenancy-track.md) T1–T5 完成之前，不接入第二个真实用户、不开放注册、不交付私有部署。

## 当前状态

看 [PROJECT_STATUS.md](PROJECT_STATUS.md)。测试、架构和 ADR 的细节：

- 架构决策：`03-architecture/ADR/`（ADR-005 会议分析、ADR-006 统一模块化架构、ADR-007 工程收口）
- 执行进度：`03-architecture/ADR/006-execution-progress.md`、`007-execution-progress.md`
- 稳定 API 契约：`api/src/routes/v1/`、`api/openapi.yaml`（覆盖范围有限，以代码和契约测试为准）
