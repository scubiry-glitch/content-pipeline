// 专家频道总览（只读）：会议里没想透的事、深度研究与日报、待回看的判断、本区顾问。
// 每个议题按 leadRoles 指派一位主理顾问。所有查询都限定在当前工作区。
import { assignLead, LEAD_ROLES, type Lead } from './leadRoles.js';
import { discussionProfile, matchDiscussion } from './discussionClassifier.js';

type Db = { query: (sql: string, params?: unknown[]) => Promise<{ rows: any[] }> };

export type DeskItem = {
  kind: 'question' | 'tension' | 'assumption' | 'risk' | 'insight' | 'ask';
  title: string;
  detail: string;
  meta: string;
  meeting: string | null;
  decisions?: string[];
  /** 追问：所在会议 id 与各位回答者的回答 */
  meetingId?: string;
  answers?: Array<{ name: string; simulated: boolean; text: string }>;
  lead: Lead | null;
};
export type ResearchTopic = {
  tier: string; title: string; action: string; mechanism: string;
  counterClaim: string; lossIfWrong: string; responsible: string; sides: string[]; lead: Lead | null;
};
export type DeskDiscussion = {
  id: string; topic: string; origin: string; meeting: string | null; meetingId: string | null;
  lead: string | null; state: string; synthesis: string | null; names: string[]; date: string | null;
};
export type Counterfactual = { rejectedPath: string; check: string; due: string | null; meeting: string | null };
export type RosterExpert = {
  id: string; name: string; initials: string; title: string; domain: string; level: string;
  quote: string; blind: string; dims: string[];
};

const str = (v: unknown) => (typeof v === 'string' ? v.trim() : '');
const clip = (v: unknown, n: number) => { const s = str(v); return s.length > n ? s.slice(0, n - 1) + '…' : s; };
// 分析稿里偶见内部编号前缀，如「见 analysis.tension T2：」
export const clean = (v: unknown) => str(v).replace(/^见\s*analysis\.[\w.]+\s*T?\d*\s*[:：]\s*/i, '');
const norm = (s: string) => s.replace(/[\s「」『』"'“”‘’()（）【】、，。:：;；·]/g, '');
const grams = (s: string) => { const t = norm(s); const g = new Set<string>(); for (let i = 0; i < t.length - 1; i++) g.add(t.slice(i, i + 2)); return g; };
const similar = (a: Set<string>, b: Set<string>) => { let n = 0; for (const x of a) if (b.has(x)) n++; return n / Math.max(1, a.size + b.size - n); };
/** 按全文字符二元组相似度去重：标题不同、内容相同的条目只留第一条。 */
export function dedupe<T>(rows: T[], key: (r: T) => string, threshold = 0.45) {
  const kept: Array<Set<string>> = [];
  return rows.filter(r => {
    const g = grams(key(r));
    if (!g.size || kept.some(k => similar(k, g) >= threshold)) return false;
    kept.push(g); return true;
  });
}
const day = (v: unknown) => (v instanceof Date ? v.toISOString() : str(v)).slice(0, 10) || null;
const dims = (v: unknown) => (Array.isArray(v) ? v : [])
  .map(x => (typeof x === 'string' ? x : x && typeof x === 'object'
    ? str((x as { name?: unknown; label?: unknown }).name ?? (x as { label?: unknown }).label) : ''))
  .filter(x => x && x !== '[object Object]').slice(0, 4);

export async function readDesk(db: Db, ws: string) {
  const profiles = (await db.query(
    `SELECT expert_id, name, domain, display_metadata, display_metadata dm, persona, method, signature_phrases
       FROM expert_profiles WHERE is_active AND workspace_id = $1 ORDER BY expert_id`, [ws],
  )).rows;
  const roster: RosterExpert[] = profiles.map(r => ({
    id: r.expert_id, name: r.name,
    initials: str(r.dm?.pack?.initials) || str(r.name).slice(0, 1),
    title: str(r.dm?.profile?.title) !== r.name ? str(r.dm?.profile?.title) : '',
    domain: str(Array.isArray(r.domain) ? r.domain[0] : ''),
    level: str(r.dm?.level),
    quote: str(Array.isArray(r.signature_phrases) ? r.signature_phrases[0] : ''),
    blind: str(Array.isArray(r.persona?.bias) ? r.persona.bias[0] : ''),
    dims: dims(r.dm?.reviewDimensions),
  }));
  const ids = roster.map(r => r.id);
  // 配了分工关键词的工作区按分工指派；其余退回原有匹配，分数过低不指派。
  const pool = ids.some(id => LEAD_ROLES[id]) ? null : profiles.map(discussionProfile);
  const lead = (text: string, prefer?: { id: string; reason: string }): Lead | null => {
    if (!pool) return assignLead(text, ids, prefer);
    const top = matchDiscussion(pool, text, { topK: 1 })[0];
    return top && top.score >= 0.1 ? { id: top.id, reason: top.reason } : null;
  };

  // 同一事务连接上逐条执行（pg 不支持同一连接并发查询）。
  const results = [];
  for (const [sql, params] of [
    [`SELECT q.text, q.times_raised, q.status, a.title meeting, q.last_raised_meeting_id::text meeting_id
        FROM mn_open_questions q LEFT JOIN assets a ON a.id::text = q.last_raised_meeting_id::text
       WHERE q.workspace_id = $1 AND q.node_status = 'active' AND q.status IN ('open','chronic','assigned')
       ORDER BY (q.status = 'chronic') DESC, q.times_raised DESC, q.updated_at DESC LIMIT 12`, [ws]],
    [`SELECT t.topic, t.summary, t.intensity::float intensity, a.title meeting, a.id::text meeting_id
        FROM mn_tensions t LEFT JOIN assets a ON a.id::text = t.meeting_id::text
       WHERE t.workspace_id = $1 ORDER BY t.intensity DESC NULLS LAST, t.computed_at DESC LIMIT 12`, [ws]],
    [`SELECT x.text, x.evidence_grade, a.title meeting, a.id::text meeting_id,
             (SELECT array_agg(d.title::text) FROM mn_decisions d WHERE d.id = ANY(x.underpins_decision_ids) AND d.node_status = 'active') decisions
        FROM mn_assumptions x LEFT JOIN assets a ON a.id::text = x.meeting_id::text
       WHERE x.workspace_id = $1 AND x.node_status = 'active' AND x.verification_state = 'unverified'
         AND COALESCE(array_length(x.underpins_decision_ids, 1), 0) > 0
       ORDER BY array_length(x.underpins_decision_ids, 1) DESC, x.updated_at DESC LIMIT 12`, [ws]],
    [`SELECT text, severity, action_taken FROM mn_risks
       WHERE workspace_id = $1 AND node_status = 'active'
       ORDER BY heat_score DESC NULLS LAST, updated_at DESC LIMIT 8`, [ws]],
    [`SELECT c.rejected_path, c.tracking_note, c.next_validity_check_at due, a.title meeting
        FROM mn_counterfactuals c LEFT JOIN assets a ON a.id::text = c.meeting_id::text
       WHERE c.workspace_id = $1 AND c.node_status = 'active' AND c.next_validity_check_at < NOW()
         AND COALESCE(c.current_validity, 'unclear') = 'unclear'
       ORDER BY c.next_validity_check_at LIMIT 6`, [ws]],
    [`SELECT
        (SELECT count(*)::int FROM mn_open_questions WHERE workspace_id = $1 AND node_status = 'active' AND status IN ('open','chronic','assigned')) open_questions,
        (SELECT count(*)::int FROM mn_counterfactuals WHERE workspace_id = $1 AND node_status = 'active' AND next_validity_check_at < NOW() AND COALESCE(current_validity,'unclear') = 'unclear') overdue_paths,
        (SELECT count(*)::int FROM mn_assumptions WHERE workspace_id = $1 AND node_status = 'active' AND verification_state = 'unverified' AND COALESCE(array_length(underpins_decision_ids,1),0) > 0) key_assumptions`, [ws]],
    [`SELECT DISTINCT ON (r.kind) r.kind, r.issue_date, r.result, p.config->>'owner' owner
        FROM research_runs r LEFT JOIN research_products p ON p.workspace_id = r.workspace_id AND p.product = r.product
       WHERE r.workspace_id = $1 AND r.state = 'ready' AND r.kind IN ('topics','daily')
       ORDER BY r.kind, r.issue_date DESC`, [ws]],
    [`SELECT k.meeting_id::text meeting_id, k.question, k.focus_title, k.respondent_kind, k.respondent_ref, k.respondent_name,
             k.simulated, k.answer, a.title meeting
        FROM mn_asks k LEFT JOIN assets a ON a.id::text = k.meeting_id::text
       WHERE k.workspace_id = $1 AND k.discussion_id IS NULL ORDER BY k.created_at DESC LIMIT 30`, [ws]],
    [`SELECT d.id::text id, d.topic, d.source_kind, d.source_origin, d.meeting_id::text meeting_id, a.title meeting,
             d.lead_expert_id, d.state, d.synthesis, d.created_at,
             (SELECT array_agg(DISTINCT k.respondent_name) FROM mn_asks k WHERE k.discussion_id = d.id) names
        FROM mn_discussions d LEFT JOIN assets a ON a.id::text = d.meeting_id::text
       WHERE d.workspace_id = $1 AND d.state <> 'running' ORDER BY d.created_at DESC LIMIT 8`, [ws]],
  ] as const) results.push(await db.query(sql, [...params]));
  const [questions, tensions, assumptions, risks, counterfactuals, backlog, runs, askRows, discussionRows] = results;

  const meeting: DeskItem[] = [
    ...questions.rows.slice(0, 3).map(q => ({
      kind: 'question' as const, title: clean(q.text), meeting: q.meeting ?? null, meetingId: q.meeting_id ?? undefined,
      detail: `已在会上提起 ${q.times_raised} 次，${q.status === 'chronic' ? '长期悬而未决' : q.status === 'assigned' ? '已指派' : '未决'}`,
      meta: '', lead: lead(clean(q.text)),
    })),
    ...dedupe(tensions.rows, r => clean(r.topic) + clean(r.summary)).slice(0, 3).map(t => ({
      kind: 'tension' as const, title: clean(t.topic), detail: clean(t.summary), meeting: t.meeting ?? null, meetingId: t.meeting_id ?? undefined,
      meta: t.intensity != null ? '强度 ' + Number(t.intensity).toFixed(2) : '', lead: lead(clean(t.topic) + clean(t.summary)),
    })),
    ...dedupe(assumptions.rows, r => clean(r.text), 0.3).slice(0, 2).map(a => ({
      kind: 'assumption' as const, title: clean(a.text), meeting: a.meeting ?? null, meetingId: a.meeting_id ?? undefined,
      detail: `未验证，证据等级 ${str(a.evidence_grade) || '未标'}`, meta: '',
      decisions: (a.decisions ?? []).map((d: string) => clip(d, 60)).slice(0, 3),
      lead: lead(clean(a.text) + (a.decisions ?? []).join(' ')),
    })),
    ...risks.rows.slice(0, 2).map(r => ({
      kind: 'risk' as const, title: clean(r.text), meeting: null, meta: '',
      detail: `严重度 ${str(r.severity) || '未标'}，${r.action_taken === true ? '已有应对' : '尚无应对'}`,
      lead: lead(clean(r.text) + ' 风险'),
    })),
  ];

  // 会议「问」：同一场会的同一个问题归为一条，回答者按提问顺序排列。
  const asked = new Map<string, typeof askRows.rows>();
  for (const r of askRows.rows) {
    const key = r.meeting_id + '\u0000' + str(r.question);
    asked.set(key, [r, ...(asked.get(key) ?? [])]);
  }
  const asks: DeskItem[] = [...asked.values()].slice(0, 6).map(rs => {
    const q = str(rs[0].question);
    const expert = rs.find(r => r.respondent_kind === 'expert' && ids.includes(r.respondent_ref));
    return {
      kind: 'ask', title: q, meeting: rs[0].meeting ?? null, meetingId: rs[0].meeting_id,
      detail: clip(rs[0].answer, 120),
      meta: rs[0].focus_title ? `围绕「${clip(rs[0].focus_title, 24)}」` : '',
      answers: rs.map(r => ({ name: str(r.respondent_name), simulated: r.simulated === true, text: clip(r.answer, 600) })),
      lead: expert ? { id: expert.respondent_ref, reason: '回答过此问' } : lead(q),
    };
  });

  const runOf = (kind: string) => runs.rows.find(r => r.kind === kind);
  const ownerPrefer = (owner: unknown) => {
    const hit = roster.find(r => r.name === str(owner));
    return hit ? { id: hit.id, reason: '日报负责人' } : undefined;
  };
  const dailyRun = runOf('daily');
  const daily = dailyRun ? {
    date: str(dailyRun.result?.date) || day(dailyRun.issue_date),
    insights: (Array.isArray(dailyRun.result?.insights) ? dailyRun.result.insights : [])
      .map((i: any) => str(i?.text)).filter(Boolean).slice(0, 6)
      .map((text: string): DeskItem => ({ kind: 'insight', title: clip(text, 60), detail: text, meta: '', meeting: null,
        lead: lead(text, ownerPrefer(dailyRun.owner)) })),
    gaps: (Array.isArray(dailyRun.result?.gaps) ? dailyRun.result.gaps : []).map(str).filter(Boolean).slice(0, 6),
  } : null;
  const topicsRun = runOf('topics');
  const research = topicsRun ? {
    date: day(topicsRun.issue_date),
    candidates: Number(topicsRun.result?.funnel?.candidates) || null,
    selected: Number(topicsRun.result?.funnel?.selected) || null,
    gaps: (Array.isArray(topicsRun.result?.candidateGaps) ? topicsRun.result.candidateGaps : []).map(str).filter(Boolean),
    topics: (Array.isArray(topicsRun.result?.topics) ? topicsRun.result.topics : []).map((t: any): ResearchTopic => ({
      tier: str(t?.tier), title: str(t?.title), action: str(t?.action), mechanism: str(t?.mechanism),
      counterClaim: str(t?.counterClaim), lossIfWrong: str(t?.lossIfWrong), responsible: str(t?.responsible),
      sides: (Array.isArray(t?.concern?.sides) ? t.concern.sides : []).map(str).filter(Boolean).slice(0, 2),
      lead: lead(str(t?.title) + str(t?.action)),
    })).filter((t: ResearchTopic) => t.title),
  } : null;

  return {
    backlog: backlog.rows[0] as { open_questions: number; overdue_paths: number; key_assumptions: number },
    meeting, asks, daily, research, roster,
    discussions: discussionRows.rows.map((d): DeskDiscussion => ({
      id: d.id, topic: str(d.topic), origin: d.source_kind === 'meeting' ? '会议' : str(d.source_origin) || '材料',
      meeting: d.meeting ?? null, meetingId: d.meeting_id ?? null, lead: d.lead_expert_id ?? null, state: str(d.state),
      synthesis: d.synthesis ?? null, names: (d.names ?? []).filter(Boolean), date: day(d.created_at),
    })),
    review: {
      paths: counterfactuals.rows.map((c): Counterfactual => ({
        rejectedPath: clean(c.rejected_path), check: clean(c.tracking_note).replace(/^检验\s*[:：]\s*/, ''), due: day(c.due), meeting: c.meeting ?? null,
      })),
      assumptions: meeting.filter(m => m.kind === 'assumption'),
    },
  };
}
