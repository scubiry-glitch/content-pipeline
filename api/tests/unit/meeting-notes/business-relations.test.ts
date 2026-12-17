import { it, expect } from 'vitest';
import { readBusinessRelations } from '../../../src/modules/meeting-notes/l3/businessRelations.js';
import { buildStage0 } from '../../../src/modules/meeting-notes/runs/staged/stage0.js';
import { captureLogic } from '../../../src/modules/meeting-notes/runs/staged/stageLogic.js';

const workspace = 'w';
const docs = ['从前议定运输路线', '下周核对检验凭证', '运输路线与检验凭证共同纳入入库验收'].map(
  (text, i) => ({
    id: 'm' + i,
    meeting_date: '2026-01-0' + (i + 1),
    projects: ['p'],
    text,
  }),
);
const points = ['运输路线', '检验凭证', '入库验收'].map((text, i) => ({
  id: 'd' + i,
  kind: 'decision',
  text,
  meetingId: docs[i].id,
  anchors: [1],
  project: 'p',
}));
function mock(logic: unknown[], relations: unknown[] = [], meetings = docs) {
  return {
    async query(sql: string, args?: unknown[]) {
      expect(args?.[0]).toBe(workspace);
      if (sql.includes('FROM mn_relations')) return { rows: relations };
      if (sql.includes('FROM v_mn_meeting')) return { rows: meetings };
      if (sql.includes('FROM mn_runs')) return { rows: [{ meeting: 'm2', logic }] };
      if (sql.includes('FROM assets')) return { rows: meetings };
      throw Error('unexpected query');
    },
  };
}
it('跨会连接校验项目、端点类型、出处会议和先后次序', async () => {
  const edge = {
    layer: 'L2',
    status: 'active',
    rel: 'based_on',
    src_id: 'd2',
    dst_id: 'd0',
    src_type: 'mn.decision',
    dst_type: 'mn.decision',
    meeting_id: 'm2',
  };
  const db = mock(
    [],
    [
      edge,
      { ...edge, dst_type: 'mn.question' },
      { ...edge, meeting_id: 'm0' },
      { ...edge, src_id: 'd0', meeting_id: 'm0', dst_id: 'd2' },
    ],
  );
  expect(await readBusinessRelations(db, workspace, null, points)).toHaveLength(1);
  expect(
    await readBusinessRelations(db, workspace, null, [{ ...points[0], project: 'other' }, points[2]]),
  ).toEqual([]);
  expect(
    await readBusinessRelations(
      mock([], [edge], [{ ...docs[0], projects: ['other'] }, docs[2]]),
      workspace,
      null,
      points,
    ),
  ).toEqual([]);
});
it.each(['merges_from', 'branch_of', 'depends_on', 'caused_by'])(
  '%s 只形成线索，任一原始分支缺失时拒绝汇合',
  async (kind) => {
    const [quote, cue] = (
      {
        merges_from: [docs[2].text, '共同纳入'],
        branch_of: ['运输路线专项拆出入库验收', '拆出'],
        depends_on: ['入库验收必须先确定运输路线', '必须先确定'],
        caused_by: ['运输路线改变导致入库验收延期', '导致'],
      } as Record<string, string[]>
    )[kind];
    const dbDocs = [docs[0], docs[1], { ...docs[2], text: quote }];
    const history = points
      .slice(0, 2)
      .map((f, i) => ({
        workspace,
        meeting: f.meetingId,
        day: docs[i].meeting_date,
        label: f.id,
        key: 'mn.decision:' + f.id,
        text: f.text,
      }));
    const claims = history
      .slice(0, kind === 'merges_from' ? 2 : 1)
      .map((h) => ({ kind, src: 'D', dst: h.label, old: h.text, next: points[2].text, turn: 1, quote, cue }));
    const logic = captureLogic(
      {
        workspace,
        meeting: 'm2',
        day: docs[2].meeting_date,
        turns: buildStage0({ content: quote }).turns.map((t) => t.text),
        history,
        current: [{ label: 'D', key: 'mn.decision:d2', text: points[2].text, turns: [1] }],
      },
      claims,
    );
    expect(logic).toHaveLength(claims.length);
    const result = await readBusinessRelations(mock(logic, [], dbDocs), workspace, null, points);
    expect(result).toHaveLength(claims.length);
    expect(result[0]).toMatchObject({ status: 'clue', rel: kind, turn: 1 });
    expect(await readBusinessRelations(mock(logic, [], dbDocs), workspace, null, points.slice(1))).toEqual(
      [],
    );
  },
);
