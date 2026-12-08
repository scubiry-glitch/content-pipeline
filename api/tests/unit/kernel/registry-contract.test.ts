import { readFileSync, readdirSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { decideEntry, mergeEntries } from '../../../src/kernel/registry/index.js';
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
});
