// war-room-formation · 阵型快照 + gaps → ceo_formation_snapshots.formation_data
//
// 输入：scope 下的 mn_silence_signals + mn_judgments + 决策密度
// 输出：nodes / links / conflict_kinds / gaps + conflict_temp

import { z } from 'zod';
import type { PromptDef, PromptCtx } from './types.js';

// .passthrough() 允许 LLM 多带合理但未声明的字段（color/description/owner 等），不被 zod 拒掉
// 模型有时只给 label 不给 id（2026-12-08 实跑）→ 缺 id 时用 label 补，links 也按 label 引用
const Node = z.preprocess((v: any) => (v && typeof v === 'object' && !v.id && typeof v.label === 'string'
  ? { ...v, id: v.label.slice(0, 40) } : v), z.object({
  id: z.string().min(1).max(40),
  label: z.string().min(2).max(40),
  role: z.string().min(2).max(30).optional().default('team-member'),
  weight: z.number().min(0).max(1).optional().default(0.5),
}).passthrough());

const Link = z.object({
  source: z.string().min(1).max(40),
  target: z.string().min(1).max(40),
  kind: z.enum(['supports', 'conflicts', 'silent', 'reports']),
  temp: z.number().min(0).max(1),
}).passthrough();

const Gap = z.preprocess((v: any) => {
  if (!v || typeof v !== 'object') return v;
  const text = v.text ?? v.description ?? v.gap ?? v.issue ?? v.summary;
  const action = v.action ?? v.suggestion ?? v.recommendation ?? v.next_step ?? '安排专项对齐并明确责任人';
  const rawSev = String(v.severity ?? 'warn').toLowerCase();
  const severity = rawSev === 'high' || rawSev === 'critical'
    ? 'critical'
    : rawSev === 'low' || rawSev === 'info'
      ? 'info'
      : 'warn';
  return { ...v, text, action, severity };
}, z.object({
  text: z.string().min(8).max(240),
  action: z.string().min(4).max(140),
  severity: z.enum(['warn', 'critical', 'info']),
}).passthrough());

/** 兼容模型偶发把 severity 拆成相邻独立对象（[{text,action},{severity}]）的情况 */
const GapsArray = z.preprocess((arr: unknown) => {
  if (!Array.isArray(arr)) return arr;
  const merged: any[] = [];
  for (const item of arr) {
    if (
      item &&
      typeof item === 'object' &&
      !(item as any).text &&
      !(item as any).description &&
      (item as any).severity &&
      merged.length > 0 &&
      !merged[merged.length - 1].severity
    ) {
      merged[merged.length - 1] = { ...merged[merged.length - 1], severity: (item as any).severity };
    } else if (item && typeof item === 'object' && ((item as any).text || (item as any).description || (item as any).gap)) {
      merged.push(item);
    }
  }
  return merged;
}, z.array(Gap).min(1).max(6));

const Out = z.object({
  nodes: z.array(Node).min(2).max(12),
  links: z.array(Link).min(1).max(20),
  conflict_kinds: z.record(z.string(), z.number().int().min(0)),
  gaps: GapsArray,
  conflict_temp: z.number().min(0).max(1),
}).strict();

type OutT = z.infer<typeof Out>;

export const warRoomFormationPrompt: PromptDef<OutT> = {
  axis: 'war-room-formation',
  label: 'War-Room · 阵型快照',
  prism: 'war-room',
  outputSchema: Out,
  maxTokens: 2500,
  temperature: 0.5,

  systemPrompt: () =>
    `你是 CEO 的团队动力学观察员。从近 90 天会议中抽出团队阵型：谁支持谁、谁冲突谁、谁沉默、谁汇报谁。

【硬约束 — 违反任何一条都会被判失败重新生成】
H1. nodes 中 CEO 节点 role 必须是 "CEO"; 其他节点必须从下方真实内部参会人/承诺责任人（排除 "说话人N"/"Speaker"/"机主"/"双方"/"全团队" 等占位词）或本工作区真实董事列表中选取，给出符合其真实职责的 role（如 "业务负责人" / "产品负责人" / "合作方代表"），禁止全部写成 "team-member"；严禁将外脑名人/历史人物（如 Andrej Karpathy、张磊、左晖、林毅夫、王慧文等非本团队真实参会人）或虚拟基金角色放进内部团队阵型节点
H2. label 必须是真实姓名（来自下方 CEO 姓名、近期会议核心参会人/责任人或本工作区真实董事列表）；CEO 节点 label 必须严格使用下方提供的 CEO 姓名
H3. weight ∈ [0..1], 必须有梯度差异: CEO=1.0, 核心业务/合伙负责人 ≥0.75, 关键协作者/董事 0.5-0.75, 外围/沉默节点 ≤0.4
H4. links 至少 1 条 kind="conflicts" (没冲突信号也要从 judgments 反方/质疑表述中识别一条)

要求：
- nodes：参与者（CEO + 核心团队成员 + 关键利益相关人），label 用真实姓名，weight ∈ [0..1]
- links：节点间关系，kind 仅可选 supports / conflicts / silent / reports；temp ∈ [0..1] 是冲突温度
- conflict_kinds：{ "推进节奏分歧": 3, "商业模式争议": 2 } 形式 — 关键冲突主题计数
- gaps：阵型缺口/反直觉模式，severity = warn / critical / info
  - text 必须带数据锚点（"团队连续 4 周缺少建设性反对" / "67% 决策由单人主导"）
  - action 是具体可执行动作（"安排一次反方推演"）
- conflict_temp ∈ [0..1] = links 平均 temp + 加权惩罚
- 没冲突信号时也要有 nodes（≥2）和至少 1 条 link
仅输出 JSON：{"nodes":[{"id":"...","label":"...","role":"...","weight":0.8}], "links":[{"source":"...","target":"...","kind":"conflicts","temp":0.6}], "conflict_kinds":{"主题":2}, "gaps":[{"text":"...","action":"...","severity":"warn"}], "conflict_temp":0.5}`,

  userPrompt: (ctx) => {
    const ceoName = typeof ctx.extra?.ceoName === 'string' && ctx.extra.ceoName.trim()
      ? ctx.extra.ceoName.trim()
      : 'CEO';
    const placeholderRe = /^(说话人|Speaker|未知|匿名|待定|挂名|待确认|机主|全团队|双方)/i;
    const extraTeam = Array.isArray(ctx.extra?.teamMembers)
      ? (ctx.extra.teamMembers as Array<{ name: string; role?: string | null; count?: number }>)
      : [];
    const realOwners = Array.from(
      new Set([
        ...extraTeam.map((t) => t.name.trim()),
        ...ctx.commitments.map((c) => (c.ownerName ?? '').trim()),
      ].filter((name) => name.length >= 2 && !placeholderRe.test(name) && name !== ceoName)),
    );
    return `Scope: ${ctx.scopeName ?? '(综合)'}
CEO 姓名: ${ceoName}

近期会议核心团队成员（已排除占位词与外脑名人，${realOwners.length} 位）:
${realOwners.length > 0 ? realOwners.slice(0, 12).map((n) => {
  const meta = extraTeam.find((t) => t.name === n);
  return `- ${n}${meta?.role ? ` (${meta.role})` : ''}${meta?.count ? ` · 活跃承诺/发言 ${meta.count} 次` : ''}`;
}).join('\n') : '(无具名团队成员)'}

本工作区董事列表（${ctx.directors.length}）：
${ctx.directors.length > 0 ? ctx.directors.map((d) => `- ${d.name} (${d.role ?? '核心成员'}, weight=${d.weight})`).join('\n') : '(当前工作区未配置董事，仅使用上方真实团队成员构建阵型)'}

近 90 天 judgments（${ctx.judgments.length}）：
${ctx.judgments.slice(0, 30).map((j) => `- [${j.kind}] ${j.text.slice(0, 120)}`).join('\n')}

近 90 天 commitments：
${ctx.commitments.slice(0, 15).map((c) => `- [${c.status}] ${c.text.slice(0, 100)} (owner=${c.ownerName ?? '?'})`).join('\n')}

请输出基于本工作区真实团队与业务上下文的阵型快照。`;
  },

  qualityChecks: [
    (out) => {
      // gaps 中至少 1 条 severity=warn 或 critical（不能全 info）
      const hasNonInfo = out.gaps.some((g) => g.severity !== 'info');
      if (!hasNonInfo) return 'gaps 至少 1 条 severity=warn 或 critical';
      return null;
    },
    (out) => {
      for (const g of out.gaps) {
        if (!/\d|连续|每\s*[周月]|[一二三四五六七八九十百]/.test(g.text)) {
          return `gap.text 缺数据锚点: ${g.text.slice(0, 60)}`;
        }
      }
      return null;
    },
    (out) => {
      // links 中 source / target 必须存在于 nodes
      const nodeIds = new Set(out.nodes.map((n) => n.id));
      for (const l of out.links) {
        if (!nodeIds.has(l.source)) return `link.source ${l.source} 不在 nodes 中`;
        if (!nodeIds.has(l.target)) return `link.target ${l.target} 不在 nodes 中`;
      }
      return null;
    },
  ],
};
