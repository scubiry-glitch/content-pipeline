// Compass · 言行对账：取数 → 模型归类会议 → 确定性发现 → 模型提 3 个尖锐问题 → 入库
// 纯计算在 sayDo.ts。每次最多 2 次模型调用；输入指纹不变则 0 次。

import { businessMeeting } from '../meetingEvidence.js';
import { planningDay as day } from '../../planning/calendar.js';
import type { CeoEngineDeps } from '../../types.js';
import {
  buildSayDoAudit,
  parseAssignments,
  sayDoMemberHash,
  type SayDoAudit,
  type SayDoFacts,
} from './sayDo.js';

interface Db { query: (sql: string, params?: any[]) => Promise<{ rows: any[] }> }

const MAX_MEETINGS = 120;

export async function collectSayDoFacts(db: Db, workspaceId: string, opts: { weeks?: number; now?: Date } = {}): Promise<SayDoFacts> {
  const weeks = opts.weeks ?? 12;
  const now = (opts.now ?? new Date()).toISOString();
  const lines = await db.query(
    `SELECT id::text, name, kind, COALESCE(description, '') AS description
       FROM ceo_strategic_lines
      WHERE workspace_id = $1::uuid AND status = 'active'
      ORDER BY CASE kind WHEN 'main' THEN 0 WHEN 'branch' THEN 1 ELSE 2 END, name`,
    [workspaceId],
  );
  const meetings = await db.query(
    `SELECT m.id::text, COALESCE(m.title, '') AS title, m.meeting_date,
            COALESCE(
              CASE WHEN a.metadata->>'duration_min' ~ '^[0-9]+([.][0-9]+)?$'
                   THEN NULLIF((a.metadata->>'duration_min')::numeric, 0) END,
              (SELECT MAX((c.samples->-1->>'t_sec')::numeric) / 60 FROM mn_affect_curve c
                WHERE c.meeting_id::text = m.id::text AND c.samples->-1->>'t_sec' ~ '^[0-9]+([.][0-9]+)?$')
            ) AS duration_min,
            COALESCE(array_agg(DISTINCT s.name) FILTER (WHERE s.name IS NOT NULL), '{}') AS scopes
       FROM v_mn_meeting m
       LEFT JOIN assets a ON a.id::text = m.id::text
       LEFT JOIN mn_scope_members sm ON sm.meeting_id::text = m.id::text
       LEFT JOIN mn_scopes s ON s.id = sm.scope_id
      WHERE ${businessMeeting('m')} AND m.workspace_id = $1::uuid
        AND m.meeting_date > $2::timestamptz - make_interval(weeks => $3::int)
        AND m.meeting_date <= $2::timestamptz
      GROUP BY m.id, m.title, m.meeting_date, a.metadata
      ORDER BY m.meeting_date DESC
      LIMIT ${MAX_MEETINGS}`,
    [workspaceId, now, weeks],
  );
  // 翻案：被否方案（counterfactual）后来被某场会以 L2 validates 支持；支持会议须晚于否决会议，
  // 且支持出现在近 N 周窗口内（旧实现不限时间：历史上翻过一次案就永久挂着，审计 §12 R-2 / D-R3）
  const overturned = await db.query(
    `SELECT cf.id::text AS cf_id, cf.rejected_path, r.status, r.evidence,
            om.id::text AS o_id, COALESCE(om.title, '') AS o_title, om.meeting_date AS o_date,
            sm.id::text AS s_id, COALESCE(sm.title, '') AS s_title, sm.meeting_date AS s_date
       FROM mn_relations r
       JOIN mn_counterfactuals cf ON cf.id::text = r.dst_id::text
       JOIN v_mn_meeting om ON om.id::text = cf.meeting_id::text
       JOIN v_mn_meeting sm ON sm.id::text = r.src_id::text
      WHERE r.workspace_id = $1::uuid AND r.rel = 'validates' AND r.status IN ('active', 'proposed')
        AND ${businessMeeting('om')} AND ${businessMeeting('sm')}
        AND sm.meeting_date > om.meeting_date
        AND sm.meeting_date > $2::timestamptz - make_interval(weeks => $3::int)
        AND sm.meeting_date <= $2::timestamptz
      ORDER BY (r.status = 'active') DESC, sm.meeting_date DESC
      LIMIT 20`,
    [workspaceId, now, weeks],
  );
  const firstQuote = (ev: unknown): string | null => {
    const arr = Array.isArray(ev) ? ev : [];
    const q = arr.find((e: any) => typeof e?.quote === 'string' && e.quote.trim());
    return q ? String((q as any).quote) : null;
  };
  return {
    windowWeeks: weeks,
    lines: lines.rows.map((r) => ({ id: r.id, name: r.name, kind: r.kind, description: r.description })),
    meetings: meetings.rows.map((r) => ({ id: r.id, title: r.title, date: day(r.meeting_date), scopes: r.scopes ?? [], durationMin: Number(r.duration_min) || null })),
    overturned: overturned.rows.map((r) => ({
      counterfactualId: r.cf_id,
      rejectedPath: r.rejected_path,
      rejectedIn: { meetingId: r.o_id, title: r.o_title, date: day(r.o_date) },
      supportedIn: { meetingId: r.s_id, title: r.s_title, date: day(r.s_date) },
      quote: firstQuote(r.evidence),
      status: r.status,
    })),
  };
}

const CLASSIFY_SYSTEM = `你是战略对账助手。把每场会议归到最相关的一条战略线；明显无关的归 0（不属于任何战略线）。
只按会议标题与战略线名称/描述判断，不要猜测。只输出 JSON：{"a":[[会议序号, 战略线序号或0], ...]}，每场会议恰好一项。`;

export function buildClassifyPrompt(facts: SayDoFacts): string {
  const lines = facts.lines.map((l, i) => `L${i + 1} [${l.kind}] ${l.name}${l.description ? ` — ${l.description.slice(0, 60)}` : ''}`);
  const meetings = facts.meetings.map((m, i) => `M${i + 1} ${m.date} ${m.title}${m.scopes.length ? `（项目：${m.scopes.join('、')}）` : ''}`);
  return `战略线（序号用数字，如 L3 → 3）：\n${lines.join('\n')}\n\n会议（序号用数字，如 M7 → 7）：\n${meetings.join('\n')}`;
}

const QUESTIONS_SYSTEM = `你是一位不讨好人的战略教练。下面是用数据核对出的「言」与「行」的差距。
任务：写一句话结论（headline，≤40 字，直指最大矛盾），再提恰好 3 个尖锐问题，逼对方正视自己没注意到的事。
规则：只能使用给出的事实和数字，不得编造；每个问题必须引用一个具体数字或名称；只提问，不给建议；中文。
只输出 JSON：{"headline":"...","questions":[{"q":"...","finding":"main_starved|unmapped_hotspot|drift_heavy|overturned"}]}`;

export interface SayDoResult extends SayDoAudit {
  headline: string | null;
  questions: Array<{ q: string; finding: string }>;
  degraded: boolean;
  generatedAt: string;
  memberHash: string;
}

function parseQuestions(text: string): { headline: string | null; questions: Array<{ q: string; finding: string }> } | null {
  const i = text.indexOf('{');
  const j = text.lastIndexOf('}');
  if (i < 0 || j <= i) return null;
  try {
    const o = JSON.parse(text.slice(i, j + 1));
    const qs = (Array.isArray(o?.questions) ? o.questions : [])
      .filter((x: any) => typeof x?.q === 'string' && x.q.trim())
      .slice(0, 3)
      .map((x: any) => ({ q: String(x.q).trim(), finding: String(x.finding ?? '') }));
    return { headline: typeof o?.headline === 'string' ? o.headline.trim() : null, questions: qs };
  } catch {
    return null;
  }
}

export async function runSayDoAudit(
  deps: Pick<CeoEngineDeps, 'db' | 'llm'>,
  args: { workspaceId: string; runId?: string | null; force?: boolean; weeks?: number; now?: Date },
): Promise<{ ok: boolean; result: any; error?: string }> {
  const facts = await collectSayDoFacts(deps.db, args.workspaceId, { weeks: args.weeks, now: args.now });
  if (facts.lines.length === 0) return { ok: true, result: { skipped: true, reason: 'missing_inputs', message: '没有战略线，无法对账' } };
  if (facts.meetings.length === 0) return { ok: true, result: { skipped: true, reason: 'missing_inputs', message: '窗口内没有会议' } };
  const memberHash = sayDoMemberHash(facts);
  if (!args.force) {
    const prev = await deps.db.query(
      `SELECT member_hash FROM ceo_say_do_audits WHERE workspace_id = $1::uuid ORDER BY generated_at DESC LIMIT 1`,
      [args.workspaceId],
    );
    if (prev.rows[0]?.member_hash === memberHash) {
      return { ok: true, result: { skipped: true, reason: 'member_hash_unchanged', memberHash } };
    }
  }
  if (!deps.llm?.isAvailable()) return { ok: false, result: null, error: '[say-do] LLM 未配置' };

  const cls = await deps.llm.invoke({
    system: CLASSIFY_SYSTEM, prompt: buildClassifyPrompt(facts),
    responseFormat: 'json', maxTokens: 4000, temperature: 0.1, taskTag: 'compass-say-do:classify',
  });
  const assignments = parseAssignments(cls.text, facts);
  if (assignments.size < Math.ceil(facts.meetings.length * 0.6)) {
    return { ok: false, result: null, error: `[say-do] 会议归类不完整：${assignments.size}/${facts.meetings.length}` };
  }
  const audit = buildSayDoAudit(facts, assignments);

  let headline: string | null = null;
  let questions: Array<{ q: string; finding: string }> = [];
  let degraded = false;
  if (audit.findings.length > 0) {
    try {
      const q = await deps.llm.invoke({
        system: QUESTIONS_SYSTEM,
        prompt: JSON.stringify({ totals: audit.totals, findings: audit.findings.map((f) => ({ kind: f.kind, text: f.text })), topLines: audit.lines.slice(0, 8) }),
        responseFormat: 'json', maxTokens: 1200, temperature: 0.5, taskTag: 'compass-say-do:questions',
      });
      const parsed = parseQuestions(q.text);
      if (parsed && parsed.questions.length > 0) ({ headline, questions } = parsed);
      else degraded = true;
    } catch {
      degraded = true; // 问题生成失败不影响确定性发现：降级为只展示发现
    }
  }

  const result: SayDoResult = { ...audit, headline, questions, degraded, generatedAt: new Date().toISOString(), memberHash };
  await deps.db.query(
    `INSERT INTO ceo_say_do_audits (workspace_id, window_weeks, member_hash, run_id, payload)
     VALUES ($1::uuid, $2, $3, $4::uuid, $5::jsonb)`,
    [args.workspaceId, facts.windowWeeks, memberHash, args.runId ?? null, JSON.stringify(result)],
  );
  return { ok: true, result: { findings: audit.findings.length, questions: questions.length, degraded, meetings: audit.totals.meetings } };
}

export async function getLatestSayDo(db: Db, workspaceId: string | null): Promise<SayDoResult | null> {
  // workspaceId 为 null = 管理员 API key（与其他罗盘接口一致：不按工作区过滤，取最新一份）
  const r = await db.query(
    `SELECT payload FROM ceo_say_do_audits WHERE ($1::uuid IS NULL OR workspace_id = $1::uuid) ORDER BY generated_at DESC LIMIT 1`,
    [workspaceId],
  );
  return (r.rows[0]?.payload as SayDoResult) ?? null;
}
