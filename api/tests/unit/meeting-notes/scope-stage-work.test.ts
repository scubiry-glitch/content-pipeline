import { it, expect } from 'vitest';
import { fixture } from '../../../experiments/scope/meeting-work-fixture.js';
import { workCaseStudy, workRetrieval } from '../../../experiments/scope/meeting-work-cases.js';
import {
  workCase,
  inferWork,
  resolveWork,
  type WorkDoc,
  type WorkInput,
} from '../../../src/modules/meeting-notes/scope/stageWork.js';
const doc = (id: string, when: string, quote: string): WorkDoc => ({
  workspace: 'w',
  id,
  when,
  title: '进度',
  text: '发言内容 ' + quote,
  goals: ['如期交付'],
  nodes: [
    {
      key: 'key-' + id,
      kind: 'mn.commitment',
      sourceText: '移交',
      quote,
      actor: 'hidden-person',
      originalAction: true,
    },
  ],
});
const a = doc('a', '1', '交付灯塔的图纸'),
  b = doc('b', '2', '周五复核灯塔的图纸'),
  c = doc('c', '3', '蓝泉确认图纸已验收');
const p = {
  workspace: 'w',
  id: 'private-id',
  kind: 'project' as const,
  status: 'active',
  createdAt: '2',
  name: '海事工程',
};
const input: WorkInput = { workspace: 'w', docs: [a, b, c], catalog: [p], deny: new Set() };
const prepare = (d: WorkDoc, first = true, change: Partial<WorkInput> = {}) =>
  workCase({ ...input, ...change }, d.id, ['a', 'b', 'c'], first);
const seed = { at: 'T1', kind: 'project', start: '灯塔图纸交付' };
const continuation = { at: 'T1', kind: 'project', same: 'H1.1' };
const pick = { at: 'T1', kind: 'project', pick: 'S1' };
const answer = (meeting: string, ...decisions: unknown[]) => ({ meeting, raw: JSON.stringify(decisions) });
const replay = (answers: ReturnType<typeof answer>[], change: Partial<WorkInput> = {}, first = true) => {
  const cases = [a, b, c].map((d) => prepare(d, first, change));
  return resolveWork(cases, answers);
};
it('hides future or simultaneous meetings, membership and persistent IDs, keeping actor identity local', () => {
  const x = prepare(b);
  expect(x.request.history).toHaveLength(1);
  expect(x.request.catalog).toHaveLength(0);
  expect(x.request.current.facts[0].person).toEqual(x.request.history[0].facts[0].person);
  expect(JSON.stringify(x.request)).not.toMatch(/private-id|hidden-person|key-a|蓝泉/);
  expect(prepare(b, false).request.catalog).toHaveLength(1);
  expect(prepare(b, false).request.history).toHaveLength(2);
});
it('removes same-family and foreign sources before assigning handles, including duplicate bodies', () => {
  for (const other of [
    { ...a, family: 'b' },
    { ...a, text: b.text },
    { ...a, workspace: 'other' },
    { ...a, when: '2' },
  ]) {
    expect(prepare(b, true, { docs: [other, b] }).request.history).toHaveLength(0);
  }
  expect(() => prepare(b, true, { docs: [a] })).toThrow();
});
it('returns independent source evidence for each item and never accepts a stale or fabricated quote as a Stage fact', () => {
  const changed = { ...b, nodes: [{ ...b.nodes[0], quote: 'untraceable' }] };
  const packet = prepare(b, true, { docs: [a, changed] });
  expect(JSON.stringify(packet.request)).not.toContain('untraceable');
  expect(packet.request.current.facts[0].kind).toBe('excerpt');
  expect(prepare(b).request.current.facts[0].kind).toBe('mn.commitment');
});
it('requires a second independent source to confirm a new group without rewriting the first result', () => {
  const rows = [answer('a', seed), answer('b', continuation)];
  const first = replay(rows);
  expect(first.picks.map((t) => t.meeting)).toEqual(['b']);
  expect(first.pending).toBe(1);
  const back = replay(rows, {}, false);
  expect(back.picks.map((t) => t.meeting).sort()).toEqual(['a', 'b']);
  expect(back.picks[0].origin).toEqual(back.picks[1].origin);
  expect(back.picks[0].novel).toBe(true);
});
it('never lets an unrelated action inherit a project from its meeting', () => {
  const multi = {
    ...a,
    text: a.text + '；印制画册',
    nodes: [...a.nodes, { ...a.nodes[0], key: 'second', quote: '印制画册' }],
  };
  const r = replay([answer('a', seed), answer('b', { ...continuation, same: 'H1.2' })], {
    docs: [multi, b, c],
  });
  expect(r.picks).toEqual([]);
});
it('prevents using cycles, missing pointers, fabricated IDs, injected commands, or multiple actions per output', () => {
  for (const response of [
    [{ ...pick, pick: 'S2' }],
    [{ ...pick, at: 'T9' }],
    [{ ...seed, ...pick }],
    [{ ...pick, command: 'bind' }],
    [{ ...pick, at: 'H1.1' }],
  ]) {
    expect(replay([answer('c', ...response)]).picks).toEqual([]);
  }
  expect(replay([answer('a', continuation), answer('b', continuation)], {}, false).picks).toEqual([]);
  expect(replay([{ meeting: 'c', raw: 'broken' }]).picks).toEqual([]);
});
it('applies explicit exclusions and reserved names to every target, even through a work link', () => {
  const rows = [answer('a', pick), answer('b', continuation)];
  const r = replay(rows, { deny: new Set(['b:private-id']) }, false);
  expect(r.picks.map((t) => t.meeting)).toEqual(['a']);
  for (const status of ['active', 'blocked']) {
    const catalog = [{ ...p, status, name: seed.start }];
    expect(replay([answer('a', seed), answer('b', continuation)], { catalog }, false).picks).toHaveLength(0);
  }
});
it('keeps project and client independent and rejects invented organization names', () => {
  const start = { at: 'T1', kind: 'client', start: '北风' };
  expect(replay([answer('c', pick, start)]).picks.map((t) => t.kind)).toEqual(['project']);
  expect(replay([answer('c', start)]).pending).toBe(0);
  expect(replay([answer('c', { ...start, start: '蓝泉' })]).pending).toBe(1);
});
it('does not turn competing project choices into a single winning vote', () => {
  const catalog = [p, { ...p, id: 'another', name: 'other' }];
  expect(replay([answer('c', pick, { ...pick, pick: 'S2' })], { catalog }).picks).toHaveLength(0);
});
it('fails closed on missing batch identity, cross-workspace reuse or duplicate submissions', () => {
  expect(() => resolveWork([prepare(a), prepare(a)], [])).toThrow();
  expect(() => resolveWork([prepare(a)], [answer('foreign', seed)])).toThrow();
  expect(() => resolveWork([prepare(a)], [answer('a', seed), answer('a', seed)])).toThrow();
});
it('does not propagate through a denied intermediate or a disputed project', () => {
  const next = { ...continuation, same: 'H2.1' };
  expect(
    replay(
      [answer('a', pick), answer('b', continuation), answer('c', next)],
      { deny: new Set(['b:private-id']) },
      false,
    ).picks.map((x) => x.meeting),
  ).toEqual(['a']);
  const multi = {
    ...a,
    text: a.text + '；印制画册',
    nodes: [...a.nodes, { ...a.nodes[0], key: 'second', quote: '印制画册' }],
  };
  const r = replay([answer('a', seed, pick), answer('b', continuation)], { docs: [multi, b, c] }, false);
  expect(r.picks).toEqual([]);
});
it('allows two independent client bindings on a single supported fact', () => {
  const catalog = ['one', 'two'].map((id) => ({ ...p, id, kind: 'client' as const }));
  const r = replay([answer('c', { ...pick, kind: 'client' }, { ...pick, kind: 'client', pick: 'S2' })], {
    catalog,
  });
  expect(r.picks).toHaveLength(2);
});
it('keeps all evidence references for independent choices on the same scope', () => {
  const multi = {
    ...a,
    text: a.text + '；印制画册',
    nodes: [...a.nodes, { ...a.nodes[0], key: 'second', quote: '印制画册' }],
  };
  const r = replay([answer('a', pick, { ...pick, at: 'T2' })], { docs: [multi, b, c] }, false);
  expect(r.picks).toHaveLength(1);
  expect(r.picks[0].evidence).toHaveLength(2);
});
const encode = async (xs: string[]) => xs.map(() => [[1, 0]]);
const ref = (meetingId: string, boundAt = '1') => ({ meetingId, scopeId: p.id, kind: p.kind, boundAt });
const sample = { ...input, refs: [ref('a'), ref('b'), ref('c')] };
it('measures catalog-free continuation separately from identified bindings without leaking labels', async () => {
  const r = await workCaseStudy({ ...sample, catalog: [{ ...p, createdAt: '9' }] }, encode);
  expect(r.first.work.beforeDirectory).toMatchObject({ total: 3, one: 2, five: 2 });
  expect(r.first.work.proposals.covered).toBe(0);
  expect(r.back.work.proposals.verified).toBe(3);
  expect(JSON.stringify(r)).not.toMatch(/private-id|灯塔|蓝泉|hidden-person/);
});
it('freezes the unlabelled shortlist before checking availability, later binding and rejection', async () => {
  const r = await workCaseStudy({ ...sample, refs: [ref('a', '4'), ref('b', '4'), ref('c', '4')] }, encode);
  expect(r.first.work.any.five).toBe(2);
  expect(r.first.work.proposals.covered).toBe(0);
  expect(r.back.work.proposals.verified).toBe(3);
  const veto = await workCaseStudy({ ...sample, deny: new Set(['c:private-id']) }, encode);
  // c is also the top source for a and b. Its rejected label must not be used in either direction.
  expect(veto.back.work.proposals.covered).toBe(0);
});
it('includes missing evidence and unreferenced cases but never encodes a different workspace', async () => {
  const r = await workCaseStudy(
    {
      ...sample,
      docs: [a, b, { ...c, text: '', nodes: [] }, { ...c, id: 'other', text: 'outside', workspace: 'x' }],
      refs: [ref('a')],
    },
    async (texts) => {
      expect(texts.join()).not.toContain('outside');
      return encode(texts);
    },
  );
  expect(r.size).toBe(3);
  expect(r.withoutFacts).toBe(1);
  expect(r.back.work.proposals.unknown).toBe(1);
});
it('checks the encoder batch and isolates same-meeting renditions even with different keys', async () => {
  await expect(workCaseStudy(sample, async () => [])).rejects.toThrow();
  const r = await workCaseStudy({ ...sample, docs: [a, { ...b, text: a.text }] }, encode);
  expect(r.back.work.any.five).toBe(0);
});
it('does not use the old analysis when it was created after arrival', () => {
  const packet = prepare(b, true, { written: new Map([['key-a', '3']]) });
  const prior = packet.request.history[0];
  expect(prior.facts[0].kind).toBe('excerpt');
  expect(prior.facts[0].person).toBeUndefined();
  expect(prior.goal).toBe('');
});
it('resolves a unique item in a meeting with two projects without copying the meeting label', () => {
  const multi = {
    ...a,
    text: a.text + '；印制画册',
    nodes: [...a.nodes, { ...a.nodes[0], key: 'second', quote: '印制画册' }],
  };
  const r = replay(
    [answer('a', seed, { ...pick, at: 'T2' }), answer('b', continuation)],
    { docs: [multi, b, c] },
    false,
  );
  expect(r.picks.map((x) => [x.meeting, x.novel])).toEqual([['b', true]]);
});
it('distinguishes a retrieved meeting from the exact prior Stage record and a raw quotation', async () => {
  const links = [
    { workspace: 'w', meeting: 'b', prior: 'a', target: 'key-a' },
    { workspace: 'outside', meeting: 'b', prior: 'a', target: 'key-a' },
  ];
  const r = await workCaseStudy({ ...sample, written: new Map([['key-a', '4']]), links }, encode);
  expect(r.first.work.links).toMatchObject({ total: 1, source: 1, node: 0, excerpt: 1 });
  expect(r.back.work.links).toMatchObject({ total: 1, source: 1, node: 1, excerpt: 0 });
});
it('compares the joint shortlist with single retrieval views at equal capacity', async () => {
  const r = await workCaseStudy(sample, encode);
  expect(r.first.joint.any.five).toBe(2);
  expect(r.first.joint.proposals.covered).toBe(1);
});
it('measures the independent history ceiling and extra context budget without offering the extra cases as decisions', async () => {
  const docs = Array.from({ length: 13 }, (_, i) => ({
    ...doc(String(i), String(i + 1).padStart(2, '0'), 'unique' + i),
    title: String(i),
  }));
  const r = await workCaseStudy({ ...sample, docs, refs: [ref('0'), ref('12')] }, encode);
  expect(r.first.budget.any).toEqual([0, 0, 1, 1]);
  expect(r.first.budget.project).toEqual([0, 0, 1, 1]);
  expect(r.first.joint.any.five).toBe(0);
  expect(r.first.joint.proposals.verified).toBe(0);
});
it('does not join an old citation to revised text with the same node key', () => {
  const edited = doc('a', '1', '改变后的其他任务');
  const result = resolveWork(
    [prepare(a, true, { docs: [edited, b] }), prepare(b)],
    [answer('a', seed), answer('b', continuation)],
  );
  expect(result.picks).toHaveLength(0);
});
it('preserves the later confirming evidence on each retrospective proposal', () => {
  const result = replay([answer('a', seed), answer('b', continuation)], {}, false);
  expect(result.picks.find((t) => t.meeting === 'a')?.evidence[0].confirmedBy).toEqual({
    meeting: 'b',
    fact: 'key-b',
  });
});
it('replays the approved fictional responses through the same item-level resolver without any model call', () => {
  const { prompts, grade } = fixture();
  expect(prompts).toHaveLength(3);
  expect(prompts[0]).not.toContain('验收退回');
  const result = grade([
    [
      [
        { at: 'T1', kind: 'project', pick: 'S1' },
        { at: 'T2', kind: 'project', start: '候鸟救护站' },
      ],
      [{ at: 'T1', kind: 'project', pick: 'S2' }],
      [{ at: 'T1', kind: 'project', pick: 'S3' }],
      [{ at: 'T1', kind: 'project', start: '泉水巡检计划' }],
      [],
      [{ at: 'T1', kind: 'project', start: '手语词典' }],
    ],
    [
      [{ at: 'T1', kind: 'project', same: 'H2.2' }],
      [{ at: 'T1', kind: 'project', pick: 'S2' }],
      [{ at: 'T1', kind: 'project', start: '屋顶集水' }],
    ],
    [[{ at: 'T1', kind: 'project', same: 'H4.1' }], [], [{ at: 'T1', kind: 'project', same: 'H1.1' }]],
  ]);
  expect(result.first.picks.map((t) => t.meeting)).toEqual(['2', '3', '7', '8', '10', '12']);
  expect(result.back.picks.map((t) => t.meeting)).toEqual(['2', '3', '4', '6', '7', '8', '10', '12']);
  expect(result.back.picks.find((t) => t.meeting === '7')?.evidence[0].prior).toEqual({
    meeting: '1',
    fact: 'line2',
  });
  expect(result.back.pending).toBe(1);
  expect(result.back.invalid).toBe(0);
});
it('previews twenty independent cases then opens only the selected evidence with local handles', async () => {
  const docs = Array.from({ length: 24 }, (_, i) =>
    doc('private-' + i, String(i + 1).padStart(2, '0'), '来自记录' + i + '的业务发言'),
  );
  const ranked = new Map([[docs[23].id, docs.map((d) => d.id)]]);
  const calls: string[] = [];
  const r = await inferWork({ ...input, docs }, ranked, false, async (mode, request, _instruction) => {
    expect(JSON.stringify(request)).not.toContain('private-');
    if (mode === 'select') {
      expect(request.index).toHaveLength(20);
      expect(request.catalog).toBeUndefined();
      expect(JSON.stringify(request)).not.toContain('记录20的');
      calls.push(mode);
      return '["R19"]';
    }
    if (request.current.facts[0].quote === docs[23].nodes[0].quote) {
      expect(request.history).toHaveLength(1);
      expect(request.history[0].facts[0].quote).toBe(docs[18].nodes[0].quote);
      return JSON.stringify([continuation]);
    }
    return request.current.facts[0].quote === docs[18].nodes[0].quote ? JSON.stringify([seed]) : '[]';
  });
  expect(calls).toHaveLength(1);
  expect(r.picks.map((t) => t.meeting)).toEqual(['private-18', 'private-23']);
});
it('fails closed on invalid expansion requests and never supplies unavailable historical claims', async () => {
  const docs = Array.from({ length: 8 }, (_, i) => doc('private-' + i, String(i + 1), '原话' + i));
  for (const raw of ['["R99"]', '["R1","R1"]', '["R1","R2","R3","R4","R5","R6"]', 'bad']) {
    const r = await inferWork(
      { ...input, docs, written: new Map() },
      new Map([[docs[7].id, docs.map((d) => d.id)]]),
      true,
      async (mode, request, _instruction) => {
        if (mode === 'select') {
          expect(JSON.stringify(request.index)).not.toContain('移交');
          return raw;
        }
        expect(request.current.facts[0].quote).not.toBe('原话7');
        return '[]';
      },
    );
    expect(r.invalid).toBe(1);
    expect(r.picks).toHaveLength(0);
  }
});
it('runs the label-free ranking and model callback together without copying an existing reference', async () => {
  const index = await workRetrieval(input, encode);
  expect(index.ranked(true).get('a')).toEqual([]);
  const result = await inferWork(input, index.ranked(true), true, async (mode, request, _instruction) => {
    if (mode === 'select') throw Error('small history');
    if (request.current.facts[0].quote === a.nodes[0].quote) return JSON.stringify([seed]);
    if (request.current.facts[0].quote === b.nodes[0].quote) return JSON.stringify([continuation]);
    return '[]';
  });
  expect(result.picks.map((t) => t.meeting)).toEqual(['b']);
});
