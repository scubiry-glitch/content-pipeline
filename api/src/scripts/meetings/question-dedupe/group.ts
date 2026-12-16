// question-dedupe/group.ts — 纯逻辑：归一化、精确折叠、n-gram 候选聚类、提示词、模型输出校验、计划组装
// 不碰 DB / LLM 网络（extractJson 为纯函数），全部可单测（TDD）。
import { extractJson } from './llm.js';

export interface QRow {
  id: string;
  text: string;
  createdAt: string; // ISO
  source: string;
}

export interface QItem {
  /** 展示序号（1 起） */
  n: number;
  /** 折叠后的代表文本（精确组的最早一条原文） */
  text: string;
  /** 该 item 覆盖的原始行 id（精确组全部成员，按创建时间升序） */
  rowIds: string[];
  /** 组内最早 created_at */
  createdAt: string;
}

export interface ManualRef {
  id: string;
  text: string;
}

/** 候选簇：item 级（已含精确折叠成员） */
export interface CandidateCluster {
  /** 簇序号（1 起，发给模型） */
  c: number;
  items: QItem[];
}

export interface ModelGroup {
  /** 覆盖的原始行 id（展开精确折叠后） */
  rowIds: string[];
  keeperRowId: string;
  keepReason: string;
  confidence: 'high' | 'medium' | 'low';
  modelReason: string;
}

export interface ManualMatch {
  rowId: string;
  manualId: string;
  reason: string;
}

export interface ParsedJudgement {
  groups: ModelGroup[];
  manualMatches: ManualMatch[];
  errors: string[];
}

export function normalizeQuestionText(s: string): string {
  return String(s ?? '')
    .trim()
    .toLowerCase()
    .replace(/\s+/g, ''); // 中文空白无语义：去除全部空白再比（比抽取器口径略强，只影响确定性折叠）
}

/** 精确折叠：归一化后同文的行为一组（确定性合并，无需模型）。rowIds 按创建时间升序。 */
export function collapseExact(rows: QRow[]): QItem[] {
  const byKey = new Map<string, QItem>();
  const createdAtById = new Map<string, string>();
  for (const r of rows) {
    const key = normalizeQuestionText(r.text);
    if (!key) continue;
    createdAtById.set(r.id, r.createdAt);
    const hit = byKey.get(key);
    if (hit) {
      hit.rowIds.push(r.id);
      if (r.createdAt < hit.createdAt) {
        hit.createdAt = r.createdAt;
        hit.text = r.text;
      }
    } else {
      byKey.set(key, { n: 0, text: r.text, rowIds: [r.id], createdAt: r.createdAt });
    }
  }
  const items = [...byKey.values()].sort((a, b) => a.createdAt.localeCompare(b.createdAt) || a.text.localeCompare(b.text));
  for (const it of items) {
    it.rowIds.sort((a, b) => (createdAtById.get(a) ?? '').localeCompare(createdAtById.get(b) ?? ''));
  }
  items.forEach((it, i) => (it.n = i + 1));
  return items;
}

function charTrigrams(s: string): Set<string> {
  const t = normalizeQuestionText(s);
  const g = new Set<string>();
  for (let i = 0; i < t.length - 2; i++) g.add(t.slice(i, i + 3));
  return g.size ? g : new Set([t]);
}

export interface ClusterOptions {
  /** 候选对 Jaccard 阈值（默认 0.2：0.15~0.25 区间仍有真重复；候选只进模型复核，非直接合并） */
  threshold?: number;
  /** 倒排拉链超过此长度的高频 gram 不参与配对（防御常见虚词 gram） */
  maxZipper?: number;
}

/** 两阶段之一：字符 3-gram 倒排找候选对 → union-find 成簇。未被任何候选对触及的 item 不会出现在任何簇里（不送模型）。 */
export function ngramClusters(items: QItem[], opts: ClusterOptions = {}): CandidateCluster[] {
  const threshold = opts.threshold ?? 0.2;
  const maxZipper = opts.maxZipper ?? 30;
  const grams = items.map((it) => charTrigrams(it.text));
  const inv = new Map<string, number[]>();
  grams.forEach((g, i) => g.forEach((x) => {
    let a = inv.get(x);
    if (!a) inv.set(x, (a = []));
    a.push(i);
  }));
  const pairCount = new Map<number, number>();
  for (const list of inv.values()) {
    if (list.length > maxZipper) continue;
    for (let i = 0; i < list.length; i++) {
      for (let j = i + 1; j < list.length; j++) {
        const a = list[i], b = list[j];
        const key = a < b ? a * 1_000_000 + b : b * 1_000_000 + a;
        pairCount.set(key, (pairCount.get(key) ?? 0) + 1);
      }
    }
  }
  const parent = items.map((_, i) => i);
  const find = (x: number): number => (parent[x] === x ? x : (parent[x] = find(parent[x])));
  const union = (a: number, b: number) => {
    const ra = find(a), rb = find(b);
    if (ra !== rb) parent[Math.max(ra, rb)] = Math.min(ra, rb);
  };
  for (const [key, c] of pairCount) {
    const a = Math.floor(key / 1_000_000), b = key % 1_000_000;
    const jac = c / (grams[a].size + grams[b].size - c);
    if (jac >= threshold) union(a, b);
  }
  const byRoot = new Map<number, number[]>();
  items.forEach((_, i) => {
    const r = find(i);
    let a = byRoot.get(r);
    if (!a) byRoot.set(r, (a = []));
    a.push(i);
  });
  const clusters: CandidateCluster[] = [];
  for (const members of byRoot.values()) {
    if (members.length < 2) continue; // 单 item 簇不送模型
    members.sort((x, y) => items[x].createdAt.localeCompare(items[y].createdAt) || items[x].text.localeCompare(items[y].text));
    clusters.push({ c: 0, items: members.map((i) => items[i]) });
  }
  clusters.sort((a, b) => a.items[0].createdAt.localeCompare(b.items[0].createdAt) || a.items[0].text.localeCompare(b.items[0].text));
  clusters.forEach((cl, i) => (cl.c = i + 1));
  return clusters;
}

export const JUDGE_SYSTEM = `你是会议开放问题的去重裁判。输入是若干「候选相似簇」，每簇是同一场会议抽取出的几条问题。
对每一簇独立判断：这几条是否指向同一个信息缺口（同一对象、同一决策点）？
- 措辞不同但问的是同一件具体的事 → 一组（same=true）
- 同一话题下的不同子问题（问的对象/范围/决策点不同）→ 不合并（same=false）
- 语义空洞、拿不准 → same=false（宁可漏合，不要错合）
- 携带不同日期/数字/主体限定的问题，只有限定不改变问题本质时才算同一条

只输出 JSON（不要多余文字）：
{"clusters":[{"c":1,"same":true,"keep":"earliest","preferLater":null,"confidence":"high","reason":"一句话判定理由"},
             {"c":2,"same":false,"confidence":"high","reason":"分别问的是定价与边界，不同子问题"}],
 "manualMatches":[{"c":3,"item":2,"manualId":"ab12cd34","reason":"该条与参考条目问的是同一件事"}]}
- keep 固定填 "earliest"；仅当某条更晚的写法明显更具体（带数字/主体/范围、信息更完整）时填 preferLater=该条在簇内的局部序号
- confidence：high=确定同一件事；medium=大概率但表述有实质差异；low=拿不准
- manualMatches 只用于登记某簇某条与参考条目（人工导入，绝不删除）等价，manualId 写参考条目 id 的前 8 位
- same=false 的簇不会有任何行被删除，放心判断

示例：
输入：
簇1：
 1. 装修贷款定价如何与成本、装修金额建立比例关系
 2. 如何将定价与成本、装修金额建立一个比例关系
簇2：
 1. 客户对分期手续费过敏怎么办
 2. 现金流紧张时如何安排付款节奏
示例输出（注意是逐簇各出一个对象，same 指「该簇内部几条是否同一件事」）：
{"clusters":[{"c":1,"same":true,"keep":"earliest","preferLater":null,"confidence":"high","reason":"同一计价规则的换措辞"},{"c":2,"same":false,"confidence":"high","reason":"一条问手续费态度、一条问付款节奏，不同子问题"}],"manualMatches":[]}`;

export interface BuiltPrompt {
  user: string;
  clusterCount: number;
  itemCount: number;
  approxChars: number;
}

/** 批量簇提示词。簇小（2~8 条），一次可送多簇，控制单次调用体积。 */
export function buildJudgePrompt(clusters: CandidateCluster[], manualRefs: ManualRef[], maxClustersPerCall = 24): BuiltPrompt {
  const chosen = clusters.slice(0, maxClustersPerCall);
  const lines: string[] = [];
  for (const cl of chosen) {
    lines.push(`簇${cl.c}：`);
    cl.items.forEach((it, i) => lines.push(`  ${i + 1}. ${it.text}`));
  }
  let user = `以下 ${chosen.length} 个候选簇来自同一场会议抽取的开放问题，请按系统规则逐簇判断：\n\n${lines.join('\n')}`;
  if (manualRefs.length) {
    user +=
      `\n\n参考条目（人工导入，只作对照，绝不参与删除）：\n` +
      manualRefs.slice(0, 30).map((m, i) => `M${i + 1}. [id=${m.id.slice(0, 8)}] ${m.text}`).join('\n');
  }
  return { user, clusterCount: chosen.length, itemCount: chosen.reduce((n, c) => n + c.items.length, 0), approxChars: user.length + JUDGE_SYSTEM.length };
}

interface RawClusterJudgement {
  c?: unknown;
  same?: unknown;
  keep?: unknown;
  preferLater?: unknown;
  reason?: unknown;
  confidence?: unknown;
}

/** 校验模型输出 → 可执行分组。低置信/异常簇一律不执行（宁可漏合）。 */
export function parseJudgement(
  raw: string,
  clusters: CandidateCluster[],
  manualRefs: ManualRef[],
  opts: { minConfidence: 'high' | 'medium' } = { minConfidence: 'high' },
): ParsedJudgement {
  const errors: string[] = [];
  const groups: ModelGroup[] = [];
  const manualMatches: ManualMatch[] = [];
  const obj = extractJson(raw);
  if (!obj || typeof obj !== 'object') return { groups, manualMatches, errors: ['模型输出无法解析为 JSON'] };
  const byC = new Map(clusters.map((cl) => [cl.c, cl]));
  const rawClusters = Array.isArray((obj as { clusters?: unknown }).clusters) ? (obj as { clusters: unknown[] }).clusters : [];
  const confOrder = { high: 3, medium: 2, low: 1 } as const;
  const acceptedSet = new Set<number>();
  for (const rc of rawClusters as RawClusterJudgement[]) {
    const c = Number(rc.c);
    const cl = byC.get(c);
    if (!cl) {
      if (Number.isInteger(c)) errors.push(`未知簇号 ${c}，忽略`);
      continue;
    }
    acceptedSet.add(c);
    const reason = typeof rc.reason === 'string' ? rc.reason.trim() : '';
    if (!reason) {
      errors.push(`簇${c} 缺 reason，不执行`);
      continue;
    }
    if (rc.same !== true) continue; // 明确 different/缺省 → 不合并
    const confidence = (['high', 'medium', 'low'] as const).includes(rc.confidence as 'high') ? (rc.confidence as 'high' | 'medium' | 'low') : 'low';
    if (confOrder[confidence] < confOrder[opts.minConfidence]) continue; // 低于精度阈值 → 不执行（宁漏勿错）
    if (cl.items.length < 2) continue;
    // keep 选择：默认最早 item；preferLater 必须是簇内局部序号且更晚
    let keeperItem = cl.items[0];
    let keepReason = '默认保留最早创建';
    const preferLater = Number(rc.preferLater);
    if (rc.keep === 'earliest' && Number.isInteger(preferLater) && preferLater >= 1 && preferLater <= cl.items.length) {
      const later = cl.items[preferLater - 1];
      if (later.createdAt > keeperItem.createdAt) {
        if (!reason) errors.push(`簇${c} preferLater 缺 reason，回退最早`);
        else {
          keeperItem = later;
          keepReason = `保留更具体写法：${reason}`;
        }
      }
    }
    const rowIds = cl.items.flatMap((it) => it.rowIds);
    groups.push({
      rowIds,
      keeperRowId: keeperItem.rowIds[0] as string,
      keepReason,
      confidence,
      modelReason: reason,
    });
  }
  const missing = clusters.filter((cl) => !acceptedSet.has(cl.c)).map((cl) => cl.c);
  if (missing.length) errors.push(`簇 ${missing.join(',')} 未被模型回应，不执行`);
  const rawMatches = Array.isArray((obj as { manualMatches?: unknown }).manualMatches) ? (obj as { manualMatches: unknown[] }).manualMatches : [];
  for (const m of rawMatches) {
    const rm = m as { c?: unknown; item?: unknown; manualId?: unknown; reason?: unknown };
    const cl = byC.get(Number(rm.c));
    const itemIdx = Number(rm.item);
    const manualId = typeof rm.manualId === 'string' ? rm.manualId : '';
    const full = manualRefs.find((x) => x.id.startsWith(manualId));
    if (!cl || !Number.isInteger(itemIdx) || itemIdx < 1 || itemIdx > cl.items.length || !full) continue;
    manualMatches.push({ rowId: cl.items[itemIdx - 1].rowIds[0] as string, manualId: full.id, reason: typeof rm.reason === 'string' ? rm.reason.slice(0, 200) : '' });
  }
  return { groups, manualMatches, errors: [...new Set(errors)] };
}

export interface MeetingPlan {
  meetingId: string;
  workspaceId: string;
  totalRows: number;
  exactCollapses: number;
  clusterCount: number;
  semanticGroups: Array<{
    rowIds: string[];
    keeperRowId: string;
    keepReason: string;
    confidence: 'high' | 'medium' | 'low';
    modelReason: string;
    retractRowIds: string[];
  }>;
  manualMatches: ManualMatch[];
  judgeErrors: string[];
  usage: { inputTokens: number; outputTokens: number };
  durationMs: number;
}

/** 组装会议级计划：same+达标 → semanticGroups；低置信/未回应/缺 reason → 记入 errors，不执行。 */
export function planMeeting(
  meetingId: string,
  workspaceId: string,
  rows: QRow[],
  clusters: CandidateCluster[],
  judged: ParsedJudgement,
  usage: { inputTokens: number; outputTokens: number },
  durationMs: number,
): MeetingPlan {
  const rowById = new Map(rows.map((r) => [r.id, r]));
  const claimedByExact = new Set<string>();
  const exactGroups: MeetingPlan['semanticGroups'] = [];
  // ① 确定性精确组：exact 折叠后多行的 item，除最早行外全部撤回——不依赖模型、不要求在候选簇里
  for (const it of collapseExact(rows)) {
    if (it.rowIds.length < 2) continue;
    exactGroups.push({
      rowIds: [...it.rowIds],
      keeperRowId: it.rowIds[0] as string,
      keepReason: '默认保留最早创建',
      confidence: 'high',
      modelReason: '归一化后全文完全相同（确定性精确去重，非模型判断）',
      retractRowIds: it.rowIds.slice(1),
    });
    for (const id of it.rowIds) claimedByExact.add(id);
  }
  const semanticGroups = judged.groups
    .filter((g) => g.confidence !== 'low')
    .map((g) => {
      const rowIds = g.rowIds.filter((id) => !claimedByExact.has(id));
      const keeper = rowIds.includes(g.keeperRowId) ? g.keeperRowId : rowIds[0];
      return {
        ...g,
        rowIds,
        keeperRowId: keeper as string,
        retractRowIds: rowIds.filter((id) => id !== keeper),
      };
    })
    .filter((g) => g.retractRowIds.length > 0 && g.rowIds.every((id) => rowById.has(id)));
  semanticGroups.unshift(...exactGroups);
  return {
    meetingId,
    workspaceId,
    totalRows: rows.length,
    exactCollapses: exactGroups.reduce((n, g) => n + g.retractRowIds.length, 0),
    clusterCount: clusters.length,
    semanticGroups,
    manualMatches: judged.manualMatches,
    judgeErrors: judged.errors,
    usage,
    durationMs,
  };
}
