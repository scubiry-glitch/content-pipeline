# Test Status Dashboard

**Last Updated:** 2026-12-10
**Project:** Content Pipeline System with TDD

---

## 分组建议 2b（2026-12-10，`feat/kb-scope-suggest`）

`npx vitest run tests/unit`（api/）：219 文件 / 1646 passed，api tsc 0 错误，棘轮未超基线。

新增测试，均在 `tests/unit/meeting-notes/` 下：
- `scope-suggest-scorer.test.ts`（9）：
  - 标题、正文、别名命中；英文整词。
  - 参会人留一法；故事线分布。
  - 信号叠加；按类型、排除、最低分挑选；领先倍数；回放评估。
- `scope-suggest-repository.test.ts`（10）：
  - 别名清洗；问题映射回会议。
  - 只建议缺失的类型，排除已决定；先删后写；指定会议。
  - 表缺失时预演照常、写入报错；预演不写。
  - 采纳绑定并清掉同场项目建议；相关方不清；三种错误码；驳回；采纳率。
- `scope-suggest-triggers.test.ts`（6）：
  - 会议级运行触发；已挂满跳过；非会议运行跳过；一分钟去重；出错只记日志。
  - 每日逐工作区容错。
- `scope-suggest-routes.test.ts`（9）：列表与参数校验、统计、采纳 / 驳回与错误码、非法 id、手动刷新、无工作区 403。

另有 `storyline-reorg-job.test.ts` +1：重整之后接着跑分组建议，出错只记日志。

停用旧关键词自动绑定：新增 `scope-binding-writers.test.ts`（1：只有 `ScopeService` 写 `mn_scope_members`）。删除 `scopeMatcher.ts` 前为红，删除后全量 220 文件 / 1648 passed，tsc 0 错误。

先红后绿的情况：
- 打分、数据层、重整 after 钩子、英文整词、最低分、表缺失这几处是先红后绿。
- 触发与接口测试和实现同批写成，没有先单独跑红。

活库验证，均为只读或事务内回滚：
- 仓库代码回放评估与原评估脚本一致（项目 87/34/57 → 加英文整词后 90/34/59）。
- 单事务内依次执行：迁移 050 两遍 → 全量写建议 → 列表 → 用真 `ScopeService` 采纳 → 驳回 → 重复驳回得 `NOT_PENDING` → 重算。驳回的不回来，采纳的会议不再有项目建议，1033 行原地更新、id 不变。之后整体回滚。

DB 集成测试未跑（无测试库配置）。

## 故事线重整 2a（2026-12-10，`feat/kb-reorg-job`）

`npx vitest run tests/unit`（api/）：215 文件 / 1612 passed。新增：
- `storyline-reorg.test.ts`（14：成员原因分类；快照去重；进、出、移动；人工移出；新线与消失；拆分、收拢、多维度成员；同 id 不同类型不混；改名不算变化）。改实现前全红。
- `storyline-reorg-job.test.ts`（9：首次只建基线；比对后写日志并替换快照；快照空但有历史不算基线；先加锁再读快照；预演不写；表缺失时预演照常、写入报错；日志读取；逐工作区容错；04:45 且上一轮没跑完时跳过）。改实现前全红。
- `storyline-reorg-routes.test.ts`（4：手动触发按会话工作区、事件截断到 200；未选工作区 403；日志默认 7 天 500 条；参数越界 400）。

其他测试：
- `jobs/registry.test.ts` 加 `storyline-reorg`：先改测试，3 个红。
- 顺带修复 `migrations-inventory`：main 上本来就失败，因为 `18fb415f` 新增 meeting-notes 049 时没同步 MIGRATIONS.md。

检查：api tsc 0 错误，棘轮未超基线。

活库验证：在单个事务里执行迁移 033（连跑两遍）和三次重整，然后回滚，库里没有留下任何表或数据。
- 第一次只建基线：29 条线、1,573 条成员记录。
- 人为改动快照后，记出 3 进、1 出、1 条线消失。
- 第三次比对差异为 0。
- 运行回执接受 `storyline_reorg`。

DB 集成测试未跑（无测试库配置）。

## 上传即绑定分组（2026-12-10，`fix/upload-scope-bind`）

`npx vitest run tests/unit/meeting-notes tests/unit/architecture`（api/）：85 文件 / 690 passed。新增 `upload-scope-binding.test.ts`（7：多个相关方加一个项目在分析入队之前全部绑定；不自动分析时也绑定；其他工作区的分组整单拒绝且不入库；两个项目拒绝；非法 id 拒绝；不选分组时行为不变；单个绑定失败只报告、不丢上传）。改实现前 6 个红。棘轮（console.* / `as any`）未超基线。api、webapp tsc 均 0 错误。DB 集成测试未跑。

## CEO 房间 ViewMeta + 页头日期按悉尼日（2026-12-08，`feat/ceo-rooms-viewmeta`）

`npx vitest run --exclude 'tests/integration/**'`（api/）：188 文件 / 1436 passed。新增 `room-view-meta.test.ts`（13：房间级 empty / degraded / ok、查询失败降级、标志 AI 功能级 empty / ok / 模型降级 / 超 14 天 / 时间戳非法；六个标志功能表计入各房间数据源；塔台不再计入已隐藏的时间 ROI）、`room-signature-meta-routes.test.ts`（12：六个「读最新诊断」接口返回 `meta`，有诊断 ok、无诊断 empty；去掉接口改动时 12 个全红）、`room-freshness-math.test.ts` 新增 5（`roomBadge` 读 ViewMeta 并兼容旧后端；带时间的时间戳按悉尼日取日）。webapp：tsc 0 错误，`npx vitest run` 21 文件 / 68 passed。api tsc 0 错误。DB 集成测试未跑（无测试库配置）。

## CEO 房间生成项校验失败重试（2026-12-08，`feat/adr006-a3-knowledge-api`）

`npx vitest run tests/unit/ceo tests/unit/architecture`（api/）：34 文件 / 157 passed（含新增 `ceo-prompt-retry.test.ts` 9 个：校验失败带原因重试一次、格式错也重试、最多 2 次、模型调用报错不重试、`CEO_PROMPT_RETRIES=0` 关闭；drift-alert 硬证据关键词写进 prompt 且与校验同源）。api tsc 有 5 个既有错误（`content-library` 的 `okrCoverage.ts` / `infographic.ts` / `synthesis.ts`，HEAD 上即存在，非本次引入）。

## Webapp 知识看板 /kb（2026-12-08，`feat/adr006-a3-knowledge-api`）

`npx vitest run src/apps/knowledge`（webapp/）：55 passed（新增 `QcCardPage.test.ts` 3 个、入库进度新壳版 1 个；含 `kbThemeTokens.test.ts` 15 个：/kb 嵌入页面不得写死颜色，必须写成 `var(--kb-*, #原色)`）。此前：36 passed。新增 `overviewModel.test.ts`（7：故事线雷达排序、主体分布、诊断计数、一句话结论、入库合计、迷你折线）与 `KnowledgeOverviewPage.test.ts`（3：渲染与 /kb 内链接、分块失败空态、QC 百分比口径）。webapp tsc 剩 3 个既有错误（`StorylinesPage.tsx` 信息图返回值联合类型未收窄，HEAD 上即存在）。

## API 单测（2026-12-07，`feat/stage3-cache-warmup`）

全量 `npx vitest run`（api/，有 .env）：1015 passed / 0 skipped。新增：Stage 3 预热后并行（4）、Claude provider 前缀缓存（3）、pipeline adapter 缓存记账（1）、Zhipu provider（4）、模式策略（16）、cp 兜底（5）、claude CLI provider（5）、staged LLM 开关（3）、缓存探针（5）。webapp tsc 0 错误。

## Test Summary

| Metric | Value |
|--------|-------|
| Total Tests | 341 |
| Passing | 337 |
| Failing | 4 (pre-existing translation + health DB) |
| Pending | 0 |
| Coverage | ~85% |

**Status: 🟢 Meeting-notes channel suite 84/84 GREEN**
Pre-existing failures are in `multi-language-support.test.ts` (translation
service stubs drifted from implementation) and `health.test.ts` (requires a
live Postgres). Not regressions introduced by this branch.

---

## ADR-005 staged 分层生成（分支 feat/staged-pipeline）

| Goal | meeting-notes 单测 | 全量单测 | 备注 |
|---|---|---|---|
| G0.0 基线 | 256 / 256 🟢 | 696 / 708（12 个既有失败） | 既有失败：health 套件加载、deep-analysis-routing×1、multi-language×4、public-api×7 |
| G0.1 CEO 读取契约 | 256 / 256 🟢 | 706 / 718（同 12 个既有失败） | 新增 `tests/unit/ceo-read-contract.test.ts` 10 个 |
| G0.2 计数器派生化 | 264 / 264 🟢 | 714 / 726（同 12 个既有失败） | 新增 `meeting-notes/derived-counters.test.ts` 8 个 |
| G0.3 节点身份稳定 | 277 / 277 🟢 | 727 / 739（同 12 个既有失败） | 新增 `meeting-notes/node-identity.test.ts` 13 个 |
| G0.4 历史查询修正 | 285 / 285 🟢 | 735 / 747（同 12 个既有失败） | 新增 `meeting-notes/history-query.test.ts` 8 个 |
| G0.5 scope 主体 + 花名册 | 289 / 289 🟢 | 739 / 751（同 12 个既有失败） | 新增 `meeting-notes/scope-roster.test.ts` 4 个 |
| G1.1 mn_relations | 304 / 304 🟢 | 754 / 766（同 12 个既有失败） | 新增 `meeting-notes/relation-store.test.ts` 14 个 + node-identity 级联 1 个 |
| G1.2 staged 骨架 + Stage 0 | 317 / 317 🟢 | 767 / 779（同 12 个既有失败） | 新增 `staged-stage0.test.ts` 9 个、`staged-runner.test.ts` 4 个 |
| G1.3 Stage 1 骨架抽取 | 326 / 326 🟢 | 776 / 788（同 12 个既有失败） | 新增 `staged-stage1.test.ts` 9 个 |
| G1.4 Stage 1.5 身份解析 + 落库 | 334 / 334 🟢 | 784 / 796（同 12 个既有失败） | 新增 `staged-stage15.test.ts` 8 个；`staged-runner.test.ts` 扩展 Stage 1/1.5 断言 |
| G1.5 Stage 4 校验 | 344 / 344 🟢 | 794 / 806（同 12 个既有失败） | 新增 `staged-stage4.test.ts` 9 个；`staged-runner.test.ts` 新增 1 个并扩展 Stage 4 断言 |
| G1.6 A/B 评估 | 352 / 352 🟢 | 802 / 814（同 12 个既有失败） | 新增 `staged-eval.test.ts` 8 个；评估脚本真实调用 LLM 5 场（不在单测里） |
| G2.1 候选召回 | 371 / 371 🟢 | 821 / 833（同 12 个既有失败） | 新增 `staged-stage2-recall.test.ts` 19 个 |
| G2.2 Stage 2 判定 | 386 / 386 🟢 | 836 / 848（同 12 个既有失败） | 新增 `staged-stage2.test.ts` 13 个；`staged-runner.test.ts` 新增 2 个 |
| G2.3 串行锁 + 重放 | 397 / 397 🟢 | 847 / 859（同 12 个既有失败） | 新增 `staged-stage2-serial.test.ts` 11 个 |
| G2.4 复核接口 | 404 / 404 🟢 | 854 / 866（同 12 个既有失败） | 新增 `relation-review.test.ts` 7 个（含路由 inject） |
| G3.1 派生刷新 + 视图 | 413 / 413 🟢 | 864 / 876（同 12 个既有失败） | 新增 `l3-refresher.test.ts` 9 个；`ceo-read-contract.test.ts` +1（ceo/** 不再读承诺/判断原表） |
| G3.2 传播 | 426 / 426 🟢 | 877 / 889（同 12 个既有失败） | 新增 `l3-propagation.test.ts` 13 个；`staged-runner.test.ts` 断言发出 relation.changed |
| G3.3 每日规则 | 440 / 440 🟢 | 891 / 903（同 12 个既有失败） | 新增 `l3-daily-rules.test.ts` 14 个（含 scheduler 挂载 / 开关） |
| G3.4 跨轴链接 | 446 / 446 🟢 | 897 / 909（同 12 个既有失败） | 新增 `cross-axis-view.test.ts` 6 个；`cross-axis-link-resolver.test.ts` 改在 `MN_CROSSLINK_LEGACY_RULES=1` 下验证旧规则 |
| G3.5 替换占位计算 | 463 / 463 🟢 | 908 / 908 🟢（并行任务已修复 12 个既有失败） | 新增 `l3-knowledge-derivations.test.ts` 17 个；`derived-counters.test.ts` 的 consensus 幂等用例不改仍通过 |
| G4.1 Stage 3 四路并行 | 473 / 473 🟢 | 918 / 918 🟢（96 文件） | 新增 `staged-stage3.test.ts` 9 个（LLM 全 mock）；`staged-runner.test.ts` 新增 1 个，Stage 4 用例的调用计数改为排除 Stage 3 调用 |
| G4.1 修正 · tension 轴（迁移 045） | 476 / 476 🟢 | 921 / 921 🟢（96 文件） | `cross-axis-view.test.ts` 新增 3 个（tension 独立轴、列与 042 一致、已注册） |
| G4.2 Stage 5 渲染 | 490 / 490 🟢 | 935 / 935 🟢（97 文件） | 新增 `staged-stage5.test.ts` 13 个（LLM 全 mock，wiki 写临时目录）；`staged-runner.test.ts` 新增 1 个（Stage 5 接入 / 出错不失败 / 开关），Stage 4 用例的调用计数排除 Stage 5 叙述调用，runEngine 用例断言传 wikiRoot |
| G4.3 CEO L4 改造 | 490 / 490 🟢 | 947 / 947 🟢（98 文件） | 新增 `tests/unit/ceo-l4.test.ts` 12 个（L3 上下文、按 axis 渲染、决策标签映射、dirty 标记 / 清除、批注层真实 mn id、传播写 CEO dirty；LLM 全 mock） |
| G4.4 回填脚本 | 504 / 504 🟢 | 961 / 961 🟢（99 文件） | 新增 `meeting-notes/staged-backfill.test.ts` 14 个（参数必填 / limit 上限 / dry-run 默认、预估、目标选择 SQL、分批限流、token 预算、连续失败中止、l3 档；LLM / DB 全 mock） |
| 修正 Stage 4 分批修复 | 506 / 506 🟢 | 963 / 963 🟢 | `staged-stage4.test.ts` 新增 2 个（分批调用、截断输出抢救） |
| G4.5 最终评估 | 509 / 509 🟢 | 966 / 966 🟢（99 文件） | `staged-eval.test.ts` 新增 3 个（fillRate、分 stage 调用数、full 报告渲染）；评估脚本真实调用 LLM 5 场（不在单测里） |

---

## 2026-12-06 · MeetNotes 花名册：识别 / 同义合并 / 纠错（migration 036）

`npx vitest run tests/unit/meeting-notes tests/integration`：**205 + 2 通过，13 失败（全部为既有失败）**。
既有失败与本次无关，干净 HEAD 上即失败 9 个：`run-queue`×5、`scope-service`×2、`engine-lifecycle`×1、`oneshot-runner`×1；
另 4 个 `oneshot-runner` 失败来自工作区里尚未提交的 `oneshotRunner.ts` 改动（`parseInnerJson` 变为 async）。

**更新（同日）**：既有失败已修，测试改为对齐当前实现：`run-queue`（worker-pool API：start/enqueue 去重/stats）、`scope-service`（`s.created_at` 别名、bind 先删旧 binding 再幂等 INSERT）、`engine-lifecycle`（people 轴 6 个子维度）、`meeting-notes-routes`×8（source id 现在校验 UUID）、`oneshot-runner` scope 模式（允许读写 mn_runs，只断言不读 assets）。
`npx vitest run tests/unit/meeting-notes tests/unit/meeting-notes-routes.test.ts`：**254 / 254 通过**。`parseInnerJson` 变 async 后测试改为 await；顺带修了 jsonrepair 把纯散文修成 JSON 字符串而返回 ok:true 的问题（只接受对象/数组）。

| Suite | Tests | Status |
|---|---:|---|
| `name-normalize.test.ts`（NFKC/占位/复合/称谓/拼音/别名清洗） | 20 | 🟢 |
| `person-matcher.test.ts`（分层匹配、歧义、参会人消歧、召回扩展） | 25 | 🟢 |
| `personRoster.test.ts`（重写：无 embedding、本场绑定、候选入队、promptHint） | 10 | 🟢 |
| `unresolved-review-service.test.ts`（+绑定写回别名/本场绑定/忽略/驳回） | 9 | 🟢 |
| `people-dedupe.test.ts` / `people-merge-service.test.ts` | 9 / 4 | 🟢 |
| `roster-learning-migration.test.ts` / `context-hint.test.ts` / `ensure-person-matcher.test.ts` | 3 / 2 / 2 | 🟢 |
| `tests/integration/merge-undo.db.test.ts`（真库，事务回滚：合并→撤销完全复原） | 1 | 🟢 |
| `tests/integration/review-loop.db.test.ts`（真库，事务回滚：入队→绑定→再识别→忽略） | 1 | 🟢 |

效果评估：`npx tsx api/src/scripts/eval-person-roster.ts`（历史归一前后对比见 `api/docs/person-roster-eval-2026-12-06.md`）。

---

## v7.6 Meeting-Notes Ingestion Channel (new, 84 tests)

| Suite | Tests | Status |
|---|---:|---|
| `meeting-notes-migration.test.ts`       | 17 | 🟢 |
| `meeting-note-channel.test.ts`          | 17 | 🟢 |
| `meeting-notes-routes.test.ts`          | 15 | 🟢 |
| `meeting-kind-strategy.test.ts`         |  7 | 🟢 |
| `meeting-note-scheduler.test.ts`        |  9 | 🟢 |
| `meeting-classifier.test.ts`            | 10 | 🟢 |
| `deep-analysis-meeting-routing.test.ts` |  9 | 🟢 |

Covers: migration 028 schema shape; CRUD + import pipeline (dedup / partial /
failed / stub adapters); REST surface on `/api/v1/quality/meeting-note-sources/*`;
meetingKind → expert-application strategy mapping; node-cron scheduler with
invalid-cron tolerance and same-source concurrency serialization; keyword +
Q/A-structure classifier; and the orchestrator's `routeMeetingKind` helper that
skips internal_ops and derives the expert strategy from meeting_kind when the
caller omits one.

---

## Test Results by Suite

### Database Initialization (4 tests)
| Test | Status | Notes |
|------|--------|-------|
| Establish database connection | 🟢 PASS | Mock database connected |
| Fail gracefully with invalid URL | 🟢 PASS | Error properly wrapped |
| Create required tables | 🟢 PASS | Table creation verified |
| Verify connection with health check | 🟢 PASS | Health query executed |

### SQL INSERT with Table Name Extraction (5 tests)
| Test | Status | Notes |
|------|--------|-------|
| Extract table name from INSERT | 🟢 PASS | Basic extraction works |
| Extract table name with schema | 🟢 PASS | Schema prefix handled |
| Handle backtick quotes | 🟢 PASS | Backtick quotes supported |
| Throw error for invalid statement | 🟢 PASS | Non-INSERT rejected |
| Store record and return ID | 🟢 PASS | Record stored with ID |

### Network Resilience with Mock Fallbacks (5 tests)
| Test | Status | Notes |
|------|--------|-------|
| Use mock fallback when API unavailable | 🟢 PASS | Fallback on error |
| Retry failed requests up to 3 times | 🟢 PASS | Retry logic working |
| Return error when fallback disabled | 🟢 PASS | Error returned correctly |
| Use mock mode when configured | 🟢 PASS | Mock mode works |
| Handle database connection failure | 🟢 PASS | Mock storage fallback |

### Complete Integration Flow (4 tests)
| Test | Status | Notes |
|------|--------|-------|
| Process content end-to-end | 🟢 PASS | Full flow verified |
| Handle complete failure | 🟢 PASS | Error handling correct |
| Maintain data integrity concurrent | 🟢 PASS | 10 concurrent items OK |
| Track processing metrics | 🟢 PASS | Metrics tracked accurately |

### Claude Code Model Support (4 tests)
| Test | Status | Notes |
|------|--------|-------|
| Support claude-sonnet-4-6 | 🟢 PASS | Model supported |
| Support claude-opus-4-6 | 🟢 PASS | Model supported |
| Default to sonnet | 🟢 PASS | Default works |
| Handle rate limits | 🟢 PASS | Retry on rate limit |

---

## Implementation Progress

| Component | Status | Tests Passing |
|-----------|--------|---------------|
| extractTableName function | ✅ Complete | 5/5 |
| ContentPipeline class | ✅ Complete | 17/17 |
| Database layer | ✅ Complete | 4/4 |
| Claude client | ✅ Complete | 4/4 |

---

## TDD Protocol Completed

1. ✅ Wrote comprehensive tests (22 tests)
2. ✅ Confirmed all tests fail (RED phase)
3. ✅ Implemented minimal code to pass tests (GREEN phase)
4. ✅ Refactored for clarity
5. ✅ Updated TEST_STATUS.md

---

## Key Implementation Details

### extractTableName
- Regex: `INSERT\s+INTO\s+[`']?(?:\w+\.)?(\w+)[`']?`
- Handles schema prefixes and backtick quotes
- Validates INSERT statement type

### ContentPipeline
- Mock mode for testing/development
- Fallback to mock storage on DB failure
- Rate limit retry logic (1 retry)
- Metrics tracking (total, success, failed, latency)
- Support for claude-sonnet-4-6 and claude-opus-4-6

---

## Next Steps

1. ✅ All tests passing
2. ⬜ Consider extracting to separate files (pipeline.ts, extract-table.ts)
3. ⬜ Add more edge case tests if needed
4. ⬜ Production deployment
