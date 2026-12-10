# CEO 房间信噪比 · 第二期实施计划（Tower / Boardroom / 契约守卫）

> 状态：**计划落盘，尚未实施**。基线检出 `main @ 6cc95956`（2026-12-11）。
> 上游：[006-ceo-snr-audit-2026-12-10.md](006-ceo-snr-audit-2026-12-10.md)（审计，22 个 `D-*` 已全部批准）。已完成的 P0 与 Mock A+B+C 记录见 [006-execution-progress.md](006-execution-progress.md)。
> 本文只回答三个问题：**剩下的三项怎么拆、按什么顺序、每一步怎么验证。**

## 0. 一句话结论

三项的风险与收益结构完全不同，不应放进同一个 goal：

- **契约守卫（D-P6）是纯增量**：实测六个房间 91 处请求**零存量 404**，所以它不修 bug，只把"点了必然 404"这类错误从"上线后靠人发现"变成"提交前必红"。成本最低、应最先做。
- **Tower 与 Boardroom 的收益集中在两件事**：让失败不再伪装成"正常"，让同一份事实只有一个口径。面板合并与 hero 规则重写收益大但改动面也大，排在后面。
- 已有一轮 `rooms-p1-p3-overhaul`（`api/tests/unit/ceo/rooms-p1-p3-overhaul.test.ts`），其 P1/P2/P3 是**按房间分档**，与本文 `G-T*` / `G-B*` 不是一套编号。本文只列**仍然存在**的缺口。

## 1. 基线（实测，`main @ 6cc95956`）

| 项 | 值 | 说明 |
|---|---|---|
| `api` 类型检查 | 通过 | `npx tsc --noEmit` |
| `webapp` 类型检查 | 通过 | 同上 |
| `webapp` 构建 | 通过 | `npx vite build`，4304 模块 |
| `api` 单元测试 | 218 文件 / 1674 用例 | 合并 `origin/main` 后 |
| `webapp` 测试 | **无运行器** | `package.json` 无 vitest；`webapp/tests` 基线为红（9 文件 / 4 用例） |
| `webapp` ESLint | **基线红** | `ERR_PACKAGE_PATH_NOT_EXPORTED`，与本计划无关 |
| 本地 PostgreSQL | **不可用** | `pg_isready` 无响应；`api/.env` 不存在 |

**由此得到一条硬约束：前端改动不能用 `tsc` 单独验收。** 上一轮合并 `ConcernsRadar.tsx` 时 `tsc` 通过、`vite build` 报 `Expected ")"`——类型检查不看 JSX 结构。**凡改 `webapp/**` 的 goal，验收必须包含 `npx vite build`。**

## 2. 契约扫描实测（D-P6 的定量依据）

用 `/tmp` 一次性脚本（不落仓库）比对：`webapp/src/apps/ceo/**` 的 `fetch(<字面量>)` ↔ 后端已注册路由（`api/src/modules/ceo/**/router.ts` 按 `ceo/router.ts` 的 `prefix` 拼接，外加 `expert-library`、`meeting-notes`、`routes/v1`）。

| 指标 | 值 |
|---|---|
| 后端已注册路由（扫描口径） | 287 |
| 前端 `/api/v1` 字面量 fetch | 91 |
| **存量 404** | **0** |
| 无法静态解析的 URL | 4 |

四处的形态（就是守卫要额外处理的全部难点）：

| 文件:行 | 形态 |
|---|---|
| `panorama/_panoramaApi.ts:105` | `fetch(url)`，`url` 由 `scopeId` 三目拼出 |
| `rooms/Compass/ProjectAtlas/_atlasApi.ts:81` | `fetch(url)`，同上 |
| `rooms/Compass/SayDoAudit.tsx:23` | `fetch(base + path)`，`base = '/api/v1/ceo/compass/'` |
| `shared/EnqueueRunButton.tsx:45` | `fetch(endpoint ?? '/api/v1/ceo/runs/enqueue')`，`endpoint` 来自 JSX 属性 |

## 3. 三项工作总览

| 项 | goal 数 | 主改目录 | 能否并行 | 风险 |
|---|---|---|---|---|
| D-P6 契约守卫 | 1 | `api/tests/unit/ceo/` | 与其余两项零重叠 | 低（存量 0 缺口） |
| Tower 改造 | 7 | `api/src/modules/ceo/rooms/tower/`、`webapp/.../rooms/Tower/` | 与 Boardroom 有 1 个重叠文件 | 中（改动 SQL 口径） |
| Boardroom P1–P3 | 10 | `api/src/modules/ceo/rooms/boardroom/`、`webapp/.../rooms/Boardroom/` | 同上 | 中高（含 1 处 schema、1 处规则层重写） |

**顺序（按"先让错误可见 → 再统一口径 → 最后合并面板"）**

```
G-P6（守卫）
  ↓
错误可见：G-T2  G-T3  G-B2  G-B3
  ↓
口径统一：G-T1  G-B1  G-B4
  ↓
面板整理：G-T4  G-T5  G-T6  G-T7  G-B6  G-B7  G-B8  G-B9
  ↓
规则重写：G-B5  G-B10
```

理由：G-T1 改"什么算逾期"会让三个面板的数字同时变化；如果不先做 G-T2（失败可见），口径变化的验证会与"查询失败被显示成 0"混淆。G-B4（关切计数真实归并）是 G-B10（hero 证据）的前置：次数不真实，证据链就没有可信底座。

## 4. G-P6：全房间接口契约守卫

### 4.1 现状

`api/tests/unit/ceo/boardroom-client-contract.test.ts` 已有可复用的解析器（`readRouterRoutes` / `normalizePath` / `extractClientCalls` / `hit`），但只覆盖 Boardroom，且写死单前缀 `/api/v1/ceo/boardroom`。P0-G1 的 404 正是靠它锁住的。

### 4.2 改动

1. 抽出 `api/tests/unit/ceo/_clientContract.ts`（测试辅助，不是生产代码）：
   - `loadRoutes(prefixFileMap)`：从 `api/src/modules/ceo/router.ts` 的 `register(... { prefix })` + `import` 解析出每个 router 文件的真实前缀，而不是写死。**这一点是必须的**：扫描时若把 `brain/router.ts` 当成 `/api/v1/ceo` 前缀，会凭空造出 6 条假缺口。
   - `collectClientCalls(dirs, prefixes)`：支持多前缀（`/api/v1/ceo/**`、`/api/v1/commitments`、`/api/v1/meeting-notes`、`/api/v1/expert-library`）。
   - `normalizePath`：补两条规则——`${...}` 前缀不是 `/` 时**截断**（`/dashboard${q}` → `/dashboard`），是 `/` 时转 `:param`（`/people/${id}` → `/people/:param`）。现有实现只做了后者，直接推广会误报 30+ 条。
2. 新增 `api/tests/unit/ceo/all-rooms-client-contract.test.ts`，扫 `webapp/src/apps/ceo/**`（含 `rooms/**` 与 `shared/**`、`panorama/**`、`planning/**`、`brain/**`）。
3. 四处动态 URL 的处置（不许"跳过"）：
   - `_panoramaApi.ts` / `_atlasApi.ts`：加一条断言——这两个文件里的 `url` 拼接只允许以 `const BASE = '/api/v1/ceo/...'` 形式出现，且 `BASE` 命中路由前缀；同时对拼接后的 path 段做字面量提取。
   - `SayDoAudit.tsx`：同上，`base` 常量必须命中前缀。
   - `EnqueueRunButton.tsx`：扫调用点的 JSX 属性 `endpoint="..."` 字面量；`endpoint` 为变量时记入 `unresolved` 并要求为空。
4. 沿用 Boardroom 守卫的两条纪律：
   - **无法静态解析即失败**（`unresolved` 必须为空），不允许默默跳过。
   - 守卫自身有效性断言：`routes.length > 200`、`calls.length > 85`、且必须解析到 `PATCH /api/v1/commitments/:id/status` 这条旧壳写路径。

### 4.3 RED / GREEN

- **RED**：先写测试，跑一次。预期结果：因为 4 处动态 URL 未处理而失败（存量 404 为 0，所以失败点只在 `unresolved` 与非前缀断言）。
- **GREEN**：只补测试辅助与断言，**不改任何生产代码**。如果 GREEN 过程中报出真实缺口，那就从"纯增量"变成"发现 bug"——按项目规则单独提交，不混进守卫 goal。

### 4.4 验收

- `api` 全量单测通过，用例数 +6 左右。
- 人为破坏验证：把 `ConcernsRadar.tsx` 的 `/status` 去掉 → 守卫必红；恢复 → 绿。
- 不改 `webapp`，因此不需要 `vite build`。

### 4.5 风险

- 静态解析器的脆弱性是唯一风险：模板字符串嵌套、跨行 `fetch(`。缓解：解析失败一律失败（不是跳过），并保留"守卫自身有效性"断言。
- 不覆盖：跨仓库运行期路由（`/api/v1/ceo/runs/:id/stream` 的 EventSource 用 `new EventSource(...)` 不是 `fetch`）→ 单列一条断言覆盖 `new EventSource('/api/v1/ceo/...')`。

## 5. Tower 改造（7 个 goal）

### 5.1 当前真实缺口（已核对 `main @ 6cc95956`）

| # | 缺口 | 位置 |
|---|---|---|
| 1 | 卡点查询抛错 → 返回 `{ items: [] }`，界面显示「当前无超期卡点。承诺均在掌控中」 | `rooms/tower/service.ts:152`、`webapp/.../Tower/index.tsx:233` |
| 2 | 责任清晰度空数据与查询失败都返回 `1`（同文件的 `computeCoordScore` 已改为 `null`，两处口径不一致） | `rooms/tower/aggregator.ts:39,42` |
| 3 | 三面板三套逾期口径：DelayShape 全量/0 天、Kanban 60 天/7 天、卡点 90 天/14 天；卡点用 `COALESCE(due_at, meeting_date, created_at)` 把"无死线"当逾期 | `delayShape.ts`、`service.ts:52-70`、`service.ts:123-133` |
| 4 | 节奏线 `planLine: 20` 写死 | `service.ts:189` |
| 5 | 团队热力图用 `assets.created_at`（资料入库时间）与 `mn_runs.created_at`（分析任务），不是会议发生时间 | `heatmap-service.ts:54,102` |
| 6 | `ceo_time_roi` 查询并入共享工作区 | `heatmap-service.ts:190,206` |
| 7 | Kanban 列头 `count` 是全量、`cards` 是 `slice(0,8)`，但界面不显示"共 N"；历史模式 SQL `LIMIT 120` 已有 `historicalCount` 兜底，仅提示"另有 N 条未维护" | `CommitmentKanban.tsx:88-91,200-202`、`service.ts:68` |
| 8 | 拖延的形状没有周定时任务（只有 `l4/dirty.ts` 的脏标记触发），但面板 meta 写「每周更新」 | `l4/dirty.ts:44`、`Tower/index.tsx:192` |
| 9 | 会后判断（`mn_judgments`）挂在 Tower 首屏 | `Tower/index.tsx:206`、`service.ts:280-330` |

已修、不要再列：责任清晰度已排除占位 owner 且要求 `due_at`；Kanban 已有 60 天窗口与 `historicalCount`；heatmap 与 personal-rhythm 已有 `source: 'none'` 不合成图；`getDeficit` 已有 `stale`。

### 5.2 G-T1 统一承诺口径（纯函数，先做）

- **改动**：新增 `rooms/tower/ledger.ts`（≤120 行）导出 `COMMITMENT_WINDOW_DAYS = 60`、`OVERDUE_GRACE_DAYS = 7`、`isOverdue(dueAt, now, grace)`、`daysOverdue(dueAt, now, grace)`、`overdueWhere()`（返回三面板共用的 SQL 片段）。**无截止日一律不算逾期**（这是 D-T1 的核心修正）。
- **RED**：新增 `api/tests/unit/ceo/tower-ledger.test.ts`：`isOverdue(null) === false`；截止 3 天前 → false（7 天宽限）；截止 10 天前 → true 且 `daysOverdue === 3`；`overdueWhere()` 文本不含 `meeting_date`。
- **GREEN**：三个面板改用同一判定。DelayShape 的宽限从 0 → 7（**数字会下降，需在提交信息里注明**）。
- **验收**：api 单测 + `vite build`（DelayShape 无前端改动则省略）。
- **风险**：hero 的逾期条数在切换后会明显下降，属于口径纠正，不是数据损失。**D-X1 待确认**。

### 5.3 G-T2 失败不再显示成"正常"

- **改动**：
  - `listBlockers` 返回 `{ items, degraded }`，`catch` → `degraded: true`。
  - `computeResponsibilityClarity` 返回 `Promise<number | null>`：`total === 0` → `null`，`catch` → `null`（与 `computeCoordScore` 对齐）。
  - `getTowerDashboard` 透传 `blockersDegraded` 与 `responsibilityClarity: number | null`。
  - 前端：`BlockerList` 在 `degraded` 时显示「卡点查询失败，先看承诺看板」；责任清晰度为 `null` 显示 `—`。
- **RED**：`tower-service-degraded.test.ts`（假 db 抛错）：断言 `degraded === true`、`responsibilityClarity === null`；另加"空工作区 → null，而不是 1"。
- **验收**：后端单测 + `vite build`。
- **风险**：`responsibilityClarity` 的返回值变化会传播到任何读它的聚合器（`computeCoordScore` 内部独立查询，不受影响；但 `prisms`/`pulse` 若读它需同步）。先 `grep` 全部调用点再改。

### 5.4 G-T3 截断可见（显示 N / 共 M）

- **改动**：`listCommitmentsByStatus` 返回 `columnTotals`（或 `total`）；`/tower/dashboard` 返回 `blockerTotal`。前端：列头显示「8 / 共 N」，历史模式显示「仅最新 120 条，共 M」。
- **RED**：service 单测断言 `total` 来自 `COUNT(*)` 而不是 `rows.length`；前端静态断言 `CommitmentKanban.tsx` 含「共 」文案模板。
- **风险**：Kanban 的"共 N"需要一次额外 `COUNT` 查询，注意与现有单条 SQL 的合并（用窗口函数 `COUNT(*) OVER ()` 避免第二条查询）。

### 5.5 G-T4 卡点并入看板逾期列（D-T1）

- **改动**：`Tower/index.tsx` 删除「卡点雷达」Block；Kanban 增加/承接「逾期」列，数据来自 `/tower/commitments` 的统一逾期口径（不再单独请求 `/tower/blockers`）。
- **RED**：静态守卫断言 `Tower/index.tsx` 不含 `BlockerList`，且 `CommitmentKanban.tsx` 含逾期列定义。
- **验收**：`vite build` + 手工检查 3 条承诺（3 天前 / 10 天前 / 无截止日）在看板里状态一致。
- **风险**：视觉改动无自动化验证，必须手工过一遍空态与降级态。

### 5.6 G-T5 会后判断移出 Tower（D-T2）

- **改动**：删除 `Tower/index.tsx` 的会后卡面板与 `/tower/post-meeting` 的前端请求。接口保留（Boardroom 的 `rebuttal` 输入与它同源）还是迁到 Boardroom，取决于 **D-X2**。
- **RED**：静态断言 Tower 目录不含 `post-meeting`；`/tower/post-meeting` 路由若保留，契约守卫仍覆盖。
- **风险**：这是产品归属决策，不确认不动手。

### 5.7 G-T6 节奏面板合并 + 数据来源修正（D-T3、D-M3）

- **改动**：
  - `RhythmPulse` 与 `TeamHeatmap` 合并为一个面板（tab 或上下分区），只保留一个请求入口。
  - heatmap 的会议维度改用 `v_mn_meeting.meeting_date`（会议发生时间）；`mn_runs` 只用于"分析任务"独立维度或移出。
  - `planLine` 从 `20` 改为 `null`，前端不画计划线（用户预算见 D-M3，尚未有字段）。
  - `ceo_time_roi` / personal rhythm 查询去掉共享工作区并入。
- **RED**：service 单测用假 db 记录 SQL 文本，断言不含 `assets.created_at`、不含 `planLine: 20`、不含 `is_shared`。
- **风险**：合并两个可视化是产品设计，需要一张视觉稿；建议本 goal 只做"数据口径 + 合并为 tab"，不重画图形。

### 5.8 G-T7 拖延的形状接入周定时任务（D-T4）

- **改动**：在 CEO 调度器注册每周一次的 `tower-delay-shape` 任务（沿用 `l4/dirty.ts` 已有 axis 名），或把面板 meta 改成「承诺变化时更新」。推荐前者。
- **RED**：`scheduler-daily-derived.test.ts` 风格的新用例，断言注册表里存在周任务。
- **风险**：会产生周期性 LLM 调用，需确认与 `autoRefresh` 的成本开关一致（`MANUAL_ONLY_AXES` 目前不含它）。

## 6. Boardroom P1–P3（10 个 goal）

### 6.1 当前真实缺口

| 档 | # | 缺口 | 位置 |
|---|---|---|---|
| P1 | 1 | 关切 `raised_count` 由模型写入，每次运行直接 `INSERT`，不去重不累加 | `pipelines/promptHandlers.ts:390-396` |
| P1 | 2 | 多选范围只取第一个（一页纸、档案、重新汇编、前瞻占比） | `boardroom/router.ts:138,150`、`aggregator.ts:computeForwardPct` |
| P1 | 3 | 范围筛选只对 ①②④ 生效 | `Boardroom/index.tsx`、各 service |
| P1 | 4 | 页头只渲染 `dash.metric.label/value`，后端为此多算了 4 项 | `Boardroom/index.tsx:138`、`aggregator.ts` |
| P1 | 5 | 五处 `LIMIT` 不告知（80/30/50/20/5） | `service.ts:126,208,238,274,327` |
| P1 | 6 | 新鲜度来源不含 `ceo_director_concerns` | `rooms/freshness.ts:52` |
| P1 | 7 | 新鲜度来源仍含已停用的 `ceo_board_promises` | `rooms/freshness.ts:24`、`l4/autoRefresh.ts` |
| P2 | 8 | 简报三个面板（②⑥⑦）来自同一张 `ceo_briefs`，`/briefs` 被请求 3 次 | `Boardroom/index.tsx:186,208,212` |
| P2 | 9 | 承诺面板是全量账本前 50 条，不是董事会子集；注释声称"与塔台实时一致" | `service.ts:215,342` |
| P2 | 10 | 反方演练与 hero 的 3 个 questions 都是"上会前必须先回答"，两份重复 | `RebuttalRehearsal.tsx`、`consistency.ts:179-191` |
| P3 | 11 | `decision_reversal` 无时间窗、恒 high（查询只 `LIMIT 12`，不限日期） | `consistency.ts:117`、`consistencyRun.ts:36-48` |
| P3 | 12 | `overdue_commitments_exposure` 把 `at_risk` 计入"逾期"，文案写"高优逾期" | `consistencyRun.ts:75`、`consistency.ts:147` |
| P3 | 13 | `repeated_unanswered_concerns` 与 `brief_coverage_drift` 的 `evidence: []`，仍可为 high | `consistency.ts:107,136` |
| P3 | 14 | 覆盖漂移判定＝关切主题前 3 字做子串匹配，系统性误报 | `consistency.ts:128-131` |
| P3 | 15 | 规则层不参考"规划台近 14 天已办结"，同一问题可反复以"新"出现 | `consistencyRun.ts:160-171` |

已修、不要再列：高频关切 P2 化（`listConcerns` 默认 pending + counts）；三条写语句 workspace 条件；计数降级；regenerate 前置校验与进度跟踪。

### 6.2 G-B2 截断可见（先做，风险最低）

- **改动**：5 处 `LIMIT` 查询加 `COUNT(*) OVER ()` 或第二条 count，返回 `total`；前端统一「显示 N / 共 M」。
- **RED**：`boardroom-service.test.ts` 增用例断言 `total` 来自 count，而非 `rows.length`。
- **验收**：api 单测 + `vite build`。

### 6.3 G-B3 新鲜度来源修正

- **改动**：`rooms/freshness.ts` 的 `boardroom` 列表加入 `ceo_director_concerns`；移除 `ceo_board_promises`（先确认表还在写：`autoRefresh.ts` 与之的关系）。
- **RED**：`room-freshness.test.ts` 增断言：boardroom 源集合包含/不包含指定表。
- **验收**：api 单测。
- **风险**：`ceo_board_promises` 若仍被其他地方读，不能直接删源。先 `grep` 全仓。

### 6.4 G-B1 范围语义统一（多选 + 面板接入）

- **拆分**（文件重叠大，建议两提交但同一分支）：
  - **B1a 多选**：`getOnePager(..., scopeIds)`、`getArchives(..., scopeIds)`、`computeForwardPct(..., scopeIds)`、`POST /briefs/regenerate` 接受 `scopeIds`。
  - **B1b 接入**：⓪⑤⑥⑦ 接入 `scopeIds`（D-B5）。
- **RED**：service 单测（两个 scopeId → SQL 参数为 2 元素数组；单 scopeId 沿用旧行为）。
- **风险**：`scope_ids && $1::uuid[]` 是**交集**语义（一条承诺挂多个 scope 时被多次计入），多选的产品语义需要确认——**D-X3**。

### 6.5 G-B4 关切计数真实归并（P1-1）

- **改动**：`promptHandlers` 写入关切改为 upsert：`ON CONFLICT (workspace_id, director_id, topic_key) DO UPDATE SET raised_count = ceo_director_concerns.raised_count + 1, last_raised_at = NOW()`。
- **需要 schema**：`ceo_director_concerns` 增加 `topic_key text`（归一化主题）+ 唯一索引。迁移要求：幂等、`workspace_id` 已有、表已有 RLS（只加列与索引，不改策略）。**schema 变更单独提交。**
- **历史数据**：本地一次性归并脚本，重复行按 `raised_count` 求和后删除（`🧑` 需用户确认删数据）。
- **RED**：`promptHandlers` 单测（同一 topic 两次运行 → 一次 upsert，`raised_count` 递增）；service 单测（`raised_count` 来自 COUNT 语义而非模型字数）。
- **风险**：`topic` 是自由文本，`topic_key` 归一化（去标点、去空格、小写）后仍可能误并。缓解：主题 > 30 字时截断，并在归并脚本里输出前 20 组供人工核对。

### 6.6 G-B6 / G-B7 / G-B8 / G-B9 面板整理

| Goal | 改动 | 验证 |
|---|---|---|
| G-B6 | ②⑥⑦ 合并为一个面板、三个 tab（目录 / 一页纸 / 场次），共用一次 `/briefs`；罗盘的 `ceo_prisms`、`ceo_attention_alloc` 数据移回 Compass | `vite build` + 手工：请求次数从 3 降到 1（DevTools） |
| G-B7 | ④ 只显示董事会相关子集（按 `scope_ids` 与董事关联），并链接到 Tower；删除"与塔台实时一致"表述 | api 单测（子集 SQL）+ `vite build` |
| G-B8 | ⑤ 与 hero 的 3 个 questions 二选一：保留 hero questions，⑤ 折叠或删除（D-B2） | 静态守卫 |
| G-B9 | ③ 外脑批注折叠进二级 tab | `vite build` |

四个 goal 都改 `Boardroom/index.tsx`，**必须串行提交**，否则冲突不可控。

### 6.7 G-B5 页头与文案对齐（P1-4、7.5 的三处说明）

- **改动**：二选一——页头渲染 4 个字段，或后端只算页头需要的。推荐**后端只算 `metric`**（省 3 个查询），并在两处面板 meta 上改成真实行为。
- **RED**：`boardroom-service.test.ts` 断言 `getBoardroomDashboard` 不再调用未使用的聚合（用假 db 的 `query` 调用次数断言）。
- **风险**：减少查询会改变 `/dashboard` 的响应字段，需确认前端无其他消费点。

### 6.8 G-B10 hero 规则层重写（P3）

- **改动**（`consistency.ts` + `consistencyRun.ts`）：
  1. 加统一门禁：`findings` 中 `severity === 'high'` 必须 `evidence.length > 0`，否则自动降 `medium`。
  2. `decision_reversal`：加 90 天时间窗（与 `recentDecisions` 一致），严重度降 `medium`；沿用旧口径的 brief 才升 `high`。
  3. `overdue_commitments_exposure`：SQL 只取 `status = 'late'`（去掉 `at_risk`），文案改为"已逾期"。
  4. `repeated_unanswered_concerns`：evidence 指向 `source_meeting_id`；依赖 G-B4 的真实 `raised_count`。
  5. `brief_coverage_drift`：**先下线**（D-B4），换判定方法前不再产出。
  6. 规则层接收"近 14 天已办结事项"，已闭环的关切不再进 findings。
- **RED**：`boardroom-consistency.test.ts` 增 6 组用例（各规则的时间窗、`at_risk` 排除、无证据降级、已办结下沉）。
- **验收**：api 单测；hero 首屏的 findings 数从"12 条结论"降到可控。
- **风险**：规则层输入形状变化（新增 `closedIssues`），`consistencyRun.ts` 的指纹计算需同步，否则缓存不失效。

## 7. 顺序、分支与文件重叠

| 分支 | 内容 | goal 数 | 备注 |
|---|---|---|---|
| `feat/ceo-contract-guard` | G-P6 | 1 | 只加测试，零生产代码 |
| `feat/ceo-tower-ledger` | G-T1…G-T7 | 7 | G-T5 依赖 D-X2 |
| `refactor/ceo-boardroom-signal` | G-B1…G-B10 | 10 | G-B4 含 schema，单独提交 |

**重叠文件（会冲突）**

| 文件 | 涉及 |
|---|---|
| `webapp/src/apps/ceo/rooms/_shared/DataState.tsx` | G-T2（降级态）、G-B2/G-B3（提示条） |
| `api/src/modules/ceo/rooms/freshness.ts` | 仅 G-B3 |
| `webapp/src/apps/ceo/rooms/Boardroom/index.tsx` | G-B6/G-B7/G-B8/G-B9/G-B5（必须串行） |
| `api/tests/unit/ceo/_clientContract.ts` | 仅 G-P6，但后者 goal 会 import 它 |

建议：**先落地 G-P6**（否则后续每个 goal 都可能重新踩 404），再并行开 Tower 与 Boardroom 两条分支，`DataState.tsx` 由 Tower 分支先改，Boardroom 分支后合。

## 8. 每个 goal 的固定验收

1. `cd api && npx tsc --noEmit`
2. `cd api && pnpm exec vitest run tests/unit`（只增不减）
3. 改过 `webapp/**` → `cd webapp && npx tsc --noEmit && npx vite build`
4. 无 schema 变更 → 声明；有 schema → 单独提交 + 本地执行两次验证幂等
5. 更新 [006-execution-progress.md](006-execution-progress.md) 一行
6. 一个 `fix:` / `refactor:` 提交，正文写改动、测试数、`Relates: ADR-006 CEO 信噪比审计 · 第 N 节 G-XX`

## 9. 不在本计划范围

- finding 身份与状态机（`acked` / `snoozed`）、首页"今日先看"取舍、负反馈机制——第 10 节的后续方向，尚未立项。
- 时间面板（`ceo_time_roi` / `ceo_attention_alloc`）的恢复显示或删除（D-M4 未决策）。
- Compass / Situation / War Room / Balcony 的面板合并（审计只做了广度盘点）。
- 租户隔离线（T1–T5）：写路径的 workspace 条件已在 P0 补上，但 RLS 仍不生效，**不接第二个真实用户**。
- 旧壳 `/api/v1/commitments/:id/status` 收敛到 `/api/v1/ceo/...`（Tower 的写路径迁移）。

## 10. 新增待确认（实施中会撞到）

| 编号 | 问题 | 推荐 |
|---|---|---|
| D-X1 | DelayShape 的宽限从 0 → 7 天，hero 逾期数会下降，是否接受？ | 接受；在提交信息与面板 meta 同时写明「7 天宽限」 |
| D-X2 | Tower 的会后判断面板：删除、移到 Boardroom、还是只留接口？ | 删除面板、接口保留给 Boardroom 的 rebuttal 输入 |
| D-X3 | 多选 scope 的语义是"并集（任一 scope 命中即计入）"还是"交集"？ | 并集；`scope_ids && $1[]` 已满足，但需要文案写清"任一范围命中" |
| D-X4 | `brief_coverage_drift` 直接下线，还是先换判定方法？ | 直接下线（当前方法系统性误报，下线比留着更诚实） |
| D-X5 | 页头 4 个字段：接上渲染，还是后端只算 1 个？ | 后端只算 `metric`，省 3 个查询 |
| D-X6 | 关切 `topic_key` 的归一化规则与唯一索引是否现在做？ | 现在做（否则 G-B10 的证据链没有可信底座） |
| D-X7 | `ceo_time_roi` / personal rhythm 去掉共享工作区并入，会导致跨工作区数据消失，是否接受？ | 接受；与 D-B7"可见不可改"方向一致 |

## 附录：关键位置

| 用途 | 位置 |
|---|---|
| 现有契约守卫（模板） | `api/tests/unit/ceo/boardroom-client-contract.test.ts` |
| Tower 服务与聚合 | `api/src/modules/ceo/rooms/tower/{service,aggregator,heatmap-service}.ts` |
| Tower hero 与运行 | `api/src/modules/ceo/rooms/tower/{delayShape,delayShapeRun,router}.ts` |
| Boardroom hero 规则与运行 | `api/src/modules/ceo/rooms/boardroom/{consistency,consistencyRun}.ts` |
| Boardroom 服务与路由 | `api/src/modules/ceo/rooms/boardroom/{service,router}.ts` |
| 关切写库 | `api/src/modules/ceo/pipelines/promptHandlers.ts` |
| 房间新鲜度 | `api/src/modules/ceo/rooms/freshness.ts` |
| 前端共享态组件 | `webapp/src/apps/ceo/rooms/_shared/DataState.tsx` |
| 已有旧编号改造用例 | `api/tests/unit/ceo/rooms-p1-p3-overhaul.test.ts` |