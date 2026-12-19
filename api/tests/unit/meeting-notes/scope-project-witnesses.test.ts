import { it, expect } from 'vitest';
import {
  projectWitnesses,
  witnessStatements,
  type WitnessInput,
} from '../../../src/modules/meeting-notes/scope/projectWitnesses.js';
import { witnessStudy } from '../../../experiments/scope/meeting-project-witnesses.js';

const workspace = 'w';
const work = '海岛展馆区域灯光布置设计图纸与实地布线测量';
const task = '周五验收遮光帘阻燃检测样品';
const extra = '安排设备检修更换空调过滤器';
function meeting(id: string, text: string, when: string, quote?: string) {
  return {
    workspace,
    id,
    family: id,
    day: '2026-01-' + when,
    when,
    text,
    nodes: quote
      ? [
          {
            key: 'mn.decision:' + id,
            kind: 'mn.decision',
            originalAction: true,
            quote,
            text: quote,
            sourceText: quote,
          },
        ]
      : [],
  };
}
const target = meeting('target', work + '。\n\n' + task, '20', task);
const a = meeting('a', work + '加上电源插座的示意位置和控制分区，并记录安装人员姓名。', '10');
const b = meeting('b', task + '，需提供纺织品批次清单。', '11');
const c = meeting('c', extra, '12');
const ref = (meetingId: string, scopeId = 'p') => ({ meetingId, scopeId, kind: 'project', boundAt: '15' });
function sample(): WitnessInput {
  return {
    workspace,
    docs: [target, a, b, c],
    catalog: ['p', 'q'].map((id) => ({
      workspace,
      id,
      kind: 'project' as const,
      name: id,
      status: 'active',
      createdAt: '05',
    })),
    deny: new Set<string>(),
    refs: [ref('a'), ref('b'), ref('c', 'q')],
    finished: new Map([['target', '22']]),
    anchors: [{ workspace, meeting: 'target', key: 'mn.decision:target', at: '21', turns: [2] }],
  };
}
function pick(input: WitnessInput, first = true) {
  return projectWitnesses(input, first).find((r) => r.meeting === 'target');
}
it('locates two different meetings before reading their projects and verifies membership in both directions', () => {
  const s = sample();
  expect(pick(s)).toMatchObject({ body: 'p', decision: 'p', reciprocal: 'p', independent: 'p', split: 'p' });
  s.refs.push(ref('target', 'q'));
  expect(pick(s)).toEqual(pick(sample()));
  expect(pick({ ...s, docs: s.docs.slice().reverse() })).toEqual(pick(sample()));
});
it('does not transfer ownership from a copy, an equal-score runner-up, another workspace or the same business day', () => {
  for (const patch of [
    { family: target.family },
    { workspace: 'x' },
    { day: target.day },
    { text: target.text },
  ]) {
    const s = sample();
    s.docs[1] = { ...a, ...patch };
    expect(pick(s)?.independent).toBeUndefined();
  }
  const s = sample();
  s.docs.push({ ...a, id: 'equal', family: 'equal', day: '2026-01-09', text: a.text + '!' });
  expect(pick(s)?.independent).toBeUndefined();
});
it('abstains on competing projects, rejection, unknown sources and aliases of a source with conflicting labels', () => {
  for (const k of ['conflict', 'missing', 'duplicate', 'denied', 'origin', 'retired']) {
    const s = sample();
    if (k === 'conflict') s.refs[1] = ref('b', 'q');
    if (k === 'missing') s.refs = s.refs.filter((r) => r.meetingId !== 'b');
    if (k === 'duplicate') {
      s.docs.push({ ...b, id: 'b2' });
      s.refs.push(ref('b2', 'q'));
    }
    if (k === 'denied') s.deny = new Set(['target:p']);
    if (k === 'origin') s.deny = new Set(['b:p']);
    if (k === 'retired') s.catalog[0].status = 'archived';
    expect(pick(s)?.independent, k).toBeUndefined();
  }
});
it('respects arrival, first completion, label and directory clocks, and reconsiders on replay', () => {
  for (const k of ['label', 'source', 'evidence', 'catalog', 'finish']) {
    const s = sample();
    if (k === 'label') s.refs[1].boundAt = '20';
    if (k === 'source') s.docs[2] = { ...b, when: '20' };
    if (k === 'evidence') s.anchors[0].at = '23';
    if (k === 'catalog') s.catalog[0].createdAt = '20';
    if (k === 'finish') s.finished = new Map();
    expect(pick(s)?.independent, k).toBeUndefined();
    expect(pick(s, false)?.independent, k).toBe('p');
  }
});
it('cannot corroborate a body with the very same turn or use stale and hidden evidence', () => {
  const s = sample();
  s.docs[0] = { ...target, text: work + '。' + task };
  s.anchors[0].turns = [1];
  expect(pick(s)?.split).toBeUndefined();
  for (const changes of [{ turns: [1] }, { workspace: 'x' }, { at: '01' }, { meeting: 'a' }]) {
    const r = sample();
    Object.assign(r.anchors[0], changes);
    expect(pick(r)?.decision).toBeUndefined();
  }
  const r = sample();
  r.docs[0] = { ...target, text: work + '。\n\n<!--' + task + '-->' };
  expect(pick(r)?.decision).toBeUndefined();
});
it('grades the frozen candidate separately from a baseline and never exports IDs or transcripts', () => {
  const s = sample();
  s.refs.push(ref('target', 'q'));
  const r = witnessStudy(s, { first: [], back: [{ meeting: 'target', scope: 'q' }] });
  expect(r.first.split.gain.project.conflict).toBe(1);
  expect(r.back.split.gain.covered).toBe(0);
  expect(r.back.split.overlap).toBeGreaterThan(0);
  expect(JSON.stringify(r)).not.toMatch(/target|海岛|mn\.decision/);
});

it('separates unavailable labels from disagreement without feeding retrospective labels back', () => {
  const s = sample();
  s.refs[1].boundAt = '24';
  const audit = witnessStudy(s, { first: [], back: [] });
  expect(audit.first.sources).toMatchObject({
    ran: 1,
    staged: 1,
    distinct: 1,
    noProject: 1,
    different: 0,
    same: 0,
  });
  expect(audit.first.split.gain.covered).toBe(0);
  expect(audit.laterLabels).toMatchObject({
    missing: 1,
    stillMissing: 0,
    disagree: 0,
    agree: 1,
    project: { unknown: 1 },
  });
  s.refs.push(ref('target', 'q'));
  expect(witnessStudy(s, { first: [], back: [] }).laterLabels.project.conflict).toBe(1);
  s.refs[1] = ref('b', 'q');
  expect(witnessStudy(s, { first: [], back: [] }).first.sources).toMatchObject({
    noProject: 0,
    different: 1,
    same: 0,
  });
});
it('never borrows a binding from a different version of an unlabelled source', () => {
  const s = sample();
  s.docs.push({ ...b, id: 'variant', text: extra + '。' + task + '。' + work + '。' + a.text });
  s.refs[1] = ref('variant');
  expect(pick(s)?.decision).toBeUndefined();
});
it('keeps a shared decision and commitment turn out of both independent views', () => {
  const s = sample(),
    n = target.nodes[0];
  s.docs[0] = { ...target, nodes: [n, { ...n, kind: 'mn.commitment', key: 'mn.commitment:target' }] };
  s.anchors.push({ ...s.anchors[0], key: 'mn.commitment:target' });
  expect(pick(s)?.decision).toBeUndefined();
  expect(pick(s)?.commitment).toBeUndefined();
  expect(pick(s)?.both).toBeUndefined();
});
it('requires three separate source families for a three-way project choice', () => {
  const s = sample(),
    t = target.nodes[0];
  s.docs[0] = {
    ...target,
    text: target.text + '\n\n' + extra,
    nodes: [
      t,
      {
        ...t,
        kind: 'mn.commitment',
        key: 'mn.commitment:target',
        quote: extra,
        text: extra,
        sourceText: extra,
      },
    ],
  };
  s.anchors.push({ ...s.anchors[0], key: 'mn.commitment:target', turns: [3] });
  expect(pick(s)?.three).toBeUndefined();
  s.refs[2] = ref('c');
  expect(pick(s)?.three).toBe('p');
  s.docs[2] = { ...b, family: 'c' };
  expect(pick(s)?.three).toBeUndefined();
});
it('posthoc labels cannot introduce later sources, actions or alternatives to a missing winner', () => {
  for (const mode of ['source', 'action', 'unknown', 'deny']) {
    const s = sample();
    s.refs[1].boundAt = '23';
    if (mode === 'source') s.docs[2] = { ...b, when: '21' };
    if (mode === 'action') s.anchors[0].at = '24';
    if (mode === 'unknown') s.refs = s.refs.filter((r) => r.meetingId !== 'b');
    if (mode === 'deny') s.deny = new Set(['b:p']);
    const { laterLabels } = witnessStudy(s, { first: [], back: [] });
    expect(laterLabels.agree).toBe(0);
    if (mode === 'unknown' || mode === 'deny') expect(laterLabels.stillMissing).toBe(1);
  }
});

it('keeps the Stage ordinal after a hidden preface and never borrows a relocated quote', () => {
  const s = sample();
  const d = { ...target, text: '<!--索引-->\n\n' + target.text };
  s.anchors[0].turns = [3];
  expect(witnessStatements(d, s)?.decision).toBe(task);
  s.anchors[0].turns = [1];
  expect(witnessStatements({ ...d, text: '<!--' + task + '-->\n\n' + task }, s)).toBeUndefined();
});

it('only the recorded voice supporting an action can supply its project context', () => {
  const s = sample();
  const text = [
    'Get达人', '📑 智能总结', work, '原文',
    '🟢 说话人1 [00:00:03] ' + task + '\n🟣 说话人2 [00:00:12] ' + extra,
  ].join('\n\n');
  s.anchors[0].turns = [5];
  expect(witnessStatements({ ...target, text }, s)).toEqual({
    decision: task, commitment: '', remaining: '',
  });
});

it('retains the visible statement before a trailing note without promoting the private text', () => {
  const s = sample();
  const d = { ...target, text: target.text + '<!--' + extra + '-->' };
  expect(witnessStatements(d, s)?.decision).toBe(task);
  const hidden = { ...d, text: work + '\n\n<!--' + task + '-->' };
  expect(witnessStatements(hidden, s)).toBeUndefined();
});
