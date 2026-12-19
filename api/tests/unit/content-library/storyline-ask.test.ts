import Fastify from 'fastify';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  projection: null as any,
  ledger: [] as any[],
  gate: vi.fn(),
  runFocusedAsk: vi.fn(),
  scopeExists: true,
}));

vi.mock('../../../src/kernel/workspace/index.js', () => ({
  withWorkspaceTx: (_ws: string, fn: (db: unknown) => unknown) =>
    fn({
      query: async (sql: string) =>
        sql.includes('mn_scopes') ? { rows: mocks.scopeExists ? [{ '?column?': 1 }] : [] } : { rows: [] },
    }),
}));
vi.mock('../../../src/kernel/egress/index.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../../src/kernel/egress/index.js')>()),
  evaluateEgressGate: (...a: unknown[]) => mocks.gate(...a),
}));
vi.mock('../../../src/modules/content-library/views/projection.js', () => ({
  loadKnowledgeProjection: async () => mocks.projection,
}));
vi.mock('../../../src/modules/content-library/views/storylineDetail.js', () => ({
  storylineGoal: async () => ({ editable: true, goal: { text: '完成试点验收', confirmed: true } }),
}));
vi.mock('../../../src/modules/meeting-notes/index.js', () => ({
  readStorylineLedger: async () => mocks.ledger,
  runFocusedAsk: (...a: unknown[]) => mocks.runFocusedAsk(...a),
}));

import { sourceKey } from '../../../src/modules/content-library/storylines/aggregation.js';
import {
  buildStorylineAskPacket,
  STORYLINE_ASK_MAX_EXCERPT,
  STORYLINE_ASK_MAX_ITEMS,
  storylineAskPrompt,
} from '../../../src/modules/content-library/storylines/storylineAsk.js';
import { registerStorylineAsk } from '../../../src/modules/content-library/routes/storylineAsk.js';

const WS = '61307c1b-f493-45d2-803d-1250ad26c14c';
const M1 = '11111111-1111-4111-8111-111111111111';
const M2 = '22222222-2222-4222-8222-222222222222';

function makeProjection(nodes: any[], opts: { excluded?: string[] } = {}) {
  const members = nodes.map((n) => ({
    kind: n.kind,
    id: n.id,
    origins: ['origin:' + n.id],
    memberIds: ['m:' + n.id],
  }));
  return {
    growth: true,
    aliases: new Map(),
    excluded: new Set(opts.excluded ?? []),
    subjects: [{ id: 's1', name: '华北项目' }],
    issueHints: new Map<string, any>([['decision:d1', { signalTurn: 14 }]]),
    lines: [{ key: 'line-a', label: '试点交付', subjectIds: ['s1'], members }],
    nodes,
    nodeByKey: new Map(nodes.map((n) => [sourceKey(n), n])),
    meta: () => ({ asOf: '2026-12-19T00:00:00Z', freshness: 'live' }),
  };
}

function baseNodes() {
  return [
    {
      kind: 'meeting_signal',
      signalType: 'decision',
      id: 'd1',
      title: '决定分两批交付',
      at: '2026-11-01T00:00:00Z',
      meetingId: M1,
      reviewReason: null,
    },
    {
      kind: 'meeting_signal',
      signalType: 'commitment',
      id: 'c1',
      title: '下周提交测试报告',
      at: '2026-11-10T00:00:00Z',
      meetingId: M2,
      reviewReason: null,
    },
    {
      kind: 'meeting_signal',
      signalType: 'risk',
      id: 'r1',
      title: '接口联调可能延期',
      at: '2026-11-12T00:00:00Z',
      meetingId: M2,
      reviewReason: null,
    },
    {
      kind: 'document',
      signalType: null,
      id: 'doc-secret',
      title: '受保护文档',
      at: '2026-11-15T00:00:00Z',
      meetingId: null,
      reviewReason: 'protected',
    },
    {
      kind: 'document',
      signalType: null,
      id: 'doc-excluded',
      title: '已移出文档',
      at: '2026-11-15T00:00:00Z',
      meetingId: null,
      reviewReason: null,
    },
    {
      kind: 'document',
      signalType: null,
      id: 'doc-ok',
      title: '交付说明',
      at: '2026-11-18T00:00:00Z',
      meetingId: null,
      reviewReason: null,
    },
  ];
}

async function buildApp(via: 'session' | 'api-key' = 'session') {
  const app = Fastify();
  app.addHook('preHandler', async (req) => {
    (req as any).auth = {
      user: { id: via === 'api-key' ? 'api-key' : 'user-1' },
      workspace: { id: WS, role: 'member' },
      via,
    };
  });
  registerStorylineAsk(app);
  await app.ready();
  return app;
}

beforeEach(() => {
  vi.clearAllMocks();
  mocks.scopeExists = true;
  mocks.ledger = [
    { id: 'd1', kind: 'decision', text: '决定分两批交付试点', meetingId: M1, owner: null, state: 'active', anchors: [14] },
    { id: 'c1', kind: 'commitment', text: '下周提交测试报告', meetingId: M2, owner: '张三', state: 'open', anchors: [22] },
  ];
  mocks.projection = makeProjection(baseNodes(), {
    excluded: [sourceKey({ kind: 'document', id: 'doc-excluded' })],
  });
  mocks.gate.mockResolvedValue({ allowed: true, auditId: 'audit-1' });
  mocks.runFocusedAsk.mockImplementation(async ({ onDelta }: any) => {
    onDelta?.('依据 材料 #1，决定分两批交付。');
    return { status: 'done', text: '依据 材料 #1，决定分两批交付。' };
  });
});

describe('buildStorylineAskPacket', () => {
  it('过滤受保护与已移出项，不在 llmFacts 暴露内部 ID，并生成上下文提示问题', () => {
    const packet = buildStorylineAskPacket({
      ws: WS,
      scope: null,
      actor: 'user-1',
      p: mocks.projection,
      line: mocks.projection.lines[0],
      goal: '完成试点验收',
      ledger: mocks.ledger,
    });
    expect(packet.items).toHaveLength(4);
    expect(packet.items.map((i) => i.source.id)).toEqual(['d1', 'c1', 'r1', 'doc-ok']);
    expect(packet.items[0].citation).toEqual({ meetingId: M1, turn: 14 });
    expect(packet.items[1]).toMatchObject({ kind: '承诺', owner: '张三', state: 'open' });
    expect(packet.egressIds).toEqual([M1, M2, sourceKey({ kind: 'document', id: 'doc-ok' })]);
    expect(packet.prompts).toEqual([
      '这条线的现状和最新变化是什么？',
      '目前有哪些阻塞、分歧或履约风险？',
      '下一步待办和责任人分别是什么？',
      '这条线的核心决定前后是怎么演变的？',
    ]);
    for (const f of packet.llmFacts) {
      expect(Object.keys(f).sort()).toEqual(
        expect.not.arrayContaining(['meetingId', 'source', 'key', 'citation']),
      );
    }
    const { stdin } = storylineAskPrompt(packet, [], '现状？');
    expect(stdin).not.toContain(M1);
    expect(stdin).not.toContain(M2);
    expect(stdin).not.toContain('doc-ok');
    expect(stdin).not.toContain('line-a');
  });

  it('超过 60 条时取最新 60 条并按时间正序编号，单条节选截断到 240 字', () => {
    const longText = '长'.repeat(300);
    const nodes = Array.from({ length: 70 }, (_, i) => ({
      kind: 'document',
      signalType: null,
      id: `doc-${String(i).padStart(2, '0')}`,
      title: i === 69 ? longText : `条目 ${i}`,
      at: `2026-01-${String((i % 28) + 1).padStart(2, '0')}T00:00:00Z`,
      meetingId: null,
      reviewReason: null,
    })).map((n, i) => ({
      ...n,
      at: new Date(Date.UTC(2026, 0, 1 + i)).toISOString(),
    }));
    const p = makeProjection(nodes);
    const packet = buildStorylineAskPacket({
      ws: WS,
      scope: null,
      actor: 'u1',
      p,
      line: p.lines[0],
      goal: '',
      ledger: [],
    });
    expect(packet.totalMembers).toBe(70);
    expect(packet.truncated).toBe(true);
    expect(packet.items).toHaveLength(STORYLINE_ASK_MAX_ITEMS);
    expect(packet.items[0].source.id).toBe('doc-10');
    expect(packet.items.at(-1)!.source.id).toBe('doc-69');
    expect(packet.items.at(-1)!.text.length).toBe(STORYLINE_ASK_MAX_EXCERPT);
    expect(packet.items[0].id).toBe(1);
    expect(packet.items.at(-1)!.id).toBe(60);
  });
});

describe('storylineAsk routes', () => {
  it('拒绝 API key 身份', async () => {
    const app = await buildApp('api-key');
    expect((await app.inject(`/storylines/line-a/ask-context?workspaceId=${WS}`)).statusCode).toBe(403);
    expect(
      (
        await app.inject({
          method: 'POST',
          url: `/storylines/line-a/ask?workspaceId=${WS}`,
          payload: { confirmed: true, revision: 'a'.repeat(64), question: 'hi' },
        })
      ).statusCode,
    ).toBe(403);
  });

  it('GET 返回材料预览且不触发外发或模型调用', async () => {
    const app = await buildApp();
    const res = await app.inject(`/storylines/line-a/ask-context?workspaceId=${WS}`);
    expect(res.statusCode).toBe(200);
    const body = res.json();
    expect(body.data.enabled).toBe(true);
    expect(body.data.facts).toHaveLength(4);
    expect(body.data.revision).toMatch(/^[a-f0-9]{64}$/);
    expect(body.meta).toBeTruthy();
    expect(mocks.gate).not.toHaveBeenCalled();
    expect(mocks.runFocusedAsk).not.toHaveBeenCalled();
  });

  it('POST 校验确认标志、版本号、外发门禁并按 SSE 流式返回', async () => {
    const app = await buildApp();
    const ctxRes = await app.inject(`/storylines/line-a/ask-context?workspaceId=${WS}`);
    const revision = ctxRes.json().data.revision;

    const bad = await app.inject({
      method: 'POST',
      url: `/storylines/line-a/ask?workspaceId=${WS}`,
      payload: { confirmed: false, revision, question: '现状？' },
    });
    expect(bad.statusCode, bad.body).toBe(400);

    expect(
      (
        await app.inject({
          method: 'POST',
          url: `/storylines/line-a/ask?workspaceId=${WS}`,
          payload: { confirmed: true, revision: '0'.repeat(64), question: '现状？' },
        })
      ).statusCode,
    ).toBe(409);

    mocks.gate.mockResolvedValueOnce({ allowed: false, auditId: null });
    expect(
      (
        await app.inject({
          method: 'POST',
          url: `/storylines/line-a/ask?workspaceId=${WS}`,
          payload: { confirmed: true, revision, question: '现状？' },
        })
      ).statusCode,
    ).toBe(403);
    expect(mocks.runFocusedAsk).not.toHaveBeenCalled();

    const ok = await app.inject({
      method: 'POST',
      url: `/storylines/line-a/ask?workspaceId=${WS}`,
      payload: { confirmed: true, revision, question: '现状？', history: [] },
    });
    expect(ok.statusCode).toBe(200);
    expect(ok.body).toContain('event: meta');
    expect(ok.body).toContain('event: content');
    expect(ok.body).toContain('材料 #1');
    expect(ok.body).toContain('event: done');
    expect(mocks.gate.mock.calls[1][1]).toMatchObject({
      channel: 'document_enrichment',
      destination: 'content_library/storyline-ask',
      humanConfirmed: true,
      confirmedBy: 'user-1',
    });
    expect(mocks.gate.mock.calls[1][1].items.every((i: any) => i.confidentiality === 'secret')).toBe(true);
    const stdin = mocks.runFocusedAsk.mock.calls[0][0].stdin;
    expect(stdin).not.toContain(M1);
    expect(stdin).not.toContain('doc-ok');

    mocks.runFocusedAsk.mockResolvedValueOnce({ status: 'busy' });
    const busy = await app.inject({
      method: 'POST',
      url: `/storylines/line-a/ask?workspaceId=${WS}`,
      payload: { confirmed: true, revision, question: '现状？', history: [] },
    });
    expect(busy.statusCode).toBe(200);
    expect(busy.body).toContain('event: error');
    expect(busy.body).toContain('问正在处理其他会话');
  });
});
