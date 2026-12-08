// Tower · 拖延的形状：读 v_commitment_ledger + slipped 规则边 → 规则统计与归因 → 1 次模型提 3 个尖锐问题 → 入库
// 纯计算在 delayShape.ts。每次最多 1 次模型调用；输入指纹不变则 0 次。

import { businessMeeting } from '../meetingEvidence.js';
import { planningDay as day } from '../../planning/calendar.js';
import type { CeoEngineDeps } from '../../types.js';
import {
  buildDelayShape,
  delayShapeMemberHash,
  type DelayShapeAudit,
  type DelayShapeFacts,
} from './delayShape.js';

interface Db { query: (sql: string, params?: any[]) => Promise<{ rows: any[] }> }


export async function collectDelayShapeFacts(db: Db, workspaceId: string): Promise<DelayShapeFacts> {
  // 严格只读 L3 视图 v_commitment_ledger（遵守 ceo-read-contract.test.ts）
  const cRes = await db.query(
    `SELECT c.id::text, c.text, c.owner_name, COALESCE(c.unowned, false) AS unowned,
            COALESCE(c.status, c.state, 'in_progress') AS status,
            c.due_at, COALESCE(c.overdue_days, 0)::int AS overdue_days,
            c.meeting_id::text AS meeting_id,
            COALESCE(m.title, '') AS meeting_title,
            m.meeting_date,
            COALESCE((
              SELECT array_agg(DISTINCT s.name)
                FROM mn_scopes s
               WHERE s.id = ANY(COALESCE(c.scope_ids, '{}'::uuid[]))
            ), '{}') AS scopes,
            EXISTS(
              SELECT 1 FROM mn_relations r
               WHERE r.workspace_id = $1::uuid AND r.rel = 'slipped'
                 AND (r.src_id = c.id OR r.dst_id = c.id)
            ) AS slipped
       FROM v_commitment_ledger c
       LEFT JOIN v_mn_meeting m ON m.id::text = c.meeting_id::text
      WHERE ${businessMeeting('m')} AND c.workspace_id = $1::uuid
      ORDER BY c.overdue_days DESC NULLS LAST, c.created_at DESC
      LIMIT 2500`,
    [workspaceId],
  );

  const slipRes = await db.query(
    `SELECT COUNT(*)::int AS n FROM mn_relations
      WHERE workspace_id = $1::uuid AND rel = 'slipped'
        AND (src_type = 'mn.commitment' OR dst_type = 'mn.commitment')`,
    [workspaceId],
  );

  return {
    commitments: cRes.rows.map((r) => ({
      id: r.id,
      text: String(r.text ?? ''),
      ownerName: r.owner_name ?? null,
      unowned: Boolean(r.unowned),
      status: String(r.status ?? 'in_progress'),
      dueAt: r.due_at ? day(r.due_at) : null,
      overdueDays: Number(r.overdue_days ?? 0),
      meetingId: r.meeting_id ?? null,
      meetingTitle: String(r.meeting_title ?? ''),
      meetingDate: day(r.meeting_date),
      scopes: Array.isArray(r.scopes) ? r.scopes : [],
      slipped: Boolean(r.slipped),
    })),
    slippedEdges: Number(slipRes.rows[0]?.n ?? 0),
  };
}

const QUESTIONS_SYSTEM = `你是一位不留情面的运营审计官。下面是从全公司承诺账本里用规则算出来的「拖延的形状」。
任务：写一句话结论（headline，≤40 字，直指逾期/拖延的结构性病根是在会上还是会后），再提恰好 3 个尖锐问题，逼 CEO 直面执行机制的漏洞。
规则：只能引用给出的真实数字、人名和项目名，不得编造；每个问题必须带具体数字或名称；只提问，不给建议；中文。
只输出 JSON：{"headline":"...","questions":[{"q":"...","finding":"no_due_date_epidemic|owner_bottleneck|unassigned_responsibility|chronic_slipped_cluster|closure_gap"}]}`;

export interface DelayShapeResult extends DelayShapeAudit {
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

export async function runDelayShape(
  deps: Pick<CeoEngineDeps, 'db' | 'llm'>,
  args: { workspaceId: string; runId?: string | null; force?: boolean },
): Promise<{ ok: boolean; result: any; error?: string }> {
  const facts = await collectDelayShapeFacts(deps.db, args.workspaceId);
  if (facts.commitments.length === 0) return { ok: true, result: { skipped: true, reason: 'missing_inputs', message: '承诺账本为空' } };

  const memberHash = delayShapeMemberHash(facts);
  if (!args.force) {
    const prev = await deps.db.query(
      `SELECT member_hash FROM ceo_tower_delay_shapes WHERE workspace_id = $1::uuid ORDER BY generated_at DESC LIMIT 1`,
      [args.workspaceId],
    );
    if (prev.rows[0]?.member_hash === memberHash) {
      return { ok: true, result: { skipped: true, reason: 'member_hash_unchanged', memberHash } };
    }
  }

  const audit = buildDelayShape(facts);
  let headline: string | null = null;
  let questions: Array<{ q: string; finding: string }> = [];
  let degraded = false;

  if (audit.findings.length > 0 && deps.llm?.isAvailable()) {
    try {
      const q = await deps.llm.invoke({
        system: QUESTIONS_SYSTEM,
        prompt: JSON.stringify({
          totals: audit.totals,
          rootCause: audit.rootCause,
          findings: audit.findings.map((f) => ({ kind: f.kind, text: f.text })),
          topOwners: audit.ownerHotspots.slice(0, 6),
          topScopes: audit.scopeHotspots.slice(0, 6),
        }),
        responseFormat: 'json',
        maxTokens: 1200,
        temperature: 0.5,
        taskTag: 'tower-delay-shape:questions',
      });
      const parsed = parseQuestions(q.text);
      if (parsed && parsed.questions.length > 0) ({ headline, questions } = parsed);
      else degraded = true;
    } catch {
      degraded = true;
    }
  } else if (audit.findings.length > 0) {
    degraded = true;
  }

  const result: DelayShapeResult = {
    ...audit,
    headline,
    questions,
    degraded,
    generatedAt: new Date().toISOString(),
    memberHash,
  };
  await deps.db.query(
    `INSERT INTO ceo_tower_delay_shapes (workspace_id, member_hash, run_id, payload)
     VALUES ($1::uuid, $2, $3::uuid, $4::jsonb)`,
    [args.workspaceId, memberHash, args.runId ?? null, JSON.stringify(result)],
  );
  return {
    ok: true,
    result: {
      total: audit.totals.total,
      late: audit.totals.late,
      findings: audit.findings.length,
      questions: questions.length,
      degraded,
    },
  };
}

export async function getLatestDelayShape(db: Db, workspaceId: string | null): Promise<DelayShapeResult | null> {
  const r = await db.query(
    `SELECT payload FROM ceo_tower_delay_shapes WHERE ($1::uuid IS NULL OR workspace_id = $1::uuid) ORDER BY generated_at DESC LIMIT 1`,
    [workspaceId],
  );
  return (r.rows[0]?.payload as DelayShapeResult) ?? null;
}
