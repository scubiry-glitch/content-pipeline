import { readFileSync, readdirSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { decideEntry, ensureEntry, findEntryByName, mergeEntries, setExternalKey, settleEntry } from '../../../src/kernel/registry/index.js';
import { vi } from 'vitest';

describe('内核注册表边界', () => {
  it('注册表不引入业务模块或模型', () => {
    const dir = 'src/kernel/registry';
    for (const file of readdirSync(dir).filter(f => f.endsWith('.ts'))) {
      expect(readFileSync(dir+'/'+file,'utf8')).not.toMatch(/(?:from\s*|import\s*\()\s*['"][^'"]*(?:modules\/|providers\/|services\/llm)/);
    }
  });
  it('复核使用显式工作区且不会覆盖过去的驳回', async () => {
    const query = vi.fn().mockResolvedValue({rows:[]});
    expect(await decideEntry({query},'ws','id','confirmed')).toBeUndefined();
    expect(query.mock.calls[0][1]).toEqual(['ws','id','confirmed']);
    expect(query.mock.calls[0][0]).toContain("state IN ('candidate',$3)");
  });
  it('找不到同工作区目标时拒绝合并', async () => {
    const query = vi.fn().mockResolvedValue({rows:[]});
    await expect(mergeEntries({query},'ws','left','right')).rejects.toThrow(/confirmed target/);
  });

  it('ensureEntry 冲突时按外部键回查指定状态，不新建', async () => {
    const query = vi.fn()
      .mockResolvedValueOnce({ rows: [] })
      .mockResolvedValueOnce({ rows: [{ id: 'e1', state: 'candidate' }] });
    const row = await ensureEntry(
      { query },
      'ws',
      { kind: 'scope', role: 'client', name: 'X', externalKey: 'group-candidate:client:X' },
      ['candidate'],
    );
    expect(row).toEqual({ id: 'e1', state: 'candidate' });
    expect(query.mock.calls[1][0]).toContain('external_key=$2 AND state=ANY($3::text[])');
    expect(query.mock.calls[1][1]).toEqual(['ws', 'group-candidate:client:X', ['candidate']]);
  });

  it('ensureEntry 没有外部键时冲突只能放弃，不回查', async () => {
    const query = vi.fn().mockResolvedValue({ rows: [] });
    expect(await ensureEntry({ query }, 'ws', { kind: 'topic', role: 'issue', name: 'T' })).toBeUndefined();
    expect(query).toHaveBeenCalledTimes(1);
  });

  it('setExternalKey 限定工作区与可演进状态', async () => {
    const query = vi.fn().mockResolvedValue({ rows: [{ id: 'i' }] });
    await setExternalKey({ query }, 'ws', 'i', 'mn_scope:s');
    const [sql, params] = query.mock.calls[0];
    expect(sql).toContain('WHERE workspace_id=$1 AND id=$2 AND state IN');
    expect(params).toEqual(['ws', 'i', 'mn_scope:s']);
  });

  it('findEntryByName 按名称键与状态集合过滤', async () => {
    const query = vi.fn().mockResolvedValue({ rows: [] });
    await findEntryByName({ query }, 'ws', { kind: 'topic', role: 'issue', name: 'T', states: ['confirmed'] });
    const [sql, params] = query.mock.calls[0];
    expect(sql).toContain('name_key=kernel_registry_key($4)');
    expect(params).toEqual(['ws', 'topic', 'issue', 'T', ['confirmed']]);
  });

  it('settleEntry 只从可演进状态写入终态与并入目标', async () => {
    const query = vi.fn().mockResolvedValue({ rows: [] });
    await settleEntry({ query }, 'ws', 'i', 'merged', 'target');
    const [sql, params] = query.mock.calls[0];
    expect(sql).toContain('SET state=$3,merged_into=$4');
    expect(sql).toContain("state IN ('candidate','confirmed')");
    expect(params).toEqual(['ws', 'i', 'merged', 'target']);
  });
});
