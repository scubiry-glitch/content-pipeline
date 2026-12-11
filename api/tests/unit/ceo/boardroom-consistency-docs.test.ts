// ADR-006 P6.10b：一致性审计读知识库材料（口径 / 进展），文档算证据，没有董事时按汇报对象
import { describe, it, expect, vi } from 'vitest';
import {
  buildSourceCatalog,
  consistencyMemberHash,
  mismatchFindings,
  parseConsistencyLlm,
  type ConsistencyFacts,
} from '../../../src/modules/ceo/rooms/boardroom/consistency.js';
import { runConsistencyCheck } from '../../../src/modules/ceo/rooms/boardroom/consistencyRun.js';
import { findingKey } from '../../../src/modules/ceo/shared/findingKey.js';

const WS = '35c6d155-da46-4630-a813-2b2f04f4f8a6';
const doc = (assetId: string, kind: 'said' | 'progress' | 'external', title: string, documentDate = '2026-12-08') => ({
  assetId, kind, title, documentDate, sha256: `sha-${assetId}`,
  who: '姜行长', what: `${title}要点`, when: '12 月', howMuch: '', claims: ['代发客户 1.8 万人'],
});

const baseFacts = (over: Partial<ConsistencyFacts> = {}): ConsistencyFacts => ({
  latestBrief: null,
  previousBrief: null,
  supersededDecisions: [],
  recentDecisions: [{ id: 'd1', title: '厨神活动由零售牵头', date: '2026-09-28', meetingId: 'm-1', meetingTitle: '厨神分工会', isCurrent: true, needsReview: false }],
  repeatedConcerns: [],
  lateCommitments: [],
  documents: { said: [doc('a-1', 'said', '五部门研究会发言提纲')], progress: [doc('a-2', 'progress', '商务厅拜访督办清单', '2026-12-10')], external: [doc('a-3', 'external', '平安银行新闻汇总')] },
  hasDirectors: false,
  ...over,
});

describe('P6.10b 来源目录与差异 finding', () => {
  it('文档编 D、会议编 M，外部材料不编号', () => {
    const c = buildSourceCatalog(baseFacts());
    expect([...c.byCode.keys()]).toEqual(['D1', 'D2', 'M1']);
    expect(c.byCode.get('D1')).toMatchObject({ assetId: 'a-1' });
    expect(c.byCode.get('M1')).toMatchObject({ meetingId: 'm-1' });
    expect(c.docCode.has('a-3')).toBe(false);
  });

  it('只认目录里的编号；两边都有来源才 high；同一组来源只出一条', () => {
    const c = buildSourceCatalog(baseFacts());
    const fs = mismatchFindings([
      { topic: '代发留存', saidBefore: '年底留存 30%', realityNow: '督办清单未启动', saidSources: ['D1'], realitySources: ['D2', 'D9'] },
      { topic: '代发留存（重复）', saidBefore: 'x', realityNow: 'y', saidSources: ['D2'], realitySources: ['D1'] },
      { topic: '厨神分工', saidBefore: '零售牵头', realityNow: '无更新', saidSources: ['M1'], realitySources: [] },
      { topic: '编造', saidBefore: 'x', realityNow: 'y', saidSources: ['D7'], realitySources: ['M5'] },
    ], c);
    expect(fs.map((f) => [f.kind, f.severity, f.evidence.length])).toEqual([
      ['said_vs_reality_gap', 'high', 2],
      ['said_vs_reality_gap', 'medium', 1],
    ]);
    expect(fs[0].evidence.map((e) => e.assetId)).toEqual(['a-1', 'a-2']);
    expect(fs[1].evidence[0].meetingId).toBe('m-1');
  });

  it('文档证据进入 findingKey，同样的来源下次还是同一条', () => {
    const c = buildSourceCatalog(baseFacts());
    const [f] = mismatchFindings([{ topic: 't', saidBefore: 's', realityNow: 'r', saidSources: ['D1'], realitySources: ['D2'] }], c);
    const [g] = mismatchFindings([{ topic: '换个说法', saidBefore: 's2', realityNow: 'r2', saidSources: ['D2'], realitySources: ['D1'] }], c);
    expect(findingKey('boardroom', f)).toBe(findingKey('boardroom', g));
  });

  it('解析模型输出的来源编号：大小写归一、非法编号丢弃', () => {
    const p = parseConsistencyLlm(JSON.stringify({
      headline: 'h',
      mismatches: [{ topic: 't', saidBefore: 's', realityNow: 'r', saidSources: ['d1', 'X9', 'M2'], realitySources: 'D3' }],
      toughestSentence: { director: '姜行长', quote: 'q' },
      questions: [{ q: 'q1', finding: 'said_vs_reality_gap' }],
    }));
    expect(p?.mismatches[0].saidSources).toEqual(['D1', 'M2']);
    expect(p?.mismatches[0].realitySources).toEqual([]);
  });

  it('文档或「有无董事」变化都会让指纹变化', () => {
    const a = consistencyMemberHash(baseFacts());
    expect(consistencyMemberHash(baseFacts())).toBe(a);
    expect(consistencyMemberHash(baseFacts({ hasDirectors: true }))).not.toBe(a);
    const f = baseFacts();
    f.documents!.progress[0] = { ...f.documents!.progress[0], documentDate: '2026-12-11' };
    expect(consistencyMemberHash(f)).not.toBe(a);
  });
});

describe('P6.10b runConsistencyCheck 接入知识库材料', () => {
  const feedRow = (id: string, title: string, date: string) => ({
    id, title, created_at: '2026-12-10T00:00:00Z',
    archive: { documentDate: date, signalTier: 'high', sha256: `sha-${id}`, enrichment: { fiveW2H: { who: '行领导', what: `${title}要点` }, factCheck: { claims: [] } } },
  });

  function setup() {
    const calls: Array<{ sql: string; params: any[] }> = [];
    const query = vi.fn(async (sql: string, params: any[] = []) => {
      calls.push({ sql, params });
      if (sql.includes('content:boardroom-feed')) {
        return { rows: [
          feedRow('a-said', '代发客群经营 领导汇报', '2026-12-08'),
          feedRow('a-prog', '商务厅拜访督办清单', '2026-12-10'),
          feedRow('a-dup', '零售年中工作部署讲话', '2026-11-20'),
        ] };
      }
      if (sql.includes('ceo:boardroom-doc-as-meeting')) return { rows: [{ sha: 'sha-a-dup' }] };
      return { rows: [] };
    });
    const llm = {
      isAvailable: () => true,
      invoke: vi.fn(async () => ({ text: JSON.stringify({
        headline: '代发留存口径与督办进度对不上',
        mismatches: [
          { topic: '代发留存', saidBefore: '年底前上线留存方案', realityNow: '督办清单仍在筹备', saidSources: ['D1'], realitySources: ['D2'] },
          { topic: '编造', saidBefore: 'x', realityNow: 'y', saidSources: ['D8'], realitySources: [] },
        ],
        toughestSentence: { director: '姜行长', quote: '代发留存到底什么时候上线？' },
        questions: [{ q: '留存方案卡在哪？', finding: 'said_vs_reality_gap' }],
      }) })),
    };
    return { deps: { db: { query } as any, llm: llm as any }, calls, llm };
  }

  it('没有会议和董事、只有汇报材料时也会运行；文档差异成为带证据的 high；已入库为会议的文件被去掉', async () => {
    const { deps, calls, llm } = setup();
    const out = await runConsistencyCheck(deps, { workspaceId: WS, force: true });
    expect(out.ok).toBe(true);
    expect(out.result.skipped).toBeUndefined();

    const prompt = JSON.parse((llm.invoke.mock.calls[0] as any)[0].prompt);
    expect(prompt.reportAudience).toEqual({ registered: false });
    expect(prompt.sources.documents.map((d: any) => [d.id, d.kind, d.title])).toEqual([
      ['D1', '口径', '代发客群经营 领导汇报'],
      ['D2', '进展', '商务厅拜访督办清单'],
    ]);

    const insert = calls.find((c) => c.sql.includes('INSERT INTO ceo_boardroom_consistency'))!;
    const payload = JSON.parse(insert.params[3]);
    expect(payload.audienceMode).toBe('report_audience');
    const gap = payload.findings.filter((f: any) => f.kind === 'said_vs_reality_gap');
    expect(gap).toHaveLength(1);
    expect(gap[0].severity).toBe('high');
    expect(gap[0].evidence.map((e: any) => e.assetId)).toEqual(['a-said', 'a-prog']);
    expect(payload.totals).toMatchObject({ saidDocs: 1, progressDocs: 1 });
  });

  it('规划台已办事项按 week_start 取，不再查不存在的 updated_at 列（原来整个审计在取数阶段报错）', async () => {
    const { deps, calls } = setup();
    await runConsistencyCheck(deps, { workspaceId: WS, force: true });
    const planning = calls.filter((c) => c.sql.includes('FROM ceo_planning_items'));
    expect(planning).toHaveLength(1);
    expect(planning[0].sql).not.toMatch(/updated_at/);
    expect(planning[0].sql).toMatch(/week_start >= /);
  });

  it('没有任何输入时仍然跳过', async () => {
    const query = vi.fn(async () => ({ rows: [] }));
    const out = await runConsistencyCheck({ db: { query } as any, llm: null as any }, { workspaceId: WS });
    expect(out.result).toMatchObject({ skipped: true, reason: 'missing_inputs' });
  });
});
