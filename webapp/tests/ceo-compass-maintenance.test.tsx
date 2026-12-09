import React from 'react';
import { MemoryRouter } from 'react-router-dom';
import { act, create } from 'react-test-renderer';
import { afterEach, expect, it, vi } from 'vitest';
import { SayDoAudit } from '../src/apps/ceo/rooms/Compass/SayDoAudit';
import { LineTargets } from '../src/apps/ceo/rooms/Compass/LineTargets';
import { ceoPlanningApi, type CeoOkrCoverageView } from '../src/apps/ceo/planning/planningApi';

afterEach(() => { vi.unstubAllGlobals(); vi.restoreAllMocks(); });
const json = (data: unknown, status = 200) => new Response(JSON.stringify(data), { status });

it('无对账报告时也能从本区 OKR 创建第一条主线，失败保留输入，重试沿用请求 ID', async () => {
  const name = '提升客户经理服务效率';
  vi.spyOn(ceoPlanningApi, 'getOkrCoverage').mockResolvedValue({
    objectives: [{ objectiveId: 'O1', objectiveTitle: name, totalKrs: 3 }], summary: { totalObjectives: 1, totalKrs: 3 },
  } as CeoOkrCoverageView);
  const posts: Array<{ name: string; requestId: string }> = [];
  const line = { id: 'l1', name, kind: 'main', status: 'active', editable: true };
  vi.stubGlobal('fetch', vi.fn(async (url: string, init?: RequestInit) => {
    if (url.endsWith('/say-do')) return json({ audit: null });
    if (url.endsWith('/line-targets')) return json({ revision: null, targets: {} });
    if (init?.method === 'POST') {
      posts.push(JSON.parse(String(init.body)));
      return posts.length === 1 ? json({ error: '暂时不可用' }, 503) : json({ ok: true, id: line.id });
    }
    return json({ items: posts.length >= 2 ? [line] : [] });
  }));
  let root!: ReturnType<typeof create>;
  await act(async () => { root = create(<MemoryRouter><SayDoAudit /></MemoryRouter>); });
  const pick = root.root.findAllByType('button').find(b => b.children.includes('选为主线'))!;
  act(() => pick.props.onClick());
  const submit = () => root.root.findByType('form').props.onSubmit({ preventDefault() {} });
  await act(async () => submit());
  expect(root.root.findByProps({ role: 'alert' }).children.join('')).toContain('暂时不可用');
  expect(root.root.findByProps({ placeholder: '输入战略线名称' }).props.value).toBe(name);
  await act(async () => submit());
  expect(posts[0].requestId).toBeTruthy();
  expect(posts[1]).toEqual(posts[0]);
  expect(root.root.findByProps({ className: 'recent' }).children[0]).toMatchObject({ type: 'span' });
  expect(root.root.findByProps({ placeholder: '输入战略线名称' }).props.value).toBe('');
  act(() => root.unmount());
});

it('主线间按已知时长对比，旧报告按场次估算，目标留空与 0 分开，超额禁止保存', async () => {
  const calls: RequestInit[] = [];
  vi.stubGlobal('fetch', vi.fn(async (_: string, init?: RequestInit) => {
    if (init?.method === 'PUT') { calls.push(init); return json({ ok: true, plan: { revision: 'next', targets: { a: 0, b: 70 } } }); }
    return json({ revision: null, targets: {} });
  }));
  const lines = [{ id: 'a', name: '主线甲' }, { id: 'b', name: '主线乙' }];
  const audit = { generatedAt: '2026-12-01', windowWeeks: 12, lines: lines.map((l, i) =>
    ({ ...l, kind: 'main', meetings: 1, share: 0.1, minutes: i === 0 ? 30 : 90, timedMeetings: 1 })) };
  let root!: ReturnType<typeof create>;
  await act(async () => { root = create(<LineTargets lines={lines} audit={audit} />); });
  expect(JSON.stringify(root.toJSON())).toContain('75%');
  const input = (name: string, value: string) => root.root.findByProps({ 'aria-label': name + '的目标占比' }).props.onChange({ target: { value } });
  act(() => { input('主线甲', '80'); input('主线乙', '70'); });
  expect(root.root.findByType('button').props.disabled).toBe(true);
  act(() => input('主线甲', '0'));
  await act(async () => root.root.findByType('button').props.onClick());
  expect(JSON.parse(String(calls[0].body))).toEqual({ revision: null, targets: { a: 0, b: 70 } });
  act(() => root.update(<LineTargets lines={lines} audit={{ ...audit, lines: audit.lines.map(l => ({ ...l, minutes: undefined, timedMeetings: undefined })) }} />));
  expect(JSON.stringify(root.toJSON())).toContain('50%');
  expect(JSON.stringify(root.toJSON())).toContain('按会议场次估算');
  act(() => root.unmount());
});
