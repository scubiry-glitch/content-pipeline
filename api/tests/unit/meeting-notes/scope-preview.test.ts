import { workIndex } from '../../../src/modules/meeting-notes/scope/stageWork.js';
import { previewArms, passageIndex } from '../../../scripts/knowledge/meeting-preview.js';
import { it, expect } from 'vitest';
import { previewText, openSelection } from '../../../src/modules/meeting-notes/scope/workPreview.js';
import { previewFixture } from '../../../scripts/knowledge/meeting-preview-fixture.js';
const lines = ['悠'.repeat(200), '短句', '交付浮标灯'];
const facts = lines.map((claim) => ({ claim, quote: 'irrelevant' }));
it('shares a fixed character budget across all items and reuses unused space', () => {
  const text = previewText(facts, 'spread');
  expect(text).toContain('交付浮标灯');
  expect(text).toContain('短句');
  expect(text).toHaveLength(180);
  expect(previewText(facts, 'prefix')).toBe('悠'.repeat(180));
  expect(previewText([], 'spread')).toBe('');
  expect(previewText([{ claim: '', quote: '片段' }], 'spread')).toBe('片段');
});
it('opens only handles in the exact preview, keeps order, and refuses invalid selectors', () => {
  const ids = Array.from({ length: 21 }, (_, i) => 'private' + i);
  expect(openSelection(ids, '["R20","R1"]')).toEqual([ids[19], ids[0]]);
  for (const raw of ['bad', '["R21"]', '["R2","R2"]', '[1]', '["R1","R2","R3","R4","R5","R6"]'])
    expect(openSelection(ids, raw)).toBeUndefined();
  expect(openSelection(ids, '[]')).toEqual([]);
});
it('uses the same blinded fictional cases and budget in both arms and scores absence separately', () => {
  const { prompts, score } = previewFixture();
  expect(prompts).toHaveLength(2);
  expect(prompts[0]).not.toContain('交接手册原型');
  expect(prompts[1]).toContain('交接手册原型');
  expect(prompts.every((p) => !p.includes('expected') && !p.includes('fiction-id'))).toBe(true);
  const r = score([['R17'], ['R8'], ['R14'], ['R19'], [], []]);
  expect(r).toMatchObject({ hits: 4, unrelated: 0, abstain: 2 });
  expect(() => score([])).toThrow();
});
import { workCaseStudy } from '../../../scripts/knowledge/meeting-work-cases.js';
const make = (i: number, quotes: string[]) => ({
  id: 'private' + i,
  workspace: 'w',
  title: '例会',
  when: String(i + 1).padStart(2, '0'),
  goals: [],
  text: quotes.join('。'),
  nodes: quotes.map((quote, j) => ({
    key: i + '-' + j,
    kind: 'mn.decision',
    quote,
    sourceText: quote,
    originalAction: true,
  })),
});
const match = '关键业务';
const docs = [
  make(0, ['例行事务'.repeat(60), match]),
  ...Array.from({ length: 9 }, (_, i) => make(i + 1, ['常规事项' + i])),
  make(10, ['确认' + match]),
];
const sample = {
  workspace: 'w',
  docs,
  catalog: [],
  refs: [],
  deny: new Set<string>(),
  links: [{ workspace: 'w', meeting: 'private10', prior: 'private0', target: '0-1' }],
};
const encoder = async (texts: string[]) => texts.map((t) => [t.includes(match) ? [1, 0] : [0, 1]]);
it('compares the same twenty-source pool, measures exact node loss and never leaks content', async () => {
  const r = await workCaseStudy(sample, encoder);
  expect(r.first.spread.links.node).toBe(1);
  expect(r.first.spread.direct?.visible).toBe(1);
  expect(r.first.prefix.direct?.visible).toBe(0);
  expect(r.first.prefix.direct?.offered).toBe(1);
  expect(r.first.prefix.direct?.available).toBe(1);
  expect(JSON.stringify(r)).not.toMatch(/关键业务|private|常规事项/);
});
it('distinguishes an old transcript excerpt from evidence not created at arrival', async () => {
  const r = await workCaseStudy({ ...sample, written: new Map([['0-1', '99']]) }, encoder);
  expect(r.first.spread.direct?.available).toBe(1);
  expect(r.first.spread.links.node).toBe(0);
  expect(r.first.spread.links.excerpt).toBe(1);
  expect(r.back.spread.links.node).toBe(1);
});
it('does not promote the 21st source after inspecting references or earlier copies', async () => {
  const many = [...Array.from({ length: 24 }, (_, i) => make(i, ['独立' + i]))];
  const r = await workCaseStudy(
    { ...sample, docs: many, links: [{ ...sample.links[0], meeting: 'private23', target: '0-0' }] },
    async (xs) => xs.map(() => [[1, 0]]),
  );
  expect(r.first.spread.direct?.offered).toBe(0);
  expect(r.first.spread.direct?.available).toBe(0);
  expect(r.first.spread.links.node).toBe(0);
});
it('expands only the chosen fictional materials and distinguishes new work from an example', () => {
  const fixture = previewFixture();
  const selected = [[], [], ['R14'], ['R19'], ['R1'], []];
  const packet = fixture.followup(selected);
  expect(packet).toContain('夜航宣传片只拍码头');
  expect(packet).not.toContain('交接手册原型');
  expect(packet).not.toContain('fiction-id');
  expect(() => fixture.followup([[], [], [], [], ['R21'], []])).toThrow();
});

it('replays both frozen synthetic selections without counting a new project as continuation', () => {
  const { score, judge } = previewFixture();
  const prefix = [[], [], ['R14'], ['R19'], ['R1'], []];
  const spread = [['R17'], ['R8'], ...prefix.slice(2)];
  expect(score(prefix)).toEqual({ hits: 2, first: 2, unrelated: 1, abstain: 1, invalid: 0 });
  expect(score(spread)).toEqual({ hits: 4, first: 4, unrelated: 1, abstain: 1, invalid: 0 });
  const first = [
    [{ at: 'T1', kind: 'project', start: '调度台值班指南补全重交' }],
    [{ at: 'T1', kind: 'project', start: '冷链告警器低温复位测试报告' }],
    [{ at: 'T1', kind: 'project', same: 'H1.1' }],
    [{ at: 'T1', kind: 'project', same: 'H1.1' }],
    [{ at: 'T1', kind: 'project', start: '水生植物普查' }],
    [],
  ];
  expect(judge(prefix, first)).toEqual({
    continued: 2,
    spuriousStarts: 2,
    newProject: true,
    abstained: true,
  });
  const second = [
    [{ at: 'T1', kind: 'project', same: 'H1.4' }],
    [{ at: 'T1', kind: 'project', same: 'H1.4' }],
    [{ at: 'T1', kind: 'project', same: 'H1.1' }],
    [{ at: 'T1', kind: 'project', same: 'H1.1' }],
    [{ at: 'T1', kind: 'project', start: '水生植物普查' }],
    [],
  ];
  expect(judge(spread, second)).toEqual({
    continued: 4,
    spuriousStarts: 0,
    newProject: true,
    abstained: true,
  });
  const invalid = structuredClone(first);
  invalid[2] = [{ at: 'T1', kind: 'project', same: 'H1.3' }];
  expect(judge(prefix, invalid).continued).toBe(1);
});
it('rejects mixed workspaces before encoding anything', async () => {
  const packet = workIndex(sample)('private10', ['private0'], true);
  let called = false;
  await expect(
    previewArms(
      { ...sample, workspace: 'x' },
      [packet],
      async () => {
        called = true;
        return [];
      },
      () => 0,
    ),
  ).rejects.toThrow(/workspace/);
  expect(called).toBe(false);
});
it('reads an unsampled old passage before its later Stage record exists', async () => {
  const old = make(0, [match]);
  old.text = '甲'.repeat(240 * 6 + 65) + match + '乙'.repeat(240 * 15);
  const r = await workCaseStudy(
    {
      ...sample,
      docs: [old, ...docs.slice(1)],
      written: new Map([['0-0', '99']]),
      links: [{ ...sample.links[0], target: '0-0' }],
    },
    encoder,
  );
  expect(r.first.prefix.direct?.available).toBe(0);
  expect(r.first.focus.direct).toMatchObject({ offered: 1, available: 1, visible: 1 });
  expect(r.first.focus.links).toMatchObject({ node: 0, excerpt: 1 });
  expect(r.back.focus.links).toMatchObject({ node: 0, excerpt: 1 });
  expect(JSON.stringify(r)).not.toContain(match);
});
it('supplements only the free slots after time-visible actions, and preserves their handles', async () => {
  const input = {
    ...sample,
    written: new Map([
      ['0-0', '01'],
      ['0-1', '99'],
    ]),
  };
  const prepare = workIndex(input);
  const read = await passageIndex(input, encoder, (a, b) => Number(a[0][0] === b[0][0]));
  const first = read(prepare('private10', ['private0'], true)).layered;
  const back = read(prepare('private10', ['private0'], false)).layered;
  expect(first.request.history[0].facts.filter((f) => f.kind === 'mn.decision')).toHaveLength(1);
  expect(first.sources.get('H1.1')?.fact.key).toBe('0-0');
  expect(first.sources.get('H1.2')?.fact.kind).toBe('excerpt');
  expect(back.sources.get('H1.2')?.fact.key).toBe('0-1');
  expect(back.request.history[0].facts.length).toBeLessThanOrEqual(10);
});
it('allows only distinct real passage positions in an admitted meeting and keeps the current facts', () => {
  const prepare = workIndex(sample);
  const p = prepare('private10', ['private0', 'private10'], true, new Map([['private0', [1, 0]]]));
  expect(p.request.current.facts[0].kind).toBe('mn.decision');
  expect(p.request.history).toHaveLength(1);
  expect(p.request.history[0].facts[0].kind).toBe('excerpt');
  for (const positions of [[-1], [1, 1], [99], [0.5], Array(11).fill(0)])
    expect(() => prepare('private10', ['private0'], true, new Map([['private0', positions]]))).toThrow();
});
