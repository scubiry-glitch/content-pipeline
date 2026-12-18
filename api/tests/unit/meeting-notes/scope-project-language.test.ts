import { it, expect } from 'vitest';
import {
  projectLanguage,
  type LanguageInput,
} from '../../../src/modules/meeting-notes/scope/projectLanguage.js';
import { languageStudy } from '../../../scripts/knowledge/meeting-project-language.js';

const workspace = 'w';
const work = '枫港展览布景设计方案施工图';
const action = '本周复核展馆防火审批文件';
const unrelated = '安排票务预约系统支付接口联调';
const org = '蓝山工作室';
function fixture(): LanguageInput {
  const docs = [
    work + '。\n\n' + action,
    work + '，' + action,
    work,
    action,
    unrelated,
    unrelated + '迭代',
  ].map((s, i) => ({
    workspace,
    id: String(i),
    family: String(i),
    day: '2026-03-0' + (i + 1),
    when: i ? '10' : '20',
    text: s + '。\n\n' + org + '要核定预算' + i + '。\n\n' + org + '安排项目排期' + i + '。',
    nodes: i
      ? []
      : [
          {
            key: 'mn.commitment:k',
            kind: 'mn.commitment',
            text: action,
            sourceText: action,
            originalAction: true,
            quote: action,
          },
        ],
  }));
  return {
    workspace,
    docs,
    catalog: ['p', 'q'].map((id) => ({
      workspace,
      id,
      kind: 'project',
      name: id,
      status: 'active',
      createdAt: '06',
    })),
    deny: new Set(),
    finished: new Map(docs.map((d) => [d.id, d.id === '0' ? '22' : '12'])),
    refs: docs
      .slice(1)
      .map((d) => ({ meetingId: d.id, kind: 'project', scopeId: +d.id < 4 ? 'p' : 'q', boundAt: '13' })),
    anchors: [{ workspace, meeting: '0', key: 'mn.commitment:k', at: '21', turns: [2] }],
    runs: docs.map((d) => ({
      workspace,
      meeting: d.id,
      runId: 'r' + d.id,
      first: true,
      last: true,
      at: d.id === '0' ? '22' : '12',
    })),
    subjects: docs.flatMap((d) =>
      ['要核定预算', '安排项目排期'].map((s, i) => ({
        workspaceId: workspace,
        meetingId: d.id,
        id: d.id + '-' + i,
        runId: 'r' + d.id,
        subject: org,
        entity: 'entity',
        entityType: 'company',
        predicate: '计划',
        object: s,
        createdAt: d.id === '0' ? '21' : '11',
        quote: org + s + d.id,
        turns: [(d.id === '0' ? 3 : 2) + i],
      })),
    ),
  };
}
function result(x: LanguageInput, mode: 'first' | 'feedback' | 'directory' | 'back' = 'first') {
  return projectLanguage(x)(mode).find((r) => r.meeting === '0');
}
it('separates two projects at one institution using work and original Stage actions', () => {
  const s = fixture();
  expect(result(s)).toMatchObject({
    body: 'p',
    action: 'p',
    rest: 'p',
    paired: 'p',
    within: 'p',
    shared: true,
  });
  const before = result(s);
  s.docs.reverse();
  s.refs.reverse();
  s.refs.push({ meetingId: '0', kind: 'project', scopeId: 'q', boundAt: '20' });
  expect(result(s)).toEqual(before);
});
it('keeps old speech fixed when recovering later feedback and only then opens the directory', () => {
  const s = fixture();
  for (const r of s.refs) if (r.scopeId === 'p') r.boundAt = '20';
  expect(result(s)?.body).toBeUndefined();
  expect(result(s, 'feedback')?.body).toBe('p');
  s.catalog[0].createdAt = '20';
  expect(result(s, 'feedback')?.body).toBeUndefined();
  expect(result(s, 'directory')?.body).toBe('p');
  for (const d of s.docs.slice(1, 4)) d.when = '20';
  expect(result(s, 'directory')?.body).toBeUndefined();
  expect(result(s, 'back')?.body).toBe('p');
});
it('prevents late action or subject facts from entering any first-arrival comparison', () => {
  for (const mode of ['first', 'feedback', 'directory'] as const) {
    const s = fixture();
    s.anchors[0].at = '23';
    s.subjects[0].createdAt = '23';
    expect(result(s, mode)).toMatchObject({ shared: false });
    expect(result(s, mode)?.paired).toBeUndefined();
  }
});
it('requires a first successful analysis and excludes later source runs', () => {
  const s = fixture();
  s.finished = new Map();
  expect(result(s)).toBeUndefined();
  expect(result(s, 'back')?.body).toBe('p');
  const t = fixture();
  for (const r of t.runs.slice(1)) r.at = '23';
  expect(result(t)?.shared).toBe(false);
});
it('does not conflate a namesake, other workspace, clipped quotation, duplicate turn or different run', () => {
  for (const patch of [
    { entity: 'other' },
    { workspaceId: 'other' },
    { quote: '不存在的引文内容' },
    { turns: [4] },
    { runId: 'later' },
    { entityType: 'project' as const },
  ]) {
    const s = fixture();
    Object.assign(s.subjects[0], patch);
    expect(result(s)?.within).toBeUndefined();
  }
});
it('excludes own family and cross-workspace or simultaneous sources even with future labels', () => {
  for (const patch of [{ workspace: 'other' }, { family: '0' }, { day: '2026-03-01' }, { when: '20' }]) {
    const s = fixture();
    for (const d of s.docs.slice(1, 4)) Object.assign(d, patch);
    expect(result(s, 'directory')?.body).toBeUndefined();
  }
});
it('drops disputed source families and counts independent renditions once', () => {
  const s = fixture();
  for (const d of s.docs.slice(1, 4)) d.family = '1';
  expect(result(s)?.paired).toBeUndefined();
  s.refs.push({ ...s.refs[0], scopeId: 'q' });
  expect(result(s)?.body).toBeUndefined();
});
it('does not promote a runner-up after a denial, or a source with a withdrawn label', () => {
  const s = fixture();
  s.deny = new Set(['0:p']);
  expect(result(s)?.body).toBeUndefined();
  s.deny = new Set(['1:p', '2:p', '3:p']);
  expect(result(s)?.body).toBeUndefined();
});
it('requires two different projects to compare and vetoes tied language', () => {
  const s = fixture();
  s.refs = s.refs.slice(0, 3);
  expect(result(s)?.body).toBeUndefined();
  const t = fixture();
  t.docs[0].text = org;
  expect(result(t)?.body).toBeUndefined();
});
it('does not turn opposing action and background signals into agreement', () => {
  const s = fixture();
  s.docs[1].text = work;
  s.refs[2].scopeId = 'q';
  expect(result(s)?.rest).toBe('p');
  expect(result(s)?.action).toBe('q');
  expect(result(s)?.paired).toBeUndefined();
});
it('scores gaps independently and returns aggregate data only', () => {
  const s = fixture();
  s.refs.push({ meetingId: '0', scopeId: 'p', kind: 'project', boundAt: '25', confirmed: true });
  const stats = languageStudy(s, { first: [], back: [] });
  expect(stats.first.body.gain.hit).toBe(1);
  expect(stats.first.paired.manual.hit).toBe(1);
  expect(JSON.stringify(stats)).not.toContain(org);
  const filled = languageStudy(s, { first: [{ meeting: '0', scope: 'q' }], back: [] });
  expect(filled.first.body.gain.hit).toBe(0);
  expect(filled.first.body.disagree).toBe(1);
});

it('pairs changed predictions on the same meetings without crediting future feedback to first arrival', () => {
  const s = fixture();
  for (const r of s.refs) if (r.scopeId === 'p') r.boundAt = '23';
  s.refs.push({ meetingId: '0', scopeId: 'p', kind: 'project', boundAt: '25' });
  const result = languageStudy(s, { first: [], back: [] });
  expect(result.changes.feedback).toMatchObject({ found: 1, corrected: 0, broken: 0, lost: 0 });
  expect(result.first.body.gain.hit).toBe(0);
  expect(result.feedback.body.gain.hit).toBe(1);
});
it('keeps late directory choices out of the first baseline and leaves existing coverage alone', () => {
  const s = fixture();
  s.catalog[0].createdAt = '21';
  s.refs.push({ meetingId: '0', scopeId: 'p', kind: 'project', boundAt: '25' });
  const result = languageStudy(s, { first: [{ meeting: '0', scope: 'p' }], back: [] });
  expect(result.changes.directory.found).toBe(1);
  const covered = languageStudy(s, { first: [{ meeting: '0', scope: 'q' }], back: [] });
  expect(covered.changes.directory.found).toBe(0);
});

it('replays feedback at fixed checkpoints without admitting a later source, later project or target label', () => {
  const s = fixture();
  const iso = (day: number) => '2026-03-' + String(day).padStart(2, '0') + 'T00:00:00.000000Z';
  for (const d of s.docs) d.when = iso(d.id === '0' ? 10 : 2);
  s.finished = new Map([['0', iso(11)]]);
  for (const p of s.catalog) p.createdAt = iso(1);
  for (const r of s.refs) r.boundAt = iso(r.scopeId === 'p' ? 13 : 3);
  expect(resultAt(s, 'day')).toBeUndefined();
  expect(resultAt(s, 'week')).toBe('p');
  for (const r of s.refs) if (r.scopeId === 'p') r.boundAt = iso(17);
  expect(resultAt(s, 'week')).toBeUndefined();
  for (const d of s.docs.slice(1, 4)) d.when = iso(12);
  for (const r of s.refs) if (r.scopeId === 'p') r.boundAt = iso(13);
  expect(resultAt(s, 'week')).toBeUndefined();
  for (const d of s.docs.slice(1, 4)) d.when = iso(2);
  s.catalog[0].createdAt = iso(12);
  expect(resultAt(s, 'week')).toBeUndefined();
});
function resultAt(s: LanguageInput, mode: 'day' | 'week') {
  return projectLanguage(s)(mode).find((r) => r.meeting === '0')?.body;
}

it('varies only the newly admitted feedback by operator, preserving all earlier bindings', () => {
  const s = fixture();
  const at = (day: number) => '2026-01-' + String(day).padStart(2, '0') + 'T00:00:00.000000Z';
  s.finished = new Map([['0', at(16)]]);
  for (const d of s.docs) d.when = at(d.id === '0' ? 15 : 3);
  for (const p of s.catalog) p.createdAt = at(1);
  for (const r of s.refs) {
    r.boundAt = at(r.scopeId === 'p' ? 17 : 10);
    r.confirmed = r.scopeId === 'p';
  }
  const pick = (mode: 'weekRecorded' | 'weekUnrecorded') => projectLanguage(s)(mode)[0]?.body;
  expect(pick('weekRecorded')).toBe('p');
  expect(pick('weekUnrecorded')).toBeUndefined();
  for (const r of s.refs) r.confirmed = !r.confirmed;
  expect(pick('weekRecorded')).toBeUndefined();
  expect(pick('weekUnrecorded')).toBe('p');
  for (const r of s.refs) if (r.scopeId === 'p') r.boundAt = at(22);
  expect(pick('weekUnrecorded')).toBeUndefined();
});

function timedFeedback() {
  const s = fixture();
  const at = (h: string) => '2026-03-10T' + h + ':00:00.000000Z';
  for (const r of s.refs) r.boundAt = at(['', '10', '11', '11', '10', '11'][+r.meetingId]);
  s.refs.push({ meetingId: '0', scopeId: 'p', kind: 'project', boundAt: at('12') });
  return s;
}
function held(s: LanguageInput) {
  return projectLanguage(s)('back', 'hour').find((t) => t.meeting === '0');
}
it('requires two disjoint hours to prefer the same project with independent competition', () => {
  const s = timedFeedback();
  expect(held(s)).toMatchObject({ panel: 'p', panelStage: 'p', panelOrg: 'p' });
  s.refs.reverse();
  s.docs.reverse();
  expect(held(s)?.panel).toBe('p');
  for (const r of s.refs) if (r.meetingId !== '0') r.boundAt = '2026-03-10T10:05:06.500000Z';
  expect(held(s)?.body).toBe('p');
  expect(held(s)?.panel).toBeUndefined();
});
it('withholds a shared hour, including other minutes and other copies of the target', () => {
  const s = timedFeedback();
  s.refs.at(-1)!.boundAt = '2026-03-10T10:59:59.999999Z';
  expect(held(s)?.panel).toBeUndefined();
  s.docs.push({ ...s.docs[0], id: 'copy' });
  s.refs.push({ ...s.refs[1], meetingId: 'copy' });
  expect(held(s)?.body).toBeUndefined();
  expect(projectLanguage(s)('back').find((x) => x.meeting === '0')?.body).toBe('p');
});
it('a source reappearing in a withheld hour cannot lend its earlier version', () => {
  const s = timedFeedback();
  s.docs.push({ ...s.docs[1], id: 'redo' });
  s.refs.push({ ...s.refs.at(-1)!, meetingId: 'redo' });
  expect(held(s)?.panel).toBeUndefined();
});
it('a missing target binding time prevents a timed holdout, while absent labels are graded unknown', () => {
  const s = timedFeedback();
  delete s.refs.at(-1)!.boundAt;
  expect(held(s)?.body).toBeUndefined();
  s.refs.pop();
  expect(held(s)?.panel).toBe('p');
  expect(languageStudy(s, { first: [], back: [] }).held.back.panel!.gain.unknown).toBeGreaterThan(0);
});
it('preserves original subject anchors when hidden paragraphs precede both claims', async () => {
  const { subjectsOf } = await import('../../../src/modules/meeting-notes/scope/projectLanguage.js');
  const x = fixture();
  x.docs[0].text = '<!--索引-->\n\n' + x.docs[0].text;
  for (const f of x.subjects.filter((t) => t.meetingId === '0')) f.turns[0]++;
  expect(subjectsOf(x.docs[0], x, true).keys.size).toBe(1);
});
