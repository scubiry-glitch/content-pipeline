import { it, expect } from 'vitest';
import {
  growCohorts,
  calibrate,
  type Evidence,
} from '../../../src/modules/meeting-notes/scope/workCohorts.js';
const w = 'w',
  x = [1, 0, 0],
  y = [0, 1, 0],
  z = [0, 0, 1];
function row(id: string, a = x, b = a, when = id): Evidence {
  return { workspace: w, id, when, family: id, views: [a, b], goal: a, action: a, triggered: true };
}
const rows = [row('1'), row('2', y), row('3'), row('4', y), row('5')];
const peers = (
  docs: Evidence[],
  id: string,
  first = true,
  mode: Parameters<typeof growCohorts>[3] = 'split',
) => growCohorts(w, docs, first, mode).find((d) => d.meeting === id)?.peers;
it('learns a conservative separating value from within-meeting and cross-meeting scores', () => {
  expect(calibrate([0.9, 0.8], [0.1, 0.4])).toBeCloseTo(0.6);
  expect(calibrate([0.1], [0.5])).toBeUndefined();
  expect(calibrate([], [])).toBeUndefined();
});
it('freezes membership at intake and backfills the origin after independent recurrence', () => {
  expect(peers(rows, '1')).toEqual([]);
  expect(peers(rows, '3')).toEqual(['1']);
  expect(peers(rows, '5')).toEqual(['1', '3']);
  expect(peers(rows, '1', false)).toEqual(['3', '5']);
  expect(peers(rows, '2', false)).toEqual(['4']);
  expect(growCohorts(w, [...rows].reverse(), true, 'split')).toEqual(growCohorts(w, rows, true, 'split'));
});
it('withholds mixed work and prevents joining two groups through an intermediate meeting', () => {
  const bridge = row('3', x, y);
  const trial = [...rows.slice(0, 2), bridge, row('4', z), row('5', x)];
  expect(peers(trial, '3')).toEqual([]);
  expect(peers(trial, '5')).toEqual(['1']);
  expect(peers(trial, '2', false)).toEqual([]);
});
it('does not accept a same-time peer, repeated rendition, future evidence or foreign workspace', () => {
  const docs = [
    row('1'),
    row('2', y),
    { ...row('3'), family: '1' },
    { ...row('4'), workspace: 'other' },
    row('5', x, x, '1'),
  ];
  expect(peers(docs, '1')).toEqual([]);
  expect(peers(docs, '5')).toEqual([]);
  expect(peers(docs, '3')).toEqual([]);
  expect(peers(docs, '4')).toBeUndefined();
  expect(peers([...rows, row('6', z)], '3')).toEqual(peers(rows, '3'));
  expect(() => growCohorts('', docs, true, 'split')).toThrow();
});
it('preserves missing triggers in the backfill and requires actual Stage agreement in the action arm', () => {
  const trial = [row('1'), row('2', y), { ...row('3'), triggered: false }, { ...row('4'), action: y }];
  expect(peers(trial, '3')).toBeUndefined();
  expect(peers(trial, '3', false)).toContain('1');
  expect(peers(trial, '4', true, 'action')).toEqual([]);
  expect(peers(trial, '4', true, 'split')).toEqual(['1']);
  expect(peers([...rows.slice(0, 2), { ...row('3'), action: [] }], '3', true, 'action')).toEqual([]);
});
it('refuses a tied group choice and cannot use an empty half as a vote', () => {
  expect(peers([row('1'), row('2', y), row('3', [1, 1, 0])], '3')).toEqual([]);
  expect(peers([row('1'), row('2', y), row('3', x, [])], '3')).toEqual([]);
});

it('keeps the nearest-meeting control local and never propagates a source through a chain', () => {
  expect(peers(rows, '5', true, 'nearest')).toEqual([]);
  expect(peers(rows, '4', true, 'nearest')).toEqual(['2']);
  expect(peers(rows, '1', false, 'nearest')).toEqual([]);
});
it('does not copy a match to a version of the same meeting', () => {
  const dup = { ...row('6'), family: '3' };
  expect(peers([...rows, dup], '6')).toEqual([]);
  expect(peers([...rows, dup], '6', false)).toEqual([]);
});
it('assesses simultaneous arrivals with the same history and includes them only later', () => {
  const trial = [...rows.slice(0, 2), row('3'), row('4', x, x, '3'), row('5')];
  expect(peers(trial, '3')).toEqual(['1']);
  expect(peers(trial, '4')).toEqual(['1']);
  expect(peers(trial, '5')).toEqual(['1', '3', '4']);
});

import { cohortStudy, gradeLinks } from '../../../scripts/knowledge/meeting-work-cohorts.js';
import type { Sample } from '../../../src/modules/meeting-notes/scope/conditionalRanking.js';
const data: Sample = {
  workspace: w,
  docs: rows.map((d, i) => ({
    ...d,
    title: i % 2 ? '剧场' : '灯箱',
    text: (i % 2 ? '剧场演出' : '灯箱安装') + i,
  })),
  refs: rows.map((d, i) => ({ meetingId: d.id, scopeId: i % 2 ? 'b' : 'a', kind: 'project', boundAt: '8' })),
  catalog: ['a', 'b'].map((id) => ({
    id,
    name: id,
    workspace: w,
    kind: 'project',
    status: 'active',
    createdAt: '7',
  })),
  triggered: new Set(rows.map((d) => d.id)),
  deny: new Set(),
  anchors: [],
  runs: new Map(),
  nodes: new Map(),
};
const base = { first: [], back: [] };
const links = [
  { meeting: '1', peers: [] },
  { meeting: '3', peers: ['1'] },
  { meeting: '5', peers: ['1', '3'] },
];
it('separates eventual membership from evidence that can name a project at arrival', () => {
  const a = gradeLinks(data, links, true, base);
  expect(a.late).toMatchObject({ total: 3, linked: 2, same: 2 });
  expect(a.total.covered).toBe(0);
  const b = gradeLinks(data, links, false, base);
  expect(b.late.same).toBe(2);
  expect(b.total.project.hit).toBe(2);
  expect(b.repeated.project.hit).toBe(1);
  const c = gradeLinks(
    { ...data, catalog: data.catalog.map((s) => ({ ...s, createdAt: '0' })) },
    links,
    true,
    base,
  );
  expect(c.total.covered).toBe(0);
});
it('vetoes conflicting, incomplete or rejected witnesses and does not cherry pick', () => {
  const different = data.refs.map((r) => (r.meetingId === '3' ? { ...r, scopeId: 'b' } : r));
  const s = gradeLinks({ ...data, refs: different }, links, false, base);
  expect(s.late).toMatchObject({ different: 1, mixed: 1 });
  expect(s.repeated.covered).toBe(0);
  const missing = gradeLinks(
    { ...data, refs: data.refs.filter((r) => r.meetingId !== '1') },
    links,
    false,
    base,
  );
  expect(missing.repeated.covered).toBe(0);
  const denied = gradeLinks({ ...data, deny: new Set(['5:a']) }, links, false, base);
  expect(denied.repeated.covered).toBe(0);
});
it('only reports anonymous counts and does not treat one encoder window as two halves', async () => {
  const encode = async (ts: string[]) => ts.map((t) => [t.includes('灯箱') ? x : y]);
  const s = await cohortStudy(data, base, encode);
  expect(s.first.split.all.linked).toBe(0);
  expect(s.back.split.total.covered).toBe(0);
  expect(JSON.stringify(s)).not.toContain('灯箱');
  const r = await cohortStudy(data, base, async (ts) => (await encode(ts)).map(([v]) => [v, v]));
  expect(r.first.split.late.same).toBe(3);
  expect(r.back.split.late.same).toBe(5);
});

it('blocks an apparent project consensus if a source rendition contradicts it or excludes it', () => {
  const e = { ...data, docs: [...data.docs, { ...data.docs[0], id: 'copy' }] };
  const more = { ...e, refs: [...data.refs, { ...data.refs[0], meetingId: 'copy', scopeId: 'b' }] };
  expect(gradeLinks(more, links, false, base).total.covered).toBe(0);
  expect(gradeLinks({ ...e, deny: new Set(['copy:a']) }, links, false, base).total.covered).toBe(0);
  expect(gradeLinks({ ...e, deny: new Set(['copy:b']) }, links, false, base).total.covered).toBe(2);
});
it('does not import a label or veto from a later source version at first classification', () => {
  const e = {
    ...data,
    refs: data.refs.map((r) => ({ ...r, boundAt: '2' })),
    catalog: data.catalog.map((s) => ({ ...s, createdAt: '0' })),
    docs: [...data.docs, { ...data.docs[0], id: 'copy', when: '6' }],
    deny: new Set(['copy:a']),
  };
  expect(gradeLinks(e, links, true, base).total.covered).toBe(2);
  expect(gradeLinks(e, links, false, base).total.covered).toBe(0);
});

it('resolves frozen anonymous evidence only from later independent sources, keeping cold starts separate', async () => {
  const encode = async (ts: string[]) => ts.map((t) => (t.includes('灯箱') ? [x, x] : [y, y]));
  const r = await cohortStudy(data, base, encode);
  expect(r.first.split.total.covered).toBe(0);
  expect(r.frozen.split.latePicks).toMatchObject({ covered: 3, project: { hit: 3 } });
  expect(r.frozen.split.repeated.project.hit).toBe(1);
  const c = { ...data, refs: data.refs.filter((r) => r.meetingId === '5') };
  const b = await cohortStudy(c, base, encode);
  expect(b.frozen.split.total.covered).toBe(0);
});
it('keeps a group without an independent prior match out of retroactive resolution', async () => {
  const encode = async (ts: string[]) => ts.map((t) => (t.includes('灯箱') ? [x, x] : [y, y]));
  const r = await cohortStudy(data, { ...base, back: [{ meeting: '3', scope: 'a' }] }, encode);
  expect(r.frozen.split.latePicks.covered).toBe(2);
  expect(r.frozen.split.gain.covered).toBe(2);
  expect(r.back.split.gain.covered).toBe(4);
});

it('isolates agreement between independent views from the complete group test', () => {
  const trial = [row('1'), row('2', y), row('3', [0.75, 0, 0.66], [0.74, 0, 0.67]), row('4', x, y)];
  expect(peers(trial, '3', true, 'pair')).toEqual(['1']);
  expect(peers(trial, '4', true, 'pair')).toEqual([]);
  expect(peers(trial, '4', true, 'nearest')).toEqual([]);
});
it('checks every member even when the latest peer is similar, separating mean from weakest overlap', () => {
  const b = [0.48, 0, Math.sqrt(1 - 0.48 ** 2)];
  const trial = [row('1'), row('2', y), row('3', x, b)];
  expect(peers(trial, '3', true, 'pair')).toEqual(['1']);
  expect(peers(trial, '3', true, 'split')).toEqual([]);
  expect(peers(trial, '3', true, 'mean')).toEqual(['1']);
});
