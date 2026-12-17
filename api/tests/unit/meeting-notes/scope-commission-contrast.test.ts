import { describe, expect, it, vi } from 'vitest';
import {
  commissionContrast,
  type ContrastInput,
} from '../../../scripts/knowledge/meeting-commission-contrast.js';

const ws = 'demo';
function fixture(): ContrastInput {
  const docs = ['a', 'b', 'c', 'd'].map((id, i) => {
    const day = '2026-06-0' + (i + 1),
      when = day + 'T01:00:00.000000Z';
    const material = i % 2 === 0 ? '盐度探头' : '手册配图';
    const quote = '周五再交一份' + material + '的复核说明。';
    return {
      id,
      workspace: ws,
      day,
      when,
      family: id,
      text: '编号' + id + '。星贝公司确认了' + material + '的样品。\n\n' + quote,
      nodes: [
        {
          key: 'task' + id,
          kind: 'mn.commitment',
          quote,
          sourceText: '复核' + material,
          originalAction: true,
          text: '非原话',
        },
      ],
    };
  });
  const runs = docs.map((d) => ({
    workspace: ws,
    meeting: d.id,
    at: d.day + 'T01:02:00.000000Z',
    first: true,
    last: true,
    runId: 'run' + d.id,
  }));
  const facts = docs.map((d) => ({
    id: 'f' + d.id,
    workspaceId: ws,
    meetingId: d.id,
    runId: 'run' + d.id,
    createdAt: d.day + 'T01:01:00.000000Z',
    subject: '星贝公司',
    predicate: '确认',
    object: '样品',
    turns: [1],
    quote: d.text.split('。')[1] + '。',
  }));
  return {
    workspace: ws,
    docs,
    anchors: docs.map((d, i) => ({
      workspace: ws,
      meeting: d.id,
      key: 'task' + d.id,
      turns: [2],
      at: runs[i].at,
    })),
    subjects: [],
    facts,
    endpoints: facts.map((f) => ({
      ...f,
      entityType: 'company',
      side: 'subject',
      name: f.subject,
      entity: 'company-id',
    })),
    runs,
    finished: new Map(runs.map((r) => [r.meeting, r.at])),
    deny: new Set(),
    catalog: ['x', 'y'].map((id) => ({
      id,
      workspace: ws,
      kind: 'project',
      status: 'active',
      name: '档案' + id,
      createdAt: '2026-03-01T01:00:00.000000Z',
    })),
    refs: docs.map((d, i) => ({
      meetingId: d.id,
      scopeId: i % 2 === 0 ? 'x' : 'y',
      kind: 'project',
      confirmed: true,
      boundAt: d.day + 'T02:00:00.000000Z',
    })),
  };
}
const encode = vi.fn(async (texts: string[]) => texts.map((t) => [t.includes('盐度') ? [1, 0] : [0, 1]]));
const occupied = [
  { meeting: 'a', scope: 'x' },
  { meeting: 'b', scope: 'y' },
];
const study = (x = fixture(), reports: string[] = []) =>
  commissionContrast(x, { first: occupied, back: occupied }, new Set(reports), encode);
describe('shared entity, different work', () => {
  it('predicts before grading, masks the company, and compares crossed assignments', async () => {
    encode.mockClear();
    const out = await study();
    for (const pass of [out.first, out.back]) {
      expect(pass.slice).toMatchObject({ both: 2, split: 2, withExample: 2, withCorrectExample: 2 });
      expect(pass.manual.combined).toEqual({ hit: 2, conflict: 0, unknown: 0 });
      expect(pass.manual.agree).toEqual(pass.manual.combined);
      expect(pass.pairs).toMatchObject({ matched: 1, swapped: 0, tie: 0 });
    }
    expect(JSON.stringify(encode.mock.calls)).not.toMatch(/星贝|非原话|档案/);
    expect(JSON.stringify(out)).not.toMatch(/company-id|复核|样品|2026/);
  });
  it('recognizes a worse than swapped pairing without consuming the answer', async () => {
    const x = fixture();
    for (const i of [2, 3]) {
      const d = x.docs[i],
        t = x.docs[i === 2 ? 1 : 0].nodes[0].quote!;
      d.text = d.text.split('\n\n')[0] + '\n\n' + t;
      d.nodes[0].quote = t;
    }
    const result = (await study(x)).back;
    expect(result.pairs.swapped).toBe(1);
    expect(result.manual.agree.hit).toBe(0);
    expect(result.manual.agree.conflict).toBe(0);
  });
  it('separates unconfirmed sources, unreferenced targets and same-family copies', async () => {
    const x = fixture();
    x.refs = x.refs.slice(0, 2);
    x.refs.forEach((t) => (t.confirmed = false));
    const z = (await study(x)).back;
    expect(z.manual.combined.unknown).toBe(0);
    expect(z.all.combined.unknown).toBe(2);
    x.docs.forEach((d) => (d.family = 'one'));
    expect((await study(x)).back.all.combined.unknown).toBe(0);
  });
  it('holds out the feedback hour and never uses future bindings on arrival', async () => {
    const x = fixture();
    x.refs.forEach((r) => (r.boundAt = x.refs[3].boundAt));
    const z = await study(x);
    expect(z.back.slice.withExample).toBe(0);
    expect(z.first.slice.withExample).toBe(0);
  });
  it('does not count denied labels or late registration', async () => {
    const x = fixture();
    x.deny = new Set(['c:x']);
    x.catalog.forEach((c) => (c.createdAt = x.docs[3].when));
    const result = await study(x);
    expect(result.first.slice.withExample).toBe(0);
    expect(result.back.manual.combined.hit).toBe(1);
    expect(result.back.manual.combined.unknown).toBe(0);
  });
  it('keeps earlier and later evidence separate and excludes direct progress only from back gaps', async () => {
    const x = fixture();
    x.runs[2].first = false;
    const z = await study(x, ['d']);
    expect(z.first.slice.both).toBe(1);
    expect(z.back.slice.both).toBe(1);
  });
  it.each(['foreign', 'late', 'quote', 'hidden', 'stale', 'cancelled', 'wrongRun', 'missingClock'])(
    'rejects %s evidence',
    async (problem) => {
      const x = fixture();
      if (problem === 'foreign') x.endpoints[2].workspaceId = 'other';
      if (problem === 'late') x.facts[2].createdAt = '2030';
      if (problem === 'quote') x.endpoints[2].quote = '别的发言';
      if (problem === 'hidden') x.docs[2].text = '<!--' + x.docs[2].text + '-->';
      if (problem === 'stale') x.anchors[2].at = '2030';
      if (problem === 'cancelled') x.anchors[2].eligible = false;
      if (problem === 'wrongRun') x.facts[2].runId = 'other';
      if (problem === 'missingClock') x.finished = new Map([...x.finished].filter(([m]) => m !== 'c'));
      expect((await study(x)).first.slice.both).toBe(1);
    },
  );
  it('never uses an overlapping action turn as independent evidence', async () => {
    const x = fixture();
    for (const d of x.docs) {
      d.text = d.text.replace('\n\n', '');
    }
    x.anchors.forEach((a) => (a.turns = [1]));
    const y = (await study(x)).back;
    expect(y.slice.both).toBe(2);
    expect(y.slice.split).toBe(0);
    expect(y.pairs.matched).toBe(0);
    expect(y.manual.agree.hit).toBe(0);
  });
  it('counts each family pair once and stays stable under reordered input', async () => {
    const x = fixture();
    const a = await study(x);
    x.docs.reverse();
    x.endpoints.reverse();
    x.refs.reverse();
    expect(await study(x)).toEqual(a);
    x.docs.forEach((d) => (d.family = 'one'));
    expect((await study(x)).back.pairs.matched).toBe(0);
  });

  it('requires stronger support than the closest different-project example in both views', async () => {
    const x = fixture();
    const y = (await study(x)).back;
    expect(y.all.contrast).toEqual({ hit: 2, conflict: 0, unknown: 0 });
    expect(y.removed).toMatchObject({ eligible: 2, rivals: 2, contrast: 0 });
    x.refs = x.refs.filter((r) => r.scopeId === 'x');
    const solo = (await study(x)).back;
    expect(solo.all.combined.hit).toBe(1);
    expect(solo.all.contrast.hit).toBe(0);
    expect(solo.removed.rivals).toBe(0);
  });
  it('measures forced choices with the correct history removed without touching normal scores', async () => {
    const x = fixture();
    const result = await commissionContrast(
      x,
      { first: occupied, back: occupied },
      new Set(),
      async (texts) => texts.map((t) => [t.includes('盐度') ? [1, 0] : [0.6, 0.8]]),
    );
    expect(result.back.removed).toEqual({ eligible: 2, rivals: 2, combined: 2, agree: 2, contrast: 0 });
    expect(result.back.manual.contrast.hit).toBe(2);
  });
  it('drops conflicting ties and reference-free counterfactuals', async () => {
    const x = fixture();
    x.refs = x.refs.slice(0, 2);
    const result = await commissionContrast(x, { first: occupied, back: occupied }, new Set(), async (ts) =>
      ts.map(() => [[1, 0]]),
    );
    expect(result.back.all.action.unknown).toBe(0);
    expect(result.back.removed.eligible).toBe(0);
  });

  it('checks the original turn number after a hidden header without renumbering visible evidence', async () => {
    const x = fixture();
    x.docs[2].text = '<!-- internal -->\n\n' + x.docs[2].text;
    x.facts[2].turns = [2];
    x.endpoints[2].turns = [2];
    x.anchors[2].turns = [3];
    expect((await study(x)).first.slice.both).toBe(2);
    x.facts[2].turns = [1];
    x.endpoints[2].turns = [1];
    expect((await study(x)).first.slice.both).toBe(1);
  });
  it('does not admit evidence from a hidden range split over multiple turns', async () => {
    const x = fixture();
    const d = x.docs[2];
    d.text = '<!--\n\n' + d.text + '\n\n-->';
    x.facts[2].turns = x.endpoints[2].turns = [2];
    x.anchors[2].turns = [3];
    expect((await study(x)).back.slice.both).toBe(1);
  });
});
