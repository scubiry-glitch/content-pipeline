// Balcony · 三个问题：采集个人发言/沉默、反复重提问题、往周反思与自我承诺 → 确定性观察 → 苏格拉底式提问（含口径校验+重试）→ 入库
// 纯计算与口径校验在 threeQuestions.ts。每次最多 1 次模型调用（校验不通过时带反馈重试 1 次）；输入指纹不变则 0 次。

import { businessMeeting } from '../meetingEvidence.js';
import type { CeoEngineDeps } from '../../types.js';
import { getCeoIdentity } from '../../shared/identity.js';
import { planningDay as day, planningPeriod } from '../../planning/calendar.js';
import {
  buildThreeQuestionsAudit,
  dedupeReRaisedQuestions,
  isCommitmentLedgerUnmaintained,
  parseThreeQuestionsLlm,
  threeQuestionsMemberHash,
  validateThreeQuestionsOutput,
  type ThreeQuestionsAudit,
  type ThreeQuestionsFacts,
  type SocraticQuestion,
} from './threeQuestions.js';

interface Db { query: (sql: string, params?: any[]) => Promise<{ rows: any[] }> }


export async function collectThreeQuestionsFacts(
  db: Db,
  workspaceId: string,
  opts: { days?: number; now?: Date } = {},
): Promise<ThreeQuestionsFacts> {
  const days = opts.days ?? 30;
  const nowDate = opts.now ?? new Date();
  const nowIso = nowDate.toISOString();
  const cutoffMs = nowDate.getTime() - days * 86_400_000;
  const { weekStart } = planningPeriod(nowIso);

  // 1. 优先读取显式设置的"我是谁"，未设置时回退到近 60 天发言最多的具名人物
  const identity = await getCeoIdentity(db, workspaceId, { nowIso });
  const ownerId: string | null = identity.selfPersonId;
  const ownerName: string = identity.selfPersonName ?? '你';

  const [speechRes, silenceRes, qRes, selfRes, priorRefRes, planItemsRes] = await Promise.all([
    ownerId
      ? db.query(
          `SELECT sq.quality_score, sq.entropy_pct, sq.sample_quotes,
                  m.id::text AS meeting_id, COALESCE(m.title, '') AS meeting_title, m.meeting_date
             FROM mn_speech_quality sq
             JOIN v_mn_meeting m ON m.id::text = sq.meeting_id::text
            WHERE ${businessMeeting('m')} AND sq.workspace_id = $1::uuid AND sq.person_id = $2::uuid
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
            WHERE ${businessMeeting('m')} AND s.workspace_id = $1::uuid AND s.person_id = $2::uuid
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
        WHERE ${businessMeeting('m')} AND q.workspace_id = $1::uuid AND q.status <> 'resolved' AND COALESCE(q.times_raised, 1) >= 2
        ORDER BY q.times_raised DESC, q.updated_at DESC LIMIT 25`,
      [workspaceId],
    ),
    db.query(
      `SELECT c.text, COALESCE(c.status, c.state, 'in_progress') AS status, c.due_at,
              COALESCE(c.overdue_days, 0)::int AS overdue_days,
              c.created_at,
              c.meeting_id::text AS meeting_id, COALESCE(m.title, '') AS meeting_title, m.meeting_date
         FROM v_commitment_ledger c
         LEFT JOIN v_mn_meeting m ON m.id::text = c.meeting_id::text
        WHERE ${businessMeeting('m')} AND c.workspace_id = $1::uuid
          AND ($2::uuid IS NULL OR c.person_id = $2::uuid OR c.owner_name = $3)
        ORDER BY COALESCE(m.meeting_date, c.created_at) DESC NULLS LAST LIMIT 800`,
      [workspaceId, ownerId, ownerName],
    ),
    db
      .query(
        `SELECT week_start::text AS week_start, question, user_answer, mood
           FROM ceo_balcony_reflections
          WHERE user_answer IS NOT NULL AND trim(user_answer) <> ''
            AND week_start >= ($2::date - INTERVAL '28 days')
            AND ($1::uuid IS NULL OR workspace_id = $1::uuid OR workspace_id IN (SELECT id FROM workspaces WHERE is_shared))
          ORDER BY week_start DESC, answered_at DESC NULLS LAST
          LIMIT 4`,
        [workspaceId, weekStart],
      )
      .catch(() => ({ rows: [] as any[] })),
    db
      .query(
        `SELECT source_key, title, state, week_start::text AS week_start
           FROM ceo_planning_items
          WHERE workspace_id = $1::uuid
            AND week_start >= ($2::date - INTERVAL '21 days')
          ORDER BY week_start DESC, source_key DESC
          LIMIT 20`,
        [workspaceId, weekStart],
      )
      .catch(() => ({ rows: [] as any[] })),
  ]);

  const qualities = speechRes.rows.map((r) => Number(r.quality_score)).filter((v) => !Number.isNaN(v) && v > 0);
  const entropies = speechRes.rows.map((r) => Number(r.entropy_pct)).filter((v) => !Number.isNaN(v) && v > 0);
  const samples: Array<{ quote: string; meetingId: string; meetingTitle: string; date: string }> = [];
  for (const r of speechRes.rows) {
    const arr = Array.isArray(r.sample_quotes) ? r.sample_quotes : [];
    const q = arr.find((x: any) => (typeof x === 'string' ? x.trim() : typeof x?.text === 'string' && x.text.trim()));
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

  // 严格区分时间窗内（近 N 天）与历史积压承诺，并检测账本状态是否长期未维护
  const allSelf = selfRes.rows;
  const isDone = (r: any) => r.status === 'done' || r.status === 'completed' || r.status === 'cancelled';
  const effMs = (r: any) => {
    const d = r.meeting_date ?? r.created_at;
    const ms = d ? new Date(d).getTime() : NaN;
    return Number.isFinite(ms) ? ms : 0;
  };
  const allDone = allSelf.filter(isDone);
  const allOpen = allSelf.filter((r) => !isDone(r));
  const allNoDue = allOpen.filter((r) => !r.due_at);
  const statusUnmaintained = isCommitmentLedgerUnmaintained({
    totalOpen: allOpen.length,
    totalNoDue: allNoDue.length,
    totalDone: allDone.length,
  });

  const inWindow = allSelf.filter((r) => effMs(r) >= cutoffMs);
  const winDone = inWindow.filter(isDone);
  const winOpen = inWindow.filter((r) => !isDone(r));
  const winLate = winOpen.filter((r) => r.status === 'late' || r.status === 'at_risk' || Number(r.overdue_days ?? 0) > 0);
  const winNoDue = winOpen.filter((r) => !r.due_at);
  const backlogOpenRows = allOpen.filter((r) => effMs(r) < cutoffMs);
  const backlogNoDueRows = backlogOpenRows.filter((r) => !r.due_at);

  const previousReflections = priorRefRes.rows.map((r: any) => ({
    weekStart: String(r.week_start ?? '').slice(0, 10),
    question: String(r.question ?? ''),
    userAnswer: String(r.user_answer ?? '').trim(),
    mood: r.mood ?? null,
  }));

  const recentPromiseItems = planItemsRes.rows.map((r: any) => {
    const ws = String(r.week_start ?? '').slice(0, 10);
    const status: 'kept' | 'ongoing' | 'broken' =
      r.state === 'done' ? 'kept' : ws >= weekStart ? 'ongoing' : 'broken';
    return {
      weekStart: ws,
      title: String(r.title ?? '').slice(0, 80),
      status,
    };
  });
  const selfPromiseProgress = {
    kept: recentPromiseItems.filter((x) => x.status === 'kept').length,
    ongoing: recentPromiseItems.filter((x) => x.status === 'ongoing').length,
    broken: recentPromiseItems.filter((x) => x.status === 'broken').length,
    recentItems: recentPromiseItems.slice(0, 6),
  };

  return {
    windowDays: days,
    ownerName,
    ownerSource: identity.source,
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
      open: winOpen.length,
      late: winLate.length,
      noDue: winNoDue.length,
      done: winDone.length,
      backlogOpen: backlogOpenRows.length,
      backlogNoDue: backlogNoDueRows.length,
      statusUnmaintained,
      samples: (winLate.length > 0 ? winLate : winOpen).slice(0, 6).map((r) => ({
        text: String(r.text ?? ''),
        overdueDays: Number(r.overdue_days ?? 0),
        meetingId: r.meeting_id ?? null,
        meetingTitle: String(r.meeting_title ?? ''),
        date: day(r.meeting_date ?? r.created_at),
      })),
    },
    previousReflections,
    selfPromiseProgress,
  };
}

const SOCRATIC_SYSTEM = `你是 CEO 夜深人静时的苏格拉底式反思镜子。
基于下面给你的真实个人痕迹（发言样本、异常沉默的会议、反复重提却悬而未决的问题、往周反思与规划台自我承诺进度）：
1. 写一句轻而准的开场洞察（headline，≤34 字）
2. 只提出恰好 3 个苏格拉底式问题（questions，严格 3 条，不多不少）：
   - label：简短维度标签（如「反复重提」「沉默的时刻」「上周的回答」「背在身上的承诺」）
   - question：一个直击本质的问题（≤65 字），只问不答，绝不给建议或鸡汤
   - anchor：引用的具体事实/数字/会议名/重提次数（≤60 字，严禁编造）；用中文自然语言写，严禁出现输入里的英文字段名（如 selfPromiseProgress、anomalyScore、raised、kept、ongoing、meetingsSpoken）
   - meetingId：如有对应会议 ID 则填入，无则省略
3. 严格遵守统计口径（违反会被自动拒收）：
   - speech.meetingsSpoken 是「近 windowDays 天里有发言记录的会议场次」，必须写「在 X 场会上有发言」，严禁写成「说了 X 次话」或「发言 X 次」。
   - selfCommitments 仅统计近 windowDays 天窗口内承诺；若 statusUnmaintained 为 true，说明会议承诺账本状态长期未维护，严禁拿未维护的承诺总数或「只完成 1 项」质问用户，应改问反复重提的问题、异常沉默或规划台自我承诺（selfPromiseProgress）。
   - 若 previousReflections（往周反思）或 selfPromiseProgress（近 4 周规划台自我承诺）非空，至少有 1 个问题自然承接上周写下的反思或自我承诺兑现情况，形成周度闭环。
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
  if (
    dedupedQ.length === 0 &&
    facts.speech.meetingsSpoken === 0 &&
    facts.selfCommitments.open === 0 &&
    (facts.previousReflections?.length ?? 0) === 0
  ) {
    return { ok: true, result: { skipped: true, reason: 'missing_inputs', message: '缺少个人发言、重提问题或承诺数据' } };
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
    const basePrompt = JSON.stringify({
      ownerName: facts.ownerName,
      windowDays: facts.windowDays,
      speech: { meetingsSpoken: facts.speech.meetingsSpoken, samples: facts.speech.samples.slice(0, 4) },
      silences: facts.silences.slice(0, 5),
      reRaisedQuestions: dedupedQ.slice(0, 8),
      selfCommitments: facts.selfCommitments.statusUnmaintained
        ? {
            windowDays: facts.windowDays,
            statusUnmaintained: true,
            note: '会议承诺账本状态长期未维护（多无截止日），禁止用历史总数或完成率质问用户',
            windowOpen: facts.selfCommitments.open,
            windowLate: facts.selfCommitments.late,
            samples: facts.selfCommitments.samples.slice(0, 3),
          }
        : {
            windowDays: facts.windowDays,
            open: facts.selfCommitments.open,
            late: facts.selfCommitments.late,
            noDue: facts.selfCommitments.noDue,
            done: facts.selfCommitments.done,
            samples: facts.selfCommitments.samples.slice(0, 4),
          },
      previousReflections: (facts.previousReflections ?? []).slice(0, 3),
      selfPromiseProgress: facts.selfPromiseProgress ?? null,
    });

    let feedback = '';
    for (let attempt = 0; attempt < 2; attempt++) {
      try {
        const r = await deps.llm.invoke({
          system: SOCRATIC_SYSTEM,
          prompt: feedback ? `${basePrompt}\n\n【上一次输出未通过口径校验，请修正后重新输出完整 JSON】\n${feedback}` : basePrompt,
          responseFormat: 'json',
          maxTokens: 1800,
          temperature: attempt === 0 ? 0.55 : 0.3,
          taskTag: 'balcony-three-questions:reflect',
        });
        const parsed = parseThreeQuestionsLlm(r.text);
        if (!parsed || parsed.questions.length === 0) {
          feedback = '- 输出不是合法 JSON 或 questions 为空';
          continue;
        }
        const validationErrors = validateThreeQuestionsOutput(parsed, facts);
        if (validationErrors.length === 0) {
          ({ headline, questions } = parsed);
          degraded = false;
          break;
        }
        feedback = validationErrors.map((e) => `- ${e}`).join('\n');
        degraded = true;
      } catch {
        degraded = true;
        break;
      }
    }
    if (questions.length === 0) degraded = true;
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
