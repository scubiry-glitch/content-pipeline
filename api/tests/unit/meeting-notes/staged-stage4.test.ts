/**
 * ADR-005 G1.5 · Stage 4 校验（纯代码；修复重试的 LLM 一律 mock）
 *
 * - 引文逐字匹配 anchorTurns 对应的原文（忽略空白/标点/全半角差异）
 * - anchorTurns 必须指向存在的 turn
 * - 引用完整性：关系端点必须是现存节点 / 注册表主体，方向符合关系目录；refId 必须在注册表
 * - 枚举与数值区间
 * - 不合格的 quote / anchorTurns 最多重试 1 次；仍不合格：quote 置空、节点丢弃（连带关系）
 * - qualityReport：引文命中率、关系填充率、丢弃数
 */
import { describe, it, expect, vi } from 'vitest';
import { buildStage0 } from '../../../src/modules/meeting-notes/runs/staged/stage0.js';
import { mergeSkeletons, parseSkeleton } from '../../../src/modules/meeting-notes/runs/staged/stage1.js';
import {
  STAGE4_VERSION,
  quoteMatches,
  validateSkeleton,
  runStage4,
} from '../../../src/modules/meeting-notes/runs/staged/stage4.js';

const s0 = buildStage0({
  content: [
    '张三：华东试点要不要加预算？我觉得门店坪效还能再提高。',
    '李四：贝壳那边已经签了，我下周五前给方案。',
    '张三：好，那就先加 200 万预算，前提是 Q3 客流不下滑。',
    '王五：风险是贝壳的合同条款太强势。',
  ].join('\n'),
  people: [{ id: 'u-z', canonicalName: '张三', aliases: [] }, { id: 'u-l', canonicalName: '李四', aliases: [] }],
  entities: [{ id: 'e-bk', name: '贝壳', type: 'company' }],
});
const refs = s0.refMap;

function sk(obj: Record<string, unknown>) {
  const p = parseSkeleton(JSON.stringify(obj), refs);
  return mergeSkeletons([p.skeleton]);
}

const good = () => sk({
  decisions: [{ localId: 'D1', title: '华东试点加 200 万预算', anchorTurns: [3], quote: '那就先加 200 万预算', proposer: { name: '张三', refId: 'P:01' }, confidence: 0.8 }],
  commitments: [{ localId: 'C1', text: '下周五前给方案', owner: { name: '李四', refId: 'P:02' }, anchorTurns: [2], quote: '我下周五前给方案' }],
  assumptions: [{ localId: 'A1', text: 'Q3 客流不下滑', evidenceGrade: 'C', anchorTurns: [3], quote: '前提是Q3客流不下滑' }],
  risks: [{ localId: 'R1', text: '贝壳合同条款强势', severity: 'high', anchorTurns: [4], quote: '贝壳的合同条款太强势', about: [{ name: '贝壳', refId: 'E:01' }] }],
  relations: [
    { src: 'C1', dst: 'D1', rel: 'implements', anchorTurns: [2] },
    { src: 'A1', dst: 'D1', rel: 'underpins', anchorTurns: [3], quote: '前提是 Q3 客流不下滑' },
    { src: 'R1', dst: 'E:01', rel: 'about', anchorTurns: [4] },
  ],
});

describe('quoteMatches', () => {
  const turns = ['那就先加 200 万预算，前提是 Q3 客流不下滑。', '下一句'];
  it('忽略空白、标点与全半角差异；可跨相邻 anchor turn', () => {
    expect(quoteMatches('先加200万预算,前提是Q３客流', turns)).toBe(true);
    expect(quoteMatches('“前提是 Q3 客流不下滑”', turns)).toBe(true);
    expect(quoteMatches('不下滑。下一句', turns)).toBe(true);
  });
  it('改写或拼接的引文不算命中；过短（<2 字）不算命中', () => {
    expect(quoteMatches('先追加两百万预算', turns)).toBe(false);
    expect(quoteMatches('先加……客流不下滑', turns)).toBe(false);
    expect(quoteMatches('，', turns)).toBe(false);
  });
});

describe('validateSkeleton', () => {
  it('全部合格：无 failure，报告命中率 1、关系填充率按参与关系的节点计算', () => {
    const v = validateSkeleton(good(), s0);
    expect(v.failures).toEqual([]);
    expect(v.report.version).toBe(STAGE4_VERSION);
    expect(v.report.quotes).toMatchObject({ checked: 5, matchedFirstPass: 5, hitRate: 1 });
    // D/C/A/R 四个节点都参与了关系
    expect(v.report.relations).toMatchObject({ total: 3, kept: 3, fillRate: 1 });
    expect(v.report.dropped).toMatchObject({ nodes: 0, fields: 0, relations: 0 });
  });

  it('引文对不上 / anchor 越界 → 记为可重试 failure；越界的 anchor 先剔除', () => {
    const s = good();
    s.decisions[0].quote = '先追加两百万';
    s.commitments[0].anchorTurns = [2, 99];
    s.risks[0].anchorTurns = [88];
    const v = validateSkeleton(s, s0);
    const f = v.failures.map((x) => `${x.id}:${x.field}`).sort();
    expect(f).toEqual(['D01:quote', 'R01:anchorTurns']);
    expect(v.skeleton.commitments[0].anchorTurns).toEqual([2]);
    expect(v.report.anchors.invalidRemoved).toBe(2);
  });

  it('引用完整性：悬空关系、方向不符的关系丢弃；不在注册表的 refId 置空', () => {
    const s = good();
    s.relations.push({ src: 'C01', dst: 'Q09', rel: 'implements', anchorTurns: [2] } as any);
    s.relations.push({ src: 'D01', dst: 'A01', rel: 'underpins', anchorTurns: [3] } as any); // 方向反了
    s.relations.push({ src: 'R01', dst: 'E:77', rel: 'about', anchorTurns: [4] } as any); // 主体不在注册表
    s.commitments[0].owner = { name: '李四', refId: 'P:42' };
    const v = validateSkeleton(s, s0);
    expect(v.skeleton.relations).toHaveLength(3);
    expect(v.report.dropped.relations).toBe(3);
    expect(v.skeleton.commitments[0].owner).toEqual({ name: '李四', refId: null });
    expect(v.report.dropped.fields).toBe(1);
  });

  it('枚举与数值区间：confidence 越界置空、非法日期置空、非法枚举丢节点', () => {
    const s = good();
    (s.decisions[0] as any).confidence = 1.7;
    (s.commitments[0] as any).due = '2026-13-45';
    (s.risks[0] as any).severity = 'urgent';
    const v = validateSkeleton(s, s0);
    expect(v.skeleton.decisions[0].confidence).toBeNull();
    expect(v.skeleton.commitments[0].due).toBeNull();
    expect(v.skeleton.risks).toHaveLength(0);
    // R01 被丢，about 边连带丢弃
    expect(v.skeleton.relations.some((r) => r.src === 'R01')).toBe(false);
    expect(v.report.dropped).toMatchObject({ nodes: 1, fields: 2, relations: 1 });
  });
});

describe('runStage4（mock LLM 修复）', () => {
  function broken() {
    const s = good();
    s.decisions[0].quote = '先追加两百万'; // 可修好
    s.commitments[0].quote = '我会尽快出方案'; // 修不好
    s.risks[0].anchorTurns = [88]; // 修不好 → 节点丢弃
    return s;
  }

  it('不合格字段只重试 1 次（一次调用）；修好的保留，仍不合格的丢弃并写入报告', async () => {
    const completeWithSystem = vi.fn(async (_sys: string, user: string) => {
      expect(user).toContain('D01');
      expect(user).toContain('[#t3');
      return JSON.stringify({
        fixes: [
          { id: 'D01', quote: '那就先加 200 万预算', anchorTurns: [3] },
          { id: 'C01', quote: '我会尽快出方案' },
          { id: 'R01', anchorTurns: [123] },
        ],
      });
    });
    const r = await runStage4({ llm: { completeWithSystem } } as any, { skeleton: broken(), stage0: s0 });
    expect(completeWithSystem).toHaveBeenCalledTimes(1);
    expect(r.skeleton.decisions[0].quote).toBe('那就先加 200 万预算');
    expect(r.skeleton.commitments[0].quote).toBeNull();
    expect(r.skeleton.risks).toHaveLength(0);
    expect(r.skeleton.relations.some((x) => x.src === 'R01')).toBe(false);
    expect(r.report.retry).toMatchObject({ attempted: 3, fixed: 1, calls: 1 });
    expect(r.report.quotes).toMatchObject({ checked: 5, matchedFirstPass: 2, matched: 3 });
    expect(r.report.dropped).toMatchObject({ nodes: 1, fields: 1, relations: 1 });
  });

  it('LLM 报错或输出不可解析：不抛错，按"仍不合格"处理', async () => {
    const completeWithSystem = vi.fn().mockRejectedValue(new Error('timeout'));
    const r = await runStage4({ llm: { completeWithSystem } } as any, { skeleton: broken(), stage0: s0 });
    expect(r.skeleton.decisions[0].quote).toBeNull();
    expect(r.report.retry).toMatchObject({ attempted: 3, fixed: 0, calls: 1 });
    expect(r.report.issues.some((i) => /timeout/.test(i))).toBe(true);
  });

  it('修复按批调用（batchSize），每批各自解析', async () => {
    const seen: string[] = [];
    const completeWithSystem = vi.fn(async (_sys: string, user: string) => {
      seen.push(user);
      const fixes = [];
      if (user.includes('D01')) fixes.push({ id: 'D01', quote: '那就先加 200 万预算', anchorTurns: [3] });
      return JSON.stringify({ fixes });
    });
    const r = await runStage4({ llm: { completeWithSystem } } as any, { skeleton: broken(), stage0: s0, batchSize: 2 });
    expect(completeWithSystem).toHaveBeenCalledTimes(2);
    expect(seen[0]).toContain('D01');
    expect(seen[1]).not.toContain('D01');
    expect(r.skeleton.decisions[0].quote).toBe('那就先加 200 万预算');
    expect(r.report.retry).toMatchObject({ attempted: 3, fixed: 1, calls: 2 });
  });

  it('修复输出被截断时，抢救已完整输出的条目', async () => {
    const completeWithSystem = vi.fn(async () =>
      '{"fixes":[{"id":"D01","quote":"那就先加 200 万预算","anchorTurns":[3]},{"id":"C01","quote":"我会尽快',
    );
    const r = await runStage4({ llm: { completeWithSystem } } as any, { skeleton: broken(), stage0: s0 });
    expect(r.skeleton.decisions[0].quote).toBe('那就先加 200 万预算');
    expect(r.report.retry.fixed).toBe(1);
    expect(r.report.issues.some((i) => /截断|抢救/.test(i))).toBe(true);
  });

  it('没有不合格字段时不调用 LLM；retry=false 时也不调用', async () => {
    const completeWithSystem = vi.fn();
    const a = await runStage4({ llm: { completeWithSystem } } as any, { skeleton: good(), stage0: s0 });
    expect(a.report.retry.calls).toBe(0);
    const b = await runStage4({ llm: { completeWithSystem } } as any, { skeleton: broken(), stage0: s0, retry: false });
    expect(b.report.retry.calls).toBe(0);
    expect(b.skeleton.decisions[0].quote).toBeNull();
    expect(completeWithSystem).not.toHaveBeenCalled();
  });
});
