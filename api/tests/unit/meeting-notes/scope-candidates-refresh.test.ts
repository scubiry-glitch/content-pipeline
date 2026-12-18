/**
 * 分组候选刷新（ADR-006 阶段 2b）：refreshCandidates 返回本次抽取的会议数与聚合出的待审候选数；
 * 模型中途失败时保留已抽取结果、聚合照常完成，并以 error 字段返回，供手动刷新接口展示。
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';

const registry = vi.hoisted(() => ({
  ensureEntry: vi.fn(), settleEntry: vi.fn(), addAlias: vi.fn(), findEntryByName: vi.fn(), setExternalKey: vi.fn(),
}));
vi.mock('../../../src/kernel/registry/index.js', () => registry);

import { refreshCandidates } from '../../../src/modules/meeting-notes/scope/candidates.js';

const WS = '61307c1b-f493-45d2-803d-1250ad26c14c';
const M1 = '11111111-1111-4111-8111-111111111111';
const M2 = '22222222-2222-4222-8222-222222222222';

function harness(opts: { pending: { id: string; sample: string }[]; groups?: unknown[] }) {
  const queue = [...opts.pending];
  const db = {
    query: vi.fn(async (sql: string, _params?: unknown[]) => {
      if (/pg_advisory_xact_lock/.test(sql)) return { rows: [] };
      if (/count\(\*\)::int AS n/.test(sql)) return { rows: [{ n: 0 }] };
      if (/WITH texts AS/.test(sql)) {
        const row = queue.shift();
        return { rows: row ? [{ ...row, hash: 'h-' + row.id }] : [] };
      }
      if (/to_regclass/.test(sql)) return { rows: [{ present: false }] };
      if (/WITH signals/.test(sql)) return { rows: opts.groups ?? [] };
      return { rows: [], rowCount: 0 };
    }),
  };
  const tx = vi.fn(async (_ws: string, work: (d: typeof db) => unknown) => work(db));
  const llm = { completeWithSystem: vi.fn(async () => '{"names":[{"name":"新项目","kind":"project"}]}') };
  return { db, tx, llm };
}

describe('refreshCandidates', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('返回本次抽取的会议数与聚合出的待审候选数', async () => {
    registry.ensureEntry.mockResolvedValue({ id: 'e1' });
    const h = harness({
      pending: [{ id: M1, sample: '会议纪要：新项目 启动会' }, { id: M2, sample: '会议纪要：新项目 周会' }],
      groups: [{ kind: 'project', name: '新项目', evidence: [M1, M2], parent_id: null }],
    });
    await expect(refreshCandidates(WS, { llm: h.llm } as never, h.tx as never))
      .resolves.toEqual({ extracted: 2, candidates: 1 });
    expect(h.llm.completeWithSystem).toHaveBeenCalledTimes(2);
    const sql = h.db.query.mock.calls.map(([q]) => q);
    expect(sql.find(q => q.includes('SET names'))).toMatch(/recordedAt.*statement_timestamp/s);
    expect(sql.find(q => q.includes('WITH signals'))).toContain('x.fingerprint=md5(');
    expect(registry.ensureEntry).toHaveBeenCalledWith(h.db, WS, expect.objectContaining({ name: '新项目', role: 'project' }), ['candidate']);
  });

  it('模型输入和名称校验只看可见内容，注释前后的片段不拼接', async () => {
    const h = harness({ pending: [{
      id: M1, sample: '明海集团\n新<!--仅内部-->项目。<!--尾注集团',
    }] });
    h.llm.completeWithSystem.mockResolvedValueOnce(JSON.stringify({
      names: ['明海集团', '新项目', '尾注集团'].map(name => ({ name, kind: 'client' })),
    }));
    await refreshCandidates(WS, { llm: h.llm } as never, h.tx as never);
    expect(h.llm.completeWithSystem).toHaveBeenCalledWith(expect.any(String), '明海集团\n新\n项目。\n', expect.anything());
    const saved = h.db.query.mock.calls.find(([sql]) => sql.includes('SET names'))![1]!;
    expect(JSON.parse(String(saved[3]))).toEqual([{ name: '明海集团', kind: 'client' }]);
    expect(h.db.query.mock.calls.find(([sql]) => sql.includes('WITH signals'))![0]).toContain('<!--');
  });

  it('没有待抽取的会议时不调模型，只重新聚合', async () => {
    registry.ensureEntry.mockResolvedValue({ id: 'e1' });
    const h = harness({ pending: [], groups: [{ kind: 'client', name: 'Acme', evidence: [M1, M2], parent_id: null }] });
    await expect(refreshCandidates(WS, { llm: h.llm } as never, h.tx as never))
      .resolves.toEqual({ extracted: 0, candidates: 1 });
    expect(h.llm.completeWithSystem).not.toHaveBeenCalled();
    expect(registry.ensureEntry).toHaveBeenCalled();
  });

  it('模型中途失败：保留已抽取的，聚合照常完成，并带 error 返回', async () => {
    registry.ensureEntry.mockResolvedValue({ id: 'e1' });
    const h = harness({
      pending: [{ id: M1, sample: '会议纪要：新项目 启动会' }, { id: M2, sample: '会议纪要：新项目 周会' }],
      groups: [{ kind: 'project', name: '新项目', evidence: [M1], parent_id: null }],
    });
    h.llm.completeWithSystem
      .mockResolvedValueOnce('{"names":[{"name":"新项目","kind":"project"}]}')
      .mockRejectedValueOnce(new Error('LLM 超时'));
    await expect(refreshCandidates(WS, { llm: h.llm } as never, h.tx as never))
      .resolves.toEqual({ extracted: 1, candidates: 1, error: 'LLM 超时' });
    expect(registry.ensureEntry).toHaveBeenCalled();
  });
});
