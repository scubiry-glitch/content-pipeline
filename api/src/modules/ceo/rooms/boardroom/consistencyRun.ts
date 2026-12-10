// Boardroom · 口径一致性审查：拉简报 + L3 决策沿革 + 董事高频关切 + 逾期承诺 → 确定性发现 → 1 次模型审查 → 入库
// 纯计算在 consistency.ts。每次最多 1 次模型调用；输入指纹不变则 0 次。

import { businessMeeting } from '../meetingEvidence.js';
import { planningDay as day } from '../../planning/calendar.js';
import type { CeoEngineDeps } from '../../types.js';
import {
  buildConsistencyAudit,
  consistencyMemberHash,
  parseConsistencyLlm,
  type BriefSummary,
  type ClosedIssueItem,
  type ConsistencyAudit,
  type ConsistencyFacts,
} from './consistency.js';

interface Db { query: (sql: string, params?: any[]) => Promise<{ rows: any[] }> }


function extractTocTitles(toc: unknown): string[] {
  if (!Array.isArray(toc)) return [];
  return toc
    .map((item: any) => String(item?.title ?? item?.section ?? item?.name ?? (typeof item === 'string' ? item : '')).trim())
    .filter(Boolean)
    .slice(0, 12);
}

export async function collectConsistencyFacts(db: Db, workspaceId: string): Promise<ConsistencyFacts> {
  const [briefRes, supRes, recRes, conRes, lateRes, doneRes] = await Promise.all([
    db.query(
      `SELECT id::text, board_session, version, toc, COALESCE(generated_at, updated_at) AS dt
         FROM ceo_briefs
        WHERE workspace_id = $1::uuid
        ORDER BY updated_at DESC LIMIT 2`,
      [workspaceId],
    ),
    db.query(
      `SELECT d.id::text, d.title, d.is_current, COALESCE(d.needs_review, false) AS needs_review,
              m.id::text AS meeting_id, COALESCE(m.title, '') AS meeting_title, m.meeting_date,
              d2.title AS superseded_by_title
         FROM v_decision_lineage d
         JOIN v_mn_meeting m ON m.id::text = d.meeting_id::text
         LEFT JOIN v_decision_lineage d2 ON d2.id = d.superseded_by
        WHERE ${businessMeeting('m')} AND d.workspace_id = $1::uuid AND (d.is_current IS FALSE OR d.superseded_by IS NOT NULL)
          -- 90 天窗：只按 LIMIT 12 取会把多少年前的改口都翻出来当 high（G-B10-2）
          AND m.meeting_date > NOW() - INTERVAL '90 days'
        ORDER BY m.meeting_date DESC LIMIT 12`,
      [workspaceId],
    ),
    db.query(
      `SELECT d.id::text, d.title, d.is_current, COALESCE(d.needs_review, false) AS needs_review,
              m.id::text AS meeting_id, COALESCE(m.title, '') AS meeting_title, m.meeting_date
         FROM v_decision_lineage d
         JOIN v_mn_meeting m ON m.id::text = d.meeting_id::text
        WHERE ${businessMeeting('m')} AND d.workspace_id = $1::uuid AND d.is_current IS TRUE
          AND m.meeting_date > NOW() - INTERVAL '90 days'
        ORDER BY m.meeting_date DESC LIMIT 30`,
      [workspaceId],
    ),
    db.query(
      `SELECT c.id::text, c.topic, c.raised_count, c.raised_at,
              c.source_meeting_id::text AS source_meeting_id,
              COALESCE(sm.title, '') AS source_meeting_title,
              sm.meeting_date AS source_meeting_date,
              d.name AS director_name, COALESCE(d.role, '董事') AS role
         FROM ceo_director_concerns c
         JOIN ceo_directors d ON d.id = c.director_id AND d.workspace_id = c.workspace_id
         LEFT JOIN v_mn_meeting sm ON sm.id::text = c.source_meeting_id::text
        WHERE c.workspace_id = $1::uuid
          AND c.status = 'pending'
          AND c.raised_count >= 2
          AND NOT EXISTS (SELECT 1 FROM experts e WHERE lower(trim(e.name)) = lower(trim(d.name)))
        ORDER BY c.raised_count DESC, c.raised_at DESC LIMIT 15`,
      [workspaceId],
    ),
    db.query(
      `SELECT c.id::text, c.text, COALESCE(c.owner_name, '未指派') AS owner_name,
              COALESCE(c.overdue_days, 0)::int AS overdue_days,
              c.meeting_id::text AS meeting_id, COALESCE(m.title, '') AS meeting_title, m.meeting_date
         FROM v_commitment_ledger c
         LEFT JOIN v_mn_meeting m ON m.id::text = c.meeting_id::text
        -- 只认真正逾期的：at_risk 是「可能延期」，把它算进「已逾期」会让
        -- 每份材料都顶着一条不实的 high（G-B10-3）
        WHERE ${businessMeeting('m')} AND c.workspace_id = $1::uuid AND c.status = 'late'
        ORDER BY c.overdue_days DESC NULLS LAST LIMIT 10`,
      [workspaceId],
    ),
    // 规划台近 14 天办了的事：规则层要拿它压掉已闭环的悬案（G-B10-6）
    db.query(
      `SELECT source_key, title, next_step
         FROM ceo_planning_items
        WHERE workspace_id = $1::uuid
          AND state = 'done'
          AND updated_at > NOW() - INTERVAL '14 days'
        ORDER BY updated_at DESC
        LIMIT 20`,
      [workspaceId],
    ),
  ]);

  const toBrief = (r: any): BriefSummary => ({
    id: r.id,
    boardSession: String(r.board_session ?? 'Board'),
    version: Number(r.version ?? 1),
    date: day(r.dt),
    tocTitles: extractTocTitles(r.toc),
  });

  return {
    latestBrief: briefRes.rows[0] ? toBrief(briefRes.rows[0]) : null,
    previousBrief: briefRes.rows[1] ? toBrief(briefRes.rows[1]) : null,
    supersededDecisions: supRes.rows.map((r) => ({
      id: r.id, title: String(r.title ?? ''), date: day(r.meeting_date),
      meetingId: r.meeting_id, meetingTitle: String(r.meeting_title ?? ''),
      isCurrent: Boolean(r.is_current), needsReview: Boolean(r.needs_review),
      supersededByTitle: r.superseded_by_title ?? null,
    })),
    recentDecisions: recRes.rows.map((r) => ({
      id: r.id, title: String(r.title ?? ''), date: day(r.meeting_date),
      meetingId: r.meeting_id, meetingTitle: String(r.meeting_title ?? ''),
      isCurrent: Boolean(r.is_current), needsReview: Boolean(r.needs_review),
    })),
    repeatedConcerns: conRes.rows.map((r) => ({
      id: r.id, directorName: String(r.director_name), role: String(r.role),
      topic: String(r.topic ?? ''), raisedCount: Number(r.raised_count ?? 1), raisedAt: day(r.raised_at),
      sourceMeetingId: r.source_meeting_id ?? null,
      sourceMeetingTitle: r.source_meeting_title ? String(r.source_meeting_title) : null,
      sourceMeetingDate: r.source_meeting_date ? day(r.source_meeting_date) : null,
    })),
    lateCommitments: lateRes.rows.map((r) => ({
      id: r.id, text: String(r.text ?? ''), ownerName: String(r.owner_name),
      overdueDays: Number(r.overdue_days ?? 0), meetingId: r.meeting_id ?? null,
      meetingTitle: String(r.meeting_title ?? ''), meetingDate: day(r.meeting_date),
    })),
    closedIssues: doneRes.rows.map((r): ClosedIssueItem => ({
      sourceKey: String(r.source_key ?? ''),
      title: String(r.title ?? ''),
      nextStep: r.next_step ? String(r.next_step) : null,
    })).filter((c) => c.sourceKey && c.title),
  };
}

const CONSISTENCY_SYSTEM = `你是一位极其挑剔的董事会秘书与反方质询顾问。
对照下面给你的：上次/最新董事会简报目录、被推翻的历史决策、近期最新决策、董事反复追问仍未结案的关切、以及逾期承诺：
1. 写一句话结论（headline，≤36 字，直指最危险的口径错位）
2. 列出恰好 3 处「上次说的/董事听到的」与「现在真实进展/决策」对不上的地方（mismatches，严格 3 条；每条 topic ≤14 字、saidBefore ≤45 字、realityNow ≤45 字）
3. 预测董事会上最可能被当场追问的那一句话（toughestSentence：director 人名 + quote ≤60 字）
4. 提恰好 3 个 CEO 上会前必须先回答自己的尖锐问题（questions，严格 3 条；只提问，不给建议；严格引用给定事实，不编造）。
只输出紧凑合法 JSON：{"headline":"...","mismatches":[{"topic":"...","saidBefore":"...","realityNow":"..."}],"toughestSentence":{"director":"...","quote":"..."},"questions":[{"q":"...","finding":"repeated_unanswered_concerns|decision_reversal|overdue_commitments_exposure"}]}`;

export interface ConsistencyResult extends ConsistencyAudit {
  headline: string | null;
  mismatches: Array<{ topic: string; saidBefore: string; realityNow: string }>;
  toughestSentence: { director: string; quote: string } | null;
  questions: Array<{ q: string; finding: string }>;
  degraded: boolean;
  generatedAt: string;
  memberHash: string;
}

export async function runConsistencyCheck(
  deps: Pick<CeoEngineDeps, 'db' | 'llm'>,
  args: { workspaceId: string; runId?: string | null; force?: boolean },
): Promise<{ ok: boolean; result: any; error?: string }> {
  const facts = await collectConsistencyFacts(deps.db, args.workspaceId);
  if (facts.repeatedConcerns.length === 0 && facts.recentDecisions.length === 0 && !facts.latestBrief) {
    return { ok: true, result: { skipped: true, reason: 'missing_inputs', message: '缺少简报、决策或董事关切数据' } };
  }

  const memberHash = consistencyMemberHash(facts);
  if (!args.force) {
    const prev = await deps.db.query(
      `SELECT member_hash FROM ceo_boardroom_consistency WHERE workspace_id = $1::uuid ORDER BY generated_at DESC LIMIT 1`,
      [args.workspaceId],
    );
    if (prev.rows[0]?.member_hash === memberHash) {
      return { ok: true, result: { skipped: true, reason: 'member_hash_unchanged', memberHash } };
    }
  }

  const audit = buildConsistencyAudit(facts);
  let headline: string | null = null;
  let mismatches: Array<{ topic: string; saidBefore: string; realityNow: string }> = [];
  let toughestSentence: { director: string; quote: string } | null = null;
  let questions: Array<{ q: string; finding: string }> = [];
  let degraded = false;

  if (deps.llm?.isAvailable()) {
    // 已办结事项现在由 collectConsistencyFacts 一次读进来（规则层也用同一份），
    // 这里只是把它渲染成给模型的提示，不再重复查库
    const resolvedInPlanning: string[] = (facts.closedIssues ?? [])
      .slice(0, 8)
      .map((c) => `${c.title}${c.nextStep ? `（${c.nextStep.slice(0, 60)}）` : ''}`.trim())
      .filter(Boolean);

    try {
      const prompt = JSON.stringify({
        latestBrief: facts.latestBrief,
        previousBrief: facts.previousBrief,
        resolvedInPlanningNote: resolvedInPlanning.length > 0
          ? '以下事项 CEO 已在近 14 天规划台标记收口办结，除非有更新的反证，勿作为未决悬案重复追问'
          : undefined,
        resolvedInPlanning: resolvedInPlanning.length > 0 ? resolvedInPlanning : undefined,
        supersededDecisions: facts.supersededDecisions.slice(0, 6).map((d) => ({ date: d.date, title: d.title, supersededBy: d.supersededByTitle })),
        recentDecisions: facts.recentDecisions.slice(0, 14).map((d) => ({ date: d.date, title: d.title })),
        repeatedConcerns: facts.repeatedConcerns.slice(0, 8).map((c) => ({ director: c.directorName, count: c.raisedCount, topic: c.topic })),
        lateCommitments: facts.lateCommitments.slice(0, 6).map((l) => ({ owner: l.ownerName, overdueDays: l.overdueDays, text: l.text.slice(0, 60) })),
      });
      const r = await deps.llm.invoke({
        system: CONSISTENCY_SYSTEM,
        prompt,
        responseFormat: 'json',
        maxTokens: 2400,
        temperature: 0.4,
        taskTag: 'boardroom-consistency:audit',
      });
      const parsed = parseConsistencyLlm(r.text);
      if (parsed && (parsed.mismatches.length > 0 || parsed.questions.length > 0)) {
        ({ headline, mismatches, toughestSentence, questions } = parsed);
      } else {
        degraded = true;
      }
    } catch {
      degraded = true;
    }
  } else {
    degraded = true;
  }

  const result: ConsistencyResult = {
    ...audit,
    headline,
    mismatches,
    toughestSentence,
    questions,
    degraded,
    generatedAt: new Date().toISOString(),
    memberHash,
  };
  await deps.db.query(
    `INSERT INTO ceo_boardroom_consistency (workspace_id, member_hash, run_id, payload)
     VALUES ($1::uuid, $2, $3::uuid, $4::jsonb)`,
    [args.workspaceId, memberHash, args.runId ?? null, JSON.stringify(result)],
  );
  return {
    ok: true,
    result: {
      mismatches: mismatches.length,
      questions: questions.length,
      findings: audit.findings.length,
      degraded,
    },
  };
}

export async function getLatestConsistency(db: Db, workspaceId: string | null): Promise<ConsistencyResult | null> {
  const r = await db.query(
    `SELECT payload FROM ceo_boardroom_consistency WHERE ($1::uuid IS NULL OR workspace_id = $1::uuid) ORDER BY generated_at DESC LIMIT 1`,
    [workspaceId],
  );
  return (r.rows[0]?.payload as ConsistencyResult) ?? null;
}
