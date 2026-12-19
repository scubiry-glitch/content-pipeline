import type { FastifyInstance, FastifyRequest } from 'fastify';
import { z } from 'zod';
import { withWorkspaceTx } from '../../../kernel/workspace/index.js';
import { evaluateEgressGate } from '../../../kernel/egress/index.js';
import { randomBytes } from 'node:crypto';
import type { AngleEdit } from '../storylines/angleFeedback.js';
import type { LLMAdapter } from '../types.js';
import { angleId, subscribeIndex, saveTabs } from '../storylines/anglePreferences.js';
import { interviewInput, proposalFor } from '../storylines/angleFeedback.js';
import { digest } from '../storylines/issues.js';
import { angleStory, controls } from '../views/angleStory.js';
import { loadBaseProjection } from '../views/projection.js';
import { inKnowledgeWorkspace, knowledgeRequest } from './knowledge.js';
import type { StorylineQueryClient } from '../storylines/repository.js';

const query = z.object({ workspaceId: z.string().uuid(), scopeId: z.string().uuid().optional() }).strict();
const revision = z.object({ revision: angleId }).strict();
const interview = revision.extend({
  confirmed: z.literal(true),
  history: z
    .array(
      z
        .object({
          role: z.enum(['user', 'assistant']),
          content: z.string().trim().min(1).max(4000),
        })
        .strict(),
    )
    .max(24),
});
const publish = z.discriminatedUnion('mode', [
  revision.extend({ mode: z.literal('create'), title: z.string().trim().min(2).max(80) }),
  revision.extend({ mode: z.literal('merge'), target: z.string().min(1).max(1024) }),
]);
const stale = { message: '证据、视角或索引已变化，请刷新后重新核对' };
const path = '/storylines/angles/:id/';
function identity(req: FastifyRequest) {
  const actor = req.auth?.user?.id;
  if (!actor || req.auth?.via === 'api-key') return;
  const scope = query.parse(req.query).scopeId ?? null;
  const { id } = z.object({ id: angleId }).parse(req.params);
  const admin = ['owner', 'admin'].includes(req.auth?.workspace?.role ?? '');
  return { actor, scope, id, admin };
}
export function registerAngleStoryActions(app: FastifyInstance, provider?: LLMAdapter) {
  async function snapshot(
    db: StorylineQueryClient,
    ws: string,
    who: NonNullable<ReturnType<typeof identity>>,
    expected: string,
    write = false,
  ) {
    await db.query('SET TRANSACTION ISOLATION LEVEL REPEATABLE READ' + (write ? '' : ' READ ONLY'));
    const { scope, id, actor, admin } = who;
    if (
      scope &&
      !(await db.query('SELECT 1 FROM mn_scopes WHERE workspace_id=$1 AND id=$2', [ws, scope])).rows.length
    )
      return;
    const p = await loadBaseProjection(db, ws, scope);
    const story = await angleStory(db, ws, scope, p, id, actor, provider);
    if (!story) return;
    const view = await controls(db, ws, scope, p, story, actor, admin);
    if (view.revision !== expected) return;
    return { ...story, view, meta: p.meta(story.line.members) };
  }
  // Short-lived server-side grants bind the validated edit to the actor and current evidence.
  const grants = new Map<string, { revision: string; until: number; edit: AngleEdit }>();
  for (const action of ['interview', 'feedback'] as const) {
    app.post(path + action, (req, reply) =>
      knowledgeRequest(req, reply, async (ws) => {
        const who = identity(req);
        if (!who) return reply.code(403).send({ message: '需要个人身份' });
        const streaming = action === 'interview';
        const body = streaming
          ? interview.extend({ question: z.string().trim().min(1).max(4000) }).parse(req.body)
          : interview.refine((b) => b.history.some((m) => m.role === 'user')).parse(req.body);
        const { revision, history } = body;
        const read = () => withWorkspaceTx(ws, (db) => snapshot(db, ws, who, revision));
        const first = await read();
        if (!first) return reply.code(409).send(stale);
        const { raw, angle, state, view, meta } = first;
        if (!view.enabled) return reply.code(403).send({ message: '当前视角暂不支持访谈' });
        const input = interviewInput(
          raw,
          angle,
          history,
          'question' in body ? String(body.question) : undefined,
        );
        const ids = new Set(raw.matches.map((m) => m.citation!.meetingId));
        const gate = await withWorkspaceTx(ws, (db) =>
          evaluateEgressGate(db, {
            workspaceId: ws,
            channel: 'document_enrichment',
            destination: 'content_library/angle-interview',
            items: [...ids].map((id) => ({ id, confidentiality: 'secret' })),
            payloadSummary: input.stdin,
            actorId: who.actor,
            humanConfirmed: true,
            confirmedBy: who.actor,
            confirmationReason: '确认通过问发送视角访谈和已预览的事实节选',
          }),
        );
        if (!gate.allowed || !gate.auditId) return reply.code(403).send({ message: '未通过外发检查' });
        const { runFocusedAsk } = await import('../../meeting-notes/index.js');
        const ctrl = new AbortController();
        const close = () => {
          if (!reply.raw.writableEnded) ctrl.abort();
        };
        reply.raw.on('close', close);
        const emit = (event: string, data: unknown) => {
          if (!reply.raw.destroyed && !reply.raw.writableEnded)
            reply.raw.write('event: ' + event + '\ndata: ' + JSON.stringify(data) + '\n\n');
        };
        if (streaming) {
          reply.hijack();
          reply.raw.writeHead(200, {
            'Content-Type': 'text/event-stream; charset=utf-8',
            'Cache-Control': 'no-store, no-transform',
            'X-Accel-Buffering': 'no',
          });
          emit('meta', { meta });
        }
        try {
          const result = await runFocusedAsk({
            ...input,
            signal: ctrl.signal,
            onDelta: streaming ? (delta) => emit('content', { delta }) : undefined,
          });
          if (result.status !== 'done') {
            const message =
              result.status === 'busy' ? '问正在处理其他会话，请稍后重试' : '访谈未完成，请重试';
            if (streaming) {
              emit('error', { message });
              return reply;
            }
            return reply.code(result.status === 'busy' ? 429 : 502).send({ message });
          }
          if (streaming) {
            emit('done', {});
            return reply;
          }
          if (!(await read())) return reply.code(409).send(stale);
          const output = result.text.trim().replace(/^```(?:json)?\s*|\s*```$/gi, '');
          let change;
          try {
            change = proposalFor(raw, angle, output, state.prefs.edits?.[who.id]);
          } catch {
            return { data: { status: 'failed' }, meta };
          }
          const { edit, ...proposal } = change;
          const token = randomBytes(32).toString('hex');
          for (const [k, v] of grants) if (v.until < Date.now()) grants.delete(k);
          if (grants.size >= 256) grants.delete(grants.keys().next().value!);
          grants.set(token, { revision, edit, until: Date.now() + 15 * 60 * 1000 });
          return { data: { status: 'generated', proposal: { ...proposal, digest: token } }, meta };
        } catch (err) {
          if (!streaming) throw err;
          emit('error', { message: '访谈中断，请稍后重试' });
          return reply;
        } finally {
          reply.raw.off('close', close);
          if (streaming && !reply.raw.destroyed) reply.raw.end();
        }
      }),
    );
  }
  for (const action of ['apply', 'reset', 'index'] as const) {
    app.post(path + action, (req, reply) =>
      inKnowledgeWorkspace(req, reply, async (db, ws) => {
        const who = identity(req);
        if (!who || (action === 'index' && !who.admin))
          return reply.code(403).send({ message: '没有操作权限' });
        const { scope, id, actor } = who;
        const expected = angleId.parse((req.body as { revision?: string })?.revision);
        const result = await snapshot(db, ws, who, expected, true);
        if (!result) return reply.code(409).send(stale);
        const { raw, angle, state, view, meta } = result;
        if (action === 'index') {
          const command = publish.parse(req.body);
          if (!view.canIndex) return reply.code(409).send(stale);
          const create = command.mode === 'create';
          const key = create ? 'curated:' + digest([ws, scope, id]) : command.target;
          if (create ? view.created : !view.targets.some((t) => t.key === key))
            return reply.code(409).send(stale);
          const selected = new Set(angle.matches.map((m) => m.from));
          const definition = {
            title: create ? command.title : angle.title,
            question: angle.question ?? '',
            excluded: [
              ...new Set([
                ...(state.prefs.edits?.[id]?.excluded ?? []),
                ...raw.matches.flatMap((m) => (m.from && !selected.has(m.from) ? [m.from] : [])),
              ]),
            ],
          };
          await subscribeIndex(db, ws, scope, id, key, create, definition, actor);
          return { data: { key }, meta };
        }
        const edits = { ...state.prefs.edits };
        if (action === 'reset') {
          revision.parse(req.body);
          delete edits[id];
        } else {
          const { proposal } = revision.extend({ proposal: angleId }).parse(req.body);
          const grant = grants.get(proposal);
          if (!grant || grant.revision !== expected || grant.until < Date.now())
            return reply.code(409).send(stale);
          edits[id] = grant.edit;
        }
        const saved = await saveTabs(db, ws, scope, actor, { ...state.prefs, edits }, state.revision);
        if (!saved) return reply.code(409).send(stale);
        return { data: { revision: saved }, meta };
      }).catch((err) => {
        if (err.code === '40001') return reply.code(409).send(stale);
        throw err;
      }),
    );
  }
}
