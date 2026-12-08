// Balcony · 三个问题：采集个人发言/沉默、反复重提问题与自我承诺 → 确定性观察 → 1 次苏格拉底式提问 → 入库
// 纯计算在 threeQuestions.ts。每次最多 1 次模型调用；输入指纹不变则 0 次。

import type { CeoEngineDeps } from '../../types.js';
import {
  buildThreeQuestionsAudit,
  dedupeReRaisedQuestions,
  parseThreeQuestionsLlm,
  threeQuestionsMemberHash,
  type ThreeQuestionsAudit,
  type ThreeQuestionsFacts,
  type SocraticQuestion,
} from './threeQuestions.js';

interface Db { query: (sql: string, params?: any[]) => Promise<{ rows: any[] }> }

const day = (v: unknown) => (v ? new Date(v as string).toISOString().slice(0, 10) : '');

export async function collectThreeQuestionsFacts(
  db: Db,
  workspaceId: string,
  opts: { days?: number; now?: Date } = {},
): Promise<ThreeQuestionsFacts> {
  const days = opts.days ?? 30;
  const nowIso = (opts.now ?? new Date()).toISOString();

  // 1. 识别本工作区核心发言人（近 60 天发言场次最多的具名人物，过滤说话人占位）
  const whoRes = await db.query(
    `SELECT p.id::text AS person_id, p.canonical_name AS name, COUNT(DISTINCT sq.meeting_id)::int AS n
       FROM mn_speech_quality sq
       JOIN mn_people p ON p.id = sq.person_id
       JOIN v_mn_meeting m ON m.id::text = sq.meeting_id::text
      WHERE sq.workspace_id = $1::uuid
        AND m.meeting_date > $2::timestamptz - INTERVAL '60 days'
        AND p.canonical_name !~ '^(说话人|Speaker|未知)'
      GROUP BY p.id, p.canonical_name
      ORDER BY n DESC LIMIT 1`,
    [workspaceId, nowIso],
  );
  const ownerId: string | null = whoRes.rows[0]?.person_id ?? null;
  const ownerName: string = whoRes.rows[0]?.name ?? '你';

  const [speechRes, silenceRes, qRes, selfRes] = await Promise.all([
    ownerId
      ? db.query(
          `SELECT sq.quality_score, sq.entropy_pct, sq.sample_quotes,
                  m.id::text AS meeting_id, COALESCE(m.title, '') AS meeting_title, m.meeting_date
             FROM mn_speech_quality sq
             JOIN v_mn_meeting m ON m.id::text = sq.meeting_id::text
            WHERE sq.workspace_id = $1::uuid AND sq.person_id = $2::uuid
              AND m.meeting_date > $3::timestamptz - make_interval(days => $4::int)
            ORDER BY m.meeting_date DESC LIMIT 30`,
          [workspaceId, ownerId, nowIso, days],
        )
      : Promise.resolve({ rows: [] as any[] }),
    ownerId
      ? db.query(
          `SELECT m.id::text AS meeting_id, COALESCE(m.title, '') AS meeting_title, m.meeting_date,
                  COALESCE(s.anomaly_score, 0)::float AS anomaly_score
             FROM mn_silence_signals s
             JOIN v_mn_meeting m ON m.id::text = s.meeting_id::text
            WHERE s.workspace_id = $1::uuid AND s.person_id = $2::uuid
              AND m.meeting_date > $3::timestamptz - make_interval(days => $4::int)
            ORDER BY s.anomaly_score DESC NULLS LAST, m.meeting_date DESC LIMIT 10`,
          [workspaceId, ownerId, nowIso, days],
        )
      : Promise.resolve({ rows: [] as any[] }),
    db.query(
      `SELECT q.id::text, q.text, COALESCE(q.times_raised, 1)::int AS times_raised, q.status,
              q.last_meeting::text AS meeting_id, COALESCE(m.title, '') AS meeting_title, m.meeting_date
         FROM v_question_ledger q
         LEFT JOIN v_mn_meeting m ON m.id::text = q.last_meeting::text
        WHERE q.workspace_id = $1::uuid AND q.status <> 'resolved' AND COALESCE(q.times_raised, 1) >= 2
        ORDER BY q.times_raised DESC, q.updated_at DESC LIMIT 25`,
      [workspaceId],
    ),
    db.query(
      `SELECT c.text, COALESCE(c.status, c.state, 'in_progress') AS status, c.due_at,
              COALESCE(c.overdue_days, 0)::int AS overdue_days,
              c.meeting_id::text AS meeting_id, COALESCE(m.title, '') AS meeting_title, m.meeting_date
         FROM v_commitment_ledger c
         LEFT JOIN v_mn_meeting m ON m.id::text = c.meeting_id::text
        WHERE c.workspace_id = $1::uuid
          AND ($2::uuid IS NULL OR c.person_id = $2::uuid OR c.owner_name = $3)
        ORDER BY c.overdue_days DESC NULLS LAST, c.created_at DESC LIMIT 600`,
      [workspaceId, ownerId, ownerName],
    ),
  ]);

  const qualities = speechRes.rows.map((r) => Number(r.quality_score)).filter((v) => !Number.isNaN(v) && v > 0);
  const entropies = speechRes.rows.map((r) => Number(r.entropy_pct)).filter((v) => !Number.isNaN(v) && v > 0);
  const samples: Array<{ quote: string; meetingId: string; meetingTitle: string; date: string }> = [];
  for (const r of speechRes.rows) {
    const arr = Array.isArray(r.sample_quotes) ? r.sample_quotes : [];
    const q = arr.find((x: any) => typeof x === 'string' ? x.trim() : typeof x?.text === 'string' && x.text.trim());
    if (q) {
      samples.push({
        quote: String(typeof q === 'string' ? q : q.text).trim().slice(0, 90),
        meetingId: r.meeting_id,
        meetingTitle: String(r.meeting_title ?? ''),
        date: day(r.meeting_date),
      });
    }
    if (samples.length >= 6) break;
  }

  const allSelf = selfRes.rows;
  const doneSelf = allSelf.filter((r) => r.status === 'done' || r.status === 'completed');
  const openSelf = allSelf.filter((r) => r.status !== 'done' && r.status !== 'completed');
  const lateSelf = openSelf.filter((r) => r.status === 'late' || r.status === 'at_risk' || Number(r.overdue_days ?? 0) > 0);
  const noDueSelf = openSelf.filter((r) => !r.due_at);

  return {
    windowDays: days,
    ownerName,
    speech: {
      meetingsSpoken: speechRes.rows.length,
      avgQuality: qualities.length ? Number((qualities.reduce((a, b) => a + b, 0) / qualities.length).toFixed(2)) : null,
      avgEntropy: entropies.length ? Number((entropies.reduce((a, b) => a + b, 0) / entropies.length).toFixed(2)) : null,
      samples,
    },
    silences: silenceRes.rows.map((r) => ({
      meetingId: r.meeting_id,
      meetingTitle: String(r.meeting_title ?? ''),
      date: day(r.meeting_date),
      anomalyScore: Number(r.anomaly_score ?? 0),
    })),
    reRaisedQuestions: qRes.rows.map((r) => ({
      id: r.id,
      text: String(r.text ?? ''),
      timesRaised: Number(r.times_raised ?? 1),
      status: String(r.status ?? 'open'),
      meetingId: r.meeting_id ?? null,
      meetingTitle: String(r.meeting_title ?? ''),
      date: day(r.meeting_date),
    })),
    selfCommitments: {
      open: openSelf.length,
      late: lateSelf.length,
      noDue: noDueSelf.length,
      done: doneSelf.length,
      samples: lateSelf.slice(0, 6).map((r) => ({
        text: String(r.text ?? ''),
        overdueDays: Number(r.overdue_days ?? 0),
        meetingId: r.meeting_id ?? null,
        meetingTitle: String(r.meeting_title ?? ''),
        date: day(r.meeting_date),
      })),
    },
  };
}

const SOCRATIC_SYSTEM = `你是 CEO 夜深人静时的苏格拉底式反思镜子。
基于下面给你的真实个人痕迹（发言样本、异常沉默的会议、反复重提却悬而未决的问题、个人名下的在途/逾期承诺）：
1. 写一句轻而准的开场洞察（headline，≤34 字）
2. 只提出恰好 3 个苏格拉底式问题（questions，严格 3 条，不多不少）：
   - label：简短维度标签（如「反复重提」「沉默的时刻」「背在身上的承诺」）
   - question：一个直击本质的问题（≤65 字），只问不答，绝不给建议或鸡汤
   - anchor：引用的具体事实/数字/会议名/重提次数（≤60 字，严禁编造）
   - meetingId：如有对应会议 ID 则填入，无则省略
只输出紧凑合法 JSON：{"headline":"...","questions":[{"label":"...","question":"...","anchor":"...","meetingId":"..."}]}`;

export interface ThreeQuestionsResult extends ThreeQuestionsAudit {
  headline: string | null;
  questions: SocraticQuestion[];
  degraded: boolean;
  generatedAt: string;
  memberHash: string;
}

export async function runThreeQuestions(
  deps: Pick<CeoEngineDeps, 'db' | 'llm'>,
  args: { workspaceId: string; runId?: string | null; force?: boolean; days?: number; now?: Date },
): Promise<{ ok: boolean; result: any; error?: string }> {
  const facts = await collectThreeQuestionsFacts(deps.db, args.workspaceId, { days: args.days, now: args.now });
  const dedupedQ = dedupeReRaisedQuestions(facts.reRaisedQuestions);
  if (dedupedQ.length === 0 && facts.speech.meetingsSpoken === 0 && facts.selfCommitments.open === 0) {
    return { ok: false, result: null, error: '[balcony-three-questions] 缺少个人发言、重提问题或承诺数据' };
  }

  const memberHash = threeQuestionsMemberHash(facts);
  if (!args.force) {
    const prev = await deps.db.query(
      `SELECT member_hash FROM ceo_balcony_three_questions WHERE workspace_id = $1::uuid ORDER BY generated_at DESC LIMIT 1`,
      [args.workspaceId],
    );
    if (prev.rows[0]?.member_hash === memberHash) {
      return { ok: true, result: { skipped: true, reason: 'member_hash_unchanged', memberHash } };
    }
  }

  const audit = buildThreeQuestionsAudit(facts);
  let headline: string | null = null;
  let questions: SocraticQuestion[] = [];
  let degraded = false;

  if (deps.llm?.isAvailable()) {
    try {
      const prompt = JSON.stringify({
        ownerName: facts.ownerName,
        windowDays: facts.windowDays,
        speech: { meetingsSpoken: facts.speech.meetingsSpoken, samples: facts.speech.samples.slice(0, 4) },
        silences: facts.silences.slice(0, 5),
        reRaisedQuestions: dedupedQ.slice(0, 8),
        selfCommitments: {
          open: facts.selfCommitments.open,
          late: facts.selfCommitments.late,
          noDue: facts.selfCommitments.noDue,
          done: facts.selfCommitments.done,
          samples: facts.selfCommitments.samples.slice(0, 4),
        },
      });
      const r = await deps.llm.invoke({
        system: SOCRATIC_SYSTEM,
        prompt,
        responseFormat: 'json',
        maxTokens: 1800,
        temperature: 0.55,
        taskTag: 'balcony-three-questions:reflect',
      });
      const parsed = parseThreeQuestionsLlm(r.text);
      if (parsed && parsed.questions.length > 0) {
        ({ headline, questions } = parsed);
      } else {
        degraded = true;
      }
    } catch {
      degraded = true;
    }
  } else {
    degraded = true;
  }

  const result: ThreeQuestionsResult = {
    ...audit,
    headline,
    questions,
    degraded,
    generatedAt: new Date().toISOString(),
    memberHash,
  };
  await deps.db.query(
    `INSERT INTO ceo_balcony_three_questions (workspace_id, window_days, member_hash, run_id, payload)
     VALUES ($1::uuid, $2, $3, $4::uuid, $5::jsonb)`,
    [args.workspaceId, facts.windowDays, memberHash, args.runId ?? null, JSON.stringify(result)],
  );
  return {
    ok: true,
    result: {
      owner: facts.ownerName,
      questions: questions.length,
      observations: audit.observations.length,
      degraded,
    },
  };
}

export async function getLatestThreeQuestions(db: Db, workspaceId: string | null): Promise<ThreeQuestionsResult | null> {
  const r = await db.query(
    `SELECT payload FROM ceo_balcony_three_questions WHERE ($1::uuid IS NULL OR workspace_id = $1::uuid) ORDER BY generated_at DESC LIMIT 1`,
    [workspaceId],
  );
  return (r.rows[0]?.payload as ThreeQuestionsResult) ?? null;
}
