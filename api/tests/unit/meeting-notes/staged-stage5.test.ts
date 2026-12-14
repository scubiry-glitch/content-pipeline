/**
 * ADR-005 G4.2 · Stage 5 渲染（§6 Stage 5 / §9.1 View A / §9.3 wiki 主体页）
 *
 * - analysis 由模板生成（复用 composeAnalysis 的 View A schema），Stage 3 的 newCognition / crossView /
 *   tension / consensus / focusMap 直接映射；某一路失败时回落 composeAnalysis 的结果
 * - summary.metrics 由代码计算
 * - tldr / SCQA / 决议叙述：1 次小调用，输入是结构化结果（不含转写）；失败不影响其余渲染
 * - sourceEntry 9 段结构由模板生成；wiki 主体页文件名 = entity_id（不做 slugify）
 * - 测试里 wiki 一律写临时目录
 */
import { describe, it, expect, vi, afterEach } from 'vitest';
import { mkdtemp, readFile, rm, readdir } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  STAGE5_PROMPT_VERSION,
  makePersonResolver,
  renderStagedAnalysis,
  buildNarrativeInput,
  buildStage5Prompts,
  parseNarrative,
  applyNarrative,
  renderSourceEntry,
  planEntityPages,
  writeEntityPages,
  runStage5,
} from '../../../src/modules/meeting-notes/runs/staged/stage5.js';
import { emptyStage3Output, type Stage3Output } from '../../../src/modules/meeting-notes/runs/staged/stage3.js';

const M = '22222222-2222-2222-2222-222222222222';
const E_BK = 'aaaaaaaa-0000-0000-0000-00000000000b';

const stage0: any = {
  turns: [
    { n: 1, speaker: '张三', text: '华东试点要不要继续扩？' },
    { n: 2, speaker: '李四', text: '贝壳那边已经签了，我觉得应该扩。' },
    { n: 3, speaker: '张三', text: '成本太高了，我反对现在就扩。' },
  ],
  speakers: [
    { key: '张三', label: '张三', personId: 'u-z', personRef: 'P:01', matchTier: 'exact', turnCount: 2, chars: 20, durationSec: null, speakingPct: 60 },
    { key: '李四', label: '李四', personId: 'u-l', personRef: 'P:02', matchTier: 'exact', turnCount: 1, chars: 15, durationSec: null, speakingPct: 40 },
  ],
  people: [
    { ref: 'P:01', id: 'u-z', name: '张三', aliases: [] },
    { ref: 'P:02', id: 'u-l', name: '李四', aliases: [] },
  ],
  entities: [{ ref: 'E:01', id: E_BK, name: '贝壳', aliases: ['贝壳找房'], type: 'company' }],
  segments: [],
  refMap: { people: { 'P:01': 'u-z', 'P:02': 'u-l' }, entities: { 'E:01': E_BK } },
  stats: { turnCount: 3, speakerCount: 2, chars: 50, segmentCount: 1, durationSec: null },
};

const skeleton: any = {
  decisions: [{ localId: 'D01', title: '华东试点暂缓扩张', rationale: '成本过高', proposer: { name: '张三', refId: 'P:01', personId: 'u-z' }, anchorTurns: [3], quote: null }],
  commitments: [{ localId: 'C01', text: '下周给出成本测算', owner: { name: '王五', refId: null, personId: null }, due: '2026-12-14', anchorTurns: [3] }],
  assumptions: [{ localId: 'A01', text: '扩张成本会持续高企', evidenceGrade: 'C', anchorTurns: [3] }],
  openQuestions: [{ localId: 'Q01', text: '何时重启扩张评估', category: 'strategic', owner: null, anchorTurns: [1] }],
  risks: [{ localId: 'R01', text: '贝壳合作被竞品抢走', severity: 'high', about: [{ name: '贝壳', refId: 'E:01', entityId: E_BK }], anchorTurns: [2] }],
  claims: [],
  relations: [
    { src: 'A01', dst: 'D01', rel: 'underpins', anchorTurns: [3] },
    { src: 'C01', dst: 'D01', rel: 'implements', anchorTurns: [3] },
    { src: 'D01', dst: 'E:01', rel: 'about', anchorTurns: [2] },
  ],
};

function s3(): Stage3Output {
  const o = emptyStage3Output();
  o.newCognition = [{ person: { name: '李四', refId: 'P:02' }, before: '扩张越快越好', after: '先算清成本再扩', trigger: '张三给出成本数据', anchorTurns: [3], quote: null }];
  o.crossView = [{
    claim: '应该立即扩张', by: { name: '李四', refId: 'P:02' }, anchorTurns: [2],
    responses: [
      { by: { name: '张三', refId: 'P:01' }, stance: 'oppose', text: '成本太高' },
      { by: { name: '王五', refId: null }, stance: 'neutral', text: '再看看' },
    ],
  }];
  o.tensions = [{ localId: 'T1', topic: '扩张节奏', between: [{ name: '张三', refId: 'P:01' }, { name: '李四', refId: 'P:02' }], intensity: 0.7, summary: '速度与成本之争', contests: ['D01'], anchorTurns: [3], quote: '我反对现在就扩' }];
  o.consensus = [
    { kind: 'consensus', text: '贝壳合作值得保留', supportedBy: [{ name: '张三', refId: 'P:01' }], sides: [], anchorTurns: [2] },
    { kind: 'divergence', text: '扩张时间点', supportedBy: [], sides: [{ stance: '立即', reason: '窗口期', by: [{ name: '李四', refId: 'P:02' }] }], anchorTurns: [3] },
  ];
  o.focusMap = [{ person: { name: '张三', refId: 'P:01' }, themes: ['成本', '节奏'], returnsTo: 2 }, { person: { name: '李四', refId: 'P:02' }, themes: ['成本'], returnsTo: 1 }];
  o.judgments = [{ localId: 'J1', text: '扩张前先验证单店模型', domain: 'strategy', generality: 0.8, abstractedFrom: ['D01'], anchorTurns: [3], quote: null }];
  o.mentalModels = [{ localId: 'M1', name: '单位经济模型', invokedBy: { name: '张三', refId: 'P:01' }, correctly: true, outcome: null, supports: ['D01'], anchorTurns: [3], quote: null }];
  o.biases = [{ localId: 'B1', type: 'optimism_bias', by: { name: '李四', refId: 'P:02' }, severity: 'med', mitigated: false, mitigation: null, affects: ['D01'], anchorTurns: [2], quote: '我觉得应该扩' }];
  o.counterfactuals = [{ localId: 'F1', path: '立即扩张到 5 城', rejectedBy: { name: '张三', refId: 'P:01' }, trackingNote: '三个月后复盘', validityCheckAt: '2027-03-01', rejectedAt: ['D01'], anchorTurns: [3], quote: null }];
  o.facts = [{ subject: { name: '贝壳', refId: 'E:01' }, predicate: '签约', object: '华东试点', confidence: 0.9, anchorTurns: [2], quote: '贝壳那边已经签了' }];
  o.necessity = { verdict: 'needed', suggestedDurationMin: 30, reasons: [] };
  return o;
}

const ALL = ['people', 'knowledge', 'tension', 'meta'] as any;

afterEach(() => {
  delete process.env.MN_STAGED_STAGE5_NARRATIVE;
});

describe('renderStagedAnalysis · View A schema', () => {
  const people = makePersonResolver(stage0, { resolve: (n: string) => (n === '王五' ? null : null) });

  it('Stage 3 的 newCognition / crossView / tension / consensus / focusMap 直接映射，人物为 person_id', () => {
    const a = renderStagedAnalysis({ base: null, skeleton, stage3: s3(), okBranches: ALL, people, runId: 'run-1' });
    expect(a.newCognition).toEqual([{ id: 'N1', who: 'u-l', before: '扩张越快越好', after: '先算清成本再扩', trigger: '张三给出成本数据' }]);
    expect(a.crossView[0]).toMatchObject({ id: 'V1', claimBy: 'u-l', claim: '应该立即扩张' });
    expect(a.crossView[0].responses).toEqual([
      { who: 'u-z', stance: 'against', text: '成本太高' },
      { who: '王五', stance: 'partial', text: '再看看' },
    ]);
    expect(a.tension[0]).toMatchObject({ id: 'T1', between: ['u-z', 'u-l'], topic: '扩张节奏', intensity: 0.7, summary: '速度与成本之争' });
    // 该 fixture 缺少来源发言，保留引句并留空说话人。
    expect(a.tension[0].moments).toEqual(['我反对现在就扩']);
    expect(a.consensus.map((c) => [c.id, c.kind])).toEqual([['C1', 'consensus'], ['D1', 'divergence']]);
    expect(a.consensus[1].sides).toEqual([{ stance: '立即', reason: '窗口期', by: ['u-l'] }]);
    expect(a.focusMap[0]).toEqual({ who: 'u-z', themes: ['成本', '节奏'], returnsTo: 2 });
    expect(a._generated).toMatchObject({ by: 'staged', runId: 'run-1', phase: 2 });
  });

  it('summary 由骨架模板生成：决议 / 行动项 / 风险 / metrics', () => {
    const a = renderStagedAnalysis({ base: null, skeleton, stage3: s3(), okBranches: ALL, people });
    expect(a.summary.decision).toBe('华东试点暂缓扩张');
    expect(a.summary.actionItems).toEqual([{ id: 'A1', who: '王五', what: '下周给出成本测算', due: '2026-12-14' }]);
    expect(a.summary.risks).toEqual(['贝壳合作被竞品抢走']);
    expect(a.summary.metrics).toEqual({ topicsCount: 2, decisionsCount: 1, openQuestionsCount: 1, chronicCount: 0, necessityVerdict: 'needed' });
    expect(a.summary.tldr ?? null).toBeNull();
  });

  it('某一路失败（tension 不在 okBranches）时，该路字段回落 composeAnalysis 的结果；chronic 取 base', () => {
    const base: any = {
      summary: { tldr: '旧 tldr', scqa: null, metrics: { topicsCount: 9, decisionsCount: 9, openQuestionsCount: 9, chronicCount: 3, necessityVerdict: 'partial' }, decision: 'x', actionItems: [], risks: [] },
      tension: [{ id: 'T9', between: [], topic: '旧张力', intensity: 0.5, summary: '', moments: [] }],
      newCognition: [], focusMap: [], consensus: [], crossView: [{ id: 'V1', claimBy: '', claim: '旧', responses: [] }],
    };
    const a = renderStagedAnalysis({ base, skeleton, stage3: s3(), okBranches: ['people', 'knowledge', 'meta'] as any, people });
    expect(a.tension[0].topic).toBe('旧张力');
    expect(a.crossView[0].claim).toBe('旧');
    expect(a.newCognition).toHaveLength(1);
    expect(a.summary.metrics?.chronicCount).toBe(3);
    expect(a.summary.tldr).toBe('旧 tldr'); // 继承，直到叙述调用覆盖
  });
});

describe('Stage 5 叙述调用（tldr / SCQA / 决议叙述）', () => {
  const people = makePersonResolver(stage0, null);

  it('输入是结构化结果，不含转写原文', () => {
    const a = renderStagedAnalysis({ base: null, skeleton, stage3: s3(), okBranches: ALL, people });
    const input = buildNarrativeInput({ title: '周会', analysis: a, skeleton, people });
    const { system, user } = buildStage5Prompts(input);
    expect(user).toContain('华东试点暂缓扩张');
    expect(user).toContain('李四'); // 人物以名字呈现
    expect(user).not.toContain('贝壳那边已经签了，我觉得应该扩'); // 转写原文不进入
    expect(system).toMatch(/会议叙述撰写器/);
    expect(STAGE5_PROMPT_VERSION).toBe('stage5@v2');
  });

  it('parseNarrative：合法输出 → tldr / scqa / decision；不合法 → null', () => {
    const ok = parseNarrative(JSON.stringify({
      tldr: '暂缓华东扩张，先算成本', decision: '会议决定暂缓扩张。\n\n下周给出测算。',
      scqa: { situation: 's', complication: 'c', question: 'q', answer: 'a' },
    }));
    expect(ok).toEqual({ tldr: '暂缓华东扩张，先算成本', decision: '会议决定暂缓扩张。\n\n下周给出测算。', scqa: { situation: 's', complication: 'c', question: 'q', answer: 'a' } });
    expect(parseNarrative('not json')).toBeNull();
    expect(parseNarrative(JSON.stringify({ scqa: { situation: 's' } }))).toBeNull();
    // scqa 不完整时只丢 scqa
    expect(parseNarrative(JSON.stringify({ tldr: 't', scqa: { situation: 's' } }))).toEqual({ tldr: 't', decision: null, scqa: null });
  });

  it('keeps the grounded decision when the narrative returns an object', () => {
    const n = parseNarrative(JSON.stringify({
      tldr: '按周跟踪试点', decision: { conclusion: '未定' },
      scqa: { situation: 's', complication: 'c', question: 'q', answer: { text: 'a' } },
    }));
    const a = renderStagedAnalysis({ base: null, skeleton, stage3: s3(), okBranches: ALL, people });
    expect(n).toEqual({ tldr: '按周跟踪试点', decision: null, scqa: null });
    expect(applyNarrative(a, n).summary.decision).toBe(a.summary.decision);
    expect(parseNarrative('decision: [object Object]')).toBeNull();
    expect(parseNarrative(JSON.stringify({ decision: ['第一段', '第二段'] }))?.decision).toBe('第一段\n\n第二段');
  });

  it('applyNarrative：决议叙述覆盖模板决议；缺失字段保留原值', () => {
    const a = renderStagedAnalysis({ base: null, skeleton, stage3: s3(), okBranches: ALL, people });
    const b = applyNarrative(a, { tldr: 't', decision: null, scqa: null });
    expect(b.summary).toMatchObject({ tldr: 't', decision: '华东试点暂缓扩张', scqa: null });
  });
});

describe('sourceEntry 9 段模板', () => {
  it('frontmatter + 9 个 ## 节标题按顺序 + 引用关键人物 + Wiki 实体引用（按 entity_id 链接）', () => {
    const people = makePersonResolver(stage0, null);
    const a = renderStagedAnalysis({ base: null, skeleton, stage3: s3(), okBranches: ALL, people });
    const pages = planEntityPages({ meetingId: M, title: '周会', date: '2026-12-01', skeleton, stage3: s3(), stage0, people });
    const md = renderSourceEntry({ meetingId: M, title: '周会', date: '2026-12-01', analysis: a, skeleton, stage3: s3(), stage0, people, entityPages: pages, now: '2026-12-07T00:00:00.000Z' });
    expect(md.startsWith('---\ntype: source\nsubtype: meeting\n')).toBe(true);
    expect(md).toContain(`meetingId: ${M}`);
    expect(md).toContain('generatedBy: staged');
    const heads = md.split('\n').filter((l) => l.startsWith('## '));
    expect(heads).toEqual([
      '## 一、决议', '## 二、主要张力 · Tensions', '## 三、共识 · Consensus', '## 四、决策链 · Decision Chain',
      '## 五、关键判断 · Reusable Judgments', '## 六、假设 + 待决问题', '## 七、心智模型 · Mental Models',
      '## 八、认知偏误 · Cognitive Biases', '## 九、反事实 · Counterfactuals', '## 引用关键人物', '## Wiki 实体引用',
    ]);
    expect(md).toContain('### D1 · 华东试点暂缓扩张');
    expect(md).toMatch(/基于：A1 · 扩张成本会持续高企/);
    expect(md).toMatch(/承接：C1 · 下周给出成本测算/);
    expect(md).toContain('### T1 · 扩张节奏');
    expect(md).toContain('- A1 · 扩张成本会持续高企 · 证据等级 C');
    expect(md).toContain('- Q1 · 何时重启扩张评估 · 类别: strategic');
    expect(md).toContain('[[单位经济模型]] · invoked by [[张三]] · 正确使用: ✓');
    expect(md).toContain('[[optimism_bias]] · severity: med');
    expect(md).toContain('拒绝: 立即扩张到 5 城 · 跟踪: 三个月后复盘');
    expect(md).toContain('- [[张三]]');
    expect(md).toContain(`[[${E_BK}|贝壳]]`);
  });

  it('空的段落也保留标题并标注（本场无）', () => {
    const people = makePersonResolver(stage0, null);
    const empty: any = { decisions: [], commitments: [], assumptions: [], openQuestions: [], risks: [], claims: [], relations: [] };
    const a = renderStagedAnalysis({ base: null, skeleton: empty, stage3: null, okBranches: [], people });
    const md = renderSourceEntry({ meetingId: M, title: '空会', date: null, analysis: a, skeleton: empty, stage3: null, stage0, people, entityPages: [], now: '2026-12-07T00:00:00.000Z' });
    expect(md.split('\n').filter((l) => l.startsWith('## '))).toHaveLength(11);
    expect(md).toContain('（本场无）');
  });
});

describe('wiki 主体页 · 文件名 = entity_id', () => {
  let dir = '';
  afterEach(async () => { if (dir) await rm(dir, { recursive: true, force: true }); dir = ''; });

  it('planEntityPages：收集 about 边 / 风险 about / facts 主体，路径按 entity_id', () => {
    const people = makePersonResolver(stage0, null);
    const pages = planEntityPages({ meetingId: M, title: '周会', date: '2026-12-01', skeleton, stage3: s3(), stage0, people });
    expect(pages).toHaveLength(1);
    expect(pages[0]).toMatchObject({ entityId: E_BK, name: '贝壳', relPath: `entities/org/${E_BK}.md` });
    expect(pages[0].blockContent).toContain('华东试点暂缓扩张');
    expect(pages[0].blockContent).toContain('贝壳合作被竞品抢走');
    expect(pages[0].blockContent).toContain('贝壳 · 签约 · 华东试点');
  });

  it('writeEntityPages：首次创建，重跑只更新本场 block，不重复；其它会议的 block 保留', async () => {
    dir = await mkdtemp(join(tmpdir(), 'stage5-wiki-'));
    const people = makePersonResolver(stage0, null);
    const pages = planEntityPages({ meetingId: M, title: '周会', date: '2026-12-01', skeleton, stage3: s3(), stage0, people });
    const r1 = await writeEntityPages(dir, M, pages, '2026-12-07T00:00:00.000Z');
    expect(r1).toMatchObject({ created: 1, updated: 0 });
    const file = join(dir, 'entities', 'org', `${E_BK}.md`);
    expect(existsSync(file)).toBe(true);
    let txt = await readFile(file, 'utf8');
    expect(txt).toContain(`entity_id: ${E_BK}`);
    expect(txt).toContain('canonical_name: 贝壳');
    expect(txt).toContain(`<!-- block:meeting-${M.slice(0, 8)} -->`);

    const other = '33333333-3333-3333-3333-333333333333';
    await writeEntityPages(dir, other, [{ ...pages[0], blockContent: '另一场会议' }], '2026-12-07T01:00:00.000Z');
    const r2 = await writeEntityPages(dir, M, [{ ...pages[0], blockContent: '本场更新' }], '2026-12-07T02:00:00.000Z');
    expect(r2).toMatchObject({ created: 0, updated: 1 });
    txt = await readFile(file, 'utf8');
    expect(txt.match(new RegExp(`<!-- block:meeting-${M.slice(0, 8)} -->`, 'g'))).toHaveLength(1);
    expect(txt).toContain('本场更新');
    expect(txt).not.toContain('华东试点暂缓扩张');
    expect(txt).toContain('另一场会议');
    expect(await readdir(join(dir, 'entities', 'org'))).toEqual([`${E_BK}.md`]);
  });
});

describe('runStage5 · 编排', () => {
  let dir = '';
  afterEach(async () => { if (dir) await rm(dir, { recursive: true, force: true }); dir = ''; });

  function mkDeps(llmOut: string | Error) {
    const sqls: Array<{ sql: string; params: any[] }> = [];
    const query = vi.fn(async (sql: string, params: any[] = []) => {
      sqls.push({ sql, params });
      if (/UPDATE assets SET metadata/.test(sql)) return { rows: [{ id: params[0] }] };
      if (/FROM v_mn_meeting/.test(sql)) return { rows: [{ meeting_date: '2026-12-01' }] };
      return { rows: [], rowCount: 0 };
    });
    const completeWithSystem = vi.fn(async () => { if (llmOut instanceof Error) throw llmOut; return llmOut; });
    return { deps: { db: { query }, llm: { complete: vi.fn(), completeWithSystem } } as any, sqls, completeWithSystem };
  }
  const stage3Result = () => ({ output: s3(), stats: { okBranches: ALL } } as any);

  it('导入指纹不能跳过 Stage 5 起名，按本场原文写入主题及材料类型', async () => {
    const a = mkDeps(JSON.stringify({ tldr: '先核对试点扩张成本', titlePhrases: [{ turn: 3, text: '我反对现在就扩' }] }));
    a.deps.db.query.mockImplementation(async (sql: string, params: any[] = []) => {
      a.sqls.push({ sql, params });
      return { rows: /UPDATE assets/.test(sql) ? [{ id: M }] : [] };
    });
    const r = await runStage5(a.deps, {
      meetingId: M, runId: 'run-5', title: 'abcdef1234567890-20261201120000-试点评审-逐字稿文本-1.md',
      stage0, resolved: { skeleton } as any, stage3: stage3Result(), assetMetadata: {},
      expectedPage: { sourceHash: 'hash', version: 'v' },
    });
    expect(r.stats.title).toBe('updated');
    const update = a.sqls.find(x => /UPDATE assets SET title/.test(x.sql));
    expect(update?.params[3]).toBe('2026-12-01 我反对现在就扩（逐字稿）');
  });

  it('叙述成功但未给出可核实标题时，单独补救一次起题并记入调用数', async () => {
    const a = mkDeps('{}');
    a.completeWithSystem.mockResolvedValueOnce(JSON.stringify({ tldr: '先核对试点扩张成本' }))
      .mockResolvedValueOnce(JSON.stringify({ titlePhrases: [{ turn: 3, text: '我反对现在就扩' }] }));
    a.deps.db.query.mockImplementation(async (sql: string, params: any[] = []) => {
      a.sqls.push({ sql, params });
      return { rows: /UPDATE assets/.test(sql) ? [{ id: M }] : [] };
    });
    const r = await runStage5(a.deps, {
      meetingId: M, runId: 'run-5', title: 'abcdef1234567890-20261201_快速会议.md',
      stage0, resolved: { skeleton } as any, stage3: stage3Result(), assetMetadata: {},
      expectedPage: { sourceHash: 'hash', version: 'v' },
    });
    expect(a.completeWithSystem).toHaveBeenCalledTimes(2);
    expect(r.stats).toMatchObject({ title: 'updated', narrative: 'ok', llmCalls: 2, titleRepair: 'candidate_found' });
    expect(a.sqls.find(x => /UPDATE assets SET title/.test(x.sql))?.params[3]).toBe('2026-12-01 我反对现在就扩');
  });

  it('专项起题期间标题或源版本改变时保留并发修改', async () => {
    const a = mkDeps('{}');
    a.completeWithSystem.mockResolvedValueOnce(JSON.stringify({ tldr: '先核对试点成本' }))
      .mockResolvedValueOnce(JSON.stringify({ titlePhrases: [{ turn: 3, text: '我反对现在就扩' }] }));
    a.deps.db.query.mockImplementation(async (sql: string, params: any[] = []) => {
      a.sqls.push({ sql, params });
      if (/UPDATE assets SET title/.test(sql)) {
        expect(sql).toContain('title IS NOT DISTINCT FROM $3');
        expect(sql).toContain("metadata #>> '{analysis,_generated,runId}' = $2::text");
        expect(sql).toContain("encode(sha256(convert_to(content,'UTF8')), 'hex') = $6");
        return { rows: [] };
      }
      return { rows: /UPDATE assets/.test(sql) ? [{ id: M }] : [] };
    });
    const r = await runStage5(a.deps, {
      meetingId: M, runId: 'run-5', title: 'abcdef1234567890-20261201_快速会议.md',
      stage0, resolved: { skeleton } as any, stage3: stage3Result(), assetMetadata: {},
      expectedPage: { sourceHash: 'hash', version: 'v' },
    });
    expect(r.stats.title).toBe('superseded');
    expect(a.completeWithSystem).toHaveBeenCalledTimes(2);
  });

  it.each([
    { meta: { titleSource: 'human' }, expected: 'protected', disabled: false },
    { meta: {}, expected: 'needs_evidence', disabled: true },
  ])('人工保护或明确关闭生成时不追加起题调用：$expected', async ({ meta, expected, disabled }) => {
    const a = mkDeps(JSON.stringify({ tldr: '先核对试点成本' }));
    a.deps.db.query.mockImplementation(async (sql: string) => ({ rows: /UPDATE assets/.test(sql) ? [{ id: M }] : [] }));
    const before = process.env.MN_STAGED_STAGE5_NARRATIVE;
    if (disabled) process.env.MN_STAGED_STAGE5_NARRATIVE = '0';
    try {
      const r = await runStage5(a.deps, {
        meetingId: M, runId: 'run-5', title: 'abcdef1234567890-20261201_快速会议.md',
        stage0, resolved: { skeleton } as any, stage3: stage3Result(), assetMetadata: meta,
        expectedPage: { sourceHash: 'hash', version: 'v' },
      });
      expect(r.stats.title).toBe(expected);
      expect(a.completeWithSystem).toHaveBeenCalledTimes(disabled ? 0 : 1);
    } finally {
      if (before === undefined) delete process.env.MN_STAGED_STAGE5_NARRATIVE;
      else process.env.MN_STAGED_STAGE5_NARRATIVE = before;
    }
  });

  it('1 次小调用写 tldr / SCQA / 决议叙述 → assets.metadata.analysis；传了 wikiRoot 才写 wiki', async () => {
    dir = await mkdtemp(join(tmpdir(), 'stage5-run-'));
    const { deps, sqls, completeWithSystem } = mkDeps(JSON.stringify({
      tldr: '暂缓扩张', decision: '会议决定暂缓华东扩张。', scqa: { situation: 's', complication: 'c', question: 'q', answer: 'a' },
    }));
    const r = await runStage5(deps, {
      meetingId: M, runId: 'run-5', title: '周会', stage0, resolved: { skeleton } as any, stage3: stage3Result(), roster: null, wikiRoot: dir,
    });
    expect(completeWithSystem).toHaveBeenCalledTimes(1);
    const [, user] = completeWithSystem.mock.calls[0] as any[];
    expect(String(user)).not.toContain('贝壳那边已经签了，我觉得应该扩');
    const upd = sqls.find((x) => /UPDATE assets/.test(x.sql) && /analysis/.test(x.sql))!;
    const analysis = JSON.parse(upd.params[1]);
    expect(analysis.summary).toMatchObject({ tldr: '暂缓扩张', decision: '会议决定暂缓华东扩张。', scqa: { answer: 'a' } });
    expect(analysis._generated.by).toBe('staged');
    expect(r.stats).toMatchObject({ analysis: 'written', narrative: 'ok', llmCalls: 1, sourceWritten: true, entityPages: { created: 1 } });
    const src = await readdir(join(dir, 'sources', 'meeting'));
    expect(src).toHaveLength(1);
    expect(await readFile(join(dir, 'sources', 'meeting', src[0], '_index.md'), 'utf8')).toContain('## 九、反事实 · Counterfactuals');
    expect(existsSync(join(dir, 'entities', 'org', `${E_BK}.md`))).toBe(true);
  });

  it('占位说话人沿用同稿会议已有的角色标签；原始标签保留在 rawLabel，已具名的参会人不变', async () => {
    const a = mkDeps('{}');
    const placeholderStage0: any = {
      ...stage0,
      turns: [
        { n: 1, speaker: '张三', text: '华东试点要不要继续扩？' },
        { n: 2, speaker: '说话人1', text: '财务口径我来解释。' },
        { n: 3, speaker: '张三', text: '成本太高了，我反对现在就扩。' },
      ],
      speakers: [
        { ...stage0.speakers[0] },
        { key: 'p2', label: '说话人1', personId: null, personRef: null, matchTier: 'placeholder', turnCount: 1, chars: 9, durationSec: null, speakingPct: 20 },
      ],
      stats: { ...stage0.stats, speakerCount: 2 },
    };
    a.deps.db.query.mockImplementation(async (sql: string, params: any[] = []) => {
      a.sqls.push({ sql, params });
      if (/UPDATE assets SET metadata/.test(sql)) return { rows: [{ id: params[0] }] };
      if (/AS origin/.test(sql)) {
        return { rows: [{ origin: 'twin', label: '说话人1', name: '财务部汇报人（待实名）', role: '财务口径', identity_status: 'role' }] };
      }
      return { rows: [] };
    });
    const r = await runStage5(a.deps, {
      meetingId: M, runId: 'run-5', title: '周会', stage0: placeholderStage0, resolved: { skeleton } as any, stage3: stage3Result(), roster: null,
    });
    expect(r.stats.analysis).toBe('written');
    const upd = a.sqls.find((x) => /UPDATE assets SET metadata/.test(x.sql))!;
    const saved = JSON.parse(upd.params[2]) as Array<Record<string, unknown>>;
    const carried = saved.filter((p) => p.name === '财务部汇报人（待实名）');
    expect(carried).toHaveLength(1);
    expect(carried[0]).toMatchObject({ rawLabel: '说话人1', identityStatus: 'role', participantFallback: 'carried' });
    expect(saved.some((p) => p.name === '张三')).toBe(true);
    expect(saved.some((p) => p.name === '说话人1')).toBe(false);
  });

  it('叙述调用失败不影响渲染；没传 wikiRoot 不写 wiki；MN_STAGED_STAGE5_NARRATIVE=0 不调用 LLM', async () => {
    const a = mkDeps(new Error('boom'));
    const r = await runStage5(a.deps, { meetingId: M, runId: 'r', title: '周会', stage0, resolved: { skeleton } as any, stage3: stage3Result(), roster: null });
    expect(r.stats).toMatchObject({ analysis: 'written', narrative: 'failed', sourceWritten: false, entityPages: null });
    expect(r.errors.join(' ')).toMatch(/boom/);

    process.env.MN_STAGED_STAGE5_NARRATIVE = '0';
    const b = mkDeps('{}');
    const r2 = await runStage5(b.deps, { meetingId: M, runId: 'r', title: '周会', stage0, resolved: { skeleton } as any, stage3: null, roster: null });
    expect(b.completeWithSystem).not.toHaveBeenCalled();
    expect(r2.stats.narrative).toBe('disabled');
  });

  it('手工版本的 analysis 不覆盖（沿用 persistAnalysisToAsset 守护）', async () => {
    const { deps, sqls } = mkDeps('{}');
    deps.db.query.mockImplementation(async (sql: string, params: any[] = []) => {
      sqls.push({ sql, params });
      if (/metadata->>'analysis'/.test(sql)) return { rows: [{ analysis_raw: JSON.stringify({ summary: {}, manualOverride: true }) }] };
      return { rows: [] };
    });
    const r = await runStage5(deps, { meetingId: M, runId: 'r', title: '周会', stage0, resolved: { skeleton } as any, stage3: null, roster: null });
    expect(r.stats.analysis).toBe('skipped-manual');
    expect(sqls.some((x) => /UPDATE assets/.test(x.sql))).toBe(false);
  });

  it('产出 run 已被取消时不写回 analysis（远端 worker 跑完被取消的任务不覆盖）', async () => {
    const { deps, sqls } = mkDeps('{}');
    const runId = '1fb31a0a-0000-4000-8000-000000000001';
    deps.db.query.mockImplementation(async (sql: string, params: any[] = []) => {
      sqls.push({ sql, params });
      if (/FROM mn_runs/.test(sql)) return { rows: [{ state: 'cancelled' }] };
      return { rows: [] };
    });
    const r = await runStage5(deps, { meetingId: M, runId, title: '周会', stage0, resolved: { skeleton } as any, stage3: null, roster: null });
    expect(r.stats.analysis).toBe('cancelled');
    expect(sqls.some((x) => /UPDATE assets/.test(x.sql))).toBe(false);
  });
});
