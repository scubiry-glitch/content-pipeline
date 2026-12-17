import { it, expect } from 'vitest';
import { matchCharters } from '../../../src/modules/meeting-notes/scope/projectCharters.js';
const scope = {
  workspace: 'w',
  id: 'p',
  kind: 'project' as const,
  status: 'active',
  createdAt: '1',
  updatedAt: '1',
  name: '青峰改造',
  description: '水泵、阀门、图纸、验收',
};
function event(id: string, when: string, name = '', words = ['水泵', '阀门']) {
  const nodes = words.map((word, i) => {
    const text = name + word + '需要逐项核对' + id + i;
    return {
      key: id + i,
      kind: 'mn.commitment',
      quote: text,
      sourceText: text,
      text,
      actor: 'person' + i,
      originalAction: true,
    };
  });
  const doc = {
    workspace: 'w',
    when,
    id,
    family: id,
    title: name + '工作讨论',
    text: nodes.map((n) => n.text).join('\n\n'),
    nodes,
    goals: words,
    links: new Set<string>(),
  };
  const anchors = nodes.map((n, i) => ({ key: n.key, workspace: 'w', meeting: id, turns: [i + 1] }));
  return { doc, anchors };
}
const a = event('a', '2', scope.name),
  b = event('b', '3', scope.name),
  q = event('q', '4');
const run = (events = [a, b, q], scopes = [scope], deny = new Set<string>()) => {
  const r = matchCharters(
    'w',
    events.map((t) => t.doc),
    scopes,
    events.flatMap((t) => t.anchors),
    deny,
    [],
  );
  return { first: r.first.find((x) => x.meeting === 'q'), back: r.back.find((x) => x.meeting === 'q') };
};
it('finds an unnamed project from independently grounded work in the charter and historical cases', () => {
  const r = run();
  expect(r.first).toMatchObject({ declared: 'p', learned: 'p', crew: 'p', checked: 'p' });
  expect(JSON.stringify(r)).not.toMatch(/水泵|青峰|person/);
});
it('separates unknown or late descriptions from the learned profile', () => {
  for (const updatedAt of ['', '4', '5']) {
    const r = run(undefined, [{ ...scope, updatedAt }]);
    expect(r.first?.declared).toBeUndefined();
    expect(r.first?.learned).toBe('p');
    expect(r.back?.declared).toBe('p');
  }
  expect(run(undefined, [{ ...scope, createdAt: '4' }]).first?.learned).toBeUndefined();
});
it('never accepts a repeated version, an excluded source, a later event or another workspace as independent support', () => {
  for (const patch of [
    { workspace: 'else' },
    { when: '4' },
    { when: '5' },
    { family: 'a' },
    { text: a.doc.text },
  ]) {
    expect(run([a, { ...b, doc: { ...b.doc, ...patch } }, q]).first?.learned).toBeUndefined();
  }
  expect(run(undefined, undefined, new Set(['a:p'])).first?.learned).toBeUndefined();
  expect(run(undefined, undefined, new Set(['q:p'])).back?.checked).toBeUndefined();
});
it('vetoes a competing project teaching the same combination even if previously seen less often', () => {
  const other = { ...scope, id: 'other', name: '新港工程' };
  const r = run([a, b, event('x', '2', other.name), q], [scope, other]);
  expect(r.first?.declared).toBeUndefined();
  expect(r.first?.learned).toBeUndefined();
  expect(r.first?.checked).toBeUndefined();
});
it('does not let duplicate turns, a topic, a single task or an unlocated summary confirm work', () => {
  for (const last of [
    { ...q, anchors: q.anchors.slice(0, 1) },
    { ...q, doc: { ...q.doc, nodes: q.doc.nodes.map((n) => ({ ...n, originalAction: false })) } },
    { ...q, anchors: q.anchors.map((t) => ({ ...t, workspace: 'else' })) },
  ]) {
    const row = run([a, b, last]).first;
    expect(row?.declared).toBeUndefined();
    expect(row?.learned).toBeUndefined();
  }
  expect(run(undefined, [{ ...scope, description: '不涉及水泵、阀门' }]).first?.declared).toBeUndefined();
});
it('can propose work without establishing the same team and never crosses competing profiles', () => {
  const isolated = { ...q, doc: { ...q.doc, nodes: q.doc.nodes.map((n) => ({ ...n, actor: 'different' })) } };
  const r = run([a, b, isolated]);
  expect(r.first?.crew).toBeUndefined();
  expect(r.first?.learned).toBe('p');
});

it('scores the hidden reference only after freezing and never relabels an earlier peer with future information', async () => {
  const { charterReport } = await import('../../../scripts/knowledge/meeting-charters.js');
  const predicted = run();
  const rows = { first: [predicted.first!], back: [predicted.back!] };
  const group = { meeting: 'q', actions: 2, peers: [], multiple: false, crew: 'a', crewName: 'other' };
  const peers = { first: [group], back: [group] };
  const score = (id?: string) =>
    charterReport(
      'w',
      [a.doc, q.doc],
      [scope],
      new Set(),
      { first: new Set(['a']), back: new Set(['a']) },
      rows,
      peers,
      id ? [{ meetingId: 'q', scopeId: id, kind: 'project' }] : [],
      ['q'],
    );
  expect(score('p').first.all).toMatchObject({ uniqueReference: 1, existing: 1, described: 1, versioned: 1 });
  expect(score().back.all).toMatchObject({ uniqueReference: 0, existing: 0, described: 0, versioned: 0 });
  expect(score('p').first.hidden.checked.hit).toBe(1);
  expect(score('p').first.crew.name.conflict).toBe(1);
  expect(score('other').first.all.checked.conflict).toBe(1);
  expect(score().first.all.checked.unknown).toBe(1);
  expect(JSON.stringify(score('p'))).not.toMatch(/青峰|阀门/);
});

it('cannot attribute an action pair to the same team when the two owners exchanged assignments', () => {
  const swapped = {
    ...q,
    doc: { ...q.doc, nodes: q.doc.nodes.map((n, i) => ({ ...n, actor: 'person' + (1 - i) })) },
  };
  expect(run([a, b, swapped]).first?.crew).toBeUndefined();
});
it('requires both pieces of a charter to come from separate decisions even when a second action repeats the same two objects', () => {
  const dup = event('q', '4', '', ['水泵和阀门', '水泵和阀门']);
  expect(run([a, b, dup]).first?.declared).toBeUndefined();
});

const context = (ev: typeof a, words = '图纸和验收') => ({
  ...ev,
  doc: { ...ev.doc, text: ev.doc.text + '\n\n' + words + '需要另开讨论' + ev.doc.id },
});
const brief = { ...scope, description: '图纸、验收' };
const background = Array.from({ length: 10 }, (_, i) => event('z' + i, '2', '', '方案 设计'.split(' ')));
it('retrieves a charter from two recurring spoken terms and a team carrying commitments without an explicit project', () => {
  const r = run([...background, context(event('c', '3')), context(q)], [brief]);
  expect(r.first).toMatchObject({ spoken: 'p', teamProfile: 'p', distinctive: 'p' });
  expect(r.first?.declared).toBeUndefined();
  expect(run([context(a), context(q)], [brief]).first?.distinctive).toBeUndefined();
});
it('checks whether the same profile also occurs across unrelated meetings', () => {
  const noise = background.map((t) => context(t));
  expect(run([...noise, context(a), context(q)], [brief]).back?.distinctive).toBeUndefined();
  const late = run([...background, context(a), context(q)], [{ ...brief, updatedAt: '5' }]);
  expect(late.first?.teamProfile).toBeUndefined();
  expect(late.back?.teamProfile).toBe('p');
});
it('blocks repeated meetings, cross-tenant support, other teams, rejected sources, unspoken terms and competing descriptions', () => {
  const left = context(a),
    right = context(q);
  const check = (x = left, scopes = [brief], deny = new Set<string>()) =>
    run([x, right], scopes, deny).first?.teamProfile;
  for (const patch of [
    { family: 'q' },
    { workspace: 'else' },
    { when: '5' },
    { nodes: left.doc.nodes.slice(1) },
  ])
    expect(check({ ...left, doc: { ...left.doc, ...patch } })).toBeUndefined();
  expect(check(left, [brief, { ...brief, id: 'r', name: '北区项目' }])).toBeUndefined();
  for (const id of ['a:p', 'q:p']) expect(check(left, [brief], new Set([id]))).toBeUndefined();
  expect(check(context(a, '<!-- 图纸和验收 -->'))).toBeUndefined();
  expect(check(context(a, '不涉及图纸和验收'))).toBeUndefined();
  expect(check(context(a, '验收'))).toBeUndefined();
});

it('separates a ubiquitous competing profile from a distinctive one before checking team evidence', () => {
  const broad = { ...brief, name: '西区工程', id: 'broad', description: '设计、施工' };
  const common = background.map((t) => context(t, '设计和施工'));
  const both = [context(a, '图纸验收和设计施工'), context(q, '图纸验收和设计施工')];
  const r = run([...common, ...both], [brief, broad]);
  expect(r.first?.spoken).toBeUndefined();
  expect(r.first?.filtered).toBe('p');
  expect(r.first?.filteredTeam).toBe('p');
  expect(run([...common, ...both], [brief, broad], new Set(['a:p'])).first?.filteredTeam).toBeUndefined();
  expect(
    run([...common, ...both], [brief, broad, { ...brief, id: 'other' }]).first?.filteredTeam,
  ).toBeUndefined();
  expect(
    run([...common.map((t) => ({ ...t, doc: { ...t.doc, when: '5' } })), ...both], [brief, broad]).first
      ?.filtered,
  ).toBeUndefined();
});
