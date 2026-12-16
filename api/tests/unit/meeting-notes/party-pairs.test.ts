import {
  blindCorrections,
  studyCorrections,
  readCorrections,
} from '../../../scripts/knowledge/meeting-corrections.js';
import { it, expect, vi } from 'vitest';
import { studyParties } from '../../../scripts/knowledge/meeting-party-pairs.js';
const party = {
  id: 'one',
  workspace: 'w',
  name: '清涧集团',
  aliases: ['清涧'],
  kind: 'client' as const,
  createdAt: '1',
  status: 'active',
};
const second = { ...party, id: 'two', name: '远光科技', aliases: [] };
const product = { ...party, id: 'pr', kind: 'project' as const, name: '翠山工程', aliases: [] };
function doc(id: string, when: string, words: string[]) {
  return {
    id,
    workspace: 'w',
    family: id,
    when,
    text: words.join('\n\n'),
    title: '标题',
    goals: ['翠山工程'],
    links: new Set<string>(),
    nodes: words.map((s, i) => ({
      text: s,
      key: id + i,
      kind: 'mn.commitment',
      sourceText: s,
      quote: s,
      originalAction: true,
    })),
  };
}
const a = doc('a', '2', ['清涧集团承担图纸制作工作。', '远光科技只是其他项目的案例。']);
const b = doc('b', '3', ['清涧集团需要提供其他技术图纸。']);
const c = doc('c', '4', ['参考清涧集团往年的其他工作。']);
const rows = [a, b, c];
const ref = (meetingId: string, scopeId: string, kind = 'client') => ({ meetingId, scopeId, kind });
const review = (meeting: string, scope: string, yes: boolean) => ({
  workspace: 'w',
  meeting,
  scope,
  yes,
  actor: true,
});
const input = {
  workspace: 'w',
  docs: rows,
  catalog: [party, second, product],
  protectedNames: [],
  anchors: rows.flatMap((d) =>
    d.nodes.map((n, i) => ({ workspace: 'w', meeting: d.id, key: n.key, turns: [i + 1] })),
  ),
  refs: [ref('a', 'one'), ref('b', 'one'), ref('a', 'pr', 'project'), ref('b', 'other', 'project')],
  reviews: [
    review('a', 'one', true),
    review('b', 'one', true),
    review('a', 'two', false),
    review('c', 'one', false),
  ],
  deny: new Set(['a:two', 'c:one']),
  covered: { first: new Set<string>(), back: new Set<string>() },
};
const judge = vi.fn(async (xs: { 原话: string[] }[]) =>
  xs.map((x) => (x.原话.some((t) => t.includes('图纸')) ? 'B' : 'N')),
);
const run = (patch: Partial<Parameters<typeof studyParties>[0]> = {}) =>
  studyParties({ ...input, ...patch }, judge);
it('evaluates same-party and same-meeting contrasts before applying a single rejection', async () => {
  judge.mockClear();
  const r = await run();
  expect(r.audit.sameParty.role.win).toBe(2);
  expect(r.audit.sameMeeting.role.win).toBe(1);
  expect(r.audit.reviewed).toMatchObject({ accepted: 2, rejected: 2 });
  expect(r.audit.byProject.sameRole.different).toBe(1);
  expect(JSON.stringify(judge.mock.calls)).not.toMatch(/清涧|远光|翠山|accepted|rejected/);
  expect(JSON.stringify(r)).not.toMatch(/清涧|远光|翠山|图纸/);
});
it('reports a false positive on a rejected suggestion but never adds the blocked relationship', async () => {
  const r = await studyParties(input, async (xs) => xs.map(() => 'A'));
  expect(r.audit.role.rejected).toBe(2);
  expect(r.first.role.added).toBe(2);
  expect(r.first.role.hit).toBe(2);
  expect(r.first.role.unknown).toBe(0);
  expect(r.back.role.different).toBe(0);
});
it('only credits an earlier independent example supporting the same specific role', async () => {
  const r = await run();
  expect(r.first.supported.added).toBe(1);
  expect(r.back.supported.added).toBe(2);
  for (const patch of [{ when: '2' }, { family: 'a' }, { workspace: 'foreign' }, { text: a.text }]) {
    const t = await run({ docs: [a, { ...b, ...patch }] });
    expect(t.first.supported.added).toBe(0);
  }
  expect((await run({ deny: new Set([...input.deny, 'a:one']) })).back.supported.added).toBe(0);
  expect((await run({ anchors: [] })).back.supported.added).toBe(0);
});
it('does not count an existing scope, an alias without time of effect or a foreign or blocked identity', async () => {
  const alias = doc('x', '4', ['清涧负责交付图纸和设计。']);
  const r = await run({ docs: [alias] });
  expect(r.first.role.added).toBe(0);
  expect(r.back.role.unknown).toBe(1);
  for (const change of [{ workspace: 'other' }, { status: 'blocked' }, { createdAt: '4' }]) {
    expect((await run({ catalog: [{ ...party, ...change }] })).first.role.added).toBe(0);
  }
  expect(
    (await run({ covered: { first: new Set(['a', 'b']), back: new Set(['a', 'b']) } })).first.role.added,
  ).toBe(0);
  expect((await run({ protectedNames: ['清涧集团', '清涧'] })).back.role.added).toBe(0);
});
it('drops contradictory decisions across copies and excludes reviews from another workspace', async () => {
  const r = await run({
    docs: [a, { ...c, family: 'a' }],
    reviews: [...input.reviews, { ...review('a', 'two', true), workspace: 'foreign' }],
  });
  expect(r.audit.reviewed.accepted).toBe(0);
  expect(r.audit.reviewed.rejected).toBe(1);
});
it('rejects mismatched batch lengths and never interprets arbitrary text as a role', async () => {
  await expect(studyParties(input, async () => [])).rejects.toThrow();
  expect((await studyParties(input, async (xs) => xs.map(() => 'A or B'))).back.role.added).toBe(0);
});

it('compares roles against a permutation within the same party, including equal exposure pairs', async () => {
  const d = doc('d', '5', ['清涧集团负责采购其他物资。']);
  const r = await studyParties(
    { ...input, docs: [a, b, c, d], refs: [...input.refs, ref('d', 'one'), ref('d', 'pr', 'project')] },
    async (xs) => xs.map((x) => (x.原话[0].includes('采购') ? 'A' : x.原话[0].includes('图纸') ? 'B' : 'N')),
  );
  expect(r.audit.equalExposure.role.win).toBe(2);
  expect(r.audit.byProject.expected).toBeCloseTo(1 / 3);
  expect(r.audit.byProject.multiPartyCount).toBe(1);
  expect(r.audit.byProject.otherRole.same).toBe(1);
});
it('loads historical decisions only after predictions are frozen', async () => {
  const order: string[] = [];
  const r = await studyParties(
    {
      ...input,
      reviews: async () => {
        order.push('reviews');
        return input.reviews;
      },
    },
    async (xs) => {
      order.push('model');
      return judge(xs);
    },
  );
  expect(order).toEqual(['model', 'reviews']);
  expect(r.audit.reviewed.accepted).toBe(2);
});

it('separates missing, unsafe, unspoken, alias-only and late identities from matching errors', async () => {
  const hidden = { ...second, name: '保护名称' };
  const samples = [
    '清涧今日提供图纸。',
    '清涧集团今日制作图纸。',
    '清涧集团今天需要修订图纸。',
    '没有提及具体合作方。',
    '保护名称今天交付图纸。',
    '另有其他议题。',
  ].map((s, i) => doc('item' + i, i === 1 ? '1' : '5', [s]));
  const r = await run({
    docs: samples,
    catalog: [party, hidden],
    protectedNames: ['保护名称'],
    refs: samples.slice(0, 5).map((d, i) => ref(d.id, i === 4 ? 'two' : 'one')),
  });
  expect(r.opportunity).toMatchObject({
    none: 1,
    ambiguous: 1,
    absent: 1,
    alias: 1,
    later: 1,
    now: 1,
    anyReference: 5,
    first: 1,
    back: 3,
  });
});
it('gives one meeting one vote even if it has several eligible references', async () => {
  const r = await run({ refs: [...input.refs, ref('a', 'two')] });
  expect(r.opportunity.anyReference).toBe(2);
  expect(r.opportunity.now).toBe(2);
  expect(r.opportunity.first).toBe(2);
  expect(r.opportunity.back).toBe(2);
});

const fix = { workspace: 'w', meeting: 'a', at: '1', kind: 'client', before: 'two', after: 'one' };
const fixes = (rows: (typeof fix)[], docs = input.docs) => studyCorrections({ ...input, docs }, rows);
it('measures actual replacements separately, ignoring foreign, stale, rejected and invisible choices', () => {
  const rs = fixes([
    fix,
    ...[
      { workspace: 'r' },
      { meeting: 'x' },
      { before: 'one', after: 'two' },
      { kind: 'project' },
      { after: 'pr' },
      { before: 'unknown' },
    ].map((ch) => ({ ...fix, ...ch })),
  ]);
  expect(rs.client.count).toBe(1);
  expect(rs.client.mentions.tie).toBe(1);
  expect(rs.project.count).toBe(0);
  expect(JSON.stringify(rs)).not.toMatch(/清涧|远光|翠山|图纸/);
});
it('only learns a unique replacement from a strictly earlier independent family', () => {
  const next = { ...fix, meeting: 'b', at: '2' };
  const evalPairs = (at: string, docs = input.docs) => fixes([{ ...fix, at }, next], docs).client;
  expect(evalPairs('1').prior).toEqual({ correct: 1, different: 0, ambiguous: 0, none: 1 });
  expect(evalPairs('2').prior.correct).toBe(0);
  expect(evalPairs('1', [a, { ...b, family: 'a' }]).prior.correct).toBe(0);
  expect(evalPairs('1').mentions.win).toBe(1);
});
it('scopes both sides of a correction, preserving the original rejection', async () => {
  const db = { query: vi.fn().mockResolvedValue({ rows: [] }) };
  await readCorrections(db, 'w', ['a']);
  const [sql, params] = db.query.mock.calls[0];
  expect(params).toEqual(['w', ['a']]);
  expect(sql).toContain('h.workspace_id=$1');
  expect(sql).toContain('m.workspace_id=$1');
  expect(sql).toContain("h.state='rejected'");
  expect(sql).toContain('h.decided_by=m.bound_by');
});

it('keeps evidence fixed while swapping both choices and verifies the cited turn', async () => {
  const choose = async (responses: string[]) =>
    blindCorrections(input, [fix], async (xs) => {
      expect(xs).toHaveLength(2);
      expect(xs[0].证据).toEqual(xs[1].证据);
      expect(xs[0].A).toEqual(xs[1].B);
      expect(JSON.stringify(xs)).not.toMatch(/suggestion|before|after|rejected|accepted/);
      return responses;
    });
  expect((await choose(['A1', 'B1'])).client.correct).toBe(1);
  expect((await choose(['B2', 'A2'])).client.different).toBe(1);
  expect((await choose(['A1', 'A1'])).client.unstable).toBe(1);
  expect((await choose(['A9', 'B9'])).client.invalid).toBe(1);
  expect((await choose(['0', '0'])).client.abstain).toBe(1);
  await expect(choose([])).rejects.toThrow();
});
