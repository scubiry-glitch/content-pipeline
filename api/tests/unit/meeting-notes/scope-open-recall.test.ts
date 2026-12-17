import { it, expect } from 'vitest';
import { windowPicks, openRecall } from '../../../scripts/knowledge/meeting-open-recall.js';
import type { LanguageInput } from '../../../src/modules/meeting-notes/scope/projectLanguage.js';

const query = [
  [1, 0],
  [0, 1],
];
const sources = new Map([
  ['old', [[1, 0]]],
  ['new', [[0.65, 0.76]]],
  ['other', [[0.64, 0.77]]],
  ['generic', [[0.66, 0.75]]],
]);
it('finds a single distinctive source even if the whole discussion resembles other meetings', () => {
  expect(windowPicks(query, sources).best).toBe('old');
  expect(windowPicks(query, new Map([...sources].reverse()))).toEqual(windowPicks(query, sources));
});
it('cannot infer identity from the same generic match or a tie spanning the cutoff', () => {
  expect(
    windowPicks(
      query,
      new Map([
        ['a', query],
        ['b', query],
      ]),
    ),
  ).toEqual({ best: undefined, top: [] });
  expect(windowPicks(query, new Map([...sources, ['old2', [[1, 0]]]])).best).toBeUndefined();
  expect(windowPicks([], sources).top).toEqual([]);
});
it('refuses missing vector dimensions, nonfinite and mismatched results', () => {
  expect(() => windowPicks([[1]], sources)).toThrow();
  expect(() => windowPicks([[NaN, 2]], sources)).toThrow();
});
const date = (n: number) => '2026-01-0' + n + 'T00:00:00.000000Z';
function fixture(): LanguageInput {
  const workspace = 'local';
  const docs = ['查密封圈', '最近展台改色', '先等答复', '再看那件返修', '后天交接', '外部会议'].map(
    (text, i) => ({
      workspace: i === 5 ? 'other' : workspace,
      id: 'private' + i,
      text: text + '<!--隐藏-->',
      day: date(i + 1).slice(0, 10),
      when: date(i + 1),
      nodes: [],
    }),
  );
  const runs = docs.map((d) => ({
    workspace: d.workspace,
    meeting: d.id,
    runId: 'R' + d.id,
    first: true,
    last: true,
    at: d.when,
  }));
  return {
    workspace,
    docs,
    runs,
    finished: new Map(runs.map((r) => [r.meeting, r.at])),
    deny: new Set(),
    subjects: [],
    anchors: [],
    catalog: [{ id: 'pr', kind: 'project', name: '未点名', workspace, status: 'active', createdAt: date(5) }],
    refs: [0, 3].map((i, j) => ({
      meetingId: docs[i].id,
      scopeId: 'pr',
      kind: 'project',
      boundAt: date(6 + j),
    })),
  };
}
const base = { first: [], back: [] };
const encode = async (texts: string[]) =>
  texts.map((t) => {
    if (/外部|隐藏|未点名/.test(t)) throw Error('leak');
    if (t.startsWith('再看')) return query;
    if (t.startsWith('后天')) return [[0, 1]];
    return sources.get(t.startsWith('查') ? 'old' : t.startsWith('最近') ? 'new' : 'other')!;
  });
async function run(x = fixture()) {
  const workspace = x.workspace;
  return openRecall(x, base, encode, new Set(x.docs.map((d) => d.id)), {
    nodes: [{ workspace, meeting: 'private0', key: 'mn.commitment:a', at: date(5) }],
    edges: [
      {
        workspace,
        meeting: 'private3',
        id: 'edge',
        at: date(5),
        from: 'mn.meeting:private3',
        to: 'mn.commitment:a',
        rel: 'progresses',
        turns: [1],
        quote: '再看那件返修',
      },
    ],
  });
}
it('finds a later-attested source before registration but cannot transfer its future binding', async () => {
  const r = await run();
  expect(r.first.beforeCatalog.total).toBe(2);
  expect(r.first.beforeCatalog.windows).toMatchObject({ same: 1, topDirect: 1, direct: 1, hit: 0 });
  expect(r.first.beforeCatalog.whole.direct).toBe(0);
  expect(r.wait.beforeCatalog.windows.hit).toBe(1);
  expect(JSON.stringify(r)).not.toMatch(/private|密封|未点名|隐藏|外部/);
});
it.each(['future', 'copy', 'same-day', 'excluded', 'withdrawn', 'batch'])(
  'does not borrow %s evidence',
  async (mode) => {
    const x = fixture();
    if (mode === 'copy') x.docs[0].family = 'private3';
    if (mode === 'future') x.docs[0].when = date(8);
    if (mode === 'same-day') x.docs[0].day = x.docs[3].day;
    if (mode === 'excluded') x.deny = new Set(['private3:pr']);
    if (mode === 'withdrawn') x.catalog[0].status = 'archived';
    if (mode === 'batch') x.refs[0].boundAt = x.refs[1].boundAt;
    const r = await run(x);
    if (['copy', 'future', 'same-day'].includes(mode)) expect(r.first.blank.windows.direct).toBe(0);
    expect(r.wait.blank.windows.hit).toBe(0);
  },
);
it('freezes all source matches without project references', async () => {
  const x = fixture();
  x.refs = [];
  x.catalog = [];
  const a = await run(),
    b = await run(x);
  expect(b.first.blank.windows.direct).toBe(a.first.blank.windows.direct);
  expect(b.first.blank.windows.hit).toBe(0);
  expect(b.first.blank.windows.same).toBe(0);
});

it('grades project and client eligibility only on reachable, later-attested sources', async () => {
  const x = fixture();
  x.catalog.push({
    workspace: x.workspace,
    id: 'firm',
    kind: 'client',
    name: '同名企业',
    status: 'active',
    createdAt: date(1),
  });
  x.refs.push(
    { meetingId: 'private0', kind: 'client', scopeId: 'firm', boundAt: date(2) },
    { meetingId: 'private3', kind: 'client', scopeId: 'firm', boundAt: date(7) },
  );
  const r = await run(x);
  expect(r.first.all.ceiling).toMatchObject({
    within16: 1,
    project: 0,
    client: 1,
    either: 1,
    projectMatch: 0,
    clientMatch: 1,
  });
  expect(r.wait.all.ceiling).toMatchObject({
    project: 1,
    client: 1,
    either: 1,
    projectMatch: 1,
    clientMatch: 1,
  });
});
it('separates an unavailable target label from a contradictory one', async () => {
  const x = fixture();
  x.refs = x.refs.slice(0, 1);
  expect((await run(x)).wait.all.ceiling).toMatchObject({ projectUnknown: 1, projectConflict: 0 });
  x.catalog.push({ ...x.catalog[0], id: 'other' });
  x.refs.push({ meetingId: 'private3', scopeId: 'other', kind: 'project', boundAt: date(7) });
  expect((await run(x)).wait.all.ceiling).toMatchObject({ projectUnknown: 0, projectConflict: 1 });
});

it('only lets a source switch to its Stage quote after the captured run is available', async () => {
  const x = fixture();
  const d = x.docs[0];
  const quote = '朝花厂交付胶片卷轴。';
  d.text = '查密封圈。\n\n' + quote;
  x.subjects.push({
    id: 'a',
    workspaceId: x.workspace,
    meetingId: d.id,
    runId: x.runs[0].runId!,
    createdAt: date(1),
    subject: '朝花厂',
    entityType: 'company',
    entity: '厂',
    predicate: '交付',
    object: '胶片',
    turns: [2],
    quote,
  });
  const before = await run(x);
  expect(before.first.all.withStage).toBe(1);
  expect(before.first.all.stage.direct).toBe(0);
  x.runs[0].at = date(5);
  x.finished = new Map(x.runs.map((r) => [r.meeting, r.at]));
  const after = await run(x);
  expect(after.first.all.stage.direct).toBe(1);
  expect(after.first.all.windows).toEqual(before.first.all.windows);
});
it('drops a tied group at the last place of the three-source budget', () => {
  const result = windowPicks(
    [[1, 0]],
    new Map([1, 0.95, 0.9, 0.9, 0.1, 0.05].map((x, i) => [String(i), [[x, 0]]])),
  );
  expect(result).toEqual({ best: '0', top: ['0', '1'] });
});
