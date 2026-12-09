# LLM 成本可观测盘点（ADR-007 G4.3）

> 2026-12-09 盘点，只记现状，不改代码。数据取自活库 `author` 最近 30 天的 `mn_runs`；查询见文末，可复跑。
> WHY 的要求是"每次运行的成本可观测、有上限"。

## 结论

1. **能看到成本的只有一张表一列：`mn_runs.cost_tokens`。** 全库没有别的 token / 费用列（`asset_ai_analysis.l1_token_count` 是文本长度，不是调用用量）。`mn_runs` 之外的调用（内容库、专家库、研究产品、旧壳）一律不记。
2. **`mn_runs` 自己的覆盖率也很低：最近 30 天会议分析 320 个 run 只有 22 个有数（7%），CEO 266 个有 40 个（15%）。**
   - 会议分析主力 **staged 模式 277 个 run 只有 6 个有数**。原因是用量计数器 `llmUsageStorage` 写好了，但 `runEngine` 从没用 `llmUsageStorage.run()` 包住执行（只有评测脚本包了），staged 全程拿不到计数器——连 `metadata.staged.promptCache` 也是 259/259 为空。
   - CEO 里 6 类"房间功能"（say-do 审计、premortem、一致性检查等，62 个 run）调了模型但没调 `recordLlmCost`。
   - CEO 另有 158 个 run（`panorama-aggregate` 纯聚合、`g1` 委托给会议分析）本来就不调模型，没数是对的。
3. **没有任何 token 或金额上限。** 现有的"上限"都是**每日调用次数**（内容库 5 处 `dailyLimit`），加上会议分析的并发数。单个 run 能花多少、一个工作区一天能花多少，系统不知道也不拦。
4. 已记录的量级不小：22 个会议分析 run 合计 **3,965 万 token**（约 180 万 / run，claude-cli 全流程为主）。按这个量级，未记录的 270 多个 staged run 是成本盲区的主体。

## 计费方式

| 通道 | 怎么付钱 | token 的意义 |
|---|---|---|
| Anthropic 兼容接口（`ANTHROPIC_BASE_URL`，现走 GLM，如 `glm-5.3-flash`） | 按 token | 直接就是钱 |
| DeepSeek（`DEEPSEEK_API_KEY`）、Kimi、OpenAI、硅基流动、火山、智谱 | 按 token | 直接就是钱 |
| Claude Code CLI / Codex CLI（`claudeCode.ts`、`codex.ts`、`claudeCliLlm.ts`） | 订阅 | 不直接是钱，但决定会不会撞额度 / 429 |
| 信息图出图（`infographics/renderer.ts`，`images/generations`） | 按张 | 不是 token，已有每日张数上限 |

## Provider（`api/src/providers/`，15 个文件）

| 文件 | 作用 | 响应里解析的用量字段 |
|---|---|---|
| `index.ts` | `LLMRouter`：按任务类型选 provider，`generate()` / `complete()` | **不落库**，也不向调用方汇总 |
| `base.ts` | `fetchWithTimeout` 等公共件 | — |
| `rateLimiter.ts` | 请求速率限制（次数/秒），不是成本上限 | — |
| `cacheProbe.ts` | 探测前缀缓存是否命中 | 缓存字段 |
| `claude.ts` | Anthropic Messages | `input_tokens` `output_tokens` `cache_read_input_tokens` |
| `zhipu.ts` | 智谱（兼容两种格式） | `prompt_tokens` `completion_tokens` `cached_tokens` `cache_read_input_tokens` |
| `openai.ts` | OpenAI 兼容 | `prompt_tokens` `completion_tokens` `cached_tokens` |
| `siliconFlow.ts` | 硅基流动 | `prompt_tokens` `completion_tokens` |
| `volcanoEngine.ts` | 火山方舟 | `input/output_tokens` 或 `prompt/completion_tokens` |
| `claudeCode.ts` | Claude Code CLI | `input_tokens` `output_tokens` |
| `kimi.ts` | Kimi | **不解析** |
| `claudeCliLlm.ts` | CLI 包装成 LLM 接口 | **不解析** |
| `codex.ts` | Codex CLI | **不解析** |
| `dashboardLlm.ts` | 看板用的小模型调用 | **不解析** |
| `mock.ts` | 测试 | 假数据 |

provider 层大多能拿到用量，问题在**调用方把它丢了**。

## 调用方

### 记到 `mn_runs.cost_tokens` 的

| 路径 | 30 天 run 数 | 有数 | 说明 |
|---|---|---|---|
| 会议分析 `claude-cli` 模式（`runEngine` → `claudeCliRunner`） | 34 | 8 | 成功的都有；失败的 24 个不记（花了也不记） |
| 会议分析未标 mode 的早期 run | 4 | 4 | — |
| 会议分析 `api-oneshot` 模式 | 5 | 4 | 同上 |
| 会议分析 **`staged` 模式**（`stagedRunner`） | 277 | **6** | 计数器没接上，见结论 2 |
| CEO 提示类 handler（`promptHandlers.ts`、`runHandlers.ts` 的 `recordLlmCost`） | 40 | 40 | 失败的也记，做得最完整 |
| CEO 房间功能 6 类：`compass/sayDoRun`、`war-room/premortemRun`、`boardroom/consistencyRun`、`balcony/threeQuestionsRun`、`situation/blindspotRun`、`tower/delayShapeRun` | 62 | **0** | 调了 `deps.llm.invoke` 但没调 `recordLlmCost` |
| CEO 非模型 run（`panorama-aggregate`、`g1`） | 158 | 0 | 不调模型，正常 |

### 完全不记的（在用模块）

| 调用方 | 走哪 | 现有限制 |
|---|---|---|
| `modules/content-library/adapters/pipeline.ts`（抽取、事实、实体） | `LLMRouter` | 无 |
| `modules/content-library/model/provider.ts`（选题、质检等模型任务） | `LLMRouter` | **`content_model_job_daily` 按工作区 × 任务 × 天计调用次数，超了拒绝**；有输入哈希缓存 |
| `content-library` 讨论分析 / 自愈 / 选题候选 | 同上 | 各自 `dailyLimit`（次数） |
| `modules/content-library/infographics/*` | 出图接口 | `dailyLimit`（张数），远程队列同 |
| `modules/expert-library/{router,adapters/pipeline}.ts` | `LLMRouter` | `expert_invocations` 记了调用，但没有 token 列 |
| `modules/research-products/composition.ts` | `LLMRouter` | 无 |
| `modules/meeting-notes/router.ts`（会议问答等非 run 调用）、`axes/_shared.ts`、`lib/archiveBatch.ts` | `LLMRouter` / CLI | 无 |
| `api/src/scripts/*`（9 个：回填、评测、种子、专家画像） | 直接调 | 手工跑，无 |

### 冻结旧壳（不改，只列出）

`services/` 下 17 个（`llm.ts`、`production.ts`、`streaming*`、`draftGenerator.ts`、`sequentialReview.ts`、`webSearch.ts`、`kimi-coding.ts`、`assets-ai/embedding.ts` 等）、`agents/` 4 个、`routes/llm.ts`。全部不记用量。按 ADR-007 G2 的决定这些只冻结不改；它们若仍有流量，成本只能从 provider 账单侧看。

## 上限现状

| 层级 | 有没有 | 在哪 |
|---|---|---|
| 单次调用 `max_tokens` | 有，各调用方自己传 | `LLMRouter.complete({ max_tokens })` 等 |
| 单个 run 的总 token / 金额 | **无** | — |
| 每工作区每天调用次数 | 仅内容库 | `content_model_job_daily`、各 `dailyLimit` |
| 每工作区每天 token / 金额 | **无** | — |
| 全局速率 | 有（次数/秒） | `providers/rateLimiter.ts` |
| 会议分析并发 | 有 | `RunQueue` 并发、`MN_RUN_CONCURRENCY_FILE` |

## 缺口 → 后续 goal 候选（本 goal 不实现）

按"花得多、改得少"排序：

| # | 缺口 | 改法提要 | 量级 |
|---|---|---|---|
| C1 | staged 模式不记用量 | `runEngine` 执行 run 时包 `llmUsageStorage.run(counter, …)`，结束写 `cost_tokens`；失败的 run 也写 | 一处改动，覆盖 87% 的会议分析 run（277/320） |
| C2 | CEO 房间功能 6 类不记 | 在这 6 个 `run*` 里调已有的 `recordLlmCost` | 6 处，各几行 |
| C3 | 失败 run 不记（会议分析） | C1 顺带：`finally` 里写 | — |
| C4 | `mn_runs` 之外的调用无处可记 | `LLMRouter.generate/complete` 统一写一张 `llm_calls`（工作区、调用方、provider、模型、in/out/缓存 token、耗时），调用方零改动 | 一张表 + 路由层一处 |
| C5 | 没有 token / 金额上限 | 在 C4 的表上做每工作区每日预算，路由层超额拒绝；单 run 上限放 `runEngine` | 依赖 C4 |
| C6 | `kimi.ts`、`claudeCliLlm.ts`、`codex.ts`、`dashboardLlm.ts` 不解析用量 | 补解析；CLI 类可从 `--output-format json` 拿 | 4 个文件 |

**2026-12-09 已做 C1、C2、C3**（staged 包进用量计数器，失败 run 走同一 finalize 也记；CEO 6 类房间功能在派发处包 `withCostRecording`）。注意：staged 走 claude-cli provider 时 `claudeCliLlm.ts` 不解析用量，计数器只记到调用次数、token 为 0，要等 C6。

**C4、C5 用户 2026-12-09 决定暂不做。**

C1、C2 是纯补漏，建议直接做；C4、C5 涉及新表和拦截策略，需要用户定预算口径（按 token 还是按钱、每工作区多少）后再立 goal。

## 复跑用的查询

```sql
-- 覆盖率：按模块 / 模式 / provider / 状态
SELECT module, metadata->>'mode', COALESCE(metadata->>'llmProvider', metadata->>'provider'), state,
       count(*), count(*) FILTER (WHERE cost_tokens > 0)
  FROM mn_runs WHERE created_at > now() - interval '30 days'
 GROUP BY 1, 2, 3, 4 ORDER BY 5 DESC;

-- CEO 各轴：有没有 provider、有没有 token
SELECT axis, count(*) FILTER (WHERE COALESCE(metadata->>'llmProvider', '') = ''),
       count(*) FILTER (WHERE cost_tokens > 0)
  FROM mn_runs WHERE module = 'ceo' AND created_at > now() - interval '30 days'
 GROUP BY 1 ORDER BY 2 DESC;

-- 全库 token / 费用类列
SELECT table_name, column_name FROM information_schema.columns
 WHERE table_schema = 'public' AND column_name ~ '(token|cost|usage|price|spend|budget)';
```
