/** P6.18「问」：候选回答者与流式追问接口 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { EventEmitter } from 'node:events';
import Fastify from 'fastify';

vi.mock('../../../src/middleware/auth.js', () => ({ authenticate: async () => undefined }));
const spawnMock = vi.fn();
vi.mock('node:child_process', () => ({ spawn: (...a: unknown[]) => spawnMock(...a) }));

import { registerMeetingAskRoutes } from '../../../src/modules/meeting-notes/routes/meetingAsk.js';

const WS = '61307c1b-f493-45d2-803d-1250ad26c14c';
const MID = '76b75639-a1af-4de2-a9e3-c6424b8b14f3';
const query = vi.fn();
const meetingRow = {
  title: '代发汇报', meeting_date: '2026-12-09',
  content: '说话人1：先看代发数据。\n说话人4：饭卡场景成本算不下来。\n说话人1：好的。',
  analysis: { participants: [
    { id: 'p-1', name: '姜斌', rawLabel: '说话人1', confirmedPersonId: null },
    { id: '说话人4', name: '网金条线汇报人', role: '支付场景', rawLabel: '说话人4' },
  ] },
};

function fakeProc(lines: string[], code = 0) {
  const p: any = new EventEmitter();
  p.stdout = new EventEmitter(); p.stderr = new EventEmitter();
  let input = '';
  p.stdin = { end: (s: string) => { input = s; setTimeout(() => {
    for (const l of lines) p.stdout.emit('data', Buffer.from(l + '\n'));
    p.emit('close', code);
  }, 0); } };
  p.kill = vi.fn();
  p.input = () => input;
  return p;
}

async function app(auth: object = { via: 'session', workspace: { id: WS } }) {
  const a = Fastify();
  a.addHook('onRequest', async (req) => { (req as unknown as { auth: object }).auth = auth; });
  registerMeetingAskRoutes(a, { engine: { deps: { db: { query } } } } as never);
  await a.ready();
  return a;
}

describe('会议「问」接口', () => {
  beforeEach(() => { query.mockReset(); spawnMock.mockReset(); });

  it('API key 无工作区 403；非法 id 400；会议不在本工作区 404', async () => {
    expect((await (await app({ via: 'api-key' })).inject({ method: 'GET', url: `/meetings/${MID}/ask/respondents` })).statusCode).toBe(403);
    const a = await app();
    expect((await a.inject({ method: 'GET', url: '/meetings/x/ask/respondents' })).statusCode).toBe(400);
    query.mockResolvedValue({ rows: [] });
    expect((await a.inject({ method: 'GET', url: `/meetings/${MID}/ask/respondents` })).statusCode).toBe(404);
  });

  it('候选回答者带本场发言段数', async () => {
    query.mockImplementation(async (sql: string) => (String(sql).includes('v_mn_meeting') ? { rows: [meetingRow] } : { rows: [] }));
    const res = await (await app()).inject({ method: 'GET', url: `/meetings/${MID}/ask/respondents` });
    expect(res.statusCode).toBe(200);
    const body = res.json();
    expect(body.participants.find((p: any) => p.id === '说话人4').turnCount).toBe(1);
    expect(body.turnCount).toBe(3);
  });

  it('参与者模拟：流式返回内容，原文进 system 文件，cwd 不是仓库', async () => {
    query.mockImplementation(async (sql: string) => (String(sql).includes('v_mn_meeting') ? { rows: [meetingRow] } : { rows: [] }));
    let proc: any;
    spawnMock.mockImplementation((_bin: string, args: string[], opts: any) => {
      expect(args).toContain('--system-prompt-file');
      expect(args).toContain('--no-session-persistence');
      expect(opts.cwd).not.toContain('content-pipeline');
      proc = fakeProc([
        JSON.stringify({ type: 'stream_event', event: { type: 'content_block_delta', delta: { type: 'text_delta', text: '成本是关键' } } }),
        JSON.stringify({ type: 'result', subtype: 'success', usage: {} }),
      ]);
      return proc;
    });
    const res = await (await app()).inject({
      method: 'POST', url: `/meetings/${MID}/ask/stream`,
      payload: { question: '你怎么看饭卡？', respondent: { kind: 'participant', id: '说话人4' }, focus: { kind: 'tension', title: 'T1', turns: [2] } },
    });
    expect(res.statusCode).toBe(200);
    expect(res.body).toContain('"simulated":true');
    expect(res.body).toContain('成本是关键');
    expect(res.body).toContain('event: done');
    expect(proc.input()).toContain('【模拟】');
    expect(proc.input()).toContain('#T2 说话人4');
    const saved = query.mock.calls.find(([sql]) => String(sql).includes('INSERT INTO mn_asks'));
    expect(saved?.[1]).toEqual([WS, MID, null, '你怎么看饭卡？', 'T1', 'participant', '说话人4', '网金条线汇报人', true, '成本是关键']);
  });

  it('出错或没有回答的追问不存档', async () => {
    query.mockImplementation(async (sql: string) => (String(sql).includes('v_mn_meeting') ? { rows: [meetingRow] } : { rows: [] }));
    const delta = JSON.stringify({ type: 'stream_event', event: { type: 'content_block_delta', delta: { type: 'text_delta', text: '半句' } } });
    const a = await app();
    for (const [lines, code] of [[[delta], 1], [[delta, JSON.stringify({ type: 'result', is_error: true })], 0], [[JSON.stringify({ type: 'result', subtype: 'success' })], 0]] as const) {
      spawnMock.mockImplementationOnce(() => fakeProc([...lines], code));
      const res = await a.inject({ method: 'POST', url: `/meetings/${MID}/ask/stream`, payload: { question: 'q', respondent: { kind: 'meeting' } } });
      expect(res.statusCode).toBe(200);
    }
    expect(query.mock.calls.some(([sql]) => String(sql).includes('INSERT INTO mn_asks'))).toBe(false);
  });

  it('参数不对 400；回答者不存在 404', async () => {
    query.mockImplementation(async (sql: string) => (String(sql).includes('v_mn_meeting') ? { rows: [meetingRow] } : { rows: [] }));
    const a = await app();
    expect((await a.inject({ method: 'POST', url: `/meetings/${MID}/ask/stream`, payload: {} })).statusCode).toBe(400);
    expect((await a.inject({ method: 'POST', url: `/meetings/${MID}/ask/stream`, payload: { question: 'q', respondent: { kind: 'x' } } })).statusCode).toBe(400);
    expect((await a.inject({ method: 'POST', url: `/meetings/${MID}/ask/stream`, payload: { question: 'q', respondent: { kind: 'participant', id: '00000000-0000-4000-8000-000000000000' } } })).statusCode).toBe(404);
    expect(spawnMock).not.toHaveBeenCalled();
  });

  it('名单外的名字（纪要待办负责人）按本场提及模拟，不再 404；原文说话人补进候选', async () => {
    const row = { ...meetingRow, analysis: { participants: [] } };
    query.mockImplementation(async (sql: string) => (String(sql).includes('v_mn_meeting') ? { rows: [row] } : { rows: [] }));
    spawnMock.mockImplementation(() => fakeProc([JSON.stringify({ type: 'result', subtype: 'success', usage: {} })]));
    const a = await app();
    const list = (await a.inject({ method: 'GET', url: `/meetings/${MID}/ask/respondents` })).json();
    expect(list.participants.map((p: any) => p.id)).toEqual(expect.arrayContaining(['说话人1', '说话人4']));
    const res = await a.inject({ method: 'POST', url: `/meetings/${MID}/ask/stream`, payload: { question: 'q', respondent: { kind: 'participant', id: '一帆' } } });
    expect(res.statusCode).toBe(200);
    expect(res.body).toContain('"name":"一帆"');
  });
});
