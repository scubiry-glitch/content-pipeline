// CEO 命名生成项的 L3 上下文（ADR-005 §9.2「各命名生成项 → 作为 L4：输入改为 L3 视图」/ G4.3）
//
// loadL3Context 只读 L3 视图（v_decision_lineage / v_assumption_status / v_question_ledger /
// v_risk_heat / v_person_reliability / v_entity_dossier），不再让 LLM 从原始表重新推导状态：
//   - 决策是否被推翻 / 待复核、假设是否被证伪、问题是否 chronic、风险热度、个人守约率
//     都是 L3 已经算好的事实，prompt 里直接给出。
//   - 决策 / 假设带短标签（MD01 / MA01），LLM 只能引用标签，代码再映射回 mn UUID
//     （resolveDecisionRef），CEO 批注表因此能挂上真实的 mn id。
// 每个视图单独 try/catch：视图缺失（迁移未执行）时退化为空数组，不影响生成项本身。

import { textSimilarity } from '../../meeting-notes/index.js';

interface DbHandle {
  query: (sql: string, params?: any[]) => Promise<{ rows: any[] }>;
}

export interface L3Context {
  decisions: Array<{
    ref: string; id: string; title: string; meetingId: string | null; isCurrent: boolean;
    needsReview: boolean; reviewReason: string | null; proposerName: string | null; createdAt: string | null;
  }>;
  assumptions: Array<{ ref: string; id: string; text: string; grade: string | null; state: string; affected: number }>;
  questions: Array<{ id: string; text: string; status: string; timesRaised: number; ownerName: string | null }>;
  risks: Array<{ id: string; text: string; severity: string | null; heat: number; trend: string | null; hasAction: boolean }>;
  reliability: Array<{
    name: string; commitKeptRate: number | null; assumptionHitRate: number | null;
    counterfactualAccuracy: number | null; sampleN: number;
  }>;
  entities: Array<{ name: string; kind: string; totalMentions: number; meetings: number; latestDecisionId: string | null }>;
}

export type L3Kind = keyof L3Context;

export function emptyL3Context(): L3Context {
  return { decisions: [], assumptions: [], questions: [], risks: [], reliability: [], entities: [] };
}

const pad2 = (n: number) => String(n).padStart(2, '0');
const num = (v: unknown): number | null => (v == null || v === '' || !Number.isFinite(Number(v)) ? null : Number(v));
const iso = (v: unknown): string | null => {
  if (!v) return null;
  const d = new Date(v as any);
  return Number.isNaN(d.getTime()) ? null : d.toISOString();
};

/** scope 过滤：有 scope 用 scope_ids &&；否则按 workspace（workspace 也没有时不过滤） */
function filterClause(alias: string, scopeId: string | null, workspaceId: string | null): { where: string; params: any[] } {
  if (scopeId && workspaceId) return { where: `${alias}.scope_ids && ARRAY[$1::uuid] AND ${alias}.workspace_id=$2::uuid`, params: [scopeId, workspaceId] };
  if (scopeId) return { where: `${alias}.scope_ids && ARRAY[$1::uuid]`, params: [scopeId] };
  if (workspaceId) return { where: `${alias}.workspace_id = $1::uuid`, params: [workspaceId] };
  return { where: 'TRUE', params: [] };
}

async function safeRows(db: DbHandle, sql: string, params: any[]): Promise<any[]> {
  try {
    return (await db.query(sql, params)).rows ?? [];
  } catch {
    return [];
  }
}

export async function loadL3Context(
  db: DbHandle,
  args: { scopeId: string | null; workspaceId?: string | null },
): Promise<L3Context> {
  const scopeId = args.scopeId ?? null;
  const ws = args.workspaceId ?? null;
  const f = (alias: string) => filterClause(alias, scopeId, ws);

  const out = emptyL3Context();

  // 决策：当前有效 / 待复核优先，最近 40 条
  {
    const { where, params } = f('d');
    const rows = await safeRows(
      db,
      `SELECT d.id::text AS id, d.title, d.meeting_id::text AS meeting_id, d.is_current, d.needs_review,
              d.review_reason, d.proposer_name, d.created_at
         FROM v_decision_lineage d
        WHERE ${where}
        ORDER BY d.needs_review DESC, d.is_current DESC, d.created_at DESC NULLS LAST
        LIMIT 40`,
      params,
    );
    out.decisions = rows.map((r, i) => ({
      ref: `MD${pad2(i + 1)}`,
      id: String(r.id),
      title: String(r.title ?? ''),
      meetingId: r.meeting_id ? String(r.meeting_id) : null,
      isCurrent: r.is_current !== false,
      needsReview: r.needs_review === true,
      reviewReason: r.review_reason ? String(r.review_reason) : null,
      proposerName: r.proposer_name ? String(r.proposer_name) : null,
      createdAt: iso(r.created_at),
    }));
  }

  // 假设：已证伪 / 已确认的排前面（echo 的"假设 → 事实 → 结局"）
  {
    const { where, params } = f('a');
    const rows = await safeRows(
      db,
      `SELECT a.id::text AS id, a.text, a.grade, a.state,
              COALESCE(cardinality(a.affected_decisions), 0) AS affected
         FROM v_assumption_status a
        WHERE ${where}
        ORDER BY CASE a.state WHEN 'falsified' THEN 0 WHEN 'confirmed' THEN 1 ELSE 2 END,
                 a.updated_at DESC NULLS LAST
        LIMIT 30`,
      params,
    );
    out.assumptions = rows.map((r, i) => ({
      ref: `MA${pad2(i + 1)}`,
      id: String(r.id),
      text: String(r.text ?? ''),
      grade: r.grade ? String(r.grade) : null,
      state: String(r.state ?? 'unverified'),
      affected: Number(r.affected ?? 0),
    }));
  }

  // 问题：未解决的，chronic / 反复提起的优先
  {
    const { where, params } = f('q');
    const rows = await safeRows(
      db,
      `SELECT q.id::text AS id, q.text, q.status, q.times_raised, q.owner_name
         FROM v_question_ledger q
        WHERE ${where} AND q.status <> 'resolved'
        ORDER BY (q.status = 'chronic') DESC, q.times_raised DESC NULLS LAST, q.updated_at DESC NULLS LAST
        LIMIT 20`,
      params,
    );
    out.questions = rows.map((r) => ({
      id: String(r.id),
      text: String(r.text ?? ''),
      status: String(r.status ?? 'open'),
      timesRaised: Number(r.times_raised ?? 1),
      ownerName: r.owner_name ? String(r.owner_name) : null,
    }));
  }

  // 风险：按热度
  {
    const { where, params } = f('r');
    const rows = await safeRows(
      db,
      `SELECT r.id::text AS id, r.text, r.severity, r.heat, r.trend, r.has_action
         FROM v_risk_heat r
        WHERE ${where}
        ORDER BY r.heat DESC NULLS LAST
        LIMIT 15`,
      params,
    );
    out.risks = rows.map((r) => ({
      id: String(r.id),
      text: String(r.text ?? ''),
      severity: r.severity ? String(r.severity) : null,
      heat: Number(r.heat ?? 0),
      trend: r.trend ? String(r.trend) : null,
      hasAction: r.has_action === true,
    }));
  }

  // 个人可靠度：没有 scope_ids，按 workspace；有 scope 时只看在本 scope 承诺过的人
  {
    const params: any[] = [];
    let where = 'p.sample_n > 0';
    if (scopeId) {
      params.push(scopeId);
      where += ` AND p.person_id IN (SELECT c.person_id FROM v_commitment_ledger c
                                      WHERE c.scope_ids && ARRAY[$1::uuid] AND c.person_id IS NOT NULL)`;
    }
    if (ws) {
      params.push(ws);
      where += ` AND p.workspace_id = $${params.length}::uuid`;
    }
    const rows = await safeRows(
      db,
      `SELECT p.name, p.commit_kept_rate, p.assumption_hit_rate, p.counterfactual_accuracy, p.sample_n
         FROM v_person_reliability p
        WHERE ${where}
        ORDER BY p.sample_n DESC
        LIMIT 15`,
      params,
    );
    out.reliability = rows.map((r) => ({
      name: String(r.name ?? ''),
      commitKeptRate: num(r.commit_kept_rate),
      assumptionHitRate: num(r.assumption_hit_rate),
      counterfactualAccuracy: num(r.counterfactual_accuracy),
      sampleN: Number(r.sample_n ?? 0),
    }));
  }

  // 主体档案：按 workspace（视图没有 scope 维度）
  {
    const params: any[] = [];
    let where = 'TRUE';
    if (ws) {
      params.push(ws);
      where = 'e.workspace_id = $1::uuid';
    }
    const rows = await safeRows(
      db,
      `SELECT e.name, e.kind, e.total_mentions, e.meetings, e.latest_decision::text AS latest_decision
         FROM v_entity_dossier e
        WHERE ${where}
        ORDER BY e.total_mentions DESC, e.last_meeting_date DESC NULLS LAST
        LIMIT 12`,
      params,
    );
    out.entities = rows.map((r) => ({
      name: String(r.name ?? ''),
      kind: String(r.kind ?? ''),
      totalMentions: Number(r.total_mentions ?? 0),
      meetings: Number(r.meetings ?? 0),
      latestDecisionId: r.latest_decision ? String(r.latest_decision) : null,
    }));
  }

  return out;
}

/** 每个命名生成项需要的 L3 片段（§9.2 表） */
export const L3_CONTEXT_BY_AXIS: Record<string, L3Kind[]> = {
  'compass-stars':         ['decisions', 'assumptions', 'entities'],
  'compass-drift-alert':   ['decisions', 'assumptions'],
  'compass-echo':          ['assumptions', 'decisions'],
  'compass-narrative':     ['decisions', 'assumptions', 'risks'],
  'boardroom-rebuttal':    ['decisions', 'risks', 'questions'],
  'boardroom-annotation':  ['decisions', 'risks', 'questions'],
  'boardroom-concerns':    ['questions', 'risks'],
  'boardroom-brief-toc':   ['decisions', 'questions', 'risks'],
  'boardroom-promises':    ['decisions', 'questions'],
  'situation-signal':      ['risks', 'entities'],
  'situation-rubric':      ['risks', 'entities'],
  // P6.16：办结几乎没人登记，守约率不可信；阳台反思不再拿它评判人（曾把本人列进「交办对象」）
  'balcony-prompt':        [],
  'war-room-spark':        ['decisions', 'assumptions'],
  'war-room-formation':    ['reliability', 'decisions'],
  'ceo-decisions-capture': ['decisions', 'assumptions'],
};

const STATE_CN: Record<string, string> = {
  falsified: '已证伪', confirmed: '已确认', unverified: '未验证', verifying: '验证中',
  chronic: '久拖未决', open: '未决', assigned: '已指派',
};
const rate = (v: number | null) => (v == null ? '—' : `${Math.round(v * 100)}%`);

/** 把 L3 片段渲染成 prompt 附录；没有配置或全空时返回 '' */
export function renderL3Context(ctx: { l3?: L3Context }, axis: string): string {
  const kinds = L3_CONTEXT_BY_AXIS[axis];
  const l3 = ctx.l3;
  if (!kinds || !l3) return '';
  const parts: string[] = [];
  for (const k of kinds) {
    if (k === 'decisions' && l3.decisions.length) {
      parts.push(
        `会议决策（L3 · v_decision_lineage，${l3.decisions.length}；引用时只写方括号里的标签）：\n` +
          l3.decisions
            .slice(0, 25)
            .map((d) => {
              const flags = [
                d.isCurrent ? null : '已被推翻',
                d.needsReview ? `待复核${d.reviewReason ? `:${d.reviewReason}` : ''}` : null,
              ].filter(Boolean);
              return `- [${d.ref}] ${d.title.slice(0, 100)}${flags.length ? `（${flags.join('，')}）` : ''}${d.proposerName ? ` · ${d.proposerName}` : ''}${d.createdAt ? ` · ${d.createdAt.slice(0, 10)}` : ''}`;
            })
            .join('\n'),
      );
    }
    if (k === 'assumptions' && l3.assumptions.length) {
      parts.push(
        `决策依赖的假设（L3 · v_assumption_status）：\n` +
          l3.assumptions
            .slice(0, 20)
            .map((a) => `- [${a.ref}] ${a.text.slice(0, 100)}（${STATE_CN[a.state] ?? a.state}${a.grade ? `，证据 ${a.grade}` : ''}${a.affected ? `，支撑 ${a.affected} 项决策` : ''}）`)
            .join('\n'),
      );
    }
    if (k === 'questions' && l3.questions.length) {
      parts.push(
        `未关闭的问题（L3 · v_question_ledger）：\n` +
          l3.questions
            .slice(0, 15)
            .map((q) => `- ${q.text.slice(0, 100)}（${STATE_CN[q.status] ?? q.status}，被提起 ${q.timesRaised} 次${q.ownerName ? `，负责人 ${q.ownerName}` : ''}）`)
            .join('\n'),
      );
    }
    if (k === 'risks' && l3.risks.length) {
      parts.push(
        `风险热度（L3 · v_risk_heat）：\n` +
          l3.risks
            .slice(0, 12)
            .map((r) => `- ${r.text.slice(0, 100)}（热度 ${r.heat.toFixed(1)}${r.severity ? `，${r.severity}` : ''}${r.trend ? `，${r.trend}` : ''}${r.hasAction ? '，已有应对' : '，无应对'}）`)
            .join('\n'),
      );
    }
    if (k === 'reliability' && l3.reliability.length) {
      parts.push(
        `个人可靠度（L3 · v_person_reliability）：\n` +
          l3.reliability
            .map((p) => `- ${p.name}：守约率 ${rate(p.commitKeptRate)}，假设命中率 ${rate(p.assumptionHitRate)}，反事实准确率 ${rate(p.counterfactualAccuracy)}（样本 ${p.sampleN}）`)
            .join('\n'),
      );
    }
    if (k === 'entities' && l3.entities.length) {
      parts.push(
        `主体档案（L3 · v_entity_dossier）：\n` +
          l3.entities.map((e) => `- ${e.name}（${e.kind}）：被提及 ${e.totalMentions} 次，跨 ${e.meetings} 场会议`).join('\n'),
      );
    }
  }
  if (parts.length === 0) return '';
  return `\n\n【L3 事实（已由会议关系推导，直接采用，不要重新推断状态）】\n${parts.join('\n\n')}`;
}

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** LLM 输出的决策标签（MD01 / [MD01]）或 UUID → ctx 里真实的 mn 决策 id；不认识的返回 null */
export function resolveDecisionRef(ctx: { l3?: L3Context }, ref: unknown): string | null {
  if (typeof ref !== 'string') return null;
  const t = ref.trim().replace(/^\[|\]$/g, '').toUpperCase();
  if (!t) return null;
  const list = ctx.l3?.decisions ?? [];
  if (UUID_RE.test(t)) return list.find((d) => d.id.toUpperCase() === t)?.id ?? null;
  return list.find((d) => d.ref === t)?.id ?? null;
}

/** 文本兜底：CEO 决策标题与 mn 决策标题足够相近时视为同一决策 */
export const DECISION_TEXT_MATCH_MIN = 0.6;
export function matchDecisionByText(ctx: { l3?: L3Context }, title: string): string | null {
  let best: { id: string; s: number } | null = null;
  for (const d of ctx.l3?.decisions ?? []) {
    const s = textSimilarity(title, d.title);
    if (s >= DECISION_TEXT_MATCH_MIN && (!best || s > best.s)) best = { id: d.id, s };
  }
  return best?.id ?? null;
}
