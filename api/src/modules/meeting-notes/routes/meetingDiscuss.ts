// api/src/modules/meeting-notes/routes/meetingDiscuss.ts
// 研讨：「问」的多轮版（迁移 059）。
//   POST /discuss/stream  SSE：discussion → 每位回答者 meta(respondent) + content … + turn → done
//   GET  /discuss/:id     研讨记录（各轮回答 + 归纳）
// 第 1 轮各自判断、第 2 轮交叉质疑（至少两位回答者）、第 3 轮主理人归纳。
// 依次调用本机 Claude CLI，整场研讨占一个与「问」共用的并发名额。
import type { FastifyInstance } from 'fastify';
import { authenticate } from '../../../middleware/auth.js';
import { requireWorkspaceId } from '../../../kernel/workspace/index.js';
import { meetingAskSettings } from '../../../config/meetingAsk.js';
import { dispatchStreamJsonLine, sseEvent } from '../meetingChat.js';
import { parseRespondent, type AskFocus, type AskPersona, type AskRespondent } from '../ask/askPrompt.js';
import { loadAskMeeting, resolveAskPersona, type AskMeetingContext } from '../ask/askContext.js';
import { readAnswerLine, saveAsk } from '../ask/askArchive.js';
import { cliFailure, releaseAskSlot, runAskCli, tryAcquireAskSlot } from '../ask/askCli.js';
import { discussSystemPrompt, discussTurnPrompt, NOTE_TEXT_CAP, type DiscussMaterial, type DiscussTurn } from '../ask/discussPrompt.js';
import { UUID_RE, type MeetingNotesRouteCtx } from './context.js';

const TOPIC_CAP = 300;
const MAX_RESPONDENTS = 4;

const str = (v: unknown, cap: number) => (typeof v === 'string' && v.trim() ? v.trim().slice(0, cap) : '');

type Source =
  | { kind: 'meeting'; meetingId: string; focus: AskFocus | null }
  | { kind: 'note'; origin: string; title: string; text: string };

export type DiscussBody = { topic: string; source: Source; respondents: AskRespondent[]; lead: string | null; rounds: 1 | 2 | 3 };

/** 校验请求体；不合法返回中文原因 */
export function parseDiscussBody(raw: unknown): DiscussBody | string {
  const b = (raw && typeof raw === 'object' ? raw : {}) as Record<string, unknown>;
  const topic = str(b.topic, TOPIC_CAP);
  if (!topic) return '缺少研讨议题';
  const s = (b.source && typeof b.source === 'object' ? b.source : {}) as Record<string, unknown>;
  let source: Source;
  if (s.kind === 'meeting') {
    const meetingId = str(s.meetingId, 64);
    if (!UUID_RE.test(meetingId)) return '会议 id 不合法';
    const f = (s.focus && typeof s.focus === 'object' ? s.focus : null) as Record<string, unknown> | null;
    const focus = f && str(f.title, 300)
      ? { kind: str(f.kind, 40) || 'focus', title: str(f.title, 300), text: str(f.text, 4_000) || undefined }
      : null;
    source = { kind: 'meeting', meetingId, focus };
  } else if (s.kind === 'note') {
    const title = str(s.title, TOPIC_CAP);
    const text = str(s.text, NOTE_TEXT_CAP);
    if (!title || !text) return '研讨材料缺少标题或正文';
    source = { kind: 'note', origin: str(s.origin, 40) || '材料', title, text };
  } else return '缺少研讨材料';
  const list = Array.isArray(b.respondents) ? b.respondents.map(parseRespondent) : [];
  if (!list.length || list.some((r) => !r)) return '回答者不合法';
  const respondents = list as AskRespondent[];
  const keys = new Set(respondents.map((r) => JSON.stringify(r)));
  if (keys.size !== respondents.length || respondents.length > MAX_RESPONDENTS) return `回答者需为 1–${MAX_RESPONDENTS} 位且不重复`;
  if (source.kind === 'note' && respondents.some((r) => r.kind === 'meeting' || r.kind === 'participant')) return '非会议材料只能请专家或花名册里的人';
  const rounds = b.rounds === 1 || b.rounds === 2 ? b.rounds : 3;
  return { topic, source, respondents, lead: str(b.lead, 200) || null, rounds };
}

const simulatedOf = (p: AskPersona) => p.kind === 'participant' || p.kind === 'person';

export function registerMeetingDiscussRoutes(fastify: FastifyInstance, { engine }: MeetingNotesRouteCtx): void {
  const db = engine.deps.db;

  fastify.post('/discuss/stream', { preHandler: authenticate }, async (request, reply) => {
    const wsId = requireWorkspaceId(request, reply);
    if (!wsId) return reply;
    const body = parseDiscussBody(request.body);
    if (typeof body === 'string') return reply.code(400).send({ error: 'Bad Request', message: body });

    let ctx: AskMeetingContext;
    let material: DiscussMaterial;
    if (body.source.kind === 'meeting') {
      const loaded = await loadAskMeeting(db, wsId, body.source.meetingId);
      if (!loaded) return reply.code(404).send({ error: 'Not Found', code: 'MEETING_NOT_FOUND' });
      if (loaded.base.turns.length === 0) return reply.code(409).send({ error: 'Conflict', code: 'NO_TRANSCRIPT', message: '本场没有原文，无法研讨' });
      ctx = loaded;
      material = { kind: 'meeting', base: loaded.base, focus: body.source.focus };
    } else {
      ctx = { base: { id: '', title: body.source.title, date: null, turns: [], speakerNames: {}, analysisDigest: '' }, participants: [] };
      material = body.source;
    }
    const personas: AskPersona[] = [];
    for (const r of body.respondents) {
      const p = await resolveAskPersona(db, wsId, ctx, r);
      if (!p) return reply.code(404).send({ error: 'Not Found', code: 'RESPONDENT_NOT_FOUND', message: '找不到这位回答者的记录' });
      personas.push(p);
    }
    const leadPersona = body.lead ? await resolveAskPersona(db, wsId, ctx, { kind: 'expert', expertId: body.lead }) : null;

    const settings = meetingAskSettings();
    if (!tryAcquireAskSlot(settings.concurrency)) {
      return reply.code(429).send({ error: 'Too Many Requests', code: 'ASK_BUSY', message: '同时进行的追问与研讨太多，请稍后再试' });
    }
    const meetingId = body.source.kind === 'meeting' ? body.source.meetingId : null;
    const focusTitle = body.source.kind === 'meeting' ? body.source.focus?.title ?? null : body.source.title;
    const userId = request.auth?.user?.id ?? null;
    let id = '';
    try {
      const note = body.source.kind === 'note' ? body.source : null;
      id = String((await db.query(
        `INSERT INTO mn_discussions (workspace_id, topic, source_kind, meeting_id, source_origin, source_title, source_text, lead_expert_id, rounds, created_by)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10) RETURNING id::text id`,
        [wsId, body.topic, body.source.kind, meetingId, note?.origin ?? null, note?.title ?? focusTitle, note?.text ?? null,
          leadPersona ? body.lead : null, body.rounds, userId],
      )).rows[0].id);
    } catch (e) {
      releaseAskSlot();
      throw e;
    }

    reply.raw.setHeader('Content-Type', 'text/event-stream; charset=utf-8');
    reply.raw.setHeader('Cache-Control', 'no-cache, no-transform');
    reply.raw.setHeader('Connection', 'keep-alive');
    reply.raw.setHeader('X-Accel-Buffering', 'no');
    reply.raw.flushHeaders?.();
    sseEvent(reply, 'discussion', { id, rounds: body.rounds });

    const ctrl = new AbortController();
    const onClose = () => { if (!reply.raw.writableEnded) ctrl.abort(); };
    reply.raw.on('close', onClose);
    const system = discussSystemPrompt(material);
    const turns: DiscussTurn[] = [];

    const runTurn = async (round: 1 | 2 | 3, persona: AskPersona): Promise<string | null> => {
      sseEvent(reply, 'meta', { phase: 'respondent', round, name: persona.name, kind: persona.kind, simulated: simulatedOf(persona) });
      let answer = '';
      let failed = false;
      const state = { earlyMetaSent: false };
      const r = await runAskCli({
        bin: settings.bin, model: settings.model, timeoutMs: settings.timeoutMs, system,
        stdin: discussTurnPrompt({ material, persona, topic: body.topic, round, prior: turns }),
        signal: ctrl.signal,
        onLine: (line) => {
          if (!reply.raw.destroyed) dispatchStreamJsonLine(reply, line, state);
          const a = readAnswerLine(line);
          answer += a.text;
          failed ||= a.failed;
        },
      });
      const ok = r.code === 0 && !failed && answer.trim() !== '';
      if (!ok && !ctrl.signal.aborted && !reply.raw.destroyed) {
        sseEvent(reply, 'error', { round, name: persona.name, message: r.code === 0 ? '没有得到回答' : cliFailure(r) });
      }
      if (!reply.raw.destroyed) sseEvent(reply, 'turn', { round, name: persona.name, ok });
      return ok ? answer.trim() : null;
    };

    let synthesis: string | null = null;
    let state: 'done' | 'stopped' | 'failed' = 'failed';
    try {
      const plan = ([1, 2] as const).filter((r) => r <= body.rounds && (r === 1 || personas.length >= 2));
      for (const round of plan) {
        for (let i = 0; i < personas.length && !ctrl.signal.aborted; i++) {
          const text = await runTurn(round, personas[i]);
          if (!text) continue;
          turns.push({ round, name: personas[i].name, text });
          await saveAsk(db, {
            workspaceId: wsId, meetingId, userId, question: body.topic, focusTitle, respondent: body.respondents[i],
            name: personas[i].name, simulated: simulatedOf(personas[i]), answer: text, discussionId: id, round,
          }).catch((e: Error) => request.log.warn({ id, err: e.message }, 'discuss turn archive failed'));
        }
      }
      if (body.rounds === 3 && turns.length && !ctrl.signal.aborted) {
        synthesis = await runTurn(3, leadPersona ?? { kind: 'meeting', name: '研讨主持', brief: '' });
      }
      state = ctrl.signal.aborted ? 'stopped' : turns.length ? 'done' : 'failed';
    } catch (e) {
      request.log.error({ id, err: (e as Error).message }, 'discuss stream failed');
      if (!reply.raw.destroyed) sseEvent(reply, 'error', { message: (e as Error).message });
    } finally {
      reply.raw.off('close', onClose);
      releaseAskSlot();
      await db.query(
        `UPDATE mn_discussions SET state = $3, synthesis = $4, finished_at = NOW() WHERE id = $1 AND workspace_id = $2`,
        [id, wsId, state, synthesis],
      ).catch((e: Error) => request.log.warn({ id, err: e.message }, 'discuss state update failed'));
      if (!reply.raw.destroyed) {
        sseEvent(reply, 'done', { id, state });
        reply.raw.end();
      }
    }
    return reply;
  });

  fastify.get<{ Params: { id: string } }>('/discuss/:id', { preHandler: authenticate }, async (request, reply) => {
    const wsId = requireWorkspaceId(request, reply);
    if (!wsId) return reply;
    if (!UUID_RE.test(request.params.id)) return reply.code(400).send({ error: 'Bad Request', message: 'invalid id' });
    const d = (await db.query(
      `SELECT d.id::text id, d.topic, d.source_kind, d.meeting_id::text meeting_id, d.source_origin, d.source_title,
              d.lead_expert_id, d.rounds, d.state, d.synthesis, d.created_at, a.title meeting_title
         FROM mn_discussions d LEFT JOIN assets a ON a.id::text = d.meeting_id::text
        WHERE d.id = $1 AND d.workspace_id = $2`,
      [request.params.id, wsId],
    )).rows[0];
    if (!d) return reply.code(404).send({ error: 'Not Found' });
    const turns = (await db.query(
      `SELECT round, respondent_kind, respondent_ref, respondent_name, simulated, answer
         FROM mn_asks WHERE discussion_id = $1 AND workspace_id = $2 ORDER BY round, created_at`,
      [request.params.id, wsId],
    )).rows;
    return { discussion: d, turns };
  });
}
