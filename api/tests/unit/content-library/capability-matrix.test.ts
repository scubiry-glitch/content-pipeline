import { describe, expect, it } from 'vitest';
import { assembleMatrix } from '../../../src/modules/content-library/matrix/capabilityMatrix.js';

const fixture = {
  nodes: [
    { id: 'd1', kind: 'domain' as const, name: '金融', parent_id: null },
    { id: 'c1', kind: 'capability' as const, name: '风控建模', parent_id: 'd1' },
    { id: 'c2', kind: 'capability' as const, name: '渠道运营', parent_id: 'd1' },
    { id: 'k1', kind: 'concept' as const, name: '评分卡', parent_id: 'c1' },
    { id: 'd2', kind: 'domain' as const, name: '城市', parent_id: null },
    { id: 'c3', kind: 'capability' as const, name: '空间规划', parent_id: 'd2' },
  ],
  scopes: [
    { id: 's1', name: '江苏银行合作' },
    { id: 's2', name: '个贷季报' },
  ],
  facets: [
    { asset_id: 'doc-a', value: ' 江苏银行合作 ' }, // 与 scope 同名 → 合并为同一列
    { asset_id: 'doc-b', value: '城市更新' }, // 仅 facet 的项目列
  ],
  scopeMembers: [
    { scope_id: 's1', meeting_id: 'mtg-1' },
    { scope_id: 's2', meeting_id: 'mtg-2' },
  ],
  links: [
    { asset_id: 'mtg-1', node_id: 'c1' },
    { asset_id: 'doc-a', node_id: 'k1' }, // concept → 归入父能力 c1
    { asset_id: 'doc-b', node_id: 'c3' },
    { asset_id: 'mtg-2', node_id: 'c2' },
    { asset_id: 'orphan', node_id: 'd1' }, // 挂在 domain 上不计入任何能力
  ],
  assets: [
    { id: 'mtg-1', title: '会议 1', is_meeting: true },
    { id: 'mtg-2', title: '会议 2', is_meeting: true },
    { id: 'doc-a', title: '文档 A', is_meeting: false },
    { id: 'doc-b', title: '文档 B', is_meeting: false },
  ],
};

describe('能力 × 项目矩阵', () => {
  it('结构快照', () => {
    expect(assembleMatrix(fixture)).toMatchSnapshot();
  });

  it('输入顺序不影响输出', () => {
    const shuffled = {
      ...fixture,
      nodes: [...fixture.nodes].reverse(),
      scopes: [...fixture.scopes].reverse(),
      facets: [...fixture.facets].reverse(),
      links: [...fixture.links].reverse(),
    };
    expect(assembleMatrix(shuffled)).toEqual(assembleMatrix(fixture));
  });

  it('同名 facet 并入 scope 列；concept 上卷到能力；空洞计数', () => {
    const m = assembleMatrix(fixture);
    expect(m.projects.map((p) => [p.key, p.source])).toEqual([
      ['scope:s2', 'scope'],
      ['program:城市更新', 'facet'],
      ['scope:s1', 'both'],
    ]);
    const risk = m.rows.find((r) => r.capabilityId === 'c1')!;
    const jsCell = risk.cells.find((c) => c.projectKey === 'scope:s1')!;
    expect(jsCell.assetIds).toEqual(['doc-a', 'mtg-1']);
    expect(jsCell.meetingCount).toBe(1);
    expect(m.holes).toBe(3 * 3 - 3);
    expect(m.untaggedDocuments).toBe(0);
  });
});
