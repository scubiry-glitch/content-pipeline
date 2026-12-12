/**
 * runs/versionStore — snapshot 自动版本号 + diff 计算
 *
 * 核心行为：
 *   - 下一版号 = max(vN) + 1
 *   - diff 按 id 比对 added/changed/removed
 *   - 结构：{ people: { commitments: [...], ... }, projects: {...}, ... }
 */
import { describe, it, expect, vi } from 'vitest';
import { VersionStore } from '../../../src/modules/meeting-notes/runs/versionStore.js';

function makeDeps(sequentialResults: any[][]) {
  let call = 0;
  const query = vi.fn(async () => ({ rows: sequentialResults[call++] ?? [] }));
  return { deps: { db: { query } } as any, query };
}

describe('VersionStore.snapshot', () => {
  it('generates v1 when no prior version', async () => {
    const { deps, query } = makeDeps([
      /* latestVersion lookup → */ [],
      /* max_v lookup         → */ [{ max_v: null }],
      /* insert snapshot      → */ [{ id: 'ver-1' }],
    ]);
    const vs = new VersionStore(deps);
    const r = await vs.snapshot({
      workspaceId: 'ws', runId: 'r-1',
      scopeKind: 'meeting',
      scopeId: 'm-1',
      axis: 'people',
      data: { people: { commitments: [{ id: 'c1', text: 'x' }] } },
    });
    expect(r.versionLabel).toBe('v1');
    expect(r.prevVersionId).toBeNull();
    expect(r.diff.added).toEqual([]);  // no prior → no added/changed/removed
  });

  it('increments version and computes diff vs prev', async () => {
    const prevSnapshot = {
      people: { commitments: [{ id: 'c1', text: 'old' }, { id: 'c2', text: 'keep' }] },
    };
    const { deps } = makeDeps([
      [{ id: 'v-prev', version_label: 'v3', snapshot: prevSnapshot }],
      [{ max_v: 3 }],
      [{ id: 'v-new' }],
    ]);
    const vs = new VersionStore(deps);
    const r = await vs.snapshot({
      workspaceId: 'ws', runId: 'r-2',
      scopeKind: 'meeting',
      scopeId: 'm-1',
      axis: 'people',
      data: {
        people: {
          commitments: [
            { id: 'c1', text: 'changed' },      // changed
            { id: 'c2', text: 'keep' },         // unchanged
            { id: 'c3', text: 'new' },          // added
          ],
        },
      },
    });
    expect(r.versionLabel).toBe('v4');
    expect(r.prevVersionId).toBe('v-prev');
    expect(r.diff.added).toContain('people/commitments/c3');
    expect(r.diff.changed).toContain('people/commitments/c1');
    expect(r.diff.removed).toEqual([]);
  });

  it('detects removed items', async () => {
    const prev = { people: { commitments: [{ id: 'c1' }, { id: 'c2' }] } };
    const next = { people: { commitments: [{ id: 'c1' }] } };
    const { deps } = makeDeps([
      [{ id: 'v-prev', version_label: 'v1', snapshot: prev }],
      [{ max_v: 1 }],
      [{ id: 'v-new' }],
    ]);
    const vs = new VersionStore(deps);
    const r = await vs.snapshot({
      workspaceId: 'ws', runId: 'r-3',
      scopeKind: 'meeting',
      scopeId: 'm-1',
      axis: 'people',
      data: next,
    });
    expect(r.diff.removed).toContain('people/commitments/c2');
  });

  it('handles scalar object fields (non-array) as unit comparison', async () => {
    // meta 轴的 decision_quality 是单对象（不是数组），diff 也要能识别
    const prev = { meta: { decision_quality: { overall: 0.7 } } };
    const next = { meta: { decision_quality: { overall: 0.9 } } };
    const { deps } = makeDeps([
      [{ id: 'v-prev', version_label: 'v1', snapshot: prev }],
      [{ max_v: 1 }],
      [{ id: 'v-new' }],
    ]);
    const vs = new VersionStore(deps);
    const r = await vs.snapshot({
      workspaceId: 'ws', runId: 'r-4', scopeKind: 'meeting', scopeId: 'm-1', axis: 'meta', data: next,
    });
    expect(r.diff.changed).toContain('meta/decision_quality');
  });
});

describe('版本的工作区和范围', () => {
  it('全库的版本号、前版和写入都跟随当前运行的工作区', async () => {
    const { deps, query } = makeDeps([[], [{ max_v: 1 }], [{ id: 'v2' }]]);
    await new VersionStore(deps).snapshot({
      workspaceId: 'ws', runId: 'r', scopeKind: 'library', scopeId: null, axis: 'people', data: {},
    });
    for (const call of query.mock.calls as unknown as [string, unknown[]][]) {
      expect(call[0]).toMatch(/workspace_id = \$\d/);
      expect(call[1]).toContain('ws');
      expect(call[0]).not.toContain('is_shared');
    }
  });
  it('仅列出当前工作区的版本，历史跨区快照不可比较', async () => {
    const { deps, query } = makeDeps([[], []]);
    const store = new VersionStore(deps);
    await store.listVersions('ws', 'library', null, 'people');
    expect(await store.diff('ws', 'a', 'b')).toBeNull();
    for (const [sql, params] of query.mock.calls as unknown as [string, unknown[]][]) {
      expect(sql).toMatch(/workspace_id = \$\d/);
      expect(params).toContain('ws');
    }
  });
  it.each(['axis', 'scope_id', 'scope_kind'])('禁止在不同 %s 之间比较', async field => {
    const base = { scope_id: 'one', scope_kind: 'project', axis: 'people', snapshot: {} };
    const { deps } = makeDeps([[{ ...base, id: 'a' }, { ...base, id: 'b', [field]: 'other' }]]);
    expect(await new VersionStore(deps).diff('ws', 'a', 'b')).toBeNull();
  });
  it('同一工作区同一分组按传入顺序比较', async () => {
    const base = { scope_id: null, scope_kind: 'library', axis: 'people', snapshot: {} };
    const { deps } = makeDeps([[{ ...base, id: 'a' }, { ...base, id: 'b' }]]);
    expect(await new VersionStore(deps).diff('ws', 'b', 'a')).toMatchObject({ a: { id: 'b' }, b: { id: 'a' } });
  });
});

it('旧版单场快照即使 scope_id 为空，也必须按真实会议分组', async () => {
  const { deps, query } = makeDeps([[], [{ max_v: 1 }], [{ id: 'v2' }]]);
  const store = new VersionStore(deps);
  await store.snapshot({
    workspaceId: 'ws', runId: 'r', scopeKind: 'meeting', scopeId: null, axis: 'all',
    data: { _meta: { scopeId: 'meeting-1', meetingIds: ['meeting-1'] } },
  });
  for (const [sql, args] of query.mock.calls.slice(0, 2) as unknown as [string, unknown[]][]) {
    expect(sql).toContain('{_meta,scopeId}');
    expect(args).toContain('meeting-1');
  }
});

it('单场手工备份能与同场自动版本按时间顺序比对', async () => {
  const base = { scope_kind: 'meeting', axis: 'people' };
  const { deps } = makeDeps([[
    { ...base, id: 'manual', scope_id: null, snapshot: { _meta: { scopeId: 'a' } } },
    { ...base, id: 'auto', scope_id: 'a', snapshot: {} },
  ]]);
  expect(await new VersionStore(deps).diff('ws', 'manual', 'auto')).toMatchObject({ b: { id: 'auto' } });
});
