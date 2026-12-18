import { it, expect } from 'vitest';
import {
  buildRecallAnchor,
  selectCandidates,
  DEFAULT_RECALL_OPTIONS,
  type RecallCandidate,
} from '../../../src/modules/meeting-notes/runs/staged/stage2Recall.js';
import { buildStage0 } from '../../../src/modules/meeting-notes/runs/staged/stage0.js';
import {
  parseAlignment,
  selectEvidenceTurns,
} from '../../../src/modules/meeting-notes/runs/staged/stage2.js';

function recognize(speech: string, deliveries: string[]) {
  const stage0 = buildStage0({ content: speech });
  const resolved = {
    skeleton: { decisions: [], commitments: [], openQuestions: [], assumptions: [], risks: [], claims: [] },
  } as never;
  const anchor = buildRecallAnchor({
    meetingId: 'now',
    workspaceId: 'w',
    scopeIds: [],
    meetingDate: '2026-01-05',
    stage0,
    resolved,
  });
  const pool: RecallCandidate[] = deliveries.map((text, i) => ({
    kind: 'commitment',
    nodeType: 'mn.commitment',
    id: String(i),
    text,
    meetingId: 'prior',
    meetingDate: '2026-01-01',
    workspaceId: 'w',
    personIds: [],
    rawNames: [],
    entityIds: [],
    scopeIds: [],
    extra: { state: 'on_track' },
  }));
  const candidates = selectCandidates(anchor, pool, DEFAULT_RECALL_OPTIONS);
  const ctx = { stage0, resolved, candidates, meetingId: 'now', persistedIds: {} };
  const check = (turn: number, quote: string) =>
    parseAlignment(
      JSON.stringify({
        relations: [{ rel: 'completes', src: 'M', dst: 'H01', confidence: 0.99, anchorTurns: [turn], quote }],
      }),
      ctx,
    ).edges[0]?.status;
  return { ctx, check, selected: selectEvidenceTurns(ctx) };
}
it('长会后段提及具体交付，召回必须把对应发言送入判定，其他事项原话不能证明完成', () => {
  const passage = '东桥那份沉降监测记录，昨天工程师核对过，数据项也经业主签字了。';
  const speech = [
    '录音笔已经修好。',
    ...Array.from({ length: 181 }, (_, i) => '普通背景说明第' + i + '段。'),
    passage,
  ].join('\n');
  const { ctx, selected, check } = recognize(speech, [
    '下周三之前请监理上传东桥施工现场的沉降监测记录并通知业主代表',
    '补充隧道拱顶测量清单',
  ]);
  const n = ctx.stage0.turns.find((x) => x.text.includes('东桥'))!.n;
  expect(ctx.candidates.map((c) => c.id)).toEqual(['0']);
  expect(selected).toContain(n);
  expect(check(1, '录音笔已经修好')).toBe('proposed');
  expect(check(n, '东桥那份沉降监测记录')).toBe('active');
});
it('保留两个近似交付供判定，泛指交付物时不能仅凭候选排序自动关闭', () => {
  const { ctx, check } = recognize('沉降监测报告已经验收完了。', [
    '甲区东桥沉降监测报告',
    '乙区西桥沉降监测报告',
  ]);
  expect(ctx.candidates).toHaveLength(2);
  expect(check(1, '沉降监测报告已经验收完了')).toBe('proposed');
});
it('不因跨会共用参与者、空泛状态或不同批次而自动合并', () => {
  const { ctx } = recognize('本周一切顺利，大家辛苦了。', ['打包发出西河水质季度通报', '核对客运站费用']);
  expect(ctx.candidates).toHaveLength(0);
});
it('同一泛指引文不能同时自动关闭两项交付', () => {
  const { ctx } = recognize('甲区东桥沉降监测报告，乙区西桥设备检查清单，已经验收完了。', [
    '甲区东桥沉降监测报告',
    '乙区西桥设备检查清单',
  ]);
  const relations = ['H01', 'H02'].map((dst) => ({
    rel: 'completes',
    src: 'M',
    dst,
    confidence: 0.99,
    anchorTurns: [1],
    quote: '已经验收完了',
  }));
  expect(parseAlignment(JSON.stringify({ relations }), ctx).edges.map((e) => e.status)).toEqual([
    'proposed',
    'proposed',
  ]);
});
it('跨工作区、未来、窗口外的同编号事项不能借用本工作区的命中', () => {
  const { ctx } = recognize('东桥沉降监测报告已验收。', ['东桥沉降监测报告']);
  const anchor = buildRecallAnchor({ ...ctx, workspaceId: 'w', scopeIds: [], meetingDate: '2026-01-05' });
  const c = ctx.candidates[0];
  const candidates = selectCandidates(
    anchor,
    [
      { ...c, workspaceId: 'other' },
      { ...c, meetingDate: '2026-02-03' },
      { ...c, meetingDate: '2024-01-01' },
      c,
    ],
    DEFAULT_RECALL_OPTIONS,
  );
  expect(candidates.map((x) => [x.workspaceId, x.meetingDate])).toEqual([['w', '2026-01-01']]);
});
