/**
 * ADR-005 G1.3 · Stage 1 骨架抽取（LLM 一律 mock）
 *
 * - prompt：只抽事实节点 + L1 关系；每条带 anchorTurns；人物/主体字段为 {name, refId}；
 *   不设数量下限、不含跨会议字段
 * - 解析：zod 逐条校验，坏条目丢弃并记 issue，不让整段失败
 * - 长会议：按段抽取，代码按 anchorTurns + 相似度合并去重，关系重映射到全局 id
 */
import { describe, it, expect, vi } from 'vitest';
import {
  SKELETON_PROMPT_VERSION,
  buildSkeletonSystemPrompt,
  buildSkeletonUserPrompt,
} from '../../../src/modules/meeting-notes/runs/staged/prompts/skeleton.js';
import { parseSkeleton, mergeSkeletons, runStage1 } from '../../../src/modules/meeting-notes/runs/staged/stage1.js';
import { buildStage0 } from '../../../src/modules/meeting-notes/runs/staged/stage0.js';

const refs = { people: { 'P:01': 'u-z', 'P:02': 'u-l' }, entities: { 'E:01': 'e-bk' } };

describe('skeleton prompt', () => {
  const s0 = buildStage0({
    content: '张三：华东试点要不要加预算？\n李四：贝壳那边签了，我下周五前给方案。',
    people: [{ id: 'u-z', canonicalName: '张三', aliases: [] }, { id: 'u-l', canonicalName: '李四', aliases: ['老李'] }],
    entities: [{ id: 'e-bk', name: '贝壳', type: 'company' }],
    matchSpeaker: (l) => ({ personId: l === '张三' ? 'u-z' : 'u-l', tier: 'exact' }),
  });

  it('版本号形如 stage1@vN', () => {
    expect(SKELETON_PROMPT_VERSION).toMatch(/^stage1@v\d+$/);
  });

  it('system prompt：要求 anchorTurns / refId / L1 关系，不含数量下限与跨会议字段', () => {
    const sys = buildSkeletonSystemPrompt();
    for (const k of ['anchorTurns', 'refId', 'localId', 'underpins', 'implements', 'blocks', 'about']) expect(sys).toContain(k);
    expect(sys).not.toMatch(/至少|不少于|≥\s*\d/);
    for (const k of ['timesRaised', 'reuseCount', 'linkedMeetings', 'supersededBy', 'trend']) expect(sys).not.toContain(k);
  });

  it('user prompt：注入说话人映射、P:/E: 注册表与分段正文', () => {
    const u = buildSkeletonUserPrompt({ title: '周会', stage0: s0, segmentIndex: 0 });
    expect(u).toContain('P:01 张三');
    expect(u).toContain('P:02 李四（别名：老李）');
    expect(u).toContain('E:01 贝壳');
    expect(u).toMatch(/p1 = 张三 \(P:01\)/);
    expect(u).toContain('[#t2 p2] 贝壳那边签了，我下周五前给方案。');
    expect(u).toContain('第 1/1 段');
  });
});

describe('parseSkeleton', () => {
  const valid = {
    decisions: [{ localId: 'D1', title: '华东试点加预算', anchorTurns: ['t1', 2], proposer: { name: '张三', refId: 'P:01' } }],
    commitments: [{ localId: 'C1', text: '下周五前给方案', owner: { name: '李四', refId: 'P:02' }, due: '2026-05-08', anchorTurns: [2] }],
    assumptions: [],
    openQuestions: [{ localId: 'Q1', text: '预算加多少', anchorTurns: [1] }],
    risks: [{ localId: 'R1', text: '贝壳合同条款强势', severity: 'urgent', anchorTurns: [2], about: [{ name: '贝壳', refId: 'E:01' }] }],
    claims: [],
    relations: [
      { src: 'C1', dst: 'D1', rel: 'implements', anchorTurns: [2] },
      { src: 'R1', dst: 'E:01', rel: 'about', anchorTurns: [2] },
      { src: 'R1', dst: 'D1', rel: 'supersedes', anchorTurns: [2] }, // L2 关系，Stage 1 不允许
    ],
  };

  it('合法输出：anchorTurns 规整为整数、非法枚举回退、L2 关系被丢弃并记 issue', () => {
    const r = parseSkeleton('```json\n' + JSON.stringify(valid) + '\n```', refs);
    expect(r.ok).toBe(true);
    expect(r.skeleton.decisions[0].anchorTurns).toEqual([1, 2]);
    expect(r.skeleton.risks[0].severity).toBe('med');
    expect(r.skeleton.commitments[0].owner).toEqual({ name: '李四', refId: 'P:02' });
    expect(r.skeleton.relations.map((x) => x.rel)).toEqual(['implements', 'about']);
    expect(r.issues.some((i) => /supersedes/.test(i))).toBe(true);
  });

  it('缺 anchorTurns 的条目被丢弃；不存在的 refId 置空但保留名字', () => {
    const r = parseSkeleton(JSON.stringify({
      decisions: [{ localId: 'D1', title: '无证据决策' }, { localId: 'D2', title: '有证据', anchorTurns: [3] }],
      commitments: [{ localId: 'C1', text: 'x', owner: { name: '王五', refId: 'P:99' }, anchorTurns: [1] }],
    }), refs);
    expect(r.skeleton.decisions.map((d) => d.localId)).toEqual(['D2']);
    expect(r.skeleton.commitments[0].owner).toEqual({ name: '王五', refId: null });
    expect(r.issues.length).toBeGreaterThanOrEqual(2);
  });

  it('不是 JSON：ok=false，骨架为空', () => {
    const r = parseSkeleton('抱歉我无法完成', refs);
    expect(r.ok).toBe(false);
    expect(r.skeleton.decisions).toEqual([]);
  });
});

describe('mergeSkeletons', () => {
  it('跨段重复节点按 anchor + 相似度合并，关系重映射到全局 id，悬空关系丢弃', () => {
    const seg1 = parseSkeleton(JSON.stringify({
      decisions: [{ localId: 'D1', title: '先做华东两家门店试点', anchorTurns: [10, 11] }],
      commitments: [{ localId: 'C1', text: '周五前出试点方案', owner: { name: '李四', refId: 'P:02' }, anchorTurns: [11] }],
      relations: [{ src: 'C1', dst: 'D1', rel: 'implements', anchorTurns: [11] }],
    }), refs).skeleton;
    const seg2 = parseSkeleton(JSON.stringify({
      decisions: [
        { localId: 'D1', title: '先做华东 2 家门店试点', anchorTurns: [11, 12] }, // 重叠区重复
        { localId: 'D2', title: '暂停海外招聘', anchorTurns: [40] },
      ],
      relations: [
        { src: 'Q9', dst: 'D2', rel: 'blocks', anchorTurns: [40] }, // Q9 不存在
      ],
    }), refs).skeleton;
    const m = mergeSkeletons([seg1, seg2]);
    expect(m.decisions.map((d) => [d.localId, d.anchorTurns])).toEqual([['D01', [10, 11, 12]], ['D02', [40]]]);
    expect(m.commitments.map((c) => c.localId)).toEqual(['C01']);
    expect(m.relations).toEqual([expect.objectContaining({ src: 'C01', dst: 'D01', rel: 'implements' })]);
    expect(m.droppedRelations).toBe(1);
  });
});

describe('runStage1（mock LLM）', () => {
  function longStage0() {
    const lines: string[] = [];
    for (let i = 0; i < 120; i++) lines.push(`${i % 2 ? '李四' : '张三'}：第${i}段${'内容'.repeat(150)}`);
    return buildStage0({ content: lines.join('\n'), maxSegmentChars: 12000 });
  }

  const TITLES = ['华东试点加预算', '暂停海外招聘', '引入加盟模式', '下调年度目标', '更换供应商', '启动品牌升级', '扩充销售团队', '关闭亏损门店', '上线会员体系', '调整定价策略'];

  it('每段一次调用；解析失败重试 1 次；仍失败的段记 error，其它段照常合并', async () => {
    const s0 = longStage0();
    expect(s0.segments.length).toBeGreaterThanOrEqual(3);
    let call = 0;
    const completeWithSystem = vi.fn(async (_sys: string, user: string, _options?: { responseFormat?: string }) => {
      call += 1;
      if (user.includes('第 2/')) return call % 2 === 0 ? 'not json' : JSON.stringify({ decisions: [{ localId: 'D1', title: '第二段决策', anchorTurns: [s0.segments[1].fromTurn] }] });
      if (user.includes('第 3/')) return 'still not json';
      const firstTurn = Number(/\[#t(\d+)/.exec(user)![1]);
      return JSON.stringify({ decisions: [{ localId: 'D1', title: TITLES[call % TITLES.length], anchorTurns: [firstTurn + 3] }] });
    });
    const deps: any = { llm: { completeWithSystem } };
    const r = await runStage1(deps, { title: '长会', stage0: s0, concurrency: 1, thinRetry: false });
    const segs = s0.segments.length;
    expect(r.stats.segments).toBe(segs);
    expect(r.stats.failedSegments).toBe(1); // 第 3 段两次都失败
    expect(r.stats.callFailedSegments).toBe(0); // 输出格式坏，不是调用失败
    expect(r.stats.calls).toBe(segs + 2); // 第 2、3 段各重试一次
    expect(r.skeleton.decisions.length).toBeGreaterThanOrEqual(segs - 1);
    expect(r.promptVersion).toBe(SKELETON_PROMPT_VERSION);
    const opts = completeWithSystem.mock.calls[0][2];
    expect(opts?.responseFormat).toBe('json');
  });

  it('LLM 抛错也只重试一次', async () => {
    const s0 = buildStage0({ content: '张三：只有一段。' });
    const completeWithSystem = vi.fn(async () => { throw new Error('429'); });
    const r = await runStage1({ llm: { completeWithSystem } } as any, { title: 't', stage0: s0, rateLimitDelayMs: 0 });
    expect(completeWithSystem).toHaveBeenCalledTimes(2);
    expect(r.stats.failedSegments).toBe(1);
    expect(r.stats.callFailedSegments).toBe(1);
    expect(r.errors[0]).toMatch(/429/);
  });
});

it('preserves the relation for each numbered delivery and still merges a repeated extraction', () => {
  const a = '山鹭工坊负责交付第1批展板',
    b = '山鹭工坊负责交付第10批展板';
  const stage = buildStage0({ content: a + '。' + b + '。' });
  const part = parseSkeleton(
    JSON.stringify({
      commitments: [a, b].map((text, i) => ({
        localId: 'C' + (i + 1),
        text,
        quote: text,
        anchorTurns: [1],
        owner: { name: '山鹭工坊' },
      })),
      decisions: [{ localId: 'D1', title: '制作展板', anchorTurns: [1] }],
      relations: [{ src: 'C2', dst: 'D1', rel: 'implements', anchorTurns: [1] }],
    }),
    refs,
  ).skeleton;
  const merged = mergeSkeletons([part, part], stage);
  expect(merged.commitments.map((c) => c.text)).toEqual([a, b]);
  expect(merged.relations.map((r) => r.src)).toEqual(['C02']);
  expect(mergeSkeletons([part], buildStage0({ content: a })).commitments).toHaveLength(1);
});
