import { describe, it, expect, vi } from 'vitest';
import {
  approvePeopleMergeCandidate, rejectPeopleMergeCandidate, mergePeopleLogged, undoPeopleMerge,
} from '../../../src/modules/meeting-notes/review/peopleMergeService.js';

function db(rowsFor: (sql: string) => any[]) {
  const calls: { sql: string; params: any[] }[] = [];
  return {
    calls,
    query: vi.fn(async (sql: string, params: any[] = []) => { calls.push({ sql, params }); return { rows: rowsFor(sql) }; }),
  };
}

describe('peopleMergeService', () => {
  it('approve：按 evidence.target 合并、走带日志的合并函数、候选置 merged', async () => {
    const d = db((sql) => {
      if (/FROM mn_people_merge_candidates WHERE id/.test(sql)) return [{ a: 'A', b: 'B', status: 'pending', evidence: { target: 'B' } }];
      if (/mn_merge_people_logged/.test(sql)) return [{ log_id: 'L1' }];
      return [];
    });
    const r = await approvePeopleMergeCandidate(d as any, 'c1');
    expect(r).toEqual({ logId: 'L1', targetId: 'B', sourceId: 'A' });
    expect(d.calls.find((c) => /mn_merge_people_logged/.test(c.sql))!.params.slice(0, 3)).toEqual(['B', 'A', 'candidate']);
    expect(d.calls.some((c) => /SET status = 'merged'/.test(c.sql))).toBe(true);
  });

  it('approve：可手动指定 target；非候选双方拒绝', async () => {
    const d = db((sql) => /WHERE id = \$1/.test(sql) && /merge_candidates/.test(sql) ? [{ a: 'A', b: 'B', status: 'pending', evidence: {} }] : [{ log_id: 'L' }]);
    expect((await approvePeopleMergeCandidate(d as any, 'c1', 'A')).sourceId).toBe('B');
    await expect(approvePeopleMergeCandidate(d as any, 'c1', 'Z')).rejects.toMatchObject({ code: 'BAD_TARGET' });
  });

  it('reject：记入「不是同一人」（a<b）', async () => {
    const d = db((sql) => /UPDATE mn_people_merge_candidates/.test(sql) ? [{ a: 'b-id', b: 'a-id', ws: 'ws' }] : []);
    expect(await rejectPeopleMergeCandidate(d as any, 'c1', '同场对话')).toBe(true);
    const ins = d.calls.find((c) => /INSERT INTO mn_people_not_same/.test(c.sql))!;
    expect(ins.params).toEqual(['a-id', 'b-id', 'ws', '同场对话']);
  });

  it('merge / undo 透传到 SQL 函数', async () => {
    const d = db((sql) => /logged/.test(sql) ? [{ log_id: 'L9' }] : [{ n: 4 }]);
    expect(await mergePeopleLogged(d as any, 't', 's', 'manual')).toBe('L9');
    expect(await undoPeopleMerge(d as any, 'L9')).toBe(4);
    await expect(mergePeopleLogged(d as any, 't', 't', 'manual')).rejects.toMatchObject({ code: 'SAME_ID' });
  });

  it('合并后清洗 target 别名：复合占位名改写为真名、去重、去掉与正名同键的', async () => {
    const d = db((sql) => {
      if (/mn_merge_people_logged/.test(sql)) return [{ log_id: 'L1' }];
      if (/SELECT canonical_name, aliases FROM mn_people/.test(sql)) {
        return [{ canonical_name: '赵一濛', aliases: ['易萌', '说话人6、@Damon、说话人3', 'Damon', '说话人2', '赵一濛'] }];
      }
      return [];
    });
    await mergePeopleLogged(d as any, 't', 's', 'manual');
    const upd = d.calls.find((c) => /UPDATE mn_people SET aliases/.test(c.sql))!;
    expect(upd.params[0]).toBe('t');
    expect(upd.params[1]).toEqual(['易萌', 'Damon']);
  });

  it('合并后别名已干净时不写库', async () => {
    const d = db((sql) => {
      if (/mn_merge_people_logged/.test(sql)) return [{ log_id: 'L1' }];
      if (/SELECT canonical_name, aliases FROM mn_people/.test(sql)) return [{ canonical_name: '陈一鸣', aliases: ['陈一鸣会长'] }];
      return [];
    });
    await mergePeopleLogged(d as any, 't', 's', 'manual');
    expect(d.calls.some((c) => /UPDATE mn_people SET aliases/.test(c.sql))).toBe(false);
  });
});
