import { describe, expect, it, vi } from 'vitest';
import { runStage2, buildAlignSystemPrompt } from '../../../src/modules/meeting-notes/runs/staged/stage2.js';
import {
  captureLogic,
  restoreLogic,
  type LogicContext,
} from '../../../src/modules/meeting-notes/runs/staged/stageLogic.js';
const past = {
  meeting: 'old',
  workspace: 'w',
  label: 'H01',
  key: 'mn.decision:old',
  day: '2026-01-01',
  text: '东馆必须统一验收',
};
function context(text: string): LogicContext {
  return {
    workspace: 'w',
    meeting: 'new',
    day: '2026-02-01',
    turns: [text],
    current: [{ label: 'D1', key: 'mn.decision:new', text, turns: [1] }],
    history: [past],
  };
}
const examples = [
  ['branch_of', '东馆统一验收拆出消防专项', '拆出', '消防专项'],
  ['caused_by', '正因东馆必须统一验收才决定推迟布展', '正因', '推迟布展'],
  ['depends_on', '只有东馆统一验收完才能安装展柜', '才能', '安装展柜'],
  ['conflicts_with', '东馆必须统一验收与分馆独立验收无法同时执行', '无法同时执行', '分馆独立验收'],
  ['handover_from', '东馆负责的验收交给西馆负责', '交给', '西馆'],
];
function fact(kind: string, quote: string, cue: string, next: string) {
  return { kind, src: 'D1', dst: 'H01', turn: 1, quote, cue, old: '东馆', next };
}
describe('explicit cross-meeting logic', () => {
  it.each(examples)(
    'captures %s as evidence with stable endpoints and no raw transcript',
    (kind, quote, cue, next) => {
      const ctx = context(quote);
      if (kind === 'handover_from')
        ctx.history = [{ ...past, key: 'mn.commitment:old', text: '东馆负责验收' }];
      const row = fact(kind, quote, cue, next);
      const stored = captureLogic(ctx, [row, row]);
      expect(stored).toHaveLength(1);
      expect(JSON.stringify(stored)).not.toContain('东馆');
      expect(restoreLogic(ctx, stored)).toMatchObject([{ kind, quote, old: '东馆', next, cue }]);
      expect(restoreLogic({ ...ctx, turns: [quote + '已修订'] }, stored)).toEqual([]);
      expect(restoreLogic({ ...ctx, history: [{ ...ctx.history[0], text: '东馆改造' }] }, stored)).toEqual(
        [],
      );
      expect(buildAlignSystemPrompt()).toContain(kind);
    },
  );
  it('keeps branching and dependency on the same pair when each has its own wording', () => {
    const quote = '东馆验收拆出消防专项，必须等总体验收完成才能启动';
    const ctx = context(quote);
    const branch = fact('branch_of', quote, '拆出', '消防专项');
    const wait = fact('depends_on', quote, '必须等', '消防专项');
    const rows = captureLogic(ctx, [branch, wait]);
    expect(restoreLogic(ctx, rows).map((x) => x.kind)).toEqual(['branch_of', 'depends_on']);
  });
  it.each(['caused_by', 'conflicts_with', 'branch_of'])(
    'does not turn one dependency cue into %s',
    (kind) => {
      const quote = '东馆验收完成后才能安装展柜';
      const ctx = context('按原计划，' + quote);
      const wait = fact('depends_on', quote, '才能', '安装展柜');
      const other = fact(kind, ctx.turns[0], '完成后才', '安装展柜');
      expect(captureLogic(ctx, [wait, other])).toEqual([]);
      expect(captureLogic(ctx, [other, wait])).toEqual([]);
      expect(restoreLogic(ctx, [...captureLogic(ctx, [wait]), ...captureLogic(ctx, [other])])).toEqual([]);
    },
  );
  it('retains independent proof when another cue on the same pair is ambiguous regardless of order', () => {
    const quote = '东馆验收完成才能安装展柜，必须等验收完毕';
    const ctx = context(quote);
    const wait = fact('depends_on', quote, '才能', '安装展柜');
    const other = { ...wait, kind: 'caused_by' };
    const independent = { ...wait, cue: '必须等' };
    for (const rows of [
      [wait, other, independent],
      [independent, other, wait],
    ]) {
      expect(restoreLogic(ctx, captureLogic(ctx, rows))).toMatchObject([
        { kind: 'depends_on', cue: '必须等' },
      ]);
    }
  });
  it('rejects a partial join if one branch reuses the join cue for a different meaning', () => {
    const quote = '东馆和北馆的验收合并为总验收';
    const ctx = context(quote);
    ctx.history.push({ ...past, label: 'H02', key: 'mn.decision:b', text: '北馆验收' });
    const east = fact('merges_from', quote, '合并为', '总验收');
    const north = { ...east, dst: 'H02', old: '北馆' };
    expect(captureLogic(ctx, [east, north, { ...east, kind: 'caused_by' }])).toEqual([]);
  });
  it('requires distinct prior branches for a join and drops ambiguous parents', () => {
    const text = '东馆和北馆两项合并成总验收';
    const ctx = context(text);
    ctx.history.push({ ...past, label: 'H02', key: 'mn.decision:b', text: '北馆验收' });
    const a = fact('merges_from', text, '合并', '总验收');
    const b = { ...a, dst: 'H02', old: '北馆' };
    expect(captureLogic(ctx, [a, a])).toEqual([]);
    const stored = captureLogic(ctx, [a, b]);
    expect(stored).toHaveLength(2);
    expect(restoreLogic(ctx, stored.slice(0, 1))).toEqual([]);
    expect(
      captureLogic(
        ctx,
        [a, b].map((r) => ({ ...r, kind: 'branch_of' })),
      ),
    ).toEqual([]);
  });
  it('rejects claims without local anchors, matching history, direction, or explicit connective', () => {
    const quote = examples[0][1],
      ctx = context(quote),
      row = fact('branch_of', quote, '拆出', '消防专项');
    for (const patch of [
      { src: 'M' },
      { dst: 'H02' },
      { old: '西馆' },
      { cue: '后来' },
      { next: '其他' },
      { turn: 2 },
      { quote: '东馆拆出消防专项' },
      { kind: 'reuses' },
      { kind: 'constructor' },
    ])
      expect(captureLogic(ctx, [{ ...row, ...patch }])).toEqual([]);
    for (const patch of [
      { workspace: 'z' },
      { day: ctx.day },
      { meeting: ctx.meeting },
      { key: 'mn.judgment:u' },
    ])
      expect(captureLogic({ ...ctx, history: [{ ...past, ...patch }] }, [row])).toEqual([]);
    expect(captureLogic({ ...ctx, current: [{ ...ctx.current[0], turns: [2] }] }, [row])).toEqual([]);
  });
  it('keeps the new evidence out of active relations and forbids unresolved conflict on a replacement', async () => {
    const quote = examples[3][1],
      row = fact('conflicts_with', quote, '无法同时执行', '分馆独立验收');
    const args: any = {
      meetingId: 'new',
      runId: 'r',
      stage0: { speakers: [], turns: [{ n: 1, text: quote }] },
      resolved: { skeleton: { decisions: [{ title: quote, localId: 'D1', anchorTurns: [1] }] } },
      persistedIds: { D1: { type: 'mn.decision', id: 'new' } },
      recall: {
        anchor: { workspaceId: 'w', meetingDate: '2026-02-01' },
        candidates: [
          {
            label: 'H01',
            workspaceId: 'w',
            meetingId: 'old',
            meetingDate: past.day,
            kind: 'decision',
            text: past.text,
            id: 'old',
            nodeType: 'mn.decision',
          },
        ],
      },
    };
    const query = vi.fn().mockResolvedValue({ rows: [] });
    const completeWithSystem = vi
      .fn()
      .mockResolvedValueOnce(JSON.stringify({ relations: [], logic: [row] }))
      .mockResolvedValueOnce(
        JSON.stringify({
          relations: [{ src: 'D1', dst: 'H01', rel: 'supersedes', quote, anchorTurns: [1], confidence: 0.9 }],
          logic: [row],
        }),
      );
    const deps: any = { db: { query }, llm: { completeWithSystem } };
    const result = await runStage2(deps, args);
    expect(result.logic).toHaveLength(1);
    expect(result.edges).toEqual([]);
    expect(query.mock.calls.some(([sql]) => /INSERT INTO mn_relations/.test(sql))).toBe(false);
    const revised = await runStage2(deps, args);
    expect(revised.logic).toEqual([]);
    expect(revised.edges[0].rel).toBe('supersedes');
  });
});

it('rejects repeated names presented as two branches and a handover to an assumption', () => {
  const quote = '东馆和北馆合并为统一验收';
  const ctx = context(quote);
  ctx.history.push({ ...past, label: 'H02', key: 'mn.decision:copy' });
  const a = fact('merges_from', quote, '合并为', '统一验收');
  expect(captureLogic(ctx, [a, { ...a, dst: 'H02' }])).toEqual([]);
  const text = '东馆把工作移交给西馆';
  const transfer = context(text);
  transfer.current[0].key = 'mn.assumption:next';
  transfer.history[0] = { ...past, key: 'mn.commitment:original' };
  expect(captureLogic(transfer, [fact('handover_from', text, '移交给', '西馆')])).toEqual([]);
});
