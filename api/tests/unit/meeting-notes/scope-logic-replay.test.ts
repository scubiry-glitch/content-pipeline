import { describe, expect, it } from 'vitest';
import { relationHoldout } from '../../../scripts/knowledge/meeting-project-residual.js';
import { logicStudy } from '../../../scripts/knowledge/meeting-story-logic.js';
import { captureLogic } from '../../../src/modules/meeting-notes/runs/staged/stageLogic.js';
import { replayLogic, type LogicInput } from '../../../src/modules/meeting-notes/scope/logicReplay.js';

function sample(kind = 'branch_of', quote = '东馆验收拆出照明专项', cue = '拆出') {
  const workspace = 'w';
  const docs = ['昨天确定东馆验收的范围', '另定北馆验收的细节', quote, '本次改用新的验收流程'].map(
    (text, i) => ({
      workspace,
      id: String(i),
      text,
      day: '2026-01-0' + (i + 1),
      when: '2026-01-0' + (i + 1) + 'T00:00:00.000000Z',
    }),
  );
  const nodes = docs.map((d, i) => ({
    workspace,
    meeting: d.id,
    key: 'mn.decision:' + i,
    text: ['东馆验收', '北馆验收', '照明专项', '新的验收流程'][i],
    turns: [1],
    live: true,
    at: d.when,
  }));
  const context = {
    workspace,
    meeting: '2',
    day: docs[2].day,
    turns: [quote],
    current: [{ ...nodes[2], label: 'D' }],
    history: nodes.slice(0, 2).map((n, i) => ({ ...n, label: 'H' + i, day: docs[i].day })),
  };
  const row = { kind, src: 'D', dst: 'H0', quote, turn: 1, old: '东馆验收', cue, next: '照明专项' };
  const logic = captureLogic(
    context,
    kind === 'merges_from' ? [row, { ...row, dst: 'H1', old: '北馆验收' }] : [row],
  );
  expect(logic.length).toBeGreaterThan(0);
  const input: LogicInput = {
    workspace,
    docs,
    nodes,
    edges: [],
    records: [{ workspace, meeting: '2', at: docs[2].when, first: true, last: true, logic }],
  };
  return input;
}
describe('replay explicit Stage logic', () => {
  it('separates earlier dissent from quotations anchored to both decisions and from live disagreement', () => {
    const i = sample();
    const tension = { ...i.nodes[0], key: 'mn.tension:1', moments: [] };
    i.nodes.push(tension);
    i.edges.push(
      {
        workspace: 'w',
        meeting: '2',
        from: i.nodes[2].key,
        to: i.nodes[0].key,
        rel: 'based_on',
        turns: [1],
        quote: i.docs[2].text,
        at: i.docs[2].when,
        id: 'e',
      },
      {
        workspace: 'w',
        meeting: '0',
        from: i.nodes[0].key,
        to: tension.key,
        rel: 'contested_by',
        layer: 'L1',
        turns: [1],
        quote: i.docs[0].text,
        at: i.docs[0].when,
        id: 't',
      },
    );
    const run = () =>
      logicStudy({ ...i, runs: new Map() }, [tension], { refs: [], bindings: [], deny: new Set() });
    expect(run().afterDissent).toMatchObject({ meetings: 1, anchored: 1, bilateral: 0 });
    expect(run().comparison?.anchoredDissent.unidentified.unknown).toBe(1);
    i.nodes[0].turns = [2];
    expect(run().afterDissent).toMatchObject({ meetings: 1, anchored: 0 });
    i.nodes[0].turns = [1];
    i.docs[2].text += '\n\n讨论另一个主题。';
    i.nodes[2].turns = [2];
    expect(run().afterDissent.anchored).toBe(0);
  });
  it('restores the original endpoints by content and turn without revealing private material', () => {
    const r = replayLogic(sample());
    expect(r.first).toMatchObject({ runs: 1, snapshots: 1, claims: 1, grounded: 1, kinds: { branch_of: 1 } });
    expect(r.back).toEqual({ ...r.first, openConflicts: 0 });
    expect(JSON.stringify(r)).not.toMatch(/东馆|照明|mn\.decision/);
  });
  it.each(['workspace', 'copy', 'changed', 'oldTurn', 'newTurn', 'removed', 'late', 'renamed'])(
    'rejects %s evidence',
    (issue) => {
      const i = sample();
      if (issue === 'workspace') i.nodes[0].workspace = 'outside';
      if (issue === 'copy') i.docs[2].family = i.docs[0].family = 'same';
      if (issue === 'changed') i.docs[0].text = '明确讨论其他问题';
      if (issue === 'oldTurn') i.nodes[0].turns = [2];
      if (issue === 'newTurn') i.docs[2].text += '已经有变化';
      if (issue === 'removed') i.nodes.shift();
      if (issue === 'late') i.docs[0].when = i.docs[3].when;
      if (issue === 'renamed') i.nodes[0].text += '改名';
      expect(replayLogic(i).first.grounded).toBe(0);
    },
  );
  it('never substitutes a later run for missing evidence or an updated endpoint at first analysis', () => {
    const i = sample('caused_by', '东馆验收导致照明专项延期', '导致');
    i.nodes[0].at = i.docs[3].when;
    expect(replayLogic(i).first.grounded).toBe(0);
    expect(replayLogic(i).back.kinds.caused_by).toBe(1);
    i.records[0].first = false;
    i.records.push({ ...i.records[0], first: true, last: false, logic: null });
    expect(replayLogic(i).first).toMatchObject({ runs: 1, snapshots: 0, grounded: 0 });
  });
  it('compares explicit dependencies by project only after resolving the original meetings', () => {
    const i = sample('depends_on', '东馆验收完成才可启动照明专项', '才可启动');
    const refs = ['p', 'p', 'q'].map((scopeId, j) => ({ meetingId: String(j), scopeId, kind: 'project' }));
    const run = () =>
      logicStudy({ ...i, runs: new Map() }, [], { refs, bindings: [], deny: new Set() }, i.records).explicit!;
    const result = run();
    expect(result.back.byProject?.depends_on.unidentified).toMatchObject({ total: 1, conflict: 1, hit: 0 });
    refs.pop();
    expect(run().back.byProject?.depends_on.unidentified.unknown).toBe(1);
    expect(run().first.kinds).toEqual(result.first.kinds);
    expect(JSON.stringify(result)).not.toMatch(/东馆|照明|mn\.decision/);
  });
  it('counts an empty snapshot separately from an absent or malformed one', () => {
    const i = sample();
    i.records[0].logic = [];
    expect(replayLogic(i).first).toMatchObject({ runs: 1, snapshots: 1, claims: 0 });
    i.records[0].logic = [{}];
    expect(replayLogic(i).first.snapshots).toBe(0);
  });
  it('rejects the whole join if one cited item no longer has a spoken anchor', () => {
    const i = sample('merges_from', '东馆验收与北馆验收合并为照明专项', '合并为');
    expect(replayLogic(i).back.kinds.merges_from).toBe(2);
    i.docs[1].text = '本场讨论其他细节';
    expect(replayLogic(i).back.grounded).toBe(0);
  });
  it('distinguishes a historical disagreement from one still requiring review', () => {
    const i = sample('conflicts_with', '东馆验收与照明专项无法并存', '无法并存');
    expect(replayLogic(i).back.openConflicts).toBe(1);
    i.nodes[0].live = false;
    expect(replayLogic(i).back).toMatchObject({ grounded: 1, openConflicts: 0 });
    i.nodes[0].live = true;
    i.edges.push({
      workspace: 'w',
      meeting: '3',
      from: i.nodes[3].key,
      to: i.nodes[2].key,
      rel: 'supersedes',
      turns: [1],
      quote: i.docs[3].text,
      at: i.docs[3].when,
      id: 'e',
    });
    expect(replayLogic(i).back.openConflicts).toBe(0);
    i.edges[0].workspace = 'other';
    expect(replayLogic(i).back.openConflicts).toBe(1);
  });
  it('does not infer a conflict from a replacement or a cause from a later decision', () => {
    const i = sample('conflicts_with', '东馆验收与照明专项无法并存', '无法并存');
    i.edges.push({
      workspace: 'w',
      meeting: '2',
      from: i.nodes[2].key,
      to: i.nodes[0].key,
      rel: 'supersedes',
      turns: [1],
      quote: i.docs[2].text,
      at: i.docs[2].when,
      id: 'e',
    });
    expect(replayLogic(i).back.grounded).toBe(0);
    i.records[0].logic = null;
    expect(replayLogic(i).back.grounded).toBe(0);
  });
});

describe('withhold related history without inferring shared ownership', () => {
  it.each([
    ['branch_of', '东馆验收拆出照明专项', '拆出'],
    ['caused_by', '东馆验收导致照明专项延期', '导致'],
    ['depends_on', '东馆验收完成才可启动照明专项', '才可启动'],
    ['conflicts_with', '东馆验收与照明专项无法并存', '无法并存'],
  ])('excludes both ends of %s only while grounded', (kind, quote, cue) => {
    const i = sample(kind, quote, cue);
    expect(relationHoldout(i).get('2')).toEqual(new Set(['0']));
    expect(relationHoldout(i).get('0')).toEqual(new Set(['2']));
    i.nodes[0].turns = [2];
    expect(relationHoldout(i).size).toBe(0);
  });
  it('does not join unrelated decisions in a meeting, but withholds siblings and the shared parent', () => {
    const i = sample();
    const link = (from: number, to: number) => ({
      workspace: 'w',
      meeting: String(from),
      from: i.nodes[from].key,
      to: i.nodes[to].key,
      rel: 'based_on',
      turns: [1],
      quote: i.docs[from].text,
      at: i.docs[from].when,
      id: 'e' + from,
    });
    i.edges.push(link(1, 0), link(3, 2));
    expect(relationHoldout(i).get('1')).toEqual(new Set(['0', '2', '3']));
    i.nodes.push({ ...i.nodes[2], key: 'mn.decision:other' });
    i.edges[1].to = 'mn.decision:other';
    expect(relationHoldout(i).get('1')).toEqual(new Set(['0', '2']));
    expect(relationHoldout(i).get('3')).toEqual(new Set(['2']));
    i.edges[0].workspace = 'foreign';
    expect(relationHoldout(i).has('1')).toBe(false);
  });
  it('two meeting-level reports are not evidence linking the reported tasks', () => {
    const i = sample();
    i.records = [];
    for (const j of [0, 1]) {
      const key = 'mn.commitment:' + j;
      i.nodes.push({ ...i.nodes[j], key });
      i.edges.push({
        workspace: 'w',
        meeting: '2',
        from: 'mn.meeting:2',
        to: key,
        rel: 'progresses',
        turns: [1],
        quote: i.docs[2].text,
        at: i.docs[2].when,
        id: 'e' + j,
      });
    }
    expect(relationHoldout(i).get('2')).toEqual(new Set(['0', '1']));
    expect(relationHoldout(i).get('1')).toEqual(new Set(['2']));
  });
});
describe('which earlier work is affected by a change', () => {
  function change(kind: string, quote: string, cue: string) {
    const i = sample(kind, quote, cue);
    i.edges.push({
      workspace: 'w',
      meeting: '3',
      from: i.nodes[3].key,
      to: i.nodes[0].key,
      rel: 'supersedes',
      turns: [1],
      quote: i.docs[3].text,
      at: i.docs[3].when,
      id: 'change',
    });
    i.records.push({ workspace: 'w', meeting: '3', at: i.docs[3].when, first: true, last: true });
    return i;
  }
  const study = (i: LogicInput) => logicStudy({ ...i, runs: new Map() }, [], undefined, i.records).impact;
  it.each([
    ['branch_of', '东馆验收拆出照明专项', '拆出'],
    ['depends_on', '东馆验收完成才可启动照明专项', '才可启动'],
  ])('includes anchored %s evidence in its own time window', (kind, quote, cue) => {
    const i = change(kind, quote, cue);
    expect(study(i).first.review.items).toBe(1);
    i.records[0].at = i.docs[3].when + '1';
    expect(study(i).first.review.items).toBe(0);
    expect(study(i).back.review.items).toBe(1);
    i.docs[0].text = '已撤回';
    expect(study(i).back.review.items).toBe(0);
  });
  it.each([
    ['caused_by', '东馆验收导致照明专项延期', '导致'],
    ['conflicts_with', '东馆验收与照明专项无法并存', '无法并存'],
  ])('does not treat %s as a continuing dependency', (kind, quote, cue) => {
    const i = change(kind, quote, cue);
    expect(study(i).back.review.items).toBe(0);
    expect(study(i).first.review.items).toBe(0);
  });
});
