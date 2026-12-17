import { expect, it, vi } from 'vitest';
import { activityReplay as trial } from '../../../scripts/knowledge/meeting-activity-replay.js';

const activityReplay = (x: Parameters<typeof trial>[0], read: Parameters<typeof trial>[1]) =>
  trial(x, read, async (xs) => xs.map(() => 'Y'));
const ws = 'w',
  name = '青禾剧社';
const setup = () => {
  const docs = ['1', '2', '3'].map((id) => ({
    id,
    ingestedAt: id + '0',
    date: null,
    title: '保密标题',
    family: id,
    names: [],
    text: name + '确认了巡演第' + id + '期。',
  }));
  const runs = docs.map((d) => ({
    workspace: ws,
    meeting: d.id,
    first: true,
    last: true,
    runId: 'r' + d.id,
    at: d.id + '2',
    snapshot: null,
  }));
  const facts = docs.map((d, i) => ({
    id: 'f' + d.id,
    workspaceId: ws,
    meetingId: d.id,
    runId: runs[i].runId,
    createdAt: d.id + '1',
    subject: name,
    predicate: '确认',
    object: '决定',
    quote: d.text,
    turns: [1],
  }));
  const raw = new Map(docs.map((d) => [d.id, { text: d.text }]));
  const policy = {
    workspace: ws,
    families: new Map(),
    reservations: [],
    manualProjects: new Map(),
    deny: new Set<string>(),
  };
  const clock = {
    deliveryPolicy: policy,
    firstDelivery: new Map(),
    backDelivery: new Map(),
    finished: new Map(runs.map((r) => [r.meeting, r.at])),
    namesAt: new Map(),
    agendas: [],
  };
  const params = {
    ws,
    docs,
    raw,
    runs,
    facts,
    clock,
    scopes: [],
    registry: [],
    agendas: new Map(),
    banned: () => false,
    refs: [],
    deny: policy.deny,
    base: { first: [], back: [] },
  };
  return params;
};
const read = vi.fn(async (cases: string[][]) =>
  cases.map((xs) => '1|' + name + '|确认|' + xs[0].match(/巡演第.期/)?.[0]),
);
it('measures a counterfactual without promoting it into historical evidence or revealing original text', async () => {
  const x = setup();
  read.mockClear();
  const r = await activityReplay(x, read);
  expect(r.first).toMatchObject({
    sampled: 3,
    extracted: 3,
    grounded: 3,
    repeat: 2,
    baseline: { covered: 0 },
    projected: { covered: 2 },
    added: { covered: 2, client: { novel: 2 } },
  });
  expect(r.back).toMatchObject({ repeat: 3, projected: { covered: 3 } });
  expect(read.mock.calls.flatMap(([xs]) => xs)).toHaveLength(3);
  expect(JSON.stringify(read.mock.calls)).not.toContain('保密标题');
  expect(JSON.stringify(r)).not.toContain(name);
  expect(x.clock.firstDelivery.size).toBe(0);
  expect(x.base.first).toEqual([]);
});
it('uses only first successful anchors and excludes future peer runs', async () => {
  const x = setup();
  x.runs[0].at = '42';
  x.clock.finished.set('1', '42');
  x.runs[2].first = false;
  const r = await activityReplay(x, read);
  expect(r.first).toMatchObject({ sampled: 2, grounded: 2, repeat: 0, projected: { covered: 0 } });
  expect(r.back.projected.covered).toBe(3);
});
it.each(['copy', 'veto', 'duplicate matter', 'missing body', 'wrong workspace', 'hidden', 'duplicate runs'])(
  'rejects %s',
  async (why) => {
    const x = setup();
    for (const d of x.docs) {
      if (why === 'copy') d.family = 'one';
      if (why === 'duplicate matter') x.raw.set(d.id, { text: name + '确认了巡演第1期。' });
      if (why === 'missing body') x.raw.delete(d.id);
      if (why === 'hidden') x.raw.set(d.id, { text: '<!--\n\n' + d.text + '\n\n-->' });
    }
    if (why === 'wrong workspace') x.runs.forEach((r) => (r.workspace = 'other'));
    if (why === 'duplicate runs') x.runs.push(...x.runs);
    if (why === 'veto') x.banned = () => true;
    const r = await activityReplay(x, read);
    expect(r.first.projected.covered + r.back.projected.covered).toBe(0);
  },
);
it.each([
  '0',
  '1|青禾剧社|成立|巡演',
  '1|某个公司|确认|巡演',
  '3|青禾剧社|确认|巡演',
  '1|青禾剧社|确认|确认了巡演',
  '1|青禾剧社|确认|巡演|多余',
])('does not repair ungrounded output %s', async (answer) => {
  const r = await activityReplay(setup(), async (xs) => xs.map(() => answer));
  expect(r.first.grounded + r.back.grounded).toBe(0);
});
it('rejects mismatched batch lengths', async () => {
  await expect(activityReplay(setup(), async () => [])).rejects.toThrow(/batch/);
});

it('treats a reader refusal as a veto and checks the verification batch', async () => {
  const x = setup();
  const r = await trial(x, read, async (rows) => rows.map(() => 'N'));
  expect(r.first).toMatchObject({ grounded: 3, reviewed: 0, repeat: 0, projected: { covered: 0 } });
  await expect(trial(x, read, async () => [])).rejects.toThrow(/batch/);
});
it('grades absent project names after freezing without sending the reference to inference', async () => {
  const x = setup();
  const r = await activityReplay(
    {
      ...x,
      scopes: [{ id: 'p', name: '不应外带', kind: 'project', status: 'active', createdAt: '00' }],
      refs: [{ meetingId: '2', kind: 'project', scopeId: 'p' }],
    },
    read,
  );
  expect(r.first.unnamed).toMatchObject({
    total: 1,
    reviewed: 1,
    projected: { covered: 1, project: { hit: 0 } },
  });
  expect(JSON.stringify(read.mock.calls)).not.toContain('不应外带');
});
it('loads older business subjects to find later speech without giving the model a proposed answer', async () => {
  const x = setup();
  x.facts = x.facts.slice(0, 1);
  const intro = Array.from({ length: 10 }, (_, i) => '我们接下来要讨论第' + i + '个问题。').join('');
  for (const d of x.docs.slice(1)) x.raw.set(d.id, { text: intro + d.text });
  const result = await activityReplay({ ...x, memory: true }, async (rows) =>
    rows.map((xs) => {
      expect(xs.length).toBeLessThanOrEqual(6);
      const i = xs.findIndex((s) => s.includes(name));
      return i < 0 ? '0' : i + 1 + '|' + name + '|确认|' + xs[i].match(/巡演第.期/)?.[0];
    }),
  );
  expect(result.first).toMatchObject({ memory: 2, repeat: 2, projected: { covered: 2 } });
});
it.each(['future', 'duplicate', 'late', 'hidden', 'wrong run', 'wrong workspace'])(
  'excludes %s from memory at the first cutoff',
  async (why) => {
    const x = setup();
    x.facts = x.facts.slice(0, 1);
    if (why === 'duplicate') x.docs.forEach((d) => (d.family = 'copy'));
    if (why === 'future') x.docs[0].ingestedAt = '50';
    if (why === 'late') {
      x.runs[0].at = '92';
      x.clock.finished.set('1', '92');
    }
    if (why === 'hidden') x.raw.set('1', { text: '<!--' + x.docs[0].text + '-->' });
    if (why === 'wrong run') x.facts[0].runId = 'new';
    if (why === 'wrong workspace') x.facts[0].workspaceId = 'other';
    const r = await activityReplay({ ...x, memory: true }, read);
    expect(r.first.memory).toBe(0);
  },
);

it('distinguishes a missing reference from an absent name and from a lost sentence', async () => {
  const { activityVisibility } = await import('../../../scripts/knowledge/meeting-activity-sources.js');
  const x = setup();
  x.facts = x.facts.slice(0, 1);
  const intro = Array.from({ length: 10 }, (_, i) => '我们接下来要讨论第' + i + '个问题。').join('');
  x.raw.set('2', { text: intro + x.docs[1].text });
  x.raw.set('3', { text: '<!--青禾剧社-->本月活动的方案定了吗？' });
  const input = {
    ...x,
    scopes: [{ id: 'a', name: '青禾剧社总团', aliases: [name], kind: 'client' as const, status: 'active' }],
    refs: x.docs.map((d) => ({ meetingId: d.id, scopeId: 'a', kind: 'client' })),
  };
  const r = activityVisibility(input);
  expect(r.first.client).toMatchObject({
    referenced: 3,
    inTranscript: 2,
    plain: 1,
    memory: 2,
    gained: 1,
    lost: 0,
  });
  expect(r.first.project.referenced).toBe(0);
  expect(JSON.stringify(r)).not.toContain(name);
  x.deny.add('2:a');
  expect(activityVisibility(input).first.client.referenced).toBe(2);
});

it('keeps the original turn number when a standalone hidden preface shifts every visible utterance', async () => {
  const x = setup();
  for (const d of x.docs) x.raw.set(d.id, { text: '<!--会议前言-->\n\n' + d.text });
  x.facts.forEach((f) => (f.turns = [2]));
  const check = vi.fn(async (rows: string[][]) =>
    rows.map((xs) => '1|青禾剧社|确认|' + xs[0].match(/巡演第.期/)?.[0]),
  );
  const r = await activityReplay({ ...x, memory: true }, check);
  expect(r.first).toMatchObject({
    sampled: 3,
    anchored: 3,
    grounded: 3,
    memory: 2,
    projected: { covered: 2 },
  });
  expect(JSON.stringify(check.mock.calls)).not.toContain('会议前言');
});
it('does not rescue a hidden turn by matching its words elsewhere', async () => {
  const x = setup();
  for (const d of x.docs) x.raw.set(d.id, { text: '<!--\n\n' + d.text + '\n\n-->\n\n' + d.text });
  x.facts.forEach((f) => (f.turns = [2]));
  const r = await activityReplay({ ...x, memory: true }, read);
  expect(r.first.memory).toBe(0);
  expect(r.first.anchored).toBe(0);
});

it('counts the same quoted reference name in an independent prior sample, never aliases pieced together', async () => {
  const { activityVisibility } = await import('../../../scripts/knowledge/meeting-activity-sources.js');
  const x = setup();
  const input = {
    ...x,
    scopes: [{ id: 'a', name, aliases: ['云鹊戏班'], kind: 'client' as const, status: 'active' }],
    refs: x.docs.map((d) => ({ meetingId: d.id, scopeId: 'a', kind: 'client' })),
  };
  x.raw.set('2', { text: '云鹊戏班确认了场地。' });
  const score = () => activityVisibility(input);
  expect(score().first.client.paired).toEqual({ full: 1, plain: 1, memory: 1 });
  expect(score().back.client.paired).toEqual({ full: 2, plain: 2, memory: 2 });
  x.runs[0].at = '95';
  x.clock.finished.set('1', '95');
  expect(score().first.client.paired.full).toBe(0);
  x.docs[2].family = '1';
  expect(score().back.client.paired.memory).toBe(0);
});

it('isolates two-character forms and counts only explicitly named child scopes', async () => {
  const { activityVisibility } = await import('../../../scripts/knowledge/meeting-activity-sources.js');
  const x = setup();
  const scope = {
    id: 'a',
    parentId: 'root',
    name: '长名字',
    aliases: ['青禾'],
    kind: 'client' as const,
    status: 'active',
    createdAt: '11',
  };
  const v = activityVisibility({
    ...x,
    scopes: [scope],
    refs: x.docs.map((d) => ({ meetingId: d.id, scopeId: 'a', kind: 'client' })),
  });
  expect(v.first.client.names).toEqual({ shortOnly: 3, aliasOnly: 3, childOnly: 3, notYetAvailable: 1 });
  expect(v.first.client.shortMemory).toBe(3);
});
