# ADR-007 执行进度

> 计划：[007-execution-plan.md](./007-execution-plan.md) · 决策：[007-engineering-closure.md](./007-engineering-closure.md)
> 当前 Phase：1 · **等待用户：G1.1 清单确认**（然后 G1.2）；可并行做 G1.3（🔒）
> 基线：2026-12-09，`main @ ccdcb074`（见计划 §2）

## 待用户决定

0. **G1.1 路由认证清单**：[route-auth-inventory.md](../route-auth-inventory.md) §「无认证路由清单」178 条，按文件分组确认：加认证 / 保持公开（给理由）/ 随 G2 下线。重点两组：`content-library/router.ts` 57 条（17 条前端在用）、`expert-library/router.ts` 41 条（15 条前端在用）。
1. **是否接受"冻结新功能"**，直到 ADR-006 的 P1.9、P3.4 有结论（计划 §1）。
2. **`data/content-wiki` 与 `uploads/` 是否重写 git 历史**（G1.3 时确认；可先只做基线清零）。

## Goals

| Goal | 状态 | 提交 | 备注 |
|---|---|---|---|
| G0.1 修复跨模块契约违规 | ✅ | (本次提交) | 新增 `meeting-notes/runs/ceoRunInsert.ts`（`mn_runs` INSERT 的唯一跨模块写入口）并经 `index.ts` 导出；`identifiableName`、`isLikelyNonPerson` 同样经 `index.ts` 导出。 balcony / war-room 保留「认领 + 入队」单语句原子性；白名单不变（import 8、SQL 写 5）。`tests/unit` 196 文件 / 1455 用例全绿 |
| G0.2 CI 跑类型检查和单元测试 | ✅ | (本次提交) | 新增 `.github/workflows/ci.yml`：两个 job（api：tsc + tests/unit；webapp：tsc），Node 20，与 Dockerfile 一致。本地按同一命令复跑通过；Actions 上的结果待 push 后确认 |
| G0.3 测试分层：真库测试可识别、可跳过 | ✅ | (本次提交) | `npm test` 只跑 `tests/unit`（197 文件 / 1458 用例）；`npm run test:integration` 只认 `TEST_DATABASE_URL`，未设置时 `tests/integration/setup.ts` 抛错并清掉 `DB_*`/`DATABASE_*`、屏蔽 `.env`；`scripts/test-db-up.sh` 起 Docker 测试库（本机无 Docker，脚本未实测）。盘点：集成测试 54 个文件全部在 `tests/integration/`。写 `04-development/testing.md`；新增守卫 `contracts/layering.test.ts` |
| G0.4 根文档与现状对齐 | ✅ | (本次提交) | 重写 `Agents.md`、`CLAUDE.md`、`README.md`、`PROJECT_STATUS.md`；旧版在 `07-archive/*-v1*` |
| G1.1 未认证路由盘点 🧑 | ✅ 清单已出，**待确认** | (本次提交) | 脚本 `api/scripts/audit/route-auth-inventory.ts`，输出 [route-auth-inventory.md](../route-auth-inventory.md)。793 条挂载路由：已认证 614、可选 1、**无认证 178**（其中 webapp 在用 42）。另有 7 个 content-library 路由文件（21 条）源码里有但没挂载。**待用户逐组确认** |
| G1.2 补齐认证 🔒 | ⬜ | | 生产环境默认密钥拒绝启动 |
| G1.3 私有数据出库 🔒 | ⬜ | | `data/content-wiki`、`uploads/` 基线清零；历史重写待定 |
| G1.4 仓库垃圾清理 🧑 | ⬜ | | 清单待列 |
| G1.5 死依赖与死代码 | ⬜ | | 已知 `bullmq`、`ioredis`、13 个 `.bak` |
| G2.1 遗留清单与引用图 | ⬜ | | 输出 `03-architecture/legacy-inventory.md` |
| G2.2 逐组决定 🧑 | ⬜ | | 与 ADR-006 P5.5 合并 |
| G2.3 冻结执行 | ⬜ | | 新增 `frozen-legacy.test.ts` |
| G2.4 下线执行 🧑 | ⬜ | | 数据表不删 |
| G3.1 迁移来源盘点 | ⬜ | | 输出 `database/MIGRATIONS.md` |
| G3.2 单一 runner 与账本表 🗄 | ⬜ | | 迁移 `053-kernel-migrations.sql` |
| G3.3 模块迁移纳入账本 🗄 | ⬜ | | |
| G3.4 清理旧迁移目录 🧑 | ⬜ | | |
| G4.1 配置集中与校验 | ⬜ | | `process.env` 棘轮，基线 194 |
| G4.2 日志统一 | ⬜ | | `console.*` 棘轮，基线 1,901 |
| G4.3 LLM 成本可观测盘点 | ⬜ | | 输出 `03-architecture/llm-cost-observability.md` |
| G5.1 `server.ts` 拆分 | ⬜ | | |
| G5.2 旧壳归属 | ⬜ | | |
| G5.3 巨型文件棘轮下调 | ⬜ | | |
| G5.4 `as any` 棘轮 | ⬜ | | 基线 725 |

## 日志

### 2026-12-09 · 盘点与立项

- 完成架构盘点，结论写入 [007-engineering-closure.md](./007-engineering-closure.md) §1。
- 本机实测：`tsc --noEmit`（api / webapp）通过；`tests/unit` 193 文件中 1 个失败（`module-contracts.test.ts`，跨模块 import 2 处、跨模块 SQL 写表 2 处，均在 `ceo/rooms/`）。全量 `vitest run` 另有 48 个文件因连不上本机开发库失败（默认角色 `scubiry` 不存在），归入 G0.3。
- G0.4 完成：根文档四份重写并归档旧版。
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
