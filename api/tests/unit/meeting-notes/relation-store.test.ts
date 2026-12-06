/**
 * ADR-005 G1.1 · mn_relations 仓储（§5.2）
 *
 * 规则：
 *  - upsert 以 (src, dst, rel, meeting_id) 为唯一键（meeting_id 为 NULL 时也唯一）
 *  - human 边永远不会被 LLM 覆盖；rejected 边阻止 LLM 再次生成同一条边
 *  - 按来源替换：只替换同一会议、同一层、同一 stage（prompt_version 的 '@' 前缀）的 llm 边；
 *    新结果里没有的旧 llm 边标 retracted，其它来源 / human 边不动
 *  - 按端点查询；端点被 retracted 时级联把 llm/rule 边标 retracted（human 边保留）
 */
import { describe, it, expect, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  relationKey,
  upsertRelation,
  replaceRelationsForSource,
  queryByEndpoint,
  cascadeRetractForEndpoints,
  RELATION_CATALOG,
  type RelationInput,
} from '../../../src/modules/meeting-notes/relations/relationStore.js';

const WS = 'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa';
const M1 = '11111111-1111-1111-1111-111111111111';

function rel(p: Partial<RelationInput> = {}): RelationInput {
  return {
    workspaceId: WS,
    srcType: 'mn.assumption',
    srcId: 'a1',
    dstType: 'mn.decision',
    dstId: 'd1',
    rel: 'underpins',
    layer: 'L1',
    meetingId: M1,
    meetingDate: '2026-05-01T00:00:00Z',
    evidence: [{ turn: 3, quote: '原话' }],
    createdBy: 'llm',
    status: 'active',
    promptVersion: 'stage1@v1',
    runId: 'run-1',
    ...p,
  };
}

describe('migration 040 · mn_relations', () => {
  const sql = readFileSync(join(__dirname, '../../../src/modules/meeting-notes/migrations/040-relations.sql'), 'utf8');
  it('建表幂等，含 ADR 列与约束', () => {
    expect(sql).toMatch(/CREATE TABLE IF NOT EXISTS mn_relations/);
    for (const col of ['workspace_id', 'src_type', 'src_id', 'dst_type', 'dst_id', 'rel', 'layer', 'meeting_id', 'meeting_date', 'evidence', 'attrs', 'confidence', 'created_by', 'status', 'run_id', 'prompt_version']) {
      expect(sql).toContain(col);
    }
    expect(sql).toMatch(/CHECK \(layer IN \('L1','L2','L3'\)\)/);
    expect(sql).toMatch(/CHECK \(created_by IN \('llm','rule','human'\)\)/);
    expect(sql).toMatch(/CHECK \(status IN \('proposed','active','rejected','retracted'\)\)/);
  });
  it('唯一键对 meeting_id 为 NULL 也生效，且有 ADR 列出的索引', () => {
    expect(sql).toMatch(/CREATE UNIQUE INDEX IF NOT EXISTS uq_mn_relations_key[\s\S]*COALESCE\(meeting_id, '00000000-0000-0000-0000-000000000000'::uuid\)/);
    expect(sql).toMatch(/\(dst_type, dst_id, status\)/);
    expect(sql).toMatch(/\(src_type, src_id\)/);
    expect(sql).toMatch(/\(workspace_id, meeting_date\)/);
    expect(sql).toMatch(/\(rel, status\)/);
    expect(sql).toMatch(/回滚/);
  });
  it('已登记到 ensureMeetingNotesSchema', () => {
    const src = readFileSync(join(__dirname, '../../../src/db/ensureMeetingNotesSchema.ts'), 'utf8');
    expect(src).toContain("'040-relations.sql'");
  });
});

describe('RELATION_CATALOG', () => {
  it('覆盖 ADR §4.4 的 L1 / L2 关系，并标出高风险 L2 关系', () => {
    for (const r of ['underpins', 'implements', 'blocks', 'resolves', 'rejected_at', 'threatens', 'inverse_of', 'affects', 'supports', 'abstracted_from', 'contested_by', 'about']) {
      expect(RELATION_CATALOG[r]?.layers).toContain('L1');
    }
    for (const r of ['progresses', 'completes', 'cancels', 'based_on', 'reaffirms', 'supersedes', 'confirms', 'falsifies', 're_raises', 'resolves', 'reuses', 'validates', 'invalidates', 'same_as']) {
      expect(RELATION_CATALOG[r]?.layers).toContain('L2');
    }
    for (const r of ['completes', 'cancels', 'supersedes', 'confirms', 'falsifies']) expect(RELATION_CATALOG[r].risk).toBe('high');
    expect(RELATION_CATALOG.progresses.risk).toBe('low');
  });
});

describe('relationKey', () => {
  it('meeting_id 为空时与 null 等价', () => {
    expect(relationKey(rel({ meetingId: null }))).toBe(relationKey(rel({ meetingId: undefined })));
    expect(relationKey(rel())).not.toBe(relationKey(rel({ rel: 'threatens' })));
  });
});

describe('upsertRelation', () => {
  it('ON CONFLICT 使用唯一索引表达式，且不覆盖 human / rejected', async () => {
    const query = vi.fn(async () => ({ rows: [{ id: 'r1' }], rowCount: 1 }));
    const id = await upsertRelation({ query } as any, rel());
    expect(id).toBe('r1');
    const [sql, params] = query.mock.calls[0] as any;
    expect(sql).toMatch(/INSERT INTO mn_relations/);
    expect(sql).toMatch(/ON CONFLICT \(src_type, src_id, dst_type, dst_id, rel, \(COALESCE\(meeting_id, '00000000-0000-0000-0000-000000000000'::uuid\)\)\)/);
    expect(sql).toMatch(/WHERE mn_relations\.created_by <> 'human' AND mn_relations\.status <> 'rejected'/);
    expect(params).toContain(JSON.stringify([{ turn: 3, quote: '原话' }]));
  });
  it('未知关系类型 / 非法层直接抛错', async () => {
    const query = vi.fn();
    await expect(upsertRelation({ query } as any, rel({ rel: 'bogus' }))).rejects.toThrow(/unknown rel/);
    await expect(upsertRelation({ query } as any, rel({ layer: 'L9' as any }))).rejects.toThrow(/layer/);
    expect(query).not.toHaveBeenCalled();
  });
});

/** 内存假库：模拟 replaceRelationsForSource 用到的 SELECT / upsert / retract */
function makeRelDb(seed: any[]) {
  const rows = seed.map((r, i) => ({ id: `e${i}`, ...r }));
  const query = vi.fn(async (sql: string, params: any[] = []) => {
    if (/^\s*SELECT[\s\S]*FROM mn_relations/i.test(sql)) {
      return { rows: rows.filter((r) => r.meeting_id === params[0] && r.layer === params[1]) };
    }
    if (/^\s*INSERT INTO mn_relations/i.test(sql)) {
      const [ws, st, si, dt, di, rl, layer, mid] = params;
      const existing = rows.find((r) => r.src_type === st && r.src_id === si && r.dst_type === dt && r.dst_id === di && r.rel === rl && r.meeting_id === mid);
      if (existing) {
        if (existing.created_by !== 'human' && existing.status !== 'rejected') Object.assign(existing, { status: params[13], prompt_version: params[15] });
        return { rows: [{ id: existing.id }], rowCount: 1 };
      }
      const id = `n${rows.length}`;
      rows.push({ id, workspace_id: ws, src_type: st, src_id: si, dst_type: dt, dst_id: di, rel: rl, layer, meeting_id: mid, created_by: params[12], status: params[13], prompt_version: params[15] });
      return { rows: [{ id }], rowCount: 1 };
    }
    if (/^\s*UPDATE mn_relations SET status = 'retracted'/i.test(sql)) {
      for (const r of rows) if (params[0].includes(r.id)) r.status = 'retracted';
      return { rows: [], rowCount: 1 };
    }
    return { rows: [], rowCount: 0 };
  });
  return { db: { query } as any, rows, query };
}

const base = { meeting_id: M1, layer: 'L1', src_type: 'mn.assumption', dst_type: 'mn.decision', workspace_id: WS };

describe('replaceRelationsForSource', () => {
  it('替换同 stage 的 llm 边：新增 / 保留 / 撤回；其它 stage 与 human 边不动', async () => {
    const { db, rows } = makeRelDb([
      { ...base, src_id: 'a1', dst_id: 'd1', rel: 'underpins', created_by: 'llm', status: 'active', prompt_version: 'stage1@v1' },
      { ...base, src_id: 'a2', dst_id: 'd1', rel: 'underpins', created_by: 'llm', status: 'active', prompt_version: 'stage1@v1' },
      { ...base, src_id: 'b1', dst_id: 'd1', rel: 'affects', src_type: 'mn.bias', created_by: 'llm', status: 'active', prompt_version: 'stage3@v1' },
      { ...base, src_id: 'a9', dst_id: 'd9', rel: 'underpins', created_by: 'human', status: 'active', prompt_version: null },
    ]);
    const r = await replaceRelationsForSource(db, {
      meetingId: M1, layer: 'L1', promptVersion: 'stage1@v2', runId: 'run-2',
      relations: [rel({ srcId: 'a1', dstId: 'd1', promptVersion: 'stage1@v2' }), rel({ srcId: 'a3', dstId: 'd1', promptVersion: 'stage1@v2' })],
    });
    expect(r).toMatchObject({ written: 2, retracted: 1, skippedHuman: 0, skippedRejected: 0 });
    expect(rows.find((x) => x.src_id === 'a2')!.status).toBe('retracted'); // 本次没再出现
    expect(rows.find((x) => x.src_id === 'b1')!.status).toBe('active'); // 其它 stage
    expect(rows.find((x) => x.src_id === 'a9')!.status).toBe('active'); // human
    expect(rows.find((x) => x.src_id === 'a3')).toBeDefined();
  });

  it('human 边同键时跳过；rejected 边阻止重新生成', async () => {
    const { db, rows, query } = makeRelDb([
      { ...base, src_id: 'a1', dst_id: 'd1', rel: 'underpins', created_by: 'human', status: 'active', prompt_version: null },
      { ...base, src_id: 'a2', dst_id: 'd1', rel: 'underpins', created_by: 'llm', status: 'rejected', prompt_version: 'stage1@v1' },
    ]);
    const r = await replaceRelationsForSource(db, {
      meetingId: M1, layer: 'L1', promptVersion: 'stage1@v1', runId: 'run-3',
      relations: [rel({ srcId: 'a1' }), rel({ srcId: 'a2' })],
    });
    expect(r).toMatchObject({ written: 0, skippedHuman: 1, skippedRejected: 1, retracted: 0 });
    expect(query.mock.calls.some((c: any) => /INSERT INTO mn_relations/.test(c[0]))).toBe(false);
    expect(rows.find((x) => x.src_id === 'a2')!.status).toBe('rejected');
  });

  it('同一批里的重复边只写一次', async () => {
    const { db } = makeRelDb([]);
    const r = await replaceRelationsForSource(db, {
      meetingId: M1, layer: 'L1', promptVersion: 'stage1@v1', runId: 'r',
      relations: [rel(), rel()],
    });
    expect(r.written).toBe(1);
  });
});

describe('queryByEndpoint', () => {
  it('both 方向 + 默认只看 active/proposed', async () => {
    const query = vi.fn(async () => ({ rows: [] }));
    await queryByEndpoint({ query } as any, { type: 'mn.decision', id: 'd1' });
    const [sql, params] = query.mock.calls[0] as any;
    expect(sql).toMatch(/\(src_type = \$1 AND src_id = \$2::uuid\) OR \(dst_type = \$1 AND dst_id = \$2::uuid\)/);
    expect(sql).toMatch(/status = ANY\(\$3::text\[\]\)/);
    expect(params[2]).toEqual(['active', 'proposed']);
  });
  it('in 方向 + rel 过滤', async () => {
    const query = vi.fn(async () => ({ rows: [] }));
    await queryByEndpoint({ query } as any, { type: 'mn.decision', id: 'd1' }, { direction: 'in', rels: ['underpins'] });
    const [sql, params] = query.mock.calls[0] as any;
    expect(sql).toMatch(/dst_type = \$1 AND dst_id = \$2::uuid/);
    expect(sql).not.toMatch(/src_type = \$1/);
    expect(sql).toMatch(/rel = ANY\(\$4::text\[\]\)/);
    expect(params[3]).toEqual(['underpins']);
  });
});

describe('cascadeRetractForEndpoints', () => {
  it('把两端任一为 retracted 节点的 llm/rule 边标 retracted，human 边保留', async () => {
    const query = vi.fn(async () => ({ rows: [], rowCount: 3 }));
    const n = await cascadeRetractForEndpoints({ query } as any, 'mn.decision', ['d1', 'd2']);
    expect(n).toBe(3);
    const [sql, params] = query.mock.calls[0] as any;
    expect(sql).toMatch(/SET status = 'retracted'/);
    expect(sql).toMatch(/created_by <> 'human'/);
    expect(sql).toMatch(/status IN \('active','proposed'\)/);
    expect(params).toEqual(['mn.decision', ['d1', 'd2']]);
  });
  it('空列表不发 SQL', async () => {
    const query = vi.fn();
    expect(await cascadeRetractForEndpoints({ query } as any, 'mn.decision', [])).toBe(0);
    expect(query).not.toHaveBeenCalled();
  });
});
