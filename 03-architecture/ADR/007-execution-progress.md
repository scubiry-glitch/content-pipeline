# ADR-007 执行进度

> 计划：[007-execution-plan.md](./007-execution-plan.md) · 决策：[007-engineering-closure.md](./007-engineering-closure.md)
> 当前 Phase：1 · **等待用户：G1.4 清单逐行确认**（已在下方列出）；G1.5 依赖部分已完成，`.bak` 删除随 G1.4 一起做
> 基线：2026-12-09，`main @ ccdcb074`（见计划 §2）

## 待用户决定

0. ~~G1.1 路由认证清单~~ 已按授权处理（G1.2）。保留公开的 18 条登记在 `api/tests/unit/contracts/route-auth.test.ts` 的 `PUBLIC_ROUTES`：`/health`×3、`/api/auth` 的 login 与 OAuth×3、`/meeting-notes/shared/:token`、`/api/v3` 的只读端点（RSS、热点、质量分、情感）。**请复核这一条**：`/api/v3` 作为公开只读 API，是我从命名和已有的 optionalAuth 推断的；如果它不该对外，一行改动即可加认证。
1. **是否接受"冻结新功能"**，直到 ADR-006 的 P1.9、P3.4 有结论（计划 §1）。
2. **是否重写 git 历史**清掉 `data/content-wiki`（5,817 个文件）、`uploads/`、`api/uploads/`，并轮换纪要里出现过的凭证。基线清零已完成（G1.3）；不重写的话，远端历史永久保留这些文件。
   另：合入 G1.3 的提交会把这些文件从工作区删掉，**合入前先按 DEPLOY.md 把数据移到仓库外**。

3. **G1.4 仓库垃圾清单**，逐行给「删 / 留 / 归档到 07-archive」。我的建议写在建议列；没有回复前不动。

   | # | 项 | 数量/大小 | 建议 | 理由 |
   |---|---|---|---|---|
   | a | `deploy/backup/*.sql`、`*.tar.gz` | 3 个，130MB | **删（已停止跟踪）** | 真实数据库全量导出（assets 1,171 行、research_annotations、draft_versions…），比 wiki 更敏感。本地文件还在；历史里也有，和第 2 条一起决定是否重写 |
   | b | `*.bak`（`expert-library/data/**`、`providers/`、`webapp/src/services/`） | 16 个 | 删 | 全部有同名正式文件；git 本身就是备份 |
   | c | `_deploy-backup-20260518-195012/` | 5 个文件，110KB | 删 | 部署前手工备份的 router/server/providers，已被后续提交取代 |
   | d | `*.zip`：`dashboard-llm-*-package.zip`、`01-product/…final 2.zip`、`05-operations/stitch_*.zip` | 5 个 | 删 | 压缩包无法 review，内容是 PRD/设计稿的旧版本 |
   | e | `docs-staged-view-migration-fix.patch` | 1 | 删 | 已应用的补丁 |
   | f | 根目录一次性脚本：`create-and-run-pipeline.mjs`、`complete-task.mjs`、`run-full-pipeline.mjs`、`update-research-data.mjs`、`check-research-data.mjs`、`test_env.mjs`、`test*api*.sh` ×5、`test-task-detail-apis.sh`、`test_task_apis*.sh` ×2 | 15 个 | 删 | v3–v5 时期的调试脚本，没有文档或 npm script 引用 |
   | g | `dashboard/` + 根目录 `server.js` | 4 个文件 | 删 | v3.0 的静态看板，只在 `CHANGELOG-v3.0.md`、`Product-Spec-v3.0` 里被提到；现在的看板是 webapp |
   | h | `docs-site/` | 4 个文件 | 归档或删 | 早期文档站，无引用 |
   | i | `.playwright-mcp/`、`screenshots/` | 9 + 12 | 删（`.playwright-mcp` 加 gitignore） | 浏览器调试产物；截图可能含真实数据，建议你过一眼 |
   | j | `.claude/`（`launch.json`、`scheduled_tasks.lock`、`worktrees/*`、1 个 skill） | 11 | 删 `lock` 与 `worktrees`；skill 移到 `.pi/agent/skills/` 或留在仓库 | 工具私有状态不该进 git |
   | k | `scripts/seed-meeting-*.mjs`、`update-meeting-*.mjs` | 14 个 | 删或移到 `07-archive/one-off-scripts/` | 文件名带真实客户与项目名；内容是单次会议的数据修补 |
   | l | `scripts/` 其余：`check-*.mjs`、`inspect-*`、`simulate-*`、`verify-*`、`backfill-claude-wiki.mjs`、`batch-*.mjs`、`nightly-claude-cli-fallback.mjs`、`run-meeting-generators.mjs`、`rebind-scopes.sql`、`start-v3.sh` | 17 个 | 🧑 逐个说 | 可能还有在跑的运维脚本，我判断不了；`scripts/meeting-archive/` 是在用的守护，**留** |
   | m | `start-dev.sh`、`test-api.sh`、`ecosystem.config.cjs` | 3 | 留但修 | 写死另一台机器的绝对路径（`/Users/scubiry/…`），在这台机器上跑不起来 |
   | n | `.gitignore:48` 的 `test-*.ts` | 1 行 | 删这一行 | 会把 `test-` 开头的测试文件藏掉，已经坑过一次 |

   说「按建议」我就一次做完；要逐行改也可以。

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
| G1.4 仓库垃圾清理 🧑 | 清单已列 | | 见「待用户决定」第 3 条。已先做一件事：`deploy/backup/`（130MB 真实数据库导出）停止跟踪，本地保留 |
| G1.5 死依赖与死代码 | ✅ 依赖部分 | (本次提交) | 移除 `bullmq`、`ioredis`、`winston`、`ts-node`（depcheck + grep 复核）。`.bak` 16 个全部有对应正式文件，删除放在 G1.4 清单里一起确认 |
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
