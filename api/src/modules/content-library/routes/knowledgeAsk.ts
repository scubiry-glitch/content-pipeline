import type { FastifyReply } from 'fastify';
import { withWorkspaceTx } from '../../../kernel/workspace/index.js';
import { evaluateEgressGate } from '../../../kernel/egress/index.js';

// 知识库各处复用会议「问」的同一条外发链路：人工确认 → 外发门禁与审计 → Claude CLI。
// 调用方负责重建材料、核对版本与权限；这里只处理门禁、客户端断开和 SSE 帧。

export interface AskEgress {
  ws: string;
  actor: string;
  destination: string;
  /** 材料来源标识（会议或文档），统一按 secret 申报，必须有人工确认 */
  ids: Iterable<string>;
  payload: string;
  reason: string;
}

export interface AskInput {
  system: string;
  stdin: string;
}

export type AskResult = { status: 'done'; text: string } | { status: 'busy' | 'failed' };

export async function passAskEgress(e: AskEgress): Promise<boolean> {
  const gate = await withWorkspaceTx(e.ws, (db) =>
    evaluateEgressGate(db, {
      workspaceId: e.ws,
      channel: 'document_enrichment',
      destination: e.destination,
      items: [...new Set(e.ids)].map((id) => ({ id, confidentiality: 'secret' })),
      payloadSummary: e.payload,
      actorId: e.actor,
      humanConfirmed: true,
      confirmedBy: e.actor,
      confirmationReason: e.reason,
    }),
  );
  return gate.allowed && !!gate.auditId;
}

async function run(reply: FastifyReply, input: AskInput, onDelta?: (delta: string) => void): Promise<AskResult> {
  const { runFocusedAsk } = await import('../../meeting-notes/index.js');
  const ctrl = new AbortController();
  const close = () => {
    if (!reply.raw.writableEnded) ctrl.abort();
  };
  reply.raw.on('close', close);
  try {
    if (reply.raw.destroyed) return { status: 'failed' };
    return await runFocusedAsk({ ...input, signal: ctrl.signal, onDelta });
  } finally {
    reply.raw.off('close', close);
  }
}

/** 一次性调用；客户端断开时中止。 */
export function askOnce(reply: FastifyReply, input: AskInput) {
  return run(reply, input);
}

/** 非流式失败的 HTTP 映射：并发占满 429，其余 502。 */
export function askFailure(result: AskResult, message = '问未完成，请稍后再试') {
  return { code: result.status === 'busy' ? 429 : 502, body: { message } };
}

export const BUSY_MESSAGE = '问正在处理其他会话，请稍后重试';

/**
 * 流式调用：接管响应，依次发送 meta、content、done 或 error 帧。
 * 帧格式与会议「问」一致，前端 useAskStream 可直接消费。
 */
export async function streamAsk(
  reply: FastifyReply,
  input: AskInput & { meta: unknown; failed: string; interrupted: string },
) {
  const emit = (event: string, data: unknown) => {
    if (!reply.raw.destroyed && !reply.raw.writableEnded)
      reply.raw.write('event: ' + event + '\ndata: ' + JSON.stringify(data) + '\n\n');
  };
  reply.hijack();
  reply.raw.writeHead(200, {
    'Content-Type': 'text/event-stream; charset=utf-8',
    'Cache-Control': 'no-store, no-transform',
    'X-Accel-Buffering': 'no',
  });
  emit('meta', { meta: input.meta });
  try {
    const result = await run(reply, input, (delta) => emit('content', { delta }));
    if (result.status === 'done') emit('done', {});
    else emit('error', { message: result.status === 'busy' ? BUSY_MESSAGE : input.failed });
  } catch {
    emit('error', { message: input.interrupted });
  } finally {
    if (!reply.raw.destroyed) reply.raw.end();
  }
  return reply;
}
