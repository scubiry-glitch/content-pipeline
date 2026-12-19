import { EventEmitter } from 'node:events';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const gate = vi.fn();
const ask = vi.fn();
vi.mock('../../../src/kernel/workspace/index.js', () => ({
  withWorkspaceTx: (_ws: string, fn: (db: unknown) => unknown) => fn({}),
}));
vi.mock('../../../src/kernel/egress/index.js', () => ({ evaluateEgressGate: (...a: unknown[]) => gate(...a) }));
vi.mock('../../../src/modules/meeting-notes/index.js', () => ({ runFocusedAsk: (...a: unknown[]) => ask(...a) }));

const { askFailure, askOnce, passAskEgress, streamAsk } = await import(
  '../../../src/modules/content-library/routes/knowledgeAsk.js'
);

function fakeReply() {
  const raw = Object.assign(new EventEmitter(), {
    destroyed: false,
    writableEnded: false,
    chunks: [] as string[],
    head: 0,
    writeHead(code: number) {
      this.head = code;
    },
    write(chunk: string) {
      this.chunks.push(chunk);
    },
    end() {
      this.writableEnded = true;
    },
  });
  return { raw, hijacked: false, hijack() { this.hijacked = true; } };
}

beforeEach(() => {
  gate.mockReset();
  ask.mockReset();
});

describe('passAskEgress', () => {
  it('申报为 secret、去重来源并要求人工确认', async () => {
    gate.mockResolvedValue({ allowed: true, auditId: 'a1' });
    const ok = await passAskEgress({
      ws: 'w',
      actor: 'u',
      destination: 'content_library/x',
      ids: ['m1', 'm1', 'm2'],
      payload: '{}',
      reason: '确认',
    });
    expect(ok).toBe(true);
    const req = gate.mock.calls[0][1];
    expect(req.items).toEqual([
      { id: 'm1', confidentiality: 'secret' },
      { id: 'm2', confidentiality: 'secret' },
    ]);
    expect(req).toMatchObject({ humanConfirmed: true, confirmedBy: 'u', actorId: 'u', channel: 'document_enrichment' });
  });
  it('没有审计记录时视为未通过', async () => {
    gate.mockResolvedValue({ allowed: true, auditId: null });
    expect(await passAskEgress({ ws: 'w', actor: 'u', destination: 'd', ids: [], payload: '', reason: '' })).toBe(false);
  });
});

describe('askOnce', () => {
  it('客户端断开时中止调用', async () => {
    const reply = fakeReply();
    ask.mockImplementation(async ({ signal }: { signal: AbortSignal }) => {
      reply.raw.emit('close');
      return { status: signal.aborted ? 'failed' : 'done', text: 'x' };
    });
    expect(await askOnce(reply as any, { system: 's', stdin: 'i' })).toEqual({ status: 'failed', text: 'x' });
    expect(reply.raw.listenerCount('close')).toBe(0);
  });
  it('映射繁忙和失败状态', () => {
    expect(askFailure({ status: 'busy' }).code).toBe(429);
    expect(askFailure({ status: 'failed' }, '失败').body.message).toBe('失败');
  });
});

describe('streamAsk', () => {
  it('按 meta、content、done 顺序输出并结束响应', async () => {
    const reply = fakeReply();
    ask.mockImplementation(async ({ onDelta }: { onDelta: (d: string) => void }) => {
      onDelta('你');
      onDelta('好');
      return { status: 'done', text: '你好' };
    });
    await streamAsk(reply as any, { system: 's', stdin: 'i', meta: { v: 1 }, failed: '失败', interrupted: '中断' });
    expect(reply.hijacked).toBe(true);
    expect(reply.raw.head).toBe(200);
    expect(reply.raw.chunks.map((c) => c.split('\n')[0])).toEqual([
      'event: meta',
      'event: content',
      'event: content',
      'event: done',
    ]);
    expect(reply.raw.writableEnded).toBe(true);
  });
  it('繁忙、失败与异常分别给出提示', async () => {
    for (const [impl, text] of [
      [async () => ({ status: 'busy' }), '问正在处理其他会话'],
      [async () => ({ status: 'failed' }), '失败'],
      [async () => { throw new Error('boom'); }, '中断'],
    ] as const) {
      const reply = fakeReply();
      ask.mockImplementation(impl);
      await streamAsk(reply as any, { system: 's', stdin: 'i', meta: null, failed: '失败', interrupted: '中断' });
      const last = reply.raw.chunks.at(-1)!;
      expect(last).toContain('event: error');
      expect(last).toContain(text);
    }
  });
});
