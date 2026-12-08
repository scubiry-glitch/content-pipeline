# GLM × claude CLI 集成参考（mode='claude-cli' + provider 覆盖）

> 给其他分支 agent 的速查。核心思想：**claude CLI 不关心后端是谁** —— 只要把
> `ANTHROPIC_BASE_URL` / `ANTHROPIC_AUTH_TOKEN` 指向任意 Anthropic 兼容端点，
> 同一个 `claude -p` 调用链就能原样复用。GLM 走智谱的 Anthropic 兼容网关
> `https://open.bigmodel.cn/api/anthropic`。

## 1. 调用链总览

```
POST /api/v1/meeting-notes/runs
  body: { scope:{kind:'meeting', id}, axis:'all', mode:'claude-cli',
          provider:'glm', triggeredBy:'manual' }
        │  provider 写入 mn_runs.metadata.provider
        ▼
runEngine (WORKER_ID 匹配 run-routing.json 后领取, state=pending→running)
        │  llmProvider = payload.provider ?? null
        ▼
claudeCliRunner.spawnOneTurn()
        │  env = claudeCliEnv('glm')   ← 关键分流点
        ▼
sh -c "claude -p [--resume <sid>] --model glm-5.3-flash
       --tools '' --strict-mcp-config --disable-slash-commands --setting-sources project,user
       --output-format json --max-turns 1 < <promptFile>"
        ▼
智谱网关 (Anthropic /v1/messages 兼容) → glm-5.3-flash
        ▼
result JSON 解析 → mn_* 表落库 + assets.metadata.analysis + 版本快照
```

## 2. 环境变量（api/.env）

```bash
# 主进程级：GLM 网关三件套（HTTP provider 与 CLI 覆盖共用）
ANTHROPIC_BASE_URL=https://open.bigmodel.cn/api/anthropic
ANTHROPIC_AUTH_TOKEN=<智谱 key>          # ~/.pi/agent/auth.json 的 zhipu 项
ANTHROPIC_MODEL=glm-5.3-flash

# CLI 专用
CLAUDE_CLI_BIN=/Users/oz/.local/bin/claude   # 缺省 'claude'
CLAUDE_CLI_TIMEOUT_MS=1500000                # 25min；缺省 600s 不够长会跑
CLAUDE_CLI_MODEL=opus                        # 仅 OAuth 通道缺省；GLM 通道被 ANTHROPIC_MODEL 覆盖
WORKER_ID=local-mac                          # run-routing 路由匹配

# 可选
MN_CLAUDE_CWD_BASE=/data/cli-workspaces      # 每条 run 落 <base>/<scopeKind>/<scopeId> 隔离 cwd
```

密钥取自 pi 的 `~/.pi/agent/auth.json`（zhipu 项）—— 不需要智谱之外的新账号。

## 3. env 分流：`claudeCliEnv(providerOverride)` ★核心机制

```ts
export function claudeCliEnv(providerOverride?: string | null): NodeJS.ProcessEnv {
  const env = { ...process.env };
  if (providerOverride?.trim()) {
    // GLM 通道：保留 ANTHROPIC_* 网关 env → CLI 直打智谱兼容端点
    env.MAX_THINKING_TOKENS = '1024';       // ★必须，见下
    return env;
  }
  // 默认：剥掉网关三件套 → CLI 回退 ~/.claude/.credentials.json 的 OAuth 直连 Anthropic
  delete env.ANTHROPIC_BASE_URL;
  delete env.ANTHROPIC_AUTH_TOKEN;
  delete env.ANTHROPIC_API_KEY;
  return env;
}
```

- 主进程的 `ANTHROPIC_*` 保留给 HTTP provider（专家库/oneshot 用）；**只在 CLI 子进程层决定去留**。
- **`MAX_THINKING_TOKENS=1024` 是 GLM 通道的硬性要求**：智谱网关默认自适应 thinking，
  复杂 prompt 会长时间思考拖穿超时（实测 run `5d4971d7`）。CLI 看到该 env 会发
  `thinking:{type:'enabled',budget_tokens:1024}`，网关支持。不要设 0（禁用会引发别的异常）。

## 4. spawn 参数逐项（都有踩坑原因，别删）

| 参数 | 原因 |
|---|---|
| `-p` | 非交互一次性模式 |
| `--resume <sid>`（可选） | repair 重发/续接上一会话；sid 是 UUID shell-safe |
| `--model <name>` | 解析优先级：run.llmModel > `ANTHROPIC_MODEL`（provider 覆盖时）> `CLAUDE_CLI_MODEL`（默认 opus） |
| `--tools '' --strict-mcp-config --disable-slash-commands`（`cliIsolationFlags()`） | **没有任何可用工具**，强制单 turn 直出 JSON（不会因调工具撞 `--max-turns 1`）。2026-12-07 起替代 `--disallowed-tools`：后者只禁止调用，**工具定义 / MCP / skills 仍随每次请求发送**，实测单次固定开销 23503 token → 1003。GLM 网关无缓存、全价计费，这部分省得最多。`MN_CLI_LEGACY_TOOL_FLAGS=1` 回退旧写法（旧写法注意：不含 SlashCommand，CLI ≥2.1.x 已移除该名，传入会 exit 1） |
| `--setting-sources project,user` | 项目级隔离 + 允许读 user settings 的认证 |
| `--output-format json` | 单个 result JSON（含 `result` 文本、`usage`、`session_id`） |
| `--max-turns 1` | 强制一轮出结果 |
| stdin `< promptFile` | 长 prompt（转写文本 33-50k 字）走文件，不经 argv |

**不要用的参数**：`--bare`（要求 `ANTHROPIC_API_KEY` env，OAuth 场景 401）；
`--no-session-persistence`（fresh 返回的 session_id 写回 assets 后，下次 `--resume`
必命中 "No conversation found" → 死锁直至清 sid）。

## 5. 进程与超时

- `spawn('sh', ['-c', cmd], { detached: true, ... })` → sh+claude 同进程组；
  超时 `process.kill(-proc.pid, SIGKILL)` **整组通杀**。detached:false 时只杀到 sh，
  孙子 claude 变孤儿仍握 stdout → EOF 永不到 → run 永挂 'running'。
- spawn 后立刻把 `cliPid/cliPgid/apiPid/apiHost/cliStartedAt` 写进
  `mn_runs.metadata`：API 被杀后，新 API 起来 60s 内 `recoverOrphanCliRuns` 精确收尾。
- 超时 `cliTimeoutMs()` **惰性读 env**（模块级常量看不到 .env，曾致 CLAUDE_CLI_TIMEOUT_MS 永远 fallback 600s）。

## 6. 容错链

1. **JSON.parse 失败** → `tryRepairJson` 静态修复（截断补全/去 BOM/剥 markdown 围栏）；
2. 还不行 → **`--resume <sid>` 重发**让模型自修（同 env 分流，GLM 同样走网关）；
3. 都失败 → salvage 提取顶层 key 兜底；
4. **瞬时错误**（网关 5xx/overloaded/529 等，标 retryable）→ backoff 后 **fresh 重跑**（不 --resume，避免续接坏 session），上限 N 次。

## 7. 结果解析与记账

```ts
const usage = outerJson.usage ?? outerJson.message?.usage ?? {};
inputTokens      = usage.input_tokens
outputTokens     = usage.output_tokens
cacheReadTokens  = usage.cache_read_input_tokens ?? 0   // GLM 恒 0，见下
sessionId        = outerJson.session_id                  // 解析成功即早写库（resume 凭证）
```

- `session_id` 在 outer JSON 解析成功的瞬间就写库（哪怕后续校验失败，下条 run 仍能续接）。
- **GLM 网关不支持 prompt caching**（实测：同前缀 ×3 次 `cache_creation_input_tokens=null`、
  `cache_read_input_tokens=0`、input 全额计费）→ GLM 通道 `cacheReadTokens` 恒 0，
  别指望缓存省钱。

## 8. 已知实测数据（glm-5.3-flash，银联×江苏银行 6,730 字转写）

| 指标 | 值 |
|---|---|
| 端到端耗时 | ~600 s（GLM-oneshot 134s / staged 75s） |
| input / output tokens | 49.4k / 117.9k |
| 缓存命中 | 0（网关不支持） |
| 落库产物 | mn_decisions 5 / open_questions 4 / commitments 8 + 16 轴分析 + wiki |

## 9. 移植到其他 provider（DeepSeek/Kimi 兼容端点等）的检查单

1. 端点必须实现 Anthropic `/v1/messages`（含流式与 `thinking` 参数容错）；
2. `claudeCliEnv` 加对应分支：保留其网关 env + 设 `MAX_THINKING_TOKENS`（确认该网关是否接受 thinking 字段，不接受则需 CLI 侧能吞掉不支持告警）；
3. 入队时 `provider:'<name>'` → `mn_runs.metadata.provider` → runEngine 透传 `llmProvider`；
4. 确认 `--model` 接受该网关的模型名；
5. 灰度先跑一条短会议验证：JSON 可解析、session_id 落库、usage 三元组非零；
6. 记录 `cache_read_input_tokens` —— 多数国产网关不支持缓存，成本按全价估。

## 10. thinking 查看（2026-12-07）

`--output-format json` 的结果里没有 thinking。claude CLI 会把完整对话写到
`~/.claude/projects/<cwd>/<session_id>.jsonl`，其中 `type:'thinking'` 块就是思考过程。
`readSessionThinking(sid)`（claudeCliRunner）读出来，cp 成功后写进
`mn_runs.metadata.cliThinking = { blocks, chars, text(前 2 万字) }`。
GLM 通道（`MAX_THINKING_TOKENS=1024`）与 OAuth Claude（自适应思考）都适用；读不到时为 null，不影响 run。

## 11. staged 的 claude CLI 引擎与 prompt cache（2026-12-07）

- `MN_STAGED_LLM=claude-cli`：staged 全部 LLM 调用走 `ClaudeCliLLMProvider`（OAuth 直连 Anthropic，模型 `MN_STAGED_CLAUDE_MODEL`，默认 sonnet）。
- 共享前缀写进 `--system-prompt-file`（放 user 只命中 Claude Code 自带系统提示）；Stage 3 默认预热后并行：
  同一场会议后 3 路各命中约 90%。
- GLM 通道不适用：claude CLI 打智谱 Anthropic 兼容网关，缓存读写都是 0（与第 7 节一致）。
  智谱原生端点（`zhipu` provider）单次小探针能命中，但 Stage 3 负载下 0–8%，前缀放 system、预热后等待都无改善。
- 各通路复测：`npx tsx src/scripts/probe-prompt-cache.ts`（报告写 `docs/prompt-cache-probe-<日期>.md`）。

## 12. 2026-12-07 实测（新参数，GLM 通道，同一场 6730 字会议）

| 指标 | 值 |
|---|---|
| 固定开销（极短 prompt 的 input） | 旧 `--disallowed-tools` 20503 → 新 `--tools ''` 1707 |
| 首轮 input | 16054（整段 prompt，几乎无额外开销） |
| 结果 | **失败**：inner JSON.parse 失败，`--resume` 自修 180s 超时 |
| 耗时 | 457s 生成 + 180s 自修 |

**失败原因（从 session jsonl 读出）**：
1. 首轮撞到 CLI 默认输出上限 32000 token（`stop_reason=max_tokens`）：其中 thinking 约 6 万字，
   正文只写了 1.4 万字就被截断。
2. CLI 自动续写（"Output token limit hit. Resume directly"），第二轮再写 3.9 万字；`--output-format json`
   的 `result` 只含最后一段，JSON 从中间开始 → 解析失败。两段直接拼接也不是合法 JSON（接缝处有错位）。
3. **`MAX_THINKING_TOKENS=1024` 在智谱网关上没有生效**：thinking 远超 1024（约 6 万字），第 3 节"网关支持 budget"的结论需要修正。

**thinking 内容**：英文为主，主要在推理说话人归属（模型根据转写中的称谓推断说话人所属的一方）、
时间段切分和 schema 字段取舍，有实际价值，但篇幅远超预算。

## 旧版 worker 的运行参数

旧版 Claude CLI 新建和恢复会话默认使用一轮。部署环境可设置 `MN_CLI_MAX_TURNS=10` 允许最多十轮。旧版 oneshot 可以用现有的 `MN_ONESHOT_TRANSCRIPT_MAX_CHARS` 设置原文长度阈值。需要始终使用完整转写的部署可将它设为 `9007199254740991`，覆盖所有 JavaScript 字符串长度。
