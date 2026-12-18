/**
 * ADR-005 G4.1 · Stage 3 解读层（people / knowledge / tension / meta 四路并行，可合并为 2 路）
 * LLM 全部 mock。
 */
import { describe, it, expect, vi } from 'vitest';
import { buildStage0 } from '../../../src/modules/meeting-notes/runs/staged/stage0.js';
import { resolveIdentities } from '../../../src/modules/meeting-notes/runs/staged/stage15.js';
import { emptySkeleton, type MergedSkeleton } from '../../../src/modules/meeting-notes/runs/staged/stage1.js';
import {
  planStage3Groups,
  stage3BranchesFromEnv,
  stage3WarmupFromEnv,
  stage3WarmupDelayFromEnv,
  buildStage3SharedPrefix,
  buildStage3BranchTask,
  renderTranscriptForStage3,
  STAGE3_PROMPT_VERSION,
} from '../../../src/modules/meeting-notes/runs/staged/prompts/interpret.js';
import {
  parseStage3Output,
  buildStage3Relations,
  runStage3,
  persistStage3,
  stableNodeId,
  validateBeliefEvidence,
  validateSideQuotes,
} from '../../../src/modules/meeting-notes/runs/staged/stage3.js';

const M = '11111111-1111-1111-1111-111111111111';
const D_ID = 'dddddddd-0000-0000-0000-000000000001';
const A_ID = 'aaaaaaaa-0000-0000-0000-000000000001';
const C_ID = 'cccccccc-0000-0000-0000-000000000001';

const TRANSCRIPT = [
  '张三：我们决定下季度先在华东做试点。',
  '李四：我不同意，华东的渠道还没准备好，风险太大。',
  '张三：参考上次贝壳的经验，先小范围试点再放量，这是渐进验证。',
  '王五：我觉得大家可能只看到了成功案例，存在幸存者偏差。',
  '张三：另一个方案是直接全国铺开，但成本太高，否掉。',
  '李四：好吧，那就先华东，但我保留意见。',
].join('\n');

function makeStage0() {
  return buildStage0({
    content: TRANSCRIPT,
    people: [
      { id: 'u-z', canonicalName: '张三', aliases: [] },
      { id: 'u-l', canonicalName: '李四', aliases: [] },
    ] as any,
    attendeeIds: ['u-z', 'u-l'],
    matchSpeaker: (label: string) => ({ personId: label === '张三' ? 'u-z' : label === '李四' ? 'u-l' : null, tier: label === '王五' ? 'none' : 'exact' }),
    entities: [{ id: 'e-bk', name: '贝壳', aliases: [], type: 'company' }],
  });
}

function makeSkeleton(): MergedSkeleton {
  return {
    ...emptySkeleton(),
    decisions: [{ localId: 'D01', title: '下季度先在华东试点', anchorTurns: [1, 6], quote: '先在华东做试点', proposer: { name: '张三', refId: 'P:01' }, confidence: 0.8, rationale: null }],
    commitments: [{ localId: 'C01', text: '张三推进华东试点', owner: { name: '张三', refId: 'P:01' }, anchorTurns: [1], quote: null, due: null }],
    assumptions: [{ localId: 'A01', text: '小范围试点能验证模式', evidenceGrade: 'C', anchorTurns: [3], quote: null }],
    droppedRelations: 0,
  } as any;
}

function ctx() {
  const stage0 = makeStage0();
  const resolved = resolveIdentities(makeSkeleton(), { stage0 });
  const persistedIds = {
    D01: { type: 'mn.decision', id: D_ID },
    C01: { type: 'mn.commitment', id: C_ID },
    A01: { type: 'mn.assumption', id: A_ID },
  };
  return { stage0, resolved, persistedIds };
}

const KNOWLEDGE = {
  judgments: [{ localId: 'J1', text: '新市场先小范围试点再放量', domain: '市场拓展', generality: 0.8, anchorTurns: [3], quote: '先小范围试点再放量', abstractedFrom: ['D01'] }],
  mentalModels: [{ localId: 'M1', name: '渐进验证', invokedBy: { name: '张三', refId: 'P:01' }, correctly: true, outcome: '先试点', anchorTurns: [3], quote: '这是渐进验证', supports: ['D01', 'J1', 'X99'] }],
  biases: [
    { localId: 'B1', type: '幸存者偏差', by: { name: '王五', refId: null }, severity: 'med', mitigated: false, anchorTurns: [4], quote: '存在幸存者偏差', affects: ['A01', 'C01'] },
    { localId: 'B2', type: '编造的偏误', by: null, severity: 'low', mitigated: false, anchorTurns: [99], quote: '不存在', affects: ['D01'] },
  ],
  counterfactuals: [{ localId: 'F1', path: '直接全国铺开', rejectedBy: { name: '张三', refId: 'P:01' }, trackingNote: '看华东试点 ROI', validityCheckAt: '2027-03-31', anchorTurns: [5], quote: '直接全国铺开', rejectedAt: ['D01'] }],
  facts: [{ subject: { name: '贝壳', refId: 'E:01' }, predicate: '提供经验', object: '小范围试点', anchorTurns: [3], quote: '贝壳的经验', confidence: 0.7 }],
};
const TENSION = {
  tensions: [{ localId: 'T1', topic: '华东试点时机', between: [{ name: '张三', refId: 'P:01' }, { name: '李四', refId: 'P:02' }], intensity: 0.6, summary: '渠道准备度分歧', positionRelation: 'opposed', conflict: '现在做试点还是等渠道就绪', quotes: [{ side: { name:'张三',refId:'P:01' }, turn:1, quote:'先在华东做试点', stance:'先在华东做试点' }, { side: { name:'李四',refId:'P:02' }, turn:2, quote:'华东的渠道还没准备好', stance:'华东的渠道还没准备好' }], anchorTurns: [2, 6], quote: '我不同意', contests: ['D01'] }],
  consensus: [{ kind: 'divergence', text: '试点时机', supportedBy: [], sides: [{ stance: '先试点', reason: '风险可控', by: [{ name: '张三', refId: 'P:01' }] }, { stance: '暂缓', reason: '渠道未就绪', by: [{ name: '李四', refId: 'P:02' }] }], anchorTurns: [2] }],
  crossView: [],
  focusMap: [{ person: { name: '李四', refId: 'P:02' }, themes: ['渠道'], returnsTo: 2 }],
};
const PEOPLE = {
  people: [
    { person: { name: '张三', refId: 'P:01' }, role: '拍板人', roleConfidence: 0.8, speechQuality: 0.7, entropyPct: 60, followedUp: 1, sampleQuotes: [{ turn: 1, quote: '先在华东做试点' }], silence: [] },
    { person: { name: '王五', refId: null }, role: '质疑者', roleConfidence: 0.6, speechQuality: 0.5, entropyPct: 20, followedUp: 0, sampleQuotes: [], silence: [] },
  ],
  newCognition: [{ person: { name: '李四', refId: 'P:02' }, before: '华东的渠道还没准备好', after: '那就先华东', trigger: '先小范围试点再放量', evidence: {before:{turn:2,quote:'华东的渠道还没准备好'},trigger:{turn:3,quote:'先小范围试点再放量'},after:{turn:6,quote:'那就先华东'}}, anchorTurns: [6], quote: '那就先华东' }],
};
const META = {
  decisionQuality: { overall: 0.7, clarity: 0.8, actionable: 0.7, traceable: 0.6, falsifiable: 0.5, aligned: 0.6, notes: ['缺少量化目标'] },
  necessity: { verdict: 'needed', suggestedDurationMin: 30, reasons: ['存在分歧'] },
  emotionCurve: [{ turn: 2, valence: -0.4, intensity: 0.6, label: '反对' }, { turn: 200, valence: 0, intensity: 0, label: '越界' }],
};

describe('Stage 3 · 分路规划与 prompt', () => {
  it('默认 4 路；MN_STAGED_STAGE3_BRANCHES=2 合并为 people+meta / knowledge+tension', () => {
    expect(planStage3Groups(4)).toEqual([['people'], ['knowledge'], ['tension'], ['meta']]);
    expect(planStage3Groups(2)).toEqual([['people', 'meta'], ['knowledge', 'tension']]);
    expect(stage3BranchesFromEnv({} as any)).toBe(4);
    expect(stage3BranchesFromEnv({ MN_STAGED_STAGE3_BRANCHES: '2' } as any)).toBe(2);
    expect(stage3BranchesFromEnv({ MN_STAGED_STAGE3_BRANCHES: '3' } as any)).toBe(4);
  });

  it('共享前缀含转写 + 骨架编号；人设和装饰器只进本路任务', () => {
    const { stage0, resolved } = ctx();
    const tr = renderTranscriptForStage3(stage0, new Set([1]), 100000);
    expect(tr.truncated).toBe(false);
    const prefix = buildStage3SharedPrefix({ title: '周会', stage0, skeleton: resolved.skeleton, transcript: tr.text });
    expect(prefix).toMatch(/D01 \[决策\] 下季度先在华东试点/);
    expect(prefix).toMatch(/\[#t2 p2\] 李四|\[#t2 p\d\]/);
    const task = buildStage3BranchTask({
      branches: ['knowledge'],
      personaByAxis: { knowledge: '【专家】芒格', people: '【专家】德鲁克' },
      decorators: ['failure_check', 'unknown_dec'],
    });
    expect(task).toMatch(/芒格/);
    expect(task).not.toMatch(/德鲁克/);
    expect(task).toMatch(/failure_check — /);
    expect(task).toMatch(/unknown_dec/);
    expect(task).toMatch(/"judgments"/);
    expect(task).not.toMatch(/"tensions"/);
    expect(prefix).not.toMatch(/芒格/);
  });

  it('转写超长时保留 anchor 附近全文，其余截断', () => {
    const { stage0 } = ctx();
    const tr = renderTranscriptForStage3(stage0, new Set([4]), 120);
    expect(tr.truncated).toBe(true);
    expect(tr.text).toMatch(/幸存者偏差/);
    expect(tr.chars).toBeLessThanOrEqual(120);
  });
});

describe('Stage 3 · 解析与校验', () => {
  it('逐侧核对真实说话人、引文与轮次，分别保存直接发言和转述', () => {
    const transcript = ['甲方：我主张本月交付。', '乙方：下月才完成测试。', '甲方：乙方表示测试需要两周。'].join('\n');
    const stage0=buildStage0({content:transcript});
    const raw={tensions:[{topic:'交付时间',between:['甲方','乙方'],anchorTurns:[1,2,3],quotes:[
      {side:'乙方',turn:2,quote:'下月才完成测试'},{side:'甲方',turn:2,quote:'下月才完成测试'},
      {side:'甲方',turn:1,quote:'我主张本月交付'},{side:'乙方',turn:3,reported:true,quote:'测试需要两周'},
      {side:'甲方',turn:1,quote:'这句话没有出现'},
    ]}]};
    const r=parseStage3Output(JSON.stringify(raw),['tension'],{stage0,skeletonIds:{}});
    expect(r.output.tensions[0].quotes.map(q=>[q.side.name,q.turn,q.reported])).toEqual([['乙方',2,false],['甲方',1,false],['乙方',3,true]]);
  });
  it('同一旧段落内按原文发言核对引文和判断变化', () => {
    const content = ['Get达人', '📑 智能总结', '说话人2认为需要外部审批。', '原文', [
      '🟢 说话人1 [00:00:01] 原先需要人工复核。双方均同意记录。',
      '🟣 说话人2 [00:00:09] 新规则允许凭单核验。双方均同意记录。',
      '🟢 说话人1 [00:00:24] 现在可以采用凭单核验。'
    ].join('\n')].join('\n\n');
    const source = buildStage0({content});
    const turn = source.turns.find(t => t.text.includes('新规则允许'))!;
    expect(turn.speaker).toBeNull();
    const cite = (quote: string) => ({turn: turn.n, quote});
    const proof = {before: cite('原先需要人工复核'), trigger: cite('新规则允许凭单核验'), after: cite('现在可以采用凭单核验')};
    const who = {name: '说话人1', refId: null};
    expect(validateBeliefEvidence(proof, who, source)?.trigger.turn).toBe(turn.n);
    expect(validateBeliefEvidence(proof, {...who, name: '说话人2'}, source)).toBeUndefined();
    const summary = source.turns.find(t => t.text.includes('需要外部审批'))!;
    expect(validateBeliefEvidence({...proof, trigger: {turn: summary.n, quote: '需要外部审批'}}, who, source)).toBeUndefined();
    const quote = {...cite('双方均同意记录'), side: who};
    expect(validateSideQuotes([quote], [turn.n], source, {checked: 0, matched: 0})).toEqual([]);
  });
  it('超长混合段切成多个 turn 后仍能辨认末段的真实说话人', () => {
    const rows = ['🟢 说话人1 [00:00:01] ' + '🟩讨论。'.repeat(160), '🟣 说话人2 [00:00:31] 我来核对最终价格。'];
    const source = buildStage0({content: ['Get达人', '📑 智能总结', '原文', rows.join('\n')].join('\n\n'), maxSegmentChars: 1000});
    const turn = source.turns.find(t => t.text.includes('我来核对最终价格'))!;
    expect(turn.speaker).toBeNull();
    const quote = {quote: '我来核对最终价格', turn: turn.n};
    const result = validateSideQuotes(['说话人1','说话人2'].map(side => ({...quote, side})), [turn.n], source, {checked: 0, matched: 0});
    expect(result.map(q => q.side.name)).toEqual(['说话人2']);
  });
  it('缺原判断、触发依据或人物时记录缺项', () => {
    const { stage0,persistedIds }=ctx();
    const base={...PEOPLE.newCognition[0],before:'',trigger:''};
    const r=parseStage3Output(JSON.stringify({newCognition:[base]}),['people'],{stage0,skeletonIds:persistedIds});
    expect(r.output.newCognition).toEqual([]);
    expect(r.issues.some(s=>s.includes('信念变化'))).toBe(true);
  });
  it('越界 anchor 的条目丢弃；引文不符置空；只解析本路字段', () => {
    const { stage0, persistedIds } = ctx();
    const r = parseStage3Output(JSON.stringify({ ...KNOWLEDGE, tensions: TENSION.tensions }), ['knowledge'], { stage0, skeletonIds: persistedIds });
    expect(r.ok).toBe(true);
    expect(r.output.biases.map((b) => b.localId)).toEqual(['B1']);
    expect(r.output.tensions).toEqual([]); // 不是本路字段
    expect(r.output.judgments[0].quote).toBe('先小范围试点再放量');
    expect(r.issues.some((x) => /B2/.test(x))).toBe(true);
    const bad = parseStage3Output('not json', ['knowledge'], { stage0, skeletonIds: persistedIds });
    expect(bad.ok).toBe(false);
  });

  it('meta：emotionCurve 越界 turn 丢弃，分数夹到 0–1', () => {
    const { stage0, persistedIds } = ctx();
    const r = parseStage3Output(JSON.stringify({ ...META, decisionQuality: { ...META.decisionQuality, overall: 3 } }), ['meta'], { stage0, skeletonIds: persistedIds });
    expect(r.output.emotionCurve).toHaveLength(1);
    expect(r.output.decisionQuality?.overall).toBe(1);
    expect(r.output.necessity?.verdict).toBe('needed');
  });

  it('关系：abstracted_from / supports / affects / contested_by / rejected_at 挂到骨架 ID，类型不符或未知编号丢弃', () => {
    const { stage0, persistedIds } = ctx();
    const k = parseStage3Output(JSON.stringify(KNOWLEDGE), ['knowledge'], { stage0, skeletonIds: persistedIds });
    const t = parseStage3Output(JSON.stringify(TENSION), ['tension'], { stage0, skeletonIds: persistedIds });
    const merged = { ...k.output, tensions: t.output.tensions };
    const rels = buildStage3Relations(merged, persistedIds);
    const sig = rels.relations.map((r) => `${r.src}-${r.rel}-${r.dst}`).sort();
    expect(sig).toEqual([
      'B1-affects-A01',
      'D01-contested_by-T1',
      'F1-rejected_at-D01',
      'J1-abstracted_from-D01',
      'M1-supports-D01',
      'M1-supports-J1',
    ].sort());
    // B1 → C01（承诺不是 affects 的合法终点）、M1 → X99（未知）丢弃
    expect(rels.dropped).toBe(2);
  });
});

function fakeLLM(fail: string[] = []) {
  return vi.fn(async (_system: string, user: string, _opts?: unknown) => {
    const task = user.split('## 本路任务：')[1] ?? '';
    const out: Record<string, unknown> = {};
    if (/people/.test(task)) { if (fail.includes('people')) throw new Error('people down'); Object.assign(out, PEOPLE); }
    if (/knowledge/.test(task)) { if (fail.includes('knowledge')) throw new Error('knowledge down'); Object.assign(out, KNOWLEDGE); }
    if (/tension/.test(task)) Object.assign(out, TENSION);
    if (/meta/.test(task)) Object.assign(out, META);
    return JSON.stringify(out);
  });
}

function fakeDb() {
  const sqls: Array<{ sql: string; params: any[] }> = [];
  const query = vi.fn(async (sql: string, params: any[] = []) => {
    sqls.push({ sql, params });
    if (/INSERT INTO mn_tensions/.test(sql)) return { rows: [{ id: params[0] }], rowCount: 1 };
    if (/INSERT INTO mn_consensus_items/.test(sql)) return { rows: [{ id: 'ci-1' }], rowCount: 1 };
    if (/INSERT INTO mn_relations/.test(sql)) return { rows: [{ id: 'rel' }], rowCount: 1 };
    return { rows: [], rowCount: 0 };
  });
  return { sqls, query };
}

it('张力轴保留未绑定人物的会内标签和顺序', async () => {
  const {stage0,persistedIds} = ctx();
  const {query,sqls} = fakeDb();
  const {output} = parseStage3Output(JSON.stringify(TENSION), ['tension'], {stage0,skeletonIds:persistedIds});
  output.tensions[0].between = [{ name:'张三', refId:'P:01' }, { name:'801-云厅', refId:null }];
  await persistStage3({db:{query}}, {meetingId:M, workspaceId:null, runId:'r1', out:output,
    okBranches:new Set(['tension']), relations:[], skeletonIds:persistedIds, stage0});
  const saved = sqls.find(r => r.sql.includes('INSERT INTO mn_tensions'))!;
  expect(saved.params[3]).toEqual([stage0.refMap.people['P:01']]);
  expect(JSON.parse(saved.params[8]).parties).toEqual([
    { name:'张三', personId:stage0.refMap.people['P:01'] }, { name:'801-云厅', personId:null },
  ]);
});

describe('Stage 3 · runStage3', () => {
  it('同一会议的单侧张力与信念缺证只补查一次，合并通过原文校验的部分', async () => {
    const { stage0, resolved, persistedIds } = ctx(), db = fakeDb();
    const initial = fakeLLM(), completeWithSystem = vi.fn(async (system: string, user: string) => {
      if (user.includes('复核缺项一次')) return JSON.stringify({ ...TENSION, ...PEOPLE });
      const out = JSON.parse(await initial(system, user));
      if (out.tensions?.length) out.tensions[0].quotes = out.tensions[0].quotes.slice(0, 1);
      if (out.newCognition?.length) delete out.newCognition[0].evidence;
      return JSON.stringify(out);
    });
    const result = await runStage3({ db, llm: { completeWithSystem } } as any, {
      meetingId: M, workspaceId: 'ws-1', runId: 'review', title: '测试', stage0, resolved, persistedIds, persist: false,
    });
    expect(completeWithSystem.mock.calls.filter(([,u]) => u.includes('复核缺项一次'))).toHaveLength(1);
    expect(result.stats.evidenceRepair).toEqual({ attempted: true, accepted: 2, failed: false });
    expect(result.output.tensions).toHaveLength(1);
    expect(result.output.tensions[0].quotes).toHaveLength(2);
    expect(result.output.newCognition[0].evidence?.after.turn).toBe(6);
    expect(result.output.judgments).toHaveLength(1);
  });

  it('4 路并行：system 相同、共享前缀相同；产出落库（source=staged）并写带实际提示版本的 L1 边', async () => {
    const { stage0, resolved, persistedIds } = ctx();
    const { sqls, query } = fakeDb();
    const llm = fakeLLM();
    const out = await runStage3({ db: { query }, llm: { completeWithSystem: llm } } as any, {
      meetingId: M, workspaceId: 'ws-1', runId: 'run-1', title: '周会', stage0, resolved, persistedIds,
      branches: 4, personaByAxis: { knowledge: '【专家】芒格' }, decorators: ['failure_check'],
    });
    expect(llm).toHaveBeenCalledTimes(4);
    const systems = new Set(llm.mock.calls.map((c) => c[0]));
    expect(systems.size).toBe(1);
    const prefixes = new Set(llm.mock.calls.map((c) => String(c[1]).split('## 本路任务：')[0]));
    expect(prefixes.size).toBe(1);
    expect(out.promptVersion).toBe(STAGE3_PROMPT_VERSION);
    expect(out.stats).toMatchObject({ groups: 4, calls: 4, failedGroups: 0, relations: 6 });
    expect(out.errors).toEqual([]);

    const ins = (re: RegExp) => sqls.filter((x) => re.test(x.sql));
    expect(ins(/INSERT INTO mn_judgments/)).toHaveLength(1);
    expect(ins(/INSERT INTO mn_judgments/)[0].params).toContain('staged');
    expect(ins(/INSERT INTO mn_counterfactuals/)).toHaveLength(1);
    expect(ins(/INSERT INTO mn_cognitive_biases/)).toHaveLength(1);
    expect(ins(/INSERT INTO mn_mental_model_invocations/)).toHaveLength(1);
    expect(ins(/INSERT INTO mn_tensions/)).toHaveLength(1);
    expect(ins(/INSERT INTO mn_consensus_items/)).toHaveLength(1);
    expect(ins(/INSERT INTO mn_consensus_sides/)).toHaveLength(2);
    expect(ins(/INSERT INTO mn_focus_map/)).toHaveLength(1);
    expect(ins(/INSERT INTO content_facts/)).toHaveLength(1);
    // 人物表需要 person_id：王五未解析 → 跳过
    expect(ins(/INSERT INTO mn_speech_quality/)).toHaveLength(1);
    expect(ins(/INSERT INTO mn_role_trajectory_points/)).toHaveLength(1);
    // meta：每场一行，人工数据不覆盖
    const dq = ins(/INSERT INTO mn_decision_quality/)[0];
    expect(dq.sql).toMatch(/human_edit/);
    expect(ins(/INSERT INTO mn_meeting_necessity/)).toHaveLength(1);
    expect(ins(/INSERT INTO mn_affect_curve/)).toHaveLength(1);
    // 重跑前清理本场 staged 旧行（只清 staged）
    const del = ins(/DELETE FROM mn_cognitive_biases/)[0];
    expect(del.params).toContain('staged');

    const rel = ins(/INSERT INTO mn_relations/);
    expect(rel).toHaveLength(6);
    const contested = rel.find((x) => x.params.includes('contested_by'))!;
    expect(contested.params).toEqual(expect.arrayContaining(['mn.decision', D_ID, 'mn.tension', 'L1', STAGE3_PROMPT_VERSION]));
    const affects = rel.find((x) => x.params.includes('affects'))!;
    expect(affects.params).toEqual(expect.arrayContaining(['mn.bias', 'mn.assumption', A_ID]));
    // bias id 稳定：同一场同一文本 → 同一个 uuid
    const biasId = ins(/INSERT INTO mn_cognitive_biases/)[0].params[0];
    expect(biasId).toBe(stableNodeId(M, 'bias', '幸存者偏差', 4));
    expect(affects.params).toContain(biasId);
    expect(out.persisted?.items).toMatchObject({ judgments: 1, biases: 1, tensions: 1, speechQuality: 1, skippedNoPerson: 1 });
  });

  it('合并为 2 路：2 次调用，产出不变', async () => {
    const { stage0, resolved, persistedIds } = ctx();
    const { query } = fakeDb();
    const llm = fakeLLM();
    const out = await runStage3({ db: { query }, llm: { completeWithSystem: llm } } as any, {
      meetingId: M, workspaceId: 'ws-1', runId: 'run-1', title: '周会', stage0, resolved, persistedIds, branches: 2,
    });
    expect(llm).toHaveBeenCalledTimes(2);
    expect(out.stats).toMatchObject({ groups: 2, calls: 2, relations: 6 });
    expect(out.output.judgments).toHaveLength(1);
    expect(out.output.emotionCurve).toHaveLength(1);
  });

  it('某一路失败（重试 1 次仍失败）：其它路照常落库，错误记录；失败路不清理旧行', async () => {
    const { stage0, resolved, persistedIds } = ctx();
    const { sqls, query } = fakeDb();
    const llm = fakeLLM(['knowledge']);
    const out = await runStage3({ db: { query }, llm: { completeWithSystem: llm } } as any, {
      meetingId: M, workspaceId: 'ws-1', runId: 'run-1', title: '周会', stage0, resolved, persistedIds, branches: 4,
    });
    expect(llm).toHaveBeenCalledTimes(5);
    expect(out.stats.failedGroups).toBe(1);
    expect(out.errors[0]).toMatch(/knowledge/);
    expect(sqls.some((x) => /INSERT INTO mn_tensions/.test(x.sql))).toBe(true);
    expect(sqls.some((x) => /DELETE FROM mn_cognitive_biases/.test(x.sql))).toBe(false);
    expect(sqls.some((x) => /INSERT INTO mn_judgments/.test(x.sql))).toBe(false);
    // 只剩 contested_by；知识路失败时不替换 stage3 旧边（避免误撤回）
    expect(out.stats.relations).toBe(1);
    expect(out.persisted?.relations?.skipped).toBe(true);
  });
});

describe('Stage 3 · 预热后并行（前缀缓存）', () => {
  it('MN_STAGED_STAGE3_WARMUP：只认 1，默认关闭', () => {
    expect(stage3WarmupFromEnv({} as any)).toBe(false);
    expect(stage3WarmupFromEnv({ MN_STAGED_STAGE3_WARMUP: '0' } as any)).toBe(false);
    expect(stage3WarmupFromEnv({ MN_STAGED_STAGE3_WARMUP: '1' } as any)).toBe(true);
  });

  it('warmup=true：第 1 路完成后其余路才并行发出；每次调用带 cachePrefix（= user 的共享前缀）', async () => {
    const { stage0, resolved, persistedIds } = ctx();
    const { query } = fakeDb();
    const inner = fakeLLM();
    const events: string[] = [];
    let n = 0;
    const llm = vi.fn(async (system: string, user: string, opts?: any) => {
      const i = n++;
      events.push(`start${i}`);
      await new Promise((r) => setTimeout(r, 5));
      events.push(`end${i}`);
      return inner(system, user, opts);
    });
    const out = await runStage3({ db: { query }, llm: { completeWithSystem: llm } } as any, {
      meetingId: M, workspaceId: 'ws-1', runId: 'run-1', title: '周会', stage0, resolved, persistedIds,
      branches: 4, warmup: true,
    });
    expect(llm).toHaveBeenCalledTimes(4);
    expect(events.slice(0, 3)).toEqual(['start0', 'end0', 'start1']);
    // 其余 3 路是并行的：都在任何一路结束前发出
    expect(events.slice(2, 5)).toEqual(['start1', 'start2', 'start3']);
    const prefixes = new Set(llm.mock.calls.map((c) => c[2]?.cachePrefix));
    expect(prefixes.size).toBe(1);
    const prefix = [...prefixes][0] as string;
    expect(prefix.length).toBeGreaterThan(100);
    for (const c of llm.mock.calls) expect(String(c[1]).startsWith(prefix)).toBe(true);
    expect(out.stats).toMatchObject({ groups: 4, calls: 4, failedGroups: 0, warmup: true });
  });

  it('预热路失败：其余路仍照常执行', async () => {
    const { stage0, resolved, persistedIds } = ctx();
    const { query } = fakeDb();
    const llm = fakeLLM(['people']);
    const out = await runStage3({ db: { query }, llm: { completeWithSystem: llm } } as any, {
      meetingId: M, workspaceId: 'ws-1', runId: 'run-1', title: '周会', stage0, resolved, persistedIds,
      branches: 4, warmup: true,
    });
    expect(llm).toHaveBeenCalledTimes(5);
    expect(out.stats.failedGroups).toBe(1);
    expect(out.stats.okBranches).toEqual(expect.arrayContaining(['knowledge', 'tension', 'meta']));
  });

  it('默认（不预热）：不带 cachePrefix，行为不变', async () => {
    const { stage0, resolved, persistedIds } = ctx();
    const { query } = fakeDb();
    const llm = fakeLLM();
    const out = await runStage3({ db: { query }, llm: { completeWithSystem: llm } } as any, {
      meetingId: M, workspaceId: 'ws-1', runId: 'run-1', title: '周会', stage0, resolved, persistedIds, branches: 4,
    });
    for (const c of llm.mock.calls) expect((c as any[])[2]?.cachePrefix).toBeUndefined();
    expect(out.stats.warmup).toBe(false);
  });
});

describe('Stage 3 · 预热后等待（智谱缓存异步生效）', () => {
  it('warmupDelayMs：第 1 路结束后至少等这么久才发其余路', async () => {
    const { stage0, resolved, persistedIds } = ctx();
    const { query } = fakeDb();
    const inner = fakeLLM();
    const t: number[] = [];
    const llm = vi.fn(async (s: string, u: string, o?: any) => { t.push(Date.now()); return inner(s, u, o); });
    const out = await runStage3({ db: { query }, llm: { completeWithSystem: llm } } as any, {
      meetingId: M, workspaceId: 'ws-1', runId: 'run-1', title: '周会', stage0, resolved, persistedIds,
      branches: 4, warmup: true, warmupDelayMs: 60,
    });
    expect(t[1] - t[0]).toBeGreaterThanOrEqual(55);
    expect(out.stats.failedGroups).toBe(0);
  });
  it('MN_STAGED_STAGE3_WARMUP_DELAY_MS 读取；默认 0', () => {
    expect(stage3WarmupDelayFromEnv({} as any)).toBe(0);
    expect(stage3WarmupDelayFromEnv({ MN_STAGED_STAGE3_WARMUP_DELAY_MS: '3000' } as any)).toBe(3000);
    expect(stage3WarmupDelayFromEnv({ MN_STAGED_STAGE3_WARMUP_DELAY_MS: 'x' } as any)).toBe(0);
  });
});
