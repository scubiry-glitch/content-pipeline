/**
 * ADR-005 G2.2 · Stage 2 跨会议对齐判定
 *
 * - prompt 用 H01 短标签呈现候选、D01/C01 呈现本场节点，不出现 UUID
 * - 解析：只接受 ADR §4.4 的 L2 关系，且 src / dst 类型符合目录；必须引用本场 turn（越界丢弃）；
 *   引文对不上原文时置空；置信度夹到 0–1；重复边去重
 * - 状态：低风险直接 active；高风险低于门槛（默认 0.8，可配置）→ proposed；中风险门槛默认 0.6
 * - 写入：标签映射回 UUID，走 replaceRelationsForSource(layer=L2, stage2@v3)；只写边，不改节点状态
 */
import { describe, it, expect, vi } from 'vitest';
import {
  ALIGN_PROMPT_VERSION,
  DEFAULT_ALIGN_THRESHOLDS,
  alignThresholdsFromEnv,
  statusFor,
  buildAlignSystemPrompt,
  buildAlignUserPrompt,
  selectEvidenceTurns,
  parseAlignment,
  runStage2,
  type AlignContext,
} from '../../../src/modules/meeting-notes/runs/staged/stage2.js';
import type { SelectedCandidate } from '../../../src/modules/meeting-notes/runs/staged/stage2Recall.js';

const M = '11111111-1111-1111-1111-111111111111';
const WS = 'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa';
const DATE = '2026-05-01T00:00:00.000Z';
const D_NEW = 'dddddddd-0000-0000-0000-000000000001';
const C_NEW = 'cccccccc-0000-0000-0000-000000000001';

function turns(texts: string[]) {
  return texts.map((text, i) => ({ n: i + 1, speaker: 'p1', text }));
}

const stage0: any = {
  turns: turns([
    '上次说的渠道合同，老周已经签完了。',
    '返点我们还是按 3% 走，跟上个月定的一样。',
    '华南要不要同步，这个问题又来了。',
    '今天天气不错。',
    '渠道商接受降点这个判断，现在看是错的，他们都在压价。',
  ]),
  speakers: [{ key: 'p1', label: '王总', personId: null }],
};

const resolved: any = {
  skeleton: {
    decisions: [{ localId: 'D01', title: '返点维持 3%', anchorTurns: [2], proposer: null }],
    commitments: [{ localId: 'C01', text: '老周签渠道合同', anchorTurns: [1], owner: null }],
    assumptions: [], openQuestions: [{ localId: 'Q01', text: '华南是否同步', anchorTurns: [3], owner: null }],
    risks: [], claims: [{ localId: 'K01', text: '天气', anchorTurns: [4], speaker: null }], relations: [],
  },
};

const ids = {
  D01: { type: 'mn.decision', id: D_NEW },
  C01: { type: 'mn.commitment', id: C_NEW },
  Q01: { type: 'mn.question', id: 'qqqqqqqq-0000-0000-0000-000000000001' },
};

function c(label: string, kind: SelectedCandidate['kind'], id: string, text: string, extra: Record<string, unknown> = {}): SelectedCandidate {
  return {
    label, kind, nodeType: `mn.${kind === 'question' ? 'question' : kind}`, id, text,
    meetingId: 'm-old', meetingDate: '2026-04-01T00:00:00.000Z', personIds: [], rawNames: [], entityIds: [], scopeIds: [],
    extra, score: 0.5, reasons: ['text'],
  };
}

const candidates: SelectedCandidate[] = [
  c('H01', 'commitment', 'c-old-1', '老周负责签渠道合同', { state: 'on_track', dueAt: '2026-04-30' }),
  c('H02', 'decision', 'd-old-1', '返点降到 3%'),
  c('H03', 'assumption', 'a-old-1', '渠道商会接受降点'),
  c('H04', 'question', 'q-old-1', '华南是否同步降点'),
  c('H05', 'judgment', 'j-old-1', '渠道政策要先试点'),
];

function ctx(over: Partial<AlignContext> = {}): AlignContext {
  return { meetingId: M, stage0, resolved, persistedIds: ids, candidates, ...over };
}

describe('阈值', () => {
  it('默认高风险 0.8、中风险 0.6；环境变量可调，非法值回退', () => {
    expect(DEFAULT_ALIGN_THRESHOLDS).toEqual({ high: 0.8, mid: 0.6 });
    expect(alignThresholdsFromEnv({ MN_STAGED_L2_HIGH_THRESHOLD: '0.9', MN_STAGED_L2_MID_THRESHOLD: 'x' })).toEqual({ high: 0.9, mid: 0.6 });
  });

  it('低风险直接 active；高 / 中风险低于门槛为 proposed', () => {
    const th = DEFAULT_ALIGN_THRESHOLDS;
    expect(statusFor('progresses', 0.1, th)).toBe('active');
    expect(statusFor('re_raises', 0.2, th)).toBe('active');
    expect(statusFor('completes', 0.79, th)).toBe('proposed');
    expect(statusFor('completes', 0.8, th)).toBe('active');
    expect(statusFor('falsifies', 0.95, { high: 0.99, mid: 0.6 })).toBe('proposed');
    expect(statusFor('resolves', 0.59, th)).toBe('proposed');
    expect(statusFor('resolves', 0.6, th)).toBe('active');
    expect(statusFor('same_as', 0.7, th)).toBe('active');
  });
});

describe('prompt', () => {
  it('系统 prompt 列出 L2 关系目录与输出格式', () => {
    const s = buildAlignSystemPrompt();
    for (const rel of ['progresses', 'completes', 'cancels', 'based_on', 'reaffirms', 'supersedes', 'confirms', 'falsifies', 're_raises', 'resolves', 'reuses', 'validates', 'invalidates', 'same_as']) {
      expect(s).toContain(rel);
    }
    expect(s).toMatch(/anchorTurns/);
    expect(ALIGN_PROMPT_VERSION).toBe('stage2@v3');
  });

  it('用户 prompt：本场节点用 localId、候选用 H 标签 + 日期 + 状态，不含 UUID；附证据 turn', () => {
    const u = buildAlignUserPrompt(ctx(), { title: '渠道周会' });
    expect(u).toContain('D01');
    expect(u).toContain('C01');
    expect(u).toContain('H01');
    expect(u).toContain('2026-04-01');
    expect(u).toContain('on_track');
    expect(u).toContain('[#t1');
    expect(u).not.toContain(D_NEW);
    expect(u).not.toContain('c-old-1');
    // 闲聊 turn 不进证据
    expect(u).not.toContain('今天天气不错');
  });

  it('证据 turn：骨架 anchor 优先，其次与候选文本相似的 turn，按预算截断', () => {
    const t = selectEvidenceTurns(ctx(), 10_000);
    expect(t).toEqual(expect.arrayContaining([1, 2, 3, 5]));
    expect(t).not.toContain(4);
    const small = selectEvidenceTurns(ctx(), 25);
    expect(small.length).toBeLessThan(t.length);
    expect(small.length).toBeGreaterThan(0);
  });
});

describe('parseAlignment', () => {
  const raw = (relations: any[]) => JSON.stringify({ relations });

  it('合法输出：标签映射回 UUID，meeting 作为 src，attrs 规整', () => {
    const r = parseAlignment(raw([
      { rel: 'completes', src: 'M', dst: 'H01', anchorTurns: [1], quote: '老周已经签完了', confidence: 0.9 },
      { rel: 'reaffirms', src: 'D01', dst: 'H02', anchorTurns: [2], quote: '跟上个月定的一样', confidence: 0.7 },
      { rel: 're_raises', src: 'M', dst: 'H04', anchorTurns: [3], confidence: 0.8 },
      { rel: 'falsifies', src: 'M', dst: 'H03', anchorTurns: [5], quote: '他们都在压价', confidence: 0.7, attrs: { evidenceGrade: 'b' } },
      { rel: 'progresses', src: 'M', dst: 'H01', anchorTurns: [1], confidence: 0.6, attrs: { progress: 60, newDue: '2026-06-30' } },
    ]), ctx());
    expect(r.issues).toEqual([]);
    expect(r.edges).toHaveLength(5);
    const comp = r.edges.find((e) => e.rel === 'completes')!;
    expect(comp).toMatchObject({ srcType: 'mn.meeting', srcId: M, dstType: 'mn.commitment', dstId: 'c-old-1', confidence: 0.9, status: 'active' });
    expect(comp.evidence).toEqual([{ turn: 1, quote: '老周已经签完了' }]);
    const reaf = r.edges.find((e) => e.rel === 'reaffirms')!;
    expect(reaf).toMatchObject({ srcType: 'mn.decision', srcId: D_NEW, dstId: 'd-old-1', status: 'active' });
    const fals = r.edges.find((e) => e.rel === 'falsifies')!;
    expect(fals.status).toBe('proposed');
    expect(fals.attrs).toEqual({ evidence_grade: 'B' });
    const prog = r.edges.find((e) => e.rel === 'progresses')!;
    expect(prog.attrs).toEqual({ progress: 0.6, new_due: '2026-06-30' });
  });

  it('丢弃：L1 关系、未知标签、dst 类型不符、src 类型不符、无 / 越界 anchor、未持久化的本场节点', () => {
    const r = parseAlignment(raw([
      { rel: 'underpins', src: 'M', dst: 'H03', anchorTurns: [1] },
      { rel: 'completes', src: 'M', dst: 'H99', anchorTurns: [1] },
      { rel: 'completes', src: 'M', dst: 'H02', anchorTurns: [1] },
      { rel: 'based_on', src: 'M', dst: 'H02', anchorTurns: [2] },
      { rel: 're_raises', src: 'M', dst: 'H04', anchorTurns: [] },
      { rel: 're_raises', src: 'M', dst: 'H04', anchorTurns: [99] },
      { rel: 'same_as', src: 'K01', dst: 'H05', anchorTurns: [4] },
      { rel: 'same_as', src: 'C01', dst: 'H02', anchorTurns: [1] },
    ]), ctx());
    expect(r.edges).toEqual([]);
    expect(r.issues.length).toBe(8);
  });

  it('引文对不上原文 → 引文置空但边保留；置信度夹到 0–1；重复边只留一条', () => {
    const r = parseAlignment(raw([
      { rel: 're_raises', src: 'M', dst: 'H04', anchorTurns: [3], quote: '完全编造的话', confidence: 3 },
      { rel: 're_raises', src: 'M', dst: 'H04', anchorTurns: [3], confidence: 0.5 },
      { rel: 'same_as', src: 'C01', dst: 'H01', anchorTurns: ['t1'], confidence: -1 },
    ]), ctx());
    expect(r.edges).toHaveLength(2);
    expect(r.edges[0].evidence).toEqual([{ turn: 3 }]);
    expect(r.edges[0].confidence).toBe(1);
    expect(r.edges[1]).toMatchObject({ rel: 'same_as', srcType: 'mn.commitment', srcId: C_NEW, confidence: 0 });
    expect(r.issues.join()).toMatch(/quote/);
  });

  it('不可解析的输出 → ok=false', () => {
    expect(parseAlignment('not json', ctx()).ok).toBe(false);
    expect(parseAlignment('{"foo":1}', ctx()).ok).toBe(false);
    expect(parseAlignment('{"relations":[]}', ctx()).ok).toBe(true);
  });
});

// ---------- runStage2 ----------

function stage2Db() {
  const calls: Array<{ sql: string; params: any[] }> = [];
  const query = vi.fn(async (sql: string, params: any[] = []) => {
    calls.push({ sql, params });
    if (/FROM mn_relations/i.test(sql) && /SELECT/i.test(sql)) return { rows: [] };
    if (/INSERT INTO mn_relations/i.test(sql)) return { rows: [{ id: `rel-${calls.length}` }] };
    return { rows: [], rowCount: 0 };
  });
  return { db: { query } as any, calls };
}

const recall: any = {
  anchor: { meetingId: M, workspaceId: WS, meetingDate: DATE },
  candidates,
  skipped: null,
  stats: { pool: {}, selected: {}, errors: [], options: {} },
};

describe('runStage2', () => {
  it('没有候选 → 不调用 LLM；本场旧的 stage2 边按来源撤回', async () => {
    const { db, calls } = stage2Db();
    const llm = { completeWithSystem: vi.fn() };
    const out = await runStage2({ db, llm } as any, { ...ctx({ candidates: [] }), runId: 'run-1', recall: { ...recall, candidates: [] } });
    expect(llm.completeWithSystem).not.toHaveBeenCalled();
    expect(out.stats.calls).toBe(0);
    expect(calls.some((x) => /FROM mn_relations/.test(x.sql))).toBe(true);
  });

  it('召回被跳过（无日期等）→ 不调用 LLM、不动关系表', async () => {
    const { db, calls } = stage2Db();
    const llm = { completeWithSystem: vi.fn() };
    const out = await runStage2({ db, llm } as any, { ...ctx(), runId: 'run-1', recall: { ...recall, skipped: 'no meeting_date' } });
    expect(llm.completeWithSystem).not.toHaveBeenCalled();
    expect(out.skipped).toBe('no meeting_date');
    expect(calls).toEqual([]);
  });

  it('LLM 判定 → L2 边写入 mn_relations（stage2@v3、meeting_date、workspace）；不更新任何节点表', async () => {
    const { db, calls } = stage2Db();
    const llm = {
      completeWithSystem: vi.fn().mockResolvedValue(JSON.stringify({
        relations: [
          { rel: 'completes', src: 'M', dst: 'H01', anchorTurns: [1], quote: '老周已经签完了', confidence: 0.6 },
          { rel: 'reuses', src: 'M', dst: 'H05', anchorTurns: [2], confidence: 0.5 },
        ],
      })),
    };
    const out = await runStage2({ db, llm } as any, { ...ctx(), runId: 'run-1', recall });
    expect(llm.completeWithSystem).toHaveBeenCalledTimes(1);
    expect(out.stats).toMatchObject({ calls: 1, candidates: 5, edges: 2, active: 1, proposed: 1 });
    const ins = calls.filter((x) => /INSERT INTO mn_relations/.test(x.sql));
    expect(ins).toHaveLength(2);
    const p = ins[0].params;
    expect(p[0]).toBe(WS);
    expect(p).toContain('L2');
    expect(p).toContain(M);
    expect(p).toContain(DATE);
    expect(p).toContain(ALIGN_PROMPT_VERSION);
    expect(p).toContain('proposed');
    expect(calls.some((x) => /UPDATE mn_(commitments|decisions|assumptions|open_questions|judgments|counterfactuals)/.test(x.sql))).toBe(false);
  });

  it('解析失败或调用报错重试 1 次；仍失败 → 记录错误、不抛、不动关系表', async () => {
    const { db, calls } = stage2Db();
    const llm = { completeWithSystem: vi.fn().mockRejectedValueOnce(new Error('timeout')).mockResolvedValueOnce('garbage') };
    const out = await runStage2({ db, llm } as any, { ...ctx(), runId: 'run-1', recall });
    expect(llm.completeWithSystem).toHaveBeenCalledTimes(2);
    expect(out.errors.length).toBeGreaterThan(0);
    expect(out.stats.edges).toBe(0);
    expect(calls.some((x) => /mn_relations/.test(x.sql))).toBe(false);

    const { db: db2 } = stage2Db();
    const llm2 = { completeWithSystem: vi.fn().mockResolvedValueOnce('garbage').mockResolvedValueOnce('{"relations":[{"rel":"re_raises","src":"M","dst":"H04","anchorTurns":[3]}]}') };
    const out2 = await runStage2({ db: db2, llm: llm2 } as any, { ...ctx(), runId: 'run-1', recall });
    expect(out2.stats.edges).toBe(1);
    expect(out2.errors).toEqual([]);
  });
});

it('缺失原话、同场冲突、已结束事项不自动变更', () => {
  const row = { src: 'M', dst: 'H01', anchorTurns: [1], confidence: 0.98, rel: 'completes' };
  const run = (relations: unknown[], closed = false) => {
    const c = ctx({ candidates: [...candidates] });
    if (closed) c.candidates[0] = { ...c.candidates[0], extra: { state: 'done' } };
    return parseAlignment(JSON.stringify({ relations }), c).edges.map((e) => e.status);
  };
  expect(run([row])).toEqual(['proposed']);
  const quoted = { ...row, quote: '老周已经签完了' };
  expect(run([quoted, { ...quoted, rel: 'cancels' }])).toEqual(['proposed', 'proposed']);
  expect(run([{ ...quoted, rel: 'progresses' }], true)).toEqual(['proposed']);
});

it('近似交付和项目边界冲突待核，原会相同终态重投维持生效', () => {
  const check = (patch: Partial<(typeof candidates)[number]>) =>
    parseAlignment(
      JSON.stringify({
        relations: [
          {
            src: 'M',
            dst: 'H01',
            anchorTurns: [1],
            confidence: 0.99,
            rel: 'completes',
            quote: '老周已经签完了',
          },
        ],
      }),
      ctx({ candidates: [{ ...candidates[0], ...patch }] }),
    ).edges[0].status;
  expect(check({ ambiguous: true })).toBe('proposed');
  expect(check({ projectConflict: true })).toBe('proposed');
  expect(check({ extra: { state: 'done' }, previousAction: 'completes' })).toBe('active');
});
