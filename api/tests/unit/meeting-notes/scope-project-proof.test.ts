import { it, expect } from 'vitest';
import {
  readProjectEvidence,
  independentProjects,
  completeProjects,
} from '../../../src/modules/meeting-notes/scope/projectProof.js';
import type { LanguageInput } from '../../../src/modules/meeting-notes/scope/projectLanguage.js';
import type { DeliveryPolicy, GrowthTag } from '../../../src/modules/meeting-notes/scope/deliveryGrowth.js';

const ws = 'w',
  decision = '维修船舱底部的防水涂层',
  task = '交付防水涂层现场照片';
function fixture(): LanguageInput {
  const docs = [
    decision + '。\n\n' + task + '。',
    decision + '，' + task + '用于验收',
    decision + '并现场拍照',
    task + '和船舱施工记录',
    '排练儿童剧的谢幕动作',
    '排练儿童剧开场及谢幕',
  ].map((text, i) => ({
    workspace: ws,
    id: 'm' + i,
    when: i ? '10' : '30',
    day: '2026-01-0' + (i + 1),
    text,
    nodes: [],
  }));
  const x: LanguageInput = {
    workspace: ws,
    docs,
    catalog: ['船舱', '剧场'].map((name, i) => ({
      workspace: ws,
      id: 'p' + i,
      kind: 'project',
      name,
      createdAt: '01',
      status: 'active',
    })),
    deny: new Set(),
    anchors: [],
    runs: [],
    subjects: [],
    finished: new Map([['m0', '35']]),
    refs: docs
      .slice(1)
      .map((m, i) => ({ kind: 'project', scopeId: i < 3 ? 'p0' : 'p1', meetingId: m.id, boundAt: '20' })),
  };
  x.docs[0].nodes = ['mn.decision', 'mn.commitment'].map((kind, i) => ({
    kind,
    key: kind + ':x',
    text: i ? task : decision,
    sourceText: i ? task : decision,
    originalAction: true,
    quote: i ? task : decision,
  }));
  x.anchors = x.docs[0].nodes.map((n, i) => ({
    key: n.key,
    workspace: ws,
    meeting: 'm0',
    turns: [i + 1],
    at: '33',
  }));
  return x;
}
const policy: DeliveryPolicy = {
  workspace: ws,
  families: new Map(),
  manualProjects: new Map(),
  deny: new Set(),
  reservations: [],
};
const result = (x: LanguageInput, first = true) => independentProjects(x, first).get('m0');
it('discovers the project from two grounded activities, then repeats without the closest day', () => {
  const x = fixture();
  expect(result(x)).toBe('p0');
  x.refs.push({ kind: 'project', meetingId: 'm0', scopeId: 'p1', boundAt: '31' });
  expect(result(x, false)).toBe('p0');
  x.refs.reverse();
  x.docs.reverse();
  x.catalog.reverse();
  expect(result(x)).toBe('p0');
});
it.each([
  'lastDay',
  'copy',
  'two',
  'excluded',
  'aborted',
  'missing',
  'foreign',
  'subjectOnly',
  'noName',
  'sameQuote',
  'otherProject',
  'rejected',
  'stale',
  'ambiguous',
  'noAlternative',
] as const)('abstains on %s', (mode) => {
  const x = fixture();
  if (mode === 'lastDay') x.docs[2].day = x.docs[1].day;
  if (mode === 'copy') x.docs[2].family = 'm1';
  if (mode === 'two') x.refs.splice(2, 1);
  if (mode === 'excluded') x.deny = new Set(['m1:p0']);
  if (mode === 'aborted') x.docs[0].nodes[1].originalAction = false;
  if (mode === 'missing') x.finished = new Map();
  if (mode === 'foreign') x.docs[2].workspace = 'else';
  if (mode === 'subjectOnly') x.anchors = [];
  if (mode === 'noName') {
    x.docs[0].text = x.docs[0].text.replace('船舱', '船仓') + '\n\n船舱。';
    x.docs[0].nodes[0].quote = decision.replace('船舱', '船仓');
  }
  if (mode === 'sameQuote') {
    x.docs[0].nodes[1].quote = decision;
    x.anchors[1].turns = [1];
  }
  if (mode === 'otherProject' || mode === 'rejected') {
    const prefix = mode === 'otherProject' ? '在剧场讨论' : '不属于船舱，';
    x.docs[0].text = prefix + x.docs[0].text;
  }
  if (mode === 'stale') x.catalog[0].createdAt = '31';
  if (mode === 'ambiguous') x.catalog[1].name = '船舱';
  if (mode === 'noAlternative') x.refs = x.refs.slice(0, 3);
  expect(result(x)).toBeUndefined();
});
it('drops a same-chain example only in the backfill stress test', () => {
  const x = fixture();
  const related = new Map([['m0', new Set(['m1'])]]);
  expect(result(x, false)).toBe('p0');
  expect(independentProjects(x, false, new Set(), false, related).size).toBe(0);
  expect(() => independentProjects(x, true, new Set(), false, related)).toThrow(/backfill/);
});
it('never lets a lock become a target or an obstacle to independent history', () => {
  const x = fixture();
  expect(independentProjects(x, false, new Set(['m1'])).get('m0')).toBe('p0');
  expect(independentProjects(x, false, new Set(['m0'])).size).toBe(0);
});
it('excludes alternate renditions even when their complete transcripts differ', async () => {
  const x = fixture();
  const meetings = x.docs.map((d) => ({
    id: d.id,
    title: '讨论',
    names: [],
    ingestedAt: d.when,
    date: d.day,
    text: d.id === 'm1' ? x.docs[0].text : d.text,
  }));
  const results = [
    [{ workspace: ws, meeting: 'm0', first: true, last: true, at: '35' }],
    x.docs[0].nodes.map((n, i) => ({
      ...x.anchors[i],
      statement: n.text,
      quote: n.quote,
      created: '31',
      changed: '33',
    })),
    x.docs.map((d) => ({ id: d.id, content: d.text })),
  ];
  const db = { query: async () => ({ rows: results.shift() ?? [] }) };
  expect(await readProjectEvidence(db, 'other', meetings, x.catalog, x.refs, policy)).toBeUndefined();
  const evidence = await readProjectEvidence(db, ws, meetings, x.catalog, x.refs, policy);
  expect(evidence?.docs.length).toBe(6);
  expect(result(evidence!, false)).toBeUndefined();
});
it('uses only feedback and utterances available at the first cut', () => {
  const x = fixture();
  x.refs[0].boundAt = '30';
  expect(result(x)).toBeUndefined();
  expect(result(x, false)).toBe('p0');
  x.refs[0].boundAt = '20';
  x.anchors[0].at = '36';
  expect(result(x)).toBeUndefined();
  expect(result(x, false)).toBe('p0');
});
function supplement({
  tags = [],
  title = '讨论',
  names = [],
  projects = [],
  rules = policy,
  automatic = false,
  child = false,
}: {
  tags?: GrowthTag[];
  title?: string;
  names?: { name: string; kind: 'project' }[];
  projects?: string[];
  rules?: DeliveryPolicy;
  automatic?: boolean;
  child?: boolean;
} = {}) {
  const m = { id: 'm0', title, names, text: decision, date: '2026-01-01' };
  const scopes = fixture().catalog.map((s) => ({
    ...s,
    deliveryOrigin: automatic,
    parentId: child && s.id === 'p1' ? 'p0' : null,
  }));
  return completeProjects(
    tags,
    [m],
    scopes,
    new Map(),
    new Map([['m0', { projects, clients: [] }]]),
    rules,
    new Map([['m0', 'p0']]),
  );
}
it('fills only a true gap and leaves prior assignments unchanged', () => {
  expect(supplement()).toMatchObject([{ id: 'p0', kind: 'project', name: '船舱', meetings: ['m0'] }]);
  const tags: GrowthTag[] = [{ id: 'c', name: '某企业', kind: 'client', meetings: ['m0'] }];
  expect(supplement({ tags })).toEqual(tags);
});
it.each(['title', 'extracted', 'delivery', 'reserved', 'denied', 'parent', 'generated'] as const)(
  'respects a %s veto',
  (mode) => {
    const config =
      mode === 'title'
        ? { title: '剧场周会' }
        : mode === 'extracted'
          ? { names: [{ kind: 'project' as const, name: '剧场' }] }
          : mode === 'delivery'
            ? { projects: ['剧场'] }
            : mode === 'reserved'
              ? { rules: { ...policy, reservations: [{ name: '船舱', owner: null }] } }
              : mode === 'denied'
                ? { rules: { ...policy, deny: new Set(['m0:p0']) } }
                : mode === 'parent'
                  ? { child: true }
                  : { automatic: true };
    expect(supplement(config)).toEqual([]);
  },
);

it('checks assignment versions independently for initial and latest project evidence', async () => {
  const { snapshotActions } = await import('../../../src/modules/meeting-notes/runs/staged/actionVersion.js');
  const x = fixture();
  const meetings = x.docs.map((d) => ({
    id: d.id, title: '讨论', names: [], ingestedAt: d.when, date: d.day, text: d.text,
  }));
  const sk = {
    decisions: [{ localId: 'D', title: decision, quote: decision, anchorTurns: [1] }],
    commitments: [{ localId: 'C', text: task, quote: task, anchorTurns: [2] }],
  } as unknown as Parameters<typeof snapshotActions>[1];
  const runs = ['35', '42'].map((at, i) => {
    const r = { workspace: ws, meeting: 'm0', runId: 'r' + i, first: !i, last: !!i, at };
    return { ...r, actionVersions: snapshotActions(r, sk, {
      D: { type: 'mn.decision', id: 'x' }, C: { type: 'mn.commitment', id: 'x' },
    }) };
  });
  async function check(actor?: string, changed = '50', legacy = false, created = '31') {
    const responses = [
      legacy ? runs.map((r) => ({ ...r, actionVersions: null })) : runs,
      x.docs[0].nodes.map((n, i) => ({
        ...x.anchors[i], statement: n.text, quote: n.quote, created, changed, actor,
      })),
      x.docs.map((d) => ({ id: d.id, content: d.text })),
    ];
    const db = { query: async () => ({ rows: responses.shift() ?? [] }) };
    const proof = await readProjectEvidence(db, ws, meetings, x.catalog, x.refs, policy);
    return [true, false].map((first) => proof && result(proof, first));
  }
  expect(await check()).toEqual(['p0', 'p0']);
  expect(await check('reassigned', '33')).toEqual([undefined, undefined]);
  runs[1].actionVersions = [];
  expect(await check()).toEqual(['p0', undefined]);
  expect(await check(undefined, '40', true)).toEqual([undefined, 'p0']);
  // Legacy backfill uses live Stage actions even if their status was updated after analysis.
  expect(await check(undefined, '50', true)).toEqual([undefined, 'p0']);
  expect(await check(undefined, '50', true, '43')).toEqual([undefined, undefined]);
});
