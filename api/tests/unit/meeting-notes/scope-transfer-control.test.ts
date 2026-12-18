import { teamAssignments } from '../../../scripts/knowledge/meeting-assignment-control.js';
import { createHash } from 'node:crypto';
import { expect, it } from 'vitest';
import type { GapEvidence } from '../../../scripts/knowledge/meeting-project-gaps.js';
import { feedbackFreeReport } from '../../../scripts/knowledge/meeting-feedback-free.js';
import { matchedHit } from '../../../scripts/knowledge/meeting-transfer-control.js';

it('keeps the exact number of examples per project, including zero scores and competing ties', () => {
  // Draw one example of each project. Two of the six draws favour a, one ties.
  const rows = [
    { project: 'a', score: 5 },
    { project: 'b', score: 4 },
    { project: 'a', score: 3 },
    { project: 'b', score: 3 },
    { project: 'a', score: 0 },
  ];
  const keep = new Map([
    ['a', 1],
    ['b', 1],
  ]);
  expect(matchedHit(rows, keep, 'a')).toBeCloseTo(2 / 6);
  expect(matchedHit(rows, keep, 'b')).toBeCloseTo(3 / 6);
  expect(matchedHit(rows, new Map([['a', 2]]), 'a')).toBeCloseTo(1);
  expect(matchedHit(rows, new Map(), 'b')).toBe(0);
});

const at = (d: number) => '2026-01-' + String(d).padStart(2, '0') + 'T00:00:00.000000Z';
function input() {
  const workspace = 'w';
  const word = '乐团完成舞台灯光联调';
  const docs = ['far', 'competitor', 'near', 'copy', 'target'].map((id, i) => ({
    id,
    workspace,
    when: at(i + 2),
    family: id === 'copy' ? 'near' : id,
  }));
  const catalog = ['a', 'b'].map((id) => ({
    workspace,
    id,
    name: id + '方案',
    status: 'active',
    kind: 'project' as const,
    createdAt: at(1),
  }));
  const base = docs.slice(0, -1).map((d) => ({ meeting: d.id, scope: 'a' }));
  const refs = docs.map((d) => ({
    meetingId: d.id,
    confirmed: false,
    kind: 'project',
    scopeId: d.id === 'competitor' ? 'b' : 'a',
    boundAt: at(
      d.id === 'far' ? 2 : d.id === 'competitor' ? 3 : d.id === 'near' ? 8 : d.id === 'target' ? 8 : 5,
    ),
  }));
  const evidence = {
    texts: new Map(
      docs.map((d) => [
        d.id,
        { text: d.id === 'far' ? '议定剧场票价。' : d.id === 'competitor' ? '完成舞台灯光。' : word + '。' },
      ]),
    ),
    runs: [{ workspace, meeting: 'target', at: at(7), first: true, last: true, runId: 'r' }],
    facts: [
      {
        workspaceId: workspace,
        meetingId: 'target',
        id: 'f',
        createdAt: at(7),
        runId: 'r',
        subject: '乐团',
        predicate: '完成',
        object: '舞台灯光联调',
        quote: word,
        turns: [1],
      },
    ],
    endpoints: [],
  };
  const replay = (deny: string[] = []) =>
    feedbackFreeReport(
      { workspace, docs, catalog, base: { first: base, back: base } },
      async () => ({ refs, deny: new Set(deny) }),
      evidence,
    );
  return { refs, docs, catalog, evidence, replay };
}

it('isolates feedback timing from source counts without adding a project to official coverage', async () => {
  const { refs, docs, replay } = input();
  const r = await replay();
  expect(r.first.earliest.covered).toBe(3);
  expect(r.back.earliest.covered).toBe(3);
  expect(r.first.gaps?.transfer.speech).toMatchObject({ different: 1, hit: 0 });
  expect(r.back.gaps?.transfer.speech).toMatchObject({ hit: 1, different: 0 });
  expect(r.back.gaps?.transfer.stage.hit).toBe(1);
  expect(r.back.gaps?.transfer.hold.speech).toMatchObject({ total: 1, full: 1, day: 0, matched: 0.5 });
  expect(r.back.gaps?.transfer.stable.hit).toBe(0);
  expect(JSON.stringify(r.back.gaps?.transfer)).not.toMatch(/target|competitor|乐团|舞台|方案/);
  docs.reverse();
  refs.reverse();
  expect((await replay()).back.gaps?.transfer).toEqual(r.back.gaps?.transfer);
  expect((await replay(['near:a'])).back.gaps?.transfer.speech.different).toBe(1);
  expect((await replay(['target:a'])).back.gaps?.transfer.speech.veto).toBe(1);
});

it('requires independent feedback a day apart for agreement and never reads a future source on arrival', async () => {
  const { refs, evidence, replay, catalog } = input();
  evidence.texts.set('far', { text: '乐团完成舞台灯光联调和票价测算。' });
  const r = await replay();
  expect(r.back.gaps?.transfer.stable.hit).toBe(1);
  expect(r.first.gaps?.transfer.stable.hit).toBe(0);
  refs[2].boundAt = at(6);
  expect((await replay()).first.gaps?.transfer.stable.hit).toBe(0);
  refs[2].boundAt = at(5);
  expect((await replay()).first.gaps?.transfer.stable.hit).toBe(1);
  expect((await replay()).first.gaps?.transfer.operator.hit).toBe(0);
  refs[0].confirmed = refs[2].confirmed = true;
  expect((await replay()).first.gaps?.transfer.operator.hit).toBe(1);
  refs[0].boundAt = at(4).replace('.000000', '.000001');
  expect((await replay()).first.gaps?.transfer.stable.hit).toBe(0);
  refs[0].boundAt = at(4);
  expect((await replay()).first.gaps?.transfer.stable.hit).toBe(1);
  evidence.facts[0].runId = 'withdrawn';
  expect((await replay()).back.gaps?.transfer.stable.hit).toBe(0);
  catalog[0].createdAt = at(6);
  expect((await replay()).first.gaps?.transfer.speech.hit).toBe(0);
});

function titles() {
  const workspace = 'w';
  const { catalog } = input();
  const topic = '乐团巡演舞台联调';
  const ids = ['one', 'two', 'three', 'rival', 'copy', 'target'];
  const docs = ids.map((id, i) => ({ id, workspace, when: at(2 + i), family: id === 'copy' ? 'one' : id }));
  const base = docs.slice(0, -1).map((d) => ({ meeting: d.id, scope: 'a' }));
  const refs = docs.map((d) => ({
    meetingId: d.id,
    scopeId: d.id === 'rival' ? 'b' : 'a',
    kind: 'project',
    boundAt: d.when,
  }));
  const texts = new Map(ids.map((id) => [id, { text: topic + '。剧场票价核定。' }]));
  const proof = (id: string) => ({
    runId: id,
    turns: [1],
    sourceHash: createHash('sha256').update(texts.get(id)!.text).digest('hex'),
  });
  const topics = new Map(
    ids.map((id) => [
      id,
      {
        topic: id === 'rival' ? '剧场票价核定' : topic,
        proof: proof(id) as unknown,
      },
    ]),
  );
  const runs = docs.map((d) => ({
    meeting: d.id,
    workspace,
    first: true,
    last: true,
    at: d.when,
    runId: d.id,
  }));
  const evidence: GapEvidence = { texts, runs, topics, facts: [], endpoints: [] };
  const replay = (deny: string[] = []) =>
    feedbackFreeReport(
      { workspace, docs, catalog, base: { first: base, back: base } },
      async () => ({ refs, deny: new Set(deny) }),
      evidence,
    );
  return { topics, runs, refs, replay, proof };
}

it('compares generated topics against speech on the same independent sources without changing tags', async () => {
  const { topics, replay, refs } = titles();
  const r = await replay();
  expect(r.first.earliest.covered).toBe(4);
  expect(r.first.gaps?.transfer.topics).toMatchObject({
    eligible: 1,
    traced: 1,
    projects: 1,
    largest: 1,
    tracedTriple: { hit: 1 },
    triple: { hit: 1 },
    spread: { hit: 0 },
    speechTriple: { hit: 0 },
    popular: { hit: 1 },
  });
  expect(JSON.stringify(r)).not.toMatch(/巡演|剧场|"(target|rival)"/);
  expect((await replay(['target:a'])).back.gaps?.transfer.topics.triple.veto).toBe(1);
  expect((await replay(['one:a'])).back.gaps?.transfer.topics.triple.hit).toBe(0);
  refs[2].boundAt = at(7);
  expect((await replay()).first.gaps?.transfer.topics.triple.hit).toBe(0);
  refs[2].boundAt = at(4);
  topics.get('two')!.topic = '乐团巡演舞台';
  topics.get('three')!.topic = '乐团巡演';
  expect((await replay()).first.gaps?.transfer.topics.spread.hit).toBe(1);
  refs[1].boundAt = at(4);
  expect((await replay()).first.gaps?.transfer.topics.spread.hit).toBe(0);
  for (const key of ['two', 'three', 'rival']) topics.get(key)!.topic = topics.get('target')!.topic;
  expect((await replay()).back.gaps?.transfer.topics.triple.hit).toBe(0);
});

it('isolates title versions, stale source content and later analysis from first-run evidence', async () => {
  const { topics, replay, runs, proof } = titles();
  runs[2].at = at(7);
  expect((await replay()).first.gaps?.transfer.topics.triple.hit).toBe(0);
  runs[2].at = at(4);
  const t = topics.get('target')!;
  t.proof = null;
  const legacy = await replay();
  expect(legacy.first.gaps?.transfer.topics.eligible).toBe(0);
  expect(legacy.back.gaps?.transfer.topics).toMatchObject({ eligible: 1, traced: 0, triple: { hit: 1 } });
  for (const change of [{ sourceHash: 'stale' }, { turns: [99] }, { runId: 'other' }]) {
    t.proof = { ...proof('target'), ...change };
    expect((await replay()).back.gaps?.transfer.topics.eligible).toBe(0);
  }
  t.proof = proof('target');
  t.topic = '乐团巡演与舞台联调';
  expect((await replay()).first.gaps?.transfer.topics.eligible).toBe(0);
  t.proof = { ...proof('target'), turns: [1, 1] };
  expect((await replay()).first.gaps?.transfer.topics.triple.hit).toBe(1);
});

function collaboration(agendas?: GapEvidence['agendas']) {
  const { catalog } = input();
  const workspace = 'w';
  const docs = ['popular1', 'popular2', 'source', 'copy', 'target'].map((id, i) => {
    const common = id.startsWith('popular');
    const parts = common
      ? ['复核票房销售报表', '更新票价调整方案']
      : id === 'target'
        ? ['今天完成调音设备验收', '安排复核舞台供电线路']
        : ['昨天启动调音设备验收', '明天安排舞台供电线路'];
    return {
      id,
      workspace,
      when: at(i + 2),
      family: id === 'copy' ? 'source' : id,
      parts,
      text: parts.join('。\n\n') + '。',
    };
  });
  const people = ['solo', 'clerk', 'engineer'].map((id) => ({ id, workspace, at: at(1) }));
  const runs = docs.map((d) => ({
    meeting: d.id,
    workspace,
    first: true,
    last: true,
    runId: d.id,
    at: d.when,
  }));
  const actions = docs.flatMap((d) =>
    d.parts.map((quote, j) => ({
      meeting: d.id,
      workspace,
      actor: d.id.startsWith('popular') ? 'solo' : people[j + 1].id,
      key: 'mn.commitment:' + d.id + j,
      quote,
      statement: quote,
      task: agendas && j === 0 ? undefined : quote,
      turns: [j + 1],
      created: d.when,
      changed: d.when,
    })),
  );
  const refs = docs.map((d) => ({
    meetingId: d.id,
    kind: 'project',
    scopeId: d.id.startsWith('popular') ? 'a' : 'b',
    confirmed: false,
    boundAt: d.when,
  }));
  const base = docs.slice(0, -1).map((d) => ({ meeting: d.id, scope: 'a' }));
  const x = {
    workspace,
    docs,
    catalog,
    people,
    actions,
    runs,
    base: { first: base, back: base },
    triggers: new Set<string>(),
  };
  const attendees = ['source', 'target'].map((meeting, i) => ({
    workspace,
    meeting,
    at: at(i ? 6 : 4),
    person: 'observer',
    dated: true,
    linked: true,
  }));
  const replay = (deny: string[] = []) =>
    feedbackFreeReport(x, async () => ({ refs, deny: new Set(deny) }), {
      attendees,
      agendas,
      runs,
      facts: [],
      endpoints: [],
      texts: new Map(docs.map((d) => [d.id, d])),
      teams: teamAssignments(x),
    });
  return { replay, actions, people, refs, runs, docs, base, attendees, catalog };
}

it('separates uncommon projects with grounded joint work from team overlap, copies and binding batches', async () => {
  const { replay, actions, refs } = collaboration();
  const r = await replay();
  for (const v of [r.first, r.back]) {
    expect(v.earliest.covered).toBe(3);
    expect(v.gaps?.transfer.team).toMatchObject({
      compared: 1,
      popular: { different: 1 },
      pairPopular: { different: 1 },
      pairSpeech: { hit: 1 },
      pair: { hit: 1 },
      roles: { hit: 1 },
      work: { hit: 1 },
      agreement: { hit: 1 },
      blind: { hit: 1 },
      separated: { hit: 1 },
      projects: 1,
      largest: 1,
      sources: 1,
      recurringSource: 1,
      actorPairs: 1,
      recurringPair: 1,
      reciprocal: 0,
    });
    expect(JSON.stringify(v.gaps?.transfer.team)).not.toMatch(/设备|engineer|clerk|target/);
  }
  refs[4].boundAt = at(4);
  expect((await replay()).back.gaps?.transfer.team.separated.hit).toBe(0);
  expect((await replay(['target:b'])).first.gaps?.transfer.team.blind.veto).toBe(1);
  actions[4].statement = actions[5].statement = '办理其他手续';
  expect((await replay()).back.gaps?.transfer.team).toMatchObject({ roles: { hit: 1 }, work: { hit: 0 } });
  actions[5].actor = actions[4].actor;
  expect((await replay()).back.gaps?.transfer.team.pair.hit).toBe(0);
});

it('requires two live independent people and excludes late analysis and stale quotes', async () => {
  const { replay, people, runs, actions } = collaboration();
  runs[2].at = at(6);
  const late = await replay();
  expect(late.first.gaps?.transfer.team.pair.hit).toBe(0);
  expect(late.back.gaps?.transfer.team.pair.hit).toBe(1);
  runs[2].at = at(4);
  people[2].at = at(5);
  expect((await replay()).first.gaps?.transfer.team.pair.hit).toBe(0);
  people[2].workspace = 'other';
  expect((await replay()).back.gaps?.transfer.team.pair.hit).toBe(0);
  people[2].workspace = 'w';
  actions[5].turns = [1];
  expect((await replay()).back.gaps?.transfer.team.pair.hit).toBe(0);
});

it('counts mutual choices in both directions without turning them into earlier evidence', async () => {
  const { replay, base, docs } = collaboration();
  base.splice(2);
  const r = await replay();
  expect(r.first.gaps?.transfer.team).toMatchObject({ earlier: 1, reciprocal: 0 });
  expect(r.back.gaps?.transfer.team).toMatchObject({
    pair: { hit: 2 },
    sources: 2,
    earlier: 1,
    reciprocal: 2,
    actorPairs: 1,
    recurringPair: 2,
  });
  docs.reverse();
  expect((await replay()).back.gaps?.transfer.team).toEqual(r.back.gaps?.transfer.team);
});

it('locks a raw speech source before testing the distinct attendee, actor and independent project name', async () => {
  const { replay, attendees, base, catalog, refs } = collaboration();
  catalog[1].name = '调音设备';
  const r = await replay();
  for (const side of [r.first, r.back]) {
    expect(side.gaps?.transfer.roster).toMatchObject({
      cross: 1,
      named: { hit: 1 },
      linked: { hit: 1 },
      uncommon: { hit: 1 },
      earlier: { hit: 1 },
      common: { hit: 0 },
      operator: { hit: 0 },
      apart: { hit: 1 },
    });
    expect(JSON.stringify(side.gaps?.transfer.roster)).not.toMatch(/observer|调音|clerk/);
  }
  expect((await replay(['target:b'])).back.gaps?.transfer.roster.uncommon.veto).toBe(1);
  expect((await replay(['source:b'])).back.gaps?.transfer.roster.named.hit).toBe(0);
  refs[2].boundAt = at(7);
  expect((await replay()).first.gaps?.transfer.roster.uncommon.hit).toBe(0);
  refs[2].boundAt = at(4);
  attendees[0].linked = false;
  expect((await replay()).back.gaps?.transfer.roster.linked.hit).toBe(0);
  // The nearest meetings choose each other on backfill.
  base.push({ meeting: 'target', scope: 'a' });
  expect((await replay()).back.gaps?.transfer.roster).toMatchObject({
    coveredUncommon: { hit: 2 },
    uncommon: { hit: 0 },
  });
});

it('keeps confirmation clocks and actor identity separate, without using the latest roster at intake', async () => {
  const { attendees, replay, actions } = collaboration();
  attendees[0].at = at(6);
  const r = await replay();
  expect(r.first.gaps?.transfer.roster.cross).toBe(0);
  expect(r.back.gaps?.transfer.roster.cross).toBe(1);
  attendees[0].at = at(4);
  attendees[1].at = at(7);
  expect((await replay()).first.gaps?.transfer.roster.cross).toBe(0);
  attendees[1].at = at(6);
  attendees[0].workspace = 'other';
  expect((await replay()).back.gaps?.transfer.roster.cross).toBe(0);
  attendees[0].workspace = 'w';
  for (const a of attendees) a.person = 'clerk';
  actions[5].actor = 'clerk';
  expect((await replay()).back.gaps?.transfer.roster.cross).toBe(0);
});

it('requires the same pair to pass both identity and distinct-action checks', async () => {
  const { replay, actions, refs, attendees } = collaboration();
  refs[2].confirmed = true;
  expect((await replay()).first.gaps?.transfer.roster.stable.hit).toBe(1);
  for (const p of [...attendees]) {
    p.person = 'clerk';
    attendees.push({ ...p, person: 'engineer', linked: false });
  }
  actions[5].key = 'mn.decision:changed';
  actions[5].task = '';
  expect((await replay()).first.gaps?.transfer.roster).toMatchObject({
    independent: { hit: 1 },
    linked: { hit: 1 },
    stable: { hit: 0 },
  });
});

function comparison() {
  const { docs, catalog, refs, evidence } = input();
  const base = docs.slice(0, -1).map((d) => ({ meeting: d.id, scope: 'a' }));
  const sample = { workspace: 'w', docs, catalog, base: { first: base, back: base } };
  for (const d of docs.slice(1, -1)) {
    evidence.runs.push({ ...evidence.runs[0], meeting: d.id, runId: d.id, at: d.when });
    evidence.facts.push({
      ...evidence.facts[0],
      meetingId: d.id,
      runId: d.id,
      id: d.id,
      createdAt: d.when,
      quote: evidence.texts.get(d.id)!.text.slice(0, -1),
    });
  }
  evidence.runs.push({ ...evidence.runs[0], meeting: 'far', runId: 'far', at: at(2) });
  refs[2].boundAt = at(4);
  refs[3].scopeId = 'b'; // A later copy cannot vote against the first upload.
  refs[4].scopeId = 'b';
  const deny = new Set(['target:a']);
  const sources = [{ ...refs[4], workspace: 'w', source: 'replace' as const, previous: 'a' }];
  const run = () => feedbackFreeReport(sample, async () => ({ refs, deny, sources }), evidence);
  return { run, refs, evidence, deny, sources, catalog, base };
}

it('separates missing fact batches from zero similarity on the same two alternatives', async () => {
  const x = comparison();
  const r = await x.run();
  for (const pass of [r.first, r.back]) {
    const view = pass.gaps?.choice.project;
    expect(view?.pairs).toBe(1);
    expect(view?.observed).toMatchObject({ previous: 1, replacement: 0 });
    expect(view?.zeroFilled).toMatchObject({ previous: 0, replacement: 1 });
    expect(view?.availability.replacement).toBe(1);
    expect(view?.directory).toMatchObject({ veto: 1, hit: 0 });
    expect(pass.earliest.covered).toBe(3);
    expect(JSON.stringify(view)).not.toContain('舞台');
  }
  x.evidence.facts.push({
    ...x.evidence.facts[0],
    meetingId: 'far',
    runId: 'far',
    id: 'far',
    createdAt: at(2),
    quote: '议定剧场票价',
  });
  const view = (await x.run()).back.gaps!.choice.project;
  expect(view.observed.replacement).toBe(1);
  expect(view.availability.tie).toBe(1);
});

it('holds out the target, late references and late facts before comparing alternatives', async () => {
  const x = comparison();
  x.refs[2].boundAt = at(6);
  expect((await x.run()).first.gaps!.choice.project.observed.unavailable).toBe(1);
  x.refs[2].boundAt = at(4);
  x.evidence.runs.find((r) => r.meeting === 'near')!.at = at(6);
  const r = await x.run();
  expect(r.first.gaps!.choice.project.observed.unavailable).toBe(1);
  expect(r.back.gaps!.choice.project.observed.previous).toBe(1);
  x.sources[0].workspace = 'foreign';
  expect((await x.run()).back.gaps!.choice.project.pairs).toBe(0);
});

it('masks directory names and refuses a source with rejected or ambiguous support', async () => {
  const x = comparison();
  x.catalog[0].name = '完成舞台灯光';
  expect((await x.run()).back.gaps!.choice.project.observed.unavailable).toBe(1);
  x.catalog[0].name = '甲方案';
  x.deny.add('near:a');
  expect((await x.run()).back.gaps!.choice.project.observed.unavailable).toBe(1);
  x.deny.delete('near:a');
  x.refs.push({ ...x.refs[2], scopeId: 'b' });
  expect((await x.run()).back.gaps!.choice.project.observed.unavailable).toBe(1);
});

it('does not let the target veto open a new retrieval attempt or omit an unavailable comparison', async () => {
  const x = comparison();
  x.base.push({ meeting: 'target', scope: 'a' });
  const r = (await x.run()).back.gaps!.choice.project;
  expect(r.directory.veto).toBe(0);
  expect(r.pairs).toBe(1);
  x.evidence.runs[0].runId = '';
  expect((await x.run()).back.gaps!.choice.project.observed.unavailable).toBe(1);
});

it('requires separate action quotes by the same actor in the same role on both sides', async () => {
  const { docs, refs, catalog, base, runs, actions, people } = collaboration();
  const x = {
    docs,
    catalog,
    runs,
    actions,
    people,
    workspace: 'w',
    triggers: new Set<string>(),
    base: { first: base, back: base },
  };
  const facts = docs.map((d) => ({
    id: d.id,
    workspaceId: 'w',
    meetingId: d.id,
    runId: d.id,
    createdAt: d.when,
    turns: [1],
    quote: d.parts[0],
    subject: '乐团',
    predicate: '复核',
    object: '设备',
  }));
  const run = () =>
    feedbackFreeReport(
      x,
      async () => ({
        refs,
        deny: new Set(['target:a']),
        sources: [{ ...refs[4], workspace: 'w', previous: 'a', source: 'replace' as const }],
      }),
      { runs, facts, endpoints: [], texts: new Map(docs.map((d) => [d.id, d])), teams: teamAssignments(x) },
    );
  expect((await run()).back.gaps!.choice.project.sameRole.unavailable).toBe(1);
  actions[0].actor = 'engineer';
  const r = (await run()).first.gaps!.choice.project;
  expect(r.sameRole.replacement).toBe(1);
  expect(r.withRole.hit).toBe(1);
  people[2].at = at(7);
  expect((await run()).first.gaps!.choice.project.sameRole.unavailable).toBe(1);
});

function agendaTrial() {
  const agendas: NonNullable<GapEvidence['agendas']> = [];
  const x = collaboration(agendas);
  x.people.length = 0; // membership does not require a resolved person
  for (const d of x.docs) {
    const [decision, promise] = x.actions.filter((a) => a.meeting === d.id);
    decision.key = 'mn.decision:' + d.id;
    agendas.push({
      workspace: 'w',
      meeting: d.id,
      title: '讨论',
      at: d.when,
      runId: d.id,
      members: [decision.key, promise.key],
    });
  }
  return { ...x, agendas };
}

it('requires two independent actions and distinguishes a split agenda from missing membership', async () => {
  const { replay, agendas, refs, actions } = agendaTrial();
  const r = await replay();
  for (const pass of [r.first, r.back]) {
    expect(pass.earliest.covered).toBe(3);
    expect(pass.gaps?.agenda).toMatchObject({
      paired: 1,
      same: { hit: 1 },
      split: { hit: 0 },
      any: { hit: 1 },
    });
  }
  const source = agendas[2];
  agendas.push({ ...source, members: [source.members!.pop()!] });
  const split = (await replay()).first.gaps?.agenda;
  expect(split).toMatchObject({ same: { hit: 0 }, split: { hit: 1 } });
  source.members!.push(agendas.at(-1)!.members![0]);
  expect((await replay()).first.gaps?.agenda).toMatchObject({
    same: { hit: 0 },
    split: { hit: 0 },
    any: { hit: 1 },
  });
  agendas.pop();
  refs[2].scopeId = 'a';
  expect((await replay()).first.gaps?.agenda.same.different).toBe(1);
  refs[2].boundAt = at(7);
  expect((await replay()).first.gaps?.agenda.same.unavailable).toBe(1);
  expect((await replay(['target:a'])).back.gaps?.agenda.same.veto).toBe(1);
  actions.at(-1)!.turns = [1];
  expect((await replay()).back.gaps?.agenda).toMatchObject({ paired: 0, decision: { different: 1 } });
});

it.each([{ runId: 'stale' }, { at: at(8) }, { workspace: 'other' }])(
  'rejects unrelated agenda metadata %j',
  async (patch) => {
    const { replay, agendas } = agendaTrial();
    Object.assign(agendas[2], patch);
    expect((await replay()).first.gaps?.agenda).toMatchObject({
      same: { hit: 0 },
      split: { hit: 0 },
      any: { hit: 1 },
    });
  },
);
