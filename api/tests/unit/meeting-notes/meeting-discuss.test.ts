/** 研讨：「问」的多轮版（迁移 059） */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { EventEmitter } from 'node:events';
import Fastify from 'fastify';

vi.mock('../../../src/middleware/auth.js', () => ({ authenticate: async () => undefined }));
const spawnMock = vi.fn();
vi.mock('node:child_process', () => ({ spawn: (...a: unknown[]) => spawnMock(...a) }));

import { registerMeetingDiscussRoutes, parseDiscussBody } from '../../../src/modules/meeting-notes/routes/meetingDiscuss.js';
import { discussSystemPrompt, discussTurnPrompt } from '../../../src/modules/meeting-notes/ask/discussPrompt.js';

const WS = '61307c1b-f493-45d2-803d-1250ad26c14c';
const DID = '0b6a3c55-7c9e-4f43-9d55-6c1e2d0a1b2c';
const query = vi.fn();
const note = { kind: 'note', origin: '日报', title: '贴息收官', text: '贴息 12 月 31 日收官，建议集中冲刺投放。' };
const experts = [{ kind: 'expert', expertId: 'bank-10' }, { kind: 'expert', expertId: 'e13-03' }];

function fakeProc(text: string | null, code = 0) {
  const p: any = new EventEmitter();
  p.stdout = new EventEmitter(); p.stderr = new EventEmitter();
  let input = '';
  p.stdin = { end: (s: string) => { input = s; setTimeout(() => {
    if (text) p.stdout.emit('data', Buffer.from(JSON.stringify({ type: 'stream_event', event: { type: 'content_block_delta', delta: { type: 'text_delta', text } } }) + '\n'));
    p.emit('close', code);
  }, 0); } };
  p.kill = vi.fn();
  p.input = () => input;
  return p;
}

async function app() {
  const a = Fastify();
  a.addHook('onRequest', async (req) => { (req as unknown as { auth: object }).auth = { via: 'session', workspace: { id: WS }, user: { id: 'u1' } }; });
  registerMeetingDiscussRoutes(a, { engine: { deps: { db: { query } } } } as never);
  await a.ready();
  return a;
}

const persona = (name: string) => ({ kind: 'expert' as const, name, brief: name + '的设定' });

describe('研讨请求校验', () => {
  it('议题、材料、回答者都要合法', () => {
    expect(parseDiscussBody({})).toBe('缺少研讨议题');
    expect(parseDiscussBody({ topic: 't', source: { kind: 'meeting', meetingId: 'x' } })).toBe('会议 id 不合法');
    expect(parseDiscussBody({ topic: 't', source: { kind: 'note', title: 'a' } })).toBe('研讨材料缺少标题或正文');
    expect(parseDiscussBody({ topic: 't', source: note, respondents: [] })).toBe('回答者不合法');
    expect(parseDiscussBody({ topic: 't', source: note, respondents: [experts[0], experts[0]] })).toBe('回答者需为 1–4 位且不重复');
    expect(parseDiscussBody({ topic: 't', source: note, respondents: [{ kind: 'meeting' }] })).toBe('非会议材料只能请专家或花名册里的人');
    expect(parseDiscussBody({ topic: ' 贴息 ', source: note, respondents: experts, lead: 'bank-10', rounds: 7 }))
      .toMatchObject({ topic: '贴息', rounds: 3, lead: 'bank-10', source: { kind: 'note', origin: '日报' } });
  });
});

describe('研讨提示词', () => {
  const material = { kind: 'note' as const, origin: '日报', title: '贴息收官', text: '原文' };
  const prior = [
    { round: 1, name: '一一', text: '先冲刺' },
    { round: 1, name: '风控守门员', text: '注意退坡' },
    { round: 2, name: '一一', text: '退坡可控' },
  ];
  it('材料进 system；第 2 轮只看别人的第一轮与自己的第一轮', () => {
    expect(discussSystemPrompt(material)).toContain('# 研讨材料（日报）：贴息收官');
    const r1 = discussTurnPrompt({ material, persona: persona('一一'), topic: '要不要冲刺', round: 1, prior: [] });
    expect(r1).toContain('事实只能来自研讨材料');
    expect(r1).toContain('最没把握的一点');
    const r2 = discussTurnPrompt({ material, persona: persona('一一'), topic: '要不要冲刺', round: 2, prior: prior.slice(0, 2) });
    expect(r2).toMatch(/## 第一轮各方观点\n【风控守门员】注意退坡/);
    expect(r2).toMatch(/## 你自己第一轮的观点\n【一一】先冲刺/);
  });
  it('第 3 轮带全部记录并按四节归纳；没有主理专家时以中立主持归纳', () => {
    const r3 = discussTurnPrompt({ material, persona: { kind: 'meeting', name: '研讨主持', brief: '' }, topic: 't', round: 3, prior });
    expect(r3).toContain('立场中立');
    expect(r3).toContain('### 第 2 轮\n【一一】退坡可控');
    for (const h of ['### 结论', '### 分歧', '### 待验证的前提', '### 下一步']) expect(r3).toContain(h);
  });
});

describe('研讨接口', () => {
  beforeEach(() => { query.mockReset(); spawnMock.mockReset(); });

  it('两位专家三轮：逐位流式、每轮存档、主理人归纳写回研讨', async () => {
    query.mockImplementation(async (sql: string, params: unknown[]) => {
      if (sql.includes('FROM expert_profiles')) return { rows: [{ expert_id: params[0], name: params[0] === 'bank-10' ? '一一' : '风控守门员', persona: {}, display_metadata: {} }] };
      if (sql.includes('INSERT INTO mn_discussions')) return { rows: [{ id: DID }] };
      return { rows: [] };
    });
    const answers = ['先冲刺', '注意退坡', '退坡可控', '冲刺要设上限', '### 结论\n设上限冲刺'];
    const procs: any[] = [];
    spawnMock.mockImplementation(() => { const p = fakeProc(answers[procs.length]); procs.push(p); return p; });
    const res = await (await app()).inject({ method: 'POST', url: '/discuss/stream', payload: { topic: '要不要冲刺', source: note, respondents: experts, lead: 'bank-10' } });
    expect(res.statusCode).toBe(200);
    expect(res.body.indexOf('event: discussion')).toBeLessThan(res.body.indexOf('先冲刺'));
    expect(res.body).toContain('"round":2,"name":"风控守门员"');
    expect(res.body).toContain(`"id":"${DID}","state":"done"`);
    expect(procs).toHaveLength(5);
    expect(procs[3].input()).toContain('【一一】先冲刺');
    expect(procs[4].input()).toContain('以专家「一一」的视角');
    const saved = query.mock.calls.filter(([sql]) => String(sql).includes('INSERT INTO mn_asks')).map(([, p]) => [p[7], p[9], p[10], p[11]]);
    expect(saved).toEqual([['一一', '先冲刺', DID, 1], ['风控守门员', '注意退坡', DID, 1], ['一一', '退坡可控', DID, 2], ['风控守门员', '冲刺要设上限', DID, 2]]);
    const done = query.mock.calls.find(([sql]) => String(sql).includes('UPDATE mn_discussions'));
    expect(done?.[1]).toEqual([DID, WS, 'done', '### 结论\n设上限冲刺']);
  });

  it('某位回答失败时报错并继续；只有一位回答者时跳过交叉质疑', async () => {
    query.mockImplementation(async (sql: string, params: unknown[]) => {
      if (sql.includes('FROM expert_profiles')) return { rows: [{ expert_id: params[0], name: String(params[0]), persona: {}, display_metadata: {} }] };
      if (sql.includes('INSERT INTO mn_discussions')) return { rows: [{ id: DID }] };
      return { rows: [] };
    });
    spawnMock.mockImplementationOnce(() => fakeProc(null, 1)).mockImplementationOnce(() => fakeProc('归纳'));
    const res = await (await app()).inject({ method: 'POST', url: '/discuss/stream', payload: { topic: 't', source: note, respondents: [experts[0]], rounds: 3 } });
    expect(res.body).toContain('"ok":false');
    expect(res.body).toContain('claude exit 1');
    // 第 1 轮唯一回答失败：没有可归纳的内容，研讨记为失败
    expect(spawnMock).toHaveBeenCalledTimes(1);
    expect(query.mock.calls.find(([sql]) => String(sql).includes('UPDATE mn_discussions'))?.[1]).toEqual([DID, WS, 'failed', null]);
  });

  it('参数不对 400；回答者不存在 404，都不占名额也不调用模型', async () => {
    query.mockResolvedValue({ rows: [] });
    const a = await app();
    expect((await a.inject({ method: 'POST', url: '/discuss/stream', payload: { topic: 't' } })).statusCode).toBe(400);
    expect((await a.inject({ method: 'POST', url: '/discuss/stream', payload: { topic: 't', source: note, respondents: experts } })).statusCode).toBe(404);
    expect(spawnMock).not.toHaveBeenCalled();
  });

  it('读取研讨记录限定在本工作区', async () => {
    query.mockResolvedValueOnce({ rows: [] });
    const a = await app();
    expect((await a.inject({ method: 'GET', url: `/discuss/${DID}` })).statusCode).toBe(404);
    expect(query.mock.calls[0][1]).toEqual([DID, WS]);
    query.mockResolvedValueOnce({ rows: [{ id: DID, topic: 't', state: 'done' }] }).mockResolvedValueOnce({ rows: [{ round: 1, respondent_name: '一一', answer: 'a' }] });
    const body = (await a.inject({ method: 'GET', url: `/discuss/${DID}` })).json();
    expect(body.turns).toHaveLength(1);
  });
});
