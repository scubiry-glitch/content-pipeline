/**
 * ADR-006 P6.12 董事会优化：
 * - 承诺面板 focus=board 只取董事承担 + 已逾期（与塔台同一判定），并给出全账本条数
 * - 口径差异的证据带 side（之前说 / 现在），前端时间线用；finding 身份不受影响
 */
import { describe, expect, it, vi } from 'vitest';
import { listPromises } from '../../../src/modules/ceo/rooms/boardroom/service.js';
import { mismatchFindings, type ConsistencySourceCatalog } from '../../../src/modules/ceo/rooms/boardroom/consistency.js';
import { findingKey } from '../../../src/modules/ceo/shared/findingKey.js';

const WS = 'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa';

function makeDeps(respond: (sql: string) => { rows: any[] } | undefined) {
  const calls: string[] = [];
  const query = vi.fn(async (sql: string) => {
    calls.push(sql);
    return respond(sql) ?? { rows: [] };
  });
  return { deps: { db: { query }, llm: { isAvailable: () => false } } as any, calls };
}

describe('P6.12 · 承诺 focus=board', () => {
  it('只取董事承担或已逾期（7 天宽限、未办结），按最近滑掉的排前，并返回全账本条数', async () => {
    const { deps, calls } = makeDeps((sql) => {
      if (sql.includes('LIMIT 50')) return { rows: [{ id: 'p1', what: 'x', overdue: true, window_total: 220, director_owned_total: 0 }] };
      if (sql.includes('COUNT(*)::int AS n')) return { rows: [{ n: 1933 }] };
      return undefined;
    });
    const r = await listPromises(deps, WS, { focus: 'board' });
    expect(r.total).toBe(220);
    expect(r.ledgerTotal).toBe(1933);
    const main = calls.find((s) => s.includes('LIMIT 50'))!;
    expect(main).toMatch(/AND \(EXISTS \(/);
    expect(main).toMatch(/NOT IN \('done','cancelled'\) AND c\.due_at IS NOT NULL AND c\.due_at < NOW\(\) - INTERVAL '7 days'/);
    expect(main).toMatch(/c\.due_at DESC NULLS LAST/);
    expect(main).toMatch(/AS overdue/);
  });

  it('不带 focus 时保持原行为：不过滤、不查全账本、按截止日升序', async () => {
    const { deps, calls } = makeDeps((sql) => (sql.includes('LIMIT 50') ? { rows: [{ id: 'p1', window_total: 5 }] } : undefined));
    const r = await listPromises(deps, WS, {});
    expect(r.total).toBe(5);
    expect(r.ledgerTotal).toBeUndefined();
    expect(calls).toHaveLength(1);
    expect(calls[0]).not.toMatch(/AND \(EXISTS \(/);
    expect(calls[0]).not.toMatch(/due_at DESC/);
  });
});

describe('P6.12 · 口径差异证据带 side', () => {
  const catalog: ConsistencySourceCatalog = {
    byCode: new Map([
      ['D1', { assetId: 'asset-1', title: '发言提纲', date: '2026-12-01' }],
      ['M1', { meetingId: 'meet-1', title: '周例会', date: '2026-12-10' }],
    ]),
    docCode: new Map([['asset-1', 'D1']]),
    meetingCode: new Map([['meet-1', 'M1']]),
  };
  const mm = [{ topic: '代发试点', saidBefore: '上半年铺开', realityNow: '还在谈', saidSources: ['D1'], realitySources: ['M1'] }];

  it('之前说的来源标 said，现在的来源标 reality', () => {
    const [f] = mismatchFindings(mm, catalog);
    expect(f.evidence.map((e) => [e.assetId ?? e.meetingId, e.side])).toEqual([['asset-1', 'said'], ['meet-1', 'reality']]);
  });

  it('side 不改变 finding 身份（重算不丢办结状态）', () => {
    const [f] = mismatchFindings(mm, catalog);
    const withoutSide = { ...f, evidence: f.evidence.map(({ side: _side, ...rest }) => rest) };
    expect(findingKey('boardroom', f)).toBe(findingKey('boardroom', withoutSide));
  });
});
