// War Room · 事前验尸：采集近 N 周高分歧决策会议（决策 + 被否方案 + 团队张力 + 异常沉默）→ 确定性发现 → 1 次模型事前验尸 → 入库
// 纯计算在 premortem.ts。每次最多 1 次模型调用；输入指纹不变则 0 次。

import { businessMeeting } from '../meetingEvidence.js';
import { planningDay as day } from '../../planning/calendar.js';
import type { CeoEngineDeps } from '../../types.js';
import {
  buildPremortemAudit,
  parsePremortemLlm,
  premortemMemberHash,
  type PremortemAudit,
  type PremortemCase,
  type PremortemFacts,
} from './premortem.js';

interface Db { query: (sql: string, params?: any[]) => Promise<{ rows: any[] }> }


export async function collectPremortemFacts(
  db: Db,
  workspaceId: string,
  opts: { weeks?: number; now?: Date } = {},
): Promise<PremortemFacts> {
  const weeks = opts.weeks ?? 12;
  const nowIso = (opts.now ?? new Date()).toISOString();

  // 取近 N 周内全部有正式决策的会议及其分歧密度（被否方案 ×2 + 张力 ×2 + 沉默）：
  // 最密集的 4 场进入预演，全部场次作为"本工作区常见水平"的基线（审计 §12 R-2）
  const decisionMeetings = await db.query(
    `SELECT m.id::text AS meeting_id, COALESCE(m.title, '') AS meeting_title, m.meeting_date,
            COUNT(DISTINCT d.id)::int AS dec_cnt,
            (SELECT COUNT(*)::int FROM mn_counterfactuals cf
              WHERE cf.meeting_id::text = m.id::text AND cf.node_status = 'active') AS cf_cnt,
            (SELECT COUNT(*)::int FROM mn_tensions t
              WHERE t.meeting_id::text = m.id::text) AS t_cnt,
            (SELECT COUNT(*)::int FROM mn_silence_signals s
              WHERE s.meeting_id::text = m.id::text) AS s_cnt
       FROM v_mn_meeting m
       JOIN v_decision_lineage d ON d.meeting_id::text = m.id::text AND d.is_current IS TRUE
      WHERE m.workspace_id = $1::uuid AND ${businessMeeting('m')}
        AND m.meeting_date > $2::timestamptz - make_interval(weeks => $3::int)
        AND m.meeting_date <= $2::timestamptz
      GROUP BY m.id, m.title, m.meeting_date
      ORDER BY (
        (SELECT COUNT(*) FROM mn_counterfactuals cf WHERE cf.meeting_id::text = m.id::text AND cf.node_status = 'active') * 2
        + (SELECT COUNT(*) FROM mn_tensions t WHERE t.meeting_id::text = m.id::text) * 2
        + (SELECT COUNT(*) FROM mn_silence_signals s WHERE s.meeting_id::text = m.id::text)
      ) DESC, m.meeting_date DESC`,
    [workspaceId, nowIso, weeks],
  );
  const scored = decisionMeetings.rows.map((row) => ({
    row,
    score: Number(row.cf_cnt ?? 0) * 2 + Number(row.t_cnt ?? 0) * 2 + Number(row.s_cnt ?? 0),
    date: row.meeting_date ? new Date(row.meeting_date).getTime() : 0,
  }));
  scored.sort((a, b) => b.score - a.score || b.date - a.date);
  const topMeetings = scored.slice(0, 4).map((x) => x.row);
  const earliest = Math.min(...scored.map((x) => x.date).filter((t) => t > 0));
  const baseline: PremortemFacts['baseline'] = {
    spanWeeks: Number.isFinite(earliest) ? Math.floor((Date.parse(nowIso) - earliest) / (7 * 86_400_000)) : 0,
    items: scored.map((x) => ({ meetingId: String(x.row.meeting_id), score: x.score })),
  };

  const cases: PremortemCase[] = [];
  for (const row of topMeetings) {
    const mid = String(row.meeting_id);
    const [decRes, cfRes, tRes, sRes] = await Promise.all([
      db.query(
        `SELECT id::text, title, COALESCE(rationale, '') AS rationale, proposer_name,
                COALESCE(needs_review, false) AS needs_review, weakest_assumption_grade
           FROM v_decision_lineage
          WHERE workspace_id = $1::uuid AND meeting_id::text = $2 AND is_current IS TRUE
          ORDER BY needs_review DESC, created_at DESC LIMIT 8`,
        [workspaceId, mid],
      ),
      db.query(
        `SELECT id::text, rejected_path, tracking_note
           FROM mn_counterfactuals
          WHERE workspace_id = $1::uuid AND meeting_id::text = $2 AND node_status = 'active'
          ORDER BY created_at DESC LIMIT 10`,
        [workspaceId, mid],
      ),
      db.query(
        `SELECT id::text, COALESCE(topic, '') AS topic, COALESCE(intensity, 0.5)::float AS intensity, COALESCE(summary, '') AS summary
           FROM mn_tensions
          WHERE workspace_id = $1::uuid AND meeting_id::text = $2
          ORDER BY intensity DESC NULLS LAST LIMIT 8`,
        [workspaceId, mid],
      ),
      db.query(
        `SELECT COALESCE(p.canonical_name, '未知参会人') AS person_name,
                COALESCE(s.anomaly_score, 0)::float AS anomaly_score,
                COALESCE(s.state, 'silent') AS state
           FROM mn_silence_signals s
           LEFT JOIN mn_people p ON p.id = s.person_id
          WHERE s.workspace_id = $1::uuid AND s.meeting_id::text = $2
          ORDER BY s.anomaly_score DESC NULLS LAST LIMIT 8`,
        [workspaceId, mid],
      ),
    ]);
    cases.push({
      meetingId: mid,
      meetingTitle: String(row.meeting_title ?? ''),
      meetingDate: day(row.meeting_date),
      decisions: decRes.rows.map((d) => ({
        id: d.id,
        title: String(d.title ?? ''),
        rationale: String(d.rationale ?? ''),
        proposerName: d.proposer_name ?? null,
        needsReview: Boolean(d.needs_review),
        weakestAssumptionGrade: d.weakest_assumption_grade ?? null,
      })),
      counterfactuals: cfRes.rows.map((cf) => ({
        id: cf.id,
        rejectedPath: String(cf.rejected_path ?? ''),
        trackingNote: cf.tracking_note ?? null,
      })),
      tensions: tRes.rows.map((t) => ({
        id: t.id,
        topic: String(t.topic ?? ''),
        intensity: Number(t.intensity ?? 0.5),
        summary: String(t.summary ?? ''),
      })),
      silences: sRes.rows.map((s) => ({
        personName: String(s.person_name ?? ''),
        anomalyScore: Number(s.anomaly_score ?? 0),
        state: String(s.state ?? ''),
      })),
    });
  }

  return { windowWeeks: weeks, cases, baseline };
}

const PREMORTEM_SYSTEM = `你是一位冷静的战略风险预演官（Gary Klein Premortem 反向推演风格）。
假设下面这些近期重大决策在 6 个月后受挫未达预期。基于真实的会议决策、被否掉的替代方案、团队冲突张力和全程异常沉默者：
1. 写一句话结论（headline，≤36 字，直指最关键的脆弱点）
2. 列出恰好 3 个最可能的失利诱因（failureModes，严格 3 条，不多不少；每条含 title ≤16 字、cause ≤55 字）
3. 挑出 1 条被否掉的方案，说明它为什么可能比拍板方案更对（strongerRejected，≤70 字）
4. 提恰好 3 个尖锐问题（questions，严格 3 条，不多不少），逼 CEO 在风险爆发前正面回应；只提问，不给建议；不得编造未给出的人名或数字。
只输出紧凑合法 JSON：{"headline":"...","failureModes":[{"title":"...","cause":"..."}],"strongerRejected":"...","questions":[{"q":"...","finding":"high_friction_decision|counterfactual_shadow|silent_stakeholders|weak_assumption_warning"}]}`;

export interface PremortemResult extends PremortemAudit {
  headline: string | null;
  failureModes: Array<{ title: string; cause: string; meetingId?: string }>;
  strongerRejected: string | null;
  questions: Array<{ q: string; finding: string }>;
  degraded: boolean;
  generatedAt: string;
  memberHash: string;
}

export async function runPremortem(
  deps: Pick<CeoEngineDeps, 'db' | 'llm'>,
  args: { workspaceId: string; runId?: string | null; force?: boolean; weeks?: number; now?: Date },
): Promise<{ ok: boolean; result: any; error?: string }> {
  const facts = await collectPremortemFacts(deps.db, args.workspaceId, { weeks: args.weeks, now: args.now });
  if (facts.cases.length === 0) return { ok: true, result: { skipped: true, reason: 'missing_inputs', message: '窗口内没有可预演的决策会议' } };

  const memberHash = premortemMemberHash(facts);
  if (!args.force) {
    const prev = await deps.db.query(
      `SELECT member_hash FROM ceo_war_room_premortems WHERE workspace_id = $1::uuid ORDER BY generated_at DESC LIMIT 1`,
      [args.workspaceId],
    );
    if (prev.rows[0]?.member_hash === memberHash) {
      return { ok: true, result: { skipped: true, reason: 'member_hash_unchanged', memberHash } };
    }
  }

  const audit = buildPremortemAudit(facts);
  let headline: string | null = null;
  let failureModes: Array<{ title: string; cause: string; meetingId?: string }> = [];
  let strongerRejected: string | null = null;
  let questions: Array<{ q: string; finding: string }> = [];
  let degraded = false;

  if (deps.llm?.isAvailable()) {
    try {
      const prompt = JSON.stringify({
        cases: facts.cases.slice(0, 3).map((c) => ({
          meetingId: c.meetingId,
          meetingTitle: c.meetingTitle,
          date: c.meetingDate,
          decisions: c.decisions.slice(0, 4).map((d) => ({ title: d.title, needsReview: d.needsReview })),
          rejectedAlternatives: c.counterfactuals.slice(0, 5).map((cf) => cf.rejectedPath),
          tensions: c.tensions.slice(0, 4).map((t) => ({ topic: t.topic, intensity: t.intensity, summary: t.summary.slice(0, 100) })),
          silentPeople: c.silences.map((s) => s.personName),
        })),
      });
      const r = await deps.llm.invoke({
        system: PREMORTEM_SYSTEM,
        prompt,
        responseFormat: 'json',
        maxTokens: 2400,
        temperature: 0.4,
        taskTag: 'war-room-premortem:analyze',
      });
      const parsed = parsePremortemLlm(r.text);
      if (parsed && (parsed.failureModes.length > 0 || parsed.questions.length > 0)) {
        ({ headline, failureModes, strongerRejected, questions } = parsed);
      } else {
        degraded = true;
      }
    } catch {
      degraded = true;
    }
  } else {
    degraded = true;
  }

  const result: PremortemResult = {
    ...audit,
    headline,
    failureModes,
    strongerRejected,
    questions,
    degraded,
    generatedAt: new Date().toISOString(),
    memberHash,
  };
  await deps.db.query(
    `INSERT INTO ceo_war_room_premortems (workspace_id, window_weeks, member_hash, run_id, payload)
     VALUES ($1::uuid, $2, $3, $4::uuid, $5::jsonb)`,
    [args.workspaceId, facts.windowWeeks, memberHash, args.runId ?? null, JSON.stringify(result)],
  );
  return {
    ok: true,
    result: {
      cases: facts.cases.length,
      failureModes: failureModes.length,
      questions: questions.length,
      degraded,
    },
  };
}

export async function getLatestPremortem(db: Db, workspaceId: string | null): Promise<PremortemResult | null> {
  const r = await db.query(
    `SELECT payload FROM ceo_war_room_premortems WHERE ($1::uuid IS NULL OR workspace_id = $1::uuid) ORDER BY generated_at DESC LIMIT 1`,
    [workspaceId],
  );
  return (r.rows[0]?.payload as PremortemResult) ?? null;
}
