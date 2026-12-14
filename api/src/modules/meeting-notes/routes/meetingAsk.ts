// api/src/modules/meeting-notes/routes/meetingAsk.ts
// P6.18「问」：向本会 / 参会人（模拟）/ 花名册里的人（模拟）/ 专家追问。
//   GET  /meetings/:id/ask/respondents  候选回答者（零 LLM）
//   POST /meetings/:id/ask/stream       SSE（content / reasoning / meta / error / done，与 /chat/stream 同帧格式）
// 每次独立调用本机 Claude CLI（无会话、无工具、不读项目配置）；会议原文放 system 最前，问同一场会命中 prompt cache。
// 进程内并发上限 MN_ASK_CONCURRENCY（默认 2），满了直接 429，避免和分析任务抢额度。

import type { FastifyInstance } from 'fastify';
import { spawn } from 'node:child_process';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { authenticate } from '../../../middleware/auth.js';
import { requireWorkspaceId } from '../../../kernel/workspace/index.js';
import { claudeCliOAuthEnv } from '../runs/claudeCliRunner.js';
import { meetingAskSettings } from '../../../config/meetingAsk.js';
import { dispatchStreamJsonLine, sseEvent } from '../meetingChat.js';
import { buildAskPrompt, parseRespondent, type AskFocus, type AskHistoryItem } from '../ask/askPrompt.js';
import { listAskRespondents, loadAskMeeting, resolveAskPersona } from '../ask/askContext.js';
import { readAnswerLine, saveAsk } from '../ask/askArchive.js';
import { releaseAskSlot, tryAcquireAskSlot } from '../ask/askCli.js';
import { UUID_RE, type MeetingNotesRouteCtx } from './context.js';

const QUESTION_CAP = 4_000;

function parseFocus(raw: unknown): AskFocus | null {
  if (!raw || typeof raw !== 'object') return null;
  const f = raw as Record<string, unknown>;
  if (typeof f.title !== 'string' || !f.title.trim()) return null;
  return {
    kind: typeof f.kind === 'string' ? f.kind.slice(0, 40) : 'focus',
    title: f.title.slice(0, 300),
    text: typeof f.text === 'string' ? f.text : undefined,
    turns: Array.isArray(f.turns) ? f.turns.map(Number).filter((n) => Number.isInteger(n) && n > 0) : undefined,
  };
}

function parseHistory(raw: unknown): AskHistoryItem[] {
  if (!Array.isArray(raw)) return [];
  return raw
    .filter((h: any) => h && (h.role === 'user' || h.role === 'assistant') && typeof h.content === 'string')
    .map((h: any) => ({ role: h.role, content: h.content }));
}

export function registerMeetingAskRoutes(fastify: FastifyInstance, { engine }: MeetingNotesRouteCtx): void {
  const db = engine.deps.db;

  fastify.get<{ Params: { id: string } }>('/meetings/:id/ask/respondents', { preHandler: authenticate }, async (request, reply) => {
    const { id } = request.params;
    if (!UUID_RE.test(id)) return reply.code(400).send({ error: 'Bad Request', message: 'invalid meeting id' });
    const wsId = requireWorkspaceId(request, reply);
    if (!wsId) return reply;
    const ctx = await loadAskMeeting(db, wsId, id);
    if (!ctx) return reply.code(404).send({ error: 'Not Found', code: 'MEETING_NOT_FOUND' });
    return { ...(await listAskRespondents(db, wsId, ctx)), turnCount: ctx.base.turns.length };
  });

  fastify.post<{ Params: { id: string } }>('/meetings/:id/ask/stream', { preHandler: authenticate }, async (request, reply) => {
    const { id } = request.params;
    if (!UUID_RE.test(id)) return reply.code(400).send({ error: 'Bad Request', message: 'invalid meeting id' });
    const wsId = requireWorkspaceId(request, reply);
    if (!wsId) return reply;
    const body = (request.body ?? {}) as Record<string, unknown>;
    const question = typeof body.question === 'string' ? body.question.trim() : '';
    if (!question) return reply.code(400).send({ error: 'Bad Request', message: 'question required' });
    if (question.length > QUESTION_CAP) return reply.code(400).send({ error: 'Bad Request', message: 'question too long' });
    const respondent = parseRespondent(body.respondent ?? { kind: 'meeting' });
    if (!respondent) return reply.code(400).send({ error: 'Bad Request', message: 'invalid respondent' });

    const ctx = await loadAskMeeting(db, wsId, id);
    if (!ctx) return reply.code(404).send({ error: 'Not Found', code: 'MEETING_NOT_FOUND' });
    if (ctx.base.turns.length === 0) return reply.code(409).send({ error: 'Conflict', code: 'NO_TRANSCRIPT', message: '本场没有原文，无法追问' });
    const persona = await resolveAskPersona(db, wsId, ctx, respondent);
    if (!persona) return reply.code(404).send({ error: 'Not Found', code: 'RESPONDENT_NOT_FOUND', message: '找不到这位回答者的记录' });

    // 每次请求现读：模块加载早于 dotenv，顶层常量会拿不到 .env 里的 CLAUDE_CLI_BIN
    const { bin: CLAUDE_BIN, model: ASK_MODEL, timeoutMs: ASK_TIMEOUT_MS, concurrency: ASK_CONCURRENCY } = meetingAskSettings();
    // 与研讨共用并发名额
    if (!tryAcquireAskSlot(ASK_CONCURRENCY)) {
      return reply.code(429).send({ error: 'Too Many Requests', code: 'ASK_BUSY', message: '同时进行的追问太多，请稍后再试' });
    }

    const focus = parseFocus(body.focus);
    const simulated = persona.kind === 'participant' || persona.kind === 'person';
    const { system, stdin } = buildAskPrompt({
      base: ctx.base, persona, question, focus, history: parseHistory(body.history),
    });

    reply.raw.setHeader('Content-Type', 'text/event-stream; charset=utf-8');
    reply.raw.setHeader('Cache-Control', 'no-cache, no-transform');
    reply.raw.setHeader('Connection', 'keep-alive');
    reply.raw.setHeader('X-Accel-Buffering', 'no');
    reply.raw.flushHeaders?.();
    sseEvent(reply, 'meta', { phase: 'respondent', name: persona.name, kind: persona.kind, simulated });

    const dir = await mkdtemp(join(tmpdir(), 'mn-ask-'));
    try {
      const sysFile = join(dir, 'system.txt');
      await writeFile(sysFile, system, 'utf8');
      const args = [
        '-p', '--output-format', 'stream-json', '--include-partial-messages', '--verbose',
        '--max-turns', '1', '--model', ASK_MODEL,
        '--tools', '', '--strict-mcp-config', '--disable-slash-commands', '--no-session-persistence',
        '--system-prompt-file', sysFile,
      ];
      // cwd 设为临时目录：不读本仓库 CLAUDE.md
      const proc = spawn(CLAUDE_BIN, args, { cwd: dir, env: claudeCliOAuthEnv(), stdio: ['pipe', 'pipe', 'pipe'] });
      proc.stdin.end(stdin);
      const timer = setTimeout(() => { try { proc.kill('SIGKILL'); } catch { /* gone */ } }, ASK_TIMEOUT_MS);
      const onClientClose = () => { try { proc.kill('SIGTERM'); } catch { /* gone */ } };
      request.raw.on('close', onClientClose);

      const state = { earlyMetaSent: false };
      let buf = '';
      let answer = '';
      let failed = false;
      proc.stdout.on('data', (chunk: Buffer) => {
        buf += chunk.toString('utf8');
        let nl = buf.indexOf('\n');
        while (nl >= 0) {
          const line = buf.slice(0, nl).trim();
          buf = buf.slice(nl + 1);
          if (line) {
            dispatchStreamJsonLine(reply, line, state);
            const a = readAnswerLine(line);
            answer += a.text;
            failed ||= a.failed;
          }
          nl = buf.indexOf('\n');
        }
      });
      let stderr = '';
      proc.stderr.on('data', (c: Buffer) => { stderr += c.toString('utf8'); });
      let spawnError: string | null = null;
      const code: number = await new Promise((res) => {
        proc.on('error', (e) => { spawnError = e.message; res(-1); });
        proc.on('close', (c) => res(c ?? -1));
      });
      clearTimeout(timer);
      request.raw.off('close', onClientClose);
      // 正常结束才存档：停止、超时、出错的回答不进研讨
      if (code === 0 && !failed && answer.trim()) {
        await saveAsk(db, {
          workspaceId: wsId, meetingId: id, userId: request.auth?.user?.id ?? null, question, focusTitle: focus?.title ?? null,
          respondent, name: persona.name, simulated, answer: answer.trim(),
        }).catch((e: Error) => request.log.warn({ id, err: e.message }, 'meetingAsk archive failed'));
      }
      if (code !== 0 && !reply.raw.destroyed) {
        const limited = /429|rate.?limit|overloaded|529/i.test(stderr);
        if (spawnError) request.log.error({ id, bin: CLAUDE_BIN, err: spawnError }, 'meetingAsk spawn failed');
        sseEvent(reply, 'error', { message: limited ? '模型额度繁忙，请稍后再试'
          : spawnError ? `无法启动 Claude CLI（${spawnError}）` : `claude exit ${code}${stderr ? `: ${stderr.slice(0, 300)}` : ''}` });
      }
      if (!reply.raw.destroyed) {
        sseEvent(reply, 'done', {});
        reply.raw.end();
      }
    } catch (e) {
      request.log.error({ id, err: (e as Error).message }, 'meetingAsk stream failed');
      try { sseEvent(reply, 'error', { message: (e as Error).message }); reply.raw.end(); } catch { /* closed */ }
    } finally {
      releaseAskSlot();
      await rm(dir, { recursive: true, force: true }).catch(() => { /* ignore */ });
    }
    return reply;
  });
}
