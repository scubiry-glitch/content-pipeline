// runs/claudeCliRunner.ts — spawn `claude -p` 一次性生成会议纪要 + 多轴分析
//
// 由 runEngine.execute() 在 mode='claude-cli' 时调用。流程：
//   1. 拉转写正文（assets.content）
//   2. 用 promptTemplates/claudeCliFullPipeline.buildFullPrompt 拼整段 prompt
//   3. spawn('claude', ['-p', '--output-format', 'json', '--max-turns', '1'])
//   4. stdin 喂 prompt; 等进程结束; 解析 outer JSON 拿 result + usage
//   5. 解析 inner JSON; zod 校验
//   6. 返回 { meeting, participants, analysis, axes, cliPersonMap }
//      runEngine 接着调用 persistAnalysisToAsset + persistClaudeAxes 落库
//
// 错误处理：
//   - spawn 失败 / 超时 → throw with reason
//   - exit code != 0 → throw 包含 stderr
//   - JSON.parse 失败 → 把 raw stdout（截断 200KB）记到 mn_runs.metadata.cliRaw 再 throw
//   - zod 失败 → 同上 + reason='claude-cli-output-malformed'

import { spawn } from 'node:child_process';
import { writeFile, unlink, mkdir } from 'node:fs/promises';
import { tmpdir, hostname, homedir } from 'node:os';
import { readdirSync, existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { jsonrepair } from 'jsonrepair';
import type { MeetingNotesDeps } from '../../types.js';
import type { ExpertSnapshot, ExpertRoleAssignment } from '../expertProfileLoader.js';
import { buildFullPrompt } from '../promptTemplates/claudeCliFullPipeline.js';

// ============================================================
// 入参 / 出参
// ============================================================

export interface ClaudeCliRunnerCtx {
  expertRoles: ExpertRoleAssignment | null;
  expertSnapshots: Map<string, ExpertSnapshot>;
  preset: 'lite' | 'standard' | 'max';
  decoratorChain: string[];
  scopeConfig: null | { preset: string; strategies?: string[]; decorators?: string[] };
  meetingKind: string | null;
  meetingTitle: string;
  /** parseMeeting 返回的参会人（按 mn_people.id 已经入库） */
  participantsFromParse: Array<{ id: string; name: string }>;
  /** 续接已有 claude session（meeting / scope 各自维护）；首次跑为 null */
  resumeSessionId?: string | null;
  /** 瞬时网关错误（5xx/524/429/空结果）自动重试剩余次数；缺省 = TRANSIENT_MAX_RETRIES */
  transientRetriesLeft?: number;
  /** 'meeting' 用 claudeCliFullPipeline.buildFullPrompt；'scope' 用 claudeCliScope.buildScopePrompt */
  promptKind?: 'meeting' | 'scope';
  /** scope-level run 用：上层注入的预拼好的 prompt（this runner 不参与构造） */
  prebuiltPrompt?: string;
  /** scope 类型 ('meeting' | 'project' | 'client' | 'topic' | 'library')；
   *  跟 ctx.promptKind 不同语义 —— scopeKind 是 run 的 scope 维度，promptKind 是 prompt 选哪套模板。
   *  用来配合 MN_CLAUDE_CWD_BASE env 决定 spawn 时 cwd。 */
  scopeKind?: string | null;
  /** scope id (UUID)，meeting 类型下 = meetingId；project/client/topic 下 = scope row uuid。
   *  跟 scopeKind 一起决定 cwd 路径。 */
  scopeId?: string | null;
  /** 覆盖 LLM provider（如 'glm'）：非空时 spawn 保留主进程 ANTHROPIC_* 网关 env，让 claude CLI 打到覆盖网关；缺省剥掉走 OAuth */
  llmProvider?: string | null;
  /** 覆盖模型名（--model）；缺省 CLAUDE_CLI_MODEL（'opus'），provider 覆盖时缺省回退 ANTHROPIC_MODEL */
  llmModel?: string | null;
}

export interface ClaudeCliRunnerHooks {
  writeStep: (
    key: 'spawn' | 'streaming' | 'parsing' | 'persisting',
    ratio: number,
    msg?: string,
  ) => Promise<void>;
  bumpUsage: (input: number, output: number) => void;
  /** 把异常情况下的 raw stdout 记到 mn_runs.metadata.cliRaw（截断） */
  recordCliRaw: (raw: string) => Promise<void>;
  /** 把 claude 返回的 session_id 立刻落库（assets/mn_scopes.metadata.claudeSession.sessionId）。
   *  早写动机：outer JSON 解析成功 = sid 是真凭证（fresh 落盘 jsonl / resume 命中已有 jsonl）。
   *  不能等 inner JSON.parse + validate 都过才写——claude 偶尔输出脏 JSON（多 `}` / 漏 `,`）
   *  会让 runner throw，旧代码事后写就丢了 sid → 下次 run 又走 fresh，永远续接不上。 */
  recordSessionId?: (sessionId: string) => Promise<void>;
  /** P1b: 所有自救（tryRepairJson + --resume 重发）都失败时，把能从坏 JSON 提取的顶层 key
   *  原样落到 mn_runs.metadata.partialInner，让会议元数据 / 参会人这类前段字段不至于全丢，
   *  也方便人工恢复。caller 失败时 swallow，不阻塞 throw 流程。 */
  recordPartialInner?: (partial: Record<string, any>) => Promise<void>;
}

export interface ClaudeCliRunnerResult {
  /** Claude 输出的 meeting 元数据原样透传 */
  meeting: Record<string, any>;
  /** Claude 输出的 participants 数组（含 'p1'/'p2' localId + name + role + tone + speakingPct） */
  participants: Array<{
    id: string;
    name: string;
    role?: string;
    initials?: string;
    tone?: 'neutral' | 'warm' | 'cool';
    speakingPct?: number;
  }>;
  /** Claude 输出的 analysis 块（结构与 composeAnalysis.AnalysisObject 对齐） */
  analysis: Record<string, any>;
  /** Claude 输出的 axes 块（people / knowledge / meta / projects + tension） */
  axes: Record<string, any>;
  /** localId 'p1' → mn_people.id (UUID) 反查表，供 persistClaudeAxes 把 axes 里的 who 转成真实 person_id */
  cliPersonMap: Record<string, string>;
  /** Claude session id（从 outerJson.session_id 解析） */
  sessionId: string | null;
  /** 输入 token（用来检测 scope session 累积是否接近 200K context） */
  inputTokens: number;
  /** 是否命中 prompt cache（cache_read_input_tokens > 0 的话说明 --resume 起作用了） */
  cacheReadTokens: number;
  /** 模型思考过程（从 session jsonl 读出；没有 thinking 或读不到时为 null） */
  thinking?: { text: string; blocks: number } | null;
  /** Claude 输出的 facts SPO 数组（直接透传，由 persistClaudeFacts 落 content_facts）
   *  Phase H: 每条多了 taxonomy_code (E07.LLM 等) */
  facts: Array<{
    subject?: string;
    predicate?: string;
    object?: string;
    confidence?: number;
    taxonomy_code?: string;
    context?: { quote?: string; [k: string]: unknown };
    [k: string]: unknown;
  }>;
  /** Claude 输出的 wikiMarkdown 块（sourceEntry + entityUpdates）
   *  Phase H: entityUpdates 改契约为 type/subtype/canonicalName/initialContent/blockContent */
  wikiMarkdown: {
    sourceEntry?: string;
    entityUpdates?: Array<{
      // Phase H 新形态
      type?: 'entity' | 'concept';
      subtype?: 'person' | 'org' | 'product' | 'project' | 'event'
              | 'mental-model' | 'judgment' | 'bias' | 'counterfactual';
      canonicalName?: string;
      aliases?: string[];
      initialContent?: string;
      blockContent?: string;
      // 旧契约（兼容老 prompt 输出，过渡期保留）
      entityName?: string;
      appendMarkdown?: string;
    }>;
  };
  /** scope-level run 才用：scopeUpdates 块 */
  scopeUpdates?: Record<string, any>;
}

// ============================================================
// 工具
// ============================================================

// 注：必须惰性读取 —— server.ts 的静态 import 会先于 dotenv.config() 求值，
// 模块级常量在加载时看不到 .env（曾导致 CLAUDE_CLI_TIMEOUT_MS 永远 fallback 600s）。
// 默认 1200s（2026-12-07 从 600s 上调：cp 输出 4.5–7.3 万 token，实测 360–590s，600s 常撞线）
const cliTimeoutMs = () => Number(process.env.CLAUDE_CLI_TIMEOUT_MS ?? 1_200_000);
const cliBin = () => process.env.CLAUDE_CLI_BIN?.trim() || 'claude';
// 默认 opus —— 16K context + 17 axes + facts + wikiMarkdown 单次输出, 需要 opus 级深度
// 'opus' / 'sonnet' alias 或完整 model id (claude-opus-4-7 等) 都行
// 设为空字符串可以走 CLI 自带的 default
const claudeModel = () => process.env.CLAUDE_CLI_MODEL?.trim() || 'opus';

async function loadTranscript(deps: MeetingNotesDeps, assetId: string): Promise<string> {
  const r = await deps.db.query(
    `SELECT content FROM assets WHERE id = $1 LIMIT 1`,
    [assetId],
  );
  const content = (r.rows[0] as { content?: string | null } | undefined)?.content ?? '';
  return typeof content === 'string' ? content : '';
}

function drainStream(stream: NodeJS.ReadableStream, label = 'stream', runId = ''): Promise<string> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    let bytesSeen = 0;
    let lastDataAt = Date.now();
    stream.on('data', (c) => {
      const buf = Buffer.isBuffer(c) ? c : Buffer.from(c);
      chunks.push(buf);
      bytesSeen += buf.length;
      lastDataAt = Date.now();
      if (bytesSeen <= 256 || bytesSeen === buf.length) {
        console.log(`[claudeCliRunner ${runId.slice(0, 8)}] ${label}: first/early bytes ${bytesSeen}B`);
      }
    });
    stream.on('end', () => {
      const total = Buffer.concat(chunks).toString('utf8');
      console.log(`[claudeCliRunner ${runId.slice(0, 8)}] ${label}: end · total ${bytesSeen}B (lastData ${Date.now() - lastDataAt}ms ago)`);
      resolve(total);
    });
    stream.on('error', (err) => {
      console.warn(`[claudeCliRunner ${runId.slice(0, 8)}] ${label}: error · ${(err as Error).message}`);
      reject(err);
    });
    stream.on('close', () => {
      console.log(`[claudeCliRunner ${runId.slice(0, 8)}] ${label}: close (bytes=${bytesSeen})`);
    });
  });
}

function truncate(s: string, n: number): string {
  if (s.length <= n) return s;
  return s.slice(0, n) + `\n…[truncated, total ${s.length}]`;
}

/** meeting 的 claude CLI 一律走 OAuth 直连（api.anthropic.com）。
 *  从 spawn 子进程环境里剥掉企业网关三件套，让 CLI 回退到 ~/.claude/.credentials.json 的 OAuth。
 *  —— 主进程 process.env 保留这些变量给 HTTP provider（专家库/oneshot 走 gateway），只在 CLI 子进程删除。
 *  背景：api/.env 把 ANTHROPIC_BASE_URL 钉到 gateway.meizu.life，该网关间歇 500/524/空结果；OAuth 直连实测健康。 */
/**
 * 构造 claude CLI 子进程 env。
 * 默认（无 provider 覆盖）：剥掉企业网关三件套，让 CLI 回退到 ~/.claude/.credentials.json 的 OAuth。
 * —— 主进程 process.env 保留这些变量给 HTTP provider（专家库/oneshot 走 gateway），只在 CLI 子进程删除。
 * 背景：api/.env 把 ANTHROPIC_BASE_URL 钉到 gateway，该网关间歇 500/524/空结果；OAuth 直连实测健康。
 *
 * provider 覆盖（如 run.metadata.provider='glm'）：保留 ANTHROPIC_* 网关 env，让 claude CLI
 * 直打覆盖网关（智谱 Anthropic 兼容端点）；并关 thinking（GLM thinking 块会吃掉输出预算拖慢生成）。
 */
export function claudeCliEnv(providerOverride?: string | null): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = { ...process.env };
  if (providerOverride && providerOverride.trim()) {
    // 网关默认自适应 thinking：复杂 prompt 会长时间思考拖穿 600s 超时（实测 run 5d4971d7）。
    // MAX_THINKING_TOKENS>0 → CLI 发 thinking:{type:'enabled',budget_tokens:N}，zhipu 网关支持。
    env.MAX_THINKING_TOKENS = '1024';
    console.warn(`[claudeCliRunner] provider override='${providerOverride.trim()}' → 保留 ANTHROPIC_* 网关 env (base=${env.ANTHROPIC_BASE_URL ?? 'default'}, thinking budget=1024)`);
    return env;
  }
  delete env.ANTHROPIC_BASE_URL;
  delete env.ANTHROPIC_AUTH_TOKEN;
  delete env.ANTHROPIC_API_KEY;
  return env;
}

/** 旧名兼容：无覆盖 = OAuth 直连 */
export function claudeCliOAuthEnv(): NodeJS.ProcessEnv {
  return claudeCliEnv(null);
}

/**
 * 工具隔离参数（fresh 与 resume-repair 共用）。
 * 默认 --tools '' 关掉全部内置工具 + --strict-mcp-config 不加载 MCP + --disable-slash-commands 不加载 skills：
 *   模型没有可调用的工具 → 不会撞 --max-turns 1；且工具定义不再随每次请求发送。
 *   实测（2026-12-07）单次固定开销 23503 → 1003 token；GLM 网关无缓存、全价计费，省得更多。
 * 旧写法 --disallowed-tools 只是禁止调用，工具定义仍随请求发送；MN_CLI_LEGACY_TOOL_FLAGS=1 可回退。
 *   （旧写法注意：不含 SlashCommand —— CLI ≥2.1.x 已移除该工具名，传入会 exit 1）
 * --setting-sources project,user：保留项目级隔离，同时允许读取 user settings 中的认证（否则落回吊销凭据 401）。
 */
export function cliIsolationFlags(env: NodeJS.ProcessEnv = process.env): string {
  if (String(env.MN_CLI_LEGACY_TOOL_FLAGS ?? '').trim() === '1') {
    const NO_TOOLS = 'Bash,Read,Write,Edit,Grep,Glob,WebFetch,WebSearch,NotebookEdit,Task,TodoWrite,KillShell,BashOutput,Skill,ExitPlanMode,Agent';
    return ` --disallowed-tools '${NO_TOOLS}' --setting-sources project,user`;
  }
  return " --tools '' --strict-mcp-config --disable-slash-commands --setting-sources project,user";
}

/** Positive integer passed to both fresh and resumed legacy CLI sessions. */
export function cliMaxTurns(env: NodeJS.ProcessEnv = process.env): number {
  const limit = Number(env.MN_CLI_MAX_TURNS);
  return Number.isSafeInteger(limit) && limit > 0 ? limit : 1;
}

/**
 * 从 claude CLI 的 session 记录（~/.claude/projects/<cwd>/<sid>.jsonl）读出 thinking 块。
 * --output-format json 的结果里没有 thinking，session 文件里有（GLM 网关 MAX_THINKING_TOKENS / Claude 自适应思考）。
 * 找不到文件或没有 thinking → null；只读、不抛。
 */
export function readSessionThinking(
  sessionId: string,
  projectsDir: string = join(homedir(), '.claude', 'projects'),
): { text: string; blocks: number } | null {
  try {
    let file: string | null = null;
    for (const d of readdirSync(projectsDir)) {
      const f = join(projectsDir, d, `${sessionId}.jsonl`);
      if (existsSync(f)) { file = f; break; }
    }
    if (!file) return null;
    const parts: string[] = [];
    for (const line of readFileSync(file, 'utf8').split('\n')) {
      if (!line.trim()) continue;
      let j: any;
      try { j = JSON.parse(line); } catch { continue; }
      const content = j?.message?.content;
      if (!Array.isArray(content)) continue;
      for (const b of content) if (b?.type === 'thinking' && typeof b.thinking === 'string' && b.thinking.trim()) parts.push(b.thinking.trim());
    }
    return parts.length ? { text: parts.join('\n\n'), blocks: parts.length } : null;
  } catch {
    return null;
  }
}

/**
 * LLM 输出 JSON 容错修补 — 仅在 JSON.parse 失败时调用。
 *
 * 处理 claude / sonnet 偶发输出的脏 JSON 形态：
 *   1) trailing commas（`,]` `,}`）
 *   2) 错配的右括号（claude 偶尔把 `]` 写成 `}` 或反过来）—— 扫描栈，
 *      看到 unmatched close 时按栈顶 open 类型把它"翻转"成对应 close。
 *      经实测：单点翻转后栈状态恢复，后续 close 自动归位（连锁恢复）。
 *   3) `}` 紧跟 `"key":` 之间漏逗号
 *   4) 字符串值内未转义的 ASCII `"`（中文叙述里嵌"短语"忘记 \\"）
 *      —— 扫描时若 `"` 后非 `,:}]/EOF` 就把它转成 `\"`。
 *   5) 多余的右括号导致 root 提前闭合 —— parse 报 'Unexpected non-whitespace
 *      character after JSON at position N'，删 N-1 处的 close 重试。
 *
 * 每条规则各自独立 try-parse，命中即返回。全部失败 → null。
 *
 * 已验证 case：
 *   - mn run 0a66d67d (2026-05-06) — `evidenceLadder.examples` 数组关闭处把 `]` 写成 `}`
 *     致 parse error at position 15676，规则 2 翻转 1 字节后 39878-byte JSON 完整恢复。
 *   - mn run 988147ac (2026-05-08) — 中文叙述里嵌 `"特征值输出+应用包装"` 4 处 ASCII 双引号未转义
 *     + 1 处 surplus `}`，致 parse @ pos 25628 崩；规则 4+5 组合恢复（含 7 顶层 keys, 38KB）。
 */
function tryRepairJson(text: string): any | null {
  // 规则 1：trailing comma 前置 ] 或 }
  {
    const a = text.replace(/,(\s*[}\]])/g, '$1');
    if (a !== text) {
      try { return JSON.parse(a); } catch {/* 继续 */}
    }
  }
  // 规则 2：扫描栈，把 unmatched 右括号翻转成栈顶 open 对应的 close
  {
    const chars = text.split('');
    const stack: string[] = [];
    let inString = false, escape = false;
    let flipped = 0;
    for (let i = 0; i < chars.length; i++) {
      const ch = chars[i];
      if (escape) { escape = false; continue; }
      if (inString) {
        if (ch === '\\') { escape = true; }
        else if (ch === '"') { inString = false; }
        continue;
      }
      if (ch === '"') { inString = true; continue; }
      if (ch === '{' || ch === '[') {
        stack.push(ch);
      } else if (ch === '}' || ch === ']') {
        const want = ch === '}' ? '{' : '[';
        if (stack.length > 0 && stack[stack.length - 1] === want) {
          stack.pop();
        } else if (stack.length > 0) {
          // unmatched: 翻转成栈顶对应的正确 close
          const top = stack[stack.length - 1];
          const correctClose = top === '{' ? '}' : ']';
          if (correctClose !== ch) {
            chars[i] = correctClose;
            stack.pop();
            flipped++;
          }
        }
      }
    }
    if (flipped > 0) {
      try { return JSON.parse(chars.join('')); } catch {/* 继续 */}
    }
  }
  // 规则 3：`}"` / `]"` / `""` 之间漏逗号 — 仅插，不动其他字节
  {
    const c = text.replace(/([}\]"])(\s*)("(?=[^"]*"\s*:))/g, '$1,$2$3');
    if (c !== text) {
      try { return JSON.parse(c); } catch {/* 继续 */}
    }
  }
  // 规则 4 + 5 组合（先 escape 内嵌 quote，再迭代删 surplus close）。
  // 单独跑规则 5 不行：内嵌 quote 会把字符串过早关闭，让规则 5 误删合法 close。
  // 单独跑规则 4 不行：被 escape 之后还有结构性多余 `}`。
  {
    let cur = escapeUnescapedInnerQuotes(text);
    for (let it = 0; it < 8; it++) {
      try { return JSON.parse(cur); } catch (e) {
        const msg = (e as Error).message;
        const m = msg.match(/Unexpected non-whitespace character after JSON at position (\d+)/);
        if (!m) break;
        const pos = +m[1];
        let j = pos - 1;
        if (cur[j] !== '}' && cur[j] !== ']') {
          while (j >= 0 && cur[j] !== '}' && cur[j] !== ']') j--;
        }
        if (j < 0) break;
        cur = cur.slice(0, j) + cur.slice(j + 1);
      }
    }
  }
  // 规则 6（末端兜底）：以上手写规则全部失败时，交给 jsonrepair 库做结构性修复。
  // jsonrepair 覆盖更广：surplus/missing close、错配 close（rule 2 贪心选错位置时它能选对）、
  // unquoted keys、smart quotes、Python-style True/False/None 等。
  // 已验证 case：mn run 01eaa5f2 (2026-05-09) — axes.tension 嵌套层多 `}` 致 pos 28033 报错，
  //   rule 2 贪心翻 28033 后又在 pos 40741 失败；jsonrepair 8ms 内 1 字节修复完整 40K JSON。
  try { return JSON.parse(jsonrepair(text)); } catch {/* 真的修不好就 null */}
  return null;
}

/** P1b 包装：抽取 + 落 metadata.partialInner，throw 前调用，失败 swallow。 */
async function tryRecordPartial(runId: string, innerText: string, hooks: ClaudeCliRunnerHooks): Promise<void> {
  if (!hooks.recordPartialInner) return;
  try {
    const partial = extractTopLevelKeysShallow(innerText);
    if (partial && Object.keys(partial).length > 0) {
      console.warn(
        `[claudeCliRunner ${runId.slice(0, 8)}] partial extract saved keys=[${Object.keys(partial).join(',')}]`,
      );
      await hooks.recordPartialInner(partial);
    }
  } catch (e) {
    console.warn(`[claudeCliRunner ${runId.slice(0, 8)}] partial extract failed: ${(e as Error).message.slice(0, 100)}`);
  }
}

/**
 * P1b: 坏 JSON 的顶层字段 shallow extract — 给 partial persist / 人工恢复用。
 * 算法：扫描 root `{` 内 depth=1 处的 `,` 位置（顶层 key 分隔符），从最末位置倒序截断 + 闭合 `}`，
 * 对每个候选用 jsonrepair 试解析，第一个成功即返回——保留尽可能多的顶层字段。
 * inString 追踪可能因未转义引号失准（同 rule 2 已知局限），但 jsonrepair 二次纠错通常能补上。
 *
 * 失败时返回 null；不抛。仅在静态修复 + --resume 重发都失败的尾部兜底路径调用。
 */
function extractTopLevelKeysShallow(text: string): Record<string, any> | null {
  const fb = text.indexOf('{');
  if (fb < 0) return null;
  const body = text.slice(fb);
  const commas: number[] = [];
  let depth = 0, inStr = false, esc = false;
  for (let i = 0; i < body.length; i++) {
    const ch = body[i];
    if (esc) { esc = false; continue; }
    if (inStr) {
      if (ch === '\\') esc = true;
      else if (ch === '"') inStr = false;
      continue;
    }
    if (ch === '"') { inStr = true; continue; }
    if (ch === '{' || ch === '[') depth++;
    else if (ch === '}' || ch === ']') depth--;
    else if (ch === ',' && depth === 1) commas.push(i);
  }
  for (let k = commas.length - 1; k >= 0; k--) {
    const truncated = body.slice(0, commas[k]) + '}';
    try { return JSON.parse(truncated); } catch {/* try repair */}
    try { return JSON.parse(jsonrepair(truncated)); } catch {/* keep trying earlier truncation */}
  }
  return null;
}

/**
 * P1a: 静态修复（tryRepairJson）也搞不定时，--resume 现有 claude session 让模型自己重发修复后的 JSON。
 * 依赖 outer JSON 已成功解析、sessionId 已持久化。短 prompt（不回灌原始脏 JSON），靠 session 上下文。
 * 失败/超时返回 null；不抛（让上层 throw 原始错误，避免双重失败信息）。
 *
 * 时间预算：默认 180s（CLAUDE_CLI_REPAIR_TIMEOUT_MS 可调）。重发只让 claude 改语法，不重做分析，
 * 通常 30-90s 即可完成；放在 45min 主超时窗口的尾部约 2-3min 一般不会触碰 heartbeat-stale 阈值。
 */
async function attemptResumeRepair(opts: {
  cliBin: string;
  model: string;
  sessionId: string;
  cwd: string | undefined;
  runId: string;
  originalError: string;
  /** provider 覆盖：非空时 repair spawn 同样走覆盖网关 env */
  provider?: string | null;
}): Promise<any | null> {
  const { cliBin, model, sessionId, cwd, runId, originalError, provider } = opts;
  const tag = `[claudeCliRunner ${runId.slice(0, 8)}] resume-repair`;

  const fixPrompt = [
    `你上一条 JSON 输出在 JSON.parse 时报错: ${originalError.slice(0, 200)}`,
    '',
    '请只输出修正后的完整 JSON 对象。要求：',
    '1. 不要任何前后说明、不要 markdown 代码栅栏。',
    '2. 完整保留上一条所有顶层字段（meeting/participants/analysis/axes/facts/wikiMarkdown），不要省略数据。',
    '3. 严格 JSON 语法：括号配对、字符串内 ASCII 双引号必须 \\" 转义、不要 trailing comma。',
  ].join('\n');

  const promptFile = join(tmpdir(), `mn-claude-fix-${runId}.txt`);
  await writeFile(promptFile, fixPrompt, 'utf8');
  const cliBinShell = cliBin.includes(' ') ? `"${cliBin}"` : cliBin;
  const modelFlag = model && model.trim() ? ` --model '${model.replace(/'/g, "'\\''")}'` : '';
  // 注: 不含 SlashCommand — claude CLI ≥2.1.x 已移除该工具名, 传入 --disallowed-tools
  //     会触发 "Permission deny rule 'SlashCommand' matches no known tool" 校验错误 → exit 1。
  //     含 Skill/ExitPlanMode/Agent：隔离用户全局插件(如 superpowers)自动激活的 Skill 工具，
  //     否则 sonnet 首个 turn 就调 Skill → 命中 --max-turns 1 → error_max_turns。
  // 工具隔离 / setting-sources 见 cliIsolationFlags()
  const cmd = `${cliBinShell} -p --resume '${sessionId}'${modelFlag}${cliIsolationFlags()} --output-format json --max-turns ${cliMaxTurns()} < '${promptFile}'`;
  console.warn(`${tag} spawn (sid=${sessionId.slice(0, 8)})`);

  const proc = spawn('sh', ['-c', cmd], { stdio: ['ignore', 'pipe', 'pipe'], detached: true, cwd, env: claudeCliEnv(provider) });
  const TIMEOUT = Number(process.env.CLAUDE_CLI_REPAIR_TIMEOUT_MS ?? 180_000);
  let timedOut = false;
  const timer = setTimeout(() => {
    timedOut = true;
    if (proc.pid) { try { process.kill(-proc.pid, 'SIGKILL' as any); } catch {/* swallow */} }
  }, TIMEOUT);

  let stdout = '', stderr = '', exitCode: number = -1;
  try {
    const [so, se, code] = await Promise.all([
      drainStream(proc.stdout!, 'fix-stdout', runId),
      drainStream(proc.stderr!, 'fix-stderr', runId),
      new Promise<number>((resolve) => proc.on('exit', (c) => resolve(c ?? -1))),
    ]);
    stdout = so; stderr = se; exitCode = code;
  } catch (e) {
    console.warn(`${tag} drain error: ${(e as Error).message.slice(0, 120)}`);
  } finally {
    clearTimeout(timer);
    await unlink(promptFile).catch(() => {/* swallow */});
  }

  if (timedOut) { console.warn(`${tag} timed out after ${TIMEOUT}ms`); return null; }
  if (exitCode !== 0) {
    console.warn(`${tag} exit ${exitCode}; stderr=${stderr.slice(0, 200)}`);
    return null;
  }

  let outer: any;
  try { outer = JSON.parse(stdout); }
  catch (e) { console.warn(`${tag} outer JSON parse failed: ${(e as Error).message.slice(0, 120)}`); return null; }

  let result: string = (typeof outer.result === 'string' ? outer.result : '') ||
    (typeof outer.message?.content === 'string' ? outer.message.content : '');
  if (!result.trim()) { console.warn(`${tag} empty result text`); return null; }
  result = result.trim();
  if (result.startsWith('```')) {
    const m = result.match(/```(?:json)?\s*\n?([\s\S]*?)\n?```/);
    if (m) result = m[1].trim();
  }
  const fb = result.indexOf('{'), lb = result.lastIndexOf('}');
  if (fb >= 0 && lb > fb) result = result.slice(fb, lb + 1);

  try {
    const parsed = JSON.parse(result);
    console.warn(`${tag} ✓ parsed cleanly (${result.length}B)`);
    return parsed;
  } catch (e) {
    // 二轮也可能有小瑕疵；继续走 tryRepairJson（含 jsonrepair 兜底）
    const repaired = tryRepairJson(result);
    if (repaired !== null) {
      console.warn(`${tag} ✓ parsed via tryRepairJson (${result.length}B, was: ${(e as Error).message.slice(0, 80)})`);
      return repaired;
    }
    console.warn(`${tag} still un-parseable: ${(e as Error).message.slice(0, 120)}`);
    return null;
  }
}

/**
 * 规则 4 辅助：把字符串值内未转义的 ASCII `"` 转成 `\"`。
 * 启发式：进 string 后遇 `"`，若其后下一个非空白字符不是 `,` `:` `}` `]` 或 EOF，
 * 视为字符串内嵌的 unescape quote。仅扫一遍，不递归。
 */
function escapeUnescapedInnerQuotes(text: string): string {
  const out: string[] = [];
  let inStr = false;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (inStr) {
      if (ch === '\\') { out.push(ch); if (i + 1 < text.length) out.push(text[i + 1]); i++; continue; }
      if (ch === '"') {
        let j = i + 1;
        while (j < text.length && /\s/.test(text[j])) j++;
        const nx = text[j];
        if (nx === ',' || nx === ':' || nx === '}' || nx === ']' || j >= text.length) {
          inStr = false; out.push(ch); continue;
        }
        out.push('\\"'); continue;  // 未转义内嵌 quote
      }
      out.push(ch); continue;
    }
    if (ch === '"') { inStr = true; out.push(ch); continue; }
    out.push(ch);
  }
  return out.join('');
}

/**
 * 把 parseMeeting 出来的 participants（含真实 UUID）映射成 'p1'/'p2'/'p3' 序号 →
 * 同时返回正向 prompt 用的 [{localId, name}] 列表 + 反向 cliPersonMap (localId → UUID)
 */
function buildLocalIdMapping(
  parseParticipants: Array<{ id: string; name: string }>,
): { promptList: Array<{ localId: string; name: string }>; cliPersonMap: Record<string, string> } {
  const promptList: Array<{ localId: string; name: string }> = [];
  const cliPersonMap: Record<string, string> = {};
  parseParticipants.forEach((p, i) => {
    const localId = `p${i + 1}`;
    promptList.push({ localId, name: p.name });
    cliPersonMap[localId] = p.id;
  });
  return { promptList, cliPersonMap };
}

// ============================================================
// 输出形态校验（手写, 不引入 zod 避免新依赖；只校 critical 字段）
// ============================================================

/**
 * 防御性 schema 修复：claude (尤其 opus) 偶发把分析输出的顶层字段错嵌进子对象。
 * 已观测到三层错位（任意子集都可能命中）：
 *   L1: 顶层 axes/facts/wikiMarkdown 被嵌进 analysis  (mn run 8517cd55, 2026-05-10)
 *   L2: analysis 的 tension/newCognition/focusMap/consensus/crossView 被嵌进 analysis.summary
 *   L3: summary 的 actionItems/decision/risks 被嵌进 analysis.summary.scqa
 * 三层都在 8517cd55 那条 run 里同时出现，致 validateInner 'missing axes object' 失败，
 * 但实际数据齐全，只需把字段 hoist 回应在的层。
 *
 * 安全性：仅当目标层缺失时才提升；scqa 本身合法（包含 situation/complication/etc.），不删除。
 */
function hoistMisplacedTopLevelKeys(inner: any): { hoisted: string[] } {
  const hoisted: string[] = [];
  if (!inner || typeof inner !== 'object') return { hoisted };
  const a = inner.analysis;
  if (!a || typeof a !== 'object') return { hoisted };

  // L1: analysis.{axes,facts,wikiMarkdown} → 顶层
  for (const key of ['axes', 'facts', 'wikiMarkdown']) {
    if (inner[key] === undefined && a[key] !== undefined) {
      inner[key] = a[key];
      delete a[key];
      hoisted.push(`analysis.${key}→${key}`);
    }
  }

  // L2: summary.{tension/newCognition/focusMap/consensus/crossView} → analysis
  const s = a.summary;
  if (s && typeof s === 'object') {
    for (const key of ['tension', 'newCognition', 'focusMap', 'consensus', 'crossView']) {
      if (a[key] === undefined && s[key] !== undefined) {
        a[key] = s[key];
        delete s[key];
        hoisted.push(`summary.${key}→analysis.${key}`);
      }
    }

    // L3: summary.scqa.{actionItems/decision/risks} → summary
    const scqa = s.scqa;
    if (scqa && typeof scqa === 'object') {
      for (const key of ['actionItems', 'decision', 'risks']) {
        if (s[key] === undefined && scqa[key] !== undefined) {
          s[key] = scqa[key];
          delete scqa[key];
          hoisted.push(`scqa.${key}→summary.${key}`);
        }
      }
    }
  }
  return { hoisted };
}

function validateInner(parsed: any, kind: 'meeting' | 'scope'): { ok: true } | { ok: false; reason: string } {
  if (!parsed || typeof parsed !== 'object') {
    return { ok: false, reason: 'inner JSON is not an object' };
  }
  if (kind === 'scope') {
    // scope mode 只需要 scopeUpdates 对象
    if (!parsed.scopeUpdates || typeof parsed.scopeUpdates !== 'object') {
      return { ok: false, reason: 'missing scopeUpdates object' };
    }
    return { ok: true };
  }
  // meeting mode 校验
  if (!parsed.analysis || typeof parsed.analysis !== 'object') {
    return { ok: false, reason: 'missing analysis object' };
  }
  if (!parsed.axes || typeof parsed.axes !== 'object') {
    return { ok: false, reason: 'missing axes object' };
  }
  if (!Array.isArray(parsed.participants)) {
    return { ok: false, reason: 'missing or non-array participants' };
  }
  const a = parsed.analysis;
  if (!a.summary || typeof a.summary !== 'object') {
    return { ok: false, reason: 'analysis.summary missing' };
  }
  if (!Array.isArray(a.summary?.actionItems)) {
    return { ok: false, reason: 'analysis.summary.actionItems must be array' };
  }
  for (const k of ['tension', 'newCognition', 'focusMap', 'consensus', 'crossView']) {
    if (!Array.isArray(a[k])) {
      return { ok: false, reason: `analysis.${k} must be array` };
    }
  }
  return { ok: true };
}

// ============================================================
// 主入口
// ============================================================

// 瞬时网关错误自动重试：推理网关 (gateway.meizu.life) 间歇性抖动会以多种形态出现——
//   1. exit 1 + result "API Error: 500/502/503/504/524/429 ..."（含 "No available accounts"）
//   2. exit 0 + subtype=success 但 result="" / stop_reason=null（源站慢 TTFT 后吐空结果）
// 这些都标 retryable。遇到时 fresh 重跑一次（不 --resume，避免续接坏 session），最多 N 次。
const TRANSIENT_MAX_RETRIES = 2;
const RETRYABLE_STATUS = new Set([408, 425, 429, 500, 502, 503, 504, 520, 522, 524, 529]);
const RETRYABLE_TEXT = /\b(5\d\d|429|408|524|overloaded|rate.?limit(?:ed)?|timeout|timed out|retry|retryable|no available .*account|origin_response_timeout|temporarily)\b/i;

/** 判断一次 CLI 结果是否属于"瞬时网关错误"（值得重试）。
 *  outer 可能为 null（stdout 非法 JSON）。exitCode!=0 或空结果都会进来判定。 */
function isTransientGatewayFailure(opts: {
  exitCode: number;
  outer: any | null;
  stdout: string;
  stderr: string;
  resultText: string;
}): boolean {
  const { exitCode, outer, stdout, stderr, resultText } = opts;
  // A. 结构化：CLI 明确报 API 错误（is_error + 可重试 status）
  const status = Number(outer?.api_error_status ?? 0) || 0;
  if (status && RETRYABLE_STATUS.has(status)) return true;
  // B. 文本兜底：result / stderr / stdout 里出现可重试关键字（网关错误文案）
  const blob = `${resultText}\n${stderr}\n${status ? '' : truncate(stdout, 2000)}`;
  if (outer?.is_error === true && RETRYABLE_TEXT.test(blob)) return true;
  // C. 空结果：CLI 标 success 但没吐正文（源站慢 TTFT 后返回空 / stop_reason=null）
  //    —— 只在 exit 0 且外层 JSON 合法、result 为空时命中，避免误吞真正的解析失败。
  if (exitCode === 0 && outer && !resultText && (outer.stop_reason == null || outer.subtype === 'success')) {
    return true;
  }
  return false;
}

/** 命中瞬时网关错误且还有重试额度 → 退避后 fresh 重跑，返回重跑结果；
 *  否则返回 undefined（调用方据此走原有 throw 逻辑）。 */
async function maybeRetryTransient(
  deps: MeetingNotesDeps,
  payload: { runId: string; meetingId: string; assetId: string },
  ctx: ClaudeCliRunnerCtx,
  hooks: ClaudeCliRunnerHooks,
  info: { exitCode: number; outer: any | null; stdout: string; stderr: string; resultText: string; label: string },
): Promise<ClaudeCliRunnerResult | undefined> {
  if (!isTransientGatewayFailure(info)) return undefined;
  const left = ctx.transientRetriesLeft ?? TRANSIENT_MAX_RETRIES;
  if (left <= 0) return undefined;
  const attempt = TRANSIENT_MAX_RETRIES - left + 1;
  const backoffMs = 5_000 * attempt; // 5s, 10s
  const tag = payload.runId.slice(0, 8);
  console.warn(`[claudeCliRunner ${tag}] transient gateway failure (${info.label}); retry ${attempt}/${TRANSIENT_MAX_RETRIES} after ${backoffMs}ms`);
  await hooks.writeStep('spawn', 0.1, `网关瞬时错误 · ${backoffMs / 1000}s 后重试 (${attempt}/${TRANSIENT_MAX_RETRIES})`);
  await new Promise((r) => setTimeout(r, backoffMs));
  // 不 --resume：fresh 重跑，避免续接坏 session；递减重试额度防止无限递归
  return runClaudeCliMode(deps, payload, { ...ctx, resumeSessionId: null, transientRetriesLeft: left - 1 }, hooks);
}

export async function runClaudeCliMode(
  deps: MeetingNotesDeps,
  payload: { runId: string; meetingId: string; assetId: string },
  ctx: ClaudeCliRunnerCtx,
  hooks: ClaudeCliRunnerHooks,
): Promise<ClaudeCliRunnerResult> {
  // ── 1. 准备 prompt + localId 映射 ─────────────────────────────
  // promptKind='scope' 时由上层提供 prebuiltPrompt，跳过 transcript 加载 + buildFullPrompt
  let prompt: string;
  let cliPersonMap: Record<string, string> = {};
  if (ctx.promptKind === 'scope') {
    if (!ctx.prebuiltPrompt) throw new Error('scope mode requires ctx.prebuiltPrompt');
    prompt = ctx.prebuiltPrompt;
  } else {
    const transcript = await loadTranscript(deps, payload.assetId);
    if (!transcript || transcript.trim().length < 50) {
      throw new Error('transcript too short or empty (assets.content)');
    }
    const mapping = buildLocalIdMapping(ctx.participantsFromParse);
    cliPersonMap = mapping.cliPersonMap;
    prompt = buildFullPrompt({
      meetingId: payload.meetingId,
      meetingTitle: ctx.meetingTitle,
      meetingKind: ctx.meetingKind,
      participants: mapping.promptList,
      transcript,
      expertRoles: ctx.expertRoles,
      expertSnapshots: ctx.expertSnapshots,
      preset: ctx.preset,
      decoratorChain: ctx.decoratorChain,
      scopeConfig: ctx.scopeConfig,
    });
  }

  // ── 2. 写 prompt 到 tmpfile，再用 shell `< file` 重定向喂 stdin ──
  // 这跟手动 `echo "..." | claude -p` 同链路（OS 内核 pipe），消除 Node stdin
  // 写入大 prompt 时的 backpressure / drain 不确定性。
  await hooks.writeStep('spawn', 0.1, ctx.promptKind === 'scope' ? '启动 claude · scope session' : '启动 claude 进程');
  const promptFile = join(tmpdir(), `mn-claude-prompt-${payload.runId}-${ctx.promptKind ?? 'meeting'}.txt`);
  await writeFile(promptFile, prompt, 'utf8');

  // shell escape：path 用单引号包住即可（runId 是 UUID，无 ' " 等特殊字符）
  const bin = cliBin();
  const cliBinShell = bin.includes(' ') ? `"${bin}"` : bin;
  // 模型解析：run 显式指定 > provider 覆盖时的网关默认模型 > 全局 CLAUDE_CLI_MODEL
  const cliModel = ctx.llmModel?.trim()
    || (ctx.llmProvider?.trim() ? (process.env.ANTHROPIC_MODEL?.trim() || claudeModel()) : claudeModel());
  const modelFlag = cliModel && cliModel.trim() ? ` --model '${cliModel.replace(/'/g, "'\\''")}'` : '';
  // session resume：sessionId 是 UUID，shell-safe
  const resumeFlag = ctx.resumeSessionId ? ` --resume '${ctx.resumeSessionId}'` : '';
  // --disallowed-tools '...': 禁用所有内置工具, 强制单 turn 直接输出 JSON。
  //   不禁工具时 sonnet 在严格 schema 下会选择调 Read/Bash 等, 命中 max-turns 1 切断
  //   (stop_reason=tool_use, num_turns=2, error_max_turns)。bare 模式可以禁但要 API_KEY env.
  // (注: --bare 会要求 ANTHROPIC_API_KEY 环境变量, 本机 OAuth 登录场景会 401, 故不用)
  //
  // 关于 session 持久化：fresh 与 resume 都让 session 文件落盘到 ~/.claude/projects/。
  // 早期版本 fresh 模式加过 --no-session-persistence 防止"下次 -p 自动续接"，但
  // claude -p 默认行为本来就不会自动续接（要 --continue/--resume 显式指定），那个 flag
  // 其实是过度防御，反而造成 runEngine 把 fresh 返回的 session_id 写回 assets 后，下一次
  // resume 必然命中 "No conversation found"（DB 有 sid，磁盘没文件）→ 死锁直至清 sid。
  // 注: 不含 SlashCommand — claude CLI ≥2.1.x 已移除该工具名, 传入 --disallowed-tools
  //     会触发 "Permission deny rule 'SlashCommand' matches no known tool" 校验错误 → exit 1。
  //     含 Skill/ExitPlanMode/Agent：隔离用户全局插件(如 superpowers)自动激活的 Skill 工具，
  //     否则 sonnet 首个 turn 就调 Skill → 命中 --max-turns 1 → error_max_turns。
  const isolationFlags = cliIsolationFlags();
  const cmd = `${cliBinShell} -p${resumeFlag}${modelFlag}${isolationFlags} --output-format json --max-turns ${cliMaxTurns()} < '${promptFile}'`;

  // ─ 决定 cwd ─
  // 默认（env 未配置）继承 worker 进程的 cwd（一般 = repo/api），保留旧行为。
  // 配 MN_CLAUDE_CWD_BASE 后，落到 <base>/<scopeKind>/<scopeId>，让每条 run 跑在自己的目录下，
  // 隔离 claude 的 .claude/ session、CLAUDE.md、相对路径产物（wiki .md 等）。
  // 使用场景：远程 worker 上跑大量并发 run，需要工作目录隔离，避免互相覆盖。
  let cwd: string | undefined;
  const cwdBase = process.env.MN_CLAUDE_CWD_BASE;
  if (cwdBase && ctx.scopeKind) {
    const safeKind = ctx.scopeKind.replace(/[^a-zA-Z0-9_-]/g, '_');
    const safeId = (ctx.scopeId ?? '_').replace(/[^a-zA-Z0-9_-]/g, '_');
    cwd = join(cwdBase, safeKind, safeId);
    try {
      await mkdir(cwd, { recursive: true });
    } catch (e) {
      console.warn(`[claudeCliRunner ${payload.runId.slice(0, 8)}] mkdir cwd ${cwd} failed: ${(e as Error).message}; falling back to inherited cwd`);
      cwd = undefined;
    }
  }

  // detached:true → spawn 时调 setpgid(0,0)，sh + claude 落到一个新进程组（pgid = sh.pid）。
  // 超时时 process.kill(-proc.pid, SIGKILL) 才能整组通杀。
  // 之前默认 detached:false 时 proc.kill('SIGKILL') 只杀到 sh，孙子 claude 变孤儿，
  // 仍持有 stdout/stderr 写端 → drainStream 永远收不到 EOF → Promise.all 永挂 →
  // runEngine 永远不进 catch → state 永远停在 'running'。
  const proc = spawn('sh', ['-c', cmd], {
    stdio: ['ignore', 'pipe', 'pipe'],
    detached: true,
    cwd,
    env: claudeCliEnv(ctx.llmProvider),
  });

  // 持久化 cliPid/cliPgid/apiPid 到 mn_runs.metadata，让后续 API 进程在 recoverOrphanCliRuns
  // 时能找到这条 run 对应的 sh 进程组并 SIGKILL（哪怕本 API 已经被 SIGKILL 了，下个 API 起来 60s 内
  // 就能精确收尾，不用等 15min heartbeat 兜底）
  // 写入 PID 期间 CLI 可能已退出。在当前事件循环中接住输出和 close，再等待数据库写完。
  const pidReceipt = proc.pid
    ? deps.db.query(
        `UPDATE mn_runs SET metadata = COALESCE(metadata, '{}'::jsonb) || jsonb_build_object(
           'cliPid', $2::int,
           'cliPgid', $2::int,
           'apiPid', $3::int,
           'apiHost', $4::text,
           'cliStartedAt', NOW()::text
         ) WHERE id = $1`,
        [payload.runId, proc.pid, process.pid, hostname()],
      ).catch((e) => {
        console.warn(`[claudeCliRunner ${payload.runId.slice(0, 8)}] persist cliPid failed: ${(e as Error).message}`);
      })
    : undefined;

  // 心跳：首次 stdout 字节翻到 streaming
  let firstByteSeen = false;
  proc.stdout.on('data', () => {
    if (!firstByteSeen) {
      firstByteSeen = true;
      void hooks.writeStep('streaming', 0.5, '等待 claude 生成');
    }
  });

  // 杀整组（detached + 负 pid）；同时 destroy stdio，防御进程组死后管道仍被持有的极端情况
  let killed = false;
  let killReason = '';
  const killGroup = (reason: string): void => {
    if (killed) return;
    killed = true;
    killReason = reason;
    console.warn(`[claudeCliRunner ${payload.runId.slice(0, 8)}] killing process group: ${reason}`);
    if (proc.pid) {
      try {
        process.kill(-proc.pid, 'SIGKILL');
      } catch (e) {
        console.warn(`[claudeCliRunner ${payload.runId.slice(0, 8)}] kill -group failed (${(e as Error).message}); falling back to proc.kill`);
        try { proc.kill('SIGKILL'); } catch {}
      }
    }
    try { (proc.stdout as any)?.destroy?.(new Error(`killed: ${reason}`)); } catch {}
    try { (proc.stderr as any)?.destroy?.(new Error(`killed: ${reason}`)); } catch {}
  };

  // 软超时：到时间杀整组
  const TIMEOUT_MS = cliTimeoutMs();
  const softTimer = setTimeout(() => killGroup(`soft timeout ${TIMEOUT_MS}ms`), TIMEOUT_MS);
  // 硬截止：软超时后再给 30s 缓冲让进程退；还没退就再杀一次 + 让 await 链路彻底放手
  const HARD_GRACE_MS = 30_000;
  const hardTimer = setTimeout(() => killGroup(`hard deadline ${TIMEOUT_MS + HARD_GRACE_MS}ms`), TIMEOUT_MS + HARD_GRACE_MS);

  // best-effort：API 进程正常 exit 时顺手收掉孤儿（tsx watch 用 SIGKILL 重启 API 这条路救不了，
  // 那种情况只能靠 startup 时的 zombie 兜底，不在本 runner 范围内）
  const onExit = (): void => {
    if (proc.pid && !killed && proc.exitCode === null) {
      try { process.kill(-proc.pid, 'SIGKILL'); } catch {}
    }
  };
  process.on('exit', onExit);

  // 收尾日志（Phase H+ debug · 加大量日志看卡哪）
  console.log(`[claudeCliRunner ${payload.runId.slice(0, 8)}] spawn pid=${proc.pid} pgid=${proc.pid} cwd=${cwd ?? '(inherited)'} cmd=${cmd.slice(0, 120)}...`);
  proc.on('exit', (code, sig) => {
    console.log(`[claudeCliRunner ${payload.runId.slice(0, 8)}] proc exit code=${code} sig=${sig}`);
  });
  proc.on('close', (code, sig) => {
    console.log(`[claudeCliRunner ${payload.runId.slice(0, 8)}] proc close code=${code} sig=${sig}`);
  });
  proc.on('error', (err) => {
    console.warn(`[claudeCliRunner ${payload.runId.slice(0, 8)}] proc error ${(err as Error).message}`);
  });

  const t0 = Date.now();
  // 终极兜底：硬截止 + 5s 后还没 resolve 就强 reject —— 防止 stdio 在内核层泄漏到无关进程时
  // 'close' 事件永不到。能走到这一步说明系统已经处于不可恢复状态，throw 出去让 runEngine 写 failed。
  const ABANDON_MS = TIMEOUT_MS + HARD_GRACE_MS + 5_000;
  let stdout = '', stderr = '', exitCode = -1;
  try {
    [stdout, stderr, exitCode] = await Promise.race([
      Promise.all([
        // 被 destroy 时 drainStream 会 reject —— 我们当成空串吞掉，外层 killed 标志统一处理失败
        drainStream(proc.stdout, 'stdout', payload.runId).catch(() => ''),
        drainStream(proc.stderr, 'stderr', payload.runId).catch(() => ''),
        new Promise<number>((res) => proc.on('close', (code) => res(code ?? -1))),
      ]) as Promise<[string, string, number]>,
      new Promise<[string, string, number]>((_, rej) => {
        const t = setTimeout(() => rej(new Error(
          `claude CLI abandoned after ${ABANDON_MS}ms — process group killed but pipes still hung`,
        )), ABANDON_MS);
        t.unref();
      }),
    ]);
  } finally {
    clearTimeout(softTimer);
    clearTimeout(hardTimer);
    process.removeListener('exit', onExit);
    await unlink(promptFile).catch(() => {});
    await pidReceipt;
  }
  console.log(`[claudeCliRunner ${payload.runId.slice(0, 8)}] all done (${Date.now() - t0}ms) · exitCode=${exitCode} · stdout=${stdout.length}B stderr=${stderr.length}B${killed ? ` · KILLED(${killReason})` : ''}`);

  if (killed) {
    await hooks.recordCliRaw(truncate(stdout || stderr, 200_000));
    throw new Error(
      `claude CLI killed: ${killReason}${stderr ? ` · stderr: ${truncate(stderr, 500)}` : ''}`,
    );
  }

  if (exitCode !== 0) {
    // 自愈：resume 模式下 sessionId 失效（DB 记的 sid 在 worker 磁盘上没对应 jsonl
    // — 历史脏数据 / claude 自己滚掉 / cwd 改了 / 跨 worker 漂移 等都可能）→ 去 --resume
    // 重跑一次 fresh。递归只会发生一次：fallback ctx.resumeSessionId=null，下层不会再命中。
    if (
      ctx.resumeSessionId
      && /No conversation found with session ID/i.test(stderr)
    ) {
      console.warn(
        `[claudeCliRunner ${payload.runId.slice(0, 8)}] ghost session ${ctx.resumeSessionId}; retry as fresh`,
      );
      await hooks.writeStep('spawn', 0.1, '会话已失效 · 重新启动 claude');
      return runClaudeCliMode(deps, payload, { ...ctx, resumeSessionId: null }, hooks);
    }
    // 瞬时网关错误（5xx/524/429/overloaded）→ fresh 重试
    let outerForCheck: any = null;
    try { outerForCheck = JSON.parse(stdout); } catch {/* stdout 非法 JSON，outerForCheck 保持 null */}
    const retriedExit = await maybeRetryTransient(deps, payload, ctx, hooks, {
      exitCode, outer: outerForCheck, stdout, stderr, resultText: String(outerForCheck?.result ?? ''),
      label: `exit ${exitCode}`,
    });
    if (retriedExit !== undefined) return retriedExit;
    await hooks.recordCliRaw(truncate(stdout || stderr, 200_000));
    throw new Error(
      `claude CLI exit ${exitCode}${stderr ? `: ${truncate(stderr, 500)}` : ''}`,
    );
  }

  // ── 4. parse outer JSON (claude wrapper) ─────────────────────
  await hooks.writeStep('parsing', 0.85, '解析 JSON');
  let outerJson: any;
  try {
    outerJson = JSON.parse(stdout);
  } catch (e) {
    await hooks.recordCliRaw(truncate(stdout, 200_000));
    throw new Error(`claude CLI outer JSON.parse failed: ${(e as Error).message}`);
  }

  // 兼容两种形态：
  //   - { type: 'result', subtype: 'success', result: '<assistant text>', usage: {...} }
  //   - { result: '<text>', usage: {...} } (老版)
  const resultText: string =
    typeof outerJson.result === 'string'
      ? outerJson.result
      : typeof outerJson.message?.content === 'string'
        ? outerJson.message.content
        : '';
  const usage = outerJson.usage ?? outerJson.message?.usage ?? {};
  const inputTokens = Number(usage.input_tokens ?? usage.inputTokens ?? 0) || 0;
  const outputTokens = Number(usage.output_tokens ?? usage.outputTokens ?? 0) || 0;
  const cacheReadTokens = Number(usage.cache_read_input_tokens ?? usage.cacheReadInputTokens ?? 0) || 0;
  hooks.bumpUsage(inputTokens, outputTokens);
  // outerJson.session_id 是 claude CLI 写到结果里的 session UUID（即使没有 --resume 也会返回新建的）
  const sessionId: string | null = typeof outerJson.session_id === 'string' && outerJson.session_id.length > 0
    ? outerJson.session_id
    : null;

  // 早写 sid：outer JSON 已成功解析 = sid 是真凭证（fresh 模式 claude 已把对话落盘到
  // ~/.claude/projects/<cwd>/<sid>.jsonl）。立刻写库，确保即便后面 inner JSON.parse / validate
  // / 任何 hook 失败 throw，下一次 run 仍能 --resume <sid> 续接上这次的对话上下文。
  if (sessionId && hooks.recordSessionId) {
    try { await hooks.recordSessionId(sessionId); } catch {/* swallow，不阻塞主流程 */}
  }

  if (!resultText) {
    // 空结果（源站慢 TTFT 后吐空）视为瞬时网关错误 → fresh 重试
    const retriedEmpty = await maybeRetryTransient(deps, payload, ctx, hooks, {
      exitCode, outer: outerJson, stdout, stderr, resultText, label: 'empty .result',
    });
    if (retriedEmpty !== undefined) return retriedEmpty;
    await hooks.recordCliRaw(truncate(stdout, 200_000));
    throw new Error('claude CLI: outer JSON has no .result text');
  }

  // ── 5. parse inner JSON (assistant 实际产出) ─────────────────
  // 防御 markdown 代码栅栏 / leading prose（即使提示了 "no markdown" 偶有偷跑）
  let innerText = resultText.trim();
  if (innerText.startsWith('```')) {
    // 剥 ```json … ``` 围栏
    const m = innerText.match(/```(?:json)?\s*\n?([\s\S]*?)\n?```/);
    if (m) innerText = m[1].trim();
  }
  // 容错：找 JSON object 起止位置
  const firstBrace = innerText.indexOf('{');
  const lastBrace = innerText.lastIndexOf('}');
  if (firstBrace >= 0 && lastBrace > firstBrace) {
    innerText = innerText.slice(firstBrace, lastBrace + 1);
  }

  let inner: any;
  try {
    inner = JSON.parse(innerText);
  } catch (e) {
    // 自救一：静态规则修补（含 jsonrepair 兜底）
    const repaired = tryRepairJson(innerText);
    if (repaired !== null) {
      console.warn(
        `[claudeCliRunner ${payload.runId.slice(0, 8)}] inner JSON repaired (was: ${(e as Error).message.slice(0, 100)})`,
      );
      inner = repaired;
    } else if (sessionId) {
      // 自救二（P1a）：sessionId 已落库 → --resume 让 claude 自己重发修复后的 JSON
      await hooks.writeStep('parsing', 0.92, '静态修复失败，--resume 让 claude 自修复');
      const fixed = await attemptResumeRepair({
        cliBin: cliBin(),
        model: cliModel,
        sessionId,
        cwd,
        runId: payload.runId,
        originalError: (e as Error).message,
        provider: ctx.llmProvider ?? null,
      });
      if (fixed !== null) {
        console.warn(
          `[claudeCliRunner ${payload.runId.slice(0, 8)}] inner JSON repaired via --resume self-retry`,
        );
        inner = fixed;
      } else {
        // P1b: 自救三 — 抽取能 parse 的顶层 key 落到 metadata.partialInner（不参与正常成功路径）
        await tryRecordPartial(payload.runId, innerText, hooks);
        await hooks.recordCliRaw(truncate(resultText, 200_000));
        throw new Error(`claude CLI inner JSON.parse failed (resume-repair also failed): ${(e as Error).message}`);
      }
    } else {
      await tryRecordPartial(payload.runId, innerText, hooks);
      await hooks.recordCliRaw(truncate(resultText, 200_000));
      throw new Error(`claude CLI inner JSON.parse failed: ${(e as Error).message}`);
    }
  }

  // ── 6. 校验输出形态 ───────────────────────────────────────────
  const promptKind = ctx.promptKind ?? 'meeting';
  // 先做 schema 防御性修复：opus 偶发把 axes/facts/wikiMarkdown 误嵌进 analysis 子对象
  if (promptKind === 'meeting') {
    const { hoisted } = hoistMisplacedTopLevelKeys(inner);
    if (hoisted.length > 0) {
      console.warn(
        `[claudeCliRunner ${payload.runId.slice(0, 8)}] hoisted misplaced keys [${hoisted.join(',')}] from analysis to top level`,
      );
    }
  }
  const v = validateInner(inner, promptKind);
  if (!v.ok) {
    await hooks.recordCliRaw(truncate(JSON.stringify(inner).slice(0, 200_000), 200_000));
    throw new Error(`claude CLI output malformed: ${v.reason}`);
  }
  // 成功路径也记录 cliRaw (debug schema 字段缺失 / 数量下限未达成等问题)
  // truncate 200KB; 单次会议典型 30-60KB, 留 buffer
  await hooks.recordCliRaw(truncate(JSON.stringify(inner), 200_000));

  const thinking = sessionId ? readSessionThinking(sessionId) : null;

  // scope mode：跳过 meeting 字段构造
  if (promptKind === 'scope') {
    return {
      meeting: {},
      participants: [],
      analysis: {},
      axes: {},
      cliPersonMap: {},
      sessionId,
      inputTokens,
      cacheReadTokens,
      thinking,
      facts: [],
      wikiMarkdown: {},
      scopeUpdates: inner.scopeUpdates ?? {},
    };
  }

  // meeting mode：完整结果
  return {
    meeting: inner.meeting ?? { id: payload.meetingId, title: ctx.meetingTitle },
    participants: inner.participants,
    analysis: inner.analysis,
    axes: inner.axes,
    cliPersonMap,
    sessionId,
    inputTokens,
    cacheReadTokens,
    thinking,
    facts: Array.isArray(inner.facts) ? inner.facts : [],
    wikiMarkdown: inner.wikiMarkdown && typeof inner.wikiMarkdown === 'object' ? inner.wikiMarkdown : {},
  };
}
