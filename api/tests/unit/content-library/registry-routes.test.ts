// A3.6 概念/路由管理接口单元测试（所有写入经 kernel/registry 公开接口）
import { describe, it, expect, vi } from 'vitest';
import {
  listWorkspaceRegistryEntries,
  decideWorkspaceRegistryEntry,
  addWorkspaceRegistryAlias,
} from '../../../src/modules/content-library/views/registryAdmin.js';

const WS = '61307c1b-f493-45d2-803d-1250ad26c14c';
const ENTRY_ID = '11111111-1111-4111-8111-111111111111';

describe('A3.6 概念/路由管理服务', () => {
  it('按工作区列出条目并支持 kind / state 过滤', async () => {
    const db: any = {
      async query(_sql: string, params: any[]) {
        expect(params[0]).toBe(WS);
        return {
          rows: [
            { id: ENTRY_ID, kind: 'topic', name: '支付通道', state: 'confirmed', axis: null, aliases: ['资金通道'] },
          ],
        };
      },
    };
    const rows = await listWorkspaceRegistryEntries(db, WS, { kind: 'topic', state: 'confirmed' });
    expect(rows).toHaveLength(1);
    expect(rows[0].name).toBe('支付通道');
  });

  it('decideWorkspaceRegistryEntry 委托 kernel/registry decideEntry', async () => {
    const decideFn = vi.fn().mockResolvedValue({ id: ENTRY_ID, state: 'confirmed' });
    const db: any = { query: vi.fn() };
    const out = await decideWorkspaceRegistryEntry(db, WS, ENTRY_ID, 'confirmed', decideFn);
    expect(decideFn).toHaveBeenCalledWith(db, WS, ENTRY_ID, 'confirmed');
    expect(out?.state).toBe('confirmed');
  });

  it('addWorkspaceRegistryAlias 委托 kernel/registry addAlias 并返回最新条目', async () => {
    const addAliasFn = vi.fn().mockResolvedValue(undefined);
    const db: any = {
      async query() {
        return { rows: [{ id: ENTRY_ID, name: '江苏银行', aliases: ['苏行'] }] };
      },
    };
    const out = await addWorkspaceRegistryAlias(db, WS, ENTRY_ID, '苏行', addAliasFn);
    expect(addAliasFn).toHaveBeenCalledWith(db, WS, ENTRY_ID, '苏行');
    expect(out?.aliases).toEqual(['苏行']);
  });
});
