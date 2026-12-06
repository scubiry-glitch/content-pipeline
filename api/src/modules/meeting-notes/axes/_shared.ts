// axes/_shared.ts — 16 个 computer 共用的类型 + 工具
//
// 所有 computer 同形：接受 (deps, args) 返回 ComputeResult
// args.replaceExisting=true 会先清洗旧数据后再写入（幂等重算）
// args.replaceExisting=false（默认）= 增量追加

import type { MeetingNotesDeps } from '../types.js';
import { applyDecoratorStack, getCurrentStrategy, getCurrentExpertPersona } from './decoratorStack.js';
import { chunkedContent } from '../parse/claimExtractor.js';
import { emitProgress } from '../runs/runStreamRegistry.js';
import type { PersonRoster } from '../runs/personRoster.js';

export interface ScopeDecisionRef {
  label: string;   // D01, D02, ...（短标签，供 LLM 引用）
  id: string;
  title: string;
  date: string;
}

export interface ComputeArgs {
  meetingId?: string;
  scopeId?: string | null;
  scopeKind?: 'library' | 'project' | 'client' | 'topic' | 'meeting';
  /** 强制删掉旧数据再写（PR4 run engine 会设为 true 以保证 run 幂等） */
  replaceExisting?: boolean;
  /** 轴重算时由 registry 预加载，供 decision_provenance 解析 based_on_ids */
  scopeDecisionHistory?: ScopeDecisionRef[];
  /** P2 源头治理：run 级花名册；flag MN_PERSON_ROSTER=1 时由 runEngine 注入，关闭时为 null */
  personRoster?: PersonRoster | null;
}

export interface ComputeResult {
  subDim: string;
  created: number;
  updated: number;
  skipped: number;
  errors: number;
  sampleIds?: string[];
  /** Opt-1 (O1): chunked LLM 调用中 JSON 解析失败次数 */
  parseFailures?: number;
  /** Opt-1 (O2): 失败样例（前 5 条）；含 message + 上下文，方便定位 silent-zero */
  errorSamples?: Array<{
    kind: 'parse' | 'db' | 'transform';
    message: string;
    excerpt?: string;   // 出错时的关键字段，如 LLM 返回前 80 字 / item.text 前 60 字
  }>;
}

/** Opt-1: computer 内 push 错误样例的工具，统一控制上限避免 metadata 膨胀 */
export function pushErrorSample(
  out: ComputeResult,
  kind: 'parse' | 'db' | 'transform',
  message: string,
  excerpt?: string,
): void {
  if (!out.errorSamples) out.errorSamples = [];
  if (out.errorSamples.length >= 5) return;
  out.errorSamples.push({ kind, message: message.slice(0, 200), excerpt: excerpt?.slice(0, 200) });
}

/**
 * 宽松解析 LLM 返回的 JSON。允许：
 *   - 直接 JSON
 *   - ```json ... ``` 代码块
 *   - 夹杂自然语言的 JSON 片段（取第一个 [ 或 { 到匹配的 ] / }）
 */
export function safeJsonParse<T = any>(raw: string, fallback: T): T {
  if (!raw) return fallback;
  const s = raw.trim();
  try { return JSON.parse(s) as T; } catch { /* fallthrough */ }

  const fenceMatch = s.match(/```(?:json)?\s*([\s\S]*?)```/i);
  if (fenceMatch) {
    try { return JSON.parse(fenceMatch[1].trim()) as T; } catch { /* fallthrough */ }
  }

  // 取第一个 [ 或 { 到对应 ] / } 的闭合
  const firstBrace = s.search(/[\[{]/);
  if (firstBrace >= 0) {
    const open = s[firstBrace] as '[' | '{';
    const close = open === '[' ? ']' : '}';
    let depth = 0;
    for (let i = firstBrace; i < s.length; i++) {
      if (s[i] === open) depth++;
      else if (s[i] === close) {
        depth--;
        if (depth === 0) {
          try { return JSON.parse(s.slice(firstBrace, i + 1)) as T; } catch { /* fail */ }
          break;
        }
      }
    }
  }
  return fallback;
}

/**
 * 调用 expertApplication 决定用哪个 strategy + preset，然后走 LLM 补全。
 * 若 expertApplication.resolveForMeetingKind 返回 null（如 internal_ops）则
 * 跳过直接返回空字符串；否则把当前 run 的装饰器栈（evidence_anchored /
 * calibrated_confidence / knowledge_grounded …）追加到 systemPrompt，再走
 * llm.completeWithSystem。装饰器栈通过 strategyStorage AsyncLocalStorage
 * 由 runEngine 在 execute() 顶层注入；axis computer 无需感知。
 */
/**
 * P0-3 全局保留原文细节指令：在所有 axis computer 的 system prompt 顶部强制注入。
 * 之前各 computer 各自零散提"必须保留原文数字"，标准不一；用全局前缀统一收口。
 * DeepSeek V3.2 在 responseFormat:'json' 下默认偏向"概括式中文输出"，这条
 * 规则把它扳回"原文优先 + 数字保留 + 不套话"。
 */
const GLOBAL_DIRECTIVE = `── 全局规则（凌驾于其它指令）──
1. 必须保留原文中的所有数字、比率、日期、公司/人名、专有名词。
   "3 家"不要写成"几家"；"6000 万美元"不要写成"约 6000 万"；
   "Q3 配额"不要写成"未来某季度配额"。
2. 任何字段值都不要使用以下套话：
   "经过讨论"、"达成共识"、"会议成员"、"具体来说"、"总的来说"、
   "全面提升"、"深度赋能"、"形成抓手"、"打通链路"。
   被这些词替代的具体内容必须直接写出来。
3. 所有引用 / quote 字段必须能在原文中精确检索到（短至 20 字，长至 60 字）。
4. confidence / score 等数值字段不要默认 0.5 / 0.7；必须给与文本证据强度匹配的值。

`;

export async function callExpertOrLLM(
  deps: MeetingNotesDeps,
  meetingKind: string | null | undefined,
  systemPrompt: string,
  userPrompt: string,
  options?: { temperature?: number; maxTokens?: number },
): Promise<string> {
  // 注入装饰器栈（静态 import，避免每次调用走 dynamic import 解析开销）
  const strategy = getCurrentStrategy();
  // F5 · B 方案：strategyCtx.bypassKindSkip 为 true（用户手动 trigger 一条
  // meeting-scope run）时绕过守门。用户都点了重算就该真跑，不该被
  // internal_ops 等"省钱默认"吞掉。自动批跑保持原行为。
  if (!strategy?.bypassKindSkip
      && deps.expertApplication.shouldSkipExpertAnalysis(meetingKind)) {
    return '';
  }
  const { prompt: decorated } = applyDecoratorStack(systemPrompt, strategy?.strategySpec ?? null);

  // Step 2 选中的真实专家 persona：从 strategyStorage.currentAxis 取，
  // axis computer 无需感知 — runEngine 在 axes loop 嵌套 strategyStorage.run() 时已注入
  const personaBlock = getCurrentExpertPersona();
  const personaSection = personaBlock ? `\n${personaBlock}\n` : '';

  // 全局前缀：保留原文细节、避免套话
  const fullSystem = GLOBAL_DIRECTIVE + personaSection + decorated;

  // Fix-B · 当 runEngine 顶层注入了 runId 且 env 启用 token stream 时，构造 onProgress
  // 把每次 LLM 调用的 token / snippet 通过 SSE 推到 /runs/:id/stream。仅 siliconFlow
  // 这种实现了 stream 路径的 provider 会真正调到这个回调；其它 provider 静默忽略。
  const ctxRunId = strategy?.runId;
  const tokenStreamEnabled = strategy?.tokenStreamEnabled === true;
  const axisLabel = strategy?.currentAxis ?? 'axes';
  const onProgress = (ctxRunId && tokenStreamEnabled)
    ? (tokensSoFar: number, snippet: string) => {
        // 不带 ratio：让前端继续沿用最近一次 step 级 ratio 驱动进度条，
        // 避免 56 次 LLM 调用里每一次的局部 0..1 互相覆盖把整体进度抹平。
        emitProgress(ctxRunId, {
          tokensSoFar,
          message: `生成中 · ${axisLabel} · ${tokensSoFar} tokens`,
          snippet,
        });
      }
    : undefined;

  return deps.llm.completeWithSystem(fullSystem, userPrompt, {
    temperature: options?.temperature ?? 0.2,
    maxTokens: options?.maxTokens ?? 2000,
    responseFormat: 'json',
    ...(onProgress ? { onProgress } : {}),
  });
}

/** 统一 computer 空结果 */
export function emptyResult(subDim: string): ComputeResult {
  return { subDim, created: 0, updated: 0, skipped: 0, errors: 0 };
}

/**
 * 把 ComputeArgs 里的 scopeId 规整成可以安全写入 mn_*.scope_id（FK → mn_scopes.id）的值。
 *
 * 背景：很多 axis 表（mn_assumptions / mn_open_questions / mn_risks /
 * mn_role_trajectory_points / mn_decisions / mn_commitments / mn_judgments …）
 * 的 scope_id 列都是 nullable FK 到 mn_scopes(id)。runEngine 在 meeting 形态下
 * 会把 args.scopeId 设成 **meeting 自己的 id**（不在 mn_scopes 里），
 * 直接 INSERT 触发 FK 23503 → 整个 axis subDim 被全量拦下。
 *
 * 规则：scopeKind === 'meeting' 时一律 NULL（让记录归在"无 scope"维度，meeting_id 仍区分）；
 * 其它 kind（library/project/client/topic）才透传 scopeId。
 */
export function normalizeScopeIdForPersist(args: ComputeArgs): string | null {
  if (!args.scopeId) return null;
  if (args.scopeKind && args.scopeKind !== 'meeting') return args.scopeId;
  return null;
}

/**
 * P0-1 滑窗 LLM 抽取：把 content 切成多个 chunks，每个 chunk 调一次 LLM，
 * 结果合并并按 dedupeKey 去重。用于 LIST-OUTPUT axis（commitments、
 * assumptions 等）替代 budgetedExcerpt 的"开头+结尾"腰斩做法。
 *
 * 注意：每个 chunk 一次 LLM 调用 → cost 会乘 N 倍（N = chunks 数）；为了
 * 兼顾 cost，content ≤ chunkSize 时退化为单次调用，与原行为一致。
 *
 * @param buildUserPrompt — 收 (chunk, idx, total) 返回 user prompt 的函数
 * @param dedupeKey       — 给每条 item 算一个 string key，相同 key 视为重复
 *                          （第一次出现的保留，后续覆盖被丢弃）。
 */
export interface ExtractStats {
  parseFailures: number;
  llmCallFailures: number;
  /** 每个 chunk 拿到 0 个 item 的次数（可能 LLM 真的没找到，也可能是坏 JSON 兜底） */
  emptyChunks: number;
  /** 失败样例（前 3 条） */
  samples: Array<{ kind: 'parse' | 'llm'; message: string; excerpt?: string }>;
}

export async function extractListOverChunks<T = any>(
  deps: MeetingNotesDeps,
  meetingKind: string | null | undefined,
  systemPrompt: string,
  buildUserPrompt: (chunk: string, idx: number, total: number) => string,
  content: string,
  options: {
    dedupeKey?: (item: T) => string;
    chunkSize?: number;
    overlap?: number;
    temperature?: number;
    maxTokens?: number;
    /** Opt-1：把 chunk 级失败计数 push 到调用方的 ComputeResult 上 */
    statsSink?: ComputeResult;
    /** Opt-5 (O6)：chunks 并发上限（0/undefined = 串行；正数 = 并行） */
    concurrency?: number;
    /** 036：附加到 system prompt 末尾的上下文（如 PersonRoster.promptHint() 的已知人物名单） */
    contextHint?: string;
  } = {},
): Promise<T[]> {
  const chunks = chunkedContent(content, options.chunkSize ?? 4500, options.overlap ?? 400);
  const all: T[] = [];
  const seen = new Set<string>();
  const sink = options.statsSink;

  // Opt-2 (O3) chunk-level retry：一次失败用 temp 0.4 再试一次。区分：
  //   - LLM 抛错（网络/rate-limit/超时）→ 只重试 1 次
  //   - JSON 解析失败 → 重试 1 次（temp ↑ 鼓励模型重写更清晰的 JSON）
  //   - LLM 返合法空数组 [] → 不重试（视作真无内容）
  const baseTemp = options.temperature ?? 0.2;
  const retryTemp = Math.min(0.6, baseTemp + 0.2);

  async function tryChunk(idx: number, total: number, temp: number): Promise<{ items: T[] } | { error: 'llm' | 'parse'; message: string; raw: string }> {
    const userPrompt = buildUserPrompt(chunks[idx], idx, total);
    let raw = '';
    try {
      raw = await callExpertOrLLM(
        deps, meetingKind, options.contextHint ? `${systemPrompt}\n\n${options.contextHint}` : systemPrompt, userPrompt,
        { temperature: temp, maxTokens: options.maxTokens },
      );
    } catch (e) {
      return { error: 'llm', message: (e as Error).message, raw: '' };
    }
    const trimmed = (raw ?? '').trim();
    if (trimmed.length === 0) return { items: [] };
    const j = safeJsonParse<unknown>(trimmed, null);
    if (Array.isArray(j)) return { items: j as T[] };
    // 兜底：LLM 在 rubric_anchored_output / responseFormat=json 下经常返回
    // {"items":[...]} / {"decisions":[...]} 这种 wrapper object 而非裸数组。
    // 取首个 array-valued 字段当结果。注意 prefer 拥有 object 元素的字段，
    // 避免误命中 ["key1","key2"] 这种纯字符串数组。
    if (j && typeof j === 'object' && !Array.isArray(j)) {
      const candidates: unknown[] = [];
      for (const v of Object.values(j as Record<string, unknown>)) {
        if (Array.isArray(v)) candidates.push(v);
      }
      const arrOfObj = candidates.find(
        (a): a is unknown[] => Array.isArray(a) && a.length > 0 && typeof a[0] === 'object',
      );
      const pick = (arrOfObj ?? candidates[0]) as unknown[] | undefined;
      if (Array.isArray(pick)) return { items: pick as T[] };
      // wrapper object 但里面没有数组字段（例如 LLM 出 `{"reason":"无内容"}`）
      // → 视作真无内容，不再算 parse error 触发 retry
      return { items: [] };
    }
    // null / scalar (string / number / bool)：LLM 偶尔在没匹配内容时返回 `null`
    // 或一行解释文本。视作"本 chunk 没找到内容"，不计 parse error。
    if (j === null || typeof j !== 'object') {
      return { items: [] };
    }
    return { error: 'parse', message: 'non-array JSON', raw };
  }

  // Opt-5 (O6) chunks 并行：默认 chunks 数 ≤ 2 时全部并发，>2 时按 chunkConcurrency
  // 滚动窗口跑。1 chunk 单独走（无并发开销）。
  // 调用方可显式 concurrency=1 退化为串行（用于 rate-limit 严格的 provider）。
  //
  // 默认值历史：
  //   - 4：旧默认；项目作用域 8 场会议 × 6 axis × ~10 chunks 起飞，瞬时 RPM 打爆
  //         火山引擎 deepseek-v3-2 → 大量 429 ModelAccountRpmRateLimitExceeded
  //         (run 9aa1a963 实测 134 errors)。
  //   - 2：当前默认；配合 providers/rateLimiter.ts 的全局 token-bucket 双保险，
  //         单 axis 进程内最多 2 路并发，跨 axis 由 bucket 控速到 RPS 配置。
  //         调用方仍可显式 `concurrency: 4` 还原旧行为（用于无限流 provider）。
  const chunkConcurrency = options.concurrency ?? Math.min(chunks.length, 2);

  async function processChunk(i: number): Promise<void> {
    let attempt = await tryChunk(i, chunks.length, baseTemp);
    if ('error' in attempt) {
      attempt = await tryChunk(i, chunks.length, retryTemp);
    }
    if ('error' in attempt) {
      if (sink) {
        if (attempt.error === 'llm') {
          sink.errors = (sink.errors ?? 0) + 1;
          pushErrorSample(sink, 'transform',
            `chunk[${i+1}/${chunks.length}] LLM call (after retry): ${attempt.message}`);
        } else {
          sink.parseFailures = (sink.parseFailures ?? 0) + 1;
          pushErrorSample(sink, 'parse',
            `chunk[${i+1}/${chunks.length}] non-array JSON (after retry)`,
            attempt.raw.slice(0, 120));
        }
      }
      return;
    }
    // 注意 dedupe 用共享 seen Set；并发下 add+has 是串行原子但顺序不定
    // 这是可接受的——dedupe 语义是"任一 chunk 见过即丢"，顺序不影响最终集合
    for (const item of attempt.items) {
      const key = options.dedupeKey ? options.dedupeKey(item) : JSON.stringify(item);
      if (seen.has(key)) continue;
      seen.add(key);
      all.push(item);
    }
  }

  if (chunkConcurrency >= chunks.length) {
    // 全部一次起飞
    await Promise.all(chunks.map((_, i) => processChunk(i)));
  } else {
    // 滚动窗口（concurrency <= chunks.length）
    let next = 0;
    const workers = Array.from({ length: chunkConcurrency }, async () => {
      while (true) {
        const my = next++;
        if (my >= chunks.length) return;
        await processChunk(my);
      }
    });
    await Promise.all(workers);
  }
  return all;
}
