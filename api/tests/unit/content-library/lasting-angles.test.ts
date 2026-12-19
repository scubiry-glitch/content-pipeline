import { expect, it } from 'vitest';
import { lastingAngles } from '../../../src/modules/content-library/storylines/lastingAngles.js';
import type { Track } from '../../../src/modules/content-library/storylines/perspectives.js';

const track = (key: string, text: string, family = key, project = 'p'): Track => ({
  key,
  label: '甲 · ' + key,
  lastAt: null,
  facts: [
    {
      id: 'decision:' + key,
      meetingId: key,
      family,
      project,
      projectName: '甲',
      turn: 2,
      text,
      agenda: '设备验收标准',
      kind: 'decision',
      state: 'current',
    },
  ],
});
const a = track('抽样', '设备验收标准沿用两轮抽样'),
  b = track('付款', '设备验收标准关联尾款支付'),
  c = track('返修', '返修后复核设备验收标准');
const run = (ts: Track[], ids?: Set<string>, scope: string | null = null) =>
  lastingAngles('ws', scope, ts, ids);
it('跨会归纳稳定业务对象，按命中的事实阅读，新增、撤回、范围与顺序可重算', () => {
  const t = { ...a, facts: [...a.facts, ...track('停车', '园区停车免费').facts] };
  const angle = run([t, b, c])[0];
  expect(angle.title).toContain('设备验收');
  expect(angle.meetings).toBe(3);
  expect(angle.matches.map((m) => m.text)).not.toContain('园区停车免费');
  expect(run([c, b, t])[0]).toEqual(angle);
  const earlier = run([a, b], new Set([angle.id])).find((x) => x.id === angle.id);
  expect(earlier).toMatchObject({ recommended: false, count: 2 });
  expect(earlier?.version).not.toBe(angle.version);
  expect(run([a, b, c], undefined, 's')[0].id).not.toBe(angle.id);
  expect(run([a, b, c], undefined, 's')[0].version).toBeDefined();
});
it('同场副本、复述、项目冲突、多归属、旧决定、无引文和归档均不能增加声量', () => {
  const same = { ...c, facts: [{ ...c.facts[0], family: '抽样' }] };
  expect(run([a, same, b])).toHaveLength(1);
  for (const bad of [
    { family: '抽样' },
    { project: 'other' },
    { state: 'superseded' },
    { turn: 0 },
    { state: 'withdrawn' },
    { text: a.facts[0].text },
  ]) {
    expect(run([a, same, { ...b, facts: [{ ...b.facts[0], ...bad }] }])).toEqual([]);
  }
  expect(run([a, same, b, { ...b, key: '副本' }])).toEqual([]);
  expect(run([a, same, { ...b, archived: true }])).toEqual([]);
  expect(run([{ ...a, facts: [...a.facts, ...b.facts, ...c.facts] }])).toEqual([]);
});

import { prepareReview, applyReview } from '../../../src/modules/content-library/storylines/angleReview.js';
it('模型只能在所见的跨会、跨线证据内归纳，越界、重复和捏造标题不接受', () => {
  const input = run([a, b, c]),
    review = prepareReview('secret-workspace', null, input)!;
  const pick = { candidate: 1, title: '设备验收与付款', question: '验收结果如何影响尾款？', keep: [1, 2, 3] };
  const apply = (x: object[]) => applyReview(review, JSON.stringify({ picks: x }));
  expect(review.input.prompt).not.toContain('secret-workspace');
  expect(review.input.prompt).not.toContain('decision:');
  expect(apply([pick])[0]).toMatchObject({ id: input[0].id, question: pick.question, meetings: 3 });
  expect(apply([])).toEqual([]);
  const second = { ...input[0], id: 'fallback' };
  const batch = prepareReview('ws', null, [input[0], second])!;
  expect(
    applyReview(
      batch,
      JSON.stringify({ picks: [pick, { ...pick, candidate: 2, title: '设备验收阶段', keep: [1, 2] }] }),
    ),
  ).toEqual(apply([pick]));
  for (const wrong of [
    { candidate: 2 },
    { keep: [1, 1] },
    { keep: [1, 8] },
    { keep: [1] },
    { title: '海外股票交易' },
  ]) {
    expect(() => apply([{ ...pick, ...wrong }])).toThrow();
  }
  expect(() => apply([pick, pick])).toThrow();
  expect(prepareReview('secret-workspace', 'other', input)!.input.revision).not.toBe(review.input.revision);
});
it('重复同一个宽泛词，或不同议题的孤立动作，不形成稳定视角', () => {
  const rows = [a, b, c].map((t, i) => ({
    ...t,
    facts: [{ ...t.facts[0], agenda: ['服务保障', '服务管理', '服务计划'][i], text: '服务安排' + i }],
  }));
  expect(run(rows)).toEqual([]);
});
it('旧议题只进历史，不占用近期候选和模型额度，固定引用仍可解析', () => {
  const past = [a, b, c].map((t) => ({ ...t, facts: t.facts.map((f) => ({ ...f, at: '2026-05-01' })) }));
  const recent = {
    ...track('进场', '工人进场'),
    facts: [{ ...a.facts[0], id: 'new', agenda: '工程排班', text: '确认工程排班', at: '2026-12-01' }],
  };
  const [old] = run([...past, recent]);
  expect(old).toMatchObject({ historical: true, recommended: false });
  expect(prepareReview('ws', null, [old])).toBeUndefined();
  expect(run(past)[0].id).toEqual(old.id);
});
