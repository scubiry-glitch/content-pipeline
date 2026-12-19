import { teamAssignments } from '../../../scripts/knowledge/meeting-assignment-control.js';
import { expect, it, vi } from 'vitest';
import { feedbackFreeReport } from '../../../scripts/knowledge/meeting-feedback-free.js';
import { readIntake } from '../../../scripts/knowledge/meeting-intake.js';
import { auditBusiness } from '../../../scripts/knowledge/meeting-business.js';

function setup(): Parameters<typeof feedbackFreeReport>[0] {
  const workspace = 'w';
  const docs = ['x', 'y', 'z'].map((id) => ({ id, workspace, when: '2', family: id }));
  const catalog = ['甲计划', '乙计划', '青禾集团'].map((name, i) => ({
    workspace,
    id: String(i),
    name,
    kind: i === 2 ? ('client' as const) : ('project' as const),
    status: 'active',
    aliases: i === 2 ? ['青禾'] : [],
    createdAt: i === 2 ? '3' : '1',
  }));
  const rows = [
    { meeting: 'x', scope: '0' },
    { meeting: 'y', scope: '1' },
    { meeting: 'z', scope: '2' },
  ];
  return {
    workspace,
    docs,
    catalog,
    base: { first: [...rows, { meeting: 'z', kind: 'client', name: '青禾' }], back: [...rows] },
  };
}
const feedback = () => ({
  deny: new Set(['x:0']),
  refs: [
    { meetingId: 'x', scopeId: '1', kind: 'project' },
    { meetingId: 'y', scopeId: '1', kind: 'project' },
    { meetingId: 'z', scopeId: '2', kind: 'client' },
  ],
});
it('freezes both passes before reading any feedback', async () => {
  const x = setup();
  const r = await feedbackFreeReport(x, async () => {
    x.base.first.length = 0;
    x.base.back.length = 0;
    return feedback();
  });
  expect(r.first.raw.covered).toBe(3);
  expect(r.back.raw.covered).toBe(3);
  expect(r.first.raw.project).toMatchObject({ conflict: 1, hit: 1, unknown: 0 });
  expect(r.back.raw.client.hit).toBe(1);
  expect(r.first.raw.client.novel).toBe(1);
  expect(r.first.rejected.project).toBe(1);
  expect(r.first.afterVeto.covered).toBe(2);
  expect(r.first.rejected.meetings).toBe(1);
  expect(JSON.stringify(r)).not.toContain('青禾');
});
it('does not restore an explicitly rejected item as a hit or replace it by the next project', async () => {
  const x = setup();
  x.base.back.push({ meeting: 'x', scope: '1' });
  const f = feedback();
  f.refs[0].scopeId = '0';
  const r = await feedbackFreeReport(x, async () => f);
  expect(r.first.raw.project.unknown).toBe(1);
  expect(r.first.rejected.project).toBe(1);
  expect(r.back.raw.project.hit).toBe(1);
  expect(r.back.afterVeto.covered).toBe(2);
});
it('reports rejected aliases for new identities separately from exact id rejections', async () => {
  const f = feedback();
  f.deny.add('z:2');
  const r = await feedbackFreeReport(setup(), async () => f);
  expect(r.first.rejected).toEqual({ project: 1, client: 0, novel: 1, meetings: 2 });
  expect(r.back.rejected.client).toBe(1);
  expect(r.first.afterVeto.covered).toBe(1);
});
it('retains new names separately, with no positive credit from aliases', async () => {
  const x = setup();
  x.base.first.push({ meeting: 'x', kind: 'client', name: '新集团' });
  const r = await feedbackFreeReport(x, async () => feedback());
  expect(r.first.discovery).toMatchObject({ hit: 1, absent: 1 });
  expect(r.first.afterVeto.client.hit).toBe(0);
  expect(r.first.afterVeto.covered).toBe(3);
});
it('does not project ambiguous or foreign directory matches onto new proposals', async () => {
  const x = setup();
  x.catalog.push({ ...x.catalog[2], id: '3' });
  x.docs.push({ id: 'elsewhere', workspace: 'other', when: '2', family: 'e' });
  x.base.first.push({ meeting: 'elsewhere', scope: '1' });
  const r = await feedbackFreeReport(x, async () => feedback());
  expect(r.total).toBe(3);
  expect(r.first.discovery.ambiguous).toBe(1);
  x.catalog[3].workspace = 'other';
  expect((await feedbackFreeReport(x, async () => feedback())).first.discovery.hit).toBe(1);
});
it('keeps ungraded predictions in the denominator', async () => {
  const x = setup();
  x.base.first = [];
  const r = await feedbackFreeReport(x, async () => ({ refs: [], deny: new Set() }));
  expect(r.first.raw.covered).toBe(0);
  expect(r.total).toBe(3);
  expect(r.back.raw.project.unknown).toBe(2);
});
it('uses the binding gate by default and omits it only in the counterfactual', async () => {
  const query = vi.fn().mockResolvedValue({ rows: [] });
  await readIntake({ query }, 'w', ['x']);
  await readIntake({ query }, 'w', ['x'], 'feedback-free');
  expect(query.mock.calls[0][0]).toContain('mn_scope_members');
  expect(query.mock.calls[1][0]).not.toContain('mn_scope_members');
  expect(query.mock.calls[1][0]).toContain("r.state='failed'");
});
it('does not read feedback before loading the evidence, even when an event table exists', async () => {
  const query = vi.fn(async (sql: string) => {
    if (sql.includes('transaction_read_only')) return { rows: [{ safe: true }] };
    if (sql.includes('SELECT v.id::text AS id,v.title'))
      return {
        rows: [{ id: 'x', ingested_at: '2', title: 'x', text: '录音', date: '2026-01-01', names: [] }],
      };
    if (sql.includes("to_regclass('mn_scope_tag_events')")) return { rows: [{ ready: true }] };
    return { rows: [] };
  });
  const result = await auditBusiness(
    { query } as any,
    'w',
    undefined,
    true,
    undefined,
    false,
    false,
    false,
    false,
    false,
    undefined,
    undefined,
    undefined,
    undefined,
    'feedback-free',
  );
  const calls = query.mock.calls.map(([q]) => q);
  const start = calls.findIndex(
    (q) => q.includes("to_regclass('mn_scope_tag_events')") || q.includes('mn_scope_suggestions'),
  );
  expect(start).toBeGreaterThan(calls.findIndex((q) => q.includes('mn_agenda_items')));
  expect(
    calls.slice(0, start).some((q) => q.includes('FROM mn_scope_members') && !q.includes('$2::uuid IS NULL')),
  ).toBe(false);
  expect(calls.slice(start).some((q) => q.includes("event='excluded'"))).toBe(true);
  expect(result).toMatchObject({ total: 1 });
});

it('splits later name recovery from alias-only links, deduplicates sources and checks review provenance', async () => {
  const x = setup();
  x.base.first.push({ meeting: 'x', kind: 'client', name: '青禾集团' });
  x.docs[0].family = 'z';
  const f = feedback();
  f.refs.push({ meetingId: 'x', scopeId: '2', kind: 'client' });
  const r = await feedbackFreeReport(x, async () => ({
    ...f,
    sources: [
      { ...f.refs[2], workspace: 'w', source: 'replace' as const, previous: '9' },
      { ...f.refs[3], workspace: 'other', source: 'accept' as const, previous: null },
    ],
  }));
  expect(r.first.matched).toEqual({
    meetings: 2,
    families: 1,
    subjects: 1,
    canonical: 1,
    later: 2,
    reviewed: 1,
  });
});
it('never credits late creation for an equal time, a missing time or an already known name', async () => {
  for (const when of ['2', '1', undefined]) {
    const x = setup();
    x.catalog[2].createdAt = when;
    x.base.first = x.base.first.filter((p) => !('scope' in p && p.scope === '2'));
    const f = feedback();
    const r = await feedbackFreeReport(x, async () => ({
      ...f,
      sources: [{ ...f.refs[2], workspace: 'w', source: 'other' as const, previous: null }],
    }));
    expect(r.first.matched.later).toBe(0);
    expect(r.first.matched.reviewed).toBe(0);
  }
});

it('grades the earliest copy in each family before consulting feedback or later versions', async () => {
  const x = setup();
  x.docs[1].family = 'x';
  x.docs[1].when = '4';
  x.docs.reverse();
  const r = await feedbackFreeReport(x, async () => {
    x.docs.reverse();
    x.docs[0].when = '5';
    return feedback();
  });
  expect(r.independent).toEqual({ total: 2, undated: 0, tied: 0 });
  expect(r.first.earliest).toMatchObject({ covered: 1, project: { hit: 0 }, client: { novel: 1 } });
  expect(r.back.earliest).toMatchObject({ covered: 1, project: { hit: 0 }, client: { hit: 1 } });
  expect(r.back.afterVeto.families).toBe(2);
  expect(r.transitions).toMatchObject({ both: 1, neither: 1 });
});

it('pairs earliest coverage after veto and counts prior directory availability once per meeting', async () => {
  const x = setup();
  x.base.first = [
    { meeting: 'x', scope: '0' },
    { meeting: 'y', scope: '1' },
  ];
  x.base.back = [
    { meeting: 'z', scope: '2' },
    { meeting: 'x', scope: '0' },
  ];
  const replay = () => feedbackFreeReport(x, async () => feedback());
  expect((await replay()).transitions).toEqual({
    both: 0,
    firstOnly: 1,
    backOnly: 1,
    neither: 1,
    backOnlyWithPriorScope: 0,
  });
  x.base.back.push({ meeting: 'z', scope: '0' }, { meeting: 'z', kind: 'client', name: '新集团' });
  expect((await replay()).transitions).toMatchObject({ backOnly: 1, backOnlyWithPriorScope: 1 });
  x.catalog[0].createdAt = '2';
  expect((await replay()).transitions.backOnlyWithPriorScope).toBe(0);
});

it('keeps missing times in the denominator and breaks ties independently of the result', async () => {
  const x = setup();
  x.docs[1].family = 'x';
  x.docs[2].when = '';
  const evidence = {
    ...gapInput().evidence,
    intake: { triggers: new Set(['x']), titles: new Map<string, string>() },
  };
  const replay = () => feedbackFreeReport(x, async () => feedback(), evidence);
  const r = await replay();
  expect(r.independent).toEqual({ total: 2, undated: 1, tied: 1 });
  for (const pass of [r.first, r.back]) {
    expect(pass.gaps?.opportunity).toMatchObject({ target: 2, uncovered: 2, undated: 1, shortfall: 1 });
  }
  expect(r.first.earliest.covered).toBe(0);
  expect(r.back.earliest.covered).toBe(0);
  expect(r.transitions.neither).toBe(1); // undated families are reported separately
  x.docs.reverse();
  expect(await replay()).toEqual(r);
});

function gapInput() {
  const x = setup();
  x.docs = ['old', 'now', 'copy', 'later'].map((id, i) => ({
    id,
    workspace: 'w',
    family: id === 'copy' ? 'now' : id,
    when: String(2 * i + 2),
  }));
  x.base.first = x.base.back = x.docs
    .filter((d) => d.id !== 'now')
    .map((d) => ({ meeting: d.id, scope: '0' }));
  const text = '青禾集团明天交付桥梁图纸';
  const evidence = {
    registry: { workspace: 'w', reservations: [] },
    texts: new Map(
      x.docs.map((d) => [d.id, { text: d.id === 'old' ? text + '。甲计划验收。' : text + '。' }]),
    ),
    runs: x.docs.map((d) => ({
      workspace: 'w',
      meeting: d.id,
      first: true,
      last: true,
      at: d.when + '1',
      runId: 'r' + d.id,
      persistedFacts: '1',
    })),
    facts: x.docs.map((d) => ({
      workspaceId: 'w',
      meetingId: d.id,
      id: 'f' + d.id,
      subject: '青禾集团',
      predicate: '交付',
      object: '桥梁图纸',
      quote: text,
      turns: [1],
      createdAt: d.when,
      runId: 'r' + d.id,
    })),
    endpoints: x.docs.map((d) => ({
      workspaceId: 'w',
      meetingId: d.id,
      id: 'f' + d.id,
      entity: 'company-id',
      name: '青禾集团',
      entityType: 'company' as const,
      side: 'subject' as const,
      quote: text,
      turns: [1],
      createdAt: d.when,
    })),
  };
  const refs = x.docs.map((d) => ({ meetingId: d.id, scopeId: '0', kind: 'project' }));
  const replay = (denied: string[] = []) =>
    feedbackFreeReport(x, async () => ({ refs, deny: new Set(denied) }), evidence);
  return { x, evidence, refs, replay };
}
it('separates locating similar prior work from recognizing the project, without borrowing later labels', async () => {
  const { x, evidence, refs } = gapInput();
  const report = await feedbackFreeReport(
    x,
    async () => {
      evidence.facts.length = 0;
      evidence.texts.clear();
      return { refs, deny: new Set() };
    },
    evidence,
  );
  expect(report.first.gaps).toMatchObject({
    blank: 1,
    eligible: 1,
    reference: { available: 1 },
    evidence: { anchored: 1, entity: 1 },
    names: { absent: 1 },
    trace: { spoken: 1, quoted: 0, literal: 1, object: 0, both: 0, joint: 0 },
    speech: { same: 1 },
    stage: { same: 1 },
    shared: { same: 1 },
    sourceName: { hit: 1 },
  });
  expect(report.first.earliest.covered).toBe(2);
  expect(JSON.stringify(report)).not.toMatch(/甲计划|青禾集团|图纸|company-id/);
});
it('does not substitute later runs for a missing fact, count same-family sources, or turn vetoes into alternative picks', async () => {
  const { evidence, replay } = gapInput();
  evidence.facts[1].runId = 'superseding';
  evidence.runs[0].at = '5';
  const result = await replay(['now:0']);
  expect(result.first.gaps).toMatchObject({
    blank: 1,
    reference: { none: 1 },
    evidence: { missingStored: 1, anchored: 0 },
    shared: { retrieved: 0 },
    sourceName: { hit: 0 },
  });
  expect(result.first.earliest.covered).toBe(2);
});
it('audits late directories and hidden quotes without using the latest title or current alias as a first-pass name', async () => {
  const { x, evidence, replay } = gapInput();
  x.base.first[0] = { meeting: 'old', scope: '1' };
  x.catalog[0].createdAt = '4';
  x.catalog[0].aliases = ['青禾集团'];
  evidence.texts.set('now', { text: '<!--青禾集团明天交付桥梁图纸。甲计划-->' });
  const report = await replay();
  expect(report.first.gaps).toMatchObject({
    reference: { late: 1 },
    evidence: { unlocated: 1 },
    names: { spokenOnly: 0 },
  });
  expect(report.back.gaps).toMatchObject({
    reference: { available: 1 },
    evidence: { unlocated: 1 },
    names: { absent: 1 },
  });
});

it('measures whether any same-project fact source existed before ranking without feeding it into retrieval', async () => {
  const { evidence, refs, replay } = gapInput();
  const before = await replay();
  expect(before.first.gaps?.pool).toMatchObject({ anchored: 1, sameProject: 1, unnamed: 1, shared: 1 });
  refs[0].scopeId = '1';
  const changed = await replay();
  expect(changed.first.gaps?.pool).toMatchObject({ anchored: 1, sameProject: 0, shared: 0 });
  expect(changed.first.gaps?.shared).toMatchObject({ different: 1, retrieved: 1 });
  expect(changed.first.gaps?.sourceName.hit).toBe(1);
  expect(changed.first.gaps?.trace.spoken).toBe(0);
  expect(changed.back.gaps?.pool.sameProject).toBe(1);
  evidence.endpoints[0].workspaceId = 'foreign';
  const restricted = await replay();
  expect(restricted.first.gaps?.shared.retrieved).toBe(0);
  expect(restricted.first.gaps?.stage.retrieved).toBe(1);
});
it('reports a later surviving version without using it to reconstruct first-run facts', async () => {
  const { evidence, replay } = gapInput();
  evidence.runs[1].last = false;
  evidence.runs.push({ ...evidence.runs[1], first: false, last: true, runId: 'newer', at: '8' });
  evidence.facts[1].runId = 'newer';
  evidence.facts[1].createdAt = '7';
  const report = await replay();
  expect(report.first.gaps?.evidence).toMatchObject({ missingStored: 1, laterFacts: 1, anchored: 0 });
  expect(report.back.gaps?.evidence).toMatchObject({ anchored: 1, missingStored: 0, laterFacts: 0 });
});

it('separates prior uploaded speech from completed Stage work without consulting later analyses', async () => {
  const { x, evidence, replay } = gapInput();
  evidence.runs[0].at = '4';
  const report = await replay();
  expect(report.first.gaps?.intake).toMatchObject({ sameProject: 1, alsoAnchored: 1, same: 1, retrieved: 1 });
  expect(report.first.gaps?.pool.sameProject).toBe(0);
  expect(report.first.gaps?.intakeName.hit).toBe(1);
  expect(report.first.gaps?.completion).toMatchObject({
    pool: { sameProject: 1 },
    trace: { spoken: 1 },
    stage: { same: 1 },
    shared: { same: 1 },
  });
  expect(report.first.gaps?.trace.spoken).toBe(0);
  evidence.runs[0].at = '41';
  expect((await replay()).first.gaps?.completion?.pool.sameProject).toBe(0);
  expect(report.back.gaps?.completion).toBeUndefined();
  evidence.runs.shift();
  expect((await replay()).first.gaps?.intake).toEqual(report.first.gaps?.intake);
  x.docs[0].when = '4';
  expect((await replay()).first.gaps?.intake.retrieved).toBe(0);
});

it('checks project and object in the same quoted source without stitching unrelated facts together', async () => {
  const { evidence, replay } = gapInput();
  const fact = evidence.facts[0];
  const source = (quote: string) => {
    fact.quote = quote;
    evidence.texts.set('old', { text: quote + '。甲计划已完成验收。' });
  };
  const sameSource = { spoken: 1, quoted: 1, literal: 1, object: 1, both: 1 };
  source('甲计划收到青禾集团的桥梁图纸');
  expect((await replay()).first.gaps?.trace).toEqual({ ...sameSource, joint: 1 });
  source('青禾集团已交付桥梁图纸');
  evidence.facts.push({
    ...fact,
    id: 'other',
    predicate: '完成',
    object: '甲计划',
    quote: '甲计划已完成验收',
  });
  expect((await replay()).first.gaps?.trace).toEqual({ ...sameSource, joint: 0 });
  const quote = '青禾集团已完成甲计划';
  evidence.texts.set('now', { text: quote });
  Object.assign(evidence.facts[1], { quote, object: '甲计划' });
  expect((await replay()).first.gaps?.trace).toMatchObject({ spoken: 1, literal: 0, object: 0 });
});

function voices() {
  const { x, evidence, refs, replay } = gapInput();
  const quote = '我们青禾集团负责现场测绘';
  const speech = ['张三：' + quote + '。', '李四：青禾集团还要安排运输。', '张三：我们青禾集团已派人到场。'];
  evidence.texts.set('now', { text: speech.join('\n') });
  evidence.facts[1].quote = evidence.endpoints[1].quote = quote;
  refs.push({ meetingId: 'now', kind: 'client', scopeId: '2' });
  return { x, evidence, speech, replay };
}
it('finds a spoken party from another meeting before checking the target Stage subject and directory', async () => {
  const { x, evidence, replay } = voices();
  const result = await replay();
  expect(result.first.gaps?.voices?.exchange).toMatchObject({
    meetings: 1,
    links: 1,
    confirmedSubject: 1,
    hit: 1,
  });
  expect(result.first.gaps?.voices?.self).toEqual(result.first.gaps?.voices?.exchange);
  expect(result.first.earliest.covered).toBe(2);
  expect(JSON.stringify(result)).not.toMatch(/张三|李四|青禾|company-id|测绘/);
  x.catalog[2].createdAt = '4';
  expect((await replay()).first.gaps?.voices?.exchange).toMatchObject({
    confirmedSubject: 1,
    confirmedMissing: 1,
    missing: 1,
  });
  evidence.facts[1].runId = 'withdrawn';
  expect((await replay()).first.gaps?.voices?.exchange).toMatchObject({
    links: 1,
    confirmedSubject: 0,
    confirmedMissing: 0,
    missing: 1,
    hit: 0,
  });
  expect((await replay(['old:2'])).back.gaps?.voices?.exchange.hit).toBe(1);
  expect((await replay(['old:2', 'later:2'])).back.gaps?.voices?.exchange).toMatchObject({ veto: 1, hit: 0 });
  expect((await replay(['now:2'])).back.gaps?.voices?.exchange.veto).toBe(1);
});
it('keeps copied, single-speaker and hidden speech separate and ignores unavailable Stage sources', async () => {
  const { x, evidence, speech, replay } = voices();
  const change = (parts: string[]) => evidence.texts.set('now', { text: parts.join('\n') });
  change(speech.map((t) => t.replace('李四', '张三')));
  const only = (await replay()).first.gaps?.voices;
  expect(only?.single.links).toBe(1);
  expect(only?.exchange.links).toBe(0);
  for (const alt of [
    speech[0].replace('张三', '李四'),
    '<!--' + speech[1] + '-->',
    '李四：青禾集团明天交付桥梁图纸。',
  ]) {
    change([speech[0], alt, speech[2]]);
    expect((await replay()).first.gaps?.voices?.exchange.links).toBe(0);
  }
  change(speech);
  evidence.runs[0].at = '41';
  expect((await replay()).first.gaps?.voices?.exchange.links).toBe(0);
  evidence.runs[0].at = '40';
  expect((await replay()).first.gaps?.voices?.exchange.links).toBe(1);
  evidence.endpoints[0].workspaceId = 'foreign';
  expect((await replay()).first.gaps?.voices?.exchange.links).toBe(0);
  evidence.endpoints[0].workspaceId = 'w';
  x.docs[0].family = 'now';
  expect((await replay()).first.gaps?.voices?.exchange.links).toBe(0);
});

function quantityInput() {
  const fixture = gapInput();
  const { evidence, x, refs } = fixture;
  const set = (i: number, quote: string) => {
    evidence.facts[i].quote = quote;
    evidence.texts.set(x.docs[i].id, { text: quote + '。' });
  };
  set(0, '甲计划订购了青禾集团的12套桥梁图纸');
  set(1, '青禾集团完成了首批12套桥梁图纸的验收');
  set(2, '青禾集团完成了首批12套桥梁图纸的检查');
  set(3, '青禾集团完成了首批13套桥梁图纸的检查');
  refs[3].scopeId = '1';
  return { ...fixture, set };
}
it('freezes independent numeric and masked context choices before reading project references', async () => {
  const { x, refs, evidence } = quantityInput();
  const report = await feedbackFreeReport(
    x,
    async () => {
      evidence.texts.clear();
      evidence.facts.length = 0;
      return { refs, deny: new Set() };
    },
    evidence,
  );
  for (const mode of ['speech', 'stage'] as const) {
    const first = report.first.gaps?.quantities[mode],
      back = report.back.gaps?.quantities[mode];
    expect(first?.exact).toMatchObject({ retrieved: 1, same: 1, different: 0 });
    expect(first?.masked.same).toBe(1);
    expect(back?.exact.same).toBe(1);
    expect(back?.masked.different).toBe(1);
    expect(back?.paired).toMatchObject({ total: 1, exact: 1, masked: 0 });
    expect(back?.named.hit).toBe(1);
    expect(JSON.stringify(back)).not.toContain('桥梁');
  }
});
it('requires the same unit and rejects identical excerpts, ties, hidden or ungrounded Stage evidence', async () => {
  const { evidence, set, replay } = quantityInput();
  set(0, '甲计划订购了青禾集团的12份桥梁图纸');
  expect((await replay()).first.gaps?.quantities.speech.exact.retrieved).toBe(0);
  set(0, evidence.facts[1].quote);
  expect((await replay()).first.gaps?.quantities.speech.masked.retrieved).toBe(0);
  set(0, evidence.facts[1].quote.replace('12', '15'));
  expect((await replay()).first.gaps?.quantities.speech.masked.retrieved).toBe(0);
  set(0, '甲计划已验收首批12套桥梁图纸');
  set(3, evidence.facts[0].quote);
  expect((await replay()).back.gaps?.quantities.speech.exact.retrieved).toBe(0);
  evidence.facts[1].runId = 'wrong';
  const first = (await replay()).first.gaps?.quantities;
  expect(first?.stage.exact.retrieved).toBe(0);
  expect(first?.speech.exact.same).toBe(1);
  evidence.texts.set('old', { text: '<!--' + evidence.facts[0].quote + '。-->' });
  expect((await replay()).first.gaps?.quantities.speech.exact.retrieved).toBe(0);
});
it('keeps ambiguous, missing, late and excluded references out of the paired score', async () => {
  const { x, refs, replay } = quantityInput();
  expect((await replay(['now:0'])).first.gaps?.quantities.stage.named.veto).toBe(1);
  refs.push({ meetingId: 'old', scopeId: '1', kind: 'project' });
  expect((await replay()).first.gaps?.quantities.stage.paired.total).toBe(0);
  refs.splice(0, 1);
  expect((await replay()).first.gaps?.quantities.stage.exact.different).toBe(1);
  x.catalog[1].createdAt = '9';
  expect((await replay()).first.gaps?.quantities.stage.paired.total).toBe(0);
  expect((await replay()).back.gaps?.quantities.stage.exact.different).toBe(1);
  refs.splice(-1);
  expect((await replay()).first.gaps?.quantities.stage.exact.unknown).toBe(1);
});

it('sizes the independent shortfall only after vetoes, separating trigger, directory, speech and original heading', async () => {
  const { x, evidence } = gapInput();
  x.base.first = x.base.back = [
    { meeting: 'now', scope: '1' },
    { meeting: 'copy', scope: '0' },
  ];
  x.catalog[2].createdAt = '4';
  const later = '青禾集团已经完成进场验收';
  evidence.texts.get('later')!.text = later;
  evidence.facts[3].quote = evidence.endpoints[3].quote = later;
  const intake = {
    triggers: new Set(['old', 'now', 'copy']),
    titles: new Map([
      ['old', '甲计划'],
      ['now', '乙计划'],
    ]),
  };
  const refs = [
    { meetingId: 'now', scopeId: '2', kind: 'client' },
    { meetingId: 'now', scopeId: '1', kind: 'project' },
    { meetingId: 'old', scopeId: '0', kind: 'project' },
    { meetingId: 'copy', scopeId: '0', kind: 'project' },
  ];
  const report = await feedbackFreeReport(
    x,
    async () => {
      intake.triggers.clear();
      intake.titles.clear();
      evidence.texts.clear();
      x.catalog[2].createdAt = '0';
      return { refs, deny: new Set(['now:1']) };
    },
    { ...evidence, intake },
  );
  expect(report.first.gaps).toMatchObject({
    opportunity: {
      target: 3,
      uncovered: 3,
      noTrigger: 1,
      noReference: 0,
      notCreated: 1,
      existingTotal: 1,
      shortfall: 2,
      ready: { title: 1, spokenOnly: 0, unnamed: 0 },
      later: { spokenOnly: 1, repeat: 1, party: 1, crossParty: 0 },
    },
  });
  expect(report.back.gaps).toMatchObject({
    opportunity: {
      target: 3,
      uncovered: 3,
      noTrigger: 0,
      noReference: 1,
      notCreated: 0,
      existingTotal: 2,
      shortfall: 1,
      ready: { title: 1, spokenOnly: 1, unnamed: 0, quoted: 1, repeat: 1, party: 1, crossParty: 1 },
    },
  });
  expect(report.first.earliest.covered).toBe(0);
  expect(report.back.earliest.covered).toBe(0);
  expect(JSON.stringify(report)).not.toMatch(/青禾集团|甲计划|乙计划/);
});
it('counts one opportunity for several answers and ignores aliases, hidden names and other versions as first witnesses', async () => {
  const { x, evidence } = gapInput();
  x.catalog[2].createdAt = '1';
  evidence.texts.get('now')!.text = '<!--甲计划-->\n\n青禾本周验收。';
  const intake = { triggers: new Set(['now']), titles: new Map<string, string>() };
  const report = await feedbackFreeReport(
    x,
    async () => ({
      refs: [
        { meetingId: 'now', scopeId: '2', kind: 'client' },
        { meetingId: 'now', scopeId: '0', kind: 'project' },
      ],
      deny: new Set<string>(),
    }),
    { ...evidence, intake },
  );
  expect(report.first.gaps).toMatchObject({
    opportunity: {
      both: 1,
      uncovered: 1,
      existingTotal: 3,
      shortfall: 0,
      ready: { unnamed: 1, title: 0, spokenOnly: 0, repeat: 0, quoted: 0 },
    },
  });
});

it('audits mixed voices once per original paragraph, never per speaker in that paragraph', async () => {
  const { evidence, speech, replay } = voices();
  const rows = speech.map((s, i) =>
    [
      '🟢 说话人' + (i === 1 ? 2 : 1) + ' [00:00:0' + (2 * i + 1) + '] ' + s.split('：')[1],
      '🟣 说话人3 [00:00:0' + (2 * i + 2) + '] 讨论议题' + i,
    ].join('\n'),
  );
  for (const separator of ['\n\n', '\n']) {
    const text = ['Get达人', '📑 智能总结', '青禾集团启动合作。', '原文', rows.join(separator)].join('\n\n');
    evidence.texts.set('now', { text });
    const result = await replay();
    expect(result.first.gaps?.voices?.exchange.links).toBe(separator === '\n' ? 0 : 1);
  }
});

it('freezes an unregistered organization before checking later work and eventual directory feedback', async () => {
  const { x, evidence, refs, replay } = gapInput();
  x.catalog[2].createdAt = '7';
  refs.push({ meetingId: 'now', kind: 'client', scopeId: '2' });
  const later = '青禾集团收到修改后的桥梁图纸';
  evidence.texts.set('later', { text: later });
  evidence.facts[3].quote = evidence.endpoints[3].quote = later;
  const report = await replay();
  expect(report.first.gaps?.continuity.client.literal).toMatchObject({
    meetings: 1,
    links: 1,
    missing: 1,
    prior: 0,
    later: 1,
    laterWork: 1,
    laterRegistered: 1,
    hit: 1,
  });
  expect(report.back.gaps?.continuity.client.literal).toMatchObject({ prior: 1, missing: 0, hit: 1 });
  expect(report.first.earliest.covered).toBe(2);
  expect(JSON.stringify(report)).not.toMatch(/青禾|图纸|company-id/);
  evidence.runs[1].at = '8';
  expect((await replay()).first.gaps?.continuity.client.literal.later).toBe(0);
  evidence.runs[1].at = '41';
  evidence.endpoints[3].entity = 'distinct';
  expect((await replay()).first.gaps?.continuity.client.literal.later).toBe(0);
  expect((await replay(['now:2'])).first.gaps?.continuity.client.literal).toMatchObject({ veto: 1, hit: 0 });
});
it('separates indirect references grounded in another turn from literal names, summaries and actor echoes', async () => {
  const { x, refs, evidence } = gapInput();
  const line = '他们明天交付桥梁图纸';
  evidence.facts[1].quote = evidence.endpoints[1].quote = line;
  const point = {
    key: 'a',
    turn: 2,
    actor: 'p',
    statement: '安排接收桥梁图纸',
    quote: '今天安排接收桥梁图纸',
    terms: new Set(['桥梁', '图纸']),
    role: 'mn.commitment:',
    at: '41',
  };
  const first = new Map([['now', [point]]]);
  const study = async (other: string) => {
    evidence.texts.set('now', { text: [line, point.quote, other].join('\n\n') });
    const report = await feedbackFreeReport(x, async () => ({ refs, deny: new Set() }), {
      ...evidence,
      teams: { first, back: new Map() },
    });
    return report.first.gaps?.continuity.client;
  };
  const named = '今天与青禾集团核对交接地址';
  expect(await study(named)).toMatchObject({
    literal: { links: 0 },
    contextual: { links: 1 },
    action: { links: 1 },
  });
  point.turn = 1;
  expect((await study(named))?.action.links).toBe(0);
  expect((await study('<!--' + named + '-->'))?.contextual.links).toBe(0);
  evidence.endpoints[1].workspaceId = 'another';
  expect((await study(named))?.contextual.links).toBe(0);
});

it('locates missing entity links without assigning a directory identity to a raw assertion', async () => {
  const { evidence, refs, replay } = gapInput();
  refs.push({ meetingId: 'now', kind: 'client', scopeId: '2' });
  evidence.endpoints.splice(1, 1);
  const r = await replay();
  expect(r.first.gaps?.continuity.subjects).toMatchObject({
    located: 1,
    linked: 0,
    unlinked: 1,
    unlinkedClient: 1,
    unlinkedProject: 0,
    unsupported: 0,
  });
  expect(r.first.gaps?.continuity.client.literal.links).toBe(0);
  expect(r.first.earliest.covered).toBe(2);
  Object.assign(evidence.facts[1], { subjectEntityId: 'dangling' });
  expect((await replay()).first.gaps?.continuity.subjects).toMatchObject({
    located: 1,
    unlinked: 0,
    unlinkedClient: 0,
    unsupported: 1,
  });
  evidence.facts[1].turns = [9];
  expect((await replay()).back.gaps?.continuity.subjects.located).toBe(0);
});
it('keeps the project side separate and never merges conflicting subject IDs on the same name', async () => {
  const { x, evidence, refs } = gapInput();
  const point = { ...evidence.endpoints[1], entityType: 'project' as const };
  const input = { ...evidence, endpoints: [point] };
  const grade = async () =>
    (await feedbackFreeReport(x, async () => ({ refs, deny: new Set() }), input)).first.gaps?.continuity;
  expect(await grade()).toMatchObject({
    subjects: { located: 1, projectEndpoint: 1, clientEndpoint: 0, proposed: 1 },
    project: { literal: { links: 1, unmatched: 1 } },
    client: { literal: { links: 0 } },
  });
  input.endpoints.push({ ...point, id: 'other', entity: 'another' });
  input.facts.push({ ...input.facts[1], id: 'other' });
  expect((await grade())?.subjects.proposed).toBe(0);
});

it('distinguishes the project being acted on from the named organization and freezes goals before feedback', async () => {
  const { x, refs, evidence } = gapInput();
  x.base.first = x.base.first.map((r) => (r.meeting === 'old' ? { meeting: 'old', scope: '1' } : r));
  const agendas = [{ meeting: 'now', runId: 'rnow', at: '41', title: '甲计划的预算' }];
  const points = ['old', 'now'].map((meeting, i) => {
    const f = evidence.facts[i];
    const quote = '青禾集团批准甲计划的第' + (i + 1) + '期预算';
    Object.assign(f, { object: '甲计划', objectEntityId: 'entity-p', quote });
    evidence.endpoints[i].quote = quote;
    evidence.texts.set(meeting, { text: quote });
    return {
      ...evidence.endpoints[i],
      side: 'object' as const,
      entityType: 'project' as const,
      name: f.object,
      entity: 'entity-p',
      quote,
    };
  });
  const run = async () => {
    const r = await feedbackFreeReport(x, async () => ({ refs, deny: new Set() }), {
      ...evidence,
      agendas,
      endpoints: [...evidence.endpoints, ...points],
    });
    expect(r.first.earliest.covered).toBe(2);
    return r.first.gaps?.targets;
  };
  expect(await run()).toMatchObject({
    typed: 1,
    repeated: 1,
    goal: { hit: 1 },
    object: { hit: 1 },
    joint: { hit: 1 },
  });
  agendas[0].at = '42';
  points[1].entity = 'changed';
  expect(await run()).toMatchObject({
    typed: 0,
    repeated: 0,
    goal: { hit: 0 },
    object: { hit: 1 },
    joint: { hit: 0 },
  });
  points[1].entity = 'entity-p';
  evidence.runs[0].at = '4';
  expect((await run())?.repeated).toBe(0);
  x.catalog[0].createdAt = '4';
  expect(await run()).toMatchObject({ typed: 1, object: { hit: 0 } });
  points[1].workspaceId = 'other';
  expect((await run())?.typed).toBe(0);
});

it('keeps project delivery, commissioning and ambiguous same-meeting goals separate', async () => {
  const { x, refs, evidence } = gapInput();
  const row = {
    workspace: 'w',
    meeting: 'now',
    key: 'a',
    at: '41',
    action: '交付图纸',
    quote: '甲计划交付图纸',
    deliverable: '图纸',
    project: '甲计划',
    commissioner: '青禾集团',
  };
  const firstDelivery = new Map([['now', { projects: [], clients: [], proofs: [row] }]]);
  const agendas = [{ meeting: 'now', runId: 'rnow', at: '41', title: '甲计划与乙计划' }];
  evidence.texts.set('now', { text: '甲计划与乙计划。甲计划交付图纸' });
  const run = async () =>
    (
      await feedbackFreeReport(x, async () => ({ refs, deny: new Set(['now:0']) }), {
        ...evidence,
        agendas,
        firstDelivery,
      })
    ).first.gaps?.targets;
  expect(await run()).toMatchObject({
    goal: { competing: 1 },
    commissioned: 1,
    delivery: { veto: 1 },
    joint: { veto: 1 },
  });
  row.workspace = 'another';
  expect(await run()).toMatchObject({ commissioned: 0, delivery: { veto: 0 }, joint: { veto: 0 } });
});

it('counts embedded project names separately from exact objects and rejects titles of a different run', async () => {
  const { x, refs, evidence } = gapInput();
  const f = evidence.facts[1];
  f.object = '甲计划的本期预算';
  f.predicate = '批准';
  f.quote = evidence.endpoints[1].quote = '青禾集团批准甲计划的本期预算';
  evidence.texts.set('now', { text: f.quote });
  const agendas = [{ meeting: 'now', at: '41', runId: 'stale', title: '甲计划的本期预算' }];
  const result = async () =>
    (await feedbackFreeReport(x, async () => ({ refs, deny: new Set() }), { ...evidence, agendas })).first
      .gaps?.targets;
  expect(await result()).toMatchObject({
    embedded: { hit: 1 },
    object: { hit: 0 },
    goal: { hit: 0 },
    joint: { hit: 0 },
  });
  agendas[0].runId = 'rnow';
  expect((await result())?.joint.hit).toBe(1);
  f.quote = '青禾集团批准本期预算';
  evidence.texts.set('now', { text: '甲计划。' + f.quote });
  expect((await result())?.embedded.hit).toBe(0);
});

function clientReading() {
  const { x, evidence } = gapInput();
  const intake = { triggers: new Set(['now']), titles: new Map([['now', '例会']]) };
  const agendas = [{ meeting: 'now', runId: 'rnow', at: '41', title: '青禾集团 方案' }];
  const client = x.catalog[2];
  const body = ['青禾集团 授权联络。', '请 青禾集团 评审变更方案。', '青禾集团 签署初稿。'].join('\n\n');
  const refs = [{ meetingId: 'now', kind: 'client', scopeId: client.id }];
  const action = {
    workspace: 'w',
    meeting: 'now',
    key: 'mn.decision:1',
    statement: '青禾集团 授权联络',
    quote: '青禾集团 授权联络',
    turns: [1],
    created: '4',
    changed: '41',
  };
  const run = (text = body, denied: string[] = []) => {
    evidence.texts.set('now', { text });
    return feedbackFreeReport(x, async () => ({ refs, deny: new Set(denied) }), {
      ...evidence,
      teams: teamAssignments({
        ...x,
        docs: x.docs.map((d) => ({ ...d, text: evidence.texts.get(d.id)!.text })),
        runs: evidence.runs,
        actions: [action],
        people: [],
        triggers: intake.triggers,
      }),
      intake,
      agendas,
    });
  };
  return { client, body, run, agendas, refs, action };
}

it('isolates the client description requirement from the preview limit and the dated agenda', async () => {
  const { client, body, run, agendas } = clientReading();
  const r = await run();
  expect(r.first.earliest.covered).toBe(2);
  expect(r.first.gaps?.reading).toMatchObject({
    preview: { hit: 0 },
    full: { hit: 0 },
    noDescription: { hit: 1 },
    both: { hit: 1 },
    withoutAgenda: { hit: 0 },
  });
  const long = '💬'.repeat(16385) + '\n\n' + body;
  expect((await run(long)).first.gaps?.reading).toMatchObject({
    noDescription: { hit: 0 },
    both: { hit: 1 },
  });
  client.description = '参与单位';
  expect((await run(long)).back.gaps?.reading).toMatchObject({ full: { hit: 1 }, preview: { hit: 0 } });
  agendas[0].runId = 'other';
  expect((await run()).back.gaps?.reading?.both.hit).toBe(0);
  agendas[0].runId = 'rnow';
  agendas[0].at = '42';
  expect((await run()).first.gaps?.reading?.both.hit).toBe(0);
});

it('does not use future clients or rescue an excluded name, and keeps comparison labels out of classification', async () => {
  const { client, run, refs } = clientReading();
  client.createdAt = '4';
  const r = await run();
  expect(r.first.gaps?.reading?.both.hit).toBe(0);
  expect(r.back.gaps?.reading?.both.hit).toBe(1);
  expect((await run(undefined, ['now:2'])).back.gaps?.reading?.both.veto).toBe(1);
  refs[0].scopeId = 'elsewhere';
  expect((await run()).back.gaps?.reading?.both.unknown).toBe(1);
});

it('checks actual speech and later withdrawals separately from the truncated attachment', async () => {
  const { run, body } = clientReading();
  const r = await run(
    'Get达人\n\n📑 智能总结\n\n' + body + '\n\n原文\n\n🟢 说话人1 [00:00:01] 介绍本周完成的报告。',
  );
  expect(r.first.gaps?.reading).toMatchObject({ both: { hit: 1 }, speech: { hit: 0 } });
  const late = await run(body + '\n\n' + '字'.repeat(17000) + '\n\n青禾集团 不参与本次工作。');
  expect(late.first.gaps?.reading).toMatchObject({
    noDescription: { hit: 1 },
    both: { hit: 0 },
    speech: { hit: 0 },
  });
});

it('checks the original statement and the quote when no person can be resolved', async () => {
  const { run, action } = clientReading();
  expect((await run()).first.gaps?.reading?.action.hit).toBe(1);
  action.statement = '授权联络';
  expect((await run()).first.gaps?.reading?.action.hit).toBe(0);
});

it('distinguishes a full action list from actual overflow and a verified institutional owner', async () => {
  const { x, evidence, refs } = gapInput();
  const runs = evidence.runs.map((r) => ({
    ...r,
    assigned: true,
    groups: '2',
    commitments: r.meeting === 'now' ? '13' : '12',
  }));
  const owner = {
    workspace: 'w',
    meeting: 'now',
    at: '41',
    key: 'k',
    entity: 'e',
    name: '青禾集团',
    task: '制作展板',
    quote: '青禾集团负责制作展板。',
  };
  const firstDelivery = new Map([['now', { clients: [], projects: [], owners: [owner] }]]);
  const report = await feedbackFreeReport(x, async () => ({ refs, deny: new Set() }), {
    ...evidence,
    runs,
    firstDelivery,
  });
  expect(report.first.gaps?.responsibility).toEqual({
    assigned: 3,
    merged: 3,
    beyond: 1,
    saved: 0,
    owners: 1,
    separate: 1,
  });
  expect(report.back.gaps?.responsibility.owners).toBe(0);
});
